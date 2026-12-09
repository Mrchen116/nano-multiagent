import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import { useCallback, useContext, useMemo, useRef, useSyncExternalStore } from "react";
import { useAuthStore } from "../auth/auth-store";
import type { InAppLinkEntityLookup } from "./in-app-im-link";

type ConversationLike = { id?: unknown; title?: unknown };
type ContactLike = { id?: unknown; agent_id?: unknown; display_name?: unknown };

const EMPTY_LOOKUP: InAppLinkEntityLookup = {
  conversationTitle: () => undefined,
  agentName: () => undefined,
};

function isRelevantQueryKey(queryKey: readonly unknown[]): boolean {
  return queryKey[0] === "contacts" || (queryKey[0] === "chat" && (queryKey[1] === "conversations" || queryKey[1] === "agents"));
}

function extractItems(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items)) {
    return (data as { items: unknown[] }).items;
  }
  return [];
}

function buildLookup(queryClient: QueryClient, userId: string | undefined): InAppLinkEntityLookup {
  const conversationTitles = new Map<string, string>();
  const agentNames = new Map<string, string>();

  const convs = extractItems(queryClient.getQueryData(["chat", "conversations"]));
  for (const row of convs) {
    const item = row as ConversationLike;
    if (typeof item?.id === "string" && typeof item?.title === "string" && item.title.trim()) {
      conversationTitles.set(item.id, item.title.trim());
    }
  }

  const contactKeys: Array<readonly unknown[]> = [];
  if (userId) {
    contactKeys.push(["contacts", userId], ["contacts", userId, "agents"]);
  }
  contactKeys.push(["chat", "agents"]);

  for (const key of contactKeys) {
    const rows = extractItems(queryClient.getQueryData(key));
    for (const row of rows) {
      const item = row as ContactLike;
      const name = typeof item?.display_name === "string" ? item.display_name.trim() : "";
      if (!name) continue;
      if (typeof item.agent_id === "string" && item.agent_id) {
        if (!agentNames.has(item.agent_id)) agentNames.set(item.agent_id, name);
      }
      if (typeof item.id === "string" && item.id) {
        if (!agentNames.has(item.id)) agentNames.set(item.id, name);
      }
    }
  }

  return {
    conversationTitle: (id: string) => conversationTitles.get(id),
    agentName: (id: string) => agentNames.get(id),
  };
}

/**
 * Read-only, zero-network React Query cache subscription providing conversation titles and
 * agent display names for friendly bare in-app IM link labels.
 *
 * Safely degrades to an empty lookup when rendered outside a `QueryClientProvider` (e.g. unit tests).
 */
export function useInAppLinkLookup(): InAppLinkEntityLookup {
  const queryClient = useContext(QueryClientContext);
  const userId = useAuthStore((state) => state.user?.id);
  const versionRef = useRef(0);

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!queryClient) return () => {};
      return queryClient.getQueryCache().subscribe((event) => {
        if (event.query && isRelevantQueryKey(event.query.queryKey)) {
          versionRef.current += 1;
          onStoreChange();
        }
      });
    },
    [queryClient],
  );

  const getSnapshot = useCallback(() => versionRef.current, []);
  const version = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return useMemo(() => {
    if (!queryClient) return EMPTY_LOOKUP;
    // Reference `version` so the lookup map rebuilds whenever relevant query data hydrates.
    void version;
    return buildLookup(queryClient, userId);
  }, [queryClient, userId, version]);
}
