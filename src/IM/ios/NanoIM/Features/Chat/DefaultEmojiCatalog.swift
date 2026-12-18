import Foundation
import UIKit

struct MessageSticker: Codable, Sendable, Hashable {
    var pack_id: String
    var sticker_id: String
}

struct DefaultInlineEmoji: Codable, Sendable, Identifiable, Hashable {
    let id: String
    let token_zh: String
    let shortcode: String
    let label_zh: String
    let label_en: String
    let keywords: [String]
    let category: String
    let asset_name: String
}

struct DefaultStickerPackMeta: Codable, Sendable, Hashable {
    let id: String
    let name_zh: String
    let name_en: String
}

struct DefaultSticker: Codable, Sendable, Identifiable, Hashable {
    let id: String
    let pack_id: String
    let label_zh: String
    let label_en: String
    let keywords: [String]
    let asset_name: String
}

struct DefaultEmojiCatalogPayload: Codable, Sendable {
    let version: Int
    let artwork_digest: String?
    let sticker_pack: DefaultStickerPackMeta?
    let inline_emojis: [DefaultInlineEmoji]
    let stickers: [DefaultSticker]
}

enum InlineEmojiSegment: Equatable, Sendable {
    case text(String)
    case emoji(raw: String, emoji: DefaultInlineEmoji)
}

private final class DefaultEmojiBundleMarker {}

final class DefaultEmojiCatalog: Sendable {
    static let defaultStickerPackID = "crewden-buddies"
    static let shared = DefaultEmojiCatalog()

    let inlineEmojis: [DefaultInlineEmoji]
    let stickers: [DefaultSticker]
    let inlineByID: [String: DefaultInlineEmoji]
    let inlineByToken: [String: DefaultInlineEmoji]
    let stickerByID: [String: DefaultSticker]

    init(payload: DefaultEmojiCatalogPayload? = nil) {
        let resolved = payload ?? Self.loadBundledPayload()
        self.inlineEmojis = resolved.inline_emojis
        self.stickers = resolved.stickers
        self.inlineByID = Dictionary(uniqueKeysWithValues: resolved.inline_emojis.map { ($0.id, $0) })
        var tokenMap: [String: DefaultInlineEmoji] = [:]
        for item in resolved.inline_emojis {
            tokenMap[item.token_zh] = item
            tokenMap[item.shortcode] = item
        }
        self.inlineByToken = tokenMap
        self.stickerByID = Dictionary(uniqueKeysWithValues: resolved.stickers.map { ($0.id, $0) })
    }

    private static func loadBundledPayload() -> DefaultEmojiCatalogPayload {
        let bundles = [Bundle.main, Bundle(for: DefaultEmojiBundleMarker.self)]
        for bundle in bundles {
            if let asset = NSDataAsset(name: "default-emoji-catalog", bundle: bundle),
               let decoded = try? JSONDecoder().decode(DefaultEmojiCatalogPayload.self, from: asset.data) {
                return decoded
            }
        }
        return DefaultEmojiCatalogPayload(version: 1, artwork_digest: nil, sticker_pack: nil, inline_emojis: [], stickers: [])
    }

    static var isChineseUI: Bool {
        let preferred = Locale.preferredLanguages.first?.lowercased() ?? ""
        return preferred.hasPrefix("zh")
    }

    func lookupSticker(_ sticker: MessageSticker) -> DefaultSticker? {
        guard sticker.pack_id == Self.defaultStickerPackID else { return nil }
        return stickerByID[sticker.sticker_id]
    }

    func formatStickerPreview(_ sticker: MessageSticker, isChinese: Bool = DefaultEmojiCatalog.isChineseUI) -> String {
        guard let spec = lookupSticker(sticker) else {
            return isChinese ? "[贴纸]" : "[Sticker]"
        }
        return isChinese ? "[贴纸: \(spec.label_zh)]" : "[Sticker: \(spec.label_en)]"
    }

    func token(for emoji: DefaultInlineEmoji, isChinese: Bool = DefaultEmojiCatalog.isChineseUI) -> String {
        isChinese ? emoji.token_zh : emoji.shortcode
    }

    func label(for emoji: DefaultInlineEmoji, isChinese: Bool = DefaultEmojiCatalog.isChineseUI) -> String {
        isChinese ? emoji.label_zh : emoji.label_en
    }

    func label(for sticker: DefaultSticker, isChinese: Bool = DefaultEmojiCatalog.isChineseUI) -> String {
        isChinese ? sticker.label_zh : sticker.label_en
    }

    func matchesQuery(_ emoji: DefaultInlineEmoji, query: String) -> Bool {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return true }
        return emoji.label_zh.lowercased().contains(q)
            || emoji.label_en.lowercased().contains(q)
            || emoji.token_zh.lowercased().contains(q)
            || emoji.shortcode.lowercased().contains(q)
            || emoji.id.lowercased().contains(q)
            || emoji.keywords.contains(where: { $0.lowercased().contains(q) })
    }

    func matchesQuery(_ sticker: DefaultSticker, query: String) -> Bool {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if q.isEmpty { return true }
        return sticker.label_zh.lowercased().contains(q)
            || sticker.label_en.lowercased().contains(q)
            || sticker.id.lowercased().contains(q)
            || sticker.keywords.contains(where: { $0.lowercased().contains(q) })
    }

    /// Parse human message text into plain-text and built-in inline emoji segments,
    /// skipping fenced code blocks, inline code, Markdown links `[label](url)`, and bare URLs.
    func parseInlineEmojiSegments(_ text: String) -> [InlineEmojiSegment] {
        guard !text.isEmpty, (text.contains("[") || text.contains(":")) else {
            return text.isEmpty ? [] : [.text(text)]
        }

        let chars = Array(text)
        let count = chars.count
        var result: [InlineEmojiSegment] = []
        var buffer = ""

        func flushBuffer() {
            guard !buffer.isEmpty else { return }
            if case .text(let prev) = result.last {
                result[result.count - 1] = .text(prev + buffer)
            } else {
                result.append(.text(buffer))
            }
            buffer.removeAll(keepingCapacity: true)
        }

        var i = 0
        while i < count {
            // 1. Fenced code block ```...```
            if i + 2 < count && chars[i] == "`" && chars[i + 1] == "`" && chars[i + 2] == "`" {
                var j = i + 3
                var foundEnd: Int? = nil
                while j + 2 < count {
                    if chars[j] == "`" && chars[j + 1] == "`" && chars[j + 2] == "`" {
                        foundEnd = j + 3
                        break
                    }
                    j += 1
                }
                let end = foundEnd ?? count
                buffer.append(contentsOf: chars[i..<end])
                i = end
                continue
            }

            // 2. Inline code `...`
            if chars[i] == "`" {
                var j = i + 1
                var foundEnd: Int? = nil
                while j < count && chars[j] != "\n" && chars[j] != "\r" {
                    if chars[j] == "`" {
                        foundEnd = j + 1
                        break
                    }
                    j += 1
                }
                if let end = foundEnd {
                    buffer.append(contentsOf: chars[i..<end])
                    i = end
                    continue
                }
            }

            // 3. Bare URL http:// or https://
            if (chars[i] == "h" || chars[i] == "H"),
               let urlEnd = matchBareURLEnd(chars, from: i) {
                buffer.append(contentsOf: chars[i..<urlEnd])
                i = urlEnd
                continue
            }

            // 4. Chinese token `[xxx]` (excluding Markdown links `[label](url)`)
            if chars[i] == "[" {
                var j = i + 1
                while j < count && j - i <= 24 && chars[j] != "]" && chars[j] != "[" && chars[j] != "\n" && chars[j] != "\r" {
                    j += 1
                }
                if j < count && chars[j] == "]" {
                    let isMarkdownLink = (j + 1 < count && chars[j + 1] == "(")
                    if !isMarkdownLink {
                        let candidate = String(chars[i...j])
                        if let emoji = inlineByToken[candidate] {
                            flushBuffer()
                            result.append(.emoji(raw: candidate, emoji: emoji))
                            i = j + 1
                            continue
                        }
                    }
                }
            }

            // 5. English shortcode `:xxx:` (not embedded inside identifier/URL)
            if chars[i] == ":" {
                let prevIsWord = i > 0 && isShortcodeBoundaryChar(chars[i - 1])
                if !prevIsWord {
                    var j = i + 1
                    while j < count && j - i <= 28 && isShortcodeBodyChar(chars[j]) {
                        j += 1
                    }
                    if j > i + 1 && j < count && chars[j] == ":" {
                        let nextIsWord = (j + 1 < count) && isShortcodeBoundaryChar(chars[j + 1])
                        if !nextIsWord {
                            let candidate = String(chars[i...j])
                            if let emoji = inlineByToken[candidate] {
                                flushBuffer()
                                result.append(.emoji(raw: candidate, emoji: emoji))
                                i = j + 1
                                continue
                            }
                        }
                    }
                }
            }

            buffer.append(chars[i])
            i += 1
        }
        flushBuffer()
        return result
    }

    func containsInlineEmoji(_ text: String) -> Bool {
        parseInlineEmojiSegments(text).contains {
            if case .emoji = $0 { return true }
            return false
        }
    }

    func isStandaloneInlineEmojiMessage(_ text: String) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let segments = parseInlineEmojiSegments(trimmed)
        var emojiCount = 0
        for segment in segments {
            switch segment {
            case .emoji:
                emojiCount += 1
            case .text(let value):
                if !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    return false
                }
            }
        }
        return emojiCount >= 1 && emojiCount <= 3
    }

    func localizeInlineEmojiPreview(_ text: String, isChinese: Bool = DefaultEmojiCatalog.isChineseUI) -> String {
        guard !text.isEmpty, (text.contains("[") || text.contains(":")) else { return text }
        let segments = parseInlineEmojiSegments(text)
        var out = ""
        for segment in segments {
            switch segment {
            case .text(let value):
                out += value
            case .emoji(_, let emoji):
                out += isChinese ? emoji.token_zh : "[\(emoji.label_en)]"
            }
        }
        return out
    }

    /// Find the UTF-16 range of a built-in inline emoji token immediately before a collapsed caret
    /// or matched by a single-character backward deletion range in UITextView.
    func findAtomicEmojiRangeBeforeCaret(in text: String, deleteRange: NSRange) -> NSRange? {
        let ns = text as NSString
        guard deleteRange.location != NSNotFound,
              deleteRange.location + deleteRange.length <= ns.length else { return nil }
        // Support both collapsed caret queries (length == 0) and UITextView single-char backspace (length == 1).
        let endLocation: Int
        if deleteRange.length == 0 {
            endLocation = deleteRange.location
        } else if deleteRange.length == 1 {
            endLocation = deleteRange.location + 1
        } else {
            return nil
        }
        guard endLocation > 0 else { return nil }
        let lastChar = ns.character(at: endLocation - 1)
        guard lastChar == 93 /* ] */ || lastChar == 58 /* : */ else { return nil }

        let lookbackStart = max(0, endLocation - 32)
        let slice = ns.substring(with: NSRange(location: lookbackStart, length: endLocation - lookbackStart))
        if lastChar == 93 {
            guard let openIdx = slice.lastIndex(of: "[") else { return nil }
            let token = String(slice[openIdx...])
            guard inlineByToken[token] != nil else { return nil }
            let tokenUTF16Len = (token as NSString).length
            return NSRange(location: endLocation - tokenUTF16Len, length: tokenUTF16Len)
        } else {
            let withoutTrailing = slice.dropLast()
            guard let openIdx = withoutTrailing.lastIndex(of: ":") else { return nil }
            let token = String(slice[openIdx...])
            guard inlineByToken[token] != nil else { return nil }
            let tokenUTF16Len = (token as NSString).length
            let startLoc = endLocation - tokenUTF16Len
            if startLoc > 0, let scalar = UnicodeScalar(ns.character(at: startLoc - 1)),
               isShortcodeBoundaryChar(Character(scalar)) {
                return nil
            }
            return NSRange(location: startLoc, length: tokenUTF16Len)
        }
    }

    private func isShortcodeBodyChar(_ c: Character) -> Bool {
        guard let ascii = c.asciiValue else { return false }
        return (ascii >= 97 && ascii <= 122) || (ascii >= 48 && ascii <= 57) || ascii == 95
    }

    private func isShortcodeBoundaryChar(_ c: Character) -> Bool {
        guard let ascii = c.asciiValue else { return false }
        return (ascii >= 65 && ascii <= 90)
            || (ascii >= 97 && ascii <= 122)
            || (ascii >= 48 && ascii <= 57)
            || ascii == 95
            || ascii == 47
    }

    private func matchBareURLEnd(_ chars: [Character], from start: Int) -> Int? {
        let prefixes: [[Character]] = [Array("https://"), Array("http://")]
        for prefix in prefixes {
            guard start + prefix.count < chars.count else { continue }
            var matched = true
            for k in 0..<prefix.count {
                if chars[start + k].lowercased() != String(prefix[k]) {
                    matched = false
                    break
                }
            }
            if matched {
                var end = start + prefix.count
                while end < chars.count && !chars[end].isWhitespace && chars[end] != "<" && chars[end] != ">" {
                    end += 1
                }
                return end
            }
        }
        return nil
    }
}

struct RecentEmojiItem: Codable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable { case inline, sticker }
    let kind: Kind
    let id: String
}

enum DefaultEmojiRecents {
    private static let maxInline = 8
    private static let maxSticker = 6

    private static func key(for userID: String?) -> String {
        "nano.defaultEmoji.recents.\(userID ?? "anon")"
    }

    static func load(userID: String?) -> [RecentEmojiItem] {
        guard let data = UserDefaults.standard.data(forKey: key(for: userID)),
              let decoded = try? JSONDecoder().decode([RecentEmojiItem].self, from: data) else {
            return []
        }
        return decoded
    }

    @discardableResult
    static func record(_ item: RecentEmojiItem, userID: String?) -> [RecentEmojiItem] {
        var list = load(userID: userID).filter { !($0.kind == item.kind && $0.id == item.id) }
        list.insert(item, at: 0)
        var inlineCount = 0
        var stickerCount = 0
        var bounded: [RecentEmojiItem] = []
        for entry in list {
            switch entry.kind {
            case .inline:
                guard inlineCount < maxInline else { continue }
                inlineCount += 1
                bounded.append(entry)
            case .sticker:
                guard stickerCount < maxSticker else { continue }
                stickerCount += 1
                bounded.append(entry)
            }
        }
        if let data = try? JSONEncoder().encode(bounded) {
            UserDefaults.standard.set(data, forKey: key(for: userID))
        }
        return bounded
    }
}

/// Tracked UTF-16 slot of a WYSIWYG inline Crewden emoji rendered as an `NSTextAttachment` inside the iOS composer.
struct DraftEmoji: Equatable, Hashable, Sendable {
    /// Canonical built-in inline emoji id (e.g. `"smile"`).
    let id: String
    /// Canonical wire/clipboard token (e.g. `"[微笑]"` or `":smile:"`).
    let token: String
    /// Inclusive UTF-16 start offset in the visible composer string (`\u{FFFC}` slot).
    let start: Int

    var end: Int { start + 1 }
    var range: NSRange { NSRange(location: start, length: 1) }
}

/// `NSTextAttachment` subclass carrying the canonical emoji id & token for WYSIWYG composer rendering and clipboard export.
final class InlineEmojiTextAttachment: NSTextAttachment {
    let emojiID: String
    let token: String

    init(emojiID: String, token: String, font: UIFont) {
        self.emojiID = emojiID
        self.token = token
        super.init(data: nil, ofType: nil)
        let size = max(16, font.pointSize * 1.18)
        if let def = DefaultEmojiCatalog.shared.inlineByID[emojiID],
           let img = UIImage(named: def.asset_name) {
            self.image = img
        }
        let yOffset = (font.capHeight - size) / 2
        self.bounds = CGRect(x: 0, y: yOffset, width: size, height: size)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }
}

/// Pure UTF-16 span engine, wire/storage serializer, hydrator, and `NSAttributedString` builder for
/// WYSIWYG inline Crewden emojis in the native iOS composer (`PasteTextView`).
enum ComposerInlineEmoji {
    /// Single UTF-16 object-replacement slot hosting an `InlineEmojiTextAttachment`.
    static let placeholder = "\u{FFFC}"

    /// Resolve valid, sorted, non-overlapping `DraftEmoji` slots against `text` (disjoint from `taskLinks`).
    static func resolve(_ text: String, emojis: [DraftEmoji], taskLinks: [DraftTaskLink] = []) -> [DraftEmoji] {
        guard !text.isEmpty, !emojis.isEmpty else { return [] }
        let ns = text as NSString
        let totalLen = ns.length
        let resolvedLinks = taskLinks.isEmpty ? [] : ComposerTaskLink.resolve(text, links: taskLinks)
        var valid: [DraftEmoji] = []
        valid.reserveCapacity(emojis.count)
        for item in emojis {
            guard DefaultEmojiCatalog.shared.inlineByID[item.id] != nil,
                  item.start >= 0,
                  item.end <= totalLen,
                  ns.substring(with: NSRange(location: item.start, length: 1)) == placeholder,
                  !resolvedLinks.contains(where: { item.start < $0.end && item.end > $0.start })
            else { continue }
            valid.append(item)
        }
        valid.sort { $0.start < $1.start }
        var occupied: [DraftEmoji] = []
        for span in valid {
            if occupied.contains(where: { span.start == $0.start }) { continue }
            occupied.append(span)
        }
        return occupied
    }

    /// Shift tracked `DraftEmoji` spans across a known programmatic replacement.
    static func shift(
        _ emojis: [DraftEmoji],
        in previousText: String,
        replacing range: NSRange,
        with replacement: String,
        nextText: String,
        nextTaskLinks: [DraftTaskLink] = []
    ) -> [DraftEmoji] {
        let resolved = resolve(previousText, emojis: emojis)
        guard !resolved.isEmpty else { return [] }
        let repLen = (replacement as NSString).length
        let delta = repLen - range.length
        let editStart = range.location
        let editEnd = NSMaxRange(range)
        let nsNext = nextText as NSString
        var shifted: [DraftEmoji] = []
        for span in resolved {
            let nextStart: Int
            if span.end <= editStart {
                nextStart = span.start
            } else if span.start >= editEnd {
                nextStart = span.start + delta
            } else {
                continue
            }
            if nextStart >= 0, nextStart + 1 <= nsNext.length,
               nsNext.substring(with: NSRange(location: nextStart, length: 1)) == placeholder {
                shifted.append(DraftEmoji(id: span.id, token: span.token, start: nextStart))
            }
        }
        return resolve(nextText, emojis: shifted, taskLinks: nextTaskLinks)
    }

    /// Reconcile tracked `DraftEmoji` spans across an arbitrary `UITextView` edit (`previousText -> nextText`).
    static func reconcile(
        previousText: String,
        nextText: String,
        emojis: [DraftEmoji],
        nextCursor: Int? = nil,
        nextTaskLinks: [DraftTaskLink] = []
    ) -> [DraftEmoji] {
        let resolved = resolve(previousText, emojis: emojis)
        guard !resolved.isEmpty else { return [] }
        if previousText == nextText {
            return resolve(nextText, emojis: resolved, taskLinks: nextTaskLinks)
        }
        let nsPrev = previousText as NSString
        let nsNext = nextText as NSString
        let prevLen = nsPrev.length
        let nextLen = nsNext.length
        let minLen = min(prevLen, nextLen)
        let delta = nextLen - prevLen
        let prefixCap: Int
        if let cursor = nextCursor {
            prefixCap = min(minLen, max(0, min(cursor, nextLen) - max(0, delta)))
        } else {
            prefixCap = minLen
        }
        var prefixLen = 0
        while prefixLen < prefixCap && nsPrev.character(at: prefixLen) == nsNext.character(at: prefixLen) {
            prefixLen += 1
        }
        var suffixLen = 0
        let maxSuffix = minLen - prefixLen
        while suffixLen < maxSuffix &&
              nsPrev.character(at: prevLen - 1 - suffixLen) == nsNext.character(at: nextLen - 1 - suffixLen) {
            suffixLen += 1
        }
        let prevEditEnd = prevLen - suffixLen
        var next: [DraftEmoji] = []
        for span in resolved {
            let nextStart: Int
            if span.end <= prefixLen {
                nextStart = span.start
            } else if span.start >= prevEditEnd {
                nextStart = span.start + delta
            } else {
                continue
            }
            if nextStart >= 0, nextStart + 1 <= nextLen,
               nsNext.substring(with: NSRange(location: nextStart, length: 1)) == placeholder {
                next.append(DraftEmoji(id: span.id, token: span.token, start: nextStart))
            }
        }
        return resolve(nextText, emojis: next, taskLinks: nextTaskLinks)
    }

    /// Insert a single WYSIWYG inline emoji atom (`\u{FFFC}`) at `replaceRange`, shifting surrounding task links and emojis.
    static func insert(
        emojiID: String,
        token: String,
        into text: String,
        replacing range: NSRange,
        taskLinks: [DraftTaskLink],
        emojis: [DraftEmoji]
    ) -> (text: String, links: [DraftTaskLink], emojis: [DraftEmoji], selection: NSRange) {
        let ns = text as NSString
        let loc = max(0, min(range.location, ns.length))
        let len = max(0, min(range.length, ns.length - loc))
        let clamped = NSRange(location: loc, length: len)
        let nextText = ns.replacingCharacters(in: clamped, with: placeholder)
        let shiftedLinks = ComposerTaskLink.shift(
            taskLinks,
            in: text,
            replacing: clamped,
            with: placeholder,
            nextText: nextText
        )
        let shiftedEmojis = shift(
            emojis,
            in: text,
            replacing: clamped,
            with: placeholder,
            nextText: nextText,
            nextTaskLinks: shiftedLinks
        )
        let nextEmojis = resolve(
            nextText,
            emojis: shiftedEmojis + [DraftEmoji(id: emojiID, token: token, start: loc)],
            taskLinks: shiftedLinks
        )
        return (nextText, shiftedLinks, nextEmojis, NSRange(location: loc + 1, length: 0))
    }

    /// Materialize all WYSIWYG `DraftEmoji` slots back to their canonical tokens (`[微笑]`/`:smile:`),
    /// shifting `links` in a single pass so `ComposerTaskLink` storage/wire helpers work unchanged.
    static func serializeForWire(
        _ text: String,
        links: [DraftTaskLink],
        emojis: [DraftEmoji]
    ) -> (text: String, links: [DraftTaskLink]) {
        let resolvedLinks = ComposerTaskLink.resolve(text, links: links)
        let resolvedEmojis = resolve(text, emojis: emojis, taskLinks: resolvedLinks)
        guard !resolvedEmojis.isEmpty else { return (text, resolvedLinks) }

        let ns = text as NSString
        var out = ""
        var outLen = 0
        var last = 0
        var linkOffsets: [(DraftTaskLink, Int)] = []
        linkOffsets.reserveCapacity(resolvedLinks.count)

        enum Event {
            case emoji(DraftEmoji)
            case link(DraftTaskLink)
            var start: Int {
                switch self {
                case .emoji(let e): return e.start
                case .link(let l): return l.start
                }
            }
        }

        let events = (resolvedEmojis.map(Event.emoji) + resolvedLinks.map(Event.link))
            .sorted { $0.start < $1.start }

        for event in events {
            switch event {
            case .emoji(let emoji):
                if emoji.start > last {
                    let piece = ns.substring(with: NSRange(location: last, length: emoji.start - last))
                    out += piece
                    outLen += (piece as NSString).length
                }
                out += emoji.token
                outLen += (emoji.token as NSString).length
                last = emoji.end
            case .link(let link):
                if link.start > last {
                    let piece = ns.substring(with: NSRange(location: last, length: link.start - last))
                    out += piece
                    outLen += (piece as NSString).length
                }
                let newStart = outLen
                let piece = ns.substring(with: link.range)
                out += piece
                outLen += (piece as NSString).length
                linkOffsets.append((link, newStart))
                last = link.end
            }
        }
        if last < ns.length {
            out += ns.substring(from: last)
        }
        let nextLinks = linkOffsets.map { link, newStart in
            let len = (link.label as NSString).length
            return DraftTaskLink(label: link.label, title: link.title, url: link.url, start: newStart, end: newStart + len)
        }
        return (out, nextLinks)
    }

    /// Replace only `DraftEmoji` slots with readable tokens for plain-text previews (e.g. chat list `[草稿]`).
    static func plainText(_ text: String, emojis: [DraftEmoji], taskLinks: [DraftTaskLink] = []) -> String {
        serializeForWire(text, links: taskLinks, emojis: emojis).text
    }

    /// Hydrate stored/pasted plain text containing built-in inline emoji tokens (outside code spans and task links)
    /// into `\u{FFFC}` + `DraftEmoji` atoms while adjusting `links` offsets in a single pass.
    static func hydrate(
        text: String,
        links: [DraftTaskLink] = []
    ) -> (text: String, links: [DraftTaskLink], emojis: [DraftEmoji]) {
        guard !text.isEmpty, (text.contains("[") || text.contains(":")) else {
            return (text, ComposerTaskLink.resolve(text, links: links), [])
        }
        let resolvedLinks = ComposerTaskLink.resolve(text, links: links)
        let ns = text as NSString
        var out = ""
        var outLen = 0
        var last = 0
        var nextLinks: [DraftTaskLink] = []
        var nextEmojis: [DraftEmoji] = []

        func appendHydratedPlainSlice(_ slice: String) {
            guard !slice.isEmpty else { return }
            let segments = DefaultEmojiCatalog.shared.parseInlineEmojiSegments(slice)
            for seg in segments {
                switch seg {
                case .text(let value):
                    out += value
                    outLen += (value as NSString).length
                case .emoji(let raw, let def):
                    let start = outLen
                    out += placeholder
                    outLen += 1
                    nextEmojis.append(DraftEmoji(id: def.id, token: raw, start: start))
                }
            }
        }

        for link in resolvedLinks {
            if link.start > last {
                appendHydratedPlainSlice(ns.substring(with: NSRange(location: last, length: link.start - last)))
            }
            let newStart = outLen
            let piece = ns.substring(with: link.range)
            out += piece
            let len = (piece as NSString).length
            outLen += len
            nextLinks.append(DraftTaskLink(label: link.label, title: link.title, url: link.url, start: newStart, end: newStart + len))
            last = link.end
        }
        if last < ns.length {
            appendHydratedPlainSlice(ns.substring(from: last))
        }
        return (out, nextLinks, nextEmojis)
    }

    /// Serialize a selected `NSRange` of `text` for clipboard copy/cut when it overlaps any `DraftEmoji` slot.
    static func selectionClipboardText(
        in text: String,
        range: NSRange,
        emojis: [DraftEmoji],
        taskLinks: [DraftTaskLink] = []
    ) -> String? {
        guard range.location != NSNotFound, range.length > 0 else { return nil }
        let ns = text as NSString
        let end = NSMaxRange(range)
        guard end <= ns.length else { return nil }
        let resolved = resolve(text, emojis: emojis, taskLinks: taskLinks)
        let overlapping = resolved.filter { $0.start >= range.location && $0.end <= end }
        guard !overlapping.isEmpty else { return nil }
        let slice = ns.substring(with: range)
        let shifted = overlapping.map { DraftEmoji(id: $0.id, token: $0.token, start: $0.start - range.location) }
        return plainText(slice, emojis: shifted)
    }

    /// Attach `InlineEmojiTextAttachment` graphics onto a mutable composer `NSAttributedString`.
    static func applyAttachments(
        to attr: NSMutableAttributedString,
        text: String,
        emojis: [DraftEmoji],
        taskLinks: [DraftTaskLink],
        font: UIFont
    ) {
        for span in resolve(text, emojis: emojis, taskLinks: taskLinks) {
            let attachment = InlineEmojiTextAttachment(emojiID: span.id, token: span.token, font: font)
            attr.addAttribute(.attachment, value: attachment, range: span.range)
        }
    }
}
