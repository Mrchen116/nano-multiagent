import Foundation

/// The caller distinguishes an uploaded JSON file from a JSON API request.
enum IMHTTPPayload: Sendable {
    case none
    case json(Data)
    case binary(Data, contentType: String)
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
    static func encode(_ payload: IMHTTPPayload, into request: inout URLRequest) throws {
        guard let path = request.url?.path(percentEncoded: true), let method = request.httpMethod else { throw URLError(.badURL) }
        let actual = try path.split(separator: "/", omittingEmptySubsequences: false).map { segment in
            guard let decoded = segment.removingPercentEncoding else { throw URLError(.badURL) }
            return decoded
        }
        for route in generated {
            guard let mode = route.methods[method] else { continue }
            let wildcard = route.segments.last == "*"
            guard (wildcard ? actual.count >= route.segments.count : actual.count == route.segments.count),
                  zip(route.segments, actual).allSatisfy({ pattern, value in
                      if pattern == "*" { return true }
                      return pattern.hasPrefix(":") ? value.utf16.count <= maxParamLength : value == pattern
                  }) else { continue }
            switch (mode, payload) {
            case (.none, .none), (.optionalJSON, .none):
                return
            case (.json, .json(let data)), (.optionalJSON, .json(let data)):
                guard (try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed)) != nil else {
                    throw IMHTTPContractError(operation: method + " " + route.template, problem: "invalid JSON bytes")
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
        throw IMHTTPContractError(operation: method + " " + path, problem: "undeclared HTTP operation")
    }
}

struct IMHTTPContractError: LocalizedError {
    let operation: String
    let problem: String
    var errorDescription: String? { operation + " — " + problem }
}
