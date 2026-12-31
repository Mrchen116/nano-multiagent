import Foundation
import XCTest
@testable import NanoIM

private actor OperationTransport: HTTPTransport {
    private(set) var writes: [URLRequest] = []

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = try XCTUnwrap(request.url)
        let data: Data
        switch url.path {
        case "/im/v1/auth/login":
            let user = AuthUser(id: "u", username: "user", display_name: "Lin", owner_id: "u", locale: "zh",
                                membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")
            data = try TokenPair(access_token: "test", refresh_token: "test", user: user).responseFixture()
        case "/im/v1/pa/operations/team", "/im/v1/pa/operations/team/decision":
            let cancel = request.httpMethod == "POST"
            if cancel { writes.append(request) }
            let result: [String: Any] = [
                "action": "team.assemble", "operation_ref": "team", "title": "组建春季发布团队",
                "summary": "在工作电脑创建 3 位私有助手，使用本机推荐配置。", "impact": "小雨将能读写已有目录 /Projects/spring-release/design-interface-and-visual-assets 内的资料。批准前不会创建任何助手。",
                "details": [["label": "完整职责", "value": "小雨交付交互稿。"]],
                "steps": [["label": "小满 · 产品经理", "value": "需求与发布范围", "status": ""],
                          ["label": "小雨 · 设计师", "value": "交互与视觉稿", "status": ""],
                          ["label": "小川 · 开发", "value": "实现与回归验证", "status": ""]],
                "confirm_label": "确认创建并建群", "revision": cancel ? 3 : 2, "status": cancel ? "cancelled" : "pending",
                "actions": cancel ? [] : ["confirm", "cancel"], "expires_at": "2099-01-01T12:00:00Z"
            ]
            data = try JSONSerialization.data(withJSONObject: result)
        default: throw URLError(.badURL)
        }
        return (data, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

@MainActor
final class ChatPAOperationTests: XCTestCase {
    private let transport = OperationTransport()

    private func makeChat() async throws -> ChatStore {
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        let user = try await session.login(username: "user", password: "test")
        return ChatStore(client: IMClient(baseURL: origin, session: session), user: user)
    }

    func testDecisionUsesCurrentCardAndOnlySubmitsRevisionAndChoice() async throws {
        let chat = try await makeChat()
        defer { chat.stop() }
        let card = try await chat.client.paOperation("team")
        XCTAssertEqual(card.decisions(at: Date(), writable: true), [.confirm, .cancel])
        XCTAssertTrue(card.decisions(at: Date(), writable: false).isEmpty)
        XCTAssertTrue(card.decisions(at: .distantFuture, writable: true).isEmpty)
        let message = ChatMessage(id: "m", conversation_id: "p", sender: ActorRef(type: "agent", id: "pa"),
                                  sender_user_id: "agent:pa", sender_type: "agent", content: "请核对", attachments: [],
                                  delivery_status: "completed", created_at: "now", pa_operation: card)
        XCTAssertFalse(message.canShare)
        let initial = TimelineItem(type: "message", message: message)
        chat.history.replaceWindow([initial], in: "p")
        let cancelled = try await chat.client.decideOperation(card, decision: .cancel)
        let writes = await transport.writes
        XCTAssertEqual(writes.count, 1)
        XCTAssertEqual(writes.first?.url?.path, "/im/v1/pa/operations/team/decision")
        let body = try JSONDecoder().decode(JSONValue.self, from: XCTUnwrap(writes.first?.httpBody))
        XCTAssertEqual(body, .object(["revision": .number(2), "decision": .string("cancel")]))
        let data: [String: Any] = ["conversation_id": "p", "message_id": "m",
                                  "pa_operation": try JSONSerialization.jsonObject(with: JSONEncoder().encode(cancelled))]
        let event = try JSONDecoder().decode(UserEvent.self, from: JSONSerialization.data(withJSONObject: [
            "op": "event", "event_id": 20, "event_type": "pa.operation.updated", "data": data
        ]))
        await chat.consume(event)
        chat.history.merge([initial], into: "p", older: true)
        XCTAssertEqual(chat.history.timelines["p"]?.first?.message?.pa_operation?.status, "cancelled")
    }
}
