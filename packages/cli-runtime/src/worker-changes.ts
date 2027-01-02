import { createHash } from 'node:crypto';
import type { TraceItem } from './worker-inspection.js';

export interface ChangeClock {
  through: number;
  evictedThrough: number;
}

type View = 'activity' | 'messages';
type Owner = { rootId: string; workerId: string };
type History = { items: TraceItem[]; changeClock?: ChangeClock };

/** Order changes independently of the original item position, including DSH tool results. */
export function changePosition(item: TraceItem) {
  return item.changeSeq ?? item.seq;
}

function latest(trace: History) {
  return trace.changeClock?.through ?? trace.items.reduce((n, item) => Math.max(n, changePosition(item)), -1);
}

/** Bind a position to one authorized view without exposing session IDs. This is not an access check. */
export function changeCursor(owner: Owner, view: View, trace: History, position = latest(trace)) {
  const scope = JSON.stringify([owner.rootId, owner.workerId, view, position]);
  return position + '.' + createHash('sha256').update(scope).digest('base64url').slice(0, 22);
}

/** Validate after ownership checks. A missing settlement must never look like an empty delta. */
export function changeStart(owner: Owner, view: View, trace: History, cursor: string) {
  const position = Number(cursor.split('.', 1)[0]);
  if (!Number.isSafeInteger(position) || position < -1 || changeCursor(owner, view, trace, position) !== cursor) {
    throw new Error('Invalid since_cursor for this worker or view. Read the latest page again.');
  }
  if (position < (trace.changeClock?.evictedThrough ?? -1) || position > latest(trace)) {
    throw new Error('Worker history gap. Read the latest page without since_cursor to get a new checkpoint.');
  }
  return position;
}
