import SwiftUI
import Observation
#if canImport(UIKit)
import UIKit
#endif

struct PairDeepLink: Equatable, Sendable {
    let serverInput: String
    let code: String

    static func isPairURL(_ url: URL) -> Bool {
        guard url.scheme?.lowercased() == "crewden" else { return false }
        let host = url.host?.lowercased() ?? ""
        let path = url.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
        return host == "pair" || (host.isEmpty && path == "pair")
    }

    static func parse(_ url: URL) throws -> PairDeepLink? {
        guard isPairURL(url) else { return nil }
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            throw APIError(status: 0, detail: L("配对链接格式无效。", "Invalid pairing link."))
        }
        let items = components.queryItems ?? []
        let imRaw = items.first(where: { $0.name == "im" })?.value
            ?? items.first(where: { $0.name == "origin" })?.value
        let codeRaw = items.first(where: { $0.name == "code" })?.value
        guard let serverInput = imRaw?.trimmingCharacters(in: .whitespacesAndNewlines), !serverInput.isEmpty else {
            throw APIError(status: 0, detail: L("配对链接缺少目标主机地址（im）。", "Pairing link is missing the server address (im)."))
        }
        guard let code = codeRaw?.trimmingCharacters(in: .whitespacesAndNewlines), (4...128).contains(code.count) else {
            throw APIError(status: 0, detail: L("配对链接缺少有效的配对码（code）。", "Pairing link is missing a valid pairing code (code)."))
        }
        return PairDeepLink(serverInput: serverInput, code: code)
    }

    /// Extracts `(serverOrigin?, code)` from a `crewden://pair?...` deep link, an `http(s)://<host>/pair#code=...` URL, or a bare code.
    static func extractFromUserInput(_ raw: String) -> (server: String?, code: String) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URL(string: trimmed), isPairURL(url), let parsed = try? parse(url) {
            return (parsed.serverInput, parsed.code)
        }
        if let components = URLComponents(string: trimmed),
           let scheme = components.scheme?.lowercased(),
           scheme == "http" || scheme == "https",
           let host = components.host, !host.isEmpty {
            var extractedCode: String?
            if let frag = components.fragment {
                for pair in frag.split(separator: "&") {
                    let kv = pair.split(separator: "=", maxSplits: 1)
                    if kv.count == 2 && kv[0] == "code" {
                        extractedCode = String(kv[1]).removingPercentEncoding ?? String(kv[1])
                        break
                    }
                }
            }
            if extractedCode == nil {
                extractedCode = components.queryItems?.first(where: { $0.name == "code" })?.value
            }
            if let code = extractedCode?.trimmingCharacters(in: .whitespacesAndNewlines), !code.isEmpty {
                var originComp = URLComponents()
                originComp.scheme = scheme
                originComp.host = host
                originComp.port = components.port
                return (originComp.url?.absoluteString, code)
            }
        }
        return (nil, trimmed)
    }
}

struct PendingServerSwitch: Identifiable, Equatable, Sendable {
    let id = UUID()
    let origin: URL
    let code: String
}

@main
struct NanoIMApp: App {
    #if DEBUG
    @State private var model = ThreadCacheUITestFixture.makeAppModelIfEnabled() ?? AppModel()
    #else
    @State private var model = AppModel()
    #endif
    @AppStorage("nano.locale") private var locale = "zh"
    init() {
        ProtectedMediaCleanup.purgeAllTemporaryFiles()
    }
    var body: some Scene {
        WindowGroup {
            Group {
                // `ready` now means "the local start finished", not "the network answered":
                // the launch spinner is only the pre-bootstrap frame and carries no wording
                // that could be mistaken for restoring a login.
                if !model.ready { ProgressView() }
                else if let user = model.user {
                    if user.accountEnabled, let chat = model.chat, let avatarImages = model.avatarImages {
                        RootTabs(client: model.client, user: user, soloMode: model.authConfig?.solo_mode == true, chat: chat, avatarImages: avatarImages, accountUpdated: { Task { await model.refreshUser() } }, joinTeam: { model.openTeamInvite($0) }, signOut: { Task { await model.signOut() } })
                            .id("\(model.client.storageOrigin)-\(user.id)")
                    } else {
                        MembershipView(model: model, user: user)
                            .environment(\.avatarDirectory, AvatarDirectory(user: user))
                            .environment(\.avatarImageStore, model.avatarImages)
                    }
                } else { AuthView(model: model).id(model.inviteRegistration?.id) }
            }
            .scrollContentBackground(.hidden).background(NanoTheme.canvas)
            .tint(NanoTheme.accent)
            .environment(\.locale, Locale(identifier: locale.hasPrefix("zh") ? "zh-Hans" : "en"))
            .onOpenURL { url in
                model.handleIncomingURL(url)
            }
            .alert(
                L("切换服务器并配对接入？", "Switch server and pair?"),
                isPresented: Binding(
                    get: { model.pendingPairSwitch != nil },
                    set: { if !$0 { model.cancelPendingPairSwitch() } }
                ),
                presenting: model.pendingPairSwitch
            ) { pending in
                Button(L("取消", "Cancel"), role: .cancel) {
                    model.cancelPendingPairSwitch()
                }
                Button(L("确认接入", "Switch & Pair")) {
                    Task { await model.confirmPendingPairSwitch(pending) }
                }
            } message: { pending in
                Text(L(
                    "当前已登录 \(model.client.baseURL.absoluteString)。确认后将先验证配对码，验证通过后退出当前服务器并接入 \(pending.origin.absoluteString)。",
                    "You are signed in to \(model.client.baseURL.absoluteString). Confirming will verify the pairing code first, then sign out and connect to \(pending.origin.absoluteString)."
                ))
            }
            .alert(
                L("配对接入未成功", "Pairing failed"),
                isPresented: Binding(
                    get: { model.user != nil && model.pairAlertError != nil },
                    set: { if !$0 { model.pairAlertError = nil } }
                ),
                presenting: model.pairAlertError
            ) { _ in
                Button(L("好", "OK"), role: .cancel) {
                    model.pairAlertError = nil
                }
            } message: { message in
                Text(message)
            }
            .alert(L("切换团队并加入？", "Switch teams to join?"), isPresented: Binding(
                get: { model.pendingInviteSwitch != nil }, set: { if !$0 { model.pendingInviteSwitch = nil } }
            ), presenting: model.pendingInviteSwitch) { invite in
                Button(L("取消", "Cancel"), role: .cancel) { model.pendingInviteSwitch = nil }
                Button(L("前往团队", "Continue to team")) { Task { await model.confirmInviteSwitch(invite) } }
            } message: { invite in
                Text(L("将前往 \(invite.origin.host ?? invite.origin.absoluteString) 加入团队，不会携带当前团队的登录状态。", "Continue to \(invite.origin.host ?? invite.origin.absoluteString). Your current team's credentials will not be shared."))
            }
            .alert(L("加入团队未成功", "Unable to join team"), isPresented: Binding(
                get: { model.inviteAlertError != nil }, set: { if !$0 { model.inviteAlertError = nil } }
            )) {
                Button(L("好", "OK"), role: .cancel) { model.inviteAlertError = nil }
            } message: { Text(model.inviteAlertError ?? "") }
            .task { await model.start() }
            .task(id: "\(model.client.baseURL)-\(model.user?.id ?? "")") {
                if model.user != nil { await model.loadAuthConfig(server: model.client.baseURL.absoluteString) }
            }
        }
    }
}

@MainActor @Observable
final class AppModel {
    var client: IMClient
    var user: AuthUser?
    var ready = false
    var error: String?
    var authFailureCode: String?
    var pairAlertError: String?
    var pendingPairSwitch: PendingServerSwitch?
    var pendingInviteSwitch: PendingServerSwitch?
    var inviteRegistration: PendingServerSwitch?
    var inviteAlertError: String?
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
    @ObservationIgnored private var deferredIncomingURL: URL?
    @ObservationIgnored private var authConfigLoadID = UUID()
    @ObservationIgnored private let transportOverride: (any HTTPTransport)?
    @ObservationIgnored private let credentialsFactory: (@Sendable (URL) -> any CredentialStore)?
    @ObservationIgnored private let streamFactory: ((IMClient) -> UserStream)?
    @ObservationIgnored private let reconnectSleepOverride: (@Sendable (TimeInterval) async throws -> Void)?
    init(
        client: IMClient? = nil,
        storage: ChatStorageController? = nil,
        transportOverride: (any HTTPTransport)? = nil,
        credentialsFactory: (@Sendable (URL) -> any CredentialStore)? = nil,
        streamFactory: ((IMClient) -> UserStream)? = nil,
        reconnectSleep: (@Sendable (TimeInterval) async throws -> Void)? = nil
    ) {
        self.transportOverride = transportOverride
        self.credentialsFactory = credentialsFactory
        self.streamFactory = streamFactory
        self.reconnectSleepOverride = reconnectSleep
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
        let binding = ProcessInfo.processInfo.environment["NANO_IM_BASE_URL"] == nil ? LANBinding.load(from: LANBinding.file) : nil
        let client = IMClient(baseURL: origin, session: Session(baseURL: origin, binding: binding))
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
            await storage.activate(ChatPartition(origin: client.storageOrigin, userID: user.id))
        } else {
            clearChat()
            await storage.purge(reason: .deactivated, partition: ChatPartition(origin: client.storageOrigin, userID: user.id))
        }
        guard client === self.client, revision == (await client.session.revision()),
              (await client.session.currentUser())?.id == user.id else { return }
        if user.accountEnabled {
            installChat(user)
        } else {
            _ = ensureAvatarImages(for: user)
        }
        self.user = user
        inviteRegistration = nil
        UserDefaults.standard.set(user.locale.hasPrefix("zh") ? "zh" : "en", forKey: "nano.locale")
    }

    func ensureAvatarImages(for user: AuthUser) -> AvatarImageStore {
        let partition = ChatPartition(origin: client.storageOrigin, userID: user.id)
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
        let partition = ChatPartition(origin: client.storageOrigin, userID: user.id)
        _ = ensureAvatarImages(for: user)
        guard chat == nil || chatPartition != partition else { return }
        chat?.resetProjection()
        chatPartition = partition
        chat = ChatStore(
            client: client,
            user: user,
            controller: storage,
            stream: streamFactory?(client),
            reconnectSleep: reconnectSleepOverride ?? { try await Task.sleep(for: .seconds($0)) }
        )
    }

    private func clearChat() {
        avatarImages?.clear()
        avatarImages = nil
        avatarPartition = nil
        chat?.resetProjection()
        chat = nil
        chatPartition = nil
        AgentCapabilityQueueStore.shared.resetAll()
    }

    /// Two phases on purpose: the local start must not wait for any network round trip, and a
    /// network failure must not be reported as a missing login.
    func start() async {
        guard !ready else { return }
        await bootstrapLocal()
        if let pendingURL = deferredIncomingURL {
            deferredIncomingURL = nil
            handleIncomingURL(pendingURL)
        }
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
                await storage.activate(ChatPartition(origin: current.storageOrigin, userID: stored.id))
                guard current === client, revision == (await current.session.revision()),
                      (await current.session.currentUser())?.id == stored.id else { return }
                installChat(stored)
            } else {
                clearChat()
                if let stored {
                    await storage.purge(reason: .deactivated, partition: ChatPartition(origin: current.storageOrigin, userID: stored.id))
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

    private func makeClient(baseURL: URL) -> IMClient {
        if transportOverride != nil || credentialsFactory != nil {
            let session = Session(
                baseURL: baseURL,
                transport: transportOverride ?? LiveTransport(),
                credentials: credentialsFactory?(baseURL)
            )
            return IMClient(baseURL: baseURL, session: session)
        }
        return IMClient(baseURL: baseURL)
    }

    private func switchOriginIfNeeded(_ origin: URL) async throws {
        guard !ServerOrigin.same(origin, client.baseURL) else { return }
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
        let next = makeClient(baseURL: origin)
        client = next
        storage = ChatStorageController(client: next)
        observe()
    }

    private func clientForServer(_ server: String) throws -> IMClient {
        let origin = try parseOrigin(server)
        return ServerOrigin.same(origin, client.baseURL) ? client : makeClient(baseURL: origin)
    }

    private static var pairingDeviceName: String {
        #if canImport(UIKit)
        let name = UIDevice.current.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return name.isEmpty ? "Crewden iOS" : name
        #else
        return "Crewden iOS"
        #endif
    }

    func handleIncomingURL(_ url: URL) {
        guard PairDeepLink.isPairURL(url) || url.path == "/register" else { return }
        if !ready {
            deferredIncomingURL = url
            return
        }
        if url.path == "/register" {
            openTeamInvite(url.absoluteString)
            return
        }
        do {
            guard let pairLink = try PairDeepLink.parse(url) else { return }
            let targetOrigin = try parseOrigin(pairLink.serverInput)
            if user != nil && !ServerOrigin.same(targetOrigin, client.baseURL) {
                pendingPairSwitch = PendingServerSwitch(origin: targetOrigin, code: pairLink.code)
                return
            }
            Task {
                await redeemPairing(
                    server: targetOrigin.absoluteString,
                    code: pairLink.code,
                    surfaceAlertOnFailure: user != nil
                )
            }
        } catch {
            if user != nil {
                pairAlertError = error.localizedDescription
            } else {
                self.error = error.localizedDescription
            }
        }
    }

    func parseTeamInvite(_ input: String, server: String? = nil) throws -> TeamInvite {
        let origin = try server.map(parseOrigin) ?? client.baseURL
        #if DEBUG
        return try TeamInvite.parse(input, currentOrigin: origin, allowLoopback: true)
        #else
        return try TeamInvite.parse(input, currentOrigin: origin)
        #endif
    }

    func openTeamInvite(_ input: String) {
        do {
            let invite = try parseTeamInvite(input)
            if user != nil && !ServerOrigin.same(invite.origin, client.baseURL) {
                pendingInviteSwitch = .init(origin: invite.origin, code: invite.code)
            } else if let user {
                if ["pending", "rejected"].contains(user.membership_status) {
                    Task { await redeemTeamInvite(input) }
                } else {
                    inviteAlertError = user.accountEnabled ? L("你已在这个团队中。", "You are already a member of this team.") : L("账号已被停用。", "Your account is suspended.")
                }
            } else {
                inviteRegistration = .init(origin: invite.origin, code: invite.code)
            }
        } catch { inviteAlertError = error.localizedDescription }
    }

    func confirmInviteSwitch(_ invite: PendingServerSwitch) async {
        // SwiftUI clears the presentation binding before the asynchronous task can resume.
        guard !busy else { return }
        pendingInviteSwitch = nil
        busy = true; defer { busy = false }
        do {
            let target = try clientForServer(invite.origin.absoluteString)
            let preview = try await target.session.previewInvite(code: invite.code)
            guard preview.valid else { throw APIError(status: 403, detail: L("邀请链接已失效，请索取新链接。", "This invitation is no longer valid. Ask for a new link.")) }
            try await switchOriginIfNeeded(invite.origin)
            authConfig = nil
            inviteRegistration = invite
        } catch { inviteAlertError = error.localizedDescription }
    }

    func previewTeamInvite(server: String, code: String) async throws -> IMInvitePreview {
        try await clientForServer(server).session.previewInvite(code: code)
    }

    func redeemTeamInvite(_ input: String) async {
        guard let user, ["pending", "rejected"].contains(user.membership_status), !busy else { return }
        busy = true; error = nil; defer { busy = false }
        do {
            let invite = try parseTeamInvite(input)
            guard ServerOrigin.same(invite.origin, client.baseURL) else {
                throw APIError(status: 0, detail: L("请使用当前团队的邀请链接。", "Use an invitation for your current team."))
            }
            let preview = try await client.session.previewInvite(code: invite.code)
            guard preview.valid else { throw APIError(status: 403, detail: L("邀请链接已失效，请索取新链接。", "This invitation is no longer valid. Ask for a new link.")) }
            let _: AuthUser = try await client.send("/im/v1/team/redeem-invite", body: IMRedeemInviteBody(code: invite.code))
            await refreshUser()
        } catch is CancellationError {} catch { self.error = error.localizedDescription }
    }

    func confirmPendingPairSwitch(_ pending: PendingServerSwitch) async {
        // Dismissal clears the binding before this Task runs. Never consume a newer prompt.
        guard !busy, user != nil, pendingPairSwitch == nil || pendingPairSwitch == pending else { return }
        pendingPairSwitch = nil
        await redeemPairing(
            server: pending.origin.absoluteString,
            code: pending.code,
            surfaceAlertOnFailure: true
        )
    }

    func cancelPendingPairSwitch() {
        pendingPairSwitch = nil
    }

    func redeemPairing(server: String, code: String, surfaceAlertOnFailure: Bool = false) async {
        guard !busy else { return }
        busy = true
        error = nil
        pairAlertError = nil
        needsLocalRecovery = false
        defer { busy = false }

        // Both entry points already split the link. A code must not override the confirmed server.
        let trimmedCode = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (4...128).contains(trimmedCode.count) else {
            let msg = L("请输入有效的一次性配对码。", "Enter a valid one-time pairing code.")
            if surfaceAlertOnFailure || user != nil {
                pairAlertError = msg
            } else {
                error = msg
            }
            return
        }

        do {
            let origin = try parseOrigin(server)
            let probeClient = ServerOrigin.same(origin, client.baseURL) ? client : makeClient(baseURL: origin)
            // Redeem FIRST against `origin` via `HTTPTransport` before mutating active origin or purging storage.
            let verifiedPair = try await probeClient.session.verifyPairCode(
                code: trimmedCode,
                deviceName: Self.pairingDeviceName
            )

            if let existing = client.session.binding, existing.id == verifiedPair.lan_im_id,
               !ServerOrigin.same(origin, client.baseURL) {
                throw APIError(status: 0, detail: L("已加入这个团队，请在「我的」更新连接地址。", "Already joined. Update the address in Me."))
            }
            if !ServerOrigin.same(origin, client.baseURL) {
                try await switchOriginIfNeeded(origin)
            } else if let existingUser = self.user, existingUser.id != verifiedPair.user.id {
                observation?.cancel()
                clearChat()
                self.user = nil
                _ = await client.session.signOut()
                guard await storage.purge(reason: .signedOut) else {
                    observe()
                    throw ChatRepositoryError.databaseUnavailable(
                        L("本机聊天内容尚未清理，请重试后配对接入。", "Local chat cleanup is incomplete. Retry before pairing.")
                    )
                }
                observe()
            }
            UserDefaults.standard.set(origin.absoluteString, forKey: "nano.server")
            let adoptedUser = try await client.session.adopt(verifiedPair)
            await apply(adoptedUser, from: client)
        } catch {
            recordAuthError(error)
            if surfaceAlertOnFailure || user != nil {
                pairAlertError = self.error
            }
        }
    }

    func loadAuthConfig(server: String) async {
        let loadID = UUID()
        authConfigLoadID = loadID
        authConfigLoading = true
        authConfigError = nil
        authConfig = nil
        defer { if authConfigLoadID == loadID { authConfigLoading = false } }
        do {
            let target = try clientForServer(server)
            let config = try await target.authConfig()
            guard authConfigLoadID == loadID else { return }
            authConfig = config
        } catch is CancellationError {
        } catch {
            guard authConfigLoadID == loadID else { return }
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
        authFailureCode = (error as? APIError)?.code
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
            let locale = currentAppLocale()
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

    func setupTeam(server: String, username: String, password: String, displayName: String, teamName: String) async {
        guard !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            let origin = try parseOrigin(server)
            try await switchOriginIfNeeded(origin)
            UserDefaults.standard.set(origin.absoluteString, forKey: "nano.server")
            let locale = currentAppLocale()
            let user = try await client.session.setupTeam(username: username, password: password,
                                                         displayName: displayName, teamName: teamName, locale: locale)
            await apply(user, from: client)
        } catch {
            recordAuthError(error)
            if (error as? APIError)?.status == 409 { await loadAuthConfig(server: server) }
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
                self.authFailureCode = errorCode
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
        catch is CancellationError {} catch { self.error = error.localizedDescription }
    }
    func signOut() async {
        inviteRegistration = nil
        pendingInviteSwitch = nil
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
    let soloMode: Bool
    private var teamDiscoveryEnabled: Bool { user.team?.isSimplified(soloMode: soloMode) != true }
    let chat: ChatStore
    let avatarImages: AvatarImageStore
    let accountUpdated: () -> Void
    let joinTeam: (String) -> Void
    let signOut: () -> Void
    @State private var avatarContacts: [String:Contact] = [:]
    @State private var selectedTab = 0
    private enum ChatRoute: Hashable {
        case assistantSetup
        case conversation(String, requestID: UUID?)
    }
    @State private var chatPath: [ChatRoute] = []
    @State private var activeLinkSheet: InAppLinkSheet?
    @State private var taskNavigationID = UUID()
    @State private var agentLinkTask: Task<Void, Never>?
    @State private var sheetPresentationTask: Task<Void, Never>?
    private struct ConfigSettlementBanner: Equatable, Identifiable {
        enum Tone: Equatable { case success, warning, error }
        let id: String
        let text: String
        let detail: String?
        let tone: Tone
    }
    @State private var configSettlementBanner: ConfigSettlementBanner?
    @State private var configBannerDismissTask: Task<Void, Never>?
    @Environment(\.scenePhase) private var scenePhase
    init(client: IMClient, user: AuthUser, soloMode: Bool, chat: ChatStore, avatarImages: AvatarImageStore, accountUpdated: @escaping () -> Void, joinTeam: @escaping (String) -> Void, signOut: @escaping () -> Void) {
        self.client = client; self.user = user; self.soloMode = soloMode; self.chat = chat; self.avatarImages = avatarImages
        self.accountUpdated = accountUpdated; self.joinTeam = joinTeam; self.signOut = signOut
    }
    private var avatarDirectory: AvatarDirectory {
        let conversations = chat.inbox.conversations + (chat.inbox.inspectedConversation.map { [$0] } ?? [])
        let directory = AvatarDirectory(user:user, conversations:conversations, contacts:Array(avatarContacts.values))
        guard let id = chat.selectedID, !chat.access.checkingAccess.contains(id), !chat.access.revokedChats.contains(id) else { return directory }
        return directory.includingHistory(chat.history.timelines[id]?.compactMap(\.message) ?? [])
    }

    private var inAppLinkDirectory: InAppLinkDirectory {
        var conversations: [String: String] = [:]
        for item in chat.inbox.conversations {
            let title = item.title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !title.isEmpty { conversations[item.id] = title }
        }
        if let inspected = chat.inbox.inspectedConversation {
            let title = inspected.title.trimmingCharacters(in: .whitespacesAndNewlines)
            if !title.isEmpty, conversations[inspected.id] == nil {
                conversations[inspected.id] = title
            }
        }
        var agents: [String: String] = [:]
        for contact in avatarContacts.values where contact.kind == "agent" {
            let name = contact.display_name.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !name.isEmpty else { continue }
            if let agentID = contact.agent_id, !agentID.isEmpty {
                agents[agentID] = name
            }
            agents[contact.user_id] = name
        }
        for item in chat.inbox.conversations {
            for participant in item.participants where participant.type == "agent" {
                if let name = participant.display_name?.trimmingCharacters(in: .whitespacesAndNewlines),
                   !name.isEmpty, agents[participant.id] == nil {
                    agents[participant.id] = name
                }
            }
        }
        return InAppLinkDirectory(conversationTitles: conversations, agentNames: agents)
    }

    private var inAppOpenURL: OpenURLAction {
        OpenURLAction { url in handleInAppURL(url) }
    }

    var body: some View {
        TabView(selection: $selectedTab) {
            NavigationStack(path: $chatPath) {
                ChatListView(store: chat, currentUser: user, open: openChat) {
                    chatPath = [.assistantSetup]
                }
                .navigationDestination(for: ChatRoute.self) { route in
                    switch route {
                    case .assistantSetup:
                        // Replace setup in the same path. A separate dismissal can pop the new conversation.
                        PersonalAssistantSetup(client: client, user: user) { id in
                            guard chatPath.last == .assistantSetup else { return }
                            openChat(id)
                            Task { await chat.conversationUpdates.loadConversations() }
                        }
                        .navigationBarBackButtonHidden()
                        .toolbar { ToolbarItem(placement: .cancellationAction) {
                            Button(L("稍后", "Later")) { chatPath = [] }
                        } }
                    case .conversation(let id, _):
                        ConversationView(store: chat, conversationID: id, openChat: openChat, openInbox: { chatPath = [] })
                    }
                }
            }.tabItem { Label(L("聊天", "Chats"), image: selectedTab == 0 ? "TabChatsSelected" : "TabChats") }.tag(0)
                .badge(Conversation.totalUnreadBadge(chat.inbox.conversations))
            if teamDiscoveryEnabled {
                NavigationStack { PeopleView(client: client, user: user, onOpenChat: openChat) }
                    .tabItem { Label(L("同事", "People"), systemImage: "person.2") }.tag(4)
            }
            NavigationStack { TasksView(client: client, onReference: reference) }.id(taskNavigationID)
                .tabItem { Label(L("任务", "Tasks"), image: selectedTab == 1 ? "TabTasksSelected" : "TabTasks") }.tag(1)
            NavigationStack { AgentsView(client: client, user: user, onOpenChat: openChat) }
                .tabItem { Label(L("智能体", "Agents"), image: selectedTab == 2 ? "TabAssistantsSelected" : "TabAssistants") }.tag(2)
            NavigationStack { MeView(client: client, user: user, chat: chat, soloMode: soloMode, onAccountUpdated: accountUpdated, openChat: openChat, onSignOut: signOut, joinTeam: joinTeam) }
                .tabItem { Label(L("我的", "Me"), image: selectedTab == 3 ? "TabMeSelected" : "TabMe") }.tag(3)
        }
        .environment(\.personAccountUpdated, accountUpdated)
        .onChange(of: chatPath) { _, path in if path.isEmpty { chat.messageLocation = nil } }
        .onChange(of: chat.composeRequest?.id) { _, _ in
            if let request = chat.composeRequest { openChat(request.target) }
        }
        .environment(\.openTaskOverview, {
            dismissPresentedSheets()
            taskNavigationID = UUID()
            selectedTab = 1
        })
        .environment(\.openURL, inAppOpenURL)
        .environment(\.inAppLinkDirectory, inAppLinkDirectory)
        .sheet(item: $activeLinkSheet, onDismiss: {
            if activeLinkSheet == nil {
                agentLinkTask?.cancel()
                agentLinkTask = nil
            }
        }) { sheet in
            linkSheetContent(sheet)
                .environment(\.openURL, inAppOpenURL)
                .environment(\.inAppLinkDirectory, inAppLinkDirectory)
                .environment(\.avatarDirectory, avatarDirectory)
                .environment(\.avatarImageStore, avatarImages)
                .environment(\.localMediaImageStore, chat.uploads.localMediaImages)
                .environment(\.openTaskOverview, {
                    dismissPresentedSheets()
                    taskNavigationID = UUID()
                    selectedTab = 1
                })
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
                           let conversation = chat.inbox.conversations.first(where: { $0.id == cid }) {
                            AvatarView(id: .conversation(conversation, selfID: user.id), size: 32)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(conversation.title)
                                    .font(.callout.weight(.semibold))
                                    .foregroundStyle(NanoTheme.ink)
                                    .lineLimit(1)
                                if let threadTitle = banner.threadTitle, !threadTitle.isEmpty {
                                    Text(threadTitle)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(NanoTheme.ink.opacity(0.82))
                                        .lineLimit(1)
                                        .accessibilityIdentifier("chat.banner.threadTitle")
                                }
                            }
                        } else if let title = banner.fallbackTitle, !title.isEmpty {
                            VStack(alignment: .leading, spacing: 1) {
                                Text(title)
                                    .font(.callout.weight(.semibold))
                                    .foregroundStyle(NanoTheme.ink)
                                    .lineLimit(1)
                                if let threadTitle = banner.threadTitle, !threadTitle.isEmpty {
                                    Text(threadTitle)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(NanoTheme.ink.opacity(0.82))
                                        .lineLimit(1)
                                        .accessibilityIdentifier("chat.banner.threadTitle")
                                }
                            }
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
            } else if let toast = configSettlementBanner, selectedTab == 0 && !chatPath.isEmpty {
                configSettlementToastView(toast, topAligned: true)
                    .padding(.top, 56)
            }
        }
        .overlay(alignment: .bottom) {
            if let toast = configSettlementBanner, !(selectedTab == 0 && !chatPath.isEmpty) {
                configSettlementToastView(toast, topAligned: false)
                    .padding(.bottom, 76)
            }
        }
        .animation(.spring(response: 0.28, dampingFraction: 0.85), value: chat.banner?.id)
        .animation(.spring(response: 0.28, dampingFraction: 0.85), value: configSettlementBanner?.id)
        .environment(\.avatarDirectory, avatarDirectory)
        .environment(\.avatarImageStore, avatarImages)
        .environment(\.localMediaImageStore, chat.uploads.localMediaImages)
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
            for id in avatarContacts.keys { update.apply(to: &avatarContacts[id]!) }
            if update.userID == user.id { accountUpdated() }
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenContactsInvalidated)) { event in
            guard event.object as? IMClient === client else { return }
            if let delta = event.contactDelta {
                delta.apply(to: &avatarContacts)
                for id in delta.removed_user_ids { avatarImages.evict(userID: id, keepingVersion: nil) }
            } else {
                avatarContacts.removeAll()
            }
            avatarImages.resetFailures()
        }
        .onReceive(NotificationCenter.default.publisher(for: .crewdenAgentConfigUpdated)) { event in
            guard event.object as? IMClient === client,
                  let data = event.userInfo?["data"] as? JSONValue,
                  let agentID = data["agent_id"].stringValue, !agentID.isEmpty,
                  let status = data["status"].stringValue, status == "committed" || status == "rejected" else { return }
            let keys = data["changed_keys"].arrayValue?.compactMap(\.stringValue) ?? []
            let opID = data["operation_id"].stringValue
            let eventMessage = data["message"].stringValue
            AgentCapabilityQueueStore.shared.recordServerOutcome(operationID: opID, status: status, message: eventMessage)
            let desktopCtx = ActiveAgentConfigScreen.cachedDesktopContext[agentID]
            if keys.contains("feature:computer_use"), var updatedCtx = desktopCtx {
                updatedCtx.desiredComputerUse = nil
                ActiveAgentConfigScreen.cachedDesktopContext[agentID] = updatedCtx
            }
            if ActiveAgentConfigScreen.activeAgentID == agentID { return }
            if AgentCapabilityQueueStore.shared.hasItems(for: agentID) {
                if status == "rejected" {
                    AgentCapabilityQueueStore.shared.markRejected(agentID: agentID, operationID: opID, message: eventMessage)
                }
                Task { await AgentCapabilityQueueStore.shared.reconcileInBackground(agentID: agentID, client: client) }
            }
            let agentName = inAppLinkDirectory.agentNames[agentID]
                ?? ActiveAgentConfigScreen.cachedDisplayNames[agentID]
                ?? data["display_name"].stringValue
                ?? agentID
            let summary = Self.formatConfigChangedSummary(keys)
            let isError = status == "rejected"
            let permDetail = isError ? nil : Self.desktopPermissionNotice(keys: keys, context: desktopCtx)
            let tone: ConfigSettlementBanner.Tone = isError ? .error : (permDetail != nil ? .warning : .success)
            let headline: String
            if permDetail != nil {
                headline = L("\(agentName) · 已允许电脑操作", "\(agentName) · Computer Use allowed")
            } else if let summary, !summary.isEmpty {
                headline = isError
                    ? L("\(agentName) · \(summary)未生效", "\(agentName) · \(summary) did not apply")
                    : L("\(agentName) · \(summary)已生效", "\(agentName) · \(summary) applied")
            } else {
                headline = isError
                    ? L("\(agentName) · 设置未生效", "\(agentName) · Settings did not apply")
                    : L("\(agentName) · 设置已生效", "\(agentName) · Settings applied")
            }
            let detail = isError ? eventMessage : permDetail
            let bannerOpID = opID ?? UUID().uuidString
            configBannerDismissTask?.cancel()
            withAnimation(.spring(response: 0.28, dampingFraction: 0.85)) {
                configSettlementBanner = ConfigSettlementBanner(id: "\(bannerOpID)-\(status)", text: headline, detail: detail, tone: tone)
            }
            let delaySeconds: Double = tone == .success ? 4.0 : 6.0
            configBannerDismissTask = Task {
                try? await Task.sleep(for: .seconds(delaySeconds))
                guard !Task.isCancelled else { return }
                await MainActor.run {
                    if configSettlementBanner?.id == "\(bannerOpID)-\(status)" {
                        withAnimation(.easeOut(duration: 0.2)) { configSettlementBanner = nil }
                    }
                }
            }
        }
        .onChange(of: chat.connection == .online) { _, isOnline in
            guard isOnline else { return }
            Task { await AgentCapabilityQueueStore.shared.reconcileAllInBackground(client: client) }
        }
        .environment(\.teamDiscoveryEnabled, teamDiscoveryEnabled)
        .onChange(of: teamDiscoveryEnabled) { _, enabled in
            if !enabled && selectedTab == 4 { selectedTab = 0 }
        }
        .task(id: "\(scenePhase)-\(chat.connectionRevision)") { if scenePhase == .active { await chat.run() } }
        .task(id: scenePhase) { if scenePhase == .active { try? await client.syncTimeZone() } }
        .task(id: scenePhase) { if scenePhase == .active { _ = await client.refreshUsageConsent() } }
        .simultaneousGesture(TapGesture().onEnded {
            if scenePhase == .active { Task { await client.recordUsageInteraction() } }
        })
        .simultaneousGesture(DragGesture(minimumDistance: 10).onEnded { _ in
            if scenePhase == .active { Task { await client.recordUsageInteraction() } }
        })
        .onReceive(NotificationCenter.default.publisher(for: UITextView.textDidChangeNotification)) { _ in
            if scenePhase == .active { Task { await client.recordUsageInteraction() } }
        }
        .onReceive(NotificationCenter.default.publisher(for: UITextField.textDidChangeNotification)) { _ in
            if scenePhase == .active { Task { await client.recordUsageInteraction() } }
        }
        .onChange(of: scenePhase) { _, value in
            guard value != .active else { return }
            // Backgrounding is a draft flush point: the process may not get another turn.
            Task { await chat.flushDrafts() }
            chat.stop()
        }
        .onDisappear {
            agentLinkTask?.cancel()
            agentLinkTask = nil
            sheetPresentationTask?.cancel()
            sheetPresentationTask = nil
            configBannerDismissTask?.cancel()
            configBannerDismissTask = nil
            chat.stop()
        }
        .onOpenURL { url in
            if PairDeepLink.isPairURL(url) || url.path == "/register" { return }
            _ = handleInAppURL(url)
        }
    }

    @ViewBuilder
    private func configSettlementToastView(_ toast: ConfigSettlementBanner, topAligned: Bool) -> some View {
        let iconName: String = switch toast.tone {
        case .success: "checkmark.circle.fill"
        case .warning: "exclamationmark.triangle.fill"
        case .error: "exclamationmark.triangle.fill"
        }
        let iconColor: Color = switch toast.tone {
        case .success: NanoTheme.successText
        case .warning: NanoTheme.warmText
        case .error: NanoTheme.dangerText
        }
        let borderColor: Color = switch toast.tone {
        case .success: NanoTheme.border
        case .warning: NanoTheme.warmText
        case .error: NanoTheme.dangerText
        }
        HStack(spacing: 8) {
            Image(systemName: iconName)
                .font(.callout)
                .foregroundStyle(iconColor)
            VStack(alignment: .leading, spacing: 2) {
                Text(toast.text)
                    .font(.callout.weight(.medium))
                    .foregroundStyle(NanoTheme.ink)
                    .lineLimit(1)
                if let detail = toast.detail, !detail.isEmpty {
                    Text(detail)
                        .font(.caption)
                        .foregroundStyle(toast.tone == .warning ? NanoTheme.warmText : NanoTheme.muted)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Button {
                withAnimation(.easeOut(duration: 0.18)) { configSettlementBanner = nil }
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(NanoTheme.muted)
                    .padding(4)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(L("关闭提示", "Dismiss notice"))
            .accessibilityIdentifier("config-settlement-dismiss")
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .strokeBorder(borderColor.opacity(0.6), lineWidth: 0.75)
        }
        .shadow(color: .black.opacity(0.14), radius: 10, y: 4)
        .padding(.horizontal, 16)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("config-settlement-banner")
        .transition(.move(edge: topAligned ? .top : .bottom).combined(with: .opacity))
        .gesture(DragGesture(minimumDistance: 12).onEnded { value in
            let dismissed = topAligned ? value.translation.height < -16 : value.translation.height > 16
            if dismissed { withAnimation(.easeOut(duration: 0.18)) { configSettlementBanner = nil } }
        })
    }

    private static func desktopPermissionNotice(keys: [String], context: ActiveAgentConfigScreen.DesktopContext?) -> String? {
        guard keys.contains("feature:computer_use"),
              context?.desiredComputerUse == true,
              let perms = context?.permissions else { return nil }
        let state = perms.resolvedState
        guard state != "unsupported" && state != "ready" else { return nil }
        let appName = perms.displayAppName
        let host = (context?.computerName.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? L("运行电脑", "your Mac")
        if state == "needs_permissions" {
            let missing: [String] = [
                perms.screen_recording == false ? L("屏幕录制", "Screen Recording") : nil,
                perms.accessibility == false ? L("辅助功能", "Accessibility") : nil,
            ].compactMap { $0 }
            if !missing.isEmpty {
                return L(
                    "还需在 \(host) 上为「\(appName)」开启系统权限（\(missing.joined(separator: "、"))）",
                    "Enable \(missing.joined(separator: ", ")) for \(appName) on \(host)"
                )
            }
        }
        if state == "start_failed" || state == "not_installed" {
            return L(
                "\(host) 上的桌面控制组件暂未启动，可在能力页点击重试",
                "Desktop control component on \(host) is not running yet. Open Capabilities to retry."
            )
        }
        return nil
    }

    private static func formatConfigChangedSummary(_ keys: [String]) -> String? {
        if let feature = keys.first(where: { $0.hasPrefix("feature:") }) {
            switch feature {
            case "feature:computer_use": return L("电脑操作", "Computer Use")
            case "feature:dreaming": return L("记忆整理", "Dreaming")
            case "feature:intelligent_ui": return L("交互卡片", "Intelligent UI")
            case "feature:task_graph": return L("任务图", "Task Graph")
            case "feature:heartbeat": return L("定时巡检", "Heartbeat")
            case "feature:cron_scheduling": return L("定时任务", "Scheduled jobs")
            case "feature:proactive_planning": return L("主动筹划", "Proactive planning")
            default: return String(feature.dropFirst("feature:".count))
            }
        }
        if let tool = keys.first(where: { $0.hasPrefix("tool:") }) {
            let name = String(tool.dropFirst("tool:".count))
            return L("工具「\(name)」", "Tool \(name)")
        }
        if let skill = keys.first(where: { $0.hasPrefix("skill:") }) {
            let name = String(skill.dropFirst("skill:".count))
            return L("技能「\(name)」", "Skill \(name)")
        }
        return nil
    }

    @ViewBuilder
    private func linkSheetContent(_ sheet: InAppLinkSheet) -> some View {
        switch sheet {
        case .task(let id, let scope, let node):
            NavigationStack {
                TaskGraphView(client: client, graphID: id, scopeID: scope, initialNodeID: node, onReference: { chatID, payload, threadRootID in
                    activeLinkSheet = nil
                    reference(chatID, payload, threadRootID)
                })
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }
            }

        case .agentCreate(let nodeID):
            NavigationStack {
                // AgentCreateView supplies its own Cancel/Close and Create toolbar actions.
                AgentCreateView(client: client, nodeID: nodeID)
            }

        case .agentDetail(let state):
            NavigationStack {
                switch state.phase {
                case .loading:
                    VStack(spacing: 12) {
                        ProgressView()
                        Text(L("正在加载助手…", "Loading assistant…"))
                            .font(.subheadline)
                            .foregroundStyle(NanoTheme.muted)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(NanoTheme.surface)
                    .navigationTitle(L("助手", "Assistant"))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(L("关闭", "Close")) {
                                agentLinkTask?.cancel()
                                agentLinkTask = nil
                                activeLinkSheet = nil
                            }
                        }
                    }

                case .failed(let message):
                    ContentUnavailableView {
                        Label(L("无法打开助手", "Could not open assistant"), systemImage: "exclamationmark.circle")
                    } description: {
                        Text(message)
                    } actions: {
                        Button(L("重试", "Retry")) {
                            openAgentDetail(id: state.agentID, requestedTab: state.requestedTab)
                        }
                        .buttonStyle(.crewdenSecondary)
                    }
                    .background(NanoTheme.surface)
                    .navigationTitle(L("助手", "Assistant"))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button(L("关闭", "Close")) { activeLinkSheet = nil }
                        }
                    }

                case .loaded(let contact, let tab, let canManage):
                    let resolvedAgentID = contact.agent_id ?? contact.user_id
                    switch tab {
                    case .profile:
                        AgentProfileView(client: client, user: user, contact: contact, onOpenChat: { chatID in
                            activeLinkSheet = nil
                            openChat(chatID)
                        })
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }

                    case .work:
                        AgentWorkView(client: client, agentID: resolvedAgentID, canManage: canManage, onOpenChat: { chatID in
                            activeLinkSheet = nil
                            openChat(chatID)
                        }, displayName: contact.display_name)
                        .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }

                    case .events:
                        AgentEventSourcesView(client: client, agentID: resolvedAgentID)
                            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }

                    case .channels:
                        AgentChannelsView(client: client, agentID: resolvedAgentID)
                            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }
                    }
                }
            }

        case .settingsNodes:
            NavigationStack {
                SettingsNodesView(client: client, user: user, accountUpdated: accountUpdated)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }
            }

        case .settingsModels:
            NavigationStack {
                ModelServicesNodesView(client: client, ownerID: user.owner_id)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }
            }

        case .settingsCompany:
            NavigationStack {
                SettingsCompanyView(client: client, user: user, onAccountUpdated: accountUpdated)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { activeLinkSheet = nil } } }
            }

        case .settingsPolicies:
            NavigationStack {
                SettingsPoliciesView(client: client, isAdmin: user.canManageTeam)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("关闭", "Close")) { activeLinkSheet = nil } } }
            }

        case .settingsAccount:
            NavigationStack {
                SettingsAccountView(client: client, onAccountUpdated: accountUpdated)
                    .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("关闭", "Close")) { activeLinkSheet = nil } } }
            }
        }
    }

    private func handleInAppURL(_ url: URL) -> OpenURLAction.Result {
        if url.path == "/register", URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.contains(where: { $0.name == "invite" }) == true {
            joinTeam(url.absoluteString)
            return .handled
        }
        guard let route = InAppIMRoute.parse(url, origin: client.baseURL) else {
            let scheme = url.scheme?.lowercased() ?? ""
            if ServerOrigin.same(client.baseURL, url) {
                return ["http", "https"].contains(scheme) ? .systemAction : .discarded
            }
            return ["http", "https", "mailto", "tel"].contains(scheme) ? .systemAction : .discarded
        }

        switch route {
        case .chatList:
            dismissPresentedSheets()
            chat.messageLocation = nil
            chat.pendingThreadTarget = nil
            chatPath = []
            selectedTab = 0

        case .chat(let convID, _, let threadRootID):
            dismissPresentedSheets()
            let location = route.chatMessageLocation
            if location == nil, let rootID = threadRootID, !rootID.isEmpty {
                let isSameTarget = chat.pendingThreadTarget?.conversationID == convID && chat.pendingThreadTarget?.rootMessageID == rootID
                let existingFallback = isSameTarget ? chat.pendingThreadTarget?.fallbackDraft : nil
                let existingFallbackRef = isSameTarget ? chat.pendingThreadTarget?.fallbackTaskReference : nil
                chat.pendingThreadTarget = .init(
                    conversationID: convID,
                    rootMessageID: rootID,
                    fallbackDraft: existingFallback,
                    fallbackTaskReference: existingFallbackRef
                )
            } else {
                chat.pendingThreadTarget = nil
            }
            chat.messageLocation = location
            openChat(convID)

        case .taskOverview:
            dismissPresentedSheets()
            taskNavigationID = UUID()
            selectedTab = 1

        case .task(let id, let scope, let node):
            presentLinkSheet(.task(id: id, scope: scope, node: node))

        case .agentsList:
            dismissPresentedSheets()
            selectedTab = 2

        case .agentCreate(let nodeID):
            presentLinkSheet(.agentCreate(nodeID: nodeID))

        case .agentDetail(let id, let requestedTab):
            openAgentDetail(id: id, requestedTab: requestedTab)

        case .settingsNodes:
            presentLinkSheet(.settingsNodes)

        case .settingsModels:
            presentLinkSheet(.settingsModels)

        case .settingsCompany:
            presentLinkSheet(.settingsCompany)

        case .settingsPolicies:
            presentLinkSheet(.settingsPolicies)

        case .settingsAccount:
            presentLinkSheet(.settingsAccount)
        }
        return .handled
    }

    private func dismissPresentedSheets() {
        agentLinkTask?.cancel()
        agentLinkTask = nil
        sheetPresentationTask?.cancel()
        sheetPresentationTask = nil
        activeLinkSheet = nil
        NotificationCenter.default.post(name: .nanoDismissPresentedSheets, object: client)
    }

    private func presentLinkSheet(_ sheet: InAppLinkSheet, onPresented: (() -> Void)? = nil) {
        let hadTopSheet = activeLinkSheet != nil
        dismissPresentedSheets()
        // Yield to the next main-actor turn so UIKit finishes tearing down any existing modal
        // (including subview-owned local `.sheet`s) before presenting the replacement sheet.
        sheetPresentationTask = Task { @MainActor in
            await Task.yield()
            if hadTopSheet {
                try? await Task.sleep(for: .milliseconds(50))
            }
            guard !Task.isCancelled else { return }
            activeLinkSheet = sheet
            onPresented?()
        }
    }

    private func openAgentDetail(id agentID: String, requestedTab: AgentDetailTab) {
        let requestID = UUID()
        let initial = InAppLinkSheet.agentDetail(
            AgentLinkSheetState(id: requestID, agentID: agentID, requestedTab: requestedTab, phase: .loading)
        )
        presentLinkSheet(initial) {
            agentLinkTask?.cancel()
            agentLinkTask = Task { @MainActor in
                do {
                    guard let contact = try await client.agentContact(id: agentID) else {
                        guard !Task.isCancelled else { return }
                        guard case .agentDetail(let current) = activeLinkSheet, current.id == requestID else { return }
                        activeLinkSheet = .agentDetail(
                            AgentLinkSheetState(
                                id: requestID,
                                agentID: agentID,
                                requestedTab: requestedTab,
                                phase: .failed(L("未找到该助手或无权访问。", "Assistant not found or inaccessible."))
                            )
                        )
                        return
                    }
                    guard !Task.isCancelled else { return }
                    guard case .agentDetail(let current) = activeLinkSheet, current.id == requestID else { return }
                    let resolvedTab = InAppIMRoute.effectiveAgentTab(requested: requestedTab, contact: contact, user: user)
                    let canManage = InAppIMRoute.canManageAgent(contact, user: user)
                    activeLinkSheet = .agentDetail(
                        AgentLinkSheetState(
                            id: requestID,
                            agentID: agentID,
                            requestedTab: requestedTab,
                            phase: .loaded(contact: contact, tab: resolvedTab, canManage: canManage)
                        )
                    )
                } catch is CancellationError {
                    return
                } catch {
                    guard !Task.isCancelled else { return }
                    guard case .agentDetail(let current) = activeLinkSheet, current.id == requestID else { return }
                    activeLinkSheet = .agentDetail(
                        AgentLinkSheetState(
                            id: requestID,
                            agentID: agentID,
                            requestedTab: requestedTab,
                            phase: .failed(error.localizedDescription)
                        )
                    )
                }
            }
        }
    }

    private func openChat(_ id: String) {
        dismissPresentedSheets()
        selectedTab = 0
        let requestID = chat.messageLocation.flatMap { $0.conversationID == id ? $0.id : nil }
        // Use a fresh route requestID when re-entering the same chat from nested pushed views (e.g. ChatInfoView -> Tasks)
        // so NavigationStack reliably pops back to the conversation timeline.
        if case .conversation(id, _)? = chatPath.last, requestID == nil {
            chatPath = [.conversation(id, requestID: UUID())]
        } else {
            chatPath = [.conversation(id, requestID: requestID)]
        }
    }
    private func reference(_ id: String, _ payload: TaskReferencePayload?, _ threadRootID: String? = nil) {
        chat.prepareTaskReference(conversationID: id, taskReference: payload, threadRootID: threadRootID)
        openChat(id)
    }
}

private struct AgentLinkSheetState: Identifiable {
    enum Phase {
        case loading
        case failed(String)
        case loaded(contact: Contact, tab: AgentDetailTab, canManage: Bool)
    }
    let id: UUID
    let agentID: String
    let requestedTab: AgentDetailTab
    var phase: Phase
}

private enum InAppLinkSheet: Identifiable {
    case task(id: String, scope: String?, node: String?)
    case agentCreate(nodeID: String?)
    case agentDetail(AgentLinkSheetState)
    case settingsNodes
    case settingsModels
    case settingsCompany
    case settingsPolicies
    case settingsAccount

    var id: String {
        switch self {
        case .task(let id, let scope, let node): return "task:\(id):\(scope ?? ""):\(node ?? "")"
        case .agentCreate(let nodeID): return "agentCreate:\(nodeID ?? "")"
        case .agentDetail(let state): return "agentDetail:\(state.id.uuidString)"
        case .settingsNodes: return "settingsNodes"
        case .settingsModels: return "settingsModels"
        case .settingsCompany: return "settingsCompany"
        case .settingsPolicies: return "settingsPolicies"
        case .settingsAccount: return "settingsAccount"
        }
    }
}
