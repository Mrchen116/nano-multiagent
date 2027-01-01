import SwiftUI

extension View {
    func chatProposalSurface() -> some View {
        padding(12)
            .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(NanoTheme.border, lineWidth: 1)
            }
            .textSelection(.disabled)
    }
}

struct ChatPAOperationCard: View {
    let chat: ChatStore
    let message: ChatMessage
    let operation: ChatPAOperation
    let readOnly: Bool
    let openChat: ((String) -> Void)?
    @State private var receipt: ChatPAOperation?
    @State private var checked = false
    @State private var checkingFailed = false
    @State private var busy: ChatPAOperation.Decision?
    @State private var failedRevision: Int?

    private var card: ChatPAOperation { operation.newer(receipt) }
    private var writable: Bool { !readOnly && chat.connection.isOnline }
    private var expiry: Date? { card.expires_at.flatMap(nanoDate) }

    var body: some View {
        TimelineView(.explicit([Date()] + (expiry.map { [$0] } ?? []))) { timeline in
            let status = card.expired(at: timeline.date) ? "expired" : card.status
            VStack(alignment: .leading, spacing: 10) {
                Text(card.title).font(.subheadline.weight(.semibold))
                CrewdenStatusPill(text: statusLabel(status), tone: tone(status))
                if !card.summary.isEmpty { Text(card.summary) }
                if !card.details.isEmpty {
                    DisclosureGroup(card.action == "agent.create"
                        ? L("查看配置和完整职责", "View settings and full responsibilities")
                        : L("查看详情", "View details")) {
                        ForEach(Array(card.details.enumerated()), id: \.offset) { _, item in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.label).fontWeight(.semibold)
                                Text(item.value).textSelection(.enabled)
                            }.frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                }
                if !card.impact.isEmpty {
                    Text(card.impact)
                        .textSelection(.enabled)
                        .padding(10)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10))
                }
                if let expiry, !card.actions.isEmpty, status != "expired" {
                    Text(L("有效期至 ", "Expires ") + expiry.formatted(.dateTime.year().month().day().hour().minute().locale(Locale(identifier: currentAppLocale()))))
                        .font(.caption).foregroundStyle(NanoTheme.muted)
                }
                if writable && checkingFailed && !card.actions.isEmpty && status != "expired" {
                    ErrorNotice(message: L("无法获取最新状态，请刷新后再决定。", "Refresh to check the current status before deciding."))
                    Button(L("刷新状态", "Refresh status")) { Task { await refresh() } }.buttonStyle(.crewdenOutline)
                } else if failedRevision == card.revision {
                    ErrorNotice(message: L("尚未收到决定回执，请核对最新状态。", "No receipt yet. Check the current status."))
                }
                if status == "needs_owner", writable, checked, busy == nil,
                   let path = card.settings_url, path.hasPrefix("/settings/agents/"),
                   let url = InAppIMLinkResolver.resolveOpenURL(path, origin: chat.client.baseURL) {
                    Link(L("前往设置", "Open settings"), destination: url)
                        .buttonStyle(.crewdenPrimaryFull)
                        .accessibilityIdentifier("pa.operation.settings")
                }
                ForEach(card.decisions(at: timeline.date, writable: writable && checked), id: \.self) { decision in
                    Button(busy == decision ? L("处理中…", "Processing…") : label(decision)) {
                        Task { await submit(decision) }
                    }
                    .accessibilityIdentifier("pa.operation.\(decision.rawValue)")
                    .buttonStyle(decision == .cancel ? .crewdenOutlineFull : .crewdenPrimaryFull)
                    .disabled(busy != nil)
                }
                if status == "completed", card.action != "chat.delete", card.action != "chat.leave",
                   let target = card.result_conversation_id, let openChat {
                    if let group = chat.inbox.conversations.first(where: { $0.id == target && $0.type == "group" }) {
                        DisclosureGroup(L("查看群成员", "View members")) {
                            ForEach(Array(group.participants.enumerated()), id: \.offset) { _, member in
                                Text(member.display_name ?? member.id).frame(maxWidth: .infinity, alignment: .leading)
                            }
                        }
                    }
                    let isGroup = chat.inbox.conversations.contains(where: { $0.id == target && $0.type == "group" })
                    Button(isGroup ? L("打开群聊", "Open group chat") : L("打开聊天", "Open chat")) {
                        openChat(target)
                    }.buttonStyle(.crewdenPrimaryFull)
                }
            }
            .font(.footnote)
            .foregroundStyle(NanoTheme.ink)
            .fixedSize(horizontal: false, vertical: true)
            .chatProposalSurface()
        }
        .task(id: writable) { await refresh() }
    }

    private func statusLabel(_ status: String) -> String {
        switch status {
        case "pending": L("待你确认", "Awaiting confirmation")
        case "running": L("正在办理", "In progress")
        case "completed": L("已完成", "Completed")
        case "needs_owner": L("需要你处理", "Action needed")
        case "unknown": L("等待核实", "Awaiting verification")
        case "stopped": L("已停止后续步骤", "Further steps stopped")
        case "cancelled": L("已取消", "Cancelled")
        case "expired": L("已过期", "Expired")
        case "stale": L("需要重新确认", "New confirmation needed")
        case "failed": L("办理失败", "Failed")
        default: L("请刷新状态", "Refresh status")
        }
    }

    private func tone(_ status: String) -> CrewdenIconTone {
        switch status {
        case "completed": .success
        case "pending", "needs_owner", "unknown", "stale", "failed": .warm
        default: .neutral
        }
    }

    private func label(_ decision: ChatPAOperation.Decision) -> String {
        switch decision {
        case .confirm: card.confirm_label ?? L("确认\(card.title)", "Confirm \(card.title)")
        case .cancel: card.status == "pending" ? L("取消", "Cancel") : L("到此为止", "Stop here")
        }
    }

    private func refresh() async {
        checked = false
        checkingFailed = false
        guard writable, !card.actions.isEmpty || card.status == "running" else { return }
        do {
            let latest = try await chat.client.paOperation(card.operation_ref)
            guard !Task.isCancelled else { return }
            await accept(latest)
            checked = true
        } catch {
            if !Task.isCancelled { checkingFailed = true }
        }
    }

    private func submit(_ decision: ChatPAOperation.Decision) async {
        let submitted = card
        guard busy == nil, submitted.decisions(at: Date(), writable: writable && checked).contains(decision) else { return }
        busy = decision
        failedRevision = nil
        defer { busy = nil }
        do {
            let updated = try await chat.client.decideOperation(submitted, decision: decision)
            await accept(updated)
        } catch {
            failedRevision = submitted.revision
            await refresh()
        }
    }

    private func accept(_ updated: ChatPAOperation) async {
        receipt = card.newer(updated)
        let id = message.conversation_id
        if let patched = chat.history.updateOperation(in: id, messageID: message.id, operation: updated) {
            await chat.appendSent(patched, cleanupRevision: chat.history.executionCleanupRevisions[id] ?? 0)
        }
    }
}
