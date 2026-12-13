import SwiftUI

struct ChatCardTarget: Identifiable {
    let actor: ActorRef
    var id: String { actor.user_id ?? actor.id }
}

struct ChatContactCard: View {
    let store: ChatStore
    let target: ChatCardTarget
    let onOpenChat: @MainActor (String) -> Void
    let onMention: (() -> Void)?
    @Environment(\.dismiss) private var dismiss
    @State private var contact: Contact?
    @State private var failed = false
    @State private var busy = false
    @State private var detent = PresentationDetent.medium
    @State private var revision = 0

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    if let contact {
                        PersonIdentity(contact: contact)
                        HStack {
                            Button {
                                busy = true; failed = false
                                Task {
                                    defer { busy = false }
                                    do { try await store.client.message(contact, from: store.user, open: onOpenChat) }
                                    catch { failed = true }
                                }
                            } label: { Label(L("发消息", "Message"), systemImage: "message.fill") }
                                .buttonStyle(.crewdenPrimaryFull).disabled(busy)
                            if let onMention {
                                Button { dismiss(); onMention() } label: {
                                    Label(L("提及", "Mention"), systemImage: "at")
                                }.buttonStyle(.bordered).controlSize(.large)
                            }
                        }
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
                    } else if !failed { ProgressView() }
                    if failed {
                        Button(L("暂时不可用，点击重试", "Unavailable. Try again")) { revision += 1 }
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
            failed = false
            do {
                let value = try await store.client.contact(userID: target.id)
                guard !Task.isCancelled, value.id == target.id else { return }
                contact = value
            } catch { if !Task.isCancelled { contact = nil; failed = true } }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
            guard note.object as? IMClient === store.client else { return }
            if let delta = note.contactDelta {
                if delta.removed_user_ids.contains(target.id) { contact = nil; dismiss() }
                else if let update = delta.upserts.first(where: { $0.id == target.id }) { contact = update }
            } else { contact = nil; revision += 1 }
        }
    }
}

struct ConversationContacts: ViewModifier {
    let store: ChatStore
    let conversation: Conversation?
    let openChat: (String) -> Void
    let mention: (ActorRef) -> Void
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

    private var mentionAction: (() -> Void)? {
        guard let target = card, let conversation, conversation.type == "group", conversation.can_write != false,
              conversation.is_observer != true, conversation.external_source == nil,
              let member = conversation.participants.first(where: { $0.type == target.actor.type && $0.id == target.actor.id })
        else { return nil }
        return { mention(member) }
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
                ChatContactCard(store: store, target: target, onOpenChat: { id in
                    card = nil
                    if id != conversation?.id { openChat(id) }
                }, onMention: mentionAction)
            }
    }
}
