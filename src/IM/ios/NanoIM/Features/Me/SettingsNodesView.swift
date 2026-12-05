import SwiftUI

struct SettingsNodesView: View {
    let client: IMClient
    let user: AuthUser
    let accountUpdated: @MainActor () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var nodes: [SettingsNode] = []
    @State private var loaded = false
    @State private var error: String?
    @State private var visible = false

    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                Task { await load() }
            }
            if !loaded && error == nil {
                CrewdenLoadingCard(title: L("正在加载设备…", "Loading devices…"))
            }
            if loaded && nodes.isEmpty {
                CrewdenHeroCard(tint: NanoTheme.softAccent.opacity(0.65)) {
                    CrewdenIconBadge(symbol: "desktopcomputer", tone: .brand, size: 40)
                    Text(L("连接第一台电脑", "Connect your first computer")).font(.title3.bold())
                    Text(L("助手会在你连接的电脑上工作。", "Your assistants work on the computers you connect."))
                        .font(.subheadline).foregroundStyle(NanoTheme.muted)
                }
            }
            if !nodes.isEmpty {
                CrewdenSection(L("已连接的电脑", "Connected computers"), trailing: "\(nodes.count)") {
                    ForEach(Array(nodes.enumerated()), id: \.element.id) { index, node in
                        if index > 0 { CrewdenDivider(inset: 68) }
                        NavigationLink {
                            SettingsNodeView(client: client, ownerID: user.owner_id, initial: node)
                        } label: {
                            HStack(spacing: 12) {
                                CrewdenIconBadge(symbol: "desktopcomputer", tone: node.status == "online" ? .brand : .neutral, size: 42)
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(node.name).font(.subheadline.weight(.semibold)).foregroundStyle(NanoTheme.ink)
                                    HStack(spacing: 6) {
                                        CrewdenStatusPill(
                                            text: settingsStatus(node.status),
                                            tone: node.status == "online" ? .success : .neutral,
                                            dot: node.status == "online" ? .green : .secondary
                                        )
                                        Text(L("\(node.agent_count) 位助手", "\(node.agent_count) assistants"))
                                            .font(.caption)
                                            .foregroundStyle(NanoTheme.muted)
                                    }
                                }
                                Spacer(minLength: 4)
                                Image(systemName: "chevron.right").font(.caption.weight(.semibold)).foregroundStyle(.tertiary)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 11)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                    }
                }
            }
            VStack(spacing: 10) {
                NavigationLink { ComputerInstallView(client: client) } label: {
                    Label(L("连接新电脑", "Connect a computer"), systemImage: "plus")
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .foregroundStyle(NanoTheme.surface)
                        .background(NanoTheme.accent, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
                .buttonStyle(.plain)

                NavigationLink {
                    SettingsBindingView(client: client, user: user, onAccountUpdated: accountUpdated)
                } label: {
                    Text(L("使用绑定链接", "Use a binding link"))
                        .font(.subheadline.weight(.semibold))
                        .frame(maxWidth: .infinity, minHeight: 42)
                        .foregroundStyle(NanoTheme.ink)
                        .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 12, style: .continuous)
                                .strokeBorder(NanoTheme.border, lineWidth: 1)
                        }
                }
                .buttonStyle(.plain)
            }
        }
        .navigationTitle(L("我的电脑", "My computers"))
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .refreshable { await load() }
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .task(id: visible && scenePhase == .active) {
            guard visible && scenePhase == .active else { return }
            repeat {
                await load()
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            } while !Task.isCancelled
        }
    }
    @MainActor private func load() async {
        do {
            let all = try await client.settingsNodes()
            try Task.checkCancellation()
            nodes = all.filter { $0.owner_id == user.owner_id }; loaded = true; error = nil
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
}

struct SettingsNodeView: View {
    let client: IMClient
    let ownerID: String
    @Environment(\.scenePhase) private var scenePhase
    @State private var node: SettingsNode
    @State private var draft: SettingsNodeUpdate
    @State private var error: String?
    @State private var refreshError: String?
    @State private var success: String?
    @State private var busy = false
    @State private var visible = false
    @State private var accessible = true
    @State private var showConnectionDetails = false

    init(client: IMClient, ownerID: String, initial: SettingsNode) {
        self.client = client; self.ownerID = ownerID
        _node = State(initialValue: initial)
        _draft = State(initialValue: SettingsNodeUpdate(initial))
    }
    private var dirty: Bool { draft != SettingsNodeUpdate(node) }
    private var canManage: Bool { accessible && refreshError == nil && node.owner_id == ownerID }
    private var switching: Bool { node.update?.operation?.switching == true }

    var body: some View {
        CrewdenFormPage {
            if accessible {
                CrewdenFeedbackBanner(error: error ?? refreshError, notice: success)

                CrewdenHeroCard(tint: node.status == "online" ? NanoTheme.softAccent.opacity(0.65) : NanoTheme.surface) {
                    HStack(spacing: 12) {
                        CrewdenIconBadge(symbol: "desktopcomputer", tone: node.status == "online" ? .brand : .neutral, size: 46)
                        VStack(alignment: .leading, spacing: 5) {
                            Text(node.name).font(.headline).foregroundStyle(NanoTheme.ink)
                            HStack(spacing: 6) {
                                CrewdenStatusPill(
                                    text: settingsStatus(node.status),
                                    tone: node.status == "online" ? .success : .neutral,
                                    dot: node.status == "online" ? .green : .secondary
                                )
                                CrewdenStatusPill(text: L("\(node.agent_count) 位助手", "\(node.agent_count) assistants"), tone: .neutral)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    if let message = node.last_error, !message.isEmpty {
                        Text(message).font(.caption).foregroundStyle(.orange).textSelection(.enabled)
                    }
                }

                CrewdenSection(L("能力与服务", "Services & engines")) {
                    NavigationLink {
                        ModelServicesView(client: client, nodeID: node.node_id)
                    } label: {
                        CrewdenNavRow(
                            title: L("模型服务", "Model services"),
                            subtitle: L("管理此电脑上可用的模型与 API 密钥", "Manage models & keys on this computer"),
                            symbol: "square.stack.3d.up.fill",
                            tone: .brand
                        )
                    }
                    .buttonStyle(.plain)
                    CrewdenDivider()
                    NavigationLink {
                        NodeRuntimeSettingsView(client: client, node: node, canManage: canManage)
                    } label: {
                        CrewdenNavRow(
                            title: L("后台执行引擎与审批模型", "Execution engines & approval model"),
                            subtitle: L("开放 Codex / Claude Code 等引擎及自动审批模型", "Configure engines and approval model"),
                            symbol: "cpu",
                            tone: .warm
                        )
                    }
                    .buttonStyle(.plain)
                    CrewdenDivider()
                    NavigationLink {
                        AgentCreateView(client: client, nodeID: node.node_id)
                    } label: {
                        CrewdenNavRow(
                            title: L("在此设备创建 Agent", "Create agent on this device"),
                            subtitle: node.status == "online" ? nil : L("设备恢复在线后可创建 Agent。", "Available when the device is online."),
                            symbol: "plus.circle.fill",
                            tone: node.status == "online" ? .brand : .neutral
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canManage || node.status != "online")
                }

                if let update = node.update {
                    ComputerUpdateSection(client: client, nodeID: node.id, update: update, canManage: canManage, refresh: refresh)
                }

                CrewdenSection(L("设备配置", "Device settings")) {
                    CrewdenFieldRow(label: L("别名", "Alias"), prompt: L("给这台电脑起个好记的名字", "Friendly alias"), text: $draft.alias)
                    CrewdenDivider()
                    CrewdenToggleRow(title: L("启用中继", "Enable relay"), isOn: $draft.relay_enabled)
                    CrewdenDivider()
                    CrewdenToggleRow(title: L("启用上报", "Enable reporting"), isOn: $draft.reporting_enabled)
                }
                .disabled(!canManage || busy || switching)

                CrewdenSection {
                    Button {
                        withAnimation(.easeInOut(duration: 0.16)) { showConnectionDetails.toggle() }
                    } label: {
                        CrewdenRow(L("连接详情", "Connection details"), subtitle: node.version, symbol: "info.circle", tone: .neutral) {
                            Image(systemName: showConnectionDetails ? "chevron.up" : "chevron.down")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(NanoTheme.muted)
                        }
                    }
                    .buttonStyle(.plain)

                    if showConnectionDetails {
                        CrewdenDivider()
                        CrewdenKeyValueRow(label: L("设备名称", "Device name"), value: node.node_name)
                        CrewdenDivider()
                        CrewdenKeyValueRow(label: L("设备 ID", "Device ID"), value: node.node_id, monospaced: true, selectable: true)
                        CrewdenDivider()
                        HStack {
                            Text(L("最近心跳", "Last heartbeat")).font(.subheadline).foregroundStyle(NanoTheme.muted)
                            Spacer()
                            NanoDateTime(value: node.last_heartbeat_at).font(.subheadline)
                        }
                        .padding(.horizontal, 14).padding(.vertical, 9)
                        CrewdenDivider()
                        CrewdenKeyValueRow(label: L("版本", "Version"), value: node.version)
                    }
                }
            } else {
                CrewdenFeedbackBanner(error: refreshError)
            }
        } footer: {
            if accessible {
                CrewdenSaveBar(
                    dirty: dirty,
                    canSave: canManage && !switching,
                    busy: busy,
                    onDiscard: { draft = SettingsNodeUpdate(node); error = nil; success = nil },
                    onSave: { Task { await save() } }
                )
            }
        }
        .navigationTitle(node.name)
        .navigationBarTitleDisplayMode(.inline).toolbar(.hidden, for: .tabBar)
        .nanoUnsavedChanges(dirty)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(busy ? L("保存中…", "Saving…") : L("保存", "Save")) { Task { await save() } }
                    .fontWeight(.semibold)
                    .disabled(!canManage || busy || !dirty || switching)
            }
        }
        .onAppear { visible = true }
        .onDisappear { visible = false }
        .task(id: visible && scenePhase == .active) {
            guard visible && scenePhase == .active else { return }
            repeat {
                await refresh()
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
            } while !Task.isCancelled
        }
    }
    @MainActor private func refresh() async {
        guard !busy else { return }
        do {
            let rows = try await client.settingsNodes()
            try Task.checkCancellation()
            guard let updated = rows.first(where: { $0.node_id == node.node_id && $0.owner_id == ownerID }) else {
                accessible = false
                refreshError = L("设备已不属于当前账号，请返回列表。", "This device no longer belongs to your account. Return to the list.")
                return
            }
            // Live status refresh does not discard edits to alias or switches.
            if !dirty { draft = SettingsNodeUpdate(updated) }
            node = updated; accessible = true; refreshError = nil
        } catch is CancellationError {} catch {
            if let api = error as? APIError, [401, 403, 404].contains(api.status) { accessible = false }
            self.refreshError = settingsError(error)
        }
    }
    @MainActor private func save() async {
        guard canManage, !busy else { return }
        busy = true; error = nil; success = nil
        defer { busy = false }
        do {
            let updated = try await client.saveSettingsNode(node.node_id, update: draft)
            try Task.checkCancellation()
            node = updated; draft = SettingsNodeUpdate(updated)
            success = L("配置已保存；设备状态以实际心跳为准。", "Settings saved. Device status reflects its actual heartbeat.")
        } catch is CancellationError {} catch { self.error = settingsError(error) }
    }
}
