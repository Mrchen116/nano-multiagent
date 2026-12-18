import SwiftUI
import UIKit
import Markdown

/// Inline semantic role for lightweight task links rendered as pill tags in `MarkdownView`.
enum TaskTagRole: String, Hashable, Sendable {
    case icon
    case prefix
    case title
}

enum TaskTagRoleAttribute: AttributedStringKey {
    typealias Value = TaskTagRole
    static let name = "NanoTaskTagRole"
}

private struct MarkdownQuoteSelectionKey: EnvironmentKey {
    static let defaultValue: ((String) -> Void)? = nil
}

private struct MarkdownOpenThreadKey: EnvironmentKey {
    static let defaultValue: (() -> Void)? = nil
}

extension EnvironmentValues {
    var markdownQuoteSelection: ((String) -> Void)? {
        get { self[MarkdownQuoteSelectionKey.self] }
        set { self[MarkdownQuoteSelectionKey.self] = newValue }
    }

    var markdownOpenThread: (() -> Void)? {
        get { self[MarkdownOpenThreadKey.self] }
        set { self[MarkdownOpenThreadKey.self] = newValue }
    }
}

/// Read-only `UITextView` used for Markdown paragraphs with inline task tags and/or native iOS
/// partial-text selection quoting (`UIEditMenuInteraction`: `[ Quote | Copy | Thread | ... ]`),
/// matching native iOS selection handles and full-pill link tapping.
struct TaskTagMarkdownTextView: UIViewRepresentable {
    let attributed: AttributedString
    let baseUIFont: UIFont
    var enableInlineEmojis: Bool = false
    let openURL: OpenURLAction
    var onQuoteSelection: ((String) -> Void)? = nil
    var onOpenThread: (() -> Void)? = nil

    func makeUIView(context: Context) -> TaskTagUITextView {
        let view = TaskTagUITextView()
        view.isEditable = false
        view.isSelectable = true
        view.isScrollEnabled = false
        view.backgroundColor = .clear
        view.clipsToBounds = false
        view.textContainer.lineFragmentPadding = 0
        view.textContainerInset = .zero
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.required, for: .vertical)
        return view
    }

    func updateUIView(_ view: TaskTagUITextView, context: Context) {
        view.onOpenURL = { url in openURL(url) }
        view.onQuoteSelection = onQuoteSelection
        view.onOpenThread = onOpenThread
        let hasTaskTag = attributed.runs.contains { $0[TaskTagRoleAttribute.self] != nil }
        view.textContainerInset = hasTaskTag ? UIEdgeInsets(top: 2, left: 0, bottom: 2, right: 0) : .zero
        view.apply(attributed: attributed, baseFont: baseUIFont, enableInlineEmojis: enableInlineEmojis)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: TaskTagUITextView, context: Context) -> CGSize? {
        let maxWidth = proposal.width ?? UIScreen.main.bounds.width
        let fitted = uiView.sizeThatFits(CGSize(width: maxWidth, height: .greatestFiniteMagnitude))
        return CGSize(width: min(maxWidth, ceil(fitted.width)), height: ceil(fitted.height))
    }

    final class TaskTagUITextView: UITextView, UITextViewDelegate {
        private final class TapGate: NSObject, UIGestureRecognizerDelegate {
            weak var textView: TaskTagUITextView?

            func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
                guard let textView else { return false }
                return textView.linkURL(at: touch.location(in: textView)) != nil
            }
        }

        struct LinkTarget: Equatable {
            let range: NSRange
            let url: URL
            let isTaskTag: Bool
        }

        var onOpenURL: ((URL) -> Void)?
        var onQuoteSelection: ((String) -> Void)?
        var onOpenThread: (() -> Void)?
        private(set) var linkTargets: [LinkTarget] = []
        private var pillLayers: [CAShapeLayer] = []
        private var lastAttributed: AttributedString?
        private var lastBaseFont: UIFont?
        private var lastEnableInlineEmojis: Bool = false
        private let tapGate = TapGate()
        private lazy var linkTapGesture: UITapGestureRecognizer = {
            let tap = UITapGestureRecognizer(target: self, action: #selector(handleLinkTap(_:)))
            tap.cancelsTouchesInView = true
            tapGate.textView = self
            tap.delegate = tapGate
            return tap
        }()

        override init(frame: CGRect, textContainer: NSTextContainer?) {
            super.init(frame: frame, textContainer: textContainer)
            delegate = self
            addGestureRecognizer(linkTapGesture)
            registerStyleRefresh()
        }

        required init?(coder: NSCoder) {
            super.init(coder: coder)
            delegate = self
            addGestureRecognizer(linkTapGesture)
            registerStyleRefresh()
        }

        static func normalizedQuotedSelection(_ raw: String) -> String {
            let cleaned = raw
                .replacingOccurrences(of: "\u{FFFC}", with: "")
                .replacingOccurrences(of: "\u{2003}", with: "")
                .replacingOccurrences(of: "\u{2060}", with: "")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            guard !cleaned.isEmpty else { return "" }
            return String(cleaned.prefix(1200))
        }

        func textView(
            _ textView: UITextView,
            editMenuForTextIn range: NSRange,
            suggestedActions: [UIMenuElement]
        ) -> UIMenu? {
            guard let onQuoteSelection,
                  range.length > 0,
                  let full = textView.attributedText?.string as NSString?,
                  NSMaxRange(range) <= full.length
            else { return nil }
            let selected = Self.normalizedQuotedSelection(full.substring(with: range))
            guard !selected.isEmpty else { return nil }

            let quoteAction = UIAction(
                title: L("引用", "Quote"),
                image: UIImage(systemName: "quote.opening")
            ) { [weak textView] _ in
                onQuoteSelection(selected)
                textView?.selectedTextRange = nil
            }

            if let onOpenThread {
                var standardEditMenus: [UIMenuElement] = []
                var otherMenus: [UIMenuElement] = []
                for item in suggestedActions {
                    if let menu = item as? UIMenu, menu.identifier == .standardEdit {
                        standardEditMenus.append(menu)
                    } else {
                        otherMenus.append(item)
                    }
                }
                let threadAction = UIAction(
                    title: L("话题", "Thread"),
                    image: UIImage(systemName: "bubble.left.and.bubble.right")
                ) { [weak textView] _ in
                    textView?.selectedTextRange = nil
                    onOpenThread()
                }
                return UIMenu(children: [quoteAction] + standardEditMenus + [threadAction] + otherMenus)
            }

            return UIMenu(children: [quoteAction] + suggestedActions)
        }

        private func registerStyleRefresh() {
            registerForTraitChanges([UITraitUserInterfaceStyle.self]) { (view: TaskTagUITextView, _) in
                guard let attributed = view.lastAttributed, let font = view.lastBaseFont else { return }
                view.lastAttributed = nil
                view.apply(attributed: attributed, baseFont: font, enableInlineEmojis: view.lastEnableInlineEmojis)
            }
        }

        func apply(attributed: AttributedString, baseFont: UIFont, enableInlineEmojis: Bool = false) {
            if lastAttributed == attributed && lastBaseFont == baseFont && lastEnableInlineEmojis == enableInlineEmojis {
                refreshPillLayers()
                return
            }
            lastAttributed = attributed
            lastBaseFont = baseFont
            lastEnableInlineEmojis = enableInlineEmojis

            let ink = UIColor(named: "Ink") ?? .label
            let accent = UIColor(named: "Accent") ?? .tintColor
            let muted = UIColor.secondaryLabel
            let prefixFont = baseFont.withSize(max(11, baseFont.pointSize * 0.88))
            let titleFont = UIFont.systemFont(ofSize: baseFont.pointSize, weight: .medium)
            let result = NSMutableAttributedString()
            var targets: [LinkTarget] = []

            var currentTagStart: Int?
            var currentTagURL: URL?

            func flushTaskTag() {
                if let start = currentTagStart, let url = currentTagURL, result.length > start {
                    targets.append(LinkTarget(range: NSRange(location: start, length: result.length - start), url: url, isTaskTag: true))
                }
                currentTagStart = nil
                currentTagURL = nil
            }

            for run in attributed.runs {
                let text = String(attributed[run.range].characters)
                let role = run[TaskTagRoleAttribute.self]
                let linkURL = run.link

                if let role, let url = linkURL {
                    if currentTagStart == nil || currentTagURL != url || role == .icon {
                        flushTaskTag()
                        currentTagStart = result.length
                        currentTagURL = url
                    }
                    switch role {
                    case .icon:
                        let attachment = NSTextAttachment()
                        let symbolConfig = UIImage.SymbolConfiguration(pointSize: max(11, baseFont.pointSize * 0.78), weight: .medium)
                        if let icon = UIImage(systemName: "checklist", withConfiguration: symbolConfig)?
                            .withTintColor(muted, renderingMode: .alwaysOriginal) {
                            attachment.image = icon
                            let yOffset = (baseFont.capHeight - icon.size.height) / 2
                            attachment.bounds = CGRect(x: 0, y: yOffset, width: icon.size.width, height: icon.size.height)
                        }
                        result.append(NSAttributedString(attachment: attachment))
                        result.append(NSAttributedString(string: " ", attributes: [.font: prefixFont, .foregroundColor: muted]))
                    case .prefix:
                        result.append(NSAttributedString(string: text, attributes: [.font: prefixFont, .foregroundColor: muted]))
                    case .title:
                        result.append(NSAttributedString(string: text, attributes: [.font: titleFont, .foregroundColor: accent]))
                    }
                    continue
                }

                flushTaskTag()
                let start = result.length
                var attrs: [NSAttributedString.Key: Any] = [
                    .font: fontForRun(run, base: baseFont),
                    .foregroundColor: linkURL != nil ? accent : ink,
                ]
                if run.strikethroughStyle != nil {
                    attrs[.strikethroughStyle] = NSUnderlineStyle.single.rawValue
                }
                if run.backgroundColor != nil {
                    attrs[.backgroundColor] = UIColor.secondarySystemFill
                }
                let isCode = run.inlinePresentationIntent?.contains(.code) == true
                if enableInlineEmojis && linkURL == nil && !isCode && (text.contains("[") || text.contains(":")) {
                    let segments = DefaultEmojiCatalog.shared.parseInlineEmojiSegments(text)
                    let side: CGFloat = max(20, round(baseFont.pointSize * 1.24))
                    let yOffset = round((baseFont.capHeight - side) / 2.0)
                    for segment in segments {
                        switch segment {
                        case .text(let chunk):
                            result.append(NSAttributedString(string: chunk, attributes: attrs))
                        case .emoji(let raw, let emoji):
                            if let image = UIImage(named: emoji.asset_name) {
                                let attachment = NSTextAttachment()
                                attachment.image = image
                                attachment.bounds = CGRect(x: 0, y: yOffset, width: side, height: side)
                                result.append(NSAttributedString(attachment: attachment))
                            } else {
                                result.append(NSAttributedString(string: raw, attributes: attrs))
                            }
                        }
                    }
                } else {
                    result.append(NSAttributedString(string: text, attributes: attrs))
                }
                if let url = linkURL, result.length > start {
                    targets.append(LinkTarget(range: NSRange(location: start, length: result.length - start), url: url, isTaskTag: false))
                }
            }
            flushTaskTag()

            let paragraphStyle = NSMutableParagraphStyle()
            paragraphStyle.lineSpacing = 3
            result.addAttribute(.paragraphStyle, value: paragraphStyle, range: NSRange(location: 0, length: result.length))

            attributedText = result
            linkTargets = targets
            setNeedsLayout()
            layoutIfNeeded()
            refreshPillLayers()
        }

        private func fontForRun(_ run: AttributedString.Runs.Run, base: UIFont) -> UIFont {
            var traits: UIFontDescriptor.SymbolicTraits = []
            if let intent = run.inlinePresentationIntent {
                if intent.contains(.stronglyEmphasized) { traits.insert(.traitBold) }
                if intent.contains(.emphasized) { traits.insert(.traitItalic) }
                if intent.contains(.code) {
                    return UIFont.monospacedSystemFont(ofSize: max(12, base.pointSize * 0.92), weight: .regular)
                }
            }
            if !traits.isEmpty, let desc = base.fontDescriptor.withSymbolicTraits(traits) {
                return UIFont(descriptor: desc, size: base.pointSize)
            }
            return base
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            refreshPillLayers()
        }

        private func refreshPillLayers() {
            pillLayers.forEach { $0.removeFromSuperlayer() }
            pillLayers.removeAll()
            let taskTargets = linkTargets.filter(\.isTaskTag)
            guard !taskTargets.isEmpty else { return }
            let accent = UIColor(named: "Accent") ?? .tintColor
            let fill = UIColor.systemBackground.withAlphaComponent(0.58).cgColor
            let tintOverlay = accent.withAlphaComponent(0.11).cgColor
            let border = accent.withAlphaComponent(0.22).cgColor

            for target in taskTargets {
                guard let startPos = position(from: beginningOfDocument, offset: target.range.location),
                      let endPos = position(from: beginningOfDocument, offset: NSMaxRange(target.range)),
                      let textRange = textRange(from: startPos, to: endPos)
                else { continue }
                for rect in selectionRects(for: textRange) where !rect.rect.isEmpty {
                    let pillRect = rect.rect.insetBy(dx: -4, dy: -1.5)
                    let path = UIBezierPath(roundedRect: pillRect, cornerRadius: 6).cgPath

                    let baseLayer = CAShapeLayer()
                    baseLayer.path = path
                    baseLayer.fillColor = fill
                    layer.insertSublayer(baseLayer, at: 0)
                    pillLayers.append(baseLayer)

                    let tintLayer = CAShapeLayer()
                    tintLayer.path = path
                    tintLayer.fillColor = tintOverlay
                    tintLayer.strokeColor = border
                    tintLayer.lineWidth = 0.75
                    layer.insertSublayer(tintLayer, at: 1)
                    pillLayers.append(tintLayer)
                }
            }
        }

        private func linkURL(at point: CGPoint) -> URL? {
            guard bounds.insetBy(dx: -4, dy: -2).contains(point) else { return nil }
            for target in linkTargets {
                guard let startPos = position(from: beginningOfDocument, offset: target.range.location),
                      let endPos = position(from: beginningOfDocument, offset: NSMaxRange(target.range)),
                      let textRange = textRange(from: startPos, to: endPos)
                else { continue }
                for rect in selectionRects(for: textRange) where !rect.rect.isEmpty {
                    if rect.rect.insetBy(dx: -4, dy: -2).contains(point) {
                        return target.url
                    }
                }
            }
            return nil
        }

        @objc private func handleLinkTap(_ recognizer: UITapGestureRecognizer) {
            guard recognizer.state == .ended,
                  let url = linkURL(at: recognizer.location(in: self))
            else { return }
            onOpenURL?(url)
        }
    }
}

/// Native blocks from the CommonMark/GFM AST; HTML is text and never executed.
struct MarkdownView: View, Equatable {
    let text: String
    let client: IMClient
    var baseFont: Font = .body
    var fillsWidth = true
    var enablesNativeSelectionMenu = false
    var enableInlineEmojis = false
    nonisolated static func == (lhs: MarkdownView, rhs: MarkdownView) -> Bool {
        lhs.text == rhs.text
            && lhs.client === rhs.client
            && lhs.baseFont == rhs.baseFont
            && lhs.fillsWidth == rhs.fillsWidth
            && lhs.enablesNativeSelectionMenu == rhs.enablesNativeSelectionMenu
            && lhs.enableInlineEmojis == rhs.enableInlineEmojis
    }

    var body: some View {
        let document = Document(parsing: text)
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(document.children.enumerated()), id: \.offset) { _, child in
                MarkdownBlockView(
                    node: child,
                    client: client,
                    baseFont: baseFont,
                    enablesNativeSelectionMenu: enablesNativeSelectionMenu,
                    enableInlineEmojis: enableInlineEmojis
                )
            }
        }.frame(maxWidth: fillsWidth ? .infinity : nil, alignment: .leading).textSelection(.enabled)
    }
}

enum MarkdownContent {
    enum Piece { case text(AttributedString), image(source: String, label: String), attachment(ChatAttachment) }
    /// Splits at images and protected attachments before rendering, keeping text, bare URLs,
    /// and nested linked images in source order.
    static func pieces(_ node: any Markup, baseURL: URL, directory: InAppLinkDirectory = .init(), locale: String? = nil) -> [Piece] {
        pieces(node, baseURL: baseURL, directory: directory, locale: locale, insideLink: false)
    }

    private static func pieces(_ node: any Markup, baseURL: URL, directory: InAppLinkDirectory, locale: String?, insideLink: Bool) -> [Piece] {
        if let image = node as? Markdown.Image { return image.source.map { [.image(source: $0, label: image.plainText)] } ?? [] }
        if let link = node as? Markdown.Link {
            if let destination = link.destination {
                let rawDest = destination.trimmingCharacters(in: .whitespacesAndNewlines)
                let decodedDest = rawDest.removingPercentEncoding ?? rawDest
                let visible = link.plainText.trimmingCharacters(in: .whitespacesAndNewlines)
                let resolvedURL = URL(string: destination, relativeTo: baseURL)?.absoluteURL
                let isTextOnly = link.children.allSatisfy { $0 is Markdown.Text }
                let isBareLink = isTextOnly && !visible.isEmpty && (
                    visible == rawDest ||
                    visible == decodedDest ||
                    (resolvedURL != nil && visible == resolvedURL!.absoluteString)
                )

                if isBareLink {
                    // Bare autolinks (including cmark-gfm autolinks that may have swallowed trailing CJK punctuation)
                    // are re-tokenized through the bare URL scanner so punctuation and friendly labels stay consistent.
                    if visible.lowercased().hasPrefix("http://") || visible.lowercased().hasPrefix("https://") {
                        let scanned = piecesForPlainText(visible, baseURL: baseURL, directory: directory, locale: locale)
                        if !scanned.isEmpty { return scanned }
                    } else if let url = resolvedURL {
                        return [pieceForBareURL(raw: visible, url: url, baseURL: baseURL, directory: directory, locale: locale)]
                    }
                }

                // Conversation resources require the current login; Safari cannot carry that authorization.
                if let url = resolvedURL,
                   ServerOrigin.same(url, baseURL),
                   url.user == nil, url.password == nil,
                   InAppIMLinkScanner.isProtectedAttachmentPath(url.path) {
                    let name = isBareLink ? nil : link.plainText
                    return [.attachment(ChatAttachment(url: url.absoluteString, file_name: name))]
                }

                // Named current-IM task links render as lightweight inline task tags (`[checklist] 任务 · Title`).
                if !isBareLink,
                   !visible.isEmpty,
                   let url = resolvedURL,
                   case .task = InAppIMRoute.parse(url, origin: baseURL) {
                    return [.text(inlineTaskTag(title: visible, url: url, locale: locale))]
                }
            }

            var result: [Piece] = []
            for child in link.children {
                for piece in pieces(child, baseURL: baseURL, directory: directory, locale: locale, insideLink: true) {
                    appendPiece(piece, styledWith: link, baseURL: baseURL, to: &result)
                }
            }
            return result
        }
        if let text = node as? Markdown.Text {
            if insideLink {
                return [.text(AttributedString(text.string))]
            }
            return piecesForPlainText(text.string, baseURL: baseURL, directory: directory, locale: locale)
        }
        if node.childCount == 0 { return [.text(inline(node, baseURL: baseURL))] }
        var result: [Piece] = []
        for child in node.children {
            for piece in pieces(child, baseURL: baseURL, directory: directory, locale: locale, insideLink: insideLink) {
                appendPiece(piece, styledWith: node, baseURL: baseURL, to: &result)
            }
        }
        return result
    }

    private static func appendPiece(_ piece: Piece, styledWith node: any Markup, baseURL: URL, to result: inout [Piece]) {
        if case .text(let text) = piece {
            let styled = style(text, node: node, baseURL: baseURL)
            if case .text(let previous) = result.last { result[result.count - 1] = .text(previous + styled) }
            else { result.append(.text(styled)) }
        } else {
            result.append(piece)
        }
    }

    private static func piecesForPlainText(_ text: String, baseURL: URL, directory: InAppLinkDirectory, locale: String?) -> [Piece] {
        let segments = InAppIMLinkScanner.splitText(text)
        guard !segments.isEmpty else { return [.text(AttributedString(""))] }
        var result: [Piece] = []
        for segment in segments {
            let piece: Piece
            switch segment {
            case .plain(let plain):
                piece = .text(AttributedString(plain))
            case .url(let raw, let url):
                piece = pieceForBareURL(raw: raw, url: url, baseURL: baseURL, directory: directory, locale: locale)
            }
            if case .text(let current) = piece, case .text(let previous) = result.last {
                result[result.count - 1] = .text(previous + current)
            } else {
                result.append(piece)
            }
        }
        return result
    }

    private static func inlineTaskTag(title: String, url: URL, locale: String?) -> AttributedString {
        let tagLabel: String
        if let locale = locale?.lowercased() {
            tagLabel = locale.hasPrefix("en") ? "Task" : "任务"
        } else {
            tagLabel = L("任务", "Task")
        }
        var icon = AttributedString("\u{2003}\u{2060}")
        icon[TaskTagRoleAttribute.self] = .icon
        icon.link = url

        var prefix = AttributedString("\(tagLabel) · ")
        prefix[TaskTagRoleAttribute.self] = .prefix
        prefix.foregroundColor = Color(UIColor.secondaryLabel)
        prefix.font = .callout
        prefix.link = url

        var titleAttr = AttributedString(title)
        titleAttr[TaskTagRoleAttribute.self] = .title
        titleAttr.foregroundColor = NanoTheme.accent
        titleAttr.font = .body.weight(.medium)
        titleAttr.link = url

        return icon + prefix + titleAttr
    }

    private static func pieceForBareURL(raw: String, url: URL, baseURL: URL, directory: InAppLinkDirectory, locale: String?) -> Piece {
        if ServerOrigin.same(url, baseURL), url.user == nil, url.password == nil {
            if InAppIMLinkScanner.isProtectedAttachmentPath(url.path) {
                return .attachment(ChatAttachment(url: url.absoluteString, file_name: nil))
            }
            if InAppIMLinkScanner.isProtectedImagePath(url.path) {
                return .image(source: url.absoluteString, label: "")
            }
            if let route = InAppIMRoute.parse(url, origin: baseURL) {
                var attr = AttributedString(route.friendlyLabel(directory: directory, locale: locale))
                attr.link = url
                return .text(attr)
            }
        }
        var attr = AttributedString(raw)
        attr.link = url
        return .text(attr)
    }
    static func inline(_ node: any Markup, baseURL: URL) -> AttributedString {
        if let text = node as? Markdown.Text { return AttributedString(text.string) }
        if let code = node as? InlineCode {
            var text = AttributedString(code.code)
            text.font = .system(.body, design: .monospaced)
            text.inlinePresentationIntent = .code
            text.backgroundColor = .gray.opacity(0.12)
            return text
        }
        if node is SoftBreak || node is LineBreak { return AttributedString("\n") }
        if let html = node as? InlineHTML { return AttributedString(html.rawHTML) }
        if node is Markdown.Image { return AttributedString("") }
        return style(node.children.reduce(AttributedString()) { $0 + inline($1, baseURL: baseURL) }, node: node, baseURL: baseURL)
    }
    private static func style(_ original: AttributedString, node: any Markup, baseURL: URL) -> AttributedString {
        var text = original
        if node is Strong { text.inlinePresentationIntent = (text.inlinePresentationIntent ?? []).union(.stronglyEmphasized) }
        if node is Emphasis { text.inlinePresentationIntent = (text.inlinePresentationIntent ?? []).union(.emphasized) }
        if node is Strikethrough { text.strikethroughStyle = .single }
        if let link = node as? Markdown.Link, let destination = link.destination,
           let url = URL(string: destination, relativeTo: baseURL)?.absoluteURL,
           ["http", "https", "mailto", "tel"].contains(url.scheme?.lowercased() ?? "") { text.link = url }
        return text
    }
    static func codeText(_ raw: String) -> String {
        raw.hasSuffix("\n") ? String(raw.dropLast()) : raw
    }

    static func codeLanguage(_ raw: String?) -> String {
        let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? L("代码", "Code") : trimmed
    }

    static func copy(_ text: String) -> String { plain(Document(parsing: text)) }
    private static func plain(_ node: any Markup, depth: Int = 0) -> String {
        if let code = node as? CodeBlock { return code.code.hasSuffix("\n") ? String(code.code.dropLast()) : code.code }
        if node is Markdown.Image { return "" }
        if let link = node as? Markdown.Link {
            let label = link.children.map { plain($0, depth: depth) }.joined()
            guard !label.isEmpty, let destination = link.destination else { return label }
            return label == destination ? label : label + " (" + destination + ")"
        }
        if node is SoftBreak || node is LineBreak { return "\n" }
        if let table = node as? Markdown.Table {
            return ([Array(table.head.cells)] + table.body.rows.map { Array($0.cells) }).map { $0.map { plain($0) }.joined(separator: "\t") }.joined(separator: "\n")
        }
        if node is UnorderedList || node is OrderedList {
            let start = (node as? OrderedList)?.startIndex ?? 1
            return node.children.enumerated().map { index, item in
                let bullet = node is OrderedList ? "\(Int(start) + index). " : "- "
                let check = (item as? ListItem)?.checkbox.map { $0 == .checked ? "[x] " : "[ ] " } ?? ""
                return String(repeating: "  ", count: depth) + bullet + check + item.children.map { child in plain(child, depth: child is UnorderedList || child is OrderedList ? depth + 1 : depth) }.joined(separator: "\n")
            }.joined(separator: "\n")
        }
        if let text = node as? Markdown.Text { return text.string }
        if let code = node as? InlineCode { return code.code }
        if let html = node as? InlineHTML { return html.rawHTML }
        if let html = node as? HTMLBlock { return html.rawHTML }
        return node.children.map { plain($0, depth: depth) }.joined(separator: node is Document || node is BlockQuote ? "\n\n" : "")
    }
}
private struct MarkdownCodeBlockView: View {
    let language: String?
    let rawCode: String
    var enablesNativeSelectionMenu = false
    @Environment(\.openURL) private var openURL
    @Environment(\.markdownQuoteSelection) private var markdownQuoteSelection
    @Environment(\.markdownOpenThread) private var markdownOpenThread
    @State private var copied = false

    private var cleanCode: String { MarkdownContent.codeText(rawCode) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                SwiftUI.Text(MarkdownContent.codeLanguage(language))
                    .font(.caption.weight(.medium))
                    .foregroundStyle(NanoTheme.muted)
                Spacer()
                Button {
                    UIPasteboard.general.string = cleanCode
                    copied = true
                } label: {
                    Label(copied ? L("已复制", "Copied") : L("复制", "Copy"),
                          systemImage: copied ? "checkmark" : "doc.on.doc")
                }
                .buttonStyle(.crewdenChip)
            }
            ScrollView(.horizontal, showsIndicators: true) {
                if enablesNativeSelectionMenu, markdownQuoteSelection != nil {
                    TaskTagMarkdownTextView(
                        attributed: AttributedString(cleanCode),
                        baseUIFont: UIFont.monospacedSystemFont(
                            ofSize: UIFont.preferredFont(forTextStyle: .callout).pointSize,
                            weight: .regular
                        ),
                        openURL: openURL,
                        onQuoteSelection: markdownQuoteSelection,
                        onOpenThread: markdownOpenThread
                    )
                    .fixedSize(horizontal: true, vertical: false)
                } else {
                    SwiftUI.Text(cleanCode)
                        .font(.system(.callout, design: .monospaced))
                        .textSelection(.enabled)
                        .fixedSize(horizontal: true, vertical: false)
                }
            }
        }
        .padding(10)
        .background(NanoTheme.surface.opacity(0.75), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(NanoTheme.border.opacity(0.8), lineWidth: 0.75)
        }
        .task(id: copied) {
            guard copied else { return }
            try? await Task.sleep(for: .milliseconds(1600))
            if !Task.isCancelled { copied = false }
        }
    }
}

private struct MarkdownBlockView: View {
    let node: any Markup
    let client: IMClient
    let baseFont: Font
    var enablesNativeSelectionMenu = false
    var enableInlineEmojis: Bool = false
    @Environment(\.inAppLinkDirectory) private var inAppLinkDirectory
    @Environment(\.openURL) private var openURL
    @Environment(\.markdownQuoteSelection) private var markdownQuoteSelection
    @Environment(\.markdownOpenThread) private var markdownOpenThread
    var body: some View { block(node) }
    private func block(_ node: any Markup) -> AnyView {
        if let code = node as? CodeBlock {
            return AnyView(MarkdownCodeBlockView(language: code.language, rawCode: code.code, enablesNativeSelectionMenu: enablesNativeSelectionMenu))
        }
        if let heading = node as? Heading {
            let font: Font = heading.level <= 2 ? .title3.bold() : .headline
            let uiFont: UIFont = heading.level <= 2
                ? UIFont.preferredFont(forTextStyle: .title3).withBoldTrait()
                : UIFont.preferredFont(forTextStyle: .headline)
            return AnyView(renderPieces(heading, font: font, uiFont: uiFont).accessibilityAddTraits(.isHeader))
        }
        if node is ThematicBreak { return AnyView(Divider()) }
        if node is BlockQuote { return AnyView(HStack(alignment: .top, spacing: 10) { RoundedRectangle(cornerRadius: 1.5, style: .continuous).fill(NanoTheme.accent.opacity(0.45)).frame(width: 3); children(node) }.fixedSize(horizontal: false, vertical: true)) }
        if node is UnorderedList || node is OrderedList {
            let start = (node as? OrderedList)?.startIndex ?? 1
            return AnyView(VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(node.children.enumerated()), id: \.offset) { index, child in
                    HStack(alignment: .top, spacing: 8) {
                        if let checkbox = (child as? ListItem)?.checkbox {
                            Image(systemName: checkbox == .checked ? "checkmark.square" : "square")
                                .accessibilityLabel(checkbox == .checked ? L("已完成", "Completed") : L("未完成", "Incomplete"))
                        } else {
                            SwiftUI.Text(node is OrderedList ? "\(Int(start) + index)." : "•")
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                        children(child)
                    }
                }
            })
        }
        if let table = node as? Markdown.Table {
            let rows = [Array(table.head.cells)] + table.body.rows.map { Array($0.cells) }
            return AnyView(ScrollView(.horizontal) {
                Grid(alignment: .topLeading, horizontalSpacing: 14, verticalSpacing: 10) {
                    ForEach(Array(rows.enumerated()), id: \.offset) { rowIndex, cells in
                        GridRow { ForEach(Array(cells.enumerated()), id: \.offset) { _, cell in
                            let bodyFont = UIFont.preferredFont(forTextStyle: .body)
                            let cellUIFont = rowIndex == 0
                                ? UIFont.systemFont(ofSize: bodyFont.pointSize, weight: .semibold)
                                : bodyFont
                            renderPieces(cell, font: rowIndex == 0 ? baseFont.weight(.semibold) : baseFont, uiFont: cellUIFont)
                                .frame(minWidth: 80, maxWidth: 220, alignment: .leading)
                        } }
                        if rowIndex == 0 { Divider().gridCellColumns(max(1, cells.count)) }
                    }
                }.padding(10)
            }.background(.gray.opacity(0.06), in: RoundedRectangle(cornerRadius: 8)))
        }
        if let html = node as? HTMLBlock { return AnyView(SwiftUI.Text(html.rawHTML).font(baseFont)) }
        return AnyView(renderPieces(node, font: baseFont))
    }
    private func renderPieces(_ node: any Markup, font: Font, uiFont: UIFont = .preferredFont(forTextStyle: .body)) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(MarkdownContent.pieces(node, baseURL: client.baseURL, directory: inAppLinkDirectory).enumerated()), id: \.offset) { _, piece in
                switch piece {
                case .text(let text): renderTextPiece(text, font: font, uiFont: uiFont)
                case .image(let source, let label): ProtectedImageView(client: client, source: source, label: label)
                case .attachment(let attachment): AttachmentView(client: client, attachment: attachment)
                }
            }
        }
    }

    @ViewBuilder
    private func renderTextPiece(_ attributed: AttributedString, font: Font, uiFont: UIFont) -> some View {
        let hasTaskTag = attributed.runs.contains { $0[TaskTagRoleAttribute.self] != nil }
        let hasInlineEmoji = enableInlineEmojis && DefaultEmojiCatalog.shared.containsInlineEmoji(String(attributed.characters))
        if !hasTaskTag && !hasInlineEmoji && !(enablesNativeSelectionMenu && markdownQuoteSelection != nil) {
            SwiftUI.Text(attributed)
                .font(font)
                .tint(NanoTheme.accent)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            TaskTagMarkdownTextView(
                attributed: attributed,
                baseUIFont: uiFont,
                enableInlineEmojis: enableInlineEmojis,
                openURL: openURL,
                onQuoteSelection: enablesNativeSelectionMenu ? markdownQuoteSelection : nil,
                onOpenThread: enablesNativeSelectionMenu ? markdownOpenThread : nil
            )
            .fixedSize(horizontal: false, vertical: true)
        }
    }
    private func children(_ node: any Markup) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(node.children.enumerated()), id: \.offset) { _, child in
                MarkdownBlockView(
                    node: child,
                    client: client,
                    baseFont: baseFont,
                    enablesNativeSelectionMenu: enablesNativeSelectionMenu,
                    enableInlineEmojis: enableInlineEmojis
                )
            }
        }
    }
}

private extension UIFont {
    func withBoldTrait() -> UIFont {
        guard let desc = fontDescriptor.withSymbolicTraits(.traitBold) else { return self }
        return UIFont(descriptor: desc, size: pointSize)
    }
}
