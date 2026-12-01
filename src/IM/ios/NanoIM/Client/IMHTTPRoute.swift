import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// The caller distinguishes an uploaded JSON file from a JSON API request.
enum IMHTTPPayload: Sendable {
    case none
    case json(Data)
    case binary(Data, contentType: String)
}

/// A named product operation, including the selector for parameterized settings sections.
struct IMNativeOperation: Hashable, Sendable {
    let name: String
    let method: String
    let template: String
    let section: String?
    init(_ name: String, _ method: String, _ template: String, section: String? = nil) {
        self.name = name
        self.method = method
        self.template = template
        self.section = section
    }
}

protocol IMHTTPReply: Decodable, Sendable {
    static var imReplies: Set<IMNativeOperation> { get }
}

/// These two projections can decode anything, so the declared reply fields are checked first.
protocol IMHTTPCheckedReply: IMHTTPReply {}

protocol IMHTTPBody: Encodable, Sendable {
    static var imRequests: Set<IMNativeOperation> { get }
}

struct IMHTTPRoute: Sendable {
    enum BodyMode: String, Sendable { case none, json, optionalJSON, binary }

    let template: String
    private let segments: [Substring]
    private let methods: [String: BodyMode]

    init(_ template: String, _ methods: [String: BodyMode]) {
        self.template = template
        self.segments = template.split(separator: "/", omittingEmptySubsequences: false)
        self.methods = methods
    }

    /// Split before decoding so an encoded slash inside an ID stays in the same route parameter.
    private static func resolve(path: String, method: String, operations: Set<IMNativeOperation>?) throws -> (IMHTTPRoute, [IMNativeOperation]) {
        let actual = try path.split(separator: "/", omittingEmptySubsequences: false).map { segment in
            guard let decoded = segment.removingPercentEncoding else { throw URLError(.badURL) }
            return decoded
        }
        for route in generated {
            guard route.methods[method] != nil else { continue }
            let wildcard = route.segments.last == "*"
            guard (wildcard ? actual.count >= route.segments.count : actual.count == route.segments.count),
                  zip(route.segments, actual).allSatisfy({ pattern, value in
                      if pattern == "*" { return true }
                      return pattern.hasPrefix(":") ? value.utf16.count <= maxParamLength : value == pattern
                  }) else { continue }
            let projections = operations?.filter {
                $0.method == method && $0.template == route.template && ($0.section == nil || $0.section == actual.last)
            }
            if let projections, projections.isEmpty {
                throw IMHTTPContractError(operation: method + " " + route.template, problem: "unregistered native request or reply projection")
            }
            return (route, Array(projections ?? []))
        }
        throw IMHTTPContractError(operation: method + " " + path, problem: "undeclared HTTP operation")
    }

    static func validateReply(_ data: Data, path: String, method: String, operations: Set<IMNativeOperation>, status: Int = 200) throws {
        let (route, projections) = try resolve(path: String(path.prefix { $0 != "?" }), method: method, operations: operations)
        let json = data.isEmpty ? nil : try JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)
        guard projections.contains(where: { IMNativeOperation.packetFields[$0.name]?.acceptsReply(json, status: status) == true }) else {
            throw IMHTTPContractError(operation: method + " " + route.template, problem: "invalid native success payload")
        }
    }

    static func encode(_ payload: IMHTTPPayload, into request: inout URLRequest, operations: Set<IMNativeOperation>? = nil) throws {
        guard let path = request.url?.path(percentEncoded: true), let method = request.httpMethod else { throw URLError(.badURL) }
        let (route, projections) = try resolve(path: path, method: method, operations: operations)
        let mode = route.methods[method]!
        switch (mode, payload) {
        case (.none, .none), (.optionalJSON, .none):
            return
        case (.json, .json(let data)), (.optionalJSON, .json(let data)):
            guard let json = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) else {
                throw IMHTTPContractError(operation: method + " " + route.template, problem: "invalid JSON bytes")
            }
            if !projections.isEmpty && !projections.contains(where: { IMNativeOperation.packetFields[$0.name]?.body?.accepts(json) ?? true }) {
                throw IMHTTPContractError(operation: method + " " + route.template, problem: "invalid native request fields")
            }
            request.httpBody = data
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            return
        case (.binary, .binary(let data, let contentType)) where !contentType.isEmpty:
            request.httpBody = data
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
            return
        default:
            throw IMHTTPContractError(operation: method + " " + route.template, problem: "expected " + mode.rawValue + " request body")
        }
    }
}

struct IMHTTPContractError: LocalizedError {
    let operation: String
    let problem: String
    var errorDescription: String? { operation + " — " + problem }
}
