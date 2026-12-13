import SwiftUI

struct PersonProfileView: View {
    let client: IMClient
    let user: AuthUser
    let userID: String
    let onOpenChat: @MainActor (String) -> Void
    @Environment(\.personAccountUpdated) private var accountUpdated
    @Environment(\.teamDiscoveryEnabled) private var enabled
    @Environment(\.scenePhase) private var phase
    @State private var profile: PersonProfile?
    @State private var revision = 0
    @State private var failed = false
    @State private var messaging = false
    @State private var chatFailed = false

    var body: some View {
        CrewdenFormPage {
            if let profile, enabled {
                CrewdenSection(contentPadding: EdgeInsets(top: 22, leading: 18, bottom: 16, trailing: 18)) {
                    VStack(spacing: 14) {
                        PersonIdentity(contact: profile.person)
                        if user.id == userID {
                            NavigationLink {
                                SettingsAccountView(client: client, onAccountUpdated: accountUpdated)
                            } label: { Label(L("编辑资料", "Edit profile"), systemImage: "pencil") }
                                .buttonStyle(.crewdenPrimaryFull)
                        } else {
                            Button { startChat(profile.person) } label: {
                                Label(L("发消息", "Message"), systemImage: "message.fill")
                            }.buttonStyle(.crewdenPrimaryFull).disabled(messaging)
                        }
                    }
                }
                if chatFailed { Text(L("无法发起私聊，请重试", "Couldn’t start chat. Try again.")).foregroundStyle(NanoTheme.dangerText) }
                assistants(profile.agents.filter { $0.role == "personal" }, title: L("个人助手", "Personal assistant"))
                assistants(profile.agents.filter { $0.role != "personal" },
                           title: user.id == userID ? L("我的智能体", "My agents") : L("TA 的智能体", "Managed agents"))
            } else if failed || !enabled {
                ContentUnavailableView {
                    Label(L("暂时无法查看此人的资料", "Profile unavailable"), systemImage: "person.crop.circle.badge.questionmark")
                } actions: { Button(L("重试", "Try again")) { revision += 1 } }
            } else { CrewdenLoadingCard(title: L("正在读取资料…", "Loading profile…")) }
        }
        .navigationTitle(L("个人主页", "Profile")).navigationBarTitleDisplayMode(.inline)
        .task(id: revision) {
            guard enabled, phase == .active else { return }
            failed = false
            do {
                let detail = try await client.person(userID)
                guard await client.session.currentUser()?.id == user.id, !Task.isCancelled, detail.id == userID else { return }
                profile = detail
            } catch {
                if !Task.isCancelled { profile = nil; failed = true }
            }
        }
        .onChange(of: phase) { if phase == .active { profile = nil; revision += 1 } }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { note in
            guard note.object as? IMClient === client else { return }
            profile = nil; revision += 1
        }
    }

    @ViewBuilder private func assistants(_ agents: [Contact], title: String) -> some View {
        if !agents.isEmpty {
            CrewdenSection(title) {
                ForEach(agents) { agent in
                    if agent.id != agents.first?.id { CrewdenDivider() }
                    if agent.role == "personal" {
                        Button { startChat(agent) } label: { assistantLabel(agent, icon: "message") }
                            .buttonStyle(.plain).disabled(messaging)
                    } else {
                        NavigationLink {
                            AgentProfileView(client: client, user: user, contact: agent, onOpenChat: onOpenChat)
                        } label: { assistantLabel(agent, icon: "chevron.right") }.buttonStyle(.plain)
                    }
                }
            }
        }
    }

    private func assistantLabel(_ agent: Contact, icon: String) -> some View {
        HStack {
            IdentityRow(contact: agent, subtitle: agent.visibleSignature)
            Image(systemName: icon).font(.subheadline).foregroundStyle(NanoTheme.muted)
        }.padding(.horizontal, 14).padding(.vertical, 7).contentShape(Rectangle())
    }

    private func startChat(_ contact: Contact) {
        messaging = true; chatFailed = false
        Task {
            defer { messaging = false }
            do { try await client.message(contact, from: user, open: onOpenChat) }
            catch { chatFailed = true }
        }
    }
}

struct PersonIdentity: View {
    let contact: Contact
    var body: some View {
        VStack(spacing: 6) {
            AvatarView(id: .contact(contact), size: 76).padding(.bottom, 4)
            Text(contact.display_name).font(.title2.bold()).foregroundStyle(NanoTheme.ink)
            if let username = contact.username {
                Text("@" + username).font(.subheadline).foregroundStyle(NanoTheme.muted)
            }
            if let signature = contact.visibleSignature {
                Text(signature).font(.body).foregroundStyle(NanoTheme.ink).padding(.top, 5)
            }
        }.multilineTextAlignment(.center).frame(maxWidth: .infinity)
    }
}
