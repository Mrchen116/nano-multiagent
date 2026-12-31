import SwiftUI
import UIKit

struct SettingsCompanyView: View {
    let client: IMClient
    let user: AuthUser
    let onAccountUpdated: @MainActor () -> Void
    @State private var members: [SettingsMember] = []
    @State private var invites: [IMInviteCodeItem] = []
    @State private var protectedInvites: [IMProtectedInvite] = []
    @State private var protectedRevokeTarget: IMProtectedInvite?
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
    @State private var teamSettings: IMTeamSettings?
    @State private var teamName = ""
    @State private var publicApplication = false

    var body: some View {
        CrewdenFormPage {
            if !user.canManageTeam {
                CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                    VStack(spacing: 8) {
                        CrewdenIconBadge(symbol: "person.crop.circle.badge.exclamationmark", tone: .warm, size: 42)
                        Text(L("仅团队管理员可管理成员", "Administrator access required")).font(.headline)
                        Text(L("普通成员不能查看准入列表、批准或停用他人。", "Members cannot view admission records, approve or suspend other accounts."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                    }
                    .frame(maxWidth: .infinity)
                }
            } else {
                CrewdenFeedbackBanner(error: error, notice: feedback)

                if teamSettings != nil {
                    CrewdenSection(L("团队设置", "Team settings")) {
                        CrewdenFieldRow(label: L("团队名称", "Team name"), prompt: L("团队名称", "Team name"), text: $teamName)
                        CrewdenDivider()
                        Toggle(L("允许公开申请加入", "Allow public join requests"), isOn: $publicApplication)
                            .tint(NanoTheme.toggleOn).padding(.horizontal, 14).padding(.vertical, 12)
                        Button(L("保存团队设置", "Save team settings")) { Task { await saveTeamSettings() } }
                            .buttonStyle(.crewdenSecondaryFull)
                            .padding(12)
                            .disabled(changing || teamName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                                      || (teamName == teamSettings?.name && publicApplication == teamSettings?.public_application_enabled))
                    }
                }
                inviteSection
                if !protectedInvites.isEmpty { protectedSection }

                Text(L("批准后成员可使用团队功能。停用将立即撤销其客户端与名下设备接入，保留历史和配置。", "Approval grants team access. Suspension immediately revokes the member’s clients and devices while retaining history and settings."))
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
                                        Text("@\(member.username) · \(settingsTeamRole(member.team_role))")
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

                                        if member.membership_status == "active" && member.team_role != "owner" && member.id != user.id {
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
            }
        }
        .navigationTitle(L("团队成员", "Team members"))
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .task {
            if user.canManageTeam {
                async let m: () = load()
                async let i: () = loadInvites()
                async let t: () = loadTeamSettings()
                _ = await (m, i, t)
            }
        }
        .refreshable {
            if user.canManageTeam {
                async let m: () = load()
                async let i: () = loadInvites()
                async let t: () = loadTeamSettings()
                _ = await (m, i, t)
            }
        }
        .confirmationDialog(L("停用成员？", "Suspend member?"), isPresented: Binding(get: { suspendTarget != nil }, set: { if !$0 { suspendTarget = nil } }), titleVisibility: .visible, presenting: suspendTarget) { target in
            Button(L("确认停用", "Confirm suspension"), role: .destructive) { Task { await change(target, approve: false) } }
            Button(L("取消", "Cancel"), role: .cancel) { suspendTarget = nil }
        } message: { target in
            Text(L("停用 \(target.name) 将撤销其登录与 \(target.node_count) 台设备、\(target.agent_count) 个 Agent 的接入。历史和配置会保留；设备不会关机或转交他人。", "Suspending \(target.name) revokes account access and access for \(target.node_count) devices and \(target.agent_count) agents. History and settings are retained. Devices are not shut down or transferred."))
        }
        .confirmationDialog(L("撤销这份邀请？", "Revoke this invite?"), isPresented: Binding(
            get: { protectedRevokeTarget != nil }, set: { if !$0 { protectedRevokeTarget = nil } }
        ), titleVisibility: .visible, presenting: protectedRevokeTarget) { invite in
            Button(L("撤销", "Revoke"), role: .destructive) { Task { await handleProtected(invite, claim: false) } }
            Button(L("取消", "Cancel"), role: .cancel) {}
        } message: { invite in
            Text(invite.note.isEmpty ? formatInviteExpiry(invite.created_at) : invite.note)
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
        let appLocale = Locale(identifier: currentAppLocale().hasPrefix("zh") ? "zh_Hans" : "en")
        return date.formatted(Date.FormatStyle(date: .abbreviated, time: .shortened, locale: appLocale))
    }

    @MainActor private func loadTeamSettings() async {
        do {
            let settings = try await client.teamSettings()
            try Task.checkCancellation()
            teamSettings = settings
            teamName = settings.name
            publicApplication = settings.public_application_enabled
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func saveTeamSettings() async {
        guard user.canManageTeam, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            let saved = try await client.saveTeamSettings(.init(name: teamName.trimmingCharacters(in: .whitespacesAndNewlines),
                                                               public_application_enabled: publicApplication))
            teamSettings = saved; teamName = saved.name; publicApplication = saved.public_application_enabled
            feedback = L("团队设置已保存", "Team settings saved")
            onAccountUpdated()
        } catch { self.error = settingsError(error) }
    }

    @MainActor private func load(more: Bool = false) async {
        guard user.canManageTeam, !loading else { return }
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
        guard user.canManageTeam, !invitesLoading else { return }
        invitesLoading = true
        defer { invitesLoading = false }
        do {
            invites = try await client.companyInvites()
            protectedInvites = try await client.protectedInvites()
        } catch let error as APIError where error.status == 404 {
            protectedInvites = []
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func change(_ member: SettingsMember, approve: Bool) async {
        guard user.canManageTeam, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            let updated = try await client.changeSettingsMember(member.id, approve: approve)
            try Task.checkCancellation()
            if let index = members.firstIndex(where: { $0.id == updated.id }) { members[index].membership_status = updated.membership_status }
            suspendTarget = nil
            feedback = approve ? L("已批准 \(member.name) 加入团队。", "Approved \(member.name)’s membership.") : L("已停用 \(member.name)。", "Suspended \(member.name).")
            if member.id == user.id { onAccountUpdated() }
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func generateResetLink(for member: SettingsMember) async {
        guard user.canManageTeam, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            let reply = try await client.createMemberResetLink(userID: member.id)
            resetLinkCopied = false
            generatedReset = (member, reply)
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    private var protectedSection: some View {
        CrewdenSection(L("个人助手创建的邀请", "Invitations created by personal assistants")) {
            Text(L("只有发起人能领取链接，团队管理员均可撤销。", "Only the requester can copy a link. Any team administrator can revoke it."))
                .font(.caption).foregroundStyle(NanoTheme.muted).padding(12)
            ForEach(protectedInvites) { invite in
                CrewdenDivider()
                VStack(alignment: .leading, spacing: 8) {
                    Text(invite.note.isEmpty ? formatInviteExpiry(invite.created_at) : invite.note).font(.subheadline.weight(.semibold))
                    let usage = "\(invite.use_count) / " + (invite.max_uses.map(String.init) ?? "∞")
                    let expiry = invite.expires_at.map { L("到期 ", "Expires ") + formatInviteExpiry($0) } ?? L("长期有效", "Never expires")
                    Text(inviteStatusLabel(invite.status) + " · " + usage + " · " + expiry)
                        .font(.caption).foregroundStyle(NanoTheme.muted)
                    if invite.status == "active" {
                        if invite.can_claim {
                            Button(L("领取并复制", "Claim and copy")) { Task { await handleProtected(invite, claim: true) } }
                                .buttonStyle(.crewdenPrimaryFull)
                        }
                        Button(L("撤销", "Revoke")) { protectedRevokeTarget = invite }
                            .buttonStyle(.crewdenDestructiveFull)
                    }
                }.padding(12).disabled(changing)
            }
        }
    }

    @MainActor private func handleProtected(_ invite: IMProtectedInvite, claim: Bool) async {
        guard user.canManageTeam, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            if claim {
                let link = try await client.claimProtectedInvite(id: invite.id)
                try Task.checkCancellation()
                UIPasteboard.general.string = link
                feedback = L("已复制邀请链接。", "Invite link copied.")
            } else {
                let updated = try await client.revokeProtectedInvite(id: invite.id)
                if let index = protectedInvites.firstIndex(where: { $0.id == updated.id }) { protectedInvites[index] = updated }
                feedback = L("邀请已撤销。", "Invitation revoked.")
            }
        } catch is CancellationError {} catch {
            self.error = settingsError(error)
            await loadInvites()
        }
    }

    private var activeInvites: [IMInviteCodeItem] {
        invites.filter { $0.status == "active" }
    }

    private var primaryInvite: IMInviteCodeItem? {
        activeInvites.first(where: { $0.max_uses == nil && $0.expires_at == nil && $0.note.isEmpty }) ?? activeInvites.first
    }

    @ViewBuilder
    private var inviteSection: some View {
        let activeList = activeInvites
        CrewdenSection(L("邀请成员加入", "Invite teammates"), trailing: activeList.isEmpty ? nil : "\(activeList.count)") {
            VStack(alignment: .leading, spacing: 10) {
                Text(L("把邀请链接发给同事或朋友，对方点开即可直接注册加入（自动带入邀请码）。", "Share an invite link—teammates open it directly with the invite code pre-filled."))
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)

                if let primary = primaryInvite {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(primary.invite_url)
                            .font(.caption.monospaced())
                            .foregroundStyle(NanoTheme.ink)
                            .lineLimit(1)
                            .truncationMode(.middle)
                            .textSelection(.enabled)
                        HStack(spacing: 6) {
                            Text(L("邀请码 \(primary.code)", "Code \(primary.code)"))
                                .font(.caption2.weight(.semibold).monospaced())
                                .foregroundStyle(NanoTheme.accent)
                            if !primary.note.isEmpty {
                                Text("· \(primary.note)").font(.caption2).foregroundStyle(NanoTheme.ink)
                            }
                            Text("· \(inviteUsageText(primary))")
                                .font(.caption2)
                                .foregroundStyle(NanoTheme.muted)
                        }
                    }
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(NanoTheme.softAccent.opacity(0.45), in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                    Button {
                        UIPasteboard.general.string = primary.invite_url
                        feedback = L("已复制邀请链接。", "Invite link copied.")
                    } label: {
                        Label(L("复制邀请链接", "Copy invite link"), systemImage: "doc.on.doc")
                    }
                    .buttonStyle(.crewdenPrimaryFull)
                    .disabled(changing)
                } else {
                    Button {
                        Task { await quickCreateInvite(rotateFrom: nil) }
                    } label: {
                        Label(
                            changing ? L("正在生成链接…", "Generating link…") : L("一键生成并复制邀请链接", "Create & copy invite link"),
                            systemImage: "link.badge.plus"
                        )
                    }
                    .buttonStyle(.crewdenPrimaryFull)
                    .disabled(changing)
                }

                HStack(spacing: 12) {
                    Button {
                        error = nil; feedback = nil
                        createInvitePresented = true
                    } label: {
                        Label(L("创建限时 / 限次专属链接", "Link with expiry or limit"), systemImage: "plus")
                            .font(.caption.weight(.medium))
                    }
                    .disabled(changing)

                    Spacer()

                    if let primary = primaryInvite {
                        Button(L("换新链接", "Rotate")) {
                            Task { await quickCreateInvite(rotateFrom: primary) }
                        }
                        .font(.caption.weight(.medium))
                        .disabled(changing)

                        Button(L("停用", "Disable"), role: .destructive) {
                            revokeTarget = primary
                        }
                        .font(.caption.weight(.medium))
                        .disabled(changing)
                    }
                }
            }
            .padding(14)

            let extraActive = primaryInvite == nil ? [] : activeList.filter { $0.id != primaryInvite?.id }
            ForEach(extraActive) { invite in
                CrewdenDivider()
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        if !invite.note.isEmpty {
                            Text(invite.note).font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.ink)
                        }
                        Text(invite.code).font(.caption.weight(.bold).monospaced()).foregroundStyle(NanoTheme.muted)
                        Spacer()
                        CrewdenStatusPill(text: inviteStatusLabel(invite.status), tone: .success)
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
                        Button(L("停用", "Disable"), role: .destructive) {
                            revokeTarget = invite
                        }
                        .buttonStyle(.crewdenChipDestructive)
                        .disabled(changing)
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
            }
        }
    }

    @MainActor private func quickCreateInvite(rotateFrom: IMInviteCodeItem?) async {
        guard user.canManageTeam, !changing else { return }
        changing = true; error = nil; feedback = nil
        defer { changing = false }
        do {
            if let old = rotateFrom {
                let revoked = try await client.revokeCompanyInvite(id: old.id)
                if let idx = invites.firstIndex(where: { $0.id == revoked.id }) { invites[idx] = revoked }
            }
            let created = try await client.createCompanyInvite(note: "", maxUses: nil, expiresInHours: nil)
            invites.insert(created, at: 0)
            UIPasteboard.general.string = created.invite_url
            feedback = L("已生成并复制邀请链接。", "Invite link created and copied.")
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }

    @MainActor private func revokeInvite(_ invite: IMInviteCodeItem) async {
        guard user.canManageTeam, !changing else { return }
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
    @State private var maxUsesChoice = ""
    @State private var expiresHoursChoice = "168"
    @State private var busy = false
    @State private var error: String?

    var body: some View {
        NavigationStack {
            CrewdenFormPage {
                CrewdenFeedbackBanner(error: error)
                CrewdenSection(L("专属链接限制", "Link restrictions"), contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 12) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text(L("有效期", "Expires after")).font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.ink)
                            CrewdenSegmentControl(
                                options: [
                                    CrewdenSegmentOption(value: "", title: L("长期", "Never")),
                                    CrewdenSegmentOption(value: "168", title: L("7 天", "7d")),
                                    CrewdenSegmentOption(value: "24", title: L("24 小时", "24h")),
                                    CrewdenSegmentOption(value: "1", title: L("1 小时", "1h")),
                                ],
                                selection: $expiresHoursChoice,
                                disabled: busy
                            )
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            Text(L("可用人数", "Max people")).font(.caption.weight(.semibold)).foregroundStyle(NanoTheme.ink)
                            CrewdenSegmentControl(
                                options: [
                                    CrewdenSegmentOption(value: "", title: L("不限", "Unlimited")),
                                    CrewdenSegmentOption(value: "1", title: L("1 人", "1")),
                                    CrewdenSegmentOption(value: "5", title: L("5 人", "5")),
                                    CrewdenSegmentOption(value: "20", title: L("20 人", "20")),
                                ],
                                selection: $maxUsesChoice,
                                disabled: busy
                            )
                        }
                    }
                }
                CrewdenSection {
                    CrewdenFieldRow(label: L("备注（选填）", "Note (optional)"), prompt: L("例如：外部合作伙伴", "e.g. External partner"), text: $note)
                }
                Button(busy ? L("生成中…", "Generating…") : L("生成并复制专属链接", "Create & copy link")) {
                    Task { await submit() }
                }
                .buttonStyle(.crewdenPrimaryFull)
                .disabled(busy)
            }
            .navigationTitle(L("创建专属邀请链接", "Custom invite link"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("取消", "Cancel")) { dismiss() }.disabled(busy)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(busy ? L("生成中…", "Generating…") : L("生成", "Create")) {
                        Task { await submit() }
                    }
                    .disabled(busy)
                }
            }
        }
        .interactiveDismissDisabled(busy)
        .presentationDetents([.medium, .large])
    }

    @MainActor private func submit() async {
        error = nil
        let maxUses = maxUsesChoice.isEmpty ? nil : Int(maxUsesChoice)
        let expiresInHours = expiresHoursChoice.isEmpty ? nil : Int(expiresHoursChoice)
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
