-- IM business schema; preserves existing center storage and identifiers.
CREATE TABLE IF NOT EXISTS task_context_index (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, agent_id TEXT NOT NULL, message_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL, projection_kind TEXT NOT NULL,
    UNIQUE(agent_id,message_id,projection_kind)
);
CREATE INDEX IF NOT EXISTS task_context_agent_seq ON task_context_index(agent_id,seq);
CREATE INDEX IF NOT EXISTS task_context_source_seq ON task_context_index(agent_id,conversation_id,projection_kind,seq);
-- New minimal withdrawal originals survive a Direct's hard-delete cascade. No Task body is retained here.
CREATE TABLE IF NOT EXISTS task_context_revocations (
    message_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, sender_user_id TEXT NOT NULL,
    actor_type TEXT NOT NULL, actor_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS task_graphs (
    graph_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    space_id TEXT NOT NULL DEFAULT 'company:default',
    root_title TEXT NOT NULL,
    revision INTEGER NOT NULL,
    document_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    default_entry_node_id TEXT,
    password_hash TEXT,
    locale TEXT NOT NULL DEFAULT 'en',
    timezone TEXT,
    created_at TEXT NOT NULL
, personal_space_enabled INTEGER NOT NULL DEFAULT 0, membership_status TEXT NOT NULL DEFAULT 'pending', is_company_admin INTEGER NOT NULL DEFAULT 0, auth_epoch INTEGER NOT NULL DEFAULT 0, avatar_storage_name TEXT, avatar_version TEXT, avatar_content_type TEXT, signature TEXT, email TEXT, email_verified_at TEXT);
CREATE TABLE IF NOT EXISTS settings_policies (
    singleton_key TEXT PRIMARY KEY,
    default_model TEXT NOT NULL,
    max_turn_per_run INTEGER NOT NULL,
    max_attachment_size_mb INTEGER NOT NULL,
    retention_days INTEGER NOT NULL,
    audit_level TEXT NOT NULL,
    rate_limit_per_min INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    title_is_custom INTEGER NOT NULL DEFAULT 0,
    visibility TEXT NOT NULL DEFAULT 'private' CHECK(visibility IN ('public','private')),
    dissolved_at TEXT,
    type TEXT NOT NULL DEFAULT 'group',
    owner_id TEXT NOT NULL DEFAULT '',
    space_id TEXT NOT NULL DEFAULT 'company:default',
    creator_id TEXT NOT NULL DEFAULT '',
    direct_key TEXT UNIQUE,
    last_message_preview TEXT,
    last_message_at TEXT,
    config_agent_id TEXT,
    config_profile_version INTEGER,
    external_source TEXT,
    external_chat_id TEXT,
    target_node_id TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_profiles (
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
    -- Legacy default: every creation path writes an explicit mode, and rows
    -- without one are pre-existing Agents that must not become global.
    work_mode TEXT NOT NULL DEFAULT 'single_thread',
    workspace_root TEXT,
    workspace_is_default INTEGER,
    registration_seed INTEGER NOT NULL DEFAULT 0,
    pending_create_operation_id TEXT,
    profile_version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
, is_stale INTEGER NOT NULL DEFAULT 0, staled_at TEXT, features_json TEXT NOT NULL DEFAULT '{}', heartbeat_json TEXT, worker_policy_json TEXT, execution_mode TEXT NOT NULL DEFAULT 'super', main_runtime TEXT NOT NULL DEFAULT 'dsh');
CREATE TABLE IF NOT EXISTS agent_create_operations (
    operation_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    request_fingerprint TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(owner_id, node_id, agent_id)
);
CREATE TABLE IF NOT EXISTS nodes (
    node_id TEXT PRIMARY KEY,
    owner_id TEXT,
    node_name TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'offline',
    last_heartbeat_at TEXT NOT NULL DEFAULT '',
    agent_count INTEGER NOT NULL DEFAULT 0,
    version TEXT NOT NULL DEFAULT '',
    relay_enabled INTEGER NOT NULL DEFAULT 1,
    reporting_enabled INTEGER NOT NULL DEFAULT 1,
    alias TEXT,
    last_error TEXT,
    created_at TEXT,
    revoked_at INTEGER
);
CREATE TABLE IF NOT EXISTS bind_requests (
    bind_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    user_id TEXT,
    status TEXT NOT NULL,
    bind_token TEXT NOT NULL UNIQUE,
    bind_url TEXT NOT NULL,
    created_at TEXT NOT NULL,
    confirmed_at TEXT
);
CREATE TABLE IF NOT EXISTS conversation_participants (
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    is_muted INTEGER NOT NULL DEFAULT 0,
    unread_count INTEGER NOT NULL DEFAULT 0,
    last_read_message_id TEXT,
    PRIMARY KEY (conversation_id, user_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS conversation_user_hidden (
    conversation_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    hidden_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, user_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS conversation_user_hidden_by_user
    ON conversation_user_hidden(user_id, conversation_id);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    sender_user_id TEXT NOT NULL,
    sender_type TEXT NOT NULL DEFAULT 'user',
    lifecycle_revision INTEGER,
    content TEXT NOT NULL,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    sticker_json TEXT,
    task_cards_json TEXT,
    delivery_status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    tool_calls_json TEXT,
    timezone TEXT,
    token_usage_json TEXT,
    interaction_reply_json TEXT,
    reply_to_json TEXT,
    attachment_annotation_json TEXT,
    thread_root_id TEXT,
    -- feat-439-M2: 整轮多段思考（过程时间线），nullable JSON。无思考的轮 / 旧行为 NULL。
    thinking_json TEXT,
    -- feat-517: terminal subagent/workflow results shown as process items.
    background_returns_json TEXT,
    reply_process_json TEXT,
    -- feat-414: 本轮 agent 处理墙钟耗时（毫秒）。turn_start 建行时为 NULL，
    -- on_message_completed 写入 elapsed_ms = round((T1 − T0) * 1000)。
    elapsed_ms INTEGER,
    sender_display_name TEXT,
    sender_source_id TEXT,
    caller_idempotency_key TEXT,
    caller_payload_json TEXT,
    system_notice_json TEXT, permission_request_json TEXT, awaiting_permission_at TEXT, kernel_message_id TEXT,
    UNIQUE(conversation_id, caller_idempotency_key),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (thread_root_id) REFERENCES messages(id)
);
CREATE TABLE IF NOT EXISTS worker_permission_cards (
    agent_id TEXT NOT NULL, request_id TEXT NOT NULL,
    message_id TEXT NOT NULL UNIQUE REFERENCES messages(id) ON DELETE CASCADE,
    pending_until INTEGER,
    PRIMARY KEY (agent_id, request_id)
);
CREATE INDEX IF NOT EXISTS worker_permission_deadlines ON worker_permission_cards(pending_until) WHERE pending_until IS NOT NULL;
CREATE TABLE IF NOT EXISTS thread_follows (
    conversation_id TEXT NOT NULL,
    root_message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    following INTEGER NOT NULL DEFAULT 1,
    unread_count INTEGER NOT NULL DEFAULT 0,
    last_read_message_id TEXT,
    followed_at TEXT,
    reactivated_by_message_id TEXT,
    PRIMARY KEY (conversation_id, root_message_id, user_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (root_message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);
-- Per-message audience survives follow changes and supports exact partial reads and stream rollback.
CREATE TABLE IF NOT EXISTS thread_deliveries (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    unread INTEGER NOT NULL DEFAULT 1,
    PRIMARY KEY(message_id,user_id)
);
CREATE TABLE IF NOT EXISTS thread_titles (
    conversation_id TEXT NOT NULL,
    root_message_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'provisional', 'ready', 'failed')),
    claimed_agent_id TEXT,
    generation TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, root_message_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (root_message_id) REFERENCES messages(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS message_images (
    image_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    source_key TEXT NOT NULL,
    sha256 TEXT NOT NULL,
    content_type TEXT NOT NULL,
    file_name TEXT NOT NULL,
    byte_size INTEGER NOT NULL,
    storage_name TEXT NOT NULL,
    UNIQUE(conversation_id, source_key),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS conversation_events (
    event_id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    message_id TEXT,
    event_type TEXT NOT NULL,
    delivery_status TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS message_delta_idempotency (
    message_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    PRIMARY KEY (message_id, idempotency_key),
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE
);
CREATE TRIGGER IF NOT EXISTS release_terminal_delta_keys AFTER UPDATE OF delivery_status ON messages
WHEN OLD.delivery_status='running' AND NEW.delivery_status IN ('completed','failed')
BEGIN
  DELETE FROM message_delta_idempotency WHERE message_id=NEW.id;
END;
CREATE TABLE IF NOT EXISTS agent_config_boundaries (
    boundary_id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    before_message_id TEXT NOT NULL,
    runtime_fingerprint TEXT NOT NULL,
    fingerprint_schema TEXT NOT NULL,
    profile_version INTEGER,
    applied_at TEXT NOT NULL,
    event_id INTEGER NOT NULL UNIQUE,
    UNIQUE(conversation_id, before_message_id, runtime_fingerprint),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (before_message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (event_id) REFERENCES conversation_events(event_id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS agent_config_operations (
    operation_id TEXT PRIMARY KEY,
    root_operation_id TEXT,
    agent_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    operation_kind TEXT NOT NULL,
    status TEXT NOT NULL,
    candidate_json TEXT NOT NULL,
    previous_candidate_json TEXT,
    candidate_fingerprint TEXT NOT NULL,
    expected_previous_fingerprint TEXT,
    expected_profile_version INTEGER,
    gateway_result_json TEXT,
    error_code TEXT,
    error_message TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS relay_tasks (
    relay_task_id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    target_node_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    idempotency_key TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL,
    receipt_status TEXT,
    receipt_detail TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (message_id) REFERENCES messages(id) ON DELETE CASCADE,
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS message_receipts (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    status INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (message_id, recipient_id)
);
CREATE INDEX IF NOT EXISTS message_receipts_recipient ON message_receipts(recipient_id, status, message_id);
CREATE TABLE IF NOT EXISTS agent_message_dispatch_log (
    dispatch_request_key TEXT PRIMARY KEY,
    source_agent_id TEXT NOT NULL,
    target_kind TEXT NOT NULL,
    target_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS node_credential_keys (
    node_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    key_id TEXT NOT NULL,
    algorithm TEXT NOT NULL,
    public_key TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_manifest_heads (
    node_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    manifest_revision INTEGER NOT NULL DEFAULT 0,
    applied_manifest_revision INTEGER NOT NULL DEFAULT 0,
    last_apply_error_json TEXT,
    applied_at TEXT,
    initialized_at TEXT,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_channels (
    channel_id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    config_json TEXT NOT NULL,
    provider_identity_fingerprint TEXT NOT NULL,
    provider_identity_revision INTEGER NOT NULL,
    provider_runtime_json TEXT NOT NULL DEFAULT '{}',
    credential_envelope_json TEXT NOT NULL,
    credential_key_id TEXT NOT NULL,
    credential_revision INTEGER NOT NULL,
    channel_revision INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(owner_id, agent_id, provider)
);
CREATE TABLE IF NOT EXISTS agent_channel_removals (
    channel_id TEXT PRIMARY KEY,
    removal_token TEXT NOT NULL UNIQUE,
    owner_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    display_config_json TEXT NOT NULL,
    deleted_channel_revision INTEGER NOT NULL,
    deletion_manifest_revision INTEGER NOT NULL,
    apply_state TEXT NOT NULL,
    apply_error_code TEXT,
    apply_error_message TEXT,
    applied_at TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_channel_status (
    channel_id TEXT PRIMARY KEY,
    node_id TEXT NOT NULL,
    observed_revision INTEGER NOT NULL,
    runtime_incarnation TEXT NOT NULL,
    status_sequence INTEGER NOT NULL,
    connection_state TEXT NOT NULL,
    diagnostics_state TEXT NOT NULL,
    status_code TEXT,
    status_message TEXT,
    checks_json TEXT NOT NULL DEFAULT '[]',
    received_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auth_sessions (
            session_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id),
            epoch INTEGER NOT NULL,
            refresh_hash TEXT NOT NULL,
            browser_session INTEGER NOT NULL DEFAULT 0,
            expires_at INTEGER NOT NULL,
            revoked INTEGER NOT NULL DEFAULT 0,
            device_label TEXT,
            paired_via_code_id TEXT,
            created_at INTEGER,
            last_seen_at INTEGER
        );
CREATE TABLE IF NOT EXISTS auth_login_events (
            id INTEGER PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id),
            logged_in_at INTEGER NOT NULL,
            user_agent TEXT NOT NULL
        );
CREATE INDEX IF NOT EXISTS auth_login_events_user_id ON auth_login_events(user_id, id);
CREATE TABLE IF NOT EXISTS auth_ws_tickets (
            ticket_hash TEXT PRIMARY KEY,
            session_id TEXT NOT NULL REFERENCES auth_sessions(session_id) ON DELETE CASCADE,
            expires_at INTEGER NOT NULL
        );
CREATE TABLE IF NOT EXISTS auth_rate_limits (
            bucket TEXT PRIMARY KEY, count INTEGER NOT NULL, expires_at INTEGER NOT NULL
        );
CREATE TABLE IF NOT EXISTS company_member_events (
            id INTEGER PRIMARY KEY,
            actor_id TEXT NOT NULL,
            user_id TEXT NOT NULL,
            action TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        );
CREATE TABLE IF NOT EXISTS company_initialization (
            singleton INTEGER PRIMARY KEY CHECK(singleton=1),
            admin_id TEXT NOT NULL,
            active_ids TEXT NOT NULL
        );
CREATE TABLE IF NOT EXISTS task_graph_mutation_receipts (
            space_id TEXT NOT NULL DEFAULT 'company:default',
            actor_key TEXT NOT NULL, request_key TEXT NOT NULL, operation_hash TEXT NOT NULL,
            graph_id TEXT NOT NULL, result_json TEXT NOT NULL, created_at TEXT NOT NULL,
            conversation_id TEXT NOT NULL,
            PRIMARY KEY(actor_key,request_key));
CREATE TABLE IF NOT EXISTS task_node_chat_activity (
        graph_id TEXT NOT NULL REFERENCES task_graphs(graph_id) ON DELETE CASCADE,
        node_id TEXT NOT NULL, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        updated_at TEXT NOT NULL, PRIMARY KEY(graph_id,node_id,conversation_id));
CREATE TABLE IF NOT EXISTS node_binding_state (
            node_id TEXT PRIMARY KEY, node_epoch INTEGER NOT NULL DEFAULT 0,
            runtime_token_hash TEXT, owner_id TEXT NOT NULL DEFAULT ''
        );
CREATE TABLE IF NOT EXISTS node_installations (
  node_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, node_epoch INTEGER NOT NULL,
  release_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS node_update_operations (
  id TEXT PRIMARY KEY, request_id TEXT NOT NULL, node_id TEXT NOT NULL,
  owner_id TEXT NOT NULL, node_epoch INTEGER NOT NULL, target_json TEXT NOT NULL,
  previous_json TEXT NOT NULL, state TEXT NOT NULL, cancel_requested INTEGER NOT NULL DEFAULT 0,
  relay_gated INTEGER NOT NULL DEFAULT 0, error_code TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(node_id,owner_id,node_epoch,request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS node_update_one_active ON node_update_operations(node_id)
  WHERE state IN ('requested','downloading','installing','waiting','switching','verifying','rolling_back');
CREATE TABLE IF NOT EXISTS node_update_requests (
  node_id TEXT NOT NULL, owner_id TEXT NOT NULL, node_epoch INTEGER NOT NULL,
  request_id TEXT NOT NULL, operation_id TEXT NOT NULL REFERENCES node_update_operations(id),
  PRIMARY KEY(node_id,owner_id,node_epoch,request_id)
);
CREATE TABLE IF NOT EXISTS node_binding_operations (
            operation_id TEXT PRIMARY KEY, node_id TEXT NOT NULL,
            node_name TEXT NOT NULL, expected_owner TEXT NOT NULL,
            expected_epoch INTEGER NOT NULL, key_id TEXT NOT NULL,
            public_key TEXT NOT NULL, challenge_hash TEXT NOT NULL,
            operation_token_hash TEXT NOT NULL, browser_token_hash TEXT NOT NULL,
            expires_at REAL NOT NULL, state TEXT NOT NULL,
            target_user_id TEXT, target_owner TEXT, snapshot_json TEXT,
            runtime_token TEXT
        );
CREATE TABLE IF NOT EXISTS attachment_storage (
            storage_name TEXT PRIMARY KEY,
            owner_id TEXT,
            byte_size INTEGER NOT NULL DEFAULT 0,
            state TEXT NOT NULL CHECK (state IN ('reserved', 'stored'))
        );
CREATE TABLE IF NOT EXISTS agent_work_query_snapshots (
 snapshot_id TEXT PRIMARY KEY, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agent_work_journals (
 node_id TEXT, journal_id TEXT, through_seq INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(node_id,journal_id));
CREATE TABLE IF NOT EXISTS agent_work_events (
 revision INTEGER PRIMARY KEY AUTOINCREMENT, node_id TEXT, journal_id TEXT, seq INTEGER,
 event_id TEXT UNIQUE NOT NULL, root_agent_id TEXT NOT NULL, session_id TEXT NOT NULL,
 turn_id TEXT, type TEXT NOT NULL, observed_at TEXT, payload TEXT NOT NULL,
 canonical_seq INTEGER, identity_sha256 TEXT,
 UNIQUE(node_id,journal_id,seq));
CREATE TABLE IF NOT EXISTS agent_work_revisions (
 root_agent_id TEXT PRIMARY KEY,
 max_revision INTEGER NOT NULL DEFAULT 0,
 max_launch_revision INTEGER NOT NULL DEFAULT 0,
 max_worker_revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS agent_work_journal_offsets (
 root_agent_id TEXT NOT NULL,
 node_id TEXT NOT NULL,
 journal_id TEXT NOT NULL,
 seq_offset INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(root_agent_id,node_id,journal_id)
);
CREATE TABLE IF NOT EXISTS work_sync_identities (
 node_id TEXT NOT NULL,
 journal_id TEXT NOT NULL,
 seq INTEGER NOT NULL,
 event_id TEXT NOT NULL,
 identity_sha256 TEXT NOT NULL,
 was_skeleton INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(node_id,journal_id,seq)
);
CREATE TABLE IF NOT EXISTS agent_work_sessions (
 session_id TEXT PRIMARY KEY, root_agent_id TEXT NOT NULL, node_id TEXT NOT NULL,
 scope TEXT NOT NULL, parent_session_id TEXT, payload TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agent_work_turns (
 session_id TEXT, turn_id TEXT, seq INTEGER, payload TEXT NOT NULL,
 PRIMARY KEY(session_id,turn_id));
-- A committed Inbox read links a direct message to its actual turn, even across reconnects.
CREATE TABLE IF NOT EXISTS direct_message_turns (
 message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 session_id TEXT NOT NULL, turn_id TEXT NOT NULL, replied INTEGER NOT NULL DEFAULT 0,
 FOREIGN KEY(session_id,turn_id) REFERENCES agent_work_turns(session_id,turn_id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS direct_message_turns_execution ON direct_message_turns(session_id,turn_id);
-- An empty session key holds the Agent's total across all its main sessions.
CREATE TABLE IF NOT EXISTS agent_work_lifetime_usage (
 root_agent_id TEXT NOT NULL, session_id TEXT NOT NULL, ended_turns INTEGER NOT NULL,
 reported_turns INTEGER NOT NULL, total_tokens NUMERIC NOT NULL,
 PRIMARY KEY(root_agent_id,session_id));
CREATE TABLE IF NOT EXISTS agent_work_items (
 session_id TEXT, turn_id TEXT, item_id TEXT, seq INTEGER, kind TEXT,
 observed_at TEXT, payload TEXT NOT NULL, revision INTEGER,
 PRIMARY KEY(session_id,turn_id,item_id));
CREATE TABLE IF NOT EXISTS agent_work_item_previews (
 session_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
 revision INTEGER NOT NULL, payload TEXT NOT NULL,
 PRIMARY KEY(session_id,turn_id,item_id),
 FOREIGN KEY(session_id,turn_id,item_id) REFERENCES agent_work_items(session_id,turn_id,item_id) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS task_graphs_owner ON task_graphs(owner_id,updated_at DESC,graph_id DESC);
CREATE INDEX IF NOT EXISTS task_graphs_conversation ON task_graphs(conversation_id,updated_at DESC,graph_id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS one_active_config_operation_per_agent
ON agent_config_operations(agent_id)
WHERE status IN ('pending', 'gateway_applied');
CREATE UNIQUE INDEX IF NOT EXISTS one_pending_removal_per_provider
ON agent_channel_removals(owner_id, agent_id, provider)
WHERE apply_state != 'applied';
CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id);
CREATE INDEX IF NOT EXISTS users_owner ON users(owner_id);
CREATE INDEX IF NOT EXISTS auth_rate_expiry ON auth_rate_limits(expires_at);
-- Replay scans only outstanding tasks for one node, regardless of saved history.
CREATE INDEX IF NOT EXISTS relay_tasks_pending_node
ON relay_tasks(target_node_id,updated_at,created_at)
WHERE receipt_status IS NULL AND status IN ('queued','sent','accepted');
CREATE INDEX IF NOT EXISTS relay_tasks_active_node
ON relay_tasks(target_node_id,message_id,conversation_id,status)
WHERE status IN ('queued','sent','accepted');
CREATE INDEX IF NOT EXISTS relay_tasks_message ON relay_tasks(message_id,status);
CREATE INDEX IF NOT EXISTS conversation_events_message ON conversation_events(message_id,event_type);
CREATE INDEX IF NOT EXISTS conversation_events_latest ON conversation_events(message_id,created_at DESC);
CREATE INDEX IF NOT EXISTS participants_by_user ON conversation_participants(user_id,conversation_id);
CREATE INDEX IF NOT EXISTS public_groups ON conversations(id) WHERE type='group' AND visibility='public';
CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS messages_by_sender ON messages(sender_user_id,sender_type);
CREATE INDEX IF NOT EXISTS messages_owner_activity ON messages(conversation_id,sender_user_id,created_at) WHERE sender_type='user';
CREATE INDEX IF NOT EXISTS messages_running ON messages(id,conversation_id,created_at) WHERE delivery_status='running';
CREATE INDEX IF NOT EXISTS messages_running_conversation ON messages(conversation_id) WHERE delivery_status='running';
CREATE INDEX IF NOT EXISTS idx_conversations_external_identity
        ON conversations(external_source, external_chat_id, config_agent_id, owner_id)
        ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_external_identity_unique
        ON conversations(external_source, external_chat_id, config_agent_id, owner_id)
        WHERE external_source IS NOT NULL AND external_source <> ''
          AND external_chat_id IS NOT NULL AND external_chat_id <> ''
          AND config_agent_id IS NOT NULL AND config_agent_id <> ''
          AND owner_id IS NOT NULL AND owner_id <> ''
        ;
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_conversation_caller_idempotency_key ON messages(conversation_id, caller_idempotency_key) WHERE caller_idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS task_graph_delete_receipt_expiry
        ON task_graph_mutation_receipts(created_at)
        WHERE json_type(result_json,'$.deleted_ids')='array';

-- Personal identity is issued by IM, independent from editable Agent configuration.
CREATE TABLE IF NOT EXISTS personal_agent_bindings (
 binding_id TEXT PRIMARY KEY, owner_id TEXT NOT NULL UNIQUE, owner_user_id TEXT NOT NULL,
 agent_id TEXT NOT NULL UNIQUE, node_id TEXT NOT NULL, node_epoch INTEGER NOT NULL,
 conversation_id TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL, request_key TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending', initial_goal TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pa_binding_scopes (
 binding_id TEXT PRIMARY KEY REFERENCES personal_agent_bindings(binding_id) ON DELETE CASCADE,
 collaboration_scope TEXT NOT NULL DEFAULT 'team' CHECK (collaboration_scope IN ('team','owner_only'))
);
CREATE TABLE IF NOT EXISTS pa_policies (
 binding_id TEXT PRIMARY KEY REFERENCES personal_agent_bindings(binding_id),
 revision INTEGER NOT NULL DEFAULT 1,
 excluded_json TEXT NOT NULL DEFAULT '[]', disclosure_revision INTEGER NOT NULL DEFAULT 0
);
-- PA request identity points to the existing configuration operation; it owns no apply state.
CREATE TABLE IF NOT EXISTS pa_agent_creations (
 binding_id TEXT NOT NULL REFERENCES personal_agent_bindings(binding_id),
 request_key TEXT NOT NULL, node_id TEXT NOT NULL, agent_id TEXT NOT NULL,
 operation_id TEXT NOT NULL UNIQUE, source_message_id TEXT NOT NULL,
 configuration_json TEXT NOT NULL, created_at TEXT NOT NULL, direct_chat_id TEXT DEFAULT '',
 PRIMARY KEY(binding_id,request_key)
);
CREATE TABLE IF NOT EXISTS conversation_participation_history (
 conversation_id TEXT NOT NULL, user_id TEXT NOT NULL, PRIMARY KEY(conversation_id,user_id)
);
INSERT OR IGNORE INTO conversation_participation_history SELECT conversation_id,user_id FROM conversation_participants;
CREATE TRIGGER IF NOT EXISTS remember_conversation_participation AFTER INSERT ON conversation_participants BEGIN
 INSERT OR IGNORE INTO conversation_participation_history VALUES(NEW.conversation_id,NEW.user_id);
END;
CREATE TABLE IF NOT EXISTS pa_source_events (
 event_id INTEGER PRIMARY KEY AUTOINCREMENT, binding_id TEXT NOT NULL, source_event_id INTEGER,
 kind TEXT NOT NULL, conversation_id TEXT, message_id TEXT, payload_json TEXT NOT NULL DEFAULT '{}',
 policy_revision INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL,
 dedupe_key TEXT,
 UNIQUE(binding_id,source_event_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS pa_source_events_dedupe ON pa_source_events(binding_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS pa_source_events_binding_message ON pa_source_events(binding_id, message_id) WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS pa_observations_scope_skipped ON pa_source_events(binding_id,message_id) WHERE state='scope_skipped';
CREATE INDEX IF NOT EXISTS pa_observations_pending_revision ON pa_source_events(
 binding_id,COALESCE(json_extract(payload_json,'$.lifecycle_revision'),1),event_id,conversation_id,message_id
) WHERE state IN ('pending','received')
  AND COALESCE(json_type(payload_json,'$.lifecycle_revision'),'null') IN ('integer','real','null');
-- Only a real private message to this particular Agent can cross its owner-only boundary.
CREATE TABLE IF NOT EXISTS provider_message_facts (
 message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE, facts_json TEXT NOT NULL
);
CREATE VIEW IF NOT EXISTS owner_direct_agent_messages AS
 SELECT m.id AS message_id, a.agent_id
 FROM messages m
 JOIN conversations c ON c.id=m.conversation_id AND c.type='direct'
 JOIN agent_profiles a ON ((m.sender_source_id IS NOT NULL AND a.agent_id=c.config_agent_id)
   OR (m.sender_source_id IS NULL AND EXISTS (SELECT 1 FROM conversation_participants cp JOIN users agent ON agent.id=cp.user_id
     WHERE cp.conversation_id=c.id AND agent.username='agent:'||a.agent_id)))
 WHERE m.sender_type='user'
 AND NOT EXISTS (SELECT 1 FROM pa_delegated_messages d WHERE d.message_id=m.id AND d.representation_operation_id IS NOT NULL)
 AND ((m.sender_source_id IS NULL
       AND (c.external_source IS NULL
         OR (c.config_agent_id=a.agent_id AND c.external_source='feishu' AND EXISTS (
           SELECT 1 FROM agent_channels ch WHERE ch.agent_id=a.agent_id AND ch.provider='feishu' AND ch.enabled=1
           AND ch.owner_id=a.owner_id AND ch.node_id=a.node_id
           AND c.external_chat_id='feishu:'||json_extract(ch.config_json,'$.app_id')||':dm:'||json_extract(ch.provider_runtime_json,'$.owner_open_id')))
         OR (c.config_agent_id=a.agent_id AND c.external_source='wechat' AND EXISTS (
           SELECT 1 FROM agent_channels ch WHERE ch.agent_id=a.agent_id AND ch.provider='wechat' AND ch.enabled=1
           AND ch.owner_id=a.owner_id AND ch.node_id=a.node_id
           AND c.external_chat_id='wechat:'||json_extract(ch.config_json,'$.bot_id')||':dm:'||json_extract(ch.config_json,'$.owner_user_id'))))
       AND m.sender_user_id=COALESCE(
         (SELECT b.owner_user_id FROM personal_agent_bindings b WHERE b.agent_id=a.agent_id),
         (SELECT u.id FROM users u WHERE u.owner_id=a.owner_id AND u.username NOT LIKE 'agent:%' AND u.username NOT LIKE 'shadow:%' AND u.username!='system' LIMIT 1)))
   OR (c.config_agent_id=a.agent_id AND c.external_source='feishu' AND EXISTS (
     SELECT 1 FROM agent_channels ch WHERE ch.agent_id=a.agent_id AND ch.provider='feishu' AND ch.enabled=1
     AND ch.owner_id=a.owner_id AND ch.node_id=a.node_id AND m.sender_source_id=json_extract(ch.provider_runtime_json,'$.owner_open_id')
     AND c.external_chat_id='feishu:'||json_extract(ch.config_json,'$.app_id')||':dm:'||m.sender_source_id))
   OR (c.config_agent_id=a.agent_id AND c.external_source='wechat' AND EXISTS (
     SELECT 1 FROM agent_channels ch WHERE ch.agent_id=a.agent_id AND ch.provider='wechat' AND ch.enabled=1
     AND ch.owner_id=a.owner_id AND ch.node_id=a.node_id AND m.sender_source_id=json_extract(ch.config_json,'$.owner_user_id')
     AND c.external_chat_id='wechat:'||json_extract(ch.config_json,'$.bot_id')||':dm:'||m.sender_source_id)));
CREATE TRIGGER IF NOT EXISTS personal_observation_event AFTER INSERT ON conversation_events
WHEN NEW.event_type IN ('message.created','message.completed') AND NEW.delivery_status != 'running'
BEGIN
 INSERT OR IGNORE INTO pa_source_events(binding_id,source_event_id,kind,conversation_id,message_id,policy_revision,created_at,dedupe_key)
 SELECT b.binding_id,NEW.event_id,NEW.event_type,NEW.conversation_id,NEW.message_id,p.revision,NEW.created_at,
   CASE WHEN NEW.message_id IS NOT NULL THEN 'message:'||NEW.message_id END
 FROM personal_agent_bindings b JOIN pa_policies p ON p.binding_id=b.binding_id
 JOIN agent_profiles a ON a.agent_id=b.agent_id
 WHERE b.status='active' AND NEW.conversation_id!=b.conversation_id
 AND (
   NEW.message_id IS NULL
   OR NOT EXISTS (
     SELECT 1 FROM pa_source_events existing
     WHERE existing.binding_id=b.binding_id
       AND existing.message_id=NEW.message_id
       AND existing.kind IN ('message.created','message.completed')
   )
 )
 AND NOT EXISTS (SELECT 1 FROM provider_message_facts f WHERE f.message_id=NEW.message_id AND json_extract(f.facts_json,'$.scope_skipped')=1)
 -- System-generated teardown completions (disabling an Agent or tightening collaboration scope)
 -- close old in-flight approvals and should not wake the Personal Agent as fresh conversation activity.
 AND NOT (NEW.event_type='message.completed' AND COALESCE(json_extract(NEW.payload_json,'$.interruption_reason'),'') IN ('agent_disabled','collaboration_scope_restricted'))
 AND EXISTS(SELECT 1 FROM conversation_participants cp WHERE cp.conversation_id=NEW.conversation_id AND cp.user_id=b.owner_user_id)
 -- For a Task, sender_user_id is a storage association. A human /stop can use the Agent's row.
 AND NOT EXISTS(SELECT 1 FROM messages m JOIN users u ON u.id=m.sender_user_id WHERE m.id=NEW.message_id AND
    CASE WHEN m.sender_type='system' AND json_extract(m.system_notice_json,'$.kind')='task_graph'
      THEN json_extract(m.system_notice_json,'$.actor.type')='agent' AND json_extract(m.system_notice_json,'$.actor.id')=b.agent_id
      ELSE u.username='agent:'||b.agent_id END)
 AND NOT EXISTS(SELECT 1 FROM messages sm WHERE sm.id=NEW.message_id AND sm.sender_type='system' AND json_extract(sm.system_notice_json,'$.kind') IN ('thread_unfollowed','agent_processing_failed','inbound_media_rejected'))
 AND (
   NOT EXISTS (SELECT 1 FROM messages tm WHERE tm.id=NEW.message_id AND tm.thread_root_id IS NOT NULL)
   OR EXISTS (
     SELECT 1 FROM messages tm
     JOIN thread_follows f ON f.conversation_id=tm.conversation_id AND f.root_message_id=tm.thread_root_id AND f.following=1
     JOIN users fu ON fu.id=f.user_id AND (fu.username='agent:'||b.agent_id OR f.user_id=b.owner_user_id)
     WHERE tm.id=NEW.message_id)
   OR EXISTS (SELECT 1 FROM conversations c WHERE c.id=NEW.conversation_id AND c.type='direct'))
 AND NOT EXISTS(SELECT 1 FROM pa_delegated_messages d WHERE d.message_id=NEW.message_id AND d.agent_id=b.agent_id AND d.representation_operation_id IS NOT NULL)
 AND NOT EXISTS(SELECT 1 FROM json_each(p.excluded_json) WHERE value=NEW.conversation_id);
END;
CREATE TABLE IF NOT EXISTS pa_operations (
 operation_id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, request_key TEXT NOT NULL,
 policy_revision INTEGER NOT NULL,
 disclosure_revision INTEGER NOT NULL, conversation_id TEXT NOT NULL, audience_json TEXT NOT NULL,
 payload_json TEXT NOT NULL, payload_digest TEXT NOT NULL, evidence_json TEXT NOT NULL,
 verdict_json TEXT, verdict_ref TEXT, expires_at TEXT, state TEXT NOT NULL DEFAULT 'prepared',
 message_id TEXT, result_json TEXT, created_at TEXT NOT NULL, UNIQUE(binding_id,request_key)
);
CREATE TABLE IF NOT EXISTS pa_delegated_messages (
 message_id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, agent_id TEXT NOT NULL,
 authorized_by TEXT NOT NULL, display_name TEXT NOT NULL,
 representation_operation_id TEXT REFERENCES pa_operations(operation_id)
);
CREATE TABLE IF NOT EXISTS pa_source_reads (
 binding_id TEXT NOT NULL, message_id TEXT NOT NULL, conversation_id TEXT NOT NULL,
 policy_revision INTEGER NOT NULL, PRIMARY KEY(binding_id,message_id)
);
CREATE TABLE IF NOT EXISTS pa_incidents (
 id TEXT PRIMARY KEY, binding_id TEXT NOT NULL, actor_id TEXT NOT NULL,
 conversation_id TEXT NOT NULL, source_message_id TEXT NOT NULL, category TEXT NOT NULL,
 reason TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'open',
 owner_notice_message_id TEXT, peer_notice_message_id TEXT,
 UNIQUE(binding_id,source_message_id,category)
);
CREATE TABLE IF NOT EXISTS pa_contact_blocks (
 binding_id TEXT NOT NULL, actor_id TEXT NOT NULL, PRIMARY KEY(binding_id,actor_id)
);
-- New input-review evidence only; historical incidents are not retroactive strikes.
CREATE TABLE IF NOT EXISTS pa_contact_violations (
 binding_id TEXT NOT NULL, actor_id TEXT NOT NULL, message_id TEXT NOT NULL,
 incident_id TEXT NOT NULL UNIQUE REFERENCES pa_incidents(id),
 counting INTEGER NOT NULL DEFAULT 1, triggered_block INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(binding_id,message_id)
);
CREATE INDEX IF NOT EXISTS pa_contact_violations_counter ON pa_contact_violations(binding_id,actor_id,counting);
CREATE TRIGGER IF NOT EXISTS personal_membership_revoked AFTER DELETE ON conversation_participants BEGIN
 INSERT INTO pa_source_events(binding_id,kind,payload_json,policy_revision,created_at)
 SELECT b.binding_id,'source.revoked',json_object('conversation_id',OLD.conversation_id),p.revision,strftime('%Y-%m-%dT%H:%M:%fZ','now')
 FROM personal_agent_bindings b JOIN pa_policies p ON p.binding_id=b.binding_id WHERE b.status='active' AND (b.owner_user_id=OLD.user_id OR EXISTS(SELECT 1 FROM users WHERE id=OLD.user_id AND username='agent:'||b.agent_id))
 AND NOT EXISTS(SELECT 1 FROM conversation_participants cp JOIN users u ON u.id=cp.user_id WHERE cp.conversation_id=OLD.conversation_id AND (cp.user_id=b.owner_user_id OR u.username='agent:'||b.agent_id));
 UPDATE pa_operations SET state='invalidated',verdict_ref=NULL WHERE conversation_id=OLD.conversation_id AND state IN ('prepared','allowed');
END;
CREATE TABLE IF NOT EXISTS pa_node_residencies (
 node_id TEXT NOT NULL, owner_id TEXT NOT NULL, PRIMARY KEY(node_id,owner_id)
);
INSERT OR IGNORE INTO pa_node_residencies SELECT node_id,owner_id FROM personal_agent_bindings;
CREATE TABLE IF NOT EXISTS pa_incident_evidence (
 binding_id TEXT NOT NULL, message_id TEXT NOT NULL, category TEXT NOT NULL, incident_id TEXT NOT NULL,
 PRIMARY KEY(binding_id,message_id,category)
);

CREATE TABLE IF NOT EXISTS pa_runtime_status (
 binding_id TEXT PRIMARY KEY, node_epoch INTEGER NOT NULL, available INTEGER NOT NULL
);
-- Immutable Agent UI and private per-viewer drafts; only submissions become messages.
CREATE TABLE IF NOT EXISTS message_interactive (
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    format TEXT NOT NULL,
    catalog_version TEXT NOT NULL,
    source TEXT NOT NULL,
    registry_json TEXT NOT NULL,
    search_text TEXT NOT NULL DEFAULT '',
    preview_title TEXT,
    publication_json TEXT,
    supersedes_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    superseded_by TEXT REFERENCES messages(id) ON DELETE SET NULL,
    read_only INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS interaction_drafts (
    source_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    draft_revision INTEGER NOT NULL DEFAULT 0,
    state_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT,
    submission_message_id TEXT REFERENCES messages(id) ON DELETE SET NULL,
    PRIMARY KEY(source_message_id,user_id)
);
-- Monotonic "left this conversation" watermark per viewer. It clears only drafts edited at
-- or before it, so a late discard cannot erase newer edits from either device.
CREATE TABLE IF NOT EXISTS interaction_background_discards (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    discarded_through TEXT NOT NULL,
    PRIMARY KEY(conversation_id,user_id)
);
CREATE TABLE IF NOT EXISTS interaction_submissions (
    source_message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
    semantic_json TEXT NOT NULL
);

-- Navigation metadata only; editable draft content belongs to interaction_drafts.
CREATE TABLE IF NOT EXISTS pa_reply_drafts (
 message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 target_conversation_id TEXT NOT NULL, source_message_id TEXT NOT NULL,
 field_name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_work_stops (
  operation_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL, owner_id TEXT NOT NULL, node_id TEXT NOT NULL, lifecycle_revision INTEGER NOT NULL,
  target_json TEXT NOT NULL, confirmed_at TEXT NOT NULL, result_json TEXT
);
CREATE TABLE IF NOT EXISTS task_execution_stops (agent_id TEXT NOT NULL, request_key TEXT NOT NULL, conversation_id TEXT NOT NULL, result_json TEXT NOT NULL, PRIMARY KEY(agent_id,request_key));

CREATE TABLE IF NOT EXISTS agent_settings_snapshots (
  agent_id TEXT NOT NULL REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
  section TEXT NOT NULL CHECK(section IN ('configuration','plugins','cron','usage')),
  owner_id TEXT NOT NULL, node_id TEXT NOT NULL, node_epoch INTEGER NOT NULL,
  workspace_root TEXT, profile_version INTEGER NOT NULL, captured_at TEXT NOT NULL,
  data_json TEXT NOT NULL, PRIMARY KEY(agent_id,section)
);

-- Human lifecycle intent is independent of registration and profile configuration.
CREATE TABLE IF NOT EXISTS agent_lifecycle (
  agent_id TEXT PRIMARY KEY REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
  desired TEXT NOT NULL DEFAULT 'enabled', revision INTEGER NOT NULL DEFAULT 1,
  disabled_through_revision INTEGER NOT NULL DEFAULT 0,
  request_id TEXT, actor_user_id TEXT, requested_at TEXT NOT NULL,
  applied_revision INTEGER NOT NULL DEFAULT 0, observed TEXT NOT NULL DEFAULT 'enabling',
  process_instance_id TEXT, confirmed_at TEXT, error_code TEXT, error_detail TEXT
);
CREATE TABLE IF NOT EXISTS agent_lifecycle_requests (
  agent_id TEXT NOT NULL REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
  request_id TEXT NOT NULL, intent TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(agent_id,request_id)
);
CREATE TABLE IF NOT EXISTS task_lifecycle_freezes (
  graph_id TEXT NOT NULL REFERENCES task_graphs(graph_id) ON DELETE CASCADE,
  node_id TEXT NOT NULL, agent_id TEXT NOT NULL, revision INTEGER NOT NULL,
  PRIMARY KEY(graph_id,node_id)
);
CREATE TRIGGER IF NOT EXISTS agent_lifecycle_created AFTER INSERT ON agent_profiles BEGIN
  INSERT OR IGNORE INTO agent_lifecycle(agent_id,requested_at) VALUES(NEW.agent_id,NEW.created_at);
END;
INSERT OR IGNORE INTO agent_lifecycle(agent_id,requested_at) SELECT agent_id,created_at FROM agent_profiles;

CREATE TRIGGER IF NOT EXISTS personal_observation_lifecycle AFTER INSERT ON pa_source_events BEGIN
  UPDATE pa_source_events SET payload_json=json_set(payload_json,'$.lifecycle_revision',
    (SELECT l.revision FROM agent_lifecycle l JOIN personal_agent_bindings b ON b.agent_id=l.agent_id WHERE b.binding_id=NEW.binding_id))
  WHERE event_id=NEW.event_id;
END;

CREATE TABLE IF NOT EXISTS task_lifecycle_schedules (agent_id TEXT NOT NULL,schedule_id TEXT NOT NULL,graph_id TEXT NOT NULL,node_id TEXT NOT NULL,PRIMARY KEY(agent_id,schedule_id));

CREATE INDEX IF NOT EXISTS agent_work_turns_sequence ON agent_work_turns(session_id,seq DESC);
CREATE INDEX IF NOT EXISTS agent_work_items_standalone_compaction
  ON agent_work_items(session_id,seq DESC)
  WHERE turn_id='' AND kind='control_result' AND json_extract(payload,'$.command')='compact';
CREATE INDEX IF NOT EXISTS agent_work_items_sequence ON agent_work_items(session_id,turn_id,seq);
CREATE INDEX IF NOT EXISTS agent_work_sessions_catalog ON agent_work_sessions(root_agent_id,session_id);
CREATE INDEX IF NOT EXISTS agent_work_sessions_current_main ON agent_work_sessions(root_agent_id,session_id)
  WHERE scope='global_main' AND COALESCE(json_extract(payload,'$.retired'),0)=0;
CREATE INDEX IF NOT EXISTS agent_work_sessions_parent_call
  ON agent_work_sessions(root_agent_id,parent_session_id,json_extract(payload,'$.parent_tool_call_id'),session_id);
CREATE INDEX IF NOT EXISTS agent_work_sessions_child_agent
  ON agent_work_sessions(root_agent_id,json_extract(payload,'$.child_agent_id'),session_id);
CREATE INDEX IF NOT EXISTS agent_work_sessions_parent_child
  ON agent_work_sessions(root_agent_id,parent_session_id,json_extract(payload,'$.child_agent_id'),session_id);
CREATE INDEX IF NOT EXISTS agent_work_turns_usage ON agent_work_turns(session_id,seq DESC)
  WHERE json_type(payload,'$.usage')='object';
CREATE INDEX IF NOT EXISTS agent_work_items_revision ON agent_work_items(session_id,turn_id,revision);
CREATE INDEX IF NOT EXISTS conversation_events_time ON conversation_events(created_at);
CREATE INDEX IF NOT EXISTS conversation_events_by_chat ON conversation_events(conversation_id,event_id,created_at);

CREATE INDEX IF NOT EXISTS pa_source_events_event ON pa_source_events(source_event_id,binding_id);
-- Work activity looks at the active subset, including old executions that
-- began before the delegation graph's selected time window.
CREATE TABLE IF NOT EXISTS agent_work_active_turns (
  root_agent_id TEXT NOT NULL, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
  seq INTEGER NOT NULL, status TEXT NOT NULL, PRIMARY KEY(session_id,turn_id));
CREATE INDEX IF NOT EXISTS agent_work_active_turns_root
  ON agent_work_active_turns(root_agent_id,session_id);
CREATE INDEX IF NOT EXISTS agent_work_turns_active_status ON agent_work_turns(session_id,seq DESC)
  WHERE json_extract(payload,'$.status') IN ('running','waiting_permission','unknown');
CREATE INDEX IF NOT EXISTS agent_work_sessions_unclassified ON agent_work_sessions(root_agent_id,session_id)
  WHERE scope='subagent' AND json_extract(payload,'$.maintenance_kind') IS NULL AND json_type(payload,'$.child_agent_id') IS NULL;
CREATE INDEX IF NOT EXISTS agent_work_knowledge_review_links
  ON agent_work_events(root_agent_id,json_extract(payload,'$.child_session_id'))
  WHERE type='session_linked' AND event_id GLOB 'knowledge-run:*';
CREATE INDEX IF NOT EXISTS agent_work_items_latest_tool
  ON agent_work_items(session_id,turn_id,seq DESC) WHERE kind='tool';
CREATE INDEX IF NOT EXISTS agent_work_events_dreaming
  ON agent_work_events(root_agent_id,revision DESC,session_id,turn_id)
  WHERE type IN ('turn_started','turn_start') AND json_extract(payload,'$.origin')='dreaming';
CREATE INDEX IF NOT EXISTS agent_work_events_dreaming_canonical
  ON agent_work_events(root_agent_id,COALESCE(canonical_seq,revision) DESC,session_id,turn_id)
  WHERE type IN ('turn_started','turn_start') AND json_extract(payload,'$.origin')='dreaming';
CREATE INDEX IF NOT EXISTS agent_work_events_root_type_observed
  ON agent_work_events(root_agent_id,type,observed_at);
CREATE INDEX IF NOT EXISTS agent_work_events_session_turn
  ON agent_work_events(session_id,turn_id) WHERE turn_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_work_launch_call ON agent_work_events(root_agent_id,session_id,json_extract(payload,'$.parent_tool_call_id'),revision) WHERE type='session_linked';
CREATE INDEX IF NOT EXISTS agent_work_link_readiness ON agent_work_events(root_agent_id,revision DESC)
  WHERE type IN ('session_linked','turn_started','turn_start','session_registered');
CREATE INDEX IF NOT EXISTS agent_work_events_worker_window ON agent_work_events(root_agent_id,observed_at,session_id)
  WHERE type='worker_state';
CREATE INDEX IF NOT EXISTS agent_work_sessions_first_detail
  ON agent_work_sessions(root_agent_id,json_extract(payload,'$.worker_records_revision') DESC)
  WHERE scope='worker' AND json_extract(payload,'$.worker_records_revision') IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_work_sessions_running_workers ON agent_work_sessions(root_agent_id,session_id)
  WHERE scope='worker' AND json_extract(payload,'$.status') IN ('starting','running');
CREATE INDEX IF NOT EXISTS agent_work_events_activity_window
  ON agent_work_events(root_agent_id,(CASE WHEN type IN ('turn_started','turn_start')
    THEN COALESCE(json_extract(payload,'$.started_at'),observed_at)
    ELSE COALESCE(json_extract(payload,'$.finished_at'),observed_at) END),session_id,turn_id,type)
  WHERE type IN ('turn_started','turn_start','turn_end','run_completed','run_failed','run_cancelled');
CREATE INDEX IF NOT EXISTS agent_work_events_session_window
  ON agent_work_events(root_agent_id,session_id,(CASE WHEN type IN ('turn_started','turn_start')
    THEN COALESCE(json_extract(payload,'$.started_at'),observed_at)
    ELSE COALESCE(json_extract(payload,'$.finished_at'),observed_at) END),turn_id,type)
  WHERE type IN ('turn_started','turn_start','turn_end','run_completed','run_failed','run_cancelled');
CREATE TRIGGER IF NOT EXISTS agent_work_active_turn_insert AFTER INSERT ON agent_work_turns
  WHEN json_extract(NEW.payload,'$.status') IN ('running','waiting_permission','unknown')
BEGIN
  INSERT INTO agent_work_active_turns SELECT root_agent_id,NEW.session_id,NEW.turn_id,NEW.seq,json_extract(NEW.payload,'$.status')
  FROM agent_work_sessions WHERE session_id=NEW.session_id;
END;
CREATE TRIGGER IF NOT EXISTS agent_work_active_turn_status AFTER UPDATE OF payload ON agent_work_turns
  WHEN json_extract(OLD.payload,'$.status') IS NOT json_extract(NEW.payload,'$.status')
BEGIN
  DELETE FROM agent_work_active_turns WHERE session_id=NEW.session_id AND turn_id=NEW.turn_id;
  INSERT INTO agent_work_active_turns SELECT root_agent_id,NEW.session_id,NEW.turn_id,NEW.seq,json_extract(NEW.payload,'$.status')
  FROM agent_work_sessions WHERE session_id=NEW.session_id AND json_extract(NEW.payload,'$.status') IN ('running','waiting_permission','unknown');
END;
CREATE TRIGGER IF NOT EXISTS agent_work_active_turn_delete AFTER DELETE ON agent_work_turns
BEGIN
  DELETE FROM agent_work_active_turns WHERE session_id=OLD.session_id AND turn_id=OLD.turn_id;
END;
-- Older databases only seed their active subset, so historical completed turns
-- stay untouched. Newly appended changes maintain this index in the Work transaction.
INSERT OR IGNORE INTO agent_work_active_turns
  SELECT s.root_agent_id,t.session_id,t.turn_id,t.seq,json_extract(t.payload,'$.status')
  FROM agent_work_turns t INDEXED BY agent_work_turns_active_status JOIN agent_work_sessions s USING(session_id)
  WHERE json_extract(t.payload,'$.status') IN ('running','waiting_permission','unknown');

CREATE INDEX IF NOT EXISTS agent_work_events_root ON agent_work_events(root_agent_id);
CREATE INDEX IF NOT EXISTS agent_work_events_reply
  ON agent_work_events(root_agent_id,json_extract(payload,'$.message_id'),revision)
  WHERE type='message_sent';

CREATE TABLE IF NOT EXISTS agent_deletions (
  agent_id TEXT PRIMARY KEY REFERENCES agent_profiles(agent_id),
  operation_id TEXT UNIQUE NOT NULL, request_id TEXT NOT NULL,
  owner_id TEXT NOT NULL, node_id TEXT NOT NULL, node_epoch INTEGER NOT NULL,
  revision INTEGER NOT NULL, profile_version INTEGER NOT NULL, workspace_json TEXT,
  state TEXT NOT NULL, error_detail TEXT,
  purged INTEGER NOT NULL DEFAULT 0,
  failure_stage TEXT,
  auto_stopped INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS agent_deletions_node ON agent_deletions(node_id,state);
CREATE TABLE IF NOT EXISTS deleted_agent_work_links (
  agent_id TEXT NOT NULL, kind TEXT NOT NULL, target_id TEXT NOT NULL,
  conversation_id TEXT, PRIMARY KEY(agent_id,kind,target_id)
);
CREATE TABLE IF NOT EXISTS conversation_execution_cleanup (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_source_manifest_heads (
  node_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  manifest_revision INTEGER NOT NULL DEFAULT 0,
  applied_manifest_revision INTEGER NOT NULL DEFAULT 0,
  last_apply_error_json TEXT,
  applied_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_event_sources (
  source_id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  display_name TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL DEFAULT '{}',
  secret_envelope_json TEXT,
  secret_key_id TEXT,
  secret_revision INTEGER NOT NULL DEFAULT 0,
  webhook_token_hash TEXT,
  webhook_token_salt TEXT,
  webhook_token_preview TEXT,
  source_revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_event_sources_agent ON agent_event_sources(agent_id, created_at);
CREATE INDEX IF NOT EXISTS agent_event_sources_node ON agent_event_sources(node_id, owner_id);

CREATE TABLE IF NOT EXISTS agent_event_source_removals (
  source_id TEXT PRIMARY KEY,
  removal_token TEXT NOT NULL UNIQUE,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  source_type TEXT NOT NULL,
  deleted_source_revision INTEGER NOT NULL,
  deletion_manifest_revision INTEGER NOT NULL,
  apply_state TEXT NOT NULL,
  apply_error_code TEXT,
  apply_error_message TEXT,
  applied_at TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_event_source_status (
  source_id TEXT PRIMARY KEY,
  node_id TEXT NOT NULL,
  observed_revision INTEGER NOT NULL DEFAULT 0,
  runtime_incarnation TEXT NOT NULL DEFAULT '',
  status_sequence INTEGER NOT NULL DEFAULT 0,
  observed_seq INTEGER NOT NULL DEFAULT 0,
  runtime_state TEXT NOT NULL DEFAULT 'starting',
  health_phase TEXT,
  error_code TEXT,
  error_message TEXT,
  last_activity_at TEXT,
  last_success_at TEXT,
  covered_through TEXT,
  coverage_gap_json TEXT,
  incident_id TEXT,
  next_probe_at TEXT,
  agent_notified_at TEXT,
  rejected_count INTEGER NOT NULL DEFAULT 0,
  last_rejected_at TEXT,
  last_alert_key TEXT,
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_event_deliveries (
  delivery_id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  lifecycle_revision INTEGER NOT NULL,
  external_event_id TEXT NOT NULL,
  delivery_mode TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  payload_json TEXT,
  occurred_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at TEXT NOT NULL,
  delivered_at TEXT,
  UNIQUE(source_id, external_event_id)
);
CREATE INDEX IF NOT EXISTS agent_event_deliveries_queue ON agent_event_deliveries(node_id, status, created_at);
CREATE INDEX IF NOT EXISTS agent_event_deliveries_agent ON agent_event_deliveries(agent_id, status);

CREATE TABLE IF NOT EXISTS agent_event_recent (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  external_event_id TEXT NOT NULL,
  delivery_mode TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_event_recent_source ON agent_event_recent(source_id, created_at DESC);

CREATE TABLE IF NOT EXISTS event_source_proposals (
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
CREATE INDEX IF NOT EXISTS event_source_proposals_message ON event_source_proposals(message_id);
CREATE INDEX IF NOT EXISTS event_source_proposals_pending ON event_source_proposals(status, expires_at);
CREATE INDEX IF NOT EXISTS event_source_proposals_fault_incident ON event_source_proposals(agent_id, target_source_id, fault_incident_id);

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

CREATE TABLE IF NOT EXISTS credential_slot_sequences (
  agent_id TEXT NOT NULL,
  consumer_id TEXT NOT NULL,
  credential_slot TEXT NOT NULL,
  last_card_seq INTEGER NOT NULL DEFAULT 0,
  last_clear_seq INTEGER NOT NULL DEFAULT 0,
  cleared_through_card_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(agent_id, consumer_id, credential_slot)
);

CREATE TABLE IF NOT EXISTS credential_requests (
  request_id TEXT PRIMARY KEY,
  binding_id TEXT,
  owner_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  lifecycle_revision INTEGER NOT NULL,
  card_seq INTEGER NOT NULL,
  last_attempt_seq INTEGER NOT NULL DEFAULT 0,
  consumer_id TEXT NOT NULL,
  credential_slot TEXT NOT NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'mcp',
  requester_display_name TEXT,
  target_display TEXT NOT NULL DEFAULT '',
  privacy_notice_kind TEXT NOT NULL DEFAULT 'host_only',
  target_binding_json TEXT NOT NULL DEFAULT '{}',
  mount_spec_json TEXT,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  official_url TEXT,
  fields_json TEXT NOT NULL,
  source_message_id TEXT NOT NULL DEFAULT '',
  target_conversation_id TEXT NOT NULL,
  thread_root_id TEXT,
  message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TEXT NOT NULL,
  resolved_at TEXT,
  created_at TEXT NOT NULL,
  credential_key_id TEXT NOT NULL DEFAULT '',
  credential_public_key TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS credential_requests_message ON credential_requests(message_id);
CREATE INDEX IF NOT EXISTS credential_requests_slot_pending ON credential_requests(agent_id, consumer_id, credential_slot, status, card_seq);
CREATE INDEX IF NOT EXISTS credential_requests_pending_expiry ON credential_requests(status, expires_at);

CREATE TABLE IF NOT EXISTS credential_clear_operations (
  clear_operation_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  consumer_id TEXT NOT NULL,
  credential_slot TEXT NOT NULL,
  lifecycle_revision INTEGER NOT NULL,
  clear_seq INTEGER NOT NULL,
  cleared_through_card_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS credential_clear_operations_created ON credential_clear_operations(created_at);

CREATE TABLE IF NOT EXISTS agent_credential_wakeups (
  wakeup_id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  request_id TEXT NOT NULL,
  dedupe_key TEXT NOT NULL UNIQUE,
  lifecycle_revision INTEGER NOT NULL,
  payload_json TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  acked_at TEXT
);
CREATE INDEX IF NOT EXISTS agent_credential_wakeups_pending ON agent_credential_wakeups(agent_id, node_id, state, lifecycle_revision);

-- Survives consumption and expiry of the state so late OAuth exchanges cannot win.
CREATE TABLE IF NOT EXISTS gmail_authorization_heads (
  source_id TEXT PRIMARY KEY REFERENCES agent_event_sources(source_id) ON DELETE CASCADE,
  state_digest TEXT NOT NULL,
  mode TEXT NOT NULL,
  grant_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS oauth_pending_states (
  state_token TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  source_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  redirect_origin TEXT,
  expires_at TEXT NOT NULL,
  consumed_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_oauth_accounts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK(provider IN ('google','github')),
  provider_user_id TEXT NOT NULL,
  provider_email TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(provider, provider_user_id),
  UNIQUE(user_id, provider)
);
CREATE INDEX IF NOT EXISTS user_oauth_accounts_user ON user_oauth_accounts(user_id);

CREATE TABLE IF NOT EXISTS auth_email_codes (
  id TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK(purpose IN ('register','password_reset','bind_email')),
  email TEXT NOT NULL,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL DEFAULT 5,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_email_codes_lookup ON auth_email_codes(purpose, email, created_at DESC);

CREATE TABLE IF NOT EXISTS auth_password_reset_links (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS auth_password_reset_links_user ON auth_password_reset_links(user_id);

CREATE TABLE IF NOT EXISTS auth_invite_codes (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  max_uses INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_oauth_states (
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
);

CREATE TABLE IF NOT EXISTS auth_oauth_exchanges (
  code_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  client_type TEXT NOT NULL CHECK(client_type IN ('web','ios','desktop')),
  is_new_user INTEGER NOT NULL DEFAULT 0,
  return_to TEXT,
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  message_id UNINDEXED,
  content_tokens,
  interactive_tokens,
  tokenize = 'porter unicode61'
);
CREATE TABLE IF NOT EXISTS messages_fts_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
DROP TRIGGER IF EXISTS trg_messages_fts_delete;
CREATE TRIGGER trg_messages_fts_delete
AFTER DELETE ON messages
BEGIN
  DELETE FROM messages_fts WHERE rowid = OLD.rowid;
END;

CREATE TABLE IF NOT EXISTS agent_health (
  agent_id TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'healthy',
  health_epoch INTEGER NOT NULL DEFAULT 0,
  failure_category TEXT,
  failed_model TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_failure_at TEXT,
  last_failure_turn_id TEXT,
  detail TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_failure_bounces (
  conversation_id TEXT NOT NULL,
  failed_agent_id TEXT NOT NULL,
  notify_agent_id TEXT NOT NULL,
  health_epoch INTEGER NOT NULL,
  notice_message_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id, failed_agent_id, notify_agent_id, health_epoch)
);

CREATE TABLE IF NOT EXISTS agent_failure_notices (
  relay_task_id TEXT PRIMARY KEY,
  notice_message_id TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  failed_agent_id TEXT NOT NULL,
  thread_root_id TEXT NOT NULL DEFAULT '',
  turn_id TEXT,
  health_epoch INTEGER,
  retry_count INTEGER NOT NULL DEFAULT 0,
  active_retry_relay_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_failure_notices_message ON agent_failure_notices(notice_message_id);
CREATE INDEX IF NOT EXISTS agent_failure_notices_retry ON agent_failure_notices(active_retry_relay_id);

CREATE TABLE IF NOT EXISTS solo_pairing_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('client','node')),
  owner_user_id TEXT NOT NULL REFERENCES users(id),
  label TEXT NOT NULL DEFAULT '',
  expires_at INTEGER NOT NULL,
  consumed_at INTEGER,
  consumed_session_id TEXT,
  consumed_node_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS solo_pairing_codes_owner ON solo_pairing_codes(owner_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS solo_lan_identity (
  singleton INTEGER PRIMARY KEY CHECK(singleton=1),
  lan_im_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS solo_team_hosting (
  singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
  invite_enabled INTEGER NOT NULL DEFAULT 0,
  active_invite_id TEXT,
  primary_host_node_id TEXT,
  share_origin TEXT,
  allowed_origins_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversation_historical_readers (
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    archived_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, user_id)
);

-- Public text is separate from the owner's historical private description.
CREATE TABLE IF NOT EXISTS agent_signatures (
  agent_id TEXT PRIMARY KEY REFERENCES agent_profiles(agent_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL,
  mode TEXT NOT NULL,
  signature TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,
  source_name TEXT,
  role_hash TEXT,
  generation TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at INTEGER NOT NULL DEFAULT 0
);

-- The creator's PA cannot decide its own proposal. Only IM holds the
-- immutable input and the generation against which approval was requested.
CREATE TABLE IF NOT EXISTS pa_delegated_operations (
 id TEXT PRIMARY KEY, binding_id TEXT NOT NULL REFERENCES personal_agent_bindings(binding_id) ON DELETE CASCADE,
 source_id TEXT NOT NULL, request_key TEXT NOT NULL, operation TEXT NOT NULL,
 owner_guard TEXT NOT NULL, lifecycle_revision INTEGER NOT NULL, node_epoch INTEGER NOT NULL,
 args_json TEXT NOT NULL, snapshot_json TEXT NOT NULL, progress_json TEXT NOT NULL DEFAULT '{}',
 message_id TEXT UNIQUE, status TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
 card_json TEXT NOT NULL, result_json TEXT, expires_at TEXT, created_at TEXT NOT NULL,
 UNIQUE(binding_id, request_key), UNIQUE(binding_id,source_id,operation,args_json)
);

-- Only the human owner's history projection survives deletion of a PA binding.
CREATE TABLE IF NOT EXISTS pa_operation_history (
 message_id TEXT PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
 owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 card_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS pa_reconnect_attempts (
 binding_id TEXT NOT NULL REFERENCES personal_agent_bindings(binding_id) ON DELETE CASCADE,
 agent_id TEXT NOT NULL, source_id TEXT NOT NULL, profile_version INTEGER NOT NULL,
 node_id TEXT NOT NULL, verification_code TEXT NOT NULL, created_at TEXT NOT NULL,
 PRIMARY KEY(binding_id,agent_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS pa_interrupt_by_source ON pa_delegated_operations(binding_id,source_id)
  WHERE operation='work.interrupt_turn';
