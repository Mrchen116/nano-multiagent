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

function mergeTurnsNewestFirst(existing: WorkTurn[], incoming: WorkTurn[]): WorkTurn[] {
  const byKey = new Map<string, WorkTurn>();
  for (const t of existing) byKey.set(`${t.session_id}:${t.turn_id}`, t);
  for (const t of incoming) {
    const key = `${t.session_id}:${t.turn_id}`;
    const prev = byKey.get(key);
    if (prev && t.items_deferred && prev.items.length > 0 && t.items.length === 0) {
      byKey.set(key, { ...t, items: prev.items, items_deferred: false });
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
  const [cursorBySession, setCursorBySession] = useState<Record<string, string | null>>({});
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [liveStream, setLiveStream] = useState<SidebarLiveStreamState | null>(null);
  const [error, setError] = useState<SidebarWorkError | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [recoveryNonce, setRecoveryNonce] = useState(0);

  const localHandleRef = useRef<DesktopLocalWorkStreamHandle | null>(null);
  const itemCacheRef = useRef<Map<string, WorkItem>>(new Map());
  const hydratedSessionsRef = useRef<Set<string>>(new Set());
  const hydratingTurnsRef = useRef<Set<string>>(new Set());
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
    prevConnectionStateRef.current = undefined;
    revokedRef.current = false;
    setView(null);
    setTurnsBySession({});
    setCursorBySession({});
    setLiveStream(null);
    setError(null);
    setLoading(true);
    setSessionStack(initialSessionId ? [initialSessionId] : []);
    setTransport(isDesktopClient() ? "connecting" : "im");
  }, [agentId]);

  const focusedSessionId = sessionStack.at(-1) ?? null;
  const activeSessionId = focusedSessionId ?? view?.main_session_id ?? null;
  activeSessionRef.current = activeSessionId;

  const hydrateDeferredTurnsIm = useCallback(
    async (turns: WorkTurn[], signal: AbortSignal, force = false) => {
      const deferred = turns.filter(t => {
        const key = `${t.session_id}:${t.turn_id}`;
        if (!force && hydratingTurnsRef.current.has(key)) return false;
        return force || (t.items_deferred && t.items.length === 0);
      });
      if (deferred.length === 0) return;
      for (const turn of deferred) {
        hydratingTurnsRef.current.add(`${turn.session_id}:${turn.turn_id}`);
      }
      const concurrency = PRIORITY_HYDRATE_TURNS;
      for (let i = 0; i < deferred.length; i += concurrency) {
        if (signal.aborted) return;
        const batch = deferred.slice(i, i + concurrency);
        await Promise.all(
          batch.map(async turn => {
            const key = `${turn.session_id}:${turn.turn_id}`;
            try {
              const page = await workRequest(
                workReads.items(
                  { agent_id: agentId, session_id: turn.session_id, turn_id: turn.turn_id },
                  { view: "preview", catalog: "separate", limit: 100 },
                ),
                signal,
              );
              if (signal.aborted) return;
              let applied = false;
              setTurnsBySession(prev => {
                const list = prev[turn.session_id];
                if (!list) return prev;
                applied = true;
                const next = list.map(candidate =>
                  candidate.turn_id === turn.turn_id
                    ? { ...candidate, items: page.items, items_deferred: false, next_items_cursor: page.next_cursor }
                    : candidate,
                );
                return { ...prev, [turn.session_id]: next };
              });
              if (!applied) hydratingTurnsRef.current.delete(key);
            } catch {
              hydratingTurnsRef.current.delete(key);
            }
          }),
        );
      }
    },
    [agentId],
  );

  const hydrateTurn = useCallback(
    (turn: WorkTurn) => {
      if (transport !== "im" || !turn.items_deferred || turn.items.length > 0) return;
      void hydrateDeferredTurnsIm([turn], new AbortController().signal);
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
    let handle: DesktopLocalWorkStreamHandle | null = null;
    setTransport("connecting");

    void (async () => {
      try {
        const prepared = await prepareDesktopLocalWork(agentId);
        if (cancelled) return;
        if (prepared.mode !== "local") {
          setTransport("im");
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
            const mainId = snapshot.main_session_id;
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
              setLiveStream(null);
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
            if (event.kind === "stream") {
              setLiveStream(prev => {
                if (event.phase === "start") {
                  return { sessionId: event.session_id, turn: event.turn, text: "", reasoning: "", active: true };
                }
                if (event.phase === "end") {
                  return prev && prev.sessionId === event.session_id ? { ...prev, active: false } : null;
                }
                const base =
                  prev && prev.sessionId === event.session_id
                    ? prev
                    : { sessionId: event.session_id, turn: event.turn, text: "", reasoning: "", active: true };
                if (event.phase === "text_delta" && event.text) {
                  return { ...base, active: true, text: base.text + event.text };
                }
                if (event.phase === "reasoning_delta" && event.text) {
                  return { ...base, active: true, reasoning: base.reasoning + event.text };
                }
                return base;
              });
              return;
            }
            if (event.kind === "journal") {
              for (const je of event.events) {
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
                  setTurnsBySession(prev => ({
                    ...prev,
                    [je.session_id]: applyJournalEventToTurns(prev[je.session_id] ?? [], je),
                  }));
                  if (je.type === "turn_started" || je.type === "turn_start") {
                    setView(prev =>
                      prev && prev.main_session_id === je.session_id
                        ? { ...prev, main_execution: "running", revision: je.seq }
                        : prev,
                    );
                  } else if (["turn_end", "run_completed", "run_failed", "run_cancelled"].includes(je.type)) {
                    setLiveStream(prev => (prev && prev.sessionId === je.session_id ? null : prev));
                    setView(prev =>
                      prev && prev.main_session_id === je.session_id
                        ? { ...prev, main_execution: "idle", revision: je.seq }
                        : prev,
                    );
                  } else if (je.type === "message") {
                    setLiveStream(prev => (prev && prev.sessionId === je.session_id ? null : prev));
                  }
                }
              }
            }
          },
          onError: (code, message) => {
            if (cancelled || revokedRef.current) return;
            if (code === "not_found" || code === "foreign_owner" || code === "unsupported" || code === "socket_error") {
              handle?.close();
              localHandleRef.current = null;
              setTransport("im");
              return;
            }
            setError({ kind: "network", message });
          },
          onClose: () => {
            if (cancelled || revokedRef.current) return;
            localHandleRef.current = null;
            setLiveStream(null);
            setTransport("im");
          },
        });
        localHandleRef.current = handle;
      } catch {
        if (!cancelled) setTransport("im");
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
    if (!handle) return;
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
        forceRefreshRef.current = false;
        const forceRehydrate = recoveredOnline || manualRefresh;
        if (nextConn) prevConnectionStateRef.current = nextConn;
        if (forceRehydrate) {
          itemCacheRef.current.clear();
          hydratingTurnsRef.current.clear();
          setRecoveryNonce(n => n + 1);
        }

        setView(nextView);
        setError(null);
        setLoading(false);

        const targetSession = activeSessionRef.current ?? nextView.main_session_id;
        if (nextView.main_session_id) {
          const mainTurns = nextView.turns.filter(t => t.session_id === nextView.main_session_id);
          const allInitial = mainTurns.length > 0 ? mainTurns : nextView.turns;
          setTurnsBySession(prev => ({
            ...prev,
            [nextView.main_session_id!]: manualRefresh
              ? [...allInitial].sort((a, b) => b.seq - a.seq)
              : mergeTurnsNewestFirst(prev[nextView.main_session_id!] ?? [], allInitial),
          }));
          setCursorBySession(prev => ({
            ...prev,
            [nextView.main_session_id!]:
              !forceRehydrate && nextView.main_session_id! in prev
                ? prev[nextView.main_session_id!]
                : nextView.next_cursor,
          }));
          // Fast first paint for 100-day continuous history: hydrate only the newest visible viewport turns upfront;
          // older turns hydrate lazily via IntersectionObserver or on click.
          void hydrateDeferredTurnsIm(allInitial.slice(0, PRIORITY_HYDRATE_TURNS), controller.signal, forceRehydrate);
        }

        if (targetSession && targetSession !== nextView.main_session_id) {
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
          void hydrateDeferredTurnsIm(childPage.turns.slice(0, PRIORITY_HYDRATE_TURNS), controller.signal, forceRehydrate);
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
          beforeTurn: cursor,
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
        const pageTurns = isCombinedMain
          ? page.turns.filter(t => t.session_id === activeSessionId || t.origin === "dreaming")
          : page.turns;
        setTurnsBySession(prev => ({
          ...prev,
          [activeSessionId]: mergeTurnsNewestFirst(prev[activeSessionId] ?? [], pageTurns),
        }));
        setCursorBySession(prev => ({ ...prev, [activeSessionId]: page.next_cursor }));
        void hydrateDeferredTurnsIm(pageTurns.slice(0, PRIORITY_HYDRATE_TURNS), new AbortController().signal);
      }
    } finally {
      setLoadingEarlier(false);
    }
  }, [activeSessionId, agentId, cursor, hydrateDeferredTurnsIm, loadingEarlier, transport]);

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
    setError(null);
    setRefreshNonce(n => n + 1);
  }, []);

  const activeSession = useMemo(() => {
    if (!activeSessionId || !view) return null;
    if (activeSessionId === view.main_session_id) return null;
    return view.other_executions.find(s => s.session_id === activeSessionId) ?? null;
  }, [activeSessionId, view]);

  const isWorking = Boolean(
    view?.main_execution === "running" ||
      view?.main_execution === "waiting_permission" ||
      liveStream?.active ||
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
    liveStream: liveStream && (!activeSessionId || liveStream.sessionId === activeSessionId) ? liveStream : null,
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
