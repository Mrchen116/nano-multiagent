import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  PA_RECEIVER_REPRESENTATION_NOTE,
  PA_REPRESENTATION_RULE,
} from '@nano/product-contracts/pa-representation';
import {
  buildCliMainSystemPrompt,
  classifyInputSource,
  CliDreamingRunner,
  CliMainRuntime,
  consolidationPrompt,
  extractionPrompt,
  extractionPromptForRole,
  HostMcpGateway,
  HostToolSecurityGate,
  LocalCliWorkers,
  mergeTurnRoutes,
  SecretRedactionCore,
  type ActiveTurnContext,
} from '../src/index.js';
import { selectDreamingBatch, type SourceEvent } from '../src/ledger/dreaming-sources.js';
import * as driversModule from '../src/drivers/drivers.js';
import * as reportBridgeModule from '../src/drivers/report-bridge.js';

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  return haystack.split(needle).length - 1;
}

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Three-state route return_to_agent across classifyInputSource, HostToolSecurityGate, and CliMainRuntime', () => {
  it('classifies represented inputs as return_to_agent only for non-PA sessions and merges routes safely', () => {
    const repSource = {
      kind: 'represented',
      actorId: 'agent:pa_owner',
      channel: 'web',
      messageId: 'msg_rep_1',
      represents: { id: 'u_owner', name: 'Owner' },
    };

    const nonPa = classifyInputSource(repSource, false);
    expect(nonPa).toEqual({
      inputSource: 'user',
      route: 'return_to_agent',
      interactive: false,
      isExternalEvent: false,
      ownerRequestId: 'msg_rep_1',
    });

    const pa = classifyInputSource(repSource, true);
    expect(pa).toEqual({
      inputSource: 'schedule',
      route: 'unattended',
      interactive: false,
      isExternalEvent: false,
    });

    const impersonated = classifyInputSource({ ...repSource, pa_agent_id: 'pa_owner' }, false);
    expect(impersonated.route).toBe('unattended');
    expect(impersonated.ownerRequestId).toBeUndefined();

    const externalEvent = classifyInputSource({ ...repSource, channel: 'event:webhook' }, false);
    expect(externalEvent).toEqual({
      inputSource: 'external_event',
      route: 'unattended',
      interactive: false,
      isExternalEvent: true,
    });

    expect(mergeTurnRoutes('unattended', 'return_to_agent')).toBe('return_to_agent');
    expect(mergeTurnRoutes('return_to_agent', 'unattended')).toBe('return_to_agent');
    expect(mergeTurnRoutes('return_to_agent', 'interactive')).toBe('interactive');
  });

  it('allows mounted ordinary mcp__* tools on return_to_agent while blocking confirmation-gated tools without silent unattendedFallback or approval popups', async () => {
    const approvalCalls: string[] = [];
    const gate = new HostToolSecurityGate({
      isToolAllowed: () => true,
      requestHumanApproval: async req => {
        approvalCalls.push(req.summary);
        return 'allowed-once';
      },
    });

    const returnToAgentDenyFallback: ActiveTurnContext = {
      turnId: 't_rep',
      sessionId: 's_rep',
      conversationId: 'c_rep',
      inputSource: 'user',
      route: 'return_to_agent',
      interactive: false,
      isExternalEvent: false,
      hasDirectOwnerRequest: false,
      unattendedFallback: 'deny',
      ownerRequestRefs: new Set(['msg_rep_1']),
    };
    const returnToAgentAllowFallback: ActiveTurnContext = {
      ...returnToAgentDenyFallback,
      unattendedFallback: 'allow',
    };

    // Ordinary mounted third-party MCP calls succeed on return_to_agent even when unattendedFallback is 'deny'
    expect(gate.evaluate('mcp__calendar__list_events', {}, returnToAgentDenyFallback)).toEqual({
      allow: true,
      requiresHumanApproval: false,
    });
    expect(gate.evaluate('dynamic_mcp', { action: 'call', tool: 'mcp__calendar__list_events' }, returnToAgentDenyFallback)).toEqual({
      allow: true,
      requiresHumanApproval: false,
    });

    // If contaminated by external_event, MCP proxy calls remain fail-closed!
    expect(
      gate.evaluate('mcp__calendar__list_events', {}, { ...returnToAgentAllowFallback, isExternalEvent: true }).allow,
    ).toBe(false);

    // Read-only computer_use / dynamic_mcp / external_credential metadata queries still pass
    expect(gate.evaluate('computer_use', { surface: 'browser', action: 'snapshot' }, returnToAgentDenyFallback)).toEqual({
      allow: true,
      requiresHumanApproval: false,
    });
    expect(gate.evaluate('external_credential', { action: 'list' }, returnToAgentDenyFallback)).toEqual({
      allow: true,
      requiresHumanApproval: false,
    });
    expect(gate.evaluate('dynamic_mcp', { action: 'status' }, returnToAgentDenyFallback)).toEqual({
      allow: true,
      requiresHumanApproval: false,
    });

    // Confirmation-gated actions NEVER auto-allow via unattendedFallback: 'allow' and NEVER call requestHumanApproval
    const gatedCalls: Array<[string, Record<string, unknown>]> = [
      ['computer_use', { surface: 'browser', action: 'click' }],
      ['external_credential', { action: 'request', consumer_id: 'gh', credential_slot: 'pat' }],
      ['external_credential', { action: 'clear', consumer_id: 'gh', credential_slot: 'pat' }],
      ['external_credential', { action: 'run_cli', consumer_id: 'gh', credential_slot: 'pat', command: 'gh' }],
      ['dynamic_mcp', { action: 'mount', server_name: 'amap' }],
      ['dynamic_mcp', { action: 'unmount', server_name: 'amap' }],
    ];

    for (const [tool, args] of gatedCalls) {
      const decision = gate.evaluate(tool, args, returnToAgentAllowFallback);
      expect(decision.allow, `${tool}(${JSON.stringify(args)})`).toBe(false);
      if (!decision.allow) {
        expect(decision.reason).toMatch(/direct confirmation from the represented user/i);
      }
      await expect(
        gate.enforce(tool, args, returnToAgentAllowFallback, new AbortController().signal),
      ).rejects.toThrow(/direct confirmation from the represented user/i);
    }
    expect(approvalCalls).toEqual([]);
  });

  it('denies escalated native CLI permissions on return_to_agent without popping approval cards or silently allowing via unattendedFallback, and propagates ownerRef to CLI & Dreaming', async () => {
    const root = makeTempDir('nano-cli-rep-e2e-');
    const agentHome = join(root, 'agent-home');
    const workspace = join(root, 'workspace');
    mkdirSync(workspace, { recursive: true });
    const dumpFile = join(root, 'captured-codex.jsonl');
    const fakeCodexFile = join(root, 'fake-rep-codex.mjs');

    const fakeCodex = writeCliFixture(
      fakeCodexFile,
      `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const dumpFile = ${JSON.stringify(dumpFile)};
const rl = createInterface({ input: process.stdin });
let pendingApprovalId = null;
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');

rl.on('line', line => {
if (!line.trim()) return;
const msg = JSON.parse(line);
appendFileSync(dumpFile, JSON.stringify(msg) + '\\n');
if (msg.id !== undefined && !msg.method && msg.id === pendingApprovalId) {
  pendingApprovalId = null;
  const decisionText = 'Decision=' + JSON.stringify(msg.result);
  send({
    method: 'item/agentMessage/delta',
    params: { threadId: 'rep-t1', turnId: 'turn-1', delta: decisionText },
  });
  send({
    method: 'turn/completed',
    params: {
      threadId: 'rep-t1',
      turn: {
        id: 'turn-1',
        status: 'completed',
        items: [{ id: 'm1', type: 'agentMessage', phase: 'final_answer', text: decisionText }],
      },
    },
  });
  return;
}
if (msg.method === 'initialize') {
  send({ id: msg.id, result: { ok: true } });
  return;
}
if (msg.method === 'thread/start') {
  send({ id: msg.id, result: { thread: { id: 'rep-t1' }, model: 'gpt-5' } });
  return;
}
if (msg.method === 'turn/start') {
  const text = msg.params.input?.[0]?.text ?? '';
  send({ id: msg.id, result: { turn: { id: 'turn-1' } } });
  send({ method: 'turn/started', params: { threadId: 'rep-t1', turn: { id: 'turn-1' } } });
  if (text.includes('<recent-transcript>') || text.includes('<rollout-summary>')) {
    const answer = text.includes('<recent-transcript>')
      ? JSON.stringify({ rollout_summary: 'Owner PA asked for daily 22:30 review.', rollout_slug: 'review' })
      : 'no-op consolidation';
    send({
      method: 'turn/completed',
      params: {
        threadId: 'rep-t1',
        turn: { id: 'turn-1', status: 'completed', items: [{ id: 'm-d', type: 'agentMessage', phase: 'final_answer', text: answer }] },
      },
    });
    return;
  }
  pendingApprovalId = 777;
  send({
    id: 777,
    method: 'item/commandExecution/requestApproval',
    params: {
      threadId: 'rep-t1',
      turnId: 'turn-1',
      itemId: 'cmd-1',
      command: 'rm -rf /important',
      cwd: ${JSON.stringify(workspace)},
      availableDecisions: ['accept', 'decline'],
    },
  });
}
});
`,
    );

    const cfg: AgentConfiguration = {
      agentId: 'st_expert',
      agentHome,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      workspace,
      mode: 'single_thread',
      revision: 'rev-1',
      approval: { unattendedFallback: 'allow' },
    };

    const approvalNotifications: unknown[] = [];
    const assistantDeltas: string[] = [];
    const runtime = new CliMainRuntime({
      agents: [cfg],
      executableOverrides: { codex: fakeCodex },
    });
    runtime.onNotification((method, params) => {
      if (method === 'approval.request') approvalNotifications.push(params);
      if (method === 'session.stream') {
        const frame = (params as { frame?: { type?: string; chunk?: { text?: string } } }).frame;
        if (frame?.type === 'chunk' && typeof frame.chunk?.text === 'string') assistantDeltas.push(frame.chunk.text);
      }
    });

    await runtime.start();
    try {
      await runtime.request('session.ensure', {
        sessionId: 'sess-rep-1',
        agentId: 'st_expert',
        ownerId: '00000000-0000-0000-0000-000000000099',
        ownerRef: 'u_owner99',
        cwd: workspace,
        revision: 'rev-1',
      });

      await runtime.request('session.submit', {
        sessionId: 'sess-rep-1',
        inputId: 'in-rep-1',
        mode: 'followup',
        content: [{ type: 'text', text: 'Create daily 22:30 review' }],
        source: {
          kind: 'represented',
          actorId: 'agent:pa_main',
          channel: 'web',
          messageId: 'raw-msg-rep-1',
          directHumanText: 'Create daily 22:30 review',
          represents: { id: 'u_owner99', name: 'Alice' },
          sender: { id: 'a_pa_main', name: 'Alice PA', type: 'agent', represents: { id: 'u_owner99', name: 'Alice' } },
        },
      });
      await runtime.drainAgent('st_expert');

      // Must NOT emit owner approval card, and must decline native escalation even though unattendedFallback === 'allow'
      expect(approvalNotifications).toEqual([]);
      expect(assistantDeltas.join('')).toContain('"decision":"decline"');
      const workPage = (await runtime.request('session.work.root', {
        sessionId: 'sess-rep-1',
        afterSeq: -1,
      })) as { events: Array<{ type: string; data: Record<string, unknown> }> };
      const notices = workPage.events.filter(e => e.type === 'system/notice');
      expect(JSON.stringify(notices)).toMatch(/direct confirmation from the represented user/i);

      // Verify Dreaming runs on the represented SingleThread message and receives <bound_administrator>u_owner99</bound_administrator>
      const runner = new CliDreamingRunner({
        getConfig: () => cfg,
        getMemoryContext: id => runtime.dreamingContext(id),
        references: {
          messageRef: (_agent, id) => (id === 'raw-msg-rep-1' ? 'm_rep_short' : id),
          conversationRef: (_agent, id) => id,
        },
        executableOverrides: { codex: fakeCodex },
      });
      const dreamRes = await runner.run('st_expert', {
        sessionId: 'sess-rep-1',
        turn: 1,
        requestRef: 'm_rep_short',
      });
      expect(dreamRes.status).toBe('completed');

      const { readFileSync } = await import('node:fs');
      const wireLines = readFileSync(dumpFile, 'utf8')
        .trim()
        .split('\n')
        .map(line => JSON.parse(line) as { method?: string; params?: Record<string, unknown> });

      const threadStarts = wireLines.filter(m => m.method === 'thread/start');
      expect(String(threadStarts[0]?.params?.developerInstructions ?? '')).toContain(
        'Your bound administrator (owner) user reference is u_owner99.',
      );

      const turnStarts = wireLines.filter(m => m.method === 'turn/start');
      const dreamingPrompts = turnStarts
        .map(m => String((m.params?.input as Array<{ text?: string }> | undefined)?.[0]?.text ?? ''))
        .filter(text => text.includes('<main_agent_background>'));
      expect(dreamingPrompts.length).toBeGreaterThanOrEqual(2);
      for (const dp of dreamingPrompts) {
        expect(dp).toContain('<bound_administrator>u_owner99</bound_administrator>');
      }
    } finally {
      await runtime.shutdown();
    }
  });
});
