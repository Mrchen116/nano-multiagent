import SwiftUI

private struct AgentChannelHost: IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlSettings]
    struct Node: Decodable, Sendable {
        let node_id: String?
        let state: String
    }
    let node: Node?
}

struct AgentChannelsView: View {
    let client: IMClient; let agentID: String
    @Environment(\.scenePhase) private var scenePhase
    @State private var channels: [AgentChannel] = []
    @State private var loaded = false
    @State private var onlineNodeID: String?
    @State private var error: String?
    @State private var busy = false
    @State private var adding = false
    @State private var editing: AgentChannel?
    @State private var deleting: AgentChannel?
    private var base: String { agentPath(agentID) + "/channels" }
    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                Task { await load() }
            }
            if !loaded {
                CrewdenLoadingCard(title: L("正在加载外部通道…", "Loading channels…"))
            }
            if loaded && onlineNodeID == nil && error == nil {
                Text(L("电脑离线，通道只读。请在电脑重新上线后再修改。", "Channels are read-only while the computer is offline. Reconnect it to make changes."))
                    .font(.caption).foregroundStyle(.orange)
            }
            if loaded && channels.isEmpty {
                CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                    VStack(spacing: 10) {
                        CrewdenIconBadge(symbol: "antenna.radiowaves.left.and.right", tone: .brand, size: 42)
                        Text(L("暂无通道", "No channels")).font(.headline)
                        Text(L("添加飞书或微信通道后，助手可在外部平台与你对话。", "Add a Feishu or WeChat channel so this assistant can reply outside Crewden."))
                            .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                        if AgentChannel.canAddAnyChannel(in: channels) {
                            Button { adding = true } label: { Label(L("添加通道", "Add channel"), systemImage: "plus") }
                                .buttonStyle(.crewdenPrimary)
                                .disabled(onlineNodeID == nil)
                        }
                    }
                    .frame(maxWidth: .infinity)
                }
            }
            ForEach(channels) { channel in
                CrewdenSection(channel.providerTitle) {
                    if channel.isRemoval { removal(channel) } else { active(channel) }
                }
            }
            Text(L("每个 Agent 每种 provider 仅一个通道。删除通道会保留聊天历史。", "One channel per provider per Agent. Removing a channel preserves chat history."))
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 4)
        }
        .navigationTitle(L("外部通道", "Channels")).navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .toolbar {
            Button { adding = true } label: { Label(L("添加通道", "Add channel"), systemImage: "plus") }
                .disabled(onlineNodeID == nil || !AgentChannel.canAddAnyChannel(in: channels))
        }
        .sheet(isPresented: $adding, onDismiss: { Task { await load() } }) {
            NavigationStack {
                AgentChannelAddPicker(
                    client: client,
                    agentID: agentID,
                    onlineNodeID: onlineNodeID,
                    existingProviders: Set(channels.map(\.provider)),
                    onCloseSheet: { adding = false }
                )
            }
        }
        .sheet(item: $editing, onDismiss: { Task { await load() } }) { channel in
            NavigationStack { AgentChannelEditor(client: client, agentID: agentID, onlineNodeID: onlineNodeID, existing: channel) }
        }
        .confirmationDialog(L("删除通道并停止连接？聊天历史保留。", "Delete this channel and stop its connection? Chat history is preserved."), isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }), titleVisibility: .visible) {
            if let deleting { Button(L("删除通道", "Delete channel"), role: .destructive) { Task { await remove(deleting) } } }
        }
        .refreshable { await load() }
        .task(id: scenePhase) { guard scenePhase == .active else { return }; var firstLoad = true; repeat { await load(clearError: firstLoad); firstLoad = false; try? await Task.sleep(for: .seconds(3)) } while !Task.isCancelled }
    }
    @ViewBuilder private func active(_ channel: AgentChannel) -> some View {
        CrewdenKeyValueRow(label: channel.identityLabel, value: channel.maskedIdentitySummary, monospaced: true, selectable: true)
        if channel.isWeChat {
            CrewdenDivider()
            Text(L("仅限扫码绑定者本人 1:1 私聊；如需更换绑定微信号或重新授权，请在网页端或桌面端扫码。", "Owner 1:1 DM only. To re-bind or renew WeChat authorization, scan QR on Web or Desktop."))
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .padding(.horizontal, 14).padding(.vertical, 9)
        }
        CrewdenDivider()
        CrewdenKeyValueRow(label: L("期望状态", "Desired state"), value: channel.enabled == true ? L("启用", "Enabled") : L("停用", "Disabled"))
        CrewdenDivider()
        CrewdenKeyValueRow(label: L("配置版本 / 同步", "Revision / sync"), value: "\(channel.channel_revision ?? 0) · \(channel.sync_state ?? "unknown")")
        CrewdenDivider()
        if let observed = channel.observed {
            CrewdenRow(
                observed.status_stale == true ? L("最后已知连接状态", "Last known connection state") : L("实际连接状态", "Observed connection state"),
                subtitle: observed.status_message
            ) {
                CrewdenStatusPill(
                    text: connectionLabel(observed.connection_state),
                    tone: observed.connection_state == "connected" ? .success : (observed.connection_state == "failed" ? .danger : .warm)
                )
            }
            HStack {
                Text(L("状态更新时间", "Status updated")).font(.caption).foregroundStyle(NanoTheme.muted)
                Spacer()
                NanoDateTime(value: observed.status_updated_at).font(.caption)
            }
            .padding(.horizontal, 14).padding(.bottom, 8)
            if observed.status_stale == true {
                Text(L("节点离线或状态已过期；此状态并非当前连接确认。", "Node offline or status stale; this is not a current connection confirmation."))
                    .font(.caption).foregroundStyle(.orange).padding(.horizontal, 14).padding(.bottom, 8)
            }
            if let code = observed.status_code, !code.isEmpty {
                Text(code).font(.caption.monospaced()).foregroundStyle(NanoTheme.muted).textSelection(.enabled)
                    .padding(.horizontal, 14).padding(.bottom, 8)
            }
            if channel.isFeishu, observed.diagnostics_state == "unknown" {
                Text(L("权限状态暂时无法确认。可重连后重试诊断。", "Permission status is unknown. Reconnect to retry diagnostics."))
                    .font(.caption).foregroundStyle(NanoTheme.muted).padding(.horizontal, 14).padding(.bottom, 8)
            }
            ForEach(observed.checks ?? []) { check in
                CrewdenDivider()
                DisclosureGroup(check.check_id + " · " + check.state) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(check.effect).font(.caption)
                        if check.check_id == "feishu.receive_group_message" && check.state == "missing" {
                            Text(L("未 @Bot 的普通群消息不会进入 Agent 上下文。", "Group messages without @Bot do not enter Agent context.")).font(.caption).foregroundStyle(.orange)
                        }
                        Text(check.remediation).font(.caption).foregroundStyle(NanoTheme.muted)
                        Text(L("建议权限", "Recommended scopes") + ": " + check.required.recommended_scopes.joined(separator: ", ")).font(.caption2).foregroundStyle(NanoTheme.muted)
                        ForEach(Array(check.required.accepted_scope_sets.enumerated()), id: \.offset) { _, scopes in
                            Text(scopes.joined(separator: " + ")).font(.caption2.monospaced()).foregroundStyle(NanoTheme.muted)
                        }
                    }.padding(.top, 6)
                }
                .font(.caption.weight(.medium))
                .textSelection(.enabled)
                .padding(.horizontal, 14).padding(.vertical, 10)
            }
        } else {
            Text(L("连接状态尚未报告", "Connection status has not been reported"))
                .font(.caption).foregroundStyle(NanoTheme.muted).padding(14)
        }
        if let failure = channel.apply_error {
            CrewdenFeedbackBanner(error: failure.code + ": " + failure.message)
                .padding(.horizontal, 14).padding(.bottom, 8)
        }
        CrewdenDivider()
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if channel.canEditInApp {
                    Button(L("编辑", "Edit")) { editing = channel }
                        .buttonStyle(.crewdenSecondary)
                }
                Button(channel.enabled == true ? L("停用", "Disable") : L("启用", "Enable")) { Task { await toggle(channel) } }
                    .buttonStyle(.crewdenOutline)
                if channel.canReconnect {
                    Button(L("重连", "Reconnect")) { Task { await action(channel, removal: false) } }
                        .buttonStyle(.crewdenOutline)
                }
                Spacer(minLength: 0)
            }
            HStack(spacing: 8) {
                Button(L("删除通道", "Delete channel"), role: .destructive) { deleting = channel }
                    .buttonStyle(.crewdenDestructive)
                if let permissionsURL = channel.feishuPermissionsURL {
                    Link(destination: permissionsURL) {
                        Label(L("检查飞书权限", "Feishu permissions"), systemImage: "arrow.up.right.square")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(NanoTheme.accent)
                            .padding(.horizontal, 11).padding(.vertical, 7)
                            .background(NanoTheme.softAccent, in: Capsule())
                    }
                }
            }
        }
        .disabled(busy || onlineNodeID == nil)
        .padding(14)
    }
    @ViewBuilder private func removal(_ channel: AgentChannel) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            CrewdenStatusPill(text: L("删除中", "Removing"), tone: .warm)
            Text(L("通道正在删除；等待节点实际停止连接。", "Channel removal is pending until the node actually stops its connection."))
                .font(.caption).foregroundStyle(NanoTheme.muted)
        }
        .padding(14)
        CrewdenDivider()
        CrewdenKeyValueRow(label: channel.identityLabel, value: channel.removalIdentitySummary, monospaced: true)
        CrewdenDivider()
        CrewdenKeyValueRow(label: L("删除状态", "Removal state"), value: channel.apply_state ?? "pending")
        CrewdenDivider()
        CrewdenKeyValueRow(label: L("删除版本", "Removal revision"), value: String(channel.deletion_manifest_revision ?? 0))
        if let failure = channel.apply_error {
            CrewdenFeedbackBanner(error: failure.code + ": " + failure.message)
                .padding(.horizontal, 14).padding(.bottom, 8)
        }
        CrewdenDivider()
        Button(L("重试停止与删除", "Retry stop and removal")) { Task { await action(channel, removal: true) } }
            .buttonStyle(.crewdenSecondaryFull)
            .disabled(busy || onlineNodeID == nil)
            .padding(14)
    }
    private func connectionLabel(_ state: String) -> String {
        switch state { case "connected": return L("已连接", "Connected"); case "limited": return L("连接受限", "Limited"); case "connecting": return L("连接中", "Connecting"); case "reconnecting": return L("正在重连", "Reconnecting"); case "failed": return L("连接失败", "Failed"); case "disabled": return L("已停用", "Disabled"); default: return state }
    }
    private func load(clearError: Bool = true) async {
        do {
            async let host: AgentChannelHost = client.get(agentPath(agentID) + "/settings", query: IMQuery.controlSettings(view: "saved"))
            let value: [AgentChannel] = try await client.get(base)
            let node = try await host.node
            guard !Task.isCancelled else { return }
            channels = value
            loaded = true
            onlineNodeID = node?.state == "online" ? node?.node_id : nil
            if clearError || channels.isEmpty { error = nil }
        }
        catch { if !Task.isCancelled { onlineNodeID = nil; self.error = agentError(error); loaded = true; if let api = error as? APIError, [401, 403, 404].contains(api.status) { channels = [] } } }
    }
    private func toggle(_ channel: AgentChannel) async {
        busy = true; error = nil; defer { busy = false }
        do {
            let body: [String: JSONValue] = ["channel_revision": .number(Double(channel.channel_revision ?? 0)), "enabled": .bool(channel.enabled != true), "config": .object((channel.config ?? [:]).mapValues(JSONValue.string)), "credentials": .object(["mode": .string("keep")])]
            let _: AgentChannel = try await client.send(base + "/" + agentSegment(channel.id), method: "PATCH", body: body)
            await load()
        } catch { self.error = agentError(error) }
    }
    private func action(_ channel: AgentChannel, removal: Bool) async {
        busy = true; error = nil; defer { busy = false }
        do {
            let path = removal ? agentPath(agentID) + "/channel-removals/" + agentSegment(channel.id) + "/actions/retry" : base + "/" + agentSegment(channel.id) + "/actions/reconnect"
            let _: AgentChannel = try await client.send(path, body: [String: String]())
            await load()
        } catch let failure as APIError where failure.status == 409 {
            error = (failure.code == "channel_node_offline" || failure.code == "agent_node_offline")
                ? L("节点离线，恢复在线后请重试通道操作。", "The node is offline. Retry the channel action after it reconnects.")
                : L("通道操作与当前状态冲突，请重读通道状态后重试。", "The channel state changed. Reload its status before retrying.")
        } catch { self.error = agentError(error) }
    }
    private func remove(_ channel: AgentChannel) async {
        busy = true; error = nil; defer { busy = false }
        do {
            let receipt: AgentChannel = try await client.delete(base + "/" + agentSegment(channel.id), query: IMQuery.channelsRemove(channel_revision: String(channel.channel_revision ?? 0)))
            channels.removeAll { $0.id == channel.id }; channels.append(receipt); deleting = nil
        } catch { self.error = agentError(error) }
    }
}

private struct AgentChannelAddPicker: View {
    let client: IMClient
    let agentID: String
    let onlineNodeID: String?
    let existingProviders: Set<String>
    var onCloseSheet: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        CrewdenFormPage {
            CrewdenSection(L("选择外部通道类型", "Choose channel provider")) {
                if existingProviders.contains("feishu") {
                    CrewdenRow(L("飞书", "Feishu"), subtitle: L("已添加", "Added"), symbol: "paperplane.fill", tone: .neutral) {
                        CrewdenStatusPill(text: L("已添加", "Added"), tone: .neutral)
                    }
                } else {
                    NavigationLink {
                        AgentChannelEditor(client: client, agentID: agentID, onlineNodeID: onlineNodeID, onCloseSheet: onCloseSheet)
                    } label: {
                        CrewdenNavRow(
                            title: L("飞书", "Feishu"),
                            subtitle: L("连接飞书开放平台应用机器人", "Connect a Feishu Open Platform bot"),
                            symbol: "paperplane.fill",
                            tone: .brand
                        )
                    }
                    .buttonStyle(.plain)
                }

                CrewdenDivider()

                if existingProviders.contains("wechat") {
                    CrewdenRow(L("微信", "WeChat"), subtitle: L("已添加", "Added"), symbol: "message.fill", tone: .neutral) {
                        CrewdenStatusPill(text: L("已添加", "Added"), tone: .neutral)
                    }
                } else {
                    NavigationLink {
                        WeChatWebSetupGuideView(onCloseSheet: onCloseSheet)
                    } label: {
                        CrewdenNavRow(
                            title: L("微信", "WeChat"),
                            subtitle: L("手机微信扫码绑定专属机器人，仅限本人 1:1 私聊", "Scan QR with personal WeChat; owner 1:1 DM only"),
                            symbol: "message.fill",
                            tone: .success
                        )
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .navigationTitle(L("添加通道", "Add channel"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(L("取消", "Cancel")) { (onCloseSheet ?? { dismiss() })() }
            }
        }
    }
}

private struct WeChatWebSetupGuideView: View {
    var onCloseSheet: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        CrewdenFormPage {
            CrewdenHeroCard(tint: NanoTheme.softAccent.opacity(0.65)) {
                HStack(spacing: 10) {
                    CrewdenIconBadge(symbol: "qrcode", tone: .brand, size: 34)
                    Text(L("前往网页端或桌面端扫码绑定", "Scan QR on Web or Desktop"))
                        .font(.headline)
                }
                Text(L("个人微信通道需要使用手机微信摄像头现场扫描屏幕二维码完成授权，无需填写 App ID 或密钥。", "Personal WeChat binding uses your phone camera to scan a live QR code on screen — no App ID or secret required."))
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
            }
            CrewdenSection(L("操作步骤", "Steps"), contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                Text(L("请在电脑浏览器或桌面端打开 Crewden → 进入该助手设置 → 外部通道 → 选择「微信」完成扫码。绑定成功后，你可以在 iPhone 上实时查看连接状态，并随时启用、停用、重连或删除。", "Open Crewden on your computer browser or desktop app → Assistant Settings → External Channels → WeChat to scan. Once bound, you can view status and enable, disable, reconnect, or delete it right here on iPhone."))
                    .font(.subheadline)
                    .foregroundStyle(NanoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Button(L("知道了", "Got it")) { (onCloseSheet ?? { dismiss() })() }
                .buttonStyle(.crewdenPrimaryFull)
        }
        .navigationTitle(L("绑定微信", "Bind WeChat"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

struct AgentChannelEditor: View {
    let client: IMClient; let agentID: String
    let onlineNodeID: String?
    var existing: AgentChannel? = nil
    var onCloseSheet: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @State private var editorNodeID: String?
    @State private var appID = ""
    @State private var secret = ""
    @State private var enabled = true
    @State private var replace = false
    @State private var busy = false
    @State private var error: String?
    @State private var reloadNotice: String?
    @State private var conflict = false
    @State private var latest: AgentChannel?
    @State private var saved = false
    @State private var confirmCancel = false
    private var baseline: AgentChannel? { latest ?? existing }
    private var dirty: Bool { !saved && (appID != (existing?.config?["app_id"] ?? "") || enabled != (existing?.enabled ?? true) || !secret.isEmpty || (existing != nil && replace)) }
    private var needsSecret: Bool { existing == nil || replace || appID != baseline?.config?["app_id"] }
    private var canSubmit: Bool {
        !busy && onlineNodeID != nil && onlineNodeID == editorNodeID
            && !appID.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && (!needsSecret || !secret.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
    }
    var body: some View {
        CrewdenFormPage {
            CrewdenSection(
                L("飞书机器人", "Feishu bot"),
                footer: L("已保存的密钥不可读取。修改 App ID 必须提供新密钥；提交后输入的密钥立即清除。", "Saved secrets cannot be read. Changing App ID requires a new secret. Entered secrets are cleared after submission.")
            ) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(L("在飞书开放平台创建应用、启用机器人及长连接。节点必须具备安全凭据存储。", "Create an app on Feishu Open Platform, enable its bot and long connection. The node must support secure credential storage."))
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Link(destination: URL(string: "https://open.feishu.cn/page/launcher?from=backend_oneclick")!) {
                        Label(L("打开飞书开放平台", "Open Feishu Open Platform"), systemImage: "arrow.up.right.square")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(NanoTheme.accent)
                            .padding(.horizontal, 11).padding(.vertical, 6)
                            .background(NanoTheme.softAccent, in: Capsule())
                    }
                }
                .padding(14)

                CrewdenDivider()
                CrewdenFieldRow(label: "App ID", prompt: "cli_...", text: $appID, monospaced: true, autocapitalization: .never, autocorrectionDisabled: true)
                CrewdenDivider()
                CrewdenToggleRow(title: L("启用通道", "Enable channel"), isOn: $enabled)
                if existing != nil {
                    CrewdenDivider()
                    CrewdenToggleRow(title: L("替换密钥", "Replace secret"), isOn: $replace)
                        .disabled(appID != baseline?.config?["app_id"])
                }
                if needsSecret {
                    CrewdenDivider()
                    CrewdenFieldRow(label: "App Secret", prompt: L("输入飞书 App Secret", "Enter Feishu App Secret"), text: $secret, secure: true)
                        .modifier(NodeCredentialNotice(client: client, nodeID: onlineNodeID == editorNodeID ? onlineNodeID : nil, purpose: .channel))
                }
            }

            if onlineNodeID == nil || editorNodeID != onlineNodeID {
                Text(L("电脑离线或所属电脑已变更。请等待重新上线，或返回通道列表重新打开。", "The computer is offline or has changed. Wait for it to reconnect or reopen the channel from the list."))
                    .font(.caption).foregroundStyle(.orange)
            }
            if let latest {
                CrewdenSection(L("最新服务器配置", "Latest server configuration")) {
                    CrewdenKeyValueRow(label: "App ID", value: latest.config?["app_id"] ?? "—", monospaced: true)
                    CrewdenDivider()
                    CrewdenKeyValueRow(label: L("启用", "Enabled"), value: latest.enabled == true ? L("是", "Yes") : L("否", "No"))
                    CrewdenDivider()
                    CrewdenKeyValueRow(label: L("版本", "Revision"), value: String(latest.channel_revision ?? 0))
                }
            }

            CrewdenFeedbackBanner(
                error: error,
                notice: saved
                    ? L("期望配置已保存。请返回查看实际连接与诊断。", "Desired configuration saved. Return to check the actual connection and diagnostics.")
                    : reloadNotice
            )

            if conflict {
                Button(L("重读通道版本，保留表单", "Reload channel version and keep form")) { Task { await reload() } }
                    .buttonStyle(.crewdenSecondaryFull)
            } else if saved {
                Button(L("完成", "Done")) { (onCloseSheet ?? { dismiss() })() }
                    .buttonStyle(.crewdenPrimaryFull)
            } else {
                Button {
                    Task { await save() }
                } label: {
                    HStack(spacing: 6) {
                        if busy { ProgressView().controlSize(.mini).tint(NanoTheme.accentForeground) }
                        Text(busy ? L("保存中…", "Saving…") : L("保存", "Save"))
                    }
                }
                .buttonStyle(.crewdenPrimaryFull)
                .disabled(!canSubmit)
            }
        }
        .navigationTitle(existing == nil ? L("添加通道", "Add channel") : L("编辑通道", "Edit channel"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(L("取消", "Cancel")) { if dirty { confirmCancel = true } else { secret = ""; (onCloseSheet ?? { dismiss() })() } } }
            ToolbarItem(placement: .confirmationAction) { if !saved && !conflict { Button(L("保存", "Save")) { Task { await save() } }.disabled(!canSubmit) } }
        }
        .interactiveDismissDisabled(dirty || busy)
        .confirmationDialog(L("放弃未保存的通道配置？", "Discard unsaved channel settings?"), isPresented: $confirmCancel, titleVisibility: .visible) { Button(L("放弃", "Discard"), role: .destructive) { secret = ""; (onCloseSheet ?? { dismiss() })() } }
        .onAppear { editorNodeID = onlineNodeID; appID = existing?.config?["app_id"] ?? ""; enabled = existing?.enabled ?? true; replace = existing == nil }
        .onDisappear { secret = "" }
        .onChange(of: onlineNodeID) { _, current in if let current, current != editorNodeID { secret = "" } }
        .onChange(of: scenePhase) { _, phase in if phase == .background { secret = "" } }
        .onChange(of: appID) { _, value in if value != baseline?.config?["app_id"] { replace = true } }
    }
    private func save() async {
        guard canSubmit, let onlineNodeID else { return }
        busy = true; error = nil; reloadNotice = nil; defer { busy = false }
        do {
            _ = try await client.saveFeishu(agentID: agentID, nodeID: onlineNodeID, baseline: baseline,
                enabled: enabled, appID: appID.trimmingCharacters(in: .whitespacesAndNewlines),
                secret: needsSecret ? secret.trimmingCharacters(in: .whitespacesAndNewlines) : nil)
            secret = ""
            saved = true
        } catch {
            if !(error is NodeCredentialError) { secret = "" }
            self.error = agentError(error)
            conflict = existing != nil && isAgentStateConflict(error)
        }
    }
    private func reload() async {
        do {
            let channels: [AgentChannel] = try await client.get(agentPath(agentID) + "/channels")
            guard let current = channels.first(where: { $0.id == existing?.id }), !current.isRemoval else { error = L("通道已移除或正在删除，请返回列表。", "Channel removed or being deleted. Return to the list."); return }
            latest = current; conflict = false; error = nil
            reloadNotice = L("已重读版本。请核对 App ID、开关及凭据后再保存。", "Version reloaded. Review App ID, enabled state, and credentials before saving.")
        } catch { self.error = agentError(error) }
    }
}
