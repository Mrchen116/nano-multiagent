import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, type RefObject, type Dispatch, type SetStateAction } from "react";
import { useNavigate } from "react-router-dom";
import { useTranslation } from "../../i18n";
import { applyRealtimeStatusEvent } from "./agent-status-cache";
import { getConversation, listConversations, type ListMessagesResult } from "./chat-api";
import { toChatWsEvent } from "./chat-stream-reducer";
import {
  patchPendingChatReads,
  patchSettledChatReads,
  refreshChatQueries,
  scheduleChatList,
  updateUnreadThreads
} from "./chat-event-refresh";
import { invalidateMessagePreviews } from "./message-preview-cache";
import { retireChatReadCache } from "./chat-read-cache";
import { useAuthStore } from "../auth/auth-store";
import { forgetInteractionBackground } from "./interaction-background";
import { subscribeUserStream } from "../../realtime/user-stream";
import type { Conversation, Message } from "./chat-types";
import { reconcileConfirmedMessages } from "./optimistic-send-store";
import {
  clearComposerConversationDraft,
  composerStoreFor,
  readingPositionStoreFor,
  forgetComposerConversation,
  restoreComposerMembership
} from "./components/composer-draft-store";
import { removeConversationFromCache } from "./chat-list-cache";
import { clearLocalUnreadFeedback } from "../notifications/local-unread-feedback";
import { useChatHistory } from "./use-chat-history";
import { isAccessDenied, useChatVisit } from "./use-chat-visit";
import type { DesktopHistorySession } from "./desktop-history-session";

export type ChatWorkspaceError = {
  conversationId: string;
  kind: "send" | "access";
  message: string;
  submissionMessageId?: string;
};

interface ChatStreamOptions {
  conversationId: string | undefined;
  conversationIdRef: RefObject<string | undefined>;
  openThreadIdRef?: RefObject<string | null>;
  access: ReturnType<typeof useChatVisit>["access"];
  events: ReturnType<typeof useChatHistory>["events"];
  desktopHistory: DesktopHistorySession | null;
  readingPositions: ReturnType<typeof readingPositionStoreFor>;
  setShowGroupSettings: Dispatch<SetStateAction<boolean>>;
  setWorkspaceError: Dispatch<SetStateAction<ChatWorkspaceError | null>>;
}

export function useChatStream({
  conversationId, conversationIdRef, openThreadIdRef, access, events, desktopHistory, readingPositions,
  setShowGroupSettings, setWorkspaceError
}: ChatStreamOptions) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { t, i18n } = useTranslation();
  const membershipCheck = useRef(0);
  const [browserOffline, setBrowserOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false
  );
  const { setCheckingMembership, mountedVisitKeyRef, deniedConversation, accessDenied, membershipReady } = access;
  const {
    dispatch, threadRefresh, setUnreadThreads, retireHistory, observeExecutionCleanup,
    beginRecovery, applyStreamEvent, clearDeltas,
  } = events;

  function retireConversationReads(id: string) {
    if (conversationIdRef.current === id) {
      threadRefresh.reset();
      mountedVisitKeyRef.current = null;
    }
    queryClient.removeQueries({queryKey: ["chat", "thread", id]});
    readingPositions.delete(id);
    retireChatReadCache(queryClient, id);
    retireHistory(id);
  }

  function closeDeniedConversation(id: string) {
    deniedConversation.current = id;
    void desktopHistory?.invalidate({action:"forget",conversation_id:id}).catch(() => {});
    retireConversationReads(id);
    queryClient.setQueryData<Conversation[]>(["chat", "conversations"], rows => rows?.filter(c => c.id !== id));
    const account = useAuthStore.getState().user?.id;
    forgetComposerConversation(composerStoreFor(account ?? null), id);
    if (account) void forgetInteractionBackground(account, id).catch(() => {});
    setShowGroupSettings(false);
    setWorkspaceError({ conversationId: "", kind: "access", message: i18n.language.startsWith("zh") ? "此聊天已不可访问。" : "This conversation is no longer accessible." });
    navigate("/chat", { replace: true });
  }

  async function refreshSidebarMembership(priorAnchor?: string | null) {
    const key = ["chat", "conversations"];
    const cached = queryClient.getQueryData<Conversation[]>(key) ?? [];
    const account = useAuthStore.getState().user?.id;
    const conversations = await queryClient.fetchQuery({ queryKey: key, queryFn: listConversations, retry: false });
    if (useAuthStore.getState().user?.id !== account) return;
    for (const chat of conversations) observeExecutionCleanup(chat.id, chat.execution_cleanup_revision, priorAnchor);
    const allowed = new Set(conversations.map(c => c.id));
    for (const previous of cached) {
      if (allowed.has(previous.id) || conversationIdRef.current === previous.id) continue;
      retireConversationReads(previous.id);
      forgetComposerConversation(composerStoreFor(account ?? null), previous.id);
      if (account) void forgetInteractionBackground(account, previous.id).catch(() => {});
    }
    restoreComposerMembership(composerStoreFor(account ?? null), allowed);
  }

  async function recheckActiveMembership(options?: { gate?: boolean }) {
    const active = conversationIdRef.current;
    const account = useAuthStore.getState().user?.id;
    const check = ++membershipCheck.current;
    if (!active || !account) {
      setCheckingMembership(null);
      return;
    }
    const current = () => membershipCheck.current === check &&
      conversationIdRef.current === active && useAuthStore.getState().user?.id === account;
    const gate = Boolean(options?.gate);
    // Only explicit membership_changed / deleted events gate the active pane before rechecking.
    // Routine stream recovery and retry recheck in the background so loaded messages never flash away.
    if (gate) setCheckingMembership(active);
    const key = ["chat", "conversation-detail", active, account];
    await queryClient.cancelQueries({ queryKey: key });
    if (!current()) {
      if (membershipCheck.current === check) setCheckingMembership(null);
      return;
    }
    let detailOk = false;
    const priority = gate || !queryClient.getQueryData(key) ? "high" : undefined;
    try {
      const detail = await queryClient.fetchQuery({
        queryKey: key,
        queryFn: ({signal}) => getConversation(active, signal, priority),
        staleTime: 0,
        retry: false
      });
      if (current()) {
        detailOk = true;
        if (detail.can_write !== false && !detail.dissolved_at) {
          restoreComposerMembership(composerStoreFor(account), [active]);
        }
      }
    } catch (error) {
      if (current() && isAccessDenied(error)) {
        closeDeniedConversation(active);
        return;
      }
      // Transient network/5xx error: keep any already-loaded conversation mounted and avoid
      // wedging membershipReady=false so later online/recovery events can self-heal.
      return;
    } finally {
      if (membershipCheck.current === check) setCheckingMembership(null);
    }
    if (detailOk && current()) await queryClient.invalidateQueries({ queryKey: ["chat", "messages", active] });
  }

  useEffect(() => {
    if (conversationId && membershipReady && accessDenied) closeDeniedConversation(conversationId);
  }, [accessDenied, conversationId, membershipReady]);

  // Subscribe to owner-scoped status events so all node/agent status indicators
  // in the Chat workspace (Node chip, sidebar status dot, mention candidate
  // status) update in real time when a Gateway connects or disconnects.
  // Mirrors the pattern used by nodes-page.tsx and agent-status-ws-consumer.ts.
  useEffect(() => {
    const dispose = subscribeUserStream({
      onRecovery: async snapshot => {
        const priorAnchor = beginRecovery();
        for (const [id, revision] of Object.entries(snapshot?.executionCleanupRevisions ?? {})) {
          observeExecutionCleanup(id, revision, priorAnchor);
        }
        // The selected chat is reauthorized independently before stream replay.
        void refreshSidebarMembership(priorAnchor).catch(() => {});
        queryClient.removeQueries({queryKey: ["chat", "message-context", conversationIdRef.current]});
        await recheckActiveMembership();
        void queryClient.invalidateQueries({ queryKey: ["chat", "thread", conversationIdRef.current] });
        // The account-wide membership subscriber restores contacts on this same recovery.
        // A cold node command catalog can take minutes. It is independent of
        // the membership check that must finish before live messages resume.
        invalidateMessagePreviews(queryClient);
        void queryClient.invalidateQueries({ queryKey: ["chat", "slash-candidates"] });
      },
      onEvent: (event) => {
        if (event.eventType === "conversation.execution_cleanup") {
          const { conversation_id: id, execution_cleanup_revision: revision } = event.payload;
          if (typeof id === "string" && typeof revision === "number" && observeExecutionCleanup(id, revision)) {
            void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
            void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", id] });
          }
          return;
        }
        if (event.eventType === "conversation.hidden") {
          const id = event.payload.conversation_id;
          if (typeof id === "string") {
            const account = useAuthStore.getState().user?.id ?? null;
            queryClient.setQueryData<Conversation[]>(["chat", "conversations"], rows => rows?.filter(c => c.id !== id));
            if (account) void removeConversationFromCache(account, id);
            clearLocalUnreadFeedback(id);
            clearComposerConversationDraft(composerStoreFor(account), id);
            void desktopHistory?.invalidate({ action: "forget", conversation_id: id }).catch(() => {});
            queryClient.setQueryData<Conversation>(["chat", "conversation-detail", id, account], chat => chat && {
              ...chat, is_hidden: true, is_pinned: false, unread_count: 0, main_unread_count: 0, unread_thread_count: 0,
            });
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: id }));
            }
            if (id === conversationIdRef.current) {
              setShowGroupSettings(false);
              setUnreadThreads([]);
              navigate("/chat", { replace: true });
            }
          }
          return;
        }
        if (event.eventType === "conversation.unhidden") {
          const id = event.payload.conversation_id;
          if (typeof id === "string") {
            const account = useAuthStore.getState().user?.id ?? null;
            queryClient.setQueryData<Conversation>(["chat", "conversation-detail", id, account], chat => chat && {
              ...chat, is_hidden: false,
            });
            scheduleChatList(queryClient, true);
          }
          return;
        }
        if (event.eventType === "conversation.membership_changed" || event.eventType === "conversation.deleted") {
          const id = event.payload.conversation_id;
          if (typeof id === "string") {
            if (id === conversationIdRef.current) setCheckingMembership(id);
            // Drop visible private content before the membership refresh, including
            // mounted blob previews. Remaining members reload from the server.
            retireConversationReads(id);
            invalidateMessagePreviews(queryClient, { conversationId: id, remove: true });
            queryClient.removeQueries({ queryKey: ["chat", "slash-candidates"] });
            if (id === conversationIdRef.current) void recheckActiveMembership({ gate: true }).catch(() => {});
            void refreshSidebarMembership().catch(() => {});
          }
          return;
        }
        if (event.eventType === "contacts.changed" || event.eventType === "user.profile_updated") {
          invalidateMessagePreviews(queryClient);
        }
        if ((event.eventType === "message.discarded" || event.eventType === "message.reconciled") && typeof event.payload.conversation_id === "string") {
          const mid = typeof event.payload.message_id === "string" ? event.payload.message_id : undefined;
          invalidateMessagePreviews(queryClient, { conversationId: event.payload.conversation_id, messageId: mid });
        }
        if (event.eventType === "agent.config.changed") void queryClient.invalidateQueries({ queryKey: ["chat", "slash-candidates"] });
        if (event.eventType === 'node.update_changed') void queryClient.invalidateQueries({queryKey:['chat','nodes']});
        if ((['node.update_wait_changed', 'relay.delivery_receipt', 'message.receipts_changed'].includes(event.eventType)) && event.payload.conversation_id === conversationIdRef.current) {
          refreshChatQueries(queryClient, {queryKey:['chat','messages',conversationIdRef.current]});
          refreshChatQueries(queryClient, {queryKey:['chat','thread',conversationIdRef.current]});
        }
        if (event.eventType === "thread.title_updated") {
          const cid = event.payload.conversation_id;
          const rootId = event.payload.root_message_id;
          const title = event.payload.title;
          const titleSource = event.payload.title_source;
          if (
            typeof cid === "string" &&
            typeof rootId === "string" &&
            typeof title === "string" &&
            (titleSource === "manual" || titleSource === "auto")
          ) {
            queryClient.setQueriesData<Record<string, unknown>>(
              { queryKey: ["chat", "thread", cid, rootId] },
              (page) => {
                if (!page || typeof page !== "object") return page;
                const root = page.root as Message | undefined;
                return {
                  ...page,
                  title,
                  title_source: titleSource,
                  ...(root?.thread
                    ? { root: { ...root, thread: { ...root.thread, title, title_source: titleSource } } }
                    : {}),
                };
              },
            );
            if (cid === conversationIdRef.current) {
              dispatch({ type: "patch_thread_title", rootMessageId: rootId, title, titleSource });
              setUnreadThreads((rows) =>
                rows.map((row) => (row.root_message_id === rootId ? { ...row, thread_title: title } : row)),
              );
              patchPendingChatReads<ListMessagesResult>(
                queryClient,
                { queryKey: ["chat", "messages", cid] },
                (page) => ({
                  ...page,
                  unread_threads: page.unread_threads?.map((row) =>
                    row.root_message_id === rootId ? { ...row, thread_title: title } : row,
                  ),
                  items: page.items.map((item) =>
                    item.type === "message" && item.message.id === rootId && item.message.thread
                      ? {
                          ...item,
                          message: {
                            ...item.message,
                            thread: { ...item.message.thread, title, title_source: titleSource },
                          },
                        }
                      : item,
                  ),
                }),
              );
            }
          }
          return;
        }
        if (event.eventType === "conversation.read") {
          const readCid = event.payload.conversation_id;
          const readRoot = event.payload.thread_root_message_id;
          if (typeof readCid === "string" && readCid && typeof readRoot === "string" && readRoot) {
            const remaining = typeof event.payload.thread_unread_count === "number"
              ? Math.max(0, Math.trunc(event.payload.thread_unread_count))
              : 0;
            const counts = new Map([[readRoot, remaining]]);
            const patchPage = (page: ListMessagesResult): ListMessagesResult => ({
              ...page,
              unread_threads: page.unread_threads && updateUnreadThreads(page.unread_threads, counts),
              items: page.items.map(item => item.type === "message" && item.message.id === readRoot && item.message.thread
                ? { ...item, message: { ...item.message, thread: { ...item.message.thread, unread_count: remaining } } }
                : item),
            });
            if (readCid === conversationIdRef.current) {
              dispatch({ type: "patch_thread_unread", rootMessageId: readRoot, unreadCount: remaining });
              threadRefresh.read(readRoot, remaining);
              setUnreadThreads(rows => updateUnreadThreads(rows, counts));
            }
            patchPendingChatReads<ListMessagesResult>(queryClient, { queryKey: ["chat", "messages", readCid] }, patchPage);
            patchSettledChatReads<ListMessagesResult>(queryClient, { queryKey: ["chat", "messages", readCid] }, patchPage);
          }
        }
        const threadRoot = event.payload.thread_root_message_id;
        const isViewingOpenThread =
          typeof threadRoot === "string"
          && event.payload.conversation_id === conversationIdRef.current
          && openThreadIdRef?.current === threadRoot;
        if (typeof threadRoot === "string" && event.payload.conversation_id === conversationIdRef.current &&
            ["message.created", "message.sent", "message.completed", "message.reconciled", "message.discarded", "permission.request", "permission.submitted", "permission.resolved"].includes(event.eventType)) {
          const changedId = event.payload.message_id;
          refreshChatQueries(queryClient, {
            queryKey:["chat","thread",conversationIdRef.current,threadRoot],
            predicate:query => query.queryKey.length === 5 || (query.state.data as {items?: {message:Message}[]}|undefined)?.items?.some(item => item.message.id === changedId) === true,
          });
          const activeCid = conversationIdRef.current;
          if (activeCid && ["message.created", "message.sent", "message.completed", "message.reconciled", "message.discarded"].includes(event.eventType)) {
            threadRefresh.schedule(activeCid, threadRoot);
            scheduleChatList(queryClient, !isViewingOpenThread);
          }
        }
        const chatEvent = toChatWsEvent(event.eventType, event.payload, event.eventId);
        if (chatEvent?.type === "message.created" && chatEvent.client_idempotency_key) {
          const wsMessage: Message = {
            id: chatEvent.message_id,
            conversation_id: chatEvent.conversation_id,
            sender: chatEvent.sender ?? { type: chatEvent.sender_type === "agent" ? "agent" : chatEvent.sender_type === "system" ? "system" : "user", id: chatEvent.sender_user_id, display_name: chatEvent.sender_display_name ?? null },
            sender_user_id: chatEvent.sender_user_id,
            sender_type: chatEvent.sender_type,
            content: chatEvent.content,
            attachments: chatEvent.attachments ?? [],
            delivery_status: chatEvent.delivery_status,
            created_at: chatEvent.created_at,
            permission_requests: [],
            ...(chatEvent.reply_to ? { reply_to: chatEvent.reply_to } : {}),
            ...(chatEvent.attachment_annotation ? { attachment_annotation: chatEvent.attachment_annotation } : {}),
            ...(chatEvent.attachment_annotations?.length ? { attachment_annotations: chatEvent.attachment_annotations } : {}),
            ...(chatEvent.thread_root_message_id ? { thread_root_message_id: chatEvent.thread_root_message_id } : {}),
            client_idempotency_key: chatEvent.client_idempotency_key,
          };
          reconcileConfirmedMessages(useAuthStore.getState().user?.id, [wsMessage]);
        }
        applyStreamEvent(chatEvent);
        if (applyRealtimeStatusEvent(queryClient, event)) {
          return;
        }
        if (
          event.eventType === "message.sent" ||
          event.eventType === "message.created" ||
          event.eventType === "message.reconciled" ||
          event.eventType === "relay.completed"
        ) {
          // bugfix-442: 新消息/回复到达——该会话的未读、preview、时间、排序都可能变。
          // 后端在收消息时已维护好这些字段，去抖后重新拉会话列表一次性反映。
          // message.sent = 用户发消息（repositories.py）；message.created = agent
          // 回复占位创建（event_bridge.py）；relay.completed = gateway 旧 relay 路径。
          // 前端不归一化 event_type，必须用点号 canonical 名（event_types.py）。
          // 注：message_created（下划线）是 _helpers.py 内的历史 DB 行识别 alias，
          // 后端不再 emit，不应出现在 onEvent 分支里。
          // 这条用户维流覆盖所有会话，同时驱动当前气泡和侧边栏权威缓存。
          const payload = event.payload as { conversation_id?: unknown; delivery_status?: unknown; thread_notify_user_ids?: unknown };
          const cid = typeof payload.conversation_id === "string" ? payload.conversation_id : undefined;
          if (cid && cid === conversationIdRef.current) {
            const messages = { queryKey: ["chat", "messages", conversationIdRef.current] };
            // A main-timeline message.sent can carry only an ID. It must preempt a slow prior page.
            if (typeof threadRoot === "string") {
              refreshChatQueries(queryClient, messages);
              void queryClient.invalidateQueries({ queryKey: ["chat", "attachment-annotations", conversationIdRef.current] });
            } else {
              void queryClient.invalidateQueries(messages);
            }
          }
          const inSidebar = cid
            ? queryClient.getQueryData<Conversation[]>(["chat", "conversations"])?.some(c => c.id === cid)
            : true;
          const selfId = useAuthStore.getState().user?.id;
          const unfollowedGroupThread =
            typeof threadRoot === "string" &&
            Array.isArray(payload.thread_notify_user_ids) &&
            selfId &&
            !payload.thread_notify_user_ids.includes(selfId);
          const isRunningHiddenPlaceholder =
            event.eventType === "message.created" && payload.delivery_status === "running" && !inSidebar;
          if (!isRunningHiddenPlaceholder && !unfollowedGroupThread) {
            scheduleChatList(queryClient, typeof threadRoot === "string" && !isViewingOpenThread);
          }
        }
      }
    });
    // Track offline state reactively and auto-recheck the active chat on return to online
    // so cold-open failures self-heal without forcing a manual Retry click.
    const handleOffline = () => {
      setBrowserOffline(true);
    };
    const handleOnline = () => {
      setBrowserOffline(false);
      if (useAuthStore.getState().accessToken && conversationIdRef.current) {
        void recheckActiveMembership().catch(() => {});
      }
    };
    window.addEventListener("offline", handleOffline);
    window.addEventListener("online", handleOnline);
    return () => {
      clearDeltas();
      window.removeEventListener("offline", handleOffline);
      window.removeEventListener("online", handleOnline);
      dispose();
    };
  }, [queryClient]);

  return {
    browserOffline, retireConversationReads, closeDeniedConversation,
    recheckActiveMembership
  };
}
