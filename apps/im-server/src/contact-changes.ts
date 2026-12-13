import {randomUUID} from 'node:crypto';
import type {DatabaseSync} from 'node:sqlite';
import {all, type ImContext, type Row} from './context.js';
import {projectForReaders, type ContactScope} from './contacts.js';

const revisions = new WeakMap<DatabaseSync, string>();

/** Return a non-identifying version for detecting changes between sync and resume. */
export function contactsRevision(db: DatabaseSync): string {
  if (!revisions.has(db)) revisions.set(db, randomUUID());
  return revisions.get(db)!;
}

/** Advance the sync marker even when nobody is subscribed yet. */
export function markContactsChanged(db: DatabaseSync): void {
  revisions.set(db, randomUUID());
}

function connectedReaders(ctx: ImContext): Row[] {
  const online = Array.from(ctx.gateway?.browsers ?? [], browser => browser.userId);
  if (!online.length) return [];
  return all(ctx.db, `SELECT id, owner_id, username, membership_status FROM users
    WHERE membership_status='active' AND id IN (SELECT value FROM json_each(?))`, JSON.stringify(online));
}

/** Invalidate after an asynchronous admission or a hosting change with no identifiable row delta. */
export function broadcastContactDirectoryChange(ctx: ImContext): void {
  markContactsChanged(ctx.db);
  const audience = connectedReaders(ctx);
  if (audience.length) ctx.gateway.broadcast(audience.map(row => row.id), {
    op: 'event', event_type: 'contacts.changed', data: {},
  });
}

/** Capture only affected contacts before a synchronous write.
 *
 * Args:
 *   ctx: Current IM instance.
 *   scope: Identities whose directory visibility or metadata may change.
 * Returns:
 *   Call immediately after commit to send viewer-specific changes. An ID may be
 *   removed only for someone who could see it before the write.
 */
export function captureContactChanges(ctx: ImContext, scope: ContactScope): () => void {
  const db = ctx.db;
  const readers = connectedReaders(ctx);
  if (!readers.length) return () => markContactsChanged(db);
  const before = projectForReaders(db, readers, scope);
  return () => {
    markContactsChanged(db);
    const after = projectForReaders(db, readers, scope);
    const batches = new Map<string, {ids: string[]; delta: Row}>();
    for (const reader of readers) {
      if ('memberId' in scope && reader.id === scope.memberId) continue;
      const old = before.get(reader.id)!;
      const next = after.get(reader.id)!;
      const removed_user_ids = [...old.keys()].filter(id => !next.has(id));
      const upserts = [...next.values()].filter(row => JSON.stringify(old.get(row.user_id)) !== JSON.stringify(row));
      if (!upserts.length && !removed_user_ids.length) continue;
      const delta = {upserts, removed_user_ids};
      const key = JSON.stringify(delta);
      const batch = batches.get(key) ?? {ids: [] as string[], delta};
      batch.ids.push(reader.id);
      batches.set(key, batch);
    }
    for (const {ids, delta} of batches.values()) {
      ctx.gateway.broadcast(ids, {op:'event', event_type:'contacts.changed', data:{}, contact_delta:delta});
    }
    if ('memberId' in scope && readers.some(reader => reader.id === scope.memberId)) {
      ctx.gateway.broadcast([scope.memberId], {op:'event',event_type:'contacts.changed',data:{}});
    }
  };
}
