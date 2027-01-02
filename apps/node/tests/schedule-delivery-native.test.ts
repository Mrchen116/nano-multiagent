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

it.each([
  { output: 'Acknowledged', loseAck: false, queued: false, running: false },
  { output: 'NO_REPLY', loseAck: false, queued: true, running: false },
  { output: 'Acknowledged', loseAck: false, queued: false, running: true },
  { output: 'Acknowledged', loseAck: true, queued: false, running: false },
])('routes a native group reminder ($output, queued=$queued, running=$running, lost ACK=$loseAck)', async ({ output, loseAck, queued, running }) => {
  const resume = Promise.withResolvers<void>();
  const home = await mkdtemp(join(tmpdir(), 'nano-reminder-'));
  const store = new NodeStore(':memory:', 'owner');
  const requests: { session: string; messages: unknown[] }[] = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const session = String(req.headers['x-session-id']);
    const create = session === 'group' && !requests.some(r => r.session === session);
    const messages = JSON.parse(raw).messages as unknown[];
    requests.push({ session, messages });
    if (queued && session === 'group' && requests.filter(r => r.session === session).length === 2) await resume.promise;
    if (running && session === 'group' && JSON.stringify(messages).includes('Scheduled reminder: Project follow-up')) await resume.promise;
    const reply = beginAnthropicReply(res, 'fixture');
    if (create) reply.blocks([{ type: 'tool_use', id: 'timer', name: 'schedule_create', input: {
      title: 'Project follow-up', prompt: 'Review the launch checklist', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=DAILY;COUNT=1',
    } }]);
    else reply.text(output);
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
    const submissions: string[] = [];
    const runtime: RuntimePort = {
      request: async (method, params) => {
        const result = await rpc.request(method, params);
        if (method === 'session.submit') {
          submissions.push(String(params.sessionId));
          if (loseAck && submissions.length === 1) throw Error('lost ACK after native admission');
        }
        return result;
      },
      onNotification: listener => rpc.onNotification(listener),
    };
    const single = new SingleThread({ agents: [agent], store, runtime, nodeId: 'n', ownerId: 'owner',
      relay: { request: async (type, payload) => {
        if (type !== 'node.streaming_delta') throw Error('unexpected relay');
        deltas.push(payload);
        return { type: 'result', payload: { message_id: 'reply' } };
      } }, image: async () => '', onError: e => { errors.push(e); } });
    scheduler = new HostScheduler({ resolveAgentHome: () => home, listAgentIds: () => ['a'],
      deliver: (payload, attempt) => deliverScheduledReminder(payload, { attempt, agent, store, single, runtime, available: () => true,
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
      if (queued && sessionId === 'group') {
        await expect.poll(() => requests.filter(r => r.session === 'group').length, { timeout: 10000 }).toBe(2);
        break;
      }
      await expect.poll(async () => (await rpc.request('session.lookup', { sessionId, inputId: sessionId }) as { terminal?: unknown }).terminal,
        { timeout: 10000 }).toBeTruthy();
    }
    const [groupTask] = scheduler.catalog('a', 'group');
    expect(groupTask).toBeTruthy();
    // Host-bridged DSH wait inspection must distinguish cross-session mismatch from missing schedules.
    expect(await rpc.request('schedule.wait.inspect', {
      agentId: 'a',
      sessionId: 'dm',
      scheduleId: groupTask!.id,
    })).toMatchObject({
      valid: false,
      reason_code: 'owner_or_session_mismatch',
    });
    const due = start + 3600000;
    if (loseAck) {
      expect(await scheduler.tickDue(due)).toBe(0);
      scheduler.stop();
      scheduler.rebindAgentSessions('a', 'dm', 'group');
    }
    expect(await scheduler.tickDue(due + 1)).toBe(1);
    const [receipt] = scheduler.evidence('a', loseAck ? 'dm' : 'group');
    expect(submissions).toEqual(['group']);
    const scope = { agentId: 'a', sessionId: 'group', scheduleId: receipt!.scheduleId };
    if (queued) {
      expect(await rpc.request('schedule.wait.inspect', scope)).toMatchObject({
        valid: true, pending_occurrence_id: receipt!.messageId,
      });
      resume.resolve();
    }
    await expect.poll(() => JSON.stringify(requests.at(-1)?.messages), { timeout: 10000 }).toContain('Scheduled reminder: Project follow-up');
    if (running) {
      expect(await rpc.request('schedule.wait.inspect', scope)).toMatchObject({
        valid: true, pending_occurrence_id: receipt!.messageId,
      });
      resume.resolve();
    }
    const last = requests.at(-1)!;
    expect(last.session).toBe('group');
    expect(JSON.stringify(last.messages)).toContain('Project Orion');
    expect(JSON.stringify(last.messages)).not.toContain('DM-only context');
    await expect.poll(() => store.receipt(receipt!.messageId), { timeout: 8000 }).toBe('completed');
    if (queued || running) expect(await rpc.request('schedule.wait.inspect', scope)).toMatchObject({ valid: false, reason_code: 'inactive' });
    expect(requests.filter(r => JSON.stringify(r.messages).includes('Scheduled reminder: Project follow-up'))).toHaveLength(1);
    if (output === 'NO_REPLY') {
      expect(deltas).toEqual([]);
    } else {
      await expect.poll(() => deltas.find(d => d.kind === 'message_completed'), { timeout: 8000 })
        .toMatchObject({ message_id: 'reply', final_content: 'Acknowledged', delivery_status: 'completed' });
      expect(deltas.filter(d => d.kind === 'turn_start')).toEqual([
        expect.objectContaining({ conversation_id: 'group', source_message_id: receipt!.messageId }),
      ]);
    }
    expect(store.inputs('group').find(row => row.input.message.id === receipt!.messageId)?.input.metadata.origin).toBe('schedule');
    expect(await rpc.request('schedule.evidence', { sessionId: 'group' })).toMatchObject([{
      accepted: true, messageId: receipt!.messageId, scheduleId: receipt!.scheduleId,
      scheduledAt: new Date(start + 3_600_000).toISOString(), trigger: 'timed',
    }]);
    expect(errors).toEqual([]);
  } finally {
    resume.resolve();
    await client?.shutdown();
    scheduler?.stop();
    store.close();
    server.close();
    await rm(home, { recursive: true, force: true });
  }
}, 60000);
