import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { imHttpMaxParamLength, matchImHttpRoute } from '@nano/product-contracts/im-http-routes';
import { expect, it } from 'vitest';
import { createServer } from '../src/server.js';

it('raises imHttpMaxParamLength to 512 across matchImHttpRoute and Fastify routerOptions for long composite actorId and Work item_id parameters', async () => {
  expect(imHttpMaxParamLength).toBe(512);

  const compositeActorId = `external:3f2504e0-4f89-41d3-9a0c-0305e82c3301:${'wxid_ilink_contact_'.repeat(5)}end`;
  expect(compositeActorId.length).toBeGreaterThan(100);
  expect(compositeActorId.length).toBeLessThanOrEqual(512);

  const boundary512 = 'x'.repeat(512);
  const over513 = 'x'.repeat(513);

  expect(
    matchImHttpRoute(
      'DELETE',
      `/im/v1/personal-agent/blocked-contacts/${encodeURIComponent(compositeActorId)}`,
    ),
  ).toBe('/im/v1/personal-agent/blocked-contacts/:actorId');
  expect(
    matchImHttpRoute('DELETE', `/im/v1/personal-agent/blocked-contacts/${boundary512}`),
  ).toBe('/im/v1/personal-agent/blocked-contacts/:actorId');
  expect(
    matchImHttpRoute('DELETE', `/im/v1/personal-agent/blocked-contacts/${over513}`),
  ).toBeUndefined();

  expect(
    matchImHttpRoute('GET', `/im/v1/agents/a1/work/sessions/s1/turns/t1/items/${boundary512}`),
  ).toBe('/im/v1/agents/:agent_id/work/sessions/:session_id/turns/:turn_id/items/:item_id');
  expect(
    matchImHttpRoute('GET', `/im/v1/agents/a1/work/sessions/s1/turns/t1/items/${over513}`),
  ).toBeUndefined();

  const tempDir = mkdtempSync(join(tmpdir(), 'nano-im-max-param-'));
  const app = await createServer({
    dbPath: join(tempDir, 'im.sqlite'),
    uploadDir: join(tempDir, 'uploads'),
    publicUrl: 'http://localhost',
  });
  try {
    app.im.db.exec('UPDATE team_settings SET public_application_enabled=1');
    const reg = await app.inject({
      method: 'POST',
      url: '/im/v1/auth/register',
      payload: { username: 'alice', password: 'Password123!', display_name: 'Alice' },
    });
    expect(reg.statusCode).toBe(201);
    const { access_token: token, user } = reg.json() as {
      access_token: string;
      user: { id: string; owner_id?: string };
    };
    const ownerId = user.owner_id ?? user.id;
    const authHeaders = { authorization: `Bearer ${token}` };

    const { db, gateway } = app.im;
    const ts = new Date().toISOString();
    db.prepare("UPDATE users SET membership_status='active', is_company_admin=1 WHERE id=?").run(user.id);
    db.prepare('INSERT OR REPLACE INTO company_initialization(singleton,admin_id,active_ids) VALUES(1,?,?)').run(
      user.id,
      JSON.stringify([user.id]),
    );
    db.prepare("INSERT INTO nodes(node_id,owner_id,node_name,status) VALUES('n1',?,'Laptop','online')").run(ownerId);
    db.prepare('INSERT INTO node_binding_state(node_id,owner_id,node_epoch) VALUES(?,?,1)').run('n1', ownerId);
    db.prepare(
      "INSERT INTO users(id,username,display_name,owner_id,membership_status,created_at) VALUES('u_pa','agent:pa1','PA',?,'active',?)",
    ).run(ownerId, ts);
    db.prepare(
      "INSERT INTO agent_profiles(agent_id,owner_id,node_id,space_id,display_name,collaboration_scope,work_mode,created_at,updated_at) VALUES('pa1',?,'n1','company:default','PA','team','global',?,?)",
    ).run(ownerId, ts, ts);
    db.prepare(
      "INSERT INTO conversations(id,title,type,owner_id,space_id,creator_id,config_agent_id,created_at) VALUES('c_pa','PA','direct',?,'company:default',?,'pa1',?)",
    ).run(ownerId, user.id, ts);
    db.prepare("INSERT INTO conversation_participants(conversation_id,user_id) VALUES('c_pa',?),('c_pa','u_pa')").run(
      user.id,
    );
    db.prepare(
      "INSERT INTO personal_agent_bindings VALUES('b1',?,?,'pa1','n1',1,'c_pa','PA','create','active',NULL,?)",
    ).run(ownerId, user.id, ts);
    db.prepare("INSERT INTO pa_policies(binding_id) VALUES('b1')").run();
    gateway.isOnline = () => true;
    gateway.nodes.set('n1', {
      node_id: 'n1',
      owner_id: ownerId,
      node_epoch: 1,
      socket: { readyState: 1, send: () => {}, close: () => {} },
    } as any);

    // 1. Composite >100-char external actorId and 512-char boundary actorId unblock cleanly
    db.prepare('INSERT INTO pa_contact_blocks(binding_id,actor_id) VALUES(?,?),(?,?)').run(
      'b1',
      compositeActorId,
      'b1',
      boundary512,
    );

    const unblockComposite = await app.inject({
      method: 'DELETE',
      url: `/im/v1/personal-agent/blocked-contacts/${encodeURIComponent(compositeActorId)}`,
      headers: authHeaders,
    });
    expect(unblockComposite.statusCode).toBe(200);
    expect(unblockComposite.json()).toEqual({ ok: true });
    expect(
      db.prepare('SELECT 1 FROM pa_contact_blocks WHERE binding_id=? AND actor_id=?').get('b1', compositeActorId),
    ).toBeUndefined();

    const unblockBoundary = await app.inject({
      method: 'DELETE',
      url: `/im/v1/personal-agent/blocked-contacts/${boundary512}`,
      headers: authHeaders,
    });
    expect(unblockBoundary.statusCode).toBe(200);
    expect(unblockBoundary.json()).toEqual({ ok: true });

    // >512-char parameter is rejected before reaching the route handler
    db.prepare('INSERT INTO pa_contact_blocks(binding_id,actor_id) VALUES(?,?)').run('b1', over513);
    const unblockOverLimit = await app.inject({
      method: 'DELETE',
      url: `/im/v1/personal-agent/blocked-contacts/${over513}`,
      headers: authHeaders,
    });
    expect(unblockOverLimit.statusCode).toBe(404);
    expect(
      db.prepare('SELECT 1 FROM pa_contact_blocks WHERE binding_id=? AND actor_id=?').get('b1', over513),
    ).toBeDefined();

    // 2. Long Work item_id (>100 chars up to 512 chars) reaches the item handler instead of failing Fastify param cap
    const longItemId = `subagent:call_${'0123456789abcdef'.repeat(8)}:step_output`;
    expect(longItemId.length).toBeGreaterThan(100);
    const workAllowed = await app.inject({
      method: 'GET',
      url: `/im/v1/agents/pa1/work/sessions/sess_1/turns/turn_1/items/${encodeURIComponent(longItemId)}`,
      headers: authHeaders,
    });
    expect(workAllowed.statusCode).toBe(404);
    expect(workAllowed.json()).not.toEqual({ statusCode: 404, error: 'Not Found', message: expect.stringMatching(/^Route /) });

    const workOverLimit = await app.inject({
      method: 'GET',
      url: `/im/v1/agents/pa1/work/sessions/sess_1/turns/turn_1/items/${over513}`,
      headers: authHeaders,
    });
    expect(workOverLimit.statusCode).toBe(404);
  } finally {
    await app.close();
    rmSync(tempDir, { recursive: true, force: true });
  }
});
