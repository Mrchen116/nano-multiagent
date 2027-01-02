import Foundation
import Testing
@testable import NanoIM

struct ModelServiceContractsTests {
    @MainActor @Test func editingAnUpstreamIDPreservesOnlyTheOriginalReference() throws {
        var raw = try #require(JSONSerialization.jsonObject(with: snapshotData(revision: "r1")) as? [String: Any])
        raw["usage_revision"] = "usage-1"
        let status = try JSONDecoder().decode(ModelServiceSetupStatus.self, from: JSONSerialization.data(withJSONObject: raw))
        let state = ModelServicesState(client: IMClient(baseURL: URL(string: "https://im.example.test")!), nodeID: "node")
        state.status = status
        state.open(status.services.first)
        state.draft?.models[0].id = "updated"
        state.draft?.models.append(ModelServiceModel(id: "trial"))
        let body = try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(state.draft?.payload)) as? [String: Any])
        let models = try #require(body["models"] as? [[String: Any]])
        #expect(body["usage_revision"] as? String == "usage-1")
        #expect(models.first?["original_name"] as? String == "team/research-model")
        #expect(models.first?["name"] == nil)
        #expect(models.last?["original_name"] == nil)
    }

    @MainActor @Test func copyAndServiceRemovalRespectTheDependencySnapshot() throws {
        let raw = #"""
        {"revision":"r1","usage_revision":"users","catalog":[],"services":[
          {"provider":"team","display_name":"Team","source":"custom","native":false,"credential_stored":true,"models":[
            {"name":"team/main","id":"atlas","usage":[{"agent_id":"alice","display_name":"Alice","role":"main"}]},
            {"name":"team/review","id":"guard","usage":[{"agent_id":"","display_name":"","role":"system:approval"}]},
            {"name":"team/default","id":"light","usage":[{"agent_id":"","display_name":"","role":"system:auto_approval"}]}]},
          {"provider":"local","display_name":"Local","source":"custom","native":false,"credential_stored":true,
            "models":[{"name":"local/fast","id":"fast"}]}]}
        """#
        let status = try JSONDecoder().decode(ModelServiceSetupStatus.self, from: Data(raw.utf8))
        let state = ModelServicesState(client: IMClient(baseURL: URL(string: "https://im.example.test")!), nodeID: "node")
        state.status = status
        let team = try #require(status.services.first)
        state.open(team)
        var copy = try #require(state.draft)
        copy.models[0].id = "trial"
        copy.keepOriginalAndTryCopy(copy.models[0].editorID)
        #expect(copy.payload.models?[0].original_name == "team/main")
        #expect(copy.payload.models?[0].id == "atlas")
        #expect(copy.payload.models?[1].original_name == nil)
        #expect(copy.payload.models?[1].id == "trial")
        #expect(copy.requiredNames.isEmpty)

        state.open(team, removing: true)
        var removal = try #require(state.draft)
        #expect(removal.requiredNames == ["team/main", "team/review"])
        removal.replacements = ["team/main": "local/fast", "team/review": "team/default"]
        #expect(!removal.replacementsReady(status.services))
        removal.replacements["team/review"] = "local/fast"
        #expect(removal.replacementsReady(status.services))
        #expect(removal.payload.action == .remove)
        #expect(removal.payload.models == nil)
        #expect(removal.payload.replacements == [.init(from: "team/main", to: "local/fast"), .init(from: "team/review", to: "local/fast")])
        state.status?.usage_revision = "changed"
        #expect(state.conflict)
    }

    @Test func selectionOnlyChangesTheRequestedModelRole() {
        let caps = AgentCapabilities(node_id: "studio", models: [.init(name: "primary"), .init(name: "fallback")], skills: [], tools: [], features: [])
        var draft = AgentDraft()
        draft.default_model = "primary"
        draft.collaboration_scope = "owner_only"
        draft.execution_mode = .native
        draft.worker_policy = AgentWorkerPolicy(allowed_runtimes: ["dsh"], default_runtime: "dsh",
                                                runtime_models: ["dsh": .init(default_model: "sleeping")])
        let policy = draft.worker_policy
        let missing = draft.useConfiguredModel("missing", fallback: false, capabilities: caps)
        #expect(!missing)
        let repeated = draft.useConfiguredModel("primary", fallback: true, capabilities: caps)
        #expect(!repeated)
        let added = draft.useConfiguredModel("fallback", fallback: true, capabilities: caps)
        #expect(added)
        #expect(draft.default_model == "primary")
        #expect(draft.model_fallbacks == ["fallback"])
        let switched = draft.useConfiguredModel("fallback", fallback: false, capabilities: caps)
        #expect(switched)
        #expect(draft.model_fallbacks.isEmpty)
        #expect(draft.collaboration_scope == "owner_only" && draft.worker_policy == policy)
        draft.switchMainRuntime(to: "codex")
        let external = draft.useConfiguredModel("primary", fallback: false, capabilities: caps)
        #expect(!external)
    }

    @Test func officialReplyLimitEncodesOnlyEditsAndNeverFollowsAnIDChange() throws {
        let raw = #"""
        {"revision":"r1","supports_reply_limit":true,"services":[{"provider":"deepseek","source":"deepseek-official",
         "display_name":"Direct","native":true,"credential_stored":true,"models":[
           {"id":"v4-pro","max_tokens":512,"reply_limit":512,"legacy_reasoning":true},
           {"id":"flash","max_tokens":256000,"reply_limit":null}]}],
         "catalog":[{"provider":"deepseek-official","display_name":"DeepSeek","models":[]}]}
        """#
        let status = try JSONDecoder().decode(ModelServiceSetupStatus.self, from: Data(raw.utf8))
        #expect(status.supports_reply_limit == true)
        var draft = ModelServiceDraft(service: status.services[0], revision: status.revision)
        let saved = draft.savedModels[0]
        #expect(saved.legacy_reasoning == true)
        #expect(saved.reply_limit == 512)
        #expect(draft.savedModels[1].reply_limit == nil)
        func encodedModels() throws -> [[String: Any]] {
            let data = try JSONEncoder().encode(draft.payload)
            let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
            return try #require(body["models"] as? [[String: Any]])
        }
        draft.display_name = "Renamed"
        let untouched = try encodedModels()
        #expect(untouched[0].keys.sorted() == ["id"])
        #expect(untouched[1].keys.sorted() == ["id"])
        draft.models[0].replyLimitEdit = "1024"
        let changed = try encodedModels()
        #expect(changed[0]["reply_limit"] as? Int == 1024)
        #expect(changed[1]["reply_limit"] == nil)
        draft.models[0].replyLimitEdit = ""
        let cleared = try encodedModels()
        #expect(cleared[0]["reply_limit"] is NSNull)
        for invalid in ["0", "1.5", "-1", "9007199254740992"] {
            draft.models[0].replyLimitEdit = invalid
            #expect(draft.validationError != nil)
        }
        draft.models[0].replyLimitEdit = "1024"
        draft.models[0].editID("manual", catalog: status.catalog[0])
        let switched = try encodedModels()
        #expect(switched[0]["reply_limit"] == nil)

        let withUsage = #"""
        {"revision":"r1","usage_revision":"u1","supports_reply_limit":true,"services":[{"provider":"deepseek","source":"deepseek-official",
         "display_name":"Direct","native":true,"credential_stored":true,"models":[
           {"name":"deepseek/v4-pro","id":"v4-pro","max_tokens":512,"reply_limit":512}]}],
         "catalog":[{"provider":"deepseek-official","display_name":"DeepSeek","models":[]}]}
        """#
        let usageStatus = try JSONDecoder().decode(ModelServiceSetupStatus.self, from: Data(withUsage.utf8))
        var officialDraft = ModelServiceDraft(service: usageStatus.services[0], revision: usageStatus.revision)
        officialDraft.bindSnapshot(usageStatus)
        officialDraft.models[0].editID("deepseek-flash", catalog: usageStatus.catalog[0])
        let officialBody = try #require(JSONSerialization.jsonObject(with: try JSONEncoder().encode(officialDraft.payload)) as? [String: Any])
        let officialModels = try #require(officialBody["models"] as? [[String: Any]])
        #expect(officialModels[0]["original_name"] as? String == "deepseek/v4-pro")
        #expect(officialModels[0]["id"] as? String == "deepseek-flash")
    }

    @MainActor @Test func builtInReasoningIsReadOnlyAndOldDeepSeekUsesTheReportedSource() throws {
        let raw = #"""
        {"revision":"r1","services":[{"provider":"deepseek","source":"deepseek-official","display_name":"Direct",
          "native":true,"credential_stored":true,"models":[{"id":"v4-pro",
          "context_window":1048576,"max_tokens":512,"input":["text"],"legacy_capabilities":true,
          "reasoning":{"kind":"selectable","default":"high","levels":["off","low","high","max"]}}]}],
          "catalog":[{"provider":"deepseek-official","display_name":"DeepSeek","models":[
            {"id":"auto","reasoning":{"kind":"fixed"}},{"id":"legacy"},
            {"id":"v4-pro","reasoning":{"kind":"selectable","default":"low","levels":["low","high"]}}]}]}
        """#
        let status = try JSONDecoder().decode(ModelServiceSetupStatus.self, from: Data(raw.utf8))
        #expect(status.supports_reply_limit == nil)
        let state = ModelServicesState(client: IMClient(baseURL: URL(string: "https://im.example.test")!), nodeID: "node")
        state.status = status
        #expect(state.availableCatalog.isEmpty)
        var draft = ModelServiceDraft(service: status.services[0], revision: status.revision)
        #expect(draft.payload.provider == "deepseek")
        #expect(draft.payload.source == "deepseek-official")
        #expect(!draft.allowsURLOverride)
        AppLocaleOverride.$current.withValue("zh") {
            #expect(draft.models[0].reasoningSummary == "推理强度 · 关闭 / 低 / 高（默认） / 最高")
        }
        AppLocaleOverride.$current.withValue("en") {
            #expect(draft.models[0].reasoningSummary == "Reasoning · Off / Low / High (default) / Maximum")
        }
        let body = try JSONEncoder().encode(draft.payload)
        #expect(!String(decoding: body, as: UTF8.self).contains("reasoning"))
        #expect(draft.models[0].legacy_capabilities == true)
        #expect(draft.payload.models?.first?.context_window == nil)
        #expect(draft.payload.models?.first?.max_tokens == nil)
        #expect(draft.payload.models?.first?.input == nil)
        #expect(!String(decoding: body, as: UTF8.self).contains("legacy_capabilities"))
        let catalog = status.catalog[0]
        #expect(catalog.models[0].draft.reasoning?.kind == "fixed")
        #expect(catalog.models[1].draft.reasoning == nil)
        AppLocaleOverride.$current.withValue("en") {
            #expect(catalog.models[1].draft.reasoningSummary == "Reasoning · Level information unavailable")
        }
        draft.models[0] = catalog.models[2].draft
        #expect(draft.models[0].reasoning?.default == "low")
        #expect(draft.reasoningModel(for: draft.models[0]).reasoning?.default == "high")
        draft.models[0].editID("auto", catalog: catalog)
        #expect(draft.reasoningModel(for: draft.models[0]).reasoning?.kind == "fixed")
        #expect(draft.models[0].reasoning?.kind == "fixed")
        draft.models[0].editID("manual", catalog: catalog)
        #expect(draft.models[0].reasoning == nil)

        let proxy = raw.replacingOccurrences(of: #""source":"deepseek-official""#, with: #""source":"deepseek","base_url":"https://proxy.example/v1""#)
        state.status = try JSONDecoder().decode(ModelServiceSetupStatus.self, from: Data(proxy.utf8))
        #expect(state.availableCatalog.map(\.provider) == ["deepseek-official"])
        state.open(try #require(state.status?.services.first))
        #expect(state.draft?.allowsURLOverride == true)
        #expect(state.draft?.payload.base_url == "https://proxy.example/v1")
        #expect(state.draft?.payload.models?.first?.max_tokens == 512)
        #expect(state.draft?.payload.models?.first?.context_window == 1048576)
        #expect(state.draft?.payload.models?.first?.input == ["text"])
    }

    @Test func malformedCapabilitiesDoNotSubmitNewKey() async throws {
        let origin = URL(string: "https://\(UUID().uuidString).example.test")!
        let transport = ModelServiceTestTransport(responses: [try snapshotData(revision: "r1")], authConfig: "{}")
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let client = IMClient(baseURL: origin, session: session)
        let input = ModelServiceSetupInput(action: .discover, protocolName: "openai-responses", base_url: "https://example.test/v1", api_key: "marker")
        await #expect(throws: (any Error).self) { try await client.modelServices(nodeID: "node", input: input) }
        #expect(await transport.paths.isEmpty)
    }

    @Test func editingSnapshotPreservesModelMetadataAndOmitsBlankStoredKey() throws {
        let status = try snapshot(revision: "original")
        var draft = ModelServiceDraft(service: try #require(status.services.first), revision: status.revision)
        draft.display_name = "  新服务名称  "
        let data = try JSONEncoder().encode(draft.payload)
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(body["action"] as? String == "verify_save")
        #expect(body["operation_id"] as? String != nil)
        #expect(body["revision"] as? String == "original")
        #expect(body["provider"] as? String == "team")
        #expect(body["display_name"] as? String == "新服务名称")
        #expect(body["protocol"] as? String == "openai-responses")
        #expect(body["api_key"] == nil)
        let models = try #require(body["models"] as? [[String: Any]])
        #expect(models.first?["id"] as? String == "research-model")
        #expect(models.first?["context_window"] as? Int == 128_000)
        #expect(models.first?["max_tokens"] as? Int == 8_000)
        #expect(models.first?["input"] as? [String] == ["text", "image"])
        #expect(models.first?["name"] == nil)
        #expect(draft.api_key.isEmpty)
        #expect(draft.credential_stored)
        let catalog = try #require(status.catalog.first?.models.first?.draft)
        #expect(catalog.context_window == 64_000)
        #expect(catalog.max_tokens == 4_000)
        #expect(catalog.input == ["text", "image"])
    }

    @Test func leavingCatalogClearsInheritedFieldsBeforeEncoding() throws {
        let catalog = try #require(snapshot(revision: "r1").catalog.first)
        var draft = ModelServiceDraft(catalog: catalog, revision: "r1")
        let row = draft.models[0].editorID
        draft.models[0].editID("text-mini", catalog: catalog)
        #expect(draft.models[0].editorID == row)
        let data = try JSONEncoder().encode(draft.payload)
        let body = try #require(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let models = try #require(body["models"] as? [[String: Any]])
        #expect(models.first?["id"] as? String == "text-mini")
        #expect(models.first?.count == 1)
    }

    @Test func typedCatalogPrefixDoesNotOwnManualOverrides() throws {
        let original = try #require(snapshot(revision: "r1").catalog.first)
        let prefix = ModelServiceCatalog.Model(id: "text", name: "Team", contextWindow: 1000, maxTokens: 500, inputModalities: ["text"])
        let catalog = ModelServiceCatalog(provider: original.provider, display_name: original.display_name, models: original.models + [prefix])
        var draft = ModelServiceDraft(catalog: catalog, revision: "r1")
        draft.models[0].display_name = "Team"
        draft.models[0].context_window = 1000
        draft.models[0].input = ["text"]
        draft.models[0].editID("text", catalog: catalog)
        draft.models[0].editID("text-private", catalog: catalog)
        let saved = try #require(draft.payload.models?.first)
        #expect(saved.id == "text-private")
        #expect(saved.display_name == "Team")
        #expect(saved.context_window == 1000)
        #expect(saved.max_tokens == nil)
        #expect(saved.input == ["text"])
    }

    @MainActor @Test func conflictChoicesPreserveDraftOrReplaceEntireSelectedService() throws {
        let state = ModelServicesState(client: IMClient(baseURL: URL(string: "https://im.example.test")!), nodeID: "node")
        state.status = try snapshot(revision: "old")
        state.open(try #require(state.status?.services.first))
        state.draft?.display_name = "旅行模型"
        state.draft?.base_url = "https://travel.example/v1"
        state.draft?.models = [.init(id: "travel-model", input: ["text"])]
        state.draft?.api_key = "replacement"
        state.status = try snapshot(revision: "latest")
        state.comparison = state.status
        #expect(state.conflict)
        state.keepDraft()
        #expect(state.draft?.revision == "latest")
        #expect(state.draft?.models.map(\.id) == ["travel-model"])
        #expect(state.draft?.api_key == "replacement")
        state.comparison = state.status
        state.replaceDraft()
        #expect(state.draft?.display_name == "团队模型")
        #expect(state.draft?.base_url == "https://team.example/v1")
        #expect(state.draft?.models.map(\.id) == ["research-model", "fast-model"])
        #expect(state.draft?.protocolName == "openai-responses")
        #expect(state.draft?.models.first?.context_window == 128_000)
        #expect(state.draft?.api_key == "")
        #expect(state.draft?.revision == "latest")
        state.closeEditor(); state.open()
        #expect(state.draft?.provider == nil)
        #expect(state.draft?.display_name.isEmpty == true)
        #expect(state.draft?.models.map(\.id) == [""])
    }

    @MainActor @Test func stoppingWaitPreservesDraftAndReloadsOwnFailure() async throws {
        let transport = ModelServiceTestTransport(responses: [
            try snapshotData(revision: "r1", operation: #"{"id":"own","state":"testing"}"#),
            try snapshotData(revision: "r1", operation: #"{"id":"own","state":"failed","error":{"code":"connection_failed","message":"Failed"}}"#),
            try snapshotData(revision: "r1", operation: #"{"id":"own","state":"testing","phase":"verified"}"#),
            try snapshotData(revision: "r2", operation: #"{"id":"own","state":"succeeded"}"#)
        ])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")
        state.open(try #require(state.status?.services.first))
        state.draft?.display_name = "新名称"
        state.draft?.models[1].id = "new-model"
        await state.save()
        #expect(state.trackedID != nil)
        state.stopWaiting()
        #expect(!state.shouldPoll)
        #expect(!state.canWrite)
        await state.load()
        #expect(state.draft?.display_name == "新名称")
        #expect(state.error?.code == "connection_failed")
        #expect(!state.pending)
        #expect(state.canWrite)
        await state.save()
        #expect(state.draft == nil)
        #expect(state.trackedID == nil)
        #expect(state.notice != nil)
        let actions = await transport.actions
        #expect(actions == ["verify_save", "status", "verify_save", "confirm_save"])
    }

    @MainActor @Test func renameCompletesWithoutConfirmCancelOrSetupCredit() async throws {
        let transport = ModelServiceTestTransport(responses: [
            try snapshotData(revision: "r2", operation: #"{"id":"own","state":"succeeded"}"#)
        ])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")
        state.open(try #require(state.status?.services.first))
        state.draft?.display_name = "Renamed"
        await state.save()
        #expect(!state.pending)
        #expect(state.draft == nil)
        #expect(state.verifiedSetupID == nil)
        let actions = await transport.actions
        #expect(actions == ["verify_save"])
    }

    @MainActor @Test func unverifiedSaveRequiresExplicitChoiceAndDoesNotProvideSetupCredit() async throws {
        let transport = ModelServiceTestTransport(responses: [
            try snapshotData(revision: "r1", operation: #"{"id":"own","state":"testing","phase":"unverified"}"#),
            try snapshotData(revision: "r2", operation: #"{"id":"own","state":"succeeded","unverified":true}"#)
        ])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")
        state.open(try #require(state.status?.services.first))
        state.draft?.provider = nil
        state.draft?.api_key = "edited"
        await state.save()
        #expect(state.canContinue)
        #expect(state.draft?.api_key == "edited")
        await state.confirmSave(allow: true)
        #expect(state.verifiedSetupID == nil)
        #expect(state.draft == nil)
        let last = await transport.lastInput
        #expect(last["allow_unverified"] == .bool(true))
        #expect(last["action"] == .string("confirm_save"))
        #expect(last["api_key"] == nil)
    }

    @MainActor @Test func offlineVerificationExplainsTheRejectionWithoutOfferingBypass() async throws {
        let transport = ModelServiceTestTransport(responses: [
            Data(#"{"detail":{"code":"agent_node_offline","message":"private detail"}}"#.utf8)
        ], status: 409)
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let check = RuntimeCheck()
        let result = await check.authorize(IMClient(baseURL: origin, session: session),
                                           candidate: RuntimeCandidate(node: "node", runtime: "dsh", model: "a"), allow: false)
        #expect(result == nil && !check.canContinue && !check.busy)
        #expect(check.issue?.contains(runtimeRecoveryReason("agent_node_offline")) == true)
        #expect(check.issue?.contains("private detail") == false)
    }

    @MainActor @Test func savedModelTestAndRestartAreIndependent() async throws {
        let transport = ModelServiceTestTransport(responses: [
            Data(#"{"status":"timeout","ticket":"late"}"#.utf8),
            Data(#"{"status":"verified","ticket":"discard"}"#.utf8),
            Data(#"{"ok":true,"resumed":true}"#.utf8),
            Data(#"{"ok":false,"message":"resume_failed"}"#.utf8)
        ])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let client = IMClient(baseURL: origin, session: session)
        let check = RuntimeCheck()
        let saved = RuntimeCandidate(node: "node", runtime: "dsh", model: "saved")
        await check.testModel(client, candidate: saved)
        #expect(check.issue != nil && !check.canContinue && !check.busy)
        await check.testModel(client, candidate: saved)
        #expect(check.testPassed && !check.canContinue && !check.busy)
        let body = await transport.lastInput
        #expect(body["default_model"] == .string("saved"))
        let store = AgentLifecycleStore()
        let enabled = try JSONDecoder().decode(AgentLifecycleSnapshot.self, from: Data(
            #"{"agent_id":"a","desired":"enabled","revision":2,"applied_revision":2,"observed":"enabled"}"#.utf8))
        store.applyBroadcast(enabled, expectedAgentID: "a")
        await store.restart(client: client, agentID: "a", canManage: false, online: true)
        await store.restart(client: client, agentID: "a", canManage: true, online: false)
        #expect(store.restartMessage == nil)
        await store.restart(client: client, agentID: "a", canManage: true, online: true)
        #expect(store.restartMessage == L("助手已重启，已提交继续处理未完成工作的请求。", "Assistant restarted. Requested continuation of unfinished work."))
        let input = await transport.lastInput
        #expect(input.isEmpty)
        await store.restart(client: client, agentID: "a", canManage: true, online: true)
        #expect(store.restartMessage == L("工作已中断，尚未确认能否继续。请先查看工作记录，避免重复操作。", "Work interrupted. Continuation not confirmed. Check work records before retrying."))
        let paths = await transport.paths
        #expect(paths == [saved.path, saved.path, "/im/v1/agents/a/restart", "/im/v1/agents/a/restart"])
        store.bind(agentID: "b")
        #expect(store.restartMessage == nil)
    }

    @MainActor @Test func customEngineFailureAndTimeoutStayBoundToTheCandidate() async throws {
        let transport = ModelServiceTestTransport(responses: [
            Data(#"{"status":"failed","code":"model_not_found"}"#.utf8),
            Data(#"{"status":"timeout","ticket":"late"}"#.utf8),
            Data(#"{"status":"verified","ticket":"ok"}"#.utf8)
        ])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let client = IMClient(baseURL: origin, session: session)
        let check = RuntimeCheck()
        let a = RuntimeCandidate(node: "node", runtime: "acp:office", model: "a", setupOperationID: "unrelated")
        let b = RuntimeCandidate(node: "node", runtime: "acp:office", model: "b")
        let failed = await check.authorize(client, candidate: a, allow: false)
        #expect(failed == nil && !check.canContinue)
        let body = await transport.lastInput
        #expect(body["main_runtime"] == .string("acp:office"))
        #expect(body["setup_operation_id"] == nil)
        let timeout = await check.authorize(client, candidate: a, allow: false)
        #expect(timeout == nil && check.canContinue)
        let stale = await check.authorize(client, candidate: b, allow: true)
        #expect(stale == nil)
        let verified = await check.authorize(client, candidate: b, allow: false)
        #expect(verified == .object(["ticket":.string("ok")]))
    }

    @MainActor @Test func accessDeniedIdentifiesTheModelAndPreservesTheDraft() async throws {
        let failure = #"{"id":"own","state":"failed","error":{"code":"access_denied","message":"raw","failed_model":"gpt-6.3-astra","http_status":403}}"#
        let transport = ModelServiceTestTransport(responses: [try snapshotData(revision: "r1", operation: failure)])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")
        state.open(try #require(state.status?.services.first))
        state.draft?.models[1].id = "gpt-6.3-astra"
        await state.save()
        let message = formatModelServiceError(try #require(state.error))
        #expect(message.contains("gpt-6.3-astra") && message.contains("HTTP 403"))
        #expect(!message.contains("raw") && !message.contains("密钥") && !message.contains("API key"))
        #expect(state.draft?.models[1].id == "gpt-6.3-astra")
        #expect(state.status?.services.first?.models[1].id == "fast-model")
        #expect(state.canWrite)
    }

    @MainActor @Test func overwrittenOperationRequiresReviewAndCanRecoverWithoutClaimingSuccess() async throws {
        let transport = ModelServiceTestTransport(responses: [
            try snapshotData(revision: "r1", operation: #"{"id":"own","state":"testing"}"#),
            try snapshotData(revision: "r2", operation: #"{"id":"later","state":"testing"}"#),
            try snapshotData(revision: "r2", operation: #"{"id":"later","state":"succeeded"}"#)
        ])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")
        state.open(try #require(state.status?.services.first))
        state.draft?.display_name = "保留的草稿"
        await state.save(); state.stopWaiting()
        await state.load()
        #expect(state.trackedID == nil)
        #expect(state.pending) // The later operation still runs on the computer.
        #expect(state.needsReview)
        #expect(state.comparison == nil)
        #expect(state.draft?.display_name == "保留的草稿")
        await state.load(compare: true)
        #expect(!state.pending)
        #expect(state.conflict)
        #expect(state.draft != nil) // Foreign success never claims this draft was saved.
        state.keepDraft()
        #expect(!state.conflict)
        #expect(state.canWrite)
        #expect(state.draft?.revision == "r2")
        #expect(state.draft?.display_name == "保留的草稿")
    }

    @Test func encodesCustomReasoningEffortsValidatesGeminiAndMergesDiscoveredModelsSafely() throws {
        var draft = ModelServiceDraft(revision: "r1")
        draft.display_name = "Anthropic Relay"
        draft.protocolName = "anthropic-messages"
        draft.base_url = "https://claude.nanoim.win/v1"
        #expect(draft.hasAnthropicTrailingV1)
        #expect(draft.baseURLPrompt == "https://api.example.com")

        draft.protocolName = "google-generative-ai"
        draft.base_url = "https://generativelanguage.googleapis.com/v1beta"
        #expect(!draft.hasAnthropicTrailingV1)
        #expect(draft.baseURLPrompt == "https://api.example.com/v1beta")
        var geminiModel = ModelServiceModel(id: "gemini-2.5-pro", input: ["text"])
        geminiModel.reasoningRows = [
            ReasoningEffortRow(level: "off", value: ""),
            ReasoningEffortRow(level: "low", value: "low"),
        ]
        geminiModel.reasoningTouched = true
        draft.models = [geminiModel]
        #expect(draft.validationError != nil)

        // Keyless Gemini with valid 4-level reasoning passes validation consistently with other custom protocols.
        draft.models[0].reasoningRows = ModelServiceModel.defaultRows(for: "google-generative-ai")
        #expect(draft.validationError == nil)

        draft.api_key = "gm-secret"
        #expect(draft.validationError == nil)

        let encoded = try JSONEncoder().encode(draft.payload)
        let json = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        let models = try #require(json["models"] as? [[String: Any]])
        let efforts = try #require(models.first?["reasoning_efforts"] as? [String: String])
        #expect(efforts == ["minimal": "minimal", "low": "low", "medium": "medium", "high": "high"])

        // Disabling reasoning explicitly encodes null on save.
        draft.models[0].reasoningRows = nil
        draft.models[0].reasoningTouched = true
        let disabledData = try JSONEncoder().encode(draft.payload)
        let disabledJson = try #require(JSONSerialization.jsonObject(with: disabledData) as? [String: Any])
        let disabledModels = try #require(disabledJson["models"] as? [[String: Any]])
        #expect(disabledModels.first?["reasoning_efforts"] is NSNull)

        // Merging discovered models preserves unlisted manual models and keeps edited fields of retained models.
        draft.models = [
            ModelServiceModel(id: "manual-only", display_name: "Keep Me", input: ["text"]),
            ModelServiceModel(id: "upstream-1", display_name: "Custom Name", context_window: 99_000, input: ["text", "image"]),
        ]
        let candidates = [
            DiscoveredModel(id: "upstream-1", name: "Upstream 1", context_window: 128_000, max_tokens: nil, input: ["text"]),
            DiscoveredModel(id: "upstream-2", name: "Upstream 2", context_window: 64_000, max_tokens: 4_000, input: ["text"]),
        ]
        draft.mergeDiscoveredModels(candidates, selectedIDs: ["upstream-1", "upstream-2"])
        #expect(draft.models.map(\.id) == ["manual-only", "upstream-1", "upstream-2"])
        #expect(draft.models[1].display_name == "Custom Name")
        #expect(draft.models[1].context_window == 99_000)
        #expect(draft.models[2].context_window == 64_000)

        // Shared reasoning level labels cover off and minimal.
        #expect(reasoningLevelLabel("off") != "off")
        #expect(reasoningLevelLabel("minimal") != "minimal")
        #expect(reasoningLevelLabel("custom-tier") == "custom-tier")
    }

    @MainActor @Test func discoverRunsIndependentlyOfWriteTrackingAndFormatsRedactedDiagnostics() async throws {
        let discoverPayload = #"{"revision":"r1","default_model":"team/research-model","workspace_base":"/workspace","models":[],"services":[],"catalog":[],"discovered_models":[{"id":"claude-opus","name":"Claude Opus","context_window":200000}]}"#
        let transport = ModelServiceTestTransport(responses: [Data(discoverPayload.utf8)])
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")
        state.open(try #require(state.status?.services.first))
        await state.discover()
        #expect(state.trackedID == nil)
        #expect(state.discoverError == nil)
        #expect(state.discoveredModels?.map(\.id) == ["claude-opus"])
        let actions = await transport.actions
        #expect(actions == ["discover"])

        let inUse = ModelServiceSetupError(code: "reasoning_effort_in_use", message: "raw")
        #expect(formatModelServiceError(inUse).contains(L("推理强度", "reasoning effort")))
        let v1Err = ModelServiceSetupError(code: "anthropic_base_url_v1", message: "raw", http_status: 401)
        #expect(formatModelServiceError(v1Err).contains("/v1"))
        let timeout = ModelServiceSetupError(code: "verification_timeout", message: "raw", http_status: 408, failed_model: "model-b")
        #expect(formatModelServiceError(timeout).contains("HTTP 408"))
        #expect(formatModelServiceError(timeout).contains("model-b"))
        let missingErr = ModelServiceSetupError(code: "model_not_found", message: "raw", http_status: 404, failed_model: "ghost-m")
        #expect(formatModelServiceError(missingErr).contains("ghost-m"))
    }

    @MainActor @Test func closingEditorOrChangingSourceCancelsInFlightDiscover() async throws {
        let discoverResponse = Data(#"{"revision":"r1","default_model":"","workspace_base":"/w","models":[],"services":[],"catalog":[],"discovered_models":[{"id":"stale-model","name":"Stale"}]}"#.utf8)
        let transport = ModelServiceTestTransport(responses: [discoverResponse, discoverResponse], delayNanoseconds: 80_000_000)
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")

        // 1. Closing the editor cancels in-flight discovery and suppresses stale results.
        state.open(try #require(state.status?.services.first))
        let task1 = Task { await state.discover() }
        try await Task.sleep(nanoseconds: 10_000_000)
        state.closeEditor()
        await task1.value
        #expect(state.discoveredModels == nil)
        #expect(state.discoverError == nil)
        #expect(!state.discovering)

        // 2. Switching draft.source from custom to a catalog provider cancels in-flight discovery via didSet.
        state.open(nil)
        state.draft?.base_url = "https://team.example/v1"
        let task2 = Task { await state.discover() }
        try await Task.sleep(nanoseconds: 10_000_000)
        let catalogItem = try #require(state.catalog.first)
        state.draft = ModelServiceDraft(catalog: catalogItem, revision: "r1")
        await task2.value
        #expect(state.discoveredModels == nil)
        #expect(state.discoverError == nil)
        #expect(!state.discovering)
    }

    @MainActor @Test func distinguishesUnconfirmedSaveTimeoutFromRevisionConflict() async throws {
        let sameRevisionResponse = try snapshotData(revision: "r1")
        let transport = SequencedTimeoutModelServiceTransport(
            timeoutError: URLError(.timedOut),
            followUpResponses: [sameRevisionResponse]
        )
        let origin = URL(string: "https://im.example.test")!
        let session = Session(baseURL: origin, transport: transport, credentials: LocalMemoryCredentials())
        _ = try await session.login(username: "test", password: "test")
        let state = ModelServicesState(client: IMClient(baseURL: origin, session: session), nodeID: "node")
        state.status = try snapshot(revision: "r1")
        state.open(try #require(state.status?.services.first))
        state.draft?.display_name = "Timeout Draft"

        await state.save()
        #expect(state.conflict)
        #expect(!state.hasRevisionConflict)
        #expect(state.effectiveReviewReason == .unconfirmed)

        // Reading latest configuration with unchanged revision r1 clears uncertainSubmission
        // but must keep .unconfirmed rather than flipping to .conflict.
        await state.load(compare: true)
        #expect(!state.uncertainSubmission)
        #expect(state.conflict)
        #expect(!state.hasRevisionConflict)
        #expect(state.effectiveReviewReason == .unconfirmed)

        // When a newer revision later arrives, effectiveReviewReason upgrades to .conflict.
        state.status = try snapshot(revision: "r2")
        #expect(state.hasRevisionConflict)
        #expect(state.effectiveReviewReason == .conflict)
    }

    private func snapshot(revision: String) throws -> ModelServiceSetupStatus {
        try JSONDecoder().decode(ModelServiceSetupStatus.self, from: snapshotData(revision: revision))
    }
    private func snapshotData(revision: String, operation: String? = nil) throws -> Data {
        let base = #"{"revision":"REVISION","default_model":"team/research-model","workspace_base":"/workspace","models":[],"services":[{"provider":"team","display_name":"团队模型","native":false,"source":"custom","protocol":"openai-responses","base_url":"https://team.example/v1","credential_stored":true,"models":[{"name":"team/research-model","id":"research-model","display_name":"研究模型","context_window":128000,"max_tokens":8000,"input":["text","image"]},{"name":"team/fast-model","id":"fast-model"}]}],"catalog":[{"provider":"openai","display_name":"OpenAI","models":[{"id":"catalog-model","name":"Catalog","contextWindow":64000,"maxTokens":4000,"inputModalities":["text","image"]}]}]}"#
        var object = try #require(JSONSerialization.jsonObject(with: Data(base.replacingOccurrences(of: "REVISION", with: revision).utf8)) as? [String: Any])
        if let operation { object["operation"] = try JSONSerialization.jsonObject(with: Data(operation.utf8)) }
        return try JSONSerialization.data(withJSONObject: object)
    }
}

private actor ModelServiceTestTransport: HTTPTransport {
    var responses: [Data]
    var actions: [String] = []
    var paths: [String] = []
    var lastInput: [String:JSONValue] = [:]
    private var operationID: String?
    let status: Int
    let delayNanoseconds: UInt64
    let authConfig: String
    init(responses: [Data], status: Int = 200, delayNanoseconds: UInt64 = 0, authConfig: String = #"{"registration_mode":"invite","email_enabled":false,"email_verification_required":false,"password_reset_mode":"admin","oauth_providers":[],"team_name":"Crewden","public_application_enabled":false}"#) {
        self.authConfig = authConfig
        self.responses = responses
        self.status = status
        self.delayNanoseconds = delayNanoseconds
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let data: Data
        if request.url?.path == "/im/v1/auth/login" {
            data = Data(#"{"access_token":"access","refresh_token":"refresh","user":{"id":"test","username":"test","display_name":"Test","owner_id":"test","locale":"zh","default_entry_node_id":null,"membership_status":"active","team_role":"member","is_company_admin":false,"owned_node_ids":[],"created_at":"2026-10-22"}}"#.utf8)
        } else if request.url?.path == "/im/v1/auth/config" {
            data = Data(authConfig.utf8)
        } else {
            if delayNanoseconds > 0 {
                try await Task.sleep(nanoseconds: delayNanoseconds)
            }
            let input = try JSONDecoder().decode([String: JSONValue].self, from: request.httpBody ?? Data())
            paths.append(request.url!.path)
            actions.append(input["action"]?.stringValue ?? "")
            lastInput = input
            if input["action"] == .string("verify_save") { operationID = input["operation_id"]?.stringValue }
            if input["action"] == .string("confirm_save") { #expect(input["operation_id"]?.stringValue == operationID) }
            let raw = responses.removeFirst()
            data = operationID.map { Data(String(decoding: raw, as: UTF8.self).replacingOccurrences(of: "own", with: $0).utf8) } ?? raw
        }
        return (data, HTTPURLResponse(url: request.url!, statusCode: request.url?.path == "/im/v1/auth/login" ? 200 : status, httpVersion: nil, headerFields: [:])!)
    }
}

private actor SequencedTimeoutModelServiceTransport: HTTPTransport {
    let timeoutError: Error
    var failedOnce = false
    var followUpResponses: [Data]
    init(timeoutError: Error, followUpResponses: [Data]) {
        self.timeoutError = timeoutError
        self.followUpResponses = followUpResponses
    }
    func data(for request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        if request.url?.path == "/im/v1/auth/login" {
            let data = Data(#"{"access_token":"access","refresh_token":"refresh","user":{"id":"test","username":"test","display_name":"Test","owner_id":"test","locale":"zh","default_entry_node_id":null,"membership_status":"active","team_role":"member","is_company_admin":false,"owned_node_ids":[],"created_at":"2026-10-22"}}"#.utf8)
            return (data, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: [:])!)
        }
        if !failedOnce {
            failedOnce = true
            throw timeoutError
        }
        let next = followUpResponses.removeFirst()
        return (next, HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: [:])!)
    }
}
