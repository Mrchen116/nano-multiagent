import Foundation
import Testing
@testable import NanoIM

struct AgentContractsTests {
    @Test func executionModeDefaultsAndLegacyReadback() throws {
        var draft = AgentDraft()
        #expect(draft.payload(creating: true)["execution_mode"] == .string("native"))
        draft.work_mode = "single_thread"
        #expect(draft.payload(creating: true)["execution_mode"] == nil)
        let old = #"{"agent_id":"a","owner_id":"o","display_name":"A","description":"","tool_allowlist":[],"collaboration_scope":"team","model_fallbacks":[],"work_mode":"global","profile_version":1,"features":{}}"#
        let legacy = try JSONDecoder().decode(AgentConfig.self, from: Data(old.utf8))
        #expect(legacy.draft.payload(version: 1, personal: true)["execution_mode"] == .string("super"))
        var saved = legacy
        saved.execution_mode = .native
        let latest = try JSONDecoder().decode(AgentConfig.self, from: JSONEncoder().encode(saved))
        var editing = legacy.draft
        editing.display_name = "B"
        editing.rebaseUneditedFields(from: legacy.draft, onto: latest.draft)
        #expect(editing.execution_mode == .native)
        #expect(editing.display_name == "B")
        editing.execution_mode = .super
        editing.rebaseUneditedFields(from: latest.draft, onto: latest.draft)
        #expect(editing.execution_mode == .super)
    }

    @Test func nativeKeepsDormantWorkerSettingsAcrossRuntimeChange() {
        var draft = AgentDraft()
        draft.worker_policy = AgentWorkerPolicy(allowed_runtimes: ["dsh"], default_runtime: "dsh")
        let policy = draft.payload()["worker_policy"]
        #expect(policy != .null)
        draft.switchMainRuntime(to: "codex")
        #expect(draft.payload(personal: true)["worker_policy"] == policy)
        #expect(draft.workerPolicyValidationError(capabilities: nil, serverRevoked: ["dsh"]) == nil)
        draft.execution_mode = .super
        #expect(draft.workerPolicyValidationError(capabilities: nil, serverRevoked: ["dsh"]) != nil)
        let message = agentError(APIError(status: 409, detail: "Busy", code: "agent_busy"))
        #expect(message.contains("收回") || message.contains("take back"))
    }

    @Test func signatureRequiresExplicitPublicationAndUsesUnicodeScalars() throws {
        let legacy = #"{"agent_id":"a","owner_id":"u","display_name":"Agent","description":"private","tool_allowlist":[],"collaboration_scope":"team","model_fallbacks":[],"work_mode":"global","profile_version":8,"features":{}}"#
        var config = try JSONDecoder().decode(AgentConfig.self, from: Data(legacy.utf8))
        var draft = config.draft
        #expect(config.signature == nil)
        #expect(draft.payload(version: 8)["signature_mode"] == nil)
        draft.signatureIntent = .manual("   Hi  ")
        #expect(draft.payload(version: 8)["description"] == .string("Hi"))
        #expect(draft.payload(personal: true)["signature_mode"] == nil)
        #expect(draft.payload(personal: true)["description"] == .string("private"))
        draft.signatureIntent = .manual("")
        #expect(draft.payload(version: 8)["signature_mode"] == .string("manual"))
        #expect(draft.payload(version: 8)["description"] == .string(""))
        #expect(!config.matchesSignature(of: draft))
        config.signature_source = "manual"
        config.signature = ""
        #expect(config.matchesSignature(of: draft))
        draft.signatureIntent = .manual(String(repeating: "😀", count: 80))
        #expect(draft.signatureIsValid)
        draft.signatureIntent = .manual(String(repeating: "e\u{301}", count: 41))
        #expect(!draft.signatureIsValid)
        draft.signatureIntent = .manual("a\u{2028}b")
        #expect(!draft.signatureIsValid)
    }

    @Test(arguments: ["dsh", "codex", "claude", "antigravity", "acp:studio"])
    func globalSignatureChoiceIsIndependentOfRuntime(_ runtime: String) {
        var draft = AgentDraft()
        draft.main_runtime = runtime
        #expect(draft.supportsAutomaticSignature)
        #expect(draft.payload(creating: true)["signature_mode"] == .string("auto"))
        #expect(draft.payload(version: 2)["signature_mode"] == nil)
        #expect(draft.payload(creating: true, personal: true)["signature_mode"] == nil)

        for text in ["Atlas API · SwiftUI", ""] {
            draft.signatureIntent = .manual(text)
            draft.switchMainRuntime(to: runtime == "codex" ? "claude" : "codex")
            draft.switchMainRuntime(to: runtime)
            let request = draft.payload(version: 2)
            #expect(request["signature_mode"] == .string("manual"))
            #expect(request["description"] == .string(text))
            #expect(draft.payload(personal: true)["signature_mode"] == nil)
        }

        draft.signatureIntent = .auto
        draft.switchMainRuntime(to: runtime == "codex" ? "acp:studio" : "codex")
        #expect(draft.signatureIntent == .auto)
        draft.switchMainRuntime(to: runtime)
        #expect(draft.payload(version: 2)["signature_mode"] == .string("auto"))
        #expect(draft.payload(version: 2, personal: true)["signature_mode"] == nil)
        draft.work_mode = "single_thread"
        #expect(!draft.supportsAutomaticSignature)
        #expect(draft.payload(version: 2)["signature_mode"] == nil)
        draft.signatureIntent = .manual("Manual")
        #expect(draft.payload(creating: true)["signature_mode"] == .string("manual"))
    }

    @Test func signatureIntentSurvivesChangingComputerAndRebasing() {
        var previous = AgentDraft()
        previous.main_runtime = "claude"
        var latest = previous
        latest.main_runtime = "antigravity"
        let acp = WorkerRuntimeCatalogItem(runtime: "acp:studio", enabled: true, available: true, ready_for_main: true)
        let catalog = AgentCapabilities(node_id: "studio", models: [], skills: [], tools: [], features: [], main_runtimes: [acp])
        for intent in [AgentDraft.SignatureIntent.manual(""), .manual("Atlas API"), .auto] {
            var draft = previous
            draft.signatureIntent = intent
            draft.rebaseUneditedFields(from: previous, onto: latest)
            #expect(draft.signatureIntent == intent)
            draft.applyCreationCapabilities(catalog, preserveSelection: false)
            #expect(draft.main_runtime == "acp:studio")
            #expect(draft.signatureIntent == intent)
        }
    }

    @Test func configurationSeparatesSchedulesAndCountsOnlyVisibleOptions() {
        for name in ["heartbeat", "cron_scheduling"] {
            #expect(AgentConfigEntry.automation.includesFeature(name))
            #expect(!AgentConfigEntry.abilities.includesFeature(name))
        }
        #expect(AgentConfigEntry.abilities.includesFeature("dreaming"))
        #expect(!AgentConfigEntry.automation.includesFeature("dreaming"))
        let caps = AgentCapabilities(
            node_id: "n", models: [],
            skills: [.init(name: "nano-computer-use"), .init(name: "guide")],
            tools: [.init(name: "read"), .init(name: "memory"), .init(name: "plugin_manager"),
                    .init(name: "local", enabled: true, source_group: "workspace")],
            features: []
        )
        var draft = AgentDraft()
        draft.tool_allowlist = ["read", "missing", "plugin_manager"]
        let tools = draft.toolOptions(capabilities: caps, personal: false)
        #expect(tools.enabled.contains("local"))
        #expect(tools.enabled.contains("send_message"))
        #expect(!tools.enabled.contains("missing"))
        #expect(tools.missing == ["missing"])
        #expect(draft.skillOptions(capabilities: caps, personal: false).map(\.name) == ["guide"])
        draft.switchMainRuntime(to: "claude")
        let external = draft.toolOptions(capabilities: caps, personal: false)
        #expect(!external.options.contains { $0.name == "local" || $0.name == "plugin_manager" })
    }

    @Test func revertedSelectionsStayCleanAndConflictPreservesUneditedFields() {
        var baseline = AgentDraft()
        baseline.skills = ["z", "a"]
        baseline.tool_allowlist = ["write", "read"]
        var draft = baseline
        draft.skills.reverse()
        draft.tool_allowlist.reverse()
        #expect(draft.editableValues(capabilities: nil, personal: false) == baseline.editableValues(capabilities: nil, personal: false))
        draft = baseline
        draft.features["heartbeat"] = true
        var server = baseline
        server.display_name = "New name"
        server.description = "New private description"
        server.features["dreaming"] = true
        server.skills.append("b")
        draft.rebaseUneditedFields(from: baseline, onto: server)
        #expect(draft.display_name == server.display_name)
        #expect(draft.description == server.description)
        #expect(draft.skills == server.skills)
        #expect(draft.features == ["heartbeat": true, "dreaming": true])
    }

    @Test func skillStatisticsKeepCumulativeCallsSeparateFromCoveredUTCDays() throws {
        let response = #"{"agent_id":"a","node_id":"n","node_online":true,"statistics_since":"2026-10-27T23:00:00Z","period_start":"2026-09-29","period_end":"2026-10-28","skills":[{"skill_id":"s","name":"s","source":"F1","state":"active","use_count":75,"statistics_since":"2026-10-27T23:00:00Z","session_refs":[],"recent_call_keys":[],"trend_buckets":[]}],"heatmap_data":[],"health":{"created_auto_total":0,"active_auto_total":0,"used_auto_total":0}}"#
        var usage = try JSONDecoder().decode(AgentSkillUsage.self, from: Data(response.utf8))
        usage.heatmap_data = Array(repeating: 0, count: 28) + [2, 1]
        #expect(usage.totalCalls == 75)
        #expect(usage.periodCalls == 3)
        let days = usage.days(values: usage.heatmap_data, since: usage.statistics_since)
        #expect(days.map(\.date) == ["2026-10-27", "2026-10-28"])
        #expect(days.map(\.count) == [2, 1])
        #expect(usage.days(values: usage.heatmap_data, since: nil).isEmpty)
    }

    @Test func processingNoticeFollowsOriginalRetryAndViewerPermission() {
        var fields: [String: JSONValue] = ["agent_display_name": .string("June"), "failure_category": .string("execution_failed"),
                                           "failed_model": .string("private"), "can_retry": .bool(false)]
        func state() -> ProcessingNoticePresentation { .init(notice: .object(fields)) }
        #expect(!state().showActions)
        #expect(state().text(showName: false) == L("暂时没能完成这次请求", "Couldn’t complete this request right now"))
        #expect(state().text(showName: true) == "June · " + state().text(showName: false))
        let raw = "HTTP 400\n  " + String(repeating: "x", count: 300) + "\n  invalid parameter"
        fields["detail"] = .string(raw)
        #expect(state().errorDetail == nil)
        fields["can_retry"] = .bool(true)
        #expect(state().errorDetail == raw)
        fields["retry_interrupted"] = .bool(true)
        #expect(state().canRetry)
        #expect(state().text(showName: false) == L("重试已中断，请先查看工作记录，避免重复操作。", "Retry interrupted. Check the work records first to avoid repeating actions."))
        fields["retry_state"] = .string("retrying")
        #expect(!state().canRetry && state().showActions)
        #expect(state().errorDetail == nil)
        #expect(state().text(showName: false) == L("正在重试…", "Retrying…"))
        fields["retry_state"] = .string("recovered")
        #expect(!state().showActions)
        #expect(state().text(showName: false) == L("已重新处理", "Reprocessed"))
    }

    @Test func reviewDistinguishesWorkerModelOverridesForSameEngines() {
        var policy = AgentWorkerPolicy(allowed_runtimes: ["acp:lab", "codex"], default_runtime: "acp:lab")
        let inherited = policy.reviewSummary(catalog: nil)
        policy.runtime_models = ["acp:lab": .init(default_model: "fast", allowed_models: ["fast", "pro"], reasoning_effort: "high")]
        let configured = policy.reviewSummary(catalog: nil)
        #expect(configured != inherited)
        #expect(configured.contains("fast, pro"))
        #expect(configured.contains(reasoningLevelLabel("high")))
        #expect(configured.contains("lab · " + L("首选", "Preferred")))
    }

    @Test func offlineSettingsResponseDoesNotStartVersionConflictRecovery() {
        let offline = APIError(status: 409, detail: "The Agent computer is offline", code: "agent_node_offline")
        #expect(!isAgentStateConflict(offline))
        for code in ["agent_busy", "runtime_verification_expired", "runtime_verification_failed"] {
            #expect(!isAgentStateConflict(APIError(status: 409, detail: "Switch declined", code: code)))
        }
        #expect(isAgentStateConflict(APIError(status: 409, detail: "Updated elsewhere", code: "profile_version_conflict")))
        #expect(isAgentStateConflict(APIError(status: 409, detail: "Updated elsewhere", code: "channel_revision_conflict")))
        #expect(isAgentStateConflict(APIError(status: 409, detail: "profile_version conflict")))
        #expect(!isAgentStateConflict(APIError(status: 503, detail: "Pending", code: "config_apply_pending")))
    }

    @Test func configPatchPreservesEmptyDenylistSelectionsAndModelOrder() throws {
        let response = #"{"agent_id":"a","owner_id":"u","node_id":"n","display_name":"Agent","description":"","skills":[],"skills_selection_mode":"explicit_denylist","tool_allowlist":[],"collaboration_scope":"owner_only","default_model":null,"model_fallbacks":["second","third"],"reasoning_effort":null,"work_mode":"single_thread","workspace_root":"/workspace/a","workspace_is_default":false,"profile_version":8,"features":{"heartbeat":true},"heartbeat_json":"{\"every\":\"45m\",\"active_hours\":{\"start\":\"09:00\",\"end\":\"18:00\",\"timezone\":\"Asia/Shanghai\"}}"}"#
        let config = try JSONDecoder().decode(AgentConfig.self, from: Data(response.utf8))
        let encoded = try JSONEncoder().encode(config.draft.payload(version: config.profile_version))
        let body = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        #expect(body["profile_version"] as? Int == 8)
        #expect(body["collaboration_scope"] as? String == "owner_only")
        #expect(AgentDraft().collaboration_scope == "team")
        #expect(body["skills_selection_mode"] as? String == "explicit_denylist")
        #expect(body["skills"] as? [String] == [])
        #expect(body["tool_allowlist"] as? [String] == [])
        #expect(body["model_fallbacks"] as? [String] == ["second", "third"])
        #expect(body["default_model"] is NSNull)
        #expect(body["reasoning_effort"] is NSNull)
        #expect(body["work_mode"] == nil)
        #expect(body["workspace_root"] == nil)
        let heartbeat = try #require(body["heartbeat"] as? [String: Any])
        #expect(heartbeat["every"] as? String == "45m")
        #expect((heartbeat["active_hours"] as? [String: String])?["timezone"] == "Asia/Shanghai")
    }

    @Test func creationAndPreviewKeepGlobalToolsAndDenylistIntent() throws {
        let caps = try JSONDecoder().decode(AgentCapabilities.self, from: Data(#"{"node_id":"n","models":[{"name":"m","provider":"p","display_name":"研究模型","provider_display_name":"团队服务","reasoning":{"kind":"selectable","default":"high","levels":["low","high"]}}],"skills":[{"name":"guide","description":"Guide","default_on":true,"source_group":"global","location":"/skills/guide/SKILL.md"}],"tools":[{"name":"bash","description":"Shell","default_on":true}],"features":[],"platform_default_model":"m","default_workspace_template":"/agents/{agent_id}"}"#.utf8))
        #expect(caps.models.first?.displayLabel == "研究模型 · 团队服务")
        #expect(caps.models.first?.name == "m")
        var draft = AgentDraft()
        draft.initial_role = "Help compare evidence"
        draft.agent_id = "worker"; draft.display_name = "Worker"; draft.work_mode = "global"
        draft.skills_selection_mode = "explicit_denylist"; draft.workspace_root = "/repo"
        let create = draft.payload(creating: true, customWorkspace: true, confirmed: true)
        #expect(create["initial_role"] == .string("Help compare evidence"))
        #expect(create["custom_prompt"] == nil)
        #expect(draft.payload(version: 1)["initial_role"] == nil)
        #expect(draft.payload(version: 1)["custom_prompt"] == nil)
        #expect(create["confirm_existing_workspace"] == .bool(true))
        #expect(create["workspace_root"] == .string("/repo"))
        #expect(create["work_mode"] == .string("global"))
        #expect(create["skills_selection_mode"] == .string("explicit_denylist"))
        #expect(create["tool_allowlist"] == .array([]))
        var stale = caps
        stale.fixed_tools = ["delegate_worker", "read_worker"]
        stale.tools += ["delegate_worker", "read_worker"].map { AgentOption(name: $0) }
        draft.fixed_tools = stale.fixed_tools ?? []
        let direct = draft.previewPayload(capabilities: stale, creating: true, customWorkspace: true)
        #expect(direct["execution_mode"] == .string("native"))
        #expect(direct["tool_ids"] == .array(["conversations","download_attachment","inbox","read_messages","search_messages","send_message","threads"].map(JSONValue.string)))
        #expect(!draft.toolOptions(capabilities: stale, personal: true).options.contains { $0.name == "delegate_worker" })
        draft.execution_mode = .super
        #expect(draft.previewPayload(capabilities: stale, creating: false, customWorkspace: false)["execution_mode"] == .string("super"))
        #expect(draft.toolOptions(capabilities: stale, personal: true).enabled.contains("read_worker"))
        let preview = draft.previewPayload(capabilities: caps, creating: true, customWorkspace: true)
        #expect(preview["initial_role"] == nil)
        #expect(preview["custom_prompt"] == nil)
        #expect(preview["skill_ids"] == .array([]))
        #expect(preview["skills_selection_mode"] == .string("explicit_denylist"))
        #expect(preview["tool_ids"] == .array(["conversations", "delegate_worker", "download_attachment", "inbox", "read_messages", "read_worker", "search_messages", "send_message", "threads"].map(JSONValue.string)))
        #expect(preview["scenario"] == .string("direct"))
        #expect(preview["workspace_mode"] == .string("custom"))
        draft.skills = ["guide"]
        #expect(draft.previewPayload(capabilities: caps, creating: false, customWorkspace: false)["skill_ids"] == .array([.string("guide")]))
    }

    @Test func initialRoleUsesUTF16LimitAndEmptyCreationOmitsIt() {
        var draft = AgentDraft()
        #expect(draft.payload(creating: true)["initial_role"] == nil)
        draft.initial_role = String(repeating: "😀", count: 1000)
        #expect(draft.initialRoleIsValid)
        draft.initial_role += "x"
        #expect(!draft.initialRoleIsValid)
    }

    @Test func skillDenylistKeepsNewSkillsEnabledAndHiddenDisables() {
        var draft = AgentDraft()
        draft.skills = ["blocked", "hidden"]
        #expect(draft.enabledSkills(candidates: ["blocked", "imported"]) == ["imported"])
        let capabilities = AgentCapabilities(node_id: "n", models: [], skills: [AgentOption(name: "blocked"), AgentOption(name: "imported")], tools: [], features: [])
        _ = draft.changeCapability(.init(kind: "skill", name: "imported", enabled: false), capabilities: capabilities)
        #expect(draft.skills == ["blocked", "hidden", "imported"])
        _ = draft.changeCapability(.init(kind: "skill", name: "blocked", enabled: true), capabilities: capabilities)
        #expect(draft.skills == ["hidden", "imported"])
        let preview = draft.previewPayload(capabilities: nil, creating: false, customWorkspace: false)
        #expect(preview["skill_ids"] == .array([.string("hidden"), .string("imported")]))
        #expect(preview["skills_selection_mode"] == .string("explicit_denylist"))
    }

    @Test func channelRemovalDoesNotRequireLiveChannelOrSecretFields() throws {
        let response = #"{"resource_type":"removal","channel_id":"c","provider":"feishu","display_config":{"app_id_suffix":"1234"},"deletion_manifest_revision":7,"apply_state":"failed","apply_error":{"code":"stop_failed","message":"Runtime did not stop"},"created_at":"2026-10-05T00:00:00Z"}"#
        let receipt = try JSONDecoder().decode(AgentChannel.self, from: Data(response.utf8))
        #expect(receipt.isRemoval)
        #expect(receipt.apply_state == "failed")
        #expect(receipt.deletion_manifest_revision == 7)
        #expect(receipt.channel_revision == nil)
        #expect(receipt.observed == nil)
    }

    @Test func wechatChannelAvoidsFeishuResidueAndReflectsDualProviderState() throws {
        let feishu = try JSONDecoder().decode(AgentChannel.self, from: Data(#"{"channel_id":"ch_fs","provider":"feishu","enabled":true,"config":{"app_id":"cli_abcdef1234"},"secret_configured":true,"channel_revision":1,"sync_state":"applied"}"#.utf8))
        let wechatConnected = try JSONDecoder().decode(AgentChannel.self, from: Data(#"{"channel_id":"ch_wx","provider":"wechat","enabled":true,"config":{"bot_id":"bot_99","owner_user_id":"wxid_owner_3k92","base_url":"https://ilinkai.weixin.qq.com"},"secret_configured":true,"channel_revision":2,"sync_state":"applied","observed":{"observed_revision":2,"connection_state":"connected","status_updated_at":"2026-10-05T00:00:00Z"}}"#.utf8))
        let wechatRevoked = try JSONDecoder().decode(AgentChannel.self, from: Data(#"{"channel_id":"ch_wx","provider":"wechat","enabled":true,"config":{"bot_id":"bot_99","owner_user_id":"wxid_owner_3k92","base_url":"https://ilinkai.weixin.qq.com"},"secret_configured":true,"channel_revision":2,"sync_state":"applied","observed":{"observed_revision":2,"connection_state":"failed","status_code":"wechat_token_revoked","status_message":"Session revoked","status_updated_at":"2026-10-05T00:01:00Z"}}"#.utf8))
        let wechatRemoval = try JSONDecoder().decode(AgentChannel.self, from: Data(#"{"resource_type":"removal","channel_id":"ch_wx","provider":"wechat","display_config":{"bot_id_suffix":"bot_99","owner_user_id_suffix":"3k92"},"deletion_manifest_revision":3,"apply_state":"pending","created_at":"2026-10-05T00:02:00Z"}"#.utf8))

        #expect(AgentChannel.canAddAnyChannel(in: []))
        #expect(AgentChannel.canAddAnyChannel(in: [feishu]))
        #expect(AgentChannel.canAddAnyChannel(in: [wechatConnected]))
        #expect(!AgentChannel.canAddAnyChannel(in: [feishu, wechatConnected]))

        #expect(feishu.canEditInApp)
        #expect(feishu.feishuPermissionsURL != nil)
        #expect(wechatConnected.isWeChat)
        #expect(!wechatConnected.canEditInApp)
        #expect(wechatConnected.canReconnect)
        #expect(wechatConnected.feishuPermissionsURL == nil)
        #expect(wechatConnected.maskedIdentitySummary == "wxid_o••••3k92")

        #expect(wechatRevoked.isTokenRevoked)
        #expect(!wechatRevoked.canReconnect)
        #expect(wechatRemoval.removalIdentitySummary == "••••3k92")
    }

    @Test func workRecordCompletenessIsOptionalAndSeparateFromExecution() throws {
        for state in ["current", "catching_up", "unknown"] {
            let response = "{\"record_sync_state\":\"\(state)\",\"node_connection_state\":\"online\",\"main_execution\":\"running\",\"turns\":[],\"next_cursor\":null}"
            let page = try JSONDecoder().decode(AgentWorkPage.self, from: Data(response.utf8))
            #expect(page.record_sync_state == state)
            #expect(page.main_execution == "running")
        }
        let previous = try JSONDecoder().decode(AgentWorkPage.self, from: Data(#"{"turns":[],"next_cursor":null}"#.utf8))
        #expect(previous.record_sync_state == nil)
    }

    @Test func workChildPagePreservesProcessAndMissingUsageWithoutInventingRootState() throws {
        let response = #"{"turns":[{"session_id":"child","turn_id":"turn","status":"waiting_permission","usage":null,"items":[{"item_id":"permission:p","seq":2,"kind":"permission","payload":{"request_id":"p","status":"pending","options":[{"id":"allow_once","label":"Allow once"}],"tool_input":{"command":"pwd"}}}],"next_items_cursor":"2"}],"next_cursor":"older"}"#
        let page = try JSONDecoder().decode(AgentWorkPage.self, from: Data(response.utf8))
        #expect(page.node_connection_state == nil)
        #expect(page.turns.first?.usage == nil)
        #expect(page.turns.first?.status == "waiting_permission")
        #expect(page.turns.first?.items.first?.payload["tool_input"] == .object(["command": .string("pwd")]))
        #expect(page.turns.first?.next_items_cursor == "2")
        #expect(page.next_cursor == "older")
    }
    @Test func workHistoryPreservesDisplacedPagesUntilTheirGapIsFilled() throws {
        func page(_ ids: [Int], next: String?) throws -> AgentWorkPage {
            let turns: [[String: Any]] = ids.map { [
                "session_id": "main", "turn_id": String($0), "seq": $0 * 5, "status": "completed",
                "items": [], "items_deferred": true,
            ] }
            var response: [String: Any] = ["catalog": "separate", "turns": turns]
            response["next_turn_id"] = next
            return try JSONDecoder().decode(AgentWorkPage.self, from: JSONSerialization.data(withJSONObject: response))
        }
        var history = AgentWorkHistory()
        history.merge(try page([6, 5], next: "4"))
        history.merge(try page([4, 3], next: "2"))
        history.merge(try page([10, 9], next: "8"))
        #expect(history.turns.map(\.turn_id) == ["10", "9", "6", "5", "4", "3"])
        #expect(history.hasGap(after: history.turns[1], before: history.turns[2]))
        history.merge(try page([8, 7], next: "6"))
        #expect(!history.hasGap(after: history.turns[3], before: history.turns[4]))
        let last = try #require(history.turns.last)
        #expect(history.hasEarlier(after: last))
        #expect(history.turns.first?.items_deferred == true)
    }

    @Test func workReplayShowsOnlyNewReasoningAndOneBackgroundResult() {
        let background: JSONValue = .object(["task_id": .string("task"), "task_type": .string("agent"), "result": .string("Done")])
        let first = AgentWorkItem(item_id: "one", seq: 1, kind: "message", payload: ["run_id": .string("run"), "group_id": .string("g"), "reasoning_content": .string("First"), "background_returns": .array([background])])
        let second = AgentWorkItem(item_id: "two", seq: 2, kind: "message", payload: ["run_id": .string("run"), "group_id": .string("g"), "reasoning_content": .string("First then second"), "background_returns": .array([background])])
        let otherRun = AgentWorkItem(item_id: "three", seq: 3, kind: "message", payload: ["run_id": .string("another"), "group_id": .string("g"), "reasoning_content": .string("First")])
        let result = agentVisibleWorkItems([otherRun, second, first])
        #expect(result.map(\.id) == ["one", "two", "three"])
        #expect(result[0].payload["background_returns"] == .array([background]))
        #expect(result[1].payload["background_returns"] == .array([]))
        #expect(result[1].payload["reasoning_content"] == .string("then second"))
        #expect(result[2].payload["reasoning_content"] == .string("First"))
    }

    @Test func contactAndConversationDecodePrivacyFieldsAndCreationScopes() throws {
        let contactJSON = #"{"user_id":"u-a","kind":"agent","display_name":"Private Helper","agent_id":"helper","owner_id":"o1","collaboration_scope":"owner_only","status":"online"}"#
        let contact = try JSONDecoder().decode(Contact.self, from: Data(contactJSON.utf8))
        #expect(contact.collaboration_scope == "owner_only")

        let convJSON = #"{"id":"c1","title":"Frozen DM","participants":[],"participant_ids":["u2","u-a"],"type":"direct","direct_kind":"user-agent","owner_id":"o1","creator_id":"u2","is_pinned":true,"is_muted":false,"unread_count":0,"created_at":"2026-11-26T00:00:00Z","can_write":false,"write_blocked_reason":"agent_private"}"#
        let conv = try JSONDecoder().decode(Conversation.self, from: Data(convJSON.utf8))
        #expect(conv.can_write == false)
        #expect(conv.write_blocked_reason == "agent_private")

        var draft = AgentDraft()
        draft.agent_id = "helper"; draft.display_name = "Helper"
        #expect(draft.payload(creating: true)["collaboration_scope"] == .string("team"))
        draft.collaboration_scope = "project"
        #expect(draft.payload(creating: true)["collaboration_scope"] == .string("project"))
        #expect(draft.payload(version: 2, confirmScopeWiden: true)["confirm_scope_widen"] == .bool(true))
        draft.collaboration_scope = "owner_only"
        #expect(draft.payload(creating: true)["collaboration_scope"] == .string("owner_only"))

        let projConvJSON = #"{"id":"c2","title":"Project Frozen DM","participants":[],"participant_ids":["u2","u-a"],"type":"direct","direct_kind":"user-agent","owner_id":"o1","creator_id":"u2","is_pinned":false,"is_muted":false,"unread_count":0,"created_at":"2026-11-27T00:00:00Z","can_write":false,"write_blocked_reason":"agent_project_restricted"}"#
        let projConv = try JSONDecoder().decode(Conversation.self, from: Data(projConvJSON.utf8))
        #expect(projConv.can_write == false)
        #expect(projConv.write_blocked_reason == "agent_project_restricted")
    }

    @Test func workerPolicyDecodesSerializesAndValidatesNodeSubsetsAndWhitelistCoupling() throws {
        let capsJSON = #"{"node_id":"n","models":[{"name":"deepseek:chat","provider":"deepseek"}],"skills":[],"tools":[],"features":[],"platform_default_model":"deepseek:chat","worker_runtimes":[{"runtime":"dsh","enabled":true,"available":true,"resolved_path":null,"detail":"Ready","model_probe_status":"ready","default_model":"deepseek:chat","models":[{"id":"deepseek:chat","is_default":true}]},{"runtime":"codex","enabled":true,"available":true,"resolved_path":"/bin/codex","detail":"Found","model_probe_status":"ready","default_model":"gpt-5.4","models":[{"id":"gpt-5.4","is_default":true,"reasoning_efforts":["low","high","xhigh"],"default_reasoning_effort":"low"},{"id":"o4-mini","reasoning_efforts":["low","medium"]}]},{"runtime":"claude","enabled":false,"available":true,"resolved_path":"/bin/claude","detail":"Found","model_probe_status":"ready","default_model":"claude-sonnet-4-6","models":[]}]}"#
        let caps = try JSONDecoder().decode(AgentCapabilities.self, from: Data(capsJSON.utf8))
        #expect(caps.worker_runtimes?.count == 3)

        // Inherited global agent serializes worker_policy: null
        var draft = AgentDraft()
        draft.display_name = "Dev"
        draft.work_mode = "global"
        draft.execution_mode = .super
        #expect(draft.payload(version: 1)["worker_policy"] == .null)
        #expect(draft.workerPolicyValidationError(capabilities: caps) == nil)

        // Single-thread omits worker_policy
        draft.work_mode = "single_thread"
        #expect(draft.payload(version: 1)["worker_policy"] == nil)

        // Customized global policy with revoked claude blocks validation
        draft.work_mode = "global"
        draft.worker_policy = AgentWorkerPolicy(allowed_runtimes: ["dsh", "claude"], default_runtime: "claude", runtime_models: nil)
        #expect(draft.revokedWorkerRuntimes(capabilities: caps) == ["claude"])
        #expect(draft.workerPolicyValidationError(capabilities: caps) != nil)

        // Whitelist excluding runtime default without explicit default_model blocks validation
        draft.worker_policy = AgentWorkerPolicy(
            allowed_runtimes: ["dsh", "codex"],
            default_runtime: "codex",
            runtime_models: ["codex": WorkerRuntimeModelPolicy(default_model: nil, allowed_models: ["o4-mini"])]
        )
        #expect(draft.workerPolicyValidationError(capabilities: caps) != nil)

        // Adding matching default_model passes validation and encodes properly
        draft.worker_policy = AgentWorkerPolicy(
            allowed_runtimes: ["dsh", "codex"],
            default_runtime: "codex",
            runtime_models: ["codex": WorkerRuntimeModelPolicy(default_model: "o4-mini", allowed_models: ["o4-mini"])]
        )
        #expect(draft.workerPolicyValidationError(capabilities: caps) == nil)
        let encoded = try JSONEncoder().encode(draft.payload(version: 2))
        let body = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        let wp = try #require(body["worker_policy"] as? [String: Any])
        #expect(wp["default_runtime"] as? String == "codex")
        #expect(wp["allowed_runtimes"] as? [String] == ["dsh", "codex"])

        // DSH allowlist validation honors Agent's own default_model when it differs from platform default (F3)
        draft.default_model = "deepseek:reasoner"
        draft.worker_policy = AgentWorkerPolicy(
            allowed_runtimes: ["dsh"],
            default_runtime: "dsh",
            runtime_models: ["dsh": WorkerRuntimeModelPolicy(default_model: nil, allowed_models: ["deepseek:reasoner"])]
        )
        #expect(draft.workerPolicyValidationError(capabilities: caps) == nil)
        draft.default_model = "deepseek:chat"
        #expect(draft.workerPolicyValidationError(capabilities: caps) != nil)

        // Reasoning effort validation rejects unsupported level and accepts supported level
        draft.worker_policy = AgentWorkerPolicy(
            allowed_runtimes: ["dsh", "codex"],
            default_runtime: "codex",
            runtime_models: ["codex": WorkerRuntimeModelPolicy(default_model: "o4-mini", allowed_models: nil, reasoning_effort: "xhigh")]
        )
        #expect(draft.workerPolicyValidationError(capabilities: caps) != nil)
        draft.worker_policy = AgentWorkerPolicy(
            allowed_runtimes: ["dsh", "codex"],
            default_runtime: "codex",
            runtime_models: ["codex": WorkerRuntimeModelPolicy(default_model: "gpt-5.4", allowed_models: nil, reasoning_effort: "xhigh")]
        )
        #expect(draft.workerPolicyValidationError(capabilities: caps) == nil)
    }

    @Test func nodeRuntimeSettingsDecodesToolApprovalModelAndEncodesCanonicalPayload() throws {
        let capsJSON = #"{"node_id":"n1","models":[{"name":"deepseek:chat","provider":"deepseek"}],"skills":[],"tools":[],"features":[],"platform_default_model":"deepseek:chat","tool_approval_model":"deepseek:chat","guardrail":{"enabled":true,"source":"explicit","model":"deepseek:chat","model_display_name":"DeepSeek Chat"},"worker_runtimes":[{"runtime":"dsh","enabled":true,"available":true,"resolved_path":null,"detail":"Ready","model_probe_status":"ready","default_model":"deepseek:chat","models":[]}]}"#
        let caps = try JSONDecoder().decode(AgentCapabilities.self, from: Data(capsJSON.utf8))
        #expect(caps.tool_approval_model == "deepseek:chat")
        #expect(caps.guardrail == GuardrailStatus(enabled: true, source: "explicit", model: "deepseek:chat", model_display_name: "DeepSeek Chat"))

        let respJSON = #"{"node_id":"n1","worker_runtimes":[{"runtime":"dsh","enabled":true,"available":true,"resolved_path":null,"detail":"Ready","model_probe_status":"ready","default_model":"deepseek:chat","models":[]}],"tool_approval_model":null,"guardrail":{"enabled":true,"source":"default_model","model":"deepseek:chat","model_display_name":"DeepSeek Chat"}}"#
        let resp = try JSONDecoder().decode(NodeRuntimeSettingsResponse.self, from: Data(respJSON.utf8))
        #expect(resp.node_id == "n1")
        #expect(resp.tool_approval_model == nil)
        #expect(resp.guardrail?.source == "default_model")
        #expect(resp.worker_runtimes.count == 1)

        var draft = NodeRuntimeSettingsDraft(worker_runtimes: [], tool_approval_model: "")
        #expect(draft.validationError != nil)

        draft.worker_runtimes = ["codex", "dsh"]
        #expect(draft.validationError == nil)
        let clearedPayload = draft.payload()
        #expect(clearedPayload["worker_runtimes"] == .array([.string("dsh"), .string("codex")]))
        #expect(clearedPayload["tool_approval_model"] == .null)

        draft.tool_approval_model = "deepseek:chat"
        #expect(draft.payload()["tool_approval_model"] == .string("deepseek:chat"))
    }

    @Test func firstWorkerEditKeepsTheInheritedDefaultAndRespectsNodeRevocations() throws {
        var draft = AgentDraft()
        draft.work_mode = "global"
        draft.execution_mode = .super
        draft.main_runtime = "claude"
        let dsh = WorkerRuntimeCatalogItem(runtime: "dsh", enabled: true, available: true)
        let codex = WorkerRuntimeCatalogItem(runtime: "codex", enabled: true, available: true)
        var claude = WorkerRuntimeCatalogItem(runtime: "claude", enabled: true, available: true)
        var caps = AgentCapabilities(node_id: "n", models: [], skills: [], tools: [], features: [], worker_runtimes: [dsh, codex, claude])
        var edited = try #require(draft.effectiveWorkerPolicy(catalog: caps.worker_runtimes))
        #expect(edited.allowed_runtimes == ["codex", "claude"])
        #expect(edited.default_runtime == "claude")
        edited.runtime_models = ["codex": WorkerRuntimeModelPolicy(default_model: "m", allowed_models: ["m"], reasoning_effort: "high")]
        draft.worker_policy = edited
        #expect(draft.payload(version: 2)["worker_policy"]?["default_runtime"] == .string("claude"))

        claude.enabled = false
        caps.worker_runtimes = [dsh, codex, claude]
        #expect(draft.revokedWorkerRuntimes(capabilities: caps) == ["claude"])
        #expect(draft.workerPolicyValidationError(capabilities: caps) != nil)
        draft.worker_policy = nil
        #expect(draft.effectiveWorkerPolicy(catalog: caps.worker_runtimes)?.default_runtime == "codex")
        caps.worker_runtimes = [dsh, claude]
        #expect(draft.effectiveWorkerPolicy(catalog: caps.worker_runtimes) == nil)
        #expect(draft.workerPolicyValidationError(capabilities: caps) != nil)
        caps.worker_runtimes = []
        #expect(draft.workerPolicyValidationError(capabilities: caps) != nil)
        caps.worker_runtimes = nil
        #expect(draft.workerPolicyValidationError(capabilities: caps) == nil)
    }

    @Test func cliMainRuntimeSwitchStripsDshFieldsAndHealthLabels() {
        var draft = AgentDraft()
        draft.display_name = "CLI Eng"
        draft.execution_mode = .super
        draft.default_model = "gpt-4o"
        draft.model_fallbacks = ["gpt-4.1"]
        draft.features = ["plugin_management": true, "dreaming": true]
        draft.tool_allowlist = ["task_graph", "notes", "workflow", "bash", "edit", "subagent", "apply_patch"]
        draft.worker_policy = AgentWorkerPolicy(allowed_runtimes: ["dsh"], default_runtime: "dsh")

        draft.switchMainRuntime(to: "codex")
        #expect(draft.main_runtime == "codex")
        #expect(draft.default_model.isEmpty)
        #expect(draft.model_fallbacks.isEmpty)
        #expect(draft.features["plugin_management"] == nil)
        #expect(draft.features["dreaming"] == true)
        #expect(draft.tool_allowlist == ["task_graph"])
        #expect(draft.worker_policy?.allowed_runtimes == ["dsh"])
        #expect(draft.workerPolicyValidationError(capabilities: nil) != nil)

        let payload = draft.payload(version: 2)
        #expect(payload["main_runtime"] == .string("codex"))
        #expect(payload["model_fallbacks"] == .array([]))
        #expect(payload["approval_mode"] == nil)
        #expect(payload["worker_policy"]?["default_runtime"] == .string("dsh"))

        #expect(localizedAgentFailureReason("cli_auth_required") != localizedAgentFailureReason("execution_failed"))
        #expect(localizedAgentFailureReason("cli_rate_limited") != localizedAgentFailureReason("execution_failed"))
    }

    @Test func modelFailuresHaveSpecificSafeReasons() {
        for code in ["agent_disabled", "recovery_failed", "cli_runtime_unready", "runtime_verification_failed", "connection_failed"] {
            #expect(runtimeRecoveryReason(code) != runtimeRecoveryReason(nil))
        }
        #expect(!runtimeRecoveryReason("private detail").contains("private detail"))
    }

    @Test func customAcpMainRuntimeDraftAndDisplayNameResolution() throws {
        let catalogItem = try JSONDecoder().decode(
            WorkerRuntimeCatalogItem.self,
            from: Data(#"{"runtime":"acp:my-agent","display_name":"My ACP","source":"custom_acp","enabled":true,"available":true,"resolved_path":"/usr/local/bin/my-acp","detail":"ready","model_probe_status":"ready","default_model":"acp-pro","models":[],"checked_at":null,"auth_status":"authenticated","ready_for_main":true,"unready_reason":null,"auth_checked_at":null}"#.utf8)
        )
        #expect(catalogItem.ready_for_main == true)
        #expect(WorkerRuntimeOrder.displayName("acp:my-agent", catalog: [catalogItem]) == "My ACP")

        var draft = AgentDraft()
        draft.display_name = "ACP Main"
        draft.switchMainRuntime(to: "acp:my-agent")
        #expect(draft.main_runtime == "acp:my-agent")
        let payload = draft.payload(version: 1)
        #expect(payload["main_runtime"] == .string("acp:my-agent"))
    }
}

@Test func previewUsesUnsavedHeartbeatAndCronSwitches() {
    var draft = AgentDraft()
    draft.features = ["heartbeat": false, "cron_scheduling": true]
    let preview = draft.previewPayload(capabilities: nil, creating: false, customWorkspace: false)
    #expect(preview["heartbeat_enabled"] == .bool(false))
    #expect(preview["cron_enabled"] == .bool(true))
}

@Test func lifecycleRequiresConfirmedCurrentRevisionBeforeEnabling() throws {
    for observed in ["stopping", "stop_unconfirmed", "disabled"] {
        let response = "{\"agent_id\":\"a\",\"desired\":\"disabled\",\"revision\":3,\"applied_revision\":2,\"observed\":\"\(observed)\",\"error_code\":null,\"error_detail\":null}"
        var state = try JSONDecoder().decode(AgentLifecycleSnapshot.self, from: Data(response.utf8))
        #expect(!state.canEnable)
        #expect(state.action != .enable)
        #expect(state.action == (observed == "stop_unconfirmed" ? .retry : nil))
        state.applied_revision = 3
        #expect(state.canEnable == (observed == "disabled"))
    }
    let enabled = try JSONDecoder().decode(AgentLifecycleSnapshot.self, from: Data(#"{"agent_id":"a","desired":"enabled","revision":4,"applied_revision":3,"observed":"enabling"}"#.utf8))
    #expect(enabled.action == .disable)
    let data = try JSONEncoder().encode(AgentLifecycleChange(enabled: false, request_id: "request", expected_revision: 4))
    let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
    #expect(body["enabled"] as? Bool == false)
    #expect(body["expected_revision"] as? Int == 4)
    #expect(body["request_id"] as? String == "request")
}

@MainActor
@Test func lifecycleStoreSyncsBroadcastsConvergesConfirmationAndRespectsOnlineState() throws {
    let store = AgentLifecycleStore()
    store.bind(agentID: "agent-1")

    let enabled = try JSONDecoder().decode(
        AgentLifecycleSnapshot.self,
        from: Data(#"{"agent_id":"agent-1","desired":"enabled","revision":2,"applied_revision":2,"observed":"enabled"}"#.utf8)
    )
    store.applyBroadcast(enabled, expectedAgentID: "agent-1")
    #expect(store.action(online: true) == .disable)
    #expect(store.accessibilityLabel(online: true, displayName: "Muse").contains("Muse"))

    // Open confirmation dialog, then receive a newer disabled snapshot from another page.
    store.confirmDisable = true
    let disabled = try JSONDecoder().decode(
        AgentLifecycleSnapshot.self,
        from: Data(#"{"agent_id":"agent-1","desired":"disabled","revision":3,"applied_revision":3,"observed":"disabled"}"#.utf8)
    )
    store.applyBroadcast(disabled, expectedAgentID: "agent-1")
    #expect(store.isConfirmedDisabled)
    #expect(store.action(online: true) == .enable)
    #expect(!store.confirmDisable)

    // Stale revision or mismatched agent ID must be ignored.
    store.applyBroadcast(enabled, expectedAgentID: "agent-1")
    #expect(store.state?.revision == 3)
    let otherAgent = try JSONDecoder().decode(
        AgentLifecycleSnapshot.self,
        from: Data(#"{"agent_id":"agent-2","desired":"enabled","revision":9,"applied_revision":9,"observed":"enabled"}"#.utf8)
    )
    store.applyBroadcast(otherAgent, expectedAgentID: "agent-1")
    #expect(store.state?.agent_id == "agent-1")

    // Retry is actionable when online, blocked when offline.
    let unconfirmed = try JSONDecoder().decode(
        AgentLifecycleSnapshot.self,
        from: Data(#"{"agent_id":"agent-1","desired":"disabled","revision":4,"applied_revision":3,"observed":"stop_unconfirmed"}"#.utf8)
    )
    store.applyBroadcast(unconfirmed, expectedAgentID: "agent-1")
    #expect(store.action(online: true) == .retry)
    #expect(store.action(online: false) == nil)
    #expect(store.actionError == nil)
}
