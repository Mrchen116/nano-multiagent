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
  private readonly inFlight = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | undefined;

  constructor(private readonly ctx: ImContext) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.drain();
    }, DRAIN_INTERVAL_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.inFlight.clear();
  }

  /** Clear in-flight markers for a reconnected node and immediately drain queued rows. */
  onNodeConnected(nodeId: string): void {
    const rows = all(
      this.ctx.db,
      "SELECT delivery_id FROM agent_event_deliveries WHERE node_id=? AND status='queued'",
      nodeId,
    );
    for (const row of rows) this.inFlight.delete(String(row.delivery_id));
    this.drain(nodeId);
  }

  /** Immediately attempt delivery for queued rows (optionally scoped to one node). */
  drain(targetNodeId?: string): void {
    const nowMs = Date.now();
    for (const [id, sentAt] of this.inFlight) {
      if (nowMs - sentAt >= IN_FLIGHT_RETRY_MS) this.inFlight.delete(id);
    }
    const rows = targetNodeId
      ? all(
          this.ctx.db,
          `SELECT * FROM agent_event_deliveries WHERE node_id=? AND status='queued' ORDER BY created_at ASC LIMIT ?`,
          targetNodeId,
          BATCH_LIMIT,
        )
      : all(
          this.ctx.db,
          `SELECT * FROM agent_event_deliveries WHERE status='queued' ORDER BY created_at ASC LIMIT ?`,
          BATCH_LIMIT,
        );

    for (const row of rows) {
      const deliveryId = String(row.delivery_id);
      if (this.inFlight.has(deliveryId)) continue;
      const nodeId = String(row.node_id);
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

      if (!this.ctx.gateway.nodes.has(nodeId)) continue;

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
      this.inFlight.set(deliveryId, nowMs);
      this.ctx.gateway.send(nodeId, { type: 'event.delivery', payload: frame });
    }
  }

  /** Record Node acknowledgement for a delivered external event. */
  handleAck(nodeId: string, ack: EventDeliveryAckFrame): { outcome: string } {
    this.inFlight.delete(ack.delivery_id);
    const row = one(
      this.ctx.db,
      'SELECT delivery_id, status FROM agent_event_deliveries WHERE delivery_id=? AND node_id=?',
      ack.delivery_id,
      nodeId,
    );
    if (!row) return { outcome: 'not_found' };
    if (row.status !== 'queued') return { outcome: String(row.status) };
    const nextStatus = ack.outcome === 'dropped_disabled' ? 'dropped_disabled' : 'delivered';
    this.ctx.db
      .prepare('UPDATE agent_event_deliveries SET status=?, delivered_at=? WHERE delivery_id=?')
      .run(nextStatus, now(), ack.delivery_id);
    return { outcome: nextStatus };
  }
}
