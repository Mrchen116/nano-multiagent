import { WORK_SYNC_ERROR_STATUS, type WorkSyncErrorCode } from '@nano/product-contracts';
import { fail } from './context.js';

/** Keep the wire status and retry hint tied to the declared ingestion error. */
export function failWorkSync(detail: WorkSyncErrorCode): never {
  const statusCode = WORK_SYNC_ERROR_STATUS[detail];
  if (statusCode === 429) throw Object.assign(new Error(detail), { statusCode, detail, retry_after: 1 });
  fail(statusCode, detail);
}
