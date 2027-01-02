import type { PersonalAgentState } from "../personal-agent/personal-agent-api";
import { openChatDatabase } from "./chat-local-db";
import type { Conversation } from "./chat-types";

export const MAX_CACHED_CONVERSATIONS = 200;

type SnapshotKind = "conversations" | "personal_agent";

interface ChatSnapshotRecord {
  userId: string;
  kind: SnapshotKind;
  updatedAt: number;
  data: unknown;
}

export interface ChatListCacheSnapshot {
  conversations: Conversation[] | null;
  personalAgent: PersonalAgentState | null;
}

const SNAPSHOT_STORE = "chat_snapshots";
const userGenerations = new Map<string, number>();
let originGeneration = 0;

/** Return the current monotonic cache write generation for `userId`. */
export function getChatCacheGeneration(userId: string): number {
  return originGeneration + (userGenerations.get(userId) ?? 0);
}

function bumpUserGeneration(userId: string): number {
  const next = (userGenerations.get(userId) ?? 0) + 1;
  userGenerations.set(userId, next);
  return originGeneration + next;
}

function bumpAllGenerations(): void {
  originGeneration += 1;
  for (const [uid, gen] of userGenerations.entries()) {
    userGenerations.set(uid, gen + 1);
  }
}

function conversationSortTimestamp(conversation: Conversation): number {
  const raw = conversation.last_message_at ?? conversation.created_at;
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Order conversations with pinned items first, then most recently active descending. */
export function compareConversationsPinnedFirst(left: Conversation, right: Conversation): number {
  const leftPinned = Boolean(left.is_pinned);
  const rightPinned = Boolean(right.is_pinned);
  if (leftPinned !== rightPinned) return leftPinned ? -1 : 1;
  return conversationSortTimestamp(right) - conversationSortTimestamp(left);
}

function truncateConversations(items: readonly Conversation[]): Conversation[] {
  if (items.length <= MAX_CACHED_CONVERSATIONS) {
    return [...items];
  }
  return [...items]
    .sort(compareConversationsPinnedFirst)
    .slice(0, MAX_CACHED_CONVERSATIONS);
}

async function withSnapshotStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T | null> {
  if (typeof indexedDB === "undefined") return null;
  let db: IDBDatabase | null = null;
  try {
    db = await openChatDatabase();
    const tx = db.transaction(SNAPSHOT_STORE, mode);
    const store = tx.objectStore(SNAPSHOT_STORE);
    const result = await run(store);
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    return result;
  } catch {
    // Restricted privacy contexts or quota errors degrade cleanly to memory-only behavior.
    return null;
  } finally {
    db?.close();
  }
}

function readRequest<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Load the cached conversation summary list and personal-agent snapshot for `userId`. */
export async function loadChatListCache(userId: string): Promise<ChatListCacheSnapshot> {
  const result = await withSnapshotStore("readonly", async (store) => {
    const [convRecord, paRecord] = await Promise.all([
      readRequest(store.get([userId, "conversations"]) as IDBRequest<ChatSnapshotRecord | undefined>),
      readRequest(store.get([userId, "personal_agent"]) as IDBRequest<ChatSnapshotRecord | undefined>),
    ]);
    const conversations = Array.isArray(convRecord?.data) ? (convRecord.data as Conversation[]) : null;
    const personalAgent =
      paRecord?.data && typeof paRecord.data === "object" && !Array.isArray(paRecord.data)
        ? (paRecord.data as PersonalAgentState)
        : null;
    return { conversations, personalAgent };
  });
  return result ?? { conversations: null, personalAgent: null };
}

/** Persist the latest conversation summaries (capped at 200 most recently active) for `userId`. */
export async function saveConversationsCache(
  userId: string,
  items: readonly Conversation[],
  expectedGeneration?: number,
): Promise<void> {
  if (expectedGeneration !== undefined && getChatCacheGeneration(userId) !== expectedGeneration) return;
  const bounded = truncateConversations(items);
  await withSnapshotStore("readwrite", async (store) => {
    // Re-check generation inside the transaction so a concurrent sign-out cannot be overwritten.
    if (expectedGeneration !== undefined && getChatCacheGeneration(userId) !== expectedGeneration) return;
    const record: ChatSnapshotRecord = {
      userId,
      kind: "conversations",
      updatedAt: Date.now(),
      data: bounded,
    };
    await readRequest(store.put(record));
  });
}

/** Persist the latest personal-agent summary state for `userId`. */
export async function savePersonalAgentCache(
  userId: string,
  data: PersonalAgentState,
  expectedGeneration?: number,
): Promise<void> {
  if (expectedGeneration !== undefined && getChatCacheGeneration(userId) !== expectedGeneration) return;
  await withSnapshotStore("readwrite", async (store) => {
    if (expectedGeneration !== undefined && getChatCacheGeneration(userId) !== expectedGeneration) return;
    const record: ChatSnapshotRecord = {
      userId,
      kind: "personal_agent",
      updatedAt: Date.now(),
      data,
    };
    await readRequest(store.put(record));
  });
}

/** Remove any cached personal-agent snapshot for `userId` (e.g. immediately after PA deletion). */
export async function clearPersonalAgentCache(userId: string): Promise<void> {
  const generation = getChatCacheGeneration(userId);
  await withSnapshotStore("readwrite", async (store) => {
    if (getChatCacheGeneration(userId) !== generation) return;
    await readRequest(store.delete([userId, "personal_agent"]));
  });
}

/** Immediately remove a deleted or revoked conversation from `userId`'s cached summary list. */
export async function removeConversationFromCache(userId: string, conversationId: string): Promise<void> {
  const generation = getChatCacheGeneration(userId);
  await withSnapshotStore("readwrite", async (store) => {
    if (getChatCacheGeneration(userId) !== generation) return;
    const existing = await readRequest(
      store.get([userId, "conversations"]) as IDBRequest<ChatSnapshotRecord | undefined>,
    );
    if (!existing || !Array.isArray(existing.data)) return;
    const next = (existing.data as Conversation[]).filter((chat) => chat.id !== conversationId);
    if (next.length === existing.data.length) return;
    await readRequest(
      store.put({
        userId,
        kind: "conversations",
        updatedAt: Date.now(),
        data: next,
      } satisfies ChatSnapshotRecord),
    );
  });
}

/** Clear all cached chat snapshots for a single user and invalidate in-flight writes. */
export async function forgetChatListCache(userId: string): Promise<void> {
  bumpUserGeneration(userId);
  await withSnapshotStore("readwrite", async (store) => {
    const index = store.index("user");
    const keys = await readRequest(index.getAllKeys(userId));
    await Promise.all(keys.map((key) => readRequest(store.delete(key))));
  });
}

/** Clear every cached chat snapshot in the current origin/Desktop-service database. */
export async function forgetAllOriginChatListCaches(): Promise<void> {
  bumpAllGenerations();
  await withSnapshotStore("readwrite", async (store) => {
    await readRequest(store.clear());
  });
}
