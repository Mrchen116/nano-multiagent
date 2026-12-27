import SwiftUI

/// Both chat surfaces reserve the same principal slot even while silent. Feedback never
/// inserts a row or changes the content viewport; Dynamic Type scales both states equally.
private struct ChatContinuityTitle: ViewModifier {
    let title: String
    @Bindable var store: ChatStore
    let surface: ChatConnectionSurface
    let signature: String?
    let titleAction: (() -> Void)?
    let loadEarlier: (() async -> Void)?
    @State private var showingDetails = false
    @ScaledMetric(relativeTo: .headline) private var titleHeight = 22.0
    @ScaledMetric(relativeTo: .caption2) private var auxiliaryHeight = 16.0

    func body(content: Content) -> some View {
        let presentation = store.connectionPresentation(surface)
        content.navigationTitle(title).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if surface == .list {
                    ToolbarItem(placement: .topBarLeading) {
                        Image("CrewdenMark").resizable().scaledToFit().frame(width: 27, height: 27)
                            .foregroundStyle(NanoTheme.accent).accessibilityHidden(true)
                    }.sharedBackgroundVisibility(.hidden)
                    if let presentation {
                        ToolbarItem(placement: .principal) {
                            VStack(spacing: 1) {
                                titleLabel
                                feedbackButton(presentation)
                            }
                        }
                    }
                } else {
                    ToolbarItem(placement: .principal) {
                        VStack(spacing: 1) {
                            if let titleAction {
                                Button(action: titleAction) {
                                    VStack(spacing: 1) {
                                        titleLabel
                                        if presentation == nil, let signature {
                                            Text(signature).font(.caption2).foregroundStyle(NanoTheme.muted).lineLimit(1)
                                        }
                                    }
                                    .frame(maxWidth: .infinity, minHeight: presentation == nil ? 44 : titleHeight)
                                    .contentShape(Rectangle())
                                }.buttonStyle(.plain)
                                    .accessibilityHint(L("查看详情", "View details"))
                            } else if let chat = headerChat, chat.type == "group" {
                                let count = chat.participants.count
                                HStack(spacing: 4) {
                                    titleLabel
                                    Text("(\(count))")
                                        .font(.subheadline).foregroundStyle(.secondary).fixedSize()
                                }
                                .accessibilityElement(children: .ignore)
                                .accessibilityLabel(L("\(title)，\(count) 位成员", "\(title), \(count) members"))
                                .accessibilityAddTraits(.isHeader)
                            } else { titleLabel }
                            if let presentation { feedbackButton(presentation) }
                            else if titleAction == nil, let signature {
                                Text(signature).font(.caption2).foregroundStyle(NanoTheme.muted).lineLimit(1)
                            }
                        }
                        .frame(maxWidth: .infinity)
                        .frame(height: max(44, titleHeight + auxiliaryHeight + 2))
                    }
                }
            }
            .sheet(isPresented: $showingDetails) {
                NavigationStack {
                    CrewdenFormPage {
                        CrewdenSection(contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 12, trailing: 14)) {
                            Text(title).font(.headline).foregroundStyle(NanoTheme.ink).textSelection(.enabled)
                        }
                        CrewdenSection(L("同步状态", "Sync status"), contentPadding: EdgeInsets(top: 12, leading: 14, bottom: 14, trailing: 14)) {
                            VStack(alignment: .leading, spacing: 8) {
                                if let current = store.connectionPresentation(surface) {
                                    Text(current.text).font(.subheadline.weight(.medium)).foregroundStyle(NanoTheme.ink)
                                } else {
                                    Text(L("连接反馈已恢复。", "Connection feedback has cleared.")).font(.subheadline).foregroundStyle(NanoTheme.successText)
                                }
                                if let stamp = ChatConnectionText.absoluteTimestamp(store.lastFullAt) {
                                    Text(L("上次更新 \(stamp)", "Last updated \(stamp)")).font(.caption).foregroundStyle(NanoTheme.muted)
                                } else {
                                    Text(L("尚无成功更新记录", "No successful update recorded yet")).font(.caption).foregroundStyle(NanoTheme.muted)
                                }
                                ForEach(relevantFailures, id: \.key) { failure in
                                    Text(failure.value.message).font(.callout).foregroundStyle(NanoTheme.dangerText).textSelection(.enabled)
                                }
                                if store.client.session.canUpdateLANAddress, store.connectionPresentation(surface) == .transport {
                                    Button(L("立即重试", "Retry now")) { store.restartConnection() }
                                        .buttonStyle(.crewdenSecondaryFull)
                                    Text(L("收到管理员发来的新地址？", "Received a new address from your administrator?"))
                                        .font(.callout)
                                    NavigationLink(L("更新连接地址", "Update address")) {
                                        LANAddressView(store: store) { showingDetails = false }
                                    }
                                } else if !relevantFailures.isEmpty {
                                    Button(L("重试更新", "Retry update")) {
                                        Task { await store.retryConnectionReads(surface, loadEarlier: loadEarlier) }
                                    }
                                    .buttonStyle(.crewdenSecondaryFull)
                                    .padding(.top, 4)
                                }
                            }
                        }
                    }
                    .navigationTitle(L("连接与更新", "Connection and updates"))
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .confirmationAction) {
                        Button(L("完成", "Done")) { showingDetails = false }
                    } }
                }
            }
    }

    private func feedbackButton(_ presentation: ChatConnectionPresentation) -> some View {
        Button {
            showingDetails = true
            Task { await store.retryConnectionReads(surface, loadEarlier: loadEarlier) }
        } label: {
            Text(presentation.text)
                .font(.caption2).foregroundStyle(.secondary)
                .lineLimit(1).truncationMode(.tail)
                .frame(height: auxiliaryHeight)
        }.buttonStyle(.plain).accessibilityIdentifier("chat.connectionFeedback")
    }

    private var headerChat: Conversation? {
        guard case .conversation(let id) = surface, !store.access.revokedChats.contains(id), !store.access.checkingAccess.contains(id) else { return nil }
        return store.inbox.conversations.first { $0.id == id } ?? (store.inbox.inspectedConversation?.id == id ? store.inbox.inspectedConversation : nil)
    }

    private var titleLabel: some View {
        Text(title).font(.headline).foregroundStyle(NanoTheme.ink)
            .lineLimit(1).truncationMode(.tail)
            .frame(height: titleHeight)
            .accessibilityAddTraits(.isHeader)
    }

    private var relevantFailures: [(key: ChatReadScope, value: ChatScopedReadFailure)] {
        store.transport.continuity.readFailures.filter { $0.key.belongs(to: surface) }
            .sorted { $0.value.since < $1.value.since }
    }
}

extension View {
    func chatContinuityTitle(_ title: String, store: ChatStore, surface: ChatConnectionSurface,
                             signature: String? = nil, titleAction: (() -> Void)? = nil, loadEarlier: (() async -> Void)? = nil) -> some View {
        modifier(ChatContinuityTitle(title: title, store: store, surface: surface, signature: signature, titleAction: titleAction, loadEarlier: loadEarlier))
    }
}
