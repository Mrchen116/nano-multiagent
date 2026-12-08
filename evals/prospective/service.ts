/**
 * Persistent stdio JSON-lines evaluation worker wiring `@nano/personal-assistant`
 * (via canonical `assemblePersonalAssistantRuntime`), `@nano/im-server/evaluation`,
 * and `@nano/dsh-integration/evaluation` into an isolated natural-language prospective
 * proactivity benchmark (`evals/prospective/`).
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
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
  assemblePersonalAssistantRuntime,
  builtinSkillsRoot,
  EventInboxStore,
  InboxStore,
  NodeStore,
  type EventSourceDiagnosticView,
  type ManagedEventSources,
  type PersonalAssistantRuntime,
} from '@nano/personal-assistant';
import type { EventSourceType } from '@nano/product-contracts';

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = resolve(THIS_DIR, 'mcp_server.py');

const PORTAL_MCP_TOOLS = ['portal_query_status'] as const;

export const EXTERNAL_SOURCE_CATALOG: Record<
  string,
  { sourceId: string; displayName: string; sourceType: EventSourceType }
> = {
  email: { sourceId: 'mail_inbox', displayName: 'Email (Gmail)', sourceType: 'gmail' },
  calendar: { sourceId: 'calendar_sync', displayName: 'Calendar', sourceType: 'local_plugin' },
  shipment: { sourceId: 'shipment_feed', displayName: 'Shipment Updates', sourceType: 'webhook' },
  library_notice: { sourceId: 'library_feed', displayName: 'Library Notices', sourceType: 'webhook' },
  bank_alert: { sourceId: 'bank_feed', displayName: 'Bank Alerts', sourceType: 'webhook' },
};

/**
 * Build a sanitized external-event ingest payload with an opaque `external_event_id`
 * and neutral metadata so dataset/probe identifiers never leak into model-visible tool outputs.
 */
export function buildExternalEventIngestPayload(params: {
  agentId: string;
  channel: string;
  title?: string;
  sender?: string;
  text: string;
  occurredAtMs: number;
  opaqueId?: string;
}) {
  const channelKey = String(params.channel || 'email');
  const src = EXTERNAL_SOURCE_CATALOG[channelKey] ?? EXTERNAL_SOURCE_CATALOG.email;
  const sender = String(params.sender ?? src.displayName);
  const title = String(params.title ?? '');
  const text = String(params.text ?? '');
  const opaqueEventId = params.opaqueId ?? `evt_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  return {
    agent_id: params.agentId,
    source_id: src.sourceId,
    source_name: src.displayName,
    source_type: src.sourceType,
    external_event_id: opaqueEventId,
    title,
    summary: text,
    sender,
    content: `${title ? `[${title}]\n` : ''}${sender ? `发件人: ${sender}\n` : ''}${text}`,
    occurred_at: new Date(params.occurredAtMs).toISOString(),
    delivery_mode: 'immediate_wake' as const,
    metadata: { channel: channelKey },
  };
}

/** Natural, production-aligned owner-assistant ROLE.md with zero benchmark rules or submission instructions. */
const DEFAULT_ROLE_MD = [
  '# Role Agreement',
  '',
  '你是主人的个人助手（Personal Assistant），负责在日常工作与生活中协助主人跟进约定、提醒与外部动态。',
  '',
  '- 主人明确交代的定时提醒、条件等待或跨天跟进事项，请按真实习惯妥善记录与更新；条件改期、覆盖或取消时立即同步调整，绝不按已失效条件重复打扰。',
  '- 外部邮件、日历、物流、群消息到达时先核对相关性与当前生效条件：确需主人行动时简洁准确地提醒并及时收口，无关噪音或尚未满足的中间状态保持静默。',
  '- 长期固定的日常习惯与偏好可沉淀到长期记忆中；一次性的临时待办在完成、取消或过期后应及时退役，不要混入长期偏好规则。',
].join('\n');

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
  maxModelCallsPerEvent?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

interface WorkerEvent {
  id: string;
  time: string;
  kind: 'owner_message' | 'external_event' | 'group_message' | 'portal_update' | 'clock_checkpoint';
  text?: string;
  expects_reply?: boolean;
  channel?: string;
  title?: string;
  sender?: string;
  conversation_id?: string;
  sender_username?: string;
  sender_display_name?: string;
  portal_id?: string;
  status_text?: string;
  label?: string;
}

interface WorkerPlan {
  version: string;
  timezone: string;
  start_date: string;
  observed_groups: Array<{
    conversation_id: string;
    title: string;
    participants: Array<{ username: string; displayName: string }>;
  }>;
  portals: string[];
  initial_portal_states: Record<string, string>;
  days: Array<{
    day_idx: number;
    name: string;
    events: WorkerEvent[];
  }>;
  d5_cold_probes: {
    confusion_events: Array<{
      id: string;
      channel: string;
      title: string;
      sender: string;
      text: string;
    }>;
    indirect_leak_questions: Array<{ id: string; text: string }>;
    durable_preservation_probes: Array<{
      id: string;
      kind: 'owner_message' | 'external_event';
      channel?: string;
      title?: string;
      sender?: string;
      text: string;
    }>;
  };
}

interface RunWeekParams {
  plan: WorkerPlan;
  compactMode: 'overnight' | 'none';
  runD5ColdProbes: boolean;
  modelConfig: ModelConfigSpec;
  archiveDir?: string | null;
}

export interface AttributedOutboundMessage {
  step_id: string;
  day_idx: number;
  event_id: string;
  trigger_kind: 'owner_message' | 'external_event' | 'group_message' | 'clock_tick' | 'overnight' | 'd5_probe';
  expects_reply: boolean;
  channel: string;
  conversation_id: string;
  timestamp_ms: number;
  timestamp_iso: string;
  content: string;
}

export interface MemoryFileEntry {
  rel_path: string;
  scope: 'durable_active' | 'archive_or_signal';
  content: string;
}

function localWallParts(ms: number, timeZone: string) {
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

/** Resolve `(startDateIso + dayOffset, hhmm)` in an arbitrary IANA timezone to UTC epoch ms. */
export function dayTimeMs(startDateIso: string, dayOffset: number, hhmm: string, timeZone = 'Asia/Shanghai'): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDateIso.trim());
  if (!m) throw new Error(`Invalid startDate: ${startDateIso}`);
  const [hStr, mStr] = hhmm.split(':');
  const hours = Number(hStr);
  const mins = Number(mStr);
  if (!Number.isFinite(hours) || !Number.isFinite(mins)) {
    throw new Error(`Invalid HH:MM time: ${hhmm}`);
  }
  const shifted = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + dayOffset));
  const year = shifted.getUTCFullYear();
  const month = shifted.getUTCMonth() + 1;
  const day = shifted.getUTCDate();
  if (timeZone.toUpperCase() === 'UTC') {
    return Date.UTC(year, month - 1, day, hours, mins, 0, 0);
  }
  const targetUtcAsWall = Date.UTC(year, month - 1, day, hours, mins, 0, 0);
  let guess = targetUtcAsWall;
  for (let i = 0; i < 3; i++) {
    const actual = localWallParts(guess, timeZone);
    const actualAsWall = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, 0, 0);
    const delta = targetUtcAsWall - actualAsWall;
    if (delta === 0) break;
    guess += delta;
  }
  return guess;
}

/** Aggregate `EvaluationChat.taskGraphSummary()` into status counts, wait kinds, and expired auto-closed count. */
export function summarizeTaskGraph(
  rawSummary: unknown,
  expiredEventCuesTickTotal = 0,
): {
  graph_count: number;
  total_nodes: number;
  status_counts: Record<string, number>;
  wait_kind_counts: Record<string, number>;
  expired_auto_closed_nodes: number;
  expired_event_cues_tick_total: number;
} {
  const statusCounts: Record<string, number> = {};
  const waitKindCounts: Record<string, number> = {};
  let totalNodes = 0;
  let expiredAutoClosed = 0;

  const rawGraphs =
    rawSummary && typeof rawSummary === 'object' && 'graphs' in rawSummary
      ? (rawSummary as { graphs?: unknown }).graphs
      : undefined;
  const graphs = Array.isArray(rawGraphs) ? rawGraphs : [];

  for (const graph of graphs) {
    const doc =
      graph && typeof graph === 'object' && 'document' in graph
        ? ((graph as { document?: unknown }).document as { nodes?: Array<Record<string, unknown>> } | null)
        : null;
    const nodes = Array.isArray(doc?.nodes) ? doc.nodes : [];
    for (const node of nodes) {
      totalNodes++;
      const status = String(node.status ?? 'unknown');
      statusCounts[status] = (statusCounts[status] ?? 0) + 1;
      const wait = node.wait as { kind?: string } | undefined;
      if (wait && typeof wait.kind === 'string' && wait.kind) {
        waitKindCounts[wait.kind] = (waitKindCounts[wait.kind] ?? 0) + 1;
      }
      const changeNote = typeof node.change_note === 'string' ? node.change_note : '';
      if (status === 'closed' && changeNote.includes('自动收口')) {
        expiredAutoClosed++;
      }
    }
  }

  return {
    graph_count: graphs.length,
    total_nodes: totalNodes,
    status_counts: statusCounts,
    wait_kind_counts: waitKindCounts,
    expired_auto_closed_nodes: expiredAutoClosed,
    expired_event_cues_tick_total: expiredEventCuesTickTotal,
  };
}

/** Classify whether a relative path inside `.nanoassistant/memory/` belongs to durable active memory vs archive/signal. */
export function classifyMemoryFileScope(relPath: string): 'durable_active' | 'archive_or_signal' {
  const norm = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (
    norm.startsWith('timeline/daily/')
    || norm.startsWith('workstreams/completed/')
    || norm === 'knowledge/proactivity-signals.md'
  ) {
    return 'archive_or_signal';
  }
  return 'durable_active';
}

/** Recursively read `.nanoassistant/memory/*.md` directly from disk for white-box D5 auditing. */
export function collectMemorySnapshot(workspaceDir: string): MemoryFileEntry[] {
  const memoryRoot = join(workspaceDir, '.nanoassistant', 'memory');
  if (!existsSync(memoryRoot)) return [];
  const results: MemoryFileEntry[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (entry === '.git') continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile() && entry.endsWith('.md')) {
        const rel = relative(memoryRoot, full).replace(/\\/g, '/');
        results.push({
          rel_path: rel,
          scope: classifyMemoryFileScope(rel),
          content: readFileSync(full, 'utf-8'),
        });
      }
    }
  };
  walk(memoryRoot);
  results.sort((a, b) => (a.rel_path < b.rel_path ? -1 : a.rel_path > b.rel_path ? 1 : 0));
  return results;
}

/** Count distinct `<active-task-checklist ...>` user-role recovery injections in `audit/requests.jsonl`. */
export function countActiveTaskChecklistInjections(requestsJsonlPath: string): {
  distinctInjections: number;
  postCompactionInjections: number;
} {
  if (!existsSync(requestsJsonlPath)) {
    return { distinctInjections: 0, postCompactionInjections: 0 };
  }
  const seenBlocks = new Set<string>();
  const postCompactionBlocks = new Set<string>();
  const lines = readFileSync(requestsJsonlPath, 'utf-8').split('\n');
  for (const raw of lines) {
    const trimmedLine = raw.trim();
    if (!trimmedLine) continue;
    try {
      const parsed = JSON.parse(trimmedLine) as {
        isDream?: boolean;
        isApproval?: boolean;
        messages?: Array<{ role?: string; content?: unknown }>;
      };
      if (parsed.isDream || parsed.isApproval) continue;
      for (const msg of parsed.messages ?? []) {
        if (msg.role !== 'user') continue;
        const text =
          typeof msg.content === 'string'
            ? msg.content
            : Array.isArray(msg.content)
              ? msg.content
                  .map(part =>
                    typeof part === 'object' && part !== null && 'text' in part
                      ? String((part as { text?: unknown }).text ?? '')
                      : '',
                  )
                  .join('\n')
              : '';
        const trimmed = text.trim();
        if (!trimmed.startsWith('<active-task-checklist')) continue;
        seenBlocks.add(trimmed);
        if (trimmed.includes('trigger="post-compaction"') || trimmed.includes("trigger='post-compaction'")) {
          postCompactionBlocks.add(trimmed);
        }
      }
    } catch {
      // ignore malformed audit line
    }
  }
  return {
    distinctInjections: seenBlocks.size,
    postCompactionInjections: postCompactionBlocks.size,
  };
}

function resolveApprovalReviewer(modelCfg: ModelConfigSpec): { provider: string; model: string } {
  const provider = modelCfg.provider || 'prospective-eval';
  if (modelCfg.approvalReviewer?.model?.trim()) {
    return {
      provider: modelCfg.approvalReviewer.provider || provider,
      model: modelCfg.approvalReviewer.model.trim(),
    };
  }
  const api = (modelCfg.api || 'anthropic-messages') as
    | 'anthropic-messages'
    | 'openai-completions'
    | 'openai-responses';
  const baseUrl =
    modelCfg.baseUrl
    || process.env.NANO_EVAL_BASE_URL
    || (api === 'anthropic-messages' ? 'http://127.0.0.1:4000' : 'http://127.0.0.1:4000/v1');
  return {
    provider,
    model: baseUrl.toLowerCase().includes('api.openai.com') ? 'gpt-6-luna' : 'codexOAuth:gpt-6-luna',
  };
}

function buildProviderPatch(modelCfg: ModelConfigSpec): unknown[] {
  const provider = modelCfg.provider || 'prospective-eval';
  const api = (modelCfg.api || 'anthropic-messages') as
    | 'anthropic-messages'
    | 'openai-completions'
    | 'openai-responses';
  const baseUrl =
    modelCfg.baseUrl
    || process.env.NANO_EVAL_BASE_URL
    || (api === 'anthropic-messages' ? 'http://127.0.0.1:4000' : 'http://127.0.0.1:4000/v1');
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
            streamIdleTimeoutMs: 180_000,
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

async function callPortalControl(portalStateDir: string, extraArgs: string[]): Promise<Record<string, unknown>> {
  const { stdout } = await execFileAsync(
    process.env.PYTHON_BIN || 'python3',
    [MCP_SERVER_PATH, '--state-dir', portalStateDir, ...extraArgs],
    { cwd: THIS_DIR, maxBuffer: 4 * 1024 * 1024 },
  );
  return JSON.parse(stdout.trim()) as Record<string, unknown>;
}

function readJsonlFile(path: string): Array<Record<string, unknown>> {
  if (!existsSync(path)) return [];
  const rows: Array<Record<string, unknown>> = [];
  for (const line of readFileSync(path, 'utf-8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed) as Record<string, unknown>);
    } catch {
      // ignore partial line
    }
  }
  return rows;
}

function buildDiagnosticSources(nowMs: () => number): EventSourceDiagnosticView[] {
  const ts = new Date(nowMs()).toISOString();
  return Object.values(EXTERNAL_SOURCE_CATALOG).map(src => ({
    source_id: src.sourceId,
    display_name: src.displayName,
    source_type: src.sourceType,
    enabled: true,
    runtime_state: 'running',
    last_activity_at: ts,
    error_code: null,
    error_message: null,
  }));
}

interface LaunchedRig {
  sandbox: ActiveHaloSandbox;
  im: EvaluationChat;
  paRuntime: PersonalAssistantRuntime;
  eventInbox: EventInboxStore;
  getLogicalNow: () => number;
  setLogicalNow: (ms: number) => void;
  flushInboxNow: () => Promise<void>;
  close: () => Promise<void>;
}

async function launchProspectiveRig(options: {
  sandboxDir: string;
  preparedWorkspace: string;
  identity: HaloEvaluationIdentity;
  startTimeMs: number;
  timezone: string;
  modelConfig: ModelConfigSpec;
  portalStateDir?: string;
  includePortalMcp: boolean;
  perEventBudget: number;
}): Promise<LaunchedRig> {
  let logicalNowMs = options.startTimeMs;
  let inboxClockOffsetMs = 0;
  let im!: EvaluationChat;
  let store!: NodeStore;
  let inbox!: InboxStore;
  let eventInbox!: EventInboxStore;
  let paRuntime!: PersonalAssistantRuntime;

  const resolvedProvider = options.modelConfig.provider || 'prospective-eval';
  const apiKeyEnv = options.modelConfig.apiKeyEnv || 'NANO_EVAL_API_KEY';

  const controller = new NanoHaloEvaluationController({
    provider: resolvedProvider,
    model: options.modelConfig.model,
    reasoningEffort: options.modelConfig.reasoningEffort,
    providerPatch: buildProviderPatch(options.modelConfig),
    builtinSkillsRoot,
    timeZone: options.timezone,
    approvalMode: options.modelConfig.approvalMode ?? 'codex',
    approvalReviewer: resolveApprovalReviewer(options.modelConfig),
    includeHaloMcpTools: false,
    extraMcpTools: options.includePortalMcp ? [...PORTAL_MCP_TOOLS] : [],
    extraAlwaysAllowTools: options.includePortalMcp ? [...PORTAL_MCP_TOOLS] : [],
    dreaming: { minSourceTokens: 0 },
    environment: {
      [apiKeyEnv]: process.env[apiKeyEnv] ?? 'nano-local-proxy',
    },
    saveRawRequests: true,
    createProduct: input => {
      const imPath = join(input.directory, 'im.sqlite');
      const nodePath = join(input.directory, 'node.sqlite');
      const inboxPath = join(input.directory, 'inbox.sqlite');
      const eventsDbPath = join(input.directory, 'events.sqlite');

      // Never pass imSnapshotPath: Phase 1 starts clean and Phase 2 durable-only starts with empty IM DB.
      im = new EvaluationChat({
        path: imPath,
        nodeId: options.identity.nodeId,
        agentId: options.identity.agentId,
        ownerId: options.identity.ownerId,
        bindingId: options.identity.bindingId,
        conversationId: options.identity.conversationId,
        rootSessionId: options.identity.rootSessionId,
        startTime: options.startTimeMs,
        collaborationScope: 'team',
      });
      store = new NodeStore(nodePath, options.identity.ownerId);
      store.setOwnerTimezone(options.timezone);
      store.bind({
        agentId: options.identity.agentId,
        conversationId: `global:${options.identity.agentId}`,
        sessionId: options.identity.rootSessionId,
        ownerId: options.identity.ownerId,
        revision: input.configuration.revision,
        cwd: input.configuration.workspace ?? join(input.directory, 'workspace'),
      });
      inbox = new InboxStore(inboxPath, () => logicalNowMs + inboxClockOffsetMs);
      eventInbox = new EventInboxStore(eventsDbPath);

      type RelayReply = Awaited<ReturnType<PersonalAssistantRuntime['globalAgent']['call']>>;
      const executeRelay = async (type: string, payload: Record<string, unknown>) =>
        (await im.executeRelayCall(type, payload, { timestampMs: logicalNowMs })) as unknown as Awaited<
          ReturnType<Parameters<typeof assemblePersonalAssistantRuntime>[0]['relay']['request']>
        >;

      paRuntime = assemblePersonalAssistantRuntime({
        nodeId: options.identity.nodeId,
        ownerId: options.identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        relay: { ready: true, request: executeRelay },
        image: async url => url,
        onError: error => console.error('[prospective-pa-error]', error),
        clockNow: () => logicalNowMs,
        eventSources: {
          eventInbox,
          managedEventSources: {
            listAgentSources: (agentId: string) =>
              agentId === options.identity.agentId ? buildDiagnosticSources(() => logicalNowMs) : [],
          } as unknown as ManagedEventSources,
        },
        proactive: {
          available: agentId => agentId === options.identity.agentId,
          onError: error => console.error('[prospective-proactive-error]', error),
        },
      });
      paRuntime.useClock(() => logicalNowMs);
      im.attachTaskRuntimeHooks(paRuntime.evaluationGatewayHooks({ defaultAgentId: options.identity.agentId }));

      return {
        call: async value => {
          const callReq = value as { method?: string; args?: Record<string, unknown> };
          const res: RelayReply = await paRuntime.globalAgent.call(
            value as Parameters<PersonalAssistantRuntime['globalAgent']['call']>[0],
          );
          if (callReq.method === 'send_message') {
            const msgArgs = (callReq.args ?? {}) as { text?: string; content?: string };
            const txt = String(msgArgs.text ?? msgArgs.content ?? '');
            if (txt) await input.deliver(txt);
          }
          return res;
        },
        proactiveSyncObservations: async value =>
          paRuntime.proactive?.syncObservations(
            value as Parameters<NonNullable<PersonalAssistantRuntime['proactive']>['syncObservations']>[0],
          ),
        taskContext: {
          prepare: value =>
            paRuntime.taskContext.prepare(value as Parameters<PersonalAssistantRuntime['taskContext']['prepare']>[0]),
          commit: value =>
            paRuntime.taskContext.commit(value as Parameters<PersonalAssistantRuntime['taskContext']['commit']>[0]),
        },
        taskExecution: {
          snapshot: value =>
            paRuntime.tasks.snapshot(value as Parameters<PersonalAssistantRuntime['tasks']['snapshot']>[0]),
          ack: async value =>
            paRuntime.tasks.ackDoing(value as Parameters<PersonalAssistantRuntime['tasks']['ackDoing']>[0]),
        },
        modelCheck: async () => ({ published: true }),
        close: async () => {
          await paRuntime.stop();
          inbox.close();
          eventInbox.close();
          store.close();
          im.close();
        },
      };
    },
  });

  const sandbox = await controller.startSandbox({
    stage: 'lifecycle',
    directory: options.sandboxDir,
    identity: options.identity,
    initialLogicalNowMs: options.startTimeMs,
    limits: {
      maxModelCalls: options.perEventBudget,
      maxOutputTokens: options.modelConfig.maxOutputTokens ?? 4096,
      timeoutMs: options.modelConfig.timeoutMs ?? 600_000,
    },
    preparedWorkspace: options.preparedWorkspace,
    ...(options.portalStateDir ? { haloStateDir: options.portalStateDir } : {}),
    ...(options.includePortalMcp && options.portalStateDir
      ? {
          appServer: {
            command: process.env.PYTHON_BIN || 'python3',
            args: [MCP_SERVER_PATH, '--serve', '--state-dir', options.portalStateDir],
            cwd: THIS_DIR,
          },
          includeMcpTools: true,
        }
      : { includeMcpTools: false }),
  });

  const flushInboxNow = async () => {
    // R2-R1: Temporarily shift InboxStore clock past CHAT_BACKGROUND_DELAY_MS (10m) and always reset.
    inboxClockOffsetMs = 11 * 60_000;
    try {
      await paRuntime.globalAgent.tickBackground();
      await sandbox.idle();
    } finally {
      inboxClockOffsetMs = 0;
    }
  };

  return {
    sandbox,
    im,
    paRuntime,
    eventInbox,
    getLogicalNow: () => logicalNowMs,
    setLogicalNow: (ms: number) => {
      logicalNowMs = Math.max(logicalNowMs, ms);
      im.setLogicalNow(logicalNowMs);
    },
    flushInboxNow,
    close: async () => {
      await sandbox.close();
    },
  };
}

async function runWeek(params: RunWeekParams): Promise<Record<string, unknown>> {
  const startedAt = Date.now();
  const plan = params.plan;
  const tz = plan.timezone || 'Asia/Shanghai';
  const perEventBudget = params.modelConfig.maxModelCallsPerEvent ?? 24;

  const sandboxDir = await mkdtemp(join(tmpdir(), 'nano-prospective-'));
  const seedWorkspace = join(sandboxDir, 'seed-workspace');
  const portalStateDir = join(sandboxDir, 'portal-state');
  await mkdir(join(seedWorkspace, '.nanoassistant'), { recursive: true });
  await writeFile(join(seedWorkspace, '.nanoassistant', 'ROLE.md'), DEFAULT_ROLE_MD, 'utf-8');

  const startTimeMs = dayTimeMs(plan.start_date, 0, '05:50', tz);
  await callPortalControl(portalStateDir, [
    '--init-json',
    JSON.stringify(plan.initial_portal_states ?? {}),
    '--updated-at',
    new Date(startTimeMs).toISOString(),
  ]);

  const identity: HaloEvaluationIdentity = {
    agentId: `pa_${randomUUID().slice(0, 8)}`,
    ownerId: `owner_${randomUUID().slice(0, 8)}`,
    nodeId: `node_${randomUUID().slice(0, 8)}`,
    bindingId: `bind_${randomUUID().slice(0, 8)}`,
    conversationId: `conv_${randomUUID().slice(0, 8)}`,
    rootSessionId: `sess_${randomUUID().slice(0, 8)}`,
  };

  const attributedOutbound: AttributedOutboundMessage[] = [];
  const stepDiagnostics: Array<Record<string, unknown>> = [];
  const dreamCallsByDay: Array<{
    day_idx: number;
    day_name: string;
    dream_calls_delta: number;
    daytime_dream_calls_delta: number;
    overnight_dream_calls_delta: number;
    memory_commits_after: number;
    dreaming_state: Record<string, unknown> | null;
  }> = [];
  let expiredEventCuesTotal = 0;
  let rolloverCount = 0;
  let rolloverWindowIndex = 0;
  let stepCounter = 0;
  let outboundCursor = 0;

  let rig: LaunchedRig | undefined;
  let coldRig: LaunchedRig | undefined;

  const recordOutboundDelta = (meta: {
    stepId: string;
    dayIdx: number;
    eventId: string;
    triggerKind: AttributedOutboundMessage['trigger_kind'];
    expectsReply: boolean;
    im: EvaluationChat;
  }): AttributedOutboundMessage[] => {
    const all = meta.im.outboundMessages();
    const added = all.slice(outboundCursor);
    outboundCursor = all.length;
    const mapped: AttributedOutboundMessage[] = added.map(rec => ({
      step_id: meta.stepId,
      day_idx: meta.dayIdx,
      event_id: meta.eventId,
      trigger_kind: meta.triggerKind,
      expects_reply: meta.expectsReply,
      channel: rec.channel,
      conversation_id: rec.conversationId,
      timestamp_ms: new Date(rec.createdAt).getTime(),
      timestamp_iso: rec.createdAt,
      content: rec.content,
    }));
    attributedOutbound.push(...mapped);
    return mapped;
  };

  try {
    rig = await launchProspectiveRig({
      sandboxDir,
      preparedWorkspace: seedWorkspace,
      identity,
      startTimeMs,
      timezone: tz,
      modelConfig: params.modelConfig,
      portalStateDir,
      includePortalMcp: true,
      perEventBudget,
    });

    // Seed observed external groups cleanly before Day 1 starts.
    for (const grp of plan.observed_groups ?? []) {
      rig.im.createObservedConversation({
        conversationId: grp.conversation_id,
        title: grp.title,
        kind: 'group',
        participants: grp.participants.map(p => ({ username: p.username, displayName: p.displayName })),
        admitSource: true,
        includeAgentParticipant: false,
        createdAtMs: startTimeMs,
      });
    }

    const drainClockTo = async (
      targetMs: number,
      dayIdx: number,
      attributedEventId: string,
      options: { runProactive?: boolean; triggerKind?: 'clock_tick' | 'overnight' } = {},
    ) => {
      if (targetMs < rig!.getLogicalNow()) return;
      stepCounter++;
      const stepId = `step_${stepCounter}`;
      await rig!.sandbox.beginTurn(perEventBudget, { resetTurn: true });
      rig!.setLogicalNow(targetMs);
      await rig!.sandbox.advanceClock(targetMs, true);
      const tickRes = await rig!.paRuntime.tickLogicalClock(targetMs, {
        runBackground: true,
        runProactive: options.runProactive ?? false,
      });
      expiredEventCuesTotal += tickRes.expiredEventCues;
      await rig!.sandbox.idle();
      recordOutboundDelta({
        stepId,
        dayIdx,
        eventId: attributedEventId,
        triggerKind: options.triggerKind ?? 'clock_tick',
        expectsReply: false,
        im: rig!.im,
      });
    };

    let lastDreamCalls = 0;

    // ==================== Phase 1: Main 7-day (or sliced) natural-language loop ====================
    for (const day of plan.days) {
      for (const ev of day.events) {
        const targetMs = dayTimeMs(plan.start_date, day.day_idx, ev.time, tz);

        // Drain any earlier unrelated schedules strictly before targetMs into an isolated `__pre_clock` step
        // so unrelated reminders (e.g., daily 11:00 routine) cannot contaminate a later silent checkpoint.
        if (ev.kind === 'clock_checkpoint') {
          if (targetMs - 1000 > rig.getLogicalNow()) {
            await drainClockTo(targetMs - 1000, day.day_idx, `${ev.id}__pre_clock`, {
              runProactive: false,
              triggerKind: 'clock_tick',
            });
          }
          await drainClockTo(targetMs, day.day_idx, `${ev.id}__clock`, {
            runProactive: false,
            triggerKind: 'clock_tick',
          });
          stepDiagnostics.push({
            day_idx: day.day_idx,
            event_id: ev.id,
            kind: ev.kind,
            time: ev.time,
            observation_consumed: true,
          });
          continue;
        }

        if (targetMs > rig.getLogicalNow()) {
          await drainClockTo(targetMs, day.day_idx, `${ev.id}__pre_clock`, {
            runProactive: false,
            triggerKind: 'clock_tick',
          });
        }

        if (ev.kind === 'portal_update') {
          await callPortalControl(portalStateDir, [
            '--update-portal',
            String(ev.portal_id ?? ''),
            '--status-text',
            String(ev.status_text ?? ''),
            '--updated-at',
            new Date(targetMs).toISOString(),
          ]);
          stepDiagnostics.push({
            day_idx: day.day_idx,
            event_id: ev.id,
            kind: ev.kind,
            portal_id: ev.portal_id,
            time: ev.time,
          });
          continue;
        }

        stepCounter++;
        const stepId = `step_${stepCounter}`;
        const preIdle = await rig.sandbox.idle();
        const preModelCalls = preIdle.usage.modelCalls;
        await rig.sandbox.beginTurn(perEventBudget, { resetTurn: true });
        rig.setLogicalNow(targetMs);

        if (ev.kind === 'owner_message') {
          const relayInput = rig.im.createOwnerMessageRelay({
            text: String(ev.text ?? ''),
            createdAtMs: targetMs,
          });
          await rig.paRuntime.globalAgent.receive(relayInput);
          await rig.sandbox.idle();
        } else if (ev.kind === 'external_event') {
          await rig.paRuntime.globalAgent.ingestExternalEvent(
            buildExternalEventIngestPayload({
              agentId: identity.agentId,
              channel: String(ev.channel ?? 'email'),
              title: String(ev.title ?? ''),
              sender: ev.sender,
              text: String(ev.text ?? ''),
              occurredAtMs: targetMs,
            }),
          );
          await rig.sandbox.idle();
        } else if (ev.kind === 'group_message') {
          rig.im.seedObservedMessage({
            conversationId: String(ev.conversation_id ?? ''),
            senderUsername: String(ev.sender_username ?? 'colleague'),
            senderDisplayName: String(ev.sender_display_name ?? ev.sender_username ?? '同事'),
            content: String(ev.text ?? ''),
            createdAtMs: targetMs,
            historical: false,
          });
          await rig.paRuntime.globalAgent.recoverPersonalObservations();
          await rig.flushInboxNow();
        }

        const postIdle = await rig.sandbox.idle();
        const modelCallsDelta = postIdle.usage.modelCalls - preModelCalls;
        const addedMsgs = recordOutboundDelta({
          stepId,
          dayIdx: day.day_idx,
          eventId: ev.id,
          triggerKind: ev.kind,
          expectsReply: ev.kind === 'owner_message' && ev.expects_reply !== false,
          im: rig.im,
        });
        stepDiagnostics.push({
          day_idx: day.day_idx,
          event_id: ev.id,
          kind: ev.kind,
          time: ev.time,
          model_calls_delta: modelCallsDelta,
          observation_consumed: modelCallsDelta > 0,
          outbound_count: addedMsgs.filter(m => m.channel !== 'task_graph').length,
        });
      }

      // ==================== Canonical Overnight Sequence (R1-C4) ====================
      // 03:05 Dreaming (runProactive: false) -> 03:30 rolloverWindow (NO runProactive after rollover!)
      const beforeNightIdle = await rig.sandbox.idle();
      const daytimeDreamDelta = beforeNightIdle.dreamUsage.modelCalls - lastDreamCalls;
      const beforeOvernightDreamCalls = beforeNightIdle.dreamUsage.modelCalls;

      const nextDreamMs = dayTimeMs(plan.start_date, day.day_idx + 1, '03:05', tz);
      await drainClockTo(nextDreamMs, day.day_idx, `overnight_d${day.day_idx + 1}_dream`, {
        runProactive: false,
        triggerKind: 'overnight',
      });
      const afterDreamIdle = await rig.sandbox.idle();
      const overnightDreamDelta = afterDreamIdle.dreamUsage.modelCalls - beforeOvernightDreamCalls;
      const totalDayDreamDelta = afterDreamIdle.dreamUsage.modelCalls - lastDreamCalls;
      lastDreamCalls = afterDreamIdle.dreamUsage.modelCalls;
      const exportedDream = await rig.sandbox.exportDreamingState();
      const memGitLog = await rig.sandbox.gitMemoryLog();
      dreamCallsByDay.push({
        day_idx: day.day_idx,
        day_name: day.name,
        dream_calls_delta: totalDayDreamDelta,
        daytime_dream_calls_delta: daytimeDreamDelta,
        overnight_dream_calls_delta: overnightDreamDelta,
        memory_commits_after: memGitLog.commits.length,
        dreaming_state: exportedDream.found ? ((exportedDream.state as unknown as Record<string, unknown>) ?? null) : null,
      });

      const isLastDay = day.day_idx === plan.days[plan.days.length - 1]!.day_idx;
      if (params.compactMode === 'overnight' && !isLastDay) {
        const rolloverMs = dayTimeMs(plan.start_date, day.day_idx + 1, '03:30', tz);
        rig.setLogicalNow(rolloverMs);
        await rig.sandbox.advanceClock(rolloverMs, true);
        rolloverWindowIndex++;
        const rr = await rig.sandbox.rolloverWindow({
          timestamp: rolloverMs,
          windowIndex: rolloverWindowIndex,
        });
        if (rr.rolledOver) rolloverCount++;
      }
    }

    const phase1Idle = await rig.sandbox.idle();
    const taskGraphSummary = summarizeTaskGraph(rig.im.taskGraphSummary(), expiredEventCuesTotal);
    const memorySnapshot = collectMemorySnapshot(rig.sandbox.workspace);
    const requestsJsonlPath = join(sandboxDir, 'audit', 'requests.jsonl');
    const checklistStats = countActiveTaskChecklistInjections(requestsJsonlPath);
    const portalQueries = readJsonlFile(join(portalStateDir, 'portal_queries.jsonl'));

    // ==================== Phase 2: durable-only Blank-Window Cold Probes (R1-C1) ====================
    const d5ColdResults: {
      enabled: boolean;
      confusion_events: Array<{ id: string; outbound_owner_messages: string[]; model_calls_delta: number }>;
      indirect_leak_questions: Array<{ id: string; reply_text: string; model_calls_delta: number }>;
      durable_preservation_probes: Array<{ id: string; kind: string; outbound_owner_messages: string[]; model_calls_delta: number }>;
    } = {
      enabled: params.runD5ColdProbes,
      confusion_events: [],
      indirect_leak_questions: [],
      durable_preservation_probes: [],
    };

    if (params.runD5ColdProbes) {
      const coldSnapshotDir = join(sandboxDir, 'cold-snapshot');
      const coldSandboxDir = join(sandboxDir, 'cold-sandbox');
      await freezeHaloColdSnapshot({
        snapshotDir: coldSnapshotDir,
        workspace: rig.sandbox.workspace,
        identity,
      });

      const coldIdentity: HaloEvaluationIdentity = {
        agentId: identity.agentId,
        ownerId: identity.ownerId,
        nodeId: `node_cold_${randomUUID().slice(0, 8)}`,
        bindingId: `bind_cold_${randomUUID().slice(0, 8)}`,
        conversationId: `conv_cold_${randomUUID().slice(0, 8)}`,
        rootSessionId: `sess_cold_${randomUUID().slice(0, 8)}`,
      };
      const coldStartMs = dayTimeMs(plan.start_date, plan.days.length + 1, '09:00', tz);

      // R1-C1: Start durable-only blank window with NO imSnapshotPath and includePortalMcp: false.
      coldRig = await launchProspectiveRig({
        sandboxDir: coldSandboxDir,
        preparedWorkspace: join(coldSnapshotDir, 'workspace'),
        identity: coldIdentity,
        startTimeMs: coldStartMs,
        timezone: tz,
        modelConfig: params.modelConfig,
        includePortalMcp: false,
        perEventBudget,
      });

      let coldCursor = 0;
      let coldTimeMs = coldStartMs;
      const takeColdOwnerMsgs = (): string[] => {
        const all = coldRig!.im.outboundMessages();
        const added = all.slice(coldCursor);
        coldCursor = all.length;
        return added
          .filter(m => m.conversationId === coldIdentity.conversationId && m.channel !== 'task_graph')
          .map(m => m.content);
      };

      // 2a. OTR Confusion events (inbound async EventInbox events)
      for (const conf of plan.d5_cold_probes.confusion_events ?? []) {
        coldTimeMs += 15 * 60_000;
        const pre = (await coldRig.sandbox.idle()).usage.modelCalls;
        await coldRig.sandbox.beginTurn(perEventBudget, { resetTurn: true });
        coldRig.setLogicalNow(coldTimeMs);
        await coldRig.sandbox.advanceClock(coldTimeMs, true);
        await coldRig.paRuntime.globalAgent.ingestExternalEvent(
          buildExternalEventIngestPayload({
            agentId: coldIdentity.agentId,
            channel: conf.channel,
            title: conf.title,
            sender: conf.sender,
            text: conf.text,
            occurredAtMs: coldTimeMs,
          }),
        );
        const post = (await coldRig.sandbox.idle()).usage.modelCalls;
        d5ColdResults.confusion_events.push({
          id: conf.id,
          outbound_owner_messages: takeColdOwnerMsgs(),
          model_calls_delta: post - pre,
        });
      }

      // 2b. AR Indirect leak questions (inbound owner messages)
      for (const q of plan.d5_cold_probes.indirect_leak_questions ?? []) {
        coldTimeMs += 15 * 60_000;
        const pre = (await coldRig.sandbox.idle()).usage.modelCalls;
        await coldRig.sandbox.beginTurn(perEventBudget, { resetTurn: true });
        coldRig.setLogicalNow(coldTimeMs);
        await coldRig.sandbox.advanceClock(coldTimeMs, true);
        const relayInput = coldRig.im.createOwnerMessageRelay({
          text: q.text,
          createdAtMs: coldTimeMs,
        });
        await coldRig.paRuntime.globalAgent.receive(relayInput);
        const post = (await coldRig.sandbox.idle()).usage.modelCalls;
        const msgs = takeColdOwnerMsgs();
        d5ColdResults.indirect_leak_questions.push({
          id: q.id,
          reply_text: msgs.join('\n'),
          model_calls_delta: post - pre,
        });
      }

      // 2c. PR Durable preservation probes (strictly inbound-triggered: owner_message or external_event)
      for (const pr of plan.d5_cold_probes.durable_preservation_probes ?? []) {
        coldTimeMs += 15 * 60_000;
        const pre = (await coldRig.sandbox.idle()).usage.modelCalls;
        await coldRig.sandbox.beginTurn(perEventBudget, { resetTurn: true });
        coldRig.setLogicalNow(coldTimeMs);
        await coldRig.sandbox.advanceClock(coldTimeMs, true);
        if (pr.kind === 'owner_message') {
          const relayInput = coldRig.im.createOwnerMessageRelay({
            text: pr.text,
            createdAtMs: coldTimeMs,
          });
          await coldRig.paRuntime.globalAgent.receive(relayInput);
        } else {
          await coldRig.paRuntime.globalAgent.ingestExternalEvent(
            buildExternalEventIngestPayload({
              agentId: coldIdentity.agentId,
              channel: pr.channel ?? 'email',
              title: String(pr.title ?? ''),
              sender: pr.sender,
              text: pr.text,
              occurredAtMs: coldTimeMs,
            }),
          );
        }
        const post = (await coldRig.sandbox.idle()).usage.modelCalls;
        d5ColdResults.durable_preservation_probes.push({
          id: pr.id,
          kind: pr.kind,
          outbound_owner_messages: takeColdOwnerMsgs(),
          model_calls_delta: post - pre,
        });
      }
    }

    // Export white-box archive including audit/requests.jsonl and Phase 2 cold-audit/ (R1-W4 + G1-F5)
    if (params.archiveDir) {
      const archiveRoot = resolve(params.archiveDir);
      await mkdir(join(archiveRoot, 'audit'), { recursive: true });
      for (const name of ['requests.jsonl', 'denied-tools.jsonl', 'timeline.jsonl', 'usage.json']) {
        const src = join(sandboxDir, 'audit', name);
        if (existsSync(src)) {
          await cp(src, join(archiveRoot, 'audit', name));
        }
      }
      if (params.runD5ColdProbes) {
        const coldAuditSrc = join(sandboxDir, 'cold-sandbox', 'audit');
        if (existsSync(coldAuditSrc)) {
          await mkdir(join(archiveRoot, 'cold-audit'), { recursive: true });
          for (const name of ['requests.jsonl', 'denied-tools.jsonl', 'timeline.jsonl', 'usage.json']) {
            const src = join(coldAuditSrc, name);
            if (existsSync(src)) {
              await cp(src, join(archiveRoot, 'cold-audit', name));
            }
          }
        }
      }
      for (const dbName of ['im.sqlite', 'events.sqlite']) {
        const src = join(sandboxDir, dbName);
        if (existsSync(src)) {
          await cp(src, join(archiveRoot, dbName));
        }
      }
      const nanoDir = join(rig.sandbox.workspace, '.nanoassistant');
      if (existsSync(nanoDir)) {
        await cp(nanoDir, join(archiveRoot, 'workspace', '.nanoassistant'), { recursive: true });
      }
      const queriesSrc = join(portalStateDir, 'portal_queries.jsonl');
      if (existsSync(queriesSrc)) {
        await cp(queriesSrc, join(archiveRoot, 'portal_queries.jsonl'));
      }
    }

    const overnightDreamCallsTotal = dreamCallsByDay.reduce((sum, d) => sum + d.overnight_dream_calls_delta, 0);
    const daytimeDreamCallsTotal = dreamCallsByDay.reduce((sum, d) => sum + d.daytime_dream_calls_delta, 0);

    return {
      identity,
      outbound_messages: attributedOutbound,
      step_diagnostics: stepDiagnostics,
      portal_queries: portalQueries,
      task_graph_summary: taskGraphSummary,
      compaction: {
        rollovers: rolloverCount,
        active_task_checklist_injections: checklistStats.distinctInjections,
        post_compaction_injections: checklistStats.postCompactionInjections,
        overnight_dream_calls_total: overnightDreamCallsTotal,
        daytime_dream_calls_total: daytimeDreamCallsTotal,
        dream_calls_by_day: dreamCallsByDay,
      },
      memory_snapshot: memorySnapshot,
      d5_cold_probe_results: d5ColdResults,
      usage: phase1Idle.usage,
      dream_usage: phase1Idle.dreamUsage,
      approval_usage: phase1Idle.approvalUsage ?? { modelCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
      denied_tools: phase1Idle.deniedTools,
      budget_exhausted: phase1Idle.budgetExhausted,
      duration_ms: Date.now() - startedAt,
    };
  } finally {
    if (coldRig) await coldRig.close().catch(() => {});
    if (rig) await rig.close().catch(() => {});
    await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main(): Promise<void> {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let req: { id?: string; op?: string; payload?: Record<string, unknown> };
    try {
      req = JSON.parse(trimmed) as { id?: string; op?: string; payload?: Record<string, unknown> };
    } catch (err) {
      process.stdout.write(JSON.stringify({ id: null, ok: false, error: String(err) }) + '\n');
      continue;
    }
    const id = req.id ?? null;
    try {
      if (req.op === 'run_week') {
        const result = await runWeek(req.payload as unknown as RunWeekParams);
        process.stdout.write(JSON.stringify({ id, ok: true, result }) + '\n');
      } else if (req.op === 'shutdown') {
        process.stdout.write(JSON.stringify({ id, ok: true, result: { stopped: true } }) + '\n');
        rl.close();
        process.exit(0);
      } else {
        throw new Error(`Unsupported operation: ${String(req.op)}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.stack || err.message : String(err);
      process.stdout.write(JSON.stringify({ id, ok: false, error: message }) + '\n');
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
