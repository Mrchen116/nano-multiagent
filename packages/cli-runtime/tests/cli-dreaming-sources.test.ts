import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { CliDreamingRunner, CliMainRuntime, HostMcpGateway, SecretRedactionCore } from '../src/index.js';

const extract: string[] = [];
let beforePublish: () => Promise<void>;
let failExtract = false;
vi.mock('../src/drivers/drivers.js', () => ({
  openCliWorker: async ({ cwd, onEnd }: { cwd: string; onEnd: (...args: string[]) => void }) => ({
    async send(text: string) {
      if (text.includes('<recent-transcript>')) {
        extract.push(text);
        onEnd('extract', failExtract ? 'failed' : 'completed', JSON.stringify({ rollout_summary: 'confirmed preference' }));
      } else {
        const file = join(cwd, 'MEMORY.md');
        writeFileSync(file, readFileSync(file, 'utf8') + '\n- Confirmed preference.\n');
        await beforePublish();
        onEnd('publish', 'completed', 'done');
      }
    },
    async close() {},
  }),
}));

const agentId = 'agent';
const sessionId = 'session';
const request = { sessionId, turn: 13, requestRef: 'b1679f6d' };
const snapshot = { revision: '1', allowed: ['c_cqmzfo'], excluded: [] as string[] };
let home: string;
let runtime: CliMainRuntime;
afterEach(async () => {
  await runtime?.shutdown();
  if (home) rmSync(home, { recursive: true, force: true });
});

async function setup(personal = true) {
  extract.length = 0;
  beforePublish = async () => {};
  failExtract = false;
  home = mkdtempSync(join(tmpdir(), 'cli-dream-src-'));
  const cfg: AgentConfiguration = {
    agentId, agentHome: home, workspace: home, mainRuntime: 'codex', provider: 'codex', model: 'gpt-5',
    revision: 'r1', mode: personal ? 'global' : 'single_thread', features: { dreaming: false },
    ...(personal ? { personal: { ownerId: 'owner', conversationId: 'dm', bindingId: 'pa', epoch: 1 } } : {}),
  };
  runtime = new CliMainRuntime({ agents: [cfg] });
  const runner = new CliDreamingRunner({
    getConfig: () => cfg,
    getMemoryContext: id => runtime.dreamingContext(id),
    references: { messageRef: () => 'b1679f6d', conversationRef: () => 'c_cqmzfo' },
  });
  const { ledger } = (await runtime.dreamingContext(agentId))!;
  ledger.ensureSession({ sessionId, agentId, conversationId: 'dm', mainRuntime: 'codex', revision: 'r1', cwd: home, ownerId: 'owner' });
  const sync = (excluded: string[] = []) => runtime.request('knowledge.sources.sync', { agentId, snapshot: { ...snapshot, excluded } });
  if (personal) await sync();
  const call = (name: string, args: object, result: object, isError = false) => {
    const callId = 'host:' + ledger.headSeq(sessionId);
    ledger.appendEvent(sessionId, 13, 'tool/call', { turn: 13, name, callId, arguments: JSON.stringify(args) });
    ledger.appendEvent(sessionId, 13, 'tool/result', {
      turn: 13, message: { toolCallId: callId, isError, content: [{ type: 'text', text: JSON.stringify(result) }] },
    });
    return callId;
  };
  const inbox = (id = request.requestRef, text = '周三下午，替代原有习惯', extra = {}, delivery = 'participant') =>
    call('inbox', { action: 'read', target: 'c_cqmzfo' }, {
      target: 'c_cqmzfo', delivery, channel: 'web', messages: [
        { id, sender: { id: 'u_owner', type: 'user', is_owner: true }, time: '2026-12-12T20:37:43.987Z',
          content: [{ type: 'text', text }], ...extra },
      ],
    });
  return { runner, ledger, cfg, sync, inbox, call };
}

describe('CLI Dreaming evidence and manual requests', () => {
  it('uses actual reads, confirmed delivery and persistent message identity independently of the daily tick', async () => {
    const { runner, ledger, cfg, inbox, call } = await setup();
    ledger.appendEvent(sessionId, 13, 'user/message', { source: { kind: 'system', channel: 'inbox' }, content: 'wake only' });
    inbox();
    inbox();
    call('read_messages', {}, { messages: [{ message_id: request.requestRef, source: { target: 'c_cqmzfo' },
      sender: { kind: 'user', is_owner: true }, content: '周三下午，替代原有习惯' }] });
    call('send_message', { text: 'confirmed delivery' }, { status: 'sent', target: 'c_cqmzfo', message_id: 'bbbbbbbb' });
    call('send_message', { text: 'unconfirmed delivery' }, { status: 'held_for_revalidation', target: 'c_cqmzfo' });
    call('inbox', { action: 'read' }, { target: 'c_cqmzfo', messages: [{ id: 'bad', content: 'failed read' }] }, true);
    expect((await runner.tick(agentId)).reason).toBe('automatic_disabled');
    expect((await runner.run(agentId, request)).changedPaths).toEqual(['MEMORY.md']);
    expect(extract[0].match(/周三下午/g)).toHaveLength(1);
    expect(extract[0]).toContain('confirmed delivery');
    expect(extract[0]).not.toMatch(/wake only|unconfirmed delivery|failed read/);
    expect(ledger.recentConversationSummary(sessionId)).not.toContain('周三下午');
    expect((await runner.run(agentId, request)).reason).toBe('already_processed');
    cfg.features!.dreaming = true;
    inbox('cccccccc', '自动整理材料');
    const nextNight = Date.now() + 26 * 60 * 60_000;
    expect((await runner.tick(agentId, nextNight)).status).toBe('completed');
    inbox('dddddddd', '长期调整到周五');
    expect((await runner.run(agentId, { ...request, requestRef: 'dddddddd' })).status).toBe('completed');
    expect(extract[2]).toContain('长期调整到周五');
    expect(extract[2]).not.toMatch(/自动整理材料|周三下午/);
    expect((await runner.tick(agentId)).reason).toBe('already_ran_cycle');
  });

  it('aligns 6k Inbox fragments with 24k history pages, including merged media', async () => {
    const { runner, call, inbox } = await setup();
    const first = 'first' + 'x'.repeat(5995);
    const second = 'second' + 'z'.repeat(5994);
    inbox('history', first, { partial: true, part: 1, parts: 6 });
    inbox('history', second, { partial: true, part: 2, parts: 6 });
    const history = (firstPart: number, text: string) => call('read_messages', {}, { messages: [{
      message_id: 'history', source: { target: 'c_cqmzfo', delivery: 'participant' },
      sender: { kind: 'user', is_owner: true },
      partial: { first_part: firstPart, last_part: firstPart === 1 ? 1 : 3, total_parts: 3 },
      content: [{ type: 'text', text }, ...(firstPart === 2 ? [{ type: 'attachment' }] : [])],
    }] });
    history(1, first + second + 'y'.repeat(12000));
    history(2, 'correction on page two');
    inbox('history', 'correction on page two', { partial: true, part: 5, parts: 6 });
    inbox();
    await runner.run(agentId, request);
    for (const text of [first, second, 'correction on page two']) {
      expect(extract[0].split(text)).toHaveLength(2);
    }
  });

  it('rejects observer, proxy, non-owner, historical reads, stale and invented input references', async () => {
    const { runner, inbox, call } = await setup();
    inbox('11111111', 'observer', {}, 'observer');
    inbox('22222222', 'proxy', { pa_agent_id: 'pa2' });
    inbox('33333333', 'outsider', { sender: { type: 'user', is_owner: false } });
    call('read_messages', {}, { messages: [{ message_id: '44444444', source: { target: 'c_cqmzfo', delivery: 'participant' },
      sender: { kind: 'user', is_owner: true }, content: 'history' }] });
    inbox();
    for (const requestRef of ['11111111', '22222222', '33333333', '44444444', '55555555']) {
      expect((await runner.run(agentId, { ...request, requestRef })).reason).toBe('invalid_request_ref');
    }
    expect((await runner.run(agentId, { ...request, turn: 14 })).reason).toBe('invalid_request_ref');
    expect(extract).toEqual([]);
  });

  it('shares pending and exclusion policy, rejecting a revoked batch before publish without consuming it', async () => {
    const { runner, sync, inbox } = await setup();
    inbox();
    await runtime.request('knowledge.sources.pending', { agentId });
    expect((await runner.run(agentId, request)).reason).toBe('sources_pending');
    await sync(['c_cqmzfo']);
    expect((await runner.run(agentId, request)).reason).toBe('invalid_request_ref');
    expect(extract).toEqual([]);
    await sync();
    beforePublish = async () => { await sync(['c_cqmzfo']); };
    expect((await runner.run(agentId, request)).reason).toBe('sources_changed');
    expect(readFileSync(join(home, 'memory/MEMORY.md'), 'utf8')).not.toContain('Confirmed preference');
    await sync();
    beforePublish = async () => {};
    expect((await runner.run(agentId, request)).status).toBe('completed');
    expect(extract).toHaveLength(2);
  });

  it('retries failed material, reports busy, and leaves later input pending', async () => {
    const { runner, inbox } = await setup();
    inbox();
    failExtract = true;
    expect((await runner.run(agentId, request)).status).toBe('failed');
    failExtract = false;
    const later = { ...request, requestRef: 'bbbbbbbb' };
    beforePublish = async () => {
      inbox(later.requestRef, 'later request');
      expect((await runner.run(agentId, later)).reason).toBe('busy');
    };
    expect((await runner.run(agentId, request)).status).toBe('completed');
    beforePublish = async () => {};
    expect((await runner.run(agentId, later)).status).toBe('completed');
    expect(extract[1]).not.toContain('later request');
    expect(extract[2]).toContain('later request');
    expect(extract[2]).not.toContain('周三下午');
  });

  it('resolves the mapped single-thread reference to actual non-withdrawn human input', async () => {
    const { runner, ledger } = await setup(false);
    const source = { kind: 'human', channel: 'web_relay', messageId: 'different-from-the-short-id', actorId: 'owner' };
    const content = [{ type: 'text', text: 'Direct correction' }];
    const input = { sessionId, turn: 13, inputId: 'input', content };
    const { seq } = ledger.appendEvent(sessionId, 13, 'user/message', { id: input.inputId, source, content });
    ledger.recordInput({ ...input, seq, status: 'withdrawn' });
    expect((await runner.run(agentId, request)).reason).toBe('invalid_request_ref');
    ledger.recordInput({ ...input, seq });
    expect((await runner.run(agentId, request)).status).toBe('completed');
    expect(extract[0]).toContain('Direct correction');
  });

  it('leaves unprovided portions for later batches and keeps consumption across a fresh policy sync on restart', async () => {
    const { runner, inbox, cfg, sync } = await setup();
    const callId = inbox('77777777', 'withdrawn message');
    await runtime.request('configuration.restrictChat', { agentId, changes: [{ sessionId, toolCallId: callId }] });
    for (let i = 0; i < 6; i++) inbox('older-' + i, 'part' + i + 'x'.repeat(5800));
    inbox();
    const first = await runner.run(agentId, request);
    expect(first.more).toBe(true);
    expect(first.requestPending).toBe(true);
    expect(extract[0]).not.toMatch(/withdrawn message|part5|周三下午/);
    await runtime.shutdown();
    runtime = new CliMainRuntime({ agents: [cfg] });
    expect((await runner.run(agentId, request)).reason).toBe('sources_pending');
    await sync();
    const second = await runner.run(agentId, request);
    expect(second.more).toBe(false);
    expect(extract[1]).toContain('part5');
    expect(extract[1]).toContain('周三下午');
    expect(extract[1]).not.toMatch(/part0|withdrawn message/);
    expect((await runner.run(agentId, request)).reason).toBe('already_processed');
  });

  it('requires request_ref at Host dispatch and refuses arbitrary paths and unsupported legacy imports', async () => {
    const callback = vi.fn(async () => ({ status: 'completed' }));
    const turn = { turnId: 't', sessionId, conversationId: 'global', inputSource: 'user', interactive: true,
        isExternalEvent: false, hasDirectOwnerRequest: true, unattendedFallback: 'deny', ownerRequestRefs: new Set([request.requestRef]) } as const;
    const gateway = new HostMcpGateway({
      agentId, sessionId, agentHome: '.', workspace: '.', mode: 'global', personal: true,
      getActiveTurn: () => turn,
      isToolAllowed: () => true, requestHumanApproval: async () => 'allowed-once', onProductCall: async () => ({}),
      onMemoryMaintenance: callback, redaction: new SecretRedactionCore(),
    });
    const signal = new AbortController().signal;
    const run = (opts: object) => gateway.dispatchToolCall('memory_maintenance', { action: 'run', ...opts }, 'tool', signal);
    for (const opts of [{}, { request_ref: request.requestRef, importLegacy: true }, { request_ref: request.requestRef, path: '/tmp' }]) {
      expect((await run(opts)).isError).toBe(true);
    }
    expect(callback).not.toHaveBeenCalled();
    await run({ request_ref: request.requestRef });
    expect(callback).toHaveBeenCalledWith('run', signal, request.requestRef);
  });
});
