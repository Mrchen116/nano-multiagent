import { useDesktopHistory } from "./desktop-history-view";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useCallback, type RefObject, type Dispatch, type SetStateAction } from "react";
import { actOnDesktopSidebarBrowser, closeDesktopSidebarTerminal } from "../../desktop/desktop-api";
import { isDesktopClient } from "../../desktop/desktop-context";
import type { ArtifactTab } from "./artifacts/artifact-types";
import { markConversationAllRead, updateConversation } from "./chat-api";
import { clearLocalUnreadFeedback } from "../notifications/local-unread-feedback";
import type { Conversation, UnreadThreadSummary } from "./chat-types";
import { useChatList } from "./use-chat-list";
import type { DesktopHistorySession } from "./desktop-history-session";

interface ChatSidebarOptions {
  setUnreadThreads: Dispatch<SetStateAction<UnreadThreadSummary[]>>;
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
  setUnreadThreads, selfUserId, isOnlineAuth, personalBinding, listCacheCheckedFor,
  conversationsQuery, localConversations, desktopHistory, historyDirectory, conversationIdRef,
  syncConversationDetailCache
}: ChatSidebarOptions) {
  const queryClient = useQueryClient();
  const personalConversationId = personalBinding?.conversation_id ?? null;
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
    handleSidebarMarkRead, savedOnlyChats, handleSidebarTabClosed
  };
}
