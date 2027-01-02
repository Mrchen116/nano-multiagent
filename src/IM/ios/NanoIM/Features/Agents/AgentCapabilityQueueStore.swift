import Combine
import Foundation

struct LocalCapabilityOperation: Sendable {
    enum Phase: Equatable, Sendable { case queued, applying, waitingIdle, verifying, error }
    var id: UUID = UUID()
    var targetKey: String
    var kind: String
    var name: String
    var desiredEnabled: Bool
    var phase: Phase
    var showBusy: Bool = false
    var operationId: String? = nil
    var baseVersion: Int = 0
    var message: String? = nil
    var diagnostic: String? = nil
    var recoveryAction: AgentConfigErrorRecoveryAction? = nil
    var retryActions: [CapabilityAction] = []
}

struct AgentCapabilityQueueOutcome: Sendable {
    let status: String
    let message: String?
    let errorCode: String?
}

/// App-scoped per-agent FIFO capability queue so rapid switches drain serially without sibling
/// lockouts and continue draining in the background after the user navigates away to Chat.
@MainActor
final class AgentCapabilityQueueStore: ObservableObject {
    typealias PatchConfigHandler = @MainActor (_ agentID: String, _ payload: [String: JSONValue]) async throws -> AgentConfig
    typealias FetchSettingsHandler = @MainActor (_ agentID: String) async throws -> AgentConfigSnapshot

    static let shared = AgentCapabilityQueueStore()

    @Published private(set) var itemsByAgent: [String: [LocalCapabilityOperation]] = [:]

    var busyRevealDelayNanoseconds: UInt64 = 1_500_000_000

    private struct AgentQueueRuntime {
        var serverBase: AgentConfig?
        var capabilities: AgentCapabilities?
        var personal: Bool = false
        var computerName: String = ""
        weak var client: IMClient?
        var draining: Bool = false
        /// Pauses draining when 503 `config_apply_pending` belongs to another operation until cleared.
        var blockedByForeignPending: Bool = false
        var hasActiveView: Bool = false
        /// Distinguishes stacked AgentConfigView instances (e.g. .settings -> .abilities) for the same agent.
        var activeViewToken: UUID? = nil
        /// Set when a commit settles while detached so stale cached reads on return cannot downgrade serverBase.
        var committedWhileDetached: Bool = false
        var busyRevealTask: Task<Void, Never>?
        var onConfirmed: ((AgentConfig) -> Void)?
        var onPending: ((AgentPendingOperation) -> Void)?
        var onBlocksRejected: (([CapabilityBlock]) -> Void)?
        var onVerifyNeeded: (() -> Void)?
        var onStateChanged: ((AgentConfig) -> Void)?
    }

    private var runtimes: [String: AgentQueueRuntime] = [:]
    private var outcomesByOperationID: [String: AgentCapabilityQueueOutcome] = [:]
    private var sessionGeneration: UInt64 = 0
    private var activeTasks: [UUID: Task<Void, Never>] = [:]
    private let patchConfigOverride: PatchConfigHandler?
    private let fetchSettingsOverride: FetchSettingsHandler?

    /// Monotonic session generation incremented on `resetAll()` so views can drop late fetches after sign-out/server-switch.
    var currentSessionGeneration: UInt64 { sessionGeneration }

    init(
        patchConfig: PatchConfigHandler? = nil,
        fetchSettings: FetchSettingsHandler? = nil
    ) {
        self.patchConfigOverride = patchConfig
        self.fetchSettingsOverride = fetchSettings
    }

    static func firstNonEmpty(_ candidates: String?...) -> String {
        for candidate in candidates {
            if let value = candidate?.trimmingCharacters(in: .whitespacesAndNewlines), !value.isEmpty {
                return value
            }
        }
        return ""
    }

    func items(for agentID: String) -> [LocalCapabilityOperation] {
        itemsByAgent[agentID] ?? []
    }

    func hasItems(for agentID: String) -> Bool {
        !(itemsByAgent[agentID]?.isEmpty ?? true)
    }

    func hasActiveView(for agentID: String) -> Bool {
        runtimes[agentID]?.hasActiveView ?? false
    }

    func latestServerBase(for agentID: String) -> AgentConfig? {
        runtimes[agentID]?.serverBase
    }

    /// Return the monotonic baseline for `incoming`, preserving a newer `serverBase` only while
    /// queue items are active or after a detached background commit (never poisoning fresh mounts).
    func monotonicServerBase(for agentID: String, incoming: AgentConfig) -> AgentConfig {
        guard let rt = runtimes[agentID], let existing = rt.serverBase else { return incoming }
        let hasActiveItems = items(for: agentID).contains { $0.phase != .error }
        if (hasActiveItems || rt.committedWhileDetached) && incoming.profile_version < existing.profile_version {
            return existing
        }
        return incoming
    }

    func isBlockedByForeignPending(for agentID: String) -> Bool {
        runtimes[agentID]?.blockedByForeignPending ?? false
    }

    func syncContext(
        agentID: String,
        serverBase: AgentConfig,
        capabilities: AgentCapabilities?,
        personal: Bool,
        computerName: String,
        pendingOperation: AgentPendingOperation?,
        client: IMClient?,
        viewToken: UUID? = nil,
        onConfirmed: ((AgentConfig) -> Void)? = nil,
        onPending: ((AgentPendingOperation) -> Void)? = nil,
        onBlocksRejected: (([CapabilityBlock]) -> Void)? = nil,
        onVerifyNeeded: (() -> Void)? = nil,
        onStateChanged: ((AgentConfig) -> Void)? = nil
    ) {
        var rt = runtimes[agentID] ?? AgentQueueRuntime()
        let hasActiveItems = items(for: agentID).contains { $0.phase != .error }
        _ = Self.maybeAdvanceServerBase(&rt, incoming: serverBase, hasActiveItems: hasActiveItems)
        if let capabilities { rt.capabilities = capabilities }
        rt.personal = personal
        if !computerName.isEmpty { rt.computerName = computerName }
        if let client { rt.client = client }
        rt.hasActiveView = true
        if let viewToken { rt.activeViewToken = viewToken }
        rt.onConfirmed = onConfirmed
        rt.onPending = onPending
        rt.onBlocksRejected = onBlocksRejected
        rt.onVerifyNeeded = onVerifyNeeded
        rt.onStateChanged = onStateChanged
        let shouldResume = pendingOperation == nil && rt.blockedByForeignPending
        if shouldResume {
            rt.blockedByForeignPending = false
        }
        let existingItems = items(for: agentID)
        let hasDrivableQueued = !rt.draining
            && !rt.blockedByForeignPending
            && !existingItems.contains(where: { $0.phase == .waitingIdle || $0.phase == .verifying })
            && existingItems.contains(where: { $0.phase == .queued })
        runtimes[agentID] = rt
        if (shouldResume && existingItems.contains(where: { $0.phase == .queued })) || hasDrivableQueued {
            launchTrackedTask { [weak self] in await self?.drain(agentID: agentID) }
        }
    }

    /// Detach view callbacks on navigation away while keeping queued items and background drain intact.
    /// When `viewToken` is supplied, ignores stale `onDisappear` events from an older stacked view.
    func detachView(agentID: String, viewToken: UUID? = nil) {
        guard var rt = runtimes[agentID] else { return }
        if let viewToken, let active = rt.activeViewToken, active != viewToken {
            return
        }
        rt.hasActiveView = false
        rt.activeViewToken = nil
        rt.onConfirmed = nil
        rt.onPending = nil
        rt.onBlocksRejected = nil
        rt.onVerifyNeeded = nil
        rt.onStateChanged = nil
        runtimes[agentID] = rt
    }

    func recordServerOutcome(operationID: String?, status: String, message: String?, errorCode: String? = nil) {
        guard let operationID, !operationID.isEmpty else { return }
        outcomesByOperationID[operationID] = AgentCapabilityQueueOutcome(status: status, message: message, errorCode: errorCode)
        if outcomesByOperationID.count > 64, let oldest = outcomesByOperationID.keys.first {
            outcomesByOperationID.removeValue(forKey: oldest)
        }
    }

    func markRejected(agentID: String, operationID: String?, message: String?, errorCode: String? = nil) {
        recordServerOutcome(operationID: operationID, status: "rejected", message: message, errorCode: errorCode)
        let list = items(for: agentID)
        var changed = false
        var updated: [LocalCapabilityOperation] = []
        let computerName = runtimes[agentID]?.computerName
        let formatted = formatAgentConfigError(code: errorCode, detail: message, computerName: computerName)
        for var entry in list {
            let matchesInFlight = (entry.phase == .waitingIdle || entry.phase == .applying)
                && (operationID == nil || entry.operationId == nil || entry.operationId == operationID)
            if matchesInFlight {
                changed = true
                // Silently discard a superseded in-flight failure when the user already queued a newer intent.
                let superseded = list.contains { $0.id != entry.id && $0.targetKey == entry.targetKey && $0.phase == .queued }
                if superseded {
                    continue
                }
                entry.phase = .error
                entry.showBusy = true
                entry.operationId = nil
                entry.message = formatted.summary
                entry.diagnostic = formatted.diagnostic
                entry.recoveryAction = formatted.recoveryAction
            }
            updated.append(entry)
        }
        if changed {
            setItems(updated, for: agentID)
            if let base = runtimes[agentID]?.serverBase {
                runtimes[agentID]?.onStateChanged?(base)
            }
            if updated.contains(where: { $0.phase == .queued }) && !updated.contains(where: { $0.phase == .waitingIdle || $0.phase == .verifying }) {
                launchTrackedTask { [weak self] in await self?.drain(agentID: agentID) }
            }
        }
    }

    func enqueue(agentID: String, actions: [CapabilityAction], hasServerPending: Bool = false) {
        guard let primary = actions.first else { return }
        let targetKey = primary.kind + ":" + primary.name
        let list = items(for: agentID)
        let hasWaiting = list.contains {
            $0.phase == .waitingIdle || $0.phase == .verifying || ($0.phase == .applying && $0.showBusy)
        }
            || hasServerPending
            || (runtimes[agentID]?.blockedByForeignPending ?? false)
        let nextEntry = LocalCapabilityOperation(
            targetKey: targetKey,
            kind: primary.kind,
            name: primary.name,
            desiredEnabled: primary.enabled,
            phase: .queued,
            showBusy: hasWaiting,
            retryActions: actions
        )
        var updated: [LocalCapabilityOperation] = []
        var replaced = false
        for existing in list {
            if existing.targetKey == targetKey && (existing.phase == .queued || existing.phase == .error) {
                if !replaced {
                    updated.append(nextEntry)
                    replaced = true
                }
                continue
            }
            updated.append(existing)
        }
        if !replaced { updated.append(nextEntry) }
        setItems(updated, for: agentID)
        if let base = runtimes[agentID]?.serverBase {
            runtimes[agentID]?.onStateChanged?(base)
        }
        launchTrackedTask { [weak self] in await self?.drain(agentID: agentID) }
    }

    func dismissItem(agentID: String, targetKey: String) {
        let filtered = items(for: agentID).filter { !($0.targetKey == targetKey && $0.phase == .error) }
        setItems(filtered, for: agentID)
        if let base = runtimes[agentID]?.serverBase {
            runtimes[agentID]?.onStateChanged?(base)
        }
    }

    func projectDraft(base: AgentConfig, into draft: inout AgentDraft, agentID: String, capabilities: AgentCapabilities?, personal: Bool) {
        guard let capabilities else { return }
        var projected = base.draft
        for item in items(for: agentID) where item.phase != .error {
            _ = projected.changeCapabilities(item.retryActions, capabilities: capabilities, personal: personal)
            projected.tool_allowlist = projected.sanitizeStaticTools(personal: personal, capabilities: capabilities)
        }
        draft.features = projected.features
        draft.tool_allowlist = projected.tool_allowlist
        draft.skills = projected.skills
        draft.skills_selection_mode = "explicit_denylist"
    }

    /// Reconcile queued/waiting/verifying items against a fresh server snapshot and return the
    /// monotonic baseline config (never downgrading past a newer background commit).
    @discardableResult
    func reconcileFromServer(
        agentID: String,
        confirmed: AgentConfig,
        capabilities: AgentCapabilities?,
        pendingOperation: AgentPendingOperation?,
        nodeOnline: Bool
    ) -> AgentConfig {
        var rt = runtimes[agentID] ?? AgentQueueRuntime()
        let existing = items(for: agentID)
        let accepted = Self.maybeAdvanceServerBase(&rt, incoming: confirmed, hasActiveItems: existing.contains { $0.phase != .error })
        if let capabilities { rt.capabilities = capabilities }
        let effectiveBase = rt.serverBase ?? confirmed
        // Reject strictly older snapshots while monotonic protection is active so stale GETs never fail waitingIdle/verifying items.
        if !accepted {
            runtimes[agentID] = rt
            return effectiveBase
        }
        let effectiveCaps = rt.capabilities ?? capabilities
        if existing.isEmpty {
            if pendingOperation == nil { rt.blockedByForeignPending = false }
            runtimes[agentID] = rt
            return effectiveBase
        }

        let pendingKeys = pendingOperation?.changed_keys ?? []
        var changed = false
        var settledKeys = Set<String>()
        var nextList: [LocalCapabilityOperation] = []
        let hostName = Self.firstNonEmpty(rt.computerName, confirmed.node_name, confirmed.node_id)

        for var entry in existing {
            if entry.phase == .waitingIdle {
                if pendingOperation != nil {
                    nextList.append(entry)
                    continue
                }
                changed = true
                let settled = entry.operationId.flatMap { outcomesByOperationID[$0] }
                let applied = Self.configMatchesItem(
                    confirmed,
                    item: entry,
                    capabilities: effectiveCaps,
                    personal: rt.personal
                )
                let superseded = existing.contains { $0.id != entry.id && $0.targetKey == entry.targetKey && $0.phase == .queued }
                if (applied && settled?.status != "rejected") || superseded {
                    settledKeys.insert(entry.targetKey)
                    continue
                }
                let formatted = formatAgentConfigError(
                    code: settled?.errorCode,
                    detail: settled?.message ?? entry.message,
                    computerName: hostName
                )
                entry.phase = .error
                entry.showBusy = true
                entry.operationId = nil
                entry.message = formatted.summary
                entry.diagnostic = formatted.diagnostic
                entry.recoveryAction = formatted.recoveryAction
                nextList.append(entry)
                continue
            }
            if entry.phase == .verifying {
                if !nodeOnline {
                    nextList.append(entry)
                    continue
                }
                if let pendingOperation, pendingKeys.contains(entry.targetKey) {
                    changed = true
                    entry.phase = .waitingIdle
                    entry.showBusy = true
                    entry.operationId = pendingOperation.operation_id
                    nextList.append(entry)
                    continue
                }
                if pendingOperation != nil {
                    nextList.append(entry)
                    continue
                }
                changed = true
                let superseded = existing.contains { $0.id != entry.id && $0.targetKey == entry.targetKey && $0.phase == .queued }
                if Self.configMatchesItem(confirmed, item: entry, capabilities: effectiveCaps, personal: rt.personal) || superseded {
                    settledKeys.insert(entry.targetKey)
                    continue
                }
                entry.phase = .error
                entry.showBusy = true
                entry.message = L("核对结果：本次修改未生效，可重试或取消", "Verified: change did not take effect. Retry or cancel.")
                nextList.append(entry)
                continue
            }
            nextList.append(entry)
        }

        let finalList = settledKeys.isEmpty
            ? nextList
            : nextList.filter { !($0.phase == .error && settledKeys.contains($0.targetKey)) }
        if finalList.count != nextList.count { changed = true }

        rt.blockedByForeignPending = (pendingOperation != nil) && !finalList.contains(where: { $0.phase == .waitingIdle })
        runtimes[agentID] = rt

        if changed {
            setItems(finalList, for: agentID)
            rt.onStateChanged?(effectiveBase)
        }
        if pendingOperation == nil && !rt.blockedByForeignPending && finalList.contains(where: { $0.phase == .queued }) {
            launchTrackedTask { [weak self] in await self?.drain(agentID: agentID) }
        }
        return effectiveBase
    }

    /// Schedule a tracked background reconciliation for one agent so `resetAll()` cancels it immediately.
    func scheduleReconcileInBackground(agentID: String, client: IMClient?) {
        launchTrackedTask { [weak self] in
            await self?.reconcileInBackground(agentID: agentID, client: client)
        }
    }

    /// Schedule a tracked background reconciliation for all detached queued agents so `resetAll()` cancels it immediately.
    func scheduleReconcileAllInBackground(client: IMClient?) {
        launchTrackedTask { [weak self] in
            await self?.reconcileAllInBackground(client: client)
        }
    }

    /// Reconcile and keep draining queued items while the user has navigated away to Chat.
    func reconcileInBackground(agentID: String, client: IMClient?) async {
        let capturedGeneration = sessionGeneration
        guard !Task.isCancelled, hasItems(for: agentID) else { return }
        if let client {
            var rt = runtimes[agentID] ?? AgentQueueRuntime()
            rt.client = client
            runtimes[agentID] = rt
        }
        guard let snapshot = try? await performFetchSettings(agentID: agentID) else { return }
        guard sessionGeneration == capturedGeneration, !Task.isCancelled else { return }
        let online = snapshot.node?.state == "online" || snapshot.ready
        _ = reconcileFromServer(
            agentID: agentID,
            confirmed: snapshot.config,
            capabilities: snapshot.live_capabilities,
            pendingOperation: snapshot.pending_operation,
            nodeOnline: online
        )
    }

    func reconcileAllInBackground(client: IMClient?) async {
        let capturedGeneration = sessionGeneration
        let targets = itemsByAgent.compactMap { agentID, list in
            (!list.isEmpty && !hasActiveView(for: agentID)) ? agentID : nil
        }
        for agentID in targets {
            guard sessionGeneration == capturedGeneration, !Task.isCancelled else { return }
            await reconcileInBackground(agentID: agentID, client: client)
        }
    }

    func drain(agentID: String) async {
        let capturedGeneration = sessionGeneration
        while true {
            guard sessionGeneration == capturedGeneration, !Task.isCancelled else { return }
            guard var rt = runtimes[agentID] else { return }
            if rt.draining || rt.blockedByForeignPending { return }
            var currentItems = items(for: agentID)
            if currentItems.contains(where: { $0.phase == .waitingIdle || $0.phase == .verifying }) { return }
            guard let nextIndex = currentItems.firstIndex(where: { $0.phase == .queued }) else { return }
            guard let base = rt.serverBase, let capabilities = rt.capabilities else { return }

            let item = currentItems[nextIndex]
            var merged = base.draft
            _ = merged.changeCapabilities(item.retryActions, capabilities: capabilities, personal: rt.personal)
            merged.tool_allowlist = merged.sanitizeStaticTools(personal: rt.personal, capabilities: capabilities)
            merged.skills_selection_mode = "explicit_denylist"
            merged.fixed_tools = capabilities.fixed_tools ?? []

            let baseSanitizedTools = base.draft.sanitizeStaticTools(personal: rt.personal, capabilities: capabilities)
            if merged.features == base.features && merged.tool_allowlist == baseSanitizedTools && merged.skills == (base.skills ?? []) {
                currentItems.remove(at: nextIndex)
                currentItems.removeAll { $0.targetKey == item.targetKey && $0.phase == .error }
                setItems(currentItems, for: agentID)
                rt.onStateChanged?(base)
                continue
            }

            rt.draining = true
            if item.kind == "feature" && item.name == "computer_use" {
                let computerName = Self.firstNonEmpty(rt.computerName, base.node_name, base.node_id)
                ActiveAgentConfigScreen.cachedDesktopContext[agentID] = .init(
                    computerName: computerName,
                    permissions: capabilities.desktop_permissions,
                    desiredComputerUse: item.desiredEnabled
                )
            }
            currentItems[nextIndex].phase = .applying
            currentItems[nextIndex].baseVersion = base.profile_version
            setItems(currentItems, for: agentID)

            rt.busyRevealTask?.cancel()
            let revealDelay = busyRevealDelayNanoseconds
            let revealGeneration = capturedGeneration
            let revealItemID = item.id
            rt.busyRevealTask = Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: revealDelay)
                guard !Task.isCancelled, let self, self.sessionGeneration == revealGeneration else { return }
                var list = self.items(for: agentID)
                guard list.contains(where: { $0.id == revealItemID && $0.phase == .applying }) else { return }
                for idx in list.indices where list[idx].phase == .applying || list[idx].phase == .queued {
                    list[idx].showBusy = true
                }
                self.setItems(list, for: agentID)
            }
            runtimes[agentID] = rt

            let payload = merged.payload(
                version: base.profile_version,
                confirmScopeWiden: false,
                personal: rt.personal,
                capabilities: capabilities
            )
            do {
                let updated = try await performPatchConfig(agentID: agentID, payload: payload)
                guard sessionGeneration == capturedGeneration else { return }
                var latestRt = runtimes[agentID] ?? rt
                latestRt.busyRevealTask?.cancel()
                latestRt.busyRevealTask = nil
                latestRt.draining = false
                latestRt.blockedByForeignPending = false
                latestRt.serverBase = updated
                if !latestRt.hasActiveView { latestRt.committedWhileDetached = true }
                runtimes[agentID] = latestRt

                let filtered = items(for: agentID).filter {
                    $0.id != item.id && !($0.targetKey == item.targetKey && $0.phase == .error)
                }
                setItems(filtered, for: agentID)
                latestRt.onConfirmed?(updated)
                latestRt.onStateChanged?(updated)
            } catch {
                guard sessionGeneration == capturedGeneration else { return }
                if Self.isCancellationError(error) {
                    if var latestRt = runtimes[agentID] {
                        latestRt.busyRevealTask?.cancel()
                        latestRt.busyRevealTask = nil
                        latestRt.draining = false
                        runtimes[agentID] = latestRt
                        // Drop both the cancelled `.applying` entry and any queued followers from this aborted drain
                        // so rapid multi-switch cancellation never leaves orphaned `.queued` items stuck in "applying".
                        let filtered = items(for: agentID).filter {
                            $0.phase != .applying && $0.phase != .queued
                        }
                        setItems(filtered, for: agentID)
                        if let currentBase = latestRt.serverBase {
                            latestRt.onStateChanged?(currentBase)
                        }
                    }
                    return
                }
                var latestRt = runtimes[agentID] ?? rt
                latestRt.busyRevealTask?.cancel()
                latestRt.busyRevealTask = nil
                latestRt.draining = false

                if let api = error as? APIError, api.code == "config_apply_pending" {
                    let opId = api.operationId ?? "pending"
                    let reason = api.reason ?? "waiting_idle"
                    let changedKeys = api.changedKeys.isEmpty ? [item.targetKey] : api.changedKeys
                    let belongs = changedKeys.contains(item.targetKey)
                    if !belongs {
                        // Do not re-drain in a tight loop while another operation holds the server lock.
                        latestRt.blockedByForeignPending = true
                    }
                    runtimes[agentID] = latestRt
                    let pendingOp = AgentPendingOperation(
                        operation_id: opId,
                        status: "pending",
                        changed_keys: changedKeys,
                        reason: reason,
                        started_at: api.startedAt
                    )
                    var list = items(for: agentID)
                    for idx in list.indices {
                        if list[idx].id == item.id && list[idx].phase == .applying {
                            list[idx].phase = belongs ? .waitingIdle : .queued
                            list[idx].showBusy = true
                            list[idx].operationId = belongs ? opId : nil
                        } else if list[idx].phase == .queued {
                            list[idx].showBusy = true
                        }
                    }
                    setItems(list, for: agentID)
                    latestRt.onPending?(pendingOp)
                    if let currentBase = latestRt.serverBase { latestRt.onStateChanged?(currentBase) }
                } else if let api = error as? APIError {
                    runtimes[agentID] = latestRt
                    let current = items(for: agentID)
                    let superseded = current.contains { $0.id != item.id && $0.targetKey == item.targetKey && $0.phase == .queued }
                    if superseded {
                        let filtered = current.filter { $0.id != item.id }
                        setItems(filtered, for: agentID)
                    } else if !api.blocks.isEmpty {
                        let filtered = current.filter { $0.id != item.id }
                        setItems(filtered, for: agentID)
                        latestRt.onBlocksRejected?(api.blocks)
                    } else {
                        let computerName = Self.firstNonEmpty(latestRt.computerName, base.node_name, base.node_id)
                        let formatted = formatAgentConfigError(api, computerName: computerName)
                        var list = current
                        for idx in list.indices where list[idx].id == item.id && list[idx].phase == .applying {
                            list[idx].phase = .error
                            list[idx].showBusy = true
                            list[idx].operationId = nil
                            list[idx].message = formatted.summary
                            list[idx].diagnostic = formatted.diagnostic
                            list[idx].recoveryAction = formatted.recoveryAction
                        }
                        setItems(list, for: agentID)
                    }
                    if let currentBase = latestRt.serverBase { latestRt.onStateChanged?(currentBase) }
                } else {
                    // Unknown transport/disconnect outcome: verify from server instead of falsely reverting.
                    runtimes[agentID] = latestRt
                    var list = items(for: agentID)
                    for idx in list.indices where list[idx].id == item.id && list[idx].phase == .applying {
                        list[idx].phase = .verifying
                        list[idx].showBusy = true
                    }
                    setItems(list, for: agentID)
                    if let verify = latestRt.onVerifyNeeded {
                        verify()
                    } else {
                        let bgClient = latestRt.client
                        launchTrackedTask { [weak self] in await self?.reconcileInBackground(agentID: agentID, client: bgClient) }
                    }
                    if let currentBase = latestRt.serverBase { latestRt.onStateChanged?(currentBase) }
                }
            }

            guard sessionGeneration == capturedGeneration, !Task.isCancelled else { return }
            let afterRt = runtimes[agentID]
            let remaining = items(for: agentID)
            let canContinue = !(afterRt?.blockedByForeignPending ?? false)
                && !remaining.contains(where: { $0.phase == .waitingIdle || $0.phase == .verifying })
                && remaining.contains(where: { $0.phase == .queued })
            if !canContinue { return }
        }
    }

    func resetAll() {
        sessionGeneration &+= 1
        for rt in runtimes.values { rt.busyRevealTask?.cancel() }
        for task in activeTasks.values { task.cancel() }
        activeTasks.removeAll()
        runtimes.removeAll()
        outcomesByOperationID.removeAll()
        itemsByAgent.removeAll()
    }

    private func launchTrackedTask(_ operation: @escaping @MainActor () async -> Void) {
        let token = UUID()
        let task = Task { @MainActor [weak self] in
            await operation()
            self?.activeTasks.removeValue(forKey: token)
        }
        activeTasks[token] = task
    }

    private static func isCancellationError(_ error: Error) -> Bool {
        if error is CancellationError { return true }
        if let urlError = error as? URLError, urlError.code == .cancelled { return true }
        let nsError = error as NSError
        return nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled
    }

    private func setItems(_ list: [LocalCapabilityOperation], for agentID: String) {
        if list.isEmpty {
            itemsByAgent.removeValue(forKey: agentID)
        } else {
            itemsByAgent[agentID] = list
        }
    }

    private static func maybeAdvanceServerBase(_ rt: inout AgentQueueRuntime, incoming: AgentConfig, hasActiveItems: Bool) -> Bool {
        guard !rt.draining else { return true }
        if let existing = rt.serverBase,
           (hasActiveItems || rt.committedWhileDetached),
           incoming.profile_version < existing.profile_version {
            return false
        }
        rt.serverBase = incoming
        if rt.committedWhileDetached {
            rt.committedWhileDetached = false
        }
        return true
    }

    static func configMatchesItem(
        _ config: AgentConfig,
        item: LocalCapabilityOperation,
        capabilities: AgentCapabilities?,
        personal: Bool
    ) -> Bool {
        let draft = config.draft
        if item.kind == "feature" {
            let effective = draft.effectiveFeatures(capabilities: capabilities, personal: personal)
            return (effective[item.name] ?? false) == item.desiredEnabled
        }
        if item.kind == "tool" {
            let effectiveTools = draft.effectiveSelectedTools(capabilities: capabilities)
            return effectiveTools.contains(item.name) == item.desiredEnabled
        }
        let active = item.name == "nano-computer-use"
            ? draft.isComputerUseSkillActive(capabilities: capabilities, personal: personal)
            : draft.skillSelected(item.name)
        return active == item.desiredEnabled
    }

    private func performPatchConfig(agentID: String, payload: [String: JSONValue]) async throws -> AgentConfig {
        if let patchConfigOverride {
            return try await patchConfigOverride(agentID, payload)
        }
        guard let client = runtimes[agentID]?.client else {
            throw APIError(status: 0, detail: "Missing IMClient", code: "client_unavailable")
        }
        return try await client.send(agentPath(agentID) + "/config", method: "PATCH", body: payload)
    }

    private func performFetchSettings(agentID: String) async throws -> AgentConfigSnapshot {
        if let fetchSettingsOverride {
            return try await fetchSettingsOverride(agentID)
        }
        guard let client = runtimes[agentID]?.client else {
            throw APIError(status: 0, detail: "Missing IMClient", code: "client_unavailable")
        }
        return try await client.get(agentPath(agentID) + "/settings")
    }
}
