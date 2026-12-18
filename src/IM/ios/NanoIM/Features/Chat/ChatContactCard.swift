import SwiftUI

struct ChatCardTarget: Identifiable {
    let actor: ActorRef
    var id: String { actor.user_id ?? actor.id }
}

extension Contact {
    /// Readable ownership/role subtitle shared across identity cards, group member lists, and @ mention pickers.
    func agentOwnershipSubtitle(for user: AuthUser) -> String {
        let managedByMe = isManaged(by: user)
        let ownerName = owner_display_name?.trimmingCharacters(in: .whitespacesAndNewlines)
        if role == "personal" {
            if managedByMe { return L("我的个人助手", "My personal assistant") }
            if let ownerName, !ownerName.isEmpty {
                return L("\(ownerName)的个人助手", "\(ownerName)’s personal assistant")
            }
            return L("个人助手", "Personal assistant")
        }
        if managedByMe { return L("我管理", "Managed by me") }
        if let ownerName, !ownerName.isEmpty {
            return L("由 \(ownerName) 管理", "Managed by \(ownerName)")
        }
        return L("数字员工", "Agent")
    }
}

/// Pure presentation rules for unified identity cards, quick @mention, and @ picker metadata.
enum ChatIdentityPresentation {
    /// Returns the active group participant if long-pressing this message's avatar should insert `@name `.
    static func canQuickMention(message: ChatMessage, in conversation: Conversation?, selfID: String) -> ActorRef? {
        guard let conversation,
              conversation.type == "group",
              conversation.can_write != false,
              conversation.dissolved_at == nil,
              conversation.is_observer != true,
              conversation.external_source == nil,
              !message.isSystemMessage,
              message.sender.avatar_id?.hasPrefix("external:") != true
        else { return nil }
        let senderUID = message.sender.user_id ?? message.sender_user_id
        if message.sender.type == "user" && (message.sender.id == selfID || senderUID == selfID) {
            return nil
        }
        return conversation.participants.first { participant in
            participant.is_deleted != true
                && participant.type == message.sender.type
                && participant.id == message.sender.id
        }
    }

    /// Visual pill descriptor for a non-online Agent candidate in `@` mention pickers.
    struct MentionCandidateStatusBadge {
        let text: String
        let tone: CrewdenIconTone
        let dot: Color?
    }

    /// Returns a status pill descriptor for any non-`.online` Agent candidate (including `.degraded`), or `nil` for humans / `.online` Agents.
    static func mentionCandidateStatusBadge(actor: ActorRef, contact: Contact?) -> MentionCandidateStatusBadge? {
        guard actor.type == "agent", let status = contact?.displayStatus, status != .online else {
            return nil
        }
        return MentionCandidateStatusBadge(
            text: agentDisplayStatusLabel(status),
            tone: agentDisplayStatusTone(status),
            dot: status == .degraded ? agentDisplayStatusDotColor(status) : nil
        )
    }

    /// Secondary subtitle for a group @ mention candidate row (human `@username` or Agent ownership/role).
    static func mentionCandidateSubtitle(actor: ActorRef, contact: Contact?, user: AuthUser) -> String {
        if actor.type == "agent" {
            if let contact { return contact.agentOwnershipSubtitle(for: user) }
            return actor.role == "personal" ? L("个人助手", "Personal assistant") : L("数字员工", "Agent")
        }
        if let username = contact?.username?.trimmingCharacters(in: .whitespacesAndNewlines), !username.isEmpty {
            return "@" + username
        }
        return L("同事", "Person")
    }

    /// Whether the "Message" primary CTA must be hidden in the identity sheet.
    static func shouldHideMessageAction(
        actor: ActorRef,
        in conversation: Conversation?,
        selfID: String,
        contact: Contact?
    ) -> Bool {
        let targetUID = actor.user_id ?? actor.id
        if actor.type == "user" && (actor.id == selfID || targetUID == selfID) { return true }
        if contact?.lifecycle_disabled == true { return true }
        guard let conversation,
              conversation.type == "direct",
              conversation.is_observer != true,
              conversation.direct_kind != "agent-agent"
        else { return false }
        return conversation.participants.contains { participant in
            if actor.type == "agent" {
                return participant.type == "agent" && participant.id == actor.id
            }
            return (participant.user_id ?? participant.id) == targetUID
        }
    }

    /// Whether "View profile" should be offered for a resolved contact.
    static func showsProfileLink(for contact: Contact, user: AuthUser, teamDiscoveryEnabled: Bool) -> Bool {
        if contact.kind == "agent" {
            return contact.role != "personal" || contact.isManaged(by: user)
        }
        return contact.id == user.id || teamDiscoveryEnabled
    }

    /// Whether an Agent's owner attribution should link to the owner's person profile.
    static func showsOwnerLink(for contact: Contact, user: AuthUser, teamDiscoveryEnabled: Bool) -> Bool {
        guard contact.kind == "agent", !contact.isManaged(by: user), teamDiscoveryEnabled else { return false }
        guard let ownerUID = contact.owner_user_id?.trimmingCharacters(in: .whitespacesAndNewlines), !ownerUID.isEmpty else {
            return false
        }
        return true
    }

    /// True when an API error indicates permanent unavailability (403/404) rather than a transient failure.
    static func isUnavailableError(_ error: Error) -> Bool {
        guard let api = error as? APIError else { return false }
        return api.status == 403 || api.status == 404
    }
}

struct ChatContactCard: View {
    let store: ChatStore
    let target: ChatCardTarget
    let hideMessageAction: Bool
    let onOpenChat: @MainActor (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @Environment(\.teamDiscoveryEnabled) private var teamDiscoveryEnabled
    @Environment(\.personAccountUpdated) private var accountUpdated
    @State private var contact: Contact?
    @State private var unavailable = false
    @State private var failed = false
    @State private var dmFailed = false
    @State private var busy = false
    @State private var detent = PresentationDetent.medium
    @State private var revision = 0

    private var isSelf: Bool {
        target.actor.type == "user" && (target.actor.id == store.user.id || target.id == store.user.id)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    if isSelf {
                        selfContent
                    } else if let contact {
                        resolvedContent(contact)
                    } else if unavailable {
                        unavailableContent
                    } else if !failed {
                        ProgressView()
                    }
                    if failed {
                        Button(L("暂时不可用，点击重试", "Unavailable. Try again")) { revision += 1 }
                            .buttonStyle(.crewdenSecondary)
                    }
                }.padding(20)
            }
            .navigationTitle(L("名片", "Contact")).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("关闭", "Close"), systemImage: "xmark") { dismiss() }
                }
            }
        }
        .presentationDetents([.medium, .large], selection: $detent)
        .presentationDragIndicator(.visible)
        .task(id: revision) {
            if isSelf {
                let value = try? await store.client.contact(userID: store.user.id)
                if !Task.isCancelled { contact = value }
                return
            }
            failed = false
            unavailable = false
            do {
                let value: Contact?
                if target.actor.type == "agent" {
                    value = try await store.client.agentContact(id: target.actor.id, userID: target.actor.user_id)
                } else {
                    value = try await store.client.contact(userID: target.id)
                }
                guard !Task.isCancelled else { return }
                if let value {
                    contact = value
                } else {
                    contact = nil
                    unavailable = true
                }
            } catch {
                guard !Task.isCancelled else { return }
                contact = nil
                if ChatIdentityPresentation.isUnavailableError(error) {
                    unavailable = true
                } else {
                    failed = true
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
            guard note.object as? IMClient === store.client else { return }
            if isSelf {
                if let delta = note.contactDelta,
                   let update = delta.upserts.first(where: { $0.id == store.user.id }) {
                    contact = update
                } else {
                    revision += 1
                }
                return
            }
            if let delta = note.contactDelta {
                let targetID = target.id
                let actorID = target.actor.id
                if delta.removed_user_ids.contains(targetID) {
                    contact = nil
                    unavailable = true
                } else if let update = delta.upserts.first(where: { item in
                    item.id == targetID || (item.kind == "agent" && item.agent_id == actorID)
                }) {
                    contact = update
                    unavailable = false
                }
            } else { contact = nil; revision += 1 }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { note in
            guard note.object as? IMClient === store.client,
                  let data = note.userInfo?["data"] as? JSONValue,
                  let map = data.objectValue,
                  let agentID = map["agent_id"]?.stringValue,
                  let current = contact,
                  current.kind == "agent",
                  current.agent_id == agentID else { return }
            contact = current.applyingStatusEvent(map)
        }
    }

    private var selfContent: some View {
        VStack(spacing: 14) {
            AvatarView(id: .actor(target.actor), size: 76)
            HStack(spacing: 6) {
                Text(target.actor.display_name ?? store.user.display_name).font(.title2.bold()).foregroundStyle(NanoTheme.ink)
                Text(L("我", "You"))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(NanoTheme.accent)
                    .padding(.horizontal, 8).padding(.vertical, 3)
                    .background(NanoTheme.softAccent, in: Capsule())
            }
            if !store.user.username.isEmpty {
                Text("@" + store.user.username).font(.subheadline).foregroundStyle(NanoTheme.muted)
            }
            if let signature = contact?.visibleSignature {
                Text(signature).font(.body).foregroundStyle(NanoTheme.ink).multilineTextAlignment(.center)
            }
            NavigationLink {
                SettingsAccountView(client: store.client, onAccountUpdated: accountUpdated)
                    .onAppear { detent = .large }
            } label: {
                Label(L("编辑资料", "Edit profile"), systemImage: "person.crop.circle")
            }
            .buttonStyle(.crewdenSecondary)
        }
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder
    private func resolvedContent(_ contact: Contact) -> some View {
        let agentStatus = contact.displayStatus
        VStack(spacing: 10) {
            if contact.kind == "agent" {
                AvatarView(
                    id: .contact(contact),
                    size: 76,
                    presence: contact.avatarDotStatus
                )
                .padding(.bottom, 2)
                HStack(spacing: 6) {
                    Text(contact.display_name).font(.title2.bold()).foregroundStyle(NanoTheme.ink)
                    if agentStatus == .disabled {
                        CrewdenStatusPill(text: L("已停用", "Disabled"), tone: .neutral)
                    } else if agentStatus == .degraded {
                        CrewdenStatusPill(text: agentDisplayStatusLabel(.degraded), tone: .warm, dot: .orange)
                    }
                }
                ownerAttribution(contact)
                if let signature = contact.visibleSignature {
                    Text(signature).font(.body).foregroundStyle(NanoTheme.ink).multilineTextAlignment(.center).padding(.top, 2)
                }
                if agentStatus == .disabled {
                    Text(L("该助手已停用，暂不接收新消息。", "This assistant is disabled and not accepting new messages."))
                        .font(.footnote).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                } else if agentStatus == .stopping {
                    Text(L("该助手正在停用，暂不处理新消息。", "This assistant is stopping and not processing new messages."))
                        .font(.footnote).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                }
            } else {
                PersonIdentity(contact: contact)
            }
        }
        .frame(maxWidth: .infinity)

        if dmFailed {
            Text(L("无法打开私聊，请重试。", "Couldn’t open direct chat. Try again."))
                .font(.footnote).foregroundStyle(.red)
        }

        if !hideMessageAction && agentStatus != .disabled {
            Button {
                busy = true; dmFailed = false
                Task {
                    defer { busy = false }
                    do { try await store.client.message(contact, from: store.user, open: onOpenChat) }
                    catch { dmFailed = true }
                }
            } label: { Label(L("发消息", "Message"), systemImage: "message.fill") }
                .buttonStyle(.crewdenPrimaryFull).disabled(busy)
        }

        if ChatIdentityPresentation.showsProfileLink(for: contact, user: store.user, teamDiscoveryEnabled: teamDiscoveryEnabled) {
            NavigationLink {
                Group {
                    if contact.kind == "agent" {
                        AgentProfileView(client: store.client, user: store.user, contact: contact, onOpenChat: onOpenChat)
                    } else {
                        PersonProfileView(client: store.client, user: store.user, userID: contact.id, onOpenChat: onOpenChat)
                    }
                }.onAppear { detent = .large }
            } label: {
                Label(L("查看主页", "View profile"), systemImage: "person.crop.circle")
            }
        }
    }

    @ViewBuilder
    private func ownerAttribution(_ contact: Contact) -> some View {
        let subtitle = contact.agentOwnershipSubtitle(for: store.user)
        if ChatIdentityPresentation.showsOwnerLink(for: contact, user: store.user, teamDiscoveryEnabled: teamDiscoveryEnabled),
           let ownerUID = contact.owner_user_id {
            NavigationLink {
                PersonProfileView(client: store.client, user: store.user, userID: ownerUID, onOpenChat: onOpenChat)
                    .onAppear { detent = .large }
            } label: {
                HStack(spacing: 4) {
                    Text(subtitle)
                    Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                }
                .font(.subheadline.weight(.medium))
                .foregroundStyle(NanoTheme.accent)
            }
        } else {
            Text(subtitle).font(.subheadline).foregroundStyle(NanoTheme.muted)
        }
    }

    private var unavailableContent: some View {
        VStack(spacing: 10) {
            AvatarView(id: .actor(target.actor), size: 76)
            HStack(spacing: 6) {
                Text(target.actor.display_name ?? target.actor.id).font(.title2.bold()).foregroundStyle(NanoTheme.ink)
                if target.actor.is_deleted == true {
                    Text(L("已删除", "Deleted"))
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NanoTheme.muted)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .background(NanoTheme.canvas, in: Capsule())
                }
            }
            Text(target.actor.type == "agent"
                 ? (target.actor.role == "personal" ? L("个人助手", "Personal assistant") : L("数字员工", "Agent"))
                 : L("同事", "Person"))
                .font(.subheadline).foregroundStyle(NanoTheme.muted)
            Text(L("当前无法联系此对象。", "This contact is currently unavailable."))
                .font(.footnote).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
    }
}

struct ConversationContacts: ViewModifier {
    let store: ChatStore
    let conversation: Conversation?
    let openChat: (String) -> Void
    @Binding var card: ChatCardTarget?
    @Binding var peer: Contact?
    @Environment(\.scenePhase) private var phase
    @Environment(\.teamDiscoveryEnabled) private var enabled
    @State private var revision = 0

    private var peerID: String? {
        guard enabled, let conversation, conversation.type == "direct", conversation.category == "people",
              conversation.external_source == nil else { return nil }
        return conversation.participants.first { $0.type == "user" && $0.id != store.user.id }?.id
    }

    func body(content: Content) -> some View {
        content
            .task(id: "\(peerID ?? "")-\(revision)-\(phase == .active)") {
                peer = nil
                guard phase == .active, let peerID else { return }
                let contact = try? await store.client.contact(userID: peerID)
                if !Task.isCancelled, contact?.kind == "human" { peer = contact }
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
                guard note.object as? IMClient === store.client, let peerID else { return }
                if let delta = note.contactDelta, !delta.removed_user_ids.contains(peerID),
                   !delta.upserts.contains(where: { $0.id == peerID }) { return }
                peer = nil; revision += 1
            }
            .sheet(item: $card) { target in
                ChatContactCard(
                    store: store,
                    target: target,
                    hideMessageAction: ChatIdentityPresentation.shouldHideMessageAction(
                        actor: target.actor,
                        in: conversation,
                        selfID: store.user.id,
                        contact: nil
                    ),
                    onOpenChat: { id in
                        card = nil
                        if id != conversation?.id { openChat(id) }
                    }
                )
            }
    }
}

/// Keeps group @-mention contact metadata hydrated and refreshed on contact invalidation.
struct GroupMentionDirectoryModifier: ViewModifier {
    let client: IMClient
    let active: Bool
    let scopeID: String
    let directory: ContactDirectoryPages

    func body(content: Content) -> some View {
        content
            .task(id: active ? scopeID : "") {
                guard active else { return }
                await directory.reload(client, kind: nil, search: "")
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
                guard note.object as? IMClient === client, active else { return }
                Task { await directory.reload(client, kind: nil, search: "") }
            }
    }
}
