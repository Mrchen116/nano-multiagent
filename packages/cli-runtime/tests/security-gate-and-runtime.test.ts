import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  CliMainRuntime,
  HostToolSecurityGate,
  type ActiveTurnContext,
} from '../src/index.js';
import { classifyInputSource } from '../src/runtime/cli-main-runtime.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeFakeCodexScript(dir: string): string {
  const scriptPath = join(dir, 'fake-codex.mjs');
  const content = `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
let threadId = 'codex-thread-1';
let turnSeq = 0;
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { ok: true } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/start') {
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'thread/resume') {
    if (process.env.FAKE_FAIL_RESUME === '1') {
      process.stdout.write(JSON.stringify({ id: msg.id, error: { message: 'thread not found' } }) + '\\n');
      return;
    }
    threadId = msg.params.threadId;
    process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: threadId }, model: 'gpt-5' } }) + '\\n');
    return;
  }
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turnSeq);
    const text = msg.params.input?.[0]?.text ?? '';
    process.stdout.write(JSON.stringify({ id: msg.id, result: { turn: { id: turnId } } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'turn/started', params: { threadId, turn: { id: turnId } } }) + '\\n');
    if (text.includes('TRIGGER_RATE_LIMIT')) {
      process.stdout.write(JSON.stringify({
        method: 'turn/completed',
        params: { threadId, turn: { id: turnId, status: 'failed', error: { message: '429 usage_limit exceeded' } } },
      }) + '\\n');
      return;
    }
    process.stdout.write(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: 'Hello ' } }) + '\\n');
    process.stdout.write(JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId, turnId, delta: 'CLI!' } }) + '\\n');
    process.stdout.write(JSON.stringify({
      method: 'turn/completed',
      params: {
        threadId,
        turn: {
          id: turnId,
          status: 'completed',
          items: [{ id: 'm-' + turnSeq, type: 'agentMessage', phase: 'final_answer', text: 'Hello CLI!' }],
        },
      },
    }) + '\\n');
  }
});
`;
  return writeCliFixture(scriptPath, content);
}

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('HostToolSecurityGate fail-closed & interactive approval matrix', () => {
  const approvals: string[] = [];
  const gate = new HostToolSecurityGate({
    isToolAllowed: () => true,
    requestHumanApproval: async req => {
      approvals.push(req.summary);
      return 'allowed-once';
    },
  });

  const externalTurn: ActiveTurnContext = {
    turnId: 't1',
    sessionId: 's1',
    conversationId: 'c1',
    inputSource: 'external_event',
    interactive: false,
    isExternalEvent: true,
    hasDirectOwnerRequest: false,
    unattendedFallback: 'allow',
    ownerRequestRefs: new Set(),
  };

  const unattendedAllowTurn: ActiveTurnContext = {
    ...externalTurn,
    inputSource: 'schedule',
    isExternalEvent: false,
    unattendedFallback: 'allow',
  };

  const interactiveTurn: ActiveTurnContext = {
    ...externalTurn,
    inputSource: 'user',
    interactive: true,
    isExternalEvent: false,
    hasDirectOwnerRequest: true,
    ownerRequestRefs: new Set(['msg_owner_1']),
  };

  it('blocks external_event turns fail-closed across all sensitive tools including dynamic_mcp(call)', () => {
    expect(gate.evaluate('external_credential', { action: 'request' }, externalTurn).allow).toBe(false);
    expect(gate.evaluate('dynamic_mcp', { action: 'mount' }, externalTurn).allow).toBe(false);
    expect(gate.evaluate('dynamic_mcp', { action: 'call', tool: 'mcp__x__y' }, externalTurn).allow).toBe(false);
    expect(gate.evaluate('mcp__x__y', {}, externalTurn).allow).toBe(false);
    expect(gate.evaluate('computer_use', { surface: 'browser', action: 'click' }, externalTurn).allow).toBe(false);
    expect(gate.evaluate('propose_event_source', { action: 'create' }, externalTurn).allow).toBe(false);
    expect(gate.evaluate('agent_management', { action: 'update', source_message_id: 'm1' }, externalTurn).allow).toBe(false);
  });

  it('blocks unattended external_credential & dynamic_mcp(mount/unmount) even when unattendedFallback is allow', () => {
    expect(gate.evaluate('external_credential', { action: 'run_cli' }, unattendedAllowTurn).allow).toBe(false);
    expect(gate.evaluate('external_credential', { action: 'clear' }, unattendedAllowTurn).allow).toBe(false);
    expect(gate.evaluate('dynamic_mcp', { action: 'mount' }, unattendedAllowTurn).allow).toBe(false);
    expect(gate.evaluate('dynamic_mcp', { action: 'unmount' }, unattendedAllowTurn).allow).toBe(false);
    expect(gate.evaluate('propose_event_source', { action: 'create' }, unattendedAllowTurn)).toMatchObject({
      allow: false,
      code: 'fail_closed',
    });
    const classified = classifyInputSource({ kind: 'system', channel: 'product-signal', messageId: 'ps-1' }, true);
    expect(classified).toMatchObject({ route: 'unattended', interactive: false, isExternalEvent: false });
    expect(
      gate.evaluate('propose_event_source', { action: 'create' }, {
        ...unattendedAllowTurn,
        inputSource: classified.inputSource,
        route: classified.route,
      }),
    ).toMatchObject({ allow: false, code: 'fail_closed' });
  });

  it('routes interactive mutating tools to human approval and enforces owner source_message_id on agent_management', () => {
    const clearDecision = gate.evaluate('external_credential', { action: 'clear', consumer_id: 'c', credential_slot: 's' }, interactiveTurn);
    expect(clearDecision.allow && clearDecision.requiresHumanApproval).toBe(true);

    const mountDecision = gate.evaluate('dynamic_mcp', { action: 'mount', server_name: 'srv' }, interactiveTurn);
    expect(mountDecision.allow && mountDecision.requiresHumanApproval).toBe(true);

    const missingSrc = gate.evaluate('agent_management', { action: 'update' }, interactiveTurn);
    expect(missingSrc.allow).toBe(false);

    const validSrc = gate.evaluate('agent_management', { action: 'update', source_message_id: 'msg_owner_1' }, interactiveTurn);
    expect(validSrc.allow && !validSrc.requiresHumanApproval).toBe(true);
  });

  it('allows only the PA read actions across turns and requires current owner provenance for Crewden writes', () => {
    const background: ActiveTurnContext[] = [
      externalTurn, unattendedAllowTurn,
      { ...unattendedAllowTurn, inputSource: 'heartbeat' },
      { ...unattendedAllowTurn, inputSource: 'proactive' },
      { ...unattendedAllowTurn, route: 'return_to_agent' },
      { ...interactiveTurn, isExternalEvent: true },
    ];
    const reads = {
      agent_management: ['list', 'get', 'get_role'],
      node_management: ['list', 'get'],
      agent_creation: ['options', 'status'],
      crewden: ['describe', 'query', 'status'],
      personal_sources: ['list'],
    };
    for (const [name, actions] of Object.entries(reads)) {
      for (const turn of [...background, interactiveTurn]) {
        for (const action of actions) {
          expect(gate.evaluate(name, { action }, turn), name + '.' + action)
            .toEqual({ allow: true, requiresHumanApproval: false });
        }
      }
      for (const turn of background) {
        for (const action of ['unknown', [actions[0]], 'refresh_workers', 'rename', 'reconnect', 'set_enabled', 'create', 'request', 'resume', 'cancel']) {
          expect(gate.evaluate(name, { action, source_message_id: 'msg_owner_1' }, turn).allow).toBe(false);
        }
      }
    }
    for (const action of ['request', 'resume', 'cancel']) {
      const args = { action, source_message_id: 'msg_owner_1' };
      expect(gate.evaluate('crewden', args, interactiveTurn).allow).toBe(true);
      expect(gate.evaluate('crewden', args, { ...interactiveTurn, ownerRequestRefs: new Set() }).allow).toBe(false);
      expect(gate.evaluate('crewden', { action }, interactiveTurn).allow).toBe(false);
    }

    for(const [tool,action] of [['personal_sources','include'],['personal_sources','exclude'],['node_management','rename'],['agent_management','update_role'],['agent_creation','create']] as const){
      const args={action,source_message_id:'msg_owner_1'};
      expect(gate.evaluate(tool,args,{...interactiveTurn,ownerRequestRefs:new Set()}).allow).toBe(false);
      expect(gate.evaluate(tool,args,interactiveTurn).allow).toBe(true);
    }

    // Interactive writes require current turn's verified owner source_message_id
    expect(gate.evaluate('node_management', { action: 'rename', node_id: 'n1', alias: 'Studio' }, interactiveTurn).allow).toBe(false);
    expect(gate.evaluate('node_management', { action: 'rename', node_id: 'n1', alias: 'Studio', source_message_id: 'stale_msg' }, interactiveTurn).allow).toBe(false);
    expect(gate.evaluate('node_management', { action: 'rename', node_id: 'n1', alias: 'Studio', source_message_id: 'msg_owner_1' }, interactiveTurn)).toEqual({
      allow: true,
      requiresHumanApproval: false,
    });
    expect(gate.evaluate('agent_management', { action: 'reconnect', agent_id: 'a1', force_unverified: true, source_message_id: 'stale_msg' }, interactiveTurn).allow).toBe(false);
    expect(gate.evaluate('agent_management', { action: 'reconnect', agent_id: 'a1', force_unverified: true, source_message_id: 'msg_owner_1' }, interactiveTurn)).toEqual({
      allow: true,
      requiresHumanApproval: false,
    });
  });
});

describe('CliMainRuntime end-to-end turn, streaming, commands, and health signaling', () => {
  it('runs a full turn, emits streaming deltas, persists ledger events, handles commands, and classifies rate limits', async () => {
    const root = makeTempDir('nano-cli-rt-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    const fakeCodex = makeFakeCodexScript(root);

    const cfg: AgentConfiguration = {
      agentId: 'agent-cli-1',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
    };

    const deltas: string[] = [];
    const healthEvents: Array<{ status: string; category?: string }> = [];
    const runtime = new CliMainRuntime({
      agents: [cfg],
      idleTimeoutMs: 60_000,
      executableOverrides: { codex: fakeCodex },
      onHealthSignal: ev => healthEvents.push({ status: ev.status, category: ev.category }),
    });
    const statusTransitions: string[] = [];
    runtime.onNotification((method, value) => {
      if (method === 'session.stream') {
        const frame = (value as { frame?: { type?: string; chunk?: { text?: string } } }).frame;
        if (frame?.type === 'chunk' && typeof frame.chunk?.text === 'string') deltas.push(frame.chunk.text);
      } else if (method === 'session.status') {
        statusTransitions.push((value as { status: string }).status);
      }
    });

    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-1',
        agentId: 'agent-cli-1',
        ownerId: 'owner-1',
        cwd: workspace,
        revision: 'rev-1',
      });
      const receipt = (await runtime.request('session.submit', {
        sessionId: 'sess-1',
        inputId: 'in-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Say hello' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm1' },
      })) as { accepted: boolean; seq: number };
      expect(receipt.accepted).toBe(true);

      await runtime.drainAgent('agent-cli-1');
      expect(deltas.join('')).toBe('Hello CLI!');
      expect(runtime.getSessionState('sess-1')).toBe('idle_warm');
      expect(statusTransitions).toEqual(['running', 'idle']);

      const workPage = (await runtime.request('session.work.root', { sessionId: 'sess-1', afterSeq: -1 })) as {
        events: Array<{ type: string }>;
      };
      expect(workPage.events.map(e => e.type)).toEqual([
        'request/context',
        'turn/start',
        'user/message',
        'assistant/message',
        'turn/end',
      ]);

      // Explicit unsupported DSH commands & RPCs
      const compactRes = (await runtime.request('session.command', {
        sessionId: 'sess-1',
        id: 'cmd-1',
        action: 'compact',
      })) as { success: boolean };
      expect(compactRes.success).toBe(false);

      await expect(runtime.request('session.fork', { sessionId: 'sess-1', messageId: 'm1', operationId: 'op1' })).rejects.toMatchObject({
        code: 'unsupported_for_main_runtime',
      });
      await expect(runtime.request('trajectory.prepare', { rootAgentId: 'agent-cli-1' })).rejects.toMatchObject({
        code: 'trajectory_unsupported_for_runtime',
      });

      // Trigger rate limit failure -> degraded_paused & cli_rate_limited signal
      await runtime.request('session.submit', {
        sessionId: 'sess-1',
        inputId: 'in-2',
        mode: 'followup',
        content: [{ type: 'text', text: 'TRIGGER_RATE_LIMIT' }],
        source: { kind: 'human', actorId: 'owner-1', channel: 'web', messageId: 'm2' },
      });
      await runtime.drainAgent('agent-cli-1');
      expect(runtime.getSessionState('sess-1')).toBe('degraded_paused');
      expect(healthEvents.at(-1)).toEqual({ status: 'degraded', category: 'cli_rate_limited' });
    } finally {
      await runtime.shutdown();
    }
  });

  it('classifies event-source-diagnostic as fail-closed unattended external_event and aligns external CLI system prompt + tool descriptions', async () => {
    const { classifyInputSource } = await import('../src/runtime/cli-main-runtime.js');
    const { buildCliMainSystemPrompt } = await import('../src/runtime/prompt-builder.js');
    const { HostMcpGateway } = await import('../src/mcp/host-gateway.js');
    const { SecretRedactionCore } = await import('../src/credentials/redaction-core.js');

    const classified = classifyInputSource(
      { kind: 'system', actorId: 'daily-zen', channel: 'event-source-diagnostic', messageId: 'diag-1' },
      false,
    );
    expect(classified).toEqual({
      inputSource: 'external_event',
      route: 'unattended',
      interactive: false,
      isExternalEvent: true,
    });

    const built = await buildCliMainSystemPrompt({
      config: {
        agentId: 'daily-zen',
        mainRuntime: 'codex',
        provider: 'codex',
        model: 'gpt-5',
        workspace: '/tmp/ws',
        mode: 'global',
        revision: '1',
      },
      runtime: 'codex',
      agentHome: '/tmp/home',
      enabledTools: ['inbox', 'events', 'propose_event_source', 'send_message'],
      ownerRef: 'u_owner1',
    });
    expect(built.prompt).toContain('host diagnostic wake');
    expect(built.prompt).toContain('[事件源设置页](settings_url)');
    expect(built.prompt).toContain('never send Crewden relative links to external channels');

    const gateway = new HostMcpGateway({
      agentId: 'daily-zen',
      sessionId: 's-1',
      mode: 'global',
      personal: false,
      agentHome: '/tmp/home',
      workspace: '/tmp/ws',
      isToolAllowed: () => true,
      getActiveTurn: () => undefined,
      requestHumanApproval: async () => 'rejected',
      redaction: new SecretRedactionCore(),
      onProductCall: async () => ({ ok: true }),
      onToolTrace: () => {},
    });
    const tools = gateway.listHostTools();
    const eventsTool = tools.find(t => t.name === 'events');
    const proposeTool = tools.find(t => t.name === 'propose_event_source');
    expect(eventsTool?.description).toContain('settings_url');
    expect(proposeTool?.description).toContain('event-source-diagnostic');
  });
});
