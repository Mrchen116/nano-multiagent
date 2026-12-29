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
