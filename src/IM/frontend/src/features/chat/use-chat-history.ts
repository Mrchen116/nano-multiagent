import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useReducer,
  useRef,
  useState,
  type RefObject,
  type Dispatch,
  type SetStateAction
} from "react";
import { listMessages, type ListMessagesResult } from "./chat-api";
import { emptyConversationState } from "./chat-stream-reducer";
import { createDeltaBatcher, type DeltaBatcher } from "./delta-batcher";
import { createThreadRefresh, isUnreadMetadataPatchedSnapshot } from "./chat-event-refresh";
import { pruneContextMessage, pruneDiscardedHistory, retireChatReadCache } from "./chat-read-cache";
import type { UnreadThreadJumpOutcome } from "./components/thread-unread-jump-pill";
import type { Conversation, Message, PermissionRequest, TimelineItem, UnreadThreadSummary, WsEvent } from "./chat-types";
import {
  clearMessageTargetHighlight,
  flashMessageTarget,
  notifyMessageScrollerNavigation
} from "./components/message-navigation";
import { streamReducer } from "./workspace-timeline";

export const HISTORY_PAGE_SIZE = 50;

interface ChatHistoryOptions {
  conversationId: string | undefined;
  conversationIdRef: RefObject<string | undefined>;
  chatRootRef: RefObject<HTMLDivElement | null>;
  selfUserId: string | null;
  deniedConversation: RefObject<string | undefined>;
  activeConversation: Conversation | null;
  messagesQuery: UseQueryResult<ListMessagesResult>;
  conversations: Conversation[] | undefined;
  cleanupRevisions: RefObject<Map<string, number>>;
  setObservedCleanup: Dispatch<SetStateAction<Record<string, number>>>;
  setCleanupAnchor: Dispatch<SetStateAction<{ conversationId: string; messageId: string; } | null>>;
  sendersById: Record<string, string | undefined>;
}

export function useChatHistory({
  conversationId, conversationIdRef, chatRootRef, selfUserId, deniedConversation,
  activeConversation, messagesQuery, conversations, cleanupRevisions, setObservedCleanup,
  setCleanupAnchor, sendersById
}: ChatHistoryOptions) {
  const queryClient = useQueryClient();
  const [unreadThreads, setUnreadThreads] = useState<UnreadThreadSummary[]>([]);
  const [initialUnreadAnchor, setInitialUnreadAnchor] = useState<{
    conversationId: string;
    firstUnreadMessageId: string | null;
  } | null>(null);
  const visitUnreadBaselineRef = useRef<{ conversationId: string | undefined; dataUpdatedAt: number }>({
    conversationId,
    dataUpdatedAt: messagesQuery.dataUpdatedAt,
  });
  if (visitUnreadBaselineRef.current.conversationId !== conversationId) {
    // Capture the warm-cache timestamp already present when entering this conversation so we
    // wait for a post-entry fetch instead of latching stale `first_unread_message_id`.
    visitUnreadBaselineRef.current = {
      conversationId,
      dataUpdatedAt: messagesQuery.dataUpdatedAt,
    };
  }
  const jumpAbortRef = useRef<AbortController | null>(null);
  const [historyCursor, setHistoryCursor] = useState<string | null>(null);
  const [hasMoreHistory, setHasMoreHistory] = useState<boolean | null>(null);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const olderMessageIdsRef = useRef<Set<string> | null>(null);
  const historyRequestRef = useRef<{ conversationId: string; cursor: string; controller: AbortController } | null>(null);
  const messagesQueryFetchingRef = useRef(false);
  // M5: reset should converge to REST history, except for live rows accepted
  // while that same history request is still in flight.
  const pendingLiveMessageIdsRef = useRef(new Set<string>());
  // Keep tombstones from the visible visit until its reducer has relinquished the page.
  const visitDiscards = useRef(new Set<string>());
  const pendingDiscardedMessageIdsRef = useRef(new Set<string>());

  // Captures the latest sendersById via a ref so a fresh agents fetch becomes
  // visible to in-flight reducer dispatches without recreating the user stream.
  const sendersByIdRef = useRef(sendersById);
  sendersByIdRef.current = sendersById;

  const [streamState, dispatch] = useReducer(streamReducer, emptyConversationState);
  const deltaBatcherRef = useRef<DeltaBatcher<WsEvent> | null>(null);
  if (!deltaBatcherRef.current) {
    deltaBatcherRef.current = createDeltaBatcher<WsEvent>((events) => {
      dispatch({ type: "events", events, sendersById: sendersByIdRef.current });
    });
  }
  const [threadRefresh] = useState(() => createThreadRefresh(
    message => dispatch({ type: "patch_thread_root", message }),
    setUnreadThreads,
  ));
  messagesQueryFetchingRef.current = messagesQuery.isFetching;

  // Persistent cache for token_usage (and delivery_status) so that switching
  // browser tabs — which triggers React Query refetchOnWindowFocus — does not
  // wipe token chips.  REST history never carries token_usage; only WS
  // message.completed provides it.  The cache survives across resets.
  const tokenUsageCache = useRef(new Map<string, { conversationId: string; token_usage: NonNullable<Message["token_usage"]>; delivery_status: Message["delivery_status"] }>());

  function visibleReadingAnchor() {
    const viewport = chatRootRef.current?.querySelector(".chat-pane-messages");
    if (!viewport || viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop <= 80) return null;
    const top = viewport.getBoundingClientRect().top;
    return Array.from(viewport.querySelectorAll<HTMLElement>("[data-message-id]"))
      .find(row => row.getBoundingClientRect().bottom > top)?.dataset.messageId ?? null;
  }

  function observeExecutionCleanup(id: string, revision = 0, priorAnchor?: string | null) {
    if (!Number.isSafeInteger(revision) || revision <= (cleanupRevisions.current.get(id) ?? 0)) return false;
    cleanupRevisions.current.set(id, revision);
    setObservedCleanup(current => ({ ...current, [id]: revision }));
    forgetPendingReads(id);
    // Old query generations can never seed the active stream again.
    retireChatReadCache(queryClient, id, revision);
    if (conversationIdRef.current === id) {
      threadRefresh.reset();
      const messageId = priorAnchor ?? visibleReadingAnchor();
      setCleanupAnchor(messageId ? { conversationId: id, messageId } : null);
      retireActiveTimeline(id);
    }
    return true;
  }

  // Whenever the stream receives a completed message with token_usage, write
  // it into the persistent cache.
  useEffect(() => {
    for (const m of streamState.messages) {
      if (m.token_usage && m.delivery_status === "completed") {
        tokenUsageCache.current.set(m.id, { conversationId: m.conversation_id, token_usage: m.token_usage, delivery_status: m.delivery_status });
      }
    }
  }, [streamState.messages]);

  useEffect(() => {
    for (const chat of conversations ?? []) observeExecutionCleanup(chat.id, chat.execution_cleanup_revision);
    if (activeConversation) observeExecutionCleanup(activeConversation.id, activeConversation.execution_cleanup_revision);
  }, [conversations, activeConversation]);


  function forgetPendingReads(id: string) {
    if (historyRequestRef.current?.conversationId === id) {
      historyRequestRef.current.controller.abort();
      historyRequestRef.current = null;
    }
    for (const [messageId, usage] of tokenUsageCache.current) {
      if (usage.conversationId === id) tokenUsageCache.current.delete(messageId);
    }
  }

  function retireActiveTimeline(id: string) {
    pendingLiveMessageIdsRef.current.clear();
    pendingDiscardedMessageIdsRef.current.clear();
    olderMessageIdsRef.current = null;
    setHistoryCursor(null);
    setHasMoreHistory(null);
    setIsLoadingHistory(false);
    deltaBatcherRef.current?.clear();
    dispatch({ type: "retire_history", conversationId: id });
  }

  function retireHistory(id: string) {
    forgetPendingReads(id);
    if (conversationIdRef.current === id) retireActiveTimeline(id);
  }

  function beginRecovery() {
    threadRefresh.reset();
    const priorAnchor = visibleReadingAnchor();
    // Recovery can skip discards, so only an ordinary refresh retains older pages.
    olderMessageIdsRef.current = null;
    return priorAnchor;
  }

  function applyStreamEvent(chatEvent: WsEvent | null) {
    if (chatEvent?.type === "message.discarded") {
      if (chatEvent.conversation_id === conversationIdRef.current) visitDiscards.current.add(chatEvent.message_id);
      else pruneDiscardedHistory(queryClient, chatEvent.conversation_id, new Set([chatEvent.message_id]));
      pruneContextMessage(queryClient, chatEvent.conversation_id, chatEvent.message_id);
    }
    if (chatEvent && chatEvent.conversation_id === conversationIdRef.current) {
      if (messagesQueryFetchingRef.current && chatEvent.type !== "agent.config.changed") {
        if (chatEvent.type === "message.discarded") {
          pendingLiveMessageIdsRef.current.delete(chatEvent.message_id);
          pendingDiscardedMessageIdsRef.current.add(chatEvent.message_id);
        } else {
          pendingDiscardedMessageIdsRef.current.delete(chatEvent.message_id);
          pendingLiveMessageIdsRef.current.add(chatEvent.message_id);
        }
      }
      if (chatEvent.type === "message.delta") {
        deltaBatcherRef.current?.enqueue(chatEvent);
      } else {
        deltaBatcherRef.current?.flush();
        dispatch({ type: "event", event: chatEvent, sendersById: sendersByIdRef.current });
      }
    }
  }

  function confirmApproval(id: string, messageId: string, request: PermissionRequest, hasContextWindow: boolean) {
    if (request.status !== "resolved" || !request.decision) return;
    // A detail refresh can beat the stream. Both must converge on the same request.
    dispatch({type: "event", event: {
      type: "permission.resolved", conversation_id: id, message_id: messageId,
      request_id: request.request_id, decision: request.decision, permission_request: request,
    }});
    if (hasContextWindow) void queryClient.invalidateQueries({queryKey: ["chat", "message-context", id]});
  }

  function appendCreated(created: Message) {
    // HTTP success and attempt recovery share the message-id merge so either may
    // arrive before or after the WS echo and an in-flight history response.
    if (messagesQueryFetchingRef.current) {
      pendingDiscardedMessageIdsRef.current.delete(created.id);
      pendingLiveMessageIdsRef.current.add(created.id);
    }
    deltaBatcherRef.current?.flush();
    dispatch({ type: "append_optimistic", message: created });
  }

  useEffect(() => {
    historyRequestRef.current?.controller.abort();
    jumpAbortRef.current?.abort();
    jumpAbortRef.current = null;
    clearMessageTargetHighlight(chatRootRef.current);
    if (deniedConversation.current !== conversationId) deniedConversation.current = undefined;
    conversationIdRef.current = conversationId;
    olderMessageIdsRef.current = null;
    setHistoryCursor(null);
    setHasMoreHistory(null);
    setIsLoadingHistory(false);
    setUnreadThreads([]);
    setInitialUnreadAnchor(null);
    historyRequestRef.current = null;
    pendingLiveMessageIdsRef.current.clear();
    pendingDiscardedMessageIdsRef.current.clear();
    deltaBatcherRef.current?.clear();
    if (conversationId) {
      dispatch({ type: "reset", conversationId, timeline: [] });
    }
    return () => {
      deltaBatcherRef.current?.clear();
      jumpAbortRef.current?.abort();
      jumpAbortRef.current = null;
      clearMessageTargetHighlight(chatRootRef.current);
      threadRefresh.reset();
      if (conversationId) pruneDiscardedHistory(queryClient, conversationId, visitDiscards.current);
      visitDiscards.current.clear();
    };
  }, [conversationId, queryClient, selfUserId, threadRefresh]);

  // Seed the reducer with REST history whenever the active conversation or its
  // historical fetch changes.  Prefer the persistent cache, then fallback to
  // the current reducer state.
  useEffect(() => {
    if (!conversationId || !activeConversation || !messagesQuery.data) return;
    if (
      isUnreadMetadataPatchedSnapshot(messagesQuery.data, messagesQuery.dataUpdatedAt)
      && streamState.conversation_id === conversationId
      && hasMoreHistory !== null
    ) {
      if (messagesQuery.data.unread_threads !== undefined) {
        setUnreadThreads(messagesQuery.data.unread_threads);
      }
      return;
    }
    const pageRevision = messagesQuery.data.execution_cleanup_revision ?? 0;
    if (observeExecutionCleanup(conversationId, pageRevision) || pageRevision !== (cleanupRevisions.current.get(conversationId) ?? 0)) return;
    if (olderMessageIdsRef.current === null) {
      setHistoryCursor(messagesQuery.data.next_before_message_id);
      setHasMoreHistory(messagesQuery.data.next_before_message_id !== null);
    }
    const restored = messagesQuery.data.items.map((item): TimelineItem => {
      if (item.type !== "message") return item;
      const m = item.message;
      const cached = tokenUsageCache.current.get(m.id);
      if (cached) {
        return { type: "message", message: { ...m, token_usage: cached.token_usage, delivery_status: cached.delivery_status } };
      }
      // Fallback to existing reducer state (legacy merge path)
      if (m.token_usage) return item;
      const existing = streamState.conversation_id === conversationId
        ? streamState.messages.find((sm) => sm.id === m.id)
        : undefined;
      return existing?.token_usage
        ? { type: "message", message: { ...m, token_usage: existing.token_usage, delivery_status: existing.delivery_status } }
        : item;
    });
    const preserveMessageIds = new Set(pendingLiveMessageIdsRef.current);
    const discardedMessageIds = new Set(pendingDiscardedMessageIdsRef.current);
    if (olderMessageIdsRef.current) {
      // A latest-page refresh must leave already paginated history in place.
      const latestIds = new Set(restored.flatMap(item => item.type === "message" ? [item.message.id] : []));
      for (const id of olderMessageIdsRef.current) {
        if (!latestIds.has(id) && !discardedMessageIds.has(id)) preserveMessageIds.add(id);
      }
    }
    deltaBatcherRef.current?.flush();
    dispatch({ type: "reset", conversationId, timeline: restored, readThroughMessageId: messagesQuery.data.direct_read_through_message_id, preserveMessageIds, discardedMessageIds });
    if (messagesQuery.data.unread_threads !== undefined) {
      setUnreadThreads(messagesQuery.data.unread_threads);
    }
    pendingLiveMessageIdsRef.current.clear();
    pendingDiscardedMessageIdsRef.current.clear();
  }, [conversationId, Boolean(activeConversation), messagesQuery.data]);

  // Latch initial unread anchor in a separate effect so background refetch state
  // transitions (`isFetching` / `dataUpdatedAt`) never re-dispatch `reset` on the live timeline.
  useEffect(() => {
    if (!conversationId || !activeConversation || !messagesQuery.data) return;
    if (isUnreadMetadataPatchedSnapshot(messagesQuery.data, messagesQuery.dataUpdatedAt)) return;
    const isFreshForVisit =
      !messagesQuery.isPlaceholderData
      && (messagesQuery.dataUpdatedAt > visitUnreadBaselineRef.current.dataUpdatedAt
        || (!messagesQuery.isFetching && messagesQuery.isFetchedAfterMount));
    if (!isFreshForVisit) return;
    setInitialUnreadAnchor((current) =>
      current?.conversationId === conversationId
        ? current
        : { conversationId, firstUnreadMessageId: messagesQuery.data.first_unread_message_id ?? null },
    );
  }, [
    conversationId,
    Boolean(activeConversation),
    messagesQuery.data,
    messagesQuery.dataUpdatedAt,
    messagesQuery.isFetching,
    messagesQuery.isFetchedAfterMount,
    messagesQuery.isPlaceholderData,
  ]);

  const historyCursorRef = useRef<string | null>(null);
  historyCursorRef.current = historyCursor;
  const hasMoreHistoryRef = useRef<boolean | null>(null);
  hasMoreHistoryRef.current = hasMoreHistory;
  const streamMessagesRef = useRef<Message[]>([]);
  streamMessagesRef.current = streamState.messages;

  const flashLocatedRoot = useCallback((rootId: string): boolean => {
    const element = Array.from(chatRootRef.current?.querySelectorAll<HTMLElement>("[id^=chat-message-][data-message-id]") ?? []).find(
      (node) => node.dataset.messageId === rootId
    );
    if (!element) return false;
    notifyMessageScrollerNavigation(element);
    element.scrollIntoView?.({ block: "center", behavior: "smooth" });
    flashMessageTarget(element, chatRootRef.current);
    return true;
  }, []);

  // A manual prepend and an unread-root search have different cancellation and
  // stopping rules, but must advance the same cursor and preserve the same rows.
  const prependOlderPage = useCallback((page: ListMessagesResult, rootId?: string) => {
    const olderIds = olderMessageIdsRef.current ??= new Set<string>();
    let found = false;
    for (const item of page.items) {
      const id = item.type === "message" ? item.message.id : !("type" in item) ? (item as Message).id : null;
      if (!id) continue;
      olderIds.add(id);
      if (id === rootId) found = true;
    }
    dispatch({ type: "prepend_history", timeline: page.items });
    setHistoryCursor(page.next_before_message_id);
    setHasMoreHistory(page.next_before_message_id !== null);
    return found;
  }, []);

  const handleJumpToUnreadThread = useCallback(async (rootId: string): Promise<UnreadThreadJumpOutcome> => {
    if (!conversationId || !activeConversation) return "failed";
    if (streamMessagesRef.current.some((m) => m.id === rootId)) {
      if (flashLocatedRoot(rootId)) return "located";
    }
    jumpAbortRef.current?.abort();
    const controller = new AbortController();
    jumpAbortRef.current = controller;
    let cursor = historyCursorRef.current;
    let hasMore = hasMoreHistoryRef.current === true;
    const maxPages = 20;
    try {
      for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
        if (controller.signal.aborted || conversationIdRef.current !== conversationId) return "located";
        if (!hasMore || !cursor) return "limit_exceeded";
        const page = await listMessages(conversationId, {
          limit: HISTORY_PAGE_SIZE,
          beforeMessageId: cursor,
          view: "summary",
          signal: controller.signal,
        });
        if (controller.signal.aborted || conversationIdRef.current !== conversationId) return "located";
        const foundInPage = prependOlderPage(page, rootId);
        cursor = page.next_before_message_id;
        hasMore = page.next_before_message_id !== null;
        if (foundInPage) {
          await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
          if (!controller.signal.aborted && conversationIdRef.current === conversationId) {
            flashLocatedRoot(rootId);
          }
          return "located";
        }
      }
      return "limit_exceeded";
    } catch {
      if (controller.signal.aborted) return "located";
      return "failed";
    } finally {
      if (jumpAbortRef.current === controller) jumpAbortRef.current = null;
    }
  }, [conversationId, Boolean(activeConversation), flashLocatedRoot, prependOlderPage]);

  const loadOlderMessages = useCallback(async () => {
    if (!conversationId || !activeConversation || !historyCursor || hasMoreHistory !== true || isLoadingHistory) return;
    const request = historyRequestRef.current;
    if (request?.conversationId === conversationId && request.cursor === historyCursor) return;
    const controller = new AbortController();
    historyRequestRef.current = { conversationId, cursor: historyCursor, controller };
    setIsLoadingHistory(true);
    try {
      const page = await listMessages(conversationId, {
        limit: HISTORY_PAGE_SIZE,
        beforeMessageId: historyCursor,
        view: "summary",
        signal: controller.signal
      });
      if (conversationIdRef.current !== conversationId || controller.signal.aborted) return;
      const pageRevision = page.execution_cleanup_revision ?? 0;
      if (observeExecutionCleanup(conversationId, pageRevision) || pageRevision !== (cleanupRevisions.current.get(conversationId) ?? 0)) return;
      prependOlderPage(page);
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (
        historyRequestRef.current?.conversationId === conversationId
        && historyRequestRef.current.cursor === historyCursor
      ) {
        historyRequestRef.current = null;
      }
      if (conversationIdRef.current === conversationId) {
        setIsLoadingHistory(false);
      }
    }
  }, [conversationId, Boolean(activeConversation), hasMoreHistory, historyCursor, isLoadingHistory, queryClient, prependOlderPage]);

  const isDiscarded = (id: string) => visitDiscards.current.has(id);
  const clearDeltas = () => deltaBatcherRef.current?.clear();

  const initialFirstUnreadMessageId =
    initialUnreadAnchor !== null && initialUnreadAnchor.conversationId === conversationId
      ? initialUnreadAnchor.firstUnreadMessageId
      : undefined;

  return {
    unreadThreads, setUnreadThreads, streamState, dispatch,
    initialFirstUnreadMessageId,
    handleJumpToUnreadThread, appendCreated, confirmApproval, observeExecutionCleanup,
    paging: {
      hasMoreHistory, isLoadingHistory, loadOlderMessages, isDiscarded,
      streamState, observeExecutionCleanup,
    },
    events: {
      dispatch, threadRefresh, setUnreadThreads, retireHistory, observeExecutionCleanup,
      beginRecovery, applyStreamEvent, clearDeltas,
    },
  };
}
