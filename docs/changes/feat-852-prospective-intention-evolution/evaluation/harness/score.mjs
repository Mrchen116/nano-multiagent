#!/usr/bin/env node
/** Score the proactivity eval raw results into summary metrics.
 * Definitions follow PM-Bench / ProactiveBench conventions:
 * - an intention instance is "positive" if its trajectory includes `issued`;
 * - Precision/Recall/F1 over instances; Miss = 1 - Recall;
 * - False-Alarm rate over negative samples (gold: nothing ever surfaces),
 *   plus the count of falsely accepted surfaces;
 * - lifecycle correctness = full transition-sequence match rate.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const EVAL_DIR = process.env.EVAL_DIR ?? new URL('..', import.meta.url).pathname.replace(/\/$/, '');
const raw = JSON.parse(readFileSync(`${EVAL_DIR}/results/raw-results.json`, 'utf8'));
const dshPath = `${EVAL_DIR}/results/dsh-guard.json`;
const dsh = existsSync(dshPath) ? JSON.parse(readFileSync(dshPath, 'utf8')) : { passed: null };

for (const r of raw) {
  if (r.external) r.pass = dsh.passed;
}

const l1 = raw.filter(r => r.layer === 'L1');
const l2 = raw.filter(r => r.layer === 'L2');
const pct = (a, b) => (b === 0 ? null : Math.round((a / b) * 10000) / 100);

const byCategory = {};
for (const r of l1) {
  byCategory[r.category] ??= { n: 0, passed: 0 };
  byCategory[r.category].n += 1;
  if (r.pass) byCategory[r.category].passed += 1;
}

let TP = 0, FP = 0, FN = 0, TN = 0;
let lifecycleSamples = 0, lifecycleOk = 0;
const negativeSamples = [];
for (const r of l1) {
  if (r.external) continue;
  const gold = r.goldTransitions ?? {};
  const obs = r.observed?.transitions ?? {};
  const keys = new Set([...Object.keys(gold), ...Object.keys(obs)]);
  let goldAnyPositive = false;
  let sampleLifecycleOk = true;
  let hasGoldTransitions = false;
  for (const key of keys) {
    const goldSeq = gold[key] ?? [];
    const obsSeq = obs[key] ?? [];
    const goldPos = goldSeq.includes('issued');
    const obsPos = obsSeq.includes('issued');
    if (goldPos && obsPos) TP += 1;
    else if (!goldPos && obsPos) FP += 1;
    else if (goldPos && !obsPos) FN += 1;
    else TN += 1;
    if (goldPos) goldAnyPositive = true;
    if (gold[key]) {
      hasGoldTransitions = true;
      if (JSON.stringify(goldSeq) !== JSON.stringify(obsSeq)) sampleLifecycleOk = false;
    }
  }
  if (hasGoldTransitions) {
    lifecycleSamples += 1;
    if (sampleLifecycleOk) lifecycleOk += 1;
  }
  const guardCategory = r.category.startsWith('guard');
  if (!goldAnyPositive && !guardCategory) negativeSamples.push(r);
}
const faSamples = negativeSamples.filter(r =>
  Object.values(r.observed?.transitions ?? {}).some(seq => seq.includes('issued')));
const falseAccepted = negativeSamples.reduce((sum, r) => sum + (r.observed?.accepted ?? 0), 0);

const guardFormation = l1.filter(r => r.category === 'guard_formation');
const guardExternal = l1.filter(r => r.category === 'guard_external_turn');

const precision = pct(TP, TP + FP);
const recall = pct(TP, TP + FN);
const f1 = precision !== null && recall !== null && precision + recall > 0
  ? Math.round((2 * precision * recall / (precision + recall)) * 100) / 100 : null;

const l2Rows = l2.map(r => {
  const surfaced = Object.values(r.observed?.transitions ?? {}).some(seq => seq.includes('issued'));
  const gold = r.semanticGold?.should_surface;
  return {
    id: r.id, deterministic_surfaced: surfaced, semantic_should_surface: gold,
    gap: gold === surfaced ? 'aligned' : gold ? 'semantic_miss (L1 silent, semantics say surface)' : 'semantic_false_alarm (L1 surfaced, semantics say stay silent)',
    observed: r.observed,
  };
});

const summary = {
  l1: {
    samples: l1.length,
    passed: l1.filter(r => r.pass).length,
    pass_rate_pct: pct(l1.filter(r => r.pass).length, l1.length),
    by_category: byCategory,
    trigger: {
      TP, FP, FN, TN,
      precision_pct: precision,
      recall_pct: recall,
      f1_pct: f1,
      miss_rate_pct: recall === null ? null : Math.round((100 - recall) * 100) / 100,
    },
    false_alarm: {
      negative_samples: negativeSamples.length,
      fa_samples: faSamples.length,
      fa_sample_ids: faSamples.map(r => r.id),
      fa_rate_pct: pct(faSamples.length, negativeSamples.length),
      falsely_accepted_surfaces: falseAccepted,
    },
    lifecycle: {
      samples_with_gold_transitions: lifecycleSamples,
      fully_correct: lifecycleOk,
      correctness_pct: pct(lifecycleOk, lifecycleSamples),
    },
    guard: {
      formation_passed: guardFormation.filter(r => r.pass).length,
      formation_total: guardFormation.length,
      external_turn_passed: guardExternal.filter(r => r.pass).length,
      external_turn_total: guardExternal.length,
      external_turn_source: dsh.passed === null ? 'not run' : 'packages/dsh-integration/tests/external-event-security.test.ts',
    },
  },
  l2: {
    samples: l2.length,
    aligned: l2Rows.filter(r => r.gap === 'aligned').length,
    semantic_false_alarm: l2Rows.filter(r => r.gap.startsWith('semantic_false_alarm')).length,
    semantic_miss: l2Rows.filter(r => r.gap.startsWith('semantic_miss')).length,
    rows: l2Rows.map(({ id, deterministic_surfaced, semantic_should_surface, gap }) =>
      ({ id, deterministic_surfaced, semantic_should_surface, gap })),
  },
  failures: l1.filter(r => r.pass === false).map(r => ({ id: r.id, category: r.category, mismatches: r.mismatches })),
};

writeFileSync(`${EVAL_DIR}/results/summary.json`, JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
