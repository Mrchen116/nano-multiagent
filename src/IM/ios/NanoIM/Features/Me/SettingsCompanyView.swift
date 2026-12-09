import SwiftUI
import UIKit

struct SettingsCompanyView: View {
    let client: IMClient
    let user: AuthUser
    let onAccountUpdated: @MainActor () -> Void
    @State private var members: [SettingsMember] = []
    @State private var invites: [IMInviteCodeItem] = []
    @State private var cursor: String?
    @State private var loaded = false
    @State private var loading = false
    @State private var changing = false
    @State private var invitesLoading = false
    @State private var error: String?
    @State private var feedback: String?
    @State private var suspendTarget: SettingsMember?
    @State private var revokeTarget: IMInviteCodeItem?
    @State private var generatedReset: (member: SettingsMember, reply: IMMemberResetLinkReply)?
    @State private var resetLinkCopied = false
    @State private var createInvitePresented = false

    var body: some View {
        CrewdenFormPage {
            if !user.is_company_admin {
                CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                    VStack(spacing: 8) {
                        CrewdenIconBadge(symbol: "person.crop.circle.badge.exclamationmark", tone: .warm, size: 42)
                        Text(L("仅公司管理员可管理成员", "Administrator access required")).font(.headline)
                        Text(L("普通成员不能查看准入列表、批准或停用他人。", "Members cannot view admission records, approve or suspend other accounts."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                }
            } else {
                CrewdenFeedbackBanner(error: error, notice: feedback)

                Text(L("批准后成员可使用公司功能。停用将立即撤销其客户端与名下设备接入，保留历史和配置。", "Approval grants company access. Suspension immediately revokes the member’s clients and devices while retaining history and settings."))
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .padding(.horizontal, 4)

                if !loaded && loading {
                    CrewdenLoadingCard(title: L("加载成员…", "Loading members…"))
                } else if loaded && members.isEmpty {
                    CrewdenSection(contentPadding: EdgeInsets(top: 16, leading: 14, bottom: 16, trailing: 14)) {
                        Text(L("没有成员", "No members")).font(.subheadline).foregroundStyle(NanoTheme.muted)
                    }
                } else if !members.isEmpty {
                    CrewdenSection(L("团队成员", "Team members"), trailing: "\(members.count)") {
                        ForEach(Array(members.enumerated()), id: \.element.id) { index, member in
                            if index > 0 { CrewdenDivider() }
                            VStack(alignment: .leading, spacing: 10) {
                                HStack(alignment: .top, spacing: 12) {
                                    AvatarView(id: .member(member), size: 40)
                                    VStack(alignment: .leading, spacing: 3) {
                                        HStack(spacing: 6) {
                                            Text(member.name + (member.id == user.id ? L("（你）", " (you)") : ""))
                                                .font(.subheadline.weight(.semibold))
                                                .foregroundStyle(NanoTheme.ink)
                                            CrewdenStatusPill(
                                                text: settingsStatus(member.membership_status),
                                                tone: member.membership_status == "active" ? .success : (member.membership_status == "pending" ? .warm : .neutral)
                                            )
                                        }
                                        Text("@\(member.username) · \(member.is_company_admin ? L("管理员", "Administrator") : L("成员", "Member"))")
                                            .font(.caption).foregroundStyle(NanoTheme.muted)
                                        Text(L("\(member.node_count) 台设备 · \(member.agent_count) 个 Agent", "\(member.node_count) devices · \(member.agent_count) agents"))
                                            .font(.caption2).foregroundStyle(NanoTheme.muted)
                                    }
                                    Spacer(minLength: 0)
                                }

                                if member.membership_status == "pending" || member.membership_status == "active" {
                                    HStack(spacing: 8) {
                                        if member.membership_status == "pending" {
                                            Button(L("批准加入", "Approve membership")) { Task { await change(member, approve: true) } }
                                                .buttonStyle(.crewdenChipAccent)
                                                .disabled(changing)
                                        }
                                        Button(L("生成一次性重置链接", "Reset link")) {
                                            Task { await generateResetLink(for: member) }
                                        }
                                        .buttonStyle(.crewdenChip)
                                        .disabled(changing)

                                        Spacer(minLength: 0)

                                        if member.membership_status == "active" && member.id != user.id {
                                            Button(L("停用成员", "Suspend"), role: .destructive) { error = nil; suspendTarget = member }
                                                .buttonStyle(.crewdenChipDestructive)
                                                .disabled(changing)
                                        }
                                    }
                                }
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 12)
                        }
                    }
                }

                HStack(spacing: 8) {
                    if cursor != nil {
                        Button(L("加载更多", "Load more")) { Task { await load(more: true) } }
                            .buttonStyle(.crewdenOutlineFull)
                            .disabled(loading || changing)
                    }
                    Button(loading ? L("刷新中…", "Refreshing…") : L("刷新成员", "Refresh members")) { Task { await load() } }
                        .buttonStyle(.crewdenSecondaryFull)
                        .disabled(loading || changing)
                }

                CrewdenSection(L("注册邀请码", "Registration invites"), trailing: invites.isEmpty ? nil : "\(invites.count)") {
                    Button {
                        error = nil; feedback = nil
                        createInvitePresented = true
                    } label: {
                        Label(L("创建注册邀请码", "Create registration invite"), systemImage: "plus.circle.fill")
                    }
                    .buttonStyle(.crewdenPrimaryFull)
                    .disabled(changing)
                    .padding(14)

                    if invitesLoading && invites.isEmpty {
                        CrewdenDivider()
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small).tint(NanoTheme.accent)
                            Text(L("加载邀请码…", "Loading invite codes…")).font(.caption).foregroundStyle(NanoTheme.muted)
                        }
                        .padding(14)
                    } else if invites.isEmpty {
                        CrewdenDivider()
                        Text(L("暂无邀请码。开启邀请码注册模式后，新成员可通过邀请码注册。", "No invite codes yet. When invite registration mode is enabled, new users register with an invite code."))
                            .font(.caption)
                            .foregroundStyle(NanoTheme.muted)
                            .padding(14)
                    } else {
                        ForEach(invites) { invite in
                            CrewdenDivider()
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(invite.code).font(.subheadline.weight(.bold).monospaced())
                                    Spacer()
                                    CrewdenStatusPill(text: inviteStatusLabel(invite.status), tone: invite.status == "active" ? .success : .neutral)
                                }
                                if !invite.note.isEmpty {
                                    Text(invite.note).font(.caption).foregroundStyle(NanoTheme.ink)
                                }
                                Text(inviteUsageText(invite))
                                    .font(.caption2)
                                    .foregroundStyle(NanoTheme.muted)
                                HStack(spacing: 8) {
                                    Button(L("复制邀请链接", "Copy link")) {
                                        UIPasteboard.general.string = invite.invite_url
                                        feedback = L("已复制邀请链接。", "Invite link copied.")
                                    }
                                    .buttonStyle(.crewdenChipAccent)
                                    if invite.status == "active" {
                                        Button(L("撤销", "Revoke"), role: .destructive) {
                                            revokeTarget = invite
                                        }
                                        .buttonStyle(.crewdenChipDestructive)
                                        .disabled(changing)
                                    }
                                }
                                .padding(.top, 2)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 10)
                        }
                    }
                }
            }
        }
        .navigationTitle(L("公司成员", "Company members"))
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .task {
            if user.is_company_admin {
                async let m: () = load()
                async let i: () = loadInvites()
                _ = await (m, i)
            }
        }
        .refreshable {
            if user.is_company_admin {
                async let m: () = load()
                async let i: () = loadInvites()
                _ = await (m, i)
            }
        }
        .confirmationDialog(L("停用成员？", "Suspend member?"), isPresented: Binding(get: { suspendTarget != nil }, set: { if !$0 { suspendTarget = nil } }), titleVisibility: .visible, presenting: suspendTarget) { target in
            Button(L("确认停用", "Confirm suspension"), role: .destructive) { Task { await change(target, approve: false) } }
            Button(L("取消", "Cancel"), role: .cancel) { suspendTarget = nil }
        } message: { target in
            Text(L("停用 \(target.name) 将撤销其登录与 \(target.node_count) 台设备、\(target.agent_count) 个 Agent 的接入。历史和配置会保留；设备不会关机或转交他人。", "Suspending \(target.name) revokes account access and access for \(target.node_count) devices and \(target.agent_count) agents. History and settings are retained. Devices are not shut down or transferred."))
        }
        .confirmationDialog(L("撤销此注册邀请码？", "Revoke this invite code?"), isPresented: Binding(get: { revokeTarget != nil }, set: { if !$0 { revokeTarget = nil } }), titleVisibility: .visible, presenting: revokeTarget) { invite in
            Button(L("确认撤销", "Confirm revoke"), role: .destructive) {
                revokeTarget = nil
                Task { await revokeInvite(invite) }
            }
            Button(L("取消", "Cancel"), role: .cancel) { revokeTarget = nil }
        } message: { invite in
            Text(L("撤销后，邀请码 \(invite.code) 将立即失效，无法用于新成员注册。", "Revoking \(invite.code) immediately disables it for new registrations."))
        }
        .sheet(isPresented: Binding(get: { generatedReset != nil }, set: { if !$0 { generatedReset = nil } })) {
            if let current = generatedReset {
                NavigationStack {
                    CrewdenFormPage {
                        CrewdenSection(contentPadding: EdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)) {
                            VStack(alignment: .leading, spacing: 12) {
                                Text(L("已为 \(current.member.name)（@\(current.member.username)）生成 15 分钟内有效的一次性密码重置链接。请私密发送给本人，链接关闭后不可再次查看。", "Generated a one-time password reset link for \(current.member.name) (@\(current.member.username)), valid for 15 minutes. Share it privately; it will not be shown again once closed."))
                                    .font(.caption)
                                    .foregroundStyle(NanoTheme.muted)
                                Text(current.reply.reset_url)
                                    .font(.caption.monospaced())
                                    .textSelection(.enabled)
                                    .padding(10)
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                Button(resetLinkCopied ? L("已复制重置链接", "Reset link copied") : L("复制重置链接", "Copy reset link")) {
                                    UIPasteboard.general.string = current.reply.reset_url
                                    resetLinkCopied = true
                                    feedback = L("已复制重置链接。", "Reset link copied.")
                                }
                                .buttonStyle(.crewdenPrimaryFull)
                                if resetLinkCopied {
                                    CrewdenFeedbackBanner(notice: L("已复制到剪贴板，可粘贴发送给成员。", "Copied to clipboard. Share it privately with the member."))
                                }
                            }
                        }
                    }
                    .navigationTitle(L("密码重置链接", "Password reset link"))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button(L("完成", "Done")) {
                                resetLinkCopied = false
                                generatedReset = nil
                            }
                        }
                    }
                }
                .presentationDetents([.medium, .large])
            }
        }
        .sheet(isPresented: $createInvitePresented) {
            CreateInviteSheet(client: client) { created in
                createInvitePresented = false
                invites.insert(created, at: 0)
                UIPasteboard.general.string = created.invite_url
                feedback = L("邀请码 \(created.code) 已创建，邀请链接已复制。", "Invite \(created.code) created and link copied.")
            }
        }
    }

    private func inviteStatusLabel(_ status: String) -> String {
        switch status {
        case "active": return L("可用", "Active")
        case "exhausted": return L("已用完", "Exhausted")
        case "expired": return L("已过期", "Expired")
        case "revoked": return L("已撤销", "Revoked")
        default: return status
        }
    }

    private func inviteUsageText(_ invite: IMInviteCodeItem) -> String {
        let usage = invite.max_uses.map { "\(invite.use_count) / \($0)" } ?? "\(invite.use_count) / ∞"
        if let exp = invite.expires_at {
            let formatted = formatInviteExpiry(exp)
            return L("已用 \(usage) · 过期 \(formatted)", "Used \(usage) · Expires \(formatted)")
        }
        return L("已用 \(usage) · 永不过期", "Used \(usage) · No expiry")
    }

    private func formatInviteExpiry(_ iso: String) -> String {
        guard let date = nanoDate(iso) else { return iso }
        let appLocale = Locale(identifier: (UserDefaults.standard.string(forKey: "nano.locale") ?? "zh").hasPrefix("zh") ? "zh_Hans" : "en")
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: appLocale))
    }

    @MainActor private func load(more: Bool = false) async {
        guard user.is_company_admin, !loading else { return }
        loading = true; error = nil
        defer { loading = false }
        do {
            let result = try await client.settingsMembers(cursor: more ? (cursor ?? "") : "")
            try Task.checkCancellation()
            if more {
                let existing = Set(members.map(\.id))
                members += result.members.filter { !existing.contains($0.id) }
            } else { members = result.members }
            cursor = result.next_cursor; loaded = true
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func loadInvites() async {
        guard user.is_company_admin, !invitesLoading else { return }
        invitesLoading = true
        defer { invitesLoading = false }
        do {
            invites = try await client.companyInvites()
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func change(_ member: SettingsMember, approve: Bool) async {
        guard user.is_company_admin, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            let updated = try await client.changeSettingsMember(member.id, approve: approve)
            try Task.checkCancellation()
            if let index = members.firstIndex(where: { $0.id == updated.id }) { members[index].membership_status = updated.membership_status }
            suspendTarget = nil
            feedback = approve ? L("已批准 \(member.name) 加入公司。", "Approved \(member.name)’s membership.") : L("已停用 \(member.name)。", "Suspended \(member.name).")
            if member.id == user.id { onAccountUpdated() }
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func generateResetLink(for member: SettingsMember) async {
        guard user.is_company_admin, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            let reply = try await client.createMemberResetLink(userID: member.id)
            resetLinkCopied = false
            generatedReset = (member, reply)
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func revokeInvite(_ invite: IMInviteCodeItem) async {
        guard user.is_company_admin, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            let updated = try await client.revokeCompanyInvite(id: invite.id)
            if let idx = invites.firstIndex(where: { $0.id == updated.id }) { invites[idx] = updated }
            feedback = L("已撤销邀请码 \(invite.code)。", "Revoked invite \(invite.code).")
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
}

private struct CreateInviteSheet: View {
    let client: IMClient
    let onCreated: (IMInviteCodeItem) -> Void
    @Environment(\.dismiss) private var dismiss

    @State private var note = ""
    @State private var maxUsesText = ""
    @State private var expiresHoursText = "168"
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            CrewdenFormPage {
                CrewdenFeedbackBanner(error: error)
                CrewdenSection(L("邀请码设置", "Invite settings")) {
                    CrewdenFieldRow(label: L("备注（可选）", "Note (optional)"), prompt: L("例如：给设计团队", "e.g. For design team"), text: $note)
                    CrewdenDivider()
                    CrewdenFieldRow(label: L("最大使用次数", "Max uses"), prompt: L("留空不限", "Blank = unlimited"), text: $maxUsesText, keyboardType: .numberPad)
                    CrewdenDivider()
                    CrewdenFieldRow(label: L("有效期（小时）", "Expires in hours"), prompt: L("留空永不过期", "Blank = never"), text: $expiresHoursText, keyboardType: .numberPad)
                }
                Button(busy ? L("创建中…", "Creating…") : L("创建邀请码", "Create invite code")) {
                    Task { await submit() }
                }
                .buttonStyle(.crewdenPrimaryFull)
                .disabled(busy)
            }
            .navigationTitle(L("创建注册邀请码", "Create invite code"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("取消", "Cancel")) { dismiss() }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? L("创建中…", "Creating…") : L("创建", "Create")) {
                        Task { await submit() }
                    }
                    .disabled(busy)
                }
            }
        }
        .interactiveDismissDisabled(busy)
        .presentationDetents([.large])
    }

    @MainActor private func submit() async {
        error = nil
        let rawMaxUses = maxUsesText.trimmingCharacters(in: .whitespacesAndNewlines)
        let maxUses: Int?
        if rawMaxUses.isEmpty {
            maxUses = nil
        } else if let parsed = Int(rawMaxUses), parsed > 0 {
            maxUses = parsed
        } else {
            error = L("最大使用次数必须为大于 0 的整数，或留空表示不限。", "Max uses must be a positive integer, or blank for unlimited.")
            return
        }
        let rawHours = expiresHoursText.trimmingCharacters(in: .whitespacesAndNewlines)
        let expiresInHours: Int?
        if rawHours.isEmpty {
            expiresInHours = nil
        } else if let parsed = Int(rawHours), parsed > 0 {
            expiresInHours = parsed
        } else {
            error = L("有效期（小时）必须为大于 0 的整数，或留空表示永不过期。", "Expiry hours must be a positive integer, or blank for no expiry.")
            return
        }
        busy = true
        defer { busy = false }
        do {
            let created = try await client.createCompanyInvite(
                note: note,
                maxUses: maxUses,
                expiresInHours: expiresInHours
            )
            onCreated(created)
        } catch {
            self.error = settingsError(error)
        }
    }
}
