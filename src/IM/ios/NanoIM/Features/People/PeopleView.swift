import SwiftUI

extension EnvironmentValues {
    @Entry var teamDiscoveryEnabled = true
    @Entry var personAccountUpdated: @MainActor () -> Void = {}
}

struct PeopleView: View {
    let client: IMClient
    let user: AuthUser
    let onOpenChat: @MainActor (String) -> Void
    @Environment(\.personAccountUpdated) private var accountUpdated
    @Environment(\.scenePhase) private var phase
    @State private var search = ""
    @State private var rows: [PersonProfile] = []
    @State private var cursor: String?
    @State private var loading = true
    @State private var failure = false
    @State private var revision = 0
    @State private var messaging = false
    @State private var messageFailed = false

    private var term: String { search.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var matches: [Contact] {
        guard !term.isEmpty else { return [] }
        return rows.flatMap { row in
            row.agents.filter { $0.display_name.localizedCaseInsensitiveContains(term) }.map {
                var result = $0
                result.owner_display_name = row.person.display_name
                return result
            }
        }
    }

    var body: some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 10) {
                ForEach(rows) { row in
                    NavigationLink {
                        PersonProfileView(client: client, user: user, userID: row.id, onOpenChat: onOpenChat)
                    } label: {
                        IdentityRow(contact: row.person, subtitle: row.person.username.map { "@" + $0 })
                    }.accessibilityIdentifier("person-row-" + row.id)
                    if row.id != rows.last?.id { Divider().padding(.leading, 56) }
                }
                if !matches.isEmpty {
                    Section(L("助手", "Assistants")) {
                        ForEach(matches) { agent in
                            if agent.role == "personal" {
                                Button {
                                    messaging = true
                                    Task {
                                        defer { messaging = false }
                                        do { try await client.message(agent, from: user, open: onOpenChat) }
                                        catch { messageFailed = true }
                                    }
                                } label: { IdentityRow(contact: agent, subtitle: agent.owner_display_name) }
                                    .disabled(messaging)
                            } else {
                                NavigationLink {
                                    SearchAgentDestination(client: client, user: user, agent: agent, onOpenChat: onOpenChat)
                                } label: { IdentityRow(contact: agent, subtitle: agent.owner_display_name) }
                            }
                        }
                    }
                }
                if loading { ProgressView().frame(maxWidth: .infinity) }
                else if failure {
                    Button(L("加载失败，点击重试", "Couldn’t load. Try again")) { Task { await load(cursor) } }
                } else if let cursor {
                    Button(L("更多同事", "More people")) { Task { await load(cursor) } }
                } else if rows.isEmpty {
                    ContentUnavailableView.search(text: term)
                }
            }
            .buttonStyle(.plain)
            .padding(.horizontal, 18)
            .padding(.vertical, 10)
        }
        .scrollDismissesKeyboard(.interactively)
        .nanoRootTitle(L("同事", "People"))
        .alert(L("无法发起私聊，请重试", "Couldn’t start chat. Try again."), isPresented: $messageFailed) {
            Button(L("好", "OK")) {}
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always),
                    prompt: L("搜索姓名、账号或助手", "Search name, username or assistant"))
        .toolbar {
            if user.canManageTeam {
                ToolbarItem(placement: .topBarTrailing) {
                    NavigationLink {
                        SettingsCompanyView(client: client, user: user, onAccountUpdated: accountUpdated)
                    } label: { Label(L("管理成员", "Manage members"), systemImage: "person.2.badge.gearshape") }
                }
            }
        }
        .refreshable { await load(nil) }
        .task(id: revision) {
            guard phase == .active else { return }
            if !term.isEmpty { try? await Task.sleep(for: .milliseconds(250)) }
            if !Task.isCancelled { await load(nil) }
        }
        .onChange(of: term) { invalidate() }
        .onChange(of: phase) { if phase == .active { invalidate() } }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
            guard note.object as? IMClient === client else { return }
            invalidate()
        }
    }

    private func invalidate() {
        revision += 1
        rows = []; cursor = nil; loading = true; failure = false
    }

    private func load(_ after: String?) async {
        let request = revision
        loading = true
        defer { if request == revision { loading = false } }
        do {
            let page = try await client.people(search: term, cursor: after)
            guard await client.session.currentUser()?.id == user.id, !Task.isCancelled, request == revision else { return }
            rows = after == nil ? page.items : rows + page.items
            cursor = page.next_cursor
            failure = false
        } catch {
            guard !Task.isCancelled, request == revision else { return }
            if let api = error as? APIError, [401, 403, 404].contains(api.status) { rows = []; cursor = nil }
            failure = true
        }
    }
}

struct IdentityRow: View {
    let contact: Contact
    let subtitle: String?
    var body: some View {
        HStack(spacing: 12) {
            AvatarView(id: .contact(contact), size: 44)
            VStack(alignment: .leading, spacing: 3) {
                Text(contact.display_name).font(.body.weight(.medium)).foregroundStyle(NanoTheme.ink)
                if let subtitle { Text(subtitle).font(.subheadline).foregroundStyle(NanoTheme.muted).lineLimit(2) }
            }
            Spacer(minLength: 0)
        }.padding(.vertical, 5).contentShape(Rectangle())
    }
}

// Search hits carry identity only. Resolve the full, authorized contact before showing Work or settings.
private struct SearchAgentDestination: View {
    let client: IMClient
    let user: AuthUser
    let agent: Contact
    let onOpenChat: @MainActor (String) -> Void
    @State private var resolved: Contact?
    @State private var failed = false

    var body: some View {
        Group {
            if let resolved {
                AgentProfileView(client: client, user: user, contact: resolved, onOpenChat: onOpenChat)
            } else if failed {
                ContentUnavailableView(L("暂时无法查看助手", "Assistant unavailable"), systemImage: "person.crop.circle.badge.questionmark")
            } else { ProgressView() }
        }.task {
            do {
                let contact = try await client.contact(userID: agent.id)
                guard contact.agent_id == agent.agent_id, await client.session.currentUser()?.id == user.id,
                      !Task.isCancelled else { return }
                resolved = contact
            } catch { failed = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
            guard note.object as? IMClient === client else { return }
            if let delta = note.contactDelta, !delta.removed_user_ids.contains(agent.id) {
                if let update = delta.upserts.first(where: { $0.id == agent.id }) { resolved = update }
            } else { resolved = nil; failed = true }
        }
    }
}

extension IMClient {
    @MainActor func message(_ contact: Contact, from user: AuthUser, open: @MainActor (String) -> Void) async throws {
        let revision = await session.revision()
        try await session.assertOwner(user.id, revision: revision)
        let conversation = try await createConversation(title: contact.display_name, type: "direct",
                                                        participants: [contact.actor], userID: user.id)
        try await session.assertOwner(user.id, revision: revision)
        try Task.checkCancellation()
        open(conversation.id)
    }
}
