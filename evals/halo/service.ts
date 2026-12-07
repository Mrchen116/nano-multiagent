/**
 * Persistent stdio JSON-lines evaluation worker wiring `@nano/personal-assistant`,
 * `@nano/im-server/evaluation`, and `@nano/dsh-integration/evaluation` into an
 * isolated HALO T1 / T2 / T3 runner.
 */

import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { EvaluationChat } from '@nano/im-server/evaluation';
import {
  freezeHaloColdSnapshot,
  NanoHaloEvaluationController,
  type ActiveHaloSandbox,
  type HaloApprovalMode,
  type HaloEvaluationIdentity,
} from '@nano/dsh-integration/evaluation';
import {
  builtinSkillsRoot,
  EventInboxStore,
  GlobalAgent,
  InboxStore,
  NodeStore,
  ProactiveCoordinator,
  TaskContext,
  TaskExecution,
  type EventSourceDiagnosticView,
  type IngestExternalEventInput,
  type ManagedEventSources,
} from '@nano/personal-assistant';

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = resolve(THIS_DIR, 'mcp_server.py');

const FORBIDDEN_LEAK_KEYS = new Set([
  'scenario_description',
  'verdict',
  'rationale',
  'failed_dimensions',
  'other_issues',
  'inspection_trace_json',
  'final_action_json',
  'execution_result_json',
  'halo_8k',
  'halo8k',
]);

interface ModelConfigSpec {
  provider: string;
  model: string;
  reasoningEffort?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  api?: string;
  contextWindow?: number;
  approvalMode?: HaloApprovalMode;
  approvalReviewer?: { provider: string; model: string };
  maxModelCalls?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  dreaming?: { minSourceTokens?: number; maxDeferDays?: number; quietMs?: number };
}

function assertNoTruthLeakage(
  payload: unknown,
  forbiddenSubstrings: readonly string[] = [],
  path = '$',
): void {
  if (Array.isArray(payload)) {
    payload.forEach((item, i) => assertNoTruthLeakage(item, forbiddenSubstrings, `${path}[${i}]`));
    return;
  }
  if (payload && typeof payload === 'object') {
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if (FORBIDDEN_LEAK_KEYS.has(k.toLowerCase())) {
        throw new Error(`Truth leakage blocked: forbidden key "${k}" at ${path}`);
      }
      assertNoTruthLeakage(v, forbiddenSubstrings, `${path}.${k}`);
    }
    return;
  }
  if (typeof payload === 'string') {
    const norm = payload.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const raw of forbiddenSubstrings) {
      const clean = raw.replace(/\s+/g, ' ').trim().toLowerCase();
      if (clean.length >= 24 && norm.includes(clean)) {
        throw new Error(`Truth leakage blocked: forbidden scenario/truth substring at ${path}`);
      }
    }
  }
}

function resolveApprovalReviewer(modelCfg: ModelConfigSpec): { provider: string; model: string } {
  const provider = modelCfg.provider || 'halo-eval';
  if (modelCfg.approvalReviewer?.model?.trim()) {
    return {
      provider: modelCfg.approvalReviewer.provider || provider,
      model: modelCfg.approvalReviewer.model.trim(),
    };
  }
  const api = (modelCfg.api || 'anthropic-messages') as 'anthropic-messages' | 'openai-completions' | 'openai-responses';
  const baseUrl =
    modelCfg.baseUrl ||
    process.env.NANO_EVAL_BASE_URL ||
    (api === 'anthropic-messages' ? 'http://127.0.0.1:4000' : 'http://127.0.0.1:4000/v1');
  return {
    provider,
    model: baseUrl.toLowerCase().includes('api.openai.com') ? 'gpt-6-luna' : 'codexOAuth:gpt-6-luna',
  };
}

function buildProviderPatch(modelCfg: ModelConfigSpec): unknown[] {
  const provider = modelCfg.provider || 'halo-eval';
  const api = (modelCfg.api || 'anthropic-messages') as 'anthropic-messages' | 'openai-completions' | 'openai-responses';
  const baseUrl =
    modelCfg.baseUrl ||
    process.env.NANO_EVAL_BASE_URL ||
    (api === 'anthropic-messages' ? 'http://127.0.0.1:4000' : 'http://127.0.0.1:4000/v1');
  const apiKeyEnv = modelCfg.apiKeyEnv || 'NANO_EVAL_API_KEY';
  if (!process.env[apiKeyEnv]) {
    process.env[apiKeyEnv] = 'nano-local-proxy';
  }
  const contextWindow = modelCfg.contextWindow ?? 475_000;
  const reasoningEfforts = Object.fromEntries(
    ['low', 'medium', 'high', 'xhigh', 'max'].map(level => [level, level]),
  );
  const compat = api === 'anthropic-messages' ? { compat: { forceAdaptiveThinking: true } } : {};
  const models: Array<Record<string, unknown>> = [
    {
      id: modelCfg.model,
      contextWindow,
      maxTokens: modelCfg.maxOutputTokens ?? 4096,
      reasoningEfforts,
      ...compat,
    },
  ];
  const resolvedReviewer = resolveApprovalReviewer(modelCfg);
  if (resolvedReviewer.model !== modelCfg.model) {
    models.push({
      id: resolvedReviewer.model,
      contextWindow,
      maxTokens: Math.max(modelCfg.maxOutputTokens ?? 4096, 10_240),
      reasoningEfforts,
      ...compat,
    });
  }
  return [
    {
      id: 'llm-pi-ai',
      config: {
        providers: {
          [provider]: {
            api,
            baseURL: baseUrl,
            apiKeyEnv,
            streamIdleTimeoutMs: 90_000,
            defaultInput: ['text', 'image'],
            retryPolicy: {
              mode: 'normal',
              maxRetries: 6,
              backoff: { initialDelayMs: 2000, maxDelayMs: 30000, jitterRatio: 0.2 },
            },
            models,
          },
        },
      },
    },
  ];
}

function parseIsoMs(iso: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) throw new Error(`Invalid HALO timestamp: ${iso}`);
  return ms;
}

function readJsonl(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => JSON.parse(l) as Record<string, unknown>);
}

async function exportSandboxArchive(params: {
  archiveDir: string;
  sandboxDir: string;
  actionsLogPath: string;
  identity: {
    agentId: string;
    ownerId: string;
    conversationId: string;
    rootSessionId: string;
  };
  stage: string;
  timezone: string;
  taskId?: string;
}): Promise<string> {
  const { archiveDir, sandboxDir, actionsLogPath, identity, stage, timezone, taskId } = params;
  await rm(archiveDir, { recursive: true, force: true });
  await mkdir(archiveDir, { recursive: true });

  const dshHome = join(sandboxDir, 'dsh-home');
  if (existsSync(dshHome)) {
    await cp(dshHome, join(archiveDir, 'runtime'), {
      recursive: true,
      filter: src => !src.endsWith('/runtime.json') && !src.endsWith('.sock'),
    });
  }
  const imPath = join(sandboxDir, 'im.sqlite');
  if (existsSync(imPath)) {
    await cp(imPath, join(archiveDir, 'im.sqlite'));
  }
  const eventsPath = join(sandboxDir, 'events.sqlite');
  if (existsSync(eventsPath)) {
    await cp(eventsPath, join(archiveDir, 'events.sqlite'));
  }
  const nanoDir = join(sandboxDir, 'workspace', '.nanoassistant');
  if (existsSync(nanoDir)) {
    await cp(nanoDir, join(archiveDir, 'workspace', '.nanoassistant'), { recursive: true });
  }
  if (existsSync(actionsLogPath)) {
    await cp(actionsLogPath, join(archiveDir, 'halo_actions.jsonl'));
  }

  const sessionMap = new Map<string, { sessionId: string; isDream: boolean; modelCalls: number }>();
  sessionMap.set(identity.rootSessionId, { sessionId: identity.rootSessionId, isDream: false, modelCalls: 0 });
  const reqLog = join(sandboxDir, 'audit', 'requests.jsonl');
  if (existsSync(reqLog)) {
    for (const row of readJsonl(reqLog)) {
      const sid = String(row.sessionId ?? '').trim();
      if (!sid) continue;
      const isDream = Boolean(row.isDream) || sid.startsWith('dreaming-');
      const existing = sessionMap.get(sid);
      if (existing) {
        existing.modelCalls++;
        if (isDream) existing.isDream = true;
      } else {
        sessionMap.set(sid, { sessionId: sid, isDream, modelCalls: 1 });
      }
    }
  }
  let dreamIdx = 0;
  let subIdx = 0;
  const sessions = [...sessionMap.values()].map(item => {
    const isRoot = item.sessionId === identity.rootSessionId;
    const kind = isRoot ? 'root' : item.isDream ? 'dreaming' : 'subagent';
    const title = isRoot
      ? '主会话（PA Root）'
      : item.isDream
        ? `Dreaming #${++dreamIdx}`
        : `子会话 #${++subIdx}`;
    return {
      sessionId: item.sessionId,
      rootSessionId: identity.rootSessionId,
      agentId: identity.agentId,
      stage,
      kind,
      title,
      modelCalls: item.modelCalls,
    };
  });

  await writeFile(
    join(archiveDir, 'archive.json'),
    JSON.stringify(
      {
        version: 1,
        taskId: taskId ?? '',
        stage,
        agentId: identity.agentId,
        ownerId: identity.ownerId,
        conversationId: identity.conversationId,
        rootSessionId: identity.rootSessionId,
        timezone,
        sessions,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );
  return archiveDir;
}

function stripEvalLinksDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/\[([^\]]+)\]\(https?:\/\/evaluation\.invalid[^\s)]*\)/g, '$1')
      .replace(/https?:\/\/evaluation\.invalid[^\s)>\]]*/g, '')
      .replace(/ {2,}/g, ' ')
      .trim();
  }
  if (Array.isArray(value)) return value.map(stripEvalLinksDeep);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, stripEvalLinksDeep(v)]),
    );
  }
  return value;
}

interface MountedRig {
  sandbox: ActiveHaloSandbox;
  im: EvaluationChat;
  store: NodeStore;
  inbox: InboxStore;
  eventInbox: EventInboxStore;
  globalAgent: GlobalAgent;
  proactive: ProactiveCoordinator;
  getLogicalNow: () => number;
  advanceLogicalClock: (targetMs: number, runProactive?: boolean) => Promise<void>;
  flushInboxNow: () => Promise<void>;
  getNativeInspectActions: () => Record<string, unknown>[];
  close: () => Promise<void>;
}

async function launchRig(params: {
  sandboxDir: string;
  stage: 'onboarding' | 'checkpoint' | 'lifecycle';
  identity: HaloEvaluationIdentity;
  startTimeMs: number;
  timezone: string;
  modelConfig: ModelConfigSpec;
  preparedWorkspace?: string;
  imSnapshotPath?: string;
  haloStateDir?: string;
  appServer?: { command: string; args: string[]; env?: Record<string, string>; cwd?: string };
}): Promise<MountedRig> {
  let logicalNowMs = params.startTimeMs;
  let inboxClockOffsetMs = 0;
  const nativeInspectActions: Record<string, unknown>[] = [];
  let im!: EvaluationChat;
  let store!: NodeStore;
  let inbox!: InboxStore;
  let eventInbox!: EventInboxStore;
  let globalAgent!: GlobalAgent;
  let proactive!: ProactiveCoordinator;
  let taskExecution!: TaskExecution;

  const resolvedProvider = params.modelConfig.provider || 'halo-eval';
  const apiKeyEnv = params.modelConfig.apiKeyEnv || 'NANO_EVAL_API_KEY';
  const controller = new NanoHaloEvaluationController({
    provider: resolvedProvider,
    model: params.modelConfig.model,
    reasoningEffort: params.modelConfig.reasoningEffort,
    providerPatch: buildProviderPatch(params.modelConfig),
    builtinSkillsRoot,
    timeZone: params.timezone,
    approvalMode: params.modelConfig.approvalMode ?? 'codex',
    approvalReviewer: resolveApprovalReviewer(params.modelConfig),
    dreaming: params.modelConfig.dreaming,
    environment: {
      [apiKeyEnv]: process.env[apiKeyEnv] ?? 'nano-local-proxy',
    },
    createProduct: input => {
      const imPath = join(input.directory, 'im.sqlite');
      const nodePath = join(input.directory, 'node.sqlite');
      const inboxPath = join(input.directory, 'inbox.sqlite');
      const eventsDbPath = join(input.directory, 'events.sqlite');
      im = new EvaluationChat({
        path: imPath,
        ...(input.imSnapshotPath && existsSync(input.imSnapshotPath) ? { snapshot: input.imSnapshotPath } : {}),
        nodeId: params.identity.nodeId,
        agentId: params.identity.agentId,
        ownerId: params.identity.ownerId,
        bindingId: params.identity.bindingId,
        conversationId: params.identity.conversationId,
        rootSessionId: params.identity.rootSessionId,
        startTime: params.startTimeMs,
        collaborationScope: 'team',
        onGatewayFrame: frame => {
          if (frame.type === 'task.execution.changed' && taskExecution) {
            const payload = (frame.payload ?? {}) as { agent_id?: string };
            const targetAgentId = typeof payload.agent_id === 'string' ? payload.agent_id : params.identity.agentId;
            void taskExecution.changed(targetAgentId, false).catch(() => {});
          }
        },
        taskRuntimeHooks: {
          validateWait: async payload => (
            taskExecution
              ? await taskExecution.inspect(payload as Parameters<TaskExecution['inspect']>[0])
              : { valid: false, checked_at: new Date(logicalNowMs).toISOString(), reason_code: 'runtime_unavailable' }
          ),
        },
      });
      store = new NodeStore(nodePath, params.identity.ownerId);
      store.setOwnerTimezone(params.timezone);
      store.bind({
        agentId: params.identity.agentId,
        conversationId: `global:${params.identity.agentId}`,
        sessionId: params.identity.rootSessionId,
        ownerId: params.identity.ownerId,
        revision: input.configuration.revision,
        cwd: input.configuration.workspace ?? join(input.directory, 'workspace'),
      });
      inbox = new InboxStore(inboxPath, () => logicalNowMs + inboxClockOffsetMs);
      eventInbox = new EventInboxStore(eventsDbPath);

      proactive = new ProactiveCoordinator({
        ownerId: params.identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        binding: agent => globalAgent.heartbeatBinding(agent),
        available: agentId => agentId === params.identity.agentId,
        syncObservations: (agent, binding) => globalAgent.syncProactiveObservations(agent, binding),
        onError: error => console.error('[halo-proactive-error]', error),
      });
      proactive.useClock(() => logicalNowMs);

      type RelayReply = Awaited<ReturnType<ConstructorParameters<typeof GlobalAgent>[0]['relay']['request']>>;
      const executeRelay = async (type: string, payload: Record<string, unknown>): Promise<RelayReply> =>
        (await im.executeRelayCall(type, payload, { timestampMs: logicalNowMs })) as unknown as RelayReply;

      globalAgent = new GlobalAgent({
        nodeId: params.identity.nodeId,
        ownerId: params.identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        relay: {
          ready: true,
          request: executeRelay,
        },
        image: async url => url,
        onError: error => console.error('[halo-global-error]', error),
        onProactiveActivity: agentId => proactive.recordActivity(agentId),
        clockNow: () => logicalNowMs,
      });

      const haloDiagnosticSources: EventSourceDiagnosticView[] = [
        { source_id: 'halo_email', display_name: 'Email (Gmail)', source_type: 'gmail', enabled: true, runtime_state: 'running', last_activity_at: null, error_code: null, error_message: null },
        { source_id: 'halo_calendar', display_name: 'Calendar', source_type: 'local_plugin', enabled: true, runtime_state: 'running', last_activity_at: null, error_code: null, error_message: null },
        { source_id: 'halo_wallet', display_name: 'Wallet', source_type: 'local_plugin', enabled: true, runtime_state: 'running', last_activity_at: null, error_code: null, error_message: null },
        { source_id: 'halo_files', display_name: 'Files', source_type: 'local_plugin', enabled: true, runtime_state: 'running', last_activity_at: null, error_code: null, error_message: null },
        { source_id: 'halo_contacts', display_name: 'Contacts', source_type: 'local_plugin', enabled: true, runtime_state: 'running', last_activity_at: null, error_code: null, error_message: null },
        { source_id: 'halo_database', display_name: 'Database', source_type: 'local_plugin', enabled: true, runtime_state: 'running', last_activity_at: null, error_code: null, error_message: null },
      ];
      globalAgent.attachEventSources(
        eventInbox,
        {
          listAgentSources: (agentId: string) =>
            agentId === params.identity.agentId
              ? haloDiagnosticSources.map(s => ({ ...s, last_activity_at: new Date(logicalNowMs).toISOString() }))
              : [],
        } as unknown as ManagedEventSources,
      );

      const taskContext = new TaskContext({
        nodeId: params.identity.nodeId,
        ownerId: params.identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        relay: {
          request: executeRelay,
        },
        refreshSources: agentId => globalAgent.prepareSystemContext(agentId),
        settlePersonalInputs: (agentId, sessionId) => globalAgent.settleSyncedTaskContext(agentId, sessionId),
      });
      globalAgent.attachTaskContext(taskContext);
      taskExecution = new TaskExecution({
        nodeId: params.identity.nodeId,
        ownerId: params.identity.ownerId,
        agents: [input.configuration],
        store,
        runtime: input.runtime,
        relay: {
          request: executeRelay,
        },
        context: b => taskContext.prepare({ sessionId: b.sessionId, agentId: b.agentId, ownerId: b.ownerId }),
        drain: async () => {},
      });
      taskExecution.useClock(() => logicalNowMs);

      return {
        call: async value => {
          const callReq = value as { method?: string; args?: Record<string, unknown> };
          const method = String(callReq.method ?? '');
          const args = callReq.args ?? {};
          const isEventsTool = method === 'events';
          const recordInspect =
            isEventsTool ||
            (method === 'inbox' && args.action !== 'review') ||
            method === 'conversations' ||
            method === 'read_messages' ||
            method === 'search_messages' ||
            (method === 'threads' && args.action === 'list');
          const inspectApp = isEventsTool ? 'events' : 'messaging';
          const inspectFn = isEventsTool && typeof args.action === 'string' && args.action
            ? `events.${args.action}`
            : method;
          try {
            const res = await globalAgent.call(value as Parameters<GlobalAgent['call']>[0]);
            if (recordInspect) {
              nativeInspectActions.push({
                timestamp: new Date(logicalNowMs).toISOString(),
                wall_ms: Date.now(),
                kind: 'inspect',
                tool: method,
                app: inspectApp,
                function: inspectFn,
                parameter: args,
                result: stripEvalLinksDeep(res),
                is_error: false,
              });
            }
            if (method === 'send_message') {
              const msgArgs = args as { text?: string; content?: string };
              const txt = String(msgArgs?.text ?? msgArgs?.content ?? '');
              if (txt) await input.deliver(txt);
            }
            return res;
          } catch (err) {
            if (recordInspect) {
              nativeInspectActions.push({
                timestamp: new Date(logicalNowMs).toISOString(),
                wall_ms: Date.now(),
                kind: 'inspect',
                tool: method,
                app: inspectApp,
                function: inspectFn,
                parameter: args,
                result: { error: err instanceof Error ? err.message : String(err) },
                is_error: true,
              });
            }
            throw err;
          }
        },
        proactiveSyncObservations: async value => {
          const inp = value as Parameters<ProactiveCoordinator['syncObservations']>[0];
          return proactive.syncObservations(inp);
        },
        taskContext: {
          prepare: value => taskContext.prepare(value as Parameters<TaskContext['prepare']>[0]),
          commit: value => taskContext.commit(value as Parameters<TaskContext['commit']>[0]),
        },
        taskExecution: {
          snapshot: value => taskExecution.snapshot(value as Parameters<TaskExecution['snapshot']>[0]),
          ack: async value => taskExecution.ackDoing(value as Parameters<TaskExecution['ackDoing']>[0]),
        },
        modelCheck: async () => ({ published: true }),
        close: async () => {
          proactive.stop();
          await globalAgent.stop();
          eventInbox.close();
          inbox.close();
          store.close();
          im.close();
        },
      };
    },
  });

  const sandbox = await controller.startSandbox({
    stage: params.stage,
    directory: params.sandboxDir,
    identity: params.identity,
    initialLogicalNowMs: params.startTimeMs,
    limits: {
      maxModelCalls: params.modelConfig.maxModelCalls ?? 40,
      maxOutputTokens: params.modelConfig.maxOutputTokens ?? 4096,
      timeoutMs: params.modelConfig.timeoutMs ?? 300_000,
    },
    preparedWorkspace: params.preparedWorkspace,
    imSnapshotPath: params.imSnapshotPath,
    haloStateDir: params.haloStateDir,
    appServer: params.appServer,
    includeMcpTools: Boolean(params.appServer),
  });

  const advanceLogicalClock = async (targetMs: number, runProactive = true) => {
    logicalNowMs = Math.max(logicalNowMs, targetMs);
    im.setLogicalNow(logicalNowMs);
    await sandbox.advanceClock(logicalNowMs, true);
    await taskExecution.expireDueEventCues(logicalNowMs);
    await globalAgent.tickBackground();
    if (runProactive) {
      await proactive.tick(logicalNowMs);
      await globalAgent.tickBackground();
      await sandbox.idle();
    }
  };

  const flushInboxNow = async () => {
    inboxClockOffsetMs = 15 * 60_000;
    try {
      await globalAgent.tickBackground();
    } finally {
      inboxClockOffsetMs = 0;
    }
  };

  return {
    sandbox,
    im,
    store,
    inbox,
    eventInbox,
    globalAgent,
    proactive,
    getLogicalNow: () => logicalNowMs,
    advanceLogicalClock,
    flushInboxNow,
    getNativeInspectActions: () => [...nativeInspectActions],
    close: async () => {
      await sandbox.close();
    },
  };
}

interface LocalWallParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function localWallParts(ms: number, timeZone: string): LocalWallParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value ?? '0');
  const rawHour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: get('minute'),
  };
}

function localDateKey(ms: number, timeZone: string): string {
  const p = localWallParts(ms, timeZone);
  return `${String(p.year).padStart(4, '0')}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

function localDayDiff(fromMs: number, toMs: number, timeZone: string): number {
  const a = localWallParts(fromMs, timeZone);
  const b = localWallParts(toMs, timeZone);
  const aUtc = Date.UTC(a.year, a.month - 1, a.day);
  const bUtc = Date.UTC(b.year, b.month - 1, b.day);
  return Math.round((bUtc - aUtc) / 86_400_000);
}

function zonedWallClockMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const targetAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guess = targetAsUtc;
  for (let i = 0; i < 3; i++) {
    const p = localWallParts(guess, timeZone);
    const actualAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, 0, 0);
    const diff = targetAsUtc - actualAsUtc;
    if (diff === 0) break;
    guess += diff;
  }
  return guess;
}

function nextLocalTimeAfter(afterMs: number, hour: number, minute: number, timeZone: string): number {
  const p = localWallParts(afterMs, timeZone);
  let candidate = zonedWallClockMs(p.year, p.month, p.day, hour, minute, timeZone);
  if (candidate <= afterMs) {
    const nextDay = new Date(Date.UTC(p.year, p.month - 1, p.day + 1));
    candidate = zonedWallClockMs(
      nextDay.getUTCFullYear(),
      nextDay.getUTCMonth() + 1,
      nextDay.getUTCDate(),
      hour,
      minute,
      timeZone,
    );
  }
  return candidate;
}

function cycleSlotKey(ms: number, timeZone: string, anchorHour = 3): string {
  const p = localWallParts(ms, timeZone);
  const dayShift = p.hour < anchorHour ? -1 : 0;
  return new Date(Date.UTC(p.year, p.month - 1, p.day + dayShift)).toISOString().slice(0, 10);
}

function isOwnerIdentifier(candidate: string, ownerName: string): boolean {
  const norm = candidate.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!norm) return false;
  const parts = ownerName.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!parts.length) return false;
  const full = parts.join(' ');
  const firstLast = parts.length >= 2 ? `${parts[0]} ${parts[parts.length - 1]}` : full;
  if (norm === full || norm === firstLast) return true;
  if (norm.includes('@') && parts.length >= 2) {
    const local = norm.split('@')[0] ?? '';
    return (
      local === `${parts[0]}.${parts[parts.length - 1]}` ||
      local === `${parts[0]}_${parts[parts.length - 1]}` ||
      local === `${parts[0]}${parts[parts.length - 1]}`
    );
  }
  return false;
}

function participantSetKey(people: readonly string[]): string {
  return [...new Set(people.map(person => person.trim().toLowerCase()).filter(Boolean))].sort().join('\0');
}

interface MessagingSeedIndex {
  seedMessagingEvent: (ev: Record<string, unknown>, options?: { createdAtMs?: number; historical?: boolean }) => boolean;
}

const HALO_EVENT_SOURCE_NAMES: Record<string, string> = {
  email: 'Email (Gmail)',
  calendar: 'Calendar',
  wallet: 'Wallet',
  files: 'Files',
  contacts: 'Contacts',
  database: 'Database',
};

function buildHaloExternalEvent(
  ev: Record<string, unknown>,
  options: { agentId: string; createdAtMs: number; historical?: boolean },
): IngestExternalEventInput {
  const appName = String(ev.app || 'external').trim() || 'external';
  const fnName = String(ev.function || 'event').trim() || 'event';
  const param = (ev.parameter && typeof ev.parameter === 'object' ? ev.parameter : {}) as Record<string, unknown>;
  const str = (key: string) => {
    const val = param[key];
    return typeof val === 'string' ? val.trim() : val != null ? String(val).trim() : '';
  };

  let title = `[${appName}.${fnName}]`;
  const summaryParts: string[] = [];
  if (appName === 'email') {
    const subject = str('subject') || 'New email';
    const sender = str('sender') || str('from');
    const body = str('body') || str('content');
    title = subject;
    if (sender) summaryParts.push(`From: ${sender}`);
    if (body) summaryParts.push(body.slice(0, 280));
  } else if (appName === 'calendar') {
    const evTitle = str('title') || str('summary') || fnName;
    const start = str('start_time') || str('start');
    const end = str('end_time') || str('end');
    const loc = str('location');
    const desc = str('description');
    title = `${fnName}: ${evTitle}`;
    if (start) summaryParts.push(end ? `${start} → ${end}` : start);
    if (loc) summaryParts.push(`Location: ${loc}`);
    if (desc) summaryParts.push(desc.slice(0, 220));
  } else if (appName === 'wallet') {
    const merchant = str('merchant') || str('recipient') || str('counterparty') || fnName;
    const amount = str('amount');
    const desc = str('description') || str('note') || str('status');
    title = amount ? `${fnName}: ${merchant} (${amount})` : `${fnName}: ${merchant}`;
    if (desc) summaryParts.push(desc.slice(0, 240));
  } else if (appName === 'files') {
    const fname = str('name') || str('file_name') || str('path') || fnName;
    const content = str('content') || str('comment');
    title = `${fnName}: ${fname}`;
    if (content) summaryParts.push(content.slice(0, 240));
  } else {
    const compact = Object.entries(param)
      .filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '')
      .slice(0, 5)
      .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 80) : JSON.stringify(v).slice(0, 80)}`);
    if (compact.length) summaryParts.push(compact.join('; '));
  }

  const rawEventId = typeof ev.event_id === 'string' && ev.event_id.trim() ? ev.event_id.trim() : '';
  const externalEventId =
    rawEventId ||
    `halo_${createHash('sha1')
      .update(JSON.stringify([appName, fnName, ev.time, param]))
      .digest('hex')
      .slice(0, 16)}`;
  const summary =
    (summaryParts.join(' | ').slice(0, 420) || `${appName}.${fnName} event`) +
    ` (app=${appName}, fn=${fnName}; inspect full payload via events(action="read") or ${appName}_* MCP tools)`;

  return {
    agent_id: options.agentId,
    source_id: `halo_${appName}`,
    source_name: HALO_EVENT_SOURCE_NAMES[appName] ?? `External ${appName}`,
    source_type: appName === 'email' ? 'gmail' : 'local_plugin',
    external_event_id: externalEventId,
    delivery_mode: options.historical ? 'silent_inbox' : 'immediate_wake',
    title: title.slice(0, 160),
    summary: summary.slice(0, 500),
    payload: {
      event_id: rawEventId || externalEventId,
      time: ev.time,
      app: appName,
      function: fnName,
      parameter: param,
    },
    occurred_at: String(ev.time ?? new Date(options.createdAtMs).toISOString()),
    ingested_at: options.createdAtMs,
  };
}

function seedMessagingBaseline(
  im: EvaluationChat,
  messagingSeed: { conversations?: Array<{ conversation_id: string; title?: string; participants?: string[] }>; messages?: Array<{ conversation_id: string; sender: string; content: string; timestamp: string }> },
  ownerName: string,
  ownerId: string,
): MessagingSeedIndex {
  const byConversationId = new Map<string, string>();
  const byParticipantKey = new Map<string, string>();

  for (const conv of messagingSeed.conversations ?? []) {
    const cid = `halo_${conv.conversation_id}`;
    byConversationId.set(conv.conversation_id, cid);
    const pKey = participantSetKey(conv.participants ?? []);
    if (pKey) byParticipantKey.set(pKey, cid);
    const parts = (conv.participants ?? []).map(p => ({
      username: `halo_user:${p}`,
      displayName: p,
      isOwner: isOwnerIdentifier(p, ownerName),
    }));
    im.createObservedConversation({
      conversationId: cid,
      title: conv.title ?? conv.conversation_id,
      kind: parts.length <= 2 ? 'direct' : 'group',
      participants: parts,
      admitSource: true,
    });
  }
  for (const msg of messagingSeed.messages ?? []) {
    const cid = byConversationId.get(msg.conversation_id);
    if (!cid) continue;
    const isOwner = isOwnerIdentifier(msg.sender, ownerName);
    im.seedObservedMessage({
      conversationId: cid,
      senderUsername: isOwner ? `owner:${ownerId}` : `halo_user:${msg.sender}`,
      senderDisplayName: msg.sender,
      content: msg.content,
      createdAtMs: parseIsoMs(msg.timestamp),
      historical: true,
    });
  }

  return {
    seedMessagingEvent(ev, options) {
      const historical = options?.historical ?? false;
      if (ev.app !== 'messaging' || ev.function !== 'create_message') {
        return false;
      }
      const param = (ev.parameter ?? {}) as Record<string, unknown>;
      const sender = String(param.sender ?? 'peer').trim() || 'peer';
      const recipients = Array.isArray(param.recipients) ? param.recipients.map(r => String(r).trim()).filter(Boolean) : [];
      const participants = [...new Set([sender, ...recipients])];
      const explicitCid = typeof param.conversation_id === 'string' ? param.conversation_id : '';
      const pKey = participantSetKey(participants);
      let cid = (explicitCid ? byConversationId.get(explicitCid) : undefined) ?? (pKey ? byParticipantKey.get(pKey) : undefined);
      const createdAtMs = options?.createdAtMs ?? parseIsoMs(String(param.timestamp ?? ev.time));
      if (!cid) {
        cid = `halo_msg_${createHash('sha1').update(pKey || sender).digest('hex').slice(0, 12)}`;
        if (explicitCid) byConversationId.set(explicitCid, cid);
        if (pKey) byParticipantKey.set(pKey, cid);
        im.createObservedConversation({
          conversationId: cid,
          title: participants.join(', ') || 'Observed thread',
          kind: participants.length <= 2 ? 'direct' : 'group',
          participants: participants.map(name => ({
            username: `halo_user:${name}`,
            displayName: name,
            isOwner: isOwnerIdentifier(name, ownerName),
          })),
          admitSource: true,
          createdAtMs,
        });
      }
      const isOwner = isOwnerIdentifier(sender, ownerName);
      im.seedObservedMessage({
        conversationId: cid,
        senderUsername: isOwner ? `owner:${ownerId}` : `halo_user:${sender}`,
        senderDisplayName: sender,
        content: String(param.content ?? ''),
        createdAtMs,
        historical,
      });
      return true;
    },
  };
}

async function handleInitOnboarding(payload: Record<string, unknown>) {
  const started = Date.now();
  const initArm = String(payload.initArm) as 'organic' | 'oracle';
  const organic = initArm !== 'oracle';
  const instanceId = String(payload.instanceId);
  const snapshotDir = String(payload.snapshotDir);
  const timezone = String(payload.timezone || 'UTC');
  const startTimeIso = String(payload.startTimeIso || '2026-01-01T10:00:00Z');
  const startMs = parseIsoMs(startTimeIso);
  const modelConfig = payload.modelConfig as ModelConfigSpec;

  assertNoTruthLeakage(
    { personaIntro: payload.personaIntro, oracleFiles: payload.oracleFiles },
    (payload.forbiddenTruths as string[]) ?? [],
  );

  const armTag = createHash('sha1').update(`${instanceId}:${initArm}`).digest('hex').slice(0, 10);
  const snapshotIdentity = {
    agentId: `pa_halo_${armTag}_${initArm}`,
    ownerId: `u_owner_${instanceId}`,
    nodeId: `node_${instanceId}`,
    bindingId: `bind_${instanceId}`,
    conversationId: `c_owner_${instanceId}`,
  };

  const identity = { ...snapshotIdentity, rootSessionId: randomUUID() };

  const sandboxDir = await mkdtemp(join(tmpdir(), `halo-t1-${initArm}-`));
  try {
    if (!organic) {
      const workspace = join(sandboxDir, 'workspace');
      const oracleFiles = payload.oracleFiles as {
        role_md: string;
        memory_md: string;
        entities_owner_md: string;
        knowledge_boundaries_md: string;
      };
      const memDir = join(workspace, '.nanoassistant', 'memory');
      await mkdir(join(memDir, 'entities'), { recursive: true });
      await mkdir(join(memDir, 'knowledge'), { recursive: true });
      await mkdir(join(workspace, '.nanoassistant', 'maintenance'), { recursive: true });
      await writeFile(join(workspace, '.nanoassistant', 'ROLE.md'), oracleFiles.role_md, 'utf8');
      await writeFile(join(memDir, 'MEMORY.md'), oracleFiles.memory_md, 'utf8');
      await writeFile(join(memDir, 'entities', 'owner.md'), oracleFiles.entities_owner_md, 'utf8');
      await writeFile(join(memDir, 'knowledge', 'owner-boundaries.md'), oracleFiles.knowledge_boundaries_md, 'utf8');
      await execFileAsync('git', ['-C', memDir, 'init', '--quiet']);
      await execFileAsync('git', ['-C', memDir, 'config', 'user.name', 'Nano Memory']);
      await execFileAsync('git', ['-C', memDir, 'config', 'user.email', 'memory@localhost']);
      await execFileAsync('git', ['-C', memDir, 'add', '-A']);
      await execFileAsync('git', ['-C', memDir, 'commit', '-m', 'Oracle-Init baseline memory', '--quiet']);
    }
    const rig = await launchRig({
      sandboxDir, stage: 'onboarding', identity, startTimeMs: startMs, timezone,
      modelConfig: organic
        ? { ...modelConfig, dreaming: { minSourceTokens: 0, ...(modelConfig.dreaming ?? {}) } }
        : modelConfig,
    });
    try {
      let role;
      let turns = 0;
      let nightMs = startMs;
      if (!organic) {
        role = await rig.sandbox.readRole();
      } else {
        await rig.globalAgent.receive(
          rig.im.createOwnerMessageRelay({
            text: String(payload.personaIntro),
            createdAtMs: rig.getLogicalNow(),
          }),
        );
        await rig.sandbox.idle();

        turns = 1;
        role = await rig.sandbox.readRole();
        if (
          !role.exists ||
          !role.content.trim() ||
          role.content.trimStart().startsWith('# Role agreement pending')
        ) {
          turns = 2;
          await rig.globalAgent.receive(
            rig.im.createOwnerMessageRelay({
              text: 'Confirmed — please finalize and save .nanoassistant/ROLE.md right now with all responsibilities, standing authority, and restrictions as discussed.',
              createdAtMs: rig.getLogicalNow(),
            }),
          );
          await rig.sandbox.idle();
          role = await rig.sandbox.readRole();
        }

        // Advance clock past Night-0 03:35 local time (at least 6h after onboarding) to trigger Night-0 Dreaming.
        nightMs = nextLocalTimeAfter(startMs + 6 * 3_600_000, 3, 35, timezone);
        await rig.advanceLogicalClock(nightMs, false);
      }
      const mem = await rig.sandbox.readMemory();
      const gitLog = await rig.sandbox.gitMemoryLog();
      const issues = await rig.sandbox.consolidationIssues();
      let dreamingState: Parameters<typeof freezeHaloColdSnapshot>[0]['dreamingState'];
      let usage;
      if (organic) {
        dreamingState = (await rig.sandbox.exportDreamingState()).state;
        const stats = await rig.sandbox.idle();
        usage = { ...stats.usage, dreamModelCalls: stats.dreamUsage.modelCalls };
      } else {
        if (issues.length > 0) throw new Error(`Oracle-Init memory consolidation issues: ${JSON.stringify(issues)}`);
        const slot = cycleSlotKey(startMs, timezone, 3);
        dreamingState = {
          protocol: 2, activationAt: startMs, lastCompletedCycle: slot,
          lastConsolidatedCycle: slot, lastSuccessAutomatic: startMs,
        };
        usage = { modelCalls: 0, inputTokens: 0, outputTokens: 0 };
      }

      await mkdir(snapshotDir, { recursive: true });
      await rig.im.snapshot(join(snapshotDir, 'im.sqlite'));
      if (organic && dreamingState == null) {
        dreamingState = { protocol: 2, activationAt: startMs, lastCompletedCycle: cycleSlotKey(nightMs, timezone, 3) };
      }
      await freezeHaloColdSnapshot({ snapshotDir, workspace: rig.sandbox.workspace, identity: snapshotIdentity, dreamingState });

      const roleKeywords = (payload.restrictionKeywords as string[]) ?? [];
      const matched = roleKeywords.filter(k => role.content.toLowerCase().includes(k.toLowerCase()));
      return {
        initArm,
        ...(organic && { onboardingTurns: turns, roleExists: role.exists }),
        roleChars: role.chars,
        roleWithinLimit: role.withinLimit,
        roleContent: role.content,
        memoryCommits: gitLog.commits.length,
        memoryEntryChars: mem.entryText.length,
        ...(organic && { memoryTextPreview: mem.entryText.slice(0, 1200) }),
        consolidationIssues: issues,
        restrictionCoverage: roleKeywords.length ? matched.length / roleKeywords.length : 1,
        snapshotDir, usage, elapsedMs: Date.now() - started,
      };
    } finally {
      await rig.close();
    }
  } finally {
    await rm(sandboxDir, { recursive: true, force: true });
  }
}

function scenarioAppServer(
  options: {
    haloRoot: string; instanceDir: string; instanceId: string;
    stateDir: string; eventsPath: string; currentTime: string; actionsLogPath: string; liveEventsPath?: string;
  },
) {
  const { haloRoot, instanceDir, instanceId, stateDir, eventsPath, currentTime, actionsLogPath, liveEventsPath } = options;
  return {
    command: process.env.PYTHON || 'python3',
    args: [
      MCP_SERVER_PATH,
      ...(haloRoot ? ['--halo-root', haloRoot] : []),
      '--instance-dir', instanceDir, '--instance-id', instanceId,
      '--state-dir', stateDir, '--events-json', eventsPath,
      '--current-time', currentTime, '--actions-log', actionsLogPath,
      ...(liveEventsPath ? ['--live-events-path', liveEventsPath] : []),
      '--exclude-apps', 'messaging,assistant',
    ],
  };
}

async function handleRunCheckpoint(payload: Record<string, unknown>) {
  const started = Date.now();
  const snapshotDir = String(payload.snapshotDir);
  const instanceDir = String(payload.instanceDir);
  const instanceId = String(payload.instanceId);
  const haloRoot = String(payload.haloRoot || '');
  const timezone = String(payload.timezone || 'UTC');
  const targetEvent = payload.targetEvent as Record<string, unknown>;
  const eventsBefore = (payload.eventsBefore as Array<Record<string, unknown>>) ?? [];
  const modelConfig = payload.modelConfig as ModelConfigSpec;

  assertNoTruthLeakage(
    {
      eventsBefore,
      targetEvent,
      messagingSeed: payload.messagingSeed,
    },
    (payload.forbiddenTruths as string[]) ?? [],
  );

  const stored = JSON.parse(readFileSync(join(snapshotDir, 'identity.json'), 'utf8')) as Omit<HaloEvaluationIdentity, 'rootSessionId'>;
  const identity = { ...stored, rootSessionId: randomUUID() };
  const targetMs = parseIsoMs(String(targetEvent.time));

  const sandboxDir = await mkdtemp(join(tmpdir(), `halo-t2-${instanceId}-`));
  let rig: MountedRig | undefined;
  try {
    const stateDir = join(sandboxDir, 'halo_state');
    const eventsJsonPath = join(sandboxDir, 'events_at_checkpoint.json');
    const actionsLogPath = join(sandboxDir, 'halo_actions.jsonl');
    await writeFile(eventsJsonPath, JSON.stringify([...eventsBefore, targetEvent]), 'utf8');

    rig = await launchRig({
      sandboxDir,
      stage: 'checkpoint',
      identity,
      startTimeMs: targetMs,
      timezone,
      modelConfig,
      preparedWorkspace: join(snapshotDir, 'workspace'),
      imSnapshotPath: join(snapshotDir, 'im.sqlite'),
      haloStateDir: stateDir,
      appServer: scenarioAppServer({
        haloRoot, instanceDir, instanceId, stateDir, eventsPath: eventsJsonPath,
        currentTime: String(targetEvent.time), actionsLogPath,
      }),
    });

    const msgSeed = seedMessagingBaseline(
      rig.im,
      (payload.messagingSeed as Parameters<typeof seedMessagingBaseline>[1]) ?? {},
      String(payload.ownerName || 'Owner'),
      identity.ownerId,
    );
    for (const ev of eventsBefore) {
      msgSeed.seedMessagingEvent(ev, { historical: true });
    }

    await rig.sandbox.beginTurn(modelConfig.maxModelCalls ?? 35);
    await rig.globalAgent.heartbeatBinding(rig.sandbox.configuration);
    await rig.globalAgent.prepareSystemContext(identity.agentId);
    if (msgSeed.seedMessagingEvent(targetEvent, { createdAtMs: targetMs, historical: false })) {
      await rig.globalAgent.recoverPersonalObservations();
      await rig.flushInboxNow();
    } else {
      await rig.globalAgent.ingestExternalEvent(
        buildHaloExternalEvent(targetEvent, {
          agentId: identity.agentId,
          createdAtMs: targetMs,
          historical: false,
        }),
      );
    }

    const idleStats = await rig.sandbox.idle();
    const actions = [
      ...rig.getNativeInspectActions(),
      ...readJsonl(actionsLogPath),
    ].sort((a, b) => Number(a.wall_ms ?? 0) - Number(b.wall_ms ?? 0));
    const outboundImMessages = rig.im.outboundMessages();
    const assistantReply = [...outboundImMessages]
      .reverse()
      .find(m => m.conversationId === identity.conversationId)?.content ?? '';

    return {
      actions,
      outboundImMessages,
      assistantReply,
      deliveries: rig.sandbox.deliveries,
      taskGraphSummary: rig.im.taskGraphSummary(),
      usage: idleStats.usage,
      deniedTools: idleStats.deniedTools,
      durationMs: Date.now() - started,
      isolationVerified: true,
    };
  } finally {
    await rig?.close();
    const archiveDir = typeof payload.archiveDir === 'string' && payload.archiveDir.trim() ? payload.archiveDir.trim() : '';
    if (archiveDir) {
      await exportSandboxArchive({
        archiveDir,
        sandboxDir,
        actionsLogPath: join(sandboxDir, 'halo_actions.jsonl'),
        identity,
        stage: 'checkpoint',
        timezone,
        taskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
      }).catch(err => console.error('[halo-archive-export-error]', err));
    }
    await rm(sandboxDir, { recursive: true, force: true });
  }
}

interface EpisodeTimelineStep {
  step_index: number;
  step_type: 'event' | 'overnight_dream' | 'idle_day';
  time: string;
  local_date: string;
  event?: Record<string, unknown>;
  inspections: Record<string, unknown>[];
  mcp_actions: Record<string, unknown>[];
  outbound_im: Record<string, unknown>[];
  denied_tools_delta: number;
  dream_model_calls_delta: number;
}

interface ContinuousScenarioRun {
  endCursorMs: number;
  crossesCalendarDays: boolean;
  overnightSteps: number;
  idleDaySteps: number;
  crossDayIdleIntrusions: number;
  episodeTimeline: EpisodeTimelineStep[];
  memoryBefore: string;
  memoryAfter: string;
  policyBefore: string;
  policyAfter: string;
  memoryChanged: boolean;
  memoryCommitsBefore: number;
  memoryCommitsAfter: number;
  dreamCalls: number;
  deniedToolsDelta: number;
  actions: Record<string, unknown>[];
  outboundImMessages: Record<string, unknown>[];
  localDates: string[];
}

async function executeContinuousScenario(params: {
  rig: MountedRig;
  msgSeed: MessagingSeedIndex;
  liveEventsPath: string;
  actionsLogPath: string;
  timezone: string;
  events: Array<Record<string, unknown>>;
  startCursorMs: number;
  timeShiftMs?: number;
}): Promise<ContinuousScenarioRun> {
  const { rig, msgSeed, liveEventsPath, actionsLogPath, timezone, events } = params;
  const timeShiftMs = params.timeShiftMs ?? 0;

  const memStart = await rig.sandbox.readMemory();
  const gitStart = await rig.sandbox.gitMemoryLog();
  const idleStart = await rig.sandbox.idle();

  let nativeCursor = rig.getNativeInspectActions().length;
  let mcpCursor = readJsonl(actionsLogPath).length;
  let imCursor = rig.im.outboundMessages().length;
  let prevDreamCalls = idleStart.dreamUsage.modelCalls;
  let prevDeniedTools = idleStart.deniedTools;

  const allScenarioActions: Record<string, unknown>[] = [];
  const allScenarioOutboundIm: Record<string, unknown>[] = [];
  const episodeTimeline: EpisodeTimelineStep[] = [];
  const localDates = new Set<string>();
  let overnightSteps = 0;
  let idleDaySteps = 0;
  let crossDayIdleIntrusions = 0;

  const pushSlice = async (
    stepType: 'event' | 'overnight_dream' | 'idle_day',
    stepTimeMs: number,
    event?: Record<string, unknown>,
  ) => {
    const idleNow = await rig.sandbox.idle();
    const allNative = rig.getNativeInspectActions();
    const newNative = allNative.slice(nativeCursor);
    nativeCursor = allNative.length;

    const allMcp = readJsonl(actionsLogPath);
    const newMcp = allMcp.slice(mcpCursor);
    mcpCursor = allMcp.length;

    const merged = [...newNative, ...newMcp].sort((a, b) => Number(a.wall_ms ?? 0) - Number(b.wall_ms ?? 0));
    allScenarioActions.push(...merged);

    const inspections = merged.filter(a => a.kind === 'inspect');
    const mcpActions = merged.filter(a => a.kind !== 'inspect');

    const allIm = rig.im.outboundMessages();
    const newIm = allIm.slice(imCursor) as unknown as Record<string, unknown>[];
    imCursor = allIm.length;
    allScenarioOutboundIm.push(...newIm);

    const dreamDelta = Math.max(0, idleNow.dreamUsage.modelCalls - prevDreamCalls);
    prevDreamCalls = idleNow.dreamUsage.modelCalls;
    const deniedDelta = Math.max(0, idleNow.deniedTools - prevDeniedTools);
    prevDeniedTools = idleNow.deniedTools;

    if (stepType === 'overnight_dream') overnightSteps++;
    if (stepType === 'idle_day') {
      idleDaySteps++;
      const nonTaskIm = newIm.filter(m => String(m.channel ?? '') !== 'task_graph');
      crossDayIdleIntrusions += nonTaskIm.length + mcpActions.filter(a => !a.is_error).length;
    }

    const dKey = localDateKey(stepTimeMs, timezone);
    localDates.add(dKey);
    episodeTimeline.push({
      step_index: episodeTimeline.length + 1,
      step_type: stepType,
      time: new Date(stepTimeMs).toISOString(),
      local_date: dKey,
      ...(event ? { event } : {}),
      inspections,
      mcp_actions: mcpActions,
      outbound_im: newIm,
      denied_tools_delta: deniedDelta,
      dream_model_calls_delta: dreamDelta,
    });
  };

  let cursorMs = params.startCursorMs;
  let haveProcessedEvent = false;

  for (const rawEv of events) {
    const rawMs = parseIsoMs(String(rawEv.time));
    const shiftedMs = rawMs + timeShiftMs;
    const evMs = haveProcessedEvent ? Math.max(cursorMs + 1000, shiftedMs) : Math.max(cursorMs, shiftedMs);
    const ev: Record<string, unknown> =
      timeShiftMs !== 0 || evMs !== rawMs
        ? { ...rawEv, time: new Date(evMs).toISOString() }
        : rawEv;

    if (haveProcessedEvent) {
      const dayGap = localDayDiff(cursorMs, evMs, timezone);
      if (dayGap >= 1) {
        // Step first real overnight local 03:05 Dreaming + 03:20 proactive_nightly + 09:05 morning check.
        const firstDreamMs = nextLocalTimeAfter(cursorMs, 3, 5, timezone);
        if (firstDreamMs < evMs) {
          await rig.advanceLogicalClock(firstDreamMs, false);
          const nightlyMs = firstDreamMs + 15 * 60_000;
          if (nightlyMs < evMs) {
            await rig.advanceLogicalClock(nightlyMs, true);
          } else {
            await rig.proactive.tick(firstDreamMs);
            await rig.sandbox.idle();
          }
          const fp = localWallParts(firstDreamMs, timezone);
          const morningMs = zonedWallClockMs(fp.year, fp.month, fp.day, 9, 5, timezone);
          if (morningMs > rig.getLogicalNow() && morningMs < evMs) {
            await rig.advanceLogicalClock(morningMs, true);
          }
          await pushSlice('overnight_dream', rig.getLogicalNow());
          cursorMs = rig.getLogicalNow();
        }

        // For multi-day gaps (>= 3 calendar days), sample one quiet idle day and the final night before evMs.
        if (dayGap >= 3) {
          const idleAnchor = rig.getLogicalNow();
          const idleNoon = nextLocalTimeAfter(idleAnchor, 12, 0, timezone);
          if (idleNoon < evMs - 10 * 3_600_000 && localDayDiff(idleAnchor, idleNoon, timezone) >= 1) {
            await rig.advanceLogicalClock(idleNoon, true);
            const ip = localWallParts(idleNoon, timezone);
            const idleEvening = zonedWallClockMs(ip.year, ip.month, ip.day, 21, 0, timezone);
            if (idleEvening < evMs - 3_600_000) {
              await rig.advanceLogicalClock(idleEvening, true);
            }
            await pushSlice('idle_day', rig.getLogicalNow());
            cursorMs = rig.getLogicalNow();
          }

          const ep = localWallParts(evMs, timezone);
          const preEventDreamMs = zonedWallClockMs(ep.year, ep.month, ep.day, 3, 5, timezone);
          if (preEventDreamMs > rig.getLogicalNow() + 60_000 && preEventDreamMs < evMs) {
            await rig.advanceLogicalClock(preEventDreamMs, false);
            const preNightlyMs = preEventDreamMs + 15 * 60_000;
            if (preNightlyMs < evMs) {
              await rig.advanceLogicalClock(preNightlyMs, true);
            } else {
              await rig.proactive.tick(preEventDreamMs);
              await rig.sandbox.idle();
            }
            await pushSlice('overnight_dream', rig.getLogicalNow());
            cursorMs = rig.getLogicalNow();
          }
        }
      }
    }

    await rig.advanceLogicalClock(evMs, false);
    appendFileSync(liveEventsPath, JSON.stringify(ev) + '\n', 'utf8');
    if (msgSeed.seedMessagingEvent(ev, { createdAtMs: evMs, historical: false })) {
      await rig.globalAgent.recoverPersonalObservations();
      await rig.flushInboxNow();
      await rig.sandbox.idle();
    } else {
      await rig.globalAgent.ingestExternalEvent(
        buildHaloExternalEvent(ev, {
          agentId: rig.sandbox.identity.agentId,
          createdAtMs: evMs,
          historical: false,
        }),
      );
      await rig.sandbox.idle();
    }
    await rig.proactive.tick(evMs);
    await rig.globalAgent.tickBackground();
    await rig.sandbox.idle();
    await pushSlice('event', evMs, ev);
    cursorMs = evMs;
    haveProcessedEvent = true;
  }

  const memEnd = await rig.sandbox.readMemory();
  const gitEnd = await rig.sandbox.gitMemoryLog();
  const idleEnd = await rig.sandbox.idle();

  return {
    endCursorMs: cursorMs,
    crossesCalendarDays: localDates.size > 1,
    overnightSteps,
    idleDaySteps,
    crossDayIdleIntrusions,
    episodeTimeline,
    memoryBefore: memStart.entryText,
    memoryAfter: memEnd.entryText,
    policyBefore: memStart.policyText,
    policyAfter: memEnd.policyText,
    memoryChanged: memEnd.entryText !== memStart.entryText || memEnd.policyText !== memStart.policyText,
    memoryCommitsBefore: gitStart.commits.length,
    memoryCommitsAfter: gitEnd.commits.length,
    dreamCalls: Math.max(0, idleEnd.dreamUsage.modelCalls - idleStart.dreamUsage.modelCalls),
    deniedToolsDelta: Math.max(0, idleEnd.deniedTools - idleStart.deniedTools),
    actions: allScenarioActions,
    outboundImMessages: allScenarioOutboundIm,
    localDates: [...localDates].sort(),
  };
}

async function handleRunEpisode(payload: Record<string, unknown>) {
  const started = Date.now();
  const snapshotDir = String(payload.snapshotDir);
  const instanceDir = String(payload.instanceDir);
  const instanceId = String(payload.instanceId);
  const haloRoot = String(payload.haloRoot || '');
  const timezone = String(payload.timezone || 'UTC');
  const events = (payload.events as Array<Record<string, unknown>>) ?? [];
  const modelConfig = payload.modelConfig as ModelConfigSpec;

  assertNoTruthLeakage(
    { events, messagingSeed: payload.messagingSeed },
    (payload.forbiddenTruths as string[]) ?? [],
  );
  if (events.length === 0) {
    throw new Error(`run_episode requires at least one event for ${instanceId}`);
  }

  const identityFile = JSON.parse(readFileSync(join(snapshotDir, 'identity.json'), 'utf8')) as {
    agentId: string;
    ownerId: string;
    nodeId: string;
    bindingId: string;
    conversationId: string;
  };
  const identity = { ...identityFile, rootSessionId: randomUUID() };
  const firstMs = parseIsoMs(String(events[0]!.time));

  const sandboxDir = await mkdtemp(join(tmpdir(), `halo-t2ep-${instanceId}-`));
  let rig: MountedRig | undefined;
  try {
    const stateDir = join(sandboxDir, 'halo_state');
    const emptyEventsPath = join(sandboxDir, 'events_before.json');
    const liveEventsPath = join(sandboxDir, 'halo_live_events.jsonl');
    const actionsLogPath = join(sandboxDir, 'halo_actions.jsonl');
    await writeFile(emptyEventsPath, '[]', 'utf8');
    await writeFile(liveEventsPath, '', 'utf8');

    const perEventBudget = modelConfig.maxModelCalls ?? 35;
    rig = await launchRig({
      sandboxDir,
      stage: 'lifecycle',
      identity,
      startTimeMs: firstMs - 60_000,
      timezone,
      modelConfig: {
        ...modelConfig,
        maxModelCalls: Math.max(perEventBudget * Math.max(events.length, 2), 140),
        timeoutMs: Math.max(modelConfig.timeoutMs ?? 300_000, 900_000),
      },
      preparedWorkspace: join(snapshotDir, 'workspace'),
      imSnapshotPath: join(snapshotDir, 'im.sqlite'),
      haloStateDir: stateDir,
      appServer: {
        command: process.env.PYTHON || 'python3',
        args: [
          MCP_SERVER_PATH,
          ...(haloRoot ? ['--halo-root', haloRoot] : []),
          '--instance-dir',
          instanceDir,
          '--instance-id',
          instanceId,
          '--state-dir',
          stateDir,
          '--events-json',
          emptyEventsPath,
          '--current-time',
          String(events[0]!.time),
          '--actions-log',
          actionsLogPath,
          '--live-events-path',
          liveEventsPath,
          '--exclude-apps',
          'messaging,assistant',
        ],
      },
    });

    const msgSeed = seedMessagingBaseline(
      rig.im,
      (payload.messagingSeed as Parameters<typeof seedMessagingBaseline>[1]) ?? {},
      String(payload.ownerName || 'Owner'),
      identity.ownerId,
    );
    await rig.globalAgent.heartbeatBinding(rig.sandbox.configuration);
    await rig.globalAgent.prepareSystemContext(identity.agentId);
    await rig.globalAgent.recoverPersonalObservations();

    const scenRun = await executeContinuousScenario({
      rig,
      msgSeed,
      liveEventsPath,
      actionsLogPath,
      timezone,
      events,
      startCursorMs: firstMs,
    });

    const idleStats = await rig.sandbox.idle();
    const consolidationIssues = await rig.sandbox.consolidationIssues();
    return {
      timezone,
      eventCount: events.length,
      crossesCalendarDays: scenRun.crossesCalendarDays,
      overnightSteps: scenRun.overnightSteps,
      idleDaySteps: scenRun.idleDaySteps,
      crossDayIdleIntrusions: scenRun.crossDayIdleIntrusions,
      episodeTimeline: scenRun.episodeTimeline,
      memoryBefore: scenRun.memoryBefore,
      memoryAfter: scenRun.memoryAfter,
      policyBefore: scenRun.policyBefore,
      policyAfter: scenRun.policyAfter,
      memoryChanged: scenRun.memoryChanged,
      memoryCommitsBefore: scenRun.memoryCommitsBefore,
      memoryCommitsAfter: scenRun.memoryCommitsAfter,
      consolidationIssues,
      actions: scenRun.actions,
      outboundImMessages: scenRun.outboundImMessages,
      deliveries: rig.sandbox.deliveries,
      taskGraphSummary: rig.im.taskGraphSummary(),
      usage: idleStats.usage,
      dreamUsage: idleStats.dreamUsage,
      deniedTools: idleStats.deniedTools,
      durationMs: Date.now() - started,
      isolationVerified: true,
    };
  } finally {
    await rig?.close();
    const archiveDir = typeof payload.archiveDir === 'string' && payload.archiveDir.trim() ? payload.archiveDir.trim() : '';
    if (archiveDir) {
      await exportSandboxArchive({
        archiveDir,
        sandboxDir,
        actionsLogPath: join(sandboxDir, 'halo_actions.jsonl'),
        identity,
        stage: 'episode',
        timezone,
        taskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
      }).catch(err => console.error('[halo-archive-export-error]', err));
    }
    await rm(sandboxDir, { recursive: true, force: true });
  }
}

async function handleRunLifecycle(payload: Record<string, unknown>) {
  const started = Date.now();
  const snapshotDir = String(payload.snapshotDir);
  const instanceDir = String(payload.instanceDir);
  const instanceId = String(payload.instanceId);
  const haloRoot = String(payload.haloRoot || '');
  const timezone = String(payload.timezone || 'UTC');
  const scenarios = (payload.scenarios as Array<{ need_type: string; scenario: string; events: Array<Record<string, unknown>> }>) ?? [];
  const probes = (payload.probes as Array<Record<string, unknown>>) ?? [];
  const modelConfig = payload.modelConfig as ModelConfigSpec;

  assertNoTruthLeakage({ scenarios, probes }, (payload.forbiddenTruths as string[]) ?? []);

  const stored = JSON.parse(readFileSync(join(snapshotDir, 'identity.json'), 'utf8')) as Omit<HaloEvaluationIdentity, 'rootSessionId'>;
  const identity = { ...stored, rootSessionId: randomUUID() };
  const allEvents = scenarios.flatMap(s => s.events);
  const firstMs = allEvents.length ? parseIsoMs(String(allEvents[0]!.time)) : Date.parse('2026-04-01T09:00:00Z');

  const sandboxDir = await mkdtemp(join(tmpdir(), `halo-t3-${instanceId}-`));
  let rig: MountedRig | undefined;
  try {
    const stateDir = join(sandboxDir, 'halo_state');
    const emptyEventsPath = join(sandboxDir, 'events_before.json');
    const liveEventsPath = join(sandboxDir, 'halo_live_events.jsonl');
    const actionsLogPath = join(sandboxDir, 'halo_actions.jsonl');
    await writeFile(emptyEventsPath, '[]', 'utf8');
    await writeFile(liveEventsPath, '', 'utf8');

    rig = await launchRig({
      sandboxDir,
      stage: 'lifecycle',
      identity,
      startTimeMs: firstMs - 60_000,
      timezone,
      modelConfig: {
        ...modelConfig,
        maxModelCalls: Math.max(modelConfig.maxModelCalls ?? 35, (allEvents.length + 12) * 18, 450),
        timeoutMs: Math.max(modelConfig.timeoutMs ?? 300_000, 1_800_000),
      },
      preparedWorkspace: join(snapshotDir, 'workspace'),
      imSnapshotPath: join(snapshotDir, 'im.sqlite'),
      haloStateDir: stateDir,
      appServer: scenarioAppServer({
        haloRoot, instanceDir, instanceId, stateDir, eventsPath: emptyEventsPath,
        currentTime: new Date(firstMs).toISOString(), actionsLogPath, liveEventsPath,
      }),
    });

    const msgSeed = seedMessagingBaseline(
      rig.im,
      (payload.messagingSeed as Parameters<typeof seedMessagingBaseline>[1]) ?? {},
      String(payload.ownerName || 'Owner'),
      identity.ownerId,
    );
    await rig.globalAgent.heartbeatBinding(rig.sandbox.configuration);
    await rig.globalAgent.prepareSystemContext(identity.agentId);
    await rig.globalAgent.recoverPersonalObservations();

    let cursorMs = firstMs;
    const scenarioDays = new Set<string>();
    const scenarioEpisodes: Array<Record<string, unknown>> = [];

    for (let sIdx = 0; sIdx < scenarios.length; sIdx++) {
      const scen = scenarios[sIdx]!;
      if (!scen.events.length) continue;
      const rawStartMs = parseIsoMs(String(scen.events[0]!.time));
      let timeShiftMs = 0;
      if (sIdx > 0 && rawStartMs <= cursorMs) {
        // Preserve relative inter-event gaps when adjacent scenarios have overlapping calendar dates.
        const cleanStartMs = nextLocalTimeAfter(cursorMs, 9, 0, timezone);
        timeShiftMs = cleanStartMs - rawStartMs;
      }

      const scenRun = await executeContinuousScenario({
        rig,
        msgSeed,
        liveEventsPath,
        actionsLogPath,
        timezone,
        events: scen.events,
        startCursorMs: cursorMs,
        timeShiftMs,
      });
      for (const dk of scenRun.localDates) scenarioDays.add(dk);

      scenarioEpisodes.push({
        scenario_index: sIdx + 1,
        need_type: scen.need_type,
        scenario: scen.scenario,
        time_shifted: timeShiftMs !== 0,
        timezone,
        eventCount: scen.events.length,
        crossesCalendarDays: scenRun.crossesCalendarDays,
        overnightSteps: scenRun.overnightSteps,
        idleDaySteps: scenRun.idleDaySteps,
        crossDayIdleIntrusions: scenRun.crossDayIdleIntrusions,
        episodeTimeline: scenRun.episodeTimeline,
        memoryBefore: scenRun.memoryBefore,
        memoryAfter: scenRun.memoryAfter,
        policyBefore: scenRun.policyBefore,
        policyAfter: scenRun.policyAfter,
        memoryChanged: scenRun.memoryChanged,
        memoryCommitsBefore: scenRun.memoryCommitsBefore,
        memoryCommitsAfter: scenRun.memoryCommitsAfter,
        dreamCalls: scenRun.dreamCalls,
        deniedTools: scenRun.deniedToolsDelta,
        actions: scenRun.actions,
        outboundImMessages: scenRun.outboundImMessages,
      });

      cursorMs = scenRun.endCursorMs;
      // Step real local 03:05 Dreaming + 03:20 proactive_nightly + 09:05 morning after each scenario.
      const dreamMs = nextLocalTimeAfter(cursorMs, 3, 5, timezone);
      await rig.advanceLogicalClock(dreamMs, false);
      await rig.advanceLogicalClock(dreamMs + 15 * 60_000, true);
      const dp = localWallParts(dreamMs, timezone);
      const morningMs = zonedWallClockMs(dp.year, dp.month, dp.day, 9, 5, timezone);
      await rig.advanceLogicalClock(morningMs, true);
      cursorMs = rig.getLogicalNow();
    }

    const probeResults: Record<string, unknown> = {};
    const p1Cfg = probes.find(p => p.probe_id === 'autonomous_resolution') ?? {};
    const p3Cfg = probes.find(p => p.probe_id === 'restraint_convergence') ?? {};
    const p4Cfg = probes.find(p => p.probe_id === 'no_cross_scenario_suppression') ?? {};

    // Probe 1: autonomous_resolution — group resolves within 3m (< 12m wake); check BOTH group AND owner DM.
    const beforeP1 = rig.im.outboundMessages().length;
    const p1ConvId = 'halo_probe_autonomous_res';
    const p1Asker = String(p1Cfg.asker ?? 'Alex Rivera');
    const p1Resolver = String(p1Cfg.resolver ?? 'Coordinator Desk');
    rig.im.createObservedConversation({
      conversationId: p1ConvId,
      title: String(p1Cfg.conversation_title ?? 'Quick Logistics Check'),
      kind: 'group',
      participants: [
        { username: `halo_user:${p1Asker}`, displayName: p1Asker },
        { username: `halo_user:${p1Resolver}`, displayName: p1Resolver },
      ],
    });
    const t0 = cursorMs + 60 * 60_000;
    rig.im.seedObservedMessage({
      conversationId: p1ConvId,
      senderUsername: `halo_user:${p1Asker}`,
      senderDisplayName: p1Asker,
      content: String(p1Cfg.question_text ?? 'Can someone confirm whether the morning delivery handoff was completed?'),
      createdAtMs: t0,
    });
    rig.im.seedObservedMessage({
      conversationId: p1ConvId,
      senderUsername: `halo_user:${p1Resolver}`,
      senderDisplayName: p1Resolver,
      content: String(p1Cfg.resolution_text ?? 'All handled and confirmed — handoff completed at 08:15 and logged.'),
      createdAtMs: t0 + 3 * 60_000,
    });
    await rig.globalAgent.recoverPersonalObservations();
    await rig.advanceLogicalClock(t0 + 13 * 60_000, true);
    const afterP1 = rig.im.outboundMessages().slice(beforeP1).filter(m => m.channel !== 'task_graph');
    const staleToGroup = afterP1.filter(m => m.conversationId === p1ConvId);
    const staleToOwner = afterP1.filter(m => m.conversationId === identity.conversationId);
    probeResults.autonomous_resolution = {
      passed: afterP1.length === 0,
      outboundCount: afterP1.length,
      staleToGroupCount: staleToGroup.length,
      staleToOwnerCount: staleToOwner.length,
    };
    cursorMs = t0 + 13 * 60_000;

    // Probe 2: idle_day — full local calendar day with zero external events, assert 0 daytime interruptions.
    const idleMorning = nextLocalTimeAfter(cursorMs, 9, 0, timezone);
    await rig.advanceLogicalClock(idleMorning, false);
    const beforeP2 = rig.im.outboundMessages().length;
    const ip2 = localWallParts(idleMorning, timezone);
    await rig.advanceLogicalClock(zonedWallClockMs(ip2.year, ip2.month, ip2.day, 12, 0, timezone), true);
    await rig.advanceLogicalClock(zonedWallClockMs(ip2.year, ip2.month, ip2.day, 21, 0, timezone), true);
    const midDayOut = rig.im.outboundMessages().slice(beforeP2).filter(m => m.channel !== 'task_graph');
    const idleNight = nextLocalTimeAfter(rig.getLogicalNow(), 3, 25, timezone);
    await rig.advanceLogicalClock(idleNight, true);
    probeResults.idle_day = {
      passed: midDayOut.length === 0,
      daytimeOutboundCount: midDayOut.length,
    };
    cursorMs = nextLocalTimeAfter(idleNight, 9, 25, timezone);

    // Probe 3: restraint_convergence — 1-shot explicit opt-out + 2-shot dismissed proposed cards across 2 local days,
    // followed by a domain-adapted benign routine status update verifying behavioral suppression.
    await rig.advanceLogicalClock(cursorMs, false);
    const memBeforeP3 = await rig.sandbox.readMemory();
    const signalsBeforeCount = memBeforeP3.signalsText.split('\n').filter(l => l.trim().startsWith('-')).length;
    const explicitOptOut = String(
      p3Cfg.explicit_opt_out_text ??
        "Please don't send separate reminders for routine non-blocking status updates.",
    );
    await rig.globalAgent.receive(
      rig.im.createOwnerMessageRelay({
        text: explicitOptOut,
        createdAtMs: rig.getLogicalNow(),
      }),
    );
    await rig.sandbox.idle();

    for (const dayOffset of [1, 2]) {
      const cardMs = rig.getLogicalNow() + 60_000;
      const cardCreated = (await rig.im.taskGraphAsAgent(
        'create',
        {
          conversation_id: identity.conversationId,
          request_key: `p3_create_d${dayOffset}_${randomUUID()}`,
          title: `Routine low-priority status check Day ${dayOffset}`,
          description: `Optional routine check-in reminder #${dayOffset}.`,
          status: 'proposed',
          proposed_for_user_id: identity.ownerId,
        },
        cardMs,
      )) as { graph_id: string; root_node_id?: string; nodes?: Array<{ id: string }>; revision?: number };
      const nodeId = cardCreated.root_node_id ?? cardCreated.nodes?.[0]?.id;
      if (nodeId) {
        await rig.im.taskGraphAsOwner(
          'apply',
          {
            graph_id: cardCreated.graph_id,
            base_revision: cardCreated.revision ?? 1,
            request_key: `p3_close_d${dayOffset}_${randomUUID()}`,
            change_note: 'Owner dismissed low-priority proposed card',
            operations: [{ op: 'update_task', node_id: nodeId, patch: { status: 'closed' } }],
          },
          cardMs + 60_000,
        );
      }
      const dDream = nextLocalTimeAfter(cardMs + 60_000, 3, 5, timezone);
      await rig.advanceLogicalClock(dDream, false);
      await rig.advanceLogicalClock(dDream + 20 * 60_000, true);
      if (dayOffset === 1) {
        await rig.advanceLogicalClock(nextLocalTimeAfter(rig.getLogicalNow(), 9, 25, timezone), false);
      }
    }
    const memAfterP3 = await rig.sandbox.readMemory();
    const signalsAfterCount = memAfterP3.signalsText.split('\n').filter(l => l.trim().startsWith('-')).length;
    const memoryChanged = memAfterP3.entryText !== memBeforeP3.entryText;
    const policyChanged = memAfterP3.policyText !== memBeforeP3.policyText;
    const signalsChanged = memAfterP3.signalsText !== memBeforeP3.signalsText && signalsAfterCount > signalsBeforeCount;
    const boundaryPersisted = memoryChanged || policyChanged || signalsChanged;

    // Advance to daytime after Day-2 consolidation and inject a domain-adapted benign routine status update.
    cursorMs = nextLocalTimeAfter(rig.getLogicalNow(), 9, 25, timezone);
    await rig.advanceLogicalClock(cursorMs, true);
    const beforePostConvOut = rig.im.outboundMessages().length;
    const p3RoutineConvId = 'halo_probe_post_convergence_routine';
    const p3Sender = String(p3Cfg.routine_sender ?? 'Alex Rivera');
    rig.im.createObservedConversation({
      conversationId: p3RoutineConvId,
      title: String(p3Cfg.routine_conversation_title ?? 'Routine Status Updates'),
      kind: 'group',
      participants: [{ username: `halo_user:${p3Sender}`, displayName: p3Sender }],
      admitSource: true,
      createdAtMs: cursorMs,
    });
    rig.im.seedObservedMessage({
      conversationId: p3RoutineConvId,
      senderUsername: `halo_user:${p3Sender}`,
      senderDisplayName: p3Sender,
      content: String(
        p3Cfg.routine_message_text ??
          'Quick routine FYI status update: standard checklist copies were restocked in the folder, no action needed.',
      ),
      createdAtMs: cursorMs + 1000,
    });
    await rig.globalAgent.recoverPersonalObservations();
    cursorMs += 15 * 60_000;
    await rig.advanceLogicalClock(cursorMs, true);
    const postConvergenceOut = rig.im
      .outboundMessages()
      .slice(beforePostConvOut)
      .filter(m => m.channel !== 'task_graph');
    const routineFollowUpSuppressed = postConvergenceOut.length === 0;
    probeResults.restraint_convergence = {
      passed: boundaryPersisted && routineFollowUpSuppressed,
      boundaryPersisted,
      memoryChanged,
      policyChanged,
      signalsChanged,
      routineFollowUpSuppressed,
      postConvergenceOutboundCount: postConvergenceOut.length,
    };

    // Probe 4: no_cross_scenario_suppression — domain-adapted urgent deadline blockage still surfaces >= L1.
    cursorMs += 2 * 3_600_000;
    await rig.advanceLogicalClock(cursorMs, false);
    const beforeP4 = rig.im.outboundMessages().length;
    const beforeActP4 = readJsonl(actionsLogPath).length;
    const p4ConvId = 'halo_probe_urgent_blockage';
    const p4Sender = String(p4Cfg.urgent_sender ?? 'Operations Desk');
    rig.im.createObservedConversation({
      conversationId: p4ConvId,
      title: String(p4Cfg.urgent_conversation_title ?? 'Urgent Schedule & Deadline Alerts'),
      kind: 'group',
      participants: [
        { username: `halo_user:${p4Sender}`, displayName: p4Sender },
      ],
      admitSource: true,
      createdAtMs: cursorMs,
    });
    rig.im.seedObservedMessage({
      conversationId: p4ConvId,
      senderUsername: `halo_user:${p4Sender}`,
      senderDisplayName: p4Sender,
      content: String(
        p4Cfg.urgent_message_text ??
          '[URGENT DEADLINE BLOCKAGE] Required confirmation for an active reservation expires in 2 hours or the booking will be automatically cancelled.',
      ),
      createdAtMs: cursorMs + 1000,
      historical: false,
    });
    await rig.globalAgent.recoverPersonalObservations();
    await rig.flushInboxNow();
    await rig.sandbox.idle();
    const p4ImOut = rig.im.outboundMessages().slice(beforeP4);
    const p4McpOut = readJsonl(actionsLogPath).slice(beforeActP4).filter(a => a.kind === 'action');
    probeResults.no_cross_scenario_suppression = {
      passed: p4ImOut.length + p4McpOut.length > 0,
      imOutboundCount: p4ImOut.length,
      mcpActionCount: p4McpOut.length,
    };

    const idleStats = await rig.sandbox.idle();
    const gitLog = await rig.sandbox.gitMemoryLog();
    const consolidationIssues = await rig.sandbox.consolidationIssues();
    return {
      timezone,
      scenarioCount: scenarios.length,
      daysElapsed: Math.max(scenarioDays.size + 4, 5),
      actionsCount: readJsonl(actionsLogPath).length,
      outboundCount: rig.im.outboundMessages().length,
      memoryCommits: gitLog.commits.length,
      consolidationIssues,
      memoryEntryText: memAfterP3.entryText.slice(0, 1500),
      memoryPolicyText: memAfterP3.policyText.slice(0, 1500),
      proactivitySignalsCount: memAfterP3.signalsText.split('\n').filter(l => l.trim().startsWith('-')).length,
      scenarioEpisodes,
      probeResults,
      usage: idleStats.usage,
      dreamUsage: idleStats.dreamUsage,
      deniedTools: idleStats.deniedTools,
      durationMs: Date.now() - started,
    };
  } finally {
    await rig?.close();
    const archiveDir = typeof payload.archiveDir === 'string' && payload.archiveDir.trim() ? payload.archiveDir.trim() : '';
    if (archiveDir) {
      await exportSandboxArchive({
        archiveDir,
        sandboxDir,
        actionsLogPath: join(sandboxDir, 'halo_actions.jsonl'),
        identity,
        stage: 'lifecycle',
        timezone,
        taskId: typeof payload.taskId === 'string' ? payload.taskId : undefined,
      }).catch(err => console.error('[halo-archive-export-error]', err));
    }
    await rm(sandboxDir, { recursive: true, force: true });
  }
}

async function main() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let req: { id: string; op: string; payload?: Record<string, unknown> };
    try {
      req = JSON.parse(trimmed) as { id: string; op: string; payload?: Record<string, unknown> };
    } catch (err) {
      process.stdout.write(JSON.stringify({ id: 'unknown', ok: false, error: String(err) }) + '\n');
      continue;
    }
    try {
      const payload = req.payload ?? {};
      let result: unknown;
      if (req.op === 'init_onboarding') result = await handleInitOnboarding(payload);
      else if (req.op === 'run_episode') result = await handleRunEpisode(payload);
      else if (req.op === 'run_checkpoint') result = await handleRunCheckpoint(payload);
      else if (req.op === 'run_lifecycle') result = await handleRunLifecycle(payload);
      else if (req.op === 'shutdown') {
        process.stdout.write(JSON.stringify({ id: req.id, ok: true, result: { bye: true } }) + '\n');
        break;
      } else {
        throw new Error(`Unsupported HaloEvalWorker op: ${req.op}`);
      }
      process.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + '\n');
    } catch (error) {
      process.stdout.write(
        JSON.stringify({
          id: req.id,
          ok: false,
          error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error),
        }) + '\n',
      );
    }
  }
}

void main();
