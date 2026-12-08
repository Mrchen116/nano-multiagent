import SwiftUI

struct PluginCatalog: Decodable, Sendable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.controlManagePlugins]
    struct Entry: Decodable, Sendable, Identifiable {
        struct Row: Decodable, Sendable, Identifiable { let id: String; let name: JSONValue }
        let name: String, display_name: JSONValue, description: JSONValue, version: String?
        let enabled: Bool, state: String, removable: Bool, diagnostics: [String], rows: [Row]
        var id: String { name }
    }
    struct Pending: Decodable, Sendable { let phase, target: String }
    let workspace: String, entries: [Entry], pending: Pending?, error: String?
}

private typealias PluginRead = AgentSettingsRead<PluginCatalog>

struct AgentPluginsView: View {
    let client: IMClient
    let agentID: String
    var onChanged: (() async -> Void)? = nil
    @Environment(\.scenePhase) private var scenePhase
    @State private var read: PluginRead?
    @State private var error: String?
    @State private var actionError: String?
    @State private var removing: PluginCatalog.Entry?
    @State private var refreshing = false
    @State private var mutating = false
    @State private var hadPending = false
    private var writable: Bool { !mutating && error == nil && read?.source == "current" && read?.data?.pending == nil }
    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: actionError ?? error, retryTitle: L("重新读取", "Refresh")) {
                actionError = nil
                Task { await refresh() }
            }
            if read == nil && error == nil {
                CrewdenLoadingCard(title: L("正在加载插件…", "Loading plugins…"))
            }
            if let read, read.source != "current" {
                CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                    AgentSettingsNotice(read: read)
                }
            }
            if let catalog = read?.data {
                if let pending = catalog.pending {
                    CrewdenSection {
                        CrewdenRow(
                            pending.target,
                            subtitle: pending.phase == "waiting" ? L("等待电脑空闲", "Waiting for computer") : L("应用中", "Applying"),
                            symbol: "clock",
                            tone: .warm
                        ) {
                            ProgressView().controlSize(.small).tint(NanoTheme.accent)
                        }
                    }
                }
                CrewdenFeedbackBanner(error: catalog.error)
                if catalog.entries.isEmpty {
                    CrewdenSection(contentPadding: EdgeInsets(top: 18, leading: 16, bottom: 18, trailing: 16)) {
                        VStack(spacing: 8) {
                            CrewdenIconBadge(symbol: "puzzlepiece.extension", tone: .neutral, size: 40)
                            Text(L("当前 Agent 尚无插件", "No plugins installed for this Agent"))
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(NanoTheme.muted)
                        }
                        .frame(maxWidth: .infinity)
                    }
                }
                ForEach(catalog.entries) { plugin in
                    CrewdenSection {
                        CrewdenToggleRow(
                            title: local(plugin.display_name),
                            subtitle: [plugin.version, local(plugin.description)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "),
                            symbol: "puzzlepiece.extension.fill",
                            tone: plugin.state == "failed" ? .danger : (plugin.enabled ? .brand : .neutral),
                            isOn: Binding(get: { plugin.enabled }, set: { enabled in Task { await manage(plugin, enabled: enabled) } })
                        )
                        .disabled(!writable)

                        if plugin.state == "failed" {
                            CrewdenDivider()
                            HStack(spacing: 6) {
                                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.red)
                                Text(L("加载失败", "Failed to load")).font(.caption.weight(.medium)).foregroundStyle(.red)
                            }
                            .padding(.horizontal, 14).padding(.vertical, 8)
                        }

                        CrewdenDivider()
                        DisclosureGroup(L("插件详情", "Plugin details")) {
                            VStack(alignment: .leading, spacing: 6) {
                                Text(plugin.name).font(.footnote.monospaced()).foregroundStyle(NanoTheme.muted).textSelection(.enabled)
                                ForEach(plugin.rows) { row in
                                    Text("· " + local(row.name)).font(.caption)
                                }
                                ForEach(plugin.diagnostics, id: \.self) { diag in
                                    Text(diag).font(.caption).foregroundStyle(.orange).textSelection(.enabled)
                                }
                                if plugin.removable {
                                    Button(L("卸载插件", "Uninstall plugin"), role: .destructive) { removing = plugin }
                                        .buttonStyle(.crewdenDestructiveFull)
                                        .disabled(!writable)
                                        .padding(.top, 4)
                                }
                            }
                            .padding(.top, 8)
                        }
                        .font(.subheadline.weight(.medium))
                        .padding(.horizontal, 14).padding(.vertical, 10)
                    }
                }
                CrewdenSection(L("工作目录", "Workspace"), contentPadding: EdgeInsets(top: 10, leading: 14, bottom: 10, trailing: 14)) {
                    Text(catalog.workspace)
                        .font(.footnote.monospaced())
                        .foregroundStyle(NanoTheme.muted)
                        .textSelection(.enabled)
                }
            }
        }
        .navigationTitle(L("插件", "Plugins")).navigationBarTitleDisplayMode(.inline)
        .confirmationDialog(removing.map { L("卸载", "Uninstall") + " " + local($0.display_name) + "?" } ?? "", isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { plugin in
            Button(L("确认卸载", "Confirm uninstall"), role: .destructive) { Task { await manage(plugin, enabled: nil) } }
        }
        .refreshable { await refresh() }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            repeat {
                await refresh()
                do { try await Task.sleep(for: .seconds(read?.data?.pending == nil ? 5 : 1)) } catch { return }
            } while !Task.isCancelled
        }
    }
    private func local(_ text: JSONValue) -> String {
        if let string = text.stringValue { return string }
        let values = text.objectValue ?? [:]
        return values[L("zh", "en")]?.stringValue ?? values[L("zh-CN", "en-US")]?.stringValue ?? values["en"]?.stringValue ?? values.sorted { $0.key < $1.key }.first?.value.stringValue ?? ""
    }
    private func refresh() async {
        guard !refreshing, !mutating else { return }
        refreshing = true; defer { refreshing = false }
        do {
            let result: PluginRead = try await client.get(agentPath(agentID) + "/settings/sections/plugins")
            try Task.checkCancellation()
            read = result; error = nil
            if result.data?.pending != nil {
                hadPending = true
            } else if hadPending && result.source == "current" {
                hadPending = false
                await onChanged?()
            }
        } catch {
            guard !Task.isCancelled else { return }
            if let api = error as? APIError, [401, 403, 404].contains(api.status) { read = nil }
            self.error = agentError(error)
        }
    }
    private func manage(_ plugin: PluginCatalog.Entry, enabled: Bool?) async {
        guard writable else { return }
        mutating = true; actionError = nil
        var body: [String: JSONValue] = ["action": .string(enabled == nil ? "remove_bundle" : "set_bundle"), "target": .string(plugin.name)]
        if let enabled { body["enabled"] = .bool(enabled) }
        var failure: String?
        var appliedImmediately = false
        do {
            let result: PluginCatalog = try await client.send(agentPath(agentID) + "/plugins", body: body)
            if result.pending != nil { hadPending = true } else { appliedImmediately = true }
        }
        catch { failure = agentError(error) }
        mutating = false; await refresh()
        if appliedImmediately { await onChanged?() }
        if let failure { actionError = failure }
    }
}
