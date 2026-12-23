import Foundation
import os

/// Why the signed-in account stopped being usable.
///
/// It is written *before* the session publishes the change, because the observer's only job
/// is to delete the local partition and it must not have to guess which screen to show.
enum SessionTermination: Equatable, Sendable {
    case signedOut
    case credentials
    case deactivated
}

/// Owns token rotation and prevents an old account's suspended requests from publishing.
actor Session {
    private nonisolated let endpoint: OSAllocatedUnfairLock<(URL, LANBinding?)>
    nonisolated var baseURL: URL { endpoint.withLock { $0.0 } }
    nonisolated var binding: LANBinding? { endpoint.withLock { $0.1 } }
    nonisolated var storageOrigin: URL { binding?.scope ?? baseURL }
    nonisolated var canUpdateLANAddress: Bool {
        endpoint.withLock { $0.1 != nil || ($0.0.scheme == "http" && ServerOrigin.isRFC1918IPv4($0.0.host ?? "")) }
    }
    private let bindingFile: URL?
    private let probe: any HTTPTransport
    private var identityFlight: (id: UUID, task: Task<Void, Error>)?
    private var updateID: UUID?
    nonisolated let sendAttempts: SendAttemptStore
    private var transport: any HTTPTransport
    private var credentials: any CredentialStore
    private var stored: StoredSession?
    private var access: String?
    private var generation = 0
    /// Set before a `nil` publish (or a deactivated publish) so the observer can classify it.
    private(set) var termination: SessionTermination?
    private var refreshFlight: (id: UUID, task: Task<TokenPair, Error>)?
    private var requests: [UUID: Task<(Data, HTTPURLResponse), Error>] = [:]
    private var observers: [UUID: AsyncStream<AuthUser?>.Continuation] = [:]
    private var chatLocations: [String: ChatStorageLocation] = [:]

    init(baseURL: URL, transport: any HTTPTransport = LiveTransport(), credentials: (any CredentialStore)? = nil, sendAttempts: SendAttemptStore = SendAttemptStore(),
         binding: LANBinding? = nil, bindingFile: URL? = nil, probe: any HTTPTransport = LANTransport.shared) {
        endpoint = OSAllocatedUnfairLock(initialState: (binding?.origin ?? baseURL, binding))
        self.bindingFile = bindingFile ?? (credentials == nil ? LANBinding.file : nil)
        self.probe = probe
        self.transport = binding != nil && transport is LiveTransport ? LiveTransport(directLAN: true) : transport
        self.credentials = credentials ?? KeychainCredentials(origin: binding?.scope ?? baseURL)
        self.sendAttempts = sendAttempts
    }

    func updateLANAddress(_ candidate: URL, userID: String) async throws {
        guard LANBinding.parse(candidate.absoluteString) == candidate else { throw URLError(.badURL) }
        if var next = binding {
            guard next.userID == userID else { throw URLError(.badURL) }
            let revision = generation, id = UUID()
            try assertOwner(userID, revision: revision)
            updateID = id
            defer { if updateID == id { updateID = nil } }
            try await next.verify(candidate, transport: probe)
            try Task.checkCancellation()
            try assertOwner(userID, revision: revision)
            guard updateID == id, refreshFlight == nil else { throw CancellationError() }
            if let bindingFile, LANBinding.load(from: bindingFile) != next { throw CancellationError() }
            next.origin = candidate
            if let bindingFile { try next.save(to: bindingFile) }
            invalidateRequests()
            endpoint.withLock { [next] in $0 = (candidate, next) }
            return
        }
        // Pre-upgrade legacy standalone LAN session (`http://<RFC1918>:<port>` with no saved LANBinding):
        // probe the candidate's LAN identity first (zero credentials), cancel any stale old-origin
        // refresh flight before rotating the single-use refresh token, then persist credentials
        // before writing the binding file so a late cancellation or write error never strands the
        // user with a revoked token.
        guard baseURL.scheme == "http", ServerOrigin.isRFC1918IPv4(baseURL.host ?? ""),
              let current = stored, current.user.id == userID else {
            throw URLError(.badURL)
        }
        let revision = generation, id = UUID()
        try assertOwner(userID, revision: revision)
        updateID = id
        defer { if updateID == id { updateID = nil } }
        let candidateID = try await LANBinding.fetchIdentity(from: candidate, transport: probe)
        try Task.checkCancellation()
        try assertOwner(userID, revision: revision)
        guard updateID == id else { throw CancellationError() }
        if let bindingFile, LANBinding.load(from: bindingFile) != nil { throw CancellationError() }
        // Cancel any hung refresh against the unreachable old IP so it cannot race or block recovery.
        refreshFlight?.task.cancel()
        refreshFlight = nil
        let refreshReq = try makeRequest(
            base: candidate,
            path: IMNativeOperation.identityRefresh.template,
            method: IMNativeOperation.identityRefresh.method,
            body: .json(JSONEncoder().encode(IMRefreshCredential(refresh_token: current.refresh_token))),
            operations: IMRefreshCredential.imRequests.intersection([.identityRefresh]),
            timeout: 5
        )
        let pair: TokenPair
        do {
            let (data, _) = try await Self.perform(refreshReq, transport: probe)
            pair = try TokenPair.decode(data, for: .identityRefresh)
        } catch let apiError as APIError where apiError.status == 401 || apiError.status == 403 {
            throw LANIdentityMismatch()
        }
        guard pair.user.id == userID, pair.lan_im_id == candidateID else { throw LANIdentityMismatch() }
        // The server has already rotated `current.refresh_token -> pair.refresh_token`.
        // Persist the rotated session immediately whenever this session is still active so late
        // cancellation or binding-file errors can never leave Keychain holding the revoked token.
        let rotated = StoredSession(refresh_token: pair.refresh_token, user: pair.user)
        if generation == revision, stored?.refresh_token == current.refresh_token {
            try credentials.save(rotated)
            stored = rotated
            access = pair.access_token
        }
        try Task.checkCancellation()
        try assertOwner(userID, revision: revision)
        guard updateID == id, refreshFlight == nil else { throw CancellationError() }
        if let bindingFile, LANBinding.load(from: bindingFile) != nil { throw CancellationError() }
        let next = LANBinding(id: candidateID, userID: userID, origin: candidate, legacyScope: baseURL)
        if let bindingFile { try next.save(to: bindingFile) }
        if transport is LiveTransport { transport = LiveTransport(directLAN: true) }
        invalidateRequests()
        endpoint.withLock { [next] in $0 = (candidate, next) }
    }

    // Only concurrent callers may share a probe. A later request needs fresh evidence.
    func verifyLANIdentity() async throws {
        guard let binding else { return }
        let expected = generation
        let flight: (id: UUID, task: Task<Void, Error>)
        if let identityFlight { flight = identityFlight }
        else {
            let probe = self.probe
            flight = (UUID(), Task { try await binding.verify(binding.origin, transport: probe) })
            identityFlight = flight
        }
        defer { if identityFlight?.id == flight.id { identityFlight = nil } }
        try await flight.task.value
        try Task.checkCancellation()
        guard expected == generation else { throw CancellationError() }
    }

    func updates() -> AsyncStream<AuthUser?> {
        let id = UUID()
        return AsyncStream { continuation in
            observers[id] = continuation
            continuation.onTermination = { _ in Task { await self.removeObserver(id) } }
        }
    }
    private func removeObserver(_ id: UUID) { observers.removeValue(forKey: id) }
    private func publish(_ user: AuthUser?) { for observer in observers.values { observer.yield(user) } }

    func restore() async throws -> AuthUser? {
        if stored == nil { stored = try credentials.load() }
        guard stored != nil else { return nil }
        return try await refresh().user
    }

    /// The stored account, read from the Keychain only: no refresh, no request.
    ///
    /// The launch path needs a partition identity *before* any network round trip; a refresh
    /// here would put the whole local-first start behind the thing it exists to avoid.
    func storedUser() throws -> AuthUser? {
        if stored == nil { stored = try credentials.load() }
        return stored?.user
    }
    func currentUser() -> AuthUser? { stored?.user }
    func revision() -> Int { generation }
    func assertOwner(_ userID: String, revision: Int) throws {
        guard revision == generation, stored?.user.id == userID, stored?.user.accountEnabled == true else { throw CancellationError() }
    }
    /// The controller registers the exact test/production location before starting its opener.
    func useChatStorage(_ partition: ChatPartition, location: ChatStorageLocation) {
        guard partition.origin == storageOrigin else { return }
        chatLocations[partition.userID] = location
    }

    private func attemptStorage(_ userID: String) -> ChatAttemptPersistence {
        let partition = ChatPartition(origin: storageOrigin, userID: userID)
        let location: ChatStorageLocation
        if let configured = chatLocations[userID] { location = configured }
        else if sendAttempts.directory.standardizedFileURL == ChatStorageLocation.legacyAttemptRoot.standardizedFileURL {
            location = .standard(partition: partition)
        } else {
            // Injected legacy fixtures must never spill new handoffs into a real installation.
            location = .directory(sendAttempts.directory
                .appendingPathComponent("Chat", isDirectory: true).appendingPathComponent(partition.digest, isDirectory: true))
        }
        return ChatAttemptPersistence.shared(partition: partition, location: location)
    }

    func reserveSendAttempt(_ conversationID: String, userID: String, revision: Int) throws -> ChatAttemptPersistence.Stamp {
        try assertOwner(userID, revision: revision)
        return try attemptStorage(userID).stamp(for: conversationID)
    }
    func saveSendAttempt(_ attempt: SendAttempt, stamp: ChatAttemptPersistence.Stamp, userID: String, revision: Int) throws {
        try assertOwner(userID, revision: revision)
        try attemptStorage(userID).save(attempt, stamp: stamp)
    }
    func loadSendAttempts(userID: String, revision: Int) throws -> [SendAttempt] {
        try assertOwner(userID, revision: revision)
        let persistence = attemptStorage(userID)
        return try persistence.coordinated {
            let policy = try persistence.policy()
            var attempts: [SendAttempt] = []
            if policy.purgeGeneration == nil {
                attempts = try sendAttempts.load(origin: storageOrigin, userID: userID).filter {
                    policy.conversationCleanups[$0.conversationID] == nil
                }
            }
            let existing = Set(attempts.map(\.storageKey))
            attempts += try persistence.loadHandoffs().map(\.attempt).filter { !existing.contains($0.storageKey) }
            return attempts
        }
    }
    /// Read the card ledger off the main actor, fenced to the authenticated owner.
    func draftWatermarks(userID: String, revision: Int) throws -> [String: String] {
        try assertOwner(userID, revision: revision)
        return try sendAttempts.loadDraftWatermarks(origin: storageOrigin, userID: userID)
    }
    func draftDiscardIntents(userID: String, revision: Int) throws -> [String: String] {
        try assertOwner(userID, revision: revision)
        return try sendAttempts.loadDraftDiscards(origin: storageOrigin, userID: userID)
    }
    func noteDraftSaved(_ conversationID: String, updatedAt: String, userID: String, revision: Int) throws -> [String: String] {
        try assertOwner(userID, revision: revision)
        return try sendAttempts.noteDraftSaved(conversationID, updatedAt: updatedAt, origin: storageOrigin, userID: userID)
    }
    func updateDraftDiscard(_ conversationID: String, through: String, confirmed: Bool = false, userID: String, revision: Int) throws {
        try assertOwner(userID, revision: revision)
        try sendAttempts.updateDraftDiscard(conversationID, through: through, confirmed: confirmed, origin: storageOrigin, userID: userID)
    }
    func draftLedgerConversationIDs(userID: String, revision: Int) throws -> Set<String> {
        try assertOwner(userID, revision: revision)
        let watermarks = try sendAttempts.loadDraftWatermarks(origin: storageOrigin, userID: userID)
        let discards = try sendAttempts.loadDraftDiscards(origin: storageOrigin, userID: userID)
        return Set(watermarks.keys).union(discards.keys)
    }
    func removeDraftLedger(_ conversationID: String, userID: String, revision: Int) throws {
        try assertOwner(userID, revision: revision)
        try sendAttempts.removeDraftLedger(origin: storageOrigin, userID: userID, conversationID: conversationID)
    }
    func removeSendAttempt(_ attempt: SendAttempt, userID: String, revision: Int) throws {
        try assertOwner(userID, revision: revision)
        try attemptStorage(userID).removeHandoff(attempt)
    }
    func removeConversationAttempts(_ conversationID: String, kind: ChatAttemptPersistence.CleanupKind = .discardPending,
                                    userID: String, revision: Int) throws {
        try assertOwner(userID, revision: revision)
        let persistence = attemptStorage(userID)
        try persistence.coordinated {
            let hasHandoff = try persistence.loadHandoffs().contains { $0.attempt.conversationID == conversationID }
            _ = try persistence.recordCleanup(conversationID, kind: kind,
                                               forceNewGeneration: kind == .revokeAccess || hasHandoff)
            try persistence.removeHandoffs(conversationID: conversationID)
        }
    }

    func fetchAuthConfig() async throws -> IMAuthConfig {
        let request = try makeRequest(path: IMNativeOperation.identityConfig.template, method: "GET", body: .none, operations: IMAuthConfig.imReplies)
        let (data, _) = try await Self.perform(request, transport: transport)
        try IMHTTPRoute.validateReply(data, path: IMNativeOperation.identityConfig.template, method: "GET", operations: IMAuthConfig.imReplies)
        return try JSONDecoder().decode(IMAuthConfig.self, from: data)
    }

    func previewInvite(code: String) async throws -> IMInvitePreview {
        let operation = IMNativeOperation.identityInvitePreview
        let request = try makeRequest(path: operation.template, method: "GET", body: .none,
                                      query: IMQuery.identityInvitePreview(code: code).items, operations: IMInvitePreview.imReplies)
        let (data, _) = try await Self.perform(request, transport: transport)
        try IMHTTPRoute.validateReply(data, path: operation.template, method: "GET", operations: IMInvitePreview.imReplies)
        return try JSONDecoder().decode(IMInvitePreview.self, from: data)
    }

    func sendEmailCode(purpose: String, email: String, inviteCode: String? = nil, locale: String = "zh") async throws -> IMEmailCodeReceipt {
        let trimmedInvite = inviteCode?.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = IMSendEmailCodeBody(
            purpose: purpose,
            email: email.trimmingCharacters(in: .whitespacesAndNewlines),
            invite_code: trimmedInvite?.isEmpty == false ? trimmedInvite : nil,
            locale: locale
        )
        let request = try authRequest(.identitySendEmailCode, body: body)
        let (data, _) = try await Self.perform(request, transport: transport)
        try IMHTTPRoute.validateReply(data, path: IMNativeOperation.identitySendEmailCode.template, method: "POST", operations: [.identitySendEmailCode])
        return try JSONDecoder().decode(IMEmailCodeReceipt.self, from: data)
    }

    func confirmPasswordReset(email: String, code: String, newPassword: String) async throws {
        let body = IMConfirmPasswordResetBody(
            email: email.trimmingCharacters(in: .whitespacesAndNewlines),
            code: code.trimmingCharacters(in: .whitespacesAndNewlines),
            new_password: newPassword
        )
        let request = try authRequest(.identityConfirmPasswordReset, body: body)
        let (data, _) = try await Self.perform(request, transport: transport)
        try IMHTTPRoute.validateReply(data, path: IMNativeOperation.identityConfirmPasswordReset.template, method: "POST", operations: IMOKReceipt.imReplies)
        _ = try JSONDecoder().decode(IMOKReceipt.self, from: data)
    }

    func login(username: String, password: String, displayName: String? = nil, locale: String = "zh") async throws -> AuthUser {
        if let displayName {
            return try await register(username: username, password: password, displayName: displayName, locale: locale)
        }
        // Legacy JSON is a read-only migration source; the controller owns durable cleanup.
        invalidateRequests()
        let expected = generation
        stored = nil; access = nil; termination = nil
        try credentials.remove()
        let request = try authRequest(.identityLogin, body: IMLoginBody(username: username, password: password))
        let (data, _) = try await tracked(request, expected: expected)
        let pair = try TokenPair.decode(data, for: .identityLogin)
        try install(pair, expected: expected)
        return pair.user
    }

    func register(
        username: String? = nil,
        email: String? = nil,
        emailCode: String? = nil,
        inviteCode: String? = nil,
        password: String,
        displayName: String? = nil,
        locale: String = "zh"
    ) async throws -> AuthUser {
        invalidateRequests()
        let expected = generation
        stored = nil; access = nil; termination = nil
        try credentials.remove()
        let clean: (String?) -> String? = { value in
            guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
            return trimmed
        }
        let body = IMRegistrationBody(
            username: clean(username),
            password: password,
            display_name: clean(displayName),
            locale: locale,
            email: clean(email),
            email_code: clean(emailCode),
            invite_code: clean(inviteCode)
        )
        let request = try authRequest(.identityRegister, body: body)
        let (data, _) = try await tracked(request, expected: expected)
        let pair = try TokenPair.decode(data, for: .identityRegister)
        try install(pair, expected: expected)
        return pair.user
    }

    func setupTeam(username: String, password: String, displayName: String?, teamName: String, locale: String) async throws -> AuthUser {
        invalidateRequests()
        let expected = generation
        stored = nil; access = nil; termination = nil
        try credentials.remove()
        let name = teamName.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanUsername = username.trimmingCharacters(in: .whitespacesAndNewlines)
        let body = IMSetupBody(username: cleanUsername, password: password, display_name: displayName,
                               locale: locale, team_name: name.isEmpty ? (locale.hasPrefix("zh") ? "\(cleanUsername)的团队" : "\(cleanUsername)'s Crew") : name)
        let request = try authRequest(.identitySetup, body: body)
        let (data, _) = try await tracked(request, expected: expected)
        let pair = try TokenPair.decode(data, for: .identitySetup)
        try install(pair, expected: expected)
        return pair.user
    }

    func exchangeOAuth(code: String) async throws -> IMOAuthExchangeReply {
        invalidateRequests()
        let expected = generation
        stored = nil; access = nil; termination = nil
        try credentials.remove()
        let request = try authRequest(.identityOauthExchange, body: IMOAuthExchangeBody(code: code, client: "ios"))
        let (data, _) = try await tracked(request, expected: expected)
        try IMHTTPRoute.validateReply(data, path: IMNativeOperation.identityOauthExchange.template, method: "POST", operations: IMOAuthExchangeReply.imReplies)
        let reply = try JSONDecoder().decode(IMOAuthExchangeReply.self, from: data)
        try install(reply.tokenPair, expected: expected)
        return reply
    }

    /// Redeems a one-time pairing code against `baseURL` via `HTTPTransport` without mutating
    /// local credentials until the caller confirms origin switching.
    func verifyPairCode(code: String, deviceName: String? = nil) async throws -> TokenPair {
        let trimmedCode = code.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanDevice: String? = {
            guard let trimmed = deviceName?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else { return nil }
            return String(trimmed.prefix(128))
        }()
        try await verifyLANIdentity()
        let request = try authRequest(.identityPairRedeem, body: IMPairRedeemBody(code: trimmedCode, device_name: cleanDevice))
        let (data, _) = try await Self.perform(request, transport: transport)
        return try TokenPair.decode(data, for: .identityPairRedeem)
    }

    /// Adopts an already-verified `TokenPair` into this `Session` and persists it to `credentials`.
    func adopt(_ pair: TokenPair) throws -> AuthUser {
        if let binding, binding.id != pair.lan_im_id { throw LANIdentityMismatch() }
        invalidateRequests()
        let expected = generation
        stored = nil; access = nil; termination = nil
        try credentials.remove()
        try install(pair, expected: expected)
        return pair.user
    }

    /// Rotates credentials in place after password change so this device stays signed in without purging local chat storage.
    func changePassword(currentPassword: String?, newPassword: String) async throws -> AuthUser {
        let expected = generation
        if stored == nil { stored = try credentials.load() }
        guard stored != nil else { throw APIError(status: 401, detail: L("请重新登录。", "Please sign in again.")) }
        if access == nil { _ = try await refresh() }
        guard generation == expected else { throw CancellationError() }
        let trimmedCurrent = currentPassword.flatMap { $0.isEmpty ? nil : $0 }
        let body = IMChangePasswordBody(current_password: trimmedCurrent, new_password: newPassword)
        let encoded = try JSONEncoder().encode(body)
        var baseRequest = try makeRequest(
            path: IMNativeOperation.identityChangePassword.template,
            method: "POST",
            body: .json(encoded),
            operations: [.identityChangePassword]
        )
        baseRequest.setValue("Bearer \(access ?? "")", forHTTPHeaderField: "Authorization")
        let firstRequest = baseRequest
        let transport = self.transport

        // Register in refreshFlight so any concurrent 401 awaits this rotated pair rather than refreshing the revoked token.
        let flightID = UUID()
        let task = Task<TokenPair, Error> {
            try await verifyLANIdentity()
            let (data, _) = try await Self.perform(firstRequest, transport: transport)
            return try TokenPair.decode(data, for: .identityChangePassword)
        }
        refreshFlight = (flightID, task)
        defer { if refreshFlight?.id == flightID { refreshFlight = nil } }

        do {
            let pair = try await task.value
            try install(pair, expected: expected)
            return pair.user
        } catch let error as APIError where error.status == 401 {
            if refreshFlight?.id == flightID { refreshFlight = nil }
            _ = try await refresh()
            guard generation == expected else { throw CancellationError() }
            baseRequest.setValue("Bearer \(access ?? "")", forHTTPHeaderField: "Authorization")
            let retryRequest = baseRequest
            let retryID = UUID()
            let retryTask = Task<TokenPair, Error> {
                try await verifyLANIdentity()
                let (data, _) = try await Self.perform(retryRequest, transport: transport)
                return try TokenPair.decode(data, for: .identityChangePassword)
            }
            refreshFlight = (retryID, retryTask)
            defer { if refreshFlight?.id == retryID { refreshFlight = nil } }
            let pair = try await retryTask.value
            try install(pair, expected: expected)
            return pair.user
        }
    }

    /// Clears the local session immediately, then revokes the latest rotated credential.
    @discardableResult
    func signOut() async -> Bool {
        let old = stored?.refresh_token
        let previousBinding = binding
        if let userID = stored?.user.id {
            try? sendAttempts.removeDraftLedger(origin: storageOrigin, userID: userID)
        }
        let flight = refreshFlight?.task
        invalidateRequests()
        stored = nil; access = nil; refreshFlight = nil
        let removed = (try? credentials.remove()) != nil
        if let bindingFile, binding != nil {
            UserDefaults.standard.set(baseURL.absoluteString, forKey: "nano.server")
            try? FileManager.default.removeItem(at: bindingFile)
        }
        if previousBinding != nil {
            endpoint.withLock { $0.1 = nil }
            if credentials is KeychainCredentials { credentials = KeychainCredentials(origin: baseURL) }
        }
        termination = .signedOut
        publish(nil)
        let rotated = try? await flight?.value
        guard let refresh = rotated?.refresh_token ?? old else { return removed }
        do {
            let request = try authRequest(.identityLogout, body: IMRefreshCredential(refresh_token: refresh))
            if let previousBinding { try await previousBinding.verify(previousBinding.origin, transport: probe) }
            let (data, _) = try await Self.perform(request, transport: transport)
            try IMHTTPRoute.validateReply(data, path: IMNativeOperation.identityLogout.template, method: "POST", operations: IMLogoutReceipt.imReplies)
            return try JSONDecoder().decode(IMLogoutReceipt.self, from: data).ok && removed
        } catch { return false }
    }

    func updateUser() async throws -> AuthUser {
        let expected = generation
        let (data, _) = try await request(path: "/im/v1/auth/me", operations: AuthUser.imReplies.intersection([.identityMe]))
        let user = try JSONDecoder().decode(AuthUser.self, from: data)
        guard expected == generation, let previous = stored, user.id == previous.user.id else { throw CancellationError() }
        let next = StoredSession(refresh_token: previous.refresh_token, user: user)
        if !user.accountEnabled {
            invalidateRequests(); termination = .deactivated
            try? sendAttempts.removeDraftLedger(origin: storageOrigin, userID: user.id)
        } else { termination = nil }
        try credentials.save(next); stored = next; publish(user)
        return user
    }

    func request(path: String, method: String = "GET", body: IMHTTPPayload = .none,
                 query: [URLQueryItem] = [], idempotencyKey: String? = nil, operations: Set<IMNativeOperation>? = nil,
                 timeout: TimeInterval? = nil) async throws -> (Data, HTTPURLResponse) {
        if let timeout, timeout > 0 {
            return try await withRequestTimeout(timeout) {
                try await self.performAuthenticatedRequest(
                    path: path, method: method, body: body, query: query,
                    idempotencyKey: idempotencyKey, operations: operations, timeout: timeout
                )
            }
        }
        return try await performAuthenticatedRequest(
            path: path, method: method, body: body, query: query,
            idempotencyKey: idempotencyKey, operations: operations, timeout: timeout
        )
    }

    /// Optional telemetry cannot refresh credentials, sign a user out, or wait for login.
    func usageRequest(operation: IMNativeOperation, body: IMHTTPPayload = .none, expectedUserID: String? = nil) async throws -> (Data, HTTPURLResponse) {
        guard operation == .usageConsent || operation == .usageActivity || operation == .usageSetConsent, let access, stored?.user.accountEnabled == true, expectedUserID == nil || stored?.user.id == expectedUserID else { throw CancellationError() }
        let expected = generation
        var request = try makeRequest(path: operation.template, method: operation.method, body: body,
                                      operations: [operation], timeout: 3)
        request.setValue("Bearer \(access)", forHTTPHeaderField: "Authorization")
        if operation != .usageActivity { request.setValue("application/json; usage=2", forHTTPHeaderField: "Accept") }
        let frozenRequest = request
        return try await withRequestTimeout(3) { try await self.tracked(frozenRequest, expected: expected) }
    }

    private func performAuthenticatedRequest(path: String, method: String, body: IMHTTPPayload,
                                             query: [URLQueryItem], idempotencyKey: String?,
                                             operations: Set<IMNativeOperation>?, timeout: TimeInterval?) async throws -> (Data, HTTPURLResponse) {
        let expected = generation
        if stored == nil { stored = try credentials.load() }
        guard stored != nil else { throw APIError(status: 401, detail: L("请重新登录。", "Please sign in again.")) }
        var request = try makeRequest(path: path, method: method, body: body, query: query, operations: operations, timeout: timeout)
        if access == nil { _ = try await refresh() }
        guard generation == expected else { throw CancellationError() }
        if let idempotencyKey { request.setValue(idempotencyKey, forHTTPHeaderField: "Idempotency-Key") }
        request.setValue("Bearer \(access ?? "")", forHTTPHeaderField: "Authorization")
        do { return try await tracked(request, expected: expected) }
        catch let error as APIError where error.status == 401 {
            _ = try await refresh()
            guard generation == expected else { throw CancellationError() }
            request.setValue("Bearer \(access ?? "")", forHTTPHeaderField: "Authorization")
            return try await tracked(request, expected: expected)
        }
    }

    /// Bounds an authenticated request—including any single-flight token refresh wait—to `timeout` seconds.
    private func withRequestTimeout<T: Sendable>(_ timeout: TimeInterval, operation: @escaping @Sendable () async throws -> T) async throws -> T {
        try await withThrowingTaskGroup(of: T.self) { group in
            group.addTask { try await operation() }
            group.addTask {
                try await Task.sleep(nanoseconds: UInt64(max(1, timeout * 1_000_000_000)))
                throw URLError(.timedOut)
            }
            defer { group.cancelAll() }
            guard let first = try await group.next() else { throw CancellationError() }
            return first
        }
    }

    private struct CancellableWaitState<T: Sendable> {
        var continuation: CheckedContinuation<T, Error>?
        var cancelled = false
    }

    /// Awaits an unstructured shared task while respecting the caller's structured cancellation
    /// without cancelling the underlying single-flight task for other callers.
    private static func awaitCancellable<T: Sendable>(_ task: Task<T, Error>) async throws -> T {
        try Task.checkCancellation()
        let state = OSAllocatedUnfairLock(initialState: CancellableWaitState<T>())
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                let shouldCancel = state.withLock { s -> Bool in
                    if s.cancelled || Task.isCancelled {
                        s.cancelled = true
                        return true
                    }
                    s.continuation = continuation
                    return false
                }
                if shouldCancel {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                Task {
                    let result: Result<T, Error>
                    do { result = .success(try await task.value) }
                    catch { result = .failure(error) }
                    let cont = state.withLock { s -> CheckedContinuation<T, Error>? in
                        let c = s.continuation
                        s.continuation = nil
                        return c
                    }
                    cont?.resume(with: result)
                }
            }
        } onCancel: {
            let cont = state.withLock { s -> CheckedContinuation<T, Error>? in
                s.cancelled = true
                let c = s.continuation
                s.continuation = nil
                return c
            }
            cont?.resume(throwing: CancellationError())
        }
    }

    private func clearRefreshFlight(id: UUID) {
        if refreshFlight?.id == id {
            refreshFlight = nil
        }
    }

    private func refresh() async throws -> TokenPair {
        let expected = generation
        guard let stored else { throw APIError(status: 401, detail: L("请重新登录。", "Please sign in again.")) }
        let flight: (id: UUID, task: Task<TokenPair, Error>)
        if let existing = refreshFlight { flight = existing }
        else {
            let request = try authRequest(.identityRefresh, body: IMRefreshCredential(refresh_token: stored.refresh_token))
            let transport = self.transport
            let flightID = UUID()
            let task = Task {
                try await verifyLANIdentity()
                let (data, _) = try await Self.perform(request, transport: transport)
                return try TokenPair.decode(data, for: .identityRefresh)
            }
            flight = (flightID, task)
            refreshFlight = flight
            Task { [weak self] in
                _ = try? await task.value
                await self?.clearRefreshFlight(id: flightID)
            }
        }
        do {
            let pair = try await Self.awaitCancellable(flight.task)
            try Task.checkCancellation()
            try install(pair, expected: expected)
            return pair
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            if generation != expected { throw CancellationError() }
            if (error as? APIError)?.status == 401 {
                try? sendAttempts.removeDraftLedger(origin: storageOrigin, userID: stored.user.id)
                invalidateRequests(); self.stored = nil; access = nil
                try? credentials.remove()
                // Termination is written before the publish: the observer clears the partition
                // on this signal, and a `nil` without a reason could only be guessed at.
                termination = .credentials
                publish(nil)
            }
            throw error
        }
    }

    private func install(_ pair: TokenPair, expected: Int) throws {
        guard generation == expected else { throw CancellationError() }
        if let stored, stored.user.id != pair.user.id { throw CancellationError() }
        if stored == nil {
            if let existing = binding, existing.id != pair.lan_im_id { throw LANIdentityMismatch() }
            if let id = pair.lan_im_id, baseURL.scheme == "http", ServerOrigin.isRFC1918IPv4(baseURL.host ?? "") {
                guard LANBinding.isValidID(id) else { throw LANIdentityMismatch() }
                let next = LANBinding(id: id, userID: pair.user.id, origin: baseURL)
                if transport is LiveTransport { transport = LiveTransport(directLAN: true) }
                if credentials is KeychainCredentials { credentials = KeychainCredentials(origin: next.scope) }
                if let bindingFile { try next.save(to: bindingFile) }
                endpoint.withLock { $0.1 = next }
            }
        } else if let existing = binding {
            if let id = pair.lan_im_id, existing.id != id { throw LANIdentityMismatch() }
        } else if let id = pair.lan_im_id, baseURL.scheme == "http", ServerOrigin.isRFC1918IPv4(baseURL.host ?? ""),
                  LANBinding.isValidID(id) {
            // Opportunistically backfill a legacy `http://<RFC1918>:<port>` session while preserving
            // its existing storageOrigin (`legacyScope: baseURL`) so Keychain and local chats stay intact.
            let next = LANBinding(id: id, userID: pair.user.id, origin: baseURL, legacyScope: baseURL)
            if transport is LiveTransport { transport = LiveTransport(directLAN: true) }
            if let bindingFile { try next.save(to: bindingFile) }
            endpoint.withLock { $0.1 = next }
        }
        // An unavailable account keeps its `user` (no extra nil publish): the observer reads
        // the reason from here and shows the access screen instead of a login form.
        termination = pair.user.accountEnabled ? nil : .deactivated
        if !pair.user.accountEnabled { try? sendAttempts.removeDraftLedger(origin: storageOrigin, userID: pair.user.id) }
        let next = StoredSession(refresh_token: pair.refresh_token, user: pair.user)
        try credentials.save(next)
        stored = next; access = pair.access_token; publish(pair.user)
    }
    private func invalidateRequests() {
        generation += 1
        updateID = nil
        identityFlight?.task.cancel()
        identityFlight = nil
        requests.values.forEach { $0.cancel() }; requests.removeAll()
        ProtectedMediaCleanup.notifyRevoked(conversationID: nil)
    }
    private func tracked(_ request: URLRequest, expected: Int) async throws -> (Data, HTTPURLResponse) {
        try await verifyLANIdentity()
        guard expected == generation else { throw CancellationError() }
        let id = UUID(), transport = self.transport
        let task = Task { try await Self.perform(request, transport: transport) }
        requests[id] = task
        defer { requests.removeValue(forKey: id) }
        let result = try await withTaskCancellationHandler { try await task.value } onCancel: { task.cancel() }
        guard expected == generation else { throw CancellationError() }
        return result
    }
    private func authRequest<B: IMHTTPBody>(_ operation: IMNativeOperation, body: B) throws -> URLRequest {
        try makeRequest(path: operation.template, method: operation.method, body: .json(JSONEncoder().encode(body)),
                        operations: B.imRequests.intersection([operation]))
    }

    private func makeRequest(path: String, method: String, body: IMHTTPPayload, query: [URLQueryItem] = [], operations: Set<IMNativeOperation>? = nil, timeout: TimeInterval? = nil) throws -> URLRequest {
        try makeRequest(base: baseURL, path: path, method: method, body: body, query: query, operations: operations, timeout: timeout)
    }

    private func makeRequest(base: URL, path: String, method: String, body: IMHTTPPayload, query: [URLQueryItem] = [], operations: Set<IMNativeOperation>? = nil, timeout: TimeInterval? = nil) throws -> URLRequest {
        guard path.hasPrefix("/im/"), !path.hasPrefix("//"),
              var components = URLComponents(url: base, resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        // Feature paths are composed from server IDs; preserve explicit query strings for resource URLs.
        guard let relative = URLComponents(string: path), relative.scheme == nil, relative.host == nil else { throw URLError(.badURL) }
        components.percentEncodedPath = relative.percentEncodedPath
        components.queryItems = (relative.queryItems ?? []) + query
        if components.queryItems?.isEmpty == true { components.queryItems = nil }
        guard let url = components.url else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        if let timeout, timeout > 0 { request.timeoutInterval = timeout }
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        try IMHTTPRoute.encode(body, into: &request, operations: operations)
        return request
    }
    private static func perform(_ request: URLRequest, transport: any HTTPTransport) async throws -> (Data, HTTPURLResponse) {
        let (data, response) = try await transport.data(for: request)
        guard (200..<300).contains(response.statusCode) else {
            guard IMNativeValidator.shared.acceptsError(data, path: request.url?.path ?? "") else {
                throw APIError(status: response.statusCode, detail: HTTPURLResponse.localizedString(forStatusCode: response.statusCode),
                               retryAfter: Double(response.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 0)
            }
            let payload = try? JSONDecoder().decode(JSONValue.self, from: data)
            let detail = payload?["detail"].stringValue ?? payload?["detail"]["message"].stringValue
                ?? payload?["error"]["message"].stringValue ?? HTTPURLResponse.localizedString(forStatusCode: response.statusCode)
            let credEnvelope = try? JSONDecoder().decode(CredentialErrorEnvelope.self, from: data)
            let detailObj = payload?["detail"]
            let changedKeys: [String] = detailObj?["changed_keys"].arrayValue?.compactMap(\.stringValue) ?? []
            throw APIError(status: response.statusCode, detail: detail,
                           retryAfter: Double(response.value(forHTTPHeaderField: "Retry-After") ?? "") ?? 0,
                           code: payload?["code"].stringValue ?? detailObj?["code"].stringValue,
                           blocks: (try? JSONDecoder().decode(CapabilityErrorEnvelope.self, from: data))?.detail.blocks ?? [],
                           credentialRequest: credEnvelope?.detail?.credential_request ?? credEnvelope?.credential_request,
                           operationId: detailObj?["operation_id"].stringValue,
                           changedKeys: changedKeys,
                           reason: detailObj?["reason"].stringValue,
                           startedAt: detailObj?["started_at"].stringValue)
        }
        return (data, response)
    }
}

private struct CapabilityErrorEnvelope: Decodable { struct Detail: Decodable { var blocks: [CapabilityBlock]? }; var detail: Detail }
private struct CredentialErrorEnvelope: Decodable {
    struct Detail: Decodable { var credential_request: ChatCredentialRequest? }
    var detail: Detail?
    var credential_request: ChatCredentialRequest?
}

extension LANBinding {
    static func fetchIdentity(from candidate: URL, transport: any HTTPTransport) async throws -> String {
        let operation = IMNativeOperation.identityLanIdentity
        var request = URLRequest(url: candidate.appending(path: operation.template),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.httpShouldHandleCookies = false
        let (data, response) = try await transport.data(for: request)
        guard response.statusCode == 200, response.url == request.url,
              let body = try? JSONDecoder().decode([String: String].self, from: data),
              body.count == 1, let actual = body["lan_im_id"],
              LANBinding.isValidID(actual) else { throw URLError(.badServerResponse) }
        try IMHTTPRoute.validateReply(data, path: operation.template, method: operation.method, operations: [operation])
        return actual
    }

    func verify(_ candidate: URL, transport: any HTTPTransport) async throws {
        let operation = IMNativeOperation.identityLanIdentity
        var request = URLRequest(url: candidate.appending(path: operation.template),
                                 cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
        request.httpShouldHandleCookies = false
        let (data, response) = try await transport.data(for: request)
        guard response.statusCode == 200, response.url == request.url,
              let body = try? JSONDecoder().decode([String: String].self, from: data),
              body.count == 1, let actual = body["lan_im_id"] else { throw URLError(.badServerResponse) }
        guard actual == id else { throw LANIdentityMismatch() }
        try IMHTTPRoute.validateReply(data, path: operation.template, method: operation.method, operations: [operation])
    }
}
