import Foundation
import Testing
@testable import NanoIM

@MainActor
struct AgentCapabilityQueueStoreTests {
    private func makeCapabilities() -> AgentCapabilities {
        let computerUse = AgentFeature(
            key: "computer_use",
            label_i18n: "feature.computer_use.label",
            help_i18n: "feature.computer_use.help",
            default_on: false,
            available: true,
            requires: .init(features: [], tools: ["computer_use"], skills: ["nano-computer-use"])
        )
        let dreaming = AgentFeature(
            key: "dreaming",
            label_i18n: "feature.dreaming.label",
            help_i18n: "feature.dreaming.help",
            default_on: true,
            available: true,
            requires: .init(features: [], tools: ["read"], skills: [])
        )
        return AgentCapabilities(
            fixed_tools: [],
            node_id: "node-mac",
            models: [],
            skills: [.init(name: "nano-computer-use")],
            tools: [.init(name: "read"), .init(name: "computer_use")],
            features: [computerUse, dreaming],
            desktop_permissions: .init(platform: "darwin", available: true, accessibility: true, screen_recording: true)
        )
    }

    private func makeConfig(
        version: Int = 5,
        features: [String: Bool] = ["computer_use": false, "dreaming": true],
        tools: [String]? = nil
    ) throws -> AgentConfig {
        let effectiveTools = tools ?? (features["computer_use"] == true ? ["read", "computer_use"] : ["read"])
        let raw: [String: Any] = [
            "agent_id": "zen-ios",
            "owner_id": "u1",
            "node_id": "node-mac",
            "node_name": "Mac mini",
            "display_name": "禅",
            "description": "",
            "skills": [] as [String],
            "skills_selection_mode": "explicit_denylist",
            "tool_allowlist": effectiveTools,
            "collaboration_scope": "private",
            "main_runtime": "dsh",
            "default_model": "gpt-5.4",
            "model_fallbacks": [] as [String],
            "reasoning_effort": "medium",
            "work_mode": "global",
            "execution_mode": "super",
            "heartbeat_interval_minutes": 0,
            "features": features,
            "profile_version": version,
            "updated_at": "2026-12-24T10:00:00Z",
        ]
        let data = try JSONSerialization.data(withJSONObject: raw)
        return try JSONDecoder().decode(AgentConfig.self, from: data)
    }

    private func makeSnapshot(
        config: AgentConfig,
        pending: AgentPendingOperation? = nil,
        online: Bool = true
    ) throws -> AgentConfigSnapshot {
        let cfgData = try JSONEncoder().encode(config)
        let cfgObj = try JSONSerialization.jsonObject(with: cfgData)
        var pendingObj: Any = NSNull()
        if let pending {
            let pData = try JSONEncoder().encode(pending)
            pendingObj = try JSONSerialization.jsonObject(with: pData)
        }
        let raw: [String: Any] = [
            "node": ["state": online ? "online" : "offline"],
            "config": cfgObj,
            "display": ["source": "unavailable"],
            "pending_operation": pendingObj,
            "ready": online && pending == nil,
        ]
        let data = try JSONSerialization.data(withJSONObject: raw)
        return try JSONDecoder().decode(AgentConfigSnapshot.self, from: data)
    }

    @Test func foreignPendingPausesWithoutRetryStormAndResumesWhenCleared() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        var patchCalls = 0

        let store = AgentCapabilityQueueStore(
            patchConfig: { _, _ in
                patchCalls += 1
                if patchCalls == 1 {
                    throw APIError(
                        status: 503,
                        detail: "busy",
                        code: "config_apply_pending",
                        operationId: "foreign-op",
                        changedKeys: ["feature:heartbeat"],
                        reason: "waiting_idle"
                    )
                }
                return try makeConfig(version: 7, features: ["computer_use": true, "dreaming": true])
            }
        )

        store.syncContext(
            agentID: "zen-ios",
            serverBase: base,
            capabilities: caps,
            personal: false,
            computerName: "Mac mini",
            pendingOperation: nil,
            client: nil
        )
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        try await Task.sleep(for: .milliseconds(60))

        #expect(patchCalls == 1)
        #expect(store.isBlockedByForeignPending(for: "zen-ios") == true)
        #expect(store.items(for: "zen-ios").first?.phase == .queued)

        _ = store.reconcileFromServer(
            agentID: "zen-ios",
            confirmed: try makeConfig(version: 6, features: ["computer_use": false, "dreaming": true]),
            capabilities: caps,
            pendingOperation: nil,
            nodeOnline: true
        )
        try await Task.sleep(for: .milliseconds(60))

        #expect(patchCalls == 2)
        #expect(store.items(for: "zen-ios").isEmpty)
        #expect(store.latestServerBase(for: "zen-ios")?.profile_version == 7)
    }

    @Test func backgroundQueueSurvivesDetachAndDrainsRemainingToggleInChat() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        var patchedVersions: [Int] = []
        let settledSnapshot = try makeSnapshot(
            config: try makeConfig(version: 6, features: ["computer_use": true, "dreaming": true]),
            pending: nil
        )

        let store = AgentCapabilityQueueStore(
            patchConfig: { _, payload in
                let version = Int(payload["profile_version"]?.intValue ?? 0)
                patchedVersions.append(version)
                if patchedVersions.count == 1 {
                    throw APIError(
                        status: 503,
                        detail: "waiting",
                        code: "config_apply_pending",
                        operationId: "op-cu",
                        changedKeys: ["feature:computer_use"],
                        reason: "waiting_idle"
                    )
                }
                return try makeConfig(version: version + 1, features: ["computer_use": true, "dreaming": false])
            },
            fetchSettings: { _ in settledSnapshot }
        )

        store.syncContext(
            agentID: "zen-ios",
            serverBase: base,
            capabilities: caps,
            personal: false,
            computerName: "Mac mini",
            pendingOperation: nil,
            client: nil
        )
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "dreaming", enabled: false)])
        try await Task.sleep(for: .milliseconds(60))

        // Navigate away to Chat -> view detaches, queue must remain alive!
        store.detachView(agentID: "zen-ios")
        #expect(store.hasActiveView(for: "zen-ios") == false)
        let detachedItems = store.items(for: "zen-ios")
        #expect(detachedItems.count == 2)
        #expect(detachedItems[0].phase == LocalCapabilityOperation.Phase.waitingIdle)
        #expect(detachedItems[1].phase == LocalCapabilityOperation.Phase.queued)

        // Background WS event triggers reconcileInBackground -> settles item #1 and drains item #2 with v6!
        await store.reconcileInBackground(agentID: "zen-ios", client: nil)
        try await Task.sleep(for: .milliseconds(60))

        #expect(patchedVersions == [5, 6])
        #expect(store.items(for: "zen-ios").isEmpty)
        #expect(store.latestServerBase(for: "zen-ios")?.profile_version == 7)

        // Stale GET returning v5 after background commit to v7 must NOT downgrade monotonic baseline.
        let monotonic = store.reconcileFromServer(
            agentID: "zen-ios",
            confirmed: base,
            capabilities: caps,
            pendingOperation: nil,
            nodeOnline: true
        )
        #expect(monotonic.profile_version == 7)
    }

    @Test func verifyingTransitionsToWaitingIdleAndMatchesDefaultOnFeatures() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": false])
        struct TransportDrop: Error {}

        let store = AgentCapabilityQueueStore(
            patchConfig: { _, _ in throw TransportDrop() }
        )
        store.syncContext(
            agentID: "zen-ios",
            serverBase: base,
            capabilities: caps,
            personal: false,
            computerName: "Mac mini",
            pendingOperation: nil,
            client: nil,
            onVerifyNeeded: {}
        )
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "dreaming", enabled: true)])
        try await Task.sleep(for: .milliseconds(60))
        #expect(store.items(for: "zen-ios").first?.phase == .verifying)

        // Server actually accepted op as waiting_idle -> verifying MUST transition to waitingIdle.
        let pending = AgentPendingOperation(
            operation_id: "op-dream",
            status: "pending",
            changed_keys: ["feature:dreaming"],
            reason: "waiting_idle",
            started_at: nil
        )
        _ = store.reconcileFromServer(agentID: "zen-ios", confirmed: base, capabilities: caps, pendingOperation: pending, nodeOnline: true)
        #expect(store.items(for: "zen-ios").first?.phase == .waitingIdle)
        #expect(store.items(for: "zen-ios").first?.operationId == "op-dream")

        // Unrelated version bump with dreaming still false must NOT falsely pass waitingIdle!
        _ = store.reconcileFromServer(
            agentID: "zen-ios",
            confirmed: try makeConfig(version: 6, features: ["computer_use": false, "dreaming": false]),
            capabilities: caps,
            pendingOperation: nil,
            nodeOnline: true
        )
        #expect(store.items(for: "zen-ios").first?.phase == .error)

        // Retry -> drop again -> server omits default_on feature `dreaming` from map (implicitly true) -> matches!
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "dreaming", enabled: true)])
        try await Task.sleep(for: .milliseconds(60))
        #expect(store.items(for: "zen-ios").first?.phase == .verifying)
        _ = store.reconcileFromServer(
            agentID: "zen-ios",
            confirmed: try makeConfig(version: 7, features: ["computer_use": false]),
            capabilities: caps,
            pendingOperation: nil,
            nodeOnline: true
        )
        #expect(store.items(for: "zen-ios").isEmpty)
    }

    @Test func stackedViewTokenDetachDoesNotClobberIncomingViewAndStaleReconcileIgnoresOldVersion() async throws {
        let caps = makeCapabilities()
        let v5 = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        let v6 = try makeConfig(version: 6, features: ["computer_use": false, "dreaming": true])
        let store = AgentCapabilityQueueStore(
            patchConfig: { _, _ in
                throw APIError(
                    status: 503,
                    detail: "waiting",
                    code: "config_apply_pending",
                    operationId: "op-cu-6",
                    changedKeys: ["feature:computer_use"],
                    reason: "waiting_idle"
                )
            }
        )
        let settingsToken = UUID()
        let abilitiesToken = UUID()
        store.syncContext(agentID: "zen-ios", serverBase: v6, capabilities: caps, personal: false, computerName: "Mac mini", pendingOperation: nil, client: nil, viewToken: settingsToken)
        store.syncContext(agentID: "zen-ios", serverBase: v6, capabilities: caps, personal: false, computerName: "Mac mini", pendingOperation: nil, client: nil, viewToken: abilitiesToken)
        // Outgoing .settings onDisappear arrives after incoming .abilities onAppear -> must NOT detach .abilities!
        store.detachView(agentID: "zen-ios", viewToken: settingsToken)
        #expect(store.hasActiveView(for: "zen-ios") == true)

        // Fresh mount with no active queue/detached commit accepts monotonicServerBase(incoming: v5).
        #expect(store.monotonicServerBase(for: "zen-ios", incoming: v5).profile_version == 5)

        // Enqueue waitingIdle at v6 -> a stale GET returning v5 with pendingOperation=nil must NOT fail waitingIdle!
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        try await Task.sleep(for: .milliseconds(60))
        #expect(store.items(for: "zen-ios").first?.phase == .waitingIdle)
        let kept = store.reconcileFromServer(agentID: "zen-ios", confirmed: v5, capabilities: caps, pendingOperation: nil, nodeOnline: true)
        #expect(kept.profile_version == 6)
        #expect(store.items(for: "zen-ios").first?.phase == .waitingIdle)
    }

    @Test func desktopPermissionsSupportWindowsStatesWithoutMacTCC() {
        let winReady = DesktopPermissions(platform: "win32", available: true, state: "ready")
        #expect(winReady.isSupportedPlatform == true)
        #expect(winReady.resolvedState == "ready")
        #expect(winReady.needsAttention == false)

        let winFailed = DesktopPermissions(platform: "win32", available: false, state: "start_failed")
        #expect(winFailed.resolvedState == "start_failed")
        #expect(winFailed.needsAttention == true)
        #expect(winFailed.needsPermissionBadge == false)
        #expect(winFailed.needsRecoveryBadge == true)

        let macNeedsPerm = DesktopPermissions(platform: "darwin", available: true, state: "needs_permissions")
        #expect(macNeedsPerm.needsPermissionBadge == true)
        #expect(macNeedsPerm.needsRecoveryBadge == false)

        let winFallback = DesktopPermissions(platform: "win32", available: true, state: "needs_permissions")
        #expect(winFallback.resolvedState == "ready")
        #expect(winFallback.needsAttention == false)

        let linuxUnsupported = DesktopPermissions(platform: "linux", available: false, state: "unsupported")
        #expect(linuxUnsupported.isSupportedPlatform == false)
        #expect(linuxUnsupported.resolvedState == "unsupported")
        #expect(linuxUnsupported.needsAttention == false)
    }

    @Test func midFlightFlipBackWhileWaitingIdleNeverSnapsBackAndDrainsLatestIntent() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        var sentDesired: [Bool] = []

        let store = AgentCapabilityQueueStore(
            patchConfig: { _, payload in
                let features = payload["features"]?.objectValue ?? [:]
                let desired = features["computer_use"]?.boolValue ?? false
                sentDesired.append(desired)
                if sentDesired.count == 1 {
                    throw APIError(
                        status: 503,
                        detail: "waiting",
                        code: "config_apply_pending",
                        operationId: "op-on-1",
                        changedKeys: ["feature:computer_use"],
                        reason: "waiting_idle"
                    )
                }
                return try makeConfig(version: 7, features: ["computer_use": desired, "dreaming": true])
            }
        )

        store.syncContext(agentID: "zen-ios", serverBase: base, capabilities: caps, personal: false, computerName: "Mac mini", pendingOperation: nil, client: nil)
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        try await Task.sleep(for: .milliseconds(60))
        #expect(store.items(for: "zen-ios").first?.phase == .waitingIdle)

        // Flip back OFF while waitingIdle -> queued behind in-flight entry, projected draft stays OFF
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: false)])
        #expect(store.items(for: "zen-ios").count == 2)
        var projected = base.draft
        store.projectDraft(base: base, into: &projected, agentID: "zen-ios", capabilities: caps, personal: false)
        #expect(projected.features["computer_use"] == false)

        // Late old op-on-1 commits on server -> queued OFF drains immediately without snapping back
        let afterOn = try makeConfig(version: 6, features: ["computer_use": true, "dreaming": true])
        _ = store.reconcileFromServer(agentID: "zen-ios", confirmed: afterOn, capabilities: caps, pendingOperation: nil, nodeOnline: true)
        try await Task.sleep(for: .milliseconds(80))

        #expect(sentDesired == [true, false])
        #expect(store.items(for: "zen-ios").isEmpty)
    }

    @Test func supersededInFlightFailureIsSilentlyDiscardedWhenUserAlreadyFlippedBack() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        let store = AgentCapabilityQueueStore(
            patchConfig: { _, _ in
                throw APIError(
                    status: 503,
                    detail: "waiting",
                    code: "config_apply_pending",
                    operationId: "op-fail-old",
                    changedKeys: ["feature:computer_use"],
                    reason: "waiting_idle"
                )
            }
        )
        store.syncContext(agentID: "zen-ios", serverBase: base, capabilities: caps, personal: false, computerName: "Mac mini", pendingOperation: nil, client: nil)
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        try await Task.sleep(for: .milliseconds(60))
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: false)])

        store.markRejected(agentID: "zen-ios", operationID: "op-fail-old", message: "old rejection", errorCode: "agent_busy")
        _ = store.reconcileFromServer(agentID: "zen-ios", confirmed: base, capabilities: caps, pendingOperation: nil, nodeOnline: true)
        try await Task.sleep(for: .milliseconds(80))

        #expect(store.items(for: "zen-ios").filter { $0.phase == .error }.isEmpty)
    }

    @Test func structuredErrorFormattingSummaryPriorityAndTwoStageDeletionBlocking() {
        let incomplete = formatAgentConfigError(code: "agent_deletion_cleanup_incomplete", detail: "Error: Agent deletion cleanup did not finish")
        #expect(incomplete.recoveryAction == .viewDeletion)
        #expect(incomplete.diagnostic?.contains("agent_deletion_cleanup_incomplete") == true)
        #expect(!incomplete.summary.contains("Error: Agent deletion"))

        let legacyFence = formatAgentConfigError(code: nil, detail: "Error: Agent deletion requested")
        #expect(legacyFence.recoveryAction == .viewDeletion)
        #expect(legacyFence.diagnostic?.contains("agent_deletion_requested") == true)

        let summary = formatAgentConfigChangedSummary(["feature:plugin_management", "main_runtime"])
        #expect(summary == L("主引擎切换", "Main engine switch"))

        let prePurge = AgentDeletionSnapshot.Operation(operation_id: "op1", state: "failed", failure_stage: "plan", purged: false, error_detail: nil)
        #expect(prePurge.isBlocking == false)
        #expect(prePurge.isPrePurgeFailure == true)

        let postPurge = AgentDeletionSnapshot.Operation(operation_id: "op2", state: "failed", failure_stage: "cleanup", purged: true, error_detail: "EPERM")
        #expect(postPurge.isBlocking == true)
        #expect(postPurge.isPrePurgeFailure == false)

        // F-05: mapped business codes and legacy invalid_agent_config never degrade into generic model/connection hints
        #expect(knownRuntimeRecoveryReason("workspace_parent_missing") == nil)
        #expect(knownRuntimeRecoveryReason("invalid_agent_config") == nil)
        let workspaceErr = formatAgentConfigError(code: "workspace_parent_missing", detail: "ENOENT parent")
        #expect(workspaceErr.diagnostic?.contains("workspace_parent_missing") == true)
        let legacyInvalidFence = formatAgentConfigError(code: "invalid_agent_config", detail: "Error: Agent deletion requested")
        #expect(legacyInvalidFence.recoveryAction == .viewDeletion)
    }

    @Test func resetAllDiscardsLatePatchSuccessCancellationAndApiErrorWithoutResurrectingState() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        let updated = try makeConfig(version: 6, features: ["computer_use": true, "dreaming": true])

        enum LateOutcome {
            case success(AgentConfig)
            case cancellation
            case urlCancelled
            case apiError
        }

        for outcome in [LateOutcome.success(updated), .cancellation, .urlCancelled, .apiError] {
            var patchContinuation: CheckedContinuation<AgentConfig, Error>?
            var fetchCalls = 0
            var confirmedCalls = 0
            var stateChangedCalls = 0
            var verifyCalls = 0

            let store = AgentCapabilityQueueStore(
                patchConfig: { _, _ in
                    try await withCheckedThrowingContinuation { continuation in
                        patchContinuation = continuation
                    }
                },
                fetchSettings: { _ in
                    fetchCalls += 1
                    return try makeSnapshot(config: updated)
                }
            )
            store.busyRevealDelayNanoseconds = 20_000_000
            store.syncContext(
                agentID: "zen-ios",
                serverBase: base,
                capabilities: caps,
                personal: false,
                computerName: "Mac mini",
                pendingOperation: nil,
                client: nil,
                onConfirmed: { _ in confirmedCalls += 1 },
                onVerifyNeeded: { verifyCalls += 1 },
                onStateChanged: { _ in stateChangedCalls += 1 }
            )
            store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
            for _ in 0..<20 where patchContinuation == nil {
                try await Task.sleep(for: .milliseconds(5))
            }
            #expect(patchContinuation != nil)
            let stateChangesBeforeReset = stateChangedCalls

            // Sign-out / server-switch resets store while PATCH is in flight.
            store.resetAll()

            switch outcome {
            case .success(let cfg):
                patchContinuation?.resume(returning: cfg)
            case .cancellation:
                patchContinuation?.resume(throwing: CancellationError())
            case .urlCancelled:
                patchContinuation?.resume(throwing: URLError(.cancelled))
            case .apiError:
                patchContinuation?.resume(throwing: APIError(status: 500, detail: "boom", code: "internal_error"))
            }
            try await Task.sleep(for: .milliseconds(60))

            #expect(store.items(for: "zen-ios").isEmpty)
            #expect(store.latestServerBase(for: "zen-ios") == nil)
            #expect(confirmedCalls == 0)
            #expect(stateChangedCalls == stateChangesBeforeReset)
            #expect(verifyCalls == 0)
            #expect(fetchCalls == 0)
        }
    }

    @Test func cancellationErrorBeforeResetDoesNotFallIntoVerifyingOrTriggerBackgroundFetch() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])

        for cancelError in [CancellationError() as Error, URLError(.cancelled) as Error] {
            var fetchCalls = 0
            var verifyCalls = 0
            let store = AgentCapabilityQueueStore(
                patchConfig: { _, _ in throw cancelError },
                fetchSettings: { _ in
                    fetchCalls += 1
                    return try makeSnapshot(config: base)
                }
            )
            store.syncContext(
                agentID: "zen-ios",
                serverBase: base,
                capabilities: caps,
                personal: false,
                computerName: "Mac mini",
                pendingOperation: nil,
                client: nil,
                onVerifyNeeded: { verifyCalls += 1 }
            )
            store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
            try await Task.sleep(for: .milliseconds(50))

            #expect(store.items(for: "zen-ios").isEmpty)
            #expect(verifyCalls == 0)
            #expect(fetchCalls == 0)
        }
    }

    @Test func resetAllDiscardsLateBackgroundFetchWithoutRebuildingOldState() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        let lateConfig = try makeConfig(version: 6, features: ["computer_use": true, "dreaming": true])
        let lateSnapshot = try makeSnapshot(config: lateConfig)
        var fetchContinuation: CheckedContinuation<AgentConfigSnapshot, Error>?

        let store = AgentCapabilityQueueStore(
            patchConfig: { _, _ in
                throw APIError(
                    status: 503,
                    detail: "waiting",
                    code: "config_apply_pending",
                    operationId: "op-bg",
                    changedKeys: ["feature:computer_use"],
                    reason: "waiting_idle"
                )
            },
            fetchSettings: { _ in
                try await withCheckedThrowingContinuation { continuation in
                    fetchContinuation = continuation
                }
            }
        )
        store.syncContext(
            agentID: "zen-ios",
            serverBase: base,
            capabilities: caps,
            personal: false,
            computerName: "Mac mini",
            pendingOperation: nil,
            client: nil
        )
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        try await Task.sleep(for: .milliseconds(40))
        store.detachView(agentID: "zen-ios")

        let bgTask = Task { await store.reconcileInBackground(agentID: "zen-ios", client: nil) }
        for _ in 0..<20 where fetchContinuation == nil {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(fetchContinuation != nil)

        store.resetAll()
        fetchContinuation?.resume(returning: lateSnapshot)
        await bgTask.value
        try await Task.sleep(for: .milliseconds(40))

        #expect(store.latestServerBase(for: "zen-ios") == nil)
        #expect(store.items(for: "zen-ios").isEmpty)
    }

    @Test func lateOldSessionPatchNeverPollutesNewSessionReusingSameAgentID() async throws {
        let caps = makeCapabilities()
        let oldBase = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        let oldUpdated = try makeConfig(version: 6, features: ["computer_use": true, "dreaming": true])
        let newBase = try makeConfig(version: 10, features: ["computer_use": false, "dreaming": true])
        let newUpdated = try makeConfig(version: 11, features: ["computer_use": true, "dreaming": true])

        var continuations: [CheckedContinuation<AgentConfig, Error>] = []
        var oldConfirmed = 0
        var newConfirmed = 0

        let store = AgentCapabilityQueueStore(
            patchConfig: { _, _ in
                try await withCheckedThrowingContinuation { continuation in
                    continuations.append(continuation)
                }
            }
        )

        // Session A starts PATCH for zen-ios (v5).
        store.syncContext(
            agentID: "zen-ios",
            serverBase: oldBase,
            capabilities: caps,
            personal: false,
            computerName: "Old Mac",
            pendingOperation: nil,
            client: nil,
            onConfirmed: { _ in oldConfirmed += 1 }
        )
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        for _ in 0..<20 where continuations.count < 1 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(continuations.count == 1)

        // Switch account/server -> resetAll, then Session B operates on the same agentID (v10).
        store.resetAll()
        store.syncContext(
            agentID: "zen-ios",
            serverBase: newBase,
            capabilities: caps,
            personal: false,
            computerName: "New Mac",
            pendingOperation: nil,
            client: nil,
            onConfirmed: { _ in newConfirmed += 1 }
        )
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        for _ in 0..<20 where continuations.count < 2 {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(continuations.count == 2)
        let newItemID = try #require(store.items(for: "zen-ios").first?.id)

        // Session A's late PATCH returns v6 -> must NOT overwrite v10 or delete Session B's .applying item!
        continuations[0].resume(returning: oldUpdated)
        try await Task.sleep(for: .milliseconds(50))

        #expect(oldConfirmed == 0)
        #expect(newConfirmed == 0)
        #expect(store.latestServerBase(for: "zen-ios")?.profile_version == 10)
        #expect(store.items(for: "zen-ios").count == 1)
        #expect(store.items(for: "zen-ios").first?.id == newItemID)
        #expect(store.items(for: "zen-ios").first?.phase == .applying)

        // Session B's PATCH completes -> settles cleanly to v11.
        continuations[1].resume(returning: newUpdated)
        try await Task.sleep(for: .milliseconds(50))

        #expect(newConfirmed == 1)
        #expect(store.latestServerBase(for: "zen-ios")?.profile_version == 11)
        #expect(store.items(for: "zen-ios").isEmpty)
    }

    @Test func sameGenerationCancellationDropsQueuedFollowersEvenAfterBusyReveal() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])

        for cancelError in [CancellationError() as Error, URLError(.cancelled) as Error] {
            var patchContinuation: CheckedContinuation<AgentConfig, Error>?
            var fetchCalls = 0
            var verifyCalls = 0
            var stateChangedVersions: [Int] = []

            let store = AgentCapabilityQueueStore(
                patchConfig: { _, _ in
                    try await withCheckedThrowingContinuation { continuation in
                        patchContinuation = continuation
                    }
                },
                fetchSettings: { _ in
                    fetchCalls += 1
                    return try makeSnapshot(config: base)
                }
            )
            store.busyRevealDelayNanoseconds = 15_000_000
            store.syncContext(
                agentID: "zen-ios",
                serverBase: base,
                capabilities: caps,
                personal: false,
                computerName: "Mac mini",
                pendingOperation: nil,
                client: nil,
                onVerifyNeeded: { verifyCalls += 1 },
                onStateChanged: { cfg in stateChangedVersions.append(cfg.profile_version) }
            )

            // Enqueue first switch (enters .applying), then a second switch (.queued).
            store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
            for _ in 0..<40 where patchContinuation == nil {
                try await Task.sleep(for: .milliseconds(5))
            }
            #expect(patchContinuation != nil)
            store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "dreaming", enabled: false)])
            // Allow busyRevealTask to mark both .applying and .queued items as showBusy = true.
            for _ in 0..<40 where !store.items(for: "zen-ios").allSatisfy({ $0.showBusy }) {
                try await Task.sleep(for: .milliseconds(5))
            }
            let queuedItems = store.items(for: "zen-ios")
            let allBusy = queuedItems.allSatisfy { $0.showBusy }
            #expect(queuedItems.count == 2)
            #expect(allBusy)

            // Same-generation request invalidation cancels the in-flight PATCH without incrementing sessionGeneration.
            let changesBeforeCancel = stateChangedVersions.count
            patchContinuation?.resume(throwing: cancelError)
            for _ in 0..<40 where !store.items(for: "zen-ios").isEmpty {
                try await Task.sleep(for: .milliseconds(5))
            }

            // No orphaned .queued items remain, UI rolls back to serverBase, and no verify/fetch fires.
            #expect(store.items(for: "zen-ios").isEmpty)
            #expect(stateChangedVersions.count > changesBeforeCancel)
            #expect(stateChangedVersions.last == 5)
            #expect(verifyCalls == 0)
            #expect(fetchCalls == 0)
        }
    }

    @Test func sessionGenerationGuardBlocksLateSettingsLoadAndCancelsScheduledBackgroundReconcile() async throws {
        let caps = makeCapabilities()
        let base = try makeConfig(version: 5, features: ["computer_use": false, "dreaming": true])
        var fetchStarted = false
        var fetchCancelled = false

        let store = AgentCapabilityQueueStore(
            patchConfig: { _, _ in
                throw APIError(
                    status: 503,
                    detail: "waiting",
                    code: "config_apply_pending",
                    operationId: "op-track",
                    changedKeys: ["feature:computer_use"],
                    reason: "waiting_idle"
                )
            },
            fetchSettings: { _ in
                fetchStarted = true
                do {
                    try await Task.sleep(for: .seconds(10))
                } catch is CancellationError {
                    fetchCancelled = true
                    throw CancellationError()
                }
                return try makeSnapshot(config: base)
            }
        )

        // Verify currentSessionGeneration advances across resetAll() so AgentConfigView.loadFullSettings drops late writes.
        let capturedGeneration = store.currentSessionGeneration
        store.syncContext(
            agentID: "zen-ios",
            serverBase: base,
            capabilities: caps,
            personal: false,
            computerName: "Mac mini",
            pendingOperation: nil,
            client: nil
        )
        store.enqueue(agentID: "zen-ios", actions: [.init(kind: "feature", name: "computer_use", enabled: true)])
        for _ in 0..<40 where store.items(for: "zen-ios").first?.phase != .waitingIdle {
            try await Task.sleep(for: .milliseconds(5))
        }
        store.detachView(agentID: "zen-ios")

        store.scheduleReconcileInBackground(agentID: "zen-ios", client: nil)
        for _ in 0..<40 where !fetchStarted {
            try await Task.sleep(for: .milliseconds(5))
        }
        #expect(fetchStarted)

        // Simulate sign-out / server-switch clearing caches and incrementing sessionGeneration.
        ActiveAgentConfigScreen.cachedDesktopContext["zen-ios"] = .init(
            computerName: "Mac mini",
            permissions: nil,
            desiredComputerUse: true
        )
        store.resetAll()
        ActiveAgentConfigScreen.clearCachedState()
        for _ in 0..<40 where !fetchCancelled {
            try await Task.sleep(for: .milliseconds(5))
        }

        #expect(store.currentSessionGeneration != capturedGeneration)
        #expect(fetchCancelled)
        #expect(ActiveAgentConfigScreen.cachedDesktopContext["zen-ios"] == nil)
        #expect(store.latestServerBase(for: "zen-ios") == nil)
    }
}
