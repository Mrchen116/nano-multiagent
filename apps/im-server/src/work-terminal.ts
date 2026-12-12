import type { WorkEndFields } from '@nano/product-contracts';

/** Keep Work history and aggregate execution outcomes on the same terminal semantics. */
export function workTerminalStatus(kind: string, payload: WorkEndFields): string {
  if (payload.status) return payload.status;
  if (kind === 'run_cancelled' || ['cancelled', 'aborted', 'interrupted'].includes(payload.stop_reason ?? '')) return 'interrupted';
  if (kind === 'run_failed' || payload.completed === false || payload.error) return 'failed';
  return 'completed';
}
