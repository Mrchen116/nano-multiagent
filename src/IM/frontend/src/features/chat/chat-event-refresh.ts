import type { Query, QueryClient, QueryFilters } from "@tanstack/react-query";
import { getMessageDetail, listUnreadThreads } from "./chat-api";
import type { Message, UnreadThreadSummary } from "./chat-types";

// Responses on localhost can finish between successive WebSocket frames.
// Start the first read now and keep just one trailing read for the next short window.
const bursts = new WeakMap<Query, { dirty: boolean }>();

/** Refresh each active page immediately, without cancelling a request that is already under way. */
export function refreshChatQueries(client: QueryClient, filters: QueryFilters) {
  const cache = client.getQueryCache();
  for (const query of cache.findAll(filters)) {
    const current = bursts.get(query);
    if (current) {
      current.dirty = true;
      continue;
    }
    const batch = { dirty: false };
    bursts.set(query, batch);
    const flush = async () => {
      const pending = query.state.fetchStatus === "fetching" && query.promise;
      batch.dirty = !!pending;
      const read = pending || client.invalidateQueries({ queryKey: query.queryKey, exact: true });
      await Promise.allSettled([read, new Promise(resolve => window.setTimeout(resolve, 50))]);
      if (batch.dirty && cache.get(query.queryHash) === query && query.isActive()) void flush();
      else bursts.delete(query);
    };
    void flush();
  }
}

const listTimers = new WeakMap<Query, number | null>();

/** Let both subscribers request the same list. A thread event also covers pending sidebar changes. */
export function scheduleChatList(client: QueryClient, immediate = true) {
  const cache = client.getQueryCache();
  const query = cache.find({ queryKey: ["chat", "conversations"] });
  if (!query) return;
  const timer = listTimers.get(query);
  if (timer === null) return;
  if (timer !== undefined) window.clearTimeout(timer);
  const refresh = () => {
    listTimers.delete(query);
    if (cache.get(query.queryHash) === query) refreshChatQueries(client, { queryKey: query.queryKey });
  };
  if (immediate) {
    // Both subscribers run synchronously, so the first read can start before the next paint.
    listTimers.set(query, null);
    queueMicrotask(refresh);
  } else {
    listTimers.set(query, window.setTimeout(refresh, 250));
  }
}

/**
 * Tracks settled `messagesQuery` snapshots patched only for thread unread metadata, keyed by object
 * reference to the exact `dataUpdatedAt` preserved during patching so a later network refetch that
 * reuses the same structurally shared object reference with a newer `dataUpdatedAt` is not skipped.
 */
export const UNREAD_METADATA_PATCHED_PAGES = new WeakMap<object, number>();

/** True only when `data` is still at the exact `dataUpdatedAt` recorded by `patchSettledChatReads`. */
export function isUnreadMetadataPatchedSnapshot(data: unknown, dataUpdatedAt: number): boolean {
  return Boolean(
    data
      && typeof data === "object"
      && UNREAD_METADATA_PATCHED_PAGES.get(data as object) === dataUpdatedAt,
  );
}

/** Reapply a live read only to snapshots already underway when it arrived. */
export function patchPendingChatReads<T>(client: QueryClient, filters: QueryFilters, patch: (data: T) => T) {
  const cache = client.getQueryCache();
  for (const query of cache.findAll({ ...filters, fetchStatus: "fetching" })) {
    const pending = query.promise;
    void pending?.then(() => {
      if (cache.get(query.queryHash) === query && query.promise === pending) {
        client.setQueryData<T>(query.queryKey, data => data && patch(data));
      }
    }, () => {});
  }
}

/** Patch already-settled cached pages without bumping `dataUpdatedAt` or triggering a full active reset. */
export function patchSettledChatReads<T extends object>(
  client: QueryClient,
  filters: QueryFilters,
  patch: (data: T) => T,
) {
  const cache = client.getQueryCache();
  for (const query of cache.findAll(filters)) {
    if (query.state.fetchStatus === "fetching") continue;
    const current = query.state.data as T | undefined;
    if (!current || typeof current !== "object") continue;
    const updated = patch(current);
    if (updated === current) continue;
    const preservedUpdatedAt = query.state.dataUpdatedAt;
    UNREAD_METADATA_PATCHED_PAGES.set(updated, preservedUpdatedAt);
    client.setQueryData<T>(query.queryKey, updated, { updatedAt: preservedUpdatedAt });
    // TanStack Query's structural sharing may store a freshly merged reference rather than `updated`.
    if (query.state.data && typeof query.state.data === "object") {
      UNREAD_METADATA_PATCHED_PAGES.set(query.state.data as object, preservedUpdatedAt);
    }
  }
}

export function updateUnreadThreads(rows: UnreadThreadSummary[], counts: Map<string, number>) {
  return rows.flatMap(row => {
    const count = counts.get(row.root_message_id);
    if (count === undefined) return [row];
    return count ? [{ ...row, unread_count: count }] : [];
  });
}

/** Batch the active chat's root summaries and unread index without delaying open thread pages. */
export function createThreadRefresh(
  applyRoot: (message: Message) => void,
  applyUnread: (rows: UnreadThreadSummary[]) => void,
) {
  const roots = new Set<string>();
  const reads = new Map<string, number>();
  let timer: number | undefined;
  let active: AbortController | undefined;

  async function flush(id: string) {
    timer = undefined;
    if (active) return;
    active = new AbortController();
    const { signal } = active;
    const batch = [...roots];
    roots.clear();
    reads.clear();
    await Promise.allSettled([
      listUnreadThreads(id, signal).then(({ unread_threads }) => {
        if (!signal.aborted) applyUnread(updateUnreadThreads(unread_threads, reads));
      }),
      ...batch.map(root => getMessageDetail(id, root, signal).then(({ message }) => {
        if (signal.aborted) return;
        const count = reads.get(root);
        applyRoot(count !== undefined && message.thread
          ? { ...message, thread: { ...message.thread, unread_count: count } }
          : message);
      })),
    ]);
    if (signal.aborted) return;
    active = undefined;
    if (roots.size && timer === undefined) void flush(id);
  }

  return {
    schedule(id: string, root: string) {
      roots.add(root);
      timer ??= window.setTimeout(() => void flush(id), 120);
    },
    read(root: string, count: number) {
      if (active) reads.set(root, count);
    },
    reset() {
      window.clearTimeout(timer);
      timer = undefined;
      active?.abort();
      active = undefined;
      roots.clear();
      reads.clear();
    },
  };
}
