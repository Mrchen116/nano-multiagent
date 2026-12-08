import SwiftUI

struct AccountSecuritySection: View {
    let client: IMClient
    let locale: String
    let onAccountUpdated: @MainActor () -> Void

    @State private var security: IMAccountSecurity?
    @State private var loading = false
    @State private var busyProvider: String?
    @State private var error: String?
    @State private var success: String?
    @State private var showPasswordSheet = false
    @State private var showEmailSheet = false
    @State private var confirmUnlinkProvider: String?

    private var allProviders: [String] {
        guard let security else { return [] }
        var seen = Set<String>()
        var result: [String] = []
        for p in security.available_oauth_providers + security.oauth_providers.map(\.provider) {
            if seen.insert(p).inserted { result.append(p) }
        }
        return result
    }

    var body: some View {
        let lockoutFooter = (security != nil && !(security?.has_password ?? true) && (security?.oauth_providers.count ?? 0) <= 1)
            ? L("为防止账号锁死，解绑最后一个第三方登录方式前请先设置密码。", "To prevent lockout, set a password before unlinking your last third-party sign-in method.")
            : nil

        CrewdenSection(L("登录与安全", "Sign-in & security"), footer: lockoutFooter) {
            if error != nil || success != nil {
                CrewdenFeedbackBanner(error: error, notice: success)
                    .padding(12)
                CrewdenDivider()
            }
            if let security {
                CrewdenRow(
                    L("登录密码", "Password"),
                    subtitle: security.has_password
                        ? L("已设置密码，修改后其他设备将重新登录", "Password is set; changing it signs out other devices")
                        : L("尚未设置密码，设置后可用用户名或邮箱登录", "No password set yet; add one for password sign-in"),
                    symbol: "key.fill",
                    tone: .brand
                ) {
                    Button(security.has_password ? L("修改", "Change") : L("设置", "Set")) {
                        error = nil; success = nil
                        showPasswordSheet = true
                    }
                    .buttonStyle(.crewdenChipAccent)
                }

                CrewdenDivider()

                CrewdenRow(
                    L("验证邮箱", "Verified email"),
                    subtitle: {
                        if let email = security.email, !email.isEmpty {
                            return email + (security.email_verified ? L(" · 已验证", " · Verified") : L(" · 未验证", " · Unverified"))
                        }
                        return L("未绑定邮箱", "No email linked")
                    }(),
                    symbol: "envelope.fill",
                    tone: .neutral
                ) {
                    if security.email_enabled {
                        Button(security.email == nil ? L("绑定", "Bind") : L("更换", "Change")) {
                            error = nil; success = nil
                            showEmailSheet = true
                        }
                        .buttonStyle(.crewdenChipAccent)
                    }
                }

                ForEach(allProviders, id: \.self) { provider in
                    CrewdenDivider()
                    let linked = security.oauth_providers.first { $0.provider == provider }
                    let label = provider == "google" ? "Google" : (provider == "github" ? "GitHub" : provider)
                    let isLastMethod = linked != nil && !security.has_password && security.oauth_providers.count <= 1
                    CrewdenRow(
                        label,
                        subtitle: linked.map { $0.provider_email ?? L("已绑定", "Linked") } ?? L("未绑定", "Not linked"),
                        symbol: "link",
                        tone: linked != nil ? .success : .neutral
                    ) {
                        if linked != nil {
                            Button(busyProvider == provider ? L("处理中…", "Working…") : L("解绑", "Unlink"), role: .destructive) {
                                confirmUnlinkProvider = provider
                            }
                            .buttonStyle(.crewdenChipDestructive)
                            .disabled(busyProvider != nil || isLastMethod)
                        } else if security.available_oauth_providers.contains(provider) {
                            Button(busyProvider == provider ? L("连接中…", "Linking…") : L("绑定", "Link")) {
                                Task { await link(provider: provider) }
                            }
                            .buttonStyle(.crewdenChipAccent)
                            .disabled(busyProvider != nil)
                        }
                    }
                }
            } else if loading {
                HStack(spacing: 10) {
                    ProgressView().controlSize(.small).tint(NanoTheme.accent)
                    Text(L("加载安全设置…", "Loading security settings…"))
                        .font(.subheadline)
                        .foregroundStyle(NanoTheme.muted)
                }
                .padding(14)
            } else {
                Button(L("加载安全设置", "Load security settings")) {
                    Task { await load() }
                }
                .buttonStyle(.crewdenSecondaryFull)
                .padding(14)
            }
        }
        .task { await load() }
        .sheet(isPresented: $showPasswordSheet) {
            ChangePasswordSheet(
                client: client,
                hasPassword: security?.has_password ?? true,
                onSaved: {
                    showPasswordSheet = false
                    success = L("密码已更新，当前设备保持登录，其他设备已退出。", "Password updated. This device stays signed in; other devices were signed out.")
                    Task {
                        await load()
                        onAccountUpdated()
                    }
                }
            )
        }
        .confirmationDialog(
            L("解绑第三方登录方式？", "Unlink third-party sign-in?"),
            isPresented: Binding(get: { confirmUnlinkProvider != nil }, set: { if !$0 { confirmUnlinkProvider = nil } }),
            titleVisibility: .visible,
            presenting: confirmUnlinkProvider
        ) { provider in
            Button(L("确认解绑", "Confirm unlink"), role: .destructive) {
                confirmUnlinkProvider = nil
                Task { await unlink(provider: provider) }
            }
        } message: { provider in
            let label = provider == "google" ? "Google" : (provider == "github" ? "GitHub" : provider)
            Text(L("解绑后将无法再使用 \(label) 登录该账号。", "You will no longer be able to sign in to this account with \(label)."))
        }
        .sheet(isPresented: $showEmailSheet) {
            BindEmailSheet(
                client: client,
                locale: locale,
                currentEmail: security?.email,
                onBound: { updated in
                    showEmailSheet = false
                    security = updated
                    success = L("邮箱已验证并绑定。", "Email verified and updated.")
                    onAccountUpdated()
                }
            )
        }
    }

    @MainActor private func load() async {
        loading = true
        defer { loading = false }
        do {
            security = try await client.accountSecurity()
        } catch is CancellationError {
        } catch {
            self.error = settingsError(error)
        }
    }

    @MainActor private func link(provider: String) async {
        guard busyProvider == nil else { return }
        busyProvider = provider; error = nil; success = nil
        defer { busyProvider = nil }
        do {
            let authorizeURL = try await client.startOAuthLink(provider: provider)
            let callbackURL = try await OAuthWebSession().run(url: authorizeURL)
            switch try OAuthCallbackParser.parse(callbackURL) {
            case .linked:
                security = try await client.accountSecurity()
                success = L("已绑定第三方账号。", "Third-party account linked.")
                onAccountUpdated()
            case .failed(let code, _):
                self.error = APIError(status: 400, detail: code, code: code).localizedDescription
            case .loginCode:
                self.error = OAuthSessionError.invalidCallback.localizedDescription
            }
        } catch OAuthSessionError.cancelled {
        } catch {
            self.error = settingsError(error)
        }
    }

    @MainActor private func unlink(provider: String) async {
        guard busyProvider == nil else { return }
        busyProvider = provider; error = nil; success = nil
        defer { busyProvider = nil }
        do {
            security = try await client.unlinkOAuth(provider: provider)
            success = L("已解绑第三方账号。", "Third-party account unlinked.")
            onAccountUpdated()
        } catch {
            self.error = settingsError(error)
        }
    }
}

private struct ChangePasswordSheet: View {
    let client: IMClient
    let hasPassword: Bool
    let onSaved: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var currentPassword = ""
    @State private var newPassword = ""
    @State private var confirmPassword = ""
    @State private var busy = false
    @State private var error: String?

    private var canSubmit: Bool {
        if busy { return false }
        if hasPassword && currentPassword.isEmpty { return false }
        return newPassword.unicodeScalars.count >= 8 && newPassword == confirmPassword
    }

    var body: some View {
        NavigationStack {
            CrewdenFormPage {
                CrewdenFeedbackBanner(error: error)
                CrewdenSection(
                    footer: (!confirmPassword.isEmpty && newPassword != confirmPassword)
                        ? L("两次输入的新密码不一致。", "New passwords do not match.")
                        : L("保存后当前设备将自动刷新凭据并保持登录，其他设备需要重新登录。", "This device stays signed in with fresh credentials while other devices are signed out.")
                ) {
                    if hasPassword {
                        CrewdenFieldRow(label: L("当前密码", "Current password"), prompt: L("输入当前密码", "Enter current password"), text: $currentPassword, secure: true)
                        CrewdenDivider()
                    }
                    CrewdenFieldRow(label: L("新密码（至少 8 位）", "New password (8+ characters)"), prompt: L("输入新密码", "Enter new password"), text: $newPassword, secure: true)
                    CrewdenDivider()
                    CrewdenFieldRow(label: L("确认新密码", "Confirm new password"), prompt: L("再次输入新密码", "Re-enter new password"), text: $confirmPassword, secure: true)
                }

                Button(busy ? L("保存中…", "Saving…") : L("保存密码", "Save password")) {
                    Task { await submit() }
                }
                .buttonStyle(.crewdenPrimaryFull)
                .disabled(!canSubmit)
            }
            .navigationTitle(hasPassword ? L("修改密码", "Change password") : L("设置密码", "Set password"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("取消", "Cancel")) { dismiss() }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? L("保存中…", "Saving…") : L("保存", "Save")) {
                        Task { await submit() }
                    }
                    .disabled(!canSubmit)
                }
            }
        }
        .interactiveDismissDisabled(busy)
        .presentationDetents([.large])
    }

    @MainActor private func submit() async {
        busy = true; error = nil
        defer { busy = false }
        do {
            _ = try await client.changePassword(
                currentPassword: hasPassword ? currentPassword : nil,
                newPassword: newPassword
            )
            onSaved()
        } catch {
            self.error = settingsError(error)
        }
    }
}

private struct BindEmailSheet: View {
    let client: IMClient
    let locale: String
    let currentEmail: String?
    let onBound: (IMAccountSecurity) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var email = ""
    @State private var code = ""
    @State private var codeSent = false
    @State private var busy = false
    @State private var cooldownUntil: Date?
    @State private var now = Date()
    @State private var error: String?

    private var cooldownRemaining: Int {
        guard let until = cooldownUntil else { return 0 }
        return max(0, Int(ceil(until.timeIntervalSince(now))))
    }

    var body: some View {
        NavigationStack {
            CrewdenFormPage {
                CrewdenFeedbackBanner(error: error)
                CrewdenSection(L("邮箱地址", "Email address")) {
                    CrewdenFieldRow(
                        label: L("新邮箱地址", "New email address"),
                        prompt: L("输入新邮箱地址", "Enter email address"),
                        text: $email,
                        autocapitalization: .never,
                        autocorrectionDisabled: true,
                        keyboardType: .emailAddress
                    )
                    CrewdenDivider()
                    Button(cooldownRemaining > 0
                           ? L("重新发送（\(cooldownRemaining)s）", "Resend (\(cooldownRemaining)s)")
                           : L("发送 6 位验证码", "Send 6-digit code")) {
                        Task { await sendCode() }
                    }
                    .buttonStyle(.crewdenSecondaryFull)
                    .disabled(busy || cooldownRemaining > 0 || email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                    .padding(14)
                }
                if codeSent {
                    CrewdenSection(L("验证绑定", "Verify email")) {
                        CrewdenFieldRow(
                            label: L("6 位验证码", "6-digit code"),
                            prompt: L("输入 6 位验证码", "6-digit code"),
                            text: $code,
                            monospaced: true,
                            autocapitalization: .never,
                            autocorrectionDisabled: true,
                            keyboardType: .numberPad
                        )
                        CrewdenDivider()
                        Button(busy ? L("验证中…", "Verifying…") : L("确认绑定", "Confirm email")) {
                            Task { await confirm() }
                        }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(busy || code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .padding(14)
                    }
                }
            }
            .navigationTitle(currentEmail == nil ? L("绑定邮箱", "Bind email") : L("更换邮箱", "Change email"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("取消", "Cancel")) { dismiss() }.disabled(busy)
                }
            }
            .task(id: cooldownUntil) {
                while let until = cooldownUntil, now < until {
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                    now = Date()
                }
            }
        }
        .interactiveDismissDisabled(busy)
        .presentationDetents([.large])
    }

    @MainActor private func sendCode() async {
        busy = true; error = nil
        defer { busy = false }
        do {
            let receipt = try await client.sendBindEmailCode(email: email, locale: locale)
            now = Date()
            cooldownUntil = now.addingTimeInterval(TimeInterval(receipt.cooldown_seconds))
            codeSent = true
        } catch {
            self.error = settingsError(error)
        }
    }

    @MainActor private func confirm() async {
        busy = true; error = nil
        defer { busy = false }
        do {
            let updated = try await client.confirmBindEmail(email: email, code: code)
            onBound(updated)
        } catch {
            self.error = settingsError(error)
        }
    }
}
