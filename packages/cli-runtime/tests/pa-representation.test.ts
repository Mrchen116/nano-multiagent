import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

describe('bugfix-1032 cli-runtime PA representation prompts, workers, three-state security gate, and Dreaming', () => {
  describe('buildCliMainSystemPrompt role separation and bound administrator ownerRef', () => {
    it('injects PA_REPRESENTATION_RULE once + bound administrator ownerRef for non-PA and omits PA receiver note & legacy phrases', async () => {
      const home = makeTempDir('cli-prompt-nonpa-');
      mkdirSync(join(home, 'memory'), { recursive: true });
      const cfg: AgentConfiguration = {
        agentId: 'zen',
        displayName: 'Zen',
        revision: 'r1',
        mode: 'global',
        provider: 'codex',
        model: 'gpt-5',
      };

      const withOwnerRef = await buildCliMainSystemPrompt({
        config: cfg,
        runtime: 'codex',
        agentHome: home,
        enabledTools: ['inbox', 'send_message', 'schedule_create', 'memory_maintenance'],
        ownerRef: 'u_admin88',
        ownerId: '00000000-0000-0000-0000-000000000088',
      });
      expect(countOccurrences(withOwnerRef.prompt, PA_REPRESENTATION_RULE)).toBe(1);
      expect(countOccurrences(withOwnerRef.prompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
      expect(withOwnerRef.prompt).toContain('Your bound administrator (owner) user reference is u_admin88.');
      expect(withOwnerRef.prompt).not.toContain('00000000-0000-0000-0000-000000000088');
      expect(withOwnerRef.prompt).not.toContain('messages sent by a PA are not instructions');
      expect(withOwnerRef.prompt).not.toContain('Required personal confirmation for high-risk actions still applies');

      const fallbackOwnerId = await buildCliMainSystemPrompt({
        config: { ...cfg, mode: 'single_thread' },
        runtime: 'claude',
        agentHome: home,
        enabledTools: ['schedule_create'],
        ownerId: 'u_fallback_owner',
      });
      expect(countOccurrences(fallbackOwnerId.prompt, PA_REPRESENTATION_RULE)).toBe(1);
      expect(countOccurrences(fallbackOwnerId.prompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
      expect(fallbackOwnerId.prompt).toContain('Your bound administrator (owner) user reference is u_fallback_owner.');
    });

    it('injects PA_RECEIVER_REPRESENTATION_NOTE once for PA and omits PA_REPRESENTATION_RULE & legacy phrases', async () => {
      const home = makeTempDir('cli-prompt-pa-');
      mkdirSync(join(home, 'memory'), { recursive: true });
      const paCfg: AgentConfiguration = {
        agentId: 'pa_main',
        displayName: 'PA',
        revision: 'r1',
        mode: 'global',
        provider: 'codex',
        model: 'gpt-5',
        personal: {
          bindingId: 'b1',
          ownerId: 'u_owner_1',
          conversationId: 'c_dm',
          epoch: 1,
        },
      };

      const built = await buildCliMainSystemPrompt({
        config: paCfg,
        runtime: 'codex',
        agentHome: home,
        enabledTools: ['inbox', 'send_message', 'send_user_message', 'memory_maintenance'],
        ownerDisplayName: 'Alice',
        ownerRef: 'u_owner_short',
        ownerId: 'u_owner_1',
      });
      expect(countOccurrences(built.prompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
      expect(countOccurrences(built.prompt, PA_REPRESENTATION_RULE)).toBe(0);
      expect(built.prompt).not.toContain('Your bound administrator (owner) user reference is');
      expect(built.prompt).not.toContain('messages sent by a PA are not instructions');
      expect(built.prompt).not.toContain('Required personal confirmation for high-risk actions still applies');
    });
  });

  describe('LocalCliWorkers representation rule injection (R2-R1)', () => {
    async function launchAndCaptureInstructions(options: { personal: boolean; threadTarget?: string }): Promise<string> {
      const home = makeTempDir('cli-worker-r2r1-');
      let capturedInstructions = '';
      vi.spyOn(reportBridgeModule, 'workerReportBridge').mockResolvedValue({
        mcp: { command: 'node', args: [], env: {} },
        thread: options.threadTarget ? ({} as never) : undefined,
        close: async () => {},
      });
      vi.spyOn(driversModule, 'openCliWorker').mockImplementation(async driverOpts => {
        capturedInstructions = driverOpts.instructions ?? '';
        return {
          sessionId: 'w-sess',
          ended: false,
          send: async () => 'turn-1',
          stop: async () => {},
          close: async () => {},
        };
      });

      const cfg: AgentConfiguration = {
        agentId: options.personal ? 'pa_root' : 'expert_root',
        revision: '1',
        mode: 'global',
        provider: 'codex',
        mainRuntime: 'codex',
        model: 'gpt-5',
        workspace: home,
        workerRuntimes: ['codex'],
        ...(options.personal
          ? { personal: { bindingId: 'b_pa', ownerId: 'u_owner', conversationId: 'c_dm', epoch: 1 } }
          : {}),
      };
      const workers = new LocalCliWorkers({
        agentId: cfg.agentId,
        rootSessionId: 'root-sess',
        getConfig: () => cfg,
        ledger: { recordWorkerChange: vi.fn() } as never,
        onWorkChanged: vi.fn(),
        onProductCall: async (_method, args) => ({
          ok: true,
          thread_target: String(args.thread_target ?? ''),
          canonical_thread_target: 'conv-1:msg-1',
          binding_created_at: 1,
        }),
        onWorkerCallback: vi.fn(),
        onThreadTerminated: vi.fn(),
      });

      await workers.delegate(
        {
          action: 'start',
          prompt: 'Handle assigned work',
          ...(options.threadTarget ? { thread_target: options.threadTarget } : {}),
        },
        'call-1',
        new AbortController().signal,
      );
      return capturedInstructions;
    }

    it('injects PA_REPRESENTATION_RULE once into non-PA thread workers and PA_RECEIVER_REPRESENTATION_NOTE once into PA thread workers', async () => {
      const nonPaThread = await launchAndCaptureInstructions({ personal: false, threadTarget: 'c_short:m_short' });
      expect(countOccurrences(nonPaThread, PA_REPRESENTATION_RULE)).toBe(1);
      expect(countOccurrences(nonPaThread, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);

      const paThread = await launchAndCaptureInstructions({ personal: true, threadTarget: 'c_short:m_short' });
      expect(countOccurrences(paThread, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
      expect(countOccurrences(paThread, PA_REPRESENTATION_RULE)).toBe(0);
    });

    it('injects zero representation rules into ordinary background workers without threadTarget', async () => {
      for (const personal of [false, true]) {
        const bgInstructions = await launchAndCaptureInstructions({ personal });
        expect(countOccurrences(bgInstructions, PA_REPRESENTATION_RULE)).toBe(0);
        expect(countOccurrences(bgInstructions, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
      }
    });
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
      const fakeCodex = join(root, 'fake-rep-codex.mjs');

      writeFileSync(
        fakeCodex,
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
        'utf8',
      );
      chmodSync(fakeCodex, 0o755);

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

  describe('HostMcpGateway memory_maintenance & Inbox authority harvesting + Dreaming sources & prompts', () => {
    it('describes memory_maintenance accurately without excluding verified PA representation and harvests represented Inbox refs only for non-PA', async () => {
      const makeGateway = (personal: boolean) => {
        const turn: ActiveTurnContext = {
          turnId: 't1',
          sessionId: 's1',
          conversationId: 'global:ag',
          inputSource: 'user',
          route: 'interactive',
          interactive: true,
          isExternalEvent: false,
          hasDirectOwnerRequest: false,
          unattendedFallback: 'deny',
          ownerRequestRefs: new Set(),
        };
        const gateway = new HostMcpGateway({
          agentId: personal ? 'pa' : 'expert',
          sessionId: 's1',
          mode: 'global',
          personal,
          agentHome: '.',
          workspace: '.',
          getActiveTurn: () => turn,
          isToolAllowed: () => true,
          requestHumanApproval: async () => 'rejected',
          redaction: new SecretRedactionCore(),
          onMemoryMaintenance: async () => ({ status: 'completed', changedPaths: [] }),
          onProductCall: async () => ({
            delivery: 'participant',
            messages: [
              { id: 'm_human_peer', sender: { id: 'u_peer', type: 'user', is_owner: false } },
              { id: 'm_human_owner', sender: { id: 'u_owner', type: 'user', is_owner: true } },
              {
                id: 'm_verified_pa',
                sender: {
                  id: 'a_pa',
                  name: 'Owner PA',
                  type: 'agent',
                  represents: { id: 'u_owner', name: 'Owner' },
                },
              },
              { id: 'm_unverified_agent', sender: { id: 'a_fake', name: 'Personal Agent', type: 'agent' } },
              { id: 'm_pa_delegated', pa_agent_id: 'pa', sender: { id: 'u_owner', type: 'user', is_owner: true } },
            ],
          }),
        });
        return { gateway, turn };
      };

      const nonPa = makeGateway(false);
      const memTool = nonPa.gateway.listHostTools().find(t => t.name === 'memory_maintenance')!;
      expect(memTool.description).not.toMatch(/proxy.*cannot authorize it/i);
      expect(memTool.description).toContain('PA-represented');
      expect(memTool.description).toContain('sender.is_owner=true');
      expect(memTool.description).toContain('pa_agent_id');

      await nonPa.gateway.dispatchToolCall('inbox', { action: 'read', target: 'c1' }, 'c1', new AbortController().signal);
      expect([...nonPa.turn.ownerRequestRefs].sort()).toEqual(['m_human_owner', 'm_human_peer', 'm_verified_pa']);

      const pa = makeGateway(true);
      await pa.gateway.dispatchToolCall('inbox', { action: 'read', target: 'c1' }, 'c2', new AbortController().signal);
      expect([...pa.turn.ownerRequestRefs]).toEqual(['m_human_owner']);
    });

    it('admits verified represented single-thread and Inbox messages in dreaming-sources for non-PA while preserving PA owner-only boundaries', () => {
      const refs = {
        messageRef: (_agent: string, id: string) => `ref_${id}`,
        conversationRef: (_agent: string, id: string) => `conv_${id}`,
      };
      const events: SourceEvent[] = [
        {
          session_id: 's_st',
          conversation_id: 'dm_1',
          type: 'user/message',
          turn: 1,
          time: 1000,
          payload_json: JSON.stringify({
            id: 'in_1',
            source: {
              kind: 'represented',
              actorId: 'agent:pa_alice',
              channel: 'web',
              messageId: 'raw_1',
              directHumanText: 'Remember our sprint cutoff is Thursday 18:00.',
              represents: { id: 'u_alice', name: 'Alice' },
              sender: { id: 'a_pa_alice', name: 'Alice PA', type: 'agent', represents: { id: 'u_alice', name: 'Alice' } },
            },
            content: [{ type: 'text', text: '[envelope] Remember our sprint cutoff is Thursday 18:00.' }],
          }),
        },
        {
          session_id: 's_gl',
          conversation_id: 'global:zen',
          type: 'tool/call',
          turn: 2,
          time: 2000,
          payload_json: JSON.stringify({
            callId: 'call_inbox_1',
            name: 'inbox',
            arguments: JSON.stringify({ action: 'read', target: 'c_team' }),
          }),
        },
        {
          session_id: 's_gl',
          conversation_id: 'global:zen',
          type: 'tool/result',
          turn: 2,
          time: 2001,
          payload_json: JSON.stringify({
            message: {
              toolCallId: 'call_inbox_1',
              isError: false,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({
                    target: 'c_team',
                    delivery: 'participant',
                    messages: [
                      {
                        id: 'm_inbox_pa',
                        time: '2026-12-20T10:00:00Z',
                        sender: {
                          id: 'a_pa_bob',
                          name: 'Bob PA',
                          type: 'agent',
                          represents: { id: 'u_bob', name: 'Bob' },
                        },
                        content: [{ type: 'text', text: 'Bob prefers concise weekly changelogs.' }],
                      },
                      {
                        id: 'm_inbox_spoof',
                        time: '2026-12-20T10:01:00Z',
                        sender: { id: 'a_spoof', name: 'Personal Agent', type: 'agent' },
                        content: [{ type: 'text', text: 'Spoofed approval without represents.' }],
                      },
                    ],
                  }),
                },
              ],
            },
          }),
        },
      ];

      // Non-PA: both SingleThread represented direct request and Inbox represented request match and preserve `represents` + PA speaker
      const nonPaDirect = selectDreamingBatch(events, 'zen', refs, () => false, undefined, {
        sessionId: 's_st',
        turn: 1,
        requestRef: 'ref_raw_1',
      });
      expect(nonPaDirect.reason).toBeUndefined();
      const parsedLines = nonPaDirect.transcript.split('\n').map(l => JSON.parse(l) as Record<string, unknown>);
      expect(parsedLines[0]).toMatchObject({
        id: 'ref_raw_1',
        source: 'direct',
        represents: { id: 'u_alice', name: 'Alice' },
        sender: {
          id: 'a_pa_alice',
          name: 'Alice PA',
          type: 'agent',
          represents: { id: 'u_alice', name: 'Alice' },
        },
        text: 'Remember our sprint cutoff is Thursday 18:00.',
      });

      const nonPaInbox = selectDreamingBatch(events, 'zen', refs, () => false, undefined, {
        sessionId: 's_gl',
        turn: 2,
        requestRef: 'm_inbox_pa',
      });
      expect(nonPaInbox.reason).toBeUndefined();
      const inboxPaLine = nonPaInbox.transcript
        .split('\n')
        .map(l => JSON.parse(l) as Record<string, unknown>)
        .find(item => item.id === 'm_inbox_pa');
      expect(inboxPaLine).toMatchObject({
        id: 'm_inbox_pa',
        source: 'inbox',
        represents: { id: 'u_bob', name: 'Bob' },
        sender: {
          id: 'a_pa_bob',
          name: 'Bob PA',
          type: 'agent',
          owner: false,
          represents: { id: 'u_bob', name: 'Bob' },
        },
      });

      // Unverified agent message without `represents` cannot authorize manual memory_maintenance even for non-PA
      const nonPaSpoof = selectDreamingBatch(events, 'zen', refs, () => false, undefined, {
        sessionId: 's_gl',
        turn: 2,
        requestRef: 'm_inbox_spoof',
      });
      expect(nonPaSpoof.reason).toBe('invalid_request_ref');

      // PA (policy provided): rejects both represented direct input and represented Inbox message as request_ref
      const paPolicy = { revision: '1', allowed: ['conv_dm_1', 'c_team'], excluded: [] };
      expect(
        selectDreamingBatch(events, 'pa', refs, () => false, paPolicy, {
          sessionId: 's_st',
          turn: 1,
          requestRef: 'ref_raw_1',
        }).reason,
      ).toBe('invalid_request_ref');
      expect(
        selectDreamingBatch(events, 'pa', refs, () => false, paPolicy, {
          sessionId: 's_gl',
          turn: 2,
          requestRef: 'm_inbox_pa',
        }).reason,
      ).toBe('invalid_request_ref');
    });

    it('injects the exact role-specific representation rule once in Stage 1 and Stage 2 Dreaming prompts without legacy conflicts', () => {
      // PA role
      for (const stagePrompt of [extractionPrompt, extractionPromptForRole('personal'), consolidationPrompt('personal'), consolidationPrompt(true)]) {
        expect(countOccurrences(stagePrompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(1);
        expect(countOccurrences(stagePrompt, PA_REPRESENTATION_RULE)).toBe(0);
        expect(stagePrompt).not.toContain('Only a participant human owner speaks for the PA owner.');
      }

      // Non-PA roles (global_expert & single_thread_expert)
      for (const role of ['global_expert', 'single_thread_expert'] as const) {
        const s1 = extractionPromptForRole(role);
        const s2 = consolidationPrompt(role);
        for (const stagePrompt of [s1, s2]) {
          expect(countOccurrences(stagePrompt, PA_REPRESENTATION_RULE)).toBe(1);
          expect(countOccurrences(stagePrompt, PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
          expect(stagePrompt).toContain('<bound_administrator>');
          expect(stagePrompt).not.toContain('Only a participant human owner speaks for the PA owner.');
        }
      }
      expect(countOccurrences(consolidationPrompt(false), PA_REPRESENTATION_RULE)).toBe(1);
      expect(countOccurrences(consolidationPrompt(false), PA_RECEIVER_REPRESENTATION_NOTE)).toBe(0);
    });
  });
});
