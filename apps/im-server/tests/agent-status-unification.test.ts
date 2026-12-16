import Fastify from 'fastify';
import { afterEach, expect, it, vi } from 'vitest';
import { fixture, connectFixtureGateway } from './control-fixture.js';
import { registerControlRoutes } from '../src/control-routes.js';
import { Gateway } from '../src/gateway.js';
import { Messaging, registerMessagingRoutes } from '../src/messaging.js';
import { PersonalAgents } from '../src/personal-agent.js';
import { registerWorkRoutes } from '../src/work.js';
import { contactsRevision } from '../src/contact-changes.js';

const apps: ReturnType<typeof Fastify>[] = [];
afterEach(async () => {
  for (const app of apps.splice(0)) await app.close();
});

function setup() {
  const f = fixture();
  f.ctx.messaging = new Messaging(f.ctx);
  f.ctx.personal = new PersonalAgents(f.ctx);
  const connection = connectFixtureGateway(f);
  const frames: any[] = [];
  connection.socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    close: vi.fn(),
  } as any;
  f.ctx.gateway = new Gateway(f.ctx);
  f.ctx.gateway.register(connection, {
    node_id: 'n',
    agents: ['a'],
    capabilities: { agent_lifecycle_v1: true },
  });
  f.db.prepare("UPDATE agent_profiles SET work_mode='global' WHERE agent_id='a'").run();
  const app = Fastify();
  apps.push(app);
  registerControlRoutes(app, f.ctx);
  registerMessagingRoutes(app, f.ctx);
  registerWorkRoutes(app, f.ctx);
  const report = (revision: number, observed: string, instance = 'proc-1') =>
    f.ctx.gateway.handle(connection, 'agent.lifecycle.report', {
      node_id: 'n',
      agent_id: 'a',
      revision,
      observed,
      process_instance_id: instance,
    });
  return { ...f, app, connection, frames, report };
}

it('projects lifecycle_disabled, lifecycle_stopping, health, and degraded node consistently across all server exits', async () => {
  const f = setup();
  await f.report(1, 'enabling');
  await f.report(1, 'enabled');

  // Record degraded health & degraded node heartbeat.
  f.db.prepare("INSERT OR REPLACE INTO agent_health(agent_id,state,failure_category,detail,updated_at) VALUES('a','degraded','rate_limited','secret detail','now')").run();
  const browserEvents: any[] = [];
  const peerBrowser = {
    userId: 'u2',
    sessionId: 'sess-u2',
    ready: true,
    cursor: 0,
    socket: { readyState: 1, send: (s: string) => browserEvents.push(JSON.parse(s)), close: vi.fn() },
  };
  f.ctx.gateway.browsers.add(peerBrowser as any);
  f.ctx.gateway.validBrowserSessionIds = () => new Set(['sess-u2']);

  await f.ctx.gateway.handle(f.connection, 'node.heartbeat', { node_id: 'n', status: 'degraded' });
  expect(browserEvents.some((e) => e.event_type === 'agent.status_changed' && e.data.agent_id === 'a' && e.data.status === 'degraded')).toBe(true);

  const settingsRes = await f.app.inject({ url: '/im/v1/agents/a/settings?view=saved', headers: { 'x-user': 'u1' } });
  expect(settingsRes.statusCode).toBe(200);
  expect(settingsRes.json().node.state).toBe('degraded');
  expect(settingsRes.json().config).toMatchObject({
    health: { state: 'degraded', failure_category: 'rate_limited', detail: 'secret detail' },
    lifecycle_disabled: false,
    lifecycle_stopping: false,
  });

  // Return node to online, then request disable (enters stopping).
  await f.ctx.gateway.handle(f.connection, 'node.heartbeat', { node_id: 'n', status: 'online' });
  const revBefore = contactsRevision(f.db);
  const stopRes = await f.app.inject({
    method: 'PUT',
    url: '/im/v1/agents/a/lifecycle',
    headers: { 'x-user': 'u1' },
    payload: { enabled: false, request_id: 'stop-1', expected_revision: 1 },
  });
  expect(stopRes.statusCode).toBe(202);
  expect(contactsRevision(f.db)).not.toBe(revBefore);

  const checkAll = async (expected: { lifecycle_disabled: boolean; lifecycle_stopping: boolean }) => {
    const contacts = (await f.app.inject({ url: '/im/v1/contacts', headers: { 'x-user': 'u2' } })).json().items;
    const contactA = contacts.find((c: any) => c.agent_id === 'a');
    expect(contactA).toMatchObject({ status: 'online', ...expected });
    expect(contactA.health?.state).toBe('degraded');
    expect(contactA.health?.detail).toBeUndefined();

    const agents = (await f.app.inject({ url: '/im/v1/agents', headers: { 'x-user': 'u1' } })).json();
    expect(agents.find((a: any) => a.agent_id === 'a')).toMatchObject({ node_status: 'online', ...expected });

    const settings = (await f.app.inject({ url: '/im/v1/agents/a/settings?view=saved', headers: { 'x-user': 'u1' } })).json();
    expect(settings.config).toMatchObject(expected);

    const work = (await f.app.inject({ url: '/im/v1/agents/a/work', headers: { 'x-user': 'u2' } })).json();
    expect(work).toMatchObject(expected);
    expect(work.health?.state).toBe('degraded');
    expect(work.health?.detail).toBeUndefined();

    const activity = (await f.app.inject({ url: '/im/v1/agents/a/work/activity', headers: { 'x-user': 'u2' } })).json();
    expect(activity).toMatchObject(expected);
    expect(activity.health?.state).toBe('degraded');
  };

  await checkAll({ lifecycle_disabled: false, lifecycle_stopping: true });

  // Sending a DM during stopping must not show agent_handling = 'waiting'.
  const sent = await f.app.inject({
    method: 'POST',
    url: '/im/v1/conversations/chat/messages',
    headers: { 'x-user': 'u1' },
    payload: { sender_user_id: 'u1', content: 'hello while stopping' },
  });
  expect(sent.statusCode).toBe(201);
  const msgs = (await f.app.inject({ url: '/im/v1/conversations/chat/messages', headers: { 'x-user': 'u1' } })).json().items;
  expect(msgs.at(-1).agent_handling).toBeUndefined();

  // Confirm disabled.
  await f.report(2, 'disabled');
  await checkAll({ lifecycle_disabled: true, lifecycle_stopping: false });

  // Reconnect replay delivers confirmed disabled for colleague.
  browserEvents.length = 0;
  f.ctx.gateway.replay(peerBrowser as any, 0);
  expect(browserEvents.find((e) => e.event_type === 'agent.status_changed' && e.data.agent_id === 'a')?.data).toMatchObject({
    status: 'online',
    lifecycle_disabled: true,
    lifecycle_stopping: false,
  });

  // Re-enable -> replay delivers enabled recovery (disabled -> enabled during disconnect).
  await f.app.inject({
    method: 'PUT',
    url: '/im/v1/agents/a/lifecycle',
    headers: { 'x-user': 'u1' },
    payload: { enabled: true, request_id: 're-enable-1', expected_revision: 2 },
  });
  browserEvents.length = 0;
  f.ctx.gateway.replay(peerBrowser as any, 0);
  expect(browserEvents.find((e) => e.event_type === 'agent.status_changed' && e.data.agent_id === 'a')?.data).toMatchObject({
    status: 'online',
    lifecycle_disabled: false,
    lifecycle_stopping: false,
  });
});

it('broadcasts PA runtime_unavailable changes and exposes them on contacts and replay', async () => {
  const f = setup();
  f.db.prepare(`
    INSERT INTO personal_agent_bindings(binding_id,owner_id,owner_user_id,agent_id,node_id,node_epoch,conversation_id,display_name,request_key,status,created_at)
    VALUES('b1','o1','u1','a','n',1,'chat','PA','k1','active','now')
  `).run();
  const events: any[] = [];
  const ownerBrowser = {
    userId: 'u1',
    sessionId: 'sess-u1',
    ready: true,
    cursor: 0,
    socket: { readyState: 1, send: (s: string) => events.push(JSON.parse(s)), close: vi.fn() },
  };
  f.ctx.gateway.browsers.add(ownerBrowser as any);
  f.ctx.gateway.validBrowserSessionIds = () => new Set(['sess-u1']);

  const revBefore = contactsRevision(f.db);
  await f.ctx.personal!.handle(f.connection, 'pa.runtime.status', { agent_id: 'a', available: false });
  expect(contactsRevision(f.db)).not.toBe(revBefore);
  expect(events.find((e) => e.event_type === 'agent.status_changed' && e.data.agent_id === 'a')?.data).toMatchObject({
    status: 'online',
    runtime_unavailable: true,
  });

  const contactA = (await f.app.inject({ url: '/im/v1/contacts', headers: { 'x-user': 'u1' } })).json().items.find((c: any) => c.agent_id === 'a');
  expect(contactA.runtime_unavailable).toBe(true);

  // Restore availability -> broadcasts runtime_unavailable: false.
  events.length = 0;
  await f.ctx.personal!.handle(f.connection, 'pa.runtime.status', { agent_id: 'a', available: true });
  expect(events.find((e) => e.event_type === 'agent.status_changed' && e.data.agent_id === 'a')?.data).toMatchObject({
    status: 'online',
    runtime_unavailable: false,
  });
});
