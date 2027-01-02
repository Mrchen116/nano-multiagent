import type { DatabaseSync } from 'node:sqlite';
import type { ProtocolFrame } from '@nano/channels';
import { coalesceEventSourceStatusPayload } from './event-source-types.js';

export interface OutboxRelay {
  readonly ready: boolean;
  request(type: string, payload: Record<string, unknown>): Promise<ProtocolFrame>;
}

/** Durable SQLite outbox for event-source frames with in-flight-safe status coalescing. */
export class EventSourceOutbox {
  private flushing?: Promise<void>;
  private inFlightSeq?: number;

  constructor(
    private readonly db: DatabaseSync,
    private readonly options: {
      nodeId: string;
      relay: OutboxRelay;
      isActive(): boolean;
      onError(error: unknown): void;
    },
  ) {}

  enqueue(type: string, payload: Record<string, unknown>): void {
    if (!this.options.isActive()) return;
    let nextPayload = payload;
    if (type === 'event_source.status' && typeof payload.source_id === 'string') {
      const existing = (this.inFlightSeq === undefined
        ? this.db
          .prepare("SELECT seq, payload FROM outbox WHERE type='event_source.status' AND json_extract(payload,'$.source_id')=? ORDER BY seq ASC")
          .all(payload.source_id)
        : this.db
          .prepare("SELECT seq, payload FROM outbox WHERE type='event_source.status' AND json_extract(payload,'$.source_id')=? AND seq!=? ORDER BY seq ASC")
          .all(payload.source_id, this.inFlightSeq)) as { seq: number; payload: string }[];
      if (existing.length > 0) {
        nextPayload = coalesceEventSourceStatusPayload(payload, existing);
        const del = this.db.prepare('DELETE FROM outbox WHERE seq=?');
        for (const row of existing) del.run(row.seq);
      }
    }
    this.db.prepare('INSERT INTO outbox(type, payload) VALUES(?,?)').run(type, JSON.stringify(nextPayload));
  }

  deleteForSource(sourceId: string): void {
    this.db.prepare("DELETE FROM outbox WHERE json_extract(payload,'$.source_id')=?").run(sourceId);
  }

  clear(): void {
    this.db.prepare('DELETE FROM outbox').run();
  }

  async flush(): Promise<void> {
    if (!this.options.isActive() || !this.options.relay.ready) return;
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      while (this.options.isActive() && this.options.relay.ready) {
        const row = this.db.prepare('SELECT seq, type, payload FROM outbox ORDER BY seq ASC LIMIT 1').get() as
          | { seq: number; type: string; payload: string }
          | undefined;
        if (!row) break;
        this.inFlightSeq = row.seq;
        try {
          await this.options.relay.request(row.type, {
            node_id: this.options.nodeId,
            ...(JSON.parse(row.payload) as Record<string, unknown>),
          });
          this.db.prepare('DELETE FROM outbox WHERE seq=?').run(row.seq);
        } catch (error) {
          this.options.onError(error);
          break;
        } finally {
          this.inFlightSeq = undefined;
        }
      }
    })().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }
}
