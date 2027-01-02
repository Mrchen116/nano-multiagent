import Foundation
import UIKit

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

        var rawCommonPrefix = 0
        while rawCommonPrefix < minLen && nsPrev.character(at: rawCommonPrefix) == nsNext.character(at: rawCommonPrefix) {
            rawCommonPrefix += 1
        }

        var prefixLen = rawCommonPrefix
        if let cursor = nextCursor {
            let candidateCap = min(minLen, max(0, min(cursor, nextLen) - max(0, delta)))
            if candidateCap < rawCommonPrefix {
                // Only cap below the natural common prefix when the remaining tail aligns identically;
                // otherwise a stale or composition-start cursor would slice into a preceding emoji atom.
                let tailMatches: Bool
                if delta >= 0 {
                    let tailLen = prevLen - candidateCap
                    var matched = true
                    var idx = 0
                    while idx < tailLen {
                        if nsPrev.character(at: candidateCap + idx) != nsNext.character(at: candidateCap + delta + idx) {
                            matched = false
                            break
                        }
                        idx += 1
                    }
                    tailMatches = matched
                } else {
                    let prevStart = candidateCap - delta
                    if prevStart <= prevLen {
                        let tailLen = nextLen - candidateCap
                        var matched = true
                        var idx = 0
                        while idx < tailLen {
                            if nsPrev.character(at: prevStart + idx) != nsNext.character(at: candidateCap + idx) {
                                matched = false
                                break
                            }
                            idx += 1
                        }
                        tailMatches = matched
                    } else {
                        tailMatches = false
                    }
                }
                if tailMatches {
                    prefixLen = candidateCap
                }
            }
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
