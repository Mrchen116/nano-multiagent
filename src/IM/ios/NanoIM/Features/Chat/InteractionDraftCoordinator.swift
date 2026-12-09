import Foundation
import Observation

struct DraftFlushResult: Sendable {
    enum Reason: Sendable { case transient, conflict }
    var updatedAt: String?
    var reason: Reason?
}

struct DraftConflictColumn: Identifiable, Equatable {
    let name: String
    let label: String
    let remote: String
    let local: String
    var id: String { name }
}

struct DraftFailure: Identifiable {
    let id: String
    let title: String
    let reason: DraftFlushResult.Reason
    let offline: Bool
}

/// Coordinates private writes, not background selection. Only successful local PUTs own watermarks.
@MainActor @Observable
final class InteractionDraftCoordinator {
    private struct WeakRuntime { weak var value: InteractiveRuntime? }
    @MainActor private final class Departure {
        let id = UUID()
        let cutoffs: [ObjectIdentifier: Int]
        var through: String?
        var baselineStarted = false
        init(_ runtimes: [InteractiveRuntime], through: String?) {
            cutoffs = Dictionary(uniqueKeysWithValues: runtimes.map { (ObjectIdentifier($0), $0.editSerial) })
            self.through = through
        }
    }
    let client: IMClient
    let userID: String
    private(set) var watermarks: [String: String]
    private(set) var failures: [String: [String: DraftFailure]] = [:]
    @ObservationIgnored private var runtimes: [String: [String: WeakRuntime]] = [:]
    // Preserve unresolved offscreen edits until explicit recovery, not just until row recycling.
    @ObservationIgnored private var retained: [String: [String: InteractiveRuntime]] = [:]
    @ObservationIgnored private var departures: [String: [Departure]] = [:]
    @ObservationIgnored private var leaves: [String: (UUID, Task<Void, Never>)] = [:]
    @ObservationIgnored private var lateDiscards: [UUID: (String, Task<Void, Never>)] = [:]
    @ObservationIgnored private var dmSendBarriers: [String: Int] = [:]
    @ObservationIgnored private var deferredLeaves: Set<String> = []
    @ObservationIgnored private var removed: Set<String> = []
    @ObservationIgnored private var epoch = UUID()
    @ObservationIgnored private var hydration: Task<[String: String], Never>?
    @ObservationIgnored private var restorationApplied = false
    var leaveTimeout: Duration = .seconds(10)

    init(client: IMClient, userID: String) {
        self.client = client; self.userID = userID
        watermarks = [:]
    }
    /// First paint never performs file I/O; saves and departures share the same startup snapshot.
    private func restoreWatermarks() async -> [String: String] {
        let token = epoch
        if hydration == nil {
            let session = client.session, owner = userID
            hydration = Task {
                let revision = await session.revision()
                return (try? await session.draftWatermarks(userID: owner, revision: revision)) ?? [:]
            }
        }
        let restored = await hydration!.value
        guard token == epoch else { return [:] }
        if !restorationApplied {
            restorationApplied = true
            for (cid, through) in restored where !removed.contains(cid) {
                watermarks[cid] = max(watermarks[cid] ?? "", through)
            }
        }
        return restored.filter { !removed.contains($0.key) }
    }
    /// Restore local ownership before membership reconciliation examines private state.
    func prepare() async { _ = await restoreWatermarks() }
    func register(_ runtime: InteractiveRuntime) {
        guard runtime.isCurrentStore else { return }
        removed.remove(runtime.message.conversation_id)
        runtimes[runtime.message.conversation_id, default: [:]][runtime.message.id] = WeakRuntime(value: runtime)
    }
    /// Replacing a message's renderer may change its source or authority metadata.
    /// The existing private draft owner stays in the send barrier until its edit settles.
    func finishBeforeReplacement(_ next: InteractiveRuntime) async -> Bool {
        let conversationID = next.message.conversation_id
        let messageID = next.message.id
        guard let previous = runtime(conversationID, messageID: messageID), previous !== next else { return true }
        if previous.hasUnresolvedEdits {
            let result = await previous.flush()
            if result.reason != nil || previous.hasUnresolvedEdits {
                retainUnresolved(previous)
                return false
            }
        }
        guard let current = runtime(conversationID, messageID: messageID) else { return true }
        return current === previous || current === next
    }

    func retainUnresolved(_ runtime: InteractiveRuntime) {
        guard runtime.isCurrentStore, !removed.contains(runtime.message.conversation_id) else { return }
        retained[runtime.message.conversation_id, default: [:]][runtime.message.id] = runtime
    }
    func runtime(_ cid: String, messageID: String) -> InteractiveRuntime? { runtimes[cid]?[messageID]?.value }
    func failure(_ cid: String) -> DraftFailure? {
        failures[cid]?.values.sorted {
            if $0.reason != $1.reason { return $0.reason == .conflict }
            return $0.id < $1.id
        }.first
    }
    func failure(_ cid: String, messageID: String) -> DraftFailure? { failures[cid]?[messageID] }
    func record(_ runtime: InteractiveRuntime, reason: DraftFlushResult.Reason?, offline: Bool = false) {
        guard runtime.isCurrentStore else { return }
        let cid = runtime.message.conversation_id, id = runtime.message.id
        if let reason {
            failures[cid, default: [:]][id] = DraftFailure(id: id, title: String(runtime.message.content.prefix(80)), reason: reason, offline: offline)
        } else {
            failures[cid]?[id] = nil; retained[cid]?[id] = nil
        }
    }
    func noteSaved(_ runtime: InteractiveRuntime, serial: Int, updatedAt: String, revision: Int) async {
        let token = epoch, cid = runtime.message.conversation_id
        guard !removed.contains(cid) else { return }
        _ = await restoreWatermarks()
        guard token == epoch, !removed.contains(cid) else { return }
        do {
            _ = try await client.session.noteDraftSaved(cid, updatedAt: updatedAt, userID: userID, revision: revision)
            guard token == epoch, !removed.contains(cid) else { return }
            watermarks[cid] = max(watermarks[cid] ?? "", updatedAt)
            watermarks = Dictionary(uniqueKeysWithValues: watermarks.sorted {
                $0.value == $1.value ? $0.key < $1.key : $0.value > $1.value
            }.prefix(128).map { ($0.key, $0.value) })
        } catch { return } // Logout must never recreate another account's private state.
        for departure in departures[cid] ?? [] where serial <= (departure.cutoffs[ObjectIdentifier(runtime)] ?? -1) {
            departure.through = max(departure.through ?? "", updatedAt)
            if departure.baselineStarted {
                // This PUT belongs to that departure. Never infer ownership from a later GET.
                let id = UUID()
                lateDiscards[id] = (cid, Task { [self] in
                    await discard(cid, through: updatedAt, token: token)
                    lateDiscards[id] = nil
                })
            }
        }
    }
    /// Keep unsaved DM card edits alive across an immediate chat switch until an enqueued send settles.
    func beginDmSend(_ cid: String) {
        dmSendBarriers[cid, default: 0] += 1
    }

    func endDmSend(_ cid: String) {
        guard let current = dmSendBarriers[cid] else { return }
        if current > 1 {
            dmSendBarriers[cid] = current - 1
            return
        }
        dmSendBarriers.removeValue(forKey: cid)
        if deferredLeaves.remove(cid) != nil, !removed.contains(cid) {
            leave(cid)
        }
    }

    func resume(_ cid: String) {
        deferredLeaves.remove(cid)
    }

    func flush(_ cid: String, timeout: Duration = .seconds(8)) async -> Bool {
        _ = await restoreWatermarks()
        await awaitPendingDiscard(cid)
        let values = liveRuntimes(cid)
        guard !values.isEmpty else { return failures[cid]?.isEmpty != false }
        let flushTask = Task { @MainActor [self] in
            for runtime in values {
                let result = await runtime.flush()
                if let reason = result.reason, failures[cid]?[runtime.message.id] == nil { record(runtime, reason: reason) }
            }
        }
        let completed = await waitWithoutCancelling(flushTask, timeout: timeout)
        if !completed {
            if let first = values.first, failures[cid]?[first.message.id] == nil {
                record(first, reason: .transient)
            }
            return false
        }
        return failures[cid]?.isEmpty != false
    }
    func awaitPendingDiscard(_ cid: String) async {
        if let pending = leaves[cid]?.1 { await pending.value }
        // Late-success cleanup is also part of the send barrier.
        for (conversation, task) in Array(lateDiscards.values) where conversation == cid { await task.value }
    }
    func leave(_ cid: String) {
        if (dmSendBarriers[cid] ?? 0) > 0 {
            // An enqueued DM optimistic send owns pending card drafts; defer discard until it settles.
            deferredLeaves.insert(cid)
            return
        }
        let values = liveRuntimes(cid)
        let departure = Departure(values, through: watermarks[cid])
        departures[cid, default: []].append(departure)
        let previous = leaves[cid]?.1, token = epoch, timeout = leaveTimeout, needsRestore = !restorationApplied
        let task = Task { [self] in
            if let previous { await previous.value }
            let startup = await restoreWatermarks()
            guard token == epoch else { return }
            // Only the startup snapshot is eligible here, never a new edit made after departure.
            if needsRestore, let through = startup[cid] { departure.through = max(departure.through ?? "", through) }
            let writes = Task { @MainActor in
                for runtime in values { _ = await runtime.flush(through: departure.cutoffs[ObjectIdentifier(runtime)]) }
            }
            _ = await waitWithoutCancelling(writes, timeout: timeout)
            guard token == epoch else { return }
            departure.baselineStarted = true
            await discard(cid, through: departure.through, token: token)
            if leaves[cid]?.0 == departure.id { leaves[cid] = nil }
            // Keep the departure alive only while its own PUTs can still report success.
            Task { @MainActor [self] in
                await writes.value
                departures[cid]?.removeAll { $0.id == departure.id }
            }
        }
        leaves[cid] = (departure.id, task)
    }
    /// Retry explicit bounded leave intents, never infer a departure from a saved draft.
    func foreground(activeConversation: String?) async {
        let token = epoch
        _ = await restoreWatermarks()
        let revision = await client.session.revision()
        let pending = (try? await client.session.draftDiscardIntents(userID: userID, revision: revision)) ?? [:]
        guard token == epoch else { return }
        for (cid, through) in pending { await discard(cid, through: through, token: token) }
    }
    func remove(_ cid: String) {
        removed.insert(cid)
        runtimes[cid] = nil; retained[cid] = nil; failures[cid] = nil; watermarks[cid] = nil
        leaves[cid] = nil; departures[cid] = nil; dmSendBarriers[cid] = nil; deferredLeaves.remove(cid)
    }
    func clear() {
        epoch = UUID(); runtimes = [:]; retained = [:]; failures = [:]; watermarks = [:]
        departures = [:]; leaves = [:]; lateDiscards = [:]; dmSendBarriers = [:]; deferredLeaves = []; removed = []; hydration = nil; restorationApplied = false
    }
    private func liveRuntimes(_ cid: String) -> [InteractiveRuntime] { runtimes[cid]?.values.compactMap(\.value) ?? [] }
    private func discard(_ cid: String, through: String?, token: UUID) async {
        guard token == epoch, !removed.contains(cid), let through else { return }
        let revision = await client.session.revision()
        guard (try? await client.session.assertOwner(userID, revision: revision)) != nil, token == epoch else { return }
        do {
            try await client.session.updateDraftDiscard(cid, through: through, userID: userID, revision: revision)
            guard token == epoch, !removed.contains(cid) else { return }
            if try await client.discardInteractionBackground(cid, through: through) {
                try await client.session.updateDraftDiscard(cid, through: through, confirmed: true, userID: userID, revision: revision)
            }
        } catch { /* A failed discard retains its explicit durable intent for the next foreground. */ }
    }
}

/// A timeout bounds the UI wait, not the lifetime of an already authenticated PUT.
@MainActor
private func waitWithoutCancelling(_ task: Task<Void, Never>, timeout: Duration) async -> Bool {
    final class Gate { var continuation: CheckedContinuation<Bool, Never>? }
    let gate = Gate()
    return await withCheckedContinuation { continuation in
        gate.continuation = continuation
        let timer = Task { @MainActor in
            do { try await Task.sleep(for: timeout) } catch { return }
            gate.continuation?.resume(returning: false); gate.continuation = nil
        }
        Task { @MainActor in
            await task.value
            timer.cancel()
            gate.continuation?.resume(returning: true); gate.continuation = nil
        }
    }
}
