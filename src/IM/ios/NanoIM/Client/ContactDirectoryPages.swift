import SwiftUI

extension Notification.Name {
    static let crewdenContactsInvalidated = Self("crewdenContactsInvalidated")
    static let crewdenContactStatus = Self("crewdenContactStatus")
}

extension Notification {
    var contactDelta: ContactDelta? { userInfo?["delta"] as? ContactDelta }
}

@MainActor @Observable final class ContactDirectoryPages {
    private(set) var items: [Contact] = []
    private(set) var nextCursor: String?
    private(set) var loading = true
    private(set) var error: String?
    private var generation = UUID()
    private var query: String?
    private var loadedPages = 0
    private let allPages: Bool
    private var pendingRefresh: Task<Void, Never>?

    init(allPages: Bool = false) {
        self.allPages = allPages
    }

    func cancelRefresh() {
        pendingRefresh?.cancel()
        pendingRefresh = nil
        generation = UUID()
        loading = false
    }

    func apply(_ delta: ContactDelta?, client: IMClient, kind: String?) {
        let complete = !loading && error == nil && query == "" && nextCursor == nil
        if let delta, complete {
            var indexed = Dictionary(uniqueKeysWithValues: items.map { ($0.id, $0) })
            delta.apply(to: &indexed)
            items = indexed.values.filter { kind == nil || $0.kind == kind }.sorted { $0.id < $1.id }
            generation = UUID()
            return
        }
        // A partial page or search cannot determine the new cursor or all matching rows.
        items = delta?.updateExisting(items) ?? []
        nextCursor = nil
        scheduleRefresh(client, kind: kind)
    }

    func apply(_ profile: UserProfileUpdate, client: IMClient, kind: String?) {
        generation = UUID()
        for index in items.indices where items[index].id == profile.userID || (items[index].owner_user_id ?? items[index].owner_id) == profile.userID {
            profile.apply(to: &items[index])
        }
        if loading || query?.isEmpty == false { scheduleRefresh(client, kind: kind) }
    }

    private func scheduleRefresh(_ client: IMClient, kind: String?) {
        generation = UUID()
        loading = true
        pendingRefresh?.cancel()
        pendingRefresh = Task {
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
            pendingRefresh = nil
            await reload(client, kind: kind, search: query ?? "")
        }
    }

    func reload(_ client: IMClient, kind: String?, search: String) async {
        pendingRefresh?.cancel()
        pendingRefresh = nil
        let term = search.trimmingCharacters(in: .whitespacesAndNewlines)
        let changed = term != query
        if changed { items = []; nextCursor = nil; loadedPages = 0 }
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
            let account = allPages ? await client.session.currentUser()?.id : nil
            guard owner == generation, !Task.isCancelled else { return }
            var page = try await client.contactPage(kind: kind, search: query ?? "", cursor: cursor)
            var result = page.items
            // Keep the range already opened by the user on an incremental refresh.
            var pageCount = cursor == nil ? 1 : loadedPages + 1
            while allPages || pageCount < loadedPages, let next = page.next_cursor {
                guard owner == generation, !Task.isCancelled else { return }
                page = try await client.contactPage(kind: kind, search: query ?? "", cursor: next)
                result += page.items
                pageCount += 1
            }
            if allPages {
                // Only a current, complete read may replace the shared avatar directory.
                guard let account, await client.session.currentUser()?.id == account,
                      owner == generation, !Task.isCancelled else { return }
                let update = ContactDirectoryUpdate(userID: account, contacts: result, complete: kind == nil && query == "")
                NotificationCenter.default.post(name: ContactDirectoryUpdate.notification, object: client, userInfo: ["update": update])
            }
            guard !Task.isCancelled, owner == generation else { return }
            if cursor == nil {
                items = result
            } else {
                let known = Set(items.map(\.id))
                items += result.filter { !known.contains($0.id) }
            }
            loadedPages = pageCount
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

    func body(content: Content) -> some View {
        content
            .task(id: [search, String(phase == .active)]) {
                guard phase == .active else { pages.cancelRefresh(); return }
                await pages.reload(client, kind: kind, search: search)
            }
            .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { event in
                if event.object as? IMClient === client {
                    pages.apply(event.contactDelta, client: client, kind: kind)
                }
            }
            .onDisappear { pages.cancelRefresh() }
            .onReceive(NotificationCenter.default.publisher(for: UserProfileUpdate.notification)) { event in
                guard event.object as? IMClient === client, let update = event.userInfo?["update"] as? UserProfileUpdate else { return }
                pages.apply(update, client: client, kind: kind)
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
