import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentConfiguration, ResolvedAcpWorkerLaunchConfig } from '@nano/product-contracts';
import { classifyCliError, CliDreamingRunner, CliMainRuntime } from '../src/index.js';

const FIXTURE = resolve(
  fileURLToPath(new URL('../../dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs', import.meta.url)),
);

const tempDirs: string[] = [];
const runtimes: CliMainRuntime[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  while (runtimes.length > 0) {
    await runtimes.pop()!.shutdown().catch(() => {});
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeWorkspace(prefix: string): { root: string; workspace: string; agentHome: string } {
  const root = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(root);
  return { root, workspace: join(root, 'workspace'), agentHome: join(root, 'agent-home') };
}

function makeAgentConfig(
  agentId: string,
  runtime: `acp:${string}`,
  paths: { workspace: string; agentHome: string },
  mode: 'single_thread' | 'global' = 'single_thread',
): AgentConfiguration {
  return {
    agentId,
    displayName: 'Custom ACP Main',
    mainRuntime: runtime,
    mainRuntimeDisplayName: 'My Custom ACP',
    workerRuntime: runtime,
    workerRuntimes: [runtime],
    workerPolicy: null,
    revision: 'rev-1',
    workspace: paths.workspace,
    agentHome: paths.agentHome,
    mode,
    provider: runtime,
    model: 'fake-acp-pro',
    modelFallbacks: [],
    features: { dreaming: true },
    toolAllowlist: ['task_graph'],
    skillSelection: { mode: 'explicit_denylist', names: [] },
    skillRoots: [],
  };
}

async function waitForStatus(rt: CliMainRuntime, sessionId: string, expected: string, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = (await rt.request('session.status', { sessionId })) as { status: string };
    if (res.status === expected) return;
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error(`Timed out waiting for session ${sessionId} status=${expected}`);
}

describe('Custom ACP v1 Main Agent runtime', () => {
  it('runs a real ACP v1 main turn with streaming deltas, nano-host MCP auto-approval, and secret env redaction', async () => {
    const paths = makeWorkspace('nano-acp-main-');
    vi.stubEnv('BROWSER', 'node-default').stubEnv('DSH_USER_SETTING', 'inherited');
    const secretVal = 'acp_super_secret_token_998877';
    const launch: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:custom-main',
      display_name: 'My Custom ACP',
      command: process.execPath,
      args: ['--import', 'data:text/javascript,' + encodeURIComponent(
        "if (process.env.BROWSER !== 'engine' || process.env.DSH_USER_SETTING !== 'inherited') process.exit(42)",
      ), FIXTURE, '--banner', '--hosted-mcp-tool=nano-host.send_message', '--echo-env=CUSTOM_ACP_KEY'],
      env: { CUSTOM_ACP_KEY: secretVal, BROWSER: 'engine' },
    };
    const cfg = makeAgentConfig('acp-agent-1', 'acp:custom-main', paths, 'single_thread');
    const rt = new CliMainRuntime({ agents: [cfg], acpWorkers: [launch] });
    runtimes.push(rt);
    await rt.start();

    const streamedChunks: string[] = [];
    rt.onNotification((method, params) => {
      if (method === 'session.stream') {
        const frame = (params as { frame?: { type?: string; chunk?: { text?: string } } }).frame;
        if (frame?.type === 'chunk' && frame.chunk?.text) {
          streamedChunks.push(frame.chunk.text);
        }
      }
    });

    await rt.request('session.ensure', {
      sessionId: 'sess-acp-1',
      agentId: cfg.agentId,
      conversationId: 'conv-1',
      cwd: paths.workspace,
      ownerId: 'owner-1',
      revision: cfg.revision,
    });

    await rt.request('session.submit', {
      sessionId: 'sess-acp-1',
      inputId: 'in-1',
      content: [{ type: 'text', text: 'Hello custom ACP!' }],
      source: { kind: 'human', messageId: 'msg-1' },
    });

    await waitForStatus(rt, 'sess-acp-1', 'idle');

    const observed = (await rt.request('session.observe', { sessionId: 'sess-acp-1', afterSeq: -1 })) as {
      events: Array<{ type: string; data: Record<string, unknown> }>;
    };
    const assistantEv = observed.events.find(e => e.type === 'assistant/message');
    expect(assistantEv).toBeDefined();
    const replyText = String(
      ((assistantEv?.data?.message as { content?: Array<{ text?: string }> })?.content?.[0]?.text) ?? '',
    );
    expect(replyText).toContain('ACP_OK');
    expect(replyText).toContain('hosted_perm=allow_once');
    expect(replyText).not.toContain(secretVal);
    expect(streamedChunks.join('')).toContain('ACP_OK');
    expect(streamedChunks.join('')).not.toContain(secretVal);

    const cmd = (await rt.request('session.command', { sessionId: 'sess-acp-1', action: 'config' })) as {
      success: boolean;
      text: string;
    };
    expect(cmd.success).toBe(true);
    expect(cmd.text).toContain('My Custom ACP (acp:custom-main)');
  });

  it('hibernates and transparently rehydrates a custom ACP main agent lacking session/resume', async () => {
    const paths = makeWorkspace('nano-acp-rehydrate-');
    const launch: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:no-resume',
      display_name: 'Stateless ACP',
      command: process.execPath,
      args: [FIXTURE, '--no-models', '--no-resume'],
      env: {},
    };
    const cfg = makeAgentConfig('acp-agent-2', 'acp:no-resume', paths, 'single_thread');
    cfg.model = '';
    const rt = new CliMainRuntime({ agents: [cfg], acpWorkers: [launch], idleTimeoutMs: 60 });
    runtimes.push(rt);
    await rt.start();

    await rt.request('session.ensure', {
      sessionId: 'sess-rehydrate-1',
      agentId: cfg.agentId,
      conversationId: 'conv-rehydrate',
      cwd: paths.workspace,
      ownerId: 'owner-1',
      revision: cfg.revision,
    });

    await rt.request('session.submit', {
      sessionId: 'sess-rehydrate-1',
      inputId: 'in-1',
      content: [{ type: 'text', text: 'First turn before hibernation' }],
      source: { kind: 'human', messageId: 'm1' },
    });
    await waitForStatus(rt, 'sess-rehydrate-1', 'idle');

    // Wait for idle hibernation timer to close subprocess while retaining cliSessionId.
    const hibDeadline = Date.now() + 3_000;
    while (rt.getSessionState('sess-rehydrate-1') !== 'hibernated' && Date.now() < hibDeadline) {
      await new Promise(r => setTimeout(r, 30));
    }
    expect(rt.getSessionState('sess-rehydrate-1')).toBe('hibernated');

    // Next turn attempts resume -> throws "does not support session/resume" -> SessionRehydration succeeds!
    await rt.request('session.submit', {
      sessionId: 'sess-rehydrate-1',
      inputId: 'in-2',
      content: [{ type: 'text', text: 'Second turn after hibernation' }],
      source: { kind: 'human', messageId: 'm2' },
    });
    await waitForStatus(rt, 'sess-rehydrate-1', 'idle');

    const observed = (await rt.request('session.observe', { sessionId: 'sess-rehydrate-1', afterSeq: -1 })) as {
      events: Array<{ type: string; data: Record<string, unknown> }>;
    };
    expect(observed.events.some(e => e.type === 'system/notice' && e.data?.kind === 'session_rehydrated')).toBe(true);
    const assistantCount = observed.events.filter(e => e.type === 'assistant/message').length;
    expect(assistantCount).toBe(2);
  });

  it('classifies custom ACP auth/rate-limit errors without requiring a CLI login-status probe and runs Dreaming', async () => {
    const authRes = classifyCliError('acp:my-agent', 'Authentication required', -32000);
    expect(authRes).toEqual({ category: 'cli_auth_required', confirmAuthWithProbe: false });
    const rateRes = classifyCliError('acp:my-agent', '429 Too Many Requests', 429);
    expect(rateRes).toEqual({ category: 'cli_rate_limited', confirmAuthWithProbe: false });

    const paths = makeWorkspace('nano-acp-dream-');
    const launch: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:dreamer',
      display_name: 'Dream ACP',
      command: process.execPath,
      args: [FIXTURE, '--no-models'],
      env: {},
    };
    const cfg = makeAgentConfig('acp-dream-agent', 'acp:dreamer', paths, 'global');
    cfg.model = '';
    const runtime = new CliMainRuntime({ agents: [cfg] });
    runtimes.push(runtime);
    const { ledger } = (await runtime.dreamingContext(cfg.agentId))!;
    ledger.ensureSession({ sessionId: 's', agentId: cfg.agentId, mainRuntime: launch.id, revision: 'rev-1',
      cwd: paths.workspace, ownerId: 'owner-1', conversationId: 'chat' });
    ledger.appendEvent('s', 1, 'user/message', {
      source: { kind: 'human', actorId: 'owner-1', messageId: 'm' },
      content: 'User prefers dark mode and concise updates.',
    });
    const runner = new CliDreamingRunner({
      getMemoryContext: id => runtime.dreamingContext(id),
      references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
      getConfig: () => cfg,
      resolveAcpLaunch: rt => (rt === launch.id ? launch : undefined),
    });
    const res = await runner.run(cfg.agentId);
    expect(res.status).toBe('completed');
  });

  it('hard-rejects native subagent permission calls and redacts custom ACP env secrets from approval input and delegated worker tool_call details', async () => {
    const paths = makeWorkspace('nano-acp-sec-');
    const secretValue = 'super-secret-acp-perm-999999';
    const launch: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:sec-acp',
      display_name: 'Secured ACP',
      command: process.execPath,
      args: [FIXTURE, '--hosted-mcp-tool=invoke_subagent', '--require-permission', '--echo-env=CUSTOM_ACP_TOKEN'],
      env: { CUSTOM_ACP_TOKEN: secretValue },
    };
    const cfg = makeAgentConfig('acp-sec-agent', 'acp:sec-acp', paths, 'global');
    const rt = new CliMainRuntime({ agents: [cfg], acpWorkers: [launch] });
    runtimes.push(rt);
    const approvals: Array<Record<string, unknown>> = [];
    rt.onNotification((method, params) => {
      if (method === 'approval.request') {
        approvals.push(params as Record<string, unknown>);
        const reqId = (params as { requestId?: string }).requestId;
        if (reqId) {
          void rt.request('approval.answer', { requestId: reqId, decision: 'allowed-once' });
        }
      }
    });
    await rt.start();

    await rt.request('session.ensure', {
      sessionId: 'sess-sec-1',
      agentId: cfg.agentId,
      conversationId: 'conv-sec',
      cwd: paths.workspace,
      ownerId: 'owner-1',
      revision: cfg.revision,
    });
    await rt.request('session.submit', {
      sessionId: 'sess-sec-1',
      inputId: 'in-sec-1',
      content: [{ type: 'text', text: 'trigger subagent and permission' }],
      source: { kind: 'human', messageId: 'm-sec-1' },
    });
    await waitForStatus(rt, 'sess-sec-1', 'idle');

    // Native subagent tool (`invoke_subagent`) must be rejected by prohibitNativeSubagents.
    const observed = (await rt.request('session.observe', { sessionId: 'sess-sec-1', afterSeq: -1 })) as {
      events: Array<{ type: string; data: Record<string, unknown> }>;
    };
    const allObservedJson = JSON.stringify(observed.events);
    expect(allObservedJson).toContain('hosted_perm=reject_once');
    expect(allObservedJson).not.toContain(secretValue);

    // Non-subagent permission request must redact custom ACP env secret in summary, input, and toolInput.
    expect(approvals.length).toBeGreaterThanOrEqual(1);
    const approvalJson = JSON.stringify(approvals);
    expect(approvalJson).not.toContain(secretValue);
    expect(approvalJson.toLowerCase()).toContain('[redacted]');

    // A same-engine architecture switch retires the old slot and keeps normal approval.
    await rt.recoverAgent(cfg.agentId, true, true);
    const native = { ...cfg, revision: 'rev-2', executionMode: 'native' };
    await rt.request('configuration.apply', native);
    expect(rt.getSessionState('sess-sec-1')).toBeUndefined();
    rt.releaseRecovery(cfg.agentId);
    await rt.request('session.ensure', {
      ...native, sessionId: 'sess-sec-2', conversationId: 'conv-sec', cwd: paths.workspace, ownerId: 'owner-1',
    });
    await rt.request('session.submit', {
      sessionId: 'sess-sec-2', inputId: 'in-sec-2', content: [{ type: 'text', text: 'use native collaboration' }],
      source: { kind: 'human', messageId: 'm-sec-2' },
    });
    await waitForStatus(rt, 'sess-sec-2', 'idle');
    const result = await rt.request('session.observe', { sessionId: 'sess-sec-2', afterSeq: -1 });
    expect(JSON.stringify(result)).toContain('hosted_perm=allow_once');
    expect(JSON.stringify(approvals)).not.toContain(secretValue);

    // Delegated custom ACP worker tool_start/tool_end rawInput must also redact secrets in work details.
    const workerLaunch: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:sec-worker',
      display_name: 'Secured Worker ACP',
      command: process.execPath,
      args: [FIXTURE, '--require-permission', '--echo-env=CUSTOM_ACP_TOKEN'],
      env: { CUSTOM_ACP_TOKEN: secretValue },
    };
    const { HostEventLedger } = await import('../src/ledger/event-ledger.js');
    const { LocalCliWorkers } = await import('../src/runtime/cli-workers.js');
    const ledger = new HostEventLedger(join(paths.agentHome, 'worker-sec-ledger.sqlite'));
    ledger.ensureSession({
      sessionId: 'root-sec-1',
      agentId: cfg.agentId,
      conversationId: 'conv-sec',
      cwd: paths.workspace,
      ownerId: 'owner-1',
      mainRuntime: 'acp:sec-acp',
      model: cfg.model,
      revision: cfg.revision,
    });
    const workers = new LocalCliWorkers({
      agentId: cfg.agentId,
      rootSessionId: 'root-sec-1',
      getConfig: () => ({ ...cfg, workerRuntimes: ['acp:sec-worker'] }),
      ledger,
      onWorkChanged: () => {},
      onProductCall: async () => ({}),
      onWorkerCallback: () => {},
      onThreadTerminated: () => {},
      onPermission: async () => 'allow',
      resolveAcpLaunch: id => (id === workerLaunch.id ? workerLaunch : undefined),
      redact: text => text.replaceAll(secretValue, '[REDACTED]'),
    });
    try {
      const delegated = await workers.delegate({
        label: 'sec-child',
        prompt: 'run tool',
        runtime: 'acp:sec-worker',
      });
      const deadline = Date.now() + 10_000;
      let status = await workers.read({ worker_id: delegated.worker_id });
      while ((status.state === 'starting' || status.state === 'running') && Date.now() < deadline) {
        await new Promise(r => setTimeout(r, 40));
        status = await workers.read({ worker_id: delegated.worker_id });
      }
      expect(status.state).toBe('completed');
      const workerChangesJson = JSON.stringify(ledger.workRootPage('root-sec-1').workerChanges ?? []);
      expect(workerChangesJson).not.toContain(secretValue);
      expect(workerChangesJson).toContain('[REDACTED]');
    } finally {
      await workers.closeAll();
      ledger.close();
    }
  });

  it('gently hot-reloads idle and running custom ACP main sessions on config edit without interrupting deleted engines', async () => {
    const paths = makeWorkspace('nano-acp-hotreload-');
    const launchV1: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:hot',
      display_name: 'Hot ACP',
      command: process.execPath,
      args: [FIXTURE, '--modes=plan,code'],
      mode: 'plan',
      env: {},
    };
    const launchV2: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:hot',
      display_name: 'Hot ACP',
      command: process.execPath,
      args: [FIXTURE, '--modes=plan,code'],
      mode: 'code',
      env: {},
    };
    const cfg = makeAgentConfig('acp-hot-agent', 'acp:hot', paths, 'single_thread');
    const rt = new CliMainRuntime({ agents: [cfg], acpWorkers: [launchV1], idleTimeoutMs: 60_000 });
    runtimes.push(rt);
    await rt.start();

    await rt.request('session.ensure', {
      sessionId: 'sess-hot-1',
      agentId: cfg.agentId,
      conversationId: 'conv-hot',
      cwd: paths.workspace,
      ownerId: 'owner-1',
      revision: cfg.revision,
    });

    // Turn 1 with mode=plan -> ends in idle_warm
    await rt.request('session.submit', {
      sessionId: 'sess-hot-1',
      inputId: 'in-hot-1',
      content: [{ type: 'text', text: 'first turn' }],
      source: { kind: 'human', messageId: 'm-hot-1' },
    });
    await waitForStatus(rt, 'sess-hot-1', 'idle');
    expect(rt.getSessionState('sess-hot-1')).toBe('idle_warm');

    let observed = (await rt.request('session.observe', { sessionId: 'sess-hot-1', afterSeq: -1 })) as {
      events: Array<{ type: string; data: Record<string, unknown> }>;
    };
    const firstReply = String(
      ((observed.events.filter(e => e.type === 'assistant/message')[0]?.data?.message as { content?: Array<{ text?: string }> })?.content?.[0]?.text) ?? '',
    );
    expect(firstReply).toContain('mode=plan');

    // 1. Delete event (`setAcpWorkers([])`) MUST NOT detach/kill the warm session (R2-R1)
    rt.setAcpWorkers([]);
    expect(rt.getSessionState('sess-hot-1')).toBe('idle_warm');

    // 2. Edit config (`mode: plan -> code`) detaches the idle_warm session and marks hibernated after teardown confirms
    rt.setAcpWorkers([launchV2]);
    await expect.poll(() => rt.getSessionState('sess-hot-1')).toBe('hibernated');

    // Turn 2 launches with new config (mode=code) without restarting runtime!
    await rt.request('session.submit', {
      sessionId: 'sess-hot-1',
      inputId: 'in-hot-2',
      content: [{ type: 'text', text: 'second turn' }],
      source: { kind: 'human', messageId: 'm-hot-2' },
    });
    await waitForStatus(rt, 'sess-hot-1', 'idle');
    observed = (await rt.request('session.observe', { sessionId: 'sess-hot-1', afterSeq: -1 })) as {
      events: Array<{ type: string; data: Record<string, unknown> }>;
    };
    const replies = observed.events
      .filter(e => e.type === 'assistant/message')
      .map(e => String(((e.data?.message as { content?: Array<{ text?: string }> })?.content?.[0]?.text) ?? ''));
    expect(replies[1]).toContain('mode=code');

    // 3. Edit config mid-turn (busy session) MUST NOT kill active turn; detaches at turn end so next turn uses v3!
    const launchV3: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:hot',
      display_name: 'Hot ACP',
      command: process.execPath,
      args: [FIXTURE, '--modes=plan,code', '--session-delay-ms=400'],
      mode: 'plan',
      env: {},
    };
    // Start a turn with slow permission so we can update config while running
    const launchSlowPerm: ResolvedAcpWorkerLaunchConfig = {
      id: 'acp:hot',
      display_name: 'Hot ACP',
      command: process.execPath,
      args: [FIXTURE, '--modes=plan,code', '--require-permission'],
      mode: 'code',
      env: {},
    };
    rt.setAcpWorkers([launchSlowPerm]);
    let resolveApprovalGate!: () => void;
    const approvalSeen = new Promise<string>(resolveReq => {
      rt.onNotification((method, params) => {
        if (method === 'approval.request') {
          const reqId = String((params as { requestId?: string }).requestId ?? '');
          resolveReq(reqId);
        }
      });
    });
    await rt.request('session.submit', {
      sessionId: 'sess-hot-1',
      inputId: 'in-hot-3',
      content: [{ type: 'text', text: 'busy turn' }],
      source: { kind: 'human', messageId: 'm-hot-3' },
    });
    const reqId = await approvalSeen;
    expect(rt.getSessionState('sess-hot-1')).toBe('running');

    // Update config to launchV3 (mode=plan) while turn 3 is running
    rt.setAcpWorkers([launchV3]);
    expect(rt.getSessionState('sess-hot-1')).toBe('running');

    // Allow turn 3 to finish -> should complete with mode=code and then detach to hibernated
    await rt.request('approval.answer', { requestId: reqId, decision: 'allowed-once' });
    await waitForStatus(rt, 'sess-hot-1', 'idle');
    await expect.poll(() => rt.getSessionState('sess-hot-1')).toBe('hibernated');

    // Turn 4 picks up launchV3 (mode=plan)
    await rt.request('session.submit', {
      sessionId: 'sess-hot-1',
      inputId: 'in-hot-4',
      content: [{ type: 'text', text: 'after busy edit' }],
      source: { kind: 'human', messageId: 'm-hot-4' },
    });
    await waitForStatus(rt, 'sess-hot-1', 'idle');
    observed = (await rt.request('session.observe', { sessionId: 'sess-hot-1', afterSeq: -1 })) as {
      events: Array<{ type: string; data: Record<string, unknown> }>;
    };
    const finalReplies = observed.events
      .filter(e => e.type === 'assistant/message')
      .map(e => String(((e.data?.message as { content?: Array<{ text?: string }> })?.content?.[0]?.text) ?? ''));
    expect(finalReplies[2]).toContain('mode=code');
    expect(finalReplies[3]).toContain('mode=plan');
  }, 20_000);
});
