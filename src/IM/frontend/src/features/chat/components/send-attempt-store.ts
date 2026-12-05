import { randomUuid } from "../../../random-uuid";
import type { Attachment, ReplyReference } from '../chat-types';
import type { ComposerSnapshot } from './composer-draft-store';
import { openChatDatabase } from '../chat-local-db';

/** Frozen wire body. Private background is not part of it: the centre derives and freezes
 * the background with the message, so a retry must resend exactly this payload. */
export interface SendAttemptPayload {
  replyToMessageId?: string;
  threadRootMessageId?: string;
  text: string;
  attachments: Attachment[];
}

export type SendAttemptFailureKind = "retryable" | "non_retryable";

export interface SendAttempt extends SendAttemptPayload {
  userId: string;
  conversationId: string;
  key: string;
  draft: ComposerSnapshot;
  retryable: boolean;
  replyTo?: ReplyReference;
  createdAt?: string;
  enqueueSeq?: number;
  failureKind?: SendAttemptFailureKind;
  errorMessage?: string;
  errorCode?: string;
}

const generations = new Map<string, number>();
const keyGenerations = new Map<string, number>();
function generation(userId: string, conversationId?: string) {
  return `${generations.get(userId) ?? 0}:${generations.get(JSON.stringify([userId,conversationId])) ?? 0}`;
}
function keyGeneration(userId: string, conversationId: string, key: string): number {
  return keyGenerations.get(JSON.stringify([userId, conversationId, key])) ?? 0;
}
function bumpKeyGeneration(userId: string, conversationId: string, key: string): void {
  const id = JSON.stringify([userId, conversationId, key]);
  keyGenerations.set(id, (keyGenerations.get(id) ?? 0) + 1);
}

function sortAttempts(items: SendAttempt[]): SendAttempt[] {
  return [...items].sort((a, b) => {
    const seqA = a.enqueueSeq ?? Number.MAX_SAFE_INTEGER;
    const seqB = b.enqueueSeq ?? Number.MAX_SAFE_INTEGER;
    if (seqA !== seqB) return seqA - seqB;
    const timeA = a.createdAt ?? "";
    const timeB = b.createdAt ?? "";
    if (timeA !== timeB) return timeA.localeCompare(timeB);
    return a.key.localeCompare(b.key);
  });
}

async function transact<T>(mode: IDBTransactionMode, operation: (store: IDBObjectStore, result: (value:T)=>void) => void): Promise<T> {
  const db = await openChatDatabase();
  return new Promise((resolve,reject) => {
    const transaction = db.transaction('attempts',mode);
    let value: T;
    transaction.oncomplete = () => { db.close(); resolve(value); };
    transaction.onabort = () => { db.close(); reject(transaction.error ?? new Error('Send attempt storage aborted')); };
    transaction.onerror = () => { /* onabort reports the transaction failure. */ };
    try { operation(transaction.objectStore('attempts'),next => {value=next;}); }
    catch (error) { transaction.abort(); reject(error); }
  });
}

/** Read submitted snapshots for one account and chat, ordered by local enqueue order.
 *
 * Args:
 *   userId: Authenticated account owning the snapshots.
 *   conversationId: Chat whose submitted attempts should be recovered.
 * Returns:
 *   Persisted attempts; ordinary unsent drafts are never stored here.
 */
export async function listSendAttempts(userId: string, conversationId: string): Promise<SendAttempt[]> {
  const rows = await transact<SendAttempt[]>('readonly',(store,result) => {
    const request = store.index('conversation').getAll([userId,conversationId]);
    request.onsuccess = () => result(request.result as SendAttempt[]);
  });
  return sortAttempts(rows);
}

/** Read all submitted snapshots across every conversation owned by this account.
 *
 * Args:
 *   userId: Authenticated account owning the snapshots.
 * Returns:
 *   All persisted attempts sorted by local enqueue order.
 */
export async function listAllSendAttempts(userId: string): Promise<SendAttempt[]> {
  const rows = await transact<SendAttempt[]>('readonly', (store, result) => {
    const request = store.index('user').getAll(userId);
    request.onsuccess = () => result(request.result as SendAttempt[]);
  });
  return sortAttempts(rows);
}

export interface PrepareSendAttemptOptions {
  key?: string;
  replyTo?: ReplyReference;
  createdAt?: string;
  enqueueSeq?: number;
}

/** Persist an immutable send before its first POST while allowing multiple concurrent attempts.
 *
 * Args:
 *   userId: Authenticated account owning the local snapshot.
 *   conversationId: Chat receiving this explicit send.
 *   draft: Submitted composer content and revision.
 *   payload: Frozen wire body: the content, thread root, quote and attachment references that decide identity.
 *   options: Optional pre-allocated idempotency key and optimistic display metadata.
 * Returns:
 *   Existing matching attempt or a newly persisted UUID attempt.
 */
export async function prepareSendAttempt(
  userId: string,
  conversationId: string,
  draft: ComposerSnapshot,
  payload: SendAttemptPayload,
  options?: PrepareSendAttemptOptions,
): Promise<SendAttempt> {
  const epoch = generation(userId,conversationId);
  const keyEpoch = options?.key ? keyGeneration(userId, conversationId, options.key) : undefined;
  return transact('readwrite',(store,result) => {
    const request = store.index('conversation').getAll([userId,conversationId]);
    request.onsuccess = () => {
      if (
        epoch !== generation(userId,conversationId)
        || (options?.key && keyEpoch !== keyGeneration(userId, conversationId, options.key))
      ) { store.transaction.abort(); return; }
      const previous = request.result as SendAttempt[];
      if (options?.key) {
        const byKey = previous.find(item => item.key === options.key);
        if (byKey) { result(byKey); return; }
      }
      // Compare the fields that decide the message, not the whole stored row: rows written
      // before this unit also carry a `contexts` field the centre now ignores, and treating
      // them as a different payload would POST a second copy instead of retrying the original.
      const existing = !options?.key && draft.revision
        ? previous.find(item => item.retryable && item.draft.revision === draft.revision
          && item.replyToMessageId === payload.replyToMessageId
          && item.threadRootMessageId === payload.threadRootMessageId
          && item.text === payload.text
          && JSON.stringify(item.attachments) === JSON.stringify(payload.attachments))
        : undefined;
      if (existing) { result(existing); return; }
      const attempt: SendAttempt = structuredClone({
        userId,
        conversationId,
        key: options?.key ?? randomUuid(),
        draft: {...draft, uploads: []},
        ...payload,
        ...(options?.replyTo ? { replyTo: options.replyTo } : draft.replyTo ? { replyTo: draft.replyTo } : {}),
        createdAt: options?.createdAt ?? new Date().toISOString(),
        ...(options?.enqueueSeq !== undefined ? { enqueueSeq: options.enqueueSeq } : {}),
        retryable: true,
      });
      store.put(attempt);
      result(attempt);
    };
  });
}

/** Persist failure metadata on an existing attempt so reload recovery restores accurate state.
 *
 * Args:
 *   attempt: Account, conversation and attempt key identifying the row.
 *   failure: Failure classification, localized reason, and optional server error code.
 */
export async function updateSendAttemptFailure(
  attempt: Pick<SendAttempt, 'userId' | 'conversationId' | 'key'>,
  failure: { failureKind: SendAttemptFailureKind; errorMessage?: string; errorCode?: string },
): Promise<void> {
  const epoch = generation(attempt.userId, attempt.conversationId);
  const keyEpoch = keyGeneration(attempt.userId, attempt.conversationId, attempt.key);
  await transact<void>('readwrite', (store, result) => {
    const request = store.get([attempt.userId, attempt.conversationId, attempt.key]);
    request.onsuccess = () => {
      if (
        epoch !== generation(attempt.userId, attempt.conversationId)
        || keyEpoch !== keyGeneration(attempt.userId, attempt.conversationId, attempt.key)
      ) { store.transaction.abort(); return; }
      const current = request.result as SendAttempt | undefined;
      if (current) {
        store.put({
          ...current,
          retryable: failure.failureKind === 'retryable',
          failureKind: failure.failureKind,
          errorMessage: failure.errorMessage,
          errorCode: failure.errorCode,
        });
      }
      result(undefined);
    };
  });
}

/** Remove one confirmed or permanently rejected identity.
 *
 * Args:
 *   attempt: Exact account, conversation and key to remove.
 */
export function removeSendAttempt(attempt: Pick<SendAttempt, 'userId' | 'conversationId' | 'key'>): Promise<void> {
  bumpKeyGeneration(attempt.userId, attempt.conversationId, attempt.key);
  return transact('readwrite',(store,result) => {
    store.delete([attempt.userId,attempt.conversationId,attempt.key]);
    result(undefined);
  });
}

/** Clear revoked snapshots and invalidate writes already awaiting storage.
 *
 * Args:
 *   userId: Signed-out or revoked account.
 *   conversationId: Revoked chat; omit to clear the entire account.
 */
export function forgetSendAttempts(userId: string, conversationId?: string): Promise<void> {
  const key = conversationId === undefined ? userId : JSON.stringify([userId,conversationId]);
  generations.set(key,(generations.get(key) ?? 0)+1);
  return transact('readwrite',(store,result) => {
    const request = conversationId === undefined ? store.index('user').getAllKeys(userId)
      : store.index('conversation').getAllKeys([userId,conversationId]);
    request.onsuccess = () => { for (const key of request.result) store.delete(key); result(undefined); };
  });
}
