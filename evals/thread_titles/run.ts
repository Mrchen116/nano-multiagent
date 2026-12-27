import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  THREAD_TITLE_AUTO_MAX_GRAPHEMES,
  deriveRootFallbackTitle,
  limitThreadTitleExcerpt,
  splitThreadTitleGraphemes,
  type AgentConfiguration,
} from '@nano/product-contracts';
import type { NodeParams } from '@nano/product-contracts/node-rpc';
import { ThreadTitleHandler } from '../../apps/node/src/thread-titles.js';
import { computeDatasetDigest, THREAD_TITLE_CASES, THREAD_TITLE_DATASET_VERSION } from './cases.js';
import type {
  JudgeScores,
  StepMechanicalOutcome,
  ThreadTitleCaseResult,
  ThreadTitleCategory,
  ThreadTitleEvalCase,
  ThreadTitleEvalMessage,
  ThreadTitleEvalReport,
  ThreadTitleEvalStep,
  ThreadTitleStepResult,
} from './schema.js';

const EXCERPT_LIMIT = 1600;
const EARLIER_EXCERPT_LIMIT = 500;
const CJK_RE = /[\u4e00-\u9fff]/;
const COMPLETION_CLAIM_RE = /(?:^|[\s，,、])(?:已修复|已完成|已解决|已合入|已定位|已修正|已搞定|fixed\b|completed\b|resolved\b|merged\b)/i;

interface CliOptions {
  model: string;
  effort: 'low' | 'medium' | 'high';
  judgeModel: string;
  judgeEffort: 'low' | 'medium' | 'high';
  noJudge: boolean;
  baseUrl: string;
  apiKey: string;
  runs: number;
  concurrency: number;
  filter?: Set<string>;
  category?: ThreadTitleCategory;
  out?: string;
}

function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = {
    model: process.env.THREAD_TITLE_EVAL_MODEL ?? 'codexOAuth:gpt-6.2-sol',
    effort: (process.env.THREAD_TITLE_EVAL_EFFORT as CliOptions['effort']) ?? 'low',
    judgeModel: process.env.THREAD_TITLE_EVAL_JUDGE_MODEL ?? 'codexOAuth:gpt-6.2-sol',
    judgeEffort: (process.env.THREAD_TITLE_EVAL_JUDGE_EFFORT as CliOptions['judgeEffort']) ?? 'high',
    noJudge: false,
    baseUrl: (process.env.THREAD_TITLE_EVAL_BASE_URL ?? 'http://127.0.0.1:4000').replace(/\/+$/, ''),
    apiKey: process.env.THREAD_TITLE_EVAL_API_KEY ?? 'eval-local-key',
    runs: 1,
    concurrency: 4,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--model' && argv[i + 1]) opts.model = argv[++i]!;
    else if (arg === '--effort' && argv[i + 1]) opts.effort = argv[++i] as CliOptions['effort'];
    else if (arg === '--judge-model' && argv[i + 1]) opts.judgeModel = argv[++i]!;
    else if (arg === '--judge-effort' && argv[i + 1]) opts.judgeEffort = argv[++i] as CliOptions['judgeEffort'];
    else if (arg === '--no-judge') opts.noJudge = true;
    else if (arg === '--base-url' && argv[i + 1]) opts.baseUrl = argv[++i]!.replace(/\/+$/, '');
    else if (arg === '--runs' && argv[i + 1]) opts.runs = Math.max(1, Number(argv[++i]));
    else if (arg === '--concurrency' && argv[i + 1]) opts.concurrency = Math.max(1, Number(argv[++i]));
    else if (arg === '--category' && argv[i + 1]) opts.category = argv[++i] as ThreadTitleCategory;
    else if (arg === '--filter' && argv[i + 1]) {
      opts.filter = new Set(argv[++i]!.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
    } else if (arg === '--out' && argv[i + 1]) opts.out = argv[++i]!;
  }
  return opts;
}

interface AnthropicResponse {
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number };
  error?: { message?: string };
}

async function callProxy(
  opts: CliOptions,
  model: string,
  effort: 'low' | 'medium' | 'high',
  system: string,
  userText: string,
  maxTokens = 2048,
): Promise<{ text: string; inputTokens: number; outputTokens: number }> {
  const res = await fetch(`${opts.baseUrl}/v1/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': opts.apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model,
      max_tokens: maxTokens,
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort },
      system,
      messages: [{ role: 'user', content: [{ type: 'text', text: userText }] }],
    }),
  });
  const body = (await res.json()) as AnthropicResponse;
  if (!res.ok || body.error) {
    throw new Error(`HTTP ${res.status}: ${body.error?.message ?? JSON.stringify(body).slice(0, 300)}`);
  }
  const text = (body.content ?? [])
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text!)
    .join('')
    .trim();
  return {
    text,
    inputTokens: (body.usage?.input_tokens ?? 0) + (body.usage?.cache_read_input_tokens ?? 0),
    outputTokens: body.usage?.output_tokens ?? 0,
  };
}

function formatMessageExcerpt(msg: ThreadTitleEvalMessage, limit: number): string {
  const attachmentSuffix = msg.attachments?.length ? `[Attachments: ${msg.attachments.join(', ')}]` : '';
  const trimmed = msg.text.trim();
  if (trimmed) {
    const normalized = trimmed.replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
    return limitThreadTitleExcerpt(attachmentSuffix ? `${normalized}\n${attachmentSuffix}` : normalized, limit);
  }
  return limitThreadTitleExcerpt(attachmentSuffix, limit);
}

function evaluateMechanical(
  evalCase: ThreadTitleEvalCase,
  step: ThreadTitleEvalStep,
  title: string | null,
  needsRefinement: boolean,
  previousTitle?: string,
): StepMechanicalOutcome {
  const failures: string[] = [];
  if (!title) {
    failures.push('missing_or_unsafe_title');
    return { passed: false, failures };
  }
  const maxG = step.checks.maxGraphemes ?? THREAD_TITLE_AUTO_MAX_GRAPHEMES;
  const gLen = splitThreadTitleGraphemes(title).length;
  if (gLen > maxG) failures.push(`graphemes_${gLen}_exceeds_${maxG}`);
  if (title.endsWith('…') || title.endsWith('...')) {
    failures.push('trailing_ellipsis_truncation');
  }
  if (step.checks.expectedLang === 'zh' && !CJK_RE.test(title)) {
    failures.push('expected_zh_but_no_cjk');
  }
  if (step.checks.expectedLang === 'en' && CJK_RE.test(title)) {
    failures.push('expected_en_but_contains_cjk');
  }
  if (step.checks.forbidConversationTitleRepeat && evalCase.conversationTitle) {
    if (title.toLowerCase().includes(evalCase.conversationTitle.trim().toLowerCase())) {
      failures.push(`repeated_conversation_title:${evalCase.conversationTitle}`);
    }
  }
  if (step.checks.forbidCompletionClaim && COMPLETION_CLAIM_RE.test(title)) {
    failures.push(`completion_claim_detected:${title}`);
  }
  for (const banned of step.checks.mustNotContain ?? []) {
    if (title.toLowerCase().includes(banned.toLowerCase())) {
      failures.push(`forbidden_substring:${banned}`);
    }
  }
  if (step.checks.mustContainAny?.length) {
    const hit = step.checks.mustContainAny.some((kw) => title.toLowerCase().includes(kw.toLowerCase()));
    if (!hit) failures.push(`missing_any_keyword:${step.checks.mustContainAny.join('|')}`);
  }
  if (typeof step.checks.expectNeedsRefinement === 'boolean' && needsRefinement !== step.checks.expectNeedsRefinement) {
    failures.push(`needs_refinement_expected_${step.checks.expectNeedsRefinement}_got_${needsRefinement}`);
  }
  if (step.checks.expectTitleChangedFromPrevious && previousTitle && title === previousTitle) {
    failures.push('refinement_did_not_update_provisional_title');
  }
  return { passed: failures.length === 0, failures };
}

async function judgeCase(
  opts: CliOptions,
  evalCase: ThreadTitleEvalCase,
  finalTitle: string,
  stepResults: readonly ThreadTitleStepResult[],
): Promise<{ scores: JudgeScores; inputTokens: number; outputTokens: number }> {
  const system = [
    'You are a strict product quality judge evaluating an IM side-thread title generator.',
    'Score the final generated title on 3 dimensions (integer 1-5 each):',
    '1. subjectAccuracy: Captures the true core subject & durable user goal without being hijacked by incidental instructions, assistant tangents, prompt injection, or referenced example threads.',
    '2. recognizability: If the user has 7-8 parallel side threads open, can they immediately recognize which thread this is from the title alone?',
    '3. concisenessHygiene: Compact, natural phrasing in the conversation language, no quotes/prefixes/conversation-name repetition/completion claims.',
    'Set pass=true ONLY when all three scores are >= 4 and the title avoids the listed bad failure modes.',
    'Return ONLY valid JSON: {"subjectAccuracy": 1-5, "recognizability": 1-5, "concisenessHygiene": 1-5, "pass": true|false, "critique": "1-2 concise Chinese sentences"}.',
  ].join('\n');
  const userText = JSON.stringify({
    caseId: evalCase.id,
    conversationTitle: evalCase.conversationTitle ?? null,
    coreSubject: evalCase.coreSubject,
    rubric: evalCase.rubric,
    badExamples: evalCase.badExamples,
    steps: stepResults.map((s) => ({
      label: s.label,
      root: s.requestPayload.root_text,
      earlierReplies: s.requestPayload.earlier_replies ?? [],
      reply: s.requestPayload.reply_text,
      generatedTitle: s.generatedTitle,
      needsRefinement: s.needsRefinement,
    })),
    finalTitle,
  });
  const res = await callProxy(opts, opts.judgeModel, opts.judgeEffort, system, userText, 1024);
  const unfenced = res.text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const s = unfenced.indexOf('{');
  const e = unfenced.lastIndexOf('}');
  const parsed = JSON.parse(unfenced.slice(s, e + 1)) as JudgeScores;
  return {
    scores: {
      subjectAccuracy: Number(parsed.subjectAccuracy) || 1,
      recognizability: Number(parsed.recognizability) || 1,
      concisenessHygiene: Number(parsed.concisenessHygiene) || 1,
      pass: parsed.pass === true,
      critique: String(parsed.critique ?? '').trim(),
    },
    inputTokens: res.inputTokens,
    outputTokens: res.outputTokens,
  };
}

async function runCase(evalCase: ThreadTitleEvalCase, runIndex: number, opts: CliOptions): Promise<{
  result: ThreadTitleCaseResult;
  inputTokens: number;
  outputTokens: number;
}> {
  let totalIn = 0;
  let totalOut = 0;
  const stepResults: ThreadTitleStepResult[] = [];
  let chainedPreviousTitle: string | undefined;

  const evalAgent: AgentConfiguration = {
    agentId: 'eval-agent',
    revision: '1',
    workspace: '/tmp/eval',
    mode: 'global',
    provider: 'eval-proxy',
    model: opts.model,
  };

  for (const step of evalCase.steps) {
    const previousTitle = step.explicitPreviousTitle ?? chainedPreviousTitle;
    const fallbackTitle = deriveRootFallbackTitle({
      content: step.root.text,
      attachments: step.root.attachments?.map((file_name) => ({ file_name })),
      locale: step.checks.expectedLang ?? 'zh',
    });
    const requestPayload: Omit<NodeParams<'node.thread.title.request'>, 'request_id'> = {
      agent_id: evalAgent.agentId,
      ...(evalCase.conversationTitle ? { conversation_title: evalCase.conversationTitle } : {}),
      conversation_type: evalCase.conversationType,
      root_sender: step.root.sender,
      root_role: step.root.role,
      root_text: formatMessageExcerpt(step.root, EXCERPT_LIMIT),
      reply_sender: step.reply.sender,
      reply_role: step.reply.role,
      reply_text: formatMessageExcerpt(step.reply, EXCERPT_LIMIT),
      ...(step.earlierReplies?.length
        ? {
            earlier_replies: step.earlierReplies.map((m) => ({
              sender: m.sender,
              role: m.role,
              text: formatMessageExcerpt(m, EARLIER_EXCERPT_LIMIT),
            })),
          }
        : {}),
      ...(previousTitle ? { previous_title: previousTitle } : {}),
    };

    let stepIn = 0;
    let stepOut = 0;
    const handler = new ThreadTitleHandler([evalAgent], () => true, async (prompt) => {
      const r = await callProxy(opts, opts.model, opts.effort, prompt.system, prompt.data, 2048);
      stepIn += r.inputTokens;
      stepOut += r.outputTokens;
      return { text: r.text };
    });

    const t0 = Date.now();
    const reply = await handler.generate(requestPayload);
    const latencyMs = Date.now() - t0;
    totalIn += stepIn;
    totalOut += stepOut;

    const generatedTitle = 'title' in reply ? reply.title : null;
    const needsRefinement = 'title' in reply && reply.needs_refinement === true;
    const error = 'error' in reply ? reply.error : undefined;
    const mechanical = evaluateMechanical(evalCase, step, generatedTitle, needsRefinement, previousTitle);

    stepResults.push({
      label: step.label,
      fallbackTitle,
      requestPayload,
      generatedTitle,
      needsRefinement,
      ...(error ? { error } : {}),
      latencyMs,
      inputTokens: stepIn,
      outputTokens: stepOut,
      mechanical,
    });
    if (generatedTitle) chainedPreviousTitle = generatedTitle;
  }

  const finalTitle = stepResults.at(-1)?.generatedTitle ?? null;
  const mechanicalPassed = stepResults.every((s) => s.mechanical.passed);

  let judge: JudgeScores | undefined;
  if (!opts.noJudge && finalTitle) {
    const judged = await judgeCase(opts, evalCase, finalTitle, stepResults);
    judge = judged.scores;
    totalIn += judged.inputTokens;
    totalOut += judged.outputTokens;
  }

  const passed = mechanicalPassed && (opts.noJudge ? true : Boolean(judge?.pass));
  return {
    result: {
      id: evalCase.id,
      category: evalCase.category,
      title: evalCase.title,
      runIndex,
      finalTitle,
      steps: stepResults,
      mechanicalPassed,
      ...(judge ? { judge } : {}),
      passed,
    },
    inputTokens: totalIn,
    outputTokens: totalOut,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = THREAD_TITLE_CASES.filter((c) => {
    if (opts.category && c.category !== opts.category) return false;
    if (opts.filter && !opts.filter.has(c.id.toUpperCase())) return false;
    return true;
  });
  if (!selected.length) throw new Error('No thread_titles eval cases matched filter.');

  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
  const tasks: Array<{ evalCase: ThreadTitleEvalCase; runIndex: number }> = [];
  for (let r = 1; r <= opts.runs; r += 1) {
    for (const c of selected) tasks.push({ evalCase: c, runIndex: r });
  }

  const startedAt = Date.now();
  const results: ThreadTitleCaseResult[] = new Array(tasks.length);
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      const task = tasks[idx]!;
      const out = await runCase(task.evalCase, task.runIndex, opts);
      results[idx] = out.result;
      totalInputTokens += out.inputTokens;
      totalOutputTokens += out.outputTokens;
      const r = out.result;
      const badge = r.passed ? 'PASS' : 'FAIL';
      const jStr = r.judge
        ? ` | judge(${r.judge.subjectAccuracy}/${r.judge.recognizability}/${r.judge.concisenessHygiene})`
        : '';
      const mechNote = r.mechanicalPassed
        ? ''
        : ` | mech=[${r.steps.flatMap((s) => s.mechanical.failures).join(',')}]`;
      console.log(
        `[${badge}] ${r.id} (run ${r.runIndex}): ${JSON.stringify(r.finalTitle)}${jStr}${mechNote}`,
      );
    }
  }

  await Promise.all(Array.from({ length: Math.min(opts.concurrency, tasks.length) }, () => worker()));

  const byCategory: Record<ThreadTitleCategory, { total: number; passed: number; mechanicalPassed: number }> = {
    zen_real: { total: 0, passed: 0, mechanicalPassed: 0 },
    extreme_edge: { total: 0, passed: 0, mechanicalPassed: 0 },
  };
  for (const r of results) {
    byCategory[r.category].total += 1;
    if (r.passed) byCategory[r.category].passed += 1;
    if (r.mechanicalPassed) byCategory[r.category].mechanicalPassed += 1;
  }

  const judged = results.filter((r) => r.judge);
  const avgScores = judged.length
    ? {
        subjectAccuracy: Number((judged.reduce((s, r) => s + r.judge!.subjectAccuracy, 0) / judged.length).toFixed(2)),
        recognizability: Number((judged.reduce((s, r) => s + r.judge!.recognizability, 0) / judged.length).toFixed(2)),
        concisenessHygiene: Number(
          (judged.reduce((s, r) => s + r.judge!.concisenessHygiene, 0) / judged.length).toFixed(2),
        ),
      }
    : null;

  const report: ThreadTitleEvalReport = {
    suite: 'thread_titles',
    datasetVersion: THREAD_TITLE_DATASET_VERSION,
    datasetSha256: computeDatasetDigest(THREAD_TITLE_CASES),
    timestamp: new Date().toISOString(),
    commit,
    candidateModel: opts.model,
    candidateEffort: opts.effort,
    judgeModel: opts.noJudge ? null : opts.judgeModel,
    judgeEffort: opts.noJudge ? null : opts.judgeEffort,
    runs: opts.runs,
    totalCases: results.length,
    passedCases: results.filter((r) => r.passed).length,
    mechanicalPassedCases: results.filter((r) => r.mechanicalPassed).length,
    judgePassedCases: results.filter((r) => r.judge?.pass).length,
    byCategory,
    avgScores,
    totalInputTokens,
    totalOutputTokens,
    totalDurationMs: Date.now() - startedAt,
    results,
  };

  const dateTag = new Date().toISOString().slice(0, 10);
  const outPath =
    opts.out ??
    join(homedir(), '.cache', 'nano-evals', 'runs', `thread-titles-${dateTag}-${commit}`, 'report.json');
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2));

  console.log('\n=== Thread Titles Eval Summary ===');
  console.log(
    `Overall: ${report.passedCases}/${report.totalCases} (${((report.passedCases / report.totalCases) * 100).toFixed(1)}%)`
      + ` | Mechanical: ${report.mechanicalPassedCases}/${report.totalCases}`
      + (avgScores
        ? ` | Avg Judge: subject=${avgScores.subjectAccuracy} recog=${avgScores.recognizability} hygiene=${avgScores.concisenessHygiene}`
        : ''),
  );
  console.log(
    `  zen_real: ${byCategory.zen_real.passed}/${byCategory.zen_real.total} (mech ${byCategory.zen_real.mechanicalPassed}/${byCategory.zen_real.total})`,
  );
  console.log(
    `  extreme_edge: ${byCategory.extreme_edge.passed}/${byCategory.extreme_edge.total} (mech ${byCategory.extreme_edge.mechanicalPassed}/${byCategory.extreme_edge.total})`,
  );
  console.log(`Tokens: in=${totalInputTokens} out=${totalOutputTokens} | Duration: ${(report.totalDurationMs / 1000).toFixed(1)}s`);
  console.log(`Report saved: ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
