import SwiftUI

struct AuthView: View {
    @Bindable var model: AppModel
    @State private var server = ""
    @State private var username = ""
    @State private var email = ""
    @State private var emailCode = ""
    @State private var inviteCode = ""
    @State private var invitePreview: IMInvitePreview?
    @State private var checkedInviteCode: String?
    @State private var checkingInvite = false
    @State private var inviteError: String?
    @State private var password = ""
    @State private var displayName = ""
    @State private var teamName = ""
    @State private var register = false
    @State private var connectionSettings = false
    @State private var editingServer = ""
    @State private var forgotPasswordPresented = false
    @State private var codeSending = false
    @State private var codeCooldown: RegistrationCodeCooldown?
    @State private var infoMessage: String?
    @State private var pairExpanded = false
    @State private var pairCode = ""
    @State private var now = Date()
    @AppStorage("nano.locale") private var locale = "zh"
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private enum Field { case username, email, code, invite, password, name, teamName, pairServer, pairCode }
    @FocusState private var field: Field?

    private var config: IMAuthConfig {
        model.authConfig ?? IMAuthConfig(
            registration_mode: "invite",
            email_enabled: false,
            email_verification_required: false,
            password_reset_mode: "admin",
            oauth_providers: []
        )
    }

    private var coolingDown: Bool { (model.retryUntil ?? .distantPast) > now }
    private var codeCooldownRemaining: Int {
        codeCooldown?.remaining(server: server, email: email, now: now) ?? 0
    }
    private var settingUp: Bool { config.setup_required == true }
    private var registrationAllowed: Bool { model.authConfig != nil }
    private var requiresEmailRegistration: Bool { register && !settingUp && config.email_verification_required }
    private var requiresInviteCode: Bool { register && !settingUp && !config.public_application_enabled }
    private var cleanInviteCode: String? {
        let code = inviteCode.trimmingCharacters(in: .whitespacesAndNewlines)
        return code.isEmpty ? nil : code
    }
    private var validInvite: Bool { cleanInviteCode != nil && checkedInviteCode == cleanInviteCode && invitePreview?.valid == true }
    private var invalidInvite: Bool { checkedInviteCode == cleanInviteCode && invitePreview?.valid == false }
    private var registrationReady: Bool {
        model.authConfig != nil && !model.authConfigLoading && !checkingInvite
            && (settingUp || (cleanInviteCode == nil ? config.public_application_enabled : validInvite))
    }
    private var registrationTitle: String {
        if settingUp { return L("创建你的团队", "Create your team") }
        if invalidInvite { return L("邀请链接已失效", "Invitation expired") }
        let name = invitePreview?.valid == true ? invitePreview!.team_name : config.team_name
        if validInvite { return L("加入 \(name)", "Join \(name)") }
        if config.public_application_enabled { return L("申请加入 \(name)", "Apply to join \(name)") }
        return name.isEmpty ? L("仅限邀请加入", "Invitation required") : L("\(name)仅限邀请加入", "\(name) is invite-only")
    }

    private func sendRegistrationCode() {
        guard registrationReady, !codeSending && codeCooldownRemaining == 0 else { return }
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedEmail.isEmpty else { field = .email; return }
        if requiresInviteCode && inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            field = .invite
            return
        }
        let requestedServer = server
        codeSending = true
        model.error = nil
        infoMessage = nil
        Task {
            defer { codeSending = false }
            do {
                let seconds = try await model.sendEmailCode(
                    server: requestedServer,
                    purpose: "register",
                    email: trimmedEmail,
                    inviteCode: cleanInviteCode,
                    locale: locale
                )
                guard requestedServer == server else { return }
                now = Date()
                codeCooldown = .init(server: requestedServer, email: trimmedEmail, until: now.addingTimeInterval(TimeInterval(seconds)))
                guard register, RegistrationCodeCooldown.address(email) == RegistrationCodeCooldown.address(trimmedEmail) else { return }
                infoMessage = L("验证码已发送至你的邮箱，15 分钟内有效。", "Verification code sent to your email (valid for 15 minutes).")
                field = .code
            } catch {
                guard requestedServer == server else { return }
                if (error as? APIError)?.code == "invite_invalid", let invite = cleanInviteCode {
                    checkedInviteCode = invite
                    invitePreview = .init(valid: false, team_name: config.team_name)
                }
                if let api = error as? APIError, api.status == 429 {
                    now = Date()
                    codeCooldown = .init(server: requestedServer, email: nil, until: now.addingTimeInterval(api.retryAfter > 0 ? api.retryAfter : 60))
                    model.error = L("发送过于频繁，请在倒计时结束后重试。", "Too many requests. Try again when the countdown ends.")
                } else if register, RegistrationCodeCooldown.address(email) == RegistrationCodeCooldown.address(trimmedEmail) {
                    model.error = error.localizedDescription
                }
            }
        }
    }

    private func submit() {
        guard !model.busy && !coolingDown else { return }
        infoMessage = nil
        model.error = nil
        model.authFailureCode = nil
        if register {
            guard registrationReady else { return }
            if !registrationAllowed {
                model.error = L("暂时无法读取团队信息，请重试。", "Unable to load team information. Please retry.")
                return
            }
            if requiresInviteCode && inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                model.error = L("请输入邀请码。", "Please enter your invite code.")
                field = .invite
                return
            }
            if requiresEmailRegistration {
                if email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    model.error = L("请输入邮箱地址。", "Please enter your email address.")
                    field = .email
                    return
                }
                if emailCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    model.error = L("请输入 6 位邮箱验证码。", "Please enter the 6-digit email verification code.")
                    field = .code
                    return
                }
            } else if username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                model.error = L("请输入用户名。", "Please enter a username.")
                field = .username
                return
            }
            if password.unicodeScalars.count < 8 {
                model.error = L("密码至少需要 8 个字符。", "Password must be at least 8 characters.")
                field = .password
                return
            }
            field = nil
            Task {
                if settingUp {
                    await model.setupTeam(server: server, username: username, password: password,
                                          displayName: displayName, teamName: teamName)
                } else {
                    await model.authenticate(
                    server: server,
                    username: requiresEmailRegistration ? "" : username,
                    password: password,
                    displayName: displayName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : displayName,
                    register: true,
                    email: requiresEmailRegistration ? email : nil,
                    emailCode: requiresEmailRegistration ? emailCode : nil,
                    inviteCode: cleanInviteCode
                    )
                }
                if model.user != nil { password = "" }
            }
            return
        }

        if username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            model.error = config.email_enabled
                ? L("请输入用户名或邮箱。", "Please enter your username or email.")
                : L("请输入用户名。", "Please enter your username.")
            field = .username
            return
        }
        if password.isEmpty {
            model.error = L("请输入密码。", "Please enter your password.")
            field = .password
            return
        }
        field = nil
        Task {
            await model.authenticate(server: server, username: username, password: password, displayName: nil, register: false)
            if model.user != nil { password = "" }
        }
    }

    private func switchMode() {
        guard !settingUp, registrationAllowed || register else { return }
        field = nil
        model.error = nil
        infoMessage = nil
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.22)) { register.toggle() }
    }

    private func submitPairCode() {
        guard !model.busy && !coolingDown else { return }
        infoMessage = nil
        model.error = nil
        let extracted = PairDeepLink.extractFromUserInput(pairCode)
        if let extractedServer = extracted.server, !extractedServer.isEmpty {
            server = extractedServer
        }
        let cleanCode = extracted.code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanCode.isEmpty else {
            model.error = L("请输入一次性配对码。", "Please enter your one-time pairing code.")
            field = .pairCode
            return
        }
        pairCode = cleanCode
        field = nil
        Task {
            await model.redeemPairing(server: server, code: cleanCode)
            if model.user != nil { pairCode = "" }
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 0) {
                    VStack(spacing: 8) {
                        HStack {
                            HStack(spacing: 7) {
                                Image("CrewdenMark").resizable().scaledToFit().frame(width: 28, height: 28)
                                    .foregroundStyle(NanoTheme.accent)
                                Text("Crewden").font(.system(.title3, design: .rounded, weight: .bold))
                            }.accessibilityElement(children: .combine)
                            Spacer()
                            Menu {
                                Picker(L("语言", "Language"), selection: $locale) {
                                    Text("中文").tag("zh")
                                    Text("English").tag("en")
                                }
                                Button(L("连接设置", "Connection settings"), systemImage: "network") {
                                    editingServer = server
                                    connectionSettings = true
                                }
                            } label: {
                                Image(systemName: "ellipsis").font(.headline).frame(width: 44, height: 44)
                            }.accessibilityLabel(L("语言与连接设置", "Language and connection settings"))
                        }
                        WelcomeCrew(compact: field != nil, registering: register)
                        if field == nil {
                            Text(register ? L("很高兴认识你！", "Nice to meet you!") : L("你好呀！", "Hi there!"))
                                .font(.system(.largeTitle, design: .rounded, weight: .bold))
                                .accessibilityAddTraits(.isHeader)
                        }
                    }
                    .padding(.horizontal, 24).padding(.top, 5).padding(.bottom, field == nil ? 27 : 8)
                    .frame(maxWidth: .infinity)
                    .background(alignment: .bottom) {
                        LinearGradient(colors: [NanoTheme.softAccent.opacity(0.65), Color("Butter").opacity(0.24), NanoTheme.surface],
                                       startPoint: .topLeading, endPoint: .bottomTrailing).ignoresSafeArea(edges: .top)
                    }
                    VStack(alignment: .leading, spacing: 16) {
                        ViewThatFits(in: .horizontal) {
                            HStack {
                                formTitle
                                Spacer(minLength: 12)
                                if !settingUp && (registrationAllowed || register) { modeButton }
                            }
                            VStack(alignment: .leading, spacing: 4) {
                                formTitle
                                if !settingUp && (registrationAllowed || register) { modeButton }
                            }
                        }

                        if let configError = model.authConfigError {
                            HStack(spacing: 8) {
                                Image(systemName: "wifi.exclamationmark").foregroundStyle(.orange)
                                Text(configError).font(.caption).foregroundStyle(.secondary)
                                Spacer()
                                Button(L("重试", "Retry")) {
                                    Task { await model.loadAuthConfig(server: server) }
                                }.font(.caption.weight(.semibold))
                            }
                            .padding(12)
                            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                        }

                        if register && !settingUp { invitePanel }

                        if !register || registrationReady {
                        if !settingUp && !config.oauth_providers.isEmpty {
                            VStack(spacing: 10) {
                                ForEach(config.oauth_providers, id: \.self) { provider in
                                    Button {
                                        if requiresInviteCode && inviteCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                            model.error = L("请先输入有效邀请码，再继续第三方注册。", "Enter an invite code before continuing with third-party sign-up.")
                                            field = .invite
                                            return
                                        }
                                        field = nil
                                        Task {
                                            await model.authenticateOAuth(
                                                server: server,
                                                provider: provider,
                                                inviteCode: register ? cleanInviteCode : nil,
                                                locale: locale
                                            )
                                        }
                                    } label: {
                                        HStack(spacing: 10) {
                                            Image(systemName: provider == "google" ? "globe" : "chevron.left.forwardslash.chevron.right")
                                                .font(.subheadline.weight(.semibold))
                                            Text(provider == "google"
                                                 ? L("使用 Google 继续", "Continue with Google")
                                                 : L("使用 GitHub 继续", "Continue with GitHub"))
                                                .font(.subheadline.weight(.semibold))
                                        }
                                        .frame(maxWidth: .infinity)
                                        .padding(.vertical, 13)
                                        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 14))
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 14)
                                                .stroke(NanoTheme.border, lineWidth: 1)
                                        )
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(model.busy)
                                }
                            }
                            HStack(spacing: 10) {
                                Rectangle().fill(NanoTheme.border).frame(height: 1)
                                Text(L("或", "or")).font(.caption).foregroundStyle(NanoTheme.muted)
                                Rectangle().fill(NanoTheme.border).frame(height: 1)
                            }
                        }

                        VStack(spacing: 0) {
                            if settingUp {
                                inputRow(symbol: "person.3", active: field == .teamName) {
                                    TextField(username.isEmpty ? L("团队名称", "Team name") : L("\(username)的团队", "\(username)'s Crew"), text: $teamName)
                                        .focused($field, equals: .teamName).submitLabel(.next)
                                        .onSubmit { field = .username }
                                }
                                Divider().padding(.leading, 47)
                            }
                            if requiresEmailRegistration {
                                inputRow(symbol: "envelope", active: field == .email) {
                                    TextField(L("输入邮箱地址", "Enter your email"), text: $email)
                                        .keyboardType(.emailAddress)
                                        .textContentType(.emailAddress)
                                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                                        .focused($field, equals: .email).submitLabel(.next)
                                        .onSubmit { field = .code }
                                }
                                Divider().padding(.leading, 47)
                                inputRow(symbol: "number", active: field == .code) {
                                    HStack(spacing: 8) {
                                        TextField(L("6 位邮箱验证码", "6-digit code"), text: $emailCode)
                                            .keyboardType(.numberPad)
                                            .textContentType(.oneTimeCode)
                                            .focused($field, equals: .code)
                                        Button(codeCooldownRemaining > 0
                                               ? "\(codeCooldownRemaining)s"
                                               : (codeSending ? L("发送中…", "Sending…") : L("发送验证码", "Send code"))) {
                                            sendRegistrationCode()
                                        }
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(NanoTheme.accent)
                                        .disabled(codeSending || codeCooldownRemaining > 0 || email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                    }
                                }
                                Divider().padding(.leading, 47)
                            } else {
                                inputRow(symbol: "person", active: field == .username) {
                                    TextField(
                                        (!register && config.email_enabled)
                                            ? L("输入用户名或邮箱", "Username or email")
                                            : L("输入用户名", "Enter your username"),
                                        text: $username
                                    )
                                    .keyboardType((!register && config.email_enabled) ? .emailAddress : .default)
                                    .textContentType(.username).textInputAutocapitalization(.never).autocorrectionDisabled()
                                    .focused($field, equals: .username).submitLabel(.next)
                                    .onSubmit { field = register ? .name : .password }
                                }
                                Divider().padding(.leading, 47)
                            }

                            if register {
                                inputRow(symbol: "face.smiling", active: field == .name) {
                                    TextField(L("显示名称（可选）", "Display name (optional)"), text: $displayName)
                                        .focused($field, equals: .name).submitLabel(.next).onSubmit { field = .password }
                                }
                                Divider().padding(.leading, 47)
                            }

                            inputRow(symbol: "lock", active: field == .password) {
                                SecureField(L("输入密码", "Enter your password"), text: $password)
                                    .textContentType(register ? .newPassword : .password)
                                    .focused($field, equals: .password).submitLabel(.go).onSubmit { submit() }
                            }
                        }
                        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 16))

                        if register {
                            Text(L("密码至少 8 个字符", "Use at least 8 characters for your password"))
                                .font(.footnote).foregroundStyle(NanoTheme.muted)
                        } else {
                            HStack {
                                if !registrationAllowed {
                                    Text(L("正在读取团队信息", "Loading team information"))
                                        .font(.caption).foregroundStyle(NanoTheme.muted)
                                }
                                Spacer()
                                Button(L("忘记密码？", "Forgot password?")) {
                                    forgotPasswordPresented = true
                                }
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(NanoTheme.accent)
                            }
                        }

                        if let infoMessage {
                            Label(infoMessage, systemImage: "checkmark.circle.fill")
                                .font(.footnote)
                                .foregroundStyle(.green)
                        }
                        if let error = model.error { ErrorNotice(message: error) }
                        Button(action: submit) {
                            HStack(spacing: 9) {
                                if model.busy { ProgressView().tint(NanoTheme.accentForeground) }
                                Text(register ? (settingUp ? L("创建团队", "Create team") : cleanInviteCode == nil ? L("提交申请", "Submit request") : L("加入团队", "Join team")) : L("登录", "Sign in")).font(.headline)
                                if !model.busy { Image(systemName: "arrow.right").font(.subheadline.weight(.semibold)) }
                            }
                            .frame(maxWidth: .infinity).padding(.vertical, 15)
                            .foregroundStyle(NanoTheme.accentForeground)
                            .background(NanoTheme.accent, in: RoundedRectangle(cornerRadius: 16))
                            .opacity((model.busy || coolingDown) ? 0.45 : 1)
                        }.buttonStyle(.plain).disabled(model.busy || coolingDown)
                        if let until = model.retryUntil, coolingDown {
                            Text(L("请稍后重试：", "Try again in ") + "\(Int(ceil(until.timeIntervalSince(now))))s")
                                .font(.caption).foregroundStyle(NanoTheme.muted)
                        }
                        if model.needsLocalRecovery {
                            Button(L("重试恢复登录", "Retry session recovery")) { Task { await model.retryRestore() } }
                            Button(L("清除本机登录", "Clear local sign-in"), role: .destructive) { Task { await model.signOut() } }
                        }

                        }

                        VStack(alignment: .leading, spacing: 12) {
                            Button {
                                field = nil
                                model.error = nil
                                infoMessage = nil
                                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                                    pairExpanded.toggle()
                                }
                            } label: {
                                HStack(spacing: 10) {
                                    Image(systemName: "qrcode.viewfinder")
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(NanoTheme.accent)
                                    Text(L("使用配对码免密接入", "Pair with one-time code"))
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(NanoTheme.ink)
                                    Spacer()
                                    Image(systemName: pairExpanded ? "chevron.up" : "chevron.down")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(NanoTheme.muted)
                                }
                                .padding(.horizontal, 16)
                                .padding(.vertical, 13)
                                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 14))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 14)
                                        .stroke(NanoTheme.border, lineWidth: 1)
                                )
                            }
                            .buttonStyle(.plain)
                            .disabled(model.busy)
                            .accessibilityIdentifier("auth-pair-toggle")

                            if pairExpanded {
                                VStack(spacing: 0) {
                                    inputRow(symbol: "network", active: field == .pairServer) {
                                        TextField(
                                            L("主机地址（如 http://192.168.x.x:18011）", "Host URL (e.g. https://host.ts.net)"),
                                            text: $server
                                        )
                                        .keyboardType(.URL)
                                        .textInputAutocapitalization(.never)
                                        .autocorrectionDisabled()
                                        .focused($field, equals: .pairServer)
                                        .submitLabel(.next)
                                        .onSubmit { field = .pairCode }
                                    }
                                    Divider().padding(.leading, 47)
                                    inputRow(symbol: "key.horizontal", active: field == .pairCode) {
                                        TextField(
                                            L("一次性配对码或配对链接", "One-time code or pairing link"),
                                            text: $pairCode
                                        )
                                        .textInputAutocapitalization(.characters)
                                        .autocorrectionDisabled()
                                        .focused($field, equals: .pairCode)
                                        .submitLabel(.go)
                                        .onSubmit { submitPairCode() }
                                        .onChange(of: pairCode) { _, nextValue in
                                            let parsed = PairDeepLink.extractFromUserInput(nextValue)
                                            if let extractedServer = parsed.server, !extractedServer.isEmpty {
                                                server = extractedServer
                                                if parsed.code != nextValue {
                                                    pairCode = parsed.code
                                                }
                                            }
                                        }
                                    }
                                }
                                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 16))

                                Button(action: submitPairCode) {
                                    HStack(spacing: 8) {
                                        if model.busy { ProgressView().tint(NanoTheme.accent) }
                                        Text(L("免密配对接入", "Connect with code"))
                                            .font(.subheadline.weight(.semibold))
                                    }
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 13)
                                    .foregroundStyle(NanoTheme.accent)
                                    .background(NanoTheme.softAccent.opacity(0.6), in: RoundedRectangle(cornerRadius: 14))
                                }
                                .buttonStyle(.plain)
                                .disabled(model.busy || coolingDown || pairCode.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                                .accessibilityIdentifier("auth-pair-submit")

                                Text(L(
                                    "在电脑端 Crewden「多设备与团队邀请 → 添加我的手机」获取 10 分钟有效的一次性配对码。",
                                    "Get a 10-minute one-time code from “Multi-device & Team Invite → Add My Phone” in Crewden Desktop."
                                ))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                            }
                        }
                    }.padding(.horizontal, 26).padding(.top, 6).padding(.bottom, 28)
                        .frame(maxWidth: 480)
                }.frame(maxWidth: .infinity)
            }
            .background(NanoTheme.surface).foregroundStyle(NanoTheme.ink).toolbar(.hidden, for: .navigationBar)
            .scrollDismissesKeyboard(.interactively)
            .onAppear {
                let invite = model.inviteRegistration
                server = invite?.origin.absoluteString ?? model.client.baseURL.absoluteString
                if let invite { inviteCode = invite.code; register = true }
                Task {
                    await model.loadAuthConfig(server: server)
                    if invite != nil { await checkInvite() }
                }
            }
            .onChange(of: model.authConfig?.setup_required) { prior, required in
                if required == true { register = true }
                else if prior == true { register = false }
            }
            .onChange(of: model.authFailureCode) { _, code in
                if code == "invite_invalid", let invite = cleanInviteCode {
                    checkedInviteCode = invite
                    invitePreview = .init(valid: false, team_name: config.team_name)
                } else if code == "invite_required" {
                    Task { await model.loadAuthConfig(server: server) }
                }
            }
            .onChange(of: RegistrationCodeCooldown.address(email)) {
                emailCode = ""
                infoMessage = nil
            }
            .task(id: cooldownTickerKey) {
                while (model.retryUntil ?? .distantPast) > now || (codeCooldown?.until ?? .distantPast) > now {
                    do { try await Task.sleep(for: .seconds(1)) } catch { return }
                    now = Date()
                }
            }
            .sheet(isPresented: $connectionSettings) {
                NavigationStack {
                    CrewdenFormPage {
                        CrewdenSection(
                            L("服务地址", "Server URL"),
                            footer: L("修改服务地址后会重新检查该服务器的登录与注册方式。", "Changing the server reloads its sign-in and registration options.")
                        ) {
                            CrewdenFieldRow(
                                label: L("服务地址", "Server URL"),
                                prompt: "https://im.example.com",
                                text: $editingServer,
                                monospaced: true,
                                autocapitalization: .never,
                                autocorrectionDisabled: true,
                                keyboardType: .URL
                            )
                        }
                    }
                    .navigationTitle(L("连接设置", "Connection settings")).navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .cancellationAction) {
                            Button(L("取消", "Cancel")) { connectionSettings = false }
                        }
                        ToolbarItem(placement: .confirmationAction) {
                            Button(L("完成", "Done")) {
                                let trimmed = editingServer.trimmingCharacters(in: .whitespacesAndNewlines)
                                connectionSettings = false
                                Task { await selectServerInput(trimmed) }
                            }
                            .fontWeight(.semibold)
                            .disabled(editingServer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                }.presentationDetents([.medium, .large])
            }
            .sheet(isPresented: $forgotPasswordPresented) {
                ForgotPasswordSheet(
                    model: model,
                    server: server,
                    passwordResetMode: config.password_reset_mode,
                    locale: locale,
                    onResetSuccess: {
                        forgotPasswordPresented = false
                        infoMessage = L("密码已重置，请使用新密码登录。", "Password updated. Sign in with your new password.")
                        model.error = nil
                    }
                )
            }
        }
    }

    private var invitePanel: some View {
        VStack(alignment: .leading, spacing: 12) {
            if invalidInvite {
                Text(L("请向团队成员索取新的邀请链接。", "Ask a team member for a new invitation link."))
                    .font(.subheadline).foregroundStyle(NanoTheme.muted)
            } else if validInvite {
                let invitation = invitePreview?.inviter_display_name.map { name in
                    L("\(name) 邀请你加入，无需审批", "Invited by \(name) — no approval needed")
                } ?? L("受邀加入，无需审批", "Invited — no approval needed")
                Label(invitation, systemImage: "checkmark.seal.fill")
                    .font(.subheadline).foregroundStyle(NanoTheme.accent)
            } else if config.public_application_enabled {
                Text(L("提交后需由管理员批准。已有邀请可直接加入。", "An administrator will review your request. An invitation lets you join directly."))
                    .font(.subheadline).foregroundStyle(NanoTheme.muted)
            }
            inputRow(symbol: "ticket", active: field == .invite) {
                TextField(L("粘贴邀请链接或邀请码", "Paste invitation link or code"), text: $inviteCode)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .focused($field, equals: .invite).submitLabel(.go)
                    .onSubmit { Task { await checkInvite() } }
            }.background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 16))
            if let inviteError { ErrorNotice(message: inviteError) }
            if cleanInviteCode != nil && !validInvite {
                Button(checkingInvite ? L("检查中…", "Checking…") : L("检查邀请", "Check invitation")) {
                    Task { await checkInvite() }
                }.buttonStyle(.crewdenPrimaryFull).disabled(checkingInvite || model.busy)
            }
            if invalidInvite && config.public_application_enabled {
                Button(L("改为申请加入", "Apply without an invitation")) {
                    inviteCode = ""; checkedInviteCode = nil; invitePreview = nil; inviteError = nil
                }.buttonStyle(.crewdenOutlineFull)
            }
        }
    }

    private func checkInvite() async {
        guard !checkingInvite, let input = cleanInviteCode else { return }
        checkingInvite = true; inviteError = nil
        defer { checkingInvite = false }
        do {
            let invite = try model.parseTeamInvite(input, server: server)
            let changedServer = invite.origin.absoluteString != server
            server = invite.origin.absoluteString
            inviteCode = invite.code
            if changedServer || model.authConfig == nil { await model.loadAuthConfig(server: server) }
            let requestedServer = server
            let preview = try await model.previewTeamInvite(server: requestedServer, code: invite.code)
            guard server == requestedServer, cleanInviteCode == invite.code else { return }
            invitePreview = preview; checkedInviteCode = invite.code
            field = nil
        } catch is CancellationError {} catch { inviteError = error.localizedDescription }
    }

    private func selectServerInput(_ input: String) async {
        do {
            if URLComponents(string: input)?.path == "/register" {
                let invite = try model.parseTeamInvite(input, server: server)
                server = invite.origin.absoluteString; inviteCode = invite.code; register = true
                await model.loadAuthConfig(server: server)
                await checkInvite()
            } else {
                server = input; inviteCode = ""; checkedInviteCode = nil; invitePreview = nil; inviteError = nil
                await model.loadAuthConfig(server: server)
            }
        } catch { model.error = error.localizedDescription }
    }

    private var cooldownTickerKey: String {
        "\(model.retryUntil?.timeIntervalSince1970 ?? 0)-\(codeCooldown?.until.timeIntervalSince1970 ?? 0)"
    }

    private var formTitle: some View {
        Text(register ? registrationTitle : (config.team_name.isEmpty ? L("登录 Crewden", "Sign in to Crewden") : L("登录 \(config.team_name)", "Sign in to \(config.team_name)")))
            .font(.title3.weight(.bold)).accessibilityAddTraits(.isHeader)
    }

    private var modeButton: some View {
        Button(action: switchMode) {
            HStack(spacing: 4) {
                Text(register ? L("已有账号？登录", "Already a member? Sign in") : L("加入团队", "Join a team"))
                Image(systemName: "arrow.up.right").font(.caption)
            }.font(.subheadline.weight(.semibold)).frame(minHeight: 44)
        }
        .accessibilityLabel(register ? L("已有账号？登录", "Already a member? Sign in") : L("加入团队", "Join a team"))
        .disabled(model.busy)
    }

    private func inputRow<Content: View>(symbol: String, active: Bool, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).frame(width: 19).foregroundStyle(active ? NanoTheme.accent : NanoTheme.muted)
            content().padding(.vertical, 16)
        }.padding(.horizontal, 16)
    }
}

/// A successful send limits one recipient. A server rate limit applies to all sends on that service.
struct RegistrationCodeCooldown {
    let server: String
    let email: String?
    let until: Date

    static func address(_ email: String) -> String {
        email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    func remaining(server: String, email: String, now: Date) -> Int {
        guard self.server == server else { return 0 }
        if let recipient = self.email, Self.address(recipient) != Self.address(email) { return 0 }
        return max(0, Int(ceil(until.timeIntervalSince(now))))
    }
}

private struct ForgotPasswordSheet: View {
    @Bindable var model: AppModel
    let server: String
    let passwordResetMode: String
    let locale: String
    let onResetSuccess: () -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var email = ""
    @State private var code = ""
    @State private var newPassword = ""
    @State private var step = 1
    @State private var busy = false
    @State private var cooldownUntil: Date?
    @State private var now = Date()
    @State private var notice: String?
    @State private var error: String?

    private var cooldownRemaining: Int {
        guard let until = cooldownUntil else { return 0 }
        return max(0, Int(ceil(until.timeIntervalSince(now))))
    }

    var body: some View {
        NavigationStack {
            CrewdenFormPage {
                if passwordResetMode != "email" {
                    CrewdenSection(contentPadding: EdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)) {
                        VStack(alignment: .leading, spacing: 10) {
                            Label(L("请联系管理员重置密码", "Contact your administrator to reset your password"), systemImage: "person.badge.key")
                                .font(.headline)
                            Text(L("当前服务器未开启邮件找回功能。请联系团队或服务器管理员为你生成一次性密码重置链接，然后在浏览器中打开完成重置。", "Email password recovery is not enabled on this server. Ask your administrator to generate a one-time password reset link for your account."))
                                .font(.subheadline)
                                .foregroundStyle(NanoTheme.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                } else {
                    CrewdenFeedbackBanner(error: error, notice: notice)
                    CrewdenSection(L("邮箱验证", "Email verification")) {
                        CrewdenFieldRow(
                            label: L("已绑定邮箱", "Verified email"),
                            prompt: L("输入已绑定邮箱", "Enter your verified email"),
                            text: $email,
                            autocapitalization: .never,
                            autocorrectionDisabled: true,
                            keyboardType: .emailAddress
                        )
                        CrewdenDivider()
                        Button(cooldownRemaining > 0
                               ? L("重新发送（\(cooldownRemaining)s）", "Resend (\(cooldownRemaining)s)")
                               : (busy && step == 1 ? L("发送中…", "Sending…") : L("发送重置验证码", "Send reset code"))) {
                            Task { await sendCode() }
                        }
                        .buttonStyle(.crewdenSecondaryFull)
                        .disabled(busy || cooldownRemaining > 0 || email.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .padding(14)
                    }
                    if step >= 2 {
                        CrewdenSection(L("设置新密码", "Set a new password")) {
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
                            CrewdenFieldRow(
                                label: L("新密码（至少 8 位）", "New password (8+ characters)"),
                                prompt: L("输入新密码", "New password"),
                                text: $newPassword,
                                secure: true
                            )
                            CrewdenDivider()
                            Button(busy ? L("提交中…", "Resetting…") : L("重置密码", "Reset password")) {
                                Task { await confirmReset() }
                            }
                            .buttonStyle(.crewdenPrimaryFull)
                            .disabled(busy || code.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || newPassword.unicodeScalars.count < 8)
                            .padding(14)
                        }
                    }
                }
            }
            .navigationTitle(L("忘记密码", "Forgot password"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("关闭", "Close")) { dismiss() }.disabled(busy)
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
        .presentationDetents(passwordResetMode == "email" ? [.large] : [.medium, .large])
    }

    @MainActor private func sendCode() async {
        busy = true; error = nil
        defer { busy = false }
        do {
            let seconds = try await model.sendEmailCode(server: server, purpose: "password_reset", email: email, locale: locale)
            now = Date()
            cooldownUntil = now.addingTimeInterval(TimeInterval(seconds))
            step = 2
            notice = L("如果该邮箱已绑定账号，我们已发送 6 位验证码。请检查收件箱。", "If an account is linked to this email, we sent a 6-digit verification code.")
        } catch {
            self.error = error.localizedDescription
        }
    }

    @MainActor private func confirmReset() async {
        busy = true; error = nil
        defer { busy = false }
        do {
            try await model.confirmPasswordReset(server: server, email: email, code: code, newPassword: newPassword)
            onResetSuccess()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

private struct WelcomeCrew: View {
    let compact: Bool
    let registering: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared = false

    var body: some View {
        ZStack {
            if !compact {
                Capsule().fill(NanoTheme.softAccent.opacity(0.75)).frame(width: 174, height: 12).offset(y: 47)
                PortraitPreview(personal: false, variant: 9, size: 65)
                    .rotationEffect(.degrees(appeared ? -12 : -20)).offset(x: -68, y: 15)
                PortraitPreview(personal: false, variant: 13, size: 69)
                    .rotationEffect(.degrees(registering ? 16 : 9)).offset(x: 66, y: 12)
            }
            PortraitPreview(personal: true, variant: 0, size: compact ? 43 : 102)
                .rotationEffect(.degrees(compact ? -6 : registering ? 5 : -4))
                .offset(y: appeared ? 0 : 7)
        }.frame(maxWidth: .infinity).frame(height: compact ? 44 : 128)
            .accessibilityHidden(true)
            .onAppear {
                withAnimation(reduceMotion ? nil : .spring(duration: 0.45, bounce: 0.23)) { appeared = true }
            }
    }
}

struct MembershipView: View {
    @Bindable var model: AppModel
    let user: AuthUser
    @Environment(\.scenePhase) private var scenePhase
    @State private var inviteInput = ""

    private var title: String {
        switch user.membership_status {
        case "pending": return L("已提交，等待管理员批准", "Submitted, awaiting approval")
        case "rejected": return L("申请未通过", "Your request was not approved")
        default: return L("账号已被停用", "Your account is suspended")
        }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                Image(systemName: user.membership_status == "pending" ? "hourglass" : "person.crop.circle.badge.exclamationmark")
                    .font(.system(size: 48)).foregroundStyle(NanoTheme.accent)
                if let name = model.authConfig?.team_name, !name.isEmpty {
                    Text(name).font(.title2.bold())
                }
                Text(title).font(.headline).multilineTextAlignment(.center)
                Text(user.display_name).font(.subheadline).foregroundStyle(NanoTheme.muted)
                if let error = model.error { ErrorNotice(message: error) }
                if user.membership_status == "rejected" {
                    TextField(L("粘贴当前团队的邀请链接", "Paste an invitation for this team"), text: $inviteInput)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                    Button(L("凭邀请加入", "Join with invitation")) { Task { await model.redeemTeamInvite(inviteInput) } }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(model.busy || inviteInput.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
                Button(L("退出登录", "Sign out")) { Task { await model.signOut() } }
                    .buttonStyle(.crewdenOutlineFull)
            }.padding(24).navigationTitle("Crewden")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(NanoTheme.canvas)
                .task(id: "\(user.membership_status)-\(scenePhase == .active)") {
                    guard user.membership_status == "pending", scenePhase == .active else { return }
                    while !Task.isCancelled {
                        await model.refreshUser()
                        do { try await Task.sleep(for: .seconds(5)) } catch { return }
                    }
                }
        }
    }
}
