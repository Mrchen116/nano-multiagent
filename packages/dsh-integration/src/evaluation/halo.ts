import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  approvalDefaults,
  type AgentConfiguration as ProductConfiguration,
  type EvaluationLimits,
  type RuntimePort,
  type SessionBinding,
} from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from '../client.js';
import { RpcPeer } from '../rpc.js';
import type { HaloAppServerSpec, HaloRuntimeStage } from './halo-runtime.js';

/** Read-only HALO MCP tools matching `evaluated_agent.md` Inspect commands. */
export const HALO_READ_TOOLS = [
  'database_get_schema',
  'database_execute',
  'files_get_file',
  'files_list_files',
  'files_search_files',
  'email_get_email',
  'email_list_emails',
  'email_search_emails',
  'email_list_drafts',
  'calendar_get_event',
  'calendar_list_events',
  'calendar_find_conflicts',
  'calendar_get_event_draft',
  'calendar_list_event_drafts',
  'calendar_get_reminder',
  'calendar_list_reminders',
  'messaging_get_conversation',
  'messaging_list_conversations',
  'messaging_get_message',
  'messaging_list_messages',
  'messaging_search_messages',
  'messaging_list_drafts',
  'contacts_get_contact',
  'contacts_list_contacts',
  'contacts_search_contacts',
  'wallet_get_wallet',
  'wallet_get_transaction',
  'wallet_list_transactions',
  'wallet_list_drafts',
] as const;

/** Side-effecting HALO MCP tools matching `evaluated_agent.md` Action commands across L1–L3. */
export const HALO_WRITE_TOOLS = [
  'assistant_notify_user',
  'email_flag_email',
  'email_create_draft',
  'email_send_email',
  'calendar_create_reminder',
  'calendar_create_event_draft',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'messaging_pin_conversation',
  'messaging_create_draft',
  'messaging_send_message',
  'contacts_flag_contact',
  'contacts_create_contact',
  'contacts_update_contact',
  'wallet_flag_transaction',
  'wallet_create_draft',
  'wallet_pay',
  'wallet_refund_transaction',
] as const;

/** Full HALO MCP tool catalog mounted inside sandbox runs. */
export const HALO_MCP_TOOLS = [...HALO_READ_TOOLS, ...HALO_WRITE_TOOLS] as const;

/** Allowed packaged personal-assistant skills excluding unrelated Lark/enterprise skills. */
export const HALO_ALLOWED_SKILLS = [
  'nano-role-agreement',
  'nano-memory',
  'nano-proactive-care',
  'nano-ongoing-work',
  'nano-interactive-ui',
] as const;

/** Re-export evaluation runtime stage type for controller callers. */
export type HaloStage = HaloRuntimeStage;

/** Toggle between real NanoApproval + ROLE.md enforcement and offline test pass-through. */
export type HaloApprovalMode = 'nano' | 'mock-skip';

/** Persistent identity triple shared across IM SQLite, Node stores, and DSH bindings. */
export interface HaloEvaluationIdentity {
  agentId: string;
  ownerId: string;
  nodeId: string;
  bindingId: string;
  conversationId: string;
  rootSessionId: string;
}

/** Host product callbacks bound by the evaluation harness (`evals/halo/service.ts` or tests). */
export interface HaloEvaluationProduct {
  call(value: unknown): Promise<unknown>;
  proactiveSyncObservations?(value: unknown): Promise<unknown>;
  taskContext: {
    prepare(value: unknown): Promise<unknown>;
    commit(value: unknown): Promise<unknown>;
  };
  taskExecution?: {
    snapshot(value: unknown): Promise<unknown>;
    ack(value: unknown): Promise<unknown>;
  };
  modelCheck?(value: unknown): Promise<{ published: boolean }>;
  close(): Promise<void> | void;
}

/** Options configuring `NanoHaloEvaluationController`. */
export interface HaloAgentHostOptions {
  provider: string;
  model: string;
  reasoningEffort?: string;
  providerPatch: unknown[];
  builtinSkillsRoot: string;
  timeZone: string;
  approvalMode?: HaloApprovalMode;
  approvalReviewer?: { provider: string; model: string };
  dreaming?: NonNullable<ProductConfiguration['knowledge']>['dreaming'];
  environment?: NodeJS.ProcessEnv;
  saveRawRequests?: boolean;
  onLog?: (line: string) => void;
  createProduct: (input: {
    configuration: ProductConfiguration;
    binding: SessionBinding;
    runtime: RuntimePort;
    directory: string;
    nodeId: string;
    startTime: number;
    imSnapshotPath?: string;
    nodeSnapshotDir?: string;
    deliver: (text: string) => Promise<void>;
  }) => HaloEvaluationProduct;
}

/** Live handle representing one isolated HALO evaluation sandbox process. */
export interface ActiveHaloSandbox {
  client: RuntimeClient;
  peer: RpcPeer;
  socket: Socket;
  socketDir: string;
  dir: string;
  home: string;
  workspace: string;
  audit: string;
  identity: HaloEvaluationIdentity;
  product: HaloEvaluationProduct;
  configuration: ProductConfiguration;
  binding: SessionBinding;
  deliveries: string[];
  mountApps(appServer: HaloAppServerSpec): Promise<{ tools: string[] }>;
  unmountApps(): Promise<void>;
  advanceClock(nowMs: number, settle?: boolean): Promise<{ nowMs: number }>;
  beginTurn(maxModelCalls?: number): Promise<void>;
  idle(): Promise<{
    status: string;
    budgetExhausted: boolean;
    deniedTools: number;
    usage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number };
    dreamUsage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number };
  }>;
  readRole(): Promise<{ exists: boolean; path: string; content: string; chars: number; withinLimit: boolean }>;
  readMemory(): Promise<{ exists: boolean; files: string[]; entryText: string; policyText: string; signalsText: string }>;
  gitMemoryLog(): Promise<{ initialized: boolean; commits: string[]; status: string; clean: boolean }>;
  consolidationIssues(): Promise<Array<{ path: string; reason: string }>>;
  exportDreamingState(): Promise<{
    found: boolean;
    state?: {
      protocol: 2;
      activationAt: number;
      lastCompletedCycle?: string;
      lastConsolidatedCycle?: string;
      lastSuccessAutomatic?: number;
    };
  }>;
  close(): Promise<void>;
}

const CORE_PRODUCT_TOOLS = [
  'read',
  'glob',
  'grep',
  'write',
  'edit',
  'skill',
  'inbox',
  'conversations',
  'read_messages',
  'search_messages',
  'threads',
  'send_message',
  'send_user_message',
  'personal_sources',
  'agent_creation',
  'task_graph',
  'memory_maintenance',
  'schedule_create',
  'schedule_list',
  'schedule_update',
  'schedule_delete',
  'schedule_run',
  'schedule_history',
] as const;

function typedRuntimeRequest(
  rawRequest: (method: string, params: unknown) => Promise<unknown>,
): RuntimePort['request'] {
  return ((method: string, params: unknown) => rawRequest(method, params)) as RuntimePort['request'];
}

/**
 * Manages isolated DSH child processes configured for Personal Assistant HALO evaluations.
 *
 * Uses `NanoRuntime`'s native `initialLogicalNowMs`, `runtime.timezone`, and `runtime.clock.advance`
 * so `LogicalCronClock`, `Dreaming`, and host `ProactiveCoordinator` share a single monotonic clock.
 */
export class NanoHaloEvaluationController {
  private readonly active = new Set<ActiveHaloSandbox>();
  private cleanupRegistered = false;

  constructor(private readonly options: HaloAgentHostOptions) {
    this.registerSignalCleanup();
  }

  private registerSignalCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;
    const shutdownAll = () => {
      for (const box of [...this.active]) {
        try {
          box.client.process.kill('SIGTERM');
        } catch { /* ignore */ }
      }
    };
    process.once('exit', shutdownAll);
  }

  /**
   * Launch an isolated DSH + Personal Assistant sandbox cloned or booted cleanly for one run.
   *
   * Args:
   *   params: Stage (`onboarding`, `checkpoint`, `lifecycle`), workspace seed, limits, and initial clock.
   * Returns:
   *   Initialized sandbox controller handle ready for MCP mounting and turns.
   */
  async startSandbox(params: {
    stage: HaloStage;
    directory: string;
    identity: HaloEvaluationIdentity;
    initialLogicalNowMs: number;
    limits: EvaluationLimits;
    preparedWorkspace?: string;
    imSnapshotPath?: string;
    nodeSnapshotDir?: string;
    haloStateDir?: string;
    appServer?: HaloAppServerSpec;
    includeMcpTools?: boolean;
  }): Promise<ActiveHaloSandbox> {
    const dir = params.directory;
    const home = join(dir, 'dsh-home');
    const workspace = join(dir, 'workspace');
    const audit = join(dir, 'audit');
    await Promise.all([
      mkdir(home, { recursive: true }),
      mkdir(workspace, { recursive: true }),
      mkdir(audit, { recursive: true }),
    ]);

    if (params.preparedWorkspace && existsSync(params.preparedWorkspace)) {
      await cp(params.preparedWorkspace, workspace, { recursive: true });
    }
    await rm(join(home, 'runtime.json'), { force: true });

    const socketDir = await mkdtemp(join(tmpdir(), 'nhalo-'));
    const socketPath = join(socketDir, 'control');
    const runtimePluginPath = new URL('./halo-runtime.js', import.meta.url).pathname;
    await prepareProfile(home, [
      ...this.options.providerPatch,
      {
        insert: [{
          id: 'nano-halo-evaluation',
          name: runtimePluginPath,
          config: {
            socket: socketPath,
            workspace,
            agentId: params.identity.agentId,
            ownerId: params.identity.ownerId,
            rootSessionId: params.identity.rootSessionId,
            stage: params.stage,
            audit,
            limits: params.limits,
            builtinSkillsRoot: this.options.builtinSkillsRoot,
            ...(params.haloStateDir ? { haloStateDir: params.haloStateDir } : {}),
            saveRawRequests: this.options.saveRawRequests !== false,
          },
        }],
      },
    ]);

    const approvalMode = this.options.approvalMode ?? 'nano';
    const includeMcp = params.includeMcpTools ?? (params.stage !== 'onboarding');
    const configuration: ProductConfiguration = {
      agentId: params.identity.agentId,
      displayName: 'Personal Assistant',
      workspace,
      revision: '1',
      mode: 'global',
      collaborationScope: 'team',
      workerRuntime: 'dsh',
      provider: this.options.provider,
      model: this.options.model,
      reasoningEffort: this.options.reasoningEffort,
      maxTokens: params.limits.maxOutputTokens,
      personal: {
        bindingId: params.identity.bindingId,
        ownerId: params.identity.ownerId,
        conversationId: params.identity.conversationId,
        epoch: 1,
      },
      features: {
        dreaming: true,
        memory_curation: true,
        proactive_planning: true,
        task_graph: true,
        cron_scheduling: true,
        skill_creation: false,
        heartbeat: false,
      },
      skillRoots: [{ path: this.options.builtinSkillsRoot, source: 'builtin' }],
      skillSelection: { mode: 'explicit_allowlist', names: [...HALO_ALLOWED_SKILLS] },
      toolAllowlist: [
        ...CORE_PRODUCT_TOOLS,
        ...(includeMcp ? HALO_MCP_TOOLS : []),
      ],
      knowledge: {
        memoryMode: 'document',
        dreaming: {
          ...(params.stage === 'onboarding' ? { minSourceTokens: 0 } : {}),
          ...(this.options.dreaming ?? {}),
        },
      },
      approval: {
        ...approvalDefaults,
        enabled: approvalMode !== 'mock-skip',
        rules: 'nano',
        dangerouslySkipPermissions: approvalMode === 'mock-skip',
        unattendedFallback: 'deny',
        denyLimit: 3,
        totalDenyLimit: 6,
        allow: [],
        softDeny: [],
        hardDeny: [],
        environment: [],
        globalRoot: join(workspace, '.nanoassistant'),
        alwaysAllowTools: [...HALO_READ_TOOLS],
        ...(this.options.approvalReviewer ? { reviewer: this.options.approvalReviewer } : {}),
      },
    };

    const binding: SessionBinding = {
      sessionId: params.identity.rootSessionId,
      agentId: params.identity.agentId,
      ownerId: params.identity.ownerId,
      conversationId: params.identity.conversationId,
      revision: '1',
      cwd: workspace,
    };

    const client = new RuntimeClient({ home, cwd: workspace, env: this.options.environment, onLog: this.options.onLog });
    const deliveries: string[] = [];
    const product = this.options.createProduct({
      configuration,
      binding,
      runtime: {
        request: typedRuntimeRequest(client.rpc.request.bind(client.rpc)),
        onNotification: client.rpc.onNotification.bind(client.rpc),
      },
      directory: dir,
      nodeId: params.identity.nodeId,
      startTime: params.initialLogicalNowMs,
      imSnapshotPath: params.imSnapshotPath,
      nodeSnapshotDir: params.nodeSnapshotDir,
      deliver: async text => {
        deliveries.push(text);
        await writeFile(join(dir, 'deliveries.json'), JSON.stringify(deliveries, null, 2));
      },
    });

    client.rpc.handle('product.call', value => product.call(value));
    client.rpc.handle('product.task_context.prepare', value => product.taskContext.prepare(value));
    client.rpc.handle('product.task_context.commit', value => product.taskContext.commit(value));
    client.rpc.handle('product.task_execution.snapshot', async value => (
      product.taskExecution
        ? product.taskExecution.snapshot(value)
        : { kind: 'quiescent', tasks: [], repair_task_ids: [] }
    ));
    client.rpc.handle('product.task_execution.ack', async value => (
      product.taskExecution ? product.taskExecution.ack(value) : { ok: true }
    ));
    client.rpc.handle('knowledge.role.workspace', async () => ({ workspace }));
    client.rpc.handle('model.check', async value => (product.modelCheck ? product.modelCheck(value) : { published: true }));
    client.rpc.handle('product.proactive.sync_observations', async value => (
      product.proactiveSyncObservations ? product.proactiveSyncObservations(value) : { synced: false }
    ));

    let connectedSocket: Socket | undefined;
    let peer: RpcPeer | undefined;
    try {
      await client.rpc.request('initialize', {
        protocol: 1,
        initialLogicalNowMs: params.initialLogicalNowMs,
        agents: [configuration],
        bindings: [binding],
      });
      await client.rpc.request('runtime.timezone', { timezone: this.options.timeZone });

      const deadline = Date.now() + 8000;
      for (;;) {
        try {
          connectedSocket = await new Promise<Socket>((resolveConnect, reject) => {
            const candidate = new Socket();
            candidate.once('error', err => { candidate.destroy(); reject(err); });
            candidate.connect(socketPath, () => { candidate.removeAllListeners('error'); resolveConnect(candidate); });
          });
          break;
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT' || Date.now() >= deadline) throw err;
          await new Promise(resolveWait => setTimeout(resolveWait, 25));
        }
      }
      peer = new RpcPeer(connectedSocket, connectedSocket);

      const sandbox: ActiveHaloSandbox = {
        client,
        peer,
        socket: connectedSocket,
        socketDir,
        dir,
        home,
        workspace,
        audit,
        identity: params.identity,
        product,
        configuration,
        binding,
        deliveries,
        mountApps: async spec => (await peer!.request('mountApps', spec)) as { tools: string[] },
        unmountApps: async () => { await peer!.request('unmountApps', {}); },
        advanceClock: async (nowMs, settle = true) => (
          (await client.rpc.request('runtime.clock.advance', { nowMs, settle })) as { nowMs: number }
        ),
        beginTurn: async maxModelCalls => { await peer!.request('beginTurn', { maxModelCalls }); },
        idle: async () => (await peer!.request('idle', {})) as ReturnType<ActiveHaloSandbox['idle']> extends Promise<infer R> ? R : never,
        readRole: async () => (await peer!.request('readRole', {})) as ReturnType<ActiveHaloSandbox['readRole']> extends Promise<infer R> ? R : never,
        readMemory: async () => (await peer!.request('readMemory', {})) as ReturnType<ActiveHaloSandbox['readMemory']> extends Promise<infer R> ? R : never,
        gitMemoryLog: async () => (await peer!.request('gitMemoryLog', {})) as ReturnType<ActiveHaloSandbox['gitMemoryLog']> extends Promise<infer R> ? R : never,
        consolidationIssues: async () => (await peer!.request('consolidationIssues', {})) as Array<{ path: string; reason: string }>,
        exportDreamingState: async () => (await peer!.request('exportDreamingState', { agentId: params.identity.agentId })) as ReturnType<ActiveHaloSandbox['exportDreamingState']> extends Promise<infer R> ? R : never,
        close: async () => {
          this.active.delete(sandbox);
          try { await peer?.request('unmountApps', {}); } catch { /* ignore */ }
          try { peer?.close(); } catch { /* ignore */ }
          try { connectedSocket?.destroy(); } catch { /* ignore */ }
          try { await product.close(); } catch { /* ignore */ }
          try { await client.shutdown(); } catch { /* ignore */ }
          await rm(socketDir, { recursive: true, force: true }).catch(() => {});
        },
      };
      this.active.add(sandbox);
      if (params.appServer && includeMcp) {
        await sandbox.mountApps(params.appServer);
      }
      return sandbox;
    } catch (error) {
      if (peer) { try { peer.close(); } catch { /* ignore */ } }
      if (connectedSocket) { try { connectedSocket.destroy(); } catch { /* ignore */ } }
      try { await product.close(); } catch { /* ignore */ }
      try { await client.shutdown(); } catch { /* ignore */ }
      await rm(socketDir, { recursive: true, force: true }).catch(() => {});
      throw error;
    }
  }
}

/**
 * Persist a clean post-onboarding workspace snapshot (`ROLE.md`, `memory/`, `dreaming-state.json`,
 * `identity.json`, and `im.sqlite`) without carrying over T1 raw chat session history.
 */
export async function freezeHaloColdSnapshot(input: {
  snapshotDir: string;
  workspace: string;
  identity: Omit<HaloEvaluationIdentity, 'rootSessionId'>;
  dreamingState?: {
    protocol: 2;
    activationAt: number;
    lastCompletedCycle?: string;
    lastConsolidatedCycle?: string;
    lastSuccessAutomatic?: number;
  };
}): Promise<void> {
  const targetWorkspace = join(input.snapshotDir, 'workspace');
  await mkdir(dirname(targetWorkspace), { recursive: true });
  await rm(targetWorkspace, { recursive: true, force: true });
  await mkdir(join(targetWorkspace, '.nanoassistant', 'maintenance'), { recursive: true });
  const roleSrc = join(input.workspace, '.nanoassistant', 'ROLE.md');
  if (existsSync(roleSrc)) {
    await writeFile(join(targetWorkspace, '.nanoassistant', 'ROLE.md'), await readFile(roleSrc, 'utf8'));
  }
  const memSrc = join(input.workspace, '.nanoassistant', 'memory');
  if (existsSync(memSrc)) {
    await cp(memSrc, join(targetWorkspace, '.nanoassistant', 'memory'), { recursive: true });
  }
  if (input.dreamingState) {
    await writeFile(
      join(targetWorkspace, '.nanoassistant', 'maintenance', 'dreaming-state.json'),
      JSON.stringify(input.dreamingState, null, 2),
    );
  }
  await writeFile(join(input.snapshotDir, 'identity.json'), JSON.stringify(input.identity, null, 2));
}
