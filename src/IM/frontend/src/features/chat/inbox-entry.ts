import { chatInboxMediaType, chatRequest } from '@nano/product-contracts/im-chat-http';
import type { QueryClient, QueryFunctionContext } from '@tanstack/react-query';
import { discardPageRead, takePageRead } from '../auth/page-bootstrap';
import { authFetchJson } from '../auth/auth-fetch';
import { useAuthStore } from '../auth/auth-store';
import { listConversations, type ListMessagesResult } from './chat-api';
import type { Conversation } from './chat-types';

const lifetime = 30_000;
const entryKey = (account: string) => ['chat', 'inbox-entry', account] as const;
const gapKey = (account: string) => ['chat', 'inbox-stream-gap', account] as const;
type Entry = {conversation:Conversation; page:ListMessagesResult};
type Snapshot = {request:symbol; receivedAt:number; invalid:Set<string>; entries:Entry[]};

/** Fetch the normal list and a short-lived, memory-only batch of authorized history on the same request. */
export async function loadChatInbox({client, signal}: QueryFunctionContext): Promise<Conversation[]> {
  const account = useAuthStore.getState().user?.id;
  if (!account || client.getQueryData(gapKey(account))) return listConversations();
  const key = entryKey(account);
  const previous = client.getQueryData<Snapshot>(key);
  if (previous && Date.now() - previous.receivedAt < lifetime) return listConversations();

  const request = Symbol();
  client.setQueryData<Snapshot>(key, {request, receivedAt:0, invalid:new Set(), entries:[]});
  const op = chatRequest('listConversations', {query:{}}, {signal, headers:{Accept:chatInboxMediaType}});
  // Count transport and JS startup against the freshness window of an HTML-provided inbox.
  if (performance.now() > 5000) discardPageRead(chatInboxMediaType);
  const embedded = takePageRead(chatInboxMediaType, useAuthStore.getState().accessToken);
  const inbox = op.decode(embedded ? await embedded.json() : await authFetchJson(op.path, op.init, 'listConversations'));
  const current = client.getQueryData<Snapshot>(key);
  // The metadata can still complete if an event retired some or all of the speculative reads.
  if (!signal.aborted && current?.request === request && useAuthStore.getState().user?.id === account) {
    const pages = new Map(inbox.recent_pages?.map(item => [item.conversation_id, item.page]));
    const entries = inbox.items.flatMap(conversation => {
      const page = pages.get(conversation.id);
      return page && !current.invalid.has(conversation.id) ? [{conversation, page}] : [];
    });
    client.setQueryData<Snapshot>(key, {...current, receivedAt:embedded ? Date.now() - performance.now() : Date.now(), entries});
  }
  return inbox.items;
}

/** Retire an affected snapshot without cancelling or delaying the sidebar request. */
export function forgetInboxEntry(client: QueryClient, id: string, beforeRevision?: number) {
  discardPageRead(chatInboxMediaType);
  const account = useAuthStore.getState().user?.id;
  if (!account) return;
  const key = entryKey(account);
  client.setQueryData<Snapshot>(key, snapshot => {
    if (!snapshot) return undefined;
    if (!snapshot.receivedAt) return {...snapshot, invalid:new Set([...snapshot.invalid, id])};
    const entry = snapshot.entries.find(item => item.conversation.id === id);
    if (!entry || (beforeRevision !== undefined && (entry.page.execution_cleanup_revision ?? 0) >= beforeRevision)) return snapshot;
    return {...snapshot, entries:snapshot.entries.filter(item => item.conversation.id !== id)};
  });
}

/** A cancelled first visit must never turn a provisional page into a reusable confirmed visit. */
export function retireProvisionalInboxReads(client: QueryClient, id?: string) {
  const affected = new Set<string>();
  for (const resource of ['conversation-detail', 'messages']) {
    const queryKey = ['chat', resource, ...(id ? [id] : [])];
    for (const [key, data] of client.getQueriesData<{inboxPreview?:boolean}>({queryKey})) {
      if (data?.inboxPreview) affected.add(String(key[2]));
    }
  }
  for (const target of affected) {
    client.removeQueries({queryKey:['chat', 'messages', target]});
    client.removeQueries({queryKey:['chat', 'conversation-detail', target]});
  }
}

/** A known gap in membership events disqualifies unused reads until replay is current again. */
export function setInboxStreamGap(client: QueryClient, account: string, lost: boolean) {
  if (lost) {
    discardPageRead(chatInboxMediaType);
    retireProvisionalInboxReads(client);
    client.removeQueries({queryKey:entryKey(account)});
    client.setQueryData(gapKey(account), true);
  } else {
    client.removeQueries({queryKey:gapKey(account)});
  }
}

/** Hand a recent authorized page to the normal queries only when the user selects that sidebar row. */
export function openInboxEntry(client: QueryClient, id: string) {
  const account = useAuthStore.getState().user?.id;
  if (!account || navigator.onLine === false || client.getQueryData(gapKey(account))) return;
  const snapshot = client.getQueryData<Snapshot>(entryKey(account));
  if (!snapshot || Date.now() - snapshot.receivedAt >= lifetime) return;
  const entry = snapshot.entries.find(item => item.conversation.id === id);
  if (!entry) return;
  const {conversation, page} = entry;
  const listed = client.getQueryData<Conversation[]>(['chat', 'conversations'])?.find(item => item.id === id);
  if (!conversation.is_member || !listed?.is_member || listed.last_message_at !== conversation.last_message_at ||
      (listed.execution_cleanup_revision ?? 0) !== (page.execution_cleanup_revision ?? 0)) return;
  const detailKey = ['chat', 'conversation-detail', id, account];
  const pageKey = ['chat', 'messages', id, ...(page.execution_cleanup_revision ? [page.execution_cleanup_revision] : [])];
  if (client.getQueryData(detailKey) || client.getQueryData(pageKey)) return;
  client.setQueryData(detailKey, {...conversation, inboxPreview:true}, {updatedAt:snapshot.receivedAt});
  client.setQueryData<ListMessagesResult>(pageKey, {...page, inboxPreview:true}, {updatedAt:snapshot.receivedAt});
  forgetInboxEntry(client, id);
}
