import SwiftUI
import Accessibility
import UIKit

struct CapabilityToastMessage: Identifiable {
    var text: String
    var anchor: String
    var id = UUID()
    var recovery: CapabilityRecovery?

    static func blocked(_ block: CapabilityBlock, client: IMClient, agentID: String? = nil,
                        draft: Binding<AgentDraft>, capabilities: AgentCapabilities?, personal: Bool = false,
                        openChat: (@MainActor (String) -> Void)? = nil, change: @escaping ([CapabilityAction]) -> Void) -> Self {
        let features = block.code == "plugin_requires_manager" ? ["plugin_management"] : block.required_by ?? []
        var recovery: CapabilityRecovery?
        if !features.isEmpty, let capabilities {
            recovery = .features(features, draft, capabilities, personal, change)
        } else if let agentID {
            switch block.code {
            case "provided_by_plugin": recovery = .plugins(client, agentID)
            case "active_schedules": recovery = .schedules(client, agentID)
            case "active_tasks", "capability_busy":
                if let openChat, draft.wrappedValue.work_mode == "global" { recovery = .work(client, agentID, openChat) }
            default: break
            }
        }
        return Self(text: block.message, anchor: block.target.kind + ":" + block.target.name, recovery: recovery)
    }
}

enum CapabilityRecovery: View {
    case features([String], Binding<AgentDraft>, AgentCapabilities, Bool, ([CapabilityAction]) -> Void)
    case plugins(IMClient, String)
    case schedules(IMClient, String)
    case work(IMClient, String, @MainActor (String) -> Void)

    var title: String {
        switch self {
        case .features: L("查看相关功能", "Review features")
        case .plugins: L("查看插件", "Review plugins")
        case .schedules: L("查看当前计划", "Review schedules")
        case .work: L("查看工作", "Review work")
        }
    }

    var body: some View {
        switch self {
        case .features(let names, let draft, let capabilities, let personal, let change):
            let current = draft.wrappedValue
            let features = capabilities.featuresForMode(mode: current.work_mode, personal: personal, mainRuntime: current.main_runtime)
            CrewdenFormPage {
                AgentFeatureRows(title: title, features: features.filter { names.contains($0.key) },
                                 resolvedFeatures: current.effectiveFeatures(capabilities: capabilities, personal: personal),
                                 personal: personal, workMode: current.work_mode, disabled: false, onCapabilityChange: change)
            }
        case .plugins(let client, let id): AgentPluginsView(client: client, agentID: id)
        case .schedules(let client, let id): AgentCronView(client: client, agentID: id)
        case .work(let client, let id, let openChat): AgentWorkView(client: client, agentID: id, canManage: true, onOpenChat: openChat)
        }
    }
}
private struct CapabilityAnchors: PreferenceKey {
    static let defaultValue: [String: Anchor<CGRect>] = [:]
    static func reduce(value: inout [String: Anchor<CGRect>], nextValue: () -> [String: Anchor<CGRect>]) { value.merge(nextValue(), uniquingKeysWith: { _, next in next }) }
}
extension View {
    func capabilityAnchor(_ id: String) -> some View { anchorPreference(key: CapabilityAnchors.self, value: .bounds) { [id: $0] } }
    func capabilityToast(_ message: Binding<CapabilityToastMessage?>) -> some View { modifier(CapabilityToastModifier(message: message)) }
}
private struct CapabilityToastModifier: ViewModifier {
    @Binding var message: CapabilityToastMessage?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var height: CGFloat = 48
    func body(content: Content) -> some View {
        content.overlayPreferenceValue(CapabilityAnchors.self) { anchors in
            GeometryReader { geometry in
                if let message, message.recovery == nil {
                    let rect = anchors[message.anchor].map { geometry[$0] } ?? CGRect(x: 16, y: geometry.safeAreaInsets.top + 64, width: geometry.size.width - 32, height: 0)
                    let maxWidth = min(320, geometry.size.width - 32)
                    let textWidth = (message.text as NSString).boundingRect(with: CGSize(width: maxWidth - 24, height: .greatestFiniteMagnitude), options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: UIFont.systemFont(ofSize: 13)], context: nil).width
                    let width = min(maxWidth, ceil(textWidth) + 24)
                    let top = rect.minY - height - 8 >= geometry.safeAreaInsets.top + 16 ? rect.minY - height - 8 : rect.maxY + 8
                    if rect.maxY >= 0 && top + height <= geometry.size.height - geometry.safeAreaInsets.bottom - 16 {
                        Text(message.text)
                            .font(.system(size: 13)).foregroundStyle(.white).fixedSize(horizontal: false, vertical: true)
                            .padding(.vertical, 8).padding(.horizontal, 12).frame(width: width, alignment: .leading)
                            .background(Color(red: 0.188, green: 0.212, blue: 0.220), in: RoundedRectangle(cornerRadius: 7))
                            .background(GeometryReader { proxy in Color.clear.onAppear { height = proxy.size.height }.onChange(of: proxy.size.height) { _, value in height = value } })
                            .offset(x: max(16, min(rect.minX, geometry.size.width - width - 16)), y: top)
                            .allowsHitTesting(false).transition(.opacity)
                            .accessibilityLabel(message.text)
                    }
                }
            }.allowsHitTesting(false)
        }
        .safeAreaInset(edge: .bottom) {
            if let message, let recovery = message.recovery {
                HStack {
                    NavigationLink {
                        recovery
                    } label: {
                        VStack(alignment: .leading) {
                            Text(message.text).font(.footnote).foregroundStyle(NanoTheme.ink)
                            Label(recovery.title, systemImage: "arrow.right").font(.subheadline.weight(.medium))
                        }
                    }
                    Spacer()
                    Button(L("关闭", "Close"), systemImage: "xmark") { self.message = nil }.labelStyle(.iconOnly)
                }.padding(14).background(.bar)
            }
        }
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { old, next in if old != next && message?.recovery == nil { message = nil } }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.15), value: message?.id)
        .task(id: message?.id) {
            guard let current = message else { return }
            var announcement = AttributedString(current.text)
            announcement.accessibilitySpeechAnnouncementPriority = .low
            AccessibilityNotification.Announcement(announcement).post()
            guard current.recovery == nil else { return }
            do { try await Task.sleep(for: .seconds(2)); withAnimation { message = nil } } catch { }
        }
    }
}
