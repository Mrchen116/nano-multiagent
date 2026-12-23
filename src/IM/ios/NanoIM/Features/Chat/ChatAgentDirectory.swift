import Foundation
import Observation

@MainActor @Observable
final class ChatAgentDirectory {
    private let client: IMClient

    init(client: IMClient) {
        self.client = client
    }

    func stop() {
        agentContactRead = nil
        agentContactRefresh?.cancel()
        agentContactRefresh = nil
    }

    func reset() {
        stop()
        agentContacts.removeAll()
    }

    /// Cached agent contacts keyed by agent_id so chat list rows and conversation health banners stay live.
    private(set) var agentContacts: [String: Contact] = [:]
    @ObservationIgnored private var agentContactRead: UUID?
    @ObservationIgnored private var agentContactRefresh: Task<Void, Never>?

    func updateProfile(_ update: UserProfileUpdate, for uid: String) {
            for id in agentContacts.keys where (agentContacts[id]?.owner_user_id ?? agentContacts[id]?.owner_id) == uid {
                update.apply(to: &agentContacts[id]!)
            }
    }

    func contactsChanged(_ delta: ContactDelta?) {
        let needsRead = delta == nil || agentContactRead != nil || agentContactRefresh != nil
        if let delta {
            let removed = Set(delta.removed_user_ids)
            agentContacts = agentContacts.filter { !removed.contains($0.value.id) }
            for contact in delta.upserts {
                if let id = contact.agent_id { agentContacts[id] = contact }
            }
        } else {
            agentContacts.removeAll()
        }
        if needsRead {
            agentContactRead = nil
            agentContactRefresh?.cancel()
            agentContactRefresh = Task {
                do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                agentContactRefresh = nil
                await loadAgentHealthContacts()
            }
        }
        NotificationCenter.default.post(name: .crewdenContactsInvalidated, object: client, userInfo: delta.map { ["delta": $0] })
    }

    func loadAgentHealthContacts() async {
        agentContactRefresh?.cancel(); agentContactRefresh = nil
        let owner = UUID()
        agentContactRead = owner
        defer { if agentContactRead == owner { agentContactRead = nil } }
        do {
            var next: [String: Contact] = [:]
            var cursor: String? = nil
            repeat {
                let page = try await client.contactPage(kind: "agent", search: "", cursor: cursor)
                guard !Task.isCancelled, agentContactRead == owner else { return }
                for contact in page.items {
                    if let aid = contact.agent_id, !aid.isEmpty { next[aid] = contact }
                }
                cursor = page.next_cursor
            } while cursor != nil
            agentContacts = next
        } catch {
            // Keep previously cached health map on transient network error.
        }
    }

    func applyAgentStatusEvent(_ data: JSONValue) {
        guard let map = data.objectValue,
              let agentID = map["agent_id"]?.stringValue, !agentID.isEmpty else { return }
        guard let contact = agentContacts[agentID] else {
            if agentContactRead == nil && agentContactRefresh == nil {
                agentContactRefresh = Task {
                    do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
                    agentContactRefresh = nil
                    await loadAgentHealthContacts()
                }
            }
            return
        }
        agentContacts[agentID] = contact.applyingStatusEvent(map)
    }

    func agentDisplayStatus(for agentID: String?) -> AgentDisplayStatusContract? {
        guard let agentID, let contact = agentContacts[agentID] else { return nil }
        return contact.displayStatus
    }

    func agentAvatarDot(for agentID: String?) -> AgentPresenceDot? {
        guard let status = agentDisplayStatus(for: agentID) else { return nil }
        return resolveAgentAvatarDot(status)
    }

    func agentPresence(for agentID: String?) -> AgentPresenceDot? {
        agentAvatarDot(for: agentID)
    }
}
