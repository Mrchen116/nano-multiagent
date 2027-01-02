import XCTest
@testable import NanoIM

@MainActor
final class ContactDirectoryPagingTests: XCTestCase {
    private func fixture() async throws -> (IMClient, DirectoryTransport) {
        let origin = URL(string: "https://im.example.test")!
        let user = AuthUser(id: "self", username: "self", display_name: "Self", owner_id: "self", locale: "en",
                            membership_status: "active", is_company_admin: false, owned_node_ids: [], created_at: "now")
        let transport = DirectoryTransport(login: try TokenPair(access_token: "token", refresh_token: "refresh", user: user).responseFixture())
        let session = Session(baseURL: origin, transport: transport, credentials: DiscardingCredentials())
        _ = try await session.login(username: "self", password: "fixture")
        return (IMClient(baseURL: origin, session: session), transport)
    }

    func testCompletedDirectoryAppliesChangesWithoutPagingAndKeepsSelectionScoped() async throws {
        let (client, transport) = try await fixture()
        let directory = ContactDirectoryPages(allPages: true)
        await directory.reload(client, kind: nil, search: "")
        let selected = directory.items
        let renamed = Contact(user_id: "u1", kind: "agent", display_name: "Renamed", agent_id: "agent-u1")
        let added = Contact(user_id: "u3", kind: "human", display_name: "New")
        let delta = ContactDelta(upserts: [renamed, added], removed_user_ids: ["u2"])
        directory.apply(delta, client: client, kind: nil)
        XCTAssertEqual(directory.items, [renamed, added])
        XCTAssertEqual(delta.updateExisting(selected), [renamed])
        directory.apply(ContactDelta(upserts: selected, removed_user_ids: ["u3"]), client: client, kind: nil)
        XCTAssertEqual(directory.items, selected)
        XCTAssertFalse(directory.loading)
        let reads = await transport.reads
        XCTAssertEqual(reads, ["//", "//u1"])
    }

    func testChangePreservesExpandedRangeOfPartialDirectory() async throws {
        let (client, transport) = try await fixture()
        let directory = ContactDirectoryPages()
        await directory.reload(client, kind: "agent", search: "partial")
        await directory.more(client, kind: "agent")
        directory.apply(ContactDelta(upserts: [], removed_user_ids: ["other"]), client: client, kind: "agent")
        try await waitForReload(directory)
        XCTAssertEqual(directory.items.map(\.id), ["u1", "u2"])
        XCTAssertEqual(directory.nextCursor, "u2")
        let reads = await transport.reads
        XCTAssertEqual(reads, ["agent/partial/", "agent/partial/u1", "agent/partial/", "agent/partial/u1"])
    }

    func testSearchHidesRemovalImmediatelyAndCoalescesBurst() async throws {
        let (client, transport) = try await fixture()
        let directory = ContactDirectoryPages()
        await directory.reload(client, kind: "agent", search: "remote")
        await transport.removeRemote()
        for i in 0..<5 {
            if i > 0 { try await Task.sleep(for: .milliseconds(100)) }
            directory.apply(ContactDelta(upserts: [], removed_user_ids: ["u20"]), client: client, kind: "agent")
            XCTAssertTrue(directory.items.isEmpty)
        }
        try await waitForReload(directory)
        let reads = await transport.reads
        XCTAssertEqual(reads, ["agent/remote/", "agent/remote/"])
        XCTAssertTrue(directory.items.isEmpty)
    }

    private func waitForReload(_ directory: ContactDirectoryPages) async throws {
        for _ in 0..<100 where directory.loading { try await Task.sleep(for: .milliseconds(20)) }
        XCTAssertFalse(directory.loading)
        XCTAssertNil(directory.error)
    }

    func testReadsFirstPageThenMoreAndSearchesOnServer() async throws {
        let (client, transport) = try await fixture()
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
    private var remoteRemoved = false
    func removeRemote() { remoteRemoved = true }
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
            let first = cursor.isEmpty && (term.isEmpty || term == "partial")
            let id = term == "remote" ? "u20" : (first ? "u1" : "u2")
            let hasMore = first || (term == "partial" && cursor == "u1")
            let page: [String: Any] = ["items": remoteRemoved ? [] : [contact(id)], "next_cursor": hasMore ? id as Any : NSNull()]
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


extension ChatLocalFirstTests {
    func testRemovalRetiresInflightDirectoryAndAgentReads() async throws {
        let (store, transport) = try await makeStore()
        let page = Data(#"{"items":[{"kind":"agent","user_id":"u1","agent_id":"a","display_name":"Agent"}],"next_cursor":null}"#.utf8)
        let removal = try JSONDecoder().decode(UserEvent.self, from: Data(#"{"op":"event","event_type":"contacts.changed","data":{},"contact_delta":{"upserts":[],"removed_user_ids":["u1"]}}"#.utf8))
        let directory = ContactDirectoryPages(allPages: true)
        await transport.hold("/im/v1/contacts", body: page)
        let first = Task { await directory.reload(store.client, kind: nil, search: "") }
        try await transport.waitUntilHeld()
        directory.apply(removal.contact_delta, client: store.client, kind: nil)
        await transport.release()
        await first.value
        XCTAssertTrue(directory.items.isEmpty)
        directory.cancelRefresh()

        await transport.hold("/im/v1/contacts", body: page)
        let agents = Task { await store.directory.loadAgentHealthContacts() }
        try await transport.waitUntilHeld()
        let before = await transport.identityReads
        await store.consume(removal)
        let after = await transport.identityReads
        XCTAssertEqual(after, before, "Apply a scoped revocation without waiting for a team identity read")
        await transport.release()
        await agents.value
        XCTAssertTrue(store.directory.agentContacts.isEmpty)
        store.resetProjection()
        try await store.repository?.close()
    }
}
