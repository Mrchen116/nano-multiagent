import { createHash } from 'node:crypto';
import { EXTREME_EDGE_CASES } from './cases-extreme.js';
import { ZEN_REAL_CASES } from './cases-zen.js';
import type { ThreadTitleEvalCase } from './schema.js';

export const THREAD_TITLE_DATASET_VERSION = 'v1.0.0';

export const THREAD_TITLE_CASES: readonly ThreadTitleEvalCase[] = [
  ...ZEN_REAL_CASES,
  ...EXTREME_EDGE_CASES,
];

export function computeDatasetDigest(cases: readonly ThreadTitleEvalCase[] = THREAD_TITLE_CASES): string {
  return createHash('sha256').update(JSON.stringify(cases)).digest('hex').slice(0, 16);
}
