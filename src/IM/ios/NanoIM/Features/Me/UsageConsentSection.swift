import SwiftUI

struct UsageConsentSection: View {
    let client: IMClient
    @State private var consent: UsageConsent?
    @State private var busy = false
    @State private var error: String?
    @State private var paused = false
    @State private var viewer: AuthUser?
    @State private var pendingTeamChoice: Bool?
    @State private var pendingChoice: Bool?

    var body: some View {
        CrewdenSection(L("隐私与使用统计", "Privacy & usage statistics")) {
            VStack(alignment: .leading, spacing: 12) {
                Toggle(L("帮助改进 Crewden", "Help improve Crewden"), isOn: Binding(
                    get: { consent?.enabled == true && !paused && consent?.suspended != true },
                    set: { value in Task { await save(value) } }
                ))
                .accessibilityIdentifier("usage-consent-toggle")
                .disabled(busy || consent?.available != true)
                Text(L("仅统计当前服务中你同意后的使用。不开启也能使用全部功能。", "Only your use of this server after consent is measured. All features remain available without it."))
                Text(L("发送使用次数、时长、功能类别和运行结果，不包含聊天、文件内容或密钥。", "Sends usage counts, durations, feature categories and outcomes, without chats, file contents or credentials."))
                if let consent, consent.available {
                    Text(L("接收方：", "Receiver: ") + consent.receiver).textSelection(.enabled)
                    Text(L("保留 90 天。关闭后清除待发送数据；已发送数据按期限保留。", "Retained for 90 days. Turning off clears pending data; received data follows the retention period."))
                } else if consent != nil {
                    Text(L("此服务尚未配置使用统计。", "Usage statistics are not configured on this server."))
                }
                if let error {
                    Text(error).foregroundStyle(Color.red)
                    Button(L("重试", "Retry")) { Task { if let pendingChoice { await save(pendingChoice) } else if paused { await save(false) } else { await load() } } }.accessibilityIdentifier("usage-consent-retry")
                }
                if let consent, consent.canSetTeamConsent(viewer) {
                    Divider()
                    Toggle(L("团队汇总统计", "Team statistics"), isOn: Binding(
                        get: { consent.team_enabled == true && consent.team_suspended != true && pendingTeamChoice != false },
                        set: { value in Task { await saveTeam(value) } }
                    ))
                    .accessibilityIdentifier("team-usage-consent-toggle")
                    .disabled(busy)
                    Text(L("仅分享成员、邀请、申请、助手和电脑等数量，不含名单。活跃人数只计入本人已同意的成员，不会替成员开启个人统计。", "Shares counts of members, invites, applications, assistants and computers, without names. Active counts include only consenting members. Personal preferences stay unchanged."))
                    if pendingTeamChoice != nil || consent.team_suspended == true {
                        Text(L("团队统计设置未确认保存。", "Team preference could not be confirmed.")).foregroundStyle(Color.red)
                        Button(L("重试保存团队设置", "Retry team preference")) {
                            Task { await saveTeam(pendingTeamChoice ?? false) }
                        }.disabled(busy)
                    }
                }
                if viewer?.canManageTeam == true {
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
    private func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        viewer = await client.session.currentUser()
        consent = await client.refreshUsageConsent()
        if consent == nil { error = L("暂时无法读取统计设置，此客户端暂停发送使用数据。", "Statistics settings are unavailable; this client is not sending usage data.") }
        else if consent?.suspended == true {
            paused = true
            error = L("此客户端已暂停发送，但关闭设置未确认保存。请重试，保存成功后再重启应用。", "This client has stopped sending, but saving the off setting is unconfirmed. Retry before restarting the app.")
        } else { paused = false; error = nil }
    }
    private func saveTeam(_ enabled: Bool) async {
        guard !busy, let consent, let viewer else { return }
        busy = true
        defer { busy = false }
        do {
            self.consent = try await client.setTeamUsageConsent(enabled, consent: consent, ownerID: viewer.id)
            pendingTeamChoice = nil
        } catch {
            self.viewer = await client.session.currentUser()
            pendingTeamChoice = enabled
        }
    }
    private func save(_ enabled: Bool) async {
        guard let consent, !busy else { return }
        busy = true
        pendingChoice = enabled
        paused = !enabled
        defer { busy = false }
        do {
            self.consent = try await client.setUsageConsent(.init(enabled: enabled, receiver: consent.receiver, policy_version: consent.policy_version))
            pendingChoice = nil; paused = false; error = nil
        } catch {
            paused = true
            self.error = enabled
                ? L("未能确认同意已保存，此客户端暂停发送。请重试。", "Saving consent is unconfirmed; this client is not sending. Please retry.")
                : L("此客户端已暂停发送，但关闭设置未确认保存。请重试，保存成功后再重启应用。", "This client has stopped sending, but saving the off setting is unconfirmed. Retry before restarting the app.")
        }
    }
}
