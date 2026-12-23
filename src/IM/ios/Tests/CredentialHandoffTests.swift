import CryptoKit
import Foundation
import XCTest
@testable import NanoIM

final class CredentialHandoffTests: XCTestCase {
    private struct VectorFile: Decodable {
        struct Vector: Decodable {
            let name: String
            let node_public_key_base64: String
            let credential_key_id: String
            let ephemeral_private_seed_hex: String
            let salt_base64: String
            let nonce_base64: String
            let aad: CredentialHandoffAad
            let aad_canonical_json: String
            let plaintext_values: [String: String]
            let plaintext_canonical_json: String
            let envelope: CredentialHandoffEnvelope
        }
        let vectors: [Vector]
    }

    private func dataFromHex(_ hex: String) -> Data {
        var bytes: [UInt8] = []
        bytes.reserveCapacity(hex.count / 2)
        var idx = hex.startIndex
        while idx < hex.endIndex {
            let next = hex.index(idx, offsetBy: 2)
            bytes.append(UInt8(hex[idx..<next], radix: 16)!)
            idx = next
        }
        return Data(bytes)
    }

    func testCrossLanguageX25519VectorsMatchByteForByte() throws {
        let testFileURL = URL(fileURLWithPath: #filePath)
        let sharedURL = testFileURL
            .deletingLastPathComponent() // Tests
            .deletingLastPathComponent() // ios
            .deletingLastPathComponent() // IM
            .appendingPathComponent("shared/credential-handoff-vectors.json")
        let data = try Data(contentsOf: sharedURL)
        let file = try JSONDecoder().decode(VectorFile.self, from: data)
        XCTAssertGreaterThanOrEqual(file.vectors.count, 2)

        for vec in file.vectors {
            let aadJSON = String(data: try CredentialHandoffCrypto.canonicalJSON(vec.aad), encoding: .utf8)
            XCTAssertEqual(aadJSON, vec.aad_canonical_json, "Canonical AAD mismatch for \(vec.name)")
            let payloadJSON = String(data: try CredentialHandoffCrypto.canonicalJSON(vec.plaintext_values), encoding: .utf8)
            XCTAssertEqual(payloadJSON, vec.plaintext_canonical_json, "Canonical payload mismatch for \(vec.name)")

            let ephPriv = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: dataFromHex(vec.ephemeral_private_seed_hex))
            let salt = try XCTUnwrap(Data(base64Encoded: vec.salt_base64))
            let nonce = try XCTUnwrap(Data(base64Encoded: vec.nonce_base64))

            let sealed = try CredentialHandoffCrypto.seal(
                nodePublicKeyBase64: vec.node_public_key_base64,
                values: vec.plaintext_values,
                aad: vec.aad,
                ephemeralPrivateKey: ephPriv,
                salt: salt,
                nonce: nonce
            )
            XCTAssertEqual(sealed, vec.envelope, "Envelope mismatch for \(vec.name)")
        }
    }

    func testChatMessageCodableRoundTripsCredentialRequestsWithBindingAndPrivacyMetadata() throws {
        let mcpCard = ChatCredentialRequest(
            request_id: "cred_ios_1",
            owner_id: "owner-1",
            agent_id: "pa-1",
            node_id: "node-1",
            consumer_id: "mcp.amap",
            credential_slot: "api_key",
            delivery_mode: "mcp",
            requester_display_name: "Personal Assistant",
            target_display: "MCP (amap) · https://mcp.amap.com/mcp",
            privacy_notice_kind: "host_only",
            title: "高德地图 API Key",
            description: "配置高德官方 MCP",
            official_url: "https://lbs.amap.com/",
            fields: [
                ChatCredentialFieldDescriptor(key: "api_key", label: "Web 服务 Key", placeholder: "输入 Key", secret: true),
            ],
            status: "pending",
            expires_at: "2026-12-06T03:00:00.000Z",
            resolved_at: nil,
            credential_key_id: "sha256:abc",
            credential_public_key: Data(repeating: 7, count: 32).base64EncodedString()
        )
        let cliCard = ChatCredentialRequest(
            request_id: "cred_ios_2",
            owner_id: "owner-1",
            agent_id: "agent-coder",
            node_id: "node-1",
            consumer_id: "cli.ctrip",
            credential_slot: "api_key",
            delivery_mode: "cli",
            requester_display_name: "Coder Agent",
            target_display: "CLI (env: CTRIP_API_KEY) · node /opt/skills/nano-pa-ecosystem/scripts/ctrip-query.mjs",
            privacy_notice_kind: "controlled_cli",
            title: "携程问道 API Key",
            description: "受控 CLI 注入",
            official_url: "https://www.ctrip.com/wendao/openclaw",
            fields: [
                ChatCredentialFieldDescriptor(key: "api_key", label: "AK", placeholder: "输入 AK", secret: true),
            ],
            status: "pending",
            expires_at: "2026-12-06T03:00:00.000Z",
            resolved_at: nil,
            credential_key_id: "sha256:def",
            credential_public_key: Data(repeating: 8, count: 32).base64EncodedString()
        )
        let msg = ChatMessage(
            id: "m-1",
            conversation_id: "c-1",
            sender: ActorRef(type: "agent", id: "pa-1", display_name: "PA"),
            sender_user_id: "a1",
            sender_type: "agent",
            content: "Please enter credentials",
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-12-06T02:45:00.000Z",
            credential_requests: [mcpCard, cliCard]
        )
        let encoded = try JSONEncoder().encode(msg)
        let decoded = try JSONDecoder().decode(ChatMessage.self, from: encoded)
        XCTAssertEqual(decoded.credential_requests, [mcpCard, cliCard])

        // Wire payloads where optional requester_display_name / target_display are omitted and
        // fields include required=false + privacy_notice_kind="ssh_local" must decode cleanly.
        let minimalJSON = Data("""
        {
          "request_id": "cred_minimal_1",
          "owner_id": "owner-1",
          "agent_id": "agent-1",
          "node_id": "node-1",
          "consumer_id": "ssh.prod",
          "credential_slot": "ssh_key",
          "delivery_mode": "ssh",
          "privacy_notice_kind": "ssh_local",
          "title": "SSH Key",
          "description": "Connect to prod host",
          "fields": [
            {"key": "private_key", "label": "Private Key", "secret": true, "required": true},
            {"key": "passphrase", "label": "Passphrase", "secret": true, "required": false}
          ],
          "status": "pending",
          "expires_at": "2026-12-06T03:00:00.000Z",
          "resolved_at": null,
          "credential_key_id": "sha256:ghi",
          "credential_public_key": "\(Data(repeating: 6, count: 32).base64EncodedString())"
        }
        """.utf8)
        let minimal = try JSONDecoder().decode(ChatCredentialRequest.self, from: minimalJSON)
        XCTAssertNil(minimal.requester_display_name)
        XCTAssertNil(minimal.target_display)
        XCTAssertEqual(minimal.privacy_notice_kind, "ssh_local")
        XCTAssertEqual(minimal.fields.last?.required, false)
    }

    @MainActor
    func testConvergeCredentialRequestPersistsAuthoritativeTerminalStateToSQLite() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("nano-cred-sqlite-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let origin = URL(string: "https://im.example.test")!
        let user = AuthUser(
            id: "u_owner",
            username: "owner",
            display_name: "Owner",
            owner_id: "o_owner",
            locale: "zh-CN",
            membership_status: "active",
            is_company_admin: false,
            owned_node_ids: [],
            created_at: "2026-12-06T02:00:00.000Z"
        )
        let partition = ChatPartition(origin: origin, userID: user.id)
        let location = ChatStorageLocation.directory(root.appendingPathComponent("partition", isDirectory: true))
        let legacyRoot = root.appendingPathComponent("legacy", isDirectory: true)

        let pair = TokenPair(access_token: "access", refresh_token: "refresh", user: user)
        let transport = StubTransport(pair: try pair.responseFixture())
        let session = Session(baseURL: origin, transport: transport, credentials: DiscardingCredentials(), sendAttempts: SendAttemptStore(directory: legacyRoot))
        _ = try await session.login(username: "owner", password: "pass")
        let client = IMClient(baseURL: origin, session: session)
        let controller = ChatStorageController(client: client, opener: { part, loc in
            try ChatRepository.open(part, location: loc, legacyAttemptRoot: legacyRoot)
        }) { _ in location }
        await controller.activate(partition)
        let store = ChatStore(client: client, user: user, controller: controller)

        let pendingCard = ChatCredentialRequest(
            request_id: "cred_sqlite_1",
            owner_id: "o_owner",
            agent_id: "pa-1",
            node_id: "node-1",
            consumer_id: "ecosystem.ctrip",
            credential_slot: "api_key",
            delivery_mode: "cli",
            requester_display_name: "Personal Assistant",
            target_display: "CLI (env: CTRIP_API_KEY) · node scripts/ctrip-query.mjs",
            privacy_notice_kind: "controlled_cli",
            title: "Ctrip Key",
            description: "Enter key",
            official_url: "https://www.ctrip.com/wendao/openclaw",
            fields: [ChatCredentialFieldDescriptor(key: "api_key", label: "Key", placeholder: "Key", secret: true)],
            status: "pending",
            expires_at: "2026-12-06T03:00:00.000Z",
            resolved_at: nil,
            credential_key_id: "sha256:abc",
            credential_public_key: Data(repeating: 9, count: 32).base64EncodedString()
        )
        let msg = ChatMessage(
            id: "m_sqlite_1",
            conversation_id: "c_pa_1",
            sender: ActorRef(type: "agent", id: "pa-1", display_name: "PA"),
            sender_user_id: "a1",
            sender_type: "agent",
            content: "请填写凭据",
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-12-06T02:45:00.000Z",
            credential_requests: [pendingCard]
        )

        // Seed conversation + pending card into SQLite.
        let repo = try XCTUnwrap(store.repository)
        let conv = try JSONDecoder().decode(Conversation.self, from: Data("""
            {"id":"c_pa_1","title":"PA","participants":[],"participant_ids":["u_owner"],"type":"direct","owner_id":"o_owner","creator_id":"u_owner","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"2026-12-06T02:40:00.000Z"}
            """.utf8))
        var writeCtx = try await repo.writeContext()
        _ = try await repo.applySnapshot([conv], maxEventID: 1, snapshotSeq: writeCtx.snapshotSeq + 1, write: writeCtx)
        writeCtx = try await repo.writeContext()
        _ = try await repo.applyPage("c_pa_1", items: [TimelineItem(type: "message", message: msg)], write: writeCtx)
        await store.loadSeed()

        // Converge from authoritative 409 response -> updates BOTH in-memory timeline AND SQLite!
        var expiredCard = pendingCard
        expiredCard.status = "expired"
        expiredCard.resolved_at = "2026-12-06T03:05:00.000Z"
        await store.convergeCredentialRequest(message: msg, updated: expiredCard)

        let inMem = store.history.timelines["c_pa_1"]?.compactMap { $0.message }.first { $0.id == "m_sqlite_1" }
        XCTAssertEqual(inMem?.credential_requests?.first?.status, "expired")

        // Stale pending snapshot cannot regress converged terminal card!
        await store.convergeCredentialRequest(message: msg, updated: pendingCard)
        let afterStale = store.history.timelines["c_pa_1"]?.compactMap { $0.message }.first { $0.id == "m_sqlite_1" }
        XCTAssertEqual(afterStale?.credential_requests?.first?.status, "expired")

        // Cold reload directly from SQLite verifies durable persistence across restarts.
        let persisted = try await repo.timeline("c_pa_1")
        let reloaded = persisted.items.compactMap { $0.message }.first { $0.id == "m_sqlite_1" }
        XCTAssertEqual(reloaded?.credential_requests?.first?.status, "expired")
        store.stop()
    }
}
