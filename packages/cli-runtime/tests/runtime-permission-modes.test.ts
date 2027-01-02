import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration, ResolvedAcpWorkerLaunchConfig } from '@nano/product-contracts';
import { CliMainRuntime, resolveCodexModeParams } from '../src/index.js';

const FIXTURE = resolve(
  fileURLToPath(new URL('../../dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs', import.meta.url)),
);

const tempDirs: string[] = [];
const runtimes: CliMainRuntime[] = [];

afterEach(async () => {
  while (runtimes.length > 0) {
    await runtimes.pop()!.shutdown().catch(() => {});
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeAgentConfig(
  agentId: string,
  runtime: `acp:${string}`,
  paths: { workspace: string; agentHome: string },
  overrides: Partial<AgentConfiguration> = {},
): AgentConfiguration {
  return {
    agentId,
    displayName: 'ACP Mode Test',
    mainRuntime: runtime,
    mainRuntimeDisplayName: 'Fake ACP',
    workerRuntime: runtime,
    workerRuntimes: [runtime],
    workerPolicy: null,
    revision: 'rev-1',
    workspace: paths.workspace,
    agentHome: paths.agentHome,
    mode: 'single_thread',
    provider: runtime,
    model: 'fake-acp-pro',
    modelFallbacks: [],
    features: { dreaming: false },
    toolAllowlist: ['task_graph'],
    skillSelection: { mode: 'explicit_denylist', names: [] },
    skillRoots: [],
    runtimeMode: 'ask',
    ...overrides,
  };
}

async function waitForStatus(rt: CliMainRuntime, sessionId: string, expected: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = (await rt.request('session.status', { sessionId })) as { status: string };
    if (res.status === expected) return;
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for ${sessionId} status=${expected}`);
}

describe('CLI runtime permission modes & lossless switching (feat-1280)', () => {
  it('maps all 5 Codex permission presets accurately and omits approvalsReviewer unless auto-review', () => {
    expect(resolveCodexModeParams('read-only')).toEqual({
      sandbox: 'read-only',
      approvalPolicy: 'on-request',
    });
    expect(resolveCodexModeParams('on-request')).toEqual({
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
    });
    expect(resolveCodexModeParams('auto-review')).toEqual({
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
    });
    expect(resolveCodexModeParams('workspace-full-auto')).toEqual({
      sandbox: 'workspace-write',
      approvalPolicy: 'never',
    });
    expect(resolveCodexModeParams('danger-full-access')).toEqual({
      sandbox: 'danger-full-access',
      approvalPolicy: 'never',
    });
    expect(resolveCodexModeParams(null)).toEqual({
      sandbox: 'workspace-write',
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
    });
  });

  it('switches ACP runtimeMode in-place via session/set_mode with zero context loss (same cliSessionId)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nano-cli-mode-switch-'));
    tempDirs.push(root);
    const paths = { workspace: join(root, 'workspace'), agentHome: join(root, 'agent-home') };
    const runtimeId = 'acp:mode-test' as const;
    const launch: ResolvedAcpWorkerLaunchConfig = {
      id: runtimeId,
      display_name: 'Fake ACP',
      command: process.execPath,
      args: [FIXTURE, '--modes=ask,auto,turbo', '--default-mode=ask'],
      env: {},
    };
    const initialCfg = makeAgentConfig('agent-acp', runtimeId, paths, { runtimeMode: 'ask', revision: 'rev-1' });
    const rt = new CliMainRuntime({
      agents: [initialCfg],
      acpWorkers: [launch],
    });
    runtimes.push(rt);
    await rt.start();

    const chunks: string[] = [];
    rt.onNotification((method, params) => {
      if (method === 'session.stream') {
        const frame = (params as { frame?: { type?: string; chunk?: { text?: string } } }).frame;
        if (frame?.type === 'chunk' && frame.chunk?.text) {
          chunks.push(frame.chunk.text);
        }
      }
    });

    await rt.request('session.ensure', {
      sessionId: 'sess-acp-1',
      agentId: 'agent-acp',
      conversationId: 'conv-1',
      revision: 'rev-1',
      ownerId: 'owner-1',
      cwd: paths.workspace,
    });

    await rt.request('session.submit', {
      sessionId: 'sess-acp-1',
      inputId: 'turn-1',
      content: [{ type: 'text', text: 'hello one' }],
      source: { kind: 'human', messageId: 'm-1' },
    });
    await waitForStatus(rt, 'sess-acp-1', 'idle');

    const turn1Text = chunks.join('');
    const firstSessionMatch = turn1Text.match(/session=([^\s]+)/);
    expect(firstSessionMatch).toBeTruthy();
    expect(turn1Text).toContain('mode=ask');

    chunks.length = 0;
    const applyRes = (await rt.request(
      'configuration.apply',
      makeAgentConfig('agent-acp', runtimeId, paths, { runtimeMode: 'turbo', revision: 'rev-2' }) as unknown as Record<string, unknown>,
    )) as { effective?: boolean; mode_apply_timing?: string };
    expect(applyRes.mode_apply_timing).toBe('immediate');

    await rt.request('session.submit', {
      sessionId: 'sess-acp-1',
      inputId: 'turn-2',
      content: [{ type: 'text', text: 'hello two' }],
      source: { kind: 'human', messageId: 'm-2' },
    });
    await waitForStatus(rt, 'sess-acp-1', 'idle');

    const turn2Text = chunks.join('');
    const secondSessionMatch = turn2Text.match(/session=([^\s]+)/);
    expect(secondSessionMatch?.[1]).toBe(firstSessionMatch?.[1]);
    expect(turn2Text).toContain('mode=turbo');
  });

  it('defers mode switch with mode_apply_timing="next_turn" when a pending approval is active and applies on next turn', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nano-cli-mode-defer-'));
    tempDirs.push(root);
    const paths = { workspace: join(root, 'workspace'), agentHome: join(root, 'agent-home') };
    const runtimeId = 'acp:mode-defer' as const;
    const launch: ResolvedAcpWorkerLaunchConfig = {
      id: runtimeId,
      display_name: 'Fake ACP Defer',
      command: process.execPath,
      args: [FIXTURE, '--modes=ask,turbo', '--default-mode=ask', '--require-permission'],
      env: {},
    };
    const initialCfg = makeAgentConfig('agent-defer', runtimeId, paths, { runtimeMode: 'ask', revision: 'rev-1' });
    const rt = new CliMainRuntime({
      agents: [initialCfg],
      acpWorkers: [launch],
    });
    runtimes.push(rt);
    await rt.start();

    const chunks: string[] = [];
    let pendingReqId: string | null = null;
    rt.onNotification((method, params) => {
      if (method === 'approval.request') {
        const p = params as { requestId?: string };
        if (p.requestId) pendingReqId = p.requestId;
      }
      if (method === 'session.stream') {
        const frame = (params as { frame?: { type?: string; chunk?: { text?: string } } }).frame;
        if (frame?.type === 'chunk' && frame.chunk?.text) {
          chunks.push(frame.chunk.text);
        }
      }
    });

    await rt.request('session.ensure', {
      sessionId: 'sess-defer-1',
      agentId: 'agent-defer',
      conversationId: 'conv-defer',
      revision: 'rev-1',
      ownerId: 'owner-1',
      cwd: paths.workspace,
    });
    await rt.request('session.submit', {
      sessionId: 'sess-defer-1',
      inputId: 'turn-1',
      content: [{ type: 'text', text: 'needs permission' }],
      source: { kind: 'human', messageId: 'm-1' },
    });

    const deadline = Date.now() + 8_000;
    while (!pendingReqId && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 40));
    }
    expect(pendingReqId).toBeTruthy();

    // Switch mode while turn + pending permission card are active -> MUST NOT auto-approve or interrupt!
    const applyRes = (await rt.request(
      'configuration.apply',
      makeAgentConfig('agent-defer', runtimeId, paths, { runtimeMode: 'turbo', revision: 'rev-2' }) as unknown as Record<string, unknown>,
    )) as { mode_apply_timing?: string };
    expect(applyRes.mode_apply_timing).toBe('next_turn');

    await rt.request('approval.answer', {
      requestId: pendingReqId!,
      decision: 'allowed-once',
    });
    await waitForStatus(rt, 'sess-defer-1', 'idle');

    const turn1Text = chunks.join('');
    const firstSession = turn1Text.match(/session=([^\s]+)/)?.[1];
    expect(turn1Text).toContain('mode=ask');

    chunks.length = 0;
    pendingReqId = null;
    await rt.request('session.submit', {
      sessionId: 'sess-defer-1',
      inputId: 'turn-2',
      content: [{ type: 'text', text: 'second turn' }],
      source: { kind: 'human', messageId: 'm-2' },
    });
    const d2 = Date.now() + 8_000;
    while (!pendingReqId && Date.now() < d2) {
      await new Promise(r => setTimeout(r, 40));
    }
    if (pendingReqId) {
      await rt.request('approval.answer', {
        requestId: pendingReqId,
        decision: 'allowed-once',
      });
    }
    await waitForStatus(rt, 'sess-defer-1', 'idle');

    const turn2Text = chunks.join('');
    expect(turn2Text.match(/session=([^\s]+)/)?.[1]).toBe(firstSession);
    expect(turn2Text).toContain('mode=turbo');
  });
});
