import SwiftUI

struct UsageConsentSection: View {
    let client: IMClient
    @State private var consent: UsageConsent?
    @State private var busy = false
    @State private var error: String?
    @State private var viewer: AuthUser?
    @State private var pendingChoice: Bool?
    @State private var showDetails = false

    private var owner: Bool { viewer?.accountEnabled == true && viewer?.team_role == "owner" }

    var body: some View {
        CrewdenSection(L("隐私与使用统计", "Privacy & usage statistics")) {
            VStack(alignment: .leading, spacing: 10) {
                Toggle(L("帮助改进 Crewden", "Help improve Crewden"), isOn: Binding(
                    get: { consent?.canSendActivity == true && pendingChoice == nil },
                    set: { value in Task { await save(value) } }
                ))
                .tint(NanoTheme.toggleOn)
                .accessibilityIdentifier("usage-consent-toggle")
                .disabled(busy || consent?.available != true || pendingChoice != nil)
                if let consent, consent.available {
                    Text(L("分享你的使用次数和时长等统计，不含聊天或文件内容。", "Share usage counts and time spent, without chat or file contents."))
                    if owner {
                        Text(L("还包括你创建的团队的成员人数等匿名汇总，不含名单，也不会替成员开启个人统计。", "Also shares anonymous totals such as member counts for the team you created. No member list is shared, and members’ own statistics stay under their control."))
                        if consent.enabled && consent.team_enabled == false && error == nil {
                            Text(L("目前仅分享你本人的统计。关闭后重新开启才会包含团队汇总。", "Only your own usage is shared now. Turn this off and back on to include team totals."))
                        }
                    }
                    Button {
                        showDetails.toggle()
                    } label: {
                        Label(L("了解详情", "Learn more"), systemImage: "info.circle")
                    }
                    .tint(NanoTheme.accent)
                    if showDetails { details(consent) }
                } else if consent != nil {
                    Text(L("此服务尚未配置使用统计。", "Usage statistics are not configured on this server."))
                }
                if let error {
                    Text(error).foregroundStyle(Color.red)
                    Button(L("重试", "Retry")) {
                        Task {
                            if let pendingChoice { await save(pendingChoice) }
                            else { await load() }
                        }
                    }
                    .accessibilityIdentifier("usage-consent-retry")
                    .disabled(busy)
                }
                if viewer?.canManageTeam == true && consent?.summaryAvailable == true {
                    Link(L("在网页中查看产品使用统计", "View product statistics on the web"), destination: client.baseURL.appendingPathComponent("settings/usage"))
                }
                if busy { ProgressView() }
            }
            .font(.subheadline)
            .foregroundStyle(NanoTheme.muted)
            .padding(14)
        }
        .task { await load() }
    }

    @ViewBuilder private func details(_ consent: UsageConsent) -> some View {
        Text(L("仅统计你同意后在当前服务上的使用次数、时长、功能类别和运行结果，不含密钥。关闭不影响任何功能。", "Counts, time spent, feature categories and outcomes are measured only on this server after you agree. No credentials are shared. All features work with this off."))
        if owner {
            Text(L("团队汇总还包括邀请、申请、助手和电脑数量。只有自己同意的成员才计入活跃人数。", "Team totals also count invitations, applications, assistants and computers. Active member counts include only members who opted in."))
        }
        Text(L("接收方：", "Receiver: ") + consent.receiver).textSelection(.enabled)
        Text(L("关闭后清除待发送数据。已发送的数据保留 \(consent.retention_days) 天。", "Turning this off clears pending data. Sent data is kept for \(consent.retention_days) days."))
    }

    private var enableError: String {
        L("尚未确认开启成功，这台设备已暂停发送。请重试。", "We couldn’t confirm that sharing started. Sending is paused on this device. Please retry.")
    }

    private var withdrawalError: String {
        L("这台设备已暂停发送，尚未确认关闭成功。请重试。", "Sending is paused on this device. We couldn’t confirm that sharing stopped. Please retry.")
    }

    private func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        viewer = await client.session.currentUser()
        consent = await client.refreshUsageConsent()
        pendingChoice = consent?.pendingChoice ?? (consent?.hasSuspendedChoice == true ? false : nil)
        if consent == nil {
            error = L("暂时无法读取统计设置，这台设备已暂停发送。", "Statistics settings are unavailable. Sending is paused on this device.")
        } else { error = pendingChoice.map { $0 ? enableError : withdrawalError } }
    }

    private func save(_ enabled: Bool) async {
        guard let consent, let viewer, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let choice = UsageConsentInput(enabled: enabled, receiver: consent.receiver, policy_version: consent.policy_version)
            self.consent = try await client.setUsageConsent(choice, for: viewer)
            pendingChoice = nil
            error = nil
        } catch {
            pendingChoice = enabled
            self.error = enabled ? enableError : withdrawalError
            if (error as? APIError)?.status == 409, let latest = await client.refreshUsageConsent(),
               latest.receiver != consent.receiver || latest.policy_version != consent.policy_version {
                self.consent = latest
                pendingChoice = nil
                self.error = L("统计接收方或规则已变化，请查看详情后重新选择。", "The receiver or policy has changed. Review the details and choose again.")
            }
        }
    }
}
