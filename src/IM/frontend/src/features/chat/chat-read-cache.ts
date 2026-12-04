import { forgetInboxEntry } from "./inbox-entry";
import type { InfiniteData, QueryClient, QueryFilters } from "@tanstack/react-query";
import type { getMessageContext, ListMessagesResult } from "./chat-api";
import type { Conversation } from "./chat-types";

/** Retire all reads after access changes, or only reads preceding a cleanup revision. */
export function retireChatReadCache(client: QueryClient, conversationId: string, beforeRevision?: number) {
  if (beforeRevision === 0) return;
  forgetInboxEntry(client, conversationId, beforeRevision);
  for (const resource of ["conversation-detail", "messages", "message-process", "message-context"]) {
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

/** Drop a discarded row from disjoint locator windows while the live reducer handles its own page. */
export function pruneContextMessage(client: QueryClient, id: string, messageId: string) {
  client.setQueriesData<InfiniteData<Awaited<ReturnType<typeof getMessageContext>>>>({queryKey: ["chat", "message-context", id]}, data => {
    if (!data) return data;
    const pages = data.pages.map(page => {
      const items = page.items.filter(item => (item.type === "message" ? item.message.id : item.before_message_id) !== messageId);
      return items.length === page.items.length ? page : {...page, items};
    });
    return pages.some((page, index) => page !== data.pages[index]) ? {...data, pages} : data;
  });
}
