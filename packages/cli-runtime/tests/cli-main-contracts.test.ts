import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import { sanitizeStaticToolAllowlist } from '@nano/product-contracts/capabilities';
import { decodeRuntimeResult } from '@nano/product-contracts/runtime-rpc';
import {
  classifyCliError,
  CliCatalogInspector,
  cliMainToolsForConfig,
  CliMainRuntime,
  HostMcpGateway,
  HostScheduler,
  RuntimeHandoffStore,
  SecretRedactionCore,
} from '../src/index.js';

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('Gate 4 regression contracts for CliMainRuntime & Host Services', () => {
  it('retains all mode-fixed Nano host tools when toolAllowlist is sanitized and exposes computer_use in catalog', async () => {
    const root = makeTmp('nano-cli-catalog-');
    const compDir = join(root, 'computer', 'nano-computer-use');
    const sharedDir = join(root, 'shared', 'nano-plugin-development');
    mkdirSync(compDir, { recursive: true });
    mkdirSync(sharedDir, { recursive: true });
    writeFileSync(join(compDir, 'SKILL.md'), '---\nname: nano-computer-use\ndescription: computer\n---\n');
    writeFileSync(join(sharedDir, 'SKILL.md'), '---\nname: nano-plugin-development\ndescription: dsh plugins\n---\n');

    const sanitized = sanitizeStaticToolAllowlist(
      ['inbox', 'send_message', 'task_graph', 'schedule_create', 'agent_creation'],
      { workMode: 'global', personal: true },
    );
    const cfg: AgentConfiguration = {
      agentId: 'pa_test',
      agentHome: join(root, 'agent'),
      mainRuntime: 'codex',
      displayName: 'PA',
      workspace: root,
      mode: 'global',
      personal: { bindingId: 'b1', ownerId: 'u1', epoch: 1 },
      revision: 'rev1',
      provider: 'codex',
      model: '',
      modelFallbacks: [],
      features: { computer_use: false },
      toolAllowlist: sanitized,
      skillRoots: [
        { path: join(root, 'computer'), source: 'builtin', audience: 'computer_use' },
        { path: join(root, 'shared'), source: 'builtin', audience: 'shared' },
      ],
    };

    const enabled = cliMainToolsForConfig(cfg);
    for (const fixed of [
      'inbox', 'conversations', 'read_messages', 'search_messages', 'threads',
      'download_attachment', 'send_message', 'send_user_message', 'events',
      'propose_event_source', 'delegate_worker', 'read_worker', 'personal_sources',
      'external_credential', 'dynamic_mcp', 'memory_maintenance',
    ]) {
      expect(enabled).toContain(fixed);
    }
    expect(enabled).toContain('task_graph');
    expect(enabled).not.toContain('computer_use');

    const inspector = new CliCatalogInspector();
    const cat = await inspector.catalog(cfg);
    expect(cat.tools.map(t => t.name)).toContain('computer_use');
    expect(cat.skills.map(s => s.name)).toContain('nano-computer-use');
    expect(cat.skills.map(s => s.name)).not.toContain('nano-plugin-development');
  });

  it('loads restored CLI agents assigned after the partition factory runs and before startup', async () => {
    const root = makeTmp('nano-restored-pa-');
    const agents: AgentConfiguration[] = [];
    const runtime = new CliMainRuntime({ agents });
    agents.push({
      agentId: 'restored', agentHome: root, workspace: root, mainRuntime: 'codex',
      mode: 'global', revision: 'r1', provider: 'codex', model: '', modelFallbacks: [],
      personal: { bindingId: 'b', ownerId: 'u', epoch: 1, conversationId: 'dm' },
    });
    await runtime.start();
    try {
      await runtime.request('knowledge.sources.pending', { agentId: 'restored' });
      await runtime.request('session.ensure', {
        sessionId: 'root', agentId: 'restored', ownerId: 'u', cwd: root, revision: 'r1',
      });
      expect(runtime.listAgentSessions('restored')).toHaveLength(1);
    } finally {
      await runtime.shutdown();
    }
  });

  it.each(['drain', 'cancel', 'restart'])('keeps a timed followup valid only while queued (%s)', async action => {
    const root = makeTmp('nano-cli-queue-');
    const scope = { agentId: 'agent', sessionId: 's' };
    const due = Date.parse('2026-07-01T09:00:00Z');
    const scheduler = new HostScheduler({
      resolveAgentHome: () => root, listAgentIds: () => ['agent'],
      deliver: async payload => rt.request('session.submit', {
        sessionId: 's', inputId: payload.messageId, mode: 'followup', content: [{ type: 'text', text: 'check' }],
        source: { kind: 'system', actorId: 'agent', channel: 'schedule', messageId: payload.messageId,
          schedule: { id: payload.scheduleId, scheduledAt: payload.scheduledAt, trigger: payload.trigger } },
      }),
    });
    scheduler.useClock(() => due - 3600000);
    const rt: CliMainRuntime = new CliMainRuntime({
      agents: [{ agentId: 'agent', agentHome: root, mainRuntime: 'codex', workspace: root,
        mode: 'global', revision: '1', provider: 'codex', model: '', modelFallbacks: [] }],
      hostScheduler: scheduler, executableOverrides: { codex: '/nonexistent/codex-not-invoked' },
    });
    await rt.start();
    try {
      await rt.request('session.ensure', { ...scope, ownerId: 'u', cwd: root, revision: '1' });
      const task = await scheduler.create('agent', 's', {
        title: 'Check', prompt: 'Check', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=DAILY;COUNT=1',
      });
      const args = { ...scope, scheduleId: task.id };
      await rt.request('session.submit', { sessionId: 's', inputId: 'busy', mode: 'followup',
        content: [{ type: 'text', text: 'busy' }], source: { kind: 'human', actorId: 'u', channel: 'web', messageId: 'busy' } });
      expect(await scheduler.tickDue(due)).toBe(1);
      expect(scheduler.waitInspect('agent', 's', task.id)).toMatchObject({ reason_code: 'inactive' });
      expect(await rt.request('schedule.wait.inspect', args)).toMatchObject({
        valid: true, pending_occurrence_id: `schedule:${task.id}:${due}`,
      });
      expect(await rt.request('schedule.wait.inspect', { ...args, sessionId: 'foreign' })).toMatchObject({ valid: false });
      if (action === 'cancel') {
        await rt.request('session.cancel', { sessionId: 's' });
      } else if (action === 'restart') {
        await rt.shutdown();
        await rt.start();
        await rt.request('session.ensure', { ...scope, ownerId: 'u', cwd: root, revision: '1' });
      } else {
        await rt.drainAgent('agent');
      }
      expect(await rt.request('schedule.wait.inspect', args)).toMatchObject({ valid: false, reason_code: 'inactive' });
    } finally {
      await rt.shutdown();
      scheduler.stop();
    }
  });

  it('looks up persisted prior session inputs after restart and keeps running timed followups valid until completion', async () => {
    const root = makeTmp('nano-cli-running-');
    const due = Date.parse('2026-07-01T09:00:00Z');
    const scheduler = new HostScheduler({
      resolveAgentHome: () => root, listAgentIds: () => ['agent'],
      deliver: async payload => rt.request('session.submit', {
        sessionId: 's1', inputId: payload.messageId, mode: 'followup', content: [{ type: 'text', text: 'check' }],
        source: { kind: 'system', actorId: 'agent', channel: 'schedule', messageId: payload.messageId,
          schedule: { id: payload.scheduleId, scheduledAt: payload.scheduledAt, trigger: payload.trigger } },
      }),
    });
    scheduler.useClock(() => due - 3600000);
    const makeRt = () => new CliMainRuntime({
      agents: [{ agentId: 'agent', agentHome: root, mainRuntime: 'codex', workspace: root,
        mode: 'global', revision: '1', provider: 'codex', model: '', modelFallbacks: [] }],
      hostScheduler: scheduler, executableOverrides: { codex: '/nonexistent/codex-not-invoked' },
    });
    let rt = makeRt();
    await rt.start();
    try {
      await rt.request('session.ensure', { agentId: 'agent', sessionId: 's1', ownerId: 'u', cwd: root, revision: '1' });
      const task = await scheduler.create('agent', 's1', {
        title: 'Running check', prompt: 'Check', rrule: 'DTSTART:20260701T090000Z\nRRULE:FREQ=DAILY;COUNT=1',
      });
      // Idle session starts the timed followup turn immediately (not in queuedInputs).
      expect(await scheduler.tickDue(due)).toBe(1);
      expect(await rt.request('schedule.wait.inspect', { agentId: 'agent', sessionId: 's1', scheduleId: task.id })).toMatchObject({
        valid: true, pending_occurrence_id: `schedule:${task.id}:${due}`,
      });
      await rt.drainAgent('agent');
      expect(await rt.request('schedule.wait.inspect', { agentId: 'agent', sessionId: 's1', scheduleId: task.id })).toMatchObject({
        valid: false, reason_code: 'inactive',
      });
      // Cold restart ensuring only s2 must still resolve persisted admission on s1.
      await rt.shutdown();
      rt = makeRt();
      await rt.start();
      await rt.request('session.ensure', { agentId: 'agent', sessionId: 's2', ownerId: 'u', cwd: root, revision: '1' });
      expect(await rt.request('session.lookup', { sessionId: 's1', inputId: `schedule:${task.id}:${due}` })).toMatchObject({
        accepted: true,
      });
    } finally {
      await rt.shutdown();
      scheduler.stop();
    }
  });

  it('produces decodeRuntimeResult-valid 0-based Work pages and evidence for session.submit, session.lookup, and schedule.evidence', async () => {
    const root = makeTmp('nano-cli-rpc-');
    const agentHome = join(root, 'agent');
    const scheduler = new HostScheduler({
      resolveAgentHome: () => agentHome,
      listAgentIds: () => ['ag_rpc'],
      deliver: async () => ({ accepted: true, targetSessionId: 's_rpc' }),
    });
    const rt = new CliMainRuntime({
      agents: [{
        agentId: 'ag_rpc',
        agentHome,
        mainRuntime: 'codex',
        displayName: 'RPC Agent',
        workspace: root,
        mode: 'global',
        revision: 'r1',
        provider: 'codex',
        model: '',
        modelFallbacks: [],
      }],
      hostScheduler: scheduler,
      executableOverrides: { codex: '/nonexistent/codex-not-invoked' },
    });
    await rt.start();
    try {
      await rt.request('session.ensure', {
        sessionId: 's_rpc',
        agentId: 'ag_rpc',
        ownerId: 'u1',
        cwd: root,
        revision: 'r1',
      });

      const beforeLookup = decodeRuntimeResult(
        'session.lookup',
        { sessionId: 's_rpc', inputId: 'in_1' },
        await rt.request('session.lookup', { sessionId: 's_rpc', inputId: 'in_1' }),
      );
      expect(beforeLookup.accepted).toBe(false);
      expect(beforeLookup.pending).toBe(false);

      const submitRaw = await rt.request('session.submit', {
        sessionId: 's_rpc',
        inputId: 'in_1',
        mode: 'steer',
        content: [{ type: 'text', text: 'hello' }],
        source: { kind: 'system', actorId: 'ag_rpc', channel: 'inbox', messageId: 'inbox-wake:1' },
      });
      const submitDecoded = decodeRuntimeResult(
        'session.submit',
        {
          sessionId: 's_rpc',
          inputId: 'in_1',
          mode: 'steer',
          content: [{ type: 'text', text: 'hello' }],
          source: { kind: 'system', actorId: 'ag_rpc', channel: 'inbox', messageId: 'inbox-wake:1' },
        },
        submitRaw,
      );
      expect(submitDecoded.accepted).toBe(true);
      if (submitDecoded.accepted) {
        expect(submitDecoded.acceptedSeq).toBe(2);
      }

      const workPage = decodeRuntimeResult(
        'session.work.root',
        { sessionId: 's_rpc', afterSeq: -1 },
        await rt.request('session.work.root', { sessionId: 's_rpc', afterSeq: -1 }),
      );
      expect(workPage.events[0]?.seq).toBe(0);
      expect(workPage.events.slice(0, 3).map(e => e.type)).toEqual(['request/context', 'turn/start', 'user/message']);

      await rt.drainAgent('ag_rpc');
      const afterLookup = decodeRuntimeResult(
        'session.lookup',
        { sessionId: 's_rpc', inputId: 'in_1' },
        await rt.request('session.lookup', { sessionId: 's_rpc', inputId: 'in_1' }),
      );
      expect(afterLookup.accepted).toBe(true);
      expect(afterLookup.pending).toBe(false);
      expect(afterLookup.acceptedSeq).toBe(2);

      const ev = decodeRuntimeResult(
        'schedule.evidence',
        { sessionId: 's_rpc' },
        await rt.request('schedule.evidence', { sessionId: 's_rpc' }),
      );
      expect(Array.isArray(ev)).toBe(true);
    } finally {
      await rt.shutdown();
      scheduler.stop();
    }
  });

  it('supports canonical and spec-based schedule MCP calls, harvests owner refs from inbox read, and classifies Claude verification portal', async () => {
    const root = makeTmp('nano-cli-sched-');
    const scheduler = new HostScheduler({
      resolveAgentHome: () => join(root, 'agent'),
      listAgentIds: () => ['ag_s'],
      deliver: async () => ({ accepted: true, targetSessionId: 's1' }),
    });
    const bridge = scheduler.asBridge();

    const createdSpec = await bridge.create('ag_s', 's1', {
      name: 'Daily PR Check',
      prompt: 'Check open PRs',
      spec: { kind: 'daily', time: '09:00' },
      timezone: 'Asia/Tokyo',
    }) as { id: string; status: string };
    expect(createdSpec.id).toMatch(/^schedule-/);
    expect(createdSpec.status).toBe('active');

    const paused = await bridge.edit('ag_s', 's1', { id: createdSpec.id, action: 'pause' }) as { status: string };
    expect(paused.status).toBe('paused');
    const listedPaused = await bridge.list('ag_s', 's1', { status: 'paused' }) as { items: Array<{ id: string }> };
    expect(listedPaused.items.map(i => i.id)).toContain(createdSpec.id);
    const triggered = await bridge.edit('ag_s', 's1', { id: createdSpec.id, action: 'trigger' }) as { triggered: boolean };
    expect(triggered.triggered).toBe(true);
    scheduler.stop();

    const turn = {
      turnId: 't1',
      sessionId: 's1',
      conversationId: 'global:ag_s',
      inputSource: 'user' as const,
      interactive: true,
      isExternalEvent: false,
      hasDirectOwnerRequest: false,
      unattendedFallback: 'deny' as const,
      ownerRequestRefs: new Set<string>(),
    };
    const gw = new HostMcpGateway({
      agentId: 'ag_s',
      sessionId: 's1',
      mode: 'global',
      personal: true,
      agentHome: join(root, 'agent'),
      workspace: root,
      getActiveTurn: () => turn,
      isToolAllowed: () => true,
      requestHumanApproval: async () => 'allowed-once',
      onProductCall: async method => {
        if (method === 'inbox') {
          return { delivery: 'participant', messages: [{ id: 'm_owner_42', sender: { type: 'user', is_owner: true }, text: 'Create helper' }] };
        }
        return { ok: true };
      },
      redaction: new SecretRedactionCore(),
    });

    await gw.dispatchToolCall('inbox', { action: 'read', target: 'c1' }, 'call_1', new AbortController().signal);
    expect(turn.ownerRequestRefs.has('m_owner_42')).toBe(true);
    const createRes = await gw.dispatchToolCall(
      'agent_creation',
      { action: 'create', source_message_id: 'm_owner_42', draft: { agent_id: 'helper' } },
      'call_2',
      new AbortController().signal,
    );
    expect(createRes.isError).toBeUndefined();

    const claudeGate = classifyCliError(
      'claude',
      "API Error: Your account can't receive replies from Claude right now. You can find the next step in the Anthropic Verification Portal: https://portal.anthropic.com/verify",
    );
    expect(claudeGate).toEqual({ category: 'cli_auth_required', confirmAuthWithProbe: false });
  });

  it('advances HostScheduler due DSH agent tasks under logical clock via advanceTo', async () => {
    const root = makeTmp('nano-logical-dsh-sched-');
    let nowMs = Date.parse('2026-06-01T00:00:00.000Z');
    const delivered: Array<{ agentId: string; title: string }> = [];
    const scheduler = new HostScheduler({
      resolveAgentHome: () => root,
      listAgentIds: () => ['dsh_eng'],
      deliver: async payload => {
        delivered.push({ agentId: payload.agentId, title: payload.title });
        return { accepted: true, targetSessionId: 'dsh-root' };
      },
    });
    try {
      scheduler.useClock(() => nowMs);
      const created = await scheduler.create('dsh_eng', 'dsh-root', {
        title: 'Logical clock DSH ping',
        prompt: 'check status',
        rrule: 'DTSTART:20260601T000500Z\nRRULE:FREQ=MINUTELY;INTERVAL=5;COUNT=1',
      });
      expect(created.id).toBeTruthy();

      // Advance 4m: not due yet.
      nowMs = Date.parse('2026-06-01T00:04:00.000Z');
      await scheduler.advanceTo(nowMs, ['dsh_eng']);
      expect(delivered).toHaveLength(0);

      // Advance past 5m: fires cleanly for DSH agent.
      nowMs = Date.parse('2026-06-01T00:06:00.000Z');
      await scheduler.advanceTo(nowMs, ['dsh_eng']);
      expect(delivered).toEqual([{ agentId: 'dsh_eng', title: 'Logical clock DSH ping' }]);
    } finally {
      scheduler.stop();
    }
  });

  it('resolves authoritative SingleThread conversationId via callback so per-conversation handoff snapshot is consumed', async () => {
    const root = makeTmp('nano-cli-st-handoff-');
    const handoffs = new RuntimeHandoffStore(root);
    handoffs.save({
      agentId: 'st_ag',
      conversationId: 'conv_dm_A',
      fromRuntime: 'dsh',
      toRuntime: 'codex',
      content: 'Prior DM A context',
    });
    const rt = new CliMainRuntime({
      agents: [{
        agentId: 'st_ag',
        agentHome: join(root, 'agent'),
        mainRuntime: 'codex',
        displayName: 'ST',
        workspace: root,
        mode: 'single_thread',
        revision: 'r1',
        provider: 'codex',
        model: '',
        modelFallbacks: [],
      }],
      handoffs,
      resolveConversationId: sid => (sid === 'sess_random_uuid' ? 'conv_dm_A' : undefined),
    });
    await rt.start();
    try {
      await rt.request('session.ensure', {
        sessionId: 'sess_random_uuid',
        agentId: 'st_ag',
        ownerId: 'u1',
        cwd: root,
        revision: 'r1',
      });
      // Confirm session header captured conv_dm_A rather than random sessionId.
      const consumed = handoffs.consume('st_ag', 'conv_dm_A');
      expect(consumed?.content).toBe('Prior DM A context');
    } finally {
      await rt.shutdown();
      handoffs.close();
    }
  });
});
