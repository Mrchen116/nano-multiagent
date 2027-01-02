import { writeCliFixture } from '../../../tests/cli-fixture.js';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dump as dumpYaml } from 'js-yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CliDreamingRunner, CliMainRuntime } from '@nano/cli-runtime';
import { GlobalAgent, InboxStore, KnowledgeUpdates, NodeStore } from '@nano/personal-assistant';
import type { AgentConfiguration } from '@nano/product-contracts';
import { NodeConfiguration } from '../src/configuration.js';
import { ModelSetup } from '../src/model-setup.js';
import { RuntimePartitions, type PartitionRuntime } from '../src/runtime-partitions.js';
import { WorkerModelCatalogManager, writeWorkerModelsCache } from '../src/worker-models.js';
import { reapTestProcesses } from '../../../tests/process-cleanup.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  const dirs = tempDirs.splice(0, tempDirs.length);
  if (dirs.length > 0) {
    await reapTestProcesses({ markerPaths: dirs });
  }
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

async function createNodeConfig(dir: string, overrides: Record<string, unknown> = {}) {
  const configPath = join(dir, 'gateway.yaml');
  const raw = {
    node: { node_id: 'node-zero-api', user_id: 'user-1', workspace_base: join(dir, 'workspaces') },
    im_service: { url: 'http://127.0.0.1:8080', token: 'tok' },
    agents: [],
    llm: { default_model: '', providers: [] },
    ...overrides,
  };
  writeFileSync(configPath, dumpYaml(raw), 'utf8');
  return NodeConfiguration.read(configPath);
}

describe('Zero-API Node bootstrap, dormant DSH, and auth cache eviction', () => {
  it('serves ModelSetup status & refresh_cli from zero-DSH catalog with zero DSH RPC calls', async () => {
    const dir = makeTempDir('nano-zero-api-setup-');
    const cfg = await createNodeConfig(dir);
    const runtimeRequest = vi.fn(async () => {
      throw new Error('DSH should not be invoked for status/refresh_cli');
    });
    const fakeMainRuntimes = [
      {
        runtime: 'codex' as const,
        enabled: true,
        available: true,
        resolved_path: '/usr/local/bin/codex',
        detail: 'ready',
        model_probe_status: 'ready' as const,
        default_model: 'gpt-5',
        models: [{ id: 'gpt-5' }],
        checked_at: '2026-12-11T00:00:00Z',
        auth_status: 'authenticated' as const,
        ready_for_main: true,
        unready_reason: null,
        auth_checked_at: '2026-12-11T00:00:00Z',
      },
    ];
    const setup = new ModelSetup(
      cfg,
      { request: runtimeRequest, onNotification: () => () => {} },
      undefined,
      {
        snapshot: async () => fakeMainRuntimes,
        refresh: async () => fakeMainRuntimes,
      },
    );

    const status = await setup.handle({ action: 'status' });
    expect(runtimeRequest).not.toHaveBeenCalled();
    expect(status.catalog.length).toBeGreaterThanOrEqual(20);
    expect(status.main_runtimes).toEqual(fakeMainRuntimes);

    const refreshed = await setup.handle({ action: 'refresh_cli' });
    expect(runtimeRequest).not.toHaveBeenCalled();
    expect(refreshed.main_runtimes).toEqual(fakeMainRuntimes);
  });

  it('evicts stale cached CLI models immediately when zero-token auth probe reports unauthenticated', async () => {
    const ownerRoot = makeTempDir('nano-owner-cache-');
    await writeWorkerModelsCache(ownerRoot, {
      version: 1,
      runtimes: {
        codex: {
          resolved_path: '/usr/local/bin/codex',
          default_model: 'gpt-5',
          models: [{ id: 'gpt-5' }],
          checked_at: '2026-12-10T00:00:00Z',
        },
      },
    });
    const cfg = await createNodeConfig(ownerRoot);
    const manager = new WorkerModelCatalogManager(
      () => ownerRoot,
      () => cfg.value,
      async () => [
        { runtime: 'dsh', available: true, resolved_path: process.execPath, detail: 'dsh' },
        { runtime: 'codex', available: true, resolved_path: '/usr/local/bin/codex', detail: 'ok' },
        { runtime: 'claude', available: false, resolved_path: null, detail: 'missing' },
        { runtime: 'antigravity', available: false, resolved_path: null, detail: 'missing' },
      ],
      () => process.env,
      {
        probeAuth: async runtime => ({
          auth_status: runtime === 'codex' ? 'unauthenticated' : 'unknown',
          detail: 'logged out',
          checked_at: '2026-12-11T00:00:00Z',
        }),
      },
    );

    const catalog = await manager.snapshot();
    const codex = catalog.find(item => item.runtime === 'codex')!;
    expect(codex.auth_status).toBe('unauthenticated');
    expect(codex.ready_for_main).toBe(false);
    expect(codex.unready_reason).toBe('not_logged_in');
    expect(codex.model_probe_status).toBe('unavailable');
    expect(codex.models).toEqual([]);
  });

  it('keeps ordinary DSH dormant on zero-API node while cli-main is available and allows removing last LLM API when only CLI agents exist', async () => {
    const dir = makeTempDir('nano-dormant-part-');
    const startedKeys: string[] = [];
    const cliAgent: AgentConfiguration = {
      agentId: 'pa-cli',
      agentHome: join(dir, 'agents', 'pa-cli'),
      mainRuntime: 'codex',
      provider: 'codex',
      model: '',
      workspace: join(dir, 'workspaces', 'pa-cli'),
      mode: 'global',
      revision: 'r1',
    };

    const partitions = new RuntimePartitions({
      agents: [cliAgent],
      bindings: () => [],
      onError: () => {},
      lazyOrdinaryDsh: () => true,
      create: partition => {
        let isAvail = false;
        const rt: PartitionRuntime = {
          get available() { return isAvail; },
          request: async () => ({}),
          onNotification: () => () => {},
          handle: () => {},
          start: async () => {
            startedKeys.push(partition.key);
            isAvail = true;
          },
          resumeAfterDependency: async () => {},
          shutdown: async () => { isAvail = false; },
        };
        return rt;
      },
    });

    await partitions.start();
    expect(startedKeys).toEqual(['cli-main']);
    expect(partitions.isDormant('ordinary')).toBe(true);
    expect(partitions.available).toBe(true);

    // Removing the last LLM API provider succeeds when all agents use external CLI main_runtime!
    const cfgWithApi = await createNodeConfig(dir, {
      llm: {
        default_model: 'openai/gpt-4o',
        providers: [{ name: 'openai', native: true, models: [{ name: 'openai/gpt-4o', id: 'gpt-4o' }] }],
      },
      agents: [
        {
          agent_id: 'pa-cli',
          main_runtime: 'codex',
          work_mode: 'global',
          workspace_root: join(dir, 'workspaces', 'pa-cli'),
          skills: [],
          skills_selection_mode: 'explicit_denylist',
          features: { plugin_management: false },
        },
      ],
    });
    expect(() =>
      cfgWithApi.assertModelUpdate({ default_model: '', providers: [] }, cfgWithApi.modelRevision),
    ).not.toThrow();
  });

  it('projects live turn_started, tool_start with argument summary, and session.status while Claude Code executes a tool (and across queued turns)', async () => {
    const dir = makeTempDir('nano-cli-live-tool-');
    const gateFile = join(dir, 'release-tool.txt');
    const fakeClaudeFile = join(dir, 'fake-claude.mjs');
    const fakeClaude = writeCliFixture(
      fakeClaudeFile,
      [
        '#!/usr/bin/env node',
        "import { existsSync } from 'node:fs';",
        "import { createInterface } from 'node:readline';",
        'const args = process.argv.slice(2);',
        'const sidIdx = args.findIndex(a => a === "--session-id" || a === "--resume");',
        'const sessionId = sidIdx >= 0 ? args[sidIdx + 1] : "sess-claude";',
        'const gateFile = process.env.TEST_TOOL_GATE_FILE || "";',
        'const send = obj => process.stdout.write(JSON.stringify(obj) + "\\n");',
        'let turnCount = 0;',
        'const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });',
        'rl.on("line", async line => {',
        '  if (!line.trim()) return;',
        '  const msg = JSON.parse(line);',
        '  if (msg.type === "control_request") {',
        '    send({ type: "control_response", response: { request_id: msg.request_id, subtype: "success", response: {} } });',
        '    return;',
        '  }',
        '  if (msg.type === "user") {',
        '    turnCount += 1;',
        '    const callId = `toolu_live_${turnCount}`;',
        '    send({ type: "user", isReplay: true, uuid: msg.uuid, session_id: sessionId, message: msg.message });',
        '    send({ type: "system", subtype: "init", session_id: sessionId, model: "claude-sonnet-4-6" });',
        '    send({',
        '      type: "assistant",',
        '      uuid: `asst_tool_${turnCount}`,',
        '      session_id: sessionId,',
        '      message: {',
        '        id: `m_tool_${turnCount}`,',
        '        content: [{ type: "tool_use", id: callId, name: "Bash", input: { command: `pnpm test --turn=${turnCount}` } }],',
        '      },',
        '    });',
        '    if (turnCount === 1 && gateFile) {',
        '      while (!existsSync(gateFile)) await new Promise(r => setTimeout(r, 15));',
        '    }',
        '    send({',
        '      type: "user",',
        '      uuid: `usr_res_${turnCount}`,',
        '      session_id: sessionId,',
        '      message: { content: [{ type: "tool_result", tool_use_id: callId, content: "PASS", is_error: false }] },',
        '    });',
        '    send({ type: "result", subtype: "success", is_error: false, uuid: `res_${turnCount}`, session_id: sessionId, result: `done-${turnCount}`, usage: { input_tokens: 10, output_tokens: 5 } });',
        '  }',
        '});',
      ].join('\n'),
    );
    const prevGate = process.env.TEST_TOOL_GATE_FILE;
    process.env.TEST_TOOL_GATE_FILE = gateFile;

    const agentCfg: AgentConfiguration = {
      agentId: 'pa-claude',
      agentHome: join(dir, 'agents', 'pa-claude'),
      mainRuntime: 'claude',
      provider: 'claude',
      model: 'claude-sonnet-4-6',
      workspace: join(dir, 'workspaces', 'pa-claude'),
      mode: 'global',
      revision: 'r1',
    };
    const store = new NodeStore(join(dir, 'store.sqlite3'), 'owner-1');
    const inbox = new InboxStore(join(dir, 'inbox.sqlite3'));
    const cliRt = new CliMainRuntime({
      agents: [agentCfg],
      executableOverrides: { claude: fakeClaude },
    });
    const statusEvents: string[] = [];
    cliRt.onNotification((method, value) => {
      if (method === 'session.status') statusEvents.push(`${(value as { sessionId: string }).sessionId}:${(value as { status: string }).status}`);
    });
    const globalAgent = new GlobalAgent({
      nodeId: 'node-1',
      ownerId: 'owner-1',
      agents: [agentCfg],
      store,
      inbox,
      runtime: {
        request: (method, input) => cliRt.request(method, input) as Promise<never>,
        onNotification: listener => cliRt.onNotification(listener),
      },
      relay: { ready: false, request: async () => ({ type: 'ack', payload: {} } as never) },
      image: async () => '',
      onError: err => { throw err; },
    });

    await cliRt.start();
    try {
      await globalAgent.recover();
      const binding = store.bindingFor('pa-claude', 'global:pa-claude')!;
      expect(binding).toBeDefined();

      // Submit Turn 1 wake; pause while Claude Code is mid-tool-call (`Bash`)
      await cliRt.request('session.submit', {
        sessionId: binding.sessionId,
        inputId: 'inbox-wake:1',
        mode: 'steer',
        content: [{ type: 'text', text: 'Check tests' }],
        source: { kind: 'system', actorId: 'pa-claude', channel: 'inbox', messageId: 'inbox-wake:1' },
      });

      // Wait until GlobalAgent reconciles live `turn_started` AND live `tool_start` into WorkSync journal!
      await expect.poll(() => {
        const journal = inbox.journal(0);
        const hasTurnStarted = journal.some(e => e.turn_id === '1' && e.type === 'turn_started');
        const liveTool = journal.find(e => e.turn_id === '1' && e.type === 'tool_start');
        return Boolean(hasTurnStarted && liveTool);
      }, { timeout: 5000 }).toBe(true);

      const liveJournal = inbox.journal(0);
      const turnStarted = liveJournal.find(e => e.turn_id === '1' && e.type === 'turn_started')!;
      const liveToolStart = liveJournal.find(e => e.turn_id === '1' && e.type === 'tool_start')!;
      expect(turnStarted.payload).toMatchObject({
        model: 'claude-sonnet-4-6',
        trigger: { kind: 'inbox' },
      });
      expect(liveToolStart.payload).toMatchObject({
        tool_name: 'Bash',
        arguments: { command: 'pnpm test --turn=1' },
        presentation: { summary: 'pnpm test --turn=1' },
      });
      expect(statusEvents).toEqual([`${binding.sessionId}:running`]);

      // Queue a follow-up wake WHILE Turn 1 is still running -> must stay pending until Turn 2 completes
      // and must also emit `turn_started` on Turn 2!
      const queuedReceipt = (await cliRt.request('session.submit', {
        sessionId: binding.sessionId,
        inputId: 'inbox-wake:2',
        mode: 'followup',
        content: [{ type: 'text', text: 'Follow-up task' }],
        source: { kind: 'system', actorId: 'pa-claude', channel: 'inbox', messageId: 'inbox-wake:2' },
      })) as { accepted: boolean; turn: number; pending: boolean };
      expect(queuedReceipt).toMatchObject({ accepted: true, turn: 2, pending: true });

      // Release Turn 1 tool gate -> Turn 1 finishes and Turn 2 runs automatically
      writeFileSync(gateFile, 'go', 'utf8');
      await cliRt.drainAgent('pa-claude');
      await expect.poll(() => inbox.workProcessingPending, { timeout: 5000 }).toBe(false);

      const finalJournal = inbox.journal(0);
      expect(finalJournal.some(e => e.turn_id === '2' && e.type === 'turn_started')).toBe(true);
      expect(finalJournal.find(e => e.turn_id === '2' && e.type === 'tool_start')?.payload).toMatchObject({
        tool_name: 'Bash',
        presentation: { summary: 'pnpm test --turn=2' },
      });
      expect(statusEvents).toEqual([`${binding.sessionId}:running`, `${binding.sessionId}:idle`]);
      expect(existsSync(gateFile)).toBe(true);
    } finally {
      if (prevGate === undefined) delete process.env.TEST_TOOL_GATE_FILE;
      else process.env.TEST_TOOL_GATE_FILE = prevGate;
      await globalAgent.stop();
      await cliRt.shutdown();
      inbox.close();
      store.close();
    }
  });

  it('reconciles failed external CLI Dreaming traces end-to-end through RuntimePartitions and KnowledgeUpdates into Work journal', async () => {
    const dir = makeTempDir('nano-cli-dreaming-e2e-');
    const workspace = join(dir, 'workspace');
    const agentHome = join(dir, 'agent-home');
    const fakeCodexFile = join(dir, 'fake-codex-fail.mjs');
    const fakeCodex = writeCliFixture(
      fakeCodexFile,
      `#!/usr/bin/env node
import { createInterface } from 'node:readline';
const rl = createInterface({ input: process.stdin });
const send = obj => process.stdout.write(JSON.stringify(obj) + '\\n');
let turn = 0;
rl.on('line', line => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return send({ id: msg.id, result: { ok: true } });
  if (msg.method === 'thread/start') return send({ id: msg.id, result: { thread: { id: 'dream-e2e-t' }, model: 'gpt-5-codex' } });
  if (msg.method === 'turn/start') {
    const turnId = 't-' + (++turn);
    send({ id: msg.id, result: { turn: { id: turnId } } });
    send({ method: 'turn/started', params: { threadId: 'dream-e2e-t', turn: { id: turnId } } });
    send({
      method: 'item/completed',
      params: {
        threadId: 'dream-e2e-t',
        turnId,
        item: { id: 'cmd-e2e', type: 'commandExecution', command: 'ls memory', cwd: process.cwd(), status: 'completed', aggregatedOutput: 'MEMORY.md', exitCode: 0, durationMs: 4 },
      },
    });
    send({
      method: 'turn/completed',
      params: {
        threadId: 'dream-e2e-t',
        turn: { id: turnId, status: 'failed', items: [], error: { message: 'simulated CLI failure' } },
      },
    });
  }
});
`,
    );

    const cfg: AgentConfiguration = {
      agentId: 'pa-dream-e2e',
      agentHome,
      workspace,
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      mode: 'global',
      revision: 'rev-1',
      personal: { bindingId: 'pa-dream-e2e', ownerId: 'owner-1', conversationId: 'dm', epoch: 1 },
    };

    const store = new NodeStore(join(dir, 'node.sqlite3'), 'owner-1');
    const inbox = new InboxStore(join(dir, 'global.sqlite3'));
    const binding = store.bind({
      agentId: cfg.agentId,
      conversationId: `global:${cfg.agentId}`,
      sessionId: 'root-dream-e2e',
      ownerId: 'owner-1',
      cwd: workspace,
      revision: 'rev-1',
    });

    const cliRt = new CliMainRuntime({ agents: [cfg] });
    const partitions = new RuntimePartitions({
      agents: [cfg],
      bindings: () => store.bindings(),
      lazyOrdinaryDsh: () => true,
      create: partition => (partition.key === 'cli-main'
        ? (cliRt as unknown as PartitionRuntime)
        : ({ available: false, request: async () => ({}), onNotification: () => () => {}, handle: () => {}, start: async () => {}, resumeAfterDependency: async () => {}, shutdown: async () => {} })),
      onError: err => { throw err; },
    });

    const cliPartition = partitions.partitions.get('cli-main')!;
    let workSignals = 0;
    const knowledge = new KnowledgeUpdates({
      nodeId: 'node-cli-e2e',
      agents: cliPartition.agents,
      runtime: partitions.scoped(cliPartition),
      partitionKey: 'cli-main',
      store,
      inbox,
      relay: { request: async () => ({ type: 'ack', payload: { message_id: 'm1' } }) },
      im: async () => ({}),
      onError: err => { throw err; },
      onWork: () => { workSignals++; },
    });

    const runner = new CliDreamingRunner({
      getConfig: id => (id === cfg.agentId ? cfg : undefined),
      getMemoryContext: id => cliRt.dreamingContext(id),
      references: { messageRef: (_, id) => id, conversationRef: (_, id) => id },
      resolveRootSessionId: () => binding.sessionId,
      executableOverrides: { codex: fakeCodex },
      onDreamingProgress: (agentId, review) => cliRt.notifyDreamingProgress(agentId, review),
      onMemoryUpdated: (agentId, facts, review) => cliRt.notifyMemoryUpdated(agentId, facts, review),
    });

    await partitions.start();
    try {
      const { ledger } = (await cliRt.dreamingContext(cfg.agentId))!;
      await cliRt.request('knowledge.sources.sync', {
        agentId: cfg.agentId,
        snapshot: { revision: '1', allowed: ['dm'], excluded: [] },
      });
      ledger.ensureSession({
        sessionId: binding.sessionId,
        agentId: cfg.agentId,
        conversationId: binding.conversationId,
        mainRuntime: 'codex',
        revision: 'rev-1',
        cwd: workspace,
        ownerId: 'owner-1',
      });
      ledger.appendEvent(binding.sessionId, 1, 'tool/call', {
        turn: 1,
        name: 'inbox',
        callId: 'in-1',
        arguments: JSON.stringify({ action: 'read', target: 'dm' }),
      });
      ledger.appendEvent(binding.sessionId, 1, 'tool/result', {
        turn: 1,
        message: {
          toolCallId: 'in-1',
          isError: false,
          content: [{ type: 'text', text: JSON.stringify({ target: 'dm', delivery: 'participant', messages: [{ id: 'm1', sender: { type: 'user', is_owner: true }, content: 'Remember I like tea.' }] }) }],
        },
      });

      const res = await runner.run(cfg.agentId);
      expect(res.status).toBe('failed');
      const childSessionId = `dreaming-${res.runId}`;

      await expect.poll(() =>
        inbox.journal(0).some(e => e.session_id === childSessionId && e.type === 'turn_end'),
      { timeout: 5000 }).toBe(true);
      await expect.poll(() => knowledge.busy, { timeout: 5000 }).toBe(false);

      const journal = inbox.journal(0);
      expect(workSignals).toBeGreaterThanOrEqual(1);
      expect(journal.some(e =>
        e.type === 'session_linked'
        && e.session_id === binding.sessionId
        && (e.payload as Record<string, unknown>).child_session_id === childSessionId
        && (e.payload as Record<string, unknown>).maintenance_kind === 'dreaming',
      )).toBe(true);

      const childTurnEvents = journal.filter(e => e.session_id === childSessionId && e.turn_id === res.runId);
      expect(childTurnEvents.some(e => e.type === 'turn_started' && (e.payload as Record<string, unknown>).origin === 'dreaming')).toBe(true);
      expect(childTurnEvents.some(e => e.type === 'tool_start' && (e.payload as Record<string, unknown>).tool_name === 'commandExecution')).toBe(true);
      expect(childTurnEvents.some(e => e.type === 'tool_end' && (e.payload as Record<string, unknown>).tool_name === 'commandExecution')).toBe(true);
      expect(childTurnEvents.some(e => e.type === 'message' && String((e.payload as Record<string, unknown>).text ?? '').includes('simulated CLI failure'))).toBe(true);
      expect(childTurnEvents.some(e => e.type === 'message' && (e.payload as Record<string, unknown>).source_kind === 'host_receipt')).toBe(true);
      expect(childTurnEvents.find(e => e.type === 'turn_end')?.payload).toMatchObject({
        status: 'failed',
        completed: false,
        tool_count: 1,
        model_request_state: 'requested',
        model: 'gpt-5-codex',
      });
    } finally {
      await knowledge.stop();
      await cliRt.shutdown();
      inbox.close();
      store.close();
    }
  });
});
