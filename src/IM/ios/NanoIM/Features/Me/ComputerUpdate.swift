import SwiftUI

struct ComputerUpdate: Codable, Sendable, Equatable {
    struct Current: Codable, Sendable, Equatable { let version: String }
    struct Target: Codable, Sendable, Equatable { let version, sha256: String; let release_notes: String? }
    struct Operation: Codable, Sendable, Equatable {
        let id, state: String
        let cancel_requested, relay_gated: Bool
        var cancellable: Bool { ["requested", "downloading", "installing", "waiting"].contains(state) }
        var switching: Bool { ["switching", "verifying", "rolling_back"].contains(state) }
        var active: Bool { cancellable || switching }
    }
    let installation, reason, install_command: String
    let current: Current?, target: Target?, available: Bool, operation: Operation?

    var status: String {
        guard let op = operation else { return reason }
        if op.active { return op.state }
        if op.relay_gated { return "recovery_required" }
        if reason == "available" && op.state != "succeeded" { return op.state }
        return reason == "current" && op.state == "succeeded" ? op.state : reason
    }
    var canStart: Bool { available && target != nil && operation?.active != true && status != "recovery_required" }
    var canCancel: Bool { operation?.cancellable == true && operation?.cancel_requested == false }
}

struct ComputerUpdateSection: View {
    let client: IMClient, nodeID: String, update: ComputerUpdate
    let canManage: Bool
    let refresh: () async -> Void
    @State private var requestID: String?
    @State private var targetHash: String?
    @State private var working = false
    @State private var error: String?

    var body: some View {
        CrewdenSection(L("节点更新", "Node updates")) {
            CrewdenRow(L("更新状态", "Update status"), symbol: "arrow.down.circle", tone: update.canStart ? .brand : .neutral) {
                CrewdenStatusPill(text: label(update.status), tone: update.canStart ? .brand : (update.status == "current" || update.status == "succeeded" ? .success : .neutral))
            }
            if let target = update.target {
                CrewdenDivider()
                CrewdenKeyValueRow(label: L("发行版本", "Release version"), value: target.version)
                if let notes = target.release_notes, !notes.isEmpty {
                    Text(notes)
                        .font(.caption)
                        .foregroundStyle(NanoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 14)
                        .padding(.bottom, 10)
                }
            }
            if let error {
                CrewdenFeedbackBanner(error: error)
                    .padding(.horizontal, 14)
                    .padding(.bottom, 8)
            }
            if update.operation?.cancellable == true {
                CrewdenDivider()
                Button(update.operation?.cancel_requested == true ? L("正在取消", "Cancelling") : L("取消更新", "Cancel update")) {
                    Task { await submit(cancel: true) }
                }
                .buttonStyle(.crewdenOutlineFull)
                .disabled(!canManage || !update.canCancel || working)
                .padding(14)
            } else if update.canStart {
                CrewdenDivider()
                Button(L("更新节点", "Update node")) {
                    Task { await submit(cancel: false) }
                }
                .buttonStyle(.crewdenPrimaryFull)
                .disabled(!canManage || working)
                .padding(14)
            }
            if !update.install_command.isEmpty {
                CrewdenDivider()
                NavigationLink {
                    ComputerInstallView(client: client, recoveryCommand: update.install_command)
                } label: {
                    CrewdenNavRow(title: L("安装与恢复说明", "Installation and recovery"), symbol: "terminal", tone: .neutral)
                }
                .buttonStyle(.plain)
            }
        }
    }
    private func label(_ value: String) -> String {
        switch value {
        case "requested": L("已请求", "Requested")
        case "downloading": L("正在下载", "Downloading")
        case "installing": L("正在安装", "Installing")
        case "waiting": L("等待节点空闲", "Waiting for node to become idle")
        case "switching": L("正在切换版本", "Switching versions")
        case "verifying": L("正在验证", "Verifying")
        case "rolling_back": L("正在回退", "Rolling back")
        case "rolled_back": L("已回退", "Rolled back")
        case "recovery_required": L("需要在节点上恢复", "Recovery needed on node")
        case "legacy": L("需要在节点上升级", "Upgrade on node")
        case "incompatible": L("当前节点不兼容", "Incompatible")
        case "offline": L("节点离线", "Node offline")
        case "source": L("源码安装", "Source installation")
        case "unpublished": L("暂无发行版本", "No release published")
        case "available": L("有更新", "Update available")
        case "current": L("已经是最新版", "Up to date")
        case "succeeded": L("已更新", "Updated")
        case "cancelled": L("已取消", "Cancelled")
        case "interrupted": L("更新中断", "Interrupted")
        case "failed": L("更新失败", "Update failed")
        default: value
        }
    }
    private func submit(cancel: Bool) async {
        guard !working, canManage else { return }
        working = true; defer { working = false }
        error = nil
        let path = "/im/v1/nodes/" + agentSegment(nodeID) + "/update"
        do {
            if cancel, let op = update.operation, update.canCancel {
                let _: EmptyResponse = try await client.send(path + "/cancel", body: ["operation_id": op.id])
            } else if !cancel, let target = update.target, update.canStart {
                if targetHash != target.sha256 || requestID == nil { requestID = UUID().uuidString; targetHash = target.sha256 }
                let _: EmptyResponse = try await client.send(path, body: ["request_id": requestID!, "version": target.version, "sha256": target.sha256])
                requestID = nil
            }
        } catch { self.error = settingsError(error) }
        await refresh()
    }
}

struct ComputerInstallView: View {
    let client: IMClient
    var recoveryCommand: String? = nil
    @State private var command = ""
    @State private var installInfo: AssistantOnboarding.Install?
    @State private var loaded = false
    @State private var error: String?
    @State private var copied = false
    @State private var manual = false
    private var unavailableReason: String {
        switch installInfo?.origin_status {
        case "private_http_disabled":
            return L(
                "当前服务使用内网明文 HTTP 且尚未开启内网接入支持，请联系管理员设置 IM_ALLOW_PRIVATE_HTTP=1 后重试。",
                "This service uses private-network HTTP without private HTTP support enabled. Ask your administrator to set IM_ALLOW_PRIVATE_HTTP=1 and retry."
            )
        case "public_http_rejected":
            return L(
                "公网地址必须使用 HTTPS 访问，明文 HTTP 不可开放节点安装入口。",
                "Public deployments require HTTPS. Cleartext HTTP cannot serve node installers."
            )
        default:
            if installInfo?.release_source == "private" {
                return L(
                    "当前私有软件源尚未托管轻量后台节点离线安装包。",
                    "This private release source has not published offline background node packages yet."
                )
            }
            return L("当前服务暂无安装包。", "This service has no installer available.")
        }
    }
    private var supportedPlatformsSummary: String? {
        guard let headless = installInfo?.headless_unix, !headless.platforms.isEmpty else { return nil }
        let labels = headless.platforms.map { platform -> String in
            switch platform {
            case "headless-linux-x64": return "Linux x64"
            case "headless-linux-arm64": return "Linux arm64"
            case "headless-darwin-arm64": return "macOS Apple Silicon (arm64)"
            case "headless-darwin-x64": return "macOS Intel (x64)"
            default: return platform
            }
        }
        let suffix = headless.mode == "offline" ? L("（私有离线源）", " (private offline source)") : ""
        return L("当前支持：", "Supported: ") + labels.joined(separator: " · ") + suffix
    }
    private var content: String {
        if manual { return command }
        let instruction = recoveryCommand == nil
        ? L("请在此节点安装 Crewden，运行下面的安装命令，然后把节点绑定链接发给我。", "Install Crewden on this node with the command below and give me the binding link.")
        : L("请在此节点运行以下 Crewden 安装命令，保留现有配置，确认节点重新在线。", "Run the Crewden installation command below on this node, preserve its configuration, and verify it reconnects.")
        return instruction + "\n\n" + command
    }
    var body: some View {
        CrewdenFormPage {
            CrewdenFeedbackBanner(error: error, retryTitle: L("重试", "Retry")) {
                Task { await load() }
            }
            if !loaded && error == nil {
                CrewdenLoadingCard(title: L("正在获取安装命令…", "Loading installer command…"))
            } else if loaded && command.isEmpty {
                CrewdenSection(contentPadding: EdgeInsets(top: 14, leading: 14, bottom: 14, trailing: 14)) {
                    Text(unavailableReason)
                        .font(.subheadline)
                        .foregroundStyle(NanoTheme.muted)
                }
            }
            if !command.isEmpty {
                CrewdenSection(
                    L("安装命令", "Install command"),
                    footer: recoveryCommand == nil
                        ? L("在目标节点上完成安装，再用绑定链接确认。", "Finish installation on the node and confirm its binding link.")
                        : L("完成后返回节点详情查看实际上报的版本。", "Return to the node details to see the reported version."),
                    contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 14, trailing: 14)
                ) {
                    VStack(alignment: .leading, spacing: 12) {
                        if let supportedPlatformsSummary {
                            Text(supportedPlatformsSummary)
                                .font(.caption)
                                .foregroundStyle(NanoTheme.muted)
                        }
                        CrewdenSegmentControl(
                            options: [
                                CrewdenSegmentOption(value: false, title: L("交给节点上的助手", "Ask an assistant")),
                                CrewdenSegmentOption(value: true, title: L("在终端执行", "Use Terminal")),
                            ],
                            selection: $manual
                        )
                        Text(content)
                            .font(.system(.caption, design: .monospaced))
                            .foregroundStyle(NanoTheme.ink)
                            .textSelection(.enabled)
                            .padding(12)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            .overlay {
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(NanoTheme.border, lineWidth: 1)
                            }
                        Button {
                            UIPasteboard.general.string = content
                            copied = true
                        } label: {
                            Label(copied ? L("已复制", "Copied") : L("复制说明", "Copy instructions"), systemImage: copied ? "checkmark" : "doc.on.doc")
                        }
                        .buttonStyle(.crewdenPrimaryFull)
                    }
                }
            }
        }
        .navigationTitle(L("连接节点", "Connect node")).navigationBarTitleDisplayMode(.inline)
        .toolbar(.hidden, for: .tabBar)
        .task { await load() }.onChange(of: manual) { _, _ in copied = false }
    }
    private func load() async {
        if let recoveryCommand { command = recoveryCommand; loaded = true; return }
        do {
            let state: AssistantOnboarding = try await client.get("/im/v1/onboarding")
            installInfo = state.install
            command = state.install.available ? state.install.command : ""; loaded = true; error = nil
        } catch { self.error = settingsError(error) }
    }
}
