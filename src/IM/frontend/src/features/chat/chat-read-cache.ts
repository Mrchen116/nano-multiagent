import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { ListMessagesResult } from "./chat-api";
import type { Conversation } from "./chat-types";

/** Retire all reads after access changes, or only reads preceding a cleanup revision. */
export function retireChatReadCache(client: QueryClient, conversationId: string, beforeRevision?: number) {
  if (beforeRevision === 0) return;
  for (const resource of ["conversation-detail", "messages", "message-process"]) {
    const filter: QueryFilters = {
      queryKey: ["chat", resource, conversationId],
      predicate: beforeRevision === undefined ? undefined : query => {
        const revision = resource === "conversation-detail"
          ? (query.state.data as Conversation | undefined)?.execution_cleanup_revision
          : Number(query.queryKey[3]);
        return (revision || 0) < beforeRevision;
      }
    };
    client.removeQueries(filter);
  }
}

/** Remove server-discarded messages before a background page can be read again. */
export function pruneDiscardedHistory(client: QueryClient, id: string, discarded: ReadonlySet<string>) {
  if (!discarded.size) return;
  client.setQueriesData<ListMessagesResult>({queryKey: ["chat", "messages", id]}, page => {
    if (!page) return page;
    const items = page.items.filter(item => item.type !== "message" || !discarded.has(item.message.id));
    return items.length === page.items.length ? page : {...page, items};
  });
}
