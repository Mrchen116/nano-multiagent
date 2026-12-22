import type { WorkSyncErrorCode, WorkSyncStatus } from '@nano/product-contracts';
import { fail } from './context.js';

/** Only declared status/detail pairs may be emitted by Work ingestion. */
export function failWorkSync<S extends WorkSyncStatus>(statusCode: S, detail: WorkSyncErrorCode<S>): never {
  if (statusCode === 429) throw Object.assign(new Error(detail), { statusCode, detail, retry_after: 1 });
  fail(statusCode, detail);
}
