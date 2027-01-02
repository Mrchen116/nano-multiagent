import Testing
import Foundation
@testable import NanoIM

@Suite("Unified runtime permission modes (feat-1280)")
struct RuntimePermissionModesTests {
    @Test("DSH presets expose only ask/smart/full-auto without auto-cc or auto-dsh")
    func dshPresetsAndRiskTiers() {
        let ids = RuntimeModeCatalog.dshPresets.map(\.id)
        #expect(ids == ["ask", "smart", "full-auto"])
        #expect(!ids.contains("cc"))
        #expect(!ids.contains("auto-cc"))
        #expect(!ids.contains("auto-dsh"))

        #expect(RuntimeModeCatalog.inferRiskTier("ask") == "conservative")
        #expect(RuntimeModeCatalog.inferRiskTier("read-only") == "conservative")
        #expect(RuntimeModeCatalog.inferRiskTier("smart") == "balanced")
        #expect(RuntimeModeCatalog.inferRiskTier("auto-review") == "balanced")
        #expect(RuntimeModeCatalog.inferRiskTier("full-auto") == "elevated")
        #expect(RuntimeModeCatalog.inferRiskTier("turbo") == "elevated")
        #expect(RuntimeModeCatalog.inferRiskTier("bypassPermissions") == "elevated")
    }

    @Test("External CLI presets preserve native mode names and defaults")
    func externalNativePresets() {
        #expect(RuntimeModeCatalog.defaultMode(for: "dsh") == "smart")
        #expect(RuntimeModeCatalog.defaultMode(for: "codex") == "auto-review")
        #expect(RuntimeModeCatalog.defaultMode(for: "claude") == "auto")
        #expect(RuntimeModeCatalog.defaultMode(for: "antigravity") == "auto")

        let codexNames = RuntimeModeCatalog.codexPresets.map(\.displayLabel)
        #expect(codexNames.contains("workspace-write · never"))
        #expect(codexNames.contains("danger-full-access · never"))

        let claudeIDs = RuntimeModeCatalog.claudePresets.map(\.id)
        #expect(claudeIDs == ["default", "acceptEdits", "auto", "bypassPermissions"])
    }

    @Test("AgentDraft encodes runtime_mode and resets it on cross-engine switch")
    func agentDraftRuntimeModeLifecycle() {
        var draft = AgentDraft()
        draft.display_name = "Helper"
        draft.main_runtime = "dsh"
        draft.runtime_mode = "full-auto"

        let before = draft.payload(version: 1)
        #expect(before["runtime_mode"] == .string("full-auto"))

        draft.switchMainRuntime(to: "codex")
        #expect(draft.runtime_mode == "")

        let after = draft.payload(version: 2)
        #expect(after["runtime_mode"] == .null)
    }

    @Test("NodeRuntimeSettingsDraft encodes runtime_default_modes cleanly")
    func nodeRuntimeDefaultModesPayload() {
        var draft = NodeRuntimeSettingsDraft(worker_runtimes: ["dsh", "codex"], tool_approval_model: "")
        draft.runtime_default_modes = ["dsh": "full-auto", "codex": nil]
        let payload = draft.payload()
        guard case .object(let modes) = payload["runtime_default_modes"] else {
            Issue.record("Expected runtime_default_modes object")
            return
        }
        #expect(modes["dsh"] == .string("full-auto"))
        #expect(modes["codex"] == .null)
    }

    @Test("NodeRuntimeSettingsDraft omits runtime_default_modes when untouched")
    func nodeRuntimeDefaultModesUntouchedOmitted() {
        let draft = NodeRuntimeSettingsDraft(worker_runtimes: ["dsh", "codex"], tool_approval_model: "")
        let payload = draft.payload()
        #expect(payload["runtime_default_modes"] == nil)
    }

    @Test("External CLI PA payload preserves PA management tools when personal=true")
    func externalCliPersonalAgentPreservesManagementTools() {
        var draft = AgentDraft()
        draft.display_name = "My PA"
        draft.main_runtime = "codex"
        draft.runtime_mode = "workspace-full-auto"
        draft.tool_allowlist = ["crewden", "agent_creation", "agent_management", "node_management"]
        let payload = draft.payload(version: 3, creating: false, personal: true)
        guard case .array(let tools) = payload["tool_allowlist"] else {
            Issue.record("Expected tool_allowlist array")
            return
        }
        let names = tools.compactMap(\.stringValue)
        #expect(names.contains("agent_creation"))
        #expect(names.contains("agent_management"))
        #expect(names.contains("node_management"))
    }

    @Test("PendingModeEscalation retains empty rawValue when confirming elevated computer default")
    func pendingEscalationPreservesInheritRawValue() {
        let elevated = RuntimeModeOption(id: "full-auto", name: "本地全自动", description: nil, risk_tier: "elevated")
        let pending = PendingModeEscalation(rawValue: "", option: elevated)
        #expect(pending.rawValue == "")
        #expect(pending.option.id == "full-auto")
    }
}
