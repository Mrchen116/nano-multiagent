import { failWorkSync } from './work-sync-error.js';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, fsyncSync, mkdirSync, mkdtempSync, openSync, readdirSync } from 'node:fs';
import { open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { workSyncLimits as limits, workSyncHttp, workRedactedType, type WorkRedactionManifest, type WorkReadyCut, type WorkSyncCursor, workObject } from '@nano/product-contracts';
import { WORK_STORAGE_BOUNDS } from '@nano/product-contracts/work-payload-bounds';
import { all, one, transaction, type ImContext, type Row } from './context.js';
import type { RuntimeIdentity } from './identity.js';
import { jsonRouteOptions } from './json-response.js';
import { readWorkBatch } from './work.js';
import type { Connection } from './gateway.js';
import { pruneWorkSyncRedactions, workEventIdentityHash, workRedaction } from './work-records.js';

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const integer = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;
const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const activeUploads = new WeakMap<DatabaseSync, Map<string, Promise<void>>>();
const workSyncDirectories = new WeakMap<DatabaseSync, string>();

/** Return the active work-sync staging directory associated with `db`, if initialized. */
export function getWorkSyncDirectory(db: DatabaseSync): string | undefined {
  return workSyncDirectories.get(db);
}

/** Authenticate the current durable machine binding independently of WebSocket state. */
export function authenticateWorkSync(ctx: ImContext, request: FastifyRequest): RuntimeIdentity {
  const token = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? '')?.[1];
  const identity = token ? ctx.identity.authenticateRuntime(token) : null;
  if (!identity) failWorkSync(401, 'invalid_runtime_token');
  return identity;
}

/** Persist exact redaction receipts before the Node replaces any journal bodies.
 * Args:
 *   ctx: Center database and staging directory owner.
 *   identity: Current authenticated Node binding.
 *   operation: Agent and deletion operation already authorized by the caller.
 *   manifest: Positions selected from the target Agent's durable Node journal.
 */
export async function registerWorkRedactions(
  ctx: ImContext, identity: RuntimeIdentity, operation: { agent_id: string; operation_id: string }, manifest: WorkRedactionManifest,
): Promise<void> {
  const { db } = ctx, { node_id: node, owner_id: owner, node_epoch: epoch } = identity;
  if (!workObject(manifest)) failWorkSync(400, 'invalid_work_redactions');
  const { journal_id: journal, entries } = manifest;
  if (typeof journal !== 'string' || !journal || journal.length > 200 || !Array.isArray(entries)) failWorkSync(400, 'invalid_work_redactions');
  if (!one(db, 'SELECT 1 FROM node_binding_state WHERE node_id=? AND owner_id=? AND node_epoch=? AND runtime_token_hash IS NOT NULL', node, owner, epoch))
    failWorkSync(403, 'node_not_registered');

  const staged = transaction(db, () => {
    const files = new Set<string>();
    // Separate indexed lookups so the OR cannot scan all receipts for this journal.
    const findUploads = db.prepare(`SELECT id,owner_id,seq,event_id FROM work_sync_uploads
      WHERE node_id=? AND journal_id=? AND seq=?
      UNION ALL SELECT id,owner_id,seq,event_id FROM work_sync_uploads
      WHERE node_id=? AND journal_id=? AND event_id=? AND seq<>?`);
    for (const entry of entries) {
      if (!entry || !integer(entry.seq) || entry.seq < 1 || typeof entry.event_id !== 'string' || !entry.event_id)
        failWorkSync(400, 'invalid_work_redactions');
      const { seq, event_id: event } = entry;
      const matches = (row: Row) => row.node_id === node && row.journal_id === journal && row.seq === seq && row.event_id === event;
      const redactions = all(db, 'SELECT * FROM work_sync_redactions WHERE (node_id=? AND journal_id=? AND seq=?) OR event_id=?', node, journal, seq, event);
      if (redactions.some(row => !matches(row) || row.root_agent_id !== operation.agent_id || row.operation_id !== operation.operation_id))
        failWorkSync(409, 'event_identity_conflict');
      const committed = all(db, 'SELECT node_id,journal_id,seq,event_id,root_agent_id FROM agent_work_events WHERE (node_id=? AND journal_id=? AND seq=?) OR event_id=?', node, journal, seq, event);
      if (committed.some(row => !matches(row) || row.root_agent_id !== operation.agent_id)) failWorkSync(409, 'event_identity_conflict');
      const uploads = findUploads.all(node, journal, seq, node, journal, event, seq) as Row[];
      if (uploads.some(row => row.seq !== seq || row.event_id !== event || row.owner_id !== owner)) failWorkSync(409, 'event_identity_conflict');

      db.prepare('INSERT OR IGNORE INTO work_sync_redactions VALUES(?,?,?,?,?,?)').run(node, journal, seq, event, operation.agent_id, operation.operation_id);
      db.prepare('DELETE FROM work_sync_identities WHERE node_id=? AND journal_id=? AND seq=?').run(node, journal, seq);
      for (const upload of uploads) {
        // Release the pending slot immediately but retain the file identity for retries.
        db.prepare('UPDATE work_sync_uploads SET committed=1 WHERE id=?').run(upload.id);
        files.add(upload.id);
      }
    }
    return files;
  });
  const directory = workSyncDirectories.get(db) ?? (ctx.dbPath === ':memory:' ? undefined : `${ctx.dbPath}.work-sync`);
  for (const id of staged) {
    // A concurrent PUT may still have this file open. Its next persistence check sees the receipt.
    await activeUploads.get(db)?.get(id);
    if (directory) await rm(join(directory, id), { recursive: true, force: true });
    db.prepare('DELETE FROM work_sync_parts WHERE upload_id=?').run(id);
    db.prepare('DELETE FROM work_sync_uploads WHERE id=?').run(id);
  }
}

/** Register bounded machine-only uploads into the existing atomic Work projection.
 *
 * Args:
 *   app: Center serving these three routes with the exact workSync auth flag.
 *   ctx: Existing center database and Work owner; no second event projection is created.
 */
export function registerWorkSyncRoutes(app: FastifyInstance, ctx: ImContext): void {
  const db = ctx.db;
  const ephemeralDirectory = ctx.dbPath === ':memory:';
  const directory = ephemeralDirectory
    ? mkdtempSync(join(tmpdir(), 'nano-im-work-sync-'))
    : `${ctx.dbPath}.work-sync`;
  workSyncDirectories.set(db, directory);
  if (!ephemeralDirectory) mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (process.platform !== 'win32') {
    const parent = openSync(dirname(directory), 'r');
    try { fsyncSync(parent); } finally { closeSync(parent); }
  }
  db.exec(`CREATE TABLE IF NOT EXISTS work_sync_uploads (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, node_id TEXT NOT NULL, node_epoch INTEGER NOT NULL,
    journal_id TEXT NOT NULL, seq INTEGER NOT NULL, event_id TEXT NOT NULL, sha256 TEXT NOT NULL,
    total_bytes INTEGER NOT NULL, total_parts INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    committed INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX IF NOT EXISTS work_sync_one_pending ON work_sync_uploads(node_id) WHERE committed=0;
    CREATE INDEX IF NOT EXISTS work_sync_event ON work_sync_uploads(node_id,journal_id,seq);
    CREATE INDEX IF NOT EXISTS work_sync_upload_event_id ON work_sync_uploads(node_id,journal_id,event_id);
    CREATE TABLE IF NOT EXISTS work_sync_parts (
      upload_id TEXT NOT NULL REFERENCES work_sync_uploads(id) ON DELETE CASCADE,
      part INTEGER NOT NULL, sha256 TEXT NOT NULL, PRIMARY KEY(upload_id,part));
    CREATE TABLE IF NOT EXISTS work_sync_identities (
      node_id TEXT NOT NULL, journal_id TEXT NOT NULL, seq INTEGER NOT NULL,
      event_id TEXT NOT NULL, identity_sha256 TEXT NOT NULL, was_skeleton INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(node_id,journal_id,seq));
    DROP TRIGGER IF EXISTS work_sync_commit_insert;
    DROP TRIGGER IF EXISTS work_sync_commit_update;
    CREATE TRIGGER work_sync_commit_insert AFTER INSERT ON agent_work_journals BEGIN
      UPDATE work_sync_uploads SET committed=1 WHERE id=(SELECT id FROM work_sync_uploads WHERE node_id=NEW.node_id AND committed=0) AND journal_id=NEW.journal_id AND seq<=NEW.through_seq;
    END;
    CREATE TRIGGER work_sync_commit_update AFTER UPDATE OF through_seq ON agent_work_journals BEGIN
      UPDATE work_sync_uploads SET committed=1 WHERE id=(SELECT id FROM work_sync_uploads WHERE node_id=NEW.node_id AND committed=0) AND journal_id=NEW.journal_id AND seq<=NEW.through_seq;
    END;`);
  let active = 0;
  const uploadsInFlight = new Map<string, Promise<void>>();
  activeUploads.set(db, uploadsInFlight);
  const activeNodes = new Set<string>(), leases = new WeakMap<FastifyRequest, string>(), handlers = new WeakSet<FastifyRequest>();
  const connections = new WeakMap<FastifyRequest, Connection>();
  const declarations = new WeakMap<FastifyRequest, { journal: string; produced: number; pending: boolean; readyAgents?: Map<string, WorkReadyCut> }>();
  const removals = new Set<Promise<void>>();
  const removeFiles = (id: string) => {
    const removal = rm(join(directory, id), { recursive: true, force: true }).catch(error => app.log.error(error));
    removals.add(removal); void removal.finally(() => removals.delete(removal));
  };
  const cleanup = () => {
    const abandoned = all(db, `SELECT u.* FROM work_sync_uploads u WHERE u.committed=0 AND
      (u.updated_at<? OR NOT EXISTS (SELECT 1 FROM node_binding_state b JOIN nodes n ON n.node_id=b.node_id AND n.owner_id=b.owner_id
       JOIN users a ON a.owner_id=b.owner_id AND a.membership_status='active'
       WHERE b.node_id=u.node_id AND b.owner_id=u.owner_id AND b.node_epoch=u.node_epoch AND b.runtime_token_hash IS NOT NULL))`, Date.now() - limits.partialTtlMs);
    for (const row of abandoned) {
      db.prepare('DELETE FROM work_sync_parts WHERE upload_id=?').run(row.id);
      db.prepare('DELETE FROM work_sync_uploads WHERE id=?').run(row.id);
      removeFiles(row.id);
    }
    // Drive cleanup from staged bytes, not the cumulative immutable receipts.
    for (const row of all(db, `SELECT u.id FROM (SELECT DISTINCT upload_id FROM work_sync_parts) p
      CROSS JOIN work_sync_uploads u ON u.id=p.upload_id
      WHERE u.committed=1 AND NOT EXISTS (SELECT 1 FROM work_sync_redactions r WHERE r.node_id=u.node_id AND r.journal_id=u.journal_id AND r.seq=u.seq)`)) {
      // Keep the small immutable hash receipt after deleting the unconfirmed bytes.
      db.prepare('DELETE FROM work_sync_parts WHERE upload_id=?').run(row.id);
      removeFiles(row.id);
    }
  };
  cleanup();
  const pendingIds = new Set(all(db, 'SELECT id FROM work_sync_uploads WHERE committed=0').map(row => row.id));
  for (const entry of readdirSync(directory)) if (!pendingIds.has(entry)) removeFiles(entry);
  app.addHook('onClose', async () => {
    await Promise.all(removals);
    if (ephemeralDirectory) {
      await rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  });

  const through = (node: string, journal: string): number => one(db,
    'SELECT through_seq FROM agent_work_journals WHERE node_id=? AND journal_id=?', node, journal)?.through_seq ?? 0;
  const cursor = (identity: RuntimeIdentity, journal: string): WorkSyncCursor => {
    const seq = through(identity.node_id, journal);
    const pending = one(db, 'SELECT * FROM work_sync_uploads WHERE node_id=? AND owner_id=? AND node_epoch=? AND journal_id=? AND committed=0',
      identity.node_id, identity.owner_id, identity.node_epoch, journal);
    return { through_seq: seq, expected_seq: seq + 1, ...(pending ? { pending_event: {
      seq: pending.seq, event_id: pending.event_id, sha256: pending.sha256, total_parts: pending.total_parts,
      received_parts: all(db, 'SELECT part FROM work_sync_parts WHERE upload_id=? ORDER BY part', pending.id).map(row => row.part),
    } } : {}) };
  };
  const scope = (request: FastifyRequest) => {
    const identity = authenticateWorkSync(ctx, request), p = request.params as Row, journal = p.journal_id;
    if (typeof journal !== 'string' || !journal.length || journal.length > 200) failWorkSync(400, 'invalid_journal');
    const body = request.body as Row | undefined;
    if (body && ['node_id', 'owner_id', 'node_epoch'].some(key => key in body)) failWorkSync(400, 'invalid_arguments');
    const produced = request.headers['x-work-produced-seq'], pending = request.headers['x-work-processing-pending'];
    if (produced !== undefined || pending !== undefined) {
      if (typeof produced !== 'string' || !/^\d+$/.test(produced) || !integer(Number(produced)) || typeof pending !== 'string' || !['true', 'false'].includes(pending)) failWorkSync(400, 'invalid_work_progress');
      const scoped = request.headers['x-work-ready-agents'];
      let readyAgents: Map<string, WorkReadyCut> | undefined;
      if (scoped !== undefined) {
        if (typeof scoped !== 'string' || scoped.length > 8192) failWorkSync(400, 'invalid_work_progress');
        let values: unknown;
        try { values = JSON.parse(Buffer.from(scoped, 'base64url').toString('utf8')); }
        catch { failWorkSync(400, 'invalid_work_progress'); }
        if (!workObject(values)) failWorkSync(400, 'invalid_work_progress');
        readyAgents = new Map();
        for (const [agent, cut] of Object.entries(values)) {
          const seq = workObject(cut) ? cut.main : cut;
          if (!agent || !integer(seq) || seq > Number(produced)) failWorkSync(400, 'invalid_work_progress');
          readyAgents.set(agent, workObject(cut) ? {main: seq} : seq);
        }
      }
      declarations.set(request, { journal, produced: Number(produced), pending: pending === 'true', readyAgents });
    }
    return { identity, journal };
  };
  const release = (request: FastifyRequest) => {
    const node = leases.get(request);
    if (node !== undefined) { leases.delete(request); activeNodes.delete(node); active--; }
  };
  app.addHook('onRequestAbort', async request => { if (!handlers.has(request)) release(request); });
  const serve = (handler: (request: FastifyRequest) => Promise<{through_seq: number}>) => async (request: FastifyRequest) => {
    handlers.add(request);
    try {
      const result = await handler(request), connection = connections.get(request), report = declarations.get(request);
      if (connection && report) ctx.gateway.work.reportProgress(connection, report, result.through_seq);
      return result;
    } finally { handlers.delete(request); release(request); }
  };
  const options = {
    config: { workSync: true }, bodyLimit: limits.requestMaxBytes,
    onRequest: async (request: FastifyRequest) => {
      const identity = authenticateWorkSync(ctx, request);
      const connection = ctx.gateway.nodes.get(identity.node_id);
      if (connection?.owner_id === identity.owner_id && connection.node_epoch === identity.node_epoch) connections.set(request, connection);
      if (active >= limits.globalConcurrency || activeNodes.has(identity.node_id))
        failWorkSync(429, 'work_sync_busy');
      active++; activeNodes.add(identity.node_id); leases.set(request, identity.node_id); cleanup();
      await Promise.all(removals);
    },
    onResponse: async (request: FastifyRequest) => { release(request); },
  };
  app.route({ ...options, ...jsonRouteOptions(workSyncHttp.cursor), handler: serve(async request => { const { identity, journal } = scope(request); return cursor(identity, journal); }) });
  app.route({ ...options, ...jsonRouteOptions(workSyncHttp.append), handler: serve(async request => {
    const { identity, journal } = scope(request);
    const payload = readWorkBatch({...(workObject(request.body) ? request.body : {}), journal_id: journal});
    for (const event of payload.events) {
      if (workRedaction(db, identity.node_id, journal, event.seq, event.event_id, event.root_agent_id)) continue;
      const idHash = workEventIdentityHash(event);
      const idReceipt = one(db, 'SELECT event_id,identity_sha256 FROM work_sync_identities WHERE node_id=? AND journal_id=? AND seq=?', identity.node_id, journal, event.seq);
      if (idReceipt) {
        if (idReceipt.event_id !== event.event_id || idReceipt.identity_sha256 !== idHash) failWorkSync(409, 'event_identity_conflict');
        continue;
      }
      const receipt = one(db, 'SELECT event_id,sha256 FROM work_sync_uploads WHERE node_id=? AND journal_id=? AND seq=? LIMIT 1', identity.node_id, journal, event.seq);
      if (receipt) {
        if (receipt.event_id !== event.event_id) failWorkSync(409, 'event_identity_conflict');
        if (receipt.sha256 !== hash(JSON.stringify(event))) {
          // Allow seamless full<->skeleton retry if the committed event's content fingerprint matches.
          const committedEvent = one(db, 'SELECT payload,identity_sha256 FROM agent_work_events WHERE node_id=? AND journal_id=? AND seq=?', identity.node_id, journal, event.seq);
          const committedHash = committedEvent
            ? (committedEvent.identity_sha256 ?? hash(String(committedEvent.payload)))
            : null;
          if (!committedHash || committedHash !== idHash) failWorkSync(409, 'event_identity_conflict');
        }
      }
    }
    const result = ctx.gateway.work.append(identity.node_id, { ...payload, journal_id: journal }, true, connections.get(request));
    // Hash receipts keep chunk and batch retries on the same immutable event identity.
    transaction(db, () => {
      for (const event of payload.events.filter((event) => event.seq <= result.through_seq)) {
        if (workRedaction(db, identity.node_id, journal, event.seq, event.event_id, event.root_agent_id)) continue;
        const raw = JSON.stringify(event), digest = hash(raw), idHash = workEventIdentityHash(event);
        const id = hash(JSON.stringify([identity.owner_id, identity.node_id, identity.node_epoch, journal, event.seq, event.event_id, digest]));
        db.prepare('INSERT OR IGNORE INTO work_sync_uploads VALUES(?,?,?,?,?,?,?,?,?,?,?,1)').run(id, identity.owner_id, identity.node_id, identity.node_epoch,
          journal, event.seq, event.event_id, digest, Buffer.byteLength(raw), Math.ceil(Buffer.byteLength(raw) / limits.chunkBytes), Date.now());
        db.prepare('INSERT OR IGNORE INTO work_sync_identities(node_id,journal_id,seq,event_id,identity_sha256,was_skeleton) VALUES(?,?,?,?,?,?)')
          .run(identity.node_id, journal, event.seq, event.event_id, idHash, event.skeleton === true ? 1 : 0);
      }
      const pruneFloor = result.through_seq - WORK_STORAGE_BOUNDS.imWorkSyncReceiptsKeep;
      if (pruneFloor > 0) {
        db.prepare('DELETE FROM work_sync_uploads WHERE node_id=? AND journal_id=? AND committed=1 AND seq<=?').run(identity.node_id, journal, pruneFloor);
        db.prepare('DELETE FROM work_sync_identities WHERE node_id=? AND journal_id=? AND seq<=?').run(identity.node_id, journal, pruneFloor);
        pruneWorkSyncRedactions(db, { nodeId: identity.node_id, journalId: journal, throughSeq: result.through_seq });
      }
    });
    cleanup(); await new Promise<void>(resolve => setImmediate(resolve));
    return result;
  }) });
  app.route({ ...options, ...jsonRouteOptions(workSyncHttp.uploadPart), handler: serve(async request => {
    const { identity, journal } = scope(request), p = request.params as Row;
    const parsed = workSyncHttp.uploadPart.bodySchema.safeParse(request.body);
    if (!parsed.success) failWorkSync(400, 'invalid_part');
    const seq = Number(p.seq), part = Number(p.part), payload = parsed.data;
    if (!integer(seq) || seq < 1 || !integer(part) || !payload || typeof payload.event_id !== 'string' || !payload.event_id.length || payload.event_id.length > 300 ||
      !sha256(payload.sha256) || !sha256(payload.part_sha256) || !integer(payload.total_bytes) || payload.total_bytes < 1 || !integer(payload.total_parts)) failWorkSync(400, 'invalid_part');
    if (payload.total_bytes > limits.eventMaxBytes) failWorkSync(413, 'event_too_large');
    if (payload.total_parts !== Math.ceil(payload.total_bytes / limits.chunkBytes) || part >= payload.total_parts ||
      typeof payload.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.data)) failWorkSync(400, 'invalid_part');
    const bytes = Buffer.from(payload.data, 'base64');
    const size = Math.min(limits.chunkBytes, payload.total_bytes - part * limits.chunkBytes);
    if (bytes.length !== size || hash(bytes) !== payload.part_sha256) failWorkSync(400, 'part_hash_mismatch');
    const currentBinding = () => {
      const current = authenticateWorkSync(ctx, request);
      if (current.owner_id !== identity.owner_id || current.node_id !== identity.node_id || current.node_epoch !== identity.node_epoch) failWorkSync(401, 'invalid_runtime_token');
    };
    const redacted = (): WorkSyncCursor | undefined => {
      const root = workRedaction(db, identity.node_id, journal, seq, payload.event_id);
      if (!root) return;
      currentBinding();
      ctx.gateway.work.append(identity.node_id, { journal_id: journal, from_seq: seq, events: [{
        seq, event_id: payload.event_id, root_agent_id: root, session_id: 'redacted', type: workRedactedType, payload: {},
      }] }, true);
      return cursor(identity, journal);
    };
    const removed = redacted();
    if (removed) return removed;
    const committed = one(db, 'SELECT * FROM work_sync_uploads WHERE node_id=? AND journal_id=? AND seq=? AND committed=1 LIMIT 1', identity.node_id, journal, seq);
    if (committed) {
      if (committed.event_id !== payload.event_id) failWorkSync(409, 'event_identity_conflict');
      const idRow = one(db, 'SELECT was_skeleton FROM work_sync_identities WHERE node_id=? AND journal_id=? AND seq=?', identity.node_id, journal, seq);
      // A previously skeleton-committed event may be retried as a full chunked upload when edgeRelay is off.
      if (idRow?.was_skeleton === 1) return cursor(identity, journal);
      if (committed.sha256 !== payload.sha256 || committed.total_bytes !== payload.total_bytes || committed.total_parts !== payload.total_parts)
        failWorkSync(409, 'event_identity_conflict');
      return cursor(identity, journal);
    }
    const previous = through(identity.node_id, journal);
    if (seq > previous + 1) return cursor(identity, journal);
    if (seq <= previous) {
      const event = one(db, 'SELECT event_id FROM agent_work_events WHERE node_id=? AND journal_id=? AND seq=?', identity.node_id, journal, seq);
      if (event && event.event_id !== payload.event_id) failWorkSync(409, 'event_identity_conflict');
      const idReceipt = one(db, 'SELECT event_id FROM work_sync_identities WHERE node_id=? AND journal_id=? AND seq=?', identity.node_id, journal, seq);
      if (idReceipt && idReceipt.event_id !== payload.event_id) failWorkSync(409, 'event_identity_conflict');
      return cursor(identity, journal);
    }
    const id = hash(JSON.stringify([identity.owner_id, identity.node_id, identity.node_epoch, journal, seq, payload.event_id, payload.sha256]));
    let upload = one(db, 'SELECT * FROM work_sync_uploads WHERE node_id=? AND committed=0', identity.node_id);
    if (upload && upload.journal_id !== journal) {
      // A node moves to a new journal_id only after rolling over past the old journal
      // (floor prune or 400/403 quarantine); clear the orphaned partial so healthy uploads are not wedged with 409 for 24h.
      db.prepare('DELETE FROM work_sync_parts WHERE upload_id=?').run(upload.id);
      db.prepare('DELETE FROM work_sync_uploads WHERE id=?').run(upload.id);
      removeFiles(upload.id);
      upload = undefined;
    }
    if (upload && (upload.id !== id || upload.total_bytes !== payload.total_bytes || upload.total_parts !== payload.total_parts)) failWorkSync(409, 'event_identity_conflict');
    if (!upload) {
      const reserved = one(db, 'SELECT coalesce(sum(total_bytes),0) bytes FROM work_sync_uploads WHERE committed=0')!.bytes;
      if (payload.total_bytes > limits.nodeStagingBytes || reserved + payload.total_bytes > limits.globalStagingBytes)
        failWorkSync(429, 'work_sync_quota');
      db.prepare('INSERT INTO work_sync_uploads VALUES(?,?,?,?,?,?,?,?,?,?,?,0)').run(id, identity.owner_id, identity.node_id, identity.node_epoch,
        journal, seq, payload.event_id, payload.sha256, payload.total_bytes, payload.total_parts, Date.now());
      upload = { id, ...payload };
    }
    let finish!: () => void;
    uploadsInFlight.set(id, new Promise<void>(resolve => { finish = resolve; }));
    try {
      const old = one(db, 'SELECT sha256 FROM work_sync_parts WHERE upload_id=? AND part=?', id, part);
      if (old && old.sha256 !== payload.part_sha256) failWorkSync(409, 'part_identity_conflict');
      if (!old) {
        const folder = join(directory, id); mkdirSync(folder, { recursive: true, mode: 0o700 });
        if (process.platform !== 'win32') {
          const directoryHandle = await open(directory, 'r');
          try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
        }
        const file = await open(join(folder, String(part)), 'w', 0o600);
        try {
          await file.writeFile(bytes);
          try {
            await file.sync();
          } catch (syncError) {
            const code = (syncError as NodeJS.ErrnoException).code;
            if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EACCES')) throw syncError;
          }
        } finally { await file.close(); }
        if (process.platform !== 'win32') {
          const folderHandle = await open(folder, 'r');
          try { await folderHandle.sync(); } finally { await folderHandle.close(); }
        }
        const removed = redacted();
        if (removed) return removed;
        // A disk-full error above never creates a durable part receipt.
        db.prepare('INSERT INTO work_sync_parts VALUES(?,?,?)').run(id, part, payload.part_sha256);
        db.prepare('UPDATE work_sync_uploads SET updated_at=? WHERE id=?').run(Date.now(), id);
      }
      const count = one(db, 'SELECT count(*) count FROM work_sync_parts WHERE upload_id=?', id)!.count;
      if (count === payload.total_parts) {
        const digest = createHash('sha256'), raw = Buffer.allocUnsafe(payload.total_bytes);
        let offset = 0;
        for (let index = 0; index < payload.total_parts; index++) {
          for await (const block of createReadStream(join(directory, id, String(index)))) {
            const chunk = block as Buffer; digest.update(chunk); chunk.copy(raw, offset); offset += chunk.length;
          }
        }
        const removed = redacted();
        if (removed) return removed;
        if (offset !== payload.total_bytes || digest.digest('hex') !== payload.sha256) failWorkSync(400, 'event_hash_mismatch');
        let event: unknown;
        try { event = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { failWorkSync(400, 'invalid_event'); }
        if (!workObject(event) || event.seq !== seq || event.event_id !== payload.event_id) failWorkSync(409, 'event_identity_conflict');
        currentBinding();
        const committedAck = ctx.gateway.work.append(identity.node_id, { journal_id: journal, from_seq: seq, events: [event] }, true, connections.get(request));
        transaction(db, () => {
          const idHash = workEventIdentityHash(event as { payload: Record<string, unknown>; content_sha256?: string });
          db.prepare('INSERT OR IGNORE INTO work_sync_identities(node_id,journal_id,seq,event_id,identity_sha256,was_skeleton) VALUES(?,?,?,?,?,0)')
            .run(identity.node_id, journal, seq, payload.event_id, idHash);
          const pruneFloor = committedAck.through_seq - WORK_STORAGE_BOUNDS.imWorkSyncReceiptsKeep;
          if (pruneFloor > 0) {
            db.prepare('DELETE FROM work_sync_uploads WHERE node_id=? AND journal_id=? AND committed=1 AND seq<=?').run(identity.node_id, journal, pruneFloor);
            db.prepare('DELETE FROM work_sync_identities WHERE node_id=? AND journal_id=? AND seq<=?').run(identity.node_id, journal, pruneFloor);
            pruneWorkSyncRedactions(db, { nodeId: identity.node_id, journalId: journal, throughSeq: committedAck.through_seq });
          }
        });
        cleanup();
      }
      return cursor(identity, journal);
    } finally {
      uploadsInFlight.delete(id);
      finish();
    }
  }) });
}
