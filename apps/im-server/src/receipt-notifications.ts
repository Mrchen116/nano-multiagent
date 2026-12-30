import { all, one, prepared, transaction, type ImContext, type Row } from './context.js';
import { conversationReaderIds } from './conversation-access.js';

// Keep the existing immediate path for small conversations. The membership
// probe stops at the threshold, regardless of the size of the group.
const BATCH_AT = 16;
const WINDOW_MS = 200;
const MAX_CHATS_PER_TICK = 32;

/** Coalesce invalidations, never individual receipt facts or read watermarks. */
export class ReceiptNotifications {
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;

  constructor(private readonly ctx: ImContext) {}

  /** Recover a committed batch left behind by shutdown or a crash. */
  start(): void {
    this.running = true;
    if (one(this.ctx.db, 'SELECT 1 FROM pending_receipt_notifications LIMIT 1')) this.schedule();
  }

  /** Leave unflushed batches durable for the next server. */
  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Commit a receipt mutation together with its immediate event or durable invalidation.
   *
   * Args:
   *   change: Synchronous transaction body returning only changed message IDs.
   */
  update(change: () => Row[]): void {
    const publish = transaction(this.ctx.db, () => this.stage(change));
    publish();
  }

  /** Stage in the caller's transaction. Start timers and publish only after durable commit. */
  stage(change: () => Row[]): () => void {
    const { db, messaging } = this.ctx;
    let queued = false;
    const changes = change();
    if (!changes.length) return () => {};
    const chats = all(db, `
      SELECT conversation_id, json_group_array(DISTINCT sender_user_id) AS authors
      FROM messages WHERE id IN (SELECT value FROM json_each(?))
      GROUP BY conversation_id
    `, JSON.stringify(changes.map(row => row.message_id)));
    const immediate: ReturnType<typeof messaging.event>[] = [];
    for (const { conversation_id: id, authors } of chats) {
      if (one(db, 'SELECT 1 FROM conversation_participants WHERE conversation_id=? LIMIT 1 OFFSET ?', id, BATCH_AT - 1)) {
        prepared(db, `INSERT OR IGNORE INTO pending_receipt_notifications(conversation_id,sender_user_id)
          SELECT ?, value FROM json_each(?)`).run(id, authors);
        queued = true;
      } else {
        immediate.push(messaging.event(id, null, 'message.receipts_changed', {}, 'completed', false));
      }
    }
    return () => {
      if (queued) this.schedule();
      for (const frame of immediate) messaging.publishCommitted(frame);
    };
  }

  private schedule(delay = WINDOW_MS): void {
    // Do not reset the timer on each ACK: busy groups still need a bounded window.
    if (!this.running || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      try {
        this.flush();
      } catch (error) {
        console.error('[im] receipt notification flush failed', error);
        this.schedule(1000);
      }
    }, delay);
    this.timer.unref();
  }

  private flush(): void {
    const { db, messaging, gateway } = this.ctx;
    const chats = all(db, `SELECT DISTINCT conversation_id FROM pending_receipt_notifications
      ORDER BY rowid LIMIT ?`, MAX_CHATS_PER_TICK);
    for (const { conversation_id: id } of chats) {
      const { authors, frame } = transaction(db, () => {
        const rows = all(db, 'DELETE FROM pending_receipt_notifications WHERE conversation_id=? RETURNING sender_user_id', id);
        // A reconnect also uses this detail-free event to repair the viewer's
        // unread badge if a live-only conversation.read was missed.
        const frame = messaging.event(id, null, 'message.receipts_changed', {}, 'completed', false);
        return { authors: new Set<string>(rows.map(row => row.sender_user_id)), frame };
      });
      // A queued author can leave the group before the timer fires. The gateway
      // also rechecks each live session before sending the hint to its devices.
      const readers = conversationReaderIds(db, id, authors);
      if (readers.length) gateway.broadcast(readers, frame);
    }
    if (chats.length === MAX_CHATS_PER_TICK) this.schedule(0);
  }
}
