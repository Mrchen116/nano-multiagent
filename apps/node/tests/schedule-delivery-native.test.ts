import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { HostScheduler } from '@nano/cli-runtime';
import { prepareProfile, RuntimeClient } from '@nano/dsh-integration/client';
import { NodeStore, SingleThread } from '@nano/personal-assistant';
import type { AgentConfiguration, RuntimePort } from '@nano/product-contracts';
import { beginAnthropicReply } from '../../../scripts/fixtures/anthropic-test-wire.mjs';
import { deliverScheduledReminder } from '../src/schedule-delivery.js';

it('keeps a host schedule created through the DSH tool in the originating conversation', async () => {
  const home = await mkdtemp(join(tmpdir(), 'nano-reminder-'));
  const store = new NodeStore(':memory:', 'owner');
  const requests: { session: string; messages: unknown[] }[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const session = String(req.headers['x-session-id']);
    const create = session === 'group' && !requests.some(r => r.session === session);
    requests.push({ session, messages: JSON.parse(raw).messages });
    const reply = beginAnthropicReply(res, 'fixture');
    if (create) reply.blocks([{ type: 'tool_use', id: 'timer', name: 'schedule_create', input: {
      title: 'Project follow-up', prompt: 'Review the launch checklist', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=DAILY;COUNT=1',
    } }]);
    else reply.text('Acknowledged');
    reply.finish(create ? 'tool_use' : 'end_turn', 5);
  });
  let client: RuntimeClient | undefined;
  let scheduler: HostScheduler | undefined;
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as { port: number };
    await prepareProfile(home, [{ id: 'llm-pi-ai', config: { providers: { fixture: {
      api: 'anthropic-messages', baseURL: `http://127.0.0.1:${port}`, apiKeyEnv: 'NANO_TEST_KEY',
      models: [{ id: 'fixture', contextWindow: 100000 }], retryPolicy: { mode: 'normal', maxRetries: 0 },
    } } } }]);
    const agent: AgentConfiguration = { agentId: 'a', mode: 'single_thread', revision: '1', workspace: home,
      provider: 'fixture', model: 'fixture', features: { cron_scheduling: true } };
    const bindings = ['dm', 'group'].map(id => store.bind({
      sessionId: id, conversationId: id, agentId: 'a', ownerId: 'owner', cwd: home, revision: '1',
    }));
    store.markCanonical(bindings[0]!);
    client = new RuntimeClient({ home, cwd: home, env: { NANO_TEST_KEY: 'fixture' } });
    const { rpc } = client;
    const deltas: Record<string, unknown>[] = [];
    const errors: unknown[] = [];
    const runtime: RuntimePort = { request: (method, params) => rpc.request(method, params), onNotification: listener => rpc.onNotification(listener) };
    const single = new SingleThread({ agents: [agent], store, runtime, nodeId: 'n', ownerId: 'owner',
      relay: { request: async (type, payload) => {
        if (type !== 'node.streaming_delta') throw Error('unexpected relay');
        deltas.push(payload);
        return { type: 'result', payload: { message_id: 'reply' } };
      } }, image: async () => '', onError: e => { errors.push(e); } });
    scheduler = new HostScheduler({ resolveAgentHome: () => home, listAgentIds: () => ['a'],
      deliver: payload => deliverScheduledReminder(payload, { agent, store, single, runtime, available: () => true,
        global: { heartbeatBinding: async () => { throw Error('unexpected global lookup'); } } }) });
    const start = Date.parse('2026-07-01T08:00:00Z');
    scheduler.useClock(() => start);
    rpc.handle('host.schedule.command', p => scheduler!.command(p as Parameters<HostScheduler['command']>[0]));
    // Do not let host receipts mask missing native schedule provenance.
    rpc.handle('host.schedule.evidence', () => []);
    rpc.handle('product.task_context.prepare', () => ({ messages: [], revoked: [] }));
    rpc.handle('product.task_context.commit', () => ({ confirmed: [] }));
    rpc.handle('product.task_execution.snapshot', () => ({ kind: 'quiescent', tasks: [] }));
    await rpc.request('initialize', { protocol: 1, agents: [agent], bindings, initialLogicalNowMs: start, hostServices: { schedule: true } });
    for (const binding of bindings) {
      const { sessionId } = binding;
      await rpc.request('session.ensure', binding);
      await rpc.request('session.submit', { sessionId, inputId: sessionId, mode: 'followup',
        content: [{ type: 'text', text: sessionId === 'dm' ? 'DM-only context' : 'Project Orion: remind us at 09:00 UTC' }],
        source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: sessionId } });
      await expect.poll(async () => (await rpc.request('session.lookup', { sessionId, inputId: sessionId }) as { terminal?: unknown }).terminal,
        { timeout: 10000 }).toBeTruthy();
    }
    expect(scheduler.catalog('a', 'group')).toHaveLength(1);
    expect(await scheduler.tickDue(start + 3600000)).toBe(1);
    await expect.poll(() => JSON.stringify(requests.at(-1)?.messages), { timeout: 10000 }).toContain('Scheduled reminder: Project follow-up');
    const last = requests.at(-1)!;
    expect(last.session).toBe('group');
    expect(JSON.stringify(last.messages)).toContain('Project Orion');
    expect(JSON.stringify(last.messages)).not.toContain('DM-only context');
    const [receipt] = scheduler.evidence('a', 'group');
    await expect.poll(() => deltas.find(d => d.kind === 'message_completed'), { timeout: 8000 })
      .toMatchObject({ message_id: 'reply', final_content: 'Acknowledged', delivery_status: 'completed' });
    expect(deltas.filter(d => d.kind === 'turn_start')).toEqual([
      expect.objectContaining({ conversation_id: 'group', source_message_id: receipt!.messageId }),
    ]);
    expect(store.inputs('group').find(row => row.input.message.id === receipt!.messageId)?.input.metadata.origin).toBe('schedule');
    expect(await rpc.request('schedule.evidence', { sessionId: 'group' })).toMatchObject([{
      accepted: true, messageId: receipt!.messageId, scheduleId: receipt!.scheduleId,
      scheduledAt: new Date(start + 3_600_000).toISOString(), trigger: 'timed',
    }]);
    expect(errors).toEqual([]);
  } finally {
    await client?.shutdown();
    scheduler?.stop();
    store.close();
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}, 60000);
