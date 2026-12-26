import SwiftUI

/// Administrator-only team attachment storage capacity screen (formerly system policies).
struct SettingsPoliciesView: View {
    let client: IMClient
    let isAdmin: Bool
    @State private var capacity: SettingsCapacity?
    @State private var capacityError: String?
    @State private var capacityLoading = false

    var body: some View {
        CrewdenFormPage {
            if !isAdmin {
                CrewdenSection {
                    CrewdenRow(
                        L("仅管理员可查看", "Administrators only"),
                        subtitle: L("仅团队管理员可查看存储容量。", "Only team administrators can view storage capacity."),
                        symbol: "lock.fill",
                        tone: .neutral
                    )
                }
            } else {
                CrewdenSection(
                    L("附件容量", "Attachment capacity"),
                    footer: L("已用与预留均计入容量限制。预留代表进行中的上传。", "Stored and reserved bytes both count toward capacity. Reserved space represents uploads in progress.")
                ) {
                    if let capacityError {
                        CrewdenFeedbackBanner(error: capacityError).padding(14)
                        CrewdenDivider()
                    }
                    if capacityLoading && capacity == nil {
                        HStack(spacing: 8) {
                            ProgressView().controlSize(.small).tint(NanoTheme.accent)
                            Text(L("加载容量…", "Loading capacity…")).font(.caption).foregroundStyle(NanoTheme.muted)
                        }
                        .padding(14)
                    }
                    if let capacity {
                        capacityRow(capacity.service, name: L("整个服务", "Entire service"))
                        ForEach(capacity.owners, id: \.owner_id) { usage in
                            CrewdenDivider()
                            capacityRow(usage, name: usage.display_name ?? usage.username ?? usage.owner_id ?? L("未知账号", "Unknown account"))
                        }
                    }
                    CrewdenDivider()
                    Button(L("刷新容量", "Refresh capacity")) { Task { await loadCapacity() } }
                        .buttonStyle(.crewdenSecondaryFull)
                        .disabled(capacityLoading)
                        .padding(14)
                }
            }
        }
        .navigationTitle(L("存储容量", "Storage capacity"))
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .task { if isAdmin { await loadCapacity() } }
    }

    private func capacityRow(_ value: SettingsCapacity.Usage, name: String) -> some View {
        let usedFraction = value.limit_bytes > 0 ? min(1.0, Double(value.used_bytes + value.reserved_bytes) / Double(value.limit_bytes)) : 0
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(name).font(.subheadline.weight(.semibold))
                if let username = value.username { Text("@" + username).font(.caption).foregroundStyle(NanoTheme.muted) }
                Spacer()
                if value.full {
                    CrewdenStatusPill(text: L("容量已满", "Full"), tone: .warm)
                }
            }
            ProgressView(value: usedFraction)
                .tint(value.full ? .orange : NanoTheme.accent)
            HStack {
                Text(L("已用 \(bytes(value.used_bytes)) · 预留 \(bytes(value.reserved_bytes))", "Used \(bytes(value.used_bytes)) · Reserved \(bytes(value.reserved_bytes))"))
                Spacer()
                Text(L("上限 \(bytes(value.limit_bytes))", "Limit \(bytes(value.limit_bytes))"))
            }
            .font(.caption2)
            .foregroundStyle(NanoTheme.muted)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
    }

    private func bytes(_ count: Int64) -> String { String(format: "%.1f MiB", Double(count) / 1_048_576) }

    @MainActor private func loadCapacity() async {
        guard isAdmin, !capacityLoading else { return }
        capacityLoading = true; capacityError = nil
        defer { capacityLoading = false }
        do {
            let value = try await client.settingsCapacity()
            try Task.checkCancellation()
            capacity = value
        } catch is CancellationError {} catch {
            capacity = nil
            capacityError = settingsError(error)
        }
    }
}
