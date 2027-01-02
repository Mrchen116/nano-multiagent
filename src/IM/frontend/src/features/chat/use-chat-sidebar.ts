import { useDesktopHistory } from "./desktop-history-view";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type RefObject, type Dispatch, type SetStateAction } from "react";
import { useNavigate } from "react-router-dom";
import { actOnDesktopSidebarBrowser, closeDesktopSidebarTerminal } from "../../desktop/desktop-api";
import { isDesktopClient } from "../../desktop/desktop-context";
import { useTranslation } from "../../i18n";
import type { ArtifactTab } from "./artifacts/artifact-types";
import { hideConversation, markConversationAllRead, updateConversation } from "./chat-api";
import { removeConversationFromCache } from "./chat-list-cache";
import { clearComposerConversationDraft, composerStoreFor } from "./components/composer-draft-store";
import { clearLocalUnreadFeedback } from "../notifications/local-unread-feedback";
import type { Conversation, UnreadThreadSummary } from "./chat-types";
import { useChatList } from "./use-chat-list";
import type { DesktopHistorySession } from "./desktop-history-session";

export interface HideFeedbackToast {
  kind: "success" | "error";
  text: string;
}

interface ChatSidebarOptions {
  setUnreadThreads: Dispatch<SetStateAction<UnreadThreadSummary[]>>;
  setShowGroupSettings: Dispatch<SetStateAction<boolean>>;
  selfUserId: string | null;
  isOnlineAuth: boolean;
  personalBinding: ReturnType<typeof useChatList>["personalBinding"];
  listCacheCheckedFor: string | null;
  conversationsQuery: UseQueryResult<Conversation[]>;
  localConversations: Conversation[];
  desktopHistory: DesktopHistorySession | null;
  historyDirectory: ReturnType<typeof useDesktopHistory>["directory"];
  conversationIdRef: RefObject<string | undefined>;
  syncConversationDetailCache: (updated: Conversation | undefined) => void;
}

export function useChatSidebar({
  setUnreadThreads, setShowGroupSettings, selfUserId, isOnlineAuth, personalBinding, listCacheCheckedFor,
  conversationsQuery, localConversations, desktopHistory, historyDirectory, conversationIdRef,
  syncConversationDetailCache
}: ChatSidebarOptions) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const personalConversationId = personalBinding?.conversation_id ?? null;
  const hidingIdsRef = useRef(new Set<string>());
  const [hideToast, setHideToast] = useState<HideFeedbackToast | null>(null);

  useEffect(() => {
    if (!hideToast) return;
    const timer = setTimeout(() => setHideToast(null), hideToast.kind === "error" ? 4000 : 2800);
    return () => clearTimeout(timer);
  }, [hideToast]);

  const convergeConversationHidden = useCallback(
    (id: string) => {
      queryClient.setQueryData<Conversation[]>(["chat", "conversations"], (rows) =>
        rows?.filter((c) => c.id !== id),
      );
      if (selfUserId) {
        void removeConversationFromCache(selfUserId, id);
      }
      clearLocalUnreadFeedback(id);
      clearComposerConversationDraft(composerStoreFor(selfUserId), id);
      void desktopHistory?.invalidate({ action: "forget", conversation_id: id }).catch(() => {});
      queryClient.setQueryData<Conversation>(
        ["chat", "conversation-detail", id, selfUserId],
        (chat) =>
          chat && {
            ...chat,
            is_hidden: true,
            is_pinned: false,
            unread_count: 0,
            main_unread_count: 0,
            unread_thread_count: 0,
          },
      );
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("im:conversation-invalidated", { detail: id }));
      }
      if (conversationIdRef.current === id) {
        setShowGroupSettings(false);
        setUnreadThreads([]);
        navigate("/chat", { replace: true });
      }
    },
    [conversationIdRef, desktopHistory, navigate, queryClient, selfUserId, setShowGroupSettings, setUnreadThreads],
  );

  const handleHideConversation = useCallback(
    (target: Conversation) => {
      if (!isOnlineAuth || target.id === personalConversationId || target.is_hidden) return;
      if (hidingIdsRef.current.has(target.id)) return;
      hidingIdsRef.current.add(target.id);
      void hideConversation(target.id)
        .then(() => {
          convergeConversationHidden(target.id);
          setHideToast({ kind: "success", text: t("chat.conversationMenu.removedToast") });
        })
        .catch(() => {
          setHideToast({ kind: "error", text: t("chat.conversationMenu.removeFailed") });
        })
        .finally(() => {
          hidingIdsRef.current.delete(target.id);
        });
    },
    [convergeConversationHidden, isOnlineAuth, personalConversationId, t],
  );
  const handleSidebarTogglePin = useCallback(
    (target: Conversation) => {
      if (!isOnlineAuth || target.id === personalConversationId) return;
      void updateConversation(target.id, { is_pinned: !target.is_pinned })
        .then((updated) => {
          syncConversationDetailCache(updated);
          return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
        })
        .catch(() => undefined);
    },
    [isOnlineAuth, personalConversationId, queryClient, syncConversationDetailCache],
  );
  const handleSidebarToggleMute = useCallback(
    (target: Conversation) => {
      if (!isOnlineAuth) return;
      void updateConversation(target.id, { is_muted: !target.is_muted })
        .then((updated) => {
          syncConversationDetailCache(updated);
          return queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
        })
        .catch(() => undefined);
    },
    [isOnlineAuth, queryClient, syncConversationDetailCache],
  );
  const handleSidebarMarkRead = useCallback(
    (target: Conversation) => {
      if (!isOnlineAuth) return;
      clearLocalUnreadFeedback(target.id);
      void markConversationAllRead(target)
        .then(() => {
          clearLocalUnreadFeedback(target.id);
          if (target.id === conversationIdRef.current) {
            setUnreadThreads([]);
          }
          void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
          void queryClient.invalidateQueries({ queryKey: ["chat", "conversation-detail", target.id] });
          void queryClient.invalidateQueries({ queryKey: ["chat", "messages", target.id] });
        })
        .catch(() => undefined);
    },
    [isOnlineAuth, queryClient],
  );

  const savedOnlyChats = historyDirectory?.conversations.filter(c => desktopHistory?.visible(c.conversation_id)
    && (conversationsQuery.data !== undefined || listCacheCheckedFor === selfUserId)
    && !localConversations.some(row => row.id === c.conversation_id));

  const handleSidebarTabClosed = useCallback((tab: ArtifactTab) => {
    if (!isDesktopClient()) return;
    if (tab.source.kind === "browser") {
      void actOnDesktopSidebarBrowser({ tab_id: tab.source.tabId, action: "close" }).catch(() => {});
    } else if (tab.source.kind === "terminal") {
      const tabId = tab.source.tabId;
      const fallbackSessionId = tab.source.sessionId;
      void import("./artifacts/sidebar-terminal-runtime")
        .then(runtime => {
          const sid = runtime.disposePooledTerminal(tabId) ?? fallbackSessionId;
          if (sid) {
            void closeDesktopSidebarTerminal(sid).catch(() => {});
          }
        })
        .catch(() => {
          if (fallbackSessionId) {
            void closeDesktopSidebarTerminal(fallbackSessionId).catch(() => {});
          }
        });
    }
  }, []);

  return {
    personalConversationId, handleSidebarTogglePin, handleSidebarToggleMute,
    handleSidebarMarkRead, handleHideConversation, hideToast, savedOnlyChats, handleSidebarTabClosed
  };
}
