import { useCaptureDesktopText, useDesktopHistory, useWarmRecentDesktopChat } from "./desktop-history-view";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { getConversation, listMessages } from "./chat-api";
import {
  discardOnLeave,
  loadWatermarks,
  resumeConversation,
  retryPendingDiscards,
  retryPrivateDrafts
} from "./interaction-background";
import type { Conversation } from "./chat-types";
import { composerStoreFor, readingPositionStoreFor, restoreComposerMembership } from "./components/composer-draft-store";
import { HISTORY_PAGE_SIZE } from "./use-chat-history";

export function isAccessDenied(error: unknown): boolean {
  // Only conversation-scoped revocation/deletion (403/404) closes a chat.
  // Session-level 401 is handled by authFetch + RequireAuth so transient refresh failures never evict chats.
  return [403, 404].includes((error as { status?: number } | null)?.status ?? 0);
}


interface ChatVisitOptions {
  conversationId: string | undefined;
  explicitLocator: string | null;
  threadLocator: string | null;
  stateReturnAnchor: string | null;
  chatRootRef: RefObject<HTMLDivElement | null>;
  selfUserId: string | null;
  isOnlineAuth: boolean;
  localConversations: Conversation[];
}

export function useChatVisit({
  conversationId, explicitLocator, threadLocator, stateReturnAnchor, chatRootRef, selfUserId,
  isOnlineAuth, localConversations
}: ChatVisitOptions) {
  const [checkingMembership, setCheckingMembership] = useState<string | null>(null);
  const membershipReady = checkingMembership !== conversationId;
  const deniedConversation = useRef<string | undefined>(undefined);
  const mountedVisitKeyRef = useRef<string | null>(null);
  const readingPositions = readingPositionStoreFor(selfUserId);
  const conversationDetailQuery = useQuery({
    queryKey: ["chat", "conversation-detail", conversationId, selfUserId],
    queryFn: ({signal}) => getConversation(conversationId!, signal, "high"),
    enabled: Boolean(isOnlineAuth && conversationId && membershipReady && deniedConversation.current !== conversationId),
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: false,
    refetchInterval: query => isOnlineAuth && query.state.data?.is_member === false && document.visibilityState === "visible" ? 3000 : false,
    retry: false
  });

  const cleanupRevisions = useRef(new Map<string, number>());
  const [observedCleanup, setObservedCleanup] = useState<Record<string, number>>({});
  const cleanupRevision = conversationId ? observedCleanup[conversationId] ?? 0 : 0;
  const messagesQuery = useQuery({
    enabled: Boolean(isOnlineAuth && conversationId && membershipReady && deniedConversation.current !== conversationId && !isAccessDenied(conversationDetailQuery.error)),
    queryKey: cleanupRevision ? ["chat", "messages", conversationId, cleanupRevision] : ["chat", "messages", conversationId],
    queryFn: ({signal}) => listMessages(conversationId!, { limit: HISTORY_PAGE_SIZE, view: "summary", signal }),
    refetchInterval: () => isOnlineAuth && conversationDetailQuery.data?.is_member === false && document.visibilityState === "visible" ? 3000 : false,
    staleTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: query => query.state.data?.items.some(item =>
      item.type === "message" && item.message.agent_handling === "thinking") ?? false,
    retry: (count, error) => !isAccessDenied(error) && count < 3
  });
  const accessDenied = isAccessDenied(conversationDetailQuery.error) || isAccessDenied(messagesQuery.error);
  // Historical anchors need the current tail to decide whether to restore or jump to new messages,
  // but once a conversation is already cached/mounted in this account session, transient refetch or
  // offline->online transitions must never unmount the pane—only explicit 403/404 revocation or
  // membership invalidation does.
  const visitKey = conversationId ? `${selfUserId ?? ""}:${conversationId}` : null;
  if (mountedVisitKeyRef.current !== null && mountedVisitKeyRef.current !== visitKey) {
    mountedVisitKeyRef.current = null;
  }
  const cachedConversation = conversationDetailQuery.data ?? null;
  const needsFreshAnchor = Boolean(
    conversationId && (readingPositions.has(conversationId) || explicitLocator || threadLocator || stateReturnAnchor)
  );
  const waitingForFreshAnchor = needsFreshAnchor
    && mountedVisitKeyRef.current !== visitKey
    && conversationDetailQuery.isFetching
    && !conversationDetailQuery.isFetchedAfterMount;
  const activeConversation = membershipReady
    && deniedConversation.current !== conversationId
    && !accessDenied
    && !waitingForFreshAnchor
    && cachedConversation
    ? cachedConversation
    : null;
  if (activeConversation && visitKey) {
    mountedVisitKeyRef.current = visitKey;
  }
  useEffect(() => {
    if (activeConversation && activeConversation.can_write !== false && !activeConversation.dissolved_at) {
      restoreComposerMembership(composerStoreFor(selfUserId), [activeConversation.id]);
    }
  }, [activeConversation, selfUserId]);
  const {session:desktopHistory, directory:historyDirectory} = useDesktopHistory();
  const canPreviewConversation = Boolean(
    conversationId
    && membershipReady
    && !accessDenied
    && deniedConversation.current !== conversationId
  );
  const savedChat = canPreviewConversation
    ? desktopHistory?.visible(conversationId!) : null;
  const pendingConversation = useMemo(
    () => (canPreviewConversation ? localConversations.find(chat => chat.id === conversationId) ?? null : null),
    [canPreviewConversation, localConversations, conversationId],
  );
  const provisionalSavedConversation = useMemo<Conversation | null>(() => {
    if (activeConversation || pendingConversation || !canPreviewConversation || !savedChat) return null;
    return {
      id: savedChat.conversation_id,
      title: savedChat.title,
      type: "direct",
      direct_kind: null,
      owner_id: "",
      creator_id: "",
      participants: [],
      participant_ids: [],
      is_pinned: false,
      is_muted: false,
      unread_count: 0,
      last_message_preview: null,
      last_message_at: null,
      created_at: "",
      is_member: savedChat.role === "member",
      is_observer: savedChat.role === "observer",
      can_write: savedChat.role === "member",
    };
  }, [activeConversation, pendingConversation, canPreviewConversation, savedChat]);
  const displayConversation = activeConversation ?? pendingConversation ?? provisionalSavedConversation;
  useWarmRecentDesktopChat(conversationId);
  useCaptureDesktopText(chatRootRef,conversationId,activeConversation?.title);
  const conversationIdRef = useRef(conversationId);
  // Leaving a conversation clears the private background this browser had confirmed, and
  // only that: a device without a watermark sends nothing, so another device's unsent edit
  // survives. Watermarks are reloaded per account because they are per-account state.
  const previousConversationRef = useRef<string | null>(conversationId ?? null);
  useEffect(() => {
    if (!selfUserId) return;
    void loadWatermarks(selfUserId).then(retryPendingDiscards);
    const foreground = () => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false) return;
      void retryPendingDiscards();
      const active = conversationIdRef.current;
      if (active) void retryPrivateDrafts(active);
    };
    document.addEventListener('visibilitychange', foreground);
    window.addEventListener('online', foreground);
    return () => {
      document.removeEventListener('visibilitychange', foreground);
      window.removeEventListener('online', foreground);
    };
  }, [selfUserId]);
  useEffect(() => {
    const previous = previousConversationRef.current;
    // Coming back must cancel the earlier leave, otherwise this device's next edit would be
    // cleared by the late-save rule instead of being carried by the next message.
    if (conversationId) resumeConversation(conversationId);
    if (previous && previous !== conversationId) void discardOnLeave(previous);
    previousConversationRef.current = conversationId ?? null;
  }, [conversationId]);

  const access = { setCheckingMembership, mountedVisitKeyRef, deniedConversation, accessDenied, membershipReady };

  return {
    source: {
      selfUserId, isOnlineAuth, membershipReady, readingPositions, cleanupRevision,
      conversationDetailQuery, messagesQuery, activeConversation,
    },
    deniedConversation, readingPositions, conversationDetailQuery,
    cleanupRevisions, setObservedCleanup, cleanupRevision, messagesQuery,
    accessDenied, cachedConversation, waitingForFreshAnchor, activeConversation,
    desktopHistory, historyDirectory, savedChat, displayConversation,
    conversationIdRef, access
  };
}
