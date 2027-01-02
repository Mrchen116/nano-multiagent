import XCTest
@testable import NanoIM

final class AgentStatusParityTests: XCTestCase {
    private struct StatusVector: Decodable {
        struct Input: Decodable {
            let node_status: String?
            let health_state: String?
            let lifecycle_disabled: Bool?
            let lifecycle_stopping: Bool?
            let is_deleted: Bool?
            let runtime_unavailable: Bool?
        }

        struct Expected: Decodable {
            let display_status: String
            let avatar_dot: String?
            let device_status: String
        }

        let name: String
        let input: Input
        let expected: Expected
    }

    private func withLocale<T>(_ locale: String, _ body: () throws -> T) rethrows -> T {
        try AppLocaleOverride.$current.withValue(locale, operation: body)
    }

    func testSharedGoldenAgentStatusVectorsMatchCanonicalSwiftResolver() throws {
        let url = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "agent-status-vectors", withExtension: "json"),
            "Expected agent-status-vectors.json symlink in NanoIMTests bundle"
        )
        let vectors = try JSONDecoder().decode([StatusVector].self, from: Data(contentsOf: url))
        XCTAssertGreaterThanOrEqual(vectors.count, 10)

        for vector in vectors {
            let display = resolveAgentDisplayStatus(
                nodeStatus: vector.input.node_status,
                healthState: vector.input.health_state,
                lifecycleDisabled: vector.input.lifecycle_disabled ?? false,
                lifecycleStopping: vector.input.lifecycle_stopping ?? false,
                isDeleted: vector.input.is_deleted ?? false,
                runtimeUnavailable: vector.input.runtime_unavailable ?? false
            )
            let dot = resolveAgentAvatarDot(display)
            let device = resolveDeviceConnectivity(vector.input.node_status)

            XCTAssertEqual(display.rawValue, vector.expected.display_status, "display_status mismatch for: \(vector.name)")
            XCTAssertEqual(dot?.rawValue, vector.expected.avatar_dot, "avatar_dot mismatch for: \(vector.name)")
            XCTAssertEqual(device.rawValue, vector.expected.device_status, "device_status mismatch for: \(vector.name)")

            if vector.input.is_deleted != true {
                let contact = Contact(
                    user_id: "u-agent",
                    kind: "agent",
                    display_name: "Bot",
                    agent_id: "agent-1",
                    status: vector.input.node_status,
                    health: vector.input.health_state.map { AgentHealthSummary(state: $0) },
                    lifecycle_disabled: vector.input.lifecycle_disabled,
                    lifecycle_stopping: vector.input.lifecycle_stopping,
                    runtime_unavailable: vector.input.runtime_unavailable
                )
                XCTAssertEqual(contact.displayStatus.rawValue, vector.expected.display_status, "Contact.displayStatus for: \(vector.name)")
                XCTAssertEqual(contact.avatarDotStatus?.rawValue, vector.expected.avatar_dot, "Contact.avatarDotStatus for: \(vector.name)")
                XCTAssertEqual(contact.presenceStatus?.rawValue, vector.expected.avatar_dot, "Contact.presenceStatus for: \(vector.name)")
                XCTAssertEqual(contact.deviceConnectivity.rawValue, vector.expected.device_status, "Contact.deviceConnectivity for: \(vector.name)")
            }
        }
    }

    func testDeriveAgentLifecycleFlagsDistinguishesStoppingFromConfirmedDisabled() {
        let enabled = deriveAgentLifecycleFlags(desired: "enabled", observed: "enabled", revision: 1, appliedRevision: 1)
        XCTAssertEqual(enabled.disabled, false)
        XCTAssertEqual(enabled.stopping, false)

        let stopping = deriveAgentLifecycleFlags(desired: "disabled", observed: "stopping", revision: 2, appliedRevision: 1)
        XCTAssertEqual(stopping.disabled, false)
        XCTAssertEqual(stopping.stopping, true)

        let staleObservedDisabled = deriveAgentLifecycleFlags(desired: "disabled", observed: "disabled", revision: 3, appliedRevision: 2)
        XCTAssertEqual(staleObservedDisabled.disabled, false)
        XCTAssertEqual(staleObservedDisabled.stopping, true)

        let stopUnconfirmed = deriveAgentLifecycleFlags(desired: "disabled", observed: "stop_unconfirmed", revision: 2, appliedRevision: 1)
        XCTAssertEqual(stopUnconfirmed.disabled, false)
        XCTAssertEqual(stopUnconfirmed.stopping, true)

        let confirmed = deriveAgentLifecycleFlags(desired: "disabled", observed: "disabled", revision: 2, appliedRevision: 2)
        XCTAssertEqual(confirmed.disabled, true)
        XCTAssertEqual(confirmed.stopping, false)
    }

    func testContactApplyingStatusEventHandlesDegradedUnavailableStoppingDisabledAndReenable() {
        let base = Contact(
            user_id: "u-agent-1",
            kind: "agent",
            display_name: "Ops Bot",
            agent_id: "ops-bot",
            node_name: "MacBook",
            status: "online",
            health: AgentHealthSummary(state: "healthy"),
            lifecycle_disabled: false
        )
        XCTAssertEqual(base.displayStatus, .online)
        XCTAssertEqual(base.avatarDotStatus, .online)

        // 1. Runtime health degraded on online node -> degraded dot & status
        let degradedHealth = base.applyingStatusEvent([
            "agent_id": .string("ops-bot"),
            "status": .string("online"),
            "health": .object(["state": .string("degraded"), "failure_category": .string("rate_limited")]),
        ])
        XCTAssertEqual(degradedHealth.displayStatus, .degraded)
        XCTAssertEqual(degradedHealth.avatarDotStatus, .degraded)
        XCTAssertEqual(degradedHealth.deviceConnectivity, .online)

        // 2. Node itself becomes degraded -> agent offline, device degraded
        let degradedNode = degradedHealth.applyingStatusEvent([
            "agent_id": .string("ops-bot"),
            "status": .string("degraded"),
        ])
        XCTAssertEqual(degradedNode.displayStatus, .offline)
        XCTAssertEqual(degradedNode.avatarDotStatus, .offline)
        XCTAssertEqual(degradedNode.deviceConnectivity, .degraded)

        // 3. PA runtime_unavailable on online node -> offline agent, online device
        let unavailable = base.applyingStatusEvent([
            "agent_id": .string("ops-bot"),
            "status": .string("online"),
            "runtime_unavailable": .bool(true),
        ])
        XCTAssertEqual(unavailable.displayStatus, .offline)
        XCTAssertEqual(unavailable.avatarDotStatus, .offline)
        XCTAssertEqual(unavailable.deviceConnectivity, .online)

        let recoveredRuntime = unavailable.applyingStatusEvent([
            "agent_id": .string("ops-bot"),
            "runtime_unavailable": .bool(false),
        ])
        XCTAssertEqual(recoveredRuntime.displayStatus, .online)
        XCTAssertEqual(recoveredRuntime.avatarDotStatus, .online)

        // 4. Lifecycle stopping -> immediately extinguishes green dot, not yet confirmed disabled
        let stopping = base.applyingStatusEvent([
            "agent_id": .string("ops-bot"),
            "desired": .string("disabled"),
            "observed": .string("stopping"),
            "revision": .number(4),
            "applied_revision": .number(3),
        ])
        XCTAssertEqual(stopping.lifecycle_disabled, false)
        XCTAssertEqual(stopping.lifecycle_stopping, true)
        XCTAssertEqual(stopping.displayStatus, .stopping)
        XCTAssertNil(stopping.avatarDotStatus)
        XCTAssertEqual(stopping.deviceConnectivity, .online)

        // 5. Lifecycle confirmed disabled -> disabled, no dot, device still online
        let disabled = stopping.applyingStatusEvent([
            "agent_id": .string("ops-bot"),
            "desired": .string("disabled"),
            "observed": .string("disabled"),
            "revision": .number(4),
            "applied_revision": .number(4),
        ])
        XCTAssertEqual(disabled.lifecycle_disabled, true)
        XCTAssertEqual(disabled.lifecycle_stopping, false)
        XCTAssertEqual(disabled.displayStatus, .disabled)
        XCTAssertNil(disabled.avatarDotStatus)
        XCTAssertEqual(disabled.deviceConnectivity, .online)

        // 6. Lifecycle disabled -> enabled restores online green dot
        let reenabled = disabled.applyingStatusEvent([
            "agent_id": .string("ops-bot"),
            "desired": .string("enabled"),
            "observed": .string("enabled"),
            "revision": .number(5),
            "applied_revision": .number(5),
        ])
        XCTAssertEqual(reenabled.lifecycle_disabled, false)
        XCTAssertEqual(reenabled.lifecycle_stopping, false)
        XCTAssertEqual(reenabled.displayStatus, .online)
        XCTAssertEqual(reenabled.avatarDotStatus, .online)
    }

    func testActivityHeadlinePrioritizesDisabledStoppingOfflineAndDegradedOverIdle() throws {
        func decodePage(_ json: String) throws -> AgentActivityPage {
            try JSONDecoder().decode(AgentActivityPage.self, from: Data(json.utf8))
        }

        try withLocale("zh") {
            let disabled = try decodePage(#"{"revision":1,"node_connection_state":"online","record_sync_state":"current","main_execution":"idle","latest_tool":null,"running_count":0,"waiting_permission_count":0,"sessions":[],"next_cursor":null,"lifecycle_disabled":true}"#)
            XCTAssertEqual(AgentActivityPresentation.headline(for: disabled), "已停用")

            let stopping = try decodePage(#"{"revision":2,"node_connection_state":"online","record_sync_state":"current","main_execution":"idle","latest_tool":null,"running_count":0,"waiting_permission_count":0,"sessions":[],"next_cursor":null,"lifecycle_stopping":true}"#)
            XCTAssertEqual(AgentActivityPresentation.headline(for: stopping), "正在停用")

            let degraded = try decodePage(#"{"revision":3,"node_connection_state":"online","record_sync_state":"current","main_execution":"idle","latest_tool":null,"running_count":0,"waiting_permission_count":0,"sessions":[],"next_cursor":null,"health":{"state":"degraded"}}"#)
            XCTAssertEqual(AgentActivityPresentation.headline(for: degraded), "运行异常")

            let degradedRetrying = try decodePage(#"{"revision":3,"node_connection_state":"online","record_sync_state":"current","main_execution":"running","latest_tool":null,"running_count":0,"waiting_permission_count":0,"sessions":[],"next_cursor":null,"health":{"state":"degraded"},"progress":{"session_id":"s1","turn_id":"t2","phase":"retrying","since_ms":1000,"server_ms":8000,"quiet":false,"retry":{"segment_id":"1","started_ms":1000,"retry_count":1,"last_retry_ms":6000,"reason":"timeout"}}}"#)
            XCTAssertEqual(AgentActivityPresentation.headline(for: degradedRetrying), "正在重试")

            let degradedQuietOnly = try decodePage(#"{"revision":3,"node_connection_state":"online","record_sync_state":"current","main_execution":"running","latest_tool":null,"running_count":0,"waiting_permission_count":0,"sessions":[],"next_cursor":null,"health":{"state":"degraded"},"progress":{"session_id":"s1","turn_id":"t2","phase":"waiting","since_ms":1000,"server_ms":8000,"quiet":true}}"#)
            XCTAssertEqual(AgentActivityPresentation.headline(for: degradedQuietOnly), "运行异常")

            let offlineDegraded = try decodePage(#"{"revision":4,"node_connection_state":"offline","record_sync_state":"unknown","main_execution":"idle","latest_tool":null,"running_count":null,"waiting_permission_count":null,"sessions":[],"next_cursor":null,"health":{"state":"degraded"}}"#)
            XCTAssertEqual(AgentActivityPresentation.headline(for: offlineDegraded), "节点离线，暂时看不到近况")
        }
    }

    func testWorkHeaderStatusPrioritizesDisabledStoppingOfflineAndDegraded() {
        let runningChild = AgentWorkSession(
            session_id: "child-1", scope: "worker", job_id: nil, trigger: nil,
            parent_session_id: "main", parent_tool_call_id: nil, child_agent_id: nil,
            description: "Worker", title: nil, status: "running"
        )
        var page = AgentWorkPage(
            root_agent_id: "a1", main_session_id: "main", revision: 1,
            node_connection_state: "online", main_execution: "idle",
            record_sync_state: "current", latest_main_usage: nil,
            other_executions: [runningChild], control_items: nil,
            turns: [], next_cursor: nil, next_turn_id: nil,
            catalog: nil, timeline: nil, next_turn_seq: nil, execution_links_revision: nil
        )

        withLocale("zh") {
            page.lifecycle_disabled = true
            XCTAssertEqual(AgentWorkPresentation.headerStatus(root: page, online: true), "已停用")

            page.lifecycle_disabled = false
            page.lifecycle_stopping = true
            XCTAssertEqual(AgentWorkPresentation.headerStatus(root: page, online: true), "正在停用")

            page.lifecycle_stopping = false
            page.health = AgentHealthSummary(state: "degraded")
            XCTAssertEqual(AgentWorkPresentation.headerStatus(root: page, online: true), "运行异常")
            XCTAssertEqual(AgentWorkPresentation.headerStatus(root: page, online: false), "离线")
        }
    }

    func testLifecycleChatNoticeDistinguishesStoppingFromConfirmedDisabled() {
        withLocale("zh") {
            let stopping = AgentLifecycleSnapshot(
                agent_id: "a1",
                desired: "disabled",
                revision: 2,
                applied_revision: 1,
                observed: "stopping",
                error_code: nil,
                error_detail: nil
            )
            let stoppingContent = AgentLifecycleChatNoticePresentation.content(agentName: "Ops", isDeleted: false, state: stopping)
            XCTAssertEqual(stoppingContent?.title, "Ops · 正在停用")
            XCTAssertEqual(stoppingContent?.body, "新消息会保留，但该 Agent 暂不处理。")

            let disabled = AgentLifecycleSnapshot(
                agent_id: "a1",
                desired: "disabled",
                revision: 2,
                applied_revision: 2,
                observed: "disabled",
                error_code: nil,
                error_detail: nil
            )
            let disabledContent = AgentLifecycleChatNoticePresentation.content(agentName: "Ops", isDeleted: false, state: disabled)
            XCTAssertEqual(disabledContent?.title, "Ops · 已停用")
            XCTAssertEqual(disabledContent?.body, "新消息会保留，但该 Agent 不会处理。")

            let enabled = AgentLifecycleSnapshot(
                agent_id: "a1",
                desired: "enabled",
                revision: 3,
                applied_revision: 3,
                observed: "enabled",
                error_code: nil,
                error_detail: nil
            )
            XCTAssertNil(AgentLifecycleChatNoticePresentation.content(agentName: "Ops", isDeleted: false, state: enabled))

            let deleted = AgentLifecycleChatNoticePresentation.content(agentName: "Ops", isDeleted: true, state: nil)
            XCTAssertEqual(deleted?.title, "Ops · Agent 已删除")
            XCTAssertEqual(deleted?.body, "历史消息保留为只读，不再处理新消息。")
        }
    }

    func testDeviceConnectivityAttributionAndDisplayStatusHelpers() {
        withLocale("zh") {
            XCTAssertEqual(deviceConnectivityAttribution(nodeName: "MacBook", status: .online), "MacBook · 设备在线")
            XCTAssertEqual(deviceConnectivityAttribution(nodeName: "MacBook", status: .degraded), "MacBook · 设备异常")
            XCTAssertEqual(deviceConnectivityAttribution(nodeName: "MacBook", status: .offline), "MacBook · 设备离线")
            XCTAssertEqual(deviceConnectivityAttribution(nodeName: nil, status: .online), "设备在线")
            XCTAssertNil(deviceConnectivityAttribution(nodeName: nil, status: .unknown))

            for status in AgentDisplayStatusContract.allCases {
                XCTAssertFalse(agentDisplayStatusLabel(status).isEmpty)
            }
            XCTAssertNil(agentDisplayStatusDotColor(.disabled))
            XCTAssertNil(agentDisplayStatusDotColor(.stopping))
            XCTAssertNil(agentDisplayStatusDotColor(.deleted))
            XCTAssertNotNil(agentDisplayStatusDotColor(.online))
            XCTAssertNotNil(agentDisplayStatusDotColor(.degraded))
            XCTAssertNotNil(agentDisplayStatusDotColor(.offline))
        }
    }

    @MainActor
    func testChatStoreAndContactDirectorySyncStatusAndLifecycleEventsIdentically() async throws {
        let origin = URL(string: "https://im.example.test")!
        let user = AuthUser(
            id: "u-self", username: "self", display_name: "Self", owner_id: "acct-1",
            locale: "en", membership_status: "active", is_company_admin: false,
            owned_node_ids: [], created_at: "now"
        )
        let loginResponse = try TokenPair(access_token: "token", refresh_token: "refresh", user: user).responseFixture()
        let pageResponse = Data(#"{"items":[{"user_id":"u-ag-1","kind":"agent","display_name":"Ops Bot","agent_id":"ops-bot","node_name":"MacBook","status":"online","health":{"state":"healthy"},"work_mode":"global","lifecycle_disabled":false}],"next_cursor":null}"#.utf8)
        let transport = StatusFixtureTransport(login: loginResponse, contactsPage: pageResponse)
        let session = Session(baseURL: origin, transport: transport, credentials: DiscardingCredentials())
        _ = try await session.login(username: "self", password: "fixture")
        let client = IMClient(baseURL: origin, session: session)

        let directory = ContactDirectoryPages(allPages: true)
        await directory.reload(client, kind: "agent", search: "")
        let store = ChatStore(client: client, user: user)
        await store.directory.loadAgentHealthContacts()

        XCTAssertEqual(store.directory.agentDisplayStatus(for: "ops-bot"), AgentDisplayStatusContract.online)
        XCTAssertEqual(store.directory.agentAvatarDot(for: "ops-bot"), AgentPresenceDot.online)
        XCTAssertEqual(directory.items.first?.displayStatus, .online)

        let stoppingEvent: JSONValue = .object([
            "agent_id": .string("ops-bot"),
            "desired": .string("disabled"),
            "observed": .string("stopping"),
            "revision": .number(2),
            "applied_revision": .number(1),
        ])
        store.directory.applyAgentStatusEvent(stoppingEvent)
        directory.applyStatus(stoppingEvent)
        XCTAssertEqual(store.directory.agentDisplayStatus(for: "ops-bot"), AgentDisplayStatusContract.stopping)
        XCTAssertNil(store.directory.agentAvatarDot(for: "ops-bot"))
        XCTAssertEqual(directory.items.first?.displayStatus, .stopping)
        XCTAssertNil(directory.items.first?.avatarDotStatus)

        let disabledEvent: JSONValue = .object([
            "agent_id": .string("ops-bot"),
            "desired": .string("disabled"),
            "observed": .string("disabled"),
            "revision": .number(2),
            "applied_revision": .number(2),
        ])
        store.directory.applyAgentStatusEvent(disabledEvent)
        directory.applyStatus(disabledEvent)
        XCTAssertEqual(store.directory.agentDisplayStatus(for: "ops-bot"), AgentDisplayStatusContract.disabled)
        XCTAssertNil(store.directory.agentAvatarDot(for: "ops-bot"))
        XCTAssertEqual(directory.items.first?.displayStatus, .disabled)

        let reenabledEvent: JSONValue = .object([
            "agent_id": .string("ops-bot"),
            "desired": .string("enabled"),
            "observed": .string("enabled"),
            "revision": .number(3),
            "applied_revision": .number(3),
        ])
        store.directory.applyAgentStatusEvent(reenabledEvent)
        directory.applyStatus(reenabledEvent)
        XCTAssertEqual(store.directory.agentDisplayStatus(for: "ops-bot"), AgentDisplayStatusContract.online)
        XCTAssertEqual(store.directory.agentAvatarDot(for: "ops-bot"), AgentPresenceDot.online)
        XCTAssertEqual(directory.items.first?.displayStatus, .online)

        let degradedEvent: JSONValue = .object([
            "agent_id": .string("ops-bot"),
            "status": .string("online"),
            "health": .object(["state": .string("degraded")]),
        ])
        store.directory.applyAgentStatusEvent(degradedEvent)
        directory.applyStatus(degradedEvent)
        XCTAssertEqual(store.directory.agentDisplayStatus(for: "ops-bot"), AgentDisplayStatusContract.degraded)
        XCTAssertEqual(store.directory.agentAvatarDot(for: "ops-bot"), AgentPresenceDot.degraded)
        XCTAssertEqual(directory.items.first?.displayStatus, .degraded)

        let unavailableEvent: JSONValue = .object([
            "agent_id": .string("ops-bot"),
            "status": .string("online"),
            "runtime_unavailable": .bool(true),
        ])
        store.directory.applyAgentStatusEvent(unavailableEvent)
        directory.applyStatus(unavailableEvent)
        XCTAssertEqual(store.directory.agentDisplayStatus(for: "ops-bot"), AgentDisplayStatusContract.offline)
        XCTAssertEqual(store.directory.agentAvatarDot(for: "ops-bot"), AgentPresenceDot.offline)
        XCTAssertEqual(directory.items.first?.displayStatus, .offline)
    }

    func testLifecycleSnapshotIsOlderThanPreventsSameRevisionStoppingDowngrade() {
        let confirmed = AgentLifecycleSnapshot(
            agent_id: "e2e-global",
            desired: "disabled",
            revision: 4,
            applied_revision: 4,
            observed: "disabled",
            error_code: nil,
            error_detail: nil
        )
        let httpStoppingReceipt = AgentLifecycleSnapshot(
            agent_id: "e2e-global",
            desired: "disabled",
            revision: 4,
            applied_revision: 3,
            observed: "stopping",
            error_code: nil,
            error_detail: nil
        )
        XCTAssertTrue(httpStoppingReceipt.isOlderThan(confirmed))
        XCTAssertFalse(confirmed.isOlderThan(httpStoppingReceipt))
    }

    func testAgentDeletionViewDecodesRequiresStopStoppingStateFailureStageAndUpgradeReason() throws {
        let runningPayload = Data(#"""
        {
          "agent_id": "pa-1",
          "eligible": true,
          "requires_stop": true,
          "revision": 3,
          "profile_version": 2,
          "workspace": { "path": "/Users/owner/pa-1", "witness": "w-1" }
        }
        """#.utf8)
        let running = try JSONDecoder().decode(AgentDeletionSnapshot.self, from: runningPayload)
        XCTAssertTrue(running.eligible)
        XCTAssertEqual(running.requires_stop, true)
        XCTAssertEqual(running.workspace?.path, "/Users/owner/pa-1")

        let stoppingFailedPayload = Data(#"""
        {
          "agent_id": "pa-1",
          "eligible": false,
          "revision": 4,
          "profile_version": 2,
          "operation": {
            "operation_id": "op-1",
            "state": "failed",
            "failure_stage": "stop",
            "delete_workspace": false,
            "error_code": "stop_failed",
            "error_detail": "timed out"
          }
        }
        """#.utf8)
        let failed = try JSONDecoder().decode(AgentDeletionSnapshot.self, from: stoppingFailedPayload)
        XCTAssertEqual(failed.operation?.state, "failed")
        XCTAssertEqual(failed.operation?.failure_stage, "stop")

        let upgradePayload = Data(#"""
        {
          "agent_id": "pa-1",
          "eligible": false,
          "reason": "node_upgrade_required",
          "revision": 3,
          "profile_version": 2
        }
        """#.utf8)
        let upgrade = try JSONDecoder().decode(AgentDeletionSnapshot.self, from: upgradePayload)
        XCTAssertFalse(upgrade.eligible)
        XCTAssertEqual(upgrade.reason, "node_upgrade_required")
    }
}

private actor StatusFixtureTransport: HTTPTransport {
    let login: Data
    let contactsPage: Data

    init(login: Data, contactsPage: Data) {
        self.login = login
        self.contactsPage = contactsPage
    }

    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let url = try XCTUnwrap(request.url)
        let path = url.path
        let body: Data
        if path.hasSuffix("/auth/login") {
            body = login
        } else if path.hasSuffix("/contacts") {
            body = contactsPage
        } else {
            body = Data("{}".utf8)
        }
        let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
        return (body, response)
    }
}
