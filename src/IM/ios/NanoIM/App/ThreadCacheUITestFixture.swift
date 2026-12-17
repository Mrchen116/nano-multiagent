#if DEBUG
import Foundation

/// Strictly DEBUG-only, credential-free local synthetic fixture for full-app iOS Simulator
/// thread-cache UI journey tests (`NANO_UI_THREAD_CACHE_FIXTURE=1`).
///
/// Uses no pairing codes, no real tokens, no live network sockets, and no production data.
/// Persistence still runs against the app's real on-disk GRDB `v13` SQLite partition so
/// `XCUIApplication.terminate()` + relaunch exercises true cross-process cold restarts.
enum ThreadCacheUITestFixture {
    private struct Control: Decodable {
        var delayMs: Int = 0
        var offline: Bool = false
    }

    private static let fixtureOrigin = URL(string: "https://fixture.nanoim.invalid")!
    private static let conversationID = "c_fixture"
    private static let richRootID = "r_rich"
    private static let uncachedRootID = "r_uncached"

    private static let syntheticUser = AuthUser(
        id: "u_fixture",
        username: "fixture_user",
        display_name: "J",
        owner_id: "u_fixture",
        locale: "en",
        membership_status: "active",
        is_company_admin: false,
        owned_node_ids: [],
        created_at: "2026-11-01T00:00:00Z"
    )

    @MainActor
    static func makeAppModelIfEnabled() -> AppModel? {
        let env = ProcessInfo.processInfo.environment
        guard env["NANO_UI_THREAD_CACHE_FIXTURE"] == "1" else { return nil }
        if env["NANO_UI_THREAD_CACHE_RESET"] == "1" {
            let partition = ChatPartition(origin: fixtureOrigin, userID: syntheticUser.id)
            let location = ChatStorageLocation.standard(partition: partition)
            try? FileManager.default.removeItem(at: location.databaseURL.deletingLastPathComponent())
        }
        let controlURL = env["NANO_UI_THREAD_CACHE_CONTROL_FILE"].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) }
        let transport = FixtureHTTPTransport(origin: fixtureOrigin, user: syntheticUser, controlURL: controlURL)
        let credentials = FixtureCredentialStore(user: syntheticUser)
        let session = Session(baseURL: fixtureOrigin, transport: transport, credentials: credentials)
        let client = IMClient(baseURL: fixtureOrigin, session: session)
        let storage = ChatStorageController(client: client)
        return AppModel(
            client: client,
            storage: storage,
            transportOverride: transport,
            credentialsFactory: { _ in credentials },
            streamFactory: { streamClient in
                UserStream(client: streamClient, makeSocket: { _ in FixtureUserStreamSocket(controlURL: controlURL) })
            },
            reconnectSleep: { _ in try await Task.sleep(for: .milliseconds(600)) }
        )
    }

    fileprivate static func readControl(from url: URL?) -> (delayMs: Int, offline: Bool) {
        guard let url, let data = try? Data(contentsOf: url),
              let decoded = try? JSONDecoder().decode(Control.self, from: data) else {
            return (0, false)
        }
        return (max(0, decoded.delayMs), decoded.offline)
    }
}

private final class FixtureCredentialStore: CredentialStore, @unchecked Sendable {
    private let session: StoredSession

    init(user: AuthUser) {
        self.session = StoredSession(refresh_token: "synthetic-local-fixture", user: user)
    }

    func load() throws -> StoredSession? { session }
    func save(_ value: StoredSession) throws {}
    func remove() throws {}
}

private final class FixtureUserStreamSocket: UserStreamSocket, @unchecked Sendable {
    private let controlURL: URL?
    private let lock = NSLock()
    private var cancelled = false

    init(controlURL: URL?) {
        self.controlURL = controlURL
    }

    func resume() {}

    func confirmHandshake() async throws {
        if ThreadCacheUITestFixture.readControl(from: controlURL).offline {
            throw URLError(.notConnectedToInternet)
        }
    }

    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        if ThreadCacheUITestFixture.readControl(from: controlURL).offline {
            throw URLError(.notConnectedToInternet)
        }
    }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        while true {
            try Task.checkCancellation()
            if lock.withLock({ cancelled }) { throw CancellationError() }
            if ThreadCacheUITestFixture.readControl(from: controlURL).offline {
                throw URLError(.notConnectedToInternet)
            }
            try await Task.sleep(for: .milliseconds(250))
        }
    }

    func cancel() {
        lock.withLock { cancelled = true }
    }
}

private actor FixtureHTTPTransport: HTTPTransport {
    private let origin: URL
    private let user: AuthUser
    private let controlURL: URL?

    init(origin: URL, user: AuthUser, controlURL: URL?) {
        self.origin = origin
        self.user = user
        self.controlURL = controlURL
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = request.url ?? origin
        let control = ThreadCacheUITestFixture.readControl(from: controlURL)
        if control.offline {
            throw URLError(.notConnectedToInternet)
        }
        let path = url.path

        if path.contains("/threads/"), control.delayMs > 0 {
            try await Task.sleep(for: .milliseconds(control.delayMs))
            if ThreadCacheUITestFixture.readControl(from: controlURL).offline {
                throw URLError(.notConnectedToInternet)
            }
        }

        if path == "/im/v1/auth/config" {
            let body = Data(#"{"registration_mode":"closed","email_enabled":false,"email_verification_required":false,"password_reset_mode":"none","oauth_providers":[],"solo_mode":true,"team_name":"","public_application_enabled":false,"setup_required":false}"#.utf8)
            return (body, ok(url))
        }
        if path == "/im/v1/auth/refresh" {
            let body = Data("""
                {"access_token":"synthetic-local-fixture","refresh_token":"synthetic-local-fixture","user":\(userJSON)}
                """.utf8)
            return (body, ok(url))
        }
        if path == "/im/v1/auth/me" {
            return (Data(userJSON.utf8), ok(url))
        }
        if path == "/im/v1/auth/ws-ticket" {
            return (Data(#"{"ticket":"synthetic-fixture-ticket","expires_in":60}"#.utf8), ok(url))
        }
        if path == "/im/v1/sync" {
            let body = Data("""
                {"items":[\(conversationJSON)],"max_event_id":20,"execution_cleanup_revisions":{}}
                """.utf8)
            return (body, ok(url))
        }
        if path == "/im/v1/conversations" {
            return (Data("{\"items\":[\(conversationJSON)]}".utf8), ok(url))
        }
        if path == "/im/v1/conversations/c_fixture" {
            return (Data(conversationJSON.utf8), ok(url))
        }
        if path == "/im/v1/conversations/c_fixture/messages" {
            let body = Data("""
                {"items":[{"type":"message","message":\(richRootJSON)},{"type":"message","message":\(uncachedRootJSON)}],"next_before_message_id":null}
                """.utf8)
            return (body, ok(url))
        }
        if path == "/im/v1/conversations/c_fixture/threads/r_rich" {
            let body = Data("""
                {"root":\(richRootJSON),"items":[\(richReplyItemsJSON)],"following":true,"next_before":null}
                """.utf8)
            return (body, ok(url))
        }
        if path == "/im/v1/conversations/c_fixture/threads/r_uncached" {
            let body = Data("""
                {"root":\(uncachedRootJSON),"items":[\(uncachedReplyItemsJSON)],"following":true,"next_before":null}
                """.utf8)
            return (body, ok(url))
        }
        if path == "/im/v1/conversations/c_fixture/read" {
            return (Data(conversationJSON.utf8), ok(url))
        }
        if path == "/im/v1/conversations/c_fixture/unread-threads" {
            return (Data(#"{"unread_threads":[]}"#.utf8), ok(url))
        }
        if path == "/im/v1/conversations/c_fixture/commands" {
            return (Data(#"{"items":[]}"#.utf8), ok(url))
        }
        if path == "/im/v1/task-graphs/nodes" {
            let body = Data("""
                {"items":[{"graph_id":"g_995","node_id":"n1","root_node_id":"n1","revision":1,"title":"实施 feat-995：PA 电脑与助手设置管理","root_title":"实施 feat-995：PA 电脑与助手设置管理","mode":"dag","status":"todo","updated_at":"2026-11-01T00:01:00Z","updated_by":"J","relative_url":"/tasks/g_995"}]}
                """.utf8)
            return (body, ok(url))
        }
        if path.hasSuffix("/interaction-state") {
            let body = Data(#"{"can_interact":true,"read_only":false,"superseded_by":null,"draft_revision":1,"updated_at":"2026-11-01T00:01:00Z","state":{"mode":"offline"},"submission_message_id":null,"fields":[]}"#.utf8)
            return (body, ok(url))
        }
        if path == "/im/v1/people" || path == "/im/v1/agents" {
            return (Data(#"{"items":[]}"#.utf8), ok(url))
        }
        return (Data(#"{"items":[]}"#.utf8), ok(url))
    }

    private func ok(_ url: URL) -> HTTPURLResponse {
        HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
    }

    private var userJSON: String {
        #"{"id":"u_fixture","username":"fixture_user","display_name":"J","owner_id":"u_fixture","locale":"en","membership_status":"active","is_company_admin":false,"owned_node_ids":[],"default_entry_node_id":null,"team_role":null,"created_at":"2026-11-01T00:00:00Z"}"#
    }

    private var conversationJSON: String {
        """
        {
          "id":"c_fixture",
          "title":"禅",
          "participants":[
            {"type":"user","id":"u_fixture","user_id":"u_fixture","display_name":"J"},
            {"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"}
          ],
          "participant_ids":["u_fixture","u_zen"],
          "type":"direct",
          "direct_kind":null,
          "owner_id":"u_fixture",
          "creator_id":"u_fixture",
          "is_pinned":false,
          "is_muted":false,
          "unread_count":0,
          "can_write":true,
          "is_member":true,
          "last_message_at":"2026-11-01T00:06:00Z",
          "last_message_preview":"第二个话题：确认冷启动无缓存时的稳定加载体验。",
          "created_at":"2026-11-01T00:00:00Z"
        }
        """
    }

    private var richRootJSON: String {
        """
        {
          "id":"r_rich",
          "conversation_id":"c_fixture",
          "sender":{"type":"user","id":"u_fixture","user_id":"u_fixture","display_name":"J"},
          "sender_user_id":"u_fixture",
          "sender_type":"user",
          "content":"帮我确认下 PA 管理电脑和助手设置的方案，工具怎么划分、权限边界怎么定？",
          "attachments":[],
          "permission_requests":[],
          "delivery_status":"completed",
          "created_at":"2026-11-01T00:00:01Z",
          "thread":{"reply_count":5,"latest_at":"2026-11-01T00:05:00Z","latest_preview":"好，开始实施 feat-995。"}
        }
        """
    }

    private var uncachedRootJSON: String {
        """
        {
          "id":"r_uncached",
          "conversation_id":"c_fixture",
          "sender":{"type":"user","id":"u_fixture","user_id":"u_fixture","display_name":"J"},
          "sender_user_id":"u_fixture",
          "sender_type":"user",
          "content":"第二个话题：确认冷启动无缓存时的稳定加载体验。",
          "attachments":[],
          "permission_requests":[],
          "delivery_status":"completed",
          "created_at":"2026-11-01T00:06:00Z",
          "thread":{"reply_count":2,"latest_at":"2026-11-01T00:07:00Z","latest_preview":"好的，加载完成后应直接显示正常回复列表。"}
        }
        """
    }

    private var richReplyItemsJSON: String {
        let openUI = #"$mode = \"offline\"\nroot = Card([\n  Title(\"PA 怎么管理设置\", \"md\"),\n  Text(\"两个常驻工具域：电脑管理 / 助手管理\"),\n  Row([\n    Button(\"查离线\", @Set($mode, \"offline\")),\n    Button(\"改别名\", @Set($mode, \"rename\")),\n    Button(\"重连助手\", @Set($mode, \"reconnect\"))\n  ]),\n  Text(\"当前示例：按用户明确指令选择对应工具域，不自动巡检。\")\n])"#
        return """
        {"type":"message","message":{
          "id":"reply-1","conversation_id":"c_fixture","thread_root_message_id":"r_rich",
          "sender":{"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
          "sender_user_id":"u_zen","sender_type":"agent",
          "content":"设计评审已通过，最终只保留两个常驻工具域：电脑归电脑管理，助手沿用原来的助手管理。下面可以点三个例子，看 PA 怎么选工具；完整需求和设计在附件里。\\n\\n有一个默认值请你确认：**电脑离线也允许改别名**，因为只改设置里显示的名字，不操作那台电脑；刷新引擎、改配置等仍要求在线。目前还没动产品代码。",
          "attachments":[
            {"url":"/im/v1/uploads/1","content_type":"text/markdown","file_name":"feat-995-spec.md"},
            {"url":"/im/v1/uploads/2","content_type":"text/markdown","file_name":"feat-995-design.md"}
          ],
          "interactive":{"format":"openui","catalog_version":"nano-iui-1","source":"\(openUI)"},
          "task_cards":[{"graph_id":"g_995","node_id":"n1"}],
          "permission_requests":[],
          "delivery_status":"completed","created_at":"2026-11-01T00:01:00Z"
        }},
        {"type":"message","message":{
          "id":"reply-2","conversation_id":"c_fixture","thread_root_message_id":"r_rich",
          "sender":{"type":"user","id":"u_fixture","user_id":"u_fixture","display_name":"J"},
          "sender_user_id":"u_fixture","sender_type":"user",
          "content":"就跟 Agents 管理一样，这些都需要用户明确要求才可以做。你现在是这么个设计吗？以及是扩充原本的 skill 还是增加 skill？你大概简单跟我讲一下设计。",
          "reply_to":{
            "message_id":"reply-1",
            "sender":{"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
            "content":"设计评审已通过，最终只保留两个常驻工具域：电脑归电脑管理，助手沿用原来的助手管理。",
            "attachments":[]
          },
          "attachments":[],"permission_requests":[],
          "delivery_status":"completed","created_at":"2026-11-01T00:02:00Z"
        }},
        {"type":"message","message":{
          "id":"reply-3","conversation_id":"c_fixture","thread_root_message_id":"r_rich",
          "sender":{"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
          "sender_user_id":"u_zen","sender_type":"agent",
          "content":"改设置这一点，设计就是你说的：你明确叫主 PA 做，它才做。比如你说「查哪台电脑离线」，它不会顺手去重连；你说「重连写作助手」，它可以先查目标和状态，不用每一步再问。\\n\\nSkill 是新增一个、扩充一个：电脑管理新加 `nano-node-management`；助手管理沿用现有的 `nano-agent-management`，补上启停和重连。工具常驻让 PA 找得到，Skill 的详细操作说明需要时才读。还没开始写产品代码。",
          "attachments":[],"permission_requests":[],
          "delivery_status":"completed","created_at":"2026-11-01T00:03:00Z"
        }},
        {"type":"message","message":{
          "id":"reply-4","conversation_id":"c_fixture","thread_root_message_id":"r_rich",
          "sender":{"type":"user","id":"u_fixture","user_id":"u_fixture","display_name":"J"},
          "sender_user_id":"u_fixture","sender_type":"user",
          "content":"OK，开始做吧",
          "attachments":[],"permission_requests":[],
          "delivery_status":"completed","created_at":"2026-11-01T00:04:00Z"
        }},
        {"type":"message","message":{
          "id":"reply-5","conversation_id":"c_fixture","thread_root_message_id":"r_rich",
          "sender":{"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
          "sender_user_id":"u_zen","sender_type":"agent",
          "content":"好，开始实施 feat-995。先把刚确认的权限边界写进设计：只响应你的明确管理请求，查状态不顺手改设置。然后做电脑管理和助手启停、重连，在隔离环境走通实际用法。",
          "attachments":[],"permission_requests":[],
          "delivery_status":"completed","created_at":"2026-11-01T00:05:00Z"
        }}
        """
    }

    private var uncachedReplyItemsJSON: String {
        """
        {"type":"message","message":{
          "id":"uncached-1","conversation_id":"c_fixture","thread_root_message_id":"r_uncached",
          "sender":{"type":"agent","id":"zen-pa","user_id":"u_zen","display_name":"禅"},
          "sender_user_id":"u_zen","sender_type":"agent",
          "content":"收到，这个话题默认未被缓存，首次进入应展示正常根消息气泡与稳定的加载状态。",
          "attachments":[],"permission_requests":[],
          "delivery_status":"completed","created_at":"2026-11-01T00:06:10Z"
        }},
        {"type":"message","message":{
          "id":"uncached-2","conversation_id":"c_fixture","thread_root_message_id":"r_uncached",
          "sender":{"type":"user","id":"u_fixture","user_id":"u_fixture","display_name":"J"},
          "sender_user_id":"u_fixture","sender_type":"user",
          "content":"好的，加载完成后应直接显示正常回复列表。",
          "attachments":[],"permission_requests":[],
          "delivery_status":"completed","created_at":"2026-11-01T00:07:00Z"
        }}
        """
    }
}
#endif
