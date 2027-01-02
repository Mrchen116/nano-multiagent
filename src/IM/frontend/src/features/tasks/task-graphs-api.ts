import { useEffect } from "react";
import { useQueries, useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";

import { randomUuid } from "../../random-uuid";
import { authFetch } from "../auth/auth-fetch";
import { useAuthStore } from "../auth/auth-store";

import { fullTaskGraph, taskHttp, type TaskGraphOperation, type TaskFocusSection, type TaskFocusResponse, type TaskGraph, type TaskGraphSummary } from '@nano/product-contracts/im-task-http';
import type { TaskCardRef } from '@nano/product-contracts/task-graphs';
export { TASK_MODES, TASK_STATUSES, TASK_WAIT_KINDS, isTaskStatus as isKnownTaskStatus, isTaskWaitKind } from '@nano/product-contracts/task-graphs';
export type { TaskMode, TaskStatus, TaskWait, TaskWaitKind, TaskCardRef } from '@nano/product-contracts/task-graphs';
export type {
  DirectCounts, TaskActivity, TaskActor, TaskConversation, TaskDependency, TaskFocusGoalItem, TaskFocusResponse, TaskFocusSection,
  TaskGoalStageSummary, TaskGraph, TaskGraphList, TaskGraphOperation, TaskGraphSummary, TaskNode, TaskWaitHealth,
} from '@nano/product-contracts/im-task-http';
export type TaskFocusScope = 'mine' | 'assignee' | 'all';

/** Build a chat navigation path, targeting an associated thread only when provided. */
export function taskChatPath(conversationId: string, threadRootId?: string | null): string {
  const base = `/chat/${encodeURIComponent(conversationId)}`;
  return threadRootId ? `${base}?thread=${encodeURIComponent(threadRootId)}` : base;
}

export class TaskGraphReadError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** Check whether a proposed/queued node is blocked by unfinished sibling DAG dependencies. */
export function isTaskPrereqBlocked(
  cardOrNode: { prereq_blocked?: boolean; blocked_by_dag?: boolean },
  graph?: TaskGraph | null,
  nodeId?: string,
): boolean {
  if (cardOrNode.prereq_blocked !== undefined) return Boolean(cardOrNode.prereq_blocked);
  if (cardOrNode.blocked_by_dag !== undefined) return Boolean(cardOrNode.blocked_by_dag);
  if (graph && nodeId) {
    const node = graph.nodes.find(candidate => candidate.id === nodeId);
    const parent = node?.container_id ? graph.nodes.find(candidate => candidate.id === node.container_id) : null;
    if (parent?.mode === "dag") {
      return graph.dependencies.some(
        edge => edge.to === nodeId && graph.nodes.find(candidate => candidate.id === edge.from)?.status !== "done",
      );
    }
  }
  return false;
}

function normalizeCard<T extends TaskGraphSummary>(item: T): T {
  return {
    ...item,
    prereq_blocked: item.prereq_blocked ?? item.blocked_by_dag ?? false,
  };
}

type TaskRequest<T> = {path: string; init: RequestInit; decode(value: unknown): T};

async function read<T>(request: TaskRequest<T>, signal?: AbortSignal): Promise<T | null> {
  const response = await authFetch(request.path, { ...request.init, signal });
  // A revoked resource must replace previously cached content, unlike transient errors.
  if (response.status === 403 || response.status === 404) return null;
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new TaskGraphReadError(
      response.status,
      body?.detail?.code ?? "read_failed",
      body?.detail?.message ?? response.statusText,
    );
  }
  return request.decode(await response.json());
}

export type TaskFocusOptions = {
  scope?: TaskFocusScope;
  assignee_type?: string;
  assignee_id?: string;
  conversation_id?: string;
  query?: string;
  limit?: number;
  section?: TaskFocusSection;
  cursor?: string;
};

export async function getTaskFocus(options: TaskFocusOptions, signal?: AbortSignal): Promise<TaskFocusResponse | null> {
  const scope = options.scope ?? "mine";
  const assigned = scope === "assignee" && options.assignee_type && options.assignee_id;
  const raw = await read(taskHttp.focus.request({query: {
    scope,
    assignee_type: assigned ? options.assignee_type : undefined,
    assignee_id: assigned ? options.assignee_id : undefined,
    conversation_id: options.conversation_id || undefined,
    query: options.query || undefined,
    section: options.section || undefined,
    cursor: options.cursor || undefined,
    limit: options.limit,
  }}), signal);
  if (!raw) return null;
  const needsYou = (raw.needs_you ?? []).map(normalizeCard);
  const stashed = (raw.stashed ?? []).map(normalizeCard);
  const active = (raw.active ?? []).map(normalizeCard);
  const goals = (raw.goals ?? []).map(normalizeCard);
  const completed = (raw.completed ?? []).map(normalizeCard);
  const completedCount = raw.completed_count ?? raw.counts?.completed ?? 0;
  return {
    needs_you: needsYou,
    stashed,
    active,
    goals,
    completed,
    completed_count: completedCount,
    counts: {
      needs_you: raw.counts?.needs_you ?? needsYou.length,
      stashed: raw.counts?.stashed ?? stashed.length,
      active: raw.counts?.active ?? active.length,
      goals: raw.counts?.goals ?? goals.length,
      completed: completedCount,
    },
    next_cursors: {
      needs_you: raw.next_cursors?.needs_you ?? null,
      stashed: raw.next_cursors?.stashed ?? null,
      active: raw.next_cursors?.active ?? null,
      goals: raw.next_cursors?.goals ?? null,
      completed: raw.next_cursors?.completed ?? null,
    },
  };
}

export async function getTaskCardNodes(refs: TaskCardRef[], signal?: AbortSignal): Promise<{ items: TaskGraphSummary[] } | null> {
  const unique = [...new Set(refs.filter(r => r.graph_id && r.node_id).map(r => `${r.graph_id}:${r.node_id}`))].slice(0, 50);
  if (!unique.length) return { items: [] };
  const raw = await read(taskHttp.nodes.request({query:{refs:unique.join(",")}}), signal);
  if (!raw) return null;
  return { items: (raw.items ?? []).map(normalizeCard) };
}

export async function getTaskGraph(graphId: string, signal?: AbortSignal) {
  const request = taskHttp.get.request({params:{graph_id:graphId}, query:{view:'all'}});
  return read({...request, decode(value: unknown) {
    if ((value as {schema_version?: unknown} | null)?.schema_version !== 2) {
      throw new TaskGraphReadError(400, "unsupported_schema", "Unsupported task graph schema");
    }
    return fullTaskGraph.parse(value);
  }}, signal);
}

const refreshOptions = {
  refetchInterval: () => (document.visibilityState === "visible" ? 3_000 : (false as const)),
  refetchIntervalInBackground: false,
  refetchOnWindowFocus: "always" as const,
  retry: false,
};

const subscriptions = new WeakMap<QueryClient, { count: number; dispose(): void }>();
const trailingReads = new WeakSet<Query>();

/** Refresh matching cards and details, including lists in which this graph may newly appear. */
export async function refreshTaskQueries(client: QueryClient, graphId?: string) {
  const userId = useAuthStore.getState().user?.id;
  const pending: Promise<void>[] = [];
  const immediate = client.refetchQueries({
    queryKey: ["task-graphs", userId],
    type: "active",
    predicate: query => {
      const [, , kind, id] = query.queryKey;
      if (graphId && (kind === "nodes" || kind === "detail") && id !== graphId) return false;
      if (query.state.fetchStatus !== "fetching") return true;
      // A change can arrive after a read took its snapshot. Follow it once without aborting it.
      if (!trailingReads.has(query) && query.promise) {
        trailingReads.add(query);
        const retry = async () => {
          trailingReads.delete(query);
          if (query.isActive() && userId === useAuthStore.getState().user?.id) {
            await client.refetchQueries({ queryKey: query.queryKey, exact: true }, { cancelRefetch: false });
          }
        };
        pending.push(query.promise.then(retry, retry));
      }
      return false;
    },
  }, { cancelRefetch: false });
  await Promise.all([immediate, ...pending]);
}

function useTaskGraphStreamInvalidation() {
  const client = useQueryClient();
  useEffect(() => {
    let shared = subscriptions.get(client);
    if (!shared) {
      const changed = (event: Event) => {
        const id = (event as CustomEvent).detail?.graph_id;
        if (event.type === "im:task-access-reset") {
          client.removeQueries({ queryKey: ["task-graphs", useAuthStore.getState().user?.id], type: "inactive" });
        }
        if (document.visibilityState === "visible") void refreshTaskQueries(client, id);
      };
      // Even terminal cards can reopen or lose access silently. They share one foreground check.
      const timer = window.setInterval(() => {
        if (document.visibilityState === "visible") {
          void client.refetchQueries({
            queryKey: ["task-graphs", useAuthStore.getState().user?.id, "nodes"],
            type: "active",
          }, { cancelRefetch: false });
        }
      }, 3000);
      window.addEventListener("im:task-graph-changed", changed);
      window.addEventListener("im:task-access-reset", changed);
      shared = { count: 0, dispose() {
        window.clearInterval(timer);
        window.removeEventListener("im:task-graph-changed", changed);
        window.removeEventListener("im:task-access-reset", changed);
      }};
      subscriptions.set(client, shared);
    }
    shared.count++;
    return () => {
      if (--shared.count === 0) {
        shared.dispose();
        subscriptions.delete(client);
      }
    };
  }, [client]);
}

export function useTaskFocus(options: TaskFocusOptions, includeCompleted = false) {
  const userId = useAuthStore(state => state.user?.id);
  const client = useQueryClient();
  useTaskGraphStreamInvalidation();
  const scope = options.scope ?? "mine";
  const enabled = scope !== "assignee" || Boolean(options.assignee_type && options.assignee_id);
  return useQuery<TaskFocusResponse | null>({
    queryKey: ["task-graphs", userId, "focus", options],
    enabled,
    queryFn: async ({ signal }) => {
      // Completed reads include every other section. Keep one authorized snapshot across toggles.
      const focus = await getTaskFocus(includeCompleted ? { ...options, section: "completed" } : options, signal);
      if (focus === null) client.setQueriesData({ queryKey: ["task-graphs", userId] }, null);
      return focus;
    },
    ...refreshOptions,
  });
}

type CardRead = {
  userId: string | undefined;
  ref: TaskCardRef;
  signal: AbortSignal;
  resolve(card: TaskGraphSummary | null): void;
  reject(error: unknown): void;
};
const queuedCards = new WeakMap<QueryClient, CardRead[]>();

async function readCardBatch(batch: CardRead[]) {
  try {
    const response = await getTaskCardNodes(batch.map(read => read.ref));
    for (const { ref, resolve } of batch) {
      resolve(response?.items.find(item =>
        item.graph_id === ref.graph_id && (item.node_id ?? item.root_node_id) === ref.node_id,
      ) ?? null);
    }
  } catch (error) {
    for (const read of batch) read.reject(error);
  }
}

function queueCard(client: QueryClient, userId: string | undefined, ref: TaskCardRef, signal: AbortSignal) {
  return new Promise<TaskGraphSummary | null>((resolve, reject) => {
    let queue = queuedCards.get(client);
    if (!queue) {
      queue = [];
      queuedCards.set(client, queue);
      queueMicrotask(() => {
        queuedCards.delete(client);
        let batch: CardRead[] = [];
        let length = 0;
        for (const read of queue!) {
          if (read.signal.aborted || read.userId !== useAuthStore.getState().user?.id) {
            read.reject(new DOMException("Cancelled", "AbortError"));
            continue;
          }
          const size = read.ref.graph_id.length + read.ref.node_id.length + 1;
          if (batch.length && (batch.length === 50 || length + size > 4096)) {
            void readCardBatch(batch);
            batch = [];
            length = 0;
          }
          batch.push(read);
          length += size + 1;
        }
        if (batch.length) void readCardBatch(batch);
      });
    }
    queue.push({ ref, userId, signal, resolve, reject });
  });
}

/** Observe each unique node independently so an event need not refresh its message siblings. */
export function useTaskCardNodes(refs: TaskCardRef[], nearby: boolean) {
  const userId = useAuthStore(state => state.user?.id);
  const client = useQueryClient();
  useTaskGraphStreamInvalidation();
  return useQueries({
    queries: refs.map(ref => ({
      queryKey: ["task-graphs", userId, "nodes", ref.graph_id, ref.node_id],
      // Only keep offscreen cards active when they have a known non-terminal status;
      // unavailable (null), errored/unfetched (undefined), and done/closed cards pause
      // polling while offscreen and resume immediately when scrolled back into view.
      enabled: (query: Query<TaskGraphSummary | null>) => {
        if (nearby) return true;
        const status = query.state.data?.status;
        return Boolean(status && status !== "done" && status !== "closed");
      },
      queryFn: ({ signal }: { signal: AbortSignal }) => queueCard(client, userId, ref, signal),
      retry: false,
      refetchOnWindowFocus: "always" as const,
    })),
  });
}

export function useTaskGraph(graphId: string | undefined) {
  const userId = useAuthStore(state => state.user?.id);
  const client = useQueryClient();
  useTaskGraphStreamInvalidation();
  return useQuery({
    queryKey: ["task-graphs", userId, "detail", graphId],
    queryFn: async ({ signal }) => {
      const graph = await getTaskGraph(graphId!, signal);
      if (graph === null) client.setQueriesData({ queryKey: ["task-graphs", userId] }, null);
      return graph;
    },
    enabled: Boolean(graphId),
    ...refreshOptions,
  });
}

export function taskGraphUrl(
  graphId: string,
  scope?: string | null,
  node?: string | null,
  returnChat?: string | null,
  returnMessage?: string | null,
) {
  const params = new URLSearchParams();
  if (scope) params.set("scope", scope);
  if (node) params.set("node", node);
  if (returnChat) params.set("return_chat", returnChat);
  if (returnMessage) params.set("return_message", returnMessage);
  return `/tasks/${encodeURIComponent(graphId)}${params.size ? `?${params}` : ""}`;
}

export function useTaskActivity(conversationId: string) {
  const userId = useAuthStore(state => state.user?.id);
  useTaskGraphStreamInvalidation();
  return useQuery({
    queryKey: ["task-graphs", userId, "activity", conversationId],
    queryFn: ({ signal }) =>
      read(taskHttp.activity.request({params:{conversation_id:conversationId}}), signal),
    ...refreshOptions,
  });
}

/** Submit immediate operations against the revision shown by a graph or its summary. */
export function applyTaskOperations(
  graph: Pick<TaskGraph, "graph_id" | "revision">,
  operations: TaskGraphOperation[],
  options?: { conversationId?: string },
) {
  return applyTaskGraph(graph.graph_id, {
    base_revision: graph.revision,
    request_key: randomUuid(),
    change_note: "",
    ...(options?.conversationId ? { conversation_id: options.conversationId } : {}),
    operations,
  });
}

async function write<T>(request: TaskRequest<T>): Promise<T> {
  const response = await authFetch(request.path, request.init);
  const data = await response.json();
  if (!response.ok) {
    throw new TaskGraphReadError(
      response.status,
      data?.detail?.code ?? "write_failed",
      data?.detail?.message ?? response.statusText,
    );
  }
  return request.decode(data);
}

export const createTaskGraph = (body: Parameters<typeof taskHttp.create.request>[0]['body']) =>
  write(taskHttp.create.request({body}));
export const applyTaskGraph = (graphId: string, body: Parameters<typeof taskHttp.apply.request>[0]['body']) =>
  write(taskHttp.apply.request({params:{graph_id:graphId}, body}));
export const deleteTaskGraph = (graphId: string, body: Parameters<typeof taskHttp.delete.request>[0]['body']) =>
  write(taskHttp.delete.request({params:{graph_id:graphId}, body}));
export const getTaskRuntime = (graphId: string, nodeId: string) =>
  read(taskHttp.runtime.request({params:{graph_id:graphId},query:{node_id:nodeId}}));
