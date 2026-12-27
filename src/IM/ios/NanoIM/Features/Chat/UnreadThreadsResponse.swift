import Foundation

struct UnreadThreadSummary: Codable, Sendable, Hashable, Identifiable {
    var root_message_id: String
    var unread_count: Int
    var root_created_at: String
    var latest_reply_at: String
    var thread_title: String? = nil
    var id: String { root_message_id }
}

struct UnreadThreadsResponse: Codable, IMHTTPReply {
    static let imReplies: Set<IMNativeOperation> = [.chatRelayUnreadThreads]
    var unread_threads: [UnreadThreadSummary]
}
