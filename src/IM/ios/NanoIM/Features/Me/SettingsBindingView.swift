import SwiftUI

struct SettingsBindingView: View {
    let client: IMClient
    let user: AuthUser
    let onAccountUpdated: @MainActor () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var link = ""
    @State private var token = ""
    @State private var binding: SettingsBinding?
    @State private var error: String?
    @State private var busy = false
    @State private var cancelled = false
    @State private var visible = false
    @State private var confirmDecline = false
    @State private var acceptanceUncertain = false
    private var waiting: Bool { binding?.state == "awaiting_local_confirmation" }
    private var committed: Bool { binding?.state == "committed" }

    var body: some View {
        CrewdenFormPage {
            CrewdenSection(
                L("接收账号", "Receiving account"),
                footer: L("请核对接收账号。如需切换，可在「我的」的设置中退出登录。", "Check the receiving account before accepting. To use another account, sign out in Me → Settings.")
            ) {
                CrewdenRow(user.display_name, subtitle: "@" + user.username, symbol: "person.crop.circle", tone: .brand)
            }

            if binding == nil && !cancelled {
                CrewdenSection(
                    L("绑定链接", "Binding link"),
                    footer: L("粘贴电脑上生成的绑定链接。请勿把链接发到聊天中。", "Paste the link from your computer. Keep it out of chats.")
                ) {
                    CrewdenFieldRow(
                        label: L("完整绑定链接", "Full binding link"),
                        prompt: L("粘贴完整绑定链接", "Paste the full binding link"),
                        text: $link,
                        monospaced: true,
                        autocapitalization: .never,
                        autocorrectionDisabled: true,
                        keyboardType: .URL
                    )
                    .privacySensitive()
                    CrewdenDivider()
                    Button(busy ? L("检查中…", "Checking…") : L("检查设备", "Inspect device")) { Task { await inspectLink() } }
                        .buttonStyle(.crewdenPrimaryFull)
                        .disabled(busy || link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        .padding(14)
                }
            }

            CrewdenFeedbackBanner(error: error)

            if let binding {
                CrewdenSection(L("确认设备", "Confirm device")) {
                    CrewdenKeyValueRow(label: L("设备", "Device"), value: binding.node_name)
                    CrewdenDivider()
                    CrewdenKeyValueRow(label: L("设备 ID", "Device ID"), value: binding.node_id, monospaced: true, selectable: true)
                    CrewdenDivider()
                    if binding.agents.isEmpty {
                        CrewdenKeyValueRow(label: "Agents", value: L("尚无 Agent", "No agents"))
                    } else {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Agents").font(.caption.weight(.medium)).foregroundStyle(NanoTheme.muted)
                            ForEach(binding.agents, id: \.self) {
                                Text($0).font(.footnote.monospaced()).foregroundStyle(NanoTheme.ink)
                            }
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                    }
                }

                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 14, trailing: 14)) {
                    VStack(alignment: .leading, spacing: 10) {
                        if committed {
                            Label(L("设备绑定已完成", "Device binding completed"), systemImage: "checkmark.circle.fill")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(NanoTheme.successText)
                        } else if waiting {
                            Label(L("已接受，等待设备端确认", "Accepted, waiting for device confirmation"), systemImage: "clock")
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(NanoTheme.warmText)
                            Text(L("请回到发起绑定的设备完成确认。此步骤完成前，设备尚未转交给当前账号。", "Complete confirmation on the device where binding started. Ownership has not transferred yet."))
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                                .fixedSize(horizontal: false, vertical: true)
                        } else if binding.state == "awaiting_account" {
                            Button(busy ? L("提交中…", "Submitting…") : L("接受绑定", "Accept binding")) { Task { await accept() } }
                                .buttonStyle(.crewdenPrimaryFull)
                                .disabled(busy || acceptanceUncertain)
                        } else {
                            Text(L("当前绑定状态：", "Current binding state: ") + bindingStateLabel(binding.state))
                                .font(.subheadline)
                                .foregroundStyle(NanoTheme.muted)
                        }
                        if !committed {
                            HStack(spacing: 8) {
                                Button(L("刷新状态", "Refresh status")) { Task { await inspectToken() } }
                                    .buttonStyle(.crewdenSecondaryFull)
                                    .disabled(busy)
                                Button(L("拒绝绑定", "Decline binding"), role: .destructive) { confirmDecline = true }
                                    .buttonStyle(.crewdenDestructiveFull)
                                    .disabled(busy)
                            }
                        }
                    }
                }
            }

            if cancelled {
                CrewdenFeedbackBanner(notice: L("已拒绝绑定，设备归属未改变。", "Binding declined. Device ownership is unchanged."))
            }
            if cancelled || committed {
                Button(L("绑定另一台设备", "Bind another device")) { clearFlow() }
                    .buttonStyle(.crewdenSecondaryFull)
            }
        }
        .navigationTitle(L("绑定设备", "Bind a device"))
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .onAppear { visible = true }
        .onDisappear { visible = false; link = ""; token = ""; binding = nil }
        .task(id: waiting && visible && scenePhase == .active) {
            guard waiting && visible && scenePhase == .active else { return }
            repeat {
                do { try await Task.sleep(for: .seconds(error == nil ? 2 : 5)) } catch { return }
                await inspectToken()
            } while waiting && !Task.isCancelled
        }
        .confirmationDialog(L("拒绝这次设备绑定？", "Decline this device binding?"), isPresented: $confirmDecline, titleVisibility: .visible) {
            Button(L("拒绝绑定", "Decline binding"), role: .destructive) { Task { await decline() } }
            Button(L("取消", "Cancel"), role: .cancel) {}
        }
    }
    private func bindingStateLabel(_ state: String) -> String {
        switch state {
        case "awaiting_account": return L("等待账号确认", "Awaiting account confirmation")
        case "awaiting_local_confirmation": return L("等待设备确认", "Awaiting device confirmation")
        case "committed": return L("已完成", "Completed")
        case "cancelled": return L("已取消", "Cancelled")
        case "expired": return L("已过期", "Expired")
        default: return state
        }
    }
    private func clearFlow() { link = ""; token = ""; binding = nil; cancelled = false; error = nil; acceptanceUncertain = false }
    @MainActor private func inspectLink() async {
        error = nil
        do {
            token = try SettingsBindingLink.token(from: link, server: await client.serverURL())
            link = ""
            await inspectToken()
        } catch {
            // Never expose parser input or token-bearing URLs in errors.
            self.error = L("请输入当前 IM 服务提供的完整绑定链接（/bind/confirm#token=…）。", "Enter the complete binding link from this IM service (/bind/confirm#token=…).")
        }
    }
    @MainActor private func inspectToken() async {
        guard !token.isEmpty, !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            let result = try await client.inspectSettingsBinding(token: token)
            try Task.checkCancellation()
            guard visible, !token.isEmpty else { return }
            binding = result; acceptanceUncertain = false
            if result.state == "committed" { token = ""; onAccountUpdated() }
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
    @MainActor private func accept() async {
        guard !token.isEmpty, !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            let result = try await client.acceptSettingsBinding(token: token)
            guard visible, !token.isEmpty else { return }
            binding = result; acceptanceUncertain = false
            if result.state == "committed" { token = ""; onAccountUpdated() }
        } catch is CancellationError {} catch {
            acceptanceUncertain = true
            self.error = L("接受结果尚未确认。请刷新状态后再决定下一步。", "Acceptance is not confirmed. Refresh the status before taking another action.") + " " + settingsError(error)
        }
    }
    @MainActor private func decline() async {
        guard !token.isEmpty, !busy else { return }
        busy = true; error = nil
        defer { busy = false }
        do {
            let result = try await client.declineSettingsBinding(token: token)
            guard visible else { return }
            if result.state == "cancelled" { clearFlow(); cancelled = true }
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
}
