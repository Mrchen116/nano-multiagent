import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { MainAgentRuntime } from '@nano/product-contracts';
import type { HandoffSnapshotProvider } from './cli-main-runtime.js';

/** Hard byte ceiling for each per-conversation hot-switch handoff snapshot (8 KiB). */
export const MAX_HANDOFF_SNAPSHOT_BYTES = 8 * 1024;

export interface HandoffSnapshotRecord {
  agentId: string;
  conversationId: string;
  fromRuntime: MainAgentRuntime;
  toRuntime: MainAgentRuntime;
  content: string;
  createdAt: string;
}

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, 'utf8');
  if (buf.byteLength <= maxBytes) return text;
  const suffix = '\n...[handoff truncated to 8 KiB]';
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  let end = budget;
  // Walk back past UTF-8 continuation bytes (10xxxxxx) to avoid splitting a multi-byte char.
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8') + suffix;
}

/**
 * Node-owned per-`(agent_id, conversation_id)` hot-switch handoff snapshot store
 * (`<nodeStateDir>/handoffs.sqlite3`), shared by DSH and external CLI partitions.
 *
 * Isolates every conversation (Global/PA `global:<agentId>`, SingleThread per DM/group)
 * strictly by `(agent_id, conversation_id)` so multi-chat SingleThread agents can never
 * leak one private conversation's context into another during `CLI <-> CLI` or `DSH <-> CLI`
 * hot runtime switches.
 */
export class RuntimeHandoffStore implements HandoffSnapshotProvider {
  readonly dbPath: string;
  private readonly db: DatabaseSync;

  constructor(nodeStateDir: string) {
    this.dbPath = join(nodeStateDir, 'handoffs.sqlite3');
    mkdirSync(dirname(this.dbPath), { recursive: true });
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = FULL;
      CREATE TABLE IF NOT EXISTS handoff_state (
        agent_id TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        from_runtime TEXT NOT NULL,
        to_runtime TEXT NOT NULL,
        snapshot_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY (agent_id, conversation_id)
      );
    `);
  }

  /** Save or replace a bounded (<= 8 KiB) handoff snapshot for `(agentId, conversationId)`. */
  save(record: Omit<HandoffSnapshotRecord, 'createdAt'> & { createdAt?: string }): HandoffSnapshotRecord {
    const bounded = truncateUtf8(record.content, MAX_HANDOFF_SNAPSHOT_BYTES);
    const createdAt = record.createdAt ?? new Date().toISOString();
    const payload = JSON.stringify({ content: bounded });
    this.db.prepare(`
      INSERT INTO handoff_state(agent_id, conversation_id, from_runtime, to_runtime, snapshot_json, created_at)
      VALUES(?, ?, ?, ?, ?, ?)
      ON CONFLICT(agent_id, conversation_id) DO UPDATE SET
        from_runtime = excluded.from_runtime,
        to_runtime = excluded.to_runtime,
        snapshot_json = excluded.snapshot_json,
        created_at = excluded.created_at
    `).run(record.agentId, record.conversationId, record.fromRuntime, record.toRuntime, payload, createdAt);
    return {
      agentId: record.agentId,
      conversationId: record.conversationId,
      fromRuntime: record.fromRuntime,
      toRuntime: record.toRuntime,
      content: bounded,
      createdAt,
    };
  }

  /** Inspect without consuming a pending snapshot for `(agentId, conversationId)`. */
  peek(agentId: string, conversationId: string): HandoffSnapshotRecord | null {
    const row = this.db.prepare(`
      SELECT agent_id, conversation_id, from_runtime, to_runtime, snapshot_json, created_at
      FROM handoff_state WHERE agent_id = ? AND conversation_id = ?
    `).get(agentId, conversationId) as {
      agent_id: string;
      conversation_id: string;
      from_runtime: MainAgentRuntime;
      to_runtime: MainAgentRuntime;
      snapshot_json: string;
      created_at: string;
    } | undefined;
    if (!row) return null;
    const parsed = JSON.parse(row.snapshot_json) as { content?: string };
    return {
      agentId: row.agent_id,
      conversationId: row.conversation_id,
      fromRuntime: row.from_runtime,
      toRuntime: row.to_runtime,
      content: String(parsed.content ?? ''),
      createdAt: row.created_at,
    };
  }

  /**
   * Atomically read and delete the one-time handoff snapshot for `(agentId, conversationId)`.
   * Implements `HandoffSnapshotProvider`.
   */
  consume(
    agentId: string,
    conversationId: string,
  ): { fromRuntime: string; toRuntime: string; content: string } | null {
    const found = this.peek(agentId, conversationId);
    if (!found) return null;
    this.db.prepare('DELETE FROM handoff_state WHERE agent_id = ? AND conversation_id = ?').run(agentId, conversationId);
    return {
      fromRuntime: found.fromRuntime,
      toRuntime: found.toRuntime,
      content: found.content,
    };
  }

  /** List all pending handoff conversation IDs for one agent. */
  listConversations(agentId: string): string[] {
    const rows = this.db.prepare('SELECT conversation_id FROM handoff_state WHERE agent_id = ?').all(agentId) as Array<{
      conversation_id: string;
    }>;
    return rows.map(r => r.conversation_id);
  }

  /** Permanently remove all handoff snapshots belonging to `agentId`. */
  purgeAgent(agentId: string): void {
    this.db.prepare('DELETE FROM handoff_state WHERE agent_id = ?').run(agentId);
  }

  close(): void {
    this.db.close();
  }
}
