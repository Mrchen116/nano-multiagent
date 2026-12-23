import { personalAgentRefetchInterval } from "../settings/agents/personal-agent-entry";
import { getPersonalAgent } from "../personal-agent/personal-agent-api";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { listConversations } from "./chat-api";
import { useAuthStore } from "../auth/auth-store";
import { useLocalUnreadFeedback } from "../notifications/local-unread-feedback";
import {
  getChatCacheGeneration,
  loadChatListCache,
  saveConversationsCache,
  savePersonalAgentCache
} from "./chat-list-cache";

interface ChatListOptions {
  conversationId: string | undefined;
  selfUserId: string | null;
  isOnlineAuth: boolean;
  setDraftSeed: Dispatch<SetStateAction<{ id: string; conversationId: string; text: string; focusOnly?: boolean; } | null>>;
}

export function useChatList({
  conversationId, selfUserId, isOnlineAuth, setDraftSeed
}: ChatListOptions) {
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const [isDocumentVisible, setIsDocumentVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState === "visible",
  );
  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncVisibility = () => setIsDocumentVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", syncVisibility);
    return () => document.removeEventListener("visibilitychange", syncVisibility);
  }, []);
  const [paConsecutiveFailures, setPaConsecutiveFailures] = useState(0);
  const personalAgent = useQuery({
    queryKey: ['personal-agent', selfUserId],
    queryFn: async () => {
      try {
        const result = await getPersonalAgent();
        setPaConsecutiveFailures(0);
        return result;
      } catch (error) {
        setPaConsecutiveFailures((count) => count + 1);
        throw error;
      }
    },
    enabled: isOnlineAuth,
    retry: false,
    refetchInterval: (query) =>
      personalAgentRefetchInterval(
        query.state.data,
        query.state.status === 'error',
        isOnlineAuth && isDocumentVisible,
        5000,
      ),
  });
  useEffect(() => {
    setPaConsecutiveFailures(0);
  }, [isOnlineAuth, selfUserId]);
  const showPersonalAgentError = isOnlineAuth && personalAgent.isError && (personalAgent.data === undefined || paConsecutiveFailures >= 2);
  const rawPersonalBinding = personalAgent.data?.binding ?? null;
  const personalSetupPending = Boolean(personalAgent.data?.creation || rawPersonalBinding?.status === 'pending');
  const personalBinding = personalSetupPending ? null : rawPersonalBinding;
  const isPersonalConversation = Boolean(personalBinding && conversationId===personalBinding.conversation_id);
  useEffect(() => {
    const starter = location.state?.onboardingStarter;
    if (!conversationId || typeof starter !== "string") return;
    setDraftSeed({ id: `onboarding:${conversationId}`, conversationId, text: starter });
    const { onboardingStarter: _, ...rest } = location.state;
    navigate(location.pathname + location.search, { replace: true, state: rest });
  }, [conversationId, location.state, location.pathname, location.search, navigate]);

  const [listCacheCheckedFor,setListCacheCheckedFor] = useState<string | null>(null);
  const conversationsQuery = useQuery({
    queryKey: ["chat", "conversations"],
    queryFn: listConversations,
    enabled: isOnlineAuth,
  });

  useEffect(() => {
    if (!selfUserId) return;
    const convKey = ["chat", "conversations"] as const;
    const paKey = ["personal-agent", selfUserId] as const;
    if (queryClient.getQueryData(convKey) !== undefined && queryClient.getQueryData(paKey) !== undefined) {
      return;
    }
    let disposed = false;
    void loadChatListCache(selfUserId).then((snapshot) => {
      // Re-check account ownership and query emptiness after the async IndexedDB read so cached data
      // never overwrites fresher server responses or leaks across an account switch.
      if (disposed || useAuthStore.getState().user?.id !== selfUserId) return;
      setListCacheCheckedFor(selfUserId);
      if (snapshot.conversations !== null && queryClient.getQueryData(convKey) === undefined) {
        queryClient.setQueryData(convKey, snapshot.conversations, { updatedAt: 0 });
      }
      if (snapshot.personalAgent !== null && queryClient.getQueryData(paKey) === undefined) {
        queryClient.setQueryData(paKey, snapshot.personalAgent, { updatedAt: 0 });
      }
    });
    return () => { disposed = true; };
  }, [selfUserId, queryClient]);

  useEffect(() => {
    if (!selfUserId || !isOnlineAuth || !conversationsQuery.data || conversationsQuery.dataUpdatedAt === 0) return;
    const gen = getChatCacheGeneration(selfUserId);
    void saveConversationsCache(selfUserId, conversationsQuery.data, gen);
  }, [selfUserId, isOnlineAuth, conversationsQuery.data, conversationsQuery.dataUpdatedAt]);

  // Hydration uses timestamp zero. After the first online result React Query
  // preserves the data reference across identical polls.
  const hasOnlinePaSnapshot = personalAgent.dataUpdatedAt > 0;
  useEffect(() => {
    if (!selfUserId || !isOnlineAuth || !personalAgent.data || !hasOnlinePaSnapshot) return;
    const gen = getChatCacheGeneration(selfUserId);
    void savePersonalAgentCache(selfUserId, personalAgent.data, gen);
  }, [selfUserId, isOnlineAuth, personalAgent.data, hasOnlinePaSnapshot]);

  const localConversations = useLocalUnreadFeedback(conversationsQuery.data ?? []);

  return {
    personalAgent, showPersonalAgentError, rawPersonalBinding, personalSetupPending,
    personalBinding, isPersonalConversation, listCacheCheckedFor, conversationsQuery,
    localConversations
  };
}
