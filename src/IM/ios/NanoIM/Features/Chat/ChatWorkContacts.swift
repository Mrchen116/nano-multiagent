import SwiftUI

private struct WorkContactTarget: Hashable {
    let id: String
    let userID: String?
}

private struct ChatWorkContacts: ViewModifier {
    let client: IMClient
    let user: AuthUser
    let conversationID: String
    let targets: [WorkContactTarget]
    @Binding var contacts: [String: Contact]
    @Environment(\.scenePhase) private var phase
    @State private var invalidation = 0
    @State private var loadedScope: Scope?
    @State private var resolved = Set<WorkContactTarget>()

    private struct Scope: Hashable {
        let conversationID: String
        let active: Bool
        let invalidation: Int
    }
    private struct Read: Hashable {
        let scope: Scope
        let targets: [WorkContactTarget]
    }

    private func assign(_ value: Contact?, target: WorkContactTarget) {
        if let value, value.work_mode == "global",
           value.role != "personal" || value.owner_id == user.id || value.owner_id == user.owner_id {
            contacts[target.id] = value
        } else {
            contacts[target.id] = nil
        }
        resolved.insert(target)
    }

    func body(content: Content) -> some View {
        let scope = Scope(conversationID: conversationID, active: phase == .active, invalidation: invalidation)
        content.task(id: Read(scope: scope, targets: targets)) {
            let recovering = loadedScope?.invalidation != scope.invalidation && scope.invalidation > 0
            if loadedScope != scope { contacts = [:]; resolved = []; loadedScope = scope }
            guard scope.active else { return }
            if recovering {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            }
            for target in targets where !resolved.contains(target) {
                do {
                    let value = try await client.agentContact(id: target.id, userID: target.userID)
                    try Task.checkCancellation()
                    guard scope.invalidation == invalidation else { return }
                    if resolved.contains(target) { continue }
                    assign(value, target: target)
                } catch {
                    if Task.isCancelled || scope.invalidation != invalidation { return }
                    if resolved.contains(target) { continue }
                    if let api = error as? APIError, [403, 404].contains(api.status) {
                        contacts[target.id] = nil
                        resolved.insert(target)
                    }
                }
            }
        }.onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
            guard note.object as? IMClient === client else { return }
            guard let delta = note.contactDelta else {
                contacts = [:]
                resolved = []
                invalidation += 1
                return
            }
            // Older messages can leave the viewport while their Work contact remains cached.
            for target in resolved.union(targets) {
                if let value = delta.upserts.first(where: { $0.agent_id == target.id }) {
                    assign(value, target: target)
                } else if let uid = contacts[target.id]?.id ?? target.userID, delta.removed_user_ids.contains(uid) {
                    assign(nil, target: target)
                }
            }
            // An in-flight lookup by agent ID alone cannot yet match a removed user ID.
            if !delta.removed_user_ids.isEmpty, targets.contains(where: { $0.userID == nil && !resolved.contains($0) }) {
                invalidation += 1
            }
        }
    }
}

extension View {
    func chatWorkContacts(client: IMClient, user: AuthUser, conversationID: String, participants: [ActorRef],
                          messages: [ChatMessage], contacts: Binding<[String: Contact]>) -> some View {
        // Only visible senders and the direct-chat header offer Work actions.
        var targets: [String: WorkContactTarget] = [:]
        if participants.count <= 2 {
            for actor in participants where actor.type == "agent" {
                targets[actor.id] = WorkContactTarget(id: actor.id, userID: actor.user_id)
            }
        }
        for message in messages where message.sender.type == "agent" {
            targets[message.sender.id] = WorkContactTarget(id: message.sender.id, userID: message.sender.user_id ?? message.sender_user_id)
        }
        return modifier(ChatWorkContacts(client: client, user: user, conversationID: conversationID,
                                         targets: targets.values.sorted { $0.id < $1.id }, contacts: contacts))
    }
}
