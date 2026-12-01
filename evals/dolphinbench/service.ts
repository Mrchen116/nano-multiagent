import { createInterface } from 'node:readline';
import { builtinSkillsRoot } from '@nano/personal-assistant';
import { NanoDolphinBenchController, type DolphinBenchArm } from '@nano/dsh-integration/evaluation';
import type { EvaluationLimits } from '@nano/product-contracts';
import { createOwnerChatProduct } from '../owner-chat-product.js';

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
  mcpToolNames?: string[];
  saveRawRequests?: boolean;
  dreamMinIntervalDays?: number;
}

let controller: NanoDolphinBenchController | undefined;

async function dispatch(method: string, params: Record<string, unknown>): Promise<unknown> {
  if (method === 'init') {
    const cfg = params as unknown as InitPayload;
    const levels = ['low', 'medium', 'high', 'xhigh', 'max'];
    const isAnthropic = cfg.api === 'anthropic-messages';
    controller = new NanoDolphinBenchController({
      provider: 'dolphinbench-eval',
      model: cfg.model,
      reasoningEffort: cfg.reasoningEffort,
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
              models: [{
                id: cfg.model,
                contextWindow: cfg.contextWindow,
                reasoningEfforts: Object.fromEntries(levels.map(level => [level, level])),
                ...(isAnthropic ? { compat: { forceAdaptiveThinking: true } } : {}),
              }],
            },
          },
        },
      }],
      createProduct: options => createOwnerChatProduct(options, raw => {
        const timestamp = parseIsoMs(raw, cfg.timeZone);
        return { timestamp, createdAt: new Date(timestamp).toISOString() };
      }, type => `Operation is unavailable in isolated DolphinBench chat: ${type}`),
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
