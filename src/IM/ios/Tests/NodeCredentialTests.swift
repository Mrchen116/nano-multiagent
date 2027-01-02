import CryptoKit
import Foundation
import Testing
@testable import NanoIM

private let sealedTarget = #"{"owner_id":"test","node_id":"node","key_id":"sha256:321284bf5f0c1019f64cc3217db73606fe55faaf4b6cdbdb32a395fdf7dee74d","mode":"sealed","public_key":"UKYUCbHd0DJemxa3AOcZ6XcsBwALG9d4bpB8ZT0gSV0=","node_epoch":5,"connection_id":"c","challenge":"n"}"#
private let legacyTarget = #"{"mode":"legacy"}"#

private actor CredentialTransport: HTTPTransport {
    var policy: String? = "compatible"
    var target = sealedTarget
    var writes: [URLRequest] = []
    var timeout = false

    func set(policy: String?, target: String, timeout: Bool = false) {
        self.policy = policy
        self.target = target
        self.timeout = timeout
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let path = request.url!.path
        let body: String
        switch path {
        case "/im/v1/auth/login":
            body = #"{"access_token":"access","refresh_token":"refresh","user":{"id":"test","username":"test","display_name":"Test","owner_id":"test","locale":"zh","default_entry_node_id":null,"membership_status":"active","team_role":"member","is_company_admin":false,"owned_node_ids":["node"],"created_at":"2026-10-22"}}"#
        case "/im/v1/auth/config":
            let field = policy.map { #","node_secret_policy":"\#($0)""# } ?? ""
            body = #"{"registration_mode":"invite","email_enabled":false,"email_verification_required":false,"password_reset_mode":"admin","oauth_providers":[],"team_name":"Crewden","public_application_enabled":false\#(field)}"#
        case "/im/v1/nodes/node/credential-target":
            #expect(request.cachePolicy == .reloadIgnoringLocalCacheData)
            body = target
        default:
            writes.append(request)
            if timeout { throw URLError(.timedOut) }
            if path.contains("/channels") {
                body = #"{"channel_id":"ch","provider":"feishu","enabled":true,"config":{"app_id":"cli_test"},"secret_configured":true,"credential_revision":1,"channel_revision":3,"sync_state":"pending","apply_error":null,"observed":null,"updated_at":"2026-12-28"}"#
            } else {
                body = #"{"revision":"r1","default_model":"m","workspace_base":"/workspace","models":[],"services":[],"catalog":[]}"#
            }
        }
        return (Data(body.utf8), HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!)
    }
}

struct NodeCredentialTests {
    @Test func onlyLegacyAndUnavailableConnectionsShowWarnings() {
        #expect(NodeCredentialProtection.checking.warning == nil)
        #expect(NodeCredentialProtection.sealed.warning == nil)
        #expect(NodeCredentialProtection.legacy.warning == L("当前使用旧版连接，升级后将自动启用端到端加密。", "This connection uses an older version. End-to-end encryption will turn on automatically after the upgrade."))
        #expect(NodeCredentialProtection.unavailable.warning == NodeCredentialError.hint)
    }

    private let origin = URL(string: "https://\(UUID().uuidString).example.test")!
    private let transport = CredentialTransport()
    private let discover = ModelServiceSetupInput(action: .discover, protocolName: "openai-responses", base_url: "https://example.test/v1", api_key: "marker")

    private func client() async throws -> IMClient {
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        return IMClient(baseURL: origin, session: session)
    }

    @Test func sealedEditCarriesModelReferencesWithoutExposingKey() async throws {
        let client = try await client()
        var verify = ModelServiceSetupInput(action: .verify_save, operation_id: "edit", revision: "r1",
            display_name: "团队模型", base_url: "https://example.test/v1",
            models: [.init(id: "m", context_window: 128000, input: ["text", "image"], reasoning_efforts: .map(["high":"hi","off":nil]))],
            api_key: "marker", usage_revision: "uses", replacements: [.init(from: "team/old", to: "team/kept")])
        verify.models?[0].original_name = "team/kept"
        _ = try await client.modelServices(nodeID: "node", input: verify)
        let writes = await transport.writes
        let write = try #require(writes.first)
        #expect(write.url?.path == "/im/v1/nodes/node/setup/sealed")
        let body = try #require(write.httpBody)
        #expect(!String(decoding: body, as: UTF8.self).contains("marker"))
        let json = try JSONDecoder().decode(JSONValue.self, from: body)
        #expect(json["input"]["usage_revision"] == .string("uses"))
        #expect(json["input"]["models"].agentArray.first?["original_name"] == .string("team/kept"))
        #expect(json["input"]["replacements"] == .array([.object(["from": .string("team/old"), "to": .string("team/kept")])]))
    }

    @Test func modelKeySealedAndNoPlaintextRetryAfterTimeoutOrCapabilityLoss() async throws {
        let client = try await client()
        let verify = ModelServiceSetupInput(action: .verify_save, operation_id: "op", revision: "r1",
            display_name: "团队模型", base_url: "https://example.test/v1",
            models: [.init(id: "m", context_window: 128000, input: ["text", "image"], reasoning_efforts: .map(["high":"hi","off":nil]))],
            api_key: "marker")
        _ = try await client.modelServices(nodeID: "node", input: verify)
        await transport.set(policy: "compatible", target: sealedTarget, timeout: true)
        await #expect(throws: URLError.self) { try await client.modelServices(nodeID: "node", input: discover) }
        let writes = await transport.writes
        #expect(writes.count == 2)
        for write in writes {
            #expect(write.url?.path == "/im/v1/nodes/node/setup/sealed")
            let body = try #require(write.httpBody)
            #expect(!String(decoding: body, as: UTF8.self).contains("marker"))
            let json = try JSONDecoder().decode(JSONValue.self, from: body)
            #expect(json["input"]["api_key"] == .null)
            var aad = try #require(json["submission"].objectValue)
            let envelope = try #require(aad["envelope"])
            aad["envelope"] = nil
            aad["input"] = json["input"]
            aad["node_id"] = .string("node")
            aad["owner_id"] = .string("test")
            aad["purpose"] = .string("model")
            if json["input"]["action"] == .string("verify_save") { #expect(aad["operation_id"] == .string("op")) }
            try verifyEnvelope(envelope, aad: aad, purpose: .model)
        }
        let reopened = try await self.client()
        for policy in ["compatible", nil] {
            await transport.set(policy: policy, target: legacyTarget)
            await #expect(throws: NodeCredentialError.self) { try await reopened.modelServices(nodeID: "node", input: discover) }
        }
        #expect(await transport.writes.count == 2)
        _ = try await reopened.modelServices(nodeID: "node", input: .init(action: .confirm_save, operation_id: "op"))
        #expect(await transport.writes.last?.url?.path == "/im/v1/nodes/node/setup")
    }

    @Test func feishuCreateReplaceAndKeepUseBoundResourceRevision() async throws {
        let client = try await client()
        let created = try await client.saveFeishu(agentID: "a", nodeID: "node", baseline: nil,
            enabled: true, appID: "cli_test", secret: "marker")
        _ = try await client.saveFeishu(agentID: "a", nodeID: "node", baseline: created,
            enabled: true, appID: "cli_test", secret: "marker")
        let writes = await transport.writes
        #expect(writes.map { $0.url!.path } == ["/im/v1/agents/a/channels/sealed", "/im/v1/agents/a/channels/ch/sealed"])
        for (index, write) in writes.enumerated() {
            let data = try #require(write.httpBody)
            #expect(!String(decoding: data, as: UTF8.self).contains("marker"))
            let body = try JSONDecoder().decode(JSONValue.self, from: data)
            let credentials = body["credentials"]
            #expect(credentials["mode"] == .string("sealed"))
            #expect(credentials["credential_revision"].intValue == index + 1)
            if index == 0 { #expect(UUID(uuidString: credentials["channel_id"].stringValue ?? "") != nil) }
            else {
                #expect(credentials["channel_id"] == .string("ch"))
                #expect(body["channel_revision"] == .number(3))
            }
            try verifyEnvelope(credentials["envelope"], aad: [
                "version": .number(2), "purpose": .string("channel"), "provider": .string("feishu"),
                "agent_id": .string("a"), "owner_id": .string("test"), "node_id": .string("node"),
                "key_id": credentials["key_id"], "channel_id": credentials["channel_id"],
                "credential_revision": credentials["credential_revision"], "config": body["config"],
            ], purpose: .channel)
        }
        await transport.set(policy: "compatible", target: legacyTarget)
        await #expect(throws: NodeCredentialError.self) {
            try await client.saveFeishu(agentID: "a", nodeID: "node", baseline: created,
                enabled: true, appID: "cli_test", secret: "marker")
        }
        _ = try await client.saveFeishu(agentID: "a", nodeID: "node", baseline: created,
            enabled: false, appID: "cli_test", secret: nil)
        #expect(await transport.writes.count == 3)
        let last = try #require(await transport.writes.last)
        #expect(last.url?.path == "/im/v1/agents/a/channels/ch")
        let data = try #require(last.httpBody)
        #expect(try JSONDecoder().decode(JSONValue.self, from: data)["credentials"] == .object(["mode":.string("keep")]))
    }

    @Test func compatibilityRequiresConfirmedOldServerOrExplicitLegacyNode() async throws {
        let client = try await client()
        for policy in [nil, "compatible"] {
            await transport.set(policy: policy, target: legacyTarget)
            _ = try await client.modelServices(nodeID: "node", input: discover)
            let write = try #require(await transport.writes.last)
            #expect(write.url?.path == "/im/v1/nodes/node/setup")
            #expect(try JSONDecoder().decode(JSONValue.self, from: #require(write.httpBody))["api_key"] == .string("marker"))
        }
        await transport.set(policy: "sealed-only", target: legacyTarget)
        await #expect(throws: NodeCredentialError.self) { try await client.modelServices(nodeID: "node", input: discover) }
        await transport.set(policy: nil, target: legacyTarget)
        await #expect(throws: NodeCredentialError.self) { try await client.modelServices(nodeID: "node", input: discover) }
        #expect(await transport.writes.count == 2)
    }

    @Test func mismatchedTargetsAndUnknownPolicyNeverSubmit() async throws {
        let client = try await client()
        for target in ["{}", sealedTarget.replacingOccurrences(of: "test", with: "other"),
                       sealedTarget.replacingOccurrences(of: #""node""#, with: #""other""#),
                       sealedTarget.replacingOccurrences(of: "sha256:", with: "sha256:x")] {
            await transport.set(policy: "compatible", target: target)
            await #expect(throws: NodeCredentialError.self) { try await client.modelServices(nodeID: "node", input: discover) }
        }
        await transport.set(policy: "unknown", target: legacyTarget)
        await #expect(throws: NodeCredentialError.self) { try await client.modelServices(nodeID: "node", input: discover) }
        #expect(await transport.writes.isEmpty)
    }

    private func verifyEnvelope(_ envelope: JSONValue, aad: [String: JSONValue], purpose: NodeCredentialPurpose) throws {
        #expect(envelope["version"] == .number(2))
        func field(_ name: String) throws -> Data {
            let value = try #require(envelope[name].stringValue)
            return try #require(Data(base64Encoded: value))
        }
        let recipient = try Curve25519.KeyAgreement.PrivateKey(rawRepresentation: Data(repeating: 5, count: 32))
        let sender = try Curve25519.KeyAgreement.PublicKey(rawRepresentation: field("ephemeral_public_key"))
        let shared = try recipient.sharedSecretFromKeyAgreement(with: sender)
        let key = try shared.hkdfDerivedSymmetricKey(using: SHA256.self, salt: field("salt"),
            sharedInfo: Data("crewden/node-secret/v1/\(purpose.rawValue)".utf8), outputByteCount: 32)
        let box = try AES.GCM.SealedBox(combined: field("nonce") + field("ciphertext"))
        let data = try AES.GCM.open(box, using: key, authenticating: CredentialHandoffCrypto.canonicalJSON(aad))
        let name = purpose == .model ? "api_key" : "app_secret"
        #expect(try JSONDecoder().decode([String:String].self, from: data) == [name:"marker"])

        // Independent Node crypto + sortedJsonUtf8 fixtures for the same binding and synthetic key pair.
        if aad["operation_id"] == .string("op") || aad["channel_id"] == .string("ch") {
            let fixed = try CredentialHandoffCrypto.seal(nodePublicKeyBase64: recipient.publicKey.rawRepresentation.base64EncodedString(),
                values: [name:"marker"], aad: aad, purpose: purpose,
                ephemeralPrivateKey: .init(rawRepresentation: Data(repeating: 8, count: 32)),
                salt: Data(repeating: 1, count: 32), nonce: Data(repeating: 2, count: 12))
            #expect(fixed.ciphertext == (purpose == .model ? "n2xC03geVYqFCHZfUf8pWkadWHQnGvNtL4ZUI2RA3HSGXMPj" : "5RVThzDz4rtTqLT46lqPGYXy/nbP6Mt8YZ8T+chHYtc6dy52RuQu"))
        }
    }
}
