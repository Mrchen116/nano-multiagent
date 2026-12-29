import Foundation
import UIKit

/// Tracked UTF-16 range of an inline clickable task tag inside a native composer draft.
struct DraftTaskLink: Equatable, Hashable, Sendable {
    /// Exact visible UTF-16 token stored in the draft string (e.g. `\u{FFFC} 任务 · 标题`).
    let label: String
    /// Canonical task title serialized to wire Markdown `[escapedTitle](url)` without visual tag chrome.
    let title: String
    let url: URL
    /// Inclusive UTF-16 start offset in the visible draft string.
    let start: Int
    /// Exclusive UTF-16 end offset in the visible draft string (`end - start == (label as NSString).length`).
    let end: Int

    init(label: String, title: String? = nil, url: URL, start: Int, end: Int) {
        self.label = label
        self.title = title ?? ComposerTaskLink.stripIconAttachment(label)
        self.url = url
        self.start = start
        self.end = end
    }

    var range: NSRange {
        NSRange(location: start, length: max(0, end - start))
    }
}

/// Structured task reference emitted when navigating from a task view back into a chat or thread composer.
struct TaskReferencePayload: Equatable, Hashable, Sendable {
    let title: String
    let url: URL

    var markdownFallback: String {
        ComposerTaskLink.formatMarkdown(label: title, url: url)
    }
}

/// Pure UTF-16 span engine, wire serializer, and storage decoder for inline composer task links.
enum ComposerTaskLink {
    /// Single UTF-16 object-replacement slot hosting the inline Tasks icon `NSTextAttachment`.
    static let iconAttachment = "\u{FFFC}"

    /// Format the visible inline task tag token inside the native composer (`[icon] 任务 · Title`).
    static func displayLabel(title: String, tagLabel: String = L("任务", "Task")) -> String {
        let cleanTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanTitle.isEmpty else { return "" }
        let cleanTag = tagLabel.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cleanTag.isEmpty else { return cleanTitle }
        return "\(iconAttachment) \(cleanTag) · \(cleanTitle)"
    }

    /// Remove internal icon-attachment characters for plain-text previews (such as chat list `[草稿]` rows).
    static func stripIconAttachment(_ text: String) -> String {
        text
            .replacingOccurrences(of: "\(iconAttachment) ", with: "")
            .replacingOccurrences(of: iconAttachment, with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Format a task link as standard Markdown `[escapedTitle](url)`.
    static func formatMarkdown(label: String, url: URL) -> String {
        let escaped = label
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "[", with: "\\[")
            .replacingOccurrences(of: "]", with: "\\]")
        return "[\(escaped)](\(url.absoluteString))"
    }

    /// Resolve valid, sorted, non-overlapping UTF-16 task link spans against `text`.
    static func resolve(_ text: String, links: [DraftTaskLink]) -> [DraftTaskLink] {
        guard !text.isEmpty, !links.isEmpty else { return [] }
        let nsText = text as NSString
        let totalLen = nsText.length
        var valid: [DraftTaskLink] = []
        valid.reserveCapacity(links.count)

        for link in links {
            let labelLen = (link.label as NSString).length
            guard labelLen > 0,
                  link.start >= 0,
                  link.end <= totalLen,
                  link.end - link.start == labelLen,
                  nsText.substring(with: NSRange(location: link.start, length: labelLen)) == link.label
            else { continue }
            valid.append(link)
        }

        valid.sort { lhs, rhs in
            if lhs.start != rhs.start { return lhs.start < rhs.start }
            return lhs.end > rhs.end
        }

        var occupied: [DraftTaskLink] = []
        for span in valid {
            if occupied.contains(where: { span.start < $0.end && span.end > $0.start }) {
                continue
            }
            occupied.append(span)
        }
        return occupied
    }

    /// Return true when a collapsed cursor sits inside/at the end of a task link or a trigger range overlaps one.
    static func isOffsetBlocked(
        in text: String,
        cursor: Int,
        matchRange: NSRange,
        links: [DraftTaskLink]
    ) -> Bool {
        guard !links.isEmpty else { return false }
        let resolved = resolve(text, links: links)
        let matchStart = matchRange.location
        let matchEnd = NSMaxRange(matchRange)
        return resolved.contains { span in
            (cursor > span.start && cursor <= span.end) ||
            (matchStart < span.end && matchEnd > span.start)
        }
    }

    /// Append a clean clickable inline task tag to `text` without raw Markdown syntax or trailing newline.
    static func append(
        to text: String,
        existingLinks: [DraftTaskLink],
        payload: TaskReferencePayload,
        fallbackTitle: String = L("任务", "Task"),
        tagLabel: String = L("任务", "Task")
    ) -> (text: String, links: [DraftTaskLink], selection: NSRange) {
        let resolved = resolve(text, links: existingLinks)
        let trimmed = payload.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let title = trimmed.isEmpty ? fallbackTitle : trimmed
        let label = displayLabel(title: title, tagLabel: tagLabel)
        let separator = text.isEmpty ? "" : "\n\n"
        let prefixNS = (text + separator) as NSString
        let start = prefixNS.length
        let labelLen = (label as NSString).length
        let end = start + labelLen
        let nextText = text + separator + label
        let nextLinks = resolved + [DraftTaskLink(label: label, title: title, url: payload.url, start: start, end: end)]
        return (nextText, nextLinks, NSRange(location: end, length: 0))
    }

    /// Remove the trailing appended task link if it matches `payload` (used for stale-thread fallback migration).
    static func removeTrailingAppended(
        from text: String,
        links: [DraftTaskLink],
        payload: TaskReferencePayload,
        fallbackTitle: String = L("任务", "Task")
    ) -> (text: String, links: [DraftTaskLink])? {
        let resolved = resolve(text, links: links)
        let trimmed = payload.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let expectedTitle = trimmed.isEmpty ? fallbackTitle : trimmed
        let nsText = text as NSString
        guard let last = resolved.last,
              last.end == nsText.length,
              last.url == payload.url,
              last.title == expectedTitle || last.label == expectedTitle
        else { return nil }

        let remainingLinks = Array(resolved.dropLast())
        if last.start == 0 {
            return ("", [])
        }
        if last.start >= 2, nsText.substring(with: NSRange(location: last.start - 2, length: 2)) == "\n\n" {
            let trimmedText = nsText.substring(to: last.start - 2)
            return (trimmedText, resolve(trimmedText, links: remainingLinks))
        }
        let trimmedText = nsText.substring(to: last.start)
        return (trimmedText, resolve(trimmedText, links: remainingLinks))
    }

    /// Shift task link spans across a known UTF-16 slice replacement.
    static func shift(
        _ links: [DraftTaskLink],
        in previousText: String,
        replacing range: NSRange,
        with replacement: String,
        nextText: String
    ) -> [DraftTaskLink] {
        let resolved = resolve(previousText, links: links)
        guard !resolved.isEmpty else { return [] }
        let replaceStart = range.location
        let replaceEnd = NSMaxRange(range)
        let delta = (replacement as NSString).length - range.length
        let nextNS = nextText as NSString
        var shifted: [DraftTaskLink] = []

        for span in resolved {
            if span.end <= replaceStart {
                if span.end <= nextNS.length, nextNS.substring(with: span.range) == span.label {
                    shifted.append(span)
                }
            } else if span.start >= replaceEnd {
                let start = span.start + delta
                let end = span.end + delta
                if start >= 0, end <= nextNS.length,
                   nextNS.substring(with: NSRange(location: start, length: end - start)) == span.label {
                    shifted.append(DraftTaskLink(label: span.label, title: span.title, url: span.url, start: start, end: end))
                }
            }
        }
        return shifted
    }

    /// Atomically delete any task link touched by a deletion `range` (e.g. Backspace at `span.end`).
    ///
    /// Returns `nil` when `range` does not touch any resolved task link, allowing native deletion.
    static func tryAtomicDelete(
        in text: String,
        links: [DraftTaskLink],
        range: NSRange
    ) -> (text: String, links: [DraftTaskLink], selection: NSRange)? {
        guard range.length > 0 else { return nil }
        let resolved = resolve(text, links: links)
        guard !resolved.isEmpty else { return nil }
        let delStart = range.location
        let delEnd = NSMaxRange(range)

        let touched = resolved.filter { span in
            delStart < span.end && delEnd > span.start
        }
        guard !touched.isEmpty else { return nil }

        let expandedStart = min(delStart, touched.map(\.start).min() ?? delStart)
        let expandedEnd = max(delEnd, touched.map(\.end).max() ?? delEnd)
        let expandedRange = NSRange(location: expandedStart, length: expandedEnd - expandedStart)
        let nsText = text as NSString
        let nextText = nsText.replacingCharacters(in: expandedRange, with: "")
        let removedLen = expandedRange.length

        var nextLinks: [DraftTaskLink] = []
        for span in resolved {
            if span.end <= expandedStart {
                nextLinks.append(span)
            } else if span.start >= expandedEnd {
                nextLinks.append(DraftTaskLink(
                    label: span.label,
                    title: span.title,
                    url: span.url,
                    start: span.start - removedLen,
                    end: span.end - removedLen
                ))
            }
        }
        return (nextText, resolve(nextText, links: nextLinks), NSRange(location: expandedStart, length: 0))
    }

    /// Reconcile UTF-16 task link spans across settled text changes (`previousText -> nextText`).
    static func reconcile(
        previousText: String,
        nextText: String,
        links: [DraftTaskLink],
        nextCursor: Int? = nil
    ) -> [DraftTaskLink] {
        let resolved = resolve(previousText, links: links)
        guard !resolved.isEmpty else { return [] }
        if previousText == nextText { return resolved }

        let prevNS = previousText as NSString
        let nextNS = nextText as NSString
        let prevLen = prevNS.length
        let nextLen = nextNS.length
        let minLen = min(prevLen, nextLen)
        let delta = nextLen - prevLen

        var rawCommonPrefix = 0
        while rawCommonPrefix < minLen && prevNS.character(at: rawCommonPrefix) == nextNS.character(at: rawCommonPrefix) {
            rawCommonPrefix += 1
        }

        var prefixLen = rawCommonPrefix
        if let cursor = nextCursor {
            let candidateCap = min(minLen, max(0, min(cursor, nextLen) - max(0, delta)))
            if candidateCap < rawCommonPrefix {
                // Only cap below the natural common prefix when the remaining tail aligns identically;
                // otherwise a stale or composition-start cursor would slice into a preceding task link.
                let tailMatches: Bool
                if delta >= 0 {
                    let tailLen = prevLen - candidateCap
                    var matched = true
                    var idx = 0
                    while idx < tailLen {
                        if prevNS.character(at: candidateCap + idx) != nextNS.character(at: candidateCap + delta + idx) {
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
                            if prevNS.character(at: prevStart + idx) != nextNS.character(at: candidateCap + idx) {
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
              prevNS.character(at: prevLen - 1 - suffixLen) == nextNS.character(at: nextLen - 1 - suffixLen) {
            suffixLen += 1
        }

        let prevEditEnd = prevLen - suffixLen
        var updated: [DraftTaskLink] = []

        for span in resolved {
            let nextStart: Int
            let nextEnd: Int
            if span.end <= prefixLen {
                nextStart = span.start
                nextEnd = span.end
            } else if span.start >= prevEditEnd {
                nextStart = span.start + delta
                nextEnd = span.end + delta
            } else {
                continue
            }
            if nextStart >= 0, nextEnd <= nextLen,
               nextNS.substring(with: NSRange(location: nextStart, length: nextEnd - nextStart)) == span.label {
                updated.append(DraftTaskLink(label: span.label, title: span.title, url: span.url, start: nextStart, end: nextEnd))
            }
        }
        return updated
    }

    /// Trim leading and trailing whitespace/newlines while shifting task link UTF-16 offsets accurately.
    static func trim(_ text: String, links: [DraftTaskLink]) -> (text: String, links: [DraftTaskLink]) {
        let resolved = resolve(text, links: links)
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !resolved.isEmpty, !trimmed.isEmpty else { return (trimmed, []) }
        let nsText = text as NSString
        var leading = 0
        while leading < nsText.length {
            let scalarRange = nsText.rangeOfComposedCharacterSequence(at: leading)
            let chunk = nsText.substring(with: scalarRange)
            if chunk.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                leading = NSMaxRange(scalarRange)
            } else {
                break
            }
        }
        let trimmedNS = trimmed as NSString
        let shifted = resolved.compactMap { span -> DraftTaskLink? in
            let start = span.start - leading
            let end = span.end - leading
            guard start >= 0, end <= trimmedNS.length,
                  trimmedNS.substring(with: NSRange(location: start, length: end - start)) == span.label
            else { return nil }
            return DraftTaskLink(label: span.label, title: span.title, url: span.url, start: start, end: end)
        }
        return (trimmed, shifted)
    }

    /// Serialize visible text + task links to display-mention + Markdown-task-link text (used for SQLite draft storage and optimistic preview/re-edit).
    static func markdownStorageText(_ text: String, links: [DraftTaskLink]) -> String {
        let resolved = resolve(text, links: links)
        guard !resolved.isEmpty else { return text }
        let nsText = text as NSString
        var output = ""
        var cursor = 0
        for span in resolved {
            if span.start > cursor {
                output += nsText.substring(with: NSRange(location: cursor, length: span.start - cursor))
            }
            output += formatMarkdown(label: span.title, url: span.url)
            cursor = span.end
        }
        if cursor < nsText.length {
            output += nsText.substring(from: cursor)
        }
        return output
    }

    /// Single-pass wire serialization: converts task links to Markdown `[escapedTitle](url)` and runs
    /// `ChatText.wire` strictly on plain-text segments outside task links so `@` inside titles is never mangled.
    static func wireContent(_ text: String, links: [DraftTaskLink], participants: [ActorRef]) -> String {
        let resolved = resolve(text, links: links)
        guard !resolved.isEmpty else {
            return ChatText.wire(text, participants: participants)
        }
        let nsText = text as NSString
        var output = ""
        var cursor = 0
        for span in resolved {
            if span.start > cursor {
                let plain = nsText.substring(with: NSRange(location: cursor, length: span.start - cursor))
                output += ChatText.wire(plain, participants: participants)
            }
            output += formatMarkdown(label: span.title, url: span.url)
            cursor = span.end
        }
        if cursor < nsText.length {
            let plain = nsText.substring(from: cursor)
            output += ChatText.wire(plain, participants: participants)
        }
        return output
    }

    /// Decode stored/re-edited Markdown drafts back into visible titles + `DraftTaskLink` spans.
    ///
    /// Uses an explicit character scanner handling `\\`, `\[`, `\]` escapes and strictly accepts only
    /// links whose resolved URL parses via `InAppIMRoute.parse(..., origin:)` as `.task(...)`.
    static func decodeStoredDraft(_ raw: String, origin: URL) -> (text: String, links: [DraftTaskLink]) {
        guard !raw.isEmpty, raw.contains("](") else { return (raw, []) }
        let chars = Array(raw)
        let count = chars.count
        var i = 0
        var visible = ""
        var links: [DraftTaskLink] = []

        while i < count {
            if chars[i] == "[" {
                var j = i + 1
                var unescaped = ""
                var closedLabel = false
                while j < count {
                    let ch = chars[j]
                    if ch == "\\", j + 1 < count {
                        let next = chars[j + 1]
                        if next == "\\" || next == "[" || next == "]" {
                            unescaped.append(next)
                            j += 2
                            continue
                        }
                    }
                    if ch == "]" {
                        closedLabel = true
                        break
                    }
                    if ch == "[" || ch == "\n" {
                        break
                    }
                    unescaped.append(ch)
                    j += 1
                }

                if closedLabel, j + 1 < count, chars[j + 1] == "(" {
                    var k = j + 2
                    var rawURL = ""
                    var closedURL = false
                    while k < count {
                        let ch = chars[k]
                        if ch == ")" {
                            closedURL = true
                            break
                        }
                        if ch.isWhitespace {
                            break
                        }
                        rawURL.append(ch)
                        k += 1
                    }

                    if closedURL,
                       !rawURL.isEmpty,
                       let resolvedURL = URL(string: rawURL, relativeTo: origin)?.absoluteURL,
                       case .task = InAppIMRoute.parse(resolvedURL, origin: origin) {
                        let cleanTitle = unescaped.trimmingCharacters(in: .whitespacesAndNewlines)
                        guard !cleanTitle.isEmpty else {
                            visible.append(chars[i])
                            i += 1
                            continue
                        }
                        let start = (visible as NSString).length
                        let tokenLabel = displayLabel(title: cleanTitle)
                        visible += tokenLabel
                        let end = (visible as NSString).length
                        links.append(DraftTaskLink(label: tokenLabel, title: cleanTitle, url: resolvedURL, start: start, end: end))
                        i = k + 1
                        continue
                    }
                }
            }
            visible.append(chars[i])
            i += 1
        }
        return (visible, links)
    }

    /// Build composer `NSAttributedString` styling inline task tags (`[checklist] 任务 · Title`) without `NSAttributedString.Key.link`.
    static func attributedString(
        for text: String,
        links: [DraftTaskLink],
        font: UIFont,
        inkColor: UIColor,
        linkColor: UIColor
    ) -> NSAttributedString {
        let baseAttributes: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: inkColor,
        ]
        let attr = NSMutableAttributedString(string: text, attributes: baseAttributes)
        let prefixFont = font.withSize(max(11, font.pointSize * 0.88))
        let titleFont = UIFont.systemFont(ofSize: font.pointSize, weight: .medium)
        let mutedColor = UIColor.secondaryLabel

        for span in resolve(text, links: links) {
            let nsLabel = span.label as NSString
            let nsTitle = span.title as NSString
            let hasIcon = span.label.hasPrefix(iconAttachment)

            if hasIcon {
                let attachment = NSTextAttachment()
                let symbolConfig = UIImage.SymbolConfiguration(pointSize: max(11, font.pointSize * 0.78), weight: .medium)
                if let icon = UIImage(systemName: "checklist", withConfiguration: symbolConfig)?
                    .withTintColor(mutedColor, renderingMode: .alwaysOriginal) {
                    attachment.image = icon
                    let yOffset = (font.capHeight - icon.size.height) / 2
                    attachment.bounds = CGRect(x: 0, y: yOffset, width: icon.size.width, height: icon.size.height)
                }
                attr.addAttribute(.attachment, value: attachment, range: NSRange(location: span.start, length: 1))
            }

            if nsTitle.length > 0, nsLabel.length >= nsTitle.length,
               nsLabel.substring(from: nsLabel.length - nsTitle.length) == span.title {
                let titleStart = span.end - nsTitle.length
                let prefixStart = hasIcon ? span.start + 1 : span.start
                if titleStart > prefixStart {
                    let prefixRange = NSRange(location: prefixStart, length: titleStart - prefixStart)
                    attr.addAttributes([.font: prefixFont, .foregroundColor: mutedColor], range: prefixRange)
                }
                let titleRange = NSRange(location: titleStart, length: nsTitle.length)
                attr.addAttributes([.font: titleFont, .foregroundColor: linkColor], range: titleRange)
            } else {
                attr.addAttributes([.font: titleFont, .foregroundColor: linkColor], range: span.range)
            }
        }
        return attr
    }
}
