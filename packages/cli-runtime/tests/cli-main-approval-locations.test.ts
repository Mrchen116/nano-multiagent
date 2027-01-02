import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { approvalDefaults, type AgentConfiguration } from '@nano/product-contracts';
import { CliMainRuntime } from '../src/runtime/cli-main-runtime.js';
import { HostComputerGateExecutor } from '../src/computer/computer-gate-executor.js';

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeAgentConfig(workspace: string, agentHome: string): AgentConfiguration {
  return {
    agentId: 'chair',
    displayName: '设计主席',
    mode: 'global',
    mainRuntime: 'acp:demo-acp',
    mainRuntimeDisplayName: 'Demo ACP',
    revision: 'rev-1',
    workspace,
    agentHome,
    provider: 'none',
    model: 'default',
    approval: {
      ...approvalDefaults,
      globalRoot: agentHome,
      askTimeoutSec: 60,
    },
  };
}

describe('CliMainRuntime approval locations & HostComputerGateExecutor decisions', () => {
  it('HostComputerGateExecutor handles both string and structured HostApprovalDecision', async () => {
    const runResult = { ok: true };
    const computer = {
      prepare: async () => ({
        access: 'system_clipboard' as const,
        evidence: { surface: 'desktop' },
        run: async () => runResult,
        release: () => {},
      }),
    };
    const ctx = {
      agentId: 'a1',
      sessionId: 's1',
      mode: 'single_thread' as const,
      personal: false,
      isWorker: false,
      turn: {
        turnId: 't1',
        inputSource: 'owner_dm' as const,
        route: 'interactive' as const,
        interactive: true,
        isExternalEvent: false,
        unattendedFallback: 'deny' as const,
      },
    };
    const baseOpts = {
      computer: computer as never,
      isToolAllowed: () => true,
      isGuardrailEnabled: () => false,
    };

    const allowExec = new HostComputerGateExecutor({
      ...baseOpts,
      requestHumanApproval: async () => ({ outcome: 'allowed-once' }),
    });
    await expect(
      allowExec.execute({ surface: 'desktop', action: 'read_clipboard' }, ctx, new AbortController().signal),
    ).resolves.toEqual(runResult);

    const denyExec = new HostComputerGateExecutor({
      ...baseOpts,
      requestHumanApproval: async () => ({ outcome: 'rejected', reason: '敏感剪贴板内容' }),
    });
    await expect(
      denyExec.execute({ surface: 'desktop', action: 'read_clipboard' }, ctx, new AbortController().signal),
    ).rejects.toThrow(/敏感剪贴板内容/);

    const timeoutExec = new HostComputerGateExecutor({
      ...baseOpts,
      requestHumanApproval: async () => ({ outcome: 'timed-out' }),
    });
    await expect(
      timeoutExec.execute({ surface: 'desktop', action: 'read_clipboard' }, ctx, new AbortController().signal),
    ).rejects.toThrow(/timed_out/);
  });

  it('extracts file locations accurately without promoting non-file targets or fabricating reasonCode', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nano-acp-workspace-boundary-'));
    tempDirs.push(root);
    const workspace = join(root, 'workspace');
    const agentHome = join(root, 'agent-home');
    mkdirSync(workspace, { recursive: true });
    mkdirSync(agentHome, { recursive: true });

    const inWorkspaceDotDot = join(workspace, '..notes.md');
    const scriptPath = join(root, 'fake-acp-boundary.mjs');
    writeFileSync(
      scriptPath,
      `
import readline from 'node:readline';
const IN_WS = ${JSON.stringify(inWorkspaceDotDot)};
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const pending = new Map();
let reqId = 1000;
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (typeof msg.id === 'number' && !msg.method && pending.has(msg.id)) {
    const { promptId, step } = pending.get(msg.id);
    pending.delete(msg.id);
    if (step === 1) {
      const id2 = reqId++;
      pending.set(id2, { promptId, step: 2 });
      send({
        jsonrpc: '2.0', id: id2, method: 'session/request_permission',
        params: {
          sessionId: 'acp-b-1',
          toolCall: { toolCallId: 'tc-2', name: 'web_fetch', kind: 'fetch', rawInput: { target: '/api/v1/users' } },
          options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' }],
        },
      });
      return;
    }
    send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    return;
  }
  if (msg.method === 'initialize') { send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: {} } }); return; }
  if (msg.method === 'session/new') { send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-b-1' } }); return; }
  if (msg.method === 'session/set_mode') { send({ jsonrpc: '2.0', id: msg.id, result: { modeId: 'default' } }); return; }
  if (msg.method === 'session/set_config_option') { send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } }); return; }
  if (msg.method === 'session/prompt') {
    const id1 = reqId++;
    pending.set(id1, { promptId: msg.id, step: 1 });
    send({
      jsonrpc: '2.0', id: id1, method: 'session/request_permission',
      params: {
        sessionId: 'acp-b-1',
        toolCall: { toolCallId: 'tc-1', name: 'write_file', kind: 'edit', locations: [{ path: IN_WS }], rawInput: { Path: IN_WS } },
        options: [{ optionId: 'allow_once', kind: 'allow_once', name: 'Allow once' }, { optionId: 'reject_once', kind: 'reject_once', name: 'Reject once' }],
      },
    });
  }
});
`,
      'utf8',
    );
    const runtime = new CliMainRuntime({
      agents: [makeAgentConfig(workspace, agentHome)],
      acpWorkers: [{ id: 'acp:demo-acp', slug: 'demo-acp', display_name: 'Demo ACP', command: process.execPath, args: [scriptPath], env: {} }],
    });
    const requests: Record<string, unknown>[] = [];
    runtime.onNotification((method, params) => {
      if (method === 'approval.request') {
        const p = params as Record<string, unknown>;
        requests.push(p);
        void runtime.request('approval.answer', { requestId: p.requestId, decision: 'allowed-once' });
      }
    });
    try {
      await runtime.start();
      await runtime.request('session.ensure', { sessionId: 'sess-boundary', conversationId: 'global:chair', agentId: 'chair', ownerId: 'owner-1', cwd: workspace, revision: 'rev-1' });
      await runtime.request('session.submit', { sessionId: 'sess-boundary', inputId: 'in-b', mode: 'steer', content: [{ type: 'text', text: 'check boundary' }], source: { kind: 'human', channel: 'web', actorId: 'owner-1', messageId: 'mb' } });
      await expect.poll(() => requests.length, { timeout: 10_000 }).toBe(2);
      expect(requests[0]!.locations).toEqual([inWorkspaceDotDot]);
      expect(requests[0]!.reasonCode).toBeUndefined();
      expect(requests[1]!.locations).toBeUndefined();
      expect(requests[1]!.reasonCode).toBeUndefined();
    } finally {
      await runtime.shutdown();
    }
  }, 20_000);
});
