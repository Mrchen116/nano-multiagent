import SwiftUI

extension Notification.Name {
    static let crewdenContactsInvalidated = Self("crewdenContactsInvalidated")
    static let crewdenContactStatus = Self("crewdenContactStatus")
}

@MainActor @Observable final class ContactDirectoryPages {
    private(set) var items: [Contact] = []
    private(set) var nextCursor: String?
    private(set) var loading = true
    private(set) var error: String?
    private var generation = UUID()
    private var query: String?

    func invalidate() {
        generation = UUID()
        items = []
        nextCursor = nil
        loading = true
        error = nil
    }

    func reload(_ client: IMClient, kind: String?, search: String) async {
        let term = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let changed = term != query
        if changed { items = []; nextCursor = nil }
        generation = UUID()
        query = term
        await read(client, kind: kind, cursor: nil, debounce: changed && !term.isEmpty)
    }

    func more(_ client: IMClient, kind: String?) async {
        guard !loading, let nextCursor else { return }
        await read(client, kind: kind, cursor: nextCursor, debounce: false)
    }

    private func read(_ client: IMClient, kind: String?, cursor: String?, debounce: Bool) async {
        let owner = generation
        loading = true
        error = nil
        defer { if generation == owner { loading = false } }
        do {
            if debounce { try await Task.sleep(for: .milliseconds(180)) }
            let page = try await client.contactPage(kind: kind, search: query ?? "", cursor: cursor)
            guard !Task.isCancelled, owner == generation else { return }
            if cursor == nil {
                items = page.items
            } else {
                let known = Set(items.map(\.id))
                items += page.items.filter { !known.contains($0.id) }
            }
            nextCursor = page.next_cursor
        } catch {
            guard !Task.isCancelled, generation == owner else { return }
            if let api = error as? APIError, [401, 403].contains(api.status) { items = []; nextCursor = nil }
            self.error = error.localizedDescription
        }
    }

    func refreshContact(_ id: String, client: IMClient) async {
        let owner = generation
        do {
            let contact = try await client.contact(userID: id)
            guard !Task.isCancelled, owner == generation,
                  let index = items.firstIndex(where: { $0.id == id }) else { return }
            items[index] = contact
        } catch let error as APIError where [401, 403, 404].contains(error.status) {
            if !Task.isCancelled, owner == generation { items.removeAll { $0.id == id } }
        } catch { /* Keep the last confirmed row until this visible contact can be refreshed. */ }
    }

    func applyStatus(_ data: JSONValue) {
        guard let agentID = data["agent_id"].stringValue,
              let index = items.firstIndex(where: { $0.agent_id == agentID }) else { return }
        if let status = data["status"].stringValue { items[index].status = status }
        if case let .object(map) = data, let rawHealth = map["health"] {
            items[index].health = AgentHealthSummary.decode(from: rawHealth)
        }
        if let desired = data["desired"].stringValue, let observed = data["observed"].stringValue {
            items[index].lifecycle_disabled = desired == "disabled" && observed == "disabled" && data["revision"] == data["applied_revision"]
        }
    }
}

private struct ContactDirectoryLoader: ViewModifier {
    let pages: ContactDirectoryPages
    let client: IMClient
    let kind: String?
    let search: String
    @Environment(\.scenePhase) private var phase
    @State private var invalidation = 0

    func body(content: Content) -> some View {
        content
            .task(id: [search, String(phase == .active), String(invalidation)]) {
                guard phase == .active else { return }
                await pages.reload(client, kind: kind, search: search)
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { event in
                if event.object as? IMClient === client {
                    pages.invalidate()
                    invalidation += 1
                }
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactStatus)) { event in
                guard event.object as? IMClient === client, let data = event.userInfo?["data"] as? JSONValue else { return }
                pages.applyStatus(data)
            }
    }
}

extension View {
    func contactDirectory(_ pages: ContactDirectoryPages, client: IMClient, kind: String? = nil, search: String) -> some View {
        modifier(ContactDirectoryLoader(pages: pages, client: client, kind: kind, search: search))
    }
}
