import { StatementSync } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import { EventDeliveryLoop } from '../src/event-delivery.js';
import { connectFixtureGateway, fixture } from './control-fixture.js';

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup() {
  vi.useFakeTimers();
  const f = fixture();
  const { db, ctx } = f;
  connectFixtureGateway(f);
  const sent: string[] = [];
  ctx.gateway.send = (_, frame) => {
    if (frame.type === 'event.delivery') sent.push(frame.payload.delivery_id);
    return true;
  };
  db.exec(`INSERT INTO agent_event_sources(source_id,agent_id,node_id,owner_id,source_type,display_name,created_at,updated_at)
    VALUES ('s','a','n','o1','webhook','Events','1','1'), ('other','a','n','o1','webhook','Other','1','1')`);
  const insert = db.prepare(`INSERT INTO agent_event_deliveries(delivery_id,source_id,agent_id,node_id,lifecycle_revision,external_event_id,delivery_mode,title,occurred_at,status,created_at)
    VALUES (?,?,'a',?,1,?,'silent_inbox','event','1','queued',?)`);
  function enqueue(id: string, node = 'n', source = 's') {
    insert.run(id, source, node, id, id.padStart(4, '0'));
  }
  const loop = new EventDeliveryLoop(ctx);
  const ack = (id: string, node = 'n') => loop.handleAck(node, {
    delivery_id: id, source_id: 's', agent_id: 'a', external_event_id: id, outcome: 'accepted',
  });
  return { db, ctx, loop, enqueue, ack, sent };
}

it('leaves idle and offline queues untouched, replenishing the online window after ACK', () => {
  const { loop, enqueue, ack, sent } = setup();
  for (let i = 0; i < 50; i++) enqueue(String(i), 'offline');
  loop.start();
  const reads = vi.spyOn(StatementSync.prototype, 'all');
  loop.drain('offline');
  vi.advanceTimersByTime(1000);
  expect(reads).not.toHaveBeenCalled();
  for (let i = 50; i <= 100; i++) enqueue(String(i));
  loop.onNodeConnected('n');
  expect(sent).toHaveLength(50);
  expect(ack('50', 'offline').outcome).toBe('not_found');
  vi.advanceTimersByTime(250);
  expect(sent).toHaveLength(50);
  expect(ack('50').outcome).toBe('delivered');
  vi.advanceTimersByTime(250);
  expect(sent.slice(50)).toEqual(['100']);
  loop.stop();
});

it('retries only outstanding rows on timeout, reconnect or restart and stops cleanly', () => {
  const { loop, enqueue, ack, sent } = setup();
  enqueue('1');
  enqueue('2');
  loop.start();
  expect(sent).toEqual(['1', '2']);
  ack('1');
  vi.advanceTimersByTime(14_999);
  expect(sent).toHaveLength(2);
  vi.advanceTimersByTime(1);
  expect(sent.slice(2)).toEqual(['2']);
  loop.onNodeConnected('n');
  expect(sent.slice(3)).toEqual(['2']);
  loop.stop();
  vi.advanceTimersByTime(16_000);
  expect(sent).toHaveLength(4);
  loop.start();
  expect(sent.slice(4)).toEqual(['2']);
  ack('2');
  vi.advanceTimersByTime(16_000);
  expect(sent).toHaveLength(5);
  loop.stop();
});

it('does not reserve slots for cancelled rows or send a revoked generation', () => {
  const { loop, enqueue, sent, db } = setup();
  for (let i = 0; i < 50; i++) enqueue(String(i));
  loop.start();
  enqueue('new', 'n', 'other');
  loop.drain('n');
  expect(sent).toHaveLength(50);
  db.exec("UPDATE agent_event_deliveries SET status='dropped_disabled' WHERE source_id='s'");
  vi.advanceTimersByTime(250);
  expect(sent.slice(50)).toEqual(['new']);
  db.exec('UPDATE agent_lifecycle SET revision=3');
  loop.onNodeConnected('n');
  expect(sent).toHaveLength(51);
  expect(db.prepare("SELECT status FROM agent_event_deliveries WHERE delivery_id='new'").get())
    .toMatchObject({ status: 'dropped_disabled' });
  loop.stop();
});
