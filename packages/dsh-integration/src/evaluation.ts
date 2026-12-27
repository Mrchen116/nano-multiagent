import { evaluationEndpoint, attachEvaluationControl } from './evaluation/control.js';
import { channel } from 'node:diagnostics_channel';
import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Socket } from 'node:net';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { EvaluationHistory, EvaluationQuestion, EvaluationLimits, EvaluationUsage, MemoryCandidate, PreparationResult, EvaluationAnswer, AgentConfiguration as ProductConfiguration } from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from './client.js';
import { WINDOWS_RM_RETRY_OPTIONS } from './fs-retry.js';
import { terminateRuntimeTree } from './runtime-health.js';
import { RpcPeer } from './rpc.js';
import { contextTools } from './agent-context.js';
import { hash } from './evaluation/history.js';
import {
  copyPreparedMemory, denylistExceptBuiltinSkills, evaluationDeliveries, evaluationModelAndOwner, evaluationProductPort, evaluationSession,
  freshEvaluationIdentity, registerEvaluationProduct, startEvaluationClient,
  type EvaluationIdentity, type EvaluationProductCallbacks, type EvaluationProductInput,
} from './evaluation/product-host.js';
import type { AgentConfiguration, SessionBinding } from './index.js';

export interface NanoEvaluationOptions {
  id: string;
  root: string;
  provider: string;
  model: string;
  /** Explicit provider profile, never discovered from production configuration. */
  providerPatch: unknown[];
  /** Packaged product guidance supplied by the composition root, never private owner skills. */
  builtinSkillsRoot: string;
  /** Product composition supplied by the runner, keeping PA dependencies outside the runtime package. */
  createProduct(options: EvaluationProductInput & { chatSnapshot?: string; deliver(text: string): Promise<void> }): NanoEvaluationProduct;
  knowledge?: AgentConfiguration['knowledge'];
  reasoningEffort?: string;
  allowModelCalls: boolean;
  /** Used by deterministic integration tests, not a CLI injection point. */
  environment?: NodeJS.ProcessEnv;
}
export interface NanoEvaluationProduct extends EvaluationProductCallbacks {
  /** Import an arrived segment and return its stored IM message IDs in original order. */
  importSession(session: EvaluationHistory['sessions'][number]): string[];
  /** Seal a consistent chat database for independent cold answer copies. */
  snapshot(path: string): Promise<void>;
  /** Admit a question through the product and return its actual wake input ID. */
  submit(question: EvaluationQuestion): Promise<string>;
  close(): Promise<void>;
}
interface Audit { requests: string; deniedTools: number; importedSessions: number; importedMessages: number; usage: EvaluationUsage }
const teardown = channel('nano.memory-evaluation.teardown');
interface Running { stage: 'prepare' | 'answer'; client: RuntimeClient; peer: RpcPeer; socket: Socket; socketDir: string; dir: string; workspace: string; rootSessionId: string; binding: SessionBinding; product?: NanoEvaluationProduct; audit?: Audit; stopping?: Promise<void> }
interface Prepared { workspace: string; chatSnapshot: string; identity: EvaluationIdentity }

/** Exercise Nano's native memory services while keeping benchmark control data outside them. */
export class NanoMemoryCandidate implements MemoryCandidate {
  readonly id: string;
  private active?: Running;
  private stopped = false;
  private work?: Promise<unknown>;
  constructor(private readonly options: NanoEvaluationOptions) {
    this.id = options.id;
    if (!options.allowModelCalls) throw new Error('Nano evaluation requires explicit model-call permission');
    if (options.knowledge?.memoryMode === 'legacy') throw new Error('This candidate adapter supports document memory only');
  }

  /** Prepare full history and seal the current candidate's persistent representation. */
  prepare(history: EvaluationHistory, limits: EvaluationLimits): Promise<PreparationResult> {
    return this.track(() => this.prepareHistory(history, limits));
  }

  private async prepareHistory(history: EvaluationHistory, limits: EvaluationLimits): Promise<PreparationResult> {
    this.stopped = false;
    const started = performance.now();
    let run: Running | undefined;
    const identity = freshEvaluationIdentity();
    const sources = [identity.conversationId];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      timer = setTimeout(() => this.cancel(), limits.timeoutMs);
      run = await this.launch('prepare', identity, limits, history);
      await run.peer.request('initializeHistory', history);
      await run.client.rpc.request('knowledge.sources.sync', { agentId: identity.agentId, snapshot: { revision: '1', allowed: sources, excluded: [] } });
      const result = await run.peer.request('prepare', history) as { status: 'ready' | 'incomplete' | 'failed'; reason?: string; details: unknown };
      const audit = await run.peer.request('audit', {}) as Audit;
      const evidenceRef = join(run.dir, 'receipt.json');
      const receipt = { candidateId: this.id, historyDigest: hash(history), importedSessions: audit.importedSessions,
        importedMessages: audit.importedMessages, evidenceRef,
        usage: { ...audit.usage, elapsedMs: Math.round(performance.now() - started) } };
      const record = () => writeFile(evidenceRef, JSON.stringify({ ...receipt, ...audit, result }, null, 2));
      if (result.status !== 'ready') {
        await record();
        return { status: result.status, receipt, reason: result.reason ?? 'Memory preparation incomplete' };
      }
      // The runtime cannot account for host-side sealing, which may outlive the timer.
      const expired = () => this.stopped || performance.now() - started >= limits.timeoutMs;
      const chatSnapshot = join(run.dir, 'prepared-chat.sqlite');
      if (!expired()) await run.product!.snapshot(chatSnapshot);
      await this.stop(run);
      const workspace = join(run.dir, 'prepared');
      if (!expired()) await copyPreparedMemory(run.workspace, workspace, 'required');
      if (!expired()) {
        const preparedRef = join(run.dir, 'prepared.json');
        await writeFile(preparedRef, JSON.stringify({ workspace, chatSnapshot, identity } satisfies Prepared));
        await record();
        if (!expired()) return { status: 'ready', preparedRef, receipt };
        await rm(preparedRef);
      }
      result.status = 'incomplete';
      result.reason = 'Memory preparation cancelled before sealing completed';
      await record();
      return { status: result.status, reason: result.reason, receipt };
    } catch (error) {
      if (!run) return { status: this.stopped ? 'incomplete' : 'failed', reason: String(error) };
      const audit = await this.failedAudit(run, error);
      return { status: this.stopped ? 'incomplete' : 'failed', reason: String(error), receipt: { candidateId: this.id,
        historyDigest: hash(history), importedSessions: audit.importedSessions, importedMessages: audit.importedMessages, evidenceRef: audit.evidenceRef, usage: audit.usage } };
    } finally { if (timer) clearTimeout(timer); if (run) await this.stop(run); }
  }

  /** Restore the same PA relationship in an empty runtime, without its original active history. */
  answer(preparedRef: string, question: EvaluationQuestion, limits: EvaluationLimits): Promise<EvaluationAnswer> {
    return this.track(() => this.answerQuestion(preparedRef, question, limits));
  }

  private async answerQuestion(preparedRef: string, question: EvaluationQuestion, limits: EvaluationLimits): Promise<EvaluationAnswer> {
    this.stopped = false;
    let run: Running | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const prepared = JSON.parse(await readFile(preparedRef, 'utf8')) as Prepared;
      timer = setTimeout(() => this.cancel(), limits.timeoutMs);
      run = await this.launch('answer', prepared.identity, limits, undefined, prepared);
      // The cold process has no source-authority cache. Establish the connected chat before the root assembles its first context.
      await run.client.rpc.request('knowledge.sources.sync', { agentId: prepared.identity.agentId,
        snapshot: { revision: '1', allowed: [prepared.identity.conversationId], excluded: [] } });
      const inputId = await run.product!.submit(question);
      await run.peer.request('idle', {});
      const audit = await run.peer.request('audit', {}) as Audit;
      const evidenceRef = join(run.dir, 'answer.json');
      const deliveries = JSON.parse(await readFile(join(run.dir, 'deliveries.json'), 'utf8')) as string[];
      const terminal = await run.client.rpc.request('session.lookup', { sessionId: run.rootSessionId, inputId }) as { terminal?: { kind: string } };
      await writeFile(evidenceRef, JSON.stringify({ ...audit, terminal, deliveries, questionDate: question.date }, null, 2));
      if (terminal.terminal?.kind !== 'completed') return { status: 'failed', reason: 'Answer turn did not complete', evidenceRef, usage: audit.usage };
      if (!deliveries.length) return { status: 'failed', reason: 'Agent delivered no public answer', evidenceRef, usage: audit.usage };
      // Keep all delivered prose in order; never choose the best message using gold.
      return { status: 'completed', text: deliveries.join('\n\n'), evidenceRef, usage: audit.usage };
    } catch (error) {
      return { status: 'failed', reason: String(error), ...(run ? await this.failedAudit(run, error) : {}) };
    }
    finally { if (timer) clearTimeout(timer); if (run) await this.stop(run); }
  }

  /** Cancel owned work, retaining its audit directory. */
  async close(): Promise<void> {
    this.cancel();
    await this.work;
    if (this.active) await this.stop(this.active);
  }

  private track<T>(operation: () => Promise<T>): Promise<T> {
    if (this.work) return Promise.reject(new Error('Evaluation candidate already has an active operation'));
    const work = operation().finally(() => { if (this.work === work) this.work = undefined; });
    this.work = work; return work;
  }

  private async failedAudit(run: Running, error: unknown) {
    // A cancelled control RPC can reject before the OS has finished terminating the writer.
    const cancelled = this.stopped && run.stage === 'prepare';
    if (this.stopped) await run.client.exited;
    if (cancelled) teardown.publish('exited');
    // After exit, don't queue the two small local records behind unrelated libuv work.
    const path = join(run.dir, 'usage.json');
    const evidenceRef = join(run.dir, 'failure.json');
    let audit: Partial<Audit> = {};
    try {
      audit = JSON.parse(cancelled ? readFileSync(path, 'utf8') : await readFile(path, 'utf8')) as Audit;
    } catch { /* Startup can fail before the recorder mounts. */ }
    if (cancelled) teardown.publish('usageRead');
    const usage = audit.usage ?? { modelCalls: 0, inputTokens: null, outputTokens: null, costUsd: null, elapsedMs: 0 };
    const record = JSON.stringify({ ...audit, reason: String(error) }, null, 2);
    if (cancelled) {
      writeFileSync(evidenceRef, record);
      teardown.publish('auditWritten');
    } else await writeFile(evidenceRef, record);
    return { evidenceRef, usage, importedSessions: audit.importedSessions ?? 0, importedMessages: audit.importedMessages ?? 0 };
  }

  private cancel() {
    if (this.stopped) return;
    this.stopped = true;
    const preparing = this.active?.stage === 'prepare';
    if (preparing) teardown.publish('cancel');
    this.kill();
    if (preparing) teardown.publish('signalled');
    // The evaluation pipe has its own lifetime. Don't wait for EOF to reject in-flight RPCs.
    this.active?.peer.close(new Error('Evaluation cancelled'));
    if (preparing) teardown.publish('peerClosed');
  }

  private kill() {
    const child = this.active?.client.process;
    if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
    if (process.platform === 'win32') {
      void terminateRuntimeTree(child.pid).catch(() => {});
      return;
    }
    try { process.kill(-child.pid, 'SIGKILL'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error; }
  }
  private stop(run: Running): Promise<void> {
    return run.stopping ??= this.stopRuntime(run);
  }

  private async stopRuntime(run: Running) {
    await run.product?.close();
    if (this.stopped) await run.client.exited;
    else if (run.client.process.exitCode === null && run.client.process.signalCode === null) {
      const watchdog = setTimeout(() => this.kill(), 5000);
      try { await run.client.shutdown(); } catch { this.kill(); await run.client.exited; }
      finally { clearTimeout(watchdog); }
    }
    run.peer.close(); run.socket.destroy();
    if (this.stopped && run.stage === 'prepare') {
      teardown.publish('productClosed');
      // This private directory contains at most the Unix control socket, never the workspace.
      rmSync(run.socketDir, WINDOWS_RM_RETRY_OPTIONS);
      teardown.publish('removed');
    } else await rm(run.socketDir, WINDOWS_RM_RETRY_OPTIONS);
    if (this.active === run) this.active = undefined;
  }

  private async launch(stage: 'prepare' | 'answer', identity: EvaluationIdentity, limits: EvaluationLimits,
    history?: EvaluationHistory, prepared?: Prepared): Promise<Running> {
    const { nodeId, agentId, ownerId, conversationId, rootSessionId } = identity;
    await mkdir(this.options.root, { recursive: true });
    const dir = await mkdtemp(join(resolve(this.options.root), `${stage}-`));
    const home = join(dir, 'runtime'), workspace = join(dir, 'workspace');
    await mkdir(home); await mkdir(workspace);
    if (prepared) await copyPreparedMemory(prepared.workspace, workspace, 'required');
    const socketDir = await mkdtemp(join(tmpdir(), 'nme-'));
    const endpoint = evaluationEndpoint(socketDir);
    await prepareProfile(home, [...this.options.providerPatch, { insert: [{ id: 'nano-memory-evaluation',
      name: '@nano/dsh-integration/evaluation/runtime', config: { socket: endpoint.path, workspace, agentId, ownerId, rootSessionId, conversationId, stage, audit: dir, limits,
        builtinSkillsRoot: this.options.builtinSkillsRoot,
        startTime: history?.sessions[0]?.timestamp ?? 0 } }] }]);
    if (this.stopped) { await rm(socketDir, { recursive: true, force: true }); throw new Error('Evaluation cancelled before runtime start'); }
    const client = startEvaluationClient(endpoint, { home, cwd: workspace, env: this.options.environment,
      onLog: text => appendFileSync(join(dir, 'runtime.log'), text) });
    const socket = new Socket();
    // Install ownership before any awaited runtime initialization, so deadlines can kill it.
    const binding = evaluationSession(identity, workspace);
    const run: Running = { stage, client, socket, peer: RpcPeer.open('evaluation', socket, socket), dir, socketDir, workspace, rootSessionId, binding };
    this.active = run;
    const { deliver } = evaluationDeliveries(dir);
    await writeFile(join(dir, 'deliveries.json'), '[]');
    registerEvaluationProduct(client.rpc, () => run.product!);
    run.peer.handle('history.append', value => run.product!.importSession(value as EvaluationHistory['sessions'][number]));
    try {
      if (this.stopped) throw new Error('Evaluation cancelled');
      const configuration: ProductConfiguration = { agentId, workspace, revision: '1', mode: 'global',
        ...evaluationModelAndOwner(this.options, limits.maxOutputTokens, identity),
        features: { dreaming: stage === 'prepare', skill_creation: false, task_graph: false, heartbeat: false, cron_scheduling: false },
        skillRoots: [{ path: this.options.builtinSkillsRoot, source: 'builtin' }],
        skillSelection: { mode: 'explicit_denylist', names: denylistExceptBuiltinSkills(this.options.builtinSkillsRoot, ['nano-memory', 'nano-interactive-ui']) },
        toolAllowlist: stage === 'prepare' ? ['read', 'write', 'edit', 'memory_maintenance', ...contextTools] : ['read', 'glob', 'grep', 'skill', 'inbox', 'send_message'],
        knowledge: {
          ...this.options.knowledge,
          memoryMode: 'document',
          dreaming: {
            minSourceTokens: 0,
            ...this.options.knowledge?.dreaming,
          },
        } };
      run.product = this.options.createProduct({ configuration, binding, runtime: evaluationProductPort(client.rpc), directory: dir,
        nodeId, startTime: history?.sessions[0]?.timestamp ?? 0, chatSnapshot: prepared?.chatSnapshot,
        deliver });
      await client.rpc.request('initialize', { protocol: 1, agents: [configuration],
        bindings: [binding] });
      await attachEvaluationControl(socket, endpoint);
      return run;
    } catch (error) { await this.failedAudit(run, error); await this.stop(run); throw new Error(`${String(error)} (audit: ${dir})`); }
  }
}

export {
  NanoDolphinBenchController,
  type DolphinBenchApprovalMode,
  type DolphinBenchArm,
  type DolphinBenchHostOptions,
  type DolphinBenchIdentity,
} from './evaluation/dolphinbench.js';
export {
  NanoHaloEvaluationController,
  freezeHaloColdSnapshot,
  HALO_LOCAL_PREP_TOOLS,
  HALO_MCP_TOOLS,
  HALO_READ_TOOLS,
  HALO_WRITE_TOOLS,
  HALO_ALLOWED_SKILLS,
  type HaloAgentHostOptions,
  type HaloApprovalMode,
  type HaloEvaluationIdentity,
  type HaloEvaluationProduct,
  type HaloStage,
  type ActiveHaloSandbox,
} from './evaluation/halo.js';
