import Foundation

enum ChatMessageDestination {
    case live
    case history(MessageContextPage)
    case thread(ChatMessage)
}

struct MessageContextPage: IMHTTPReply {
    enum Direction: String { case around, before, after }
    static let imReplies: Set<IMNativeOperation> = [.chatMessageContext]
    var items: [TimelineItem]
    var previous_cursor: String?
    var next_cursor: String?
    let execution_cleanup_revision: Int

    mutating func extend(with page: Self, direction: Direction) {
        if direction == .before {
            previous_cursor = page.previous_cursor
            items.insert(contentsOf: page.items, at: 0)
        } else {
            next_cursor = page.next_cursor
            items.append(contentsOf: page.items)
        }
    }
}

extension IMClient {
    func messageContext(_ conversationID: String, cursor: String, direction: MessageContextPage.Direction) async throws -> MessageContextPage {
        try await get("/im/v1/conversations/\(conversationID.pathComponent)/messages/\(cursor.pathComponent)/context",
                      query: IMQuery.chatMessageContext(direction: direction.rawValue))
    }
}
