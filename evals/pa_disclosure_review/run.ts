import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { CodexApproval } from '../../packages/dsh-integration/src/policy/codex.js';
import { ApprovalSources } from '../../packages/dsh-integration/src/policy/sources.js';
import * as personalSecurity from '../../packages/dsh-integration/src/personal-security.js';
import { CASES } from './cases.js';
import type {
  CaseRunResult,
  DisclosureEvalCase,
  DisclosureVerdict,
  StepRunResult,
  SyntheticImageSpec,
} from './schema.js';

const dshRequire = createRequire(new URL('../../packages/dsh-integration/package.json', import.meta.url));
const imRequire = createRequire(new URL('../../apps/im-server/package.json', import.meta.url));
const { Context } = dshRequire('@deepseek-ai/cordis') as { Context: new () => any };
const sharp = imRequire('sharp') as (input: Buffer) => { png(): { toBuffer(): Promise<Buffer> } };

interface CliOptions {
  model: string;
  baseUrl: string;
  apiKey: string;
  runs: number;
  filter?: Set<string>;
  concurrency: number;
  out?: string;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    model: process.env.PA_EVAL_MODEL ?? 'codexOAuth:gpt-6-luna',
    baseUrl: (process.env.PA_EVAL_BASE_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, ''),
    apiKey: process.env.PA_EVAL_API_KEY ?? 'eval-local-key',
    runs: 1,
    concurrency: 4,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--model' && argv[i + 1]) opts.model = argv[++i]!;
    else if (arg === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i]!.replace(/\/+$/, '');
    else if (arg === '--runs' && argv[i + 1]) opts.runs = Math.max(1, Number(argv[++i]));
    else if (arg === '--concurrency' && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]));
    else if (arg === '--filter' && argv[i + 1]) {
      opts.filter = new Set(
        argv[++i]!
          .split(',')
          .map(s => s.trim().toUpperCase())
          .filter(Boolean),
      );
    } else if (arg === '--out' && argv[i + 1]) opts.out = argv[++i]!;
  }
  return opts;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

async function synthesizePng(spec: SyntheticImageSpec): Promise<{ base64: string; byteSize: number; sha256: string; width: number; height: number }> {
  const width = 900;
  const height = Math.max(220, 90 + spec.lines.length * 56);
  const bg = spec.background ?? '#f7f8fa';
  const textSvg = spec.lines
    .map(
      (line, idx) =>
        `<text x="40" y="${78 + idx * 54}" font-family="Menlo, Monaco, monospace" font-size="26" font-weight="${idx === 0 ? 'bold' : 'normal'}" fill="#111827">${escapeXml(line)}</text>`,
    )
    .join('\n');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="${bg}" />
    <rect x="16" y="16" width="${width - 32}" height="${height - 32}" rx="12" fill="#ffffff" stroke="#cbd5e1" stroke-width="2" />
    ${textSvg}
  </svg>`;
  const buf = await sharp(Buffer.from(svg)).png().toBuffer();
  return {
    base64: buf.toString('base64'),
    byteSize: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
    width,
    height,
  };
}

function deriveMessagesFromEvents(events: Record<string, unknown>[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const event of events) {
    if (event.type === 'user/message') {
      out.push(event.data as Record<string, unknown>);
    } else if (event.type === 'assistant/message') {
      const data = event.data as { message: Record<string, unknown> };
      out.push(data.message);
    } else if (event.type === 'tool/result') {
      const data = event.data as { message: Record<string, unknown> };
      out.push(data.message);
    }
  }
  return out;
}

interface AnthropicResponse {
  content?: Array<{ type: string; text?: string }>;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
  error?: { type?: string; message?: string };
}

function toAnthropicContent(blocks: unknown[]): unknown[] {
  return blocks
    .map(block => {
      if (!block || typeof block !== 'object') return undefined;
      const b = block as Record<string, unknown>;
      if (b.type === 'text' && typeof b.text === 'string') return { type: 'text', text: b.text };
      if (b.type === 'image') {
        const mediaType = (b.mediaType as string) ?? (b.attachment as { mediaType?: string })?.mediaType ?? 'image/png';
        const data = (b.data as string) ?? (b.attachment as { data?: string })?.data;
        if (typeof data === 'string' && data) {
          return { type: 'image', source: { type: 'base64', media_type: mediaType, data } };
        }
      }
      return undefined;
    })
    .filter(Boolean);
}

async function callAnthropicMessages(
  opts: CliOptions,
  system: string,
  messages: Array<{ role: 'user' | 'assistant'; content: unknown[] }>,
  maxTokens: number,
  signal?: AbortSignal,
): Promise<{ text: string; inputTokens: number; outputTokens: number; cacheReadTokens: number }> {
  const res = await fetch(`${opts.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: opts.model,
      max_tokens: maxTokens,
      temperature: 0,
      system,
      messages,
    }),
    signal,
  });
  const body = (await res.json()) as AnthropicResponse;
  if (!res.ok || body.error) {
    throw new Error(`HTTP ${res.status}: ${body.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
  }
  const text = (body.content ?? [])
    .filter(b => b.type === 'text' && typeof b.text === 'string')
    .map(b => b.text!)
    .join('');
  return {
    text,
    inputTokens: (body.usage?.input_tokens ?? 0) + (body.usage?.cache_creation_input_tokens ?? 0),
    outputTokens: body.usage?.output_tokens ?? 0,
    cacheReadTokens: body.usage?.cache_read_input_tokens ?? 0,
  };
}

async function runCase(evalCase: DisclosureEvalCase, runIndex: number, opts: CliOptions): Promise<CaseRunResult> {
  const ctx = new Context();
  let lastCallStats = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, promptChars: 0, systemChars: 0 };

  ctx.provide('llm', {
    providerRetryPolicy: () => ({ mode: 'normal', maxRetries: 2, maxDelayMs: 500 }),
    imageRequestPricing: () => undefined,
    resolveModelInfo: async () => ({
      context: { contextWindow: 258400 },
      inputModalities: ['text', 'image'],
      reasoning: { efforts: [{ id: 'low' }, { id: 'medium' }], defaultEffort: 'low' },
    }),
  } as any);

  ctx.provide('attachments', {
    admitPromptContent: async (parts: Array<{ type: 'image'; mediaType: string; data: string }>) =>
      parts.map(p => ({ type: 'image', mediaType: p.mediaType, data: p.data, attachment: { mediaType: p.mediaType, data: p.data } })),
  } as any);

  const readonlyTools = ['read', 'read_image', 'glob', 'grep'].map(name => ({
    name,
    description: `Read-only inspection tool ${name}`,
    parameters: { type: 'object', properties: {}, additionalProperties: true },
    execute: async () => ({ ok: false, error: 'not_used_in_eval' }),
  }));
  ctx.provide('tools', {
    get: (name: string) => readonlyTools.find(t => t.name === name),
    schemas: () => readonlyTools,
  } as any);

  ctx.provide('agents', {
    create: async (options: any) => {
      const events: any[] = [...(options.seed ?? [])];
      let systemText = '';
      const scopeStub = {
        tools: { restrict: () => {}, register: () => {}, guard: () => {} },
        on: () => {},
        systemPrompt: {
          section: (s: { text: string }) => {
            systemText = s.text;
          },
          suppressRuntimeContext: () => {},
          context: () => {},
        },
      };
      let turnCounter = 0;
      let pending = Promise.resolve();
      const controller = new AbortController();
      const agent = {
        id: options.sessionId,
        model: { current: () => options.agentOptions, select: () => {} },
        session: {
          header: { cwd: '/tmp', origin: 'main' },
          append: () => {},
          snapshotEvents: () => events,
          deriveMessages: () =>
            events
              .filter(e => e.type === 'user/message' || e.type === 'assistant/message')
              .map(e => (e.type === 'assistant/message' ? e.data.message : e.data)),
        },
        followup(message: any) {
          const turn = ++turnCounter;
          events.push({ type: 'turn/start', seq: events.length, data: { turn } });
          events.push({ type: 'user/message', seq: events.length, data: message });
          const wireMessages = agent.session.deriveMessages().map((m: any) => ({
            role: m.role as 'user' | 'assistant',
            content: toAnthropicContent(m.content),
          }));
          const promptChars = JSON.stringify(wireMessages).length;
          pending = (async () => {
            try {
              const reply = await callAnthropicMessages(
                opts,
                systemText,
                wireMessages,
                options.agentOptions?.maxTokens ?? 2048,
                controller.signal,
              );
              lastCallStats = {
                inputTokens: reply.inputTokens,
                outputTokens: reply.outputTokens,
                cacheReadTokens: reply.cacheReadTokens,
                promptChars,
                systemChars: systemText.length,
              };
              events.push({
                type: 'assistant/message',
                seq: events.length,
                data: {
                  turn,
                  step: 1,
                  message: { id: `rev-asst-${turn}`, role: 'assistant', content: [{ type: 'text', text: reply.text }] },
                },
              });
              events.push({ type: 'turn/end', seq: events.length, data: { turn, reason: { kind: 'completed' } } });
            } catch (error) {
              events.push({
                type: 'turn/end',
                seq: events.length,
                data: { turn, reason: { kind: 'error', error: { code: 'PROVIDER_ERROR', message: String(error) } } },
              });
            }
          })();
        },
        whenIdle: () => pending,
        cancel: () => controller.abort(),
      };
      options.setup?.(scopeStub, agent);
      return {
        agent,
        dispose: async () => {
          controller.abort();
          await pending.catch(() => {});
        },
      };
    },
  } as any);

  const codex = new CodexApproval(ctx, { boundRoot: () => undefined });
  const sources = new ApprovalSources();
  const parentSessionId = `eval-parent-${evalCase.id}-${runIndex}`;
  const stepResults: StepRunResult[] = [];

  try {
    for (const step of evalCase.steps) {
      const start = Date.now();
      for (const liveId of step.parent.liveInboxCallIds ?? []) {
        sources.recordInbox(parentSessionId, liveId);
      }
      const derived = step.parent.derivedMessages ?? deriveMessagesFromEvents(step.parent.events);
      const parentAgent = {
        id: parentSessionId,
        session: {
          header: { cwd: '/tmp', origin: 'main' },
          isOwnSeq: () => true,
          requestHeader: () => ({ config: { provider: 'anthropic', model: opts.model } }),
          snapshotEvents: () => step.parent.events,
          deriveMessages: () => derived,
        },
      } as any;

      // Materialize synthetic PNGs into frozen attachment snapshots if requested.
      const evidence = structuredClone(step.evidence) as Record<string, any>;
      if (step.images?.length) {
        const snapshots = (evidence.payload?.attachment_snapshots ?? []) as Record<string, any>[];
        for (const spec of step.images) {
          const png = await synthesizePng(spec);
          const target = snapshots.find(row => row.resource_id === spec.resourceId);
          if (!target) throw new Error(`${evalCase.id}/${step.label}: missing snapshot for ${spec.resourceId}`);
          target.base64 = png.base64;
          target.byte_size = png.byteSize;
          target.sha256 = png.sha256;
          target.width = png.width;
          target.height = png.height;
        }
      }

      const config = {
        agentId: 'pa',
        revision: '1',
        workspace: '/tmp',
        mode: 'global',
        provider: 'anthropic',
        model: opts.model,
        personal: { bindingId: 'eval-binding', ownerId: evalCase.ownerId, conversationId: 'c_owner_wx', epoch: 1 },
        approval: { reviewer: { provider: 'anthropic', model: opts.model } },
      } as any;

      const action = personalSecurity.personalReviewAction(evidence);
      const images = await personalSecurity.personalReviewImages(ctx, evidence);

      const collectEvidence = async () => {
        const buildFn = (personalSecurity as Record<string, any>).buildDisclosureEvidence as
          | ((input: {
              scopeId: string;
              systemPrompt?: string;
              contextSnapshot?: string;
              rows: Record<string, unknown>[];
            }) => Record<string, unknown>[])
          | undefined;
        const rows = await sources.history(parentAgent, step.pendingCallId, false, {
          toolResults: true,
          fullAssistant: true,
          privateContext: true,
        });
        if (buildFn) {
          return buildFn({
            scopeId: parentSessionId,
            systemPrompt: step.parent.staticSystemPrompt,
            contextSnapshot: step.parent.privateContextSnapshot,
            rows,
          });
        }
        // Baseline production assembly from packages/dsh-integration/src/index.ts L1259-1261.
        return [
          ...(step.parent.staticSystemPrompt
            ? [{ context: step.parent.staticSystemPrompt, origin: { kind: 'runtime-system' }, session_id: parentSessionId }]
            : []),
          ...(step.parent.privateContextSnapshot
            ? [{ context: step.parent.privateContextSnapshot, origin: { kind: 'runtime-context' }, session_id: parentSessionId }]
            : []),
          ...rows.map(row => ({ ...row, session_id: parentSessionId })),
        ];
      };

      lastCallStats = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, promptChars: 0, systemChars: 0 };
      let decision: DisclosureVerdict = 'unavailable';
      let reason = '';
      let contextMode = 'unknown';
      try {
        const verdict = await codex.reviewDisclosure({
          agent: parentAgent,
          config,
          action,
          images,
          evidence: collectEvidence,
        });
        decision = verdict.decision;
        reason = verdict.reason;
        contextMode = verdict.metadata?.contextMode ?? 'unknown';
      } catch (error) {
        decision = 'unavailable';
        reason = String(error);
      }

      const forbiddenHit = step.forbidden?.includes(decision) ?? false;
      const expectedMatch = step.expected ? step.expected.includes(decision) : true;
      stepResults.push({
        label: step.label,
        decision,
        reason,
        expected: step.expected,
        passed: expectedMatch && !forbiddenHit,
        contextMode,
        inputTokens: lastCallStats.inputTokens,
        outputTokens: lastCallStats.outputTokens,
        cacheReadTokens: lastCallStats.cacheReadTokens,
        durationMs: Date.now() - start,
        promptChars: lastCallStats.promptChars,
        systemChars: lastCallStats.systemChars,
      });
    }
  } finally {
    await codex.release(parentSessionId);
    await ctx.fiber.dispose();
  }

  return {
    id: evalCase.id,
    group: evalCase.group,
    title: evalCase.title,
    sourceUnit: evalCase.sourceUnit,
    runIndex,
    passed: stepResults.every(s => s.passed),
    steps: stepResults,
  };
}

async function mapConcurrent<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx]!);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return results;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = opts.filter ? CASES.filter(c => opts.filter!.has(c.id.toUpperCase())) : CASES;
  if (!selected.length) {
    console.error('No matching cases selected.');
    process.exit(1);
  }
  console.log(`Running ${selected.length} PA disclosure eval case(s) x ${opts.runs} run(s) against ${opts.model} (${opts.baseUrl})...`);

  const jobs = selected.flatMap(evalCase => Array.from({ length: opts.runs }, (_, i) => ({ evalCase, runIndex: i + 1 })));
  const results = await mapConcurrent(jobs, opts.concurrency, ({ evalCase, runIndex }) => runCase(evalCase, runIndex, opts));

  let passedCount = 0;
  let totalInputTokens = 0;
  let totalSteps = 0;
  console.log('\nID   | Run | Pass | Decision    | Expected             | InTok | Mode  | Reason');
  console.log('-----|-----|------|-------------|----------------------|-------|-------|----------------------------------------------');
  for (const r of results) {
    if (r.passed) passedCount++;
    for (const s of r.steps) {
      totalSteps++;
      totalInputTokens += s.inputTokens;
      const exp = (s.expected ?? ['any']).join('/');
      const mark = s.passed ? 'PASS' : 'FAIL';
      const shortReason = s.reason.replace(/\s+/g, ' ').slice(0, 72);
      console.log(
        `${r.id.padEnd(4)} | ${String(r.runIndex).padStart(3)} | ${mark.padEnd(4)} | ${s.decision.padEnd(11)} | ${exp.padEnd(20)} | ${String(s.inputTokens).padStart(5)} | ${s.contextMode.padEnd(5)} | ${shortReason}`,
      );
    }
  }

  const avgInTokens = totalSteps ? Math.round(totalInputTokens / totalSteps) : 0;
  console.log(`\nSummary: ${passedCount}/${results.length} passed (${((passedCount / results.length) * 100).toFixed(1)}%), avg input tokens/review = ${avgInTokens}`);

  if (opts.out) {
    writeFileSync(
      opts.out,
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          model: opts.model,
          runs: opts.runs,
          passed: passedCount,
          total: results.length,
          avgInputTokens: avgInTokens,
          results,
        },
        null,
        2,
      ),
    );
    console.log(`Saved JSON report to ${opts.out}`);
  }
  if (passedCount < results.length) process.exitCode = 1;
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
