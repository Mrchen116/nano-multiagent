import type { EventDeliveryAckFrame, EventDeliveryFrame } from '@nano/product-contracts';
import { lifecycleAllows } from './agent-lifecycle.js';
import { all, now, one, type ImContext } from './context.js';

const DRAIN_INTERVAL_MS = 250;
const IN_FLIGHT_RETRY_MS = 15_000;
const BATCH_LIMIT = 50;

/**
 * Drains durable `agent_event_deliveries` rows to connected Nodes with
 * lifecycle_revision validation and ACK-driven completion.
 */
export class EventDeliveryLoop {
  private readonly pending = new Map<string, { sent: Map<string, number>; full: boolean }>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running = false;

  constructor(private readonly ctx: ImContext) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    for (const nodeId of this.ctx.gateway.nodes.keys()) this.drain(nodeId);
  }

  stop(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.pending.clear();
  }

  private schedule(): void {
    if (!this.running || this.timer || !this.pending.size) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.drain();
      this.schedule();
    }, DRAIN_INTERVAL_MS);
    this.timer.unref();
  }

  /** A replacement connection can accept outstanding rows immediately. */
  onNodeConnected(nodeId: string): void {
    this.pending.delete(nodeId);
    this.drain(nodeId);
  }

  /** Enqueue and registration wake one node. Only active windows need compensation. */
  drain(targetNodeId?: string): void {
    if (targetNodeId !== undefined) {
      this.drainNode(targetNodeId);
      this.schedule();
      return;
    }
    const cutoff = Date.now() - IN_FLIGHT_RETRY_MS;
    for (const [nodeId, { sent, full }] of this.pending) {
      if (!this.ctx.gateway.nodes.has(nodeId)) {
        this.pending.delete(nodeId);
        continue;
      }
      if (![...sent.values()].some(at => at <= cutoff)) {
        if (!full) continue;
        // Cancellation releases slots without an ACK. With a backlog, check
        // only the window tail instead of reloading every in-flight payload.
        if (sent.size === BATCH_LIMIT) {
          const tail = one(this.ctx.db,
            "SELECT delivery_id FROM agent_event_deliveries WHERE node_id=? AND status='queued' ORDER BY created_at ASC LIMIT 1 OFFSET ?",
            nodeId, BATCH_LIMIT - 1);
          if (tail && sent.has(tail.delivery_id)) continue;
        }
      }
      this.drainNode(nodeId);
    }
  }

  private drainNode(nodeId: string): void {
    if (!this.ctx.gateway.nodes.has(nodeId)) return;
    const nowMs = Date.now();
    const rows = all(
      this.ctx.db,
      "SELECT * FROM agent_event_deliveries WHERE node_id=? AND status='queued' ORDER BY created_at ASC LIMIT ?",
      nodeId,
      BATCH_LIMIT + 1,
    );
    const full = rows.length > BATCH_LIMIT;
    if (full) rows.pop();
    // Source/Agent disable can remove rows without an ACK. Rebuild the window
    // from the durable queue so those rows cannot block the next delivery.
    const previous = this.pending.get(nodeId)?.sent;
    const sent = new Map<string, number>();
    for (const row of rows) {
      const deliveryId = String(row.delivery_id);
      const sentAt = previous?.get(deliveryId);
      if (sentAt !== undefined && nowMs - sentAt < IN_FLIGHT_RETRY_MS) {
        sent.set(deliveryId, sentAt);
        continue;
      }
      const agentId = String(row.agent_id);
      const sourceId = String(row.source_id);

      const source = one(
        this.ctx.db,
        'SELECT enabled FROM agent_event_sources WHERE source_id=? AND agent_id=?',
        sourceId,
        agentId,
      );
      const stillAllowed = Boolean(
        source &&
        source.enabled === 1 &&
        lifecycleAllows(this.ctx.db, agentId, Number(row.lifecycle_revision)),
      );
      if (!stillAllowed) {
        this.ctx.db
          .prepare("UPDATE agent_event_deliveries SET status='dropped_disabled', delivered_at=? WHERE delivery_id=? AND status='queued'")
          .run(now(), deliveryId);
        continue;
      }

      let parsedPayload: unknown = undefined;
      if (typeof row.payload_json === 'string' && row.payload_json.length > 0) {
        try { parsedPayload = JSON.parse(row.payload_json); } catch { parsedPayload = undefined; }
      }
      const frame: EventDeliveryFrame = {
        delivery_id: deliveryId,
        source_id: sourceId,
        agent_id: agentId,
        lifecycle_revision: Number(row.lifecycle_revision),
        external_event_id: String(row.external_event_id),
        delivery_mode: row.delivery_mode === 'immediate_wake' ? 'immediate_wake' : 'silent_inbox',
        title: String(row.title),
        summary: typeof row.summary === 'string' ? row.summary : '',
        ...(parsedPayload !== undefined ? { payload: parsedPayload } : {}),
        occurred_at: String(row.occurred_at),
      };
      sent.set(deliveryId, nowMs);
      this.ctx.gateway.send(nodeId, { type: 'event.delivery', payload: frame });
    }
    if (full || sent.size) this.pending.set(nodeId, { sent, full });
    else this.pending.delete(nodeId);
  }

  /** Record Node acknowledgement for a delivered external event. */
  handleAck(nodeId: string, ack: EventDeliveryAckFrame): { outcome: string } {
    const row = one(
      this.ctx.db,
      'SELECT delivery_id, status FROM agent_event_deliveries WHERE delivery_id=? AND node_id=?',
      ack.delivery_id,
      nodeId,
    );
    if (!row) return { outcome: 'not_found' };
    const pending = this.pending.get(nodeId);
    pending?.sent.delete(ack.delivery_id);
    if (pending && !pending.full && !pending.sent.size) this.pending.delete(nodeId);
    if (row.status !== 'queued') return { outcome: String(row.status) };
    const nextStatus = ack.outcome === 'dropped_disabled' ? 'dropped_disabled' : 'delivered';
    this.ctx.db
      .prepare('UPDATE agent_event_deliveries SET status=?, delivered_at=? WHERE delivery_id=?')
      .run(nextStatus, now(), ack.delivery_id);
    return { outcome: nextStatus };
  }
}
