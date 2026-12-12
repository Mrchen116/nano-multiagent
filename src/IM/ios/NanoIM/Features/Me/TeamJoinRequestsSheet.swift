import SwiftUI

struct TeamJoinRequestsSheet: View {
    let client: IMClient
    let user: AuthUser
    let refreshRevision: Int
    let accountUpdated: @MainActor () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var members: [SettingsMember] = []
    @State private var nextCursor: String?
    @State private var loading = false
    @State private var loadGeneration = 0
    @State private var loaded = false
    @State private var error: String?
    @State private var processing: Set<String> = []
    @State private var rowErrors: [String: String] = [:]

    var body: some View {
        NavigationStack {
            List {
                if user.canManageTeam {
                    if let error { ErrorNotice(message: error) }
                    ForEach(members) { member in
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 10) {
                                AvatarView(id: .member(member), size: 40)
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(member.name).font(.headline)
                                    Text("@" + member.username).font(.caption).foregroundStyle(.secondary)
                                }
                                Spacer()
                            }
                            if let failure = rowErrors[member.id] { ErrorNotice(message: failure) }
                            HStack {
                                Button(L("批准", "Approve")) { Task { await review(member, approve: true) } }
                                    .buttonStyle(.crewdenChipAccent)
                                Button(L("拒绝", "Reject")) { Task { await review(member, approve: false) } }
                                    .buttonStyle(.crewdenChip)
                            }.disabled(processing.contains(member.id))
                        }.padding(.vertical, 6)
                    }
                    if loading { ProgressView() }
                    if loaded && members.isEmpty { Text(L("没有待处理的申请", "No pending requests")).foregroundStyle(.secondary) }
                    if nextCursor != nil {
                        Button(L("加载更多申请", "Load more requests")) { Task { await load(more: true) } }.disabled(loading)
                    }
                    NavigationLink(L("团队成员管理", "Manage team members")) {
                        SettingsCompanyView(client: client, user: user, onAccountUpdated: accountUpdated)
                    }
                } else {
                    Text(L("仅团队所有者或管理员可处理申请", "Only owners and administrators can review requests"))
                }
            }
            .navigationTitle(L("加入申请", "Join requests"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(L("完成", "Done")) { dismiss() } } }
            .task(id: refreshRevision) { await load() }
            .refreshable { await load() }
        }.presentationDetents([.medium, .large])
    }

    @MainActor private func load(more: Bool = false) async {
        guard user.canManageTeam, !more || !loading else { return }
        loadGeneration += 1
        let generation = loadGeneration
        loading = true; error = nil
        defer { if generation == loadGeneration { loading = false } }
        do {
            let page = try await client.settingsMembers(cursor: more ? (nextCursor ?? "") : "", status: "pending")
            try Task.checkCancellation()
            guard generation == loadGeneration else { return }
            if more {
                let existing = Set(members.map(\.id))
                members += page.members.filter { !existing.contains($0.id) }
            } else { members = page.members }
            nextCursor = page.next_cursor; loaded = true
        } catch is CancellationError {} catch { if generation == loadGeneration { self.error = settingsError(error) } }
    }

    @MainActor private func review(_ member: SettingsMember, approve: Bool) async {
        guard user.canManageTeam, !processing.contains(member.id) else { return }
        processing.insert(member.id); rowErrors[member.id] = nil
        defer { processing.remove(member.id) }
        do {
            _ = try await client.reviewJoinRequest(member.id, approve: approve)
            members.removeAll { $0.id == member.id }
            accountUpdated()
            await load()
        } catch { rowErrors[member.id] = settingsError(error) }
    }
}

struct TeamInviteEntrySheet: View {
    let submit: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var input = ""
    var body: some View {
        NavigationStack {
            CrewdenFormPage {
                CrewdenSection(L("邀请链接", "Invitation link")) {
                    TextField("https://team.example.com/register?invite=…", text: $input)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                        .padding(14)
                }
                Button(L("继续", "Continue")) { submit(input) }
                    .buttonStyle(.crewdenPrimaryFull)
                    .disabled(input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }.navigationTitle(L("加入团队", "Join a team")).navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { dismiss() } } }
        }.presentationDetents([.medium])
    }
}
