import Foundation
import JavaScriptCore

/// Lazily shares one immutable, bundled product schema context across foreground and background requests.
final class IMNativeValidator: @unchecked Sendable {
    static let shared = IMNativeValidator()
    private let lock = NSLock()
    private let wire: JSValue?

    private init() {
        guard let resource = Bundle.main.url(forResource: "NativeHTTPValidation", withExtension: "js"),
              let source = try? String(contentsOf: resource, encoding: .utf8), let context = JSContext() else {
            wire = nil
            return
        }
        context.evaluateScript(source)
        wire = context.objectForKeyedSubscript("IMWire")
    }

    func accepts(_ data: Data, operation: IMNativeOperation, reply: Bool, status: Int) -> Bool {
        guard !data.isEmpty || reply, let json = String(data: data, encoding: .utf8) else { return false }
        let bytes: Any = data.isEmpty ? NSNull() as Any : json
        return check("accepts", [operation.name, reply ? "reply" : "request", bytes, status])
    }

    func acceptsError(_ data: Data, path: String) -> Bool {
        guard let json = String(data: data, encoding: .utf8) else { return false }
        return check("acceptsError", [path, json])
    }

    func userFrame(_ json: String, outgoing: Bool) throws -> String {
        guard check("acceptsUserFrame", [outgoing, json]) else {
            throw IMHTTPContractError(operation: "WebSocket /im/ws/user", problem: "invalid user stream frame")
        }
        return json
    }

    func acceptsWindowCall(_ operation: String, request: JSONValue, reply: JSONValue? = nil) -> Bool {
        guard let body = try? JSONEncoder().encode(request), let json = String(data: body, encoding: .utf8) else { return false }
        let resourcePath = request["path"].stringValue.flatMap { URLComponents(string: $0)?.path } ?? ""
        let result: Any
        if let reply {
            guard let data = try? JSONEncoder().encode(reply), let text = String(data: data, encoding: .utf8) else { return false }
            result = text
        } else { result = NSNull() }
        return check("acceptsWindowCall", [operation, json, result, resourcePath])
    }

    private func check(_ name: String, _ arguments: [Any]) -> Bool {
        lock.withLock { wire?.invokeMethod(name, withArguments: arguments)?.toBool() == true }
    }
}
