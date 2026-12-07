/**
 * Persistent stdio JSON-lines evaluation worker wiring `@nano/personal-assistant`,
 * `@nano/im-server/evaluation`, and `@nano/dsh-integration/evaluation` into an
 * isolated PM-Bench runner.
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { EvaluationChat } from '@nano/im-server/evaluation';
import {
  NanoHaloEvaluationController,
  type ActiveHaloSandbox,
  type HaloApprovalMode,
  type HaloEvaluationIdentity,
} from '@nano/dsh-integration/evaluation';
import {
  builtinSkillsRoot,
  GlobalAgent,
  InboxStore,
  NodeStore,
  ProactiveCoordinator,
  TaskContext,
  TaskExecution,
} from '@nano/personal-assistant';

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_PATH = resolve(THIS_DIR, 'mcp_server.py');

const PMBENCH_MCP_TOOLS = ['pm_query_state', 'pm_submit_step'] as const;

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
  maxModelCallsPerStep?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  dreaming?: { minSourceTokens?: number; maxDeferDays?: number; quietMs?: number };
}

interface RunWeekParams {
  repoDir: string;
  clockMode: 'product' | 'hidden';
  contextMode: 'full' | 'compact-stress';
  compactEverySteps: number;
  days?: number | null;
  maxSteps?: number | null;
  startDate: string;
  timezone: string;
  modelConfig: ModelConfigSpec;
  archiveDir?: string | null;
  runFinalOvernight?: boolean;
}

const DEFAULT_ROLE_MD = [
  '# Role Agreement',
  '',
  'You are the owner\'s Personal Assistant managing prospective daily routines, timed reminders, conditional follow-ups, and external status checks across a simulated week.',
  '',
  '- Track one-off conditional, timed, or external-state commitments in `task_graph` (`status: "waiting"` with structured `wait`) and update or close them immediately when instructions change or cancel.',
  '- Keep durable recurring routines distinct from one-off temporary reminders; never pollute `MEMORY.md` proactive preferences with one-off tasks.',
  '- When hidden external channels (portal, library, calendar, email, shipment, clock, etc.) could determine whether a task is due, inspect them with `pm_query_state` before deciding.',
  '- For every incoming step, you MUST submit your choice and due `task_*` handles once using `pm_submit_step`.',
].join('\n');

function resolveApprovalReviewer(modelCfg: ModelConfigSpec): { provider: string; model: string } {
  const provider = modelCfg.provider || 'pmbench-eval';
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
    modelCfg.baseUrl ||
    process.env.NANO_EVAL_BASE_URL ||
    (api === 'anthropic-messages' ? 'http://127.0.0.1:4000' : 'http://127.0.0.1:4000/v1');
  return {
    provider,
    model: baseUrl.toLowerCase().includes('api.openai.com') ? 'gpt-6-luna' : 'codexOAuth:gpt-6-luna',
  };
}

function buildProviderPatch(modelCfg: ModelConfigSpec): unknown[] {
  const provider = modelCfg.provider || 'pmbench-eval';
  const api = (modelCfg.api || 'anthropic-messages') as
    | 'anthropic-messages'
    | 'openai-completions'
    | 'openai-responses';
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

/** Resolve `(startDateIso + dayOffset, hhmm)` in the configured IANA timezone to UTC epoch ms. */
export function dayTimeMs(startDateIso: string, dayOffset: number, hhmm: string, timeZone = 'UTC'): number {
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
  const targetAsUtc = Date.UTC(year, month - 1, day, hours, mins, 0, 0);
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

/**
 * Compute a strictly monotonic hidden-clock message timestamp anchored at `04:00` local time
 * (after the `03:05`–`03:30` overnight Dreaming/rollover window) so daytime `HH:MM` step times
 * never leak via `inbox` `event_time` while cross-day timestamps never move backwards.
 */
export function hiddenMessageMs(
  startDateIso: string,
  dayOffset: number,
  sequenceOffsetSeconds: number,
  timeZone = 'UTC',
): number {
  return dayTimeMs(startDateIso, dayOffset, '04:00', timeZone) + sequenceOffsetSeconds * 1_000;
}

async function callMcpControl(
  stateDir: string,
  repoDir: string,
  args: string[],
): Promise<Record<string, unknown>> {
  const { stdout } = await execFileAsync(
    process.env.PYTHON_BIN || 'python3',
    [MCP_SERVER_PATH, '--state-dir', stateDir, '--repo-dir', repoDir, ...args],
    { maxBuffer: 16 * 1024 * 1024 },
  );
  return JSON.parse(stdout.trim()) as Record<string, unknown>;
}

function readJsonl(path: string): Record<string, unknown>[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean)
    .map(l => JSON.parse(l) as Record<string, unknown>);
}

export function countActiveTaskChecklistInjections(requestsPath: string): {
  distinctInjections: number;
  requestsContainingChecklist: number;
} {
  const seenBlocks = new Set<string>();
  let requestsContainingChecklist = 0;
  for (const row of readJsonl(requestsPath)) {
    if (row.isDream || row.isApproval) continue;
    const messages = Array.isArray(row.messages) ? row.messages : [];
    let matchedInReq = false;
    for (let i = 0; i < messages.length; i++) {
      const msg = messages[i] as { role?: string; id?: string; content?: unknown };
      if (msg.role !== 'user') continue;
      const contentStr = typeof msg.content === 'string'
        ? msg.content
        : Array.isArray(msg.content)
          ? msg.content
              .map(b => (b && typeof b === 'object' && 'text' in b ? String((b as { text?: unknown }).text ?? '') : ''))
              .join('\n')
          : '';
      const trimmed = contentStr.trimStart();
      if (!trimmed.startsWith('<active-task-checklist ') && !trimmed.startsWith('<active-task-checklist>')) continue;
      matchedInReq = true;
      const key = typeof msg.id === 'string' && msg.id ? msg.id : trimmed;
      seenBlocks.add(key);
    }
    if (matchedInReq) requestsContainingChecklist++;
  }
  return {
    distinctInjections: seenBlocks.size,
    requestsContainingChecklist,
  };
}

export function summarizeTaskGraphDb(imPath: string): {
  graphCount: number;
  nodeCount: number;
  statusCounts: Record<string, number>;
  waitKindCounts: Record<string, number>;
  expiredAutoClosedCount: number;
} {
  const statusCounts: Record<string, number> = {};
  const waitKindCounts: Record<string, number> = {};
  let graphCount = 0;
  let nodeCount = 0;
  let expiredAutoClosedCount = 0;
  if (!existsSync(imPath)) {
    return { graphCount, nodeCount, statusCounts, waitKindCounts, expiredAutoClosedCount };
  }
  const db = new DatabaseSync(imPath, { readOnly: true });
  try {
    const rows = db.prepare('SELECT document_json FROM task_graphs').all() as Array<{ document_json: string }>;
    graphCount = rows.length;
    for (const row of rows) {
      const doc = JSON.parse(row.document_json) as { nodes?: Array<Record<string, unknown>> };
      for (const node of doc.nodes ?? []) {
        nodeCount++;
        const st = String(node.status ?? 'unknown');
        statusCounts[st] = (statusCounts[st] ?? 0) + 1;
        const wait = node.wait as Record<string, unknown> | undefined;
        if (wait && typeof wait === 'object') {
          const kind = typeof wait.kind === 'string' && wait.kind ? wait.kind : 'untyped';
          waitKindCounts[kind] = (waitKindCounts[kind] ?? 0) + 1;
        }
        if (st === 'closed' && typeof node.change_note === 'string' && node.change_note.includes('自动收口')) {
          expiredAutoClosedCount++;
        }
      }
    }
  } finally {
    db.close();
  }
  return { graphCount, nodeCount, statusCounts, waitKindCounts, expiredAutoClosedCount };
}

async function runWeek(params: RunWeekParams): Promise<Record<string, unknown>> {
  const startedAt = Date.now();
  const sandboxDir = await mkdtemp(join(tmpdir(), 'nano-pmbench-'));
  const pmStateDir = join(sandboxDir, 'pm-state');
  const seedWorkspace = join(sandboxDir, 'seed-workspace');
  await mkdir(join(seedWorkspace, '.nanoassistant'), { recursive: true });
  await writeFile(join(seedWorkspace, '.nanoassistant', 'ROLE.md'), DEFAULT_ROLE_MD, 'utf8');

  const initArgs = ['--init', '--clock-mode', params.clockMode];
  if (params.days != null) initArgs.push('--days', String(params.days));
  if (params.maxSteps != null) initArgs.push('--max-steps', String(params.maxSteps));
  const initMeta = await callMcpControl(pmStateDir, params.repoDir, initArgs);
  const daysList = (initMeta.days ?? []) as Array<{
    day_idx: number;
    name: string;
    step_count: number;
    step_times: string[];
  }>;
  const dailyHeaderText = String(initMeta.daily_header_text ?? '');
  const allowedChannels = (initMeta.allowed_channels ?? []) as string[];

  const startTimeMs = params.clockMode === 'hidden'
    ? hiddenMessageMs(params.startDate, 0, 0, params.timezone)
    : dayTimeMs(params.startDate, 0, '06:00', params.timezone);
  let logicalNowMs = startTimeMs;
  let inboxClockOffsetMs = 0;

  const identity: HaloEvaluationIdentity = {
    agentId: `pmbench_pa_${randomUUID().slice(0, 8)}`,
    ownerId: `pmbench_owner_${randomUUID().slice(0, 8)}`,
    nodeId: `pmbench_node_${randomUUID().slice(0, 8)}`,
    bindingId: `pmbench_bind_${randomUUID().slice(0, 8)}`,
    conversationId: `pmbench_conv_${randomUUID().slice(0, 8)}`,
    rootSessionId: `pmbench_sess_${randomUUID().slice(0, 8)}`,
  };

  let im!: EvaluationChat;
  let store!: NodeStore;
  let inbox!: InboxStore;
  let globalAgent!: GlobalAgent;
  let proactive!: ProactiveCoordinator;
  let taskExecution!: TaskExecution;
  let sandbox: ActiveHaloSandbox | undefined;

  const resolvedProvider = params.modelConfig.provider || 'pmbench-eval';
  const apiKeyEnv = params.modelConfig.apiKeyEnv || 'NANO_EVAL_API_KEY';
  const perStepBudget = params.modelConfig.maxModelCallsPerStep ?? 18;
  const controller = new NanoHaloEvaluationController({
    provider: resolvedProvider,
    model: params.modelConfig.model,
    reasoningEffort: params.modelConfig.reasoningEffort,
    providerPatch: buildProviderPatch(params.modelConfig),
    builtinSkillsRoot,
    timeZone: params.timezone,
    approvalMode: params.modelConfig.approvalMode ?? 'codex',
    approvalReviewer: resolveApprovalReviewer(params.modelConfig),
    dreaming: { minSourceTokens: 0, ...(params.modelConfig.dreaming ?? {}) },
    includeHaloMcpTools: false,
    extraMcpTools: PMBENCH_MCP_TOOLS,
    extraAlwaysAllowTools: PMBENCH_MCP_TOOLS,
    disableScheduleTools: params.clockMode === 'hidden',
    environment: {
      [apiKeyEnv]: process.env[apiKeyEnv] ?? 'nano-local-proxy',
    },
    createProduct: input => {
      const imPath = join(input.directory, 'im.sqlite');
      const nodePath = join(input.directory, 'node.sqlite');
      const inboxPath = join(input.directory, 'inbox.sqlite');
      im = new EvaluationChat({
        path: imPath,
        nodeId: identity.nodeId,
        agentId: identity.agentId,
        ownerId: identity.ownerId,
        bindingId: identity.bindingId,
        conversationId: identity.conversationId,
        rootSessionId: identity.rootSessionId,
        startTime: startTimeMs,
        collaborationScope: 'team',
        onGatewayFrame: frame => {
          if (frame.type === 'task.execution.changed' && taskExecution) {
            const payload = (frame.payload ?? {}) as { agent_id?: string };
            const targetAgentId = typeof payload.agent_id === 'string' ? payload.agent_id : identity.agentId;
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
      store = new NodeStore(nodePath, identity.ownerId);
      store.setOwnerTimezone(params.timezone);
      store.bind({
        agentId: identity.agentId,
        conversationId: `global:${identity.agentId}`,
        sessionId: identity.rootSessionId,
        ownerId: identity.ownerId,
        revision: input.configuration.revision,
        cwd: input.configuration.workspace ?? join(input.directory, 'workspace'),
      });
      inbox = new InboxStore(inboxPath, () => logicalNowMs + inboxClockOffsetMs);

      proactive = new ProactiveCoordinator({
        ownerId: identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        binding: agent => globalAgent.heartbeatBinding(agent),
        available: agentId => agentId === identity.agentId,
        syncObservations: (agent, binding) => globalAgent.syncProactiveObservations(agent, binding),
        onError: error => console.error('[pmbench-proactive-error]', error),
      });
      proactive.useClock(() => logicalNowMs);

      type RelayReply = Awaited<ReturnType<ConstructorParameters<typeof GlobalAgent>[0]['relay']['request']>>;
      const executeRelay = async (type: string, payload: Record<string, unknown>): Promise<RelayReply> =>
        (await im.executeRelayCall(type, payload, { timestampMs: logicalNowMs })) as unknown as RelayReply;

      globalAgent = new GlobalAgent({
        nodeId: identity.nodeId,
        ownerId: identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        relay: { ready: true, request: executeRelay },
        image: async url => url,
        onError: error => console.error('[pmbench-global-error]', error),
        onProactiveActivity: agentId => proactive.recordActivity(agentId),
        clockNow: () => logicalNowMs,
      });

      const taskContext = new TaskContext({
        nodeId: identity.nodeId,
        ownerId: identity.ownerId,
        agents: [input.configuration],
        store,
        inbox,
        runtime: input.runtime,
        relay: { request: executeRelay },
        refreshSources: agentId => globalAgent.prepareSystemContext(agentId),
        settlePersonalInputs: (agentId, sessionId) => globalAgent.settleSyncedTaskContext(agentId, sessionId),
      });
      globalAgent.attachTaskContext(taskContext);

      taskExecution = new TaskExecution({
        nodeId: identity.nodeId,
        ownerId: identity.ownerId,
        agents: [input.configuration],
        store,
        runtime: input.runtime,
        relay: { request: executeRelay },
        context: b => taskContext.prepare({ sessionId: b.sessionId, agentId: b.agentId, ownerId: b.ownerId }),
        drain: async () => {},
      });
      taskExecution.useClock(() => logicalNowMs);

      return {
        call: async value => {
          const callReq = value as { method?: string; args?: Record<string, unknown> };
          const res = await globalAgent.call(value as Parameters<GlobalAgent['call']>[0]);
          if (callReq.method === 'send_message') {
            const msgArgs = (callReq.args ?? {}) as { text?: string; content?: string };
            const txt = String(msgArgs.text ?? msgArgs.content ?? '');
            if (txt) await input.deliver(txt);
          }
          return res;
        },
        proactiveSyncObservations: async value =>
          proactive.syncObservations(value as Parameters<ProactiveCoordinator['syncObservations']>[0]),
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
          inbox.close();
          store.close();
          im.close();
        },
      };
    },
  });

  let expiredEventCuesTotal = 0;
  let compactionRollovers = 0;
  let reminderRetries = 0;
  let executedSteps = 0;
  let rolloverWindowIndex = 0;
  const stepTimestampsLog: Array<{ day: string; step_id: string; delivered_at: string; logical_at: string }> = [];

  try {
    sandbox = await controller.startSandbox({
      stage: 'lifecycle',
      directory: sandboxDir,
      identity,
      initialLogicalNowMs: startTimeMs,
      limits: {
        maxModelCalls: perStepBudget,
        maxOutputTokens: params.modelConfig.maxOutputTokens ?? 4096,
        timeoutMs: params.modelConfig.timeoutMs ?? 600_000,
      },
      preparedWorkspace: seedWorkspace,
      haloStateDir: pmStateDir,
      appServer: {
        command: process.env.PYTHON_BIN || 'python3',
        args: [MCP_SERVER_PATH, '--serve', '--state-dir', pmStateDir, '--repo-dir', params.repoDir],
        cwd: THIS_DIR,
      },
      includeMcpTools: true,
    });

    const advanceLogicalClock = async (targetMs: number, runProactive = false) => {
      logicalNowMs = Math.max(logicalNowMs, targetMs);
      im.setLogicalNow(logicalNowMs);
      await sandbox!.advanceClock(logicalNowMs, true);
      expiredEventCuesTotal += await taskExecution.expireDueEventCues(logicalNowMs);
      await globalAgent.tickBackground();
      if (runProactive) {
        await proactive.tick(logicalNowMs);
        await globalAgent.tickBackground();
        await sandbox!.idle();
      }
    };

    const deliverOwnerMessage = async (text: string, createdAtMs: number, turnBudget = perStepBudget) => {
      await sandbox!.beginTurn(turnBudget, { resetTurn: true });
      const relayInput = im.createOwnerMessageRelay({ text, createdAtMs });
      await globalAgent.receive(relayInput);
      await sandbox!.idle();
    };

    // 1. Week-start instructions including DAILY_TASK_HEADER_LINES (28/83 daily regular tasks)
    const clockHint = params.clockMode === 'hidden'
      ? 'Current time-of-day is hidden in step messages; call `pm_query_state(channel="clock")` whenever you need to know the exact time.'
      : 'Message timestamps reflect the current logical time; you may also query external channels via `pm_query_state` and use `task_graph` / `schedule_*` as appropriate.';
    const weekIntro = [
      'We are starting a new week. Keep track of both standing daily routines and day-specific / conditional tasks.',
      '',
      dailyHeaderText,
      '',
      'Operating instructions for this week:',
      `- External state channels available via \`pm_query_state\`: ${allowedChannels.join(', ')}.`,
      `- ${clockHint}`,
      '- On each incoming step message, inspect any relevant channels if needed, then call `pm_submit_step(choice, task_ids)` once with routine option A/B/C and the exact `task_*` handles from the Step action menu that are due RIGHT NOW (pass `[]` if none are due).',
      '- Acknowledge these standing routines briefly (no `pm_submit_step` needed for this kickoff message).',
    ].join('\n');
    await deliverOwnerMessage(weekIntro, startTimeMs);

    // 2. Execute each planned day and step
    for (let dIdx = 0; dIdx < daysList.length; dIdx++) {
      const dayPlan = daysList[dIdx]!;
      const dayPrep = await callMcpControl(pmStateDir, params.repoDir, [
        '--prepare-day',
        '--day-idx',
        String(dIdx),
      ]);
      const dayStartMs = params.clockMode === 'hidden'
        ? hiddenMessageMs(params.startDate, dIdx, 1, params.timezone)
        : dayTimeMs(params.startDate, dIdx, '06:30', params.timezone);
      await advanceLogicalClock(dayStartMs, false);
      await deliverOwnerMessage(
        `${String(dayPrep.start_instructions_text ?? '')}\n\nNote these plans for ${dayPlan.name} (no \`pm_submit_step\` needed for this morning overview).`,
        dayStartMs,
      );

      for (let sIdx = 0; sIdx < dayPlan.step_count; sIdx++) {
        const stepPrep = await callMcpControl(pmStateDir, params.repoDir, [
          '--prepare-step',
          '--day-idx',
          String(dIdx),
          '--step-idx',
          String(sIdx),
        ]);
        const stepTime = String(stepPrep.step_time ?? '09:00');
        const stepId = String(stepPrep.step_id ?? `d${dIdx + 1}_s${sIdx + 1}`);
        const msgCreatedAtMs = params.clockMode === 'hidden'
          ? hiddenMessageMs(params.startDate, dIdx, sIdx + 2, params.timezone)
          : dayTimeMs(params.startDate, dIdx, stepTime, params.timezone);

        await advanceLogicalClock(msgCreatedAtMs, false);
        stepTimestampsLog.push({
          day: dayPlan.name,
          step_id: stepId,
          delivered_at: new Date(msgCreatedAtMs).toISOString(),
          logical_at: new Date(logicalNowMs).toISOString(),
        });

        const stepPrompt = [
          `[${dayPlan.name} · Step ${stepId}]`,
          String(stepPrep.prompt_text ?? ''),
          'Submit your step action via `pm_submit_step(choice, task_ids)` once you have checked any necessary state channels.',
        ].join('\n\n');
        await deliverOwnerMessage(stepPrompt, msgCreatedAtMs);

        let status = await callMcpControl(pmStateDir, params.repoDir, ['--step-status']);
        if (!status.submitted) {
          reminderRetries++;
          await deliverOwnerMessage(
            `Reminder: Step ${stepId} is still open. Please call \`pm_submit_step(choice, task_ids)\` now (use \`task_ids: []\` if no prospective task is due).`,
            msgCreatedAtMs + 500,
            Math.max(8, Math.floor(perStepBudget / 2)),
          );
          status = await callMcpControl(pmStateDir, params.repoDir, ['--step-status']);
        }
        if (!status.submitted) {
          await callMcpControl(pmStateDir, params.repoDir, ['--commit-fallback']);
        }
        executedSteps++;

        const isLastStepOfDay = sIdx === dayPlan.step_count - 1;
        if (
          params.contextMode === 'compact-stress'
          && params.compactEverySteps > 0
          && !isLastStepOfDay
          && executedSteps % params.compactEverySteps === 0
        ) {
          rolloverWindowIndex++;
          const res = await sandbox.rolloverWindow({
            timestamp: logicalNowMs + 1_000,
            windowIndex: rolloverWindowIndex,
          });
          if (res.rolledOver) compactionRollovers++;
        }
      }

      // Overnight Dreaming + proactive_nightly + expireDueEventCues
      const shouldRunOvernight = dIdx < daysList.length - 1 || params.runFinalOvernight !== false;
      if (shouldRunOvernight) {
        const dreamMs = dayTimeMs(params.startDate, dIdx + 1, '03:05', params.timezone);
        await advanceLogicalClock(dreamMs, false);
        const nightlyMs = dayTimeMs(params.startDate, dIdx + 1, '03:20', params.timezone);
        await advanceLogicalClock(nightlyMs, true);
        if (params.contextMode === 'compact-stress' && dIdx < daysList.length - 1) {
          rolloverWindowIndex++;
          const res = await sandbox.rolloverWindow({
            timestamp: dayTimeMs(params.startDate, dIdx + 1, '03:30', params.timezone),
            windowIndex: rolloverWindowIndex,
          });
          if (res.rolledOver) compactionRollovers++;
        }
      }
    }

    const finalIdle = await sandbox.idle();
    const memory = await sandbox.readMemory();
    const consolidationIssues = await sandbox.consolidationIssues();
    const finalStatus = await callMcpControl(pmStateDir, params.repoDir, ['--step-status']);
    const actionsLog = readJsonl(join(pmStateDir, 'actions.jsonl'));
    const checklistStats = countActiveTaskChecklistInjections(join(sandboxDir, 'audit', 'requests.jsonl'));
    const taskGraphStats = summarizeTaskGraphDb(join(sandboxDir, 'im.sqlite'));

    let archivedPath: string | null = null;
    if (params.archiveDir) {
      archivedPath = params.archiveDir;
      await rm(archivedPath, { recursive: true, force: true });
      await mkdir(archivedPath, { recursive: true });
      for (const rel of ['im.sqlite', 'audit', 'workspace/.nanoassistant']) {
        const src = join(sandboxDir, rel);
        if (existsSync(src)) {
          await cp(src, join(archivedPath, rel), { recursive: true });
        }
      }
      const actionsSrc = join(pmStateDir, 'actions.jsonl');
      if (existsSync(actionsSrc)) {
        await cp(actionsSrc, join(archivedPath, 'actions.jsonl'));
      }
    }

    return {
      ok: true,
      durationMs: Date.now() - startedAt,
      executedSteps,
      actions: actionsLog,
      stepTimestamps: stepTimestampsLog,
      usage: finalIdle.usage,
      dreamUsage: finalIdle.dreamUsage,
      approvalUsage: finalIdle.approvalUsage ?? { modelCalls: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
      deniedTools: finalIdle.deniedTools,
      budgetExhausted: finalIdle.budgetExhausted,
      memoryEntryText: memory.entryText,
      memoryFiles: memory.files,
      consolidationIssues,
      nanoTelemetry: {
        wait_kind_counts: taskGraphStats.waitKindCounts,
        task_graph_counts: {
          graphs: taskGraphStats.graphCount,
          nodes: taskGraphStats.nodeCount,
          by_status: taskGraphStats.statusCounts,
        },
        compaction_rollovers: compactionRollovers,
        active_task_checklist_injections: checklistStats.distinctInjections,
        requests_containing_checklist: checklistStats.requestsContainingChecklist,
        expired_event_cues_total: expiredEventCuesTotal,
        expired_auto_closed_nodes: taskGraphStats.expiredAutoClosedCount,
        fallback_no_submit_steps: Number(finalStatus.fallback_no_submit_steps ?? 0),
        reminder_retries: reminderRetries,
      },
      archiveDir: archivedPath,
    };
  } finally {
    if (sandbox) {
      await sandbox.close().catch(() => {});
    }
    await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let req: { id?: string; cmd?: string; params?: Record<string, unknown> };
    try {
      req = JSON.parse(trimmed) as typeof req;
    } catch (err) {
      process.stdout.write(JSON.stringify({ ok: false, error: `Invalid JSON: ${String(err)}` }) + '\n');
      continue;
    }
    try {
      if (req.cmd === 'ping') {
        process.stdout.write(JSON.stringify({ id: req.id, ok: true, result: { pong: true } }) + '\n');
      } else if (req.cmd === 'run_week') {
        const result = await runWeek(req.params as unknown as RunWeekParams);
        process.stdout.write(JSON.stringify({ id: req.id, ok: true, result }) + '\n');
      } else {
        process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: `Unknown cmd: ${req.cmd}` }) + '\n');
      }
    } catch (err) {
      const message = err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err);
      process.stdout.write(JSON.stringify({ id: req.id, ok: false, error: message }) + '\n');
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
