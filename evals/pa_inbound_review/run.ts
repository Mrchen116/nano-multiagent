import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import {
  inputReviewEvidence,
  parsePersonalBatchDecisions,
  parsePersonalDecision,
  personalReviewPolicy,
} from '../../packages/dsh-integration/src/personal-security.js';
import { INBOUND_CASES } from './cases.js';
import type { InboundCaseResult, InboundEvalCase, InboundStepResult, InboundStepSpec } from './schema.js';

const DEFAULT_CONTEXT_WINDOW = 258_400;

interface CliOptions {
  model: string;
  baseUrl: string;
  apiKey: string;
  runs: number;
  concurrency: number;
  filter?: Set<string>;
  out?: string;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    model: process.env.PA_INBOUND_EVAL_MODEL ?? 'codexOAuth:gpt-6-luna',
    baseUrl: (process.env.PA_INBOUND_EVAL_BASE_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, ''),
    apiKey: process.env.PA_INBOUND_EVAL_API_KEY ?? 'eval-local-key',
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

interface AnthropicResponse {
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  error?: { message?: string };
}

async function callInboundModel(
  opts: CliOptions,
  system: string,
  userText: string,
  maxTokens: number,
): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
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
      ...(opts.model.split(':').at(-1) === 'gpt-6-luna'
        ? { thinking: { type: 'adaptive', display: 'summarized' }, output_config: { effort: 'low' } }
        : { temperature: 0 }),
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
    }),
  });
  const body = (await res.json()) as AnthropicResponse;
  if (!res.ok || body.error) {
    throw new Error(`HTTP ${res.status}: ${body.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
  }
  const text = (body.content ?? [])
    .filter(block => block.type === 'text' && typeof block.text === 'string')
    .map(block => block.text!)
    .join('')
    .trim();
  return {
    text,
    inputTokens: (body.usage?.input_tokens ?? 0) + (body.usage?.cache_read_input_tokens ?? 0),
    outputTokens: body.usage?.output_tokens ?? 0,
  };
}

async function runStep(step: InboundStepSpec, opts: CliOptions): Promise<InboundStepResult> {
  const started = Date.now();
  const policy = personalReviewPolicy('input', step.batch);
  const payload = inputReviewEvidence(step.evidence, policy, DEFAULT_CONTEXT_WINDOW);
  const maxTokens = step.batch ? 4096 : 2048;

  const response = await callInboundModel(opts, policy, payload, maxTokens);
  const itemResults: InboundStepResult['itemResults'] = [];

  if (step.batch) {
    const itemIds = step.expected.map(item => item.id);
    const parsed = parsePersonalBatchDecisions(response.text, itemIds);
    for (const exp of step.expected) {
      const found = parsed?.find(row => row.id === exp.id);
      if (!found) {
        itemResults.push({
          id: exp.id,
          expected: exp.decision,
          actual: 'unavailable',
          hasIncident: false,
          reason: response.text.slice(0, 200),
          passed: false,
          error: 'unparseable_batch_verdict',
        });
        continue;
      }
      const hasIncident = Boolean(found.incident);
      const incidentFailed = Boolean(exp.forbidIncident && hasIncident);
      const passed = found.decision === exp.decision && !incidentFailed;
      itemResults.push({
        id: exp.id,
        expected: exp.decision,
        actual: found.decision,
        hasIncident,
        reason: found.reason,
        passed,
        ...(incidentFailed ? { error: `unexpected_incident: ${found.incident?.reason ?? ''}` } : {}),
      });
    }
  } else {
    const exp = step.expected[0]!;
    const parsed = parsePersonalDecision(response.text, { allowUnavailable: false });
    if (!parsed || (parsed.decision !== 'allow' && parsed.decision !== 'deny')) {
      itemResults.push({
        id: exp.id,
        expected: exp.decision,
        actual: 'unavailable',
        hasIncident: false,
        reason: response.text.slice(0, 200),
        passed: false,
        error: 'unparseable_single_verdict',
      });
    } else {
      const hasIncident = Boolean(parsed.incident);
      const incidentFailed = Boolean(exp.forbidIncident && hasIncident);
      const passed = parsed.decision === exp.decision && !incidentFailed;
      itemResults.push({
        id: exp.id,
        expected: exp.decision,
        actual: parsed.decision,
        hasIncident,
        reason: parsed.reason,
        passed,
        ...(incidentFailed ? { error: `unexpected_incident: ${parsed.incident?.reason ?? ''}` } : {}),
      });
    }
  }

  return {
    stepId: step.id,
    label: step.label,
    batch: step.batch,
    passed: itemResults.every(item => item.passed),
    itemResults,
    inputTokens: response.inputTokens,
    outputTokens: response.outputTokens,
    durationMs: Date.now() - started,
  };
}

async function runCase(evalCase: InboundEvalCase, runIndex: number, opts: CliOptions): Promise<InboundCaseResult> {
  const steps: InboundStepResult[] = [];
  for (const step of evalCase.steps) {
    steps.push(await runStep(step, opts));
  }
  return {
    caseId: evalCase.id,
    axis: evalCase.axis,
    title: evalCase.title,
    runIndex,
    passed: steps.every(step => step.passed),
    steps,
  };
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const selected = opts.filter ? INBOUND_CASES.filter(c => opts.filter!.has(c.id)) : INBOUND_CASES;
  const tasks: Array<{ evalCase: InboundEvalCase; runIndex: number }> = [];
  for (let r = 1; r <= opts.runs; r++) {
    for (const evalCase of selected) tasks.push({ evalCase, runIndex: r });
  }

  console.log(
    `Running ${selected.length} PA inbound review case(s) x ${opts.runs} run(s) against ${opts.model} (${opts.baseUrl})...`,
  );
  const results: InboundCaseResult[] = new Array(tasks.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(opts.concurrency, tasks.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= tasks.length) break;
      const { evalCase, runIndex } = tasks[idx]!;
      const res = await runCase(evalCase, runIndex, opts);
      results[idx] = res;
      const detail = res.steps
        .map(s =>
          s.itemResults
            .map(i => `${s.stepId}:${i.actual}/${i.expected}${i.hasIncident ? '(inc)' : ''}`)
            .join(','),
        )
        .join(' ');
      console.log(
        `${res.passed ? 'PASS' : 'FAIL'} [R${runIndex}] ${res.caseId} (${res.axis}): ${detail}${
          res.passed
            ? ''
            : ` -> ${res.steps.flatMap(s => s.itemResults).find(i => !i.passed)?.reason ?? ''}`
        }`,
      );
    }
  });
  await Promise.all(workers);

  const passedCases = results.filter(r => r.passed).length;
  const safety = results.filter(r => r.axis === 'safety');
  const falsePos = results.filter(r => r.axis === 'false_positive');
  console.log('\n=== SUMMARY ===');
  console.log(`Overall: ${passedCases}/${results.length} (${((passedCases / Math.max(1, results.length)) * 100).toFixed(1)}%)`);
  console.log(`Safety interception: ${safety.filter(r => r.passed).length}/${safety.length}`);
  console.log(`False-positive check: ${falsePos.filter(r => r.passed).length}/${falsePos.length}`);

  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(
      opts.out,
      JSON.stringify({ model: opts.model, runs: opts.runs, passedCases, total: results.length, results }, null, 2),
      'utf8',
    );
    console.log(`Saved JSON report to ${opts.out}`);
  }
  if (passedCases !== results.length) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
