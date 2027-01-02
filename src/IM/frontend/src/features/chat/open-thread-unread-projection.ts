import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { QueryClient } from "@tanstack/react-query";
import { markConversationRead } from "./chat-api";
import type { Conversation, UnreadThreadSummary } from "./chat-types";

export interface ActiveOpenThreadUnreadProjection {
  conversationId: string;
  unreadCount: number;
  mainUnreadCount: number;
  unreadThreadCount: number;
}

let currentProjection: ActiveOpenThreadUnreadProjection | null = null;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot() {
  return currentProjection;
}

/** Publish the active conversation's open-thread unread projection so outer chrome stays in sync. */
export function setActiveOpenThreadUnreadProjection(next: ActiveOpenThreadUnreadProjection | null): void {
  if (
    currentProjection === next
    || (currentProjection !== null
      && next !== null
      && currentProjection.conversationId === next.conversationId
      && currentProjection.unreadCount === next.unreadCount
      && currentProjection.mainUnreadCount === next.mainUnreadCount
      && currentProjection.unreadThreadCount === next.unreadThreadCount)
  ) {
    return;
  }
  currentProjection = next;
  emit();
}

/** Apply the active open-thread unread projection to a conversation list (e.g. AppShell nav badge). */
export function useProjectedConversationsForOpenThread(conversations: Conversation[]): Conversation[] {
  const projection = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return useMemo(() => {
    if (!projection) return conversations;
    let changed = false;
    const mapped = conversations.map((conversation) => {
      if (conversation.id !== projection.conversationId) return conversation;
      if (
        conversation.unread_count === projection.unreadCount
        && conversation.main_unread_count === projection.mainUnreadCount
        && conversation.unread_thread_count === projection.unreadThreadCount
      ) {
        return conversation;
      }
      changed = true;
      return {
        ...conversation,
        unread_count: projection.unreadCount,
        main_unread_count: projection.mainUnreadCount,
        unread_thread_count: projection.unreadThreadCount,
      };
    });
    return changed ? mapped : conversations;
  }, [conversations, projection]);
}

/** Project the active conversation's sidebar unread summary while a side thread is open or flushing read. */
export function projectSidebarConversationForOpenThread(
  conversation: Conversation,
  options: {
    activeConversationId: string | undefined;
    historyReady: boolean;
    unreadThreads: readonly UnreadThreadSummary[];
    openThreadId: string | null;
    pendingReadThreadIds: ReadonlySet<string>;
  },
): Conversation {
  const { activeConversationId, historyReady, unreadThreads, openThreadId, pendingReadThreadIds } = options;
  if (
    conversation.id !== activeConversationId
    || !historyReady
    || (openThreadId === null && pendingReadThreadIds.size === 0)
  ) {
    return conversation;
  }
  const visibleThreads = unreadThreads.filter(
    (item) => item.root_message_id !== openThreadId && !pendingReadThreadIds.has(item.root_message_id),
  );
  const visibleThreadCount = visibleThreads.length;
  const visibleThreadReplySum = visibleThreads.reduce((sum, item) => sum + Math.max(0, item.unread_count), 0);
  const serverThreadReplySum = unreadThreads.reduce((sum, item) => sum + Math.max(0, item.unread_count), 0);
  const mainUnread =
    conversation.main_unread_count !== undefined
      ? Math.max(0, conversation.main_unread_count)
      : Math.max(0, conversation.unread_count - serverThreadReplySum);
  const nextUnread = mainUnread + visibleThreadReplySum;
  if (
    conversation.unread_count === nextUnread
    && conversation.main_unread_count === mainUnread
    && conversation.unread_thread_count === visibleThreadCount
  ) {
    return conversation;
  }
  return {
    ...conversation,
    unread_count: nextUnread,
    main_unread_count: mainUnread,
    unread_thread_count: visibleThreadCount,
  };
}

interface OpenThreadUnreadCoordinationOptions {
  conversationId: string | undefined;
  conversationIdRef: React.RefObject<string | undefined>;
  activeConversation: Conversation | null | undefined;
  localConversations: Conversation[];
  ordinaryConversations: Conversation[];
  personalConversationId: string | undefined;
  historyReady: boolean;
  unreadThreads: readonly UnreadThreadSummary[];
  effectiveOpenThreadId: string | null;
  canTrackLiveReading: boolean;
  queryClient: QueryClient;
}

/** Coordinate in-flight thread reads and sidebar/nav-rail unread projection for the active open thread. */
export function useOpenThreadUnreadCoordination({
  conversationId,
  conversationIdRef,
  activeConversation,
  localConversations,
  ordinaryConversations,
  personalConversationId,
  historyReady,
  unreadThreads,
  effectiveOpenThreadId,
  canTrackLiveReading,
  queryClient,
}: OpenThreadUnreadCoordinationOptions) {
  const pendingReadThreadCountsRef = useRef(new Map<string, number>());
  const [pendingReadThreadIds, setPendingReadThreadIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    pendingReadThreadCountsRef.current.clear();
    setPendingReadThreadIds(new Set());
  }, [conversationId]);

  const handleReadThreadMessage = useCallback(
    async (rootId: string, messageId: string) => {
      if (!activeConversation || !canTrackLiveReading) return false;
      if (activeConversation.is_member === false || activeConversation.is_observer === true) return false;
      const targetConversationId = activeConversation.id;
      const counts = pendingReadThreadCountsRef.current;
      counts.set(rootId, (counts.get(rootId) ?? 0) + 1);
      setPendingReadThreadIds(new Set(counts.keys()));
      try {
        await markConversationRead(targetConversationId, messageId, []);
        void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
        return true;
      } catch {
        return false;
      } finally {
        if (conversationIdRef.current === targetConversationId) {
          const next = (counts.get(rootId) ?? 1) - 1;
          if (next <= 0) counts.delete(rootId);
          else counts.set(rootId, next);
          setPendingReadThreadIds(new Set(counts.keys()));
        }
      }
    },
    [activeConversation, canTrackLiveReading, queryClient, conversationIdRef],
  );

  const projectionOptions = useMemo(
    () => ({
      activeConversationId: conversationId,
      historyReady,
      unreadThreads,
      openThreadId: effectiveOpenThreadId,
      pendingReadThreadIds,
    }),
    [conversationId, historyReady, unreadThreads, effectiveOpenThreadId, pendingReadThreadIds],
  );

  const projectedOrdinaryConversations = useMemo(
    () => ordinaryConversations.map((conv) => projectSidebarConversationForOpenThread(conv, projectionOptions)),
    [ordinaryConversations, projectionOptions],
  );

  const projectedPersonalConversation = useMemo(() => {
    if (!personalConversationId) return undefined;
    const raw = localConversations.find((c) => c.id === personalConversationId);
    return raw ? projectSidebarConversationForOpenThread(raw, projectionOptions) : undefined;
  }, [personalConversationId, localConversations, projectionOptions]);

  useEffect(() => {
    const rawActive =
      (conversationId ? localConversations.find((c) => c.id === conversationId) : undefined)
      ?? activeConversation;
    if (!rawActive || !conversationId) {
      setActiveOpenThreadUnreadProjection(null);
      return;
    }
    const projected = projectSidebarConversationForOpenThread(rawActive, projectionOptions);
    if (projected === rawActive) {
      setActiveOpenThreadUnreadProjection(null);
      return;
    }
    setActiveOpenThreadUnreadProjection({
      conversationId: projected.id,
      unreadCount: projected.unread_count,
      mainUnreadCount: projected.main_unread_count ?? 0,
      unreadThreadCount: projected.unread_thread_count ?? 0,
    });
  }, [localConversations, activeConversation, conversationId, projectionOptions]);

  useEffect(() => () => setActiveOpenThreadUnreadProjection(null), []);

  return {
    pendingReadThreadIds,
    handleReadThreadMessage,
    projectedOrdinaryConversations,
    projectedPersonalConversation,
  };
}
