import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { createHash, createHmac, createDecipheriv, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync } from 'node:crypto';
import WebSocket from 'ws';
import { expect, it } from 'vitest';
import { serializeIdentityJson } from '../../src/identity.js';
import { bind, cleanups, Frames, start } from './helpers.js';

async function bindEmptyNode(f: Awaited<ReturnType<typeof start>>, node: string) {
  const pair = generateKeyPairSync('x25519');
  const publicKey = Buffer.from(pair.publicKey.export({ format: 'jwk' }).x!, 'base64url');
  const post = (action: string, b: any, token?: string) => f.http('POST', '/im/v1/device-binding/' + action, b, token);
  const started = await post('start', {
    node_id: node, node_name: node, public_key: publicKey.toString('base64'),
    key_id: 'sha256:' + createHash('sha256').update(publicKey).digest('hex'),
  });
  expect(started.status, started.body).toBe(200);
  const op = started.body, c = op.challenge;
  const remote = createPublicKey({ key: { kty: 'OKP', crv: 'X25519', x: Buffer.from(c.ephemeral_public_key, 'base64').toString('base64url') }, format: 'jwk' });
  const key = Buffer.from(hkdfSync('sha256', diffieHellman({ privateKey: pair.privateKey, publicKey: remote }), Buffer.from(c.salt, 'base64'), 'nano-multiagent/device-binding-v1', 32));
  const ct = Buffer.from(c.ciphertext, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(c.nonce, 'base64'));
  decipher.setAAD(Buffer.from(serializeIdentityJson(c.aad)));
  decipher.setAuthTag(ct.subarray(-16));
  const challenge = Buffer.concat([decipher.update(ct.subarray(0, -16)), decipher.final()]).toString();
  const auth = { operation_id: op.operation_id, operation_token: op.operation_token };
  expect((await post('prove', { ...auth, challenge })).status).toBe(200);
  expect((await post('accept', { browser_token: op.browser_token }, f.tokens.alice)).status).toBe(200);
  const prepare = await post('prepare', auth);
  const proof = createHmac('sha256', createHash('sha256').update(challenge).digest()).update(serializeIdentityJson(prepare.body.confirmation)).digest('hex');
  expect((await post('commit', { ...auth, proof, envelopes: {} })).status).toBe(200);
  const recovery = await post('recover', auth);
  const socket = new WebSocket(f.base.replace('http:', 'ws:') + '/im/ws/gateway', { headers: { Authorization: `Bearer ${recovery.body.runtime_token}` } });
  const frames = new Frames(socket);
  await once(socket, 'open');
  cleanups.push(() => socket.terminate());
  const ack = await frames.send('node.register', { node_id: node, agents: [], agent_work_modes: {}, agent_workspaces: {} });
  expect(ack.type, ack).toBe('ack');
  return { socket, frames, node };
}

it('completes real multi-node PA settings management journey over live IM HTTP and Gateway WebSocket', async () => {
  const f = await start();
  const nodeA = await bind(f, 'node-a');
  const nodeB = await bindEmptyNode(f, 'node-b');
  nodeB.socket.terminate();
  await new Promise(resolve => nodeB.socket.once('close', resolve));
  await expect.poll(async () => {
    const res = await f.http('GET', '/im/v1/nodes', undefined, f.tokens.alice);
    return res.body.find((n: any) => n.node_id === 'node-b')?.status;
  }).toBe('offline');

  let toolApprovalModel: string | null = 'gpt-5';
  let workerRuntimes: any[] = [
    { runtime: 'dsh', display_name: 'DeepSeek Harness', source: 'builtin', enabled: true, available: true, resolved_path: null, detail: 'Built-in', model_probe_status: 'ready', default_model: 'gpt-5', models: [{ id: 'gpt-5', is_default: true }], checked_at: '2026-12-16T10:00:00Z' },
    { runtime: 'codex', display_name: 'Codex CLI', source: 'builtin', enabled: false, available: true, resolved_path: '/opt/homebrew/bin/codex', detail: 'Ready', model_probe_status: 'ready', default_model: 'o4-mini', models: [{ id: 'o4-mini' }], checked_at: '2026-12-16T10:00:00Z', auth_status: 'authenticated', ready_for_main: true, unready_reason: null },
  ];
  let verifyMode: 'verified' | 'unsupported' | 'failed' = 'verified';
  let reconnectMode: 'ok' | 'busy' = 'ok';
  const seenReconnectRequests: any[] = [];

  nodeA.socket.on('message', raw => {
    const frame = JSON.parse(raw.toString());
    const reqId = frame.payload?.request_id;
    const reply = (type: string, payload: Record<string, unknown>) => {
      nodeA.socket.send(JSON.stringify({ type, payload: { node_id: 'node-a', request_id: reqId, ...payload } }));
    };
    if (frame.type === 'node.capabilities.resolve') {
      reply('node.capabilities', {
        capabilities: {
          models: [{ name: 'gpt-5', provider: 'openai', reasoning: null }, { name: 'claude-sonnet', provider: 'anthropic', reasoning: null }],
          skills: [{ name: 'nano-node-management', default_on: true }, { name: 'nano-agent-management', default_on: true }],
          tools: [
            { name: 'read', default_on: true }, { name: 'send_message', default_on: true }, { name: 'task_graph', default_on: true },
            { name: 'schedule_create', default_on: false }, { name: 'schedule_list', default_on: false },
            { name: 'schedule_view', default_on: false }, { name: 'schedule_edit', default_on: false },
            { name: 'skill', default_on: true }, { name: 'plugin_manager', default_on: true },
            { name: 'cordis_inspect_list', default_on: true }, { name: 'cordis_inspect_query', default_on: true },
          ],
          features: [], platform_default_model: 'gpt-5', tool_approval_model: toolApprovalModel, worker_runtimes: workerRuntimes,
        },
      });
    } else if (frame.type === 'agent.create') {
      reply('agent.created', {
        operation_id: frame.payload.operation_id, candidate_fingerprint: frame.payload.candidate_fingerprint,
        status: 'applied', agent: { ...frame.payload.agent, workspace_root: '/tmp/pa-workspace', workspace_is_default: true },
      });
    } else if (frame.type === 'node.workers.refresh') {
      reply('node.workers.refresh.result', { worker_runtimes: workerRuntimes });
    } else if (frame.type === 'node.runtime_settings.update') {
      if (Array.isArray(frame.payload.worker_runtimes)) {
        const enabledSet = new Set(frame.payload.worker_runtimes);
        workerRuntimes = workerRuntimes.map(item => ({ ...item, enabled: enabledSet.has(item.runtime) }));
      }
      if ('tool_approval_model' in frame.payload) toolApprovalModel = frame.payload.tool_approval_model ?? null;
      reply('node.runtime_settings.update.result', { worker_runtimes: workerRuntimes, tool_approval_model: toolApprovalModel });
    } else if (frame.type === 'node.acp_workers.upsert') {
      const item = {
        runtime: frame.payload.runtime_id, display_name: frame.payload.display_name, source: 'custom_acp',
        acp: { command: frame.payload.command, args: frame.payload.args, ...(frame.payload.mode !== undefined ? { mode: frame.payload.mode } : {}), env_keys: Array.isArray(frame.payload.env_updates) ? frame.payload.env_updates.filter((e: any) => e.value !== null).map((e: any) => e.key) : [] },
        enabled: frame.payload.enable ?? true, available: true, resolved_path: '/usr/local/bin/kimi', detail: 'Ready',
        model_probe_status: 'ready', default_model: null, models: [], checked_at: '2026-12-16T10:00:00Z', ready_for_main: true,
      };
      workerRuntimes = [...workerRuntimes.filter(r => r.runtime !== item.runtime), item];
      reply('node.acp_workers.upsert.result', { worker_runtimes: workerRuntimes, catalog_item: item });
    } else if (frame.type === 'node.acp_workers.delete') {
      workerRuntimes = workerRuntimes.filter(r => r.runtime !== frame.payload.runtime_id);
      reply('node.acp_workers.delete.result', { worker_runtimes: workerRuntimes });
    } else if (frame.type === 'node.runtime.verify') {
      if (verifyMode === 'verified') reply('node.runtime.verify.result', { status: 'verified', ticket: 'e2e-ticket-1' });
      else if (verifyMode === 'unsupported') reply('node.runtime.verify.result', { status: 'unsupported', code: 'connection_failed', ticket: 'e2e-ticket-unsup' });
      else reply('node.runtime.verify.result', { status: 'failed', code: 'auth_failed' });
    } else if (frame.type === 'agent.runtime.reconnect') {
      seenReconnectRequests.push(frame.payload);
      reply('agent.runtime.reconnect.result', reconnectMode === 'ok' ? { ok: true } : { ok: false, message: 'agent_busy' });
    }
  });

  // 1. Create Alice PA via HTTP and confirm default tool_allowlist includes node_management
  const createdPa = await f.http('POST', '/im/v1/personal-agent', { node_id: 'node-a', display_name: 'Alice PA', request_key: 'pa-create-e2e' }, f.tokens.alice);
  expect(createdPa.status, createdPa.body).toBe(201);
  const binding = createdPa.body.binding;
  const dbCheck = new DatabaseSync(f.dbPath, { readOnly: true });
  const paTools: string[] = JSON.parse((dbCheck.prepare('SELECT tool_allowlist_json FROM agent_profiles WHERE agent_id=?').get(binding.agent_id) as any).tool_allowlist_json);
  dbCheck.close();
  expect(paTools).toEqual(expect.arrayContaining(['node_management', 'agent_management']));

  const reg2 = await nodeA.frames.send('node.register', {
    node_id: 'node-a', agents: [binding.agent_id, 'assistant', 'global'], capabilities: { agent_lifecycle_v1: true },
    agent_work_modes: { [binding.agent_id]: 'global', assistant: 'single_thread', global: 'global' },
    agent_workspaces: { [binding.agent_id]: '/tmp/pa-workspace', assistant: '/tmp/assistant', global: '/tmp/global' },
  });
  expect(reg2.type).toBe('ack');
  await nodeA.frames.send('agent.lifecycle.report', { node_id: 'node-a', agent_id: 'global', revision: 1, observed: 'enabled', process_instance_id: 'proc-1', request_id: 'lc-init' });

  // 2. Owner and non-owner messages
  const ownerMsg = await f.http('POST', `/im/v1/conversations/${binding.conversation_id}/messages`, { sender_user_id: 'alice', content: '查离线电脑并改名、重连 global' }, f.tokens.alice);
  expect(ownerMsg.status).toBe(201);
  const bobChat = await f.http('POST', '/im/v1/conversations', { title: 'Bob DM', type: 'direct', participants: [{ type: 'agent', id: binding.agent_id }] }, f.tokens.bob);
  const bobMsg = await f.http('POST', `/im/v1/conversations/${bobChat.body.id}/messages`, { sender_user_id: 'bob', content: 'Rename Alice node' }, f.tokens.bob);
  expect(bobMsg.status).toBe(201);

  let reqSeq = 0;
  const paRpc = (type: string, extra: Record<string, unknown>) =>
    nodeA.frames.send(type, { request_id: `pa-e2e-${++reqSeq}`, node_id: 'node-a', agent_id: binding.agent_id, binding_id: binding.binding_id, epoch: binding.node_epoch, lifecycle_revision: 1, ...extra });

  // 3. List nodes -> online + offline
  const listedNodes = await paRpc('pa.node.management', { action: 'list' });
  expect(listedNodes.payload.ok).toBe(true);
  expect(listedNodes.payload.result.nodes.map((n: any) => ({ id: n.node_id, status: n.status, connected: n.connected }))).toEqual([
    { id: 'node-a', status: 'online', connected: true },
    { id: 'node-b', status: 'offline', connected: false },
  ]);

  // 4. Rename offline node-b + verify via HTTP GET /im/v1/nodes
  const renamedOffline = await paRpc('pa.node.management', { action: 'rename', target_node_id: 'node-b', source_message_id: ownerMsg.body.id, alias: '备用 MacBook' });
  expect(renamedOffline.payload.result.node).toMatchObject({ alias: '备用 MacBook', connected: false });
  const httpNodes = await f.http('GET', '/im/v1/nodes', undefined, f.tokens.alice);
  expect(httpNodes.body.find((n: any) => n.node_id === 'node-b')?.alias).toBe('备用 MacBook');

  // 5. Runtime settings & custom ACP CRUD + secret non-echo
  const updatedSettings = await paRpc('pa.node.management', { action: 'update_runtime_settings', target_node_id: 'node-a', source_message_id: ownerMsg.body.id, worker_runtimes: ['dsh', 'codex'], tool_approval_model: 'claude-sonnet' });
  expect(updatedSettings.payload.result).toMatchObject({ status: 'updated', enabled_worker_runtimes: ['dsh', 'codex'], tool_approval_model: 'claude-sonnet' });

  const savedAcp = await paRpc('pa.node.management', {
    action: 'upsert_acp_worker', target_node_id: 'node-a', source_message_id: ownerMsg.body.id, runtime_id: 'acp:kimi',
    acp_worker: { display_name: 'Kimi', command: 'kimi', args: ['--acp'], mode: 'agent', env_updates: [{ key: 'KIMI_KEY', value: 'raw-e2e-secret' }] },
  });
  expect(savedAcp.payload.result.catalog_item.acp).toEqual({ command: 'kimi', args: ['--acp'], mode: 'agent', env_keys: ['KIMI_KEY'] });
  expect(JSON.stringify(savedAcp)).not.toContain('raw-e2e-secret');
  expect((await paRpc('pa.node.management', { action: 'delete_acp_worker', target_node_id: 'node-a', source_message_id: ownerMsg.body.id, runtime_id: 'acp:kimi' })).payload.ok).toBe(true);

  // 6. Agent set_enabled (disable -> stop_not_confirmed -> confirm stop -> re-enable)
  const disabled = await paRpc('pa.agent.management', { action: 'set_enabled', target_agent_id: 'global', source_message_id: ownerMsg.body.id, enabled: false, expected_lifecycle_revision: 1, lifecycle_request_id: 'e2e-disable' });
  expect(disabled.payload.result).toMatchObject({ status: 'pending_confirmation', lifecycle: { desired: 'disabled', observed: 'stopping', revision: 2 } });
  const earlyEnable = await paRpc('pa.agent.management', { action: 'set_enabled', target_agent_id: 'global', source_message_id: ownerMsg.body.id, enabled: true, expected_lifecycle_revision: 2, lifecycle_request_id: 'e2e-early' });
  expect(earlyEnable.payload.ok).toBe(false);
  expect(earlyEnable.payload.error.code).toBe('stop_not_confirmed');
  const stopReport = await nodeA.frames.send('agent.lifecycle.report', { node_id: 'node-a', agent_id: 'global', revision: 2, observed: 'disabled', process_instance_id: 'proc-1', request_id: 'lc-stopped' });
  expect(stopReport.type, stopReport).toBe('ack');
  const reenabled = await paRpc('pa.agent.management', { action: 'set_enabled', target_agent_id: 'global', source_message_id: ownerMsg.body.id, enabled: true, expected_lifecycle_revision: 2, lifecycle_request_id: 'e2e-enable' });
  expect(reenabled.payload.ok, reenabled.payload).toBe(true);
  expect(reenabled.payload.result.lifecycle).toMatchObject({ desired: 'enabled', revision: 3 });

  // 7. Agent reconnect (verified -> uncertain -> confirmed force_unverified -> hard-fail refused -> busy -> single_thread rejected)
  verifyMode = 'verified';
  const recOk = await paRpc('pa.agent.management', { action: 'reconnect', target_agent_id: 'global', source_message_id: ownerMsg.body.id });
  expect(recOk.payload.result).toMatchObject({ status: 'reconnected', verification: 'verified' });
  expect(JSON.stringify(recOk)).not.toContain('e2e-ticket-1');

  verifyMode = 'unsupported';
  const recUncertain = await paRpc('pa.agent.management', { action: 'reconnect', target_agent_id: 'global', source_message_id: ownerMsg.body.id });
  expect(recUncertain.payload.result).toMatchObject({ status: 'verification_uncertain', verification_code: 'unsupported', can_force: true });
  const confirmMsg = await f.http('POST', `/im/v1/conversations/${binding.conversation_id}/messages`, { sender_user_id: 'alice', content: '确认强制重连' }, f.tokens.alice);
  const recForced = await paRpc('pa.agent.management', { action: 'reconnect', target_agent_id: 'global', source_message_id: confirmMsg.body.id, force_unverified: true });
  expect(recForced.payload.error.code).toBe('owner_approval_required');
  const pending = await paRpc('pa.operation', { action: 'request', operation: 'agent.reconnect', args: { agent_id: 'global' },
    source_message_id: confirmMsg.body.id, request_key: 'force-reconnect' });
  expect(pending.payload.result, pending.payload).toMatchObject({ status: 'pending' });
  expect(seenReconnectRequests).toHaveLength(1);
  const card = pending.payload.result;
  const approval = await f.http('POST', `/im/v1/pa/operations/${card.operation_ref}/decision`,
    { revision: card.revision, decision: 'confirm' }, f.tokens.alice);
  expect(approval.body, approval).toMatchObject({ status: 'completed' });
  const verified = await paRpc('pa.operation', { action: 'status', operation_ref: card.operation_ref });
  expect(verified.payload.result.result).toMatchObject({ status: 'reconnected', verification: 'forced_unverified' });
  expect(seenReconnectRequests.at(-1).runtime_verification).toEqual({ ticket: 'e2e-ticket-unsup', allow_unverified: true });

  verifyMode = 'failed';
  const recHardFail = await paRpc('pa.agent.management', { action: 'reconnect', target_agent_id: 'global', source_message_id: confirmMsg.body.id, force_unverified: true });
  expect(recHardFail.payload.result).toMatchObject({ status: 'verification_failed', verification_code: 'auth_failed', can_force: false });

  verifyMode = 'verified';
  reconnectMode = 'busy';
  expect((await paRpc('pa.agent.management', { action: 'reconnect', target_agent_id: 'global', source_message_id: ownerMsg.body.id })).payload.result).toMatchObject({ status: 'busy', code: 'agent_busy' });
  expect((await paRpc('pa.agent.management', { action: 'reconnect', target_agent_id: 'assistant', source_message_id: ownerMsg.body.id })).payload.error.code).toBe('single_thread_reconnect_unsupported');

  // 8. Non-owner message ID & stale lifecycle_revision denied
  expect((await paRpc('pa.node.management', { action: 'rename', target_node_id: 'node-b', source_message_id: bobMsg.body.id, alias: 'Hijack' })).payload.error.code).toBe('direct_owner_evidence_required');
  const stale = await paRpc('pa.node.management', { action: 'rename', target_node_id: 'node-b', source_message_id: ownerMsg.body.id, alias: 'Stale', lifecycle_revision: 99 });
  expect(stale.type === 'error' || stale.payload.ok === false).toBe(true);
}, 30_000);
