import Foundation
import Testing
@testable import NanoIM

struct AgentDirectoryTests {
    private let user = AuthUser(id: "me", username: "member", display_name: "Member", owner_id: "account",
                                locale: "en", membership_status: "active", is_company_admin: false,
                                owned_node_ids: [], created_at: "")

    private var agent: Contact {
        Contact(user_id: "agent:a", kind: "agent", display_name: "Assistant", agent_id: "a",
                owner_id: "account", owner_user_id: "other", work_mode: "global")
    }

    @Test func explicitManagerOverridesLegacyAccountMatch() {
        var contact = agent
        #expect(!contact.isManaged(by: user))
        contact.owner_user_id = nil
        #expect(contact.isManaged(by: user))
        contact.owner_id = nil
        #expect(!contact.isManaged(by: user))
    }

    @Test func visitorCannotReadPersonalWork() {
        var contact = agent
        #expect(contact.offersWork(to: user))
        contact.role = "personal"
        #expect(!contact.offersWork(to: user))
        contact.owner_user_id = user.id
        #expect(contact.offersWork(to: user))
        contact.work_mode = "conversation"
        #expect(!contact.offersWork(to: user))
    }

    @Test func serverSearchMayMatchAnotherGroupOrAVisiblePersonalAssistant() {
        var contact = agent
        #expect(!contact.inAgentDirectory(for: user, team: false, searching: false))
        #expect(contact.inAgentDirectory(for: user, team: true, searching: false))
        #expect(contact.inAgentDirectory(for: user, team: false, searching: true))
        contact.role = "personal"
        #expect(!contact.inAgentDirectory(for: user, team: true, searching: false))
        #expect(contact.inAgentDirectory(for: user, team: false, searching: true))
        contact.owner_user_id = user.id
        #expect(!contact.inAgentDirectory(for: user, team: false, searching: true))
    }
}
