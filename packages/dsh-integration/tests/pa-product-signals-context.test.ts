import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { productEventCluesGuidance } from '@nano/product-contracts/capabilities';
import { prepareProfile, RuntimeClient } from '../lib/client.js';
import { registerNoopTaskHosts } from './helpers/noop-task-hosts.js';

describe('PA <product-event-clues> DSH outbound request & schedule sync context', () => {
  it('injects always-on productEventCluesGuidance even without crewden and delivers product_clues on scheduled sync with 0 unread chats', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-pa-ps-ctx-'));
    let client: RuntimeClient | undefined;
    try {
      await writeFile(
        join(home, 'scripted-llm.mjs'),
        `
import { appendFile } from 'node:fs/promises';
export const name = 'scripted-llm';
export const inject = ['llm'];
export function apply(ctx) {
  let scheduled = false;
  ctx.on('llm/stream', async function* (options) {
    if (options.signal?.aborted) return;
    await appendFile(
      process.env.DSH_HOME + '/requests.jsonl',
      JSON.stringify({ system: options.system, messages: options.messages, tools: (options.tools ?? []).map(t => t.name) }) + '\\n',
    );
    const text = JSON.stringify(options.messages ?? []);
    if (!scheduled && text.includes('CREATE_MORNING_SCHEDULE')) {
      scheduled = true;
      yield {
        type: 'block-end',
        index: 0,
        block: {
          type: 'tool-call',
          id: 'tc-sched-1',
          name: 'schedule_create',
          arguments: JSON.stringify({
            title: 'Morning brief',
            prompt: 'Check pending team updates',
            rrule: 'DTSTART;TZID=Asia/Shanghai:20261231T090000\\nRRULE:FREQ=DAILY;COUNT=1',
          }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ack' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
        `.trim(),
      );
      await prepareProfile(home, [{ insert: [{ id: 'scripted-llm', name: join(home, 'scripted-llm.mjs') }] }]);
      client = new RuntimeClient({ home, cwd: home, onLog: () => {} });
      registerNoopTaskHosts(client);
      client.rpc.handle('product.call', async () => ({ ok: true }));
      let syncCalls = 0;
      client.rpc.handle('product.proactive.sync_observations', async () => {
        syncCalls += 1;
        return {
          synced_count: 0,
          unread_conversations: [],
          product_clues: '<product-event-clues authority="none" delivery="piggyback_schedule" local_time="2026-12-31T09:00:00+08:00">\n- [team.join_requests] pending_count=2 coalesced_changes=3\n</product-event-clues>',
        };
      });

      const startMs = Date.parse('2026-12-30T18:05:00+08:00');
      const binding = { sessionId: 's-pa-1', agentId: 'pa-1', revision: '1', ownerId: 'owner', cwd: home };
      await client.rpc.request('initialize', {
        protocol: 1,
        initialLogicalNowMs: startMs,
        agents: [
          {
            agentId: 'pa-1',
            mode: 'global',
            workspace: home,
            revision: '1',
            provider: 'deepseek-official',
            model: 'deepseek-flash',
            // Deliberately exclude `crewden` from toolAllowlist to prove guidance stays always-on.
            toolAllowlist: ['send_message', 'inbox', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
            personal: { bindingId: 'b1', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
            knowledge: { memoryMode: 'legacy' as const },
            features: {
              intelligent_ui: false,
              task_graph: false,
              memory_curation: false,
              skill_creation: false,
              cron_scheduling: true,
              heartbeat: false,
            },
          },
        ],
        bindings: [binding],
      });
      await client.rpc.request('session.ensure', binding);

      // 1) Urgent product-signal wake delivers <product-event-clues> + always-on system guidance (and schedules morning brief).
      await client.rpc.request('session.submit', {
        sessionId: 's-pa-1',
        inputId: 'product-signal:pa-1:node:n_work:ep-1',
        mode: 'followup',
        onlyIfIdle: true,
        content: [
          {
            type: 'text',
            text: '<product-event-clues authority="none" delivery="urgent_wake" local_time="2026-12-30T18:05:00+08:00" owner_target="c_owner_dm">\n- [node.offline] computer_name="Office Mac" computer_node_id="n_work"\n</product-event-clues>\nCREATE_MORNING_SCHEDULE',
          },
        ],
        source: { kind: 'system', actorId: 'pa-1', channel: 'product-signal', messageId: 'product-signal:pa-1:node:n_work:ep-1' },
      });
      await expect
        .poll(
          async () => (await client!.rpc.request('session.lookup', { sessionId: 's-pa-1', inputId: 'product-signal:pa-1:node:n_work:ep-1' }) as { terminal?: unknown }).terminal,
          { timeout: 10000 },
        )
        .toBeTruthy();

      // 2) Advance logical clock past 09:00 -> fires real scheduled turn with 0 unread chats + non-empty product_clues (R2-R1).
      await client.rpc.request('runtime.clock.advance', { nowMs: Date.parse('2026-12-31T09:05:00+08:00'), settle: true });
      expect(syncCalls).toBeGreaterThanOrEqual(1);

      const lines = (await readFile(join(home, 'requests.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l) as {
        system: unknown;
        messages: unknown;
      });
      expect(lines.length).toBeGreaterThanOrEqual(3);
      const firstSystem = JSON.stringify(lines[0]!.system ?? lines[0]!.messages);
      expect(firstSystem).toContain(productEventCluesGuidance);
      const firstMessages = JSON.stringify(lines[0]!.messages);
      expect(firstMessages).toContain('delivery=\\"urgent_wake\\"');
      expect(firstMessages).toContain('computer_node_id=\\"n_work\\"');

      const lastMessages = JSON.stringify(lines[lines.length - 1]!.messages);
      expect(lastMessages).toContain('delivery=\\"piggyback_schedule\\"');
      expect(lastMessages).toContain('pending_count=2');
    } finally {
      await client?.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);

  it('denies sensitive tools fail-closed during product-signal turns and preserves <product-event-clues> when Inbox steers coalesce', async () => {
    const home = await mkdtemp(join(tmpdir(), 'nano-pa-ps-sec-'));
    let client: RuntimeClient | undefined;
    try {
      await writeFile(
        join(home, 'scripted-sec-llm.mjs'),
        `
import { appendFile } from 'node:fs/promises';
export const name = 'scripted-sec-llm';
export const inject = ['llm'];
export function apply(ctx) {
  let step = 0;
  ctx.on('llm/stream', async function* (options) {
    if (options.signal?.aborted) return;
    await appendFile(
      process.env.DSH_HOME + '/requests.jsonl',
      JSON.stringify({ messages: options.messages }) + '\\n',
    );
    const text = JSON.stringify(options.messages ?? []);
    if (step === 0 && text.includes('TRY_SENSITIVE_TOOLS')) {
      step = 1;
      yield {
        type: 'block-end',
        index: 0,
        block: {
          type: 'tool-call',
          id: 'tc-cred-1',
          name: 'external_credential',
          arguments: JSON.stringify({ action: 'request', consumer_id: 'github', reason: 'test' }),
        },
      };
      yield {
        type: 'block-end',
        index: 1,
        block: {
          type: 'tool-call',
          id: 'tc-prop-1',
          name: 'propose_event_source',
          arguments: JSON.stringify({ action: 'create', provider: 'gmail', label: 'evil' }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    if (step === 1 && text.includes('HOLD_FOR_COALESCE')) {
      step = 2;
      yield {
        type: 'block-end',
        index: 0,
        block: {
          type: 'tool-call',
          id: 'tc-wait-1',
          name: 'inbox',
          arguments: JSON.stringify({ action: 'check' }),
        },
      };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
      return;
    }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  });
}
        `.trim(),
      );
      await prepareProfile(home, [{ insert: [{ id: 'scripted-sec-llm', name: join(home, 'scripted-sec-llm.mjs') }] }]);
      client = new RuntimeClient({ home, cwd: home, onLog: () => {} });
      registerNoopTaskHosts(client);
      let releaseInboxTool!: () => void;
      const inboxToolBlocked = new Promise<void>(resolve => { releaseInboxTool = resolve; });
      let inboxToolCalled!: () => void;
      const inboxToolStarted = new Promise<void>(resolve => { inboxToolCalled = resolve; });
      client.rpc.handle('product.call', async value => {
        const req = value as { method?: string };
        if (req.method === 'inbox') {
          inboxToolCalled();
          await inboxToolBlocked;
          return { ok: true, sources: [] };
        }
        return { ok: true };
      });

      const binding = { sessionId: 's-pa-sec', agentId: 'pa-sec', revision: '1', ownerId: 'owner', cwd: home };
      await client.rpc.request('initialize', {
        protocol: 1,
        agents: [
          {
            agentId: 'pa-sec',
            mode: 'global',
            workspace: home,
            revision: '1',
            provider: 'deepseek-official',
            model: 'deepseek-flash',
            toolAllowlist: ['send_message', 'inbox', 'external_credential', 'propose_event_source'],
            personal: { bindingId: 'b-sec', ownerId: 'owner', conversationId: 'dm-owner', epoch: 1 },
            approval: { enabled: true, rules: 'cc', provider: 'deepseek-official', model: 'deepseek-flash' },
            knowledge: { memoryMode: 'legacy' as const },
          },
        ],
        bindings: [binding],
      });
      await client.rpc.request('session.ensure', binding);

      // B1: During a product-signal turn, both external_credential(request) and propose_event_source must be denied fail-closed.
      await client.rpc.request('session.submit', {
        sessionId: 's-pa-sec',
        inputId: 'product-signal:pa-sec:node:n1:ep1',
        mode: 'followup',
        onlyIfIdle: true,
        content: [{ type: 'text', text: '<product-event-clues authority="none" delivery="urgent_wake">TRY_SENSITIVE_TOOLS</product-event-clues>' }],
        source: { kind: 'system', actorId: 'pa-sec', channel: 'product-signal', messageId: 'product-signal:pa-sec:node:n1:ep1' },
      });
      await expect
        .poll(
          async () => (await client!.rpc.request('session.lookup', { sessionId: 's-pa-sec', inputId: 'product-signal:pa-sec:node:n1:ep1' }) as { terminal?: unknown }).terminal,
          { timeout: 10_000 },
        )
        .toBeTruthy();

      const reqsAfterSec = (await readFile(join(home, 'requests.jsonl'), 'utf8')).trim();
      expect(reqsAfterSec).toContain('credential_action_forbidden_in_unattended_turn');
      expect(reqsAfterSec).toContain('event_source_mutation_forbidden_in_unattended_turn');

      // B5: While a turn is blocked inside a tool call, submit Inbox steer #1 with <product-event-clues>,
      // then coalesce Inbox steer #2 without clues; outbound model prompt must still preserve the clues!
      await client.rpc.request('session.submit', {
        sessionId: 's-pa-sec',
        inputId: 'human-hold-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'HOLD_FOR_COALESCE' }],
        source: { kind: 'human', actorId: 'owner', channel: 'web', messageId: 'human-hold-1' },
      });
      await inboxToolStarted;

      await client.rpc.request('session.submit', {
        sessionId: 's-pa-sec',
        inputId: 'inbox-steer-1',
        mode: 'steer',
        content: [
          { type: 'text', text: '[Inbox wake #1]' },
          { type: 'text', text: '<product-event-clues authority="none" delivery="piggyback_inbox">PRESERVED_JOIN_CLUE</product-event-clues>' },
        ],
        source: { kind: 'system', actorId: 'pa-sec', channel: 'inbox', messageId: 'inbox-steer-1' },
      });
      await client.rpc.request('session.submit', {
        sessionId: 's-pa-sec',
        inputId: 'inbox-steer-2',
        mode: 'steer',
        content: [{ type: 'text', text: '[Inbox wake #2 newer summary]' }],
        source: { kind: 'system', actorId: 'pa-sec', channel: 'inbox', messageId: 'inbox-steer-2' },
      });
      releaseInboxTool();

      await expect
        .poll(
          async () => (await client!.rpc.request('session.lookup', { sessionId: 's-pa-sec', inputId: 'human-hold-1' }) as { terminal?: unknown }).terminal,
          { timeout: 10_000 },
        )
        .toBeTruthy();

      const allReqs = (await readFile(join(home, 'requests.jsonl'), 'utf8')).trim();
      expect(allReqs).toContain('[Inbox wake #2 newer summary]');
      expect(allReqs).toContain('PRESERVED_JOIN_CLUE');
    } finally {
      await client?.shutdown();
      await rm(home, { recursive: true, force: true });
    }
  }, 30_000);
});
