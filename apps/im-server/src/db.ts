import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { interactiveTextProjection } from "./interactive-source.js";
import { ensureMessageFtsIndex, syncMessageFts } from "./lexical-search.js";
import { initializeWorkLifetimeUsage } from "./work-lifetime-usage.js";
import { parseRegistrationMode } from "./auth-config.js";
import type { RegistrationMode } from '@nano/product-contracts/im-identity-http';
/** Open and migrate the center's business database without replacing its data.
 *
 * Args:
 *   path: SQLite file path, or `:memory:` for an isolated in-memory database.
 *   options: Hosting mode used to preserve the legacy registration policy.
 *
 * Returns:
 *   An open database whose versioned migrations have committed successfully.
 */
export function openDatabase(path: string, options: { soloMode?: boolean; registrationMode?: RegistrationMode } = {}): DatabaseSync {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;");
  const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {name:string}[]).map(r=>r.name));
  if (tables.has("task_graphs")) {
    const required: Record<string,string[]> = {task_graphs:["conversation_id"],conversations:["visibility","dissolved_at"],task_graph_mutation_receipts:["conversation_id"]};
    for (const [table,names] of Object.entries(required)) {
      const columns = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as {name:string}[]).map(r=>r.name));
      if (names.some(name=>!columns.has(name))) {db.close();throw Error("Task collaboration migration required; run migrate-task-collaboration dry-run/apply/verify before starting IM");}
    }
    if (db.prepare("SELECT 1 FROM task_graphs WHERE json_extract(document_json,'$.schema_version') != 2 OR conversation_id='' LIMIT 1").get()) {db.close();throw Error("Task collaboration v2 data migration required");}
  }
  if (tables.has('pa_delegated_messages') && !db.prepare('PRAGMA table_info(pa_delegated_messages)').all().some(column => column.name === 'representation_operation_id')) {
    db.close(); throw Error('PA representation migration required; run migrate-pa-representation dry-run/apply/verify before starting IM');
  }
  function addColumn(table: string, column: string, definition: string) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some(row => row.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }
  if (tables.has("pa_source_events")) {
    addColumn("pa_source_events", "dedupe_key", "TEXT");
  }
  if (tables.has("agent_work_events")) {
    addColumn("agent_work_events", "canonical_seq", "INTEGER");
    addColumn("agent_work_events", "identity_sha256", "TEXT");
  }
  db.exec("DROP TRIGGER IF EXISTS personal_observation_event; DROP TRIGGER IF EXISTS personal_membership_revoked; DROP VIEW IF EXISTS owner_direct_agent_messages");
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));

  addColumn("pa_operations", "result_json", "TEXT");
  // Only newly accepted requests start at NULL. A legacy receipt must never recreate a lost chat.
  addColumn("pa_agent_creations", "direct_chat_id", "TEXT DEFAULT ''");
  addColumn("pa_source_events", "dedupe_key", "TEXT");
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS pa_source_events_dedupe ON pa_source_events(binding_id, dedupe_key) WHERE dedupe_key IS NOT NULL');
  addColumn("messages", "caller_payload_json", "TEXT");
  addColumn("messages", "lifecycle_revision", "INTEGER");
  addColumn("messages", "reply_to_json", "TEXT");
  addColumn("messages", "attachment_annotation_json", "TEXT");
  addColumn("messages", "sticker_json", "TEXT");
  addColumn("messages", "task_cards_json", "TEXT");
  addColumn("messages", "thread_root_id", "TEXT REFERENCES messages(id)");
  addColumn("thread_follows", "followed_at", "TEXT");
  addColumn("thread_follows", "reactivated_by_message_id", "TEXT");
  db.exec('CREATE INDEX IF NOT EXISTS messages_thread_root ON messages(thread_root_id, created_at, id)');
  db.exec('CREATE INDEX IF NOT EXISTS messages_thread_page ON messages(conversation_id,thread_root_id) WHERE thread_root_id IS NOT NULL');
  // Add columns before creating indexes that reference them so legacy DBs upgrade cleanly.
  addColumn("agent_failure_notices", "thread_root_id", "TEXT NOT NULL DEFAULT ''");
  addColumn("agent_failure_notices", "turn_id", "TEXT");
  addColumn("agent_failure_notices", "health_epoch", "INTEGER");
  db.exec(
    "CREATE UNIQUE INDEX IF NOT EXISTS agent_failure_notices_turn ON agent_failure_notices(conversation_id, thread_root_id, failed_agent_id, health_epoch, turn_id) WHERE turn_id IS NOT NULL AND health_epoch IS NOT NULL",
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS agent_failure_notices_epoch ON agent_failure_notices(conversation_id, failed_agent_id, health_epoch) WHERE health_epoch IS NOT NULL",
  );
  db.exec(
    "CREATE INDEX IF NOT EXISTS agent_failure_bounces_notice ON agent_failure_bounces(notice_message_id, notify_agent_id)",
  );
  // CREATE TABLE does not upgrade deployed databases. Keep the old company rows
  // intact; new private inserts must choose their scope explicitly.
  db.exec("BEGIN IMMEDIATE");
  try {
    db.exec("CREATE TABLE IF NOT EXISTS schema_migrations(version TEXT PRIMARY KEY)");
    function migrate(version: string, apply: () => void) {
      if (db.prepare("SELECT 1 FROM schema_migrations WHERE version=?").get(version)) return;
      apply();
      db.prepare("INSERT INTO schema_migrations VALUES(?)").run(version);
    }

    migrate("stable-browser-sessions-v1", () => {
      addColumn("auth_sessions", "browser_session", "INTEGER NOT NULL DEFAULT 0");
    });
    migrate("agent-deletion-two-stage-v1", () => {
      addColumn("agent_deletions", "purged", "INTEGER NOT NULL DEFAULT 0");
      addColumn("agent_deletions", "failure_stage", "TEXT");
      addColumn("agent_deletions", "auto_stopped", "INTEGER NOT NULL DEFAULT 0");
      // Conservatively mark historical deleting/deleted/failed rows as purged so legacy partial cleanups are never restored.
      db.exec(
        "UPDATE agent_deletions SET purged=1, failure_stage=CASE WHEN state='failed' THEN COALESCE(failure_stage,'cleanup') ELSE failure_stage END WHERE state IN ('deleting','deleted','failed')",
      );
    });
    migrate("interactive-replies-v1", () => {
      addColumn("interaction_drafts", "updated_at", "TEXT");
      addColumn("messages", "interaction_reply_json", "TEXT");
    });
    migrate("interactive-native-v2", () => {
      addColumn("message_interactive", "publication_json", "TEXT");
      db.exec(`CREATE TABLE interaction_submissions_v2 (
        source_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, semantic_json TEXT NOT NULL);
        INSERT INTO interaction_submissions_v2 SELECT * FROM interaction_submissions;
        DROP TABLE interaction_submissions;
        ALTER TABLE interaction_submissions_v2 RENAME TO interaction_submissions;
        CREATE INDEX interaction_submissions_source_user ON interaction_submissions(source_message_id,user_id);`);
    });
    migrate("interactive-card-text-v1", () => {
      addColumn("message_interactive", "search_text", "TEXT NOT NULL DEFAULT ''");
      addColumn("message_interactive", "preview_title", "TEXT");
      const save = db.prepare('UPDATE message_interactive SET search_text=?,preview_title=? WHERE message_id=?');
      const cards = db.prepare('SELECT message_id,source FROM message_interactive').all() as {message_id:string;source:string}[];
      for (const card of cards) {
        let text: ReturnType<typeof interactiveTextProjection>;
        try { text = interactiveTextProjection(card.source); }
        catch { continue; } // Historical programs unsupported by the current parser stay readable as stored.
        save.run(text.searchText, text.previewTitle, card.message_id);
        syncMessageFts(db, card.message_id);
      }
    });
    migrate("user-timezone-v1", () => {
      addColumn("users", "timezone", "TEXT");
      addColumn("messages", "timezone", "TEXT");
    });
    migrate("personal-spaces-v1", () => {
      addColumn("users", "personal_space_enabled", "INTEGER NOT NULL DEFAULT 0");
      for (const table of ["conversations", "agent_profiles", "task_graphs", "task_graph_mutation_receipts"]) {
        addColumn(table, "space_id", "TEXT NOT NULL DEFAULT 'company:default'");
      }
    });
    migrate("agent-avatar-v1", () => {
      addColumn("agent_profiles", "avatar_variant", "INTEGER CHECK (avatar_variant BETWEEN 0 AND 23)");
    });
    migrate("agent-approval-mode-v1", () => {
      addColumn("agent_profiles", "approval_mode", "TEXT CHECK (approval_mode IS NULL OR approval_mode IN ('cc', 'codex'))");
    });
    migrate("task-context-unfinished-relays-v1", () => {
      // Accepted transport is not consumption. Bootstrap only unfinished business
      // relays, by their authoritative original IDs, before admitting any steps.
      // A previously withdrawn source must never be resurrected by a later seq.
      db.exec(`WITH unfinished AS (
          SELECT r.*,r.rowid AS relay_order,CASE WHEN json_valid(r.payload_json) THEN r.payload_json ELSE '{}' END AS payload
          FROM relay_tasks r WHERE r.status IN ('queued','sent','accepted')
        )
        INSERT OR IGNORE INTO task_context_index(agent_id,message_id,conversation_id,projection_kind)
        SELECT a.agent_id,m.id,m.conversation_id,'full'
        FROM unfinished r JOIN messages m ON m.id=r.message_id AND m.conversation_id=r.conversation_id
        JOIN agent_profiles a ON a.agent_id=json_extract(r.payload,'$.agent_id')
        WHERE json_type(r.payload,'$.agent_id')='text' AND m.sender_type='system'
          AND json_extract(CASE WHEN json_valid(m.system_notice_json) THEN m.system_notice_json END,'$.kind')='task_graph'
          AND NOT EXISTS (SELECT 1 FROM task_context_revocations v WHERE v.message_id=m.id)
          AND NOT EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(m.system_notice_json) THEN m.system_notice_json END,'$.change_kinds') k WHERE k.value='access_revoked')
          AND NOT EXISTS (SELECT 1 FROM task_context_index i WHERE i.agent_id=a.agent_id AND i.conversation_id=m.conversation_id AND i.projection_kind='revoked')
        ORDER BY m.rowid,r.relay_order`);
    });
    migrate("work-lifetime-usage-v1", () => {
      initializeWorkLifetimeUsage(db);
    });
    migrate("owner-direct-wechat-view-v1", () => {
      db.exec(`DROP VIEW IF EXISTS owner_direct_agent_messages;
        CREATE VIEW owner_direct_agent_messages AS
          SELECT m.id AS message_id, a.agent_id
          FROM messages m
          JOIN conversations c ON c.id=m.conversation_id AND c.type='direct'
          JOIN agent_profiles a ON ((m.sender_source_id IS NOT NULL AND a.agent_id=c.config_agent_id)
            OR (m.sender_source_id IS NULL AND EXISTS (SELECT 1 FROM conversation_participants cp JOIN users agent ON agent.id=cp.user_id
              WHERE cp.conversation_id=c.id AND agent.username='agent:'||a.agent_id)))
          WHERE m.sender_type='user'
          AND NOT EXISTS (SELECT 1 FROM pa_delegated_messages d WHERE d.message_id=m.id AND d.representation_operation_id IS NOT NULL)
          AND ((m.sender_source_id IS NULL AND m.sender_user_id=COALESCE(
                (SELECT b.owner_user_id FROM personal_agent_bindings b WHERE b.agent_id=a.agent_id),
                (SELECT u.id FROM users u WHERE u.owner_id=a.owner_id AND u.username NOT LIKE 'agent:%' AND u.username NOT LIKE 'shadow:%' AND u.username!='system' LIMIT 1)))
            OR (c.config_agent_id=a.agent_id AND c.external_source='feishu' AND EXISTS (
              SELECT 1 FROM agent_channels ch WHERE ch.agent_id=a.agent_id AND ch.provider='feishu' AND ch.enabled=1
              AND ch.owner_id=a.owner_id AND ch.node_id=a.node_id AND m.sender_source_id=json_extract(ch.provider_runtime_json,'$.owner_open_id')
              AND c.external_chat_id='feishu:'||json_extract(ch.config_json,'$.app_id')||':dm:'||m.sender_source_id))
            OR (c.config_agent_id=a.agent_id AND c.external_source='wechat' AND EXISTS (
              SELECT 1 FROM agent_channels ch WHERE ch.agent_id=a.agent_id AND ch.provider='wechat' AND ch.enabled=1
              AND ch.owner_id=a.owner_id AND ch.node_id=a.node_id AND m.sender_source_id=json_extract(ch.config_json,'$.owner_user_id')
              AND c.external_chat_id='wechat:'||json_extract(ch.config_json,'$.bot_id')||':dm:'||m.sender_source_id)));`);
    });
    migrate("pa-binding-collaboration-scope-v1", () => {
      db.exec(`INSERT OR IGNORE INTO pa_binding_scopes(binding_id, collaboration_scope)
        SELECT b.binding_id, COALESCE(a.collaboration_scope, 'team')
        FROM personal_agent_bindings b
        LEFT JOIN agent_profiles a ON a.agent_id = b.agent_id
        WHERE COALESCE(a.collaboration_scope, 'team') IN ('team', 'owner_only')`);
    });
    migrate("user-signature-v1", () => addColumn("users", "signature", "TEXT"));
    migrate("user-avatar-v1", () => {
      for (const column of ["avatar_storage_name", "avatar_version", "avatar_content_type"]) {
        addColumn("users", column, "TEXT");
      }
    });
    migrate("auth-phase1-v1", () => {
      addColumn("users", "email", "TEXT");
      addColumn("users", "email_verified_at", "TEXT");
      // Index depends on the new email column, so it must run after ALTER TABLE on existing DBs.
      db.exec("CREATE UNIQUE INDEX IF NOT EXISTS users_email_unique ON users(lower(email)) WHERE email IS NOT NULL");
    });
    migrate("direct-thread-unread-v1", () => {
      // Backfill per-thread follow and unread delivery state for existing internal direct chats,
      // excluding external mirror chats and system/thread_unfollowed notice rows.
      db.exec(`
        INSERT OR IGNORE INTO thread_follows(conversation_id, root_message_id, user_id, following, unread_count, followed_at)
        SELECT DISTINCT m.conversation_id, m.thread_root_id, p.user_id, 1, 0, min(m.created_at)
        FROM messages m
        JOIN conversations c ON c.id = m.conversation_id AND c.type = 'direct' AND c.external_source IS NULL
        JOIN conversation_participants p ON p.conversation_id = m.conversation_id
        WHERE m.thread_root_id IS NOT NULL
          AND m.sender_type != 'system'
          AND coalesce(json_extract(m.system_notice_json, '$.kind'), '') != 'thread_unfollowed'
        GROUP BY m.conversation_id, m.thread_root_id, p.user_id;

        INSERT OR IGNORE INTO thread_deliveries(message_id, user_id, unread)
        SELECT m.id, p.user_id, 1
        FROM messages m
        JOIN conversations c ON c.id = m.conversation_id AND c.type = 'direct' AND c.external_source IS NULL
        JOIN conversation_participants p ON p.conversation_id = m.conversation_id
        WHERE m.thread_root_id IS NOT NULL
          AND m.sender_type != 'system'
          AND coalesce(json_extract(m.system_notice_json, '$.kind'), '') != 'thread_unfollowed'
          AND m.sender_user_id != p.user_id
          AND m.rowid > coalesce(
            (SELECT rm.rowid FROM messages rm WHERE rm.id = p.last_read_message_id AND rm.conversation_id = p.conversation_id),
            0
          );

        UPDATE thread_follows
        SET unread_count = (
          SELECT count(*)
          FROM thread_deliveries td
          JOIN messages tm ON tm.id = td.message_id
          WHERE td.user_id = thread_follows.user_id
            AND td.unread = 1
            AND tm.conversation_id = thread_follows.conversation_id
            AND tm.thread_root_id = thread_follows.root_message_id
        )
        WHERE conversation_id IN (SELECT id FROM conversations WHERE type = 'direct' AND external_source IS NULL);

        UPDATE conversation_participants
        SET unread_count = (
          SELECT count(*)
          FROM messages m
          WHERE m.conversation_id = conversation_participants.conversation_id
            AND m.thread_root_id IS NULL
            AND m.sender_user_id != conversation_participants.user_id
            AND m.rowid > coalesce(
              (SELECT rm.rowid FROM messages rm WHERE rm.id = conversation_participants.last_read_message_id AND rm.conversation_id = conversation_participants.conversation_id),
              0
            )
        ) + coalesce(
          (SELECT sum(f.unread_count) FROM thread_follows f WHERE f.conversation_id = conversation_participants.conversation_id AND f.user_id = conversation_participants.user_id),
          0
        )
        WHERE conversation_id IN (
          SELECT DISTINCT m.conversation_id
          FROM messages m
          JOIN conversations c ON c.id = m.conversation_id AND c.type = 'direct' AND c.external_source IS NULL
          WHERE m.thread_root_id IS NOT NULL
        );
      `);
    });
    migrate("agent-worker-policy-v1", () => {
      addColumn("agent_profiles", "worker_policy_json", "TEXT");
    });
    migrate("agent-main-runtime-v1", () => {
      addColumn("agent_profiles", "main_runtime", "TEXT NOT NULL DEFAULT 'dsh'");
    });
    migrate("messaging-pipeline-views-triggers-v1", () => {
      db.exec(`
        DROP VIEW IF EXISTS owner_direct_agent_messages;
        DROP TRIGGER IF EXISTS personal_observation_event;
        DROP TRIGGER IF EXISTS personal_membership_revoked;
      `);
      // Re-apply authoritative view and trigger definitions from schema.sql after older migrations.
      db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
    });
    migrate("solo-multidevice-v1", () => {
      addColumn("auth_sessions", "device_label", "TEXT");
      addColumn("auth_sessions", "paired_via_code_id", "TEXT");
      addColumn("auth_sessions", "created_at", "INTEGER");
      addColumn("auth_sessions", "last_seen_at", "INTEGER");
      addColumn("nodes", "created_at", "TEXT");
      addColumn("nodes", "revoked_at", "INTEGER");
    });
    migrate("single-team-v1", () => {
      db.exec(`CREATE TABLE team_settings (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        name TEXT,
        public_application_enabled INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      )`);
      // Use the pre-migration human-account definition, including passwordless
      // OAuth accounts, without granting ownership to runtime/shadow identities.
      const firstHuman = db.prepare(`SELECT u.id FROM users u
        WHERE u.username NOT LIKE 'agent:%' AND u.username NOT LIKE 'shadow:%' AND u.username!='system'
        AND ((u.password_hash IS NOT NULL AND u.password_hash!='')
          OR EXISTS (SELECT 1 FROM user_oauth_accounts oa WHERE oa.user_id=u.id))
        ORDER BY u.created_at,u.rowid LIMIT 1`).get() as { id: string } | undefined;
      const initialized = db.prepare('SELECT admin_id FROM company_initialization WHERE singleton=1').get() as { admin_id: string } | undefined;
      const ownerId = initialized?.admin_id ?? firstHuman?.id;
      if (ownerId) {
        if (!initialized) {
          db.prepare('INSERT INTO company_initialization(singleton,admin_id,active_ids) VALUES(1,?,?)')
            .run(ownerId, JSON.stringify([ownerId]));
        }
        db.prepare("UPDATE users SET membership_status='active',is_company_admin=1 WHERE id=?").run(ownerId);
      }
      db.exec("UPDATE users SET membership_status='pending' WHERE membership_status='none'");

      // Clear the keys before reassigning them: two old spaces may contain the
      // same pair, and the UNIQUE index must hold throughout the transaction.
      const directs = db.prepare(`SELECT id,direct_key FROM conversations WHERE direct_key IS NOT NULL
        ORDER BY last_message_at DESC,created_at DESC,rowid DESC`).all() as { id: string; direct_key: string }[];
      db.exec('UPDATE conversations SET direct_key=NULL WHERE direct_key IS NOT NULL');
      const assigned = new Set<string>();
      const saveKey = db.prepare('UPDATE conversations SET direct_key=? WHERE id=?');
      for (const direct of directs) {
        const pairKey = direct.direct_key.replace(/^(?:personal:[^|]+|company:default)\|/, '');
        const key = `company:default|${pairKey}`;
        if (!assigned.has(key)) {
          saveKey.run(key, direct.id);
          assigned.add(key);
        }
      }
      for (const table of ['conversations', 'agent_profiles', 'task_graphs', 'task_graph_mutation_receipts']) {
        db.exec(`UPDATE ${table} SET space_id='company:default' WHERE space_id LIKE 'personal:%'`);
      }
      const soloMode = options.soloMode ?? (process.env.IM_SOLO_MODE === '1');
      const wasOpen = Boolean(firstHuman) && !soloMode && (options.registrationMode ?? parseRegistrationMode(process.env.IM_REGISTRATION_MODE)) === 'open';
      db.prepare('INSERT INTO team_settings(singleton,name,public_application_enabled,updated_at) VALUES(1,NULL,?,?)')
        .run(wasOpen ? 1 : 0, new Date().toISOString());
    });
    // Backfill execution_mode under its own immutable migration version for DBs
    // that had already recorded agent-worker-policy-v1 before execution_mode existed.
    migrate("agent-execution-mode-v1", () => {
      addColumn("agent_profiles", "execution_mode", "TEXT NOT NULL DEFAULT 'super'");
    });
    // Support team welcome copy and capped no-approval open join on centralized servers.
    migrate("team-open-join-v1", () => {
      addColumn("team_settings", "welcome_note", "TEXT");
      addColumn("team_settings", "open_join_enabled", "INTEGER NOT NULL DEFAULT 0");
      addColumn("team_settings", "open_join_max_members", "INTEGER");
    });
    // Event extensions reliability: honest health phases, cross-restart observed_seq, fault-repair proposals, and muted fallback service cards.
    migrate("event-extensions-reliability-v1", () => {
      addColumn("agent_event_source_status", "observed_seq", "INTEGER NOT NULL DEFAULT 0");
      addColumn("agent_event_source_status", "health_phase", "TEXT");
      addColumn("agent_event_source_status", "last_success_at", "TEXT");
      addColumn("agent_event_source_status", "covered_through", "TEXT");
      addColumn("agent_event_source_status", "coverage_gap_json", "TEXT");
      addColumn("agent_event_source_status", "incident_id", "TEXT");
      addColumn("agent_event_source_status", "next_probe_at", "TEXT");
      addColumn("agent_event_source_status", "agent_notified_at", "TEXT");
      // Rebuild event_source_proposals if source_message_id still carries NOT NULL from pre-feat-1248 DBs.
      const proposalCols = db.prepare("PRAGMA table_info(event_source_proposals)").all() as { name: string; notnull: number }[];
      const srcMsgCol = proposalCols.find((c) => c.name === "source_message_id");
      if (srcMsgCol && srcMsgCol.notnull === 1) {
        db.exec(`
          CREATE TABLE event_source_proposals_v2 (
            proposal_id TEXT PRIMARY KEY,
            owner_id TEXT NOT NULL,
            agent_id TEXT NOT NULL,
            node_id TEXT NOT NULL,
            node_epoch INTEGER NOT NULL,
            request_key TEXT NOT NULL,
            source_message_id TEXT,
            conversation_id TEXT NOT NULL,
            message_id TEXT NOT NULL,
            action TEXT NOT NULL,
            target_source_id TEXT,
            source_type TEXT NOT NULL,
            display_name TEXT NOT NULL,
            draft_json TEXT NOT NULL,
            summary_items_json TEXT NOT NULL,
            status TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            resolved_at TEXT,
            created_source_id TEXT,
            origin TEXT NOT NULL DEFAULT 'owner_request',
            fault_incident_id TEXT,
            diagnosis_summary TEXT,
            change_summary TEXT,
            diff_preview TEXT,
            artifact_digest TEXT,
            created_at TEXT NOT NULL,
            UNIQUE(agent_id, request_key)
          );
          INSERT INTO event_source_proposals_v2 (
            proposal_id, owner_id, agent_id, node_id, node_epoch, request_key, source_message_id,
            conversation_id, message_id, action, target_source_id, source_type, display_name,
            draft_json, summary_items_json, status, expires_at, resolved_at, created_source_id, created_at
          )
          SELECT
            proposal_id, owner_id, agent_id, node_id, node_epoch, request_key, source_message_id,
            conversation_id, message_id, action, target_source_id, source_type, display_name,
            draft_json, summary_items_json, status, expires_at, resolved_at, created_source_id, created_at
          FROM event_source_proposals;
          DROP TABLE event_source_proposals;
          ALTER TABLE event_source_proposals_v2 RENAME TO event_source_proposals;
          CREATE INDEX IF NOT EXISTS event_source_proposals_message ON event_source_proposals(message_id);
          CREATE INDEX IF NOT EXISTS event_source_proposals_pending ON event_source_proposals(status, expires_at);
          CREATE INDEX IF NOT EXISTS event_source_proposals_fault_incident ON event_source_proposals(agent_id, target_source_id, fault_incident_id);
        `);
      } else {
        addColumn("event_source_proposals", "origin", "TEXT NOT NULL DEFAULT 'owner_request'");
        addColumn("event_source_proposals", "fault_incident_id", "TEXT");
        addColumn("event_source_proposals", "diagnosis_summary", "TEXT");
        addColumn("event_source_proposals", "change_summary", "TEXT");
        addColumn("event_source_proposals", "diff_preview", "TEXT");
        addColumn("event_source_proposals", "artifact_digest", "TEXT");
        db.exec("CREATE INDEX IF NOT EXISTS event_source_proposals_fault_incident ON event_source_proposals(agent_id, target_source_id, fault_incident_id);");
      }
      db.exec(`
        CREATE TABLE IF NOT EXISTS event_source_service_cards (
          card_id TEXT PRIMARY KEY,
          owner_id TEXT NOT NULL,
          agent_id TEXT NOT NULL,
          node_id TEXT NOT NULL,
          source_id TEXT NOT NULL,
          card_key TEXT NOT NULL,
          incident_id TEXT NOT NULL,
          conversation_id TEXT NOT NULL,
          message_id TEXT NOT NULL,
          display_name TEXT NOT NULL,
          source_type TEXT NOT NULL,
          health_phase TEXT NOT NULL,
          reason_code TEXT NOT NULL,
          last_success_at TEXT,
          gap_from TEXT,
          gap_to TEXT,
          settings_path TEXT NOT NULL,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          UNIQUE(agent_id, card_key)
        );
        CREATE INDEX IF NOT EXISTS event_source_service_cards_message ON event_source_service_cards(message_id);
      `);
    });
    // Allow Desktop external-browser OAuth relay tickets (`client_type = 'desktop'` and `desktop_nonce`).
    migrate("desktop-oauth-client-v1", () => {
      const statesSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='auth_oauth_states'").get() as { sql?: string } | undefined)?.sql ?? "";
      const exchangesSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='auth_oauth_exchanges'").get() as { sql?: string } | undefined)?.sql ?? "";
      const stateCols = new Set((db.prepare("PRAGMA table_info(auth_oauth_states)").all() as { name: string }[]).map((c) => c.name));
      const nowSec = Math.floor(Date.now() / 1000);
      if (!statesSql.includes("'desktop'") || !stateCols.has("desktop_nonce")) {
        db.exec(`CREATE TABLE auth_oauth_states_v2 (
          state_hash TEXT PRIMARY KEY,
          provider TEXT NOT NULL CHECK(provider IN ('google','github')),
          intent TEXT NOT NULL CHECK(intent IN ('login','link')),
          client_type TEXT NOT NULL CHECK(client_type IN ('web','ios','desktop')),
          code_verifier TEXT,
          user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
          return_to TEXT,
          invite_code TEXT,
          locale TEXT NOT NULL DEFAULT 'en',
          nonce_hash TEXT,
          desktop_nonce TEXT,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          created_at INTEGER NOT NULL
        )`);
        db.prepare(
          `INSERT INTO auth_oauth_states_v2(state_hash,provider,intent,client_type,code_verifier,user_id,return_to,invite_code,locale,nonce_hash,expires_at,consumed_at,created_at)
           SELECT state_hash,provider,intent,client_type,code_verifier,user_id,return_to,invite_code,locale,nonce_hash,expires_at,consumed_at,created_at
           FROM auth_oauth_states WHERE consumed_at IS NULL AND expires_at > ?`,
        ).run(nowSec);
        db.exec("DROP TABLE auth_oauth_states; ALTER TABLE auth_oauth_states_v2 RENAME TO auth_oauth_states;");
      }
      if (!exchangesSql.includes("'desktop'")) {
        db.exec(`CREATE TABLE auth_oauth_exchanges_v2 (
          code_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          client_type TEXT NOT NULL CHECK(client_type IN ('web','ios','desktop')),
          is_new_user INTEGER NOT NULL DEFAULT 0,
          return_to TEXT,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER,
          created_at INTEGER NOT NULL
        )`);
        db.prepare(
          `INSERT INTO auth_oauth_exchanges_v2(code_hash,user_id,client_type,is_new_user,return_to,expires_at,consumed_at,created_at)
           SELECT code_hash,user_id,client_type,is_new_user,return_to,expires_at,consumed_at,created_at
           FROM auth_oauth_exchanges WHERE consumed_at IS NULL AND expires_at > ?`,
        ).run(nowSec);
        db.exec("DROP TABLE auth_oauth_exchanges; ALTER TABLE auth_oauth_exchanges_v2 RENAME TO auth_oauth_exchanges;");
      }
    });
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  const agentProfilesSql = (db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='agent_profiles'").get() as { sql?: string } | undefined)?.sql ?? "";
  if (agentProfilesSql && !agentProfilesSql.includes("'project'")) {
    // SQLite ignores PRAGMA foreign_keys=OFF inside an open transaction; toggle it before BEGIN IMMEDIATE
    // so rebuilding agent_profiles does not cascade-delete agent_lifecycle or agent_settings_snapshots rows.
    db.exec("PRAGMA foreign_keys=OFF");
    try {
      db.exec("BEGIN IMMEDIATE");
      try {
        const targetCols = [
          "agent_id", "avatar_variant", "space_id", "owner_id", "node_id", "display_name", "description",
          "skills_json", "skills_selection_mode", "tool_allowlist_json", "collaboration_scope", "default_model",
          "model_fallbacks_json", "reasoning_effort", "approval_mode", "work_mode", "workspace_root",
          "workspace_is_default", "registration_seed", "pending_create_operation_id", "profile_version",
          "created_at", "updated_at", "is_stale", "staled_at", "features_json", "heartbeat_json", "worker_policy_json", "execution_mode", "main_runtime",
        ];
        const existingCols = new Set((db.prepare("PRAGMA table_info(agent_profiles)").all() as { name: string }[]).map((c) => c.name));
        const copyCols = targetCols.filter((c) => existingCols.has(c)).join(",");
        db.exec(`
          DROP VIEW IF EXISTS owner_direct_agent_messages;
          DROP TRIGGER IF EXISTS personal_observation_event;
          DROP TRIGGER IF EXISTS agent_lifecycle_created;
          CREATE TABLE agent_profiles_v2 (
            agent_id TEXT PRIMARY KEY,
            avatar_variant INTEGER CHECK (avatar_variant BETWEEN 0 AND 23),
            space_id TEXT NOT NULL DEFAULT 'company:default',
            owner_id TEXT NOT NULL,
            node_id TEXT,
            display_name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            skills_json TEXT NOT NULL DEFAULT '[]',
            skills_selection_mode TEXT DEFAULT 'explicit_denylist',
            tool_allowlist_json TEXT NOT NULL DEFAULT '[]',
            collaboration_scope TEXT NOT NULL DEFAULT 'team' CHECK(collaboration_scope IN ('team','project','owner_only')),
            default_model TEXT,
            model_fallbacks_json TEXT NOT NULL DEFAULT '[]',
            reasoning_effort TEXT,
            approval_mode TEXT CHECK (approval_mode IS NULL OR approval_mode IN ('cc', 'codex')),
            work_mode TEXT NOT NULL DEFAULT 'single_thread',
            workspace_root TEXT,
            workspace_is_default INTEGER,
            registration_seed INTEGER NOT NULL DEFAULT 0,
            pending_create_operation_id TEXT,
            profile_version INTEGER NOT NULL DEFAULT 1,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            is_stale INTEGER NOT NULL DEFAULT 0,
            staled_at TEXT,
            features_json TEXT NOT NULL DEFAULT '{}',
            heartbeat_json TEXT,
            worker_policy_json TEXT,
            execution_mode TEXT NOT NULL DEFAULT 'super',
            main_runtime TEXT NOT NULL DEFAULT 'dsh'
          );
          INSERT INTO agent_profiles_v2(${copyCols}) SELECT ${copyCols} FROM agent_profiles;
          DROP TABLE agent_profiles;
          ALTER TABLE agent_profiles_v2 RENAME TO agent_profiles;
        `);
        db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
        const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
        if (fkViolations.length) throw new Error(`agent_profiles foreign_key_check failed: ${JSON.stringify(fkViolations)}`);
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        db.close();
        throw error;
      }
    } finally {
      try { db.exec("PRAGMA foreign_keys=ON"); } catch { /* Closed on rollback. */ }
    }
  }
  db.prepare(
    `INSERT OR IGNORE INTO settings_policies VALUES ('default','codex_oauth:gpt-5.5',14,15,30,'basic',45)`,
  ).run();
  ensureMessageFtsIndex(db);
  return db;
}
