import Foundation

/// Merge authoritative pages by stable identity; replay never appends a delta twice.
enum TimelineMerge {
    static func merge(current: [TimelineItem], page: [TimelineItem], older: Bool, discarded: Set<String>) -> [TimelineItem] {
        let byID = Dictionary((current + page).map { ($0.id, $0) }, uniquingKeysWith: { first, last in
            var merged = last
            if merged.message?.task_cards == nil, let existing = first.message?.task_cards {
                merged.message?.task_cards = existing
            }
            if let operation = first.message?.pa_operation {
                let latest = operation.newer(last.message?.pa_operation)
                merged.message?.pa_operation = latest
            }
            return merged
        })
        let retained = byID.values.filter { !discarded.contains($0.id) }
        let messages = retained.filter { $0.message != nil }.sorted {
            ($0.message?.created_at ?? "", $0.id) < ($1.message?.created_at ?? "", $1.id)
        }
        // Adoption happens after the request is cached; its marker still explains that request.
        let boundaries = Dictionary(grouping: retained.filter { $0.message == nil }, by: { $0.before_message_id ?? "" })
        let messageIDs = Set(messages.map(\.id))
        let unanchored = boundaries.filter { !messageIDs.contains($0.key) }.values.flatMap { $0 }.sorted { $0.id < $1.id }
        return unanchored + messages.flatMap { message in
            (boundaries[message.id] ?? []).sorted { $0.id < $1.id } + [message]
        }
    }
}
