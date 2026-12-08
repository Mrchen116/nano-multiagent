import SwiftUI

struct SettingsPoliciesView: View {
    let client: IMClient
    let isAdmin: Bool
    @State private var saved: SettingsPolicy?
    @State private var draft: SettingsPolicy?
    @State private var capacity: SettingsCapacity?
    @State private var error: String?
    @State private var capacityError: String?
    @State private var success: String?
    @State private var saving = false
    @State private var capacityLoading = false
    @FocusState private var focusedField: String?

    var body: some View {
        CrewdenFormPage {
            if let draft {
                CrewdenFeedbackBanner(error: error, notice: success)
                if !isAdmin {
                    CrewdenSection {
                        CrewdenRow(
                            L("只读模式", "Read-only"),
                            subtitle: L("仅管理员可修改，当前为只读。", "Only administrators can edit. These settings are read-only."),
                            symbol: "lock.fill",
                            tone: .neutral
                        )
                    }
                }
                CrewdenSection(L("模型与审计", "Model and audit")) {
                    CrewdenFieldRow(
                        label: L("默认模型", "Default model"),
                        prompt: L("模型 ID", "Model ID"),
                        text: stringField(\.default_model),
                        monospaced: true,
                        autocapitalization: .never,
                        autocorrectionDisabled: true,
                        disabled: !isAdmin || saving
                    )
                    CrewdenDivider()
                    VStack(alignment: .leading, spacing: 8) {
                        Text(L("审计级别", "Audit level"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(NanoTheme.muted)
                        CrewdenSegmentControl(
                            options: [
                                CrewdenSegmentOption(value: "off", title: L("关闭", "Off")),
                                CrewdenSegmentOption(value: "basic", title: L("基本", "Basic")),
                                CrewdenSegmentOption(value: "strict", title: L("严格", "Strict")),
                            ],
                            selection: stringField(\.audit_level),
                            disabled: !isAdmin || saving
                        )
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 10)
                }

                CrewdenSection(
                    L("运行与存储限制", "Runtime and storage limits"),
                    footer: L("所有数值必须为大于零的整数。", "All numeric values must be positive integers.")
                ) {
                    integerField(L("每轮最大步数", "Maximum turns per run"), id: "max_turn_per_run", keyPath: \.max_turn_per_run)
                    CrewdenDivider()
                    integerField(L("每分钟请求限制", "Requests per minute"), id: "rate_limit_per_min", keyPath: \.rate_limit_per_min)
                    CrewdenDivider()
                    integerField(L("单附件大小上限（MB）", "Attachment size limit (MB)"), id: "max_attachment_size_mb", keyPath: \.max_attachment_size_mb)
                    CrewdenDivider()
                    integerField(L("保留天数", "Retention days"), id: "retention_days", keyPath: \.retention_days)
                }
                .disabled(!isAdmin || saving)
            } else {
                if let error {
                    CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                        Task { await load() }
                    }
                } else {
                    CrewdenLoadingCard(title: L("正在加载系统策略…", "Loading system policies…"))
                }
            }

            if isAdmin {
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
        } footer: {
            if isAdmin, let draft {
                CrewdenSaveBar(
                    dirty: draft != saved,
                    canSave: draft.valid,
                    busy: saving,
                    onDiscard: { self.draft = saved; error = nil; success = nil },
                    onSave: { Task { await save() } }
                )
            }
        }
        .navigationTitle(L("系统策略", "System policies"))
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .nanoUnsavedChanges(isAdmin && draft != saved)
        .toolbar {
            if isAdmin {
                ToolbarItem(placement: .confirmationAction) {
                    Button(saving ? L("保存中…", "Saving…") : L("保存", "Save")) {
                        focusedField = nil
                        Task { await save() }
                    }
                        .fontWeight(.semibold)
                        .disabled(saving || draft == saved || draft?.valid != true)
                }
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button(L("完成", "Done")) { focusedField = nil }
            }
        }
        .task { await load() }
        .task { if isAdmin { await loadCapacity() } }
    }
    private func stringField(_ keyPath: WritableKeyPath<SettingsPolicy, String>) -> Binding<String> {
        Binding(get: { draft?[keyPath: keyPath] ?? "" }, set: { draft?[keyPath: keyPath] = $0; success = nil })
    }
    private func integerField(_ label: String, id: String, keyPath: WritableKeyPath<SettingsPolicy, Int>) -> some View {
        // Live String-backed binding so .numberPad updates draft on every keystroke without requiring a Return key.
        let binding = Binding<String>(
            get: {
                guard let value = draft?[keyPath: keyPath] else { return "" }
                return value > 0 ? String(value) : ""
            },
            set: { next in
                let digits = next.filter(\.isNumber)
                draft?[keyPath: keyPath] = Int(digits) ?? 0
                success = nil
            }
        )
        return VStack(alignment: .leading, spacing: 5) {
            Text(label).font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
            TextField(label, text: binding)
                .font(.subheadline)
                .keyboardType(.numberPad)
                .focused($focusedField, equals: id)
                .accessibilityLabel(label)
                .padding(.horizontal, 11)
                .padding(.vertical, 8)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .strokeBorder(NanoTheme.border, lineWidth: 1)
                }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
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
    @MainActor private func load() async {
        error = nil
        do {
            let value = try await client.settingsPolicies()
            try Task.checkCancellation()
            saved = value; draft = value
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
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
    @MainActor private func save() async {
        guard isAdmin, let draft, draft.valid, !saving else { return }
        saving = true; error = nil; success = nil
        defer { saving = false }
        do {
            let value = try await client.saveSettingsPolicies(draft)
            try Task.checkCancellation()
            saved = value; self.draft = value; success = L("策略已保存", "Policies saved")
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
}
