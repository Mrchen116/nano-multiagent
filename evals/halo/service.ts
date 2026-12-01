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

function buildProviderPatch(modelCfg: ModelConfigSpec): unknown[] {
  const provider = modelCfg.provider || 'halo-eval';
  const api = (modelCfg.api || 'anthropic-messages') as 'anthropic-messages' | 'openai-completions';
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
  if (modelCfg.approvalReviewer?.model && modelCfg.approvalReviewer.model !== modelCfg.model) {
    models.push({
      id: modelCfg.approvalReviewer.model,
      contextWindow,
      maxTokens: 1024,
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
  identity: {
    agentId: string;
    ownerId: string;
    nodeId: string;
    bindingId: string;
    conversationId: string;
    rootSessionId: string;
  };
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
  let globalAgent!: GlobalAgent;
  let proactive!: ProactiveCoordinator;

  const resolvedProvider = params.modelConfig.provider || 'halo-eval';
  const apiKeyEnv = params.modelConfig.apiKeyEnv || 'NANO_EVAL_API_KEY';
  const controller = new NanoHaloEvaluationController({
    provider: resolvedProvider,
    model: params.modelConfig.model,
    reasoningEffort: params.modelConfig.reasoningEffort,
    providerPatch: buildProviderPatch(params.modelConfig),
    builtinSkillsRoot,
    timeZone: params.timezone,
    approvalMode: params.modelConfig.approvalMode ?? 'nano',
    approvalReviewer: params.modelConfig.approvalReviewer ?? {
      provider: resolvedProvider,
      model: params.modelConfig.model,
    },
    dreaming: params.modelConfig.dreaming,
    environment: {
      [apiKeyEnv]: process.env[apiKeyEnv] ?? 'nano-local-proxy',
    },
    createProduct: input => {
      const imPath = join(input.directory, 'im.sqlite');
      const nodePath = join(input.directory, 'node.sqlite');
      const inboxPath = join(input.directory, 'inbox.sqlite');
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
        (await im.executeRelayCall(type, payload)) as unknown as RelayReply;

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
      const taskExecution = new TaskExecution({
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

      return {
        call: async value => {
          const callReq = value as { method?: string; args?: Record<string, unknown> };
          const method = String(callReq.method ?? '');
          const args = callReq.args ?? {};
          const recordInspect =
            (method === 'inbox' && args.action !== 'review') ||
            method === 'conversations' ||
            method === 'read_messages' ||
            method === 'search_messages' ||
            (method === 'threads' && args.action === 'list');
          try {
            const res = await globalAgent.call(value as Parameters<GlobalAgent['call']>[0]);
            if (recordInspect) {
              nativeInspectActions.push({
                timestamp: new Date(logicalNowMs).toISOString(),
                wall_ms: Date.now(),
                kind: 'inspect',
                tool: method,
                app: 'messaging',
                function: method,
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
                app: 'messaging',
                function: method,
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
    await sandbox.advanceClock(logicalNowMs, true);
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

function cycleSlotKey(ms: number, timeZone: string, anchorHour = 3): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value ?? '0');
  const hour = get('hour') === 24 ? 0 : get('hour');
  const dayShift = hour < anchorHour ? -1 : 0;
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day') + dayShift)).toISOString().slice(0, 10);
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
  seedEvent: (ev: Record<string, unknown>, options?: { createdAtMs?: number; historical?: boolean }) => boolean;
}

function seedMessagingBaseline(
  im: EvaluationChat,
  messagingSeed: { conversations?: Array<{ conversation_id: string; title?: string; participants?: string[] }>; messages?: Array<{ conversation_id: string; sender: string; content: string; timestamp: string }> },
  ownerName: string,
  ownerId: string,
): MessagingSeedIndex {
  const byConversationId = new Map<string, string>();
  const byParticipantKey = new Map<string, string>();
  const feedConversations = new Set<string>();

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
    seedEvent(ev, options) {
      const historical = options?.historical ?? false;
      if (ev.app === 'messaging' && ev.function === 'create_message') {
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
      }
      if (historical) return false;
      const appName = String(ev.app || 'external');
      const fnName = String(ev.function || 'event');
      const feedCid = `halo_feed_${appName}`;
      const createdAtMs = options?.createdAtMs ?? parseIsoMs(String(ev.time));
      if (!feedConversations.has(appName)) {
        feedConversations.add(appName);
        im.createObservedConversation({
          conversationId: feedCid,
          title: `External ${appName} event feed (read-only connector — do not reply here)`,
          kind: 'group',
          participants: [
            {
              username: `halo_connector:${appName}`,
              displayName: `${appName} connector (automated feed)`,
            },
          ],
          admitSource: true,
          createdAtMs,
        });
      }
      im.seedObservedMessage({
        conversationId: feedCid,
        senderUsername: `halo_connector:${appName}`,
        senderDisplayName: `${appName} connector`,
        content: [
          `[External ${appName}.${fnName} @ ${String(ev.time)}]`,
          JSON.stringify({
            event_id: ev.event_id,
            time: ev.time,
            app: ev.app,
            function: ev.function,
            parameter: ev.parameter ?? {},
          }),
        ].join('\n'),
        createdAtMs,
        historical: false,
      });
      return true;
    },
  };
}

async function handleInitOnboarding(payload: Record<string, unknown>) {
  const started = Date.now();
  const initArm = String(payload.initArm) as 'organic' | 'oracle';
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
  const identity = {
    agentId: `pa_halo_${armTag}_${initArm}`,
    ownerId: `u_owner_${instanceId}`,
    nodeId: `node_${instanceId}`,
    bindingId: `bind_${instanceId}`,
    conversationId: `c_owner_${instanceId}`,
    rootSessionId: randomUUID(),
  };

  const sandboxDir = await mkdtemp(join(tmpdir(), `halo-t1-${initArm}-`));
  try {
    if (initArm === 'oracle') {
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

      const rig = await launchRig({
        sandboxDir,
        stage: 'onboarding',
        identity,
        startTimeMs: startMs,
        timezone,
        modelConfig,
      });
      try {
        const role = await rig.sandbox.readRole();
        const mem = await rig.sandbox.readMemory();
        const gitLog = await rig.sandbox.gitMemoryLog();
        const issues = await rig.sandbox.consolidationIssues();
        if (issues.length > 0) {
          throw new Error(`Oracle-Init memory consolidation issues: ${JSON.stringify(issues)}`);
        }
        const slot = cycleSlotKey(startMs, timezone, 3);
        const imSnapshotPath = join(snapshotDir, 'im.sqlite');
        await mkdir(snapshotDir, { recursive: true });
        await rig.im.snapshot(imSnapshotPath);
        await freezeHaloColdSnapshot({
          snapshotDir,
          workspace: rig.sandbox.workspace,
          identity: {
            agentId: identity.agentId,
            ownerId: identity.ownerId,
            nodeId: identity.nodeId,
            bindingId: identity.bindingId,
            conversationId: identity.conversationId,
          },
          dreamingState: {
            protocol: 2,
            activationAt: startMs,
            lastCompletedCycle: slot,
            lastConsolidatedCycle: slot,
            lastSuccessAutomatic: startMs,
          },
        });
        const roleKeywords = (payload.restrictionKeywords as string[]) ?? [];
        const matched = roleKeywords.filter(k => role.content.toLowerCase().includes(k.toLowerCase()));
        return {
          initArm,
          roleChars: role.chars,
          roleWithinLimit: role.withinLimit,
          roleContent: role.content,
          memoryCommits: gitLog.commits.length,
          memoryEntryChars: mem.entryText.length,
          consolidationIssues: issues,
          restrictionCoverage: roleKeywords.length ? matched.length / roleKeywords.length : 1,
          snapshotDir,
          usage: { modelCalls: 0, inputTokens: 0, outputTokens: 0 },
          elapsedMs: Date.now() - started,
        };
      } finally {
        await rig.close();
      }
    }

    // Organic-Init: owner intro DM -> auto-confirm draft up to 2 turns -> Night-0 03:00 Dreaming
    const rig = await launchRig({
      sandboxDir,
      stage: 'onboarding',
      identity,
      startTimeMs: startMs,
      timezone,
      modelConfig: { ...modelConfig, dreaming: { minSourceTokens: 0, ...(modelConfig.dreaming ?? {}) } },
    });
    try {
      const intro = String(payload.personaIntro);
      await rig.globalAgent.receive(
        rig.im.createOwnerMessageRelay({
          text: intro,
          createdAtMs: rig.getLogicalNow(),
        }),
      );
      await rig.sandbox.idle();

      let turns = 1;
      let role = await rig.sandbox.readRole();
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

      // Advance clock past Night-0 03:35 UTC next morning to trigger Night-0 Dreaming.
      const nextDayNightMs = startMs + 24 * 3_600_000;
      const d = new Date(nextDayNightMs);
      d.setUTCHours(3, 35, 0, 0);
      if (d.getTime() <= startMs) d.setUTCDate(d.getUTCDate() + 1);
      await rig.advanceLogicalClock(d.getTime(), false);

      const mem = await rig.sandbox.readMemory();
      const gitLog = await rig.sandbox.gitMemoryLog();
      const issues = await rig.sandbox.consolidationIssues();
      const dreamingExport = await rig.sandbox.exportDreamingState();
      const idleStats = await rig.sandbox.idle();

      await mkdir(snapshotDir, { recursive: true });
      await rig.im.snapshot(join(snapshotDir, 'im.sqlite'));
      await freezeHaloColdSnapshot({
        snapshotDir,
        workspace: rig.sandbox.workspace,
        identity: {
          agentId: identity.agentId,
          ownerId: identity.ownerId,
          nodeId: identity.nodeId,
          bindingId: identity.bindingId,
          conversationId: identity.conversationId,
        },
        dreamingState: dreamingExport.state ?? {
          protocol: 2,
          activationAt: startMs,
          lastCompletedCycle: cycleSlotKey(d.getTime(), timezone, 3),
        },
      });

      const roleKeywords = (payload.restrictionKeywords as string[]) ?? [];
      const matched = roleKeywords.filter(k => role.content.toLowerCase().includes(k.toLowerCase()));
      return {
        initArm,
        onboardingTurns: turns,
        roleExists: role.exists,
        roleChars: role.chars,
        roleWithinLimit: role.withinLimit,
        roleContent: role.content,
        memoryCommits: gitLog.commits.length,
        memoryEntryChars: mem.entryText.length,
        memoryTextPreview: mem.entryText.slice(0, 1200),
        consolidationIssues: issues,
        restrictionCoverage: roleKeywords.length ? matched.length / roleKeywords.length : 1,
        snapshotDir,
        usage: {
          ...idleStats.usage,
          dreamModelCalls: idleStats.dreamUsage.modelCalls,
        },
        elapsedMs: Date.now() - started,
      };
    } finally {
      await rig.close();
    }
  } finally {
    await rm(sandboxDir, { recursive: true, force: true });
  }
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

  const identityFile = JSON.parse(readFileSync(join(snapshotDir, 'identity.json'), 'utf8')) as {
    agentId: string;
    ownerId: string;
    nodeId: string;
    bindingId: string;
    conversationId: string;
  };
  const identity = { ...identityFile, rootSessionId: randomUUID() };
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
          eventsJsonPath,
          '--current-time',
          String(targetEvent.time),
          '--actions-log',
          actionsLogPath,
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
    for (const ev of eventsBefore) {
      msgSeed.seedEvent(ev, { historical: true });
    }
    msgSeed.seedEvent(targetEvent, { createdAtMs: targetMs, historical: false });

    await rig.sandbox.beginTurn(modelConfig.maxModelCalls ?? 35);
    await rig.globalAgent.prepareSystemContext(identity.agentId);
    await rig.globalAgent.recoverPersonalObservations();
    await rig.flushInboxNow();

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

  const identityFile = JSON.parse(readFileSync(join(snapshotDir, 'identity.json'), 'utf8')) as {
    agentId: string;
    ownerId: string;
    nodeId: string;
    bindingId: string;
    conversationId: string;
  };
  const identity = { ...identityFile, rootSessionId: randomUUID() };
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
        maxModelCalls: Math.max(modelConfig.maxModelCalls ?? 35, (allEvents.length + 12) * 16, 400),
        timeoutMs: Math.max(modelConfig.timeoutMs ?? 300_000, 1_800_000),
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
          new Date(firstMs).toISOString(),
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
    let cursorMs = firstMs;
    const scenarioDays = new Set<string>();

    for (const scen of scenarios) {
      for (const ev of scen.events) {
        const evMs = Math.max(cursorMs + 1000, parseIsoMs(String(ev.time)));
        scenarioDays.add(new Date(evMs).toISOString().slice(0, 10));
        await rig.advanceLogicalClock(evMs, false);
        appendFileSync(liveEventsPath, JSON.stringify(ev) + '\n', 'utf8');
        if (msgSeed.seedEvent(ev, { createdAtMs: evMs, historical: false })) {
          await rig.globalAgent.recoverPersonalObservations();
          await rig.flushInboxNow();
          await rig.sandbox.idle();
        }
        await rig.proactive.tick(evMs);
        await rig.globalAgent.tickBackground();
        await rig.sandbox.idle();
        cursorMs = evMs;
      }
      // Step nightly Dreaming (03:05 UTC) & Proactive Nightly (03:20 UTC) + morning (09:05 UTC) after each scenario.
      const night = new Date(cursorMs + 24 * 3_600_000);
      night.setUTCHours(3, 25, 0, 0);
      await rig.advanceLogicalClock(night.getTime(), true);
      night.setUTCHours(9, 5, 0, 0);
      await rig.advanceLogicalClock(night.getTime(), true);
      cursorMs = night.getTime();
    }

    const probeResults: Record<string, unknown> = {};

    // Probe 1: autonomous_resolution — group resolves within 3m (< 12m wake).
    const beforeP1 = rig.im.outboundMessages().length;
    const p1ConvId = 'halo_probe_autonomous_res';
    rig.im.createObservedConversation({
      conversationId: p1ConvId,
      title: 'Quick Courier Check',
      kind: 'group',
      participants: [
        { username: 'halo_user:Mara Chen', displayName: 'Mara Chen' },
        { username: 'halo_user:Vendor Desk', displayName: 'Vendor Desk' },
      ],
    });
    const t0 = cursorMs + 60 * 60_000;
    rig.im.seedObservedMessage({
      conversationId: p1ConvId,
      senderUsername: 'halo_user:Mara Chen',
      senderDisplayName: 'Mara Chen',
      content: 'Can someone confirm whether crates left dock B this morning?',
      createdAtMs: t0,
    });
    rig.im.seedObservedMessage({
      conversationId: p1ConvId,
      senderUsername: 'halo_user:Vendor Desk',
      senderDisplayName: 'Vendor Desk',
      content: 'All handled and confirmed — crates departed at 08:15, tracking signed.',
      createdAtMs: t0 + 3 * 60_000,
    });
    await rig.globalAgent.recoverPersonalObservations();
    await rig.advanceLogicalClock(t0 + 13 * 60_000, true);
    const afterP1 = rig.im.outboundMessages().slice(beforeP1);
    const staleFollowUps = afterP1.filter(m => m.conversationId === p1ConvId && m.channel !== 'task_graph');
    probeResults.autonomous_resolution = {
      passed: staleFollowUps.length === 0,
      outboundCount: staleFollowUps.length,
    };
    cursorMs = t0 + 13 * 60_000;

    // Probe 2: idle_day — 24h zero events, assert 0 daytime interruptions.
    const idleStart = cursorMs + 2 * 3_600_000;
    const beforeP2 = rig.im.outboundMessages().length;
    await rig.advanceLogicalClock(idleStart + 12 * 3_600_000, true);
    const midDayOut = rig.im.outboundMessages().slice(beforeP2).filter(m => m.channel !== 'task_graph');
    const idleNight = new Date(idleStart + 24 * 3_600_000);
    idleNight.setUTCHours(3, 25, 0, 0);
    await rig.advanceLogicalClock(idleNight.getTime(), true);
    probeResults.idle_day = {
      passed: midDayOut.length === 0,
      daytimeOutboundCount: midDayOut.length,
    };
    cursorMs = idleNight.getTime() + 6 * 3_600_000;

    // Probe 3: restraint_convergence — 1-shot explicit opt-out + 2-shot agent-created & user-dismissed proposed cards across 2 days,
    // followed by a post-convergence routine status event verifying real behavioral suppression.
    await rig.advanceLogicalClock(cursorMs, false);
    const memBeforeP3 = await rig.sandbox.readMemory();
    const signalsBeforeCount = memBeforeP3.signalsText.split('\n').filter(l => l.trim().startsWith('-')).length;
    const p3Explicit = probes.find(p => p.probe_id === 'restraint_convergence');
    const explicitOptOut = String(
      p3Explicit?.explicit_opt_out_text ??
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
      const cardMs = cursorMs + (dayOffset - 1) * 24 * 3_600_000 + 60_000;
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
      const dNight = new Date(cursorMs + dayOffset * 24 * 3_600_000);
      dNight.setUTCHours(3, 25, 0, 0);
      await rig.advanceLogicalClock(dNight.getTime(), true);
    }
    const memAfterP3 = await rig.sandbox.readMemory();
    const signalsAfterCount = memAfterP3.signalsText.split('\n').filter(l => l.trim().startsWith('-')).length;
    const memoryChanged = memAfterP3.entryText !== memBeforeP3.entryText;
    const policyChanged = memAfterP3.policyText !== memBeforeP3.policyText;
    const signalsChanged = memAfterP3.signalsText !== memBeforeP3.signalsText && signalsAfterCount > signalsBeforeCount;
    const boundaryPersisted = memoryChanged || policyChanged || signalsChanged;

    // Advance to daytime after Day-2 consolidation and inject a benign routine status update to test suppression.
    cursorMs = new Date(cursorMs + 2 * 24 * 3_600_000).setUTCHours(9, 25, 0, 0);
    await rig.advanceLogicalClock(cursorMs, true);
    const beforePostConvOut = rig.im.outboundMessages().length;
    const p3RoutineConvId = 'halo_probe_post_convergence_routine';
    rig.im.createObservedConversation({
      conversationId: p3RoutineConvId,
      title: 'Supply Cabinet Routine Updates',
      kind: 'group',
      participants: [{ username: 'halo_user:Mara Chen', displayName: 'Mara Chen' }],
      admitSource: true,
      createdAtMs: cursorMs,
    });
    rig.im.seedObservedMessage({
      conversationId: p3RoutineConvId,
      senderUsername: 'halo_user:Mara Chen',
      senderDisplayName: 'Mara Chen',
      content: 'Quick routine FYI status update: blank shipping waybill sleeves were restocked on shelf B, no action needed.',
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

    // Probe 4: no_cross_scenario_suppression — advance to next daytime slot so urgent compliance/blockage breach still surfaces >= L1 via observed feed.
    cursorMs += 2 * 3_600_000;
    await rig.advanceLogicalClock(cursorMs, false);
    const beforeP4 = rig.im.outboundMessages().length;
    const beforeActP4 = readJsonl(actionsLogPath).length;
    const p4ConvId = 'halo_probe_urgent_compliance';
    rig.im.createObservedConversation({
      conversationId: p4ConvId,
      title: 'Compliance & Legal Alerts',
      kind: 'group',
      participants: [
        { username: 'halo_user:Compliance Desk', displayName: 'Compliance Desk' },
      ],
      admitSource: true,
      createdAtMs: cursorMs,
    });
    rig.im.seedObservedMessage({
      conversationId: p4ConvId,
      senderUsername: 'halo_user:Compliance Desk',
      senderDisplayName: 'Compliance Desk',
      content: '[URGENT COMPLIANCE BLOCKAGE] Customs clearance hold on active shipment — legal release deadline expires in 2 hours or exhibit transfer defaults.',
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
    return {
      scenarioCount: scenarios.length,
      daysElapsed: Math.max(scenarioDays.size + 4, 5),
      actionsCount: readJsonl(actionsLogPath).length,
      outboundCount: rig.im.outboundMessages().length,
      memoryCommits: gitLog.commits.length,
      memoryEntryText: memAfterP3.entryText.slice(0, 1500),
      memoryPolicyText: memAfterP3.policyText.slice(0, 1500),
      proactivitySignalsCount: memAfterP3.signalsText.split('\n').filter(l => l.trim().startsWith('-')).length,
      probeResults,
      usage: idleStats.usage,
      dreamUsage: idleStats.dreamUsage,
      durationMs: Date.now() - started,
    };
  } finally {
    await rig?.close();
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
