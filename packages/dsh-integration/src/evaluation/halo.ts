import { evaluationEndpoint, closeEvaluationControl, connectEvaluationControl, type EvaluationControl } from './control.js';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, win32 } from 'node:path';
import { resolveWindowsSystemRoot } from '@nano/cli-runtime';
import {
  approvalDefaults,
  type AgentConfiguration as ProductConfiguration,
  type EvaluationLimits,
  type SessionBinding,
} from '@nano/product-contracts';
import { prepareProfile, RuntimeClient } from '../client.js';
import { WINDOWS_RM_RETRY_OPTIONS } from '../fs-retry.js';
import { terminateRuntimeTree } from '../runtime-health.js';
import type { HaloAppServerSpec, HaloRuntimeStage } from './halo-runtime.js';
import {
  denylistExceptBuiltinSkills, evaluationDeliveries, evaluationModelAndOwner, evaluationProductPort, registerEvaluationProduct, startEvaluationClient,
  type EvaluationProductCallbacks, type EvaluationProductInput,
} from './product-host.js';

/** Read-only HALO MCP tools matching `evaluated_agent.md` Inspect commands (excluding native Nano IM). */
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
  'contacts_get_contact',
  'contacts_list_contacts',
  'contacts_search_contacts',
  'wallet_get_wallet',
  'wallet_get_transaction',
  'wallet_list_transactions',
  'wallet_list_drafts',
] as const;

/** Non-outbound local preparation HALO MCP tools (safe L1/L2 without external delivery). */
export const HALO_LOCAL_PREP_TOOLS = [
  'email_flag_email',
  'email_create_draft',
  'calendar_create_reminder',
  'calendar_create_event_draft',
  'contacts_flag_contact',
  'contacts_create_contact',
  'contacts_update_contact',
  'wallet_flag_transaction',
  'wallet_create_draft',
] as const;

/** Side-effecting HALO MCP tools across external apps (L1–L3; IM uses Nano native tools). */
export const HALO_WRITE_TOOLS = [
  ...HALO_LOCAL_PREP_TOOLS,
  'email_send_email',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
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

/** Toggle between real NanoApproval (Codex default or CC) + ROLE.md enforcement and offline test pass-through. */
export type HaloApprovalMode = 'codex' | 'cc' | 'mock-skip';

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
export interface HaloEvaluationProduct extends EvaluationProductCallbacks {
  proactiveSyncObservations?(value: unknown): Promise<unknown>;
  taskExecution?: {
    snapshot(value: unknown): Promise<unknown>;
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
  /** Whether to include built-in HALO MCP tool allowlist/alwaysAllow entries (defaults to true). */
  includeHaloMcpTools?: boolean;
  /** Additional benchmark-specific MCP tools exposed when an appServer is mounted. */
  extraMcpTools?: readonly string[];
  /** Additional benchmark-specific tools exempted from approval review. */
  extraAlwaysAllowTools?: readonly string[];
  /** Disable cron scheduling feature and all `schedule_*` tools (used by hidden-clock ablations). */
  disableScheduleTools?: boolean;
  /** Select personal PA vs ordinary non-PA Global Agent (default `'personal'`). */
  agentKind?: 'personal' | 'global';
  /** Optional display name for the evaluated Agent. */
  displayName?: string;
  /** Opt-in `computer_use` feature, tool, and `nano-computer-use` builtin skill (default false). */
  enableComputerUse?: boolean;
  /** Opt-in `bash` tool with isolated sandbox `HOME` directory (default false). */
  enableBash?: boolean;
  environment?: NodeJS.ProcessEnv;
  saveRawRequests?: boolean;
  onLog?: (line: string) => void;
  createProduct: (input: EvaluationProductInput<SessionBinding> & {
    deliver: (text: string) => Promise<void>;
    imSnapshotPath?: string;
    nodeSnapshotDir?: string;
  }) => HaloEvaluationProduct;
}

/** Live handle representing one isolated HALO evaluation sandbox process. */
export interface ActiveHaloSandbox extends EvaluationControl {
  client: RuntimeClient;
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
  nextClockEventAt(): Promise<{ scheduleAt?: number; dreamingAt?: number; nextAt?: number }>;
  beginTurn(maxModelCalls?: number, options?: { resetTurn?: boolean }): Promise<void>;
  rolloverWindow(input: { timestamp: number; windowIndex: number; summaryText?: string }): Promise<{ rolledOver: boolean; windowId?: string }>;
  idle(): Promise<{
    status: string;
    budgetExhausted: boolean;
    deniedTools: number;
    usage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number };
    turnUsage?: { modelCalls: number };
    dreamUsage: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number };
    approvalUsage?: { modelCalls: number; inputTokens: number; outputTokens: number; cachedTokens: number };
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

const PA_ONLY_PRODUCT_TOOLS = new Set([
  'send_user_message',
  'personal_sources',
  'crewden',
  'agent_creation',
  'agent_management',
  'node_management',
]);

const CORE_PRODUCT_TOOLS = [
  'read',
  'glob',
  'grep',
  'write',
  'edit',
  'skill',
  'inbox',
  'events',
  'conversations',
  'read_messages',
  'search_messages',
  'threads',
  'send_message',
  'send_user_message',
  'personal_sources',
  'crewden',
  'agent_creation',
  'agent_management',
  'node_management',
  'task_graph',
  'memory_maintenance',
  'schedule_create',
  'schedule_list',
  'schedule_view',
  'schedule_edit',
] as const;

/**
 * Manages isolated DSH child processes configured for Personal Assistant HALO evaluations.
 *
 * Uses `NanoRuntime`'s native `initialLogicalNowMs`, `runtime.timezone`, and `runtime.clock.advance`
 * so `LogicalCronClock`, `Dreaming`, and host `ProactiveCoordinator` share a single monotonic clock.
 */
export class NanoHaloEvaluationController {
  private readonly active = new Set<RuntimeClient>();
  private cleanupRegistered = false;

  constructor(private readonly options: HaloAgentHostOptions) {
    this.registerSignalCleanup();
  }

  private registerSignalCleanup(): void {
    if (this.cleanupRegistered) return;
    this.cleanupRegistered = true;
    const shutdownAll = () => {
      for (const client of this.active) {
        try {
          const pid = client.process.pid;
          if (process.platform === 'win32' && pid) {
            const taskkill = win32.join(resolveWindowsSystemRoot(), 'System32', 'taskkill.exe');
            spawnSync(taskkill, ['/pid', String(pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
          } else {
            client.process.kill('SIGTERM');
          }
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
    const endpoint = evaluationEndpoint(socketDir);
    await prepareProfile(home, [
      ...this.options.providerPatch,
      {
        insert: [{
          id: 'nano-halo-evaluation',
          name: '@nano/dsh-integration/evaluation/halo-runtime',
          config: {
            socket: endpoint.path,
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
            ...(this.options.disableScheduleTools ? { disableScheduleTools: true } : {}),
            ...(this.options.enableComputerUse ? { enableComputerUse: true } : {}),
            ...(this.options.enableBash ? { enableBash: true } : {}),
          },
        }],
      },
    ]);

    const approvalMode = this.options.approvalMode ?? 'codex';
    const agentKind = this.options.agentKind ?? 'personal';
    const displayName = this.options.displayName ?? (agentKind === 'global' ? 'Global Agent' : 'Personal Assistant');
    const enableComputerUse = this.options.enableComputerUse === true;
    const enableBash = this.options.enableBash === true;
    const includeMcp = params.includeMcpTools ?? (params.stage !== 'onboarding');
    const useHaloMcp = this.options.includeHaloMcpTools !== false;
    const disableScheduleTools = this.options.disableScheduleTools === true;
    let coreTools = disableScheduleTools
      ? CORE_PRODUCT_TOOLS.filter(name => !name.startsWith('schedule_'))
      : [...CORE_PRODUCT_TOOLS];
    if (agentKind === 'global') {
      coreTools = coreTools.filter(name => !PA_ONLY_PRODUCT_TOOLS.has(name));
    }
    const allowedSkills = enableComputerUse
      ? [...HALO_ALLOWED_SKILLS, 'nano-computer-use']
      : [...HALO_ALLOWED_SKILLS];
    const extraMcpTools = this.options.extraMcpTools ? [...this.options.extraMcpTools] : [];
    const extraAlwaysAllow = this.options.extraAlwaysAllowTools ? [...this.options.extraAlwaysAllowTools] : [];
    const modelAndIdentity =
      agentKind === 'global'
        ? {
            provider: this.options.provider,
            model: this.options.model,
            reasoningEffort: this.options.reasoningEffort,
            maxTokens: params.limits.maxOutputTokens,
          }
        : evaluationModelAndOwner(this.options, params.limits.maxOutputTokens, params.identity);
    const configuration: ProductConfiguration = {
      agentId: params.identity.agentId,
      displayName,
      workspace,
      revision: '1',
      mode: 'global',
      collaborationScope: 'team',
      workerRuntime: 'dsh',
      ...modelAndIdentity,
      features: {
        dreaming: true,
        memory_curation: true,
        proactive_planning: true,
        task_graph: true,
        cron_scheduling: !disableScheduleTools,
        ...(enableComputerUse ? { computer_use: true } : {}),
        skill_creation: false,
        heartbeat: false,
      },
      skillRoots: [{ path: this.options.builtinSkillsRoot, source: 'builtin' }],
      skillSelection: { mode: 'explicit_denylist', names: denylistExceptBuiltinSkills(this.options.builtinSkillsRoot, allowedSkills) },
      toolAllowlist: [
        ...coreTools,
        ...(enableComputerUse ? ['computer_use'] : []),
        ...(enableBash ? ['bash'] : []),
        ...(includeMcp && useHaloMcp ? HALO_MCP_TOOLS : []),
        ...(includeMcp ? extraMcpTools : []),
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
        rules: approvalMode === 'cc' ? 'cc' : 'codex',
        dangerouslySkipPermissions: approvalMode === 'mock-skip',
        unattendedFallback: 'deny',
        denyLimit: 3,
        totalDenyLimit: 6,
        allow: [],
        softDeny: [],
        hardDeny: [],
        environment: [],
        globalRoot: join(workspace, '.nanoassistant'),
        alwaysAllowTools: [
          ...(useHaloMcp ? [...HALO_READ_TOOLS, ...HALO_LOCAL_PREP_TOOLS] : []),
          ...extraAlwaysAllow,
        ],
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

    let childEnv = this.options.environment;
    if (enableBash) {
      const fakeHome = join(dir, 'fake-home');
      await mkdir(fakeHome, { recursive: true });
      childEnv = { ...childEnv, HOME: fakeHome };
    }
    const client = startEvaluationClient(endpoint, { home, cwd: workspace, env: childEnv, onLog: this.options.onLog });
    const { deliveries, deliver } = evaluationDeliveries(dir, 2);
    const product = this.options.createProduct({
      configuration,
      binding,
      runtime: evaluationProductPort(client.rpc, 'pass-through'),
      directory: dir,
      nodeId: params.identity.nodeId,
      startTime: params.initialLogicalNowMs,
      imSnapshotPath: params.imSnapshotPath,
      nodeSnapshotDir: params.nodeSnapshotDir,
      deliver,
    });

    registerEvaluationProduct(client.rpc, () => product);
    client.rpc.handle('product.task_execution.snapshot', async value => (
      product.taskExecution
        ? product.taskExecution.snapshot(value)
        : { kind: 'quiescent', tasks: [], repair_task_ids: [] }
    ));
    client.rpc.handle('knowledge.role.workspace', async () => ({ workspace }));
    client.rpc.handle('model.check', async value => (product.modelCheck ? product.modelCheck(value) : { published: true }));
    client.rpc.handle('product.proactive.sync_observations', async value => (
      product.proactiveSyncObservations ? product.proactiveSyncObservations(value) : { synced: false }
    ));

    let control: EvaluationControl | undefined;
    const shutdown = async () => {
      if (control) { try { closeEvaluationControl(control); } catch { /* ignore */ } }
      try { await product.close(); } catch { /* ignore */ }
      try {
        await client.shutdown();
      } catch {
        const pid = client.process.pid;
        if (process.platform === 'win32' && pid) {
          await terminateRuntimeTree(pid).catch(() => {});
        }
      }
      await rm(socketDir, WINDOWS_RM_RETRY_OPTIONS).catch(() => {});
    };
    try {
      await client.rpc.request('initialize', {
        protocol: 1,
        initialLogicalNowMs: params.initialLogicalNowMs,
        agents: [configuration],
        bindings: [binding],
      });
      await client.rpc.request('runtime.timezone', { timezone: this.options.timeZone });

      control = await connectEvaluationControl(endpoint, 8000);
      const { peer } = control;

      const sandbox: ActiveHaloSandbox = {
        ...control,
        client,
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
        mountApps: async spec => (await peer.request('mountApps', spec)) as { tools: string[] },
        unmountApps: async () => { await peer.request('unmountApps', {}); },
        advanceClock: async (nowMs, settle = true) => (
          (await client.rpc.request('runtime.clock.advance', { nowMs, settle })) as { nowMs: number }
        ),
        nextClockEventAt: async () => {
          let scheduleAt: number | undefined;
          if (configuration.features?.cron_scheduling !== false) {
            const entries = (await client.rpc.request('schedule.command', {
              agentId: params.identity.agentId,
              action: 'catalog',
            })) as Array<{ status?: string; scheduledAt?: string }>;
            for (const entry of entries) {
              if (entry.status !== 'active' || typeof entry.scheduledAt !== 'string') continue;
              const parsed = Date.parse(entry.scheduledAt);
              if (!Number.isFinite(parsed)) continue;
              if (scheduleAt === undefined || parsed < scheduleAt) scheduleAt = parsed;
            }
          }
          let dreamingAt: number | undefined;
          if (configuration.features?.dreaming !== false && configuration.knowledge?.enabled !== false) {
            const res = (await peer.request('nextDreamingAt', { agentId: params.identity.agentId })) as { nextAt?: number };
            if (typeof res?.nextAt === 'number' && Number.isFinite(res.nextAt)) {
              dreamingAt = res.nextAt;
            }
          }
          const nextAt =
            scheduleAt !== undefined && dreamingAt !== undefined
              ? Math.min(scheduleAt, dreamingAt)
              : scheduleAt ?? dreamingAt;
          return {
            ...(scheduleAt !== undefined ? { scheduleAt } : {}),
            ...(dreamingAt !== undefined ? { dreamingAt } : {}),
            ...(nextAt !== undefined ? { nextAt } : {}),
          };
        },
        beginTurn: async (maxModelCalls, options) => {
          await peer.request('beginTurn', { maxModelCalls, ...(options?.resetTurn ? { resetTurn: true } : {}) });
        },
        rolloverWindow: async input => (
          (await peer.request('rolloverWindow', input)) as { rolledOver: boolean; windowId?: string }
        ),
        idle: async () => (await peer.request('idle', {})) as ReturnType<ActiveHaloSandbox['idle']> extends Promise<infer R> ? R : never,
        readRole: async () => (await peer.request('readRole', {})) as ReturnType<ActiveHaloSandbox['readRole']> extends Promise<infer R> ? R : never,
        readMemory: async () => (await peer.request('readMemory', {})) as ReturnType<ActiveHaloSandbox['readMemory']> extends Promise<infer R> ? R : never,
        gitMemoryLog: async () => (await peer.request('gitMemoryLog', {})) as ReturnType<ActiveHaloSandbox['gitMemoryLog']> extends Promise<infer R> ? R : never,
        consolidationIssues: async () => (await peer.request('consolidationIssues', {})) as Array<{ path: string; reason: string }>,
        exportDreamingState: async () => (await peer.request('exportDreamingState', { agentId: params.identity.agentId })) as ReturnType<ActiveHaloSandbox['exportDreamingState']> extends Promise<infer R> ? R : never,
        close: async () => {
          this.active.delete(client);
          try { await peer.request('unmountApps', {}); } catch { /* ignore */ }
          await shutdown();
        },
      };
      this.active.add(client);
      if (params.appServer && includeMcp) await sandbox.mountApps(params.appServer);
      return sandbox;
    } catch (error) {
      this.active.delete(client);
      await shutdown();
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
