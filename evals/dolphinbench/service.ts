import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { EvaluationChat } from '@nano/im-server/evaluation';
import {
  assemblePersonalAssistantRuntime,
  builtinSkillsRoot,
  InboxStore,
  NodeStore,
  type GlobalAgent,
  type ProductCall,
  type TaskContext,
} from '@nano/personal-assistant';
import {
  NanoDolphinBenchController,
  type DolphinBenchApprovalMode,
  type DolphinBenchArm,
  type NanoEvaluationProduct,
} from '@nano/dsh-integration/evaluation';
import type { EvaluationLimits } from '@nano/product-contracts';

function zonedOffsetMs(ms: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms));
  const get = (type: string) => Number(parts.find(part => part.type === type)?.value ?? '0');
  const hour = get('hour');
  return Date.UTC(get('year'), get('month') - 1, get('day'), hour === 24 ? 0 : hour, get('minute'), get('second'))
    - Math.floor(ms / 1000) * 1000;
}

function parseIsoMs(raw: string, timeZone: string): number {
  if (raw.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const [year, month, day] = raw.split('-').map(Number) as [number, number, number];
    const naive = Date.UTC(year, month - 1, day, 9, 0, 0);
    const first = naive - zonedOffsetMs(naive, timeZone);
    return naive - zonedOffsetMs(first, timeZone);
  }
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) throw new Error(`Invalid DolphinBench ISO date: ${raw}`);
  return ms;
}

interface InitPayload {
  baseURL: string;
  api: 'anthropic-messages' | 'openai-completions';
  apiKeyEnv: string;
  model: string;
  contextWindow: number;
  reasoningEffort: string;
  timeZone: string;
  maxOutputTokens?: number;
  approvalMode?: DolphinBenchApprovalMode;
  approvalReviewerModel?: string;
  mcpToolNames?: string[];
  saveRawRequests?: boolean;
  dreamMinIntervalDays?: number;
}

type DolphinProductOptions = Parameters<ConstructorParameters<typeof NanoDolphinBenchController>[0]['createProduct']>[0];
type RelayReply = Awaited<ReturnType<ConstructorParameters<typeof GlobalAgent>[0]['relay']['request']>>;

function createDolphinImProduct(
  options: DolphinProductOptions,
  timeZone: string,
): NanoEvaluationProduct {
  const { configuration: config, binding, runtime, directory, deliver, nodeId } = options;
  const { ownerId, bindingId, conversationId } = config.personal!;
  const chat = new EvaluationChat({
    path: join(directory, 'chat.sqlite'),
    snapshot: options.chatSnapshot,
    nodeId,
    agentId: config.agentId,
    ownerId,
    bindingId,
    conversationId,
    rootSessionId: binding.sessionId,
    startTime: options.startTime,
    collaborationScope: 'team',
  });
  let currentTurnTime = options.startTime;
  const store = new NodeStore(join(directory, 'node.sqlite'), ownerId);
  store.setOwnerTimezone(timeZone);
  store.bind({ ...binding, conversationId: `global:${config.agentId}` });
  const inbox = new InboxStore(join(directory, 'inbox.sqlite'), () => currentTurnTime);

  const executeRelay = async (type: string, args: Record<string, unknown>): Promise<RelayReply> =>
    (await chat.executeRelayCall(type, args, { timestampMs: currentTurnTime })) as unknown as RelayReply;

  const paRuntime = assemblePersonalAssistantRuntime({
    nodeId,
    ownerId,
    agents: [config],
    store,
    inbox,
    runtime,
    relay: { ready: true, request: executeRelay },
    image: async () => { throw new Error('This chat has no image attachments'); },
    onError: error => appendFileSync(join(directory, 'product-errors.log'), String(error) + '\n'),
    clockNow: () => currentTurnTime,
    proactive: false,
  });
  paRuntime.useClock(() => currentTurnTime);
  chat.attachTaskRuntimeHooks(paRuntime.evaluationGatewayHooks({ defaultAgentId: config.agentId }));
  const product = paRuntime.globalAgent;
  const taskContext = paRuntime.taskContext;

  return {
    importSession: session => chat.importSession(session),
    snapshot: path => chat.snapshot(path),
    async submit(question) {
      const timestamp = parseIsoMs(question.date, timeZone);
      currentTurnTime = timestamp;
      chat.setLogicalNow(timestamp);
      await product.receive(chat.createOwnerMessageRelay({ text: question.text, createdAtMs: timestamp }));
      return `inbox-wake:${config.agentId}:${inbox.admittedWake(config.agentId)}`;
    },
    async call(value) {
      const callReq = value as ProductCall;
      const res = await product.call(callReq);
      const productCallName = callReq.method;
      if (productCallName === 'send_message' || productCallName === 'send_user_message') {
        const msgArgs = callReq.args as { text?: string; content?: string } | undefined;
        const txt = String(msgArgs?.text ?? msgArgs?.content ?? '');
        if (txt) await deliver(txt);
      }
      return res;
    },
    taskContext: {
      prepare: value => taskContext.prepare(value as Parameters<TaskContext['prepare']>[0]),
      commit: value => taskContext.commit(value as Parameters<TaskContext['commit']>[0]),
    },
    async close() {
      try {
        await paRuntime.stop();
      } finally {
        inbox.close();
        store.close();
        chat.close();
      }
    },
  };
}

const DEFAULT_APPROVAL_REVIEWER_MODEL = 'codexOAuth:gpt-6-luna';

let controller: NanoDolphinBenchController | undefined;

async function dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
  if (method === 'init') {
    const cfg = params as unknown as InitPayload;
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
    const reasoningEfforts = Object.fromEntries(levels.map(level => [level, level]));
    const isAnthropic = cfg.api === 'anthropic-messages';
    const compat = isAnthropic ? { compat: { forceAdaptiveThinking: true } } : {};
    const approvalMode: DolphinBenchApprovalMode = cfg.approvalMode ?? 'codex';
    const approvalEnabled = approvalMode === 'codex' || approvalMode === 'cc';
    const reviewerModel = cfg.approvalReviewerModel?.trim() || DEFAULT_APPROVAL_REVIEWER_MODEL;
    const models: Array<Record<string, unknown>> = [{
      id: cfg.model,
      contextWindow: cfg.contextWindow,
      reasoningEfforts,
      ...compat,
    }];
    if (approvalEnabled && reviewerModel !== cfg.model) {
      models.push({
        id: reviewerModel,
        contextWindow: cfg.contextWindow,
        maxTokens: Math.max(cfg.maxOutputTokens ?? 8192, 10_240),
        reasoningEfforts,
        ...compat,
      });
    }
    controller = new NanoDolphinBenchController({
      provider: 'dolphinbench-eval',
      model: cfg.model,
      reasoningEffort: cfg.reasoningEffort,
      approvalMode,
      ...(approvalEnabled ? { approvalReviewer: { provider: 'dolphinbench-eval', model: reviewerModel } } : {}),
      builtinSkillsRoot,
      timeZone: cfg.timeZone,
      mcpToolNames: cfg.mcpToolNames,
      saveRawRequests: cfg.saveRawRequests,
      dreamMinIntervalDays: cfg.dreamMinIntervalDays,
      environment: {
        [cfg.apiKeyEnv]: process.env[cfg.apiKeyEnv] ?? 'nano-local-proxy',
      },
      providerPatch: [{
        id: 'llm-pi-ai',
        config: {
          providers: {
            'dolphinbench-eval': {
              api: cfg.api,
              baseURL: cfg.baseURL,
              apiKeyEnv: cfg.apiKeyEnv,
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
      }],
      createProduct: options => createDolphinImProduct(options, cfg.timeZone),
    });
    return { ok: true };
  }
  if (!controller) throw new Error('Controller not initialized; call init first');
  if (method === 'openIngestion') {
    return controller.openIngestion(
      params.stateDir as string,
      params.startTimeMs as number,
      params.limits as EvaluationLimits,
    );
  }
  if (method === 'ingestSession') {
    return controller.ingestSession(params as Parameters<NanoDolphinBenchController['ingestSession']>[0]);
  }
  if (method === 'freezeIngestion') {
    return controller.freezeIngestion(
      params.persona as string,
      params.sealedDir as string,
      params.finalNightMs as number | undefined,
    );
  }
  if (method === 'runTest') {
    return controller.runTest(params as Parameters<NanoDolphinBenchController['runTest']>[0] & { arm: DolphinBenchArm });
  }
  if (method === 'close') {
    await controller.closeIngestion();
    return { ok: true };
  }
  throw new Error(`Unknown method: ${method}`);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
(async () => {
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let reqId: number | string | null = null;
    try {
      const req = JSON.parse(trimmed) as { id: number | string; method: string; params?: Record<string, unknown> };
      reqId = req.id;
      const result = await dispatch(req.method, req.params ?? {});
      process.stdout.write(JSON.stringify({ id: reqId, ok: true, result }) + '\n');
    } catch (error) {
      process.stdout.write(JSON.stringify({ id: reqId, ok: false, error: error instanceof Error ? error.stack ?? error.message : String(error) }) + '\n');
    }
  }
  if (controller) await controller.closeIngestion();
})();
