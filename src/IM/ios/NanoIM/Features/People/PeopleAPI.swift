import Foundation

struct PersonProfile: IMHTTPReply, Identifiable {
    static let imReplies: Set<IMNativeOperation> = [.chatGetPerson]
    let person: Contact
    let agents: [Contact]
    var id: String { person.id }
}

extension IMClient {
    func people(search: String, cursor: String?) async throws -> ItemsPage<PersonProfile> {
        try await get("/im/v1/people", query: IMQuery.chatListPeople(q: search, cursor: cursor))
    }

    func person(_ userID: String) async throws -> PersonProfile {
        try await get("/im/v1/people/\(userID.pathComponent)")
    }
}
