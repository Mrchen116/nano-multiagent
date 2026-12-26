import type { WorkJournalEvent, WorkProgress } from "@nano/product-contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { prepareDesktopLocalWork } from "../../../desktop/desktop-api";
import {
  openDesktopLocalWorkStream,
  type DesktopLocalWorkStreamHandle,
  type LocalWorkStreamEvent,
} from "../../../desktop/desktop-work-stream";
import { subscribeUserStream } from "../../../realtime/user-stream";
import { parseHealthPatch } from "../agent-presence";
import {
  AgentExecutionDeletedError,
  workAccessLost,
  workReads,
  workRequest,
  type WorkItem,
  type WorkItemTarget,
  type WorkSession,
  type WorkTurn,
  type WorkView,
} from "../../settings/agents/agent-work-api";

export type SidebarWorkTransport = "connecting" | "local_direct" | "im";

export interface SidebarLiveStreamState {
  sessionId: string;
  turn?: number;
  text: string;
  reasoning: string;
  active: boolean;
}

export interface SidebarWorkError {
  kind: "deleted" | "access_lost" | "network";
  message: string;
}

export interface UseSidebarAgentWorkResult {
  transport: SidebarWorkTransport;
  loading: boolean;
  view: WorkView | null;
  activeSessionId: string | null;
  activeSession: WorkSession | null;
  isSubExecution: boolean;
  /** Chronological turns (oldest -> newest) for top-to-bottom T3 Code–style live reading. */
  turns: WorkTurn[];
  hasEarlier: boolean;
  loadingEarlier: boolean;
  liveStream: SidebarLiveStreamState | null;
  error: SidebarWorkError | null;
  /** Live status indicator for tab chrome & header. */
  isWorking: boolean;
  /** Monotonic counter incremented when node transitions offline -> online so open details re-fetch. */
  recoveryNonce: number;
  refresh(): void;
  loadEarlier(): Promise<void>;
  hydrateTurn(turn: WorkTurn): void;
  openSubExecution(sessionId: string): void;
  backToParentExecution(): void;
  backToMainExecution(): void;
  loadItemDetail(target: WorkItemTarget, itemId: string, revision?: number): Promise<WorkItem | null>;
}

const PRIORITY_HYDRATE_TURNS = 5;
const MAX_ITEM_PAGES_PER_TURN = 50;

function mergeTurnsNewestFirst(existing: WorkTurn[], incoming: WorkTurn[]): WorkTurn[] {
  const byKey = new Map<string, WorkTurn>();
  for (const t of existing) byKey.set(`${t.session_id}:${t.turn_id}`, t);
  for (const t of incoming) {
    const key = `${t.session_id}:${t.turn_id}`;
    const prev = byKey.get(key);
    if (prev && t.items_deferred && prev.items.length > 0 && t.items.length === 0) {
      byKey.set(key, {
        ...t,
        items: prev.items,
        items_deferred: false,
        next_items_cursor: prev.next_items_cursor,
      });
    } else {
      byKey.set(key, t);
    }
  }
  return [...byKey.values()].sort((a, b) => b.seq - a.seq);
}

function applyJournalEventToTurns(turns: WorkTurn[], event: WorkJournalEvent): WorkTurn[] {
  const turnId = event.turn_id;
  if (!turnId) return turns;
  const p = event.payload as Record<string, unknown>;
  const key = `${event.session_id}:${turnId}`;
  const idx = turns.findIndex(t => `${t.session_id}:${t.turn_id}` === key);
  const base: WorkTurn =
    idx >= 0
      ? turns[idx]!
      : {
          session_id: event.session_id,
          turn_id: turnId,
          seq: event.seq,
          status: "running",
          usage: null,
          items: [],
          next_items_cursor: null,
          started_at: event.observed_at ?? null,
        };
  let nextTurn: WorkTurn = { ...base };

  if (event.type === "turn_started" || event.type === "turn_start") {
    nextTurn = {
      ...nextTurn,
      status: "running",
      origin: (p.origin as WorkTurn["origin"]) ?? nextTurn.origin,
      trigger: (p.trigger as WorkTurn["trigger"]) ?? nextTurn.trigger,
      model_id: (typeof p.model_id === "string" ? p.model_id : typeof p.model === "string" ? p.model : null) ?? nextTurn.model_id,
      started_at: (typeof p.started_at === "string" ? p.started_at : event.observed_at) ?? nextTurn.started_at,
    };
  } else if (event.type === "model_selected" && typeof p.model === "string") {
    nextTurn = { ...nextTurn, model_id: p.model };
  } else if (["turn_end", "run_completed", "run_failed", "run_cancelled"].includes(event.type)) {
    const status =
      event.type === "run_failed"
        ? "failed"
        : event.type === "run_cancelled"
          ? "cancelled"
          : typeof p.status === "string" && p.status
            ? p.status
            : "completed";
    nextTurn = {
      ...nextTurn,
      status,
      finished_at: (typeof p.finished_at === "string" ? p.finished_at : event.observed_at) ?? nextTurn.finished_at,
      elapsed_ms:
        typeof p.elapsed_ms === "number"
          ? p.elapsed_ms
          : typeof p.duration_ms === "number"
            ? p.duration_ms
            : nextTurn.elapsed_ms,
      ...(p.error !== undefined ? { error: p.error } : {}),
      ...(p.usage && typeof p.usage === "object" ? { usage: p.usage as WorkTurn["usage"] } : {}),
      ...(typeof p.model === "string" && p.model ? { model_id: p.model } : {}),
      ...(nextTurn.origin === "dreaming" && typeof p.tool_count === "number" && Number.isSafeInteger(p.tool_count) && p.tool_count >= 0
        ? { tool_count: p.tool_count }
        : {}),
      ...(nextTurn.origin === "dreaming" && (p.model_request_state === "none" || p.model_request_state === "requested")
        ? { model_request_state: p.model_request_state }
        : {}),
    };
  } else if (event.type === "permission_request") {
    nextTurn = { ...nextTurn, status: "waiting_permission" };
  } else if (event.type === "permission_resolved" && nextTurn.status === "waiting_permission") {
    nextTurn = { ...nextTurn, status: "running" };
  }

  const skippedItemTypes = new Set([
    "turn_started",
    "turn_start",
    "model_selected",
    "turn_end",
    "tool_result_committed",
    "turn_input_committed",
    "run_heartbeat",
    "inbox_wake_admitted",
  ]);

  if (!skippedItemTypes.has(event.type)) {
    let itemKind = event.type;
    let itemId = event.event_id;
    const callId =
      typeof p.call_id === "string"
        ? p.call_id
        : typeof p.tool_call_id === "string"
          ? p.tool_call_id
          : undefined;
    if (
      ["tool_start", "tool_end", "draft_withheld", "message_sent", "dispatch_confirmed", "inbox_read_committed"].includes(
        event.type,
      ) &&
      callId
    ) {
      itemKind = "tool";
      itemId = `tool:${callId}`;
    } else if (["permission_request", "permission_resolved"].includes(event.type) && typeof p.request_id === "string") {
      itemKind = "permission";
      itemId = `permission:${p.request_id}`;
    } else if (["message", "message_delta", "text_delta"].includes(event.type) && typeof p.message_id === "string") {
      itemId = `message:${p.message_id}`;
    }

    const items = [...nextTurn.items];
    const itemIdx = items.findIndex(i => i.item_id === itemId);
    const oldItem = itemIdx >= 0 ? items[itemIdx] : undefined;
    const payload: Record<string, unknown> = oldItem ? { ...oldItem.payload } : {};

    if (itemKind === "tool") {
      if (event.type === "tool_start" || event.type === "tool_end") {
        const pres = (p.presentation && typeof p.presentation === "object"
          ? p.presentation
          : undefined) as Record<string, unknown> | undefined;
        Object.assign(payload, p, {
          input: p.arguments ?? payload.input ?? {},
          reason: p.reason_code,
          id: callId,
          status: event.type === "tool_start" ? "running" : p.error || p.is_error ? "failed" : "completed",
          output: pres?.summary ?? payload.output,
          name: p.name ?? p.tool_name ?? payload.name ?? "tool",
        });
        if (pres) {
          for (const k of ["label", "summary", "detail", "emoji"]) {
            if (pres[k] !== undefined) payload[k] = pres[k];
          }
        }
      } else {
        const facts = Array.isArray(payload.work_facts) ? [...payload.work_facts] : [];
        facts.push({ type: event.type, ...p });
        payload.work_facts = facts;
      }
    } else if (event.type === "permission_request" || event.type === "permission_resolved") {
      Object.assign(payload, (p.permission_request as Record<string, unknown> | undefined) ?? p, {
        status: event.type === "permission_resolved" ? "resolved" : "pending",
      });
    } else if (event.type === "message_delta" || event.type === "text_delta") {
      payload.text = String(payload.text ?? "") + String(p.text ?? p.delta ?? "");
    } else {
      Object.assign(payload, p);
    }

    const updatedItem: WorkItem = {
      item_id: itemId,
      seq: oldItem?.seq ?? event.seq,
      kind: itemKind,
      payload,
      revision: event.seq,
      observed_at: event.observed_at ?? oldItem?.observed_at ?? null,
      ...(oldItem?.execution_links ? { execution_links: oldItem.execution_links } : {}),
    };
    if (itemIdx >= 0) items[itemIdx] = updatedItem;
    else items.push(updatedItem);
    items.sort((a, b) => a.seq - b.seq);
    nextTurn = { ...nextTurn, items, items_deferred: false };
  }

  const out = [...turns];
  if (idx >= 0) out[idx] = nextTurn;
  else out.unshift(nextTurn);
  out.sort((a, b) => b.seq - a.seq);
  return out;
}

/** Dual-transport read-only hook: prefers Desktop local-direct WS for local agents, transparently falls back to IM. */
export function useSidebarAgentWork(params: {
  agentId: string;
  initialSessionId?: string;
}): UseSidebarAgentWorkResult {
  const { agentId, initialSessionId } = params;
  const [transport, setTransport] = useState<SidebarWorkTransport>(isDesktopClient() ? "connecting" : "im");
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<WorkView | null>(null);
  const [sessionStack, setSessionStack] = useState<string[]>(() => (initialSessionId ? [initialSessionId] : []));
  const [turnsBySession, setTurnsBySession] = useState<Record<string, WorkTurn[]>>({});
  const turnsBySessionRef = useRef(turnsBySession);
  turnsBySessionRef.current = turnsBySession;
  const [cursorBySession, setCursorBySession] = useState<Record<string, string | null>>({});
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [liveStreamsBySession, setLiveStreamsBySession] = useState<Record<string, SidebarLiveStreamState>>({});
  const [error, setError] = useState<SidebarWorkError | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [recoveryNonce, setRecoveryNonce] = useState(0);

  const localHandleRef = useRef<DesktopLocalWorkStreamHandle | null>(null);
  const itemCacheRef = useRef<Map<string, WorkItem>>(new Map());
  const hydratedSessionsRef = useRef<Set<string>>(new Set());
  const hydratingTurnsRef = useRef<Map<string, { revision: number }>>(new Map());
  const hydratedTurnRevisionRef = useRef<Map<string, { revision: number; status: string; toolCount?: number }>>(new Map());
  const latestTurnSnapshotRef = useRef<Map<string, { turn: WorkTurn; revision: number }>>(new Map());
  const latestImRevisionRef = useRef<number>(-1);
  const latestAppliedImReqSeqRef = useRef<number>(0);
  const imReqSeqCounterRef = useRef<number>(0);
  const cachedCatalogSessionsRef = useRef<Map<string, WorkSession>>(new Map());
  const probedCatalogTargetsRef = useRef<Set<string>>(new Set());
  const forceRefreshRef = useRef(false);
  const prevConnectionStateRef = useRef<string | undefined>(undefined);
  const prevInitialSessionRef = useRef<string | undefined>(initialSessionId);
  const revokedRef = useRef(false);
  const activeSessionRef = useRef<string | null>(initialSessionId ?? null);

  // Sync external focus updates (e.g. clicking a child in popover or re-clicking main "Work records").
  useEffect(() => {
    const prev = prevInitialSessionRef.current;
    prevInitialSessionRef.current = initialSessionId;
    if (initialSessionId) {
      setSessionStack(cur => (cur.at(-1) === initialSessionId ? cur : [initialSessionId]));
    } else if (prev !== undefined) {
      setSessionStack([]);
    }
  }, [initialSessionId]);

  // Reset state when switching to a different agentId.
  useEffect(() => {
    itemCacheRef.current.clear();
    hydratedSessionsRef.current.clear();
    hydratingTurnsRef.current.clear();
    hydratedTurnRevisionRef.current.clear();
    latestTurnSnapshotRef.current.clear();
    cachedCatalogSessionsRef.current.clear();
    probedCatalogTargetsRef.current.clear();
    latestImRevisionRef.current = -1;
    latestAppliedImReqSeqRef.current = 0;
    prevConnectionStateRef.current = undefined;
    revokedRef.current = false;
    setView(null);
    setTurnsBySession({});
    setCursorBySession({});
    setLiveStreamsBySession({});
    setError(null);
    setLoading(true);
    setSessionStack(initialSessionId ? [initialSessionId] : []);
    setTransport(isDesktopClient() ? "connecting" : "im");
  }, [agentId]);

  const focusedSessionId = sessionStack.at(-1) ?? null;
  const activeSessionId = focusedSessionId ?? view?.main_session_id ?? null;
  activeSessionRef.current = activeSessionId;

  const hydrateDeferredTurnsIm = useCallback(
    async (turns: WorkTurn[], signal: AbortSignal, force = false, snapshotRevision = 0) => {
      const effectiveRevision = Math.max(0, snapshotRevision, latestImRevisionRef.current);
      for (const t of turns) {
        const key = `${t.session_id}:${t.turn_id}`;
        const prevSnap = latestTurnSnapshotRef.current.get(key);
        if (!prevSnap || effectiveRevision >= prevSnap.revision) {
          latestTurnSnapshotRef.current.set(key, { turn: t, revision: effectiveRevision });
        }
      }
      const deferred = turns.filter(t => {
        const key = `${t.session_id}:${t.turn_id}`;
        const inFlight = hydratingTurnsRef.current.get(key);
        if (!force && inFlight !== undefined) {
          return effectiveRevision > inFlight.revision;
        }
        if (force) return true;
        const hydrated = hydratedTurnRevisionRef.current.get(key);
        if (!hydrated) {
          return Boolean((t.items_deferred && t.items.length === 0) || t.next_items_cursor);
        }
        const wasActive = hydrated.status === "running" || hydrated.status === "waiting_permission";
        const isActive = t.status === "running" || t.status === "waiting_permission";
        if ((wasActive || isActive) && effectiveRevision > hydrated.revision) return true;
        if (t.status !== hydrated.status) return true;
        if (t.tool_count !== undefined && t.tool_count !== hydrated.toolCount) return true;
        return Boolean(t.next_items_cursor);
      });
      if (deferred.length === 0) return;
      for (const turn of deferred) {
        hydratingTurnsRef.current.set(`${turn.session_id}:${turn.turn_id}`, { revision: effectiveRevision });
      }
      const concurrency = PRIORITY_HYDRATE_TURNS;
      for (let i = 0; i < deferred.length; i += concurrency) {
        if (signal.aborted) return;
        const batch = deferred.slice(i, i + concurrency);
        await Promise.all(
          batch.map(async turn => {
            const key = `${turn.session_id}:${turn.turn_id}`;
            const runRevision = effectiveRevision;
            try {
              const mergedById = new Map<string, WorkItem>();
              const orderedIds: string[] = [];
              if (!force && turn.items.length > 0 && turn.next_items_cursor) {
                for (const existingItem of turn.items) {
                  if (!mergedById.has(existingItem.item_id)) orderedIds.push(existingItem.item_id);
                  mergedById.set(existingItem.item_id, existingItem);
                }
              }
              let nextCursor: string | null =
                !force && turn.items.length > 0 && turn.next_items_cursor ? turn.next_items_cursor : null;
              const seenCursors = new Set<string>();
              for (let pageIdx = 0; pageIdx < MAX_ITEM_PAGES_PER_TURN; pageIdx += 1) {
                if (signal.aborted) return;
                if (nextCursor) {
                  if (seenCursors.has(nextCursor)) break;
                  seenCursors.add(nextCursor);
                }
                const page = await workRequest(
                  workReads.items(
                    { agent_id: agentId, session_id: turn.session_id, turn_id: turn.turn_id },
                    {
                      view: "preview",
                      catalog: "separate",
                      limit: 100,
                      ...(nextCursor ? { after_seq: nextCursor } : {}),
                    },
                  ),
                  signal,
                );
                if (signal.aborted) return;
                for (const item of page.items) {
                  if (!mergedById.has(item.item_id)) {
                    orderedIds.push(item.item_id);
                  }
                  mergedById.set(item.item_id, item);
                }
                nextCursor = page.next_cursor;
                if (!nextCursor) break;
              }
              if (signal.aborted) return;
              const alreadyHydrated = hydratedTurnRevisionRef.current.get(key);
              if (!force && alreadyHydrated && alreadyHydrated.revision > runRevision) {
                return;
              }
              const mergedItems = orderedIds.map(id => mergedById.get(id)!);
              const latestSnap = latestTurnSnapshotRef.current.get(key)?.turn;
              const knownInState = Object.values(turnsBySessionRef.current).some(list =>
                list.some(c => c.session_id === turn.session_id && c.turn_id === turn.turn_id),
              );
              if (knownInState || latestSnap) {
                hydratedTurnRevisionRef.current.set(key, {
                  revision: runRevision,
                  status: latestSnap?.status ?? turn.status,
                  toolCount: latestSnap?.tool_count ?? turn.tool_count,
                });
              }
              setTurnsBySession(prev => {
                let changed = false;
                const nextBySession: Record<string, WorkTurn[]> = {};
                for (const [bucketSessionId, list] of Object.entries(prev)) {
                  let bucketChanged = false;
                  const nextList = list.map(candidate => {
                    if (candidate.session_id === turn.session_id && candidate.turn_id === turn.turn_id) {
                      bucketChanged = true;
                      return {
                        ...candidate,
                        items: mergedItems,
                        items_deferred: false,
                        next_items_cursor: nextCursor,
                      };
                    }
                    return candidate;
                  });
                  nextBySession[bucketSessionId] = bucketChanged ? nextList : list;
                  if (bucketChanged) changed = true;
                }
                if (changed) {
                  turnsBySessionRef.current = nextBySession;
                  return nextBySession;
                }
                return prev;
              });
            } catch {
              // Transient item hydration failure will retry on next update or viewport observation.
            } finally {
              if (hydratingTurnsRef.current.get(key)?.revision === runRevision) {
                hydratingTurnsRef.current.delete(key);
              }
              const latestTarget = latestTurnSnapshotRef.current.get(key);
              const nowHydrated = hydratedTurnRevisionRef.current.get(key);
              if (
                !signal.aborted &&
                latestTarget &&
                latestTarget.revision > runRevision &&
                (!nowHydrated || nowHydrated.revision < latestTarget.revision) &&
                !hydratingTurnsRef.current.has(key)
              ) {
                void hydrateDeferredTurnsIm([latestTarget.turn], signal, false, latestTarget.revision);
              }
            }
          }),
        );
      }
    },
    [agentId],
  );

  const hydrateTurn = useCallback(
    (turn: WorkTurn) => {
      if (transport !== "im") return;
      if (!((turn.items_deferred && turn.items.length === 0) || Boolean(turn.next_items_cursor))) return;
      void hydrateDeferredTurnsIm([turn], new AbortController().signal, false, Math.max(0, latestImRevisionRef.current));
    },
    [transport, hydrateDeferredTurnsIm],
  );

  // Primary connection effect: Desktop local-direct first, falling back to IM.
  useEffect(() => {
    if (!isDesktopClient()) {
      setTransport("im");
      return;
    }
    let cancelled = false;
    let combinedMain: string | null = null;
    let handle: DesktopLocalWorkStreamHandle | null = null;
    setTransport("connecting");

    const fallbackToIm = () => {
      localHandleRef.current = null;
      hydratedSessionsRef.current.clear();
      hydratingTurnsRef.current.clear();
      hydratedTurnRevisionRef.current.clear();
      latestTurnSnapshotRef.current.clear();
      latestImRevisionRef.current = -1;
      latestAppliedImReqSeqRef.current = 0;
      setCursorBySession({});
      setLiveStreamsBySession({});
      setTransport("im");
    };

    const clearSessionLiveStream = (sessionId: string) => {
      setLiveStreamsBySession(prev => {
        if (!(sessionId in prev)) return prev;
        const next = { ...prev };
        delete next[sessionId];
        return next;
      });
    };

    void (async () => {
      try {
        const prepared = await prepareDesktopLocalWork(agentId);
        if (cancelled) return;
        if (prepared.mode !== "local") {
          fallbackToIm();
          return;
        }
        handle = openDesktopLocalWorkStream({
          ticket: prepared.ticket,
          agentId,
          onReady: snapshot => {
            if (cancelled) return;
            setTransport("local_direct");
            setLoading(false);
            setError(null);
            setView(snapshot);
            for (const s of snapshot.other_executions) {
              cachedCatalogSessionsRef.current.set(s.session_id, s);
            }
            const mainId = snapshot.main_session_id;
            combinedMain = snapshot.timeline === "combined" ? mainId : null;
            if (mainId) {
              hydratedSessionsRef.current.add(mainId);
              setTurnsBySession(prev => ({
                ...prev,
                [mainId]: mergeTurnsNewestFirst(prev[mainId] ?? [], snapshot.turns),
              }));
              setCursorBySession(prev => ({ ...prev, [mainId]: snapshot.next_cursor }));
            }
          },
          onEvent: (event: LocalWorkStreamEvent) => {
            if (cancelled) return;
            if (event.kind === "revoked") {
              revokedRef.current = true;
              setLiveStreamsBySession({});
              setError({
                kind: event.reason === "deleted" ? "deleted" : "access_lost",
                message: event.reason === "deleted" ? "该助手的执行记录已被删除" : "已失去该助手工作记录的访问权限",
              });
              handle?.close();
              return;
            }
            if (event.kind === "progress") {
              setView(prev => (prev ? { ...prev, progress: event.progress ?? undefined } : prev));
              return;
            }
            if (event.kind === "health") {
              setView(prev => (prev ? { ...prev, health: event.health } : prev));
              return;
            }
            if (event.kind === "stream") {
              setLiveStreamsBySession(prev => {
                const sid = event.session_id;
                const cur = prev[sid];
                if (event.phase === "start") {
                  return {
                    ...prev,
                    [sid]: { sessionId: sid, turn: event.turn, text: "", reasoning: "", active: true },
                  };
                }
                if (event.phase === "end") {
                  if (!cur) return prev;
                  return { ...prev, [sid]: { ...cur, active: false } };
                }
                const base: SidebarLiveStreamState = cur ?? {
                  sessionId: sid,
                  turn: event.turn,
                  text: "",
                  reasoning: "",
                  active: true,
                };
                if (event.phase === "text_delta" && event.text) {
                  return { ...prev, [sid]: { ...base, active: true, text: base.text + event.text } };
                }
                if (event.phase === "reasoning_delta" && event.text) {
                  return { ...prev, [sid]: { ...base, active: true, reasoning: base.reasoning + event.text } };
                }
                return cur ? prev : { ...prev, [sid]: base };
              });
              return;
            }
            if (event.kind === "journal") {
              for (const je of event.events) {
                // Only the node snapshot knows which predecessors are still readable.
                if (je.type === "session_linked" && je.payload.maintenance_kind === "dreaming") continue;
                if ((je.type === "session_registered" && je.payload.scope === "global_main" && !je.payload.retired &&
                     je.payload.supersedes_session_id && je.session_id !== combinedMain) ||
                    ((je.type === "turn_started" || je.type === "turn_start") && je.payload.origin === "dreaming")) {
                  setRefreshNonce(n => n + 1);
                  return;
                }
                if (je.type === "session_registered") {
                  const sp = je.payload as Record<string, unknown>;
                  if (sp.scope === "global_main" && !sp.retired) {
                    setView(prev => (prev ? { ...prev, main_session_id: je.session_id, revision: je.seq } : prev));
                  }
                } else if (je.type === "worker_state" || je.type === "session_linked") {
                  const sp = je.payload as Record<string, unknown>;
                  const targetSessionId =
                    je.type === "session_linked" && typeof sp.child_session_id === "string"
                      ? sp.child_session_id
                      : je.session_id;
                  setView(prev => {
                    if (!prev) return prev;
                    const exists = prev.other_executions.some(s => s.session_id === targetSessionId);
                    const nextSession: WorkSession = {
                      session_id: targetSessionId,
                      scope: je.type === "worker_state" ? "worker" : "subagent",
                      title: typeof sp.title === "string" ? sp.title : null,
                      status: typeof sp.status === "string" ? sp.status : null,
                      parent_session_id: typeof sp.parent_session_id === "string" ? sp.parent_session_id : null,
                      parent_tool_call_id:
                        typeof sp.call_id === "string"
                          ? sp.call_id
                          : typeof sp.parent_tool_call_id === "string"
                            ? sp.parent_tool_call_id
                            : null,
                      ...(typeof sp.runtime === "string" ? { runtime: sp.runtime as WorkSession["runtime"] } : {}),
                      ...(typeof sp.runtime_display_name === "string"
                        ? { runtime_display_name: sp.runtime_display_name }
                        : {}),
                      has_work_records: true,
                    };
                    cachedCatalogSessionsRef.current.set(targetSessionId, nextSession);
                    return {
                      ...prev,
                      revision: je.seq,
                      other_executions: exists
                        ? prev.other_executions.map(s => (s.session_id === targetSessionId ? { ...s, ...nextSession } : s))
                        : [nextSession, ...prev.other_executions],
                    };
                  });
                }
                if (je.turn_id) {
                  const main = combinedMain;
                  setTurnsBySession(prev => {
                    const confirmed = main && prev[main]?.some(t =>
                      t.origin === "dreaming" && t.session_id === je.session_id && t.turn_id === je.turn_id);
                    const key = main && confirmed ? main : je.session_id;
                    return { ...prev, [key]: applyJournalEventToTurns(prev[key] ?? [], je) };
                  });
                  if (je.type === "turn_started" || je.type === "turn_start") {
                    setView(prev =>
                      prev && prev.main_session_id === je.session_id
                        ? { ...prev, main_execution: "running", revision: je.seq }
                        : prev,
                    );
                  } else if (["turn_end", "run_completed", "run_failed", "run_cancelled"].includes(je.type)) {
                    clearSessionLiveStream(je.session_id);
                    setView(prev =>
                      prev && prev.main_session_id === je.session_id
                        ? { ...prev, main_execution: "idle", revision: je.seq }
                        : prev,
                    );
                  } else if (je.type === "message") {
                    clearSessionLiveStream(je.session_id);
                  }
                }
              }
            }
          },
          onError: (code, message) => {
            if (cancelled || revokedRef.current) return;
            if (code === "not_found" || code === "foreign_owner" || code === "unsupported" || code === "socket_error") {
              handle?.close();
              fallbackToIm();
              return;
            }
            setError({ kind: "network", message });
          },
          onClose: () => {
            if (cancelled || revokedRef.current) return;
            fallbackToIm();
          },
        });
        localHandleRef.current = handle;
      } catch {
        if (!cancelled) fallbackToIm();
      }
    })();

    return () => {
      cancelled = true;
      handle?.close();
      if (localHandleRef.current === handle) localHandleRef.current = null;
    };
  }, [agentId, refreshNonce]);

  // Load focused sub-execution turns when drilling down in local_direct mode.
  useEffect(() => {
    if (transport !== "local_direct" || !focusedSessionId) return;
    if (hydratedSessionsRef.current.has(focusedSessionId)) return;
    const handle = localHandleRef.current;
    if (!handle || typeof handle.requestTurns !== "function") return;
    let cancelled = false;
    void handle
      .requestTurns({ sessionId: focusedSessionId, limit: 25 })
      .then(page => {
        if (cancelled) return;
        hydratedSessionsRef.current.add(focusedSessionId);
        setTurnsBySession(prev => ({
          ...prev,
          [focusedSessionId]: mergeTurnsNewestFirst(prev[focusedSessionId] ?? [], page.turns),
        }));
        setCursorBySession(prev => ({ ...prev, [focusedSessionId]: page.next_cursor }));
      })
      .catch(() => {
        // Keep current state; user can retry or return to main.
      });
    return () => {
      cancelled = true;
    };
  }, [transport, focusedSessionId]);

  // IM transport loader + live WS subscription (`agent.work.updated` / `agent.status_changed`).
  useEffect(() => {
    if (transport !== "im" || revokedRef.current) return;
    let disposed = false;
    let debounceTimer: number | null = null;
    const controller = new AbortController();

    const fetchImSnapshot = async (showSpinner: boolean) => {
      if (disposed || revokedRef.current) return;
      const reqSeq = ++imReqSeqCounterRef.current;
      if (showSpinner) setLoading(true);
      try {
        const nextView = await workRequest(
          workReads.view(agentId, { view: "summary", catalog: "separate", timeline: "combined" }),
          controller.signal,
        );
        if (disposed) return;
        const prevConn = prevConnectionStateRef.current;
        const nextConn = nextView.node_connection_state;
        const recoveredOnline = Boolean(prevConn && prevConn !== "online" && nextConn === "online");
        const manualRefresh = forceRefreshRef.current;
        if (
          !manualRefresh &&
          !recoveredOnline &&
          (nextView.revision < latestImRevisionRef.current ||
            (nextView.revision === latestImRevisionRef.current && reqSeq < latestAppliedImReqSeqRef.current))
        ) {
          return;
        }
        forceRefreshRef.current = false;
        latestImRevisionRef.current = nextView.revision;
        latestAppliedImReqSeqRef.current = reqSeq;
        const forceRehydrate = recoveredOnline || manualRefresh;
        if (nextConn) prevConnectionStateRef.current = nextConn;
        if (forceRehydrate) {
          itemCacheRef.current.clear();
          hydratingTurnsRef.current.clear();
          hydratedTurnRevisionRef.current.clear();
          latestTurnSnapshotRef.current.clear();
          probedCatalogTargetsRef.current.clear();
          setRecoveryNonce(n => n + 1);
        }

        for (const s of nextView.other_executions) {
          cachedCatalogSessionsRef.current.set(s.session_id, s);
        }

        const targetSession = activeSessionRef.current ?? nextView.main_session_id;
        if (
          targetSession &&
          targetSession !== nextView.main_session_id &&
          !cachedCatalogSessionsRef.current.has(targetSession) &&
          !probedCatalogTargetsRef.current.has(targetSession)
        ) {
          probedCatalogTargetsRef.current.add(targetSession);
          try {
            const catalogView = await workRequest(
              workReads.view(agentId, { view: "summary" }),
              controller.signal,
            );
            for (const s of catalogView.other_executions) {
              cachedCatalogSessionsRef.current.set(s.session_id, s);
            }
          } catch {
            // Best-effort catalog backfill; child turns can still render without catalog metadata.
          }
          if (disposed) return;
          if (!manualRefresh && !recoveredOnline && nextView.revision < latestImRevisionRef.current) {
            return;
          }
        }

        const effectiveOtherExecutions = (() => {
          if (cachedCatalogSessionsRef.current.size === 0) return nextView.other_executions;
          const merged = new Map<string, WorkSession>();
          for (const s of cachedCatalogSessionsRef.current.values()) merged.set(s.session_id, s);
          for (const s of nextView.other_executions) merged.set(s.session_id, s);
          return [...merged.values()];
        })();
        const effectiveView: WorkView =
          effectiveOtherExecutions === nextView.other_executions
            ? nextView
            : { ...nextView, other_executions: effectiveOtherExecutions };

        setView(effectiveView);
        setError(null);
        setLoading(false);

        if (effectiveView.main_session_id) {
          const allInitial =
            effectiveView.timeline === "combined"
              ? effectiveView.turns
              : (() => {
                  const mainTurns = effectiveView.turns.filter(t => t.session_id === effectiveView.main_session_id);
                  return mainTurns.length > 0 ? mainTurns : effectiveView.turns;
                })();
          setTurnsBySession(prev => ({
            ...prev,
            [effectiveView.main_session_id!]: manualRefresh
              ? [...allInitial].sort((a, b) => b.seq - a.seq)
              : mergeTurnsNewestFirst(prev[effectiveView.main_session_id!] ?? [], allInitial),
          }));
          setCursorBySession(prev => ({
            ...prev,
            [effectiveView.main_session_id!]:
              !forceRehydrate && effectiveView.main_session_id! in prev
                ? prev[effectiveView.main_session_id!]
                : effectiveView.next_cursor,
          }));
          // Fast first paint for 100-day continuous history: hydrate only the newest visible viewport turns upfront;
          // older turns hydrate lazily via IntersectionObserver or on click.
          void hydrateDeferredTurnsIm(
            allInitial.slice(0, PRIORITY_HYDRATE_TURNS),
            controller.signal,
            forceRehydrate,
            effectiveView.revision,
          );
        }

        if (targetSession && targetSession !== effectiveView.main_session_id) {
          const childPage = await workRequest(
            workReads.turns(agentId, targetSession, { view: "summary", catalog: "separate", limit: 20 }),
            controller.signal,
          );
          if (disposed) return;
          setTurnsBySession(prev => ({
            ...prev,
            [targetSession]: manualRefresh
              ? [...childPage.turns].sort((a, b) => b.seq - a.seq)
              : mergeTurnsNewestFirst(prev[targetSession] ?? [], childPage.turns),
          }));
          setCursorBySession(prev => ({
            ...prev,
            [targetSession]: !forceRehydrate && targetSession in prev ? prev[targetSession] : childPage.next_cursor,
          }));
          void hydrateDeferredTurnsIm(
            childPage.turns.slice(0, PRIORITY_HYDRATE_TURNS),
            controller.signal,
            forceRehydrate,
            effectiveView.revision,
          );
        }
      } catch (err) {
        if (disposed || controller.signal.aborted) return;
        setLoading(false);
        if (err instanceof AgentExecutionDeletedError) {
          revokedRef.current = true;
          setError({ kind: "deleted", message: err.message });
        } else if (workAccessLost(err)) {
          revokedRef.current = true;
          setError({ kind: "access_lost", message: "无权查看该助手的工作记录" });
        } else {
          setError({
            kind: "network",
            message: err instanceof Error ? err.message : "工作记录加载失败",
          });
        }
      }
    };

    void fetchImSnapshot(!view);

    const scheduleRefresh = () => {
      if (disposed || revokedRef.current) return;
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      debounceTimer = window.setTimeout(() => {
        debounceTimer = null;
        void fetchImSnapshot(false);
      }, 280);
    };

    const unsubscribe = subscribeUserStream({
      onEvent: event => {
        if (
          (event.eventType === "agent.work.updated" || event.eventType === "agent.status_changed") &&
          event.payload.agent_id === agentId
        ) {
          if (event.eventType === "agent.status_changed") {
            const healthPatch = parseHealthPatch(event.payload as Record<string, unknown>);
            if (healthPatch.present) {
              setView(prev => (prev ? { ...prev, health: healthPatch.value ?? null } : prev));
            }
          }
          scheduleRefresh();
        }
      },
      onRecovery: scheduleRefresh,
    });

    const poll = window.setInterval(() => {
      if (!document.hidden && !revokedRef.current) {
        void fetchImSnapshot(false);
      }
    }, 15_000);

    return () => {
      disposed = true;
      controller.abort();
      if (debounceTimer !== null) window.clearTimeout(debounceTimer);
      unsubscribe();
      window.clearInterval(poll);
    };
  }, [transport, agentId, focusedSessionId, refreshNonce, hydrateDeferredTurnsIm]);

  const rawTurnsNewestFirst = useMemo(() => {
    if (!activeSessionId) return view?.turns ?? [];
    return turnsBySession[activeSessionId] ?? (activeSessionId === view?.main_session_id ? view.turns : []);
  }, [activeSessionId, turnsBySession, view]);

  const turns = useMemo(() => [...rawTurnsNewestFirst].reverse(), [rawTurnsNewestFirst]);

  const cursor = activeSessionId ? cursorBySession[activeSessionId] ?? null : null;
  const hasEarlier = Boolean(cursor);

  const loadEarlier = useCallback(async () => {
    if (!activeSessionId || !cursor || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      if (transport === "local_direct" && localHandleRef.current) {
        const page = await localHandleRef.current.requestTurns({
          sessionId: activeSessionId,
          ...(view?.timeline === "combined" && activeSessionId === view.main_session_id
            ? { beforeSeq: Number(cursor) } : { beforeTurn: cursor }),
          limit: 20,
        });
        setTurnsBySession(prev => ({
          ...prev,
          [activeSessionId]: mergeTurnsNewestFirst(prev[activeSessionId] ?? [], page.turns),
        }));
        setCursorBySession(prev => ({ ...prev, [activeSessionId]: page.next_cursor }));
      } else {
        const isCombinedMain = view?.timeline === "combined" && activeSessionId === view.main_session_id;
        const page = isCombinedMain
          ? await workRequest(
              workReads.view(agentId, { before_seq: cursor, view: "summary", catalog: "separate", timeline: "combined" }),
            )
          : await workRequest(
              workReads.turns(agentId, activeSessionId, { before_turn: cursor, view: "summary", catalog: "separate", limit: 20 }),
            );
        const pageTurns = page.turns;
        setTurnsBySession(prev => ({
          ...prev,
          [activeSessionId]: mergeTurnsNewestFirst(prev[activeSessionId] ?? [], pageTurns),
        }));
        setCursorBySession(prev => ({ ...prev, [activeSessionId]: page.next_cursor }));
        void hydrateDeferredTurnsIm(
          pageTurns.slice(0, PRIORITY_HYDRATE_TURNS),
          new AbortController().signal,
          false,
          Math.max(0, latestImRevisionRef.current),
        );
      }
    } finally {
      setLoadingEarlier(false);
    }
  }, [
    activeSessionId,
    agentId,
    cursor,
    hydrateDeferredTurnsIm,
    loadingEarlier,
    transport,
    view?.main_session_id,
    view?.timeline,
  ]);

  const loadItemDetail = useCallback(
    async (target: WorkItemTarget, itemId: string, revision?: number): Promise<WorkItem | null> => {
      const cacheKey = `${target.session_id}:${target.turn_id}:${itemId}:${revision ?? ""}`;
      const cached = itemCacheRef.current.get(cacheKey);
      if (cached) return cached;
      try {
        const full =
          transport === "local_direct" && localHandleRef.current
            ? await localHandleRef.current.requestItem({
                sessionId: target.session_id,
                turnId: target.turn_id,
                itemId,
              })
            : await workRequest(workReads.item(target, itemId));
        if (full) itemCacheRef.current.set(cacheKey, full);
        return full;
      } catch {
        return null;
      }
    },
    [transport],
  );

  const openSubExecution = useCallback((sessionId: string) => {
    setSessionStack(prev => (prev.at(-1) === sessionId ? prev : [...prev, sessionId]));
  }, []);

  const backToParentExecution = useCallback(() => {
    setSessionStack(prev => prev.slice(0, -1));
  }, []);

  const backToMainExecution = useCallback(() => {
    setSessionStack([]);
  }, []);

  const refresh = useCallback(() => {
    revokedRef.current = false;
    forceRefreshRef.current = true;
    latestImRevisionRef.current = -1;
    latestAppliedImReqSeqRef.current = 0;
    setError(null);
    setRefreshNonce(n => n + 1);
  }, []);

  const activeSession = useMemo(() => {
    if (!activeSessionId || !view) return null;
    if (activeSessionId === view.main_session_id) return null;
    return view.other_executions.find(s => s.session_id === activeSessionId) ?? null;
  }, [activeSessionId, view]);

  const activeLiveStream = activeSessionId ? (liveStreamsBySession[activeSessionId] ?? null) : null;

  const isWorking = Boolean(
    view?.main_execution === "running" ||
      view?.main_execution === "waiting_permission" ||
      activeLiveStream?.active ||
      turns.some(t => t.status === "running" || t.status === "waiting_permission"),
  );

  return {
    transport,
    loading,
    view,
    activeSessionId,
    activeSession,
    isSubExecution: Boolean(focusedSessionId && focusedSessionId !== view?.main_session_id),
    turns,
    hasEarlier,
    loadingEarlier,
    liveStream: activeLiveStream,
    error,
    isWorking,
    recoveryNonce,
    refresh,
    loadEarlier,
    hydrateTurn,
    openSubExecution,
    backToParentExecution,
    backToMainExecution,
    loadItemDetail,
  };
}
