import SwiftUI

struct OptimisticPhotoPresentation {
    let photos: [DraftPhoto]
    let uploadingIDs: Set<UUID>
    let failedIDs: Set<UUID>
    let canCancel: Bool
    let isNonRetryable: Bool
    let onCancel: () -> Void
    let onRetry: () -> Void
}

/// The server grants management access in the viewer-specific notice. Cached contact data may be stale.
struct ProcessingNoticePresentation {
    let notice: JSONValue
    var submitting = false
    var retryFailed = false
    var recovered: Bool { notice["retry_state"].stringValue == "recovered" }
    var retrying: Bool { !recovered && (submitting || notice["retry_state"].stringValue == "retrying") }
    var showActions: Bool { !recovered && notice["can_retry"].boolValue == true }
    var canRetry: Bool { showActions && !retrying }
    var errorDetail: String? {
        guard showActions, !retrying, let text = notice["detail"].stringValue,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return text
    }
    var category: String? { notice["failure_category"].stringValue }
    var cliIssue: Bool { category == "cli_auth_required" || category == "cli_rate_limited" }

    func text(showName: Bool) -> String {
        let name = notice["agent_display_name"].stringValue?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let prefix = showName ? (name.isEmpty ? L("助手", "Assistant") : name) + " · " : ""
        return prefix + status
    }

    private var status: String {
        if recovered { return L("已重新处理", "Reprocessed") }
        if retrying { return L("正在重试…", "Retrying…") }
        if notice["retry_interrupted"].boolValue == true {
            return L("重试已中断，请先查看工作记录，避免重复操作。", "Retry interrupted. Check the work records first to avoid repeating actions.")
        }
        if retryFailed { return L("未能提交重试，请稍后再试", "Couldn’t submit the retry. Try again later.") }
        if showActions && category == "cli_auth_required" {
            return L("请在所属电脑上重新登录，或切换引擎", "Sign in again on the host computer or switch engines.")
        }
        if showActions && category == "cli_rate_limited" {
            return L("已达使用上限，请稍后重试或切换引擎", "Usage limit reached. Try again later or switch engines.")
        }
        return localizedAgentFailureReason(category)
    }
}

struct AgentProcessingFailedNoticeView: View {
    let chat: ChatStore
    let message: ChatMessage
    let showName: Bool
    @Environment(ChatWorkNavigation.self) private var work
    @State private var showDetails = false
    @State private var submitting = false
    @State private var retryFailed = false

    var body: some View {
        let notice = message.system_notice ?? .null
        let state = ProcessingNoticePresentation(notice: notice, submitting: submitting, retryFailed: retryFailed)
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                if state.recovered { Image(systemName: "checkmark").accessibilityHidden(true) }
                Text(state.text(showName: showName)).multilineTextAlignment(.center).fixedSize(horizontal: false, vertical: true)
            }
            if state.showActions {
                HStack(spacing: 12) {
                    if state.canRetry {
                        Button(action: retry) {
                            Text(L("重试", "Retry")).fontWeight(.medium).foregroundStyle(NanoTheme.accent)
                                .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                        }
                        Button { showDetails = true } label: {
                            Text(L("查看错误详情", "View error details")).foregroundStyle(NanoTheme.accent)
                                .frame(minHeight: 44).contentShape(Rectangle())
                        }
                        .accessibilityIdentifier("chat.processing.details.\(message.id)")
                        .sheet(isPresented: $showDetails) { ProcessingErrorSheet(state: state) }
                    }
                    more(state)
                }
            }
        }
        .font(.caption).foregroundStyle(NanoTheme.muted).buttonStyle(.plain)
    }

    private func more(_ state: ProcessingNoticePresentation) -> some View {
        let notice = state.notice
        return Menu {
            if let id = notice["agent_id"].stringValue, !id.isEmpty {
                Button(state.cliIssue ? L("切换引擎", "Switch engine") : L("切换模型", "Switch model"), systemImage: "slider.horizontal.3") {
                    work.failureDestination = .settings(id)
                }
                Button(L("查看工作记录", "View work records"), systemImage: "list.bullet.rectangle") {
                    work.failureDestination = .work(id)
                }
            }
        } label: {
            Image(systemName: "ellipsis").font(.body).frame(width: 44, height: 44).contentShape(Rectangle())
        }
        .accessibilityLabel(L("更多操作", "More actions"))
        .accessibilityIdentifier("chat.processing.more.\(message.id)")
    }

    private func retry() {
        guard !submitting else { return }
        submitting = true
        retryFailed = false
        Task {
            defer { submitting = false }
            do { try await chat.retryProcessing(message.conversation_id, noticeMessageID: message.id) }
            catch { retryFailed = true }
        }
    }
}

private struct ProcessingErrorSheet: View {
    let state: ProcessingNoticePresentation
    @Environment(\.dismiss) private var dismiss
    @State private var copied = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let model = state.notice["failed_model"].stringValue {
                        Text(L("模型：", "Model: ") + model)
                    }
                    if let turn = state.notice["turn_id"].stringValue {
                        Text(L("回合：", "Turn: ") + turn)
                    }
                    Text(verbatim: state.errorDetail ?? L("本次处理没有返回具体错误信息。", "No error details were returned."))
                        .font(.system(.body, design: .monospaced))
                        .foregroundStyle(NanoTheme.ink)
                }
                .font(.subheadline).foregroundStyle(NanoTheme.muted)
                .textSelection(.enabled)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding()
            }
            .foregroundStyle(NanoTheme.ink)
            .navigationTitle(L("错误详情", "Error details"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("关闭", "Close")) { dismiss() }
                }
                if let detail = state.errorDetail {
                    ToolbarItem(placement: .primaryAction) {
                        Button(copied ? L("已复制", "Copied") : L("复制错误", "Copy error")) {
                            UIPasteboard.general.string = detail
                            copied = true
                        }
                    }
                }
            }
        }
    }
}

struct ChatMessageView: View {
    let client: IMClient
    let chat: ChatStore
    let message: ChatMessage
    let selfID: String
    var participants: [ActorRef] = []
    var showSenderName = false
    var readOnly = false
    var presentations: InteractiveCardPresentations?
    var scroll: ChatScrollCoordinator?
    var locateQuote: ((String) -> Void)?
    var openActivity: (() -> Void)?
    var openCard: (() -> Void)?
    var onLongPressMention: (() -> Void)?
    var onQuoteSelection: ((String) -> Void)?
    var onOpenThreadFromSelection: (() -> Void)?
    var contextMenuActions: (() -> AnyView)?
    var optimisticLeadingStatus: AnyView?
    var optimisticPhotos: OptimisticPhotoPresentation?
    var suppressDeliveryMetadata = false
    var composerEditing = false
    var onCardFocus: (() -> Void)?
    var cachedInteractiveSummary: CachedInteractiveCardSummary? = nil
    var isOffline = false
    var operationChat: ((String) -> Void)?
    let refreshed: () -> Void
    @Environment(\.openURL) private var openURL
    @State private var showProcess = false
    @State private var previewLocalImage: UIImage?
    @State private var pressingAvatar = false
    @State private var suppressNextAvatarTap = false
    private var mine: Bool { message.sender.id == selfID }
    private var receipts: [MessageReceipt] { mine && message.sender_type == "user" ? message.receipts ?? [] : [] }
    private var intelligentUI: Bool {
        message.interactive?.catalog_version == "nano-iui-1"
            || cachedInteractiveSummary?.catalog_version == "nano-iui-1"
    }
    private var isStandaloneSticker: Bool {
        message.sticker != nil && message.content.isEmpty && message.attachments.isEmpty && message.interactive == nil
    }
    private var senderName: String { message.sender.display_name ?? participants.first { ($0.user_id ?? $0.id) == message.sender.id }?.display_name ?? message.sender.id }
    var body: some View {
        if message.system_notice?["kind"].stringValue == "task_graph" {
            VStack(spacing: 4) {
                NanoTimestamp(value: message.created_at)
                Text(taskNoticeText).font(.caption).multilineTextAlignment(.center).tint(NanoTheme.accent)
                    .environment(\.openURL, OpenURLAction { url in
                        if url == Self.operatorURL { openCard?() }
                        else { openURL(url) }
                        return .handled
                    })
            }.font(.caption).foregroundStyle(NanoTheme.muted).frame(maxWidth: .infinity).padding(.vertical, 6)
        } else if message.system_notice?["kind"].stringValue == "agent_processing_failed" {
            AgentProcessingFailedNoticeView(chat: chat, message: message, showName: showSenderName)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
        } else if let serviceCard = message.event_source_service_card {
            ChatEventSourceServiceCardView(client: client, card: serviceCard)
        } else if message.isSystemMessage {
            Text(ChatText.systemNoticeAttributedText(message.content, participants: participants, baseURL: client.baseURL))
                .font(.caption).foregroundStyle(NanoTheme.muted).multilineTextAlignment(.center)
                .tint(NanoTheme.accent)
                .frame(maxWidth: .infinity).padding(.vertical, 4)
        } else if intelligentUI {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 8) {
                    senderAvatar
                    senderIdentity
                }
                if let contextMenuActions, !usesNativeTextSelectionMenu {
                    messageContent.contextMenu { contextMenuActions() }
                } else {
                    messageContent
                }
                updateWaitNotice
                if hasMetadata { metadata }
            }.frame(maxWidth: .infinity, alignment: .leading)
        } else { bubble }
    }
    @ViewBuilder private var senderAvatar: some View {
        let avatar = AvatarView(id: .sender(message), size: 32)
            .scaleEffect(pressingAvatar ? 0.91 : 1.0)
            .overlay {
                if pressingAvatar {
                    Circle().strokeBorder(NanoTheme.accent, lineWidth: 2).padding(-3)
                }
            }
            .animation(.easeOut(duration: 0.12), value: pressingAvatar)
        let tapAction = openActivity ?? openCard
        let a11yLabel = openActivity != nil
            ? L("查看\(senderName)的活动", "View activity for \(senderName)")
            : L("查看\(senderName)的名片", "View contact for \(senderName)")
        let a11yID = openActivity != nil
            ? "chat.message.activity." + message.id
            : "chat.message.contact." + message.id
        if let onLongPressMention {
            avatar
                .contentShape(Circle())
                .onLongPressGesture(
                    minimumDuration: 0.45,
                    maximumDistance: 12,
                    perform: {
                        suppressNextAvatarTap = true
                        pressingAvatar = false
                        UIImpactFeedbackGenerator(style: .light).impactOccurred()
                        onLongPressMention()
                    },
                    onPressingChanged: { pressing in
                        if pressing { suppressNextAvatarTap = false }
                        pressingAvatar = pressing
                    }
                )
                .onTapGesture {
                    if suppressNextAvatarTap {
                        suppressNextAvatarTap = false
                        return
                    }
                    tapAction?()
                }
                .accessibilityElement(children: .ignore)
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(a11yLabel)
                .accessibilityHint(L("轻点查看名片，长按 @ 提及", "Tap to view card, long-press to @mention"))
                .accessibilityIdentifier(a11yID)
                .accessibilityAction { tapAction?() }
                .accessibilityAction(named: L("提及 \(senderName)", "Mention \(senderName)")) { onLongPressMention() }
        } else if let tapAction {
            Button(action: tapAction) { avatar }.buttonStyle(.plain)
                .accessibilityLabel(a11yLabel)
                .accessibilityIdentifier(a11yID)
        } else {
            avatar
        }
    }

    private static let operatorURL = URL(string: "nano-action:task-operator")!

    private var taskNoticeText: AttributedString {
        var notice = ChatText.systemNoticeAttributedText(message.content, participants: participants, baseURL: client.baseURL)
        guard openCard != nil, let actorID = message.system_notice?["actor"]["id"].stringValue else { return notice }
        let name: String
        if let snapshot = message.system_notice?["actor_display_name"].stringValue {
            name = snapshot
        } else if let colon = notice.characters.firstIndex(of: "：") {
            // Older notices displayed a raw ID before the colon. Identity comes only from the actor reference.
            let prefix = String(notice.characters[..<colon])
            let suffix = " (" + actorID + ")"
            name = prefix.hasSuffix(suffix) ? String(prefix.dropLast(suffix.count)) : prefix
            notice.removeSubrange(notice.characters.index(notice.startIndex, offsetBy: name.count)..<colon)
        } else { return notice }
        if !name.isEmpty, let range = notice.range(of: name), range.lowerBound == notice.startIndex {
            notice[range].link = Self.operatorURL
        }
        return notice
    }
    private var bubble: some View {
        HStack(alignment: .top, spacing: 8) {
            // Reserve 4pt + 20pt status slot + 6pt spacing = 30pt (matching confirmed 28pt) so
            // optimistic and confirmed multi-line bubbles share the same width without reflow jump.
            if mine { Spacer(minLength: optimisticLeadingStatus == nil ? 28 : 4) }
            else if message.system_notice == nil { senderAvatar }
            VStack(alignment: mine ? .trailing : .leading, spacing: 6) {
                if message.system_notice == nil && ((showSenderName && !mine) || message.pa_agent_id != nil || message.delegation != nil) {
                    senderIdentity
                }
                if mine, let optimisticLeadingStatus {
                    HStack(alignment: .center, spacing: 6) {
                        optimisticLeadingStatus
                        bubbleMessageContent
                    }
                } else {
                    bubbleMessageContent
                }
                updateWaitNotice
                if hasMetadata { metadata }
            }
            if !mine { Spacer(minLength: 14) }
        }
    }
    private var senderIdentity: some View {
        HStack(spacing: 6) {
            Text(senderName).fixedSize(horizontal: false, vertical: true)
            if message.pa_agent_id != nil { Text(L("PA 代发", "Sent by PA")).foregroundStyle(.secondary).fixedSize() }
            else if let label = message.delegation?["label"].stringValue { Text(label).foregroundStyle(.secondary) }
        }.font(.caption).foregroundStyle(NanoTheme.muted).padding(.horizontal, 4)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(message.pa_agent_id != nil ? senderName + L("，由 PA 代发", ", sent by PA") : senderName + (message.delegation?["label"].stringValue.map { ", " + $0 } ?? ""))
    }
    private var usesNativeTextSelectionMenu: Bool {
        guard onQuoteSelection != nil else { return false }
        let trimmed = message.content.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let isHumanPlain = message.sender_type == "user" && message.pa_agent_id == nil
        if isHumanPlain, message.attachments.isEmpty {
            let extractedRefs = MessageReferenceParser.extract(from: message.content, origin: client.baseURL)
            let visibleContent = MessageReferenceParser.splitFoldedContent(message.content, foldedLines: extractedRefs.foldedLines)
            let displayContent = ChatText.display(visibleContent, participants: participants)
            if visibleContent.isEmpty || DefaultEmojiCatalog.shared.isStandaloneInlineEmojiMessage(displayContent) {
                return false
            }
        }
        return true
    }

    @ViewBuilder private var bubbleMessageContent: some View {
        if let contextMenuActions, !usesNativeTextSelectionMenu {
            messageContent.contextMenu { contextMenuActions() }
        } else {
            messageContent
        }
    }
    private var messageContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let reply = message.reply_to {
                Button {
                    if let locateQuote { locateQuote(reply.message_id) }
                    else { chat.messageLocation = ChatMessageLocation(conversationID: message.conversation_id, messageID: reply.message_id) }
                } label: {
                    ChatReplyLabel(reply: reply, participants: participants)
                        .padding(isStandaloneSticker ? 8 : 0)
                        .background(isStandaloneSticker ? NanoTheme.canvas : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                }.buttonStyle(.plain).accessibilityHint(L("查看原文", "Show original message"))
            }
            if let sticker = message.sticker, message.content.isEmpty {
                StickerMessageView(sticker: sticker)
                    .equatable()
                    .textSelection(.disabled)
            }
            if let notice = message.system_notice {
                Label(notice["kind"].stringValue ?? L("系统通知", "System notice"), systemImage: "info.circle").font(.callout)
                if let name = notice["source_agent_display_name"].stringValue { Text(name).font(.caption).foregroundStyle(.secondary) }
                if let targets = notice["updated_targets"].arrayValue { Text(targets.compactMap(\.stringValue).joined(separator: ", ")).font(.caption) }
            }
            if let batchAnnotations = message.attachment_annotations, !batchAnnotations.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(Array(batchAnnotations.enumerated()), id: \.offset) { idx, item in
                        VStack(alignment: .leading, spacing: 3) {
                            Text("re: \(item.file_name)")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.tint)
                            if let quote = item.anchor?["quote"].stringValue, !quote.isEmpty {
                                Text("“\(quote)”")
                                    .font(.caption)
                                    .foregroundStyle(.secondary)
                                    .lineLimit(2)
                            }
                            Text(item.comment)
                                .font(.body)
                                .foregroundStyle(.primary)
                        }
                        if idx < batchAnnotations.count - 1 {
                            Divider()
                        }
                    }
                }
            }
            let permissionList = message.permission_requests ?? []
            let isStandalonePermissionMessage =
                message.sender_type == "agent"
                && !permissionList.isEmpty
                && !hasProcess
                && (message.process_summary?.total ?? 0) == 0
                && message.attachments.isEmpty
                && message.interactive == nil
                && (message.task_cards?.isEmpty ?? true)
                && (permissionList.contains { $0.worker != nil }
                    || isLegacyPermissionFallbackContent(message.content, permissions: permissionList))
            if !message.content.isEmpty && !isStandalonePermissionMessage {
                let extractedRefs = MessageReferenceParser.extract(from: message.content, origin: client.baseURL)
                let visibleContent = MessageReferenceParser.splitFoldedContent(message.content, foldedLines: extractedRefs.foldedLines)
                if !visibleContent.isEmpty {
                    let displayContent = ChatText.display(visibleContent, participants: participants)
                    let isHumanPlain = message.sender_type == "user" && message.pa_agent_id == nil
                    if isHumanPlain,
                       message.attachments.isEmpty,
                       DefaultEmojiCatalog.shared.isStandaloneInlineEmojiMessage(displayContent) {
                        HumanInlineEmojiTextView(text: displayContent, enlarged: true)
                            .equatable()
                    } else {
                        // Scroll and receipt updates can leave the rendered message body identical.
                        MarkdownView(
                            text: displayContent,
                            client: client,
                            fillsWidth: intelligentUI,
                            enablesNativeSelectionMenu: onQuoteSelection != nil,
                            enableInlineEmojis: isHumanPlain
                        )
                            .equatable()
                            .environment(\.markdownQuoteSelection, onQuoteSelection)
                            .environment(\.markdownOpenThread, onOpenThreadFromSelection)
                    }
                }
                if !extractedRefs.references.isEmpty {
                    MessageReferenceCardsView(references: extractedRefs.references, chat: chat, client: client)
                        .textSelection(.disabled)
                }
            }
            if message.interactive != nil {
                InteractiveCardView(client: client, message: message, chat: chat,
                    readOnly: readOnly || message.interactive?.read_only == true || message.interactive?.superseded_by != nil,
                    presentations: presentations, scroll: scroll)
                    .id(InteractiveCardIdentity(message))
                    .textSelection(.disabled)
            } else {
                if let cachedInteractiveSummary {
                    CachedInteractiveCardPlaceholderView(summary: cachedInteractiveSummary, isOffline: isOffline)
                        .textSelection(.disabled)
                }
                if let optimisticPhotos, !optimisticPhotos.photos.isEmpty {
                    ChatOptimisticPhotoGrid(
                        presentation: optimisticPhotos,
                        onPreview: { previewLocalImage = $0 }
                    )
                    .textSelection(.disabled)
                    let nonPhotoAttachments = message.attachments.filter { !$0.isRenderableRasterImage }
                    ForEach(nonPhotoAttachments.indices, id: \.self) { index in
                        AttachmentView(client: client, attachment: nonPhotoAttachments[index])
                    }
                } else {
                    let rasterAttachments = message.attachments.filter(\.isRenderableRasterImage)
                    let otherAttachments = message.attachments.filter { !$0.isRenderableRasterImage }
                    if !rasterAttachments.isEmpty {
                        ChatConfirmedPhotoGrid(client: client, chat: chat, attachments: rasterAttachments)
                            .textSelection(.disabled)
                    }
                    ForEach(otherAttachments.indices, id: \.self) { index in
                        AttachmentView(client: client, attachment: otherAttachments[index])
                    }
                }
            }
            if let taskCards = message.task_cards, !taskCards.isEmpty {
                TaskEmbeddedCardsView(client: client, chat: chat, refs: taskCards, readOnly: readOnly)
                    .textSelection(.disabled)
            }
            if hasProcess || (message.process_summary?.total ?? 0) > 0 {
                DisclosureGroup(isExpanded: $showProcess) {
                    VStack(alignment: .leading, spacing: 12) {
                        if message.process_summary != nil {
                            Button(L("读取过程详情", "Load process details"), action: refreshed)
                                .buttonStyle(.crewdenChipAccent)
                        }
                        ForEach(processItems) { item in
                            switch item.content {
                            case .thinking(let text): DisclosureGroup(L("思考", "Thinking")) { Text(text).font(.callout).textSelection(.enabled) }
                            case .tool(let tool): toolView(tool)
                            case .other(let label, let value): DisclosureGroup(label) {
                                if let text = value["text"].stringValue ?? value["result"].stringValue { MarkdownView(text: text, client: client) }
                                if let error = value["error"].stringValue { ErrorNotice(message: error) }
                                NavigationLink(L("全部详情", "All details")) { JSONDetailPage(value: value) }
                            }
                            }
                        }
                    }.padding(.top, 8)
                } label: { Label(L("过程", "Process") + " (\(message.process_summary?.total ?? processItems.count))", systemImage: "list.bullet.rectangle").font(.caption) }
                .onChange(of: showProcess) { _, expanded in
                    if expanded && message.process_summary != nil { refreshed() }
                }
            }
            ForEach(permissionList.filter { isStandalonePermissionMessage || $0.worker != nil || $0.status != "resolved" }) { permission in
                ChatPermissionCard(client: client, conversationID: message.conversation_id, messageID: message.id, permission: permission, readOnly: readOnly, refreshed: refreshed)
                    .textSelection(.disabled)
            }
            if message.sender.type == "agent", let operation = message.pa_operation {
                ChatPAOperationCard(chat: chat, message: message, operation: operation,
                                    readOnly: readOnly || isOffline || operationChat == nil, openChat: operationChat)
                    .id(operation.operation_ref)
            }
            ForEach(message.event_source_proposals ?? []) { proposal in
                ChatEventSourceProposalCard(client: client, proposal: proposal, readOnly: readOnly, refreshed: refreshed)
                    .textSelection(.disabled)
            }
            ForEach(message.credential_requests ?? []) { credRequest in
                ChatCredentialRequestCard(
                    client: client,
                    chat: chat,
                    message: message,
                    request: credRequest,
                    readOnly: readOnly,
                    composerEditing: composerEditing,
                    onCardFocus: onCardFocus,
                    refreshed: refreshed
                )
                    .textSelection(.disabled)
            }
            }.padding((intelligentUI || isStandaloneSticker) ? 0 : 10)
                .padding(.trailing, receipts.isEmpty ? 0 : 24)
                .background((intelligentUI || isStandaloneSticker) ? Color.clear : mine ? Color("OutgoingBubble") : NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
                .foregroundStyle(NanoTheme.ink).textSelection(.enabled)
                .overlay(alignment: .bottomTrailing) {
                    if !receipts.isEmpty {
                        MessageReceiptButton(
                            cached: receipts,
                            client: client,
                            conversationID: message.conversation_id,
                            messageID: message.id,
                            receiptRevision: chat.threadRevision
                        )
                        .padding(.bottom, 4)
                    }
                }
                .fullScreenCover(isPresented: Binding(get: { previewLocalImage != nil }, set: { if !$0 { previewLocalImage = nil } })) {
                    if let previewLocalImage {
                        ImagePreview(image: previewLocalImage)
                            .onAppear { chat.activeMediaCoverCount += 1 }
                            .onDisappear { chat.activeMediaCoverCount = max(0, chat.activeMediaCoverCount - 1) }
                    }
                }
    }
    @ViewBuilder private var updateWaitNotice: some View {
        if let wait = message.update_wait {
            Text(wait.notice)
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("message.updateWait")
        }
    }

    private var hasMetadata: Bool {
        if suppressDeliveryMetadata { return false }
        return (usesNativeTextSelectionMenu && contextMenuActions != nil)
            || message.delivery_status == "running"
            || (message.delivery_status == "failed" && receipts.isEmpty)
            || (message.sender_type == "agent" && (message.token_usage != nil || message.elapsed_ms != nil))
    }
    private var metadata: some View {
        HStack(alignment: .center, spacing: 8) {
            if mine { Spacer(minLength: 0) }
            if message.delivery_status == "failed" { Label(mine ? L("发送失败", "Send failed") : L("失败", "Failed"), systemImage: "exclamationmark.circle").foregroundStyle(.red) }
            else if message.delivery_status == "running" { Text(L("进行中", "Running")) }
            if message.sender_type == "agent" {
                if let usage = message.token_usage { ChatUsageView(usage: usage) }
                if !mine { Spacer(minLength: 0) }
                if let ms = message.elapsed_ms { Text(String(format: "%.1fs", ms / 1000)) }
                else if message.delivery_status == "running", let start = nanoDate(message.created_at) {
                    Text(start, style: .timer).monospacedDigit().accessibilityLabel(L("本轮耗时", "Turn duration"))
                }
            }
            if usesNativeTextSelectionMenu, let contextMenuActions {
                Menu {
                    contextMenuActions()
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.muted)
                        .frame(minWidth: 28, minHeight: 22)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(L("更多操作", "More actions"))
                .accessibilityIdentifier("chat.message.more.\(message.id)")
            }
        }.font(.caption2).foregroundStyle(.secondary).padding(.horizontal, 4)
    }
    private var hasProcess: Bool { !(message.tool_calls ?? []).isEmpty || !(message.thinking ?? []).isEmpty || !(message.background_returns ?? []).isEmpty || !(message.reply_process ?? []).isEmpty }
    private struct ProcessItem: Identifiable {
        enum Content { case thinking(String), tool(ChatToolCall), other(String, JSONValue) }
        let id: String; let seq: Int; let content: Content
    }
    private var processItems: [ProcessItem] {
        var items = (message.thinking ?? []).map { ProcessItem(id: "thinking-\($0.seq)", seq: $0.seq, content: .thinking($0.text)) }
        items += (message.tool_calls ?? []).enumerated().map { ProcessItem(id: "tool-\($0.element.id)", seq: $0.element.seq ?? $0.offset, content: .tool($0.element)) }
        items += (message.background_returns ?? []).enumerated().map { ProcessItem(id: "background-\($0.offset)", seq: $0.element["seq"].intValue ?? 0, content: .other(L("后台任务返回", "Background task result"), $0.element)) }
        items += (message.reply_process ?? []).enumerated().map { ProcessItem(id: "reply-\($0.offset)", seq: $0.element["seq"].intValue ?? 0, content: .other($0.element["kind"].stringValue ?? L("回复过程", "Reply process"), $0.element)) }
        return items.sorted { $0.seq < $1.seq }
    }
    private func toolView(_ tool: ChatToolCall) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 6) {
                if let approval = tool.approval { Label(toolApprovalBadgeLabel(approval), systemImage: "hand.raised") }
                if let reason = tool.reason { Text(reason).font(.caption).foregroundStyle(.secondary) }
                if let output = tool.output { Text(output).font(.callout).textSelection(.enabled) }
                if let input = tool.input { NavigationLink(L("输入", "Input")) { JSONDetailPage(value: input) } }
                if let detail = tool.detail { NavigationLink(L("结果详情", "Result details")) { JSONDetailPage(value: detail) } }
            }
        } label: { HStack { Text((tool.emoji ?? "🔧") + " " + tool.name); Spacer(); Text(agentWorkStatus(tool.status)).font(.caption).foregroundStyle(NanoTheme.muted); if let ms = tool.duration_ms { Text(String(format: "%.1fs", ms / 1000)).font(.caption).foregroundStyle(NanoTheme.muted) } } }
    }
}

enum MessageReceiptResolution {
    /// Returns the authoritative server recipient list once fetched, falling back to `cached`
    /// only before the popover fetch completes so removed members never linger and newly added
    /// recipients are never dropped.
    static func resolve(cached: [MessageReceipt], fetched: [MessageReceipt]?) -> [MessageReceipt] {
        fetched ?? cached
    }
}

private struct MessageReceiptButton: View {
    private struct FetchKey: Equatable {
        let revision: Int
        let cachedSignature: [String]
    }

    let cached: [MessageReceipt]
    let client: IMClient
    let conversationID: String
    let messageID: String
    let receiptRevision: Int
    @State private var showDetails = false
    @State private var fetched: [MessageReceipt]?

    private var cachedSignature: [String] {
        cached.map { "\($0.id):\($0.status.rawValue):\($0.display_name)" }
    }

    private var receipts: [MessageReceipt] {
        MessageReceiptResolution.resolve(cached: cached, fetched: fetched)
    }

    private var status: MessageReceipt.Status {
        if receipts.contains(where: { $0.status == .sent }) { return .sent }
        if receipts.contains(where: { $0.status == .received }) { return .received }
        return .read
    }

    var body: some View {
        Button { showDetails = true } label: {
            ReceiptMark(status: status).frame(width: 36, height: 26).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(status.title)
        .accessibilityHint(L("轻点查看消息回执", "Tap to view message receipts"))
        .accessibilityIdentifier("message.receipt")
        .onChange(of: showDetails) { _, open in
            if !open { fetched = nil }
        }
        .popover(isPresented: $showDetails) {
            Group {
                if receipts.count > 5 {
                    ScrollView { receiptRows }.frame(height: 230)
                } else {
                    receiptRows
                }
            }
            .foregroundStyle(NanoTheme.ink)
            .frame(width: 252)
            .presentationCompactAdaptation(.popover)
            .task(id: FetchKey(revision: receiptRevision, cachedSignature: cachedSignature)) {
                struct Detail: Decodable, Sendable, IMHTTPReply {
                    static let imReplies: Set<IMNativeOperation> = [.chatGetMessageDetail]
                    let message: ChatMessage
                }
                let detail: Detail? = try? await client.get("/im/v1/conversations/\(conversationID.pathComponent)/messages/\(messageID.pathComponent)")
                guard !Task.isCancelled, let detail else { return }
                fetched = detail.message.receipts ?? []
            }
        }
    }

    private var receiptRows: some View {
        VStack(spacing: 6) {
            ForEach(receipts) { receipt in
                HStack(spacing: 8) {
                    AvatarView(id: .receipt(receipt), size: 24).accessibilityHidden(true)
                    Text(receipt.display_name).font(.subheadline.weight(.medium))
                    Spacer(minLength: 4)
                    HStack(spacing: 4) {
                        ReceiptMark(status: receipt.status).accessibilityHidden(true)
                        Text(receipt.status.title).font(.caption.weight(.medium))
                    }
                    .foregroundStyle(receipt.status == .read ? NanoTheme.accent : NanoTheme.muted)
                    .padding(.horizontal, 7).padding(.vertical, 4)
                    .background(receipt.status == .read ? NanoTheme.softAccent : NanoTheme.canvas, in: Capsule())
                }.accessibilityElement(children: .combine)
            }
        }.padding(12)
    }
}

private extension MessageReceipt.Status {
    var order: Int {
        switch self {
        case .sent: 0
        case .received: 1
        case .read: 2
        }
    }

    var title: String {
        switch self {
        case .sent: L("待送达", "Pending")
        case .received: L("已送达", "Delivered")
        case .read: L("已读", "Read")
        }
    }
}

private struct ReceiptMark: View {
    let status: MessageReceipt.Status

    var body: some View {
        Path { path in
            path.move(to: CGPoint(x: 1, y: 5))
            path.addLine(to: CGPoint(x: 4, y: 8))
            path.addLine(to: CGPoint(x: 10, y: 2))
            if status != .sent {
                path.move(to: CGPoint(x: 7, y: 8))
                path.addLine(to: CGPoint(x: 13, y: 2))
            }
        }
        .stroke(status == .read ? NanoTheme.accent : NanoTheme.muted,
                style: StrokeStyle(lineWidth: 1.4, lineCap: .round, lineJoin: .round))
        .frame(width: 14, height: 10)
    }
}

private struct ChatUsageView: View {
    let usage: JSONValue
    var body: some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 8) {
                LabeledContent(L("本轮输出", "Turn output"), value: count("output"))
                LabeledContent(L("本轮总用量", "Turn total"), value: count("total"))
                LabeledContent(L("已用上下文", "Context used"), value: count("context_used") + " / " + count("context_window"))
                if let cached = usage["cache_read_tokens"].intValue, let input = usage["cache_total_input_tokens"].intValue {
                    let rate = input > 0 ? Double(cached) / Double(input) * 100 : 0
                    LabeledContent(L("缓存命中", "Cache hits"), value: "\(cached.formatted()) (\(Int(rate.rounded()))%)")
                } else {
                    LabeledContent(L("缓存命中", "Cache hits"), value: "—")
                }
                if let used = usage["context_used"].intValue, let window = usage["context_window"].intValue, window > 0 {
                    let fraction = Double(used) / Double(window)
                    ProgressView(value: min(1, fraction)).tint(fraction >= 0.9 ? .red : fraction >= 0.7 ? .orange : NanoTheme.accent)
                        .accessibilityLabel(L("上下文占用", "Context utilization"))
                    Text(String(format: "%.0f%%", fraction * 100))
                    if fraction >= 0.7 { Text(L("上下文接近上限，可压缩上下文或新建会话。", "Context is approaching its limit. Compact it or start a new conversation.")) }
                }
            }
            .padding(10)
            .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(NanoTheme.border, lineWidth: 1)
            }
        } label: { Text(count("total") + " tokens") }
    }
    private func count(_ key: String) -> String { usage[key].intValue?.formatted() ?? L("未报告", "Unreported") }
}

struct ChatPermissionCard: View {
    let client: IMClient
    let conversationID: String
    let messageID: String
    let permission: ChatPermission
    var readOnly = false
    var locateQuote: ((String) -> Void)?
    let refreshed: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var showParams = false
    @State private var showReasonSheet = false
    @State private var selectedOptionID: String = ""
    @State private var reason = ""
    @State private var busy = false
    @State private var submittingOptionID: String?
    @State private var submitted = false
    @State private var error: String?

    private var isResolved: Bool { permission.status == "resolved" }
    private var isInvalidated: Bool { permission.status == "invalidated" }
    private var isSubmitted: Bool { permission.status == "submitted" || submitted }
    private var isLocallyExpired: Bool {
        guard !isResolved && !isInvalidated && !isSubmitted, let expiresAt = permission.expires_at else { return false }
        return Date().timeIntervalSince1970 * 1000 >= expiresAt
    }
    private var isPendingActionable: Bool { !isResolved && !isInvalidated && !isSubmitted && !readOnly && !isLocallyExpired }

    private var presentation: PermissionPresentation {
        var effective = permission
        if submitted && effective.status == "pending" {
            effective.status = "submitted"
        }
        return presentPermissionRequest(permission: effective)
    }

    private var workerSubtitle: String? {
        guard let worker = permission.worker else { return nil }
        let runtimeName = worker.runtime_display_name ?? worker.runtimeDisplayName ?? worker.runtime
        if worker.isMainAgent == true || worker.label.isEmpty {
            return runtimeName
        }
        return "\(runtimeName) · \(worker.label)"
    }

    private var expiryText: String? {
        guard !isResolved && !isInvalidated && !isSubmitted, let expiresAt = permission.expires_at else { return nil }
        let remainingMs = expiresAt - Date().timeIntervalSince1970 * 1000
        if remainingMs <= 0 {
            return L("正在确认超时状态…", "Checking expiration…")
        }
        if remainingMs < 60_000 {
            let seconds = max(1, Int(ceil(remainingMs / 1000.0)))
            return L("约 \(seconds) 秒内有效", "Expires in ~\(seconds)s")
        }
        let minutes = max(1, Int(ceil(remainingMs / 60_000.0)))
        return L("约 \(minutes) 分钟内有效", "Expires in ~\(minutes)m")
    }

    private func isRejectOption(_ option: ChatPermissionOption, index: Int) -> Bool {
        let key = (option.id + " " + option.label).lowercased()
        if key.contains("deny") || key.contains("reject") || key.contains("cancel")
            || key.contains("拒绝") || key.contains("暂不") || key.contains("取消") {
            return true
        }
        return index > 0 && permission.options.count == 2
    }

    private func localizedOptionLabel(_ option: ChatPermissionOption) -> String {
        switch option.id {
        case "allow_once": return L("允许本次", "Allow once")
        case "allow_session": return L("本会话内允许", "Allow for session")
        case "allow_always": return L("总是允许", "Always allow")
        case "deny": return L("拒绝", "Deny")
        default: return option.label
        }
    }

    private var statusSymbol: String {
        switch presentation.statusTone {
        case "allowed": return "checkmark.circle.fill"
        case "denied": return "xmark.circle.fill"
        case "timed_out": return "clock.badge.exclamationmark"
        case "submitted": return "clock.arrow.circlepath"
        case "neutral": return "slash.circle"
        default: return "hand.raised.fill"
        }
    }

    private var statusBadgeTone: CrewdenIconTone {
        switch presentation.statusTone {
        case "allowed": return .success
        case "denied": return .danger
        case "timed_out", "pending": return .warm
        case "submitted": return .brand
        default: return .neutral
        }
    }

    private var statusForegroundColor: Color {
        switch presentation.statusTone {
        case "allowed": return .green
        case "denied": return .red
        case "timed_out", "pending": return .orange
        case "submitted": return NanoTheme.accent
        default: return NanoTheme.muted
        }
    }

    var body: some View {
        let viewModel = presentation
        VStack(alignment: .leading, spacing: 10) {
            Group {
                if dynamicTypeSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: 8) {
                        headerIdentity(viewModel)
                        paramsToggleButton
                    }
                } else {
                    HStack(alignment: .center, spacing: 8) {
                        headerIdentity(viewModel)
                        Spacer(minLength: 4)
                        paramsToggleButton
                    }
                }
            }

            if let target = viewModel.target, !showParams {
                Text(target)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(NanoTheme.ink)
                    .lineLimit(3)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 7)
                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(NanoTheme.border, lineWidth: 1)
                    }
            }

            if let contextReason = viewModel.contextReason {
                Text(contextReason)
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let decisionReason = viewModel.decisionReason {
                HStack(alignment: .top, spacing: 4) {
                    Text(L("拒绝说明：", "Denial note:"))
                        .font(.caption.weight(.semibold))
                    Text(decisionReason)
                        .font(.caption)
                }
                .foregroundStyle(.red)
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.red.opacity(0.08), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            if let expiryText {
                Text(expiryText)
                    .font(.caption2)
                    .foregroundStyle(isLocallyExpired ? Color.orange : NanoTheme.muted)
            }

            if showParams {
                VStack(alignment: .leading, spacing: 8) {
                    if !permission.tool_name.isEmpty {
                        Text(L("工具：", "Tool: ") + permission.tool_name)
                            .font(.system(.caption2, design: .monospaced))
                            .foregroundStyle(NanoTheme.muted)
                    }
                    ViewThatFits(in: .vertical) {
                        Text(permission.tool_input.prettyPrinted)
                            .font(.system(.caption2, design: .monospaced))
                            .foregroundStyle(NanoTheme.ink)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        ScrollView(.vertical, showsIndicators: true) {
                            Text(permission.tool_input.prettyPrinted)
                                .font(.system(.caption2, design: .monospaced))
                                .foregroundStyle(NanoTheme.ink)
                                .fixedSize(horizontal: false, vertical: true)
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                        .frame(height: 180)
                    }
                    .frame(maxHeight: 180)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(NanoTheme.border, lineWidth: 1)
                    }

                    NavigationLink {
                        JSONDetailPage(value: permission.tool_input)
                    } label: {
                        Label(L("查看原始 JSON", "Inspect raw JSON"), systemImage: "doc.text.magnifyingglass")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(NanoTheme.accent)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(NanoTheme.softAccent, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }

            if isResolved || isInvalidated {
                HStack(spacing: 6) {
                    Image(systemName: statusSymbol).foregroundStyle(statusForegroundColor)
                    Text(viewModel.statusLabel)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(statusForegroundColor)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else if isSubmitted {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.mini).tint(NanoTheme.accent)
                    Text(L("已提交，等待确认", "Submitted, awaiting confirmation"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.accent)
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 7)
                .background(NanoTheme.softAccent, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else if isPendingActionable {
                actionButtons
                if !permission.options.isEmpty {
                    HStack {
                        Spacer()
                        Button {
                            selectedOptionID = permission.options.first?.id ?? ""
                            reason = ""
                            error = nil
                            showReasonSheet = true
                        } label: {
                            HStack(spacing: 3) {
                                Text(L("附带说明", "Add a note"))
                                Image(systemName: "chevron.right").font(.caption2.weight(.semibold))
                            }
                            .font(.caption.weight(.medium))
                            .foregroundStyle(NanoTheme.muted)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 4)
                        }
                        .buttonStyle(.plain)
                        .disabled(busy)
                    }
                }
            } else if !isLocallyExpired {
                Text(L("当前会话只读，无法处理审批", "Read-only conversation; approval unavailable"))
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
            }

            if let error {
                CrewdenFeedbackBanner(error: error, retryTitle: L("刷新状态", "Refresh"), onRetry: refreshed)
            }
        }
        .padding(12)
        .background(isResolved || isInvalidated ? NanoTheme.canvas : NanoTheme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(isPendingActionable ? NanoTheme.accent.opacity(0.26) : NanoTheme.border, lineWidth: 1)
        }
        .textSelection(.disabled)
        .sheet(isPresented: $showReasonSheet) { reasonSheet }
    }

    private func headerIdentity(_ viewModel: PermissionPresentation) -> some View {
        HStack(alignment: .center, spacing: 8) {
            CrewdenIconBadge(
                symbol: statusSymbol,
                tone: statusBadgeTone,
                size: 28
            )
            VStack(alignment: .leading, spacing: 2) {
                Text(viewModel.statusLabel)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(statusForegroundColor)
                    .fixedSize(horizontal: false, vertical: true)
                Text(viewModel.title)
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(NanoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle = workerSubtitle {
                    Text(subtitle)
                        .font(.caption2)
                        .foregroundStyle(NanoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private var paramsToggleButton: some View {
        Button {
            withAnimation(.easeInOut(duration: 0.16)) { showParams.toggle() }
        } label: {
            HStack(spacing: 3) {
                Text(showParams ? L("收起", "Hide") : L("详情", "Details"))
                Image(systemName: showParams ? "chevron.up" : "chevron.down")
                    .font(.caption2.weight(.bold))
            }
        }
        .buttonStyle(.crewdenChip)
    }

    @ViewBuilder
    private var actionButtons: some View {
        let indexed = Array(permission.options.enumerated())
        if indexed.count == 2 && !dynamicTypeSize.isAccessibilitySize {
            HStack(spacing: 8) {
                ForEach(indexed, id: \.element.id) { index, option in
                    optionButton(option, index: index)
                }
            }
        } else {
            VStack(spacing: 8) {
                ForEach(indexed, id: \.element.id) { index, option in
                    optionButton(option, index: index)
                }
            }
        }
    }

    @ViewBuilder
    private func optionButton(_ option: ChatPermissionOption, index: Int) -> some View {
        let isReject = isRejectOption(option, index: index)
        let isPrimary = index == 0 && !isReject
        let isSubmittingThis = busy && submittingOptionID == option.id
        Button {
            Task { await submit(option, reasonText: nil) }
        } label: {
            HStack(spacing: 6) {
                if isSubmittingThis {
                    ProgressView().controlSize(.mini).tint(isPrimary ? NanoTheme.surface : NanoTheme.ink)
                }
                VStack(spacing: 1) {
                    Text(localizedOptionLabel(option))
                    if !option.description.isEmpty && permission.options.count != 2 {
                        Text(option.description)
                            .font(.caption2)
                            .opacity(0.8)
                    }
                }
            }
        }
        .buttonStyle(CrewdenButtonStyle(isPrimary ? .primary : (isReject ? .outline : .secondary), fullWidth: true))
        .disabled(busy)
    }

    private var reasonSheet: some View {
        let chosen = permission.options.first { $0.id == selectedOptionID } ?? permission.options.first
        return NavigationStack {
            CrewdenFormPage {
                CrewdenSection(L("选择决定", "Choose decision")) {
                    ForEach(Array(permission.options.enumerated()), id: \.element.id) { index, option in
                        if index > 0 { CrewdenDivider() }
                        Button {
                            selectedOptionID = option.id
                        } label: {
                            CrewdenRow(localizedOptionLabel(option), subtitle: option.description.isEmpty ? nil : option.description) {
                                Image(systemName: chosen?.id == option.id ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(chosen?.id == option.id ? NanoTheme.accent : NanoTheme.muted)
                            }
                        }
                        .buttonStyle(.plain)
                    }
                }
                CrewdenSection(L("补充说明（可选）", "Reason (optional)")) {
                    CrewdenFieldRow(
                        label: L("给助手的说明", "Note for assistant"),
                        prompt: L("说明原因或约束条件", "Explain why or add constraints"),
                        text: $reason,
                        axis: .vertical,
                        lineLimit: 3...6
                    )
                }
                CrewdenFeedbackBanner(error: error)
                if let chosen {
                    Button(busy ? L("提交中…", "Submitting…") : L("提交决定", "Submit decision")) {
                        Task { await submit(chosen, reasonText: reason) }
                    }
                    .buttonStyle(.crewdenPrimaryFull)
                    .disabled(busy)
                }
            }
            .navigationTitle(L("附带说明审批", "Approve with note"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(L("取消", "Cancel")) { showReasonSheet = false }.disabled(busy)
                }
            }
        }
    }

    private func submit(_ option: ChatPermissionOption, reasonText: String?) async {
        guard !readOnly, !busy else { return }
        struct Body: Encodable, Sendable, IMHTTPBody {
            static let imRequests: Set<IMNativeOperation> = [.chatRelayPermission]
            let message_id: String; let decision: String; let reason: String?
        }
        let trimmedReason = option.id == "deny" ? reasonText?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
        busy = true; submittingOptionID = option.id; error = nil
        defer { busy = false; submittingOptionID = nil }
        do {
            let _: JSONValue = try await client.send(
                "/im/v1/conversations/\(conversationID.pathComponent)/permissions/\(permission.id.pathComponent)",
                body: Body(message_id: messageID, decision: option.id, reason: trimmedReason?.isEmpty == false ? trimmedReason : nil)
            )
            submitted = true; showReasonSheet = false; refreshed()
        } catch {
            self.error = error.localizedDescription
            if (error as? APIError)?.status == 409 { refreshed() }
        }
    }
}

struct ChatEventSourceProposalCard: View {
    let client: IMClient
    let proposal: ChatEventSourceProposal
    let readOnly: Bool
    let refreshed: () -> Void
    @Environment(\.openURL) private var openURL
    @State private var busy = false
    @State private var error: String?

    static func settingsURL(for agentID: String, origin: URL) -> URL? {
        InAppIMLinkResolver.resolveOpenURL(
            "/settings/agents/\(agentID.pathComponent)?view=events",
            origin: origin
        )
    }

    private var isFaultRepair: Bool {
        proposal.origin == "fault_repair"
    }

    private var actionTitle: String {
        if isFaultRepair { return L("同源修复更新", "Same-source repair update") }
        switch proposal.action {
        case "create": return L("新增外部事件源", "Add event source")
        case "update": return L("更新外部事件源", "Update event source")
        case "disable": return L("停用外部事件源", "Disable event source")
        default: return L("删除外部事件源", "Delete event source")
        }
    }

    private var statusTitle: String {
        switch proposal.status {
        case "confirmed": return L("已确认生效", "Confirmed")
        case "cancelled": return L("已取消", "Cancelled")
        case "expired": return L("已过期", "Expired")
        default: return isFaultRepair ? L("待确认更新", "Awaiting update confirmation") : L("待主人确认", "Pending confirmation")
        }
    }

    private var statusTone: CrewdenIconTone {
        switch proposal.status {
        case "confirmed": .success
        case "cancelled", "expired": .neutral
        default: .warm
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if isFaultRepair {
                HStack(spacing: 6) {
                    Text(L("故障诊断触发 · 同源修复更新", "From fault diagnosis · code repair"))
                        .font(.caption2.weight(.semibold))
                        .padding(.horizontal, 7).padding(.vertical, 3)
                        .background(Color.orange.opacity(0.14), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .foregroundStyle(.orange)
                    Text(L("接入范围与密钥不变", "Scope & secrets unchanged"))
                        .font(.caption2).foregroundStyle(NanoTheme.muted)
                }
            }
            HStack(alignment: .center, spacing: 8) {
                CrewdenIconBadge(symbol: "bolt.horizontal.circle", tone: isFaultRepair ? .warm : .brand, size: 28)
                Text("\(actionTitle)：\(proposal.display_name)")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NanoTheme.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                CrewdenStatusPill(text: statusTitle, tone: statusTone)
            }
            if isFaultRepair {
                VStack(alignment: .leading, spacing: 6) {
                    if let diag = proposal.diagnosis_summary, !diag.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L("哪里出了问题", "What broke")).font(.caption2.weight(.medium)).foregroundStyle(NanoTheme.muted)
                            Text(diag).font(.caption).foregroundStyle(NanoTheme.ink)
                        }
                    }
                    if let change = proposal.change_summary, !change.isEmpty {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(L("本次修复改动", "What changed")).font(.caption2.weight(.medium)).foregroundStyle(NanoTheme.muted)
                            Text(change).font(.caption).foregroundStyle(NanoTheme.ink)
                        }
                    }
                    HStack(spacing: 5) {
                        Circle().fill(Color.green).frame(width: 6, height: 6)
                        Text(L("零凭据隔离样本试跑通过", "Zero-credential isolated sample dry-run passed"))
                            .font(.caption2.weight(.medium)).foregroundStyle(.green)
                    }
                    if (proposal.diff_preview?.isEmpty == false) || (proposal.artifact_digest?.isEmpty == false) {
                        DisclosureGroup(L("查看代码改动预览与摘要", "View diff preview & digest")) {
                            VStack(alignment: .leading, spacing: 6) {
                                if let diff = proposal.diff_preview, !diff.isEmpty {
                                    Text(diff)
                                        .font(.system(.caption2, design: .monospaced))
                                        .foregroundStyle(NanoTheme.ink)
                                        .textSelection(.enabled)
                                }
                                if let digest = proposal.artifact_digest, !digest.isEmpty {
                                    Text("SHA-256: \(digest.prefix(16))…")
                                        .font(.system(.caption2, design: .monospaced))
                                        .foregroundStyle(NanoTheme.muted)
                                }
                            }
                            .padding(.top, 4)
                        }
                        .font(.caption2.weight(.medium))
                    }
                }
                .padding(9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            } else if !proposal.summary_items.isEmpty {
                let filtered = proposal.summary_items.filter { item in
                    !((item.label == "名称" || item.label == "Name") && item.value.trimmingCharacters(in: .whitespacesAndNewlines) == proposal.display_name.trimmingCharacters(in: .whitespacesAndNewlines))
                }
                let isTech: (ChatEventSourceProposalItem) -> Bool = { item in
                    ["启动命令", "启动参数", "工作目录", "Command", "Args", "Working directory"].contains(item.label)
                }
                let humanItems = filtered.filter { !isTech($0) }
                let primaryItems = Array(humanItems.prefix(3))
                let extraItems = Array(humanItems.dropFirst(3)) + filtered.filter { isTech($0) }
                VStack(alignment: .leading, spacing: 5) {
                    ForEach(Array(primaryItems.enumerated()), id: \.offset) { _, item in
                        HStack(alignment: .top, spacing: 8) {
                            Text(item.label).font(.caption).foregroundStyle(NanoTheme.muted).frame(width: 72, alignment: .leading)
                            Text(item.value).font(.caption).foregroundStyle(NanoTheme.ink).textSelection(.enabled)
                        }
                    }
                    if !extraItems.isEmpty {
                        DisclosureGroup(L("查看技术细节", "Technical details")) {
                            VStack(alignment: .leading, spacing: 4) {
                                ForEach(Array(extraItems.enumerated()), id: \.offset) { _, item in
                                    HStack(alignment: .top, spacing: 8) {
                                        Text(item.label).font(.caption2).foregroundStyle(NanoTheme.muted).frame(width: 72, alignment: .leading)
                                        Text(item.value).font(.caption2).foregroundStyle(NanoTheme.ink).textSelection(.enabled)
                                    }
                                }
                            }
                            .padding(.top, 4)
                        }
                        .font(.caption2.weight(.medium))
                    }
                }
                .padding(9)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            }
            Text(L("安全边界：外部事件是不可信输入，不会绕过审批直接触发未授权高风险动作。", "Security boundary: External events are untrusted inputs and cannot bypass approval."))
                .font(.caption2)
                .foregroundStyle(NanoTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
            CrewdenFeedbackBanner(error: error)
            if proposal.status == "pending" {
                Text(L("请在网页端或桌面端确认此变更并查看一次性凭据；也可以在下方直接取消。", "Confirm this change on Web or Desktop (required for OAuth, local scripts, or one-time Webhook tokens), or cancel below."))
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                if !readOnly {
                    Button(busy ? L("取消中…", "Cancelling…") : L("取消提案", "Cancel proposal"), role: .destructive) {
                        Task { await cancel() }
                    }
                    .buttonStyle(.crewdenDestructive)
                    .disabled(busy)
                }
            } else if proposal.status == "confirmed",
                      let url = Self.settingsURL(for: proposal.agent_id, origin: client.baseURL) {
                Button {
                    openURL(url)
                } label: {
                    Text(L("前往事件源设置页查看 →", "View in Event Sources →"))
                        .font(.caption.weight(.medium))
                        .foregroundStyle(NanoTheme.accent)
                }
                .buttonStyle(.plain)
            }
        }
        .chatProposalSurface()
        .overlay {
            if isFaultRepair {
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .strokeBorder(Color.orange.opacity(0.35), lineWidth: 1)
            }
        }
        .textSelection(.disabled)
    }

    private func cancel() async {
        busy = true; error = nil; defer { busy = false }
        do {
            let _: JSONValue = try await client.send(
                "/im/v1/event-source-proposals/\(proposal.proposal_id.pathComponent)/cancel",
                body: [String: String]()
            )
            refreshed()
        } catch {
            self.error = error.localizedDescription
        }
    }
}

struct ChatEventSourceServiceCardView: View {
    let client: IMClient
    let card: ChatEventSourceServiceCard
    @Environment(\.openURL) private var openURL

    private var isRecovered: Bool { card.health_phase == "healthy" || card.reason_code == "recovered" }
    private var isAuthExpired: Bool { card.health_phase == "auth_expired" || card.reason_code == "auth_expired" }

    private var statusTitle: String {
        if isRecovered { return L("已恢复正常", "Recovered") }
        if isAuthExpired { return L("需重新授权", "Reauth required") }
        return L("已暂停 · 待处理", "Paused · action needed")
    }

    private var statusTone: CrewdenIconTone {
        if isRecovered { return .success }
        if isAuthExpired { return .warm }
        return .danger
    }

    private var bodyText: String {
        if isRecovered {
            return L("「\(card.display_name)」已恢复正常监听，期间无须额外操作。", "\"\(card.display_name)\" has recovered and resumed monitoring.")
        }
        if isAuthExpired {
            return L("「\(card.display_name)」授权已失效，监听已暂停。请在方便时前往设置页重新授权。", "\"\(card.display_name)\" needs re-authorization. Open Event Sources settings whenever convenient.")
        }
        return L("「\(card.display_name)」已暂停自动重试，助手当前暂无法主动联系你。请在方便时前往设置页查看或手动重试。", "\"\(card.display_name)\" is paused and your assistant could not reach you right now. Open Event Sources settings whenever convenient.")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .center, spacing: 8) {
                Text(L("系统状态提醒", "System status notice"))
                    .font(.caption2.weight(.medium))
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .foregroundStyle(NanoTheme.muted)
                Text(card.display_name)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NanoTheme.ink)
                Spacer(minLength: 4)
                CrewdenStatusPill(text: statusTitle, tone: statusTone)
            }
            Text(bodyText)
                .font(.caption)
                .foregroundStyle(NanoTheme.ink)
                .fixedSize(horizontal: false, vertical: true)
            if card.last_success_at != nil || (card.gap_from != nil && card.gap_to != nil) {
                VStack(alignment: .leading, spacing: 4) {
                    if let lastOk = card.last_success_at {
                        HStack(spacing: 4) {
                            Text(L("上次成功：", "Last success: ")).font(.caption2).foregroundStyle(NanoTheme.muted)
                            NanoDateTime(value: lastOk).font(.caption2).foregroundStyle(NanoTheme.muted)
                        }
                    }
                    if let from = card.gap_from, let to = card.gap_to {
                        HStack(spacing: 4) {
                            Text(L("中断窗口：", "Gap window: ")).font(.caption2).foregroundStyle(.orange)
                            NanoDateTime(value: from).font(.caption2).foregroundStyle(.orange)
                            Text("–").font(.caption2).foregroundStyle(.orange)
                            NanoDateTime(value: to).font(.caption2).foregroundStyle(.orange)
                        }
                    }
                }
                .padding(8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
            HStack {
                Text(L("静音提醒 · 恢复后自动原地更新", "Muted notice · updates in place upon recovery"))
                    .font(.caption2).foregroundStyle(NanoTheme.muted)
                Spacer()
                if let url = InAppIMLinkResolver.resolveOpenURL(card.settings_path, origin: client.baseURL) {
                    Button {
                        openURL(url)
                    } label: {
                        Text(L("打开事件源设置页 →", "Open Event Sources →"))
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(NanoTheme.accent)
                    }
                    .buttonStyle(.plain)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(NanoTheme.border, lineWidth: 1)
        }
    }
}

/// Shared single-image and 2-column grid layout for confirmed raster image attachments.
private struct ChatConfirmedPhotoGrid: View {
    let client: IMClient
    let chat: ChatStore
    let attachments: [ChatAttachment]
    @Environment(\.localMediaImageStore) private var localMediaStore
    @State private var galleryIndex: Int?
    @State private var previewThumbs: [Int: UIImage] = [:]

    private let columns = [
        GridItem(.flexible(), spacing: 4),
        GridItem(.flexible(), spacing: 4)
    ]

    var body: some View {
        if attachments.count == 1, let first = attachments.first {
            ProtectedImageView(
                client: client,
                source: first.url,
                label: first.file_name ?? "",
                contentType: first.content_type,
                fillsCell: false
            )
        } else {
            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(attachments.indices, id: \.self) { index in
                    let attachment = attachments[index]
                    ProtectedImageView(
                        client: client,
                        source: attachment.url,
                        label: attachment.file_name ?? "",
                        contentType: attachment.content_type,
                        fillsCell: true,
                        onTapOverride: { thumb in
                            if let thumb { previewThumbs[index] = thumb }
                            galleryIndex = index
                        }
                    )
                    .frame(height: 132)
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
            }
            .frame(minWidth: 220, maxWidth: 280)
            .fullScreenCover(isPresented: Binding(get: { galleryIndex != nil }, set: { if !$0 { galleryIndex = nil } })) {
                if let startIndex = galleryIndex {
                    let galleryItems: [ImageGalleryItem] = attachments.enumerated().map { idx, att in
                        let local = localMediaStore?.image(for: att.url)
                        let placeholder = local ?? previewThumbs[idx]
                        let fetch: (() async throws -> UIImage)? = local != nil ? nil : {
                            let bytes = try await client.protectedResource(att.url).0
                            guard let original = UIImage(data: bytes) else { throw URLError(.cannotDecodeContentData) }
                            return original
                        }
                        return ImageGalleryItem(id: "\(idx)-\(att.url)", image: placeholder, fetchOriginal: fetch)
                    }
                    ImageGalleryPreview(items: galleryItems, initialIndex: startIndex)
                        .onAppear { chat.activeMediaCoverCount += 1 }
                        .onDisappear { chat.activeMediaCoverCount = max(0, chat.activeMediaCoverCount - 1) }
                }
            }
        }
    }
}

/// Identical single-image and 2-column grid layout for optimistic outgoing photos,
/// overlaying upload progress/cancel and retry controls directly on the bubble media.
private struct ChatOptimisticPhotoGrid: View {
    let presentation: OptimisticPhotoPresentation
    let onPreview: (UIImage) -> Void
    @Environment(\.localMediaImageStore) private var localMediaImageStore

    private let columns = [
        GridItem(.flexible(), spacing: 4),
        GridItem(.flexible(), spacing: 4)
    ]

    var body: some View {
        if presentation.photos.count == 1, let photo = presentation.photos.first {
            photoTile(photo, fillsCell: false)
        } else {
            LazyVGrid(columns: columns, spacing: 4) {
                ForEach(presentation.photos) { photo in
                    photoTile(photo, fillsCell: true)
                        .frame(height: 132)
                        .clipShape(RoundedRectangle(cornerRadius: 10))
                }
            }
            .frame(minWidth: 220, maxWidth: 280)
        }
    }

    @ViewBuilder
    private func photoImage(_ uiImage: UIImage, fillsCell: Bool) -> some View {
        if fillsCell {
            Color.clear
                .overlay {
                    Image(uiImage: uiImage)
                        .resizable()
                        .scaledToFill()
                }
                .clipped()
        } else {
            Image(uiImage: uiImage)
                .resizable()
                .scaledToFit()
                .frame(maxHeight: 280)
                .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }

    @ViewBuilder
    private func photoTile(_ photo: DraftPhoto, fillsCell: Bool) -> some View {
        let uiImage = localMediaImageStore?.image(for: "draft://\(photo.id.uuidString)") ?? UIImage(data: photo.data)
        let isUploading = presentation.uploadingIDs.contains(photo.id)
        let isPhotoFailed = presentation.failedIDs.contains(photo.id)
        ZStack {
            if let uiImage {
                if isUploading || isPhotoFailed {
                    photoImage(uiImage, fillsCell: fillsCell)
                } else {
                    Button { onPreview(uiImage) } label: {
                        photoImage(uiImage, fillsCell: fillsCell)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(L("查看图片", "View image"))
                }
            } else {
                RoundedRectangle(cornerRadius: 10)
                    .fill(NanoTheme.canvas)
                    .frame(minHeight: 120)
            }

            if isUploading {
                ZStack {
                    Color.black.opacity(0.36)
                    ProgressView()
                        .tint(.white)
                        .padding(12)
                        .background(Color.black.opacity(0.55), in: Circle())
                }
                .overlay(alignment: .topTrailing) {
                    if presentation.canCancel {
                        Button(action: presentation.onCancel) {
                            Image(systemName: "xmark")
                                .font(.system(size: 10, weight: .bold))
                                .foregroundStyle(.white)
                                .frame(width: 24, height: 24)
                                .background(Color.black.opacity(0.72), in: Circle())
                                .frame(width: 34, height: 34, alignment: .topTrailing)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .padding(6)
                        .accessibilityLabel(L("取消发送", "Cancel send"))
                        .accessibilityIdentifier("optimistic.photo.cancel")
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 10))
            } else if isPhotoFailed {
                let reedit = presentation.isNonRetryable
                Button(action: presentation.onRetry) {
                    ZStack {
                        Color.black.opacity(0.42)
                        VStack(spacing: 4) {
                            Image(systemName: reedit ? "pencil" : "arrow.clockwise")
                                .font(.system(size: 16, weight: .semibold))
                            Text(reedit ? L("重新编辑", "Re-edit") : L("点击重试", "Tap to retry"))
                                .font(.caption2.weight(.semibold))
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Color.black.opacity(0.62), in: Capsule())
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .accessibilityElement(children: .ignore)
                .accessibilityAddTraits(.isButton)
                .accessibilityLabel(reedit ? L("重新编辑", "Re-edit") : L("重试上传", "Retry upload"))
                .accessibilityIdentifier(reedit ? "optimistic.photo.reedit" : "optimistic.photo.retry")
            }
        }
    }
}

/// Consumer-agnostic native iOS protected credential handoff card (CryptoKit X25519 + 6-field AAD).
/// Supports PA and ordinary Agents with explicit requester identity, full-wrapping target binding,
/// and 3-tier plain-language privacy notices (`host_only`, `controlled_cli`, `ssh_local`).
struct ChatCredentialRequestCard: View {
    let client: IMClient
    let chat: ChatStore
    let message: ChatMessage
    let request: ChatCredentialRequest
    let readOnly: Bool
    var composerEditing = false
    var onCardFocus: (() -> Void)?
    let refreshed: () -> Void

    @State private var resolvedOverride: ChatCredentialRequest?
    @State private var values: [String: String] = [:]
    @State private var revealed: [String: Bool] = [:]
    @State private var busyAction: String?
    @State private var error: String?
    @FocusState private var focusedField: String?

    private var effective: ChatCredentialRequest {
        request.status != "pending" ? request : (resolvedOverride ?? request)
    }

    private var isPending: Bool { effective.status == "pending" }

    private var localMaybeExpired: Bool {
        guard isPending else { return false }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let date = iso.date(from: effective.expires_at) {
            return Date() >= date
        }
        let fallback = ISO8601DateFormatter()
        if let date = fallback.date(from: effective.expires_at) {
            return Date() >= date
        }
        return false
    }

    private var allFieldsFilled: Bool {
        effective.fields.allSatisfy { field in
            if field.required == false { return true }
            return !(values[field.key]?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        }
    }

    private var hasAnyInput: Bool {
        effective.fields.contains { !(values[$0.key]?.isEmpty ?? true) }
    }

    private var statusTitle: String {
        switch effective.status {
        case "verified": return L("已接通", "Connected")
        case "cancelled": return L("已取消", "Cancelled")
        case "expired": return L("已过期", "Expired")
        default: return L("待填写", "Pending")
        }
    }

    private var statusTone: CrewdenIconTone {
        switch effective.status {
        case "verified": .success
        case "cancelled", "expired": .neutral
        default: .warm
        }
    }

    private var effectivePrivacyKind: String {
        effective.privacy_notice_kind ?? "host_only"
    }

    private var effectiveDeliveryMode: String {
        effective.delivery_mode ?? "mcp"
    }

    private var isControlledCli: Bool {
        effectivePrivacyKind == "controlled_cli" || effectiveDeliveryMode == "cli"
    }

    private var privacyNoticeText: String {
        switch effectivePrivacyKind {
        case "controlled_cli":
            return L(
                "仅保存在你的电脑本地，只在运行上方这条命令时临时传给该命令，不进入聊天记录；系统会尽力遮蔽命令输出里的密钥。",
                "Saved only on your computer and passed only when running the command above. Never enters chat history, and outputs are redacted on a best-effort basis."
            )
        case "ssh_local":
            return L(
                "仅保存在你的电脑本地，仅用于连接上方声明的远程主机，不进入聊天记录，也不会发给模型。",
                "Saved only on your computer and used solely to connect to the host declared above. Never enters chat history or model context."
            )
        default:
            return L(
                "仅保存在你的电脑本地并直接发往上方服务，不进入聊天记录，也不会发给模型。",
                "Saved only on your computer and sent directly to the service above. Never enters chat history or model context."
            )
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // Section 1: Requester identity + title + status badge
            HStack(alignment: .top, spacing: 8) {
                CrewdenIconBadge(symbol: "key.fill", tone: .brand, size: 28)
                VStack(alignment: .leading, spacing: 2) {
                    if let requester = effective.requester_display_name, !requester.isEmpty {
                        Text(L("发起方：", "Requested by: ") + requester)
                            .font(.caption2.weight(.medium))
                            .foregroundStyle(NanoTheme.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("credential.requester")
                    }
                    Text(effective.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(NanoTheme.ink)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                CrewdenStatusPill(text: statusTitle, tone: statusTone)
            }

            // Section 2: Non-truncating target binding summary + description + official guide link
            if let target = effective.target_display, !target.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    Text(L("目标与绑定", "Target & binding"))
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(NanoTheme.muted)
                    Text(target)
                        .font(.caption.monospaced())
                        .foregroundStyle(NanoTheme.ink)
                        .lineLimit(nil)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("credential.target")
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(NanoTheme.border, lineWidth: 1)
                }
            }

            if !effective.description.isEmpty {
                Text(effective.description)
                    .font(.caption)
                    .foregroundStyle(NanoTheme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let rawUrl = effective.official_url, let url = URL(string: rawUrl), ["http", "https"].contains(url.scheme?.lowercased() ?? "") {
                Link(destination: url) {
                    Label(L("前往官方获取凭据", "Get credentials from official site"), systemImage: "arrow.up.right.square")
                        .font(.caption.weight(.medium))
                }
            }

            if localMaybeExpired {
                Text(L("该卡片按本机时间可能已超过有效期，你仍可尝试提交，最终以服务端校验为准。", "This card may have expired according to your device clock. You can still try submitting; the server clock is authoritative."))
                    .font(.caption)
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            // Section 3: 3-tier plain-language privacy notice (above inputs) + masked inputs
            if isPending {
                HStack(alignment: .top, spacing: 6) {
                    Image(systemName: isControlledCli ? "exclamationmark.shield.fill" : "lock.shield")
                        .font(.caption)
                        .foregroundStyle(isControlledCli ? Color.orange : NanoTheme.muted)
                        .padding(.top, 1)
                    Text(privacyNoticeText)
                        .font(.caption2)
                        .foregroundStyle(isControlledCli ? Color.orange : NanoTheme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, isControlledCli ? 10 : 0)
                .padding(.vertical, isControlledCli ? 8 : 0)
                .background(
                    isControlledCli ? Color.orange.opacity(0.10) : Color.clear,
                    in: RoundedRectangle(cornerRadius: 8, style: .continuous)
                )
                .overlay {
                    if isControlledCli {
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .strokeBorder(Color.orange.opacity(0.35), lineWidth: 1)
                    }
                }
                .accessibilityIdentifier("credential.privacy.\(effectivePrivacyKind)")

                VStack(alignment: .leading, spacing: 8) {
                    ForEach(effective.fields) { field in
                        VStack(alignment: .leading, spacing: 4) {
                            Text(field.label)
                                .font(.caption.weight(.medium))
                                .foregroundStyle(NanoTheme.ink)
                            HStack(spacing: 6) {
                                let binding = Binding<String>(
                                    get: { values[field.key] ?? "" },
                                    set: { values[field.key] = $0 }
                                )
                                let showPlain = !field.secret || (revealed[field.key] == true)
                                Group {
                                    if showPlain {
                                        TextField(field.placeholder ?? "", text: binding)
                                    } else {
                                        SecureField(field.placeholder ?? "", text: binding)
                                    }
                                }
                                .font(.caption.monospaced())
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled(true)
                                .textContentType(.none)
                                .focused($focusedField, equals: field.key)
                                .disabled(readOnly || busyAction != nil)

                                if field.secret {
                                    Button {
                                        revealed[field.key] = !(revealed[field.key] ?? false)
                                    } label: {
                                        Image(systemName: (revealed[field.key] ?? false) ? "eye.slash" : "eye")
                                            .font(.caption)
                                            .foregroundStyle(NanoTheme.muted)
                                    }
                                    .buttonStyle(.plain)
                                    .disabled(readOnly || busyAction != nil)
                                }
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 8)
                            .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                            .overlay {
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(NanoTheme.border, lineWidth: 1)
                            }
                        }
                    }
                }
            }

            CrewdenFeedbackBanner(error: error)

            // Section 4: Actions & terminal convergence state
            if isPending && !readOnly {
                HStack(spacing: 8) {
                    Button(
                        busyAction == "submit"
                            ? (isControlledCli ? L("正在保存…", "Saving…") : L("正在验证…", "Verifying…"))
                            : (isControlledCli ? L("保存", "Save") : L("验证并保存", "Verify & Save"))
                    ) {
                        Task { await submit() }
                    }
                    .buttonStyle(.crewdenPrimary)
                    .disabled(busyAction != nil || !allFieldsFilled)

                    Button(busyAction == "cancel" ? L("正在取消…", "Cancelling…") : L("取消", "Cancel"), role: .cancel) {
                        Task { await cancel() }
                    }
                    .buttonStyle(.crewdenSecondary)
                    .disabled(busyAction != nil)

                    if error != nil && hasAnyInput {
                        Button(L("清空重填", "Clear")) {
                            clearInputs()
                            error = nil
                        }
                        .font(.caption)
                        .disabled(busyAction != nil)
                    }
                }
            } else if !isPending {
                Text(
                    effective.status == "verified"
                        ? L("凭据已保存在你的电脑本地，助手将继续处理你的原请求。", "Credentials saved on your computer. Your assistant will resume your request.")
                        : effective.status == "cancelled"
                            ? L("已取消本次凭据配置。", "Credential setup was cancelled.")
                            : L("该凭据卡片已失效或过期。", "This credential card has expired.")
                )
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
                .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .background(NanoTheme.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(NanoTheme.border, lineWidth: 1)
        }
        .textSelection(.disabled)
        .onChange(of: effective.status) { _, next in
            if next != "pending" {
                clearInputs()
                error = nil
            }
        }
        .onChange(of: composerEditing) { _, isEditing in
            if isEditing { focusedField = nil }
        }
        .onChange(of: focusedField) { _, field in
            if field != nil { onCardFocus?() }
        }
        .onDisappear {
            clearInputs()
        }
    }

    private func clearInputs() {
        focusedField = nil
        values.removeAll(keepingCapacity: false)
        revealed.removeAll(keepingCapacity: false)
    }

    private func submit() async {
        guard isPending, !readOnly, allFieldsFilled else { return }
        focusedField = nil
        busyAction = "submit"
        error = nil
        defer { busyAction = nil }
        do {
            if let user = await client.session.currentUser(), !user.owner_id.isEmpty, user.owner_id != effective.owner_id {
                error = L("当前登录账号与卡片归属主人不一致，无法提交。", "Signed-in account does not match the owner of this card.")
                return
            }
            var clean: [String: String] = [:]
            for field in effective.fields {
                let trimmed = (values[field.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty || field.required != false {
                    clean[field.key] = trimmed
                }
            }
            let aad = CredentialHandoffAad(
                agent_id: effective.agent_id,
                consumer_id: effective.consumer_id,
                credential_slot: effective.credential_slot,
                node_id: effective.node_id,
                owner_id: effective.owner_id,
                request_id: effective.request_id
            )
            let envelope = try CredentialHandoffCrypto.seal(
                nodePublicKeyBase64: effective.credential_public_key,
                values: clean,
                aad: aad
            )
            clean.removeAll(keepingCapacity: false)
            let updated = try await client.submitCredentialRequest(
                requestID: effective.request_id,
                credentialKeyID: effective.credential_key_id,
                envelope: envelope
            )
            resolvedOverride = updated
            if updated.status != "pending" { clearInputs() }
            await chat.convergeCredentialRequest(message: message, updated: updated)
            refreshed()
        } catch let apiError as APIError {
            if let authoritative = apiError.credentialRequest {
                resolvedOverride = authoritative
                await chat.convergeCredentialRequest(message: message, updated: authoritative)
                if authoritative.status != "pending" {
                    clearInputs()
                    refreshed()
                    if apiError.status == 409 { return }
                }
            } else if apiError.status == 409 {
                refreshed()
            }
            error = apiError.localizedDescription
        } catch {
            self.error = error.localizedDescription
        }
    }

    private func cancel() async {
        guard isPending, !readOnly else { return }
        focusedField = nil
        busyAction = "cancel"
        error = nil
        defer { busyAction = nil }
        do {
            let updated = try await client.cancelCredentialRequest(requestID: effective.request_id)
            resolvedOverride = updated
            if updated.status != "pending" { clearInputs() }
            await chat.convergeCredentialRequest(message: message, updated: updated)
            refreshed()
        } catch let apiError as APIError {
            if let authoritative = apiError.credentialRequest {
                resolvedOverride = authoritative
                await chat.convergeCredentialRequest(message: message, updated: authoritative)
                if authoritative.status != "pending" {
                    clearInputs()
                    refreshed()
                    if apiError.status == 409 { return }
                }
            } else if apiError.status == 409 {
                refreshed()
            }
            error = apiError.localizedDescription
        } catch {
            self.error = error.localizedDescription
        }
    }
}

/// Non-executable placeholder rendered for cached or offline interactive messages.
struct CachedInteractiveCardPlaceholderView: View {
    let summary: CachedInteractiveCardSummary
    let isOffline: Bool

    private var titleText: String {
        if let title = summary.title, !title.isEmpty { return title }
        return L("交互卡片", "Interactive card")
    }

    private var statusText: String {
        if summary.read_only == true || summary.superseded_by != nil {
            return L("历史交互卡片 · 仅供阅读", "Historical interactive card · read only")
        }
        if isOffline {
            return L("离线缓存预览 · 联网后可交互", "Cached preview · Connect to interact")
        }
        return L("正在载入交互卡片…", "Loading interactive card…")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles.rectangle.stack")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NanoTheme.accent)
                    .accessibilityHidden(true)
                Text(titleText)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NanoTheme.ink)
                    .lineLimit(2)
                Spacer(minLength: 4)
            }
            Text(statusText)
                .font(.caption)
                .foregroundStyle(NanoTheme.muted)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(NanoTheme.canvas, in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            RoundedRectangle(cornerRadius: 12)
                .strokeBorder(NanoTheme.border, lineWidth: 1)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chat.cachedInteractiveCard")
    }
}
