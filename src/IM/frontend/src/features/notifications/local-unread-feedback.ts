import { useSyncExternalStore } from "react";

import type { Conversation } from "../chat/chat-types";

const locallyUnreadConversationIds = new Map<string, number>();
const listeners = new Set<() => void>();
let revision = 0;
let writeGeneration = 0;

function emitChange(): void {
  revision += 1;
  for (const listener of [...listeners]) listener();
}

export function markLocalUnreadFeedback(conversationId: string): void {
  writeGeneration += 1;
  locallyUnreadConversationIds.set(conversationId, writeGeneration);
  emitChange();
}

export function clearLocalUnreadFeedback(conversationId: string): void {
  if (!locallyUnreadConversationIds.delete(conversationId)) return;
  emitChange();
}

export function snapshotLocalUnreadFeedback(): Map<string, number> {
  return new Map(locallyUnreadConversationIds);
}

/**
 * Remove only entries whose local unread generation did not advance after `snapshot` was captured,
 * so a new live message arriving during an async recovery refetch is never erased.
 */
export function clearLocalUnreadFeedbackIfUnchanged(snapshot: ReadonlyMap<string, number>): void {
  let changed = false;
  for (const [conversationId, generation] of snapshot.entries()) {
    if (locallyUnreadConversationIds.get(conversationId) === generation) {
      locallyUnreadConversationIds.delete(conversationId);
      changed = true;
    }
  }
  if (changed) emitChange();
}

export function resetLocalUnreadFeedback(): void {
  if (locallyUnreadConversationIds.size === 0) return;
  locallyUnreadConversationIds.clear();
  emitChange();
}

export function hasLocalUnreadFeedback(conversationId: string): boolean {
  return locallyUnreadConversationIds.has(conversationId);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): number {
  return revision;
}

/** Merge this tab's live unseen feedback without mutating authoritative query data. */
export function useLocalUnreadFeedback(conversations: Conversation[]): Conversation[] {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  if (locallyUnreadConversationIds.size === 0) return conversations;
  return conversations.map((conversation) =>
    locallyUnreadConversationIds.has(conversation.id) && conversation.unread_count === 0
      ? { ...conversation, unread_count: 1 }
      : conversation
  );
}
