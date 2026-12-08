import SwiftUI
import Observation

@main
struct NanoIMApp: App {
    @State private var model = AppModel()
    @AppStorage("nano.locale") private var locale = "zh"
    var body: some Scene {
        WindowGroup {
            Group {
                // `ready` now means "the local start finished", not "the network answered":
                // the launch spinner is only the pre-bootstrap frame and carries no wording
                // that could be mistaken for restoring a login.
                if !model.ready { ProgressView() }
                else if let user = model.user {
                    if user.accountEnabled, let chat = model.chat, let avatarImages = model.avatarImages {
                        RootTabs(client: model.client, user: user, chat: chat, avatarImages: avatarImages, accountUpdated: { Task { await model.refreshUser() } }, signOut: { Task { await model.signOut() } })
                            .id("\(model.client.baseURL)-\(user.id)")
                    } else {
                        MembershipView(model: model, user: user)
                            .environment(\.avatarDirectory, AvatarDirectory(user: user))
                            .environment(\.avatarImageStore, model.avatarImages)
                    }
                } else { AuthView(model: model) }
            }
            .scrollContentBackground(.hidden).background(NanoTheme.canvas)
            .tint(NanoTheme.accent)
            .environment(\.locale, Locale(identifier: locale.hasPrefix("zh") ? "zh-Hans" : "en"))
            .task { await model.start() }
        }
    }
}

@MainActor @Observable
final class AppModel {
    var client: IMClient
    var user: AuthUser?
    var ready = false
    var error: String?
    var busy = false
    var authConfig: IMAuthConfig?
    var authConfigLoading = false
    var authConfigError: String?
    private(set) var needsLocalRecovery = false
    var retryUntil: Date?
    /// The only owner of the local chat partition. Replaced together with `client`, because a
    /// partition identity is `(origin, userID)` and a new origin must never reuse the old one.
    var storage: ChatStorageController
    /// View reconstruction must not create or attach a second store to this account.
    private(set) var chat: ChatStore?
    private(set) var avatarImages: AvatarImageStore?
    @ObservationIgnored private var chatPartition: ChatPartition?
    @ObservationIgnored private var avatarPartition: ChatPartition?
    @ObservationIgnored private var observation: Task<Void, Never>?
    @ObservationIgnored private var clientGeneration = 0
    init(client: IMClient? = nil, storage: ChatStorageController? = nil) {
        if let client {
            self.client = client
            self.storage = storage ?? ChatStorageController(client: client)
            return
        }
        let saved = UserDefaults.standard.string(forKey: "nano.server") ?? "https://im.nanoim.win"
        #if DEBUG
        let input = ProcessInfo.processInfo.environment["NANO_IM_BASE_URL"] ?? saved
        let origin = (try? ServerOrigin.parse(input, allowLoopback: true)) ?? URL(string: "https://im.nanoim.win")!
        #else
        let origin = (try? ServerOrigin.parse(saved)) ?? URL(string: "https://im.nanoim.win")!
        #endif
        let client = IMClient(baseURL: origin)
        self.client = client
        self.storage = storage ?? ChatStorageController(client: client)
    }
    private func observe() {
        observation?.cancel()
        let current = client
        let generation = clientGeneration
        observation = Task { [weak self] in
            for await user in await current.session.updates() {
                guard !Task.isCancelled, let self, self.clientGeneration == generation else { return }
                await self.apply(user, from: current)
            }
        }
    }

    /// Turns one session publish into screen state. The partition is registered *before*
    /// `user` is assigned so `RootTabs` can never attach a store to the previous account's
    /// repository; deletion is only ever decided by `ChatStorageController`.
    private func apply(_ user: AuthUser?, from client: IMClient) async {
        guard client === self.client else { return }
        let revision = await client.session.revision()
        let actual = await client.session.currentUser()
        // Stream entries carry values, not authority. A queued old nil/disabled publish must
        // not tear down a newer login that already replaced it in Session.
        guard actual?.id == user?.id, actual?.accountEnabled == user?.accountEnabled else { return }
        guard let user else {
            let termination = await client.session.termination
            guard client === self.client, revision == (await client.session.revision()),
                  await client.session.currentUser() == nil else { return }
            self.user = nil
            clearChat()
            await storage.purge(reason: termination == .credentials ? .credentials : .signedOut)
            return
        }
        if user.accountEnabled {
            await storage.activate(ChatPartition(origin: client.baseURL, userID: user.id))
        } else {
            clearChat()
            await storage.purge(reason: .deactivated, partition: ChatPartition(origin: client.baseURL, userID: user.id))
        }
        guard client === self.client, revision == (await client.session.revision()),
              (await client.session.currentUser())?.id == user.id else { return }
        if user.accountEnabled {
            installChat(user)
        } else {
            _ = ensureAvatarImages(for: user)
        }
        self.user = user
        UserDefaults.standard.set(user.locale.hasPrefix("zh") ? "zh" : "en", forKey: "nano.locale")
    }

    func ensureAvatarImages(for user: AuthUser) -> AvatarImageStore {
        let partition = ChatPartition(origin: client.baseURL, userID: user.id)
        if let avatarImages, avatarPartition == partition {
            return avatarImages
        }
        avatarImages?.clear()
        let next = AvatarImageStore(client: client)
        avatarPartition = partition
        avatarImages = next
        return next
    }

    private func installChat(_ user: AuthUser) {
        let partition = ChatPartition(origin: client.baseURL, userID: user.id)
        _ = ensureAvatarImages(for: user)
        guard chat == nil || chatPartition != partition else { return }
        chat?.resetProjection()
        chatPartition = partition
        chat = ChatStore(client: client, user: user, controller: storage)
    }

    private func clearChat() {
        avatarImages?.clear()
        avatarImages = nil
        avatarPartition = nil
        chat?.resetProjection()
        chat = nil
        chatPartition = nil
    }

    /// Two phases on purpose: the local start must not wait for any network round trip, and a
    /// network failure must not be reported as a missing login.
    func start() async {
        guard !ready else { return }
        await bootstrapLocal()
        await correctSession()
    }

    /// The complete network-free stage: when `ready` is published the stable UI store already
    /// contains its cached seed, rather than scheduling another read from a View initializer.
    func bootstrapLocal() async {
        guard !ready else { return }
        needsLocalRecovery = false
        observe()
        let current = client
        let revision = await current.session.revision()
        defer { if current === client { ready = true } }
        do {
            let stored = try await current.session.storedUser()
            if let stored, stored.accountEnabled {
                await storage.activate(ChatPartition(origin: current.baseURL, userID: stored.id))
                guard current === client, revision == (await current.session.revision()),
                      (await current.session.currentUser())?.id == stored.id else { return }
                installChat(stored)
            } else {
                clearChat()
                if let stored {
                    await storage.purge(reason: .deactivated, partition: ChatPartition(origin: current.baseURL, userID: stored.id))
                    _ = ensureAvatarImages(for: stored)
                }
            }
            guard current === client, revision == (await current.session.revision()) else { return }
            user = stored
        } catch {
            needsLocalRecovery = true
            self.error = error.localizedDescription
        }
    }

    private func correctSession() async {
        let current = client
        do {
            if let user = try await current.session.restore() { await apply(user, from: current) }
        } catch is CancellationError {
        } catch {
            // Keep the local content and let `ChatStore.run()` report the connection: a
            // transport failure says nothing about whether these credentials are valid.
        }
    }
    func retryRestore() async { ready = false; error = nil; await start() }

    private func parseOrigin(_ server: String) throws -> URL {
        #if DEBUG
        return try ServerOrigin.parse(server, allowLoopback: true)
        #else
        return try ServerOrigin.parse(server)
        #endif
    }

    private func switchOriginIfNeeded(_ origin: URL) async throws {
        guard origin != client.baseURL else { return }
        observation?.cancel()
        clearChat()
        self.user = nil
        _ = await client.session.signOut()
        // Switching destinations removes the previous origin's partition, not just
        // its credentials: old content must not be readable under the new server.
        guard await storage.purge(reason: .signedOut) else {
            observe()
            throw ChatRepositoryError.databaseUnavailable(L("本机聊天内容尚未清理，请重试后切换服务。", "Local chat cleanup is incomplete. Retry before switching servers."))
        }
        clientGeneration += 1
        let next = IMClient(baseURL: origin)
        client = next
        storage = ChatStorageController(client: next)
        observe()
    }

    private func clientForServer(_ server: String) throws -> IMClient {
        let origin = try parseOrigin(server)
        return origin == client.baseURL ? client : IMClient(baseURL: origin)
    }

    func loadAuthConfig(server: String) async {
        authConfigLoading = true
        authConfigError = nil
        defer { authConfigLoading = false }
        do {
            let target = try clientForServer(server)
            authConfig = try await target.authConfig()
        } catch is CancellationError {
        } catch let api as APIError where api.status == 404 {
            // Legacy pre-feat-854 IM servers return 404 for /im/v1/auth/config; adopt classic defaults quietly.
            authConfig = IMAuthConfig(
                registration_mode: "open",
                email_enabled: false,
                email_verification_required: false,
                password_reset_mode: "admin",
                oauth_providers: []
            )
        } catch {
            authConfig = nil
            authConfigError = error.localizedDescription
        }
    }

    func sendEmailCode(server: String, purpose: String, email: String, inviteCode: String? = nil, locale: String) async throws -> Int {
        let target = try clientForServer(server)
        let receipt = try await target.sendEmailCode(purpose: purpose, email: email, inviteCode: inviteCode, locale: locale)
        return receipt.cooldown_seconds
    }

    func confirmPasswordReset(server: String, email: String, code: String, newPassword: String) async throws {
        let target = try clientForServer(server)
        try await target.confirmPasswordReset(email: email, code: code, newPassword: newPassword)
    }

    private func recordAuthError(_ error: Error) {
        switch (error as? APIError)?.status {
        case 429: self.error = L("请求过于频繁，请稍后重试。", "Too many requests. Wait before retrying.")
        case 503: self.error = L("服务暂时不可用，请稍后重试。", "The service is temporarily unavailable. Please retry.")
        default: self.error = error.localizedDescription
        }
        if let e = error as? APIError, e.retryAfter > 0 { retryUntil = Date().addingTimeInterval(e.retryAfter) }
    }

    func authenticate(
        server: String,
        username: String,
        password: String,
        displayName: String?,
        register: Bool? = nil,
        email: String? = nil,
        emailCode: String? = nil,
        inviteCode: String? = nil
    ) async {
        guard !busy else { return }; busy = true; error = nil; needsLocalRecovery = false
        defer { busy = false }
        do {
            let origin = try parseOrigin(server)
            try await switchOriginIfNeeded(origin)
            UserDefaults.standard.set(origin.absoluteString, forKey: "nano.server")
            let locale = UserDefaults.standard.string(forKey: "nano.locale") ?? "zh"
            let isRegister = register ?? (displayName != nil)
            let user: AuthUser
            if isRegister {
                user = try await client.session.register(
                    username: username,
                    email: email,
                    emailCode: emailCode,
                    inviteCode: inviteCode,
                    password: password,
                    displayName: displayName,
                    locale: locale
                )
            } else {
                user = try await client.session.login(
                    username: username.trimmingCharacters(in: .whitespacesAndNewlines),
                    password: password,
                    displayName: nil,
                    locale: locale
                )
            }
            // Both this path and the session observer use the same idempotent owner setup.
            await apply(user, from: client)
        } catch {
            recordAuthError(error)
        }
    }

    func authenticateOAuth(server: String, provider: String, inviteCode: String? = nil, locale: String) async {
        guard !busy else { return }; busy = true; error = nil; needsLocalRecovery = false
        defer { busy = false }
        do {
            let origin = try parseOrigin(server)
            try await switchOriginIfNeeded(origin)
            UserDefaults.standard.set(origin.absoluteString, forKey: "nano.server")
            var components = URLComponents(url: origin, resolvingAgainstBaseURL: false)
            components?.path = "/im/v1/auth/oauth/\(provider)/start"
            var items = [
                URLQueryItem(name: "client", value: "ios"),
                URLQueryItem(name: "locale", value: locale),
            ]
            if let trimmedInvite = inviteCode?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmedInvite.isEmpty {
                items.append(URLQueryItem(name: "invite_code", value: trimmedInvite))
            }
            components?.queryItems = items
            guard let startURL = components?.url else { throw URLError(.badURL) }
            let webSession = OAuthWebSession()
            let callbackURL = try await webSession.run(url: startURL)
            switch try OAuthCallbackParser.parse(callbackURL) {
            case .loginCode(let code):
                let exchanged = try await client.session.exchangeOAuth(code: code)
                await apply(exchanged.user, from: client)
            case .failed(let errorCode, _):
                self.error = APIError(status: 400, detail: errorCode, code: errorCode).localizedDescription
            case .linked:
                self.error = OAuthSessionError.invalidCallback.localizedDescription
            }
        } catch OAuthSessionError.cancelled {
            // User explicitly dismissed the system auth sheet; keep the form quiet.
        } catch {
            recordAuthError(error)
        }
    }
    func refreshUser() async {
        let current = client
        do { await apply(try await current.session.updateUser(), from: current); error = nil }
        catch { self.error = error.localizedDescription }
    }
    func signOut() async {
        needsLocalRecovery = false
        error = nil
        let current = client
        user = nil
        clearChat()
        let revocation = Task { await current.session.signOut() }
        await storage.purge(reason: .signedOut)
        let revoked = await revocation.value
        guard current === client else { return }
        if !revoked { error = L("已退出本机；服务器登录撤销尚未确认。", "Signed out locally; server revocation could not be confirmed.") }
    }
}

private struct RootTabs: View {
    let client: IMClient
    let user: AuthUser
    let chat: ChatStore
    let avatarImages: AvatarImageStore
    let accountUpdated: () -> Void
    let signOut: () -> Void
    @State private var avatarContacts: [String:Contact] = [:]
    @State private var selectedTab = 0
    private struct ChatRoute: Hashable {
        let conversationID: String
        let requestID: UUID?
    }
    @State private var chatPath: [ChatRoute] = []
    @State private var taskLink: NativeTaskLink?
    @State private var taskNavigationID = UUID()
    @State private var agentLink: Contact?
    @State private var agentWorkLink: NativeAgentWorkLink?
    @Environment(\.scenePhase) private var scenePhase
    init(client: IMClient, user: AuthUser, chat: ChatStore, avatarImages: AvatarImageStore, accountUpdated: @escaping () -> Void, signOut: @escaping () -> Void) {
        self.client = client; self.user = user; self.chat = chat; self.avatarImages = avatarImages
        self.accountUpdated = accountUpdated; self.signOut = signOut
    }
    private var avatarDirectory: AvatarDirectory {
        let conversations = chat.conversations + (chat.inspectedConversation.map { [$0] } ?? [])
        let directory = AvatarDirectory(user:user, conversations:conversations, contacts:Array(avatarContacts.values))
        guard let id = chat.selectedID, !chat.checkingAccess.contains(id), !chat.revokedChats.contains(id) else { return directory }
        return directory.includingHistory(chat.timelines[id]?.compactMap(\.message) ?? [])
    }

    var body: some View {
        TabView(selection: $selectedTab) {
            NavigationStack(path: $chatPath) {
                ChatListView(store: chat, open: openChat)
                    .navigationDestination(for: ChatRoute.self) { route in
                        ConversationView(store: chat, conversationID: route.conversationID, openChat: openChat, openInbox: { chatPath = [] })
                    }
            }.tabItem { Label(L("聊天", "Chats"), image: selectedTab == 0 ? "TabChatsSelected" : "TabChats") }.tag(0)
                .badge(Conversation.totalUnreadBadge(chat.conversations))
            NavigationStack { TasksView(client: client, onReference: reference) }.id(taskNavigationID)
                .tabItem { Label(L("任务", "Tasks"), image: selectedTab == 1 ? "TabTasksSelected" : "TabTasks") }.tag(1)
            NavigationStack { AgentsView(client: client, user: user, onOpenChat: openChat) }
                .tabItem { Label(L("助手", "Assistants"), image: selectedTab == 2 ? "TabAssistantsSelected" : "TabAssistants") }.tag(2)
            NavigationStack { MeView(client: client, user: user, onAccountUpdated: accountUpdated, openChat: openChat, onSignOut: signOut) }
                .tabItem { Label(L("我的", "Me"), image: selectedTab == 3 ? "TabMeSelected" : "TabMe") }.tag(3)
        }
        .onChange(of: chatPath) { _, path in if path.isEmpty { chat.messageLocation = nil } }
        .onChange(of: chat.composeRequest?.id) { _, _ in
            if let request = chat.composeRequest { openChat(request.target) }
        }
        .environment(\.openTaskOverview, { taskLink = nil; taskNavigationID = UUID(); selectedTab = 1 })
        .environment(\.openURL, OpenURLAction { url in
            guard ServerOrigin.same(client.baseURL, url) else {
                return ["http", "https", "mailto", "tel"].contains(url.scheme ?? "") ? .systemAction : .discarded
            }
            let parts = url.path.split(separator: "/").map(String.init)
            if parts.count == 2, parts[0] == "chat" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                let convID = parts[1]
                let location = ChatMessageLocation.from(url, origin: client.baseURL)
                if location == nil, let rootID = query.first(where: { $0.name == "thread" })?.value, !rootID.isEmpty {
                    let existingFallback = (chat.pendingThreadTarget?.conversationID == convID && chat.pendingThreadTarget?.rootMessageID == rootID)
                        ? chat.pendingThreadTarget?.fallbackDraft
                        : nil
                    chat.pendingThreadTarget = .init(conversationID: convID, rootMessageID: rootID, fallbackDraft: existingFallback)
                } else {
                    chat.pendingThreadTarget = nil
                }
                chat.messageLocation = location
                openChat(convID)
                return .handled
            }
            if parts.count == 2, parts[0] == "tasks" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                taskLink = NativeTaskLink(id: parts[1], scope: query.first { $0.name == "scope" }?.value, node: query.first { $0.name == "node" }?.value)
                return .handled
            }
            if parts.count == 3, parts[0] == "settings", parts[1] == "agents" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                if query.first(where: { $0.name == "view" })?.value == "work" {
                    let targetID = parts[2]
                    Task {
                        let contact = try? await client.agentContact(id: targetID)
                        let canManage = contact.map { $0.owner_id == user.id || $0.owner_id == user.owner_id } ?? false
                        agentWorkLink = NativeAgentWorkLink(id: targetID, title: contact?.display_name, canManage: canManage)
                    }
                } else {
                    Task {
                        do { agentLink = try await client.agentContact(id: parts[2]) }
                        catch { chat.listError = error.localizedDescription }
                    }
                }
                return .handled
            }
            return .systemAction
        })
        .sheet(item: $taskLink) { link in
            NavigationStack {
                TaskGraphView(client: client, graphID: link.id, scopeID: link.scope, initialNodeID: link.node, onReference: { id, text, threadRootID in taskLink = nil; reference(id, text, threadRootID) })
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { taskLink = nil } } }
            }
        }
        .sheet(item: $agentLink) { contact in
            NavigationStack {
                AgentProfileView(client: client, user: user, contact: contact, onOpenChat: { id in agentLink = nil; openChat(id) })
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { agentLink = nil } } }
            }
        }
        .sheet(item: $agentWorkLink) { link in
            NavigationStack {
                AgentWorkView(client: client, agentID: link.id, canManage: link.canManage, onOpenChat: { id in agentWorkLink = nil; openChat(id) }, displayName: link.title)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { agentWorkLink = nil } } }
            }
        }
        .overlay(alignment: .top) {
            if let banner = chat.banner {
                Button {
                    chat.banner = nil
                    switch banner.destination {
                    case .conversation(let id, let threadRootID):
                        if let rootID = threadRootID, !rootID.isEmpty {
                            chat.pendingThreadTarget = .init(conversationID: id, rootMessageID: rootID)
                        } else {
                            chat.pendingThreadTarget = nil
                        }
                        openChat(id)
                    }
                } label: {
                    HStack(spacing: 10) {
                        if let cid = banner.conversationID,
                           let conversation = chat.conversations.first(where: { $0.id == cid }) {
                            AvatarView(id: .conversation(conversation, selfID: user.id), size: 32)
                            Text(conversation.title)
                                .font(.callout.weight(.semibold))
                                .foregroundStyle(NanoTheme.ink)
                                .lineLimit(1)
                        } else if let title = banner.fallbackTitle, !title.isEmpty {
                            Text(title)
                                .font(.callout.weight(.semibold))
                                .foregroundStyle(NanoTheme.ink)
                                .lineLimit(1)
                        }
                        Text(banner.summaryLabel)
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .lineLimit(1)
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                    .background(.regularMaterial, in: Capsule())
                    .overlay { Capsule().strokeBorder(NanoTheme.border.opacity(0.6), lineWidth: 0.75) }
                    .shadow(color: .black.opacity(0.14), radius: 10, y: 4)
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .transition(.move(edge: .top).combined(with: .opacity))
                .gesture(DragGesture(minimumDistance: 12).onEnded { value in
                    if value.translation.height < -16 { withAnimation(.easeOut(duration: 0.18)) { chat.banner = nil } }
                })
                .task(id: banner.id) { try? await Task.sleep(for: .seconds(3)); if !Task.isCancelled, chat.banner?.id == banner.id { withAnimation(.easeOut(duration: 0.2)) { chat.banner = nil } } }
            }
        }
        .animation(.spring(response: 0.28, dampingFraction: 0.85), value: chat.banner?.id)
        .environment(\.avatarDirectory, avatarDirectory)
        .environment(\.avatarImageStore, avatarImages)
        .environment(\.localMediaImageStore, chat.localMediaImages)
        .onReceive(NotificationCenter.default.publisher(for: ContactDirectoryUpdate.notification)) { event in
            guard event.object as? IMClient === client, let update = event.userInfo?["update"] as? ContactDirectoryUpdate,
                  update.userID == user.id else { return }
            avatarImages.resetFailures()
            update.apply(to: &avatarContacts)
        }
        .onReceive(NotificationCenter.default.publisher(for: UserProfileUpdate.notification)) { event in
            guard event.object as? IMClient === client, let update = event.userInfo?["update"] as? UserProfileUpdate,
                  update.viewerUserID == user.id else { return }
            avatarImages.evict(userID: update.userID, keepingVersion: update.hasAvatarVersion ? update.avatarVersion : nil)
            if var existing = avatarContacts[update.userID] {
                if let nextName = update.displayName { existing.display_name = nextName }
                if update.hasAvatarVersion { existing.avatar_version = update.avatarVersion }
                avatarContacts[update.userID] = existing
            }
            if update.userID == user.id { accountUpdated() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { event in
            guard event.object as? IMClient === client else { return }
            avatarContacts.removeAll()
            avatarImages.resetFailures()
        }
        .task(id: scenePhase) { if scenePhase == .active { await chat.run() } }
        .task(id: scenePhase) { if scenePhase == .active { try? await client.syncTimeZone() } }
        .onChange(of: scenePhase) { _, value in
            guard value != .active else { return }
            // Backgrounding is a draft flush point: the process may not get another turn.
            Task { await chat.flushDrafts() }
            chat.stop()
        }
        .onDisappear { chat.stop() }
        .onOpenURL { url in
            guard ServerOrigin.same(client.baseURL, url) else { return }
            let parts = url.path.split(separator: "/").map(String.init)
            if parts.count == 2, parts[0] == "chat" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                let convID = parts[1]
                let location = ChatMessageLocation.from(url, origin: client.baseURL)
                if location == nil, let rootID = query.first(where: { $0.name == "thread" })?.value, !rootID.isEmpty {
                    let existingFallback = (chat.pendingThreadTarget?.conversationID == convID && chat.pendingThreadTarget?.rootMessageID == rootID)
                        ? chat.pendingThreadTarget?.fallbackDraft
                        : nil
                    chat.pendingThreadTarget = .init(conversationID: convID, rootMessageID: rootID, fallbackDraft: existingFallback)
                } else {
                    chat.pendingThreadTarget = nil
                }
                chat.messageLocation = location
                openChat(convID)
            } else if parts.count == 2, parts[0] == "tasks" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                taskLink = NativeTaskLink(id: parts[1], scope: query.first { $0.name == "scope" }?.value, node: query.first { $0.name == "node" }?.value)
            } else if parts.count == 3, parts[0] == "settings", parts[1] == "agents" {
                let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []
                let targetID = parts[2]
                if query.first(where: { $0.name == "view" })?.value == "work" {
                    Task {
                        let contact = try? await client.agentContact(id: targetID)
                        let canManage = contact.map { $0.owner_id == user.id || $0.owner_id == user.owner_id } ?? false
                        agentWorkLink = NativeAgentWorkLink(id: targetID, title: contact?.display_name, canManage: canManage)
                    }
                } else {
                    Task {
                        do { agentLink = try await client.agentContact(id: targetID) }
                        catch { chat.listError = error.localizedDescription }
                    }
                }
            }
        }
    }
    private func openChat(_ id: String) {
        taskLink = nil
        agentLink = nil
        agentWorkLink = nil
        selectedTab = 0
        let requestID = chat.messageLocation.flatMap { $0.conversationID == id ? $0.id : nil }
        // Use a fresh route requestID when re-entering the same chat from nested pushed views (e.g. ChatInfoView -> Tasks)
        // so NavigationStack reliably pops back to the conversation timeline.
        if chatPath.last?.conversationID == id && requestID == nil {
            chatPath = [ChatRoute(conversationID: id, requestID: UUID())]
        } else {
            chatPath = [ChatRoute(conversationID: id, requestID: requestID)]
        }
    }
    private func reference(_ id: String, _ text: String, _ threadRootID: String? = nil) {
        chat.prepareTaskReference(conversationID: id, text: text, threadRootID: threadRootID)
        openChat(id)
    }
}

private struct NativeTaskLink: Identifiable { let id: String; let scope: String?; let node: String? }
private struct NativeAgentWorkLink: Identifiable { let id: String; let title: String?; let canManage: Bool }
