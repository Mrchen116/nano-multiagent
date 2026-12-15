import Foundation
import Testing
@testable import NanoIM

struct ChatIdentityCardTests {
    private let selfUser = AuthUser(
        id: "u-self",
        username: "alex",
        display_name: "Alex",
        owner_id: "acct-1",
        locale: "en",
        membership_status: "active",
        is_company_admin: false,
        owned_node_ids: [],
        created_at: ""
    )

    private func makeConversation(
        type: String = "group",
        directKind: String? = nil,
        canWrite: Bool? = true,
        dissolvedAt: String? = nil,
        isObserver: Bool? = false,
        externalSource: String? = nil,
        participants: [ActorRef]
    ) -> Conversation {
        Conversation(
            id: "c-1",
            title: "Team",
            participants: participants,
            participant_ids: participants.map { $0.user_id ?? $0.id },
            type: type,
            direct_kind: directKind,
            owner_id: "u-self",
            creator_id: "u-self",
            is_pinned: false,
            is_muted: false,
            unread_count: 0,
            created_at: "2026-01-01T00:00:00Z",
            external_source: externalSource,
            dissolved_at: dissolvedAt,
            can_write: canWrite,
            is_observer: isObserver
        )
    }

    private func makeMessage(sender: ActorRef, senderUserID: String) -> ChatMessage {
        ChatMessage(
            id: "m-1",
            conversation_id: "c-1",
            sender: sender,
            sender_user_id: senderUserID,
            sender_type: sender.type,
            content: "Hello",
            attachments: [],
            delivery_status: "completed",
            created_at: "2026-01-01T00:00:00Z"
        )
    }

    @Test func quickMentionAllowsActiveHumanAndAgentParticipantsAndRejectsInvalidCases() {
        let selfActor = ActorRef(type: "user", id: "u-self", display_name: "Alex", user_id: "u-self")
        let colleague = ActorRef(type: "user", id: "u-lin", display_name: "Lin Xia", user_id: "u-lin")
        let agent = ActorRef(type: "agent", id: "qa-bot", display_name: "QA Bot", user_id: "ag-qa")
        let deleted = ActorRef(type: "agent", id: "old-bot", display_name: "Old", user_id: "ag-old", is_deleted: true)
        let extSurrogate = ActorRef(avatar_id: "external:feishu:ou_1", type: "user", id: "u-lin", display_name: "Visitor", user_id: "u-lin")

        let group = makeConversation(participants: [selfActor, colleague, agent, deleted])

        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: colleague, senderUserID: "u-lin"), in: group, selfID: "u-self")?.id == "u-lin")
        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: agent, senderUserID: "ag-qa"), in: group, selfID: "u-self")?.id == "qa-bot")
        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: selfActor, senderUserID: "u-self"), in: group, selfID: "u-self") == nil)
        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: deleted, senderUserID: "ag-old"), in: group, selfID: "u-self") == nil)
        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: extSurrogate, senderUserID: "u-lin"), in: group, selfID: "u-self") == nil)

        let direct = makeConversation(type: "direct", directKind: "user-agent", participants: [selfActor, agent])
        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: agent, senderUserID: "ag-qa"), in: direct, selfID: "u-self") == nil)

        let readOnly = makeConversation(canWrite: false, participants: [selfActor, colleague])
        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: colleague, senderUserID: "u-lin"), in: readOnly, selfID: "u-self") == nil)

        let external = makeConversation(externalSource: "feishu", participants: [selfActor, colleague])
        #expect(ChatIdentityPresentation.canQuickMention(message: makeMessage(sender: colleague, senderUserID: "u-lin"), in: external, selfID: "u-self") == nil)
    }

    @Test func hidesMessageActionForSelfDisabledAgentsAndCurrentDirectPeer() {
        let selfActor = ActorRef(type: "user", id: "u-self", display_name: "Alex", user_id: "u-self")
        let agentActor = ActorRef(type: "agent", id: "qa-bot", display_name: "QA Bot", user_id: "ag-qa")
        let group = makeConversation(participants: [selfActor, agentActor])
        let direct = makeConversation(type: "direct", directKind: "user-agent", participants: [selfActor, agentActor])

        let enabledContact = Contact(user_id: "ag-qa", kind: "agent", display_name: "QA Bot", agent_id: "qa-bot", lifecycle_disabled: false)
        let disabledContact = Contact(user_id: "ag-qa", kind: "agent", display_name: "QA Bot", agent_id: "qa-bot", lifecycle_disabled: true)

        #expect(ChatIdentityPresentation.shouldHideMessageAction(actor: selfActor, in: group, selfID: "u-self", contact: nil))
        #expect(!ChatIdentityPresentation.shouldHideMessageAction(actor: agentActor, in: group, selfID: "u-self", contact: enabledContact))
        #expect(ChatIdentityPresentation.shouldHideMessageAction(actor: agentActor, in: group, selfID: "u-self", contact: disabledContact))
        #expect(ChatIdentityPresentation.shouldHideMessageAction(actor: agentActor, in: direct, selfID: "u-self", contact: enabledContact))
    }

    @Test func resolvesOwnerAttributionProfileLinksAndMentionSubtitles() {
        let colleaguePA = Contact(
            user_id: "pa-lin",
            kind: "agent",
            display_name: "Lin PA",
            agent_id: "lin-pa",
            owner_id: "acct-2",
            owner_user_id: "u-lin",
            owner_display_name: "Lin Xia",
            role: "personal"
        )
        let ownPA = Contact(
            user_id: "pa-self",
            kind: "agent",
            display_name: "My PA",
            agent_id: "self-pa",
            owner_id: "acct-1",
            owner_user_id: "u-self",
            role: "personal"
        )
        let colleagueAgent = Contact(
            user_id: "ag-qa",
            kind: "agent",
            display_name: "QA Bot",
            agent_id: "qa-bot",
            owner_id: "acct-2",
            owner_user_id: "u-lin",
            owner_display_name: "Lin Xia"
        )
        let colleagueHuman = Contact(
            user_id: "u-lin",
            kind: "human",
            display_name: "Lin Xia",
            username: "linxia"
        )

        #expect(!ChatIdentityPresentation.showsProfileLink(for: colleaguePA, user: selfUser, teamDiscoveryEnabled: true))
        #expect(ChatIdentityPresentation.showsProfileLink(for: ownPA, user: selfUser, teamDiscoveryEnabled: true))
        #expect(ChatIdentityPresentation.showsProfileLink(for: colleagueAgent, user: selfUser, teamDiscoveryEnabled: true))
        #expect(!ChatIdentityPresentation.showsProfileLink(for: colleagueHuman, user: selfUser, teamDiscoveryEnabled: false))

        #expect(ChatIdentityPresentation.showsOwnerLink(for: colleaguePA, user: selfUser, teamDiscoveryEnabled: true))
        #expect(!ChatIdentityPresentation.showsOwnerLink(for: colleaguePA, user: selfUser, teamDiscoveryEnabled: false))
        #expect(!ChatIdentityPresentation.showsOwnerLink(for: ownPA, user: selfUser, teamDiscoveryEnabled: true))

        #expect(ChatIdentityPresentation.mentionCandidateSubtitle(actor: colleagueHuman.actor, contact: colleagueHuman, user: selfUser) == "@linxia")
        #expect(ChatIdentityPresentation.mentionCandidateSubtitle(actor: colleagueAgent.actor, contact: colleagueAgent, user: selfUser).contains("Lin Xia"))
        #expect(ChatIdentityPresentation.mentionCandidateSubtitle(actor: colleaguePA.actor, contact: colleaguePA, user: selfUser).contains("Lin Xia"))
    }

    @Test func distinguishesUnavailableErrorsFromTransientFailures() {
        #expect(ChatIdentityPresentation.isUnavailableError(APIError(status: 403, detail: "Forbidden")))
        #expect(ChatIdentityPresentation.isUnavailableError(APIError(status: 404, detail: "Not found")))
        #expect(!ChatIdentityPresentation.isUnavailableError(APIError(status: 503, detail: "Unavailable")))
    }

    @Test @MainActor func disabledGlobalAgentAvatarFallsBackToIdentityCardInsteadOfActivity() {
        let nav = ChatWorkNavigation()
        let sender = ActorRef(type: "agent", id: "zen", display_name: "Zen", user_id: "ag-zen")
        let msg = makeMessage(sender: sender, senderUserID: "ag-zen")
        let enabled = Contact(user_id: "ag-zen", kind: "agent", display_name: "Zen", agent_id: "zen", work_mode: "global", lifecycle_disabled: false)
        let disabled = Contact(user_id: "ag-zen", kind: "agent", display_name: "Zen", agent_id: "zen", work_mode: "global", lifecycle_disabled: true)

        #expect(nav.activityAction(for: msg, contact: enabled) != nil)
        #expect(nav.activityAction(for: msg, contact: disabled) == nil)
    }
}
