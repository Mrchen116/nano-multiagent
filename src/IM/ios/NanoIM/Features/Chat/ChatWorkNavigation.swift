import SwiftUI

/// Main messages and topic replies expose the same activity and delivery evidence.
@MainActor @Observable
final class ChatWorkNavigation {
    struct Destination: Hashable {
        let agentID: String
        let messageID: String
        let canManage: Bool
    }

    enum FailureDestination: Hashable {
        case settings(String)
        case work(String)
    }

    var failureDestination: FailureDestination?
    var activity: Contact?
    var destination: Destination?

    func activityAction(for message: ChatMessage, contact: Contact?) -> (() -> Void)? {
        guard message.sender.type == "agent",
              message.work_record_deleted != true,
              let contact,
              contact.lifecycle_disabled != true
        else { return nil }
        return { self.activity = contact }
    }

    func workAction(for message: ChatMessage, contact: Contact?, user: AuthUser) -> (() -> Void)? {
        guard message.sender.type == "agent", contact != nil || message.work_record_deleted == true,
              message.delegation == nil || message.delegation?["authorized_by"].stringValue == user.id else { return nil }
        return {
            self.destination = Destination(agentID: message.sender.id, messageID: message.id,
                                           canManage: contact?.isManaged(by: user) == true)
        }
    }
}

struct MessageWorkButton: View {
    let action: (() -> Void)?
    var body: some View {
        if let action {
            Button(L("查看这条回复的工作记录", "View work for this reply"), systemImage: "list.bullet.rectangle", action: action)
        }
    }
}

struct ChatWorkDestinations: ViewModifier {
    @Bindable var navigation: ChatWorkNavigation
    let store: ChatStore
    var conversation: Conversation? = nil
    let openChat: (String) -> Void
    @State private var activityDetent: PresentationDetent = AgentActivityView.compactDetent
    @State private var fittedSheetHeight: CGFloat = AgentActivityPresentation.compactHeight
    @State private var expandToLarge = false
    @State private var isSummaryVisible = true

    private var availableDetents: Set<PresentationDetent> {
        if expandToLarge { return [.large] }
        return [.height(fittedSheetHeight), .large]
    }

    func body(content: Content) -> some View {
        content
            .environment(navigation)
            .navigationDestination(item: $navigation.failureDestination) { target in
                switch target {
                case .settings(let id):
                    AgentConfigView(client: store.client, agentID: id, personal: store.directory.agentContacts[id]?.role == "personal", onDeleted: { navigation.failureDestination = nil })
                case .work(let id):
                    AgentWorkView(client: store.client, agentID: id, canManage: true, onOpenChat: openChat,
                                  displayName: store.directory.agentContacts[id]?.display_name)
                }
            }
            .navigationDestination(item: $navigation.destination) { target in
                AgentMessageWorkView(client: store.client, agentID: target.agentID, messageID: target.messageID,
                                     canManage: target.canManage, onOpenChat: openChat)
            }
            .onReceive(NotificationCenter.default.publisher(for: .nanoDismissPresentedSheets)) { note in
                guard (note.object as? IMClient) === store.client || note.object == nil else { return }
                navigation.activity = nil
            }
            .sheet(item: $navigation.activity, onDismiss: {
                fittedSheetHeight = AgentActivityPresentation.compactHeight
                expandToLarge = false
                isSummaryVisible = true
                activityDetent = AgentActivityView.compactDetent
            }) { contact in
                NavigationStack {
                    AgentActivityView(
                        client: store.client,
                        user: store.user,
                        contact: contact,
                        canManage: contact.isManaged(by: store.user),
                        showMessageAction: !ChatIdentityPresentation.shouldHideMessageAction(
                            actor: contact.actor,
                            in: conversation,
                            selfID: store.user.id,
                            contact: contact
                        ),
                        onOpenChat: { id in navigation.activity = nil; openChat(id) },
                        detent: $activityDetent,
                        fittedSheetHeight: $fittedSheetHeight,
                        expandToLarge: $expandToLarge,
                        isSummaryVisible: $isSummaryVisible
                    )
                }
                .presentationDetents(availableDetents, selection: $activityDetent)
                .presentationDragIndicator(.visible)
            }
    }
}
