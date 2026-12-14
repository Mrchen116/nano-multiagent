import { useQueries, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useAuthStore } from "../auth/auth-store";
import { resolveMessagePreviews, type MessagePreviewItem } from "./chat-api";
import type { ExtractedMessageReference } from "./message-references";

export const MESSAGE_PREVIEW_STALE_MS = 60_000;
const BATCH_WINDOW_MS = 25;
const MAX_BATCH_SIZE = 20;

interface PendingBatchEntry {
  conversation_id: string;
  message_id: string;
  resolvers: Array<(item: MessagePreviewItem) => void>;
  rejecters: Array<(err: unknown) => void>;
}

interface ViewerBatchState {
  timer: ReturnType<typeof setTimeout> | null;
  pending: Map<string, PendingBatchEntry>;
}

const batchByViewer = new Map<string, ViewerBatchState>();

export function messagePreviewQueryKey(viewerId: string, conversationId: string, messageId: string) {
  return ["message-preview", viewerId, conversationId, messageId] as const;
}

function flushViewerBatch(viewerId: string, queryClient: QueryClient) {
  const state = batchByViewer.get(viewerId);
  if (!state) return;
  state.timer = null;
  const entries = [...state.pending.values()];
  state.pending.clear();
  if (!entries.length) return;

  for (let offset = 0; offset < entries.length; offset += MAX_BATCH_SIZE) {
    const chunk = entries.slice(offset, offset + MAX_BATCH_SIZE);
    const refs = chunk.map((entry) => ({
      conversation_id: entry.conversation_id,
      message_id: entry.message_id,
    }));
    void resolveMessagePreviews(refs)
      .then((res) => {
        if (useAuthStore.getState().user?.id !== viewerId) {
          for (const entry of chunk) {
            for (const reject of entry.rejecters) reject(new Error("viewer changed"));
          }
          return;
        }
        const byKey = new Map<string, MessagePreviewItem>();
        for (const item of res.items) {
          byKey.set(`${item.conversation_id}\0${item.message_id}`, item);
        }
        for (const entry of chunk) {
          const key = `${entry.conversation_id}\0${entry.message_id}`;
          const resolved: MessagePreviewItem = byKey.get(key) ?? {
            conversation_id: entry.conversation_id,
            message_id: entry.message_id,
            status: "unavailable",
          };
          queryClient.setQueryData(
            messagePreviewQueryKey(viewerId, entry.conversation_id, entry.message_id),
            resolved,
          );
          for (const resolve of entry.resolvers) resolve(resolved);
        }
      })
      .catch((err) => {
        for (const entry of chunk) {
          for (const reject of entry.rejecters) reject(err);
        }
      });
  }
}

function enqueuePreviewFetch(
  viewerId: string,
  queryClient: QueryClient,
  conversationId: string,
  messageId: string,
): Promise<MessagePreviewItem> {
  let state = batchByViewer.get(viewerId);
  if (!state) {
    state = { timer: null, pending: new Map() };
    batchByViewer.set(viewerId, state);
  }
  const key = `${conversationId}\0${messageId}`;
  return new Promise<MessagePreviewItem>((resolve, reject) => {
    const existing = state!.pending.get(key);
    if (existing) {
      existing.resolvers.push(resolve);
      existing.rejecters.push(reject);
    } else {
      state!.pending.set(key, {
        conversation_id: conversationId,
        message_id: messageId,
        resolvers: [resolve],
        rejecters: [reject],
      });
    }
    if (state!.pending.size >= MAX_BATCH_SIZE) {
      if (state!.timer !== null) clearTimeout(state!.timer);
      flushViewerBatch(viewerId, queryClient);
      return;
    }
    if (state!.timer === null) {
      state!.timer = setTimeout(() => flushViewerBatch(viewerId, queryClient), BATCH_WINDOW_MS);
    }
  });
}

/** Invalidate viewer-scoped message preview caches on membership/profile/message/reconnect changes. */
export function invalidateMessagePreviews(
  queryClient: QueryClient,
  options?: { conversationId?: string; messageId?: string; remove?: boolean },
): void {
  const predicate = (query: { queryKey: readonly unknown[] }) => {
    if (query.queryKey[0] !== "message-preview") return false;
    if (options?.conversationId && query.queryKey[2] !== options.conversationId) return false;
    if (options?.messageId && query.queryKey[3] !== options.messageId) return false;
    return true;
  };
  if (options?.remove) {
    // resetQueries synchronously wipes data on mounted observers (preventing stale revoked content)
    // and triggers active refetch so mounted cards immediately converge to restricted/updated state.
    void queryClient.resetQueries({ predicate });
    queryClient.removeQueries({ predicate, type: "inactive" });
  } else {
    void queryClient.invalidateQueries({ predicate });
  }
}

export interface PreviewQuerySlot {
  ref: ExtractedMessageReference;
  isLoading: boolean;
  isError: boolean;
  data?: MessagePreviewItem;
}

/** Batch-load permission-scoped previews for extracted message links with 60s visitor TTL. */
export function useMessageReferencePreviews(references: readonly ExtractedMessageReference[]): PreviewQuerySlot[] {
  const queryClient = useQueryClient();
  const viewerId = useAuthStore((state) => (state.accessToken ? state.user?.id ?? "" : ""));

  const results = useQueries({
    queries: references.map((ref) => ({
      queryKey: messagePreviewQueryKey(viewerId, ref.conversation_id, ref.message_id),
      queryFn: () => enqueuePreviewFetch(viewerId, queryClient, ref.conversation_id, ref.message_id),
      enabled: Boolean(viewerId),
      staleTime: MESSAGE_PREVIEW_STALE_MS,
      gcTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      retry: false,
    })),
  });

  return references.map((ref, idx) => {
    const q = results[idx];
    return {
      ref,
      isLoading: Boolean(q?.isLoading),
      isError: Boolean(q?.isError),
      data: q?.data,
    };
  });
}
