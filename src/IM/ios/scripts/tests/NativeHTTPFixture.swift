import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

@main struct NativeHTTPFixture {
    static func rejects(_ action: () throws -> Void) throws {
        do { try action() } catch is IMHTTPContractError { return }
        throw NSError(domain: "unexpectedly accepted native projection", code: 1)
    }

    static func main() throws {
        let input = try JSONSerialization.jsonObject(with: FileHandle.standardInput.readDataToEndOfFile()) as! [String: Any]
        func data(_ key: String) throws -> Data { try JSONSerialization.data(withJSONObject: input[key]!) }
        let program = try JSONDecoder().decode(TokenPair.self, from: data("program"))
        precondition(program.refresh_token == "r" && program.user.id == "person")
        let validator = IMNativeValidator.shared
        let statusPath = "/im/v1/auth/login"
        precondition(validator.acceptsError(Data(#"{"detail":{"code":"refused","message":"Denied"}}"#.utf8), path: statusPath))
        precondition(!validator.acceptsError(Data(#"{"detail":{"code":13,"message":"Denied"}}"#.utf8), path: statusPath))
        let customError = Data(#"{"error":{"message":"Unavailable"}}"#.utf8)
        precondition(validator.acceptsError(customError, path: "/im/v1/intelligent-ui/api/resource"))
        precondition(!validator.acceptsError(customError, path: statusPath))
        let ready: JSONValue = .object(["type":.string("ready")])
        precondition(validator.acceptsWindowCall("ready", request: ready))
        precondition(!validator.acceptsWindowCall("ready", request: ready, reply: .object(["disabled":.bool(true)])))
        try rejects { _ = try validator.userFrame(#"{"op":"event","event_id":2}"#, outgoing: false) }
        try rejects { _ = try validator.userFrame(#"{"op":"resume","after_event_id":-1}"#, outgoing: true) }
        let browser = try data("browser")
        precondition((try? JSONDecoder().decode(TokenPair.self, from: browser)) == nil)
        try IMHTTPRoute.validateReply(data("program"), path: "/im/v1/auth/refresh", method: "POST", operations: TokenPair.imReplies)
        try rejects { try IMHTTPRoute.validateReply(browser, path: "/im/v1/auth/refresh", method: "POST", operations: TokenPair.imReplies) }
        let unread = try JSONDecoder().decode(UnreadThreadsResponse.self, from: data("unread"))
        precondition(unread.unread_threads.count == 1 && unread.unread_threads[0].id == "root-thread"
                     && unread.unread_threads[0].unread_count == 2
                     && unread.unread_threads[0].root_created_at == "2026-12-01T10:00:00Z"
                     && unread.unread_threads[0].latest_reply_at == "2026-12-01T10:01:00Z")
        try rejects { try IMHTTPRoute.validateReply(Data("{}".utf8), path: "/im/v1/task-graphs/focus", method: "GET", operations: [.tasksFocus]) }
        try IMHTTPRoute.validateReply(data("workers"), path: "/im/v1/nodes/node1/workers/refresh", method: "POST", operations: [.controlRefreshWorkers])
        var wrongWorkers = input["workers"] as! [String: Any]
        wrongWorkers["worker_runtimes"] = [["runtime":"codex", "models":"wrong-field-type"]]
        try rejects { try IMHTTPRoute.validateReply(JSONSerialization.data(withJSONObject: wrongWorkers), path: "/im/v1/nodes/node1/workers/refresh", method: "POST", operations: [.controlRefreshWorkers]) }
        var unreadRequest = URLRequest(url: URL(string: "http://fixture.invalid/im/v1/conversations/c%2F1/unread-threads")!)
        unreadRequest.httpMethod = "GET"
        try IMHTTPRoute.encode(.none, into: &unreadRequest, operations: UnreadThreadsResponse.imReplies)
        try rejects { try IMHTTPRoute.encode(.none, into: &unreadRequest, operations: [.chatGetMessageDetail]) }
        let workers = try JSONDecoder().decode(NodeWorkersRefreshResponse.self, from: data("workers"))
        let settings = try JSONDecoder().decode(NodeRuntimeSettingsResponse.self, from: data("settings"))
        precondition(workers.node_id == "node1" && workers.worker_runtimes.first?.runtime == "dsh")
        precondition(settings.worker_runtimes == workers.worker_runtimes && settings.tool_approval_model == nil)
        var workersRequest = URLRequest(url: URL(string: "http://fixture.invalid/im/v1/nodes/node1/workers/refresh")!)
        workersRequest.httpMethod = "POST"
        try IMHTTPRoute.encode(.json(Data("{}".utf8)), into: &workersRequest, operations: NodeWorkersRefreshResponse.imReplies)
        try rejects { try IMHTTPRoute.encode(.json(Data("{}".utf8)), into: &workersRequest, operations: NodeRuntimeSettingsResponse.imReplies) }
        let permissionPath = "/im/v1/conversations/chat/permissions/request"
        try IMHTTPRoute.validateReply(data("permission"), path: permissionPath, method: "POST", operations: [.chatRelayPermission])
        try rejects { try IMHTTPRoute.validateReply(Data("{}".utf8), path: permissionPath, method: "POST", operations: [.chatRelayPermission]) }
        let discard = "/im/v1/conversations/chat/interaction-background/discard"
        try IMHTTPRoute.validateReply(Data(), path: discard, method: "POST", operations: [.chatDiscardInteractionBackground], status: 204)
        try rejects { try IMHTTPRoute.validateReply(Data(), path: discard, method: "POST", operations: [.chatDiscardInteractionBackground], status: 200) }
        try IMHTTPRoute.validateReply(Data(#"{"discarded_through":"2026-11-01T10:00:00.001Z"}"#.utf8), path: discard, method: "POST", operations: [.chatDiscardInteractionBackground])
        try rejects { try IMHTTPRoute.validateReply(Data("{}".utf8), path: discard, method: "POST", operations: [.chatDiscardInteractionBackground]) }
        try IMHTTPRoute.validateReply(Data(), path: "/im/v1/conversations/chat", method: "DELETE", operations: [.chatDeleteConversation])
        try rejects { try IMHTTPRoute.validateReply(Data("{}".utf8), path: "/im/v1/conversations/chat", method: "DELETE", operations: [.chatDeleteConversation]) }

        func packet<B: IMHTTPBody>(_ input: B, _ operation: IMNativeOperation) throws -> Any {
            var req = URLRequest(url: URL(string: "http://fixture.invalid" + operation.template)!)
            req.httpMethod = operation.method
            try IMHTTPRoute.encode(.json(JSONEncoder().encode(input)), into: &req, operations: B.imRequests.intersection([operation]))
            return try JSONSerialization.jsonObject(with: req.httpBody!)
        }
        let login = IMLoginBody(username: "reader", password: "fixture")
        try rejects { _ = try packet(login, .identityRegister) }
        var request = URLRequest(url: URL(string: "http://fixture.invalid/im/v1/agents/agent/settings/sections/usage")!)
        request.httpMethod = "GET"
        try IMHTTPRoute.encode(.none, into: &request, operations: [.sectionsUsage])
        try rejects { try IMHTTPRoute.encode(.none, into: &request, operations: [.sectionsCron]) }
        request.url = URL(string: "http://fixture.invalid/im/v1/nodes/node/setup")!
        request.httpMethod = "POST"
        try IMHTTPRoute.encode(.json(Data(#"{"action":"status"}"#.utf8)), into: &request, operations: [.onboardingSetup])
        try rejects { try IMHTTPRoute.encode(.json(Data(#"{"action":"undocumented"}"#.utf8)), into: &request, operations: [.onboardingSetup]) }
        let fields = ["login":try packet(login,.identityLogin), "register":try packet(IMRegistrationBody(username:"reader",password:"fixture",display_name:"Reader",locale:"en"),.identityRegister),
                      "refresh":try packet(IMRefreshCredential(refresh_token:"r"),.identityRefresh)]
        FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: fields))
    }
}
