import { evaluationEndpoint, closeEvaluationControl, connectEvaluationControl, type EvaluationControl } from './control.js';
import { appendFileSync, existsSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, writeFile, cp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { approvalDefaults, type EvaluationLimits, type EvaluationQuestion, type AgentConfiguration as ProductConfiguration } from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from '../client.js';
import { renameWithRetry, WINDOWS_RM_RETRY_OPTIONS } from '../fs-retry.js';
import { terminateRuntimeTree } from '../runtime-health.js';
import type { AgentConfiguration } from '../index.js';
import type { NanoEvaluationProduct } from '../evaluation.js';
import type { AppServerSpec } from './dolphinbench-runtime.js';
import {
  copyPreparedMemory, denylistExceptBuiltinSkills, evaluationDeliveries, evaluationModelAndOwner, evaluationProductPort, evaluationSession,
  freshEvaluationIdentity, registerEvaluationProduct, startEvaluationClient, type EvaluationIdentity, type EvaluationProductInput,
} from './product-host.js';

export type DolphinBenchArm = 'product' | 'search-only' | 'memory-only';

export type DolphinBenchApprovalMode = 'codex' | 'cc' | 'none';

export interface DolphinBenchIdentity extends EvaluationIdentity {}

export interface DolphinBenchHostOptions {
  provider: string;
  model: string;
  reasoningEffort?: string;
  providerPatch: unknown[];
  builtinSkillsRoot: string;
  timeZone: string;
  mcpToolNames?: string[];
  saveRawRequests?: boolean;
  dreamMinIntervalDays?: number;
  approvalMode?: DolphinBenchApprovalMode;
  approvalReviewer?: { provider: string; model: string };
  knowledge?: AgentConfiguration['knowledge'];
  environment?: NodeJS.ProcessEnv;
  createProduct(options: EvaluationProductInput & { chatSnapshot?: string; deliver(text: string): Promise<void> }): NanoEvaluationProduct;
}

interface ActiveRuntime extends EvaluationControl {
  client: RuntimeClient;
  socketDir: string;
  dir: string;
  workspace: string;
  identity: DolphinBenchIdentity;
  product: NanoEvaluationProduct;
  deliveries: string[];
  stopping?: Promise<void>;
}

interface SealedCheckpoint {
  version: 1;
  persona: string;
  workspace: string;
  chatSnapshot: string;
  identity: DolphinBenchIdentity;
  memoryDigest: string;
}

async function snapshotSqliteFile(sourcePath: string, checkpointPath: string): Promise<void> {
  if (!existsSync(sourcePath)) return;
  const tmpPath = `${checkpointPath}.${process.pid}.tmp`;
  await rm(tmpPath, { force: true });
  const db = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    await backup(db, tmpPath);
  } finally {
    db.close();
  }
  await renameWithRetry(tmpPath, checkpointPath);
}

async function hashDirectory(root: string): Promise<string> {
  const rows: Array<[string, string]> = [];
  const walk = async (dir: string, prefix: string) => {
    for (const item of (await readdir(dir, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (item.name === '.git') continue;
      const rel = prefix + item.name;
      const full = join(dir, item.name);
      if (item.isDirectory()) await walk(full, rel + '/');
      else if (item.isFile()) rows.push([rel, createHash('sha256').update(await readFile(full)).digest('hex')]);
    }
  };
  if (existsSync(root)) await walk(root, '');
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

/** Persistent ingestion & isolated cold-test driver for DolphinBench on Nano PA. */
export class NanoDolphinBenchController {
  private ingestion?: ActiveRuntime;

  constructor(private readonly options: DolphinBenchHostOptions) {}

  /** Open or resume a persistent persona ingestion workspace. */
  async openIngestion(stateDir: string, startTimeMs: number, limits: EvaluationLimits): Promise<DolphinBenchIdentity> {
    if (this.ingestion) return this.ingestion.identity;
    await mkdir(stateDir, { recursive: true });
    const idPath = join(stateDir, 'identity.json');
    let identity: DolphinBenchIdentity;
    if (existsSync(idPath)) {
      identity = JSON.parse(await readFile(idPath, 'utf8')) as DolphinBenchIdentity;
    } else {
      identity = freshEvaluationIdentity();
      await writeFile(idPath, JSON.stringify(identity, null, 2));
    }
    const savedChat = join(stateDir, 'chat-checkpoint.sqlite');
    const run = await this.launch({
      dir: stateDir,
      stage: 'ingestion',
      allowConversationSearch: true,
      identity,
      startTimeMs,
      limits,
      chatSnapshot: existsSync(savedChat) ? savedChat : undefined,
      reuseDirs: true,
    });
    await run.peer.request('initRoot', { timestamp: startTimeMs });
    await run.client.rpc.request('knowledge.sources.sync', {
      agentId: identity.agentId,
      snapshot: { revision: '1', allowed: [identity.conversationId], excluded: [] },
    });
    this.ingestion = run;
    return identity;
  }

  /** Process one chronological DolphinBench user message inside the persistent ingestion runtime. */
  async ingestSession(input: {
    sessionId: string;
    windowIndex: number;
    date: string;
    timestampMs: number;
    datedMessage: string;
    apps: AppServerSpec;
    limits: EvaluationLimits;
  }) {
    const run = this.ingestion;
    if (!run) throw new Error('Ingestion runtime is not open');
    const started = Date.now();
    const clockRes = await run.peer.request('advanceClock', { toMs: input.timestampMs }) as {
      runs: unknown[]; backlog: unknown;
    };
    let rolloverRes: unknown = { rolledOver: false };
    if (input.windowIndex > 0) {
      rolloverRes = await run.peer.request('rolloverWindow', {
        windowIndex: input.windowIndex,
        timestamp: input.timestampMs,
      });
    }
    const mounted = await run.peer.request('mountApps', input.apps) as { tools: string[] };
    run.deliveries.length = 0;
    try {
      await run.peer.request('beginTurn', { maxModelCalls: input.limits.maxModelCalls, timestamp: input.timestampMs });
      const wakeInputId = await run.product.submit({
        id: input.sessionId,
        text: input.datedMessage,
        date: input.date,
      } satisfies EvaluationQuestion);
      const idleRes = await run.peer.request('idle', {}) as {
        status: string;
        budgetExhausted: boolean;
        turnUsage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number; deniedTools: number };
        approvalUsage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number; deniedTools: number };
        dreamUsage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number };
      };
      const terminal = await run.client.rpc.request('session.lookup', {
        sessionId: run.identity.rootSessionId,
        inputId: wakeInputId,
      }) as { terminal?: { kind: string } };
      const isCompleted = terminal.terminal?.kind === 'completed';
      if (isCompleted) {
        // Persist synchronized crash-safe SQLite checkpoints only after a completed turn.
        const tmpChat = join(run.dir, `chat-checkpoint.sqlite.${process.pid}.tmp`);
        await rm(tmpChat, { force: true });
        await run.product.snapshot(tmpChat);
        await renameWithRetry(tmpChat, join(run.dir, 'chat-checkpoint.sqlite'));
        await snapshotSqliteFile(join(run.dir, 'inbox.sqlite'), join(run.dir, 'inbox-checkpoint.sqlite'));
        await snapshotSqliteFile(join(run.dir, 'node.sqlite'), join(run.dir, 'node-checkpoint.sqlite'));
      }
      return {
        status: isCompleted ? 'completed' : 'failed',
        terminalKind: terminal.terminal?.kind ?? 'unknown',
        reply: run.deliveries.join('\n\n'),
        deliveries: [...run.deliveries],
        mountedTools: mounted.tools.length,
        dreamingRunsBeforeSession: clockRes.runs,
        rollover: rolloverRes,
        turnUsage: idleRes.turnUsage,
        approvalUsage: idleRes.approvalUsage,
        cumulativeDreamUsage: idleRes.dreamUsage,
        elapsedMs: Date.now() - started,
      };
    } finally {
      await run.peer.request('unmountApps', {}).catch(() => {});
    }
  }

  /** Advance through the final nightly consolidation (if requested) and seal an immutable snapshot.
   *
   * Args:
   *   persona: DolphinBench persona slug (`morgan`, `alex`, or `riley`).
   *   sealedDir: Output directory receiving `prepared.json`, `prepared-chat.sqlite`, and `workspace/`.
   *   finalNightMs: Optional post-history `03:05` local timestamp to flush remaining unconsolidated turns.
   * Returns:
   *   Sealed checkpoint path, metadata with SHA-256 memory digest, and final Dreaming run records.
   */
  async freezeIngestion(persona: string, sealedDir: string, finalNightMs?: number): Promise<{ checkpointPath: string; checkpoint: SealedCheckpoint; finalDreamRuns: unknown[] }> {
    const run = this.ingestion;
    if (!run) throw new Error('Ingestion runtime is not open');
    let finalDreamRuns: unknown[] = [];
    if (finalNightMs !== undefined) {
      const clockRes = await run.peer.request('advanceClock', { toMs: finalNightMs, force: true }) as { runs: unknown[] };
      finalDreamRuns = clockRes.runs;
    }
    await mkdir(sealedDir, { recursive: true });
    const chatSnapshot = join(sealedDir, 'prepared-chat.sqlite');
    await rm(chatSnapshot, { force: true });
    await run.product.snapshot(chatSnapshot);
    const sealedWorkspace = join(sealedDir, 'workspace');
    await rm(sealedWorkspace, { recursive: true, force: true });
    await mkdir(sealedWorkspace, { recursive: true });
    await copyPreparedMemory(run.workspace, sealedWorkspace, 'if-present');
    const memoryDigest = await hashDirectory(join(sealedWorkspace, '.nanoassistant/memory'));
    const checkpoint: SealedCheckpoint = {
      version: 1,
      persona,
      workspace: relative(sealedDir, sealedWorkspace) || 'workspace',
      chatSnapshot: relative(sealedDir, chatSnapshot) || 'prepared-chat.sqlite',
      identity: run.identity,
      memoryDigest,
    };
    const checkpointPath = join(sealedDir, 'prepared.json');
    await writeFile(checkpointPath, JSON.stringify(checkpoint, null, 2));
    await this.closeIngestion();
    return { checkpointPath, checkpoint, finalDreamRuns };
  }

  async closeIngestion(): Promise<void> {
    if (!this.ingestion) return;
    const active = this.ingestion;
    this.ingestion = undefined;
    await this.stopRuntime(active);
  }

  /** Run a single DolphinBench evaluation task in a fresh cold runtime under the chosen ablation arm. */
  async runTest(input: {
    checkpointPath: string;
    testDir: string;
    testId: string;
    arm: DolphinBenchArm;
    date: string;
    timestampMs: number;
    datedMessage: string;
    apps: AppServerSpec;
    limits: EvaluationLimits;
    keepRuntimeFiles?: boolean;
  }) {
    const rawCheckpoint = JSON.parse(await readFile(input.checkpointPath, 'utf8')) as SealedCheckpoint;
    const baseSealedDir = dirname(input.checkpointPath);
    const checkpoint: SealedCheckpoint = {
      ...rawCheckpoint,
      workspace: isAbsolute(rawCheckpoint.workspace) && existsSync(rawCheckpoint.workspace)
        ? rawCheckpoint.workspace
        : join(baseSealedDir, 'workspace'),
      chatSnapshot: isAbsolute(rawCheckpoint.chatSnapshot) && existsSync(rawCheckpoint.chatSnapshot)
        ? rawCheckpoint.chatSnapshot
        : join(baseSealedDir, 'prepared-chat.sqlite'),
    };
    const currentDigest = await hashDirectory(join(checkpoint.workspace, '.nanoassistant/memory'));
    if (currentDigest !== checkpoint.memoryDigest) {
      throw new Error(`Sealed memory digest mismatch for ${checkpoint.persona}`);
    }
    const localWorkDir = await mkdtemp(join(tmpdir(), `ndb-test-${input.testId}-`));
    const useMemory = input.arm === 'product' || input.arm === 'memory-only';
    const useSearch = input.arm === 'product' || input.arm === 'search-only';
    const started = Date.now();
    let run: ActiveRuntime | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    try {
      // Give each cold test a fresh rootSessionId (matching HALO) so outbound publication IDs never collide with ingestion snapshots.
      const testIdentity: DolphinBenchIdentity = { ...checkpoint.identity, rootSessionId: randomUUID() };
      run = await this.launch({
        dir: localWorkDir,
        stage: 'test',
        allowConversationSearch: useSearch,
        identity: testIdentity,
        startTimeMs: input.timestampMs,
        limits: input.limits,
        chatSnapshot: useSearch ? checkpoint.chatSnapshot : undefined,
        preparedWorkspace: useMemory ? checkpoint.workspace : undefined,
        reuseDirs: false,
      });
      timer = setTimeout(() => {
        timedOut = true;
        if (run) void this.stopRuntime(run);
      }, input.limits.timeoutMs);
      await run.peer.request('initRoot', { timestamp: input.timestampMs });
      await run.client.rpc.request('knowledge.sources.sync', {
        agentId: checkpoint.identity.agentId,
        snapshot: { revision: '1', allowed: [checkpoint.identity.conversationId], excluded: [] },
      });
      const mounted = await run.peer.request('mountApps', input.apps) as { tools: string[] };
      await run.peer.request('beginTurn', { maxModelCalls: input.limits.maxModelCalls, timestamp: input.timestampMs });
      const wakeInputId = await run.product.submit({
        id: input.testId,
        text: input.datedMessage,
        date: input.date,
      });
      const idleRes = await run.peer.request('idle', {}) as {
        status: string;
        budgetExhausted: boolean;
        turnUsage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number; deniedTools: number };
        approvalUsage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number; deniedTools: number };
      };
      const terminal = await run.client.rpc.request('session.lookup', {
        sessionId: run.identity.rootSessionId,
        inputId: wakeInputId,
      }) as { terminal?: { kind: string } };
      await run.peer.request('unmountApps', {}).catch(() => {});
      return {
        status: terminal.terminal?.kind === 'completed' ? 'completed' : 'failed',
        terminalKind: terminal.terminal?.kind ?? 'unknown',
        reply: run.deliveries.join('\n\n'),
        deliveries: [...run.deliveries],
        mountedTools: mounted.tools.length,
        usage: idleRes.turnUsage,
        approvalUsage: idleRes.approvalUsage,
        elapsedMs: Date.now() - started,
      };
    } catch (error) {
      if (timedOut) {
        return {
          status: 'incomplete',
          terminalKind: 'timeout',
          reply: run ? run.deliveries.join('\n\n') : '',
          deliveries: run ? [...run.deliveries] : [],
          mountedTools: 0,
          usage: { modelCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, deniedTools: 0 },
          approvalUsage: { modelCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, deniedTools: 0 },
          elapsedMs: Date.now() - started,
        };
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
      if (run) await this.stopRuntime(run);
      await rm(localWorkDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  private async launch(params: {
    dir: string;
    stage: 'ingestion' | 'test';
    allowConversationSearch: boolean;
    identity: DolphinBenchIdentity;
    startTimeMs: number;
    limits: EvaluationLimits;
    chatSnapshot?: string;
    preparedWorkspace?: string;
    reuseDirs: boolean;
  }): Promise<ActiveRuntime> {
    const { dir, identity } = params;
    const home = join(dir, 'runtime');
    const workspace = join(dir, 'workspace');
    await mkdir(home, { recursive: true });
    await mkdir(workspace, { recursive: true });
    await mkdir(join(workspace, '.nanoassistant/memory'), { recursive: true });
    if (params.preparedWorkspace) {
      await copyPreparedMemory(params.preparedWorkspace, workspace, 'if-present');
    }
    // Always recreate fresh runtime.json profile configuration pointing to the new control socket.
    await rm(join(home, 'runtime.json'), { force: true });
    const socketDir = await mkdtemp(join(tmpdir(), 'ndb-'));
    const endpoint = evaluationEndpoint(socketDir);
    await prepareProfile(home, [
      ...this.options.providerPatch,
      {
        insert: [{
          id: 'nano-dolphinbench-evaluation',
          name: '@nano/dsh-integration/evaluation/dolphinbench-runtime',
          config: {
            socket: endpoint.path,
            workspace,
            agentId: identity.agentId,
            ownerId: identity.ownerId,
            rootSessionId: identity.rootSessionId,
            conversationId: identity.conversationId,
            stage: params.stage,
            allowConversationSearch: params.allowConversationSearch,
            saveRawRequests: Boolean(this.options.saveRawRequests),
            dreamMinIntervalDays: this.options.dreamMinIntervalDays,
            audit: dir,
            limits: params.limits,
            startTime: params.startTimeMs,
            builtinSkillsRoot: this.options.builtinSkillsRoot,
          },
        }],
      },
    ]);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      ...this.options.environment,
      TZ: this.options.timeZone,
    };
    const client = startEvaluationClient(endpoint, {
      home,
      cwd: workspace,
      env,
      onLog: text => appendFileSync(join(dir, 'runtime.log'), text),
    });
    const binding = evaluationSession(identity, workspace);
    const { deliveries, deliver } = evaluationDeliveries(dir);
    const configuration: ProductConfiguration = {
      agentId: identity.agentId,
      workspace,
      revision: '1',
      mode: 'global',
      workerRuntime: 'dsh',
      ...evaluationModelAndOwner(this.options, params.limits.maxOutputTokens, identity),
      features: {
        dreaming: params.stage === 'ingestion',
        skill_creation: false,
        task_graph: false,
        heartbeat: false,
        cron_scheduling: false,
      },
      skillRoots: [{ path: this.options.builtinSkillsRoot, source: 'builtin' }],
      skillSelection: { mode: 'explicit_denylist', names: denylistExceptBuiltinSkills(this.options.builtinSkillsRoot, ['nano-memory']) },
      toolAllowlist: [
        'read', 'glob', 'grep', 'skill', 'inbox', 'send_message',
        ...(params.stage === 'ingestion' ? ['memory_maintenance'] : []),
        ...(this.options.mcpToolNames ?? []),
      ],
      knowledge: { ...this.options.knowledge, memoryMode: 'document' },
      ...(this.options.approvalMode === 'codex' || this.options.approvalMode === 'cc' ? {
        approval: {
          ...approvalDefaults,
          enabled: true,
          rules: this.options.approvalMode,
          dangerouslySkipPermissions: false,
          unattendedFallback: 'deny',
          denyLimit: 3,
          totalDenyLimit: 6,
          allow: [],
          softDeny: [],
          hardDeny: [],
          environment: [],
          globalRoot: join(workspace, '.nanoassistant'),
          alwaysAllowTools: [],
          ...(this.options.approvalReviewer ? { reviewer: this.options.approvalReviewer } : {}),
        },
      } : {}),
    };
    for (const stem of ['chat.sqlite', 'inbox.sqlite', 'node.sqlite']) {
      for (const suffix of ['', '-wal', '-shm']) {
        await rm(join(dir, `${stem}${suffix}`), { force: true });
      }
    }
    if (params.stage === 'ingestion') {
      for (const [ckptName, liveName] of [
        ['inbox-checkpoint.sqlite', 'inbox.sqlite'],
        ['node-checkpoint.sqlite', 'node.sqlite'],
      ] as const) {
        const ckptPath = join(dir, ckptName);
        if (existsSync(ckptPath)) {
          await cp(ckptPath, join(dir, liveName), { force: true });
        }
      }
    }
    const product = this.options.createProduct({
      configuration,
      binding,
      runtime: evaluationProductPort(client.rpc),
      directory: dir,
      nodeId: identity.nodeId,
      startTime: params.startTimeMs,
      chatSnapshot: params.chatSnapshot,
      deliver,
    });
    registerEvaluationProduct(client.rpc, () => product);
    try {
      await client.rpc.request('initialize', { protocol: 1, agents: [configuration], bindings: [binding] });
      const control = await connectEvaluationControl(endpoint, 5000);
      return { ...control, client, socketDir, dir, workspace, identity, product, deliveries };
    } catch (error) {
      try { await product.close(); } catch { /* ignore */ }
      try { await client.shutdown(); } catch { /* ignore */ }
      await rm(socketDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }

  private killProcess(run: ActiveRuntime) {
    const child = run.client.process;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
      void terminateRuntimeTree(child.pid).catch(() => {});
      return;
    }
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }

  private async stopRuntime(run: ActiveRuntime): Promise<void> {
    if (run.stopping) return run.stopping;
    run.stopping = (async () => {
      try { await run.product.close(); } catch { /* ignore */ }
      if (run.client.process.exitCode === null && run.client.process.signalCode === null) {
        const watchdog = setTimeout(() => this.killProcess(run), 5000);
        try { await run.client.shutdown(); }
        catch { this.killProcess(run); await run.client.exited.catch(() => {}); }
        finally { clearTimeout(watchdog); }
      }
      try { closeEvaluationControl(run); } catch { /* ignore */ }
      await rm(run.socketDir, WINDOWS_RM_RETRY_OPTIONS).catch(() => {});
    })();
    return run.stopping;
  }
}
