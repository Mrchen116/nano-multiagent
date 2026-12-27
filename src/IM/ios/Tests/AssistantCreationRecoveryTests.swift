import XCTest
@testable import NanoIM

final class AssistantCreationRecoveryTests: XCTestCase {
    func testNewAssistantDefaultsToNativeAndResumeDefersToPendingOperation() {
        var draft = AssistantCreationDraft(nodeID: "old")
        XCTAssertEqual(draft.submission(for: .init())["execution_mode"], .string("native"))
        draft.executionMode = .super
        XCTAssertEqual(draft.submission(for: .init())["execution_mode"], .string("super"))
        XCTAssertNil(draft.submission(for: pending())["execution_mode"])
    }

    private func pending(avatar: Int? = 4) -> NativePersonalAgentState {
        .init(binding: .init(agent_id: "pa", display_name: "研究助手", status: "pending", node_id: "old",
                             avatar_variant: avatar, collaboration_scope: "owner_only"),
              creation: .object(["request_key": .string("old-key")]))
    }

    func testSwitchingAPendingAssistantKeepsIdentityAndRetriesTheReplacementKey() throws {
        let devices = AssistantOnboarding(nodes: [
            .init(node_id: "old", node_name: "Old", alias: nil, status: "offline"),
            .init(node_id: "new", node_name: "New", alias: nil, status: "online")
        ], install: .init(available: false, command: ""))
        let personal = pending()
        var draft = AssistantCreationDraft(requestKey: "old-key")
        draft.selectAvailableComputer(devices, binding: personal.binding)
        XCTAssertEqual(draft.nodeID, "old")
        draft.nodeID = "new"
        draft.selectAvailableComputer(devices, binding: personal.binding)
        let request = draft.submission(for: personal)
        XCTAssertEqual(request["node_id"], .string("new"))
        XCTAssertNotEqual(draft.requestKey, "old-key")
        XCTAssertEqual(request["request_key"], .string(draft.requestKey))
        XCTAssertEqual(request["display_name"], .string("研究助手"))
        XCTAssertEqual(request["collaboration_scope"], .string("owner_only"))
        XCTAssertEqual(request["avatar_variant"], .number(4))
        XCTAssertEqual(draft.submission(for: personal), request)
        XCTAssertEqual(draft.submission(for: .init()), request)
    }

    func testResumingOnOriginalNodeUsesTheServerKeyAndDoesNotInventAnAvatar() {
        var draft = AssistantCreationDraft(nodeID: "old", variant: 17, requestKey: "other-device")
        let request = draft.submission(for: pending(avatar: nil))
        XCTAssertEqual(request["request_key"], .string("old-key"))
        XCTAssertNil(request["avatar_variant"])
    }

    func testRetryOfOwnStrandedDraftKeepsLocallySelectedAvatarWhenServerHasNone() {
        var draft = AssistantCreationDraft(nodeID: "new", variant: 7, requestKey: "old-key")
        let personal = pending(avatar: nil)
        let first = draft.submission(for: personal)
        XCTAssertEqual(first["avatar_variant"], .number(7))
        XCTAssertEqual(draft.submission(for: personal), first)
    }

    func testPresenceOverridesAnOlderInFlightDirectoryReadAndTransientFailureKeepsRows() {
        var directory = CreationNodeDirectory()
        let old = AgentNode(node_id: "pc", owner_id: "owner", node_name: "PC", status: "offline")
        directory.beginRead()
        directory.updateStatus(id: "pc", status: "online")
        directory.finishRead([old])
        XCTAssertEqual(directory.nodes.first?.status, "online")
        directory.beginRead()
        directory.failedRead(URLError(.networkConnectionLost))
        XCTAssertEqual(directory.nodes.first?.status, "online")
        directory.beginRead()
        directory.failedRead(APIError(status: 403, detail: "access revoked"))
        XCTAssertTrue(directory.nodes.isEmpty)
    }

    func testCatalogReconnectPreservesDraftAndExplicitDisabledOptions() {
        var draft = AgentDraft()
        draft.display_name = "Draft"
        draft.initial_role = "Existing role"
        let dream = AgentFeature(key: "dreaming", label_i18n: "dreaming", help_i18n: "", default_on: true,
                                 available: true, requires: .init(features: [], tools: [], skills: []))
        let catalog = AgentCapabilities(node_id: "pc", models: [.init(name: "model")], skills: [.init(name: "charts")],
                                       tools: [.init(name: "bash", default_on: true)], features: [dream])
        draft.applyCreationCapabilities(catalog, preserveSelection: false)
        XCTAssertEqual(draft.features["dreaming"], true)
        draft.features["dreaming"] = false
        draft.tool_allowlist = []
        draft.skills = ["charts"]
        draft.default_model = "model"
        draft.applyCreationCapabilities(catalog, preserveSelection: true)
        XCTAssertEqual(draft.display_name, "Draft")
        XCTAssertEqual(draft.initial_role, "Existing role")
        XCTAssertEqual(draft.default_model, "model")
        XCTAssertEqual(draft.features["dreaming"], false)
        XCTAssertEqual(draft.tool_allowlist, [])
        XCTAssertEqual(draft.skills, ["charts"])
    }
}

extension AssistantCreationRecoveryTests {
    func testSubscriptionCatalogSelectsReadyEngineAndRechecksItsOwnModels() {
        var draft = AgentDraft()
        var cli = WorkerRuntimeCatalogItem(runtime: "codex", enabled: true, available: true, ready_for_main: true,
                                           default_model: "x", models: [.init(id: "x", reasoning_efforts: ["high"])])
        var caps = AgentCapabilities(node_id: "air", models: [], skills: [], tools: [], features: [], main_runtimes: [cli])
        draft.applyCreationCapabilities(caps, preserveSelection: false)
        XCTAssertEqual(draft.main_runtime, "codex")
        draft.default_model = "x"
        draft.reasoning_effort = "high"
        draft.applyCreationCapabilities(caps, preserveSelection: true)
        XCTAssertEqual(draft.default_model, "x")
        XCTAssertEqual(draft.reasoning_effort, "high")
        caps.node_id = "mini"
        cli.models[0].reasoning_efforts = ["low"]
        caps.main_runtimes = [cli]
        draft.applyCreationCapabilities(caps, preserveSelection: false)
        XCTAssertEqual(draft.default_model, "x")
        XCTAssertEqual(draft.reasoning_effort, "")
        cli.runtime = "claude"
        caps.main_runtimes = [cli]
        draft.applyCreationCapabilities(caps, preserveSelection: false)
        XCTAssertEqual(draft.main_runtime, "claude")
        XCTAssertEqual(draft.default_model, "")
    }
}

extension AssistantCreationRecoveryTests {
    func testEditingRechecksOnlyChangedRuntimeChoicesOnCatalogRefresh() {
        let cli = WorkerRuntimeCatalogItem(runtime: "codex", enabled: true, available: true, ready_for_main: true,
                                           default_model: "x", models: [.init(id: "x", reasoning_efforts: ["medium"])])
        let caps = AgentCapabilities(node_id: "air", models: [], skills: [], tools: [], features: [], main_runtimes: [cli])
        var saved = AgentDraft()
        saved.default_model = "api"
        var draft = saved
        draft.display_name = "New name"
        draft.revalidateModel(in: caps, saved: saved)
        XCTAssertEqual(draft.default_model, "api")
        draft.switchMainRuntime(to: "codex")
        draft.default_model = "x"
        draft.reasoning_effort = "high"
        draft.revalidateModel(in: caps, saved: saved)
        XCTAssertEqual(draft.default_model, "x")
        XCTAssertEqual(draft.reasoning_effort, "")
        draft.default_model = "gone"
        var latest = saved
        latest.display_name = "Renamed on desktop"
        draft.rebaseUneditedFields(from: saved, onto: latest)
        draft.revalidateModel(in: caps, saved: latest)
        XCTAssertEqual(draft.display_name, "New name")
        XCTAssertEqual(draft.default_model, "")
        XCTAssertEqual(draft.main_runtime, "codex")
    }

    func testBuiltinModelIsConcreteAcrossCreationAndEngineChanges() {
        var caps = AgentCapabilities(node_id: "air", models: [.init(name: "a"), .init(name: "b")],
                                     skills: [], tools: [], platform_default_model: "b", features: [])
        var draft = AgentDraft()
        draft.applyCreationCapabilities(caps, preserveSelection: false)
        XCTAssertEqual(draft.default_model, "b")
        caps.platform_default_model = "a"
        draft.revalidateModel(in: caps)
        XCTAssertEqual(draft.default_model, "b")
        draft.switchMainRuntime(to: "codex")
        XCTAssertEqual(draft.default_model, "")
        draft.switchMainRuntime(to: "dsh")
        caps.platform_default_model = "missing"
        draft.revalidateModel(in: caps)
        XCTAssertEqual(draft.default_model, "a")

        var pa = AssistantCreationDraft(nodeID: "air")
        pa.reconcile(caps.runtimeCatalog, apiModels: ["a", "b"], preferred: "b")
        XCTAssertEqual(pa.submission(for: .init())["default_model"], .string("b"))
        pa.defaultModel = "a"
        pa.reconcile(caps.runtimeCatalog, apiModels: ["a", "b"], preferred: "b")
        XCTAssertEqual(pa.submission(for: .init())["default_model"], .string("a"))
        let request = pa.candidate(setupOperationID: "verified").request("verification")
        XCTAssertEqual(request["default_model"], .string("a"))
        XCTAssertEqual(request["setup_operation_id"], .string("verified"))
        pa.selectRuntime("codex")
        pa.reasoningEffort = "high"
        let cli = pa.candidate(setupOperationID: "verified").request("verification")
        XCTAssertEqual(cli["reasoning_effort"], .string("high"))
        XCTAssertNil(cli["setup_operation_id"])
    }

    func testPAOnANewComputerDropsInvalidRuntimeModelAndEffort() {
        var draft = AssistantCreationDraft(nodeID: "mini", name: "Atlas", mainRuntime: "codex", defaultModel: "x", reasoningEffort: "high")
        let cli = WorkerRuntimeCatalogItem(runtime: "claude", enabled: true, available: true, ready_for_main: true,
                                           default_model: "x", models: [.init(id: "x", reasoning_efforts: ["medium"])])
        let catalog = MainRuntimeCatalog(hasAPI: false, entries: [cli])
        XCTAssertFalse(catalog.allows("dsh"))
        draft.reconcile(catalog)
        XCTAssertEqual(draft.mainRuntime, "claude")
        XCTAssertEqual(draft.name, "Atlas")
        XCTAssertEqual(draft.defaultModel, "")
        XCTAssertEqual(draft.reasoningEffort, "")
        draft.defaultModel = "x"
        draft.reasoningEffort = "medium"
        draft.reconcile(catalog)
        let payload = draft.submission(for: .init(), teamDiscoveryEnabled: false)
        XCTAssertEqual(payload["main_runtime"], .string("claude"))
        XCTAssertEqual(payload["default_model"], .string("x"))
        XCTAssertEqual(payload["reasoning_effort"], .string("medium"))
        XCTAssertEqual(payload["collaboration_scope"], .string("owner_only"))
        draft.reasoningEffort = "high"
        draft.reconcile(catalog)
        XCTAssertEqual(draft.reasoningEffort, "")
        draft.reconcile(.init(hasAPI: true, entries: []))
        XCTAssertEqual(draft.mainRuntime, "dsh")
        XCTAssertEqual(draft.defaultModel, "")
        let unavailable = MainRuntimeCatalog(hasAPI: false, entries: [])
        XCTAssertFalse(unavailable.allows(unavailable.resolve("codex")))
    }

    func testPublicPendingRequestSurvivesSoloTransitionWithoutOverridingBinding() {
        var state = pending()
        state.binding?.collaboration_scope = "team"
        var draft = AssistantCreationDraft(nodeID: "old", requestKey: "old-key")
        let same = draft.submission(for: state, teamDiscoveryEnabled: false)
        XCTAssertNil(same["collaboration_scope"])
        draft.nodeID = "new"
        XCTAssertEqual(draft.submission(for: state, teamDiscoveryEnabled: false)["collaboration_scope"], .string("owner_only"))
    }

    func testPersonalAssistantPrivacyNoticeMatchesVisibleChoiceAndSubmission() {
        var draft = AssistantCreationDraft()
        XCTAssertEqual(draft.submission(for: .init())["collaboration_scope"], .string("team"))
        XCTAssertNil(draft.privacyNotice(for: nil, teamDiscoveryEnabled: true))
        for runtime in ["codex", "claude", "antigravity", "acp:studio"] {
            draft.selectRuntime(runtime)
            XCTAssertEqual(draft.privacyNotice(for: nil, teamDiscoveryEnabled: true), .team)
            // Solo mode hides multi-user team privacy warnings while keeping owner_only submission.
            XCTAssertNil(draft.privacyNotice(for: nil, teamDiscoveryEnabled: false))
            XCTAssertEqual(draft.submission(for: .init(), teamDiscoveryEnabled: false)["collaboration_scope"], .string("owner_only"))
        }
        draft.collaborationScope = "owner_only"
        draft.selectRuntime("codex")
        XCTAssertEqual(draft.privacyNotice(for: nil, teamDiscoveryEnabled: true), .privateForwarding)
        XCTAssertEqual(draft.submission(for: .init())["collaboration_scope"], .string("owner_only"))
        var bound = pending()
        bound.binding?.collaboration_scope = "team"
        bound.binding?.main_runtime = "acp:studio"
        draft.nodeID = "old"
        draft.reconcile(.init(hasAPI: false, entries: []))
        XCTAssertEqual(draft.mainRuntime, "dsh")
        XCTAssertEqual(draft.privacyNotice(for: bound, teamDiscoveryEnabled: true), .team)
        XCTAssertNil(draft.privacyNotice(for: bound, teamDiscoveryEnabled: false))
        XCTAssertNil(draft.submission(for: bound, teamDiscoveryEnabled: false)["collaboration_scope"])
    }

    func testPendingRuntimePlaceholderWarnsBeforeResumingAnUnconfirmedOperation() {
        var state = pending()
        state.binding?.main_runtime = "dsh"
        state.binding?.collaboration_scope = "team"
        var draft = AssistantCreationDraft(nodeID: "old")
        draft.reconcile(.init(hasAPI: true, entries: []))
        XCTAssertNil(draft.privacyNotice(for: .init(), teamDiscoveryEnabled: true))
        XCTAssertEqual(draft.privacyNotice(for: state, teamDiscoveryEnabled: true), .unknownTeam)
        XCTAssertEqual(draft.submission(for: state)["request_key"], .string("old-key"))
        state.binding?.collaboration_scope = "owner_only"
        XCTAssertEqual(draft.privacyNotice(for: state, teamDiscoveryEnabled: true), .privateForwarding)
        state.creation = .object(["main_runtime": .string("dsh")])
        XCTAssertNil(draft.privacyNotice(for: state, teamDiscoveryEnabled: true))
        state.creation = .object(["main_runtime": .string("codex")])
        XCTAssertNil(draft.privacyNotice(for: state, teamDiscoveryEnabled: false))
    }

    func testMainRuntimeMenuKeepsUnavailableOptionsAndOnlyShowsRecoveryWhenNoneAreReady() {
        var cli = WorkerRuntimeCatalogItem(runtime: "codex", enabled: true, available: true, ready_for_main: true)
        let acp = WorkerRuntimeCatalogItem(runtime: "acp:studio", display_name: "Studio ACP", enabled: true,
                                           available: false, unready_reason: "acp_handshake_failed", ready_for_main: false)
        let mixed = MainRuntimeCatalog(hasAPI: false, entries: [cli, acp])
        XCTAssertTrue(mixed.hasReadyRuntime)
        XCTAssertEqual(mixed.unavailableReason("dsh"), "no_llm_api")
        XCTAssertNil(mixed.unavailableReason("codex"))
        XCTAssertEqual(mixed.unavailableReason("acp:studio"), "acp_handshake_failed")
        XCTAssertFalse(mixed.allows("acp:studio"))
        cli.ready_for_main = false
        cli.unready_reason = "not_logged_in"
        let none = MainRuntimeCatalog(hasAPI: false, entries: [cli, acp])
        XCTAssertFalse(none.hasReadyRuntime)
        XCTAssertEqual(none.unavailableReason("codex"), "not_logged_in")
        let builtin = MainRuntimeCatalog(hasAPI: true, entries: [cli, acp])
        XCTAssertTrue(builtin.hasReadyRuntime)
        XCTAssertNil(builtin.unavailableReason("dsh"))
        XCTAssertFalse(builtin.allows("codex"))
    }

    func testStaleOfflineDraftNodePrefersOnlineNodeAndDuplicateNodeLabelsShowShortID() {
        let offlineDup = AssistantOnboarding.Computer(node_id: "node-2026-aaa111", node_name: "Studio Mac", alias: nil, status: "offline")
        let onlineDup = AssistantOnboarding.Computer(node_id: "node-2026-bbb222", node_name: "Studio Mac", alias: nil, status: "online")
        let devices = AssistantOnboarding(nodes: [offlineDup, onlineDup], install: .init(available: false, command: ""))

        var restored = AssistantCreationDraft(nodeID: "node-2026-aaa111")
        restored.selectAvailableComputer(devices, binding: nil, preserveOfflineSelection: false)
        XCTAssertEqual(restored.nodeID, "node-2026-bbb222")

        var explicitOffline = AssistantCreationDraft(nodeID: "node-2026-aaa111")
        explicitOffline.selectAvailableComputer(devices, binding: nil, preserveOfflineSelection: true)
        XCTAssertEqual(explicitOffline.nodeID, "node-2026-aaa111")

        let offlineLabel = nodeOptionLabel(offlineDup, in: devices.nodes)
        let onlineLabel = nodeOptionLabel(onlineDup, in: devices.nodes)
        XCTAssertTrue(offlineLabel.contains("aaa111"))
        XCTAssertTrue(onlineLabel.contains("bbb222"))
        XCTAssertNotEqual(offlineLabel, onlineLabel)
    }
}
