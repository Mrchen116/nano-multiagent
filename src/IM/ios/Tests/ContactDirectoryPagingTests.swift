import XCTest
@testable import NanoIM

@MainActor
final class ContactDirectoryPagingTests: XCTestCase {
    func testReadsFirstPageThenMoreAndSearchesOnServer() async throws {
        let origin = URL(string: "https://im.example.test")!
        let user = AuthUser(id: "self", username: "self", display_name: "Self", owner_id: "self", locale: "en",
                            membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")
        let transport = DirectoryTransport(login: try TokenPair(access_token: "token", refresh_token: "refresh", user: user).responseFixture())
        let session = Session(baseURL: origin, transport: transport, credentials: DiscardingCredentials())
        _ = try await session.login(username: "self", password: "fixture")
        let client = IMClient(baseURL: origin, session: session)
        let directory = ContactDirectoryPages()
        await directory.reload(client, kind: "agent", search: "")
        XCTAssertEqual(directory.items.map(\.id), ["u1"])
        XCTAssertEqual(directory.nextCursor, "u1")
        var requests = await transport.reads
        XCTAssertEqual(requests, ["agent//"])
        await directory.more(client, kind: "agent")
        XCTAssertEqual(directory.items.map(\.id), ["u1", "u2"])
        await directory.reload(client, kind: "agent", search: "remote")
        XCTAssertEqual(directory.items.map(\.id), ["u20"])
        let profile = try await client.agentContact(id: "agent-u20", userID: "u20")
        XCTAssertEqual(profile?.id, "u20")
        await directory.refreshContact("u20", client: client)
        XCTAssertEqual(directory.items.first?.status, "offline")
        requests = await transport.reads
        XCTAssertEqual(requests, ["agent//", "agent//u1", "agent/remote/", "contact/u20", "contact/u20"])
    }
}

private actor DirectoryTransport: HTTPTransport {
    let login: Data
    var reads: [String] = []
    init(login: Data) { self.login = login }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = try XCTUnwrap(request.url)
        let body: Data
        func contact(_ id: String) -> [String: String] {
            ["kind": "agent", "user_id": id, "agent_id": "agent-" + id, "display_name": id, "work_mode": "global"]
        }
        if url.path.hasSuffix("/auth/login") {
            body = login
        } else if url.path == "/im/v1/contacts" {
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
            func value(_ name: String) -> String { query.first { $0.name == name }?.value ?? "" }
            let cursor = value("cursor"), term = value("q")
            reads.append([value("kind"), term, cursor].joined(separator: "/"))
            let first = cursor.isEmpty && term.isEmpty
            let id = term == "remote" ? "u20" : (first ? "u1" : "u2")
            let page: [String: Any] = ["items": [contact(id)], "next_cursor": first ? "u1" as Any : NSNull()]
            body = try JSONSerialization.data(withJSONObject: page)
        } else if url.path == "/im/v1/contacts/u20" {
            reads.append("contact/u20")
            body = try JSONSerialization.data(withJSONObject: contact("u20").merging(["status": "offline"]) { _, current in current })
        } else {
            throw URLError(.badURL)
        }
        return (body, HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}
