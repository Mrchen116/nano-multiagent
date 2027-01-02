import Foundation
import GRDB
import os

enum ChatRevokeReason: String, Sendable {
    case snapshotAbsent = "snapshot_absent"
    case detailForbidden = "detail_forbidden"
    case membershipDenied = "membership_denied"
}

/// Values the launch path needs before any network call. Pending records are exposed as a
/// count only: the migration runs before the first `/sync`, so those rows have no
/// conversation to attach to yet (design D12).
struct ChatBootstrapSeed: Sendable {
    var conversations: [Conversation]
    var drafts: [String: String]
    var replies: [String: ChatReply] = [:]
    var pendingCount: Int
    var connection: ChatConnectionSeed
}

struct ChatConnectionSeed: Sendable, Equatable {
    var lastFullAt: String?
    var maxEventID: Int
    var snapshotSeq: Int
}

struct ChatTimelinePage: Sendable {
    var items: [TimelineItem]
    var nextBefore: String?
    var isAtLocalStart: Bool
    /// The retained window is known incomplete (pagination or retention), not the chat start.
    var olderNeedsNetwork: Bool
    var executionCleanupRevision: Int = 0
}

struct ChatSnapshotResult: Sendable {
    var conversations: [Conversation]
    var revoked: [String]
    var pendingCount: Int
    var snapshotSeq: Int
    var maxEventID: Int
}

/// One line of the one-time import ledger, exposed for diagnostics and evidence.
struct ChatMigrationRecord: Sendable, Equatable {
    var itemKey: String
    var outcome: String
    var detail: String?
}

enum ChatEventResult: Sendable, Equatable {
    case ignored
    case refresh(conversationID: String?)
    case revoked(conversationID: String)
}

/// The single writer for one `(origin, userID)` chat partition.
///
/// Every SQL statement runs here; `ChatStore` and views only see value types. Reads and
/// writes share one `DatabaseQueue` on purpose: the invariant this unit relies on is a
/// single writer, so concurrent reads are not offered as an accidental capability.
actor ChatRepository {
    private static let seedSignposter = OSSignposter(subsystem: "com.nanoim.app", category: "ChatRepository")

    /// Page size the message endpoint asks for; the retained window is derived from it.
    static let pageSize = 60
    /// Local window: at least five pages, so scrolling "two screens back" stays offline-readable.
    static var retentionLimit: Int { max(300, pageSize * 5) }
    /// Hard ceiling so repeated paging cannot grow the file without bound.
    static var retentionHardLimit: Int { retentionLimit * 4 }

    nonisolated let partition: ChatPartition
    nonisolated let location: ChatStorageLocation
    /// Regenerated when the partition is opened; every write must carry the current value.
    nonisolated let epoch = UUID()

    nonisolated let attemptPersistence: ChatAttemptPersistence
    private let queue: DatabaseQueue
    private var closed = false
    private var lastAppliedPolicy: ChatAttemptPersistence.Policy
    private(set) var cursorWriteCount = 0

    private init(partition: ChatPartition, location: ChatStorageLocation, queue: DatabaseQueue,
                 attemptPersistence: ChatAttemptPersistence, policy: ChatAttemptPersistence.Policy) {
        self.partition = partition
        self.location = location
        self.queue = queue
        self.attemptPersistence = attemptPersistence
        self.lastAppliedPolicy = policy
    }

    /// Open and migrate the partition, rebuilding once only for proven SQLite corruption.
    ///
    /// The corrupt database is moved aside rather than deleted. Legacy send-attempt JSON
    /// stays untouched; the surviving import policy qualifies any re-import into the new cache.
    static func open(_ partition: ChatPartition,
                     location: ChatStorageLocation,
                     legacyAttemptRoot: URL = ChatStorageLocation.legacyAttemptRoot,
                     now: Date = Date()) throws -> ChatRepository {
        let persistence = ChatAttemptPersistence.shared(partition: partition, location: location)
        return try persistence.coordinated {
            // Never let a broken qualification policy fall through to corruption recovery.
            _ = try persistence.policy()
            try location.prepare()
            do {
                return try openOnce(partition: partition, location: location, legacyAttemptRoot: legacyAttemptRoot,
                                    now: now, persistence: persistence)
            } catch {
                // IO, protection, full-disk and schema errors do not prove corruption.
                guard let databaseError = error as? DatabaseError,
                      databaseError.resultCode == .SQLITE_CORRUPT || databaseError.resultCode == .SQLITE_NOTADB,
                      location.quarantineCorruptDatabase() != nil else {
                    throw ChatRepositoryError.databaseUnavailable(error.localizedDescription)
                }
                do {
                    return try openOnce(partition: partition, location: location, legacyAttemptRoot: legacyAttemptRoot,
                                        now: now, persistence: persistence)
                } catch {
                    throw ChatRepositoryError.databaseUnavailable(error.localizedDescription)
                }
            }
        }
    }

    private static func openOnce(partition: ChatPartition,
                                 location: ChatStorageLocation,
                                 legacyAttemptRoot: URL,
                                 now: Date,
                                 persistence: ChatAttemptPersistence) throws -> ChatRepository {
        var configuration = Configuration()
        // A wiped database would hide migration defects; tests ask for a clean file explicitly.
        configuration.foreignKeysEnabled = true
        let queue = try DatabaseQueue(path: location.databaseURL.path, configuration: configuration)
        var migrator = DatabaseMigrator()
        migrator.eraseDatabaseOnSchemaChange = false
        migrator.registerMigration("v1") { db in try createSchema(db) }
        migrator.registerMigration("v2_discarded_messages") { db in
            // Discard can precede a cached conversation or overlap an older page. Keep its
            // identity independently of messages so neither case can resurrect the row.
            try db.execute(sql: """
                CREATE TABLE discarded_messages(
                    conversation_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    PRIMARY KEY(conversation_id, message_id));
                """)
        }
        migrator.registerMigration("v3_execution_cleanup_and_previews") { db in
            try db.execute(sql: """
                ALTER TABLE conversations ADD COLUMN last_message_sender_name TEXT;
                ALTER TABLE conversations ADD COLUMN last_message_card_json TEXT;
                ALTER TABLE actors ADD COLUMN is_deleted INTEGER;
                """)
        }
        migrator.registerMigration("v4_message_replies") { db in
            try db.execute(sql: "ALTER TABLE drafts ADD COLUMN reply_json BLOB")
            try db.execute(sql: "ALTER TABLE pending_sends ADD COLUMN reply_json BLOB")
        }
        migrator.registerMigration("v5_actor_portrait") { db in
            try db.execute(sql: "ALTER TABLE actors ADD COLUMN role TEXT")
            try db.execute(sql: "ALTER TABLE actors ADD COLUMN avatar_variant INTEGER")
        }
        migrator.registerMigration("v6_conversation_preview_notice") { db in
            // Older list-only snapshots cannot identify their last message. Recover
            // metadata only for previews whose exact message was already recorded.
            try db.execute(sql: """
                ALTER TABLE conversations ADD COLUMN last_message_notice_json TEXT;
                UPDATE conversations AS c SET last_message_notice_json=(
                    SELECT json_extract(m.payload_json, '$.system_notice')
                    FROM cache_meta k JOIN messages m ON m.id=k.value
                    WHERE k.key='preview.message_id.' || c.id
                      AND m.conversation_id=c.id AND m.created_at=c.last_message_at);
                """)
        }
        migrator.registerMigration("v7_message_task_cards") { db in
            let columns = try db.columns(in: "messages").map(\.name)
            if !columns.contains("task_cards_json") {
                try db.execute(sql: "ALTER TABLE messages ADD COLUMN task_cards_json TEXT")
            }
            try db.execute(sql: """
                UPDATE messages
                SET task_cards_json = json_extract(payload_json, '$.task_cards')
                WHERE task_cards_json IS NULL AND json_type(payload_json, '$.task_cards') = 'array';
                CREATE TABLE IF NOT EXISTS task_card_cache(
                    card_key TEXT PRIMARY KEY,
                    summary_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL);
                """)
        }
        migrator.registerMigration("v8_write_blocked_reason") { db in
            let columns = try db.columns(in: "conversations").map(\.name)
            if !columns.contains("write_blocked_reason") {
                try db.execute(sql: "ALTER TABLE conversations ADD COLUMN write_blocked_reason TEXT")
            }
        }
        migrator.registerMigration("v9_actor_avatar_version") { db in
            let columns = try db.columns(in: "actors").map(\.name)
            if !columns.contains("avatar_version") {
                try db.execute(sql: "ALTER TABLE actors ADD COLUMN avatar_version TEXT")
            }
        }
        migrator.registerMigration("v10_thread_unread_counts") { db in
            let columns = try db.columns(in: "conversations").map(\.name)
            if !columns.contains("main_unread_count") {
                try db.execute(sql: "ALTER TABLE conversations ADD COLUMN main_unread_count INTEGER")
            }
            if !columns.contains("unread_thread_count") {
                try db.execute(sql: "ALTER TABLE conversations ADD COLUMN unread_thread_count INTEGER")
            }
        }
        migrator.registerMigration("v11_thread_reply_text") { db in
            try db.execute(sql: """
                CREATE TABLE thread_reply_text(
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    root_id TEXT NOT NULL, message_id TEXT NOT NULL,
                    sender_name TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL,
                    PRIMARY KEY(conversation_id, root_id, message_id));
                """)
        }
        migrator.registerMigration("v12_pending_sends_outbox") { db in
            let columns = try db.columns(in: "pending_sends").map(\.name)
            if !columns.contains("thread_root_message_id") {
                try db.execute(sql: "ALTER TABLE pending_sends ADD COLUMN thread_root_message_id TEXT")
            }
            if !columns.contains("failure_kind") {
                try db.execute(sql: "ALTER TABLE pending_sends ADD COLUMN failure_kind TEXT")
            }
            if !columns.contains("error_code") {
                try db.execute(sql: "ALTER TABLE pending_sends ADD COLUMN error_code TEXT")
            }
        }
        migrator.registerMigration("v13_thread_reply_cache") { db in
            try db.execute(sql: """
                DROP TABLE IF EXISTS thread_reply_text;
                CREATE TABLE IF NOT EXISTS thread_window_cache(
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    root_id TEXT NOT NULL,
                    root_payload_json TEXT,
                    reply_count INTEGER,
                    updated_seq INTEGER NOT NULL,
                    PRIMARY KEY(conversation_id, root_id));
                CREATE TABLE IF NOT EXISTS thread_reply_cache(
                    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                    root_id TEXT NOT NULL,
                    message_id TEXT NOT NULL,
                    position INTEGER NOT NULL,
                    payload_json TEXT NOT NULL,
                    PRIMARY KEY(conversation_id, root_id, message_id),
                    FOREIGN KEY(conversation_id, root_id) REFERENCES thread_window_cache(conversation_id, root_id) ON DELETE CASCADE);
                CREATE INDEX IF NOT EXISTS thread_reply_cache_order ON thread_reply_cache(conversation_id, root_id, position);
                """)
        }
        migrator.registerMigration("v14_default_emoji_stickers") { db in
            let convColumns = try db.columns(in: "conversations").map(\.name)
            if !convColumns.contains("last_message_sticker_json") {
                try db.execute(sql: "ALTER TABLE conversations ADD COLUMN last_message_sticker_json TEXT")
            }
            let pendingColumns = try db.columns(in: "pending_sends").map(\.name)
            if !pendingColumns.contains("sticker_json") {
                try db.execute(sql: "ALTER TABLE pending_sends ADD COLUMN sticker_json TEXT")
            }
        }
        try migrator.migrate(queue)
        let policy = try persistence.policy()
        let handoffs = try persistence.loadHandoffs()
        try queue.write { db in
            try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key, value) VALUES('schema.version', '14')")
            try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key, value) VALUES('partition.origin', ?)", arguments: [partition.origin.absoluteString])
            try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key, value) VALUES('partition.user_id', ?)", arguments: [partition.userID])
            try applyPolicy(policy, db: db)
            try importSendAttempts(db: db, partition: partition, legacyAttemptRoot: legacyAttemptRoot, now: now, policy: policy)
            try importHandoffs(handoffs, db: db)
        }
        // The marker and insert are committed before removal. A removal failure leaves a
        // recoverable file, never a ready state that silently drops its request.
        for handoff in handoffs { try persistence.removeHandoff(handoff.attempt) }
        try location.protectDatabaseFile()
        return ChatRepository(partition: partition, location: location, queue: queue,
                              attemptPersistence: persistence, policy: policy)
    }

    // MARK: - Schema

    private static func createSchema(_ db: Database) throws {
        try db.execute(sql: """
            CREATE TABLE cache_meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE sync_cursor(
                id INTEGER PRIMARY KEY CHECK(id = 1),
                max_event_id INTEGER NOT NULL,
                snapshot_seq INTEGER NOT NULL,
                updated_at TEXT);
            CREATE TABLE conversations(
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                type TEXT NOT NULL,
                direct_kind TEXT,
                owner_id TEXT NOT NULL,
                creator_id TEXT NOT NULL,
                is_pinned INTEGER NOT NULL,
                is_muted INTEGER NOT NULL,
                unread_count INTEGER NOT NULL,
                last_message_preview TEXT,
                last_message_at TEXT,
                created_at TEXT NOT NULL,
                run_state TEXT,
                source_agent_id TEXT,
                source_node_id TEXT,
                external_source TEXT,
                external_chat_id TEXT,
                visibility TEXT,
                dissolved_at TEXT,
                is_member INTEGER,
                can_write INTEGER,
                is_observer INTEGER,
                can_change_visibility INTEGER,
                participant_ids_json TEXT NOT NULL DEFAULT '[]',
                sort_at TEXT NOT NULL,
                refreshed_at TEXT,
                trimmed_at TEXT);
            CREATE TABLE actors(
                id TEXT PRIMARY KEY,
                type TEXT NOT NULL,
                display_name TEXT,
                user_id TEXT,
                is_stale INTEGER,
                updated_at TEXT);
            CREATE TABLE conversation_members(
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                actor_id TEXT NOT NULL REFERENCES actors(id),
                position INTEGER NOT NULL,
                PRIMARY KEY(conversation_id, actor_id));
            CREATE TABLE messages(
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                created_at TEXT NOT NULL,
                sort_key TEXT NOT NULL,
                sender_type TEXT,
                sender_actor_id TEXT,
                sender_user_id TEXT,
                sender_display_name TEXT,
                delivery_status TEXT,
                kernel_message_id TEXT,
                pa_agent_id TEXT,
                content TEXT,
                attachments_json TEXT,
                payload_json TEXT NOT NULL,
                written_at TEXT NOT NULL);
            CREATE TABLE conversation_boundaries(
                id TEXT PRIMARY KEY,
                conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
                type TEXT NOT NULL,
                agent_id TEXT,
                before_message_id TEXT NOT NULL,
                applied_at TEXT);
            CREATE TABLE drafts(
                conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
                body TEXT NOT NULL,
                updated_at TEXT NOT NULL);
            CREATE TABLE read_state(
                conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
                last_read_message_id TEXT,
                reported_at TEXT);
            CREATE TABLE pending_sends(
                conversation_id TEXT NOT NULL,
                source_message_id TEXT NOT NULL DEFAULT '',
                attempt_key TEXT NOT NULL,
                content TEXT NOT NULL,
                attachments_json TEXT NOT NULL,
                request_body BLOB NOT NULL,
                created_at TEXT,
                last_error TEXT,
                updated_at TEXT,
                PRIMARY KEY(conversation_id, source_message_id, attempt_key));
            CREATE TABLE revoked_conversations(
                conversation_id TEXT PRIMARY KEY,
                revoked_at TEXT NOT NULL,
                reason TEXT NOT NULL);
            CREATE TABLE migration_report(
                id TEXT PRIMARY KEY,
                source TEXT NOT NULL,
                item_key TEXT NOT NULL,
                outcome TEXT NOT NULL,
                detail TEXT,
                created_at TEXT NOT NULL);
            CREATE INDEX conversations_order ON conversations(is_pinned DESC, sort_at DESC);
            CREATE INDEX messages_window ON messages(conversation_id, sort_key DESC);
            CREATE INDEX boundaries_anchor ON conversation_boundaries(conversation_id, before_message_id);
            CREATE INDEX pending_by_conversation ON pending_sends(conversation_id);
            INSERT INTO sync_cursor(id, max_event_id, snapshot_seq, updated_at) VALUES(1, 0, 0, NULL);
            """)
    }

    // MARK: - Reading

    func writeContext() throws -> ChatWriteContext {
        try read { db in
            ChatWriteContext(epoch: epoch, snapshotSeq: try Self.snapshotSeq(db))
        }
    }

    func bootstrapSeed() throws -> ChatBootstrapSeed {
        // Measure the actual first-paint read too: the controller seeds before ChatStore exists.
        let interval = Self.seedSignposter.beginInterval("bootstrapSeed", id: Self.seedSignposter.makeSignpostID())
        defer { Self.seedSignposter.endInterval("bootstrapSeed", interval) }
        return try read { db in
            let conversations = try Self.loadConversations(db)
            var drafts: [String: String] = [:]
            var replies: [String: ChatReply] = [:]
            for row in try Row.fetchAll(db, sql: "SELECT conversation_id, body, reply_json FROM drafts") {
                let id: String = row["conversation_id"]
                drafts[id] = row["body"]
                if let data: Data = row["reply_json"] { replies[id] = try JSONDecoder().decode(ChatReply.self, from: data) }
            }
            let pending = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM pending_sends") ?? 0
            return ChatBootstrapSeed(conversations: conversations, drafts: drafts, replies: replies, pendingCount: pending,
                                     connection: try Self.connectionSeed(db))
        }
    }

    func conversations() throws -> [Conversation] {
        try read { db in try Self.loadConversations(db) }
    }

    func conversation(_ id: String) throws -> Conversation? {
        try read { db in try Self.loadConversations(db, only: id).first }
    }

    func connectionSeed() throws -> ChatConnectionSeed {
        try read { db in try Self.connectionSeed(db) }
    }

    func revokedConversations() throws -> Set<String> {
        try read { db in Set(try String.fetchAll(db, sql: "SELECT conversation_id FROM revoked_conversations")) }
    }

    func executionCleanupRevision(_ id: String) throws -> Int {
        try read { db in try Self.executionCleanupRevision(id, db: db) }
    }

    func pendingCount() throws -> Int {
        try read { db in try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM pending_sends") ?? 0 }
    }

    /// The one-time import ledger, in insertion order. Nothing in the app reads it; it exists
    /// so the upgrade path can be inspected (and proven) without opening the database by hand.
    func migrationReport() throws -> [ChatMigrationRecord] {
        try read { db in
            try Row.fetchAll(db, sql: "SELECT item_key, outcome, detail FROM migration_report ORDER BY rowid")
                .map { ChatMigrationRecord(itemKey: $0["item_key"], outcome: $0["outcome"], detail: $0["detail"]) }
        }
    }

    func pendingAttempts() throws -> [SendAttempt] {
        try attemptPersistence.coordinated {
            guard !closed else { throw ChatRepositoryError.databaseUnavailable("closed") }
            try ensurePolicyApplied()
            let handoffs = try attemptPersistence.loadHandoffs()
            if !handoffs.isEmpty {
                try queue.write { db in try Self.importHandoffs(handoffs, db: db) }
                for handoff in handoffs { try attemptPersistence.removeHandoff(handoff.attempt) }
            }
            return try queue.read { db in
                try Row.fetchAll(db, sql: "SELECT * FROM pending_sends ORDER BY COALESCE(created_at, ''), rowid ASC")
                    .compactMap { row in
                        guard let body: Data = row["request_body"], let content: String = row["content"] else { return nil }
                        let source: String = row["source_message_id"]
                        let attachments = (try? Self.decode([ChatAttachment].self, from: row["attachments_json"] as String? ?? "[]")) ?? []
                        let reply = try (row["reply_json"] as Data?).map { try JSONDecoder().decode(ChatReply.self, from: $0) }
                        let sticker = (row["sticker_json"] as String?).flatMap { try? Self.decode(MessageSticker.self, from: $0) }
                        let draft = PendingSend(
                            key: row["attempt_key"],
                            content: content,
                            sticker: sticker,
                            attachments: attachments,
                            requestBody: body,
                            reply: reply,
                            threadRootMessageID: row["thread_root_message_id"],
                            createdAt: row["created_at"],
                            failureKind: row["failure_kind"],
                            lastError: row["last_error"],
                            errorCode: row["error_code"]
                        )
                        return SendAttempt(conversationID: row["conversation_id"], sourceMessageID: source.isEmpty ? nil : source, draft: draft)
                    }
            }
        }
    }

    func draft(_ id: String) throws -> String? {
        try read { db in
            try String.fetchOne(db, sql: "SELECT body FROM drafts WHERE conversation_id=?", arguments: [id])
        }
    }

    /// The whole retained window, ascending. A known incomplete first page and a trimmed
    /// window both retain the honest network-needed boundary across process death.
    func timeline(_ id: String, limit: Int = ChatRepository.retentionLimit) throws -> ChatTimelinePage {
        try read { db in try Self.timelinePage(db, id: id, limit: limit) }
    }

    private static let threadWindowCount = 64

    /// Reads the structured cached window for one thread from this account partition.
    func cachedThreadWindow(_ conversationID: String, rootID: String) throws -> CachedThreadWindow? {
        try read { db in
            guard let windowRow = try Row.fetchOne(db, sql: """
                SELECT root_payload_json, reply_count FROM thread_window_cache
                WHERE conversation_id=? AND root_id=?
                """, arguments: [conversationID, rootID]) else {
                return nil
            }
            let rootJSON: String? = windowRow["root_payload_json"]
            let rootMessage = rootJSON.flatMap { try? Self.decode(CachedThreadMessage.self, from: $0) }
            let replyCount: Int? = windowRow["reply_count"]
            let replyRows = try Row.fetchAll(db, sql: """
                SELECT payload_json FROM thread_reply_cache
                WHERE conversation_id=? AND root_id=? ORDER BY position ASC
                """, arguments: [conversationID, rootID])
            let replies = replyRows.compactMap { row -> CachedThreadMessage? in
                guard let raw: String = row["payload_json"] else { return nil }
                return try? Self.decode(CachedThreadMessage.self, from: raw)
            }
            let result = CachedThreadWindow(root: rootMessage, replies: replies, replyCount: replyCount)
            return result.isEmpty ? nil : result
        }
    }

    /// Persists the latest confirmed structured page for a thread. Earlier pagination never displaces it.
    func saveThreadWindow(_ conversationID: String, rootID: String, root: ChatMessage? = nil, replies: [ChatMessage],
                          replyCount: Int? = nil, cleanupRevision: Int, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            guard cleanupRevision == (try Self.executionCleanupRevision(conversationID, db: db)) else {
                throw ChatRepositoryError.staleWrite
            }
            try db.execute(sql: "DELETE FROM thread_window_cache WHERE conversation_id=? AND root_id=?", arguments: [conversationID, rootID])
            guard try !Self.isRevoked(conversationID, db: db) else { return }
            let member = try Bool.fetchOne(db, sql: """
                SELECT dissolved_at IS NULL AND coalesce(is_observer,0)=0
                    AND coalesce(is_member, EXISTS(SELECT 1 FROM json_each(participant_ids_json) WHERE value=?))
                FROM conversations WHERE id=?
                """, arguments: [partition.userID, conversationID])
            guard member == true else { return }
            let discarded = Set(try String.fetchAll(db, sql:
                "SELECT message_id FROM discarded_messages WHERE conversation_id=?", arguments: [conversationID]))
            guard !discarded.contains(rootID) else { return }
            // A previously cached main message may predate its first reply. Keep its offline entry tappable.
            if let replyCount {
                try db.execute(sql: """
                    UPDATE messages SET payload_json=json_set(payload_json,'$.thread.reply_count',?)
                    WHERE id=? AND conversation_id=?
                    """, arguments: [replyCount, rootID, conversationID])
            }
            let sanitizedRoot: CachedThreadMessage? = root.flatMap { candidate in
                guard candidate.conversation_id == conversationID, candidate.id == rootID else { return nil }
                return CachedThreadMessage(root: candidate)
            }
            let sanitizedReplies: [CachedThreadMessage] = replies.suffix(15).compactMap { message in
                guard message.conversation_id == conversationID,
                      message.thread_root_message_id == rootID,
                      !discarded.contains(message.id) else { return nil }
                return CachedThreadMessage(reply: message)
            }
            guard sanitizedRoot != nil || !sanitizedReplies.isEmpty else { return }
            let nextSeq = (try Int64.fetchOne(db, sql: "SELECT COALESCE(MAX(updated_seq), 0) + 1 FROM thread_window_cache")) ?? 1
            let rootJSON = try sanitizedRoot.map { String(decoding: try Self.encode($0), as: UTF8.self) }
            try db.execute(sql: """
                INSERT INTO thread_window_cache(conversation_id, root_id, root_payload_json, reply_count, updated_seq)
                VALUES(?,?,?,?,?)
                """, arguments: [conversationID, rootID, rootJSON, replyCount, nextSeq])
            for (position, reply) in sanitizedReplies.enumerated() {
                let encoded = String(decoding: try Self.encode(reply), as: UTF8.self)
                try db.execute(sql: """
                    INSERT INTO thread_reply_cache(conversation_id, root_id, message_id, position, payload_json)
                    VALUES(?,?,?,?,?)
                    """, arguments: [conversationID, rootID, reply.id, position, encoded])
            }
            // Evict whole least-recently-written windows; composite FK cascades child replies atomically.
            try db.execute(sql: """
                DELETE FROM thread_window_cache WHERE (conversation_id, root_id) IN (
                    SELECT conversation_id, root_id FROM thread_window_cache
                    ORDER BY updated_seq DESC LIMIT -1 OFFSET ?)
                """, arguments: [Self.threadWindowCount])
        }
    }

    func clearThreadReplies(_ id: String, rootID: String, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            try db.execute(sql: "DELETE FROM thread_reply_cache WHERE conversation_id=? AND root_id=?", arguments: [id, rootID])
            try db.execute(sql: "DELETE FROM thread_window_cache WHERE conversation_id=? AND root_id=?", arguments: [id, rootID])
        }
    }

    func cachedTaskCards(_ refs: [TaskCardRef]) throws -> [String: TaskCardNodeSummary] {
        guard !refs.isEmpty else { return [:] }
        let keys = Array(Set(refs.map(\.cardKey)))
        return try read { db in
            var result: [String: TaskCardNodeSummary] = [:]
            for row in try Row.fetchAll(db, sql: "SELECT card_key, summary_json FROM task_card_cache WHERE card_key IN (\(Self.placeholders(keys.count)))", arguments: StatementArguments(keys)) {
                let key: String = row["card_key"]
                if let raw: String = row["summary_json"], let summary = try? Self.decode(TaskCardNodeSummary.self, from: raw) {
                    result[key] = summary
                }
            }
            return result
        }
    }

    func cacheTaskCards(_ items: [TaskCardNodeSummary]) throws {
        guard !items.isEmpty else { return }
        try write { db in
            let now = Self.iso(Date())
            for item in items {
                let encoded = String(decoding: try Self.encode(item), as: UTF8.self)
                try db.execute(sql: "INSERT OR REPLACE INTO task_card_cache(card_key, summary_json, updated_at) VALUES(?,?,?)",
                               arguments: [item.cardKey, encoded, now])
            }
        }
    }

    func updateActorProfile(userID: String, displayName: String?, avatarVersion: String?, hasAvatarVersion: Bool) throws -> [Conversation] {
        try write { db in
            let now = Self.iso(Date())
            if let displayName, hasAvatarVersion {
                try db.execute(sql: "UPDATE actors SET display_name=?, avatar_version=?, updated_at=? WHERE (id=? OR user_id=?) AND type='user'",
                               arguments: [displayName, avatarVersion, now, userID, userID])
            } else if let displayName {
                try db.execute(sql: "UPDATE actors SET display_name=?, updated_at=? WHERE (id=? OR user_id=?) AND type='user'",
                               arguments: [displayName, now, userID, userID])
            } else if hasAvatarVersion {
                try db.execute(sql: "UPDATE actors SET avatar_version=?, updated_at=? WHERE (id=? OR user_id=?) AND type='user'",
                               arguments: [avatarVersion, now, userID, userID])
            }
            return try Self.loadConversations(db)
        }
    }

    // MARK: - Snapshot

    func applySnapshot(_ items: [Conversation], maxEventID: Int, snapshotSeq: Int,
                       executionCleanupRevisions: [String: Int] = [:], privateDraftIDs: Set<String> = [],
                       write context: ChatWriteContext) throws -> ChatSnapshotResult {
        var intents: [ChatCleanupFailure.Intent] = []
        do { return try write { db in
            try validate(context, db: db)
            let current = try Self.snapshotSeq(db)
            guard snapshotSeq > current else { throw ChatRepositoryError.staleWrite }
            let authoritative = Set(items.map(\.id))
            // Identities, not conversation rows: a migrated pending record may have no row yet.
            var identities = Set(try String.fetchAll(db, sql: "SELECT id FROM conversations"))
            identities.formUnion(privateDraftIDs)
            identities.formUnion(try String.fetchAll(db, sql: "SELECT DISTINCT conversation_id FROM pending_sends"))
            identities.formUnion(try String.fetchAll(db, sql: "SELECT conversation_id FROM revoked_conversations"))
            identities.formUnion(try String.fetchAll(db, sql: "SELECT DISTINCT conversation_id FROM discarded_messages"))
            intents = identities.subtracting(authoritative).sorted().map {
                ChatCleanupFailure.Intent(conversationID: $0, kind: .revokeAccess)
            } + items.filter { $0.can_write == false || $0.dissolved_at != nil }.map {
                ChatCleanupFailure.Intent(conversationID: $0.id, kind: .discardPending)
            }
            // A fallback may commit after the last pending-row import. Its identity is still
            // covered by this snapshot, even if SQLite has never had a row for the request.
            let handoffIDs = Set(try attemptPersistence.loadHandoffs().map { $0.attempt.conversationID })
            intents += handoffIDs.subtracting(identities).subtracting(authoritative).sorted().map {
                ChatCleanupFailure.Intent(conversationID: $0, kind: .revokeAccess)
            }
            identities.formUnion(handoffIDs)
            var revoked: [String] = []
            for id in identities.subtracting(authoritative).sorted() {
                // Only newly revoked conversations are reported: a tombstone is revisited by
                // every later snapshot, and reporting it again would re-clear a row the store
                // already dropped (or, worse, tell the UI something disappeared twice).
                let known = try Self.isRevoked(id, db: db)
                try revokeRowsAndSources(id, reason: .snapshotAbsent, known: known,
                                         hasHandoff: handoffIDs.contains(id), db: db)
                if !known { revoked.append(id) }
            }
            for (id, revision) in executionCleanupRevisions {
                try Self.applyExecutionCleanup(id, revision: revision, db: db)
            }
            for var item in items {
                item.execution_cleanup_revision = max(item.execution_cleanup_revision ?? 0, executionCleanupRevisions[item.id] ?? 0)
                try Self.upsertConversation(item, ownerID: partition.userID, db: db)
            }
            for item in items where item.can_write == false || item.dissolved_at != nil {
                try discardPendingRowsAndSources(item.id, db: db)
            }
            let stored = try Int.fetchOne(db, sql: "SELECT max_event_id FROM sync_cursor WHERE id=1") ?? 0
            try db.execute(sql: "UPDATE sync_cursor SET max_event_id=?, snapshot_seq=?, updated_at=? WHERE id=1",
                           arguments: [max(stored, maxEventID), snapshotSeq, Self.iso(Date())])
            try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key, value) VALUES('sync.last_full_at', ?)", arguments: [Self.iso(Date())])
            return ChatSnapshotResult(conversations: try Self.loadConversations(db), revoked: revoked,
                                      pendingCount: try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM pending_sends") ?? 0,
                                      snapshotSeq: snapshotSeq, maxEventID: max(stored, maxEventID))
        } } catch { throw ChatCleanupFailure.wrapping(error, intents: intents) }
    }

    func applyConversation(_ value: Conversation, members: [ActorRef],
                           write context: ChatWriteContext) throws -> Conversation {
        try refreshConversations([value], detail: (value.id, members), write: context).first ?? value
    }

    /// A list does not decide absence, but its returned members may regain access.
    func applyConversationList(_ items: [Conversation], write context: ChatWriteContext) throws -> [Conversation] {
        try refreshConversations(items, write: context)
    }

    private func refreshConversations(_ items: [Conversation], detail: (id: String, members: [ActorRef])? = nil,
                                      write context: ChatWriteContext) throws -> [Conversation] {
        var accepted = false
        do {
            return try write { db in
                try validate(context, db: db)
                accepted = true
                for item in items {
                    try Self.upsertConversation(item, members: detail?.members, ownerID: partition.userID, db: db)
                    if item.can_write == false || item.dissolved_at != nil { try discardPendingRowsAndSources(item.id, db: db) }
                }
                return try Self.loadConversations(db, only: detail?.id)
            }
        } catch {
            guard accepted else { throw error }
            let intents = items.filter { $0.can_write == false || $0.dissolved_at != nil }.map {
                ChatCleanupFailure.Intent(conversationID: $0.id, kind: .discardPending)
            }
            throw ChatCleanupFailure.wrapping(error, intents: intents)
        }
    }

    /// Explicit pending-row removal for a conversation that can no longer be written to.
    /// A conversation that stays visible (read-only or dissolved) keeps its row and gains no
    /// tombstone; only the unconfirmed sends lose their conclusion path.
    func deletePending(conversationID: String, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            try discardPendingRowsAndSources(conversationID, db: db)
        }
    }

    private func discardPendingRowsAndSources(_ id: String, db: Database) throws {
        let hasPending = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM pending_sends WHERE conversation_id=?", arguments: [id]) ?? 0
        let previous = try attemptPersistence.policy().conversationCleanups[id]
        let hasHandoff = try attemptPersistence.loadHandoffs().contains { $0.attempt.conversationID == id }
        let policy = try attemptPersistence.recordCleanup(id, kind: .discardPending,
                                                         forceNewGeneration: hasPending > 0 || hasHandoff || previous?.kind == .revokeAccess)
        try Self.deletePendingRows(id, db: db)
        try Self.acknowledgeCleanup(id, policy: policy, db: db)
        try attemptPersistence.removeHandoffs(conversationID: id)
    }

    private static func acknowledgeCleanup(_ id: String, policy: ChatAttemptPersistence.Policy, db: Database) throws {
        guard let generation = policy.conversationCleanups[id]?.generation.uuidString else { return }
        try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?,?)",
                       arguments: ["policy.conversation.\(id)", generation])
    }

    /// `hasEarlierMessages` is only supplied for a complete endpoint page, never a sparse
    /// message correction. A latest page cannot undo an already-proven start; a terminal
    /// older page can prove it. Retention remains an independent reason for incompleteness.
    func applyPage(_ id: String, items: [TimelineItem], hasEarlierMessages: Bool? = nil,
                   executionCleanupRevision: Int = 0, replaceWindow: Bool = false,
                   write context: ChatWriteContext) throws -> ChatTimelinePage {
        try write { db in
            try validate(context, db: db)
            guard try Self.isRevoked(id, db: db) == false else { throw ChatRepositoryError.revokedConversation(id) }
            guard executionCleanupRevision >= (try Self.executionCleanupRevision(id, db: db)) else {
                throw ChatRepositoryError.staleWrite
            }
            try Self.applyExecutionCleanup(id, revision: executionCleanupRevision, db: db)
            let discarded = Set(try String.fetchAll(db, sql: "SELECT message_id FROM discarded_messages WHERE conversation_id=?", arguments: [id]))
            // Memory-only hidden conversations are intentionally absent from SQLite `conversations`;
            // return a filtered page without triggering foreign-key errors on `messages`/`conversation_boundaries`.
            guard try Self.conversationExists(id, db: db) else {
                let filtered = items.filter { item in
                    if let message = item.message { return !discarded.contains(message.id) }
                    return !discarded.contains(item.before_message_id ?? "")
                }
                return ChatTimelinePage(
                    items: filtered,
                    nextBefore: filtered.first?.id,
                    isAtLocalStart: hasEarlierMessages == false,
                    olderNeedsNetwork: hasEarlierMessages ?? false,
                    executionCleanupRevision: executionCleanupRevision
                )
            }
            if replaceWindow {
                // Drop discontinuous pre-gap rows so the cached live tail never contains an unbridged hole.
                try db.execute(sql: "DELETE FROM messages WHERE conversation_id=?", arguments: [id])
                try db.execute(sql: "DELETE FROM conversation_boundaries WHERE conversation_id=?", arguments: [id])
                try db.execute(sql: "UPDATE conversations SET trimmed_at=NULL WHERE id=?", arguments: [id])
                try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?, '1')",
                               arguments: ["timeline.earlier_incomplete.\(id)"])
            }
            let writtenAt = Self.iso(Date())
            var incoming = Set<String>()
            for item in items {
                if let message = item.message {
                    guard !discarded.contains(message.id) else { continue }
                    try Self.upsertMessage(message, writtenAt: writtenAt, db: db)
                    incoming.insert(message.id)
                } else if let boundaryID = item.boundaryID, !discarded.contains(item.before_message_id ?? "") {
                    try db.execute(sql: """
                        INSERT OR REPLACE INTO conversation_boundaries(id, conversation_id, type, agent_id, before_message_id, applied_at)
                        VALUES(?,?,?,?,?,?)
                        """, arguments: [boundaryID, id, item.type, item.agent_id, item.before_message_id, item.applied_at])
                }
            }
            if let hasEarlierMessages {
                let key = "timeline.earlier_incomplete.\(id)"
                if hasEarlierMessages {
                    try db.execute(sql: "INSERT OR IGNORE INTO cache_meta(key,value) VALUES(?, '1')", arguments: [key])
                } else {
                    try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?, '0')", arguments: [key])
                }
            }
            try Self.refreshConversationProjection(id, db: db)
            try Self.trim(id, protecting: incoming, db: db)
            return try Self.timelinePage(db, id: id, limit: Self.retentionLimit)
        }
    }

    /// Live events only advance the high-water mark and ask the caller to reload the
    /// affected conversation: the event payload is not a complete message DTO, so writing
    /// message rows from it would store a projection the server never confirmed.
    func applyEvent(_ event: UserEvent, write context: ChatWriteContext) throws -> ChatEventResult {
        try write { db in
            try validate(context, db: db)
            let conversation = event.data?["conversation_id"].stringValue
            if let conversation, try Self.isRevoked(conversation, db: db) {
                return .revoked(conversationID: conversation)
            }
            if event.event_type == "conversation.execution_cleanup", let conversation {
                try Self.applyExecutionCleanup(conversation, revision: event.data?["execution_cleanup_revision"].intValue ?? 0, db: db)
            }
            // The complete card is authoritative only for an already cached, matching private message.
            if let conversation, let id = event.data?["message_id"].stringValue, let update = event.paOperationUpdate,
               let snapshot = try String.fetchOne(db, sql: "SELECT payload_json FROM messages WHERE conversation_id=? AND id=?", arguments: [conversation, id]),
               var message = try? Self.decode(ChatMessage.self, from: snapshot), let current = message.pa_operation {
                message.pa_operation = current.newer(update)
                let payload = String(decoding: try Self.encode(message), as: UTF8.self)
                try db.execute(sql: "UPDATE messages SET payload_json=? WHERE conversation_id=? AND id=?", arguments: [payload, conversation, id])
            }
            if event.event_type == "message.discarded", let conversation,
               let messageID = event.data?["message_id"].stringValue {
                try db.execute(sql: "INSERT OR IGNORE INTO discarded_messages(conversation_id, message_id) VALUES(?,?)",
                               arguments: [conversation, messageID])
                let identityKey = "preview.message_id.\(conversation)"
                let previewID = try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: [identityKey])
                try Self.deleteMessages([messageID], conversationID: conversation, db: db)
                try db.execute(sql: "DELETE FROM thread_reply_cache WHERE conversation_id=? AND (root_id=? OR message_id=?)",
                               arguments: [conversation, messageID, messageID])
                try db.execute(sql: "DELETE FROM thread_window_cache WHERE conversation_id=? AND root_id=?",
                               arguments: [conversation, messageID])
                try db.execute(sql: "DELETE FROM conversation_boundaries WHERE conversation_id=? AND before_message_id=?",
                               arguments: [conversation, messageID])
                if previewID == nil || previewID == messageID {
                    // Discard is authority to invalidate a preview, not to promote an unknown
                    // older window over the server's latest. Reset ordering as well as text.
                    try db.execute(sql: "UPDATE conversations SET last_message_preview=NULL, last_message_sender_name=NULL, last_message_sticker_json=NULL, last_message_card_json=NULL, last_message_notice_json=NULL, last_message_at=NULL, sort_at=created_at WHERE id=?",
                                   arguments: [conversation])
                    try db.execute(sql: "DELETE FROM cache_meta WHERE key=?", arguments: [identityKey])
                    if previewID == messageID { try Self.refreshConversationProjection(conversation, db: db) }
                    else {
                        try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?, '1')",
                                       arguments: ["preview.awaiting_server.\(conversation)"])
                    }
                }
                // In-flight server projections can still name the discarded latest row.
                // Retire their captured qualification in this same authoritative transaction.
                try db.execute(sql: "UPDATE sync_cursor SET snapshot_seq=snapshot_seq+1 WHERE id=1")
            }
            if let eventID = event.event_id {
                let stored = try Int.fetchOne(db, sql: "SELECT max_event_id FROM sync_cursor WHERE id=1") ?? 0
                if eventID > stored {
                    try db.execute(sql: "UPDATE sync_cursor SET max_event_id=? WHERE id=1", arguments: [eventID])
                    cursorWriteCount += 1
                }
            }
            return event.event_type == nil ? .ignored : .refresh(conversationID: conversation)
        }
    }

    /// Coalesced cursor persistence for pure streaming delta frames that carry no discard or cleanup authority.
    func advanceCursor(_ eventID: Int, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            let stored = try Int.fetchOne(db, sql: "SELECT max_event_id FROM sync_cursor WHERE id=1") ?? 0
            if eventID > stored {
                try db.execute(sql: "UPDATE sync_cursor SET max_event_id=? WHERE id=1", arguments: [eventID])
                cursorWriteCount += 1
            }
        }
    }

    /// Remove a hidden conversation from the visible local list cache without writing a revocation tombstone.
    func hideConversation(_ id: String, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            try db.execute(sql: "DELETE FROM drafts WHERE conversation_id=?", arguments: [id])
            try db.execute(sql: "DELETE FROM conversations WHERE id=?", arguments: [id])
            try db.execute(sql: "DELETE FROM cache_meta WHERE key IN (?,?,?)",
                           arguments: ["timeline.earlier_incomplete.\(id)", "preview.message_id.\(id)", "preview.awaiting_server.\(id)"])
        }
    }

    /// Clear any stale revocation tombstone when the server confirms a hidden conversation is still readable.
    func clearRevocationTombstone(_ id: String, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            try db.execute(sql: "DELETE FROM revoked_conversations WHERE conversation_id=?", arguments: [id])
        }
    }

    func revoke(_ id: String, reason: ChatRevokeReason, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            let known = try Self.isRevoked(id, db: db)
            let hasHandoff = try attemptPersistence.loadHandoffs().contains { $0.attempt.conversationID == id }
            try revokeRowsAndSources(id, reason: reason, known: known, hasHandoff: hasHandoff, db: db)
            // Detail denial is as authoritative as snapshot absence. Invalidate contexts
            // captured by older successful detail/list/page requests in this transaction.
            try db.execute(sql: "UPDATE sync_cursor SET snapshot_seq=snapshot_seq+1 WHERE id=1")
        }
    }

    private func revokeRowsAndSources(_ id: String, reason: ChatRevokeReason, known: Bool,
                                      hasHandoff: Bool, db: Database) throws {
        let hasPending = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM pending_sends WHERE conversation_id=?", arguments: [id]) ?? 0
        // A repeated denial is idempotent only while no newer request exists. Reusing the
        // older generation would qualify that request if SQL/file cleanup failed mid-flight.
        let policy = try attemptPersistence.recordCleanup(id, kind: .revokeAccess,
                                                         forceNewGeneration: !known || hasPending > 0 || hasHandoff)
        try Self.revokeRows(id, reason: reason, db: db, now: Date())
        try Self.acknowledgeCleanup(id, policy: policy, db: db)
        try attemptPersistence.removeHandoffs(conversationID: id)
    }

    func setDraft(_ id: String, body: String, reply: ChatReply? = nil) throws {
        try write { db in
            if body.isEmpty && reply == nil {
                try db.execute(sql: "DELETE FROM drafts WHERE conversation_id=?", arguments: [id])
            } else {
                guard try Self.conversationExists(id, db: db) else { return }
                try db.execute(sql: "INSERT OR REPLACE INTO drafts(conversation_id, body, updated_at, reply_json) VALUES(?,?,?,?)",
                               arguments: [id, body, Self.iso(Date()), try reply.map(Self.encodeReply)])
            }
        }
    }

    func upsertPending(_ attempt: SendAttempt, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            guard try Self.isRevoked(attempt.conversationID, db: db) == false else {
                throw ChatRepositoryError.revokedConversation(attempt.conversationID)
            }
            let writable = try Int.fetchOne(db, sql: "SELECT can_write FROM conversations WHERE id=?", arguments: [attempt.conversationID])
            guard writable != 0 else { throw ChatRepositoryError.revokedConversation(attempt.conversationID) }
            try Self.upsertPendingRow(attempt, db: db)
        }
    }

    func updatePendingFailure(_ attempt: SendAttempt, failureKind: String, lastError: String?, errorCode: String?, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            try db.execute(sql: """
                UPDATE pending_sends
                SET failure_kind=?, last_error=?, error_code=?, updated_at=?
                WHERE conversation_id=? AND source_message_id=? AND attempt_key=?
                """, arguments: [failureKind, lastError, errorCode, Self.iso(Date()),
                                 attempt.conversationID, attempt.sourceMessageID ?? "", attempt.draft.key])
        }
    }

    func removePendingScope(_ conversationID: String, threadRootID: String? = nil, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            if let threadRootID {
                try db.execute(sql: """
                    DELETE FROM pending_sends
                    WHERE conversation_id=? AND source_message_id='' AND thread_root_message_id=?
                    """, arguments: [conversationID, threadRootID])
            } else {
                try db.execute(sql: "DELETE FROM pending_sends WHERE conversation_id=? AND source_message_id=''",
                               arguments: [conversationID])
            }
        }
    }

    func removePending(_ attempt: SendAttempt, restoreDraft: Bool = false, write context: ChatWriteContext) throws {
        try write { db in
            try validate(context, db: db)
            if restoreDraft, attempt.sourceMessageID == nil {
                try db.execute(sql: """
                    INSERT OR IGNORE INTO drafts(conversation_id, body, updated_at, reply_json)
                    SELECT conversation_id, ?, ?, reply_json FROM pending_sends
                    WHERE conversation_id=? AND source_message_id='' AND attempt_key=?
                      AND EXISTS (SELECT 1 FROM conversations WHERE id=pending_sends.conversation_id)
                    """, arguments: [attempt.draft.content, Self.iso(Date()), attempt.conversationID, attempt.draft.key])
            }
            try db.execute(sql: "DELETE FROM pending_sends WHERE conversation_id=? AND source_message_id=? AND attempt_key=?",
                           arguments: [attempt.conversationID, attempt.sourceMessageID ?? "", attempt.draft.key])
            let marker = "handoff." + attempt.storageKey
            try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?, '1')", arguments: [marker])
            try attemptPersistence.removeHandoff(attempt)
        }
    }

    /// U1 records the boundary the server confirmed and never reads it back; unread stays the
    /// server projection until U3 owns the rules.
    func markReadBoundary(_ id: String, messageID: String) throws {
        try write { db in
            guard try Self.conversationExists(id, db: db) else { return }
            try db.execute(sql: "INSERT OR REPLACE INTO read_state(conversation_id, last_read_message_id, reported_at) VALUES(?,?,?)",
                           arguments: [id, messageID, Self.iso(Date())])
        }
    }

    /// Partition-level cleanup: rows first (so a failed file removal cannot leave readable
    /// content), then the connection, then the directory.
    func purge() throws {
        try attemptPersistence.coordinated {
            let policy = try attemptPersistence.recordPurge()
            if !closed {
                try queue.write { db in try Self.applyPolicy(policy, db: db) }
                lastAppliedPolicy = policy
                try queue.close()
                closed = true
            }
            // A previous attempt may have closed SQLite and then failed to remove files.
            // Closed is not evidence of physical cleanup; every retry must finish this tail.
            try attemptPersistence.removeHandoffs()
            try location.removeAll()
        }
    }

    /// Even a failed/opening partition may have old migration data. The external fence must
    /// survive its directory removal and must precede any future open/import.
    nonisolated static func purgeFiles(partition: ChatPartition, location: ChatStorageLocation) throws {
        let persistence = ChatAttemptPersistence.shared(partition: partition, location: location)
        try persistence.coordinated {
            _ = try persistence.recordPurge()
            try persistence.removeHandoffs()
            try location.removeAll()
        }
    }

    /// Release an unusable connection without deleting recoverable local requests.
    func close() throws {
        guard !closed else { return }
        try queue.close()
        closed = true
    }

    /// Diagnostics and tests: empty rows, keep the file.
    func reset() throws {
        try queue.write { db in
            for table in ["thread_reply_cache", "thread_window_cache", "messages", "conversation_boundaries", "conversation_members", "actors", "drafts",
                          "read_state", "pending_sends", "revoked_conversations", "discarded_messages", "migration_report", "task_card_cache", "conversations"] {
                try db.execute(sql: "DELETE FROM \(table)")
            }
            try db.execute(sql: "UPDATE sync_cursor SET max_event_id=0, snapshot_seq=0, updated_at=NULL WHERE id=1")
            try db.execute(sql: "DELETE FROM cache_meta WHERE key LIKE 'timeline.%' OR key LIKE 'execution.cleanup_revision.%' OR key LIKE 'preview.%'")
        }
    }

    // MARK: - Internals

    private func validate(_ context: ChatWriteContext, db: Database) throws {
        guard !closed, context.epoch == epoch else { throw ChatRepositoryError.staleWrite }
        guard context.snapshotSeq == (try Self.snapshotSeq(db)) else { throw ChatRepositoryError.staleWrite }
    }

    private func read<T>(_ body: (Database) throws -> T) throws -> T {
        try attemptPersistence.coordinated {
            guard !closed else { throw ChatRepositoryError.databaseUnavailable("closed") }
            try ensurePolicyApplied()
            return try queue.read(body)
        }
    }

    private func write<T>(_ body: (Database) throws -> T) throws -> T {
        try attemptPersistence.coordinated {
            guard !closed else { throw ChatRepositoryError.databaseUnavailable("closed") }
            try ensurePolicyApplied()
            let result = try queue.write(body)
            lastAppliedPolicy = try attemptPersistence.policy()
            return result
        }
    }

    /// A policy may commit before SQLite fails. No later read may expose the pre-cleanup rows.
    private func ensurePolicyApplied() throws {
        let policy = try attemptPersistence.policy()
        guard policy != lastAppliedPolicy else { return }
        try queue.write { db in try Self.applyPolicy(policy, db: db) }
        lastAppliedPolicy = policy
    }

    private static func applyPolicy(_ policy: ChatAttemptPersistence.Policy, db: Database) throws {
        if let generation = policy.purgeGeneration?.uuidString {
            let key = "policy.partition_generation"
            if try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: [key]) != generation {
                try clearRows(db)
                try db.execute(sql: "DELETE FROM cache_meta WHERE key LIKE 'policy.conversation.%'")
                try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?,?)", arguments: [key, generation])
            }
        }
        for (id, cleanup) in policy.conversationCleanups.sorted(by: { $0.key < $1.key }) {
            let key = "policy.conversation.\(id)", generation = cleanup.generation.uuidString
            guard try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: [key]) != generation else { continue }
            switch cleanup.kind {
            case .discardPending: try deletePendingRows(id, db: db)
            case .revokeAccess: try revokeRows(id, reason: .membershipDenied, db: db, now: Date())
            }
            try db.execute(sql: "UPDATE sync_cursor SET snapshot_seq=snapshot_seq+1 WHERE id=1")
            try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?,?)", arguments: [key, generation])
        }
    }

    private static func clearRows(_ db: Database) throws {
        for table in ["thread_reply_cache", "thread_window_cache", "messages", "conversation_boundaries", "conversation_members", "actors", "drafts",
                      "read_state", "pending_sends", "revoked_conversations", "discarded_messages", "migration_report", "task_card_cache", "conversations"] {
            try db.execute(sql: "DELETE FROM \(table)")
        }
        try db.execute(sql: "UPDATE sync_cursor SET max_event_id=0,snapshot_seq=snapshot_seq+1,updated_at=NULL WHERE id=1")
        try db.execute(sql: "DELETE FROM cache_meta WHERE key LIKE 'sync.%' OR key LIKE 'handoff.%' OR key LIKE 'timeline.%' OR key LIKE 'execution.cleanup_revision.%' OR key LIKE 'preview.%'")
    }

    private static func importHandoffs(_ handoffs: [ChatAttemptPersistence.Handoff], db: Database) throws {
        for handoff in handoffs {
            let attempt = handoff.attempt
            let marker = "handoff." + attempt.storageKey
            guard try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: [marker]) == nil else { continue }
            // Eligibility comes from the fixed creation stamp. A tombstone/read-only row
            // replayed from an older intent cannot discard a genuinely new degraded-mode
            // request created after reauthorization; keep it orphaned until the next sync.
            try upsertPendingRow(attempt, db: db)
            try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?, '1')", arguments: [marker])
        }
    }

    // Compare the frozen composer with the live draft in the same SQLite transaction.
    private static func encodeReply(_ reply: ChatReply) throws -> Data {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        return try encoder.encode(reply)
    }

    private static func upsertPendingRow(_ attempt: SendAttempt, db: Database) throws {
        guard let body = attempt.draft.requestBody else { throw ChatRepositoryError.staleWrite }
        let attachments = try encode(attempt.draft.attachments)
        let sticker = try attempt.draft.sticker.map { String(decoding: try encode($0), as: UTF8.self) }
        let now = iso(Date())
        let createdAt = attempt.draft.createdAt ?? now
        try db.execute(sql: """
            INSERT INTO pending_sends(
                conversation_id,source_message_id,attempt_key,content,attachments_json,request_body,
                created_at,last_error,updated_at,reply_json,thread_root_message_id,failure_kind,error_code,sticker_json
            )
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(conversation_id,source_message_id,attempt_key) DO UPDATE SET
                last_error=COALESCE(excluded.last_error, pending_sends.last_error),
                failure_kind=COALESCE(excluded.failure_kind, pending_sends.failure_kind),
                error_code=COALESCE(excluded.error_code, pending_sends.error_code),
                sticker_json=COALESCE(excluded.sticker_json, pending_sends.sticker_json),
                updated_at=excluded.updated_at
            """, arguments: [
                attempt.conversationID,
                attempt.sourceMessageID ?? "",
                attempt.draft.key,
                attempt.draft.content,
                String(decoding: attachments, as: UTF8.self),
                body,
                createdAt,
                attempt.draft.lastError,
                now,
                try attempt.draft.reply.map(encodeReply),
                attempt.draft.threadRootMessageID,
                attempt.draft.failureKind,
                attempt.draft.errorCode,
                sticker
            ])
    }

    private static func snapshotSeq(_ db: Database) throws -> Int {
        try Int.fetchOne(db, sql: "SELECT snapshot_seq FROM sync_cursor WHERE id=1") ?? 0
    }

    private static func connectionSeed(_ db: Database) throws -> ChatConnectionSeed {
        let row = try Row.fetchOne(db, sql: "SELECT max_event_id, snapshot_seq FROM sync_cursor WHERE id=1")
        let lastFullAt = try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key='sync.last_full_at'")
        return ChatConnectionSeed(lastFullAt: lastFullAt,
                                  maxEventID: row?["max_event_id"] ?? 0,
                                  snapshotSeq: row?["snapshot_seq"] ?? 0)
    }

    private static func isRevoked(_ id: String, db: Database) throws -> Bool {
        try Bool.fetchOne(db, sql: "SELECT EXISTS(SELECT 1 FROM revoked_conversations WHERE conversation_id=?)", arguments: [id]) ?? false
    }

    private static func conversationExists(_ id: String, db: Database) throws -> Bool {
        try Bool.fetchOne(db, sql: "SELECT EXISTS(SELECT 1 FROM conversations WHERE id=?)", arguments: [id]) ?? false
    }

    /// The only delete primitive for pending rows. Callers must have decided that the
    /// conversation is unusable; a dismissed tombstone drops its reason, a repeat keeps it.
    private static func revokeRows(_ id: String, reason: ChatRevokeReason, db: Database, now: Date) throws {
        try deletePendingRows(id, db: db, reason: reason)
        try db.execute(sql: "DELETE FROM discarded_messages WHERE conversation_id=?", arguments: [id])
        try db.execute(sql: "DELETE FROM cache_meta WHERE key IN (?,?,?)", arguments: ["timeline.earlier_incomplete.\(id)", "preview.message_id.\(id)", "preview.awaiting_server.\(id)"])
        try db.execute(sql: "DELETE FROM conversations WHERE id=?", arguments: [id])
        let exists = try isRevoked(id, db: db)
        if !exists {
            try db.execute(sql: "INSERT INTO revoked_conversations(conversation_id, revoked_at, reason) VALUES(?,?,?)",
                           arguments: [id, iso(now), reason.rawValue])
        }
    }

    /// Deletes every pending row of one conversation and books the loss only for rows that
    /// actually came from the JSON migration, so a repeated snapshot cannot append rows.
    @discardableResult
    private static func deletePendingRows(_ id: String, db: Database, reason: ChatRevokeReason? = nil) throws -> Int {
        let rows = try Row.fetchAll(db, sql: "SELECT source_message_id, attempt_key FROM pending_sends WHERE conversation_id=?", arguments: [id])
        guard !rows.isEmpty else { return 0 }
        try db.execute(sql: "DELETE FROM pending_sends WHERE conversation_id=?", arguments: [id])
        guard let reason else { return rows.count }
        for row in rows {
            let source: String = row["source_message_id"]
            let key: String = row["attempt_key"]
            let itemKey = "\(id)\n\(source)\n\(key)"
            let imported = try Bool.fetchOne(db, sql: """
                SELECT EXISTS(SELECT 1 FROM migration_report WHERE source='send_attempts_v1' AND item_key=? AND outcome='imported')
                """, arguments: [itemKey]) ?? false
            guard imported else { continue }
            try db.execute(sql: """
                INSERT INTO migration_report(id, source, item_key, outcome, detail, created_at) VALUES(?,?,?,?,?,?)
                """, arguments: [UUID().uuidString, "send_attempts_v1", itemKey, "orphaned", reason.rawValue, iso(Date())])
        }
        return rows.count
    }

    // Keep the insert columns, placeholders and conflict updates in the same order.
    // sort_at is monotone, and the local trimmed_at boundary survives server refresh.
    private static let conversationUpsert: String = {
        let columns = [
            "id", "title", "type", "direct_kind", "owner_id", "creator_id", "is_pinned", "is_muted",
            "unread_count", "main_unread_count", "unread_thread_count", "last_message_preview", "last_message_at", "created_at", "run_state",
            "source_agent_id", "source_node_id", "external_source", "external_chat_id", "visibility",
            "dissolved_at", "is_member", "can_write", "write_blocked_reason", "is_observer", "can_change_visibility",
            "participant_ids_json", "sort_at", "refreshed_at", "last_message_sender_name", "last_message_sticker_json", "last_message_card_json", "last_message_notice_json",
        ]
        let updates = columns.dropFirst().map { column in
            column == "sort_at" ? "sort_at=MAX(conversations.sort_at, excluded.sort_at)" : "\(column)=excluded.\(column)"
        }
        return """
            INSERT INTO conversations(\(columns.joined(separator: ",")),trimmed_at) VALUES(\(placeholders(columns.count)),NULL)
            ON CONFLICT(id) DO UPDATE SET \(updates.joined(separator: ","))
            """
    }()

    /// Updates an existing row instead of replacing it: `INSERT OR REPLACE` deletes the old
    /// row first, and `messages` / `conversation_boundaries` / `drafts` / `read_state` cascade
    /// from `conversations(id)`, so a title refresh would silently drop the whole timeline.
    /// `trimmed_at` keeps its first value; everything else follows the freshest projection.
    private static func upsertConversation(_ item: Conversation, members: [ActorRef]? = nil, ownerID: String, db: Database) throws {
        let revision = item.execution_cleanup_revision ?? 0
        guard revision >= (try executionCleanupRevision(item.id, db: db)) else { throw ChatRepositoryError.staleWrite }
        try applyExecutionCleanup(item.id, revision: revision, db: db)
        let notice = try item.last_message_system_notice.map { String(decoding: try encode($0), as: UTF8.self) }
        let sticker = try item.last_message_sticker.map { String(decoding: try encode($0), as: UTF8.self) }
        let card = try item.last_message_card.map { String(decoding: try encode($0), as: UTF8.self) }
        let participantIDs = (try? encode(item.participant_ids)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        try db.execute(sql: conversationUpsert, arguments: [item.id, item.title, item.type, item.direct_kind, item.owner_id, item.creator_id,
                             item.is_pinned ? 1 : 0, item.is_muted ? 1 : 0, item.unread_count,
                             item.main_unread_count, item.unread_thread_count,
                             item.last_message_preview, item.last_message_at, item.created_at, item.run_state,
                             item.source_agent_id, item.source_node_id, item.external_source, item.external_chat_id,
                             item.visibility, item.dissolved_at, item.is_member.map { $0 ? 1 : 0 },
                             item.can_write.map { $0 ? 1 : 0 }, item.write_blocked_reason, item.is_observer.map { $0 ? 1 : 0 },
                             item.can_change_visibility.map { $0 ? 1 : 0 }, participantIDs,
                             item.last_message_at ?? item.created_at, iso(Date()), item.last_message_sender_name, sticker, card, notice])
        // A server list/detail refresh supplies time and preview but no identity; do not
        // associate its card title with a previously cached row merely by equal timestamp.
        try db.execute(sql: "DELETE FROM cache_meta WHERE key IN (?,?)", arguments: ["preview.message_id.\(item.id)", "preview.awaiting_server.\(item.id)"])
        if !(item.is_member ?? item.participant_ids.contains(ownerID)) || item.dissolved_at != nil || item.is_observer == true {
            try db.execute(sql: "DELETE FROM thread_reply_cache WHERE conversation_id=?", arguments: [item.id])
            try db.execute(sql: "DELETE FROM thread_window_cache WHERE conversation_id=?", arguments: [item.id])
        }
        let participants = members ?? item.participants
        for (position, actor) in participants.enumerated() {
            // Same reason as above: an actor row is referenced by `conversation_members`, so a
            // REPLACE would have to delete a row that other conversations still point at.
            try db.execute(sql: """
                INSERT INTO actors(id, type, display_name, user_id, is_stale, updated_at, is_deleted, role, avatar_variant, avatar_version) VALUES(?,?,?,?,?,?,?,?,?,?)
                ON CONFLICT(id) DO UPDATE SET type=excluded.type, display_name=excluded.display_name,
                    role=excluded.role, avatar_variant=excluded.avatar_variant, avatar_version=excluded.avatar_version,
                    user_id=excluded.user_id, is_stale=excluded.is_stale, updated_at=excluded.updated_at, is_deleted=CASE WHEN actors.is_deleted=1 THEN 1 ELSE excluded.is_deleted END
                """, arguments: [actor.id, actor.type, actor.display_name, actor.user_id, actor.is_stale.map { $0 ? 1 : 0 }, iso(Date()), actor.is_deleted.map { $0 ? 1 : 0 }, actor.role, actor.avatar_variant, actor.avatar_version])
            try db.execute(sql: "INSERT OR REPLACE INTO conversation_members(conversation_id, actor_id, position) VALUES(?,?,?)",
                           arguments: [item.id, actor.id, position])
        }
        if participants.isEmpty {
            try db.execute(sql: "DELETE FROM conversation_members WHERE conversation_id=?", arguments: [item.id])
        }
        // Members removed by a title/participant update must not survive as @-targets.
        let keep = Set(participants.map(\.id))
        for row in try String.fetchAll(db, sql: "SELECT actor_id FROM conversation_members WHERE conversation_id=?", arguments: [item.id])
        where !keep.contains(row) {
            try db.execute(sql: "DELETE FROM conversation_members WHERE conversation_id=? AND actor_id=?", arguments: [item.id, row])
        }
        try db.execute(sql: "DELETE FROM revoked_conversations WHERE conversation_id=?", arguments: [item.id])
    }

    private static func executionCleanupRevision(_ id: String, db: Database) throws -> Int {
        let raw = try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: ["execution.cleanup_revision.\(id)"])
        return raw.flatMap(Int.init) ?? 0
    }

    /// Execution cleanup is not access revocation: discard only the old cached window, never
    /// the user's draft/pending or ordinary message identities. New revision pages refill it.
    @discardableResult
    private static func applyExecutionCleanup(_ id: String, revision: Int, db: Database) throws -> Bool {
        guard revision > (try executionCleanupRevision(id, db: db)) else { return false }
        try db.execute(sql: "DELETE FROM thread_reply_cache WHERE conversation_id=?", arguments: [id])
        try db.execute(sql: "DELETE FROM thread_window_cache WHERE conversation_id=?", arguments: [id])
        try db.execute(sql: "DELETE FROM messages WHERE conversation_id=?", arguments: [id])
        try db.execute(sql: "DELETE FROM conversation_boundaries WHERE conversation_id=?", arguments: [id])
        try db.execute(sql: "UPDATE conversations SET trimmed_at=NULL, last_message_preview=NULL, last_message_sender_name=NULL, last_message_sticker_json=NULL, last_message_card_json=NULL, last_message_notice_json=NULL, last_message_at=NULL, sort_at=created_at WHERE id=?", arguments: [id])
        try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?, '1')", arguments: ["timeline.earlier_incomplete.\(id)"])
        try db.execute(sql: "DELETE FROM cache_meta WHERE key IN (?,?)", arguments: ["preview.message_id.\(id)", "preview.awaiting_server.\(id)"])
        try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?,?)", arguments: ["execution.cleanup_revision.\(id)", String(revision)])
        return true
    }

    private static func upsertMessage(_ incoming: ChatMessage, writtenAt: String, db: Database) throws {
        var message = incoming
        if let card = incoming.pa_operation,
           let snapshot = try String.fetchOne(db, sql: "SELECT payload_json FROM messages WHERE id=?", arguments: [incoming.id]),
           let cached = try? decode(ChatMessage.self, from: snapshot).pa_operation {
            message.pa_operation = cached.newer(card)
        }
        let payload = (try? encode(message)).map { String(decoding: $0, as: UTF8.self) } ?? "{}"
        let attachments = (try? encode(message.attachments)).map { String(decoding: $0, as: UTF8.self) } ?? "[]"
        let taskCards: String?
        if let cards = message.task_cards {
            if !cards.isEmpty, let encoded = try? encode(cards) {
                taskCards = String(decoding: encoded, as: UTF8.self)
            } else {
                taskCards = nil
            }
        } else {
            taskCards = try String.fetchOne(db, sql: "SELECT task_cards_json FROM messages WHERE id=?", arguments: [message.id])
        }
        try db.execute(sql: """
            INSERT OR REPLACE INTO messages(id, conversation_id, created_at, sort_key, sender_type, sender_actor_id,
                sender_user_id, sender_display_name, delivery_status, kernel_message_id, pa_agent_id, content,
                attachments_json, task_cards_json, payload_json, written_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, arguments: [message.id, message.conversation_id, message.created_at, sortKey(createdAt: message.created_at, id: message.id),
                             message.sender_type, message.sender.id, message.sender_user_id, message.sender.display_name,
                             message.delivery_status, message.kernel_message_id, message.pa_agent_id, message.content,
                             attachments, taskCards, payload, writtenAt])
    }

    /// Keeps the list row consistent with a freshly loaded page without inventing unread state.
    private static func refreshConversationProjection(_ id: String, db: Database) throws {
        guard try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: ["preview.awaiting_server.\(id)"]) == nil else { return }
        guard let row = try Row.fetchOne(db, sql: """
            SELECT payload_json, created_at FROM messages WHERE conversation_id=? ORDER BY sort_key DESC LIMIT 1
            """, arguments: [id]) else { return }
        guard let message = try? decode(ChatMessage.self, from: row["payload_json"] as String) else { return }
        let latestAt = try String.fetchOne(db, sql: "SELECT last_message_at FROM conversations WHERE id=?", arguments: [id])
        let identityKey = "preview.message_id.\(id)"
        let latestID = try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: [identityKey])
        // A list DTO has no last-message ID. Equal timestamps therefore cannot qualify a
        // different cached row, and older windows must never rewrite a newer server preview.
        if let latestAt {
            guard message.created_at > latestAt || (message.created_at == latestAt && latestID == message.id) else { return }
        }
        let stickerJSON = try message.sticker.map { String(decoding: try encode($0), as: UTF8.self) }
        try db.execute(sql: """
            UPDATE conversations SET last_message_preview=?, last_message_sender_name=?,
                last_message_sticker_json=?,
                last_message_card_json=CASE WHEN ? THEN '{}' ELSE NULL END, last_message_notice_json=?,
                last_message_at=?, sort_at=MAX(sort_at, ?), refreshed_at=? WHERE id=?
            """, arguments: [preview(of: message), message.sender.display_name ?? message.sender.id,
                             stickerJSON,
                             message.interactive != nil && preview(of: message) == nil,
                             try message.system_notice.map { String(decoding: try encode($0), as: UTF8.self) },
                             message.created_at, message.created_at, iso(Date()), id])
        try db.execute(sql: "INSERT OR REPLACE INTO cache_meta(key,value) VALUES(?,?)", arguments: [identityKey, message.id])
    }

    private static func preview(of message: ChatMessage) -> String? {
        if let sticker = message.sticker {
            return DefaultEmojiCatalog.shared.formatStickerPreview(sticker)
        }
        let text = message.content.trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { return text }
        if let first = message.attachments.first {
            return first.file_name ?? first.content_type ?? "attachment"
        }
        if !(message.task_cards ?? []).isEmpty { return L("[任务卡片]", "[Task card]") }
        return nil
    }

    private static func trim(_ id: String, protecting incoming: Set<String>, db: Database) throws {
        var total = try Int.fetchOne(db, sql: "SELECT COUNT(*) FROM messages WHERE conversation_id=?", arguments: [id]) ?? 0
        guard total > retentionLimit else { return }
        var removed: [String] = []
        let candidates = try String.fetchAll(db, sql: "SELECT id FROM messages WHERE conversation_id=? ORDER BY sort_key ASC", arguments: [id])
        // An older page that was just fetched must survive the trim it triggers; otherwise
        // scrolling back online would delete the rows it just received.
        let deletable = candidates.filter { !incoming.contains($0) }.prefix(total - retentionLimit)
        removed.append(contentsOf: deletable)
        if !removed.isEmpty {
            try deleteMessages(removed, conversationID: id, db: db)
            total -= removed.count
        }
        if total > retentionHardLimit {
            let overflow = total - retentionHardLimit
            let oldest = try String.fetchAll(db, sql: "SELECT id FROM messages WHERE conversation_id=? ORDER BY sort_key ASC LIMIT ?",
                                             arguments: [id, overflow])
            try deleteMessages(oldest, conversationID: id, db: db)
            removed.append(contentsOf: oldest)
        }
        guard !removed.isEmpty else { return }
        // A boundary whose anchor row is gone would be re-anchored above the whole window by
        // TimelineMerge, so it is deleted in the same transaction.
        try db.execute(sql: "DELETE FROM conversation_boundaries WHERE conversation_id=? AND before_message_id IN (\(placeholders(removed.count)))",
                       arguments: StatementArguments([id] + removed))
        try db.execute(sql: "UPDATE conversations SET trimmed_at=? WHERE id=? AND trimmed_at IS NULL",
                       arguments: [iso(Date()), id])
    }

    private static func deleteMessages(_ ids: [String], conversationID: String, db: Database) throws {
        guard !ids.isEmpty else { return }
        try db.execute(sql: "DELETE FROM messages WHERE conversation_id=? AND id IN (\(placeholders(ids.count)))",
                       arguments: StatementArguments([conversationID] + ids))
    }

    private static func timelinePage(_ db: Database, id: String, limit: Int) throws -> ChatTimelinePage {
        let rows = try Row.fetchAll(db, sql: "SELECT payload_json, task_cards_json FROM messages WHERE conversation_id=? ORDER BY sort_key DESC LIMIT ?",
                                    arguments: [id, limit])
        let messages = rows.reversed().compactMap { row -> ChatMessage? in
            guard var message = try? decode(ChatMessage.self, from: row["payload_json"] as String) else { return nil }
            if message.task_cards == nil, let rawCards: String = row["task_cards_json"],
               let cards = try? decode([TaskCardRef].self, from: rawCards), !cards.isEmpty {
                message.task_cards = cards
            }
            return message
        }
        let ids = messages.map(\.id)
        var boundaries: [String: [TimelineItem]] = [:]
        if !ids.isEmpty {
            for row in try Row.fetchAll(db, sql: """
                SELECT * FROM conversation_boundaries WHERE conversation_id=? AND before_message_id IN (\(placeholders(ids.count))) ORDER BY id
                """, arguments: StatementArguments([id] + ids)) {
                let item = TimelineItem(type: row["type"], message: nil, boundaryID: row["id"],
                                        conversation_id: row["conversation_id"], agent_id: row["agent_id"],
                                        before_message_id: row["before_message_id"], applied_at: row["applied_at"])
                boundaries[item.before_message_id ?? "", default: []].append(item)
            }
        }
        var items: [TimelineItem] = []
        for message in messages {
            items.append(contentsOf: boundaries[message.id] ?? [])
            items.append(TimelineItem(type: "message", message: message))
        }
        let trimmedAt = try String.fetchOne(db, sql: "SELECT trimmed_at FROM conversations WHERE id=?", arguments: [id])
        let incomplete = try String.fetchOne(db, sql: "SELECT value FROM cache_meta WHERE key=?", arguments: ["timeline.earlier_incomplete.\(id)"]) == "1"
        let needsNetwork = trimmedAt != nil || incomplete
        return ChatTimelinePage(items: items,
                                nextBefore: needsNetwork ? messages.first?.id : nil,
                                isAtLocalStart: !needsNetwork,
                                olderNeedsNetwork: needsNetwork, executionCleanupRevision: try executionCleanupRevision(id, db: db))
    }

    private static func loadConversations(_ db: Database, only id: String? = nil) throws -> [Conversation] {
        let rows: [Row]
        if let id {
            rows = try Row.fetchAll(db, sql: "SELECT * FROM conversations WHERE id=?", arguments: [id])
        } else {
            rows = try Row.fetchAll(db, sql: "SELECT * FROM conversations ORDER BY is_pinned DESC, sort_at DESC")
        }
        guard !rows.isEmpty else { return [] }
        var members: [String: [(Int, ActorRef)]] = [:]
        for row in try Row.fetchAll(db, sql: """
            SELECT m.conversation_id, m.position, a.id, a.type, a.display_name, a.user_id, a.is_stale, a.is_deleted, a.role, a.avatar_variant, a.avatar_version
            FROM conversation_members m JOIN actors a ON a.id = m.actor_id
            """) {
            let actor = ActorRef(type: row["type"], id: row["id"], display_name: row["display_name"],
                                 user_id: row["user_id"], is_stale: (row["is_stale"] as Int?).map { $0 == 1 },
                                 is_deleted: (row["is_deleted"] as Int?).map { $0 == 1 }, role: row["role"],
                                 avatar_variant: row["avatar_variant"], avatar_version: row["avatar_version"])
            members[row["conversation_id"], default: []].append((row["position"], actor))
        }
        return try rows.map { row in
            let chatID: String = row["id"]
            let participants = (members[chatID] ?? []).sorted { $0.0 < $1.0 }.map(\.1)
            let participantIDs = (try? decode([String].self, from: row["participant_ids_json"] as String? ?? "[]")) ?? []
            func flag(_ key: String) -> Bool? { (row[key] as Int?).map { $0 == 1 } }
            return Conversation(id: chatID, title: row["title"], participants: participants,
                                participant_ids: participantIDs, type: row["type"], direct_kind: row["direct_kind"],
                                owner_id: row["owner_id"], creator_id: row["creator_id"],
                                is_pinned: (row["is_pinned"] as Int? ?? 0) == 1, is_muted: (row["is_muted"] as Int? ?? 0) == 1,
                                unread_count: row["unread_count"] ?? 0,
                                main_unread_count: row["main_unread_count"],
                                unread_thread_count: row["unread_thread_count"],
                                last_message_preview: row["last_message_preview"],
                                last_message_sender_name: row["last_message_sender_name"],
                                last_message_sticker: (row["last_message_sticker_json"] as String?).flatMap { try? decode(MessageSticker.self, from: $0) },
                                last_message_card: (row["last_message_card_json"] as String?).flatMap { try? decode(ChatCardPreview.self, from: $0) },
                                 last_message_system_notice: (row["last_message_notice_json"] as String?).flatMap { try? decode(ChatPreviewNotice.self, from: $0) },
                                 last_message_at: row["last_message_at"], created_at: row["created_at"],
                                run_state: row["run_state"], source_agent_id: row["source_agent_id"],
                                source_node_id: row["source_node_id"], external_source: row["external_source"],
                                external_chat_id: row["external_chat_id"], visibility: row["visibility"],
                                dissolved_at: row["dissolved_at"], is_member: flag("is_member"),
                                can_write: flag("can_write"), write_blocked_reason: row["write_blocked_reason"], is_observer: flag("is_observer"),
                                can_change_visibility: flag("can_change_visibility"),
                                 execution_cleanup_revision: try executionCleanupRevision(chatID, db: db))
        }
    }

    // MARK: - Helpers

    private static func placeholders(_ count: Int) -> String {
        Array(repeating: "?", count: count).joined(separator: ",")
    }

    /// Mirrors `TimelineMerge`'s `(created_at, id)` ordering so the local first paint and the
    /// network merge cannot disagree about order.
    private static func sortKey(createdAt: String, id: String) -> String {
        createdAt + "\u{1}" + id
    }

    private static func iso(_ date: Date) -> String {
        ISO8601DateFormatter().string(from: date)
    }

    private static func encode<T: Encodable>(_ value: T) throws -> Data {
        try JSONEncoder().encode(value)
    }

    private static func decode<T: Decodable>(_ type: T.Type, from value: String) throws -> T {
        guard let data = value.data(using: .utf8) else { throw ChatRepositoryError.databaseUnavailable("undecodable column") }
        return try JSONDecoder().decode(T.self, from: data)
    }
}

extension ChatRepositoryError: LocalizedError {
    var errorDescription: String? {
        switch self {
        case .staleWrite: return L("这次结果已过期，已被较新的同步结果取代。", "This result is stale and was superseded by a newer sync.")
        case .revokedConversation: return L("你已无法访问此聊天。", "You no longer have access to this conversation.")
        case .databaseUnavailable(let reason): return reason
        }
    }
}
