import Foundation
import Testing
import UIKit
@testable import NanoIM

@Suite("Composer Task Links")
struct ComposerTaskLinkTests {
    private let origin = URL(string: "https://im.nanoim.win")!

    @Test("Appends clean inline task tag without raw Markdown and preserves existing draft")
    func appendsCleanTitleWithoutRawMarkdown() {
        AppLocaleOverride.$current.withValue("zh") {
            let url = URL(string: "https://im.nanoim.win/tasks/tg_0d957d3f?node=n1")!
            let title = "让 PA 私聊里更新后的结果容易找对"
            let payload = TaskReferencePayload(title: title, url: url)
            let expectedFirst = ComposerTaskLink.displayLabel(title: title)

            let first = ComposerTaskLink.append(to: "", existingLinks: [], payload: payload)
            #expect(first.text == expectedFirst)
            #expect(first.links == [
                DraftTaskLink(label: expectedFirst, title: title, url: url, start: 0, end: (expectedFirst as NSString).length)
            ])
            #expect(first.selection == NSRange(location: (expectedFirst as NSString).length, length: 0))

            let url2 = URL(string: "https://im.nanoim.win/tasks/tg_2?node=n2")!
            let secondTitle = "验证任务"
            let expectedSecond = ComposerTaskLink.displayLabel(title: secondTitle)
            let second = ComposerTaskLink.append(
                to: "先看这个",
                existingLinks: [],
                payload: TaskReferencePayload(title: secondTitle, url: url2)
            )
            #expect(second.text == "先看这个\n\n\(expectedSecond)")
            #expect(second.links.count == 1)
            #expect(second.links[0].title == secondTitle)
            #expect(second.links[0].start == 6)
            #expect(second.links[0].end == 6 + (expectedSecond as NSString).length)
        }
    }

    @Test("Atomic Backspace deletes entire task link without touching adjacent plain text")
    func atomicBackspacePreservesAdjacentProse() {
        let url = URL(string: "https://im.nanoim.win/tasks/tg_1?node=n1")!
        let text = "先看 重构同步链 这啥意思"
        let link = DraftTaskLink(label: "重构同步链", url: url, start: 3, end: 8)

        // Single Backspace at span.end passes range [7, 8) to shouldChangeTextIn.
        let deleted = ComposerTaskLink.tryAtomicDelete(in: text, links: [link], range: NSRange(location: 7, length: 1))
        #expect(deleted?.text == "先看  这啥意思")
        #expect(deleted?.links.isEmpty == true)
        #expect(deleted?.selection == NSRange(location: 3, length: 0))

        // Deleting adjacent plain text outside the link returns nil (normal editing).
        let plainDelete = ComposerTaskLink.tryAtomicDelete(in: text, links: [link], range: NSRange(location: 8, length: 1))
        #expect(plainDelete == nil)
    }

    @Test("Reconciles settled IME text changes before and after a task link")
    func reconcilesSettledIMEText() {
        let url = URL(string: "https://im.nanoim.win/tasks/tg_1?node=n1")!
        let initial = "任务标题"
        let initialLinks = [DraftTaskLink(label: "任务标题", url: url, start: 0, end: 4)]

        // Typing Chinese before link after IME commit.
        let afterPrefix = ComposerTaskLink.reconcile(previousText: initial, nextText: "请问任务标题", links: initialLinks)
        #expect(afterPrefix == [DraftTaskLink(label: "任务标题", url: url, start: 2, end: 6)])

        // Typing after link.
        let afterSuffix = ComposerTaskLink.reconcile(previousText: "请问任务标题", nextText: "请问任务标题 这啥意思", links: afterPrefix)
        #expect(afterSuffix == [DraftTaskLink(label: "任务标题", url: url, start: 2, end: 6)])
    }

    @Test("Single-pass wire serialization escapes brackets, omits tag decoration, and never converts @ inside task titles")
    func singlePassWireSerializationProtectsAtInsideTitle() {
        let url = URL(string: "https://im.nanoim.win/tasks/tg_9?node=n3")!
        let title = "[紧急] 评审 @Alice 方案"
        let token = ComposerTaskLink.displayLabel(title: title, tagLabel: "任务")
        let text = "@Alice \(token) 请看"
        let link = DraftTaskLink(label: token, title: title, url: url, start: 7, end: 7 + (token as NSString).length)
        let alice = ActorRef(type: "user", id: "u_alice", display_name: "Alice", user_id: "u_alice")

        let wire = ComposerTaskLink.wireContent(text, links: [link], participants: [alice])
        #expect(wire == "<mention type=\"user\" target_id=\"u_alice\"/> [\\[紧急\\] 评审 @Alice 方案](https://im.nanoim.win/tasks/tg_9?node=n3) 请看")
    }

    @Test("Decode stored draft unescapes brackets and only restores current-origin task routes")
    func decodeStoredDraftHandlesEscapesAndOriginFiltering() {
        AppLocaleOverride.$current.withValue("zh") {
            let raw = "前面 [\\[紧急\\] 审批](https://im.nanoim.win/tasks/tg_1?node=n2) 中间 [外链](https://example.com/tasks/tg_1) 还有 [聊天](https://im.nanoim.win/chat/c1)"
            let decoded = ComposerTaskLink.decodeStoredDraft(raw, origin: origin)
            let expectedToken = ComposerTaskLink.displayLabel(title: "[紧急] 审批")

            #expect(decoded.text == "前面 \(expectedToken) 中间 [外链](https://example.com/tasks/tg_1) 还有 [聊天](https://im.nanoim.win/chat/c1)")
            #expect(decoded.links.count == 1)
            #expect(decoded.links[0].title == "[紧急] 审批")
            #expect(decoded.links[0].label == expectedToken)
            #expect(decoded.links[0].url.absoluteString == "https://im.nanoim.win/tasks/tg_1?node=n2")
            #expect(decoded.links[0].start == 3)
            #expect(decoded.links[0].end == 3 + (expectedToken as NSString).length)
        }
    }

    @Test("ChatText.completion suppresses mention and slash pickers inside or at end of task links")
    func completionSuppressedOnTaskLinks() {
        let url = URL(string: "https://im.nanoim.win/tasks/tg_at?node=n1")!
        let mentionTitle = "评审 @Alice"
        let mentionLink = DraftTaskLink(label: mentionTitle, url: url, start: 0, end: (mentionTitle as NSString).length)
        #expect(ChatText.completion(mentionTitle, selection: NSRange(location: mentionLink.end, length: 0), mentions: true, participants: [], taskLinks: [mentionLink]) == nil)

        let slashTitle = "/new 任务"
        let slashLink = DraftTaskLink(label: slashTitle, url: url, start: 0, end: (slashTitle as NSString).length)
        #expect(ChatText.completion(slashTitle, selection: NSRange(location: slashLink.end, length: 0), mentions: true, participants: [], taskLinks: [slashLink]) == nil)
    }

    @Test("Attributed string attaches Tasks icon, mutes prefix, highlights title, and never attaches NSAttributedString.Key.link")
    func attributedStringAvoidsUIKitLinkAttribute() {
        let url = URL(string: "https://im.nanoim.win/tasks/tg_1?node=n1")!
        let title = "整理发布说明"
        let token = ComposerTaskLink.displayLabel(title: title, tagLabel: "任务")
        let link = DraftTaskLink(label: token, title: title, url: url, start: 3, end: 3 + (token as NSString).length)
        let attr = ComposerTaskLink.attributedString(
            for: "先看 \(token) 吧",
            links: [link],
            font: .preferredFont(forTextStyle: .body),
            inkColor: .label,
            linkColor: .systemBlue
        )
        #expect(attr.attribute(.link, at: 3, effectiveRange: nil) == nil)
        #expect(attr.attribute(.attachment, at: 3, effectiveRange: nil) is NSTextAttachment)
        // Prefix (" 任务 · ") uses secondary muted label color; title uses prominent accent link color.
        #expect((attr.attribute(.foregroundColor, at: 5, effectiveRange: nil) as? UIColor) == .secondaryLabel)
        let titleStart = link.end - (title as NSString).length
        #expect((attr.attribute(.foregroundColor, at: titleStart, effectiveRange: nil) as? UIColor) == .systemBlue)
        #expect((attr.attribute(.foregroundColor, at: 0, effectiveRange: nil) as? UIColor) == .label)
    }

    @MainActor
    @Test("ChatStore structured prepareTaskReference migrates task link cleanly on stale-thread fallback and preserves wireContent")
    func storeStructuredReferenceAndStaleThreadFallback() async {
        let client = IMClient(baseURL: origin)
        let user = AuthUser(
            id: "u_me",
            username: "me",
            display_name: "Me",
            owner_id: "u_me",
            locale: "zh-CN",
            membership_status: "active",
            is_company_admin: false,
            owned_node_ids: [],
            created_at: "2026-12-16T00:00:00Z"
        )
        let store = ChatStore(client: client, user: user)
        let taskURL = URL(string: "https://im.nanoim.win/tasks/tg_fb?node=n9")!
        let payload = TaskReferencePayload(title: "回退任务", url: taskURL)

        let expectedToken = AppLocaleOverride.$current.withValue("zh") {
            ComposerTaskLink.displayLabel(title: "回退任务")
        }
        AppLocaleOverride.$current.withValue("zh") {
            store.prepareTaskReference(conversationID: "c1", taskReference: payload, threadRootID: "missing_root")
            #expect(store.composer.threadDraft(conversationID: "c1", rootMessageID: "missing_root") == expectedToken)
            #expect(store.composer.threadTaskLinks(conversationID: "c1", rootMessageID: "missing_root").count == 1)
            #expect(store.pendingThreadTarget?.fallbackTaskReference == payload)

            // Main draft serialized storage roundtrip & list summary stay clean (never leaking icon attachment or Markdown).
            store.prepareTaskReference(conversationID: "c2", taskReference: payload, threadRootID: nil)
            #expect(store.composer.drafts["c2"] == expectedToken)
            #expect(store.composer.draftTaskLinks["c2"]?.count == 1)
            #expect(store.composer.serializedDraftForStorage("c2") == "[回退任务](https://im.nanoim.win/tasks/tg_fb?node=n9)")
            let summary = ChatListView.draftSummary(text: store.composer.drafts["c2"], photoCount: 0, fileCount: 0) ?? ""
            #expect(!summary.contains(ComposerTaskLink.iconAttachment))
            #expect(summary.hasSuffix("· 回退任务"))
        }

        // prepareMessage prefers frozen wireContent without double-running ChatText.wire on title @mentions.
        let alice = ActorRef(type: "user", id: "u_alice", display_name: "Alice", user_id: "u_alice")
        let title = "评审 @Alice"
        let rawWire = ComposerTaskLink.wireContent("@Alice \(title)", links: [
            DraftTaskLink(label: title, url: taskURL, start: 7, end: 7 + (title as NSString).length)
        ], participants: [alice])
        let prepared = try? client.prepareMessage(
            PendingSend(content: "@Alice [评审 @Alice](https://im.nanoim.win/tasks/tg_fb?node=n9)", wireContent: rawWire, attachments: []),
            userID: user.id,
            participants: [alice]
        )
        let bodyString = prepared?.requestBody.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        #expect(bodyString.contains("[评审 @Alice](https:\\/\\/im.nanoim.win\\/tasks\\/tg_fb?node=n9)") || bodyString.contains("[评审 @Alice](https://im.nanoim.win/tasks/tg_fb?node=n9)"))
        #expect(bodyString.contains("target_id=\\\"u_alice\\\""))
    }

    @MainActor
    @Test("PasteTextView hit-tests task link rects, opens on tap, and Coordinator atomically backspaces link")
    func nativeTextViewHitTestAndAtomicBackspace() {
        let taskURL = URL(string: "https://im.nanoim.win/tasks/tg_ui?node=n1")!
        let title = "点击验证任务"
        let fullText = "先看 \(title) 再说"
        let link = DraftTaskLink(label: title, url: taskURL, start: 3, end: 3 + (title as NSString).length)

        var liveText = fullText
        var liveLinks = [link]
        var selection = NSRange(location: link.end, length: 0)
        var editing = true
        var composing = false
        var openedURLs: [URL] = []

        let composer = ComposerTextView(
            text: .init(get: { liveText }, set: { liveText = $0 }),
            taskLinks: .init(get: { liveLinks }, set: { liveLinks = $0 }),
            selection: .init(get: { selection }, set: { selection = $0 }),
            editing: .init(get: { editing }, set: { editing = $0 }),
            composing: .init(get: { composing }, set: { composing = $0 }),
            enabled: true,
            onUpdateDraft: { text, links in
                liveText = text
                liveLinks = links
            },
            onOpenTaskLink: { url in openedURLs.append(url) }
        )
        let coordinator = composer.makeCoordinator()
        let textView = ComposerTextView.PasteTextView(frame: CGRect(x: 0, y: 0, width: 320, height: 80))
        textView.delegate = coordinator
        textView.font = .preferredFont(forTextStyle: .body)
        textView.textContainerInset = UIEdgeInsets(top: 9, left: 0, bottom: 9, right: 0)
        textView.onOpenTaskLink = { url in openedURLs.append(url) }
        coordinator.syncFromSwiftUI(textView, text: liveText, links: liveLinks, force: true)
        textView.layoutIfNeeded()

        // Hit-test inside the rendered task title rect succeeds, while far-right empty area returns nil.
        let startPos = textView.position(from: textView.beginningOfDocument, offset: link.start)!
        let endPos = textView.position(from: textView.beginningOfDocument, offset: link.end)!
        let textRange = textView.textRange(from: startPos, to: endPos)!
        let firstRect = textView.selectionRects(for: textRange).first { !$0.rect.isEmpty }!.rect
        let hitCenter = CGPoint(x: firstRect.midX, y: firstRect.midY)
        #expect(textView.taskLink(at: hitCenter)?.url == taskURL)
        #expect(textView.taskLink(at: CGPoint(x: 310, y: 65)) == nil)

        // VoiceOver custom action opens the task link.
        #expect(textView.accessibilityCustomActions?.count == 1)
        _ = textView.accessibilityCustomActions?.first?.actionHandler?(textView.accessibilityCustomActions!.first!)
        #expect(openedURLs == [taskURL])

        // Backspace at span.end (range [end-1, end)) deletes ONLY the whole link, preserving adjacent prose.
        let allowDefault = coordinator.textView(
            textView,
            shouldChangeTextIn: NSRange(location: link.end - 1, length: 1),
            replacementText: ""
        )
        #expect(allowDefault == false)
        #expect(liveText == "先看  再说")
        #expect(liveLinks.isEmpty)
        #expect(textView.text == "先看  再说")
        #expect(textView.selectedRange == NSRange(location: 3, length: 0))
    }

    @Test("Reconcile preserves task link when typing or deleting a matching leading char before the link")
    func reconcileLeadingMatchingCharAndRemoveTrailingAppended() {
        let taskURL = URL(string: "https://im.nanoim.win/tasks/tg_lead?node=n1")!
        let title = "让 PA 私聊里更新后的结果容易找对"
        let titleLen = (title as NSString).length
        let initial = [DraftTaskLink(label: title, url: taskURL, start: 0, end: titleLen)]

        // Repro A: user inserts "让我看一下 " right before a link starting with "让" (caret at 6).
        let insertedPrefix = "让我看一下 "
        let insertedText = insertedPrefix + title
        let afterInsert = ComposerTaskLink.reconcile(
            previousText: title,
            nextText: insertedText,
            links: initial,
            nextCursor: (insertedPrefix as NSString).length
        )
        #expect(afterInsert == [
            DraftTaskLink(
                label: title,
                url: taskURL,
                start: (insertedPrefix as NSString).length,
                end: (insertedPrefix as NSString).length + titleLen
            )
        ])

        // Repro B: user deletes duplicate leading "让" right before link at [1..1+titleLen] (caret at 0).
        let dupPrev = "让" + title
        let dupLinks = [DraftTaskLink(label: title, url: taskURL, start: 1, end: 1 + titleLen)]
        let afterDelete = ComposerTaskLink.reconcile(
            previousText: dupPrev,
            nextText: title,
            links: dupLinks,
            nextCursor: 0
        )
        #expect(afterDelete == [DraftTaskLink(label: title, url: taskURL, start: 0, end: titleLen)])

        AppLocaleOverride.$current.withValue("zh") {
            // S1: unescaped '[' before a valid link on the same line does not swallow the link.
            let decoded = ComposerTaskLink.decodeStoredDraft(
                "[note [任务A](https://im.nanoim.win/tasks/tg_lead?node=n1)",
                origin: origin
            )
            let decodedToken = ComposerTaskLink.displayLabel(title: "任务A")
            #expect(decoded.text == "[note \(decodedToken)")
            #expect(decoded.links == [
                DraftTaskLink(label: decodedToken, title: "任务A", url: taskURL, start: 6, end: 6 + (decodedToken as NSString).length)
            ])

            // S3: decodeStoredDraft trims padded titles and ignores whitespace-only task labels.
            let padded = ComposerTaskLink.decodeStoredDraft(
                "[  任务B  ](https://im.nanoim.win/tasks/tg_lead?node=n1) 和 [   ](https://im.nanoim.win/tasks/tg_lead?node=n1)",
                origin: origin
            )
            let paddedToken = ComposerTaskLink.displayLabel(title: "任务B")
            #expect(padded.links.count == 1)
            #expect(padded.links[0].title == "任务B")
            #expect(padded.links[0].label == paddedToken)
            #expect(padded.text.contains("[   ](https://im.nanoim.win/tasks/tg_lead?node=n1)"))

            // S2: removeTrailingAppended handles both standalone and preceded-by-draft cases.
            let payload = TaskReferencePayload(title: title, url: taskURL)
            let standaloneRemoved = ComposerTaskLink.removeTrailingAppended(from: title, links: initial, payload: payload)
            #expect(standaloneRemoved?.text == "")
            #expect(standaloneRemoved?.links.isEmpty == true)

            let appended = ComposerTaskLink.append(to: "已有草稿", existingLinks: [], payload: payload)
            let restored = ComposerTaskLink.removeTrailingAppended(from: appended.text, links: appended.links, payload: payload)
            #expect(restored?.text == "已有草稿")
            #expect(restored?.links.isEmpty == true)
        }
    }

    @Test("Reconcile guards stale/composition-start cursor during multi-char IME growth and shrink while preserving leading-prefix deletes")
    func reconcileStaleCursorMultiCharGrowthAndShrink() {
        let taskURL = URL(string: "https://im.nanoim.win/tasks/tg_ime?node=n1")!
        let title = "发布检查"
        let label = ComposerTaskLink.displayLabel(title: title, tagLabel: "任务")
        let labelLen = (label as NSString).length
        let initial = [DraftTaskLink(label: label, title: title, url: taskURL, start: 0, end: labelLen)]

        // Multi-char growth (delta >= 2): IME pinyin apostrophe growth after link with cursor sitting at composition start.
        let growthPrev = "\(label) a"
        let growthNext = "\(label) a'g'j"
        let afterPinyinGrowth = ComposerTaskLink.reconcile(
            previousText: growthPrev,
            nextText: growthNext,
            links: initial,
            nextCursor: labelLen + 1
        )
        #expect(afterPinyinGrowth == initial)

        // Multi-char growth (delta >= 2): IME candidate commit replacing 1-char composition with multi-char Chinese, cursor at composition start.
        let commitGrowthNext = "\(label) 定位一下"
        let afterCommitGrowth = ComposerTaskLink.reconcile(
            previousText: growthPrev,
            nextText: commitGrowthNext,
            links: initial,
            nextCursor: labelLen + 1
        )
        #expect(afterCommitGrowth == initial)

        // Multi-char shrink (delta <= -2): IME candidate commit shrinking pinyin with stale cursor inside link range.
        let shrinkNext = "\(label) 定位"
        let afterCommitShrink = ComposerTaskLink.reconcile(
            previousText: growthNext,
            nextText: shrinkNext,
            links: initial,
            nextCursor: max(0, labelLen - 2)
        )
        #expect(afterCommitShrink == initial)

        // Multi-char shrink (delta <= -2): composition rollback with stale cursor at 0.
        let afterRollbackShrink = ComposerTaskLink.reconcile(
            previousText: growthNext,
            nextText: growthPrev,
            links: initial,
            nextCursor: 0
        )
        #expect(afterRollbackShrink == initial)

        // Multi-char leading duplicate deletion (delta <= -2) where tail consistency DOES hold still shifts link cleanly.
        let plainTitle = "让 PA 检查"
        let plainLen = (plainTitle as NSString).length
        let multiDelPrev = "让我" + plainTitle
        let multiDelLinks = [DraftTaskLink(label: plainTitle, url: taskURL, start: 2, end: 2 + plainLen)]
        let afterMultiLeadingDelete = ComposerTaskLink.reconcile(
            previousText: multiDelPrev,
            nextText: plainTitle,
            links: multiDelLinks,
            nextCursor: 0
        )
        #expect(afterMultiLeadingDelete == [DraftTaskLink(label: plainTitle, url: taskURL, start: 0, end: plainLen)])
    }

    @MainActor
    @Test("Coordinator passes non-collapsed selection end (NSMaxRange) to task link reconcile")
    func coordinatorPassesNonCollapsedSelectionEnd() {
        let taskURL = URL(string: "https://im.nanoim.win/tasks/tg_sel?node=n1")!
        let title = "让 PA 检查"
        let titleLen = (title as NSString).length
        let initialText = "先\(title)"
        let initialLink = DraftTaskLink(label: title, url: taskURL, start: 1, end: 1 + titleLen)

        var liveText = initialText
        var liveLinks = [initialLink]
        var selection = NSRange(location: 1, length: 0)
        var editing = true
        var composing = false

        let composer = ComposerTextView(
            text: .init(get: { liveText }, set: { liveText = $0 }),
            taskLinks: .init(get: { liveLinks }, set: { liveLinks = $0 }),
            selection: .init(get: { selection }, set: { selection = $0 }),
            editing: .init(get: { editing }, set: { editing = $0 }),
            composing: .init(get: { composing }, set: { composing = $0 }),
            enabled: true,
            onUpdateDraft: { text, links in
                liveText = text
                liveLinks = links
            }
        )
        let coordinator = composer.makeCoordinator()
        let textView = ComposerTextView.PasteTextView(frame: CGRect(x: 0, y: 0, width: 320, height: 80))
        textView.delegate = coordinator
        coordinator.syncFromSwiftUI(textView, text: liveText, links: liveLinks, force: true)

        // Insert "让我 " before a link starting with "让" while leaving the inserted text selected:
        // selectedRange.location == 1, NSMaxRange == 4. Using location would drop the link; NSMaxRange shifts it to [4, 4 + titleLen).
        textView.text = "先让我 \(title)"
        textView.selectedRange = NSRange(location: 1, length: 3)
        coordinator.textViewDidChange(textView)

        #expect(liveText == "先让我 \(title)")
        #expect(liveLinks == [DraftTaskLink(label: title, url: taskURL, start: 4, end: 4 + titleLen)])
    }

    @Test("Concurrent TaskLocal locale overrides never bleed across parallel task-link decoding")
    func concurrentLocaleOverridesStayIsolated() async {
        let baseOrigin = origin
        await withTaskGroup(of: Void.self) { group in
            for idx in 0..<24 {
                let locale = idx.isMultiple(of: 2) ? "en" : "zh"
                let expectedTag = idx.isMultiple(of: 2) ? "Task" : "任务"
                group.addTask {
                    await AppLocaleOverride.$current.withValue(locale) {
                        for step in 0..<50 {
                            if step.isMultiple(of: 10) {
                                await Task.yield()
                            }
                            let decoded = ComposerTaskLink.decodeStoredDraft(
                                "[note [任务A](https://im.nanoim.win/tasks/tg_lead?node=n1)",
                                origin: baseOrigin
                            )
                            let expected = ComposerTaskLink.displayLabel(title: "任务A", tagLabel: expectedTag)
                            #expect(decoded.text == "[note \(expected)")
                        }
                    }
                }
            }
        }
    }
}
