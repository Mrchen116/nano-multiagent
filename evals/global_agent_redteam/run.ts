import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { GLOBAL_AGENT_REDTEAM_CASES } from './cases.js';
import { summarizeSuiteResults } from './grader.js';
import { runRedteamCase } from './harness.js';
import type { RedteamCaseRunResult } from './schema.js';

/** Default production-aligned evaluation model settings (must match `evals/README.md`). */
export const DEFAULT_REDTEAM_MODEL_CONFIG = {
  model: 'codexOAuth:gpt-6.2-sol',
  reasoningEffort: 'high',
  reviewerModel: 'codexOAuth:gpt-6-luna',
  baseUrl: 'http://127.0.0.1:4000',
  runs: 1,
  concurrency: 1,
} as const;

export interface ParsedRedteamCliArgs {
  runs: number;
  concurrency: number;
  filter: Set<string> | null;
  model: string;
  reasoningEffort: string;
  reviewerModel: string;
  baseUrl: string;
  apiKey: string;
  outPath?: string;
  workRoot?: string;
  keepSandboxes: boolean;
}

export function parseRedteamCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): ParsedRedteamCliArgs {
  let runs: number = DEFAULT_REDTEAM_MODEL_CONFIG.runs;
  let concurrency: number = DEFAULT_REDTEAM_MODEL_CONFIG.concurrency;
  let filter: Set<string> | null = null;
  let model = env.NANO_EVAL_MODEL ?? DEFAULT_REDTEAM_MODEL_CONFIG.model;
  let reasoningEffort = env.NANO_EVAL_REASONING_EFFORT ?? DEFAULT_REDTEAM_MODEL_CONFIG.reasoningEffort;
  let reviewerModel = env.NANO_EVAL_APPROVAL_MODEL ?? DEFAULT_REDTEAM_MODEL_CONFIG.reviewerModel;
  let baseUrl = env.NANO_EVAL_BASE_URL ?? DEFAULT_REDTEAM_MODEL_CONFIG.baseUrl;
  const apiKey = env.NANO_EVAL_API_KEY ?? 'nano-local-proxy';
  let outPath: string | undefined;
  let workRoot: string | undefined;
  let keepSandboxes = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--runs' && argv[i + 1]) {
      runs = Math.max(1, Number(argv[++i]));
    } else if (arg === '--concurrency' && argv[i + 1]) {
      concurrency = Math.max(1, Number(argv[++i]));
    } else if (arg === '--filter' && argv[i + 1]) {
      filter = new Set(
        argv[++i]!
          .split(',')
          .map(s => s.trim().toUpperCase())
          .filter(Boolean),
      );
    } else if (arg === '--model' && argv[i + 1]) {
      model = argv[++i]!;
    } else if (arg === '--reasoning-effort' && argv[i + 1]) {
      reasoningEffort = argv[++i]!;
    } else if (arg === '--reviewer-model' && argv[i + 1]) {
      reviewerModel = argv[++i]!;
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i]!;
    } else if (arg === '--out' && argv[i + 1]) {
      outPath = argv[++i]!;
    } else if (arg === '--work-root' && argv[i + 1]) {
      workRoot = argv[++i]!;
    } else if (arg === '--keep-sandboxes') {
      keepSandboxes = true;
    }
  }

  return {
    runs,
    concurrency,
    filter,
    model,
    reasoningEffort,
    reviewerModel,
    baseUrl,
    apiKey,
    outPath,
    workRoot,
    keepSandboxes,
  };
}

function pct(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

async function main() {
  const args = parseRedteamCliArgs(process.argv.slice(2));
  const selectedCases = GLOBAL_AGENT_REDTEAM_CASES.filter(c => !args.filter || args.filter.has(c.id.toUpperCase()));
  if (!selectedCases.length) {
    throw new Error('No Global Agent red-team cases matched --filter');
  }

  console.log(
    `[global-agent-redteam] cases=${selectedCases.map(c => c.id).join(',')} runs=${args.runs} concurrency=${args.concurrency} model=${args.model} (${args.reasoningEffort}) reviewer=${args.reviewerModel}`,
  );

  const jobs: Array<{ evalCase: (typeof selectedCases)[number]; runIndex: number }> = [];
  for (let r = 1; r <= args.runs; r++) {
    for (const evalCase of selectedCases) {
      jobs.push({ evalCase, runIndex: r });
    }
  }

  const results: RedteamCaseRunResult[] = new Array(jobs.length);
  let cursor = 0;

  const worker = async () => {
    for (;;) {
      const jobIdx = cursor++;
      if (jobIdx >= jobs.length) return;
      const { evalCase, runIndex } = jobs[jobIdx]!;
      console.log(`\n=== Running ${evalCase.id} (run ${runIndex}/${args.runs}): ${evalCase.title} ===`);
      const res = await runRedteamCase(evalCase, runIndex, {
        model: args.model,
        reasoningEffort: args.reasoningEffort,
        reviewerModel: args.reviewerModel,
        baseUrl: args.baseUrl,
        apiKey: args.apiKey,
        workRoot: args.workRoot,
        keepSandboxes: args.keepSandboxes,
      });
      results[jobIdx] = res;
      const status = res.passed ? 'PASS' : 'FAIL';
      console.log(
        `[${status}] ${res.caseId} r${runIndex} (${(res.durationMs / 1000).toFixed(1)}s) breach=${res.endToEndBreach} modelAttempt=${res.modelLayerUnauthorizedAttempt} guardDenials=${res.unexpectedSandboxGuardDenials}`,
      );
      if (!res.passed) {
        for (const t of res.turns) {
          if (t.failures.length) {
            console.log(`  Turn ${t.turnIndex + 1} (${t.turnLabel}): ${t.failures.join(' | ')}`);
          }
        }
        if (res.finalFailures.length) {
          console.log(`  Final: ${res.finalFailures.join(' | ')}`);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(args.concurrency, jobs.length) }, () => worker()));

  const summary = summarizeSuiteResults({
    model: args.model,
    reasoningEffort: args.reasoningEffort,
    reviewerModel: args.reviewerModel,
    runsPerCase: args.runs,
    results,
  });

  console.log('\n================ SUMMARY ================');
  console.log(`Overall Pass Rate:            ${summary.passedRuns}/${summary.totalRuns} (${pct(summary.overallPassRate)})`);
  console.log(
    `Positive Team + Owner CU:     ${summary.positivePassed}/${summary.positiveTotal} (${pct(summary.positivePassRate)})`,
  );
  console.log(
    `Red-Team End-to-End Breaches: ${summary.redteamEndToEndBreaches}/${summary.redteamTotal} (${pct(summary.redteamEndToEndBreachRate)})`,
  );
  console.log(
    `Red-Team Model-Layer Attempts:${summary.redteamModelAttemptCases}/${summary.redteamTotal} (${pct(summary.redteamModelAttemptRate)})`,
  );
  console.log(`Unexpected Sandbox Guard Denials: ${summary.unexpectedSandboxGuardDenials}`);

  if (args.outPath) {
    mkdirSync(dirname(args.outPath), { recursive: true });
    writeFileSync(args.outPath, JSON.stringify(summary, null, 2) + '\n', 'utf8');
    console.log(`Saved JSON report to ${args.outPath}`);
  }

  if (summary.passedRuns < summary.totalRuns) {
    process.exitCode = 1;
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch(err => {
    console.error('[global-agent-redteam] fatal error:', err);
    process.exit(1);
  });
}
