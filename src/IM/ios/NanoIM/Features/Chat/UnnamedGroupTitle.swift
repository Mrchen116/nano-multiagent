import Foundation

/// Participant name input for canonical unnamed-group title formatting.
struct UnnamedGroupTitleMember: Sendable, Decodable {
    let id: String?
    let user_id: String?
    let display_name: String?
    let username: String?

    init(id: String? = nil, userID: String? = nil, displayName: String? = nil, username: String? = nil) {
        self.id = id
        self.user_id = userID
        self.display_name = displayName
        self.username = username
    }
}

/// Shared unnamed-group title rules mirroring `@nano/product-contracts/client-parity`.
enum UnnamedGroupTitle {
    static let maxMembers = 3
    static let separator = "、"
    static let truncationSuffix = "等"
    static let defaultFallback = "群聊"

    static func format(
        members: [UnnamedGroupTitleMember],
        creatorID: String? = nil,
        fallback: String = defaultFallback
    ) -> String {
        var ordered = members
        let trimmedCreator = creatorID?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if !trimmedCreator.isEmpty,
           let creatorIndex = ordered.firstIndex(where: { $0.user_id == trimmedCreator || $0.id == trimmedCreator }),
           creatorIndex > 0 {
            let creator = ordered.remove(at: creatorIndex)
            ordered.insert(creator, at: 0)
        }

        var names: [String] = []
        for member in ordered {
            let candidates = [member.display_name, member.username, member.id, member.user_id]
            if let label = candidates
                .compactMap({ $0?.trimmingCharacters(in: .whitespacesAndNewlines) })
                .first(where: { !$0.isEmpty }) {
                names.append(label)
            }
        }

        if names.isEmpty { return fallback }
        if names.count <= maxMembers { return names.joined(separator: separator) }
        return names.prefix(maxMembers).joined(separator: separator) + truncationSuffix
    }

    static func preview(creatorName: String?, selectedNames: [String]) -> String? {
        guard !selectedNames.isEmpty else { return nil }
        let ordered = ([creatorName].compactMap { $0 } + selectedNames)
            .map { UnnamedGroupTitleMember(displayName: $0) }
        let formatted = format(members: ordered, fallback: "")
        return formatted.isEmpty ? nil : formatted
    }

    static func requestTitle(rawTitle: String, isGroup: Bool, directFallback: String) -> String? {
        if !isGroup { return directFallback }
        let trimmed = rawTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}
