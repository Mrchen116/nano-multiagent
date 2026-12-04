import { chatInboxMediaType, chatRequest, type ChatResult } from '@nano/product-contracts/im-chat-http';
import { isCancelledError, type QueryClient, type QueryFunctionContext } from '@tanstack/react-query';
import { authFetchJson } from '../auth/auth-fetch';
import { useAuthStore } from '../auth/auth-store';
import { listConversations } from './chat-api';
import type { Conversation } from './chat-types';

const lifetime = 30_000;
const inboxKey = ['chat', 'inbox-entry'] as const;
type Inbox = ChatResult<'listConversations'>;

/** Prepare bounded, server-authorized reads with the inbox. Only sidebar metadata goes into the list cache. */
export async function loadChatInbox({client, signal}: QueryFunctionContext): Promise<Conversation[]> {
  const account = useAuthStore.getState().user?.id;
  const key = [...inboxKey, account];
  const previous = client.getQueryState(key);
  if (!account || (previous?.dataUpdatedAt && Date.now() - previous.dataUpdatedAt < lifetime)) {
    return listConversations();
  }
  try {
    const inbox = await client.fetchQuery({
      queryKey: key, gcTime: lifetime, retry: false,
      queryFn: async ({signal: readSignal}) => {
        const op = chatRequest('listConversations', {query:{}}, {signal:readSignal, headers:{Accept:chatInboxMediaType}});
        return op.decode(await authFetchJson(op.path, op.init, 'listConversations'));
      }
    });
    return inbox.items;
  } catch (error) {
    // A visibility change cancels the snapshot; the list itself still needs a current result.
    if (isCancelledError(error) && !signal.aborted && useAuthStore.getState().user?.id === account) return listConversations();
    throw error;
  }
}

/** Forget unread entry pages when their messages or access change, including reads still in flight. */
export function forgetInboxEntry(client: QueryClient, id?: string) {
  client.removeQueries({
    queryKey: inboxKey,
    predicate: query => !id || query.state.fetchStatus === 'fetching' ||
      !!(query.state.data as Inbox | undefined)?.recent_pages?.some(item => item.conversation_id === id)
  });
}

/** Hand a recent authorized page to the normal detail and history queries on explicit selection only. */
export function openInboxEntry(client: QueryClient, id: string) {
  const account = useAuthStore.getState().user?.id;
  if (!account || navigator.onLine === false) return;
  const entry = client.getQueryState<Inbox>([...inboxKey, account]);
  if (!entry?.data || entry.isInvalidated || Date.now() - entry.dataUpdatedAt >= lifetime) return;
  const page = entry.data.recent_pages?.find(item => item.conversation_id === id)?.page;
  if (!page) return;
  const conversation = entry.data.items.find(item => item.id === id);
  const listed = client.getQueryData<Conversation[]>(['chat', 'conversations'])?.find(item => item.id === id);
  if (!conversation?.is_member || !listed?.is_member || listed.last_message_at !== conversation.last_message_at ||
      (listed.execution_cleanup_revision ?? 0) !== (page.execution_cleanup_revision ?? 0)) return;
  const detailKey = ['chat', 'conversation-detail', id, account];
  const pageKey = ['chat', 'messages', id, ...(page.execution_cleanup_revision ? [page.execution_cleanup_revision] : [])];
  if (client.getQueryData(detailKey) || client.getQueryData(pageKey)) return;
  client.setQueryData(detailKey, conversation, {updatedAt:entry.dataUpdatedAt});
  client.setQueryData(pageKey, page, {updatedAt:entry.dataUpdatedAt});
}
