import type { WorkProgress, WorkRetrySummary, WorkStopTarget } from "@nano/product-contracts/im-work-http";
import { useProgressConfirmed } from "../../agent-wait";
import { WorkPhase, RetrySummary, TurnStop } from "./agent-work-wait";
import { History, ListChecks, Network, Route } from "lucide-react";
import { chatRequest } from '@nano/product-contracts/im-chat-http';
import { keepPreviousData, useInfiniteQuery, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import { remarkStripBareUrlTrailingPunctuation } from "../../navigation/in-app-im-link";
import { TaskGraphLink } from "../../tasks/task-graph-link";

import { WorkspaceAgentContext } from "../../../desktop/use-desktop-local-agents";
import { DesktopWorkspaceFileLink } from "../../../desktop/workspace-path-actions";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { subscribeUserStream } from "../../../realtime/user-stream";
import type { BackgroundReturn, Conversation, PermissionRequest, ToolCall } from "../../chat/chat-types";
import { useAuthStore } from "../../auth/auth-store";
import { formatDuration } from "../../chat/components/tool-calls-panel";
import { WorkTool, WorkBackground, WorkItemOmissionHint, WorkUsage, dreamingTurnTitle, isDreamingTurn, withVisibleReasoning } from "./agent-work-presenters";
import { formatWorkDuration, tr, WorkEventTime } from "./agent-work-text";
import { agentStatusLabel, resolveAgentStatus, type AgentDisplayStatus } from "../../chat/agent-presence";
import { i18n, useTranslation } from "../../../i18n";
import { useWorkStopAction, WorkOwnerStopControl, WorkPermissionNotice, WorkStopBanner } from "./agent-work-controls";
import { WorkNavigationContext, WorkThreadLink } from "../../chat/components/work-thread-link";
import { formatWorkerRuntimeName, isExternalCliWorker, refreshReadyWork, AgentExecutionDeletedError, workAccessLost, workReads, workRequest, type WorkRead, type WorkItemTarget, type WorkItemsPage, type WorkFocus, type WorkItem, type WorkSession, type WorkTurn, type WorkTurnPage, type WorkView } from "./agent-work-api";
import "./agent-work.css";
import { useWorkHistory, workHistoryTurnKey } from './agent-work-history';
import { BackgroundWorkLink, WorkLink } from './agent-work-links';
import { AgentTrajectory } from './agent-trajectory';
import { WorkDelegation } from './agent-work-delegation';

type ParentPosition = {selected: string | null; scroll: number; focusId?: string; originId?: string};
type SavedView = { selected: string | null; expanded: Record<string, boolean>; scroll: number; mainScroll?: number; focus?: string };
const str = (value: unknown) => typeof value === "string" ? value : "";
const obj = (value: unknown): Record<string, unknown> => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
const turnElementId = (session: string, turn: string) => `work-turn-${encodeURIComponent(session)}-${encodeURIComponent(turn)}`;
const statusLabel = (status: string) => tr({ running: "运行中", waiting_permission: "等待授权", completed: "已完成", failed: "失败", partial: "部分完成", cancelled: "已取消", interrupted: "已中断", unknown: "状态未知", idle: "空闲" }[status] ?? status);

function readSaved(key: string): SavedView {
  try { return JSON.parse(sessionStorage.getItem(key) ?? "null") ?? { selected: null, expanded: {}, scroll: 0 }; }
  catch { return { selected: null, expanded: {}, scroll: 0 }; }
}

// Keep automatically visible work bounded even when several short turns fit on screen.
function createPreviewLoader() {
  const waiting: (() => void)[] = [];
  let active = 0;
  return async (request: WorkRead<WorkItemsPage>, signal: AbortSignal) => {
    if (active < 2) active++;
    else await new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      const start = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        waiting.splice(waiting.indexOf(start), 1);
        reject(signal.reason);
      };
      waiting.push(start);
      signal.addEventListener("abort", cancel, {once: true});
    });
    try {
      signal.throwIfAborted();
      return await workRequest(request, signal);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };
}

type PreviewLoader = ReturnType<typeof createPreviewLoader>;

type WorkPaging = { cursor: string; loading: boolean; error: Error | null; load(): void };

function WorkEarlierTurns({ loading, error, load }: WorkPaging) {
  const end = useRef<HTMLDivElement>(null);
  const started = useRef(false);
  const loadPage = useRef(load);
  useEffect(() => { loadPage.current = load; }, [load]);
  useEffect(() => {
    const marker = end.current;
    if (!marker || loading || error || started.current) return;
    const observer = new IntersectionObserver(entries => {
      if (started.current || !entries.some(entry => entry.isIntersecting)) return;
      started.current = true;
      observer.disconnect();
      loadPage.current();
    }, { root: marker.closest(".im-agent-panel") });
    observer.observe(marker);
    return () => observer.disconnect();
  }, [loading, error]);

  return <div ref={end} className="im-work-page-end">
    {loading ? <small role="status">{tr("正在加载工作记录…")}</small>
      : error ? <p role="alert">{error.message} <button type="button" onClick={load}>{tr("重试")}</button></p>
      : null}
  </div>;
}

function WorkTurnList({ turns, anchors, renderTurn, nextTurnId, earlier, history, continuous }: {
  turns: WorkTurn[];
  anchors: WorkFocus[];
  renderTurn(turn: WorkTurn): ReactNode;
  nextTurnId?: string | null;
  earlier?: WorkPaging;
  continuous?: boolean;
  history?: ReturnType<typeof useWorkHistory>;
}) {
  const combined = Boolean(history?.combined);
  const identity = (turn: WorkTurn) => workHistoryTurnKey(turn, combined);
  const ordinary = new Set(turns.map(identity));
  const extra = new Map(anchors.filter(anchor => !ordinary.has(identity(anchor.turn))).map(anchor => [identity(anchor.turn), anchor]));
  const merged = extra.size ? [...turns, ...[...extra.values()].map(anchor => anchor.turn)].sort((a, b) => b.seq - a.seq) : turns;
  const olderByTurn = new Map(turns.map((turn, i) => [turn.turn_id, turns[i + 1]?.turn_id ?? nextTurnId]));
  const neighbor = (turn: WorkTurn) => {
    const anchor = extra.get(identity(turn));
    if (anchor && combined) return undefined;
    return anchor ? anchor.older_turn_id : history ? history.history.older[identity(turn)] : olderByTurn.get(turn.turn_id);
  };
  const gaps = merged.map((turn, i) => {
    if (history) return i > 0 && neighbor(merged[i - 1]) !== identity(turn);
    const anchor = extra.get(identity(turn));
    if (!anchor) return false;
    const previous = merged[i - 1];
    // An inactive anchor may have been newest when cached. The preceding
    // card's older neighbor still identifies the boundary after newer turns arrive.
    const precedingAnchor = previous && extra.get(identity(previous));
    const older = precedingAnchor ? precedingAnchor.older_turn_id : previous && olderByTurn.get(previous.turn_id);
    return older !== undefined ? older !== turn.turn_id : anchor.newer_turn_id !== (previous?.turn_id ?? null);
  });
  const firstGap = gaps.indexOf(true);
  const tail = merged.at(-1);
  const boundary = firstGap >= 1 ? merged[firstGap - 1] : tail && neighbor(tail) ? tail : undefined;
  const before = boundary && identity(boundary);
  const paging = history ? before && {cursor: before, loading: history.loading, error: history.error, load: () => history.load(before)} : earlier;
  const more = paging && <WorkEarlierTurns key={JSON.stringify([tail?.session_id, paging.cursor])} {...paging} />;
  const day = (turn: WorkTurn | undefined) => {
    const timestamp = turn?.started_at || turn?.finished_at;
    return timestamp ? new Date(timestamp).toLocaleDateString(i18n.language, {month: "long", day: "numeric", weekday: "short"}) : "";
  };
  return <>
    {merged.map((turn, i) => <Fragment key={turnElementId(turn.session_id, turn.turn_id)}>
      {firstGap === i && more}
      {gaps[i] && <p className="im-work-gap">{tr("中间轮次尚未加载")}</p>}
      {continuous && day(turn) && day(turn) !== day(merged[i - 1]) && <h4 className="im-work-day">{day(turn)}</h4>}
      {renderTurn(turn)}
    </Fragment>)}
    {firstGap === -1 && more}
  </>;
}

const Usage = WorkUsage;

function turnTitle(turn: WorkTurn) {
  const trigger = turn.trigger ?? {};
  const origin = typeof turn.origin === "string" ? turn.origin : str(turn.origin?.kind);
  const type = str(trigger.kind) || origin;
  if (type === "inbox") return "Inbox 唤醒";
  if (type === "inbox-background") return "近况同步";
  if (type === "heartbeat") return "Heartbeat";
  if (turn.scope === "cron" || type === "cron") return cronTitle(trigger.source, turn.job_id);
  if (turn.scope === "workflow") return "Workflow 执行";
  if (turn.scope === "worker") return "任务执行";
  if (type === "background_task") {
    const returns = turn.items.flatMap(item => Array.isArray(item.payload.background_returns) ? item.payload.background_returns.map(obj) : item.kind === "background_return" ? [item.payload] : []);
    if (turn.scope === "subagent" && returns.length === 0 && !turn.has_background_returns && !trigger.task_type) {
      const sourceKind = str(obj(trigger.source).kind);
      return turn.description || (sourceKind === "agent-message" ? "收到 Agent 消息" : sourceKind === "subagent-settled" ? "收到子 Agent 结果" : "子 Agent 执行");
    }
    const taskType = str(trigger.task_type) || str(returns[0]?.task_type) || str(turn.background_task_type);
    return ({ agent: "收到子 Agent 结果", subagent: "收到子 Agent 结果", bash: "收到后台 Bash 结果", workflow: "收到 Workflow 结果" }[taskType] ?? "收到后台结果");
  }
  return ({ human: "人工输入", user: "输入触发" }[type] ?? "执行轮次");
}

function cronTitle(trigger: unknown, jobId?: string | null) {
  const title = trigger === "manual" ? "Cron · 手动执行" : trigger === "scheduled" ? "Cron · 定时执行" : "Cron";
  return jobId ? `${tr(title)} · ${jobId}` : tr(title);
}

function sessionTitle(session?: WorkSession) {
  if (session?.scope === "cron") return cronTitle(session.trigger, session.job_id);
  if (session?.scope === "workflow") return "Workflow 执行";
  if (session?.scope === "global_main") return session.title || session.description || "历史主执行";
  return session?.description || session?.title || "关联执行";
}

function SessionFacts({ items, title = "执行记录" }: { items?: WorkItem[]; title?: string }) {
  const visibleItems = items?.filter(item => !(item.kind === "control_result" && item.payload.command === "new"));
  if (!visibleItems?.length) return null;
  return <details className="im-work-other"><summary>{tr(title)}</summary>{visibleItems.map(item => {
    const p = item.payload;
    return <div key={item.item_id}>
      <strong>{item.kind === "cron_delivery" ? "Cron 实际投递" : item.kind === "cron_trigger" ? cronTitle(p.trigger, str(p.job_id)) : str(p.command) || item.kind}</strong>
      {item.observed_at && <small className="im-work-muted"> · {new Date(item.observed_at).toLocaleString()}</small>}
      {item.kind === "cron_delivery" && str(p.conversation_id) && <div><WorkThreadLink conversationId={str(p.conversation_id)} messageId={str(p.message_id)}>{tr("投递聊天 · 原消息")}</WorkThreadLink><small className="im-work-muted"> · {str(p.conversation_id)}</small></div>}
      <pre className="chat-tool-call-pre">{str(p.text) || str(p.error) || str(p.model) || JSON.stringify(p, null, 2)}</pre>
    </div>;
  })}</details>;
}

function SessionControls({agentId, sessionId, title, cronOnly = false}: {agentId: string; sessionId: string; title: string; cronOnly?: boolean}) {
  const [open, setOpen] = useState(false);
  const pages = useInfiniteQuery({
    queryKey: ["work-controls", agentId, sessionId], enabled: open || cronOnly, staleTime: Infinity, initialPageParam: "0",
    queryFn: ({pageParam, signal}) => workRequest(workReads.controls(agentId,sessionId,pageParam),signal),
    getNextPageParam: page => page.next_cursor ?? undefined,
  });
  const items = pages.data?.pages.flatMap(page => page.items)
    .filter(item => cronOnly ? ["cron_trigger", "cron_delivery"].includes(item.kind)
      : item.kind !== "control_result" || item.payload.command !== "new");
  if (cronOnly && (pages.isPending || (!items?.length && !pages.hasNextPage && !pages.isError))) return null;
  return <details className="im-work-other" onToggle={event => {if (event.target === event.currentTarget) setOpen(event.currentTarget.open);}}>
    <summary>{tr(title)}</summary>
    {pages.isLoading && <p role="status">{tr("正在加载工作记录…")}</p>}
    {pages.isError && <p role="alert">{pages.error.message}<button onClick={() => void pages.refetch()}>{tr("重试")}</button></p>}
    {open && items?.length === 0 && !pages.hasNextPage && !pages.isError && <p className="im-work-muted">{tr("暂无控制记录")}</p>}
    {items?.map(item =>
      <SessionFacts key={item.item_id} items={[item]} title={item.kind === "cron_delivery" ? "Cron 实际投递" : item.kind === "cron_trigger" ? cronTitle(item.payload.trigger, str(item.payload.job_id)) : str(item.payload.command) || item.kind} />)}
    {pages.hasNextPage && <button type="button" disabled={pages.isFetching} onClick={() => void pages.fetchNextPage()}>{tr("加载更多")}</button>}
  </details>;
}

/** Durable main/child timeline. Visual state survives a real Chat navigation. */
export function AgentWorkPanel({ agentId, agentName, agentStatus, canManage = false }: { agentId: string; agentName?: string; agentStatus?: AgentDisplayStatus; canManage?: boolean }) {
  const zh = useTranslation().i18n.language.startsWith("zh");
  const selfUserId = useAuthStore(s => s.user?.id ?? null);
  const location = useLocation();
  const navigate = useNavigate();
  const search = new URLSearchParams(location.search);
  const nativeMode = search.get('work_view') === 'trajectory';
  const messageId = search.get('message_id');
  const waitSession = search.get("wait_session");
  const waitTurn = search.get("wait_turn");
  const waiting = Boolean(waitSession && waitTurn);
  const focusId = waiting ? JSON.stringify([waitSession, waitTurn]) : messageId;
  const graphMode = search.get('work_view') === 'delegation';
  const sessionLink = search.get('work_session');
  const replyNavigation = useRef({agentId, focusId, token: location.key});
  // Internal record/trajectory switches replace the URL too, but must not apply
  // the same reply anchor again over the reader's folding and scroll position.
  if (replyNavigation.current.agentId !== agentId || replyNavigation.current.focusId !== focusId) replyNavigation.current = {agentId, focusId, token: location.key};
  const replyFocusToken = replyNavigation.current.token;
  const focusedNavigation = useRef<string | null>(null);
  const recordScroll = useRef(0);
  const recordSelection = useRef<string | null>(null);
  const graphReturn = useRef<{selected: string | null; parents: ParentPosition[]} | null>(null);
  const graphScroll = useRef(0);
  const parentPositions = useRef<ParentPosition[]>([]);
  const nativePositions = useRef<Record<string, { top: number; firstSeq?: number; rowKey?: string; detailTab?: string }>>({});
  const client = useQueryClient();
  const namesQuery = useQuery({ queryKey: ["work-conversation-names"], queryFn: () => workRequest(chatRequest('listConversations',{query:{}})) });
  const people = Object.fromEntries((namesQuery.data?.items ?? []).flatMap(c => (c.participants ?? []).flatMap(p => p.display_name ? [[p.id, p.display_name], ...(p.user_id ? [[p.user_id, p.display_name]] : [])] : [])));
  const names = Object.fromEntries((namesQuery.data?.items ?? []).map(c => [c.id, c.title]));
  const storageKey = `agent-work:${agentId}`;
  const [saved, setSaved] = useState(() => {
    const viewState = readSaved(storageKey);
    return sessionLink ? {...viewState, selected: sessionLink, scroll: 0, focus: undefined} : viewState;
  });
  useEffect(() => {
    if (sessionLink) {
      parentPositions.current = [];
      setSaved(current => current.selected === sessionLink ? current : {...current, selected: sessionLink, scroll: 0});
    }
  }, [sessionLink]);
  const root = useRef<HTMLDivElement>(null);
  const [loadPreview] = useState(createPreviewLoader);
  const restored = useRef(false);
  const viewQuery = useInfiniteQuery({ queryKey: ["agent-work", agentId, "main"], initialPageParam: "", staleTime: 1000, queryFn: ({ pageParam, signal }) => workRequest(workReads.view(agentId,pageParam ? {view:'summary',catalog:'separate',before_turn:pageParam} : {view:'summary',catalog:'separate',timeline:'combined'}), signal), getNextPageParam: page => page.catalog === "separate" ? undefined : page.next_cursor ?? undefined });
  const view = workAccessLost(viewQuery.error) ? undefined : viewQuery.data?.pages[0];
  const separate = view?.catalog === "separate";
  const continuous = view?.timeline === "combined";
  const focusPrefix = ["agent-work", agentId, "focus"];
  const waitAnchor = waiting && view?.turns.find(turn => turn.session_id === waitSession && turn.turn_id === waitTurn);
  const focusQuery = useQuery({
    queryKey: [...focusPrefix, focusId], enabled: Boolean(focusId && view && !waitAnchor), staleTime: 1000, retry: false,
    refetchOnWindowFocus: !separate, refetchOnReconnect: !separate,
    queryFn: async ({signal}) => waiting ? workRequest(workReads.turn(agentId, waitSession!, waitTurn!), signal)
      : (await workRequest(workReads.focus(agentId,messageId!,separate), signal)).focus,
  });
  const focus = waitAnchor || (focusQuery.isSuccess ? focusQuery.data?.turn : undefined);
  // The ordinary pages own their cursors. Visited reply summaries share the
  // account's query cache and supplement those pages until pagination reaches them.
  const anchors = (viewQuery.isSuccess ? client.getQueriesData<WorkFocus | null>({queryKey: focusPrefix}) : []).flatMap(([key, data]) =>
    data && client.getQueryState(key)?.status === "success" ? [data] : []);
  const nativeSession = search.get('execution') || focus?.session_id || view?.main_session_id || null;
  const [nativeSelectionVersion, setNativeSelectionVersion] = useState(0);
  const [activeNative, setActiveNative] = useState<{base: string | null; sessionId: string; label?: string} | null>(null);
  const onActiveNative = useCallback((sessionId: string, label?: string) => setActiveNative({base:nativeSession,sessionId,label}), [nativeSession]);
  const showNative = (sessionId?: string | null) => {
    setNativeSelectionVersion(value => value + 1);
    setActiveNative(null);
    if (!nativeMode) {
      recordScroll.current = root.current?.closest('.im-agent-panel')?.scrollTop ?? 0;
      recordSelection.current = saved.selected;
    }
    setSaved(current => ({ ...current, selected: sessionId && sessionId !== view?.main_session_id ? sessionId : null }));
    const next = new URLSearchParams(location.search); next.set('work_view', 'trajectory');
    if (sessionId) next.set('execution', sessionId); else next.delete('execution');
    navigate({ search: next.toString() }, { replace: true });
    const scroller = root.current?.closest(".im-agent-panel");
    if (scroller) scroller.scrollTop = 0;
  };
  const showRecords = () => {
    if (nativeMode && continuous) setSaved(current => ({...current, selected: recordSelection.current}));
    const next = new URLSearchParams(location.search); next.delete('work_view'); next.delete('execution');
    navigate({ search: next.toString() }, { replace: true });
    requestAnimationFrame(() => {
      const scroller = root.current?.closest(".im-agent-panel");
      if (scroller) scroller.scrollTop = recordScroll.current;
    });
  };
  const childId = saved.selected;
  const [executionFocus, setExecutionFocus] = useState<{sessionId: string; turnId: string} | null>(null);
  const focusedTurnId = executionFocus?.sessionId === saved.selected ? executionFocus?.turnId : undefined;
  const executionAnchor = useQuery({
    queryKey: ["agent-work", agentId, "execution-focus", saved.selected, focusedTurnId],
    enabled: Boolean(view && focusedTurnId) && !nativeMode && !graphMode,
    queryFn: ({signal}) => workRequest(workReads.turn(agentId,childId!,focusedTurnId!),signal),
  });
  const childQuery = useInfiniteQuery({
    queryKey: ["agent-work", agentId, "session", saved.selected, separate], initialPageParam: "",
    enabled: Boolean(view && saved.selected) && !nativeMode && !graphMode,
    queryFn: ({pageParam, signal}) => workRequest(workReads.turns(agentId,childId!,{view:'summary',catalog:separate?'separate':undefined,before_turn:pageParam || undefined}), signal),
    getNextPageParam: page => separate ? undefined : page.next_cursor ?? undefined,
  });
  const metadataId = nativeMode ? nativeSession : saved.selected;
  const metadata = useQuery({
    queryKey: ["work-session-metadata", agentId, metadataId], enabled: separate && Boolean(metadataId && metadataId !== view?.main_session_id),
    queryFn: ({signal}) => workRequest(workReads.session(agentId,metadataId!),signal), staleTime: Infinity, retry: false,
  });
  const sessions = separate ? [] : view?.other_executions ?? [];
  const selected = separate ? metadata.data : sessions.find(s => s.session_id === metadataId);
  const externalWorker = selected?.scope === "worker" && isExternalCliWorker(selected.runtime);
  const selectedRuntime =
    metadataId && metadataId !== view?.main_session_id
      ? selected?.runtime
      : (view?.main_runtime ?? "dsh");
  const selectedRuntimeLabel =
    metadataId && metadataId !== view?.main_session_id
      ? selected?.runtime_display_name ?? null
      : (view?.main_runtime_display_name ?? null);
  const unsupportedMainRuntime =
    !externalWorker && selectedRuntime && selectedRuntime !== "dsh" ? selectedRuntime : null;
  const nativeAvailable = !externalWorker && (!separate || !metadataId || metadataId === view?.main_session_id || metadata.isSuccess);
  useEffect(() => {
    if (!nativeMode || !externalWorker || !metadataId) return;
    const next = new URLSearchParams(location.search);
    next.delete("execution");
    next.delete("work_view");
    next.set("work_session", metadataId);
    navigate({search: next.toString()}, {replace: true});
  }, [nativeMode, externalWorker, metadataId, location.search, navigate]);
  const nativeTitle = nativeSession === view?.main_session_id ? tr("主 Agent")
    : tr(sessionTitle(separate ? metadata.data : sessions.find(session => session.session_id === nativeSession)));
  const currentNativeTitle = activeNative?.base === nativeSession && activeNative.sessionId !== nativeSession
    ? activeNative.label || tr("子执行") : nativeTitle;
  const confirmed = useProgressConfirmed(viewQuery);
  const connectionState = view?.node_connection_state;
  const online = connectionState === "online";
  const prevConnectionState = useRef<string | undefined>(connectionState);
  useEffect(() => {
    if (prevConnectionState.current && prevConnectionState.current !== "online" && connectionState === "online") {
      // Re-fetch any skeleton-backed turn items and exact item details once the node reconnects.
      client.removeQueries({ queryKey: ["work-item-changes", agentId] });
      void client.invalidateQueries({ queryKey: ["agent-work", agentId, "items"] }, { cancelRefetch: false });
      void client.invalidateQueries({ queryKey: ["work-item-detail", agentId] }, { cancelRefetch: false });
    }
    if (connectionState) prevConnectionState.current = connectionState;
  }, [connectionState, agentId, client]);
  const mainHistory = useWorkHistory(agentId, separate ? view?.main_session_id ?? (continuous ? "combined" : null) : null, separate ? view : undefined,continuous);
  const childHistory = useWorkHistory(agentId, separate ? saved.selected : null, separate ? childQuery.data?.pages[0] : undefined);
  const mainTurns = separate ? mainHistory.history.turns : viewQuery.data?.pages.flatMap(p => p.turns) ?? [];
  const childTurns = separate ? childHistory.history.turns : childQuery.data?.pages.flatMap(p => p.turns) ?? [];
  const mainAnchors = anchors.filter(anchor => anchor.turn.session_id === view?.main_session_id);
  const childAnchors = anchors.filter(anchor => anchor.turn.session_id === saved.selected);
  if (executionAnchor.data && focusedTurnId) childAnchors.push(executionAnchor.data);
  const save = () => {
    const scroll = root.current?.closest(".im-agent-panel")?.scrollTop ?? 0;
    sessionStorage.setItem(storageKey, JSON.stringify({ ...saved, scroll, focus: document.activeElement?.id }));
  };
  useEffect(() => { sessionStorage.setItem(storageKey, JSON.stringify(saved)); }, [saved, storageKey]);
  const refreshCurrent = useRef<() => void>(() => {});
  refreshCurrent.current = () => {
    void client.invalidateQueries({queryKey: ["agent-work-delegation", agentId]}, {cancelRefetch: false});
    if (!separate) {
      void client.invalidateQueries({queryKey: ["agent-work", agentId]}, {cancelRefetch: false});
      return;
    }
    void viewQuery.refetch({cancelRefetch: false});
    if (saved.selected && !nativeMode && !graphMode) void childQuery.refetch({cancelRefetch: false});
    if (focusId && !focus && !(focusQuery.error instanceof AgentExecutionDeletedError)) void focusQuery.refetch({cancelRefetch: false});
  };
  useEffect(() => {
    let timer: number | undefined;
    const refreshVisible = () => { if (!document.hidden) refreshCurrent.current(); };
    const schedule = () => {
      if (document.hidden || timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; refreshVisible(); }, 500);
    };
    const unsubscribe = subscribeUserStream({onEvent: event => {
      if (event.eventType === "agent.work.updated" && event.payload.agent_id === agentId && event.payload.readiness_changed === true) {
        if (!document.hidden) {
          void refreshReadyWork(client, ["agent-work-delegation", agentId]);
          void refreshReadyWork(client, ["agent-work", agentId, "main"]);
        }
        return;
      }
      if ((event.eventType === "agent.work.updated" || event.eventType === "agent.status_changed") && event.payload.agent_id === agentId) schedule();
    }, onRecovery: schedule});
    const onVisibility = () => {
      window.clearTimeout(timer);
      timer = undefined;
      if (document.hidden) return;
      // Do not cancel a page that was loading before the tab was hidden.
      // Only those older reads need a follow-up, without delaying other views.
      const pending = client.getQueryCache().findAll({type: "active", fetchStatus: "fetching",
        predicate: q => q.queryKey[1] === agentId && (q.queryKey[0] === "agent-work-delegation" ||
          (q.queryKey[0] === "agent-work" && ["main", "session"].includes(String(q.queryKey[2])))),
      });
      refreshVisible();
      for (const query of pending) {
        const read = query.promise;
        const catchUp = () => {
          if (!document.hidden && query.isActive() && query.promise === read) {
            void client.refetchQueries({predicate: q => q === query});
          }
        };
        void read?.then(catchUp, catchUp);
      }
    };
    const poll = window.setInterval(refreshVisible, 15_000);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      unsubscribe(); window.clearTimeout(timer); window.clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [agentId, client]);
  useEffect(() => {
    if (!view || restored.current || (focus && !nativeMode)) return;
    restored.current = true;
    const frame = requestAnimationFrame(() => {
      const scroller = root.current?.closest(".im-agent-panel");
      if (scroller) scroller.scrollTop = saved.scroll;
      if (saved.focus) document.getElementById(saved.focus)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [view, saved, focus, nativeMode]);
  useEffect(() => {
    if (!view || !focus || nativeMode || graphMode || focusedNavigation.current === replyFocusToken) return;
    focusedNavigation.current = replyFocusToken;
    restored.current = true;
    const key = `${focus.session_id}:${focus.turn_id}`;
    setSaved(current => ({...current, selected: focus.session_id === view.main_session_id ? null : focus.session_id, expanded: {...current.expanded, [key]: true}}));
  }, [focus, view, nativeMode, graphMode, replyFocusToken]);
  const expand = (key: string, open: boolean) => setSaved(current => ({ ...current, expanded: { ...current.expanded, [key]: open } }));
  const refresh = () => refreshCurrent.current();
  const selectChild = (id: string | null, turnId?: string) => {
    setExecutionFocus(id && turnId ? {sessionId: id, turnId} : null);
    if (id && turnId) expand(`${id}:${turnId}`, true);
    const scroller = root.current?.closest(".im-agent-panel");
    if (continuous) {
      if (id === saved.selected) return;
      if (id) parentPositions.current.push({
        selected: saved.selected,
        scroll: scroller?.scrollTop ?? 0,
        focusId: document.activeElement?.id || undefined,
        originId: document.activeElement?.closest(".im-work-turn")?.id,
      });
      if (!id && !parentPositions.current.length && graphReturn.current) {
        backToGraph();
        return;
      }
      const previous = id ? undefined : parentPositions.current.pop();
      if (!id && sessionLink && !previous?.selected) {
        const next = new URLSearchParams(location.search);
        next.delete("work_session");
        navigate({search: next.toString()}, {replace: true});
      }
      setSaved(current => ({...current, selected: id ?? previous?.selected ?? null}));
      requestAnimationFrame(() => {
        if (scroller) scroller.scrollTop = previous?.scroll ?? 0;
        const focus = previous?.focusId ? document.getElementById(previous.focusId) : null;
        const origin = previous?.originId ? document.getElementById(previous.originId) : null;
        if (focus) focus.focus({preventScroll: true});
        else origin?.focus({preventScroll: true});
      });
      return;
    }
    const mainScroll = saved.selected ? saved.mainScroll ?? 0 : scroller?.scrollTop ?? 0;
    setSaved(current => ({ ...current, selected: id, mainScroll }));
    if (window.matchMedia("(max-width:700px)").matches) requestAnimationFrame(() => {
      if (scroller) scroller.scrollTop = id ? 0 : mainScroll;
    });
  };
  const showGraph = () => {
    graphReturn.current = null;
    const next = new URLSearchParams(location.search);
    next.set('work_view', 'delegation');
    navigate({search: next.toString()}, {replace: true});
    requestAnimationFrame(() => {
      const scroller = root.current?.closest(".im-agent-panel");
      if (scroller) scroller.scrollTop = graphScroll.current;
    });
  };
  const openGraphSession = (sessionId: string | null) => {
    const scroller = root.current?.closest('.im-agent-panel');
    graphScroll.current = scroller?.scrollTop ?? 0;
    graphReturn.current = {selected: saved.selected, parents: parentPositions.current};
    parentPositions.current = [];
    setSaved(current => ({...current, selected: sessionId}));
    const next = new URLSearchParams(location.search);
    next.delete('work_view');
    navigate({search: next.toString()}, {replace: true});
    if (scroller) scroller.scrollTop = 0;
  };
  const backToGraph = () => {
    const previous = graphReturn.current;
    if (!previous) return;
    parentPositions.current = previous.parents;
    setSaved(current => ({...current, selected: previous.selected}));
    showGraph();
  };
  const mainRunningTurn = mainTurns.find(t => t.status === "running" || t.status === "waiting_permission");
  const isMainWorking = Boolean(view && ["running", "waiting_permission"].includes(view.main_execution));
  const toolbarStopVisible = Boolean(
    canManage && online && isMainWorking && !view?.lifecycle_disabled && !view?.lifecycle_stopping && !nativeMode && !saved.selected,
  );
  const stopAction = useWorkStopAction({
    agentId, isWorking: isMainWorking, stopTarget: view?.progress?.stop_target,
    sessionId: mainRunningTurn?.session_id ?? view?.main_session_id ?? undefined,
    turnId: mainRunningTurn?.turn_id, onRefresh: refresh,
  });
  const renderTurn = (turn: WorkTurn) => {
    const main = turn.session_id === view?.main_session_id;
    const head = main ? view : childQuery.data?.pages[0];
    const active = !nativeMode && head?.turns.some(item => item.turn_id === turn.turn_id) && ["running", "waiting_permission", "unknown"].includes(turn.status);
    const progress = main && confirmed && online && !viewQuery.isError && view?.main_execution === "running" && turn.status === "running"
      && !view.lifecycle_stopping && !view.lifecycle_disabled
      && view.progress?.session_id === turn.session_id && view.progress.turn_id === turn.turn_id ? view.progress : undefined;
    return <Turn progress={progress} agentName={agentName} key={`${turn.session_id}:${turn.turn_id}`} turn={turn} agentId={agentId} online={online} separate={separate}
      canManage={canManage} conversations={namesQuery.data?.items} selfUserId={selfUserId} suppressRetryStop={toolbarStopVisible && main}
      sessions={sessions} expanded={saved.expanded} expand={expand} onChild={selectChild} refresh={refresh} onNative={showNative}
      nativeTrajectorySupported={turn.native_trajectory_supported === true}
      activity={active} executionLinksRevision={view?.execution_links_revision} workerRecordsRevision={view?.worker_records_revision} preview={continuous ? loadPreview : undefined} visible={!nativeMode && !graphMode} headUpdate={nativeMode || graphMode ? 0 : main ? viewQuery.dataUpdatedAt : childQuery.dataUpdatedAt}
      focusToken={!nativeMode && saved.selected === turn.session_id && focusedTurnId === turn.turn_id ? JSON.stringify(executionFocus) : !nativeMode && focus?.session_id === turn.session_id && focus?.turn_id === turn.turn_id ? replyFocusToken : undefined} />;
  };
  return <WorkspaceAgentContext.Provider value={agentId}><WorkNavigationContext.Provider value={{ returnUrl: `${location.pathname}?view=work`, beforeLeave: save, names, people }}>
    <div ref={root} className={`im-work${continuous ? " im-work-continuous" : ""}`} data-testid="agent-work-panel">
      {viewQuery.isLoading ? <p role="status" className="im-work-state">{tr("正在加载工作记录…")}</p> : viewQuery.isError && !view && !viewQuery.isFetchNextPageError ? <div role="alert" className="im-work-state">{viewQuery.error.message}{!(viewQuery.error instanceof AgentExecutionDeletedError) && <button type="button" onClick={() => void viewQuery.refetch()}>{tr("重试")}</button>}</div> : view && <>
        {viewQuery.isRefetchError && <p className="im-work-callout" role="status">{viewQuery.error.message} <button type="button" onClick={() => void viewQuery.refetch()}>{tr("重试")}</button></p>}
        <div className="im-work-toolbar">
          <div className="work-views" role="group" aria-label={zh ? "工作查看方式" : "Work view"}>
            <button type="button" aria-pressed={!nativeMode && !graphMode}
              onClick={() => { if (nativeMode || graphMode) showRecords(); }}>
              <ListChecks size={16} aria-hidden />{zh ? "工作记录" : "Records"}
            </button>
            {continuous && (
              <button type="button" aria-pressed={graphMode} onClick={() => { if (!graphMode) showGraph(); }}>
                <Network size={16} aria-hidden />{tr("派工关系")}
              </button>
            )}
            {nativeAvailable && (
              <button type="button" aria-pressed={nativeMode}
                onClick={() => { if (!nativeMode) showNative(saved.selected || focus?.session_id || view.main_session_id); }}>
                <Route size={16} aria-hidden />{zh ? "原生轨迹" : "Native trace"}
              </button>
            )}
          </div>
          {nativeMode && nativeSession && <span className="im-native-current">{currentNativeTitle}</span>}
          <div className="im-work-toolbar-status" role="status">
            {(() => {
              const effectiveStatus = agentStatus ?? resolveAgentStatus({ node_status: view.node_connection_state, health: view.health ?? null, lifecycle_disabled: view.lifecycle_disabled, lifecycle_stopping: view.lifecycle_stopping });
              if (effectiveStatus === "disabled" || effectiveStatus === "stopping") return <span className="im-agent-lifecycle-badge">{agentStatusLabel(effectiveStatus, zh)}</span>;
              if (!online) return <span className="im-work-offline">{tr(!nativeMode && !graphMode ? "节点离线 · 已保存记录" : "节点离线")}</span>;
              if (effectiveStatus === "degraded") return <span className="im-agent-lifecycle-badge" style={{ background: "#fef3c7", color: "#92400e" }}>{zh ? "运行异常" : "Degraded"}</span>;
              return !nativeMode && (graphMode || !continuous || !saved.selected) ? <span>{zh ? "助手" : "Assistant"} · {statusLabel(view.main_execution)}</span> : null;
            })()}
            {toolbarStopVisible && <WorkOwnerStopControl agentName={agentName || agentId} controller={stopAction} />}
          </div>
        </div>
        <WorkStopBanner stopState={stopAction.stopState} stopBannerText={stopAction.stopBannerText} onCheckPending={() => void stopAction.checkPendingStopResult()} />
        {nativeMode && (nativeAvailable || metadata.isError) && <AgentTrajectory key={nativeSelectionVersion} onActiveSessionChange={onActiveNative} rootSessionId={view.main_session_id} unsupportedRuntime={unsupportedMainRuntime} unsupportedRuntimeLabel={selectedRuntimeLabel} initialTitle={nativeTitle} agentId={agentId} sessionId={nativeSession === view.main_session_id && !mainTurns.length ? null : nativeSession} positions={nativePositions.current} onBack={showRecords} />}
        {continuous && <WorkDelegation agentId={agentId} agentName={agentName} visible={graphMode} openSession={openGraphSession} />}
        <div hidden={nativeMode || graphMode}>
        {graphReturn.current && !saved.selected && <button type="button" className="im-work-child-link" onClick={backToGraph}>{tr("← 返回派工关系")}</button>}
        {waiting && !focus && focusQuery.isError && <p className="im-work-callout" role="status">{zh ? "本轮工作记录尚未同步或不可用。" : "This turn is unavailable or still syncing."}</p>}
        {messageId && (focusQuery.isError || focusQuery.data === null) && <p className="im-work-callout" role="status">{focusQuery.error instanceof AgentExecutionDeletedError ? focusQuery.error.message : tr("该回复的工作记录尚未同步或不可用。")}</p>}
        {focus && !waitAnchor && <button type="button" onClick={() => {
          const next = new URLSearchParams(location.search);
          next.delete('message_id');
          next.delete('wait_session');
          next.delete('wait_turn');
          navigate({search: next.toString()});
          setSaved(current => ({...current, selected: null}));
          const scroller = root.current?.closest(".im-agent-panel");
          if (scroller) scroller.scrollTop = 0;
        }}>{tr("查看最新轮次")}</button>}
        {online && view.record_sync_state !== "current" && <p className="im-work-callout" role="status">{tr(view.record_sync_state === "catching_up" ? "工作记录正在补齐，当前显示已保存内容。" : "当前显示已保存记录，最新进度尚未确认。")}</p>}
        {(!continuous || !saved.selected) && view.latest_main_usage && <div className="im-work-latest im-work-card">
          <Usage value={view.latest_main_usage} label={continuous ? "主上下文（最近报告）" : "最近已报告的主上下文"}
            compact={continuous} showCompactTotal={false} />
          {view.main_execution === "running" && <small>{tr("新统计尚未报告时沿用最近轮次")}</small>}
        </div>}
        <div className={`im-work-grid ${saved.selected ? "with-child" : ""}`}>
          {(!continuous || !saved.selected) && <section className="im-work-trace" aria-label={tr("主 Agent")}>
            {!continuous && <header className="im-work-section-head"><h3>{tr("主 Agent")}</h3><small>{tr("最新轮次在前 · 轮次内部按实际顺序")}</small></header>}
            {mainTurns.length || mainAnchors.length ? <WorkTurnList turns={mainTurns} anchors={mainAnchors} history={separate ? mainHistory : undefined} continuous={continuous} renderTurn={renderTurn} nextTurnId={viewQuery.data?.pages.at(-1)?.next_turn_id}
              earlier={viewQuery.hasNextPage ? {cursor: viewQuery.data?.pages.at(-1)?.next_cursor ?? "", loading: viewQuery.isFetchingNextPage, error: viewQuery.isFetchNextPageError ? viewQuery.error : null, load: () => void viewQuery.fetchNextPage()} : undefined} />
              : <div className="work-first-run">
                  <History size={24} aria-hidden />
                  <strong>{zh ? "暂无工作记录" : "No work history yet"}</strong>
                  <p>{zh ? "在聊天里交给助手一件事，就能在这里查看进展和结果。" : "Give your assistant a task in chat to see progress and results here."}</p>
                </div>}
          </section>}
          {saved.selected && <aside className="im-work-child">
            <button type="button" className="im-work-back" onClick={() => selectChild(null)}>{tr(!continuous ? "← 返回主轨迹"
              : parentPositions.current.length ? "← 返回发起位置" : graphReturn.current ? "← 返回派工关系" : "← 返回主工作记录")}</button>
            <header><div>
              <h3>{tr(sessionTitle(selected))}</h3>
              <small>{selected?.scope === "worker" && selected.runtime ? formatWorkerRuntimeName(selected.runtime, selected.runtime_display_name) : tr(selected?.scope === "workflow" ? "Workflow 执行" : selected?.scope === "subagent" ? "子 Agent" : selected?.scope || "关联执行")}{!continuous && ` · ${saved.selected}`}</small>
              {continuous && <details className="im-work-child-id"><summary>{tr("执行标识")}</summary><code>{saved.selected}</code></details>}
            </div>
            {continuous
              ? nativeAvailable && <button className="im-work-child-native" type="button" onClick={() => showNative(saved.selected)}>{tr("查看原生轨迹")}</button>
              : <button type="button" aria-label={tr("关闭子轨迹")} onClick={() => selectChild(null)}>×</button>}
            </header>
            {!continuous && nativeAvailable && <button type="button" onClick={() => showNative(saved.selected)}>{tr("查看原生轨迹")}</button>}
            {(!continuous || selected?.scope === "cron") && !workAccessLost(childQuery.error) && !workAccessLost(metadata.error) && (!childQuery.isError || childQuery.isFetchNextPageError) &&
              (separate ? <SessionControls key={saved.selected} agentId={agentId} sessionId={saved.selected} title={continuous ? "定时任务投递记录" : "执行记录"} cronOnly={Boolean(continuous)} /> : <SessionFacts items={childQuery.data?.pages[0]?.control_items} />)}
            {focusedTurnId && executionAnchor.isError && <p role="alert">{executionAnchor.error.message} <button type="button" onClick={() => void executionAnchor.refetch()}>{tr("重试")}</button></p>}
            {childQuery.isRefetchError && childQuery.data && <p role="status">{childQuery.error.message} <button type="button" onClick={() => void childQuery.refetch()}>{tr("重试")}</button></p>}
            {workAccessLost(childQuery.error) || workAccessLost(metadata.error) || (childQuery.isError && !childQuery.data) || (metadata.isError && !metadata.data) ? <p role="alert">{tr("关联执行不可访问 ")}<button type="button" onClick={() => { void childQuery.refetch(); if (separate) void metadata.refetch(); }}>{tr("重试")}</button></p>
              : childTurns.length || childAnchors.length ? <WorkTurnList turns={childTurns} anchors={childAnchors} history={separate ? childHistory : undefined} continuous={continuous} renderTurn={renderTurn} nextTurnId={childQuery.data?.pages.at(-1)?.next_turn_id}
                earlier={childQuery.hasNextPage ? {cursor: childQuery.data?.pages.at(-1)?.next_cursor ?? "", loading: childQuery.isFetchingNextPage, error: childQuery.isFetchNextPageError ? childQuery.error : null, load: () => void childQuery.fetchNextPage()} : undefined} />
              : (childQuery.isLoading || (focusedTurnId && executionAnchor.isLoading)) ? <p role="status">{tr("加载子轨迹…")}</p> : <p>{tr("尚未报告执行轮次")}</p>}
          </aside>}
        </div>
        </div>
      </>}
    </div>
  </WorkNavigationContext.Provider></WorkspaceAgentContext.Provider>;
}

function Turn({turn, agentId, progress, agentName, online, canManage, conversations, selfUserId, suppressRetryStop, sessions, expanded, expand, onChild, refresh, focusToken, separate, activity, headUpdate, executionLinksRevision = 0, workerRecordsRevision = 0, preview, visible, onNative, nativeTrajectorySupported}: {
  turn: WorkTurn; agentId: string; progress?: WorkProgress; agentName?: string; online?: boolean; canManage?: boolean; conversations?: readonly Conversation[]; selfUserId?: string | null; suppressRetryStop?: boolean; sessions: WorkSession[]; expanded: Record<string, boolean>;
  expand(key: string, open: boolean): void; onChild(id: string, turnId?: string): void; onNative(id: string): void; refresh(): void; focusToken?: string;
  separate: boolean; activity?: boolean; headUpdate: number; executionLinksRevision?: number; workerRecordsRevision?: number; preview?: PreviewLoader; visible: boolean;
  nativeTrajectorySupported?: boolean;
}) {
  const key = `${turn.session_id}:${turn.turn_id}`;
  const failure = obj(turn.error);
  const [stopTarget, setStopTarget] = useState<WorkStopTarget>();
  const client = useQueryClient();
  const queryKey = ["agent-work", agentId, "items", turn.session_id, turn.turn_id, separate, Boolean(preview)];
  const row = useRef<HTMLElement>(null);
  const target = {agent_id:agentId,session_id:turn.session_id,turn_id:turn.turn_id};
  const path = workReads.items(target).path;
  const [loaded, setLoaded] = useState(() => Boolean(client.getQueryData(queryKey)) || Boolean(turn.items_deferred && (expanded[key] || focusToken)));
  // Completed parent turns can gain links after a child starts reporting its own records.
  const readPreview = async (request: WorkRead<WorkItemsPage>, signal: AbortSignal) => {
    const page = await preview!(request, signal);
    return {...page, items: page.items.map(item => ({...item, workerRecordsRevision, executionLinksRevision}))};
  };
  const pages = useInfiniteQuery({
    queryKey,
    enabled: loaded && (!preview || visible), staleTime: separate ? Infinity : undefined,
    initialPageParam: String(turn.items.at(-1)?.seq ?? 0),
    queryFn: ({pageParam, signal}) => preview
      ? readPreview(workReads.items(target,{view:'preview',after_seq:pageParam}),signal)
      : workRequest(workReads.items(target,{after_seq:pageParam,catalog:separate?'separate':undefined}),signal),
    getNextPageParam: page => page.next_cursor ?? undefined,
  });
  useEffect(() => { if (turn.items_deferred && (expanded[key] || focusToken)) setLoaded(true); }, [turn.items_deferred, expanded[key], focusToken]);
  useEffect(() => {
    const element = row.current;
    if (!preview || !visible || loaded || !turn.items_deferred || !element) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        observer.disconnect();
        setLoaded(true);
      }
    }, {root: element.closest(".im-agent-panel")});
    observer.observe(element);
    return () => observer.disconnect();
  }, [loaded, preview, turn.items_deferred, visible]);
  const watermark = pages.data?.pages[0]?.revision;
  const changesKey = ["work-item-changes", agentId, turn.session_id, turn.turn_id, Boolean(preview)];
  const changes = useQuery({
    queryKey: changesKey, enabled: false, retry: false,
    queryFn: async ({signal}) => {
      const previous = client.getQueryData<WorkItemsPage>(changesKey);
      const after = previous?.revision ?? watermark;
      const page = preview
        ? await readPreview(workReads.items(target,{view:'preview',after_revision:after}),signal)
        : await workRequest(workReads.items(target,{catalog:'separate',after_revision:after}),signal);
      return {...page, items: [...new Map([...(previous?.items ?? []), ...page.items].map(item => [item.item_id, item])).values()]};
    },
  });
  const priorActivity = useRef(false);
  const refreshedAt = useRef(0);
  const changeRefetch = changes.refetch;
  useEffect(() => {
    if (!separate || !headUpdate || (!preview && !expanded[key]) || !visible) return;
    if (watermark === undefined) {
      if (activity) priorActivity.current = true;
      return;
    }
    if (refreshedAt.current === 0 && activity) {
      refreshedAt.current = headUpdate;
      priorActivity.current = true;
      return;
    }
    if (changes.isFetching || refreshedAt.current === headUpdate || (!activity && !priorActivity.current && !changes.data?.next_cursor)) return;
    refreshedAt.current = headUpdate;
    if (activity) priorActivity.current = true;
    void changeRefetch({cancelRefetch: false}).then(result => {
      if (!activity && !result.isError) priorActivity.current = false;
    });
  }, [activity, changes.data?.next_cursor, changes.isFetching, changeRefetch, expanded, headUpdate, key, preview, separate, visible, watermark]);
  const scrolledNavigation = useRef<string | null>(null);
  const focusReady = !turn.items_deferred || Boolean(pages.data) || pages.isError;
  useEffect(() => {
    if (!focusToken || (!preview && !expanded[key]) || !focusReady || scrolledNavigation.current === focusToken) return;
    // Deferred bodies create the scrollable height; scrolling the empty summary
    // can be a no-op and leave the target below the fold once its tools arrive.
    const frame = requestAnimationFrame(() => {
      document.getElementById(turnElementId(turn.session_id, turn.turn_id))?.scrollIntoView({block: 'start'});
      scrolledNavigation.current = focusToken;
    });
    return () => cancelAnimationFrame(frame);
  }, [focusToken, expanded[key], focusReady, preview, turn.session_id, turn.turn_id]);
  const extra = pages.data?.pages.flatMap(page => page.items) ?? [];
  const cursor = pages.data ? pages.hasNextPage : turn.next_items_cursor;
  const byId = new Map<string, WorkItem>();
  for (const item of [...extra, ...turn.items, ...(separate ? changes.data?.items ?? [] : [])]) {
    if ((byId.get(item.item_id)?.revision ?? 0) <= (item.revision ?? 0)) byId.set(item.item_id, item);
  }
  const items = withVisibleReasoning([...byId.values()].sort((a, b) => a.seq - b.seq));
  const pendingLinks = preview ? items.flatMap(item => {
    const read = item as WorkItem & {workerRecordsRevision?: number; executionLinksRevision?: number};
    if (item.execution_links_pending && (read.executionLinksRevision ?? 0) < executionLinksRevision)
      return [{item, revision: executionLinksRevision}];
    if (item.payload.source_worker_id && !item.payload.source_session_id && (read.workerRecordsRevision ?? 0) < workerRecordsRevision)
      return [{item, revision: workerRecordsRevision}];
    return [];
  }) : [];
  const linkReads = useQueries({queries: pendingLinks.map(({item, revision}) => ({
    queryKey: ["work-item-links", agentId, path, item.item_id, revision],
    enabled: visible, staleTime: Infinity,
    queryFn: async ({signal}: {signal: AbortSignal}) => {
      const page = await preview!(workReads.items(target,{view:'preview',after_seq:item.seq-1,limit:1}),signal);
      return page.items.find(candidate => candidate.item_id === item.item_id) ?? null;
    },
  }))});
  const refreshedLinks = new Map(pendingLinks.map(({item}, index) => [item.item_id, linkReads[index].data]));
  const status = !online && ["running", "waiting_permission"].includes(turn.status) ? "unknown" : turn.status;
  const load = () => { if (loaded) void pages.fetchNextPage(); else setLoaded(true); };
  const seenBackgroundReturns = new Set<string>();
  const backgroundRows = (raw: unknown, itemKey: string) => !Array.isArray(raw) || raw.length === 0 ? null : <ul>{raw.map((entry, index) => {
    const value = obj(entry);
    const sourceKey = str(value.task_id) ? `${str(value.task_type)}:${str(value.task_id)}` : "";
    // Source sidecars accompany multiple assistant messages in the same turn.
    if (sourceKey && seenBackgroundReturns.has(sourceKey)) return null;
    if (sourceKey) seenBackgroundReturns.add(sourceKey);
    const childId = str(value.child_session_id);
    const agent = str(value.agent_id);
    const backgroundKey = `${itemKey}:background:${str(value.task_id) || index}`;
    const link = <BackgroundWorkLink agentId={agentId} parent={turn.session_id} childId={childId} target={agent}
      sessions={sessions} lookup={separate} revision={executionLinksRevision} onChild={onChild} />;
    return <WorkBackground key={backgroundKey} value={value as unknown as BackgroundReturn} expanded={expanded[backgroundKey] ?? false} onExpandedChange={open => expand(backgroundKey, open)} detailFooter={link} />;
  })}</ul>;
  const retry = progress?.phase === "retrying" ? progress.retry : undefined;
  const archived = retry && items.some(item => item.kind === "retry_summary" && item.payload.segment_id === retry.segment_id);
  const showPhase = progress && !archived && !(progress.phase === "tool" && items.some(item => item.kind === "tool" && item.payload.status === "running"));
  const renderRetry = (summary: WorkRetrySummary, live?: WorkProgress) => {
    const id = `${key}:retry:${summary.segment_id}`;
    const start = summary.started_ms;
    return <li key={id}>
      {preview && start != null && <WorkEventTime value={new Date(start).toISOString()} />}
      <RetrySummary summary={summary} server={live?.server_ms} expanded={Boolean(expanded[id])}
        toggle={() => expand(id, !expanded[id])}
        onStop={!suppressRetryStop && live?.stop_target && stopTarget?.segment_id !== summary.segment_id ? () => setStopTarget(live.stop_target) : undefined} />
    </li>;
  };
  const renderItem = (item: WorkItem, deferredDetail?: ReactNode, detailRef?: Ref<HTMLLIElement>) => {
        const p = item.payload;
        if (item.kind === "retry_summary") return renderRetry(p as unknown as WorkRetrySummary);
        const linkUpdate = refreshedLinks.get(item.item_id);
        const eventTime = preview && item.observed_at && <WorkEventTime value={item.observed_at} />;
        if (!item.detail_deferred && !item.offline_detail_omitted && ["message", "message_delta", "text_delta", "assistant_message"].includes(item.kind) && !str(p.reasoning_content) && !str(p.text) && !str(p.content) && !str(p.delta) && !str(linkUpdate?.payload.source_session_id || p.source_session_id) && !(Array.isArray(p.background_returns) && p.background_returns.length)) return null;
        const offlineOmitted = item.offline_detail_omitted === true;
        const truncated = p.truncated === true;
        const originalBytes = typeof p.original_bytes === "number" ? p.original_bytes : undefined;
        const itemKey = `${key}:${item.item_id}`;
        if (item.kind === "tool" && str(p.name)) {
          const call = { ...p, input: p.input ?? p.arguments ?? {}, output: p.output ?? p.summary } as unknown as ToolCall;
          const targets = (detailRef && !item.detail_deferred ? item : linkUpdate ?? item).execution_links ?? [];
          const detail = obj(p.detail);
          const createdAgent = p.name === "agent_creation" && p.status === "completed"
            ? str(p.created_agent_id) || (detail.status === "created" && str(obj(detail.urls).settings) ? str(obj(detail.agent).agent_id) : "")
            : "";
          const link = targets.length ? targets.map(target => <WorkLink
            key={JSON.stringify([target.session_id, target.turn_id])} origin={itemKey} id={target.session_id} turnId={target.turn_id}
            description={targets.length > 1 ? target.title || target.session_id : undefined}
            label={target.kind === "child" ? "查看子执行" : "查看关联执行"} onChild={onChild} />)
            : createdAgent ? <Link className="im-work-child-link" to={`/settings/agents/${encodeURIComponent(createdAgent)}`}>{tr("打开 Agent")}</Link> : null;
          const facts = Array.isArray(p.work_facts) ? p.work_facts.filter(fact => obj(fact).type !== "inbox_read_committed") : [];
          const deliveries = preview ? facts.map(obj).filter(fact => fact.type === "message_sent") : [];
          const originals = new Map(deliveries.flatMap(fact => {
            const target = str(fact.conversation_id) || str(fact.target);
            const message = str(fact.message_id);
            return target && !target.startsWith("local:") && message
              ? [[JSON.stringify([target, message]), <WorkThreadLink key={JSON.stringify([target, message])}
                  conversationId={target} messageId={message}>{tr("原消息")} <span aria-hidden="true">↗</span></WorkThreadLink>] as const] : [];
          }));
          const sources = deferredDetail || facts.length > 0 ? <>{deferredDetail}
            {facts.length > 0 && <WorkFacts facts={facts} rowOriginals={originals} displayedText={[str(obj(call.input).text), str(obj(call.input).message), str(obj(call.detail).text), str(call.output)]} />}
          </> : undefined;
          return <WorkTool key={item.item_id} itemRef={detailRef} call={call} workerTool={turn.scope === "worker"} observedAt={item.observed_at ?? undefined} timeline={Boolean(preview)}
            previewOnly={Boolean(item.detail_deferred)} offlineOmitted={offlineOmitted} truncated={truncated} originalBytes={originalBytes} expanded={expanded[itemKey] ?? false}
            onExpandedChange={open => expand(itemKey, open)} detailFooter={sources} childLink={link} originalLinks={[...originals.values()]} />;
        }
        if (item.detail_deferred && deferredDetail) return <li ref={detailRef} className="im-work-deferred-item" key={item.item_id}>
          {eventTime}<span>{str(p.text) || str(p.content) || str(p.summary) || item.kind}</span>{deferredDetail}
        </li>;
        if (item.kind === "control_result" && p.command === "compact") {
          const label = <><strong>{tr("上下文压缩")}</strong>{p.manual === true && <> · /compact</>}
            <span className={p.status === "failed" ? "im-work-error" : "im-work-muted"}> · {statusLabel(str(p.status) || "unknown")}</span></>;
          const error = str(p.error);
          const duration = typeof p.duration_ms === "number" ? formatWorkDuration(p.duration_ms) : "";
          const replaced = typeof p.replaced_tokens === "number" ? p.replaced_tokens.toLocaleString(i18n.language) : "";
          return <li ref={detailRef} className="im-work-compaction" key={item.item_id}>
            {eventTime}{error || duration || replaced ? <details>
              <summary>{label}</summary>
              {(duration || replaced) && <dl className="im-work-compaction-stats">
                {duration && <div><dt>{tr("耗时")}</dt><dd>{duration}</dd></div>}
                {replaced && <div><dt>{tr("移出上下文（估算）")}</dt><dd>{replaced} tok</dd></div>}
              </dl>}
              {error && <p className="im-work-error">{error}</p>}
            </details> : label}
          </li>;
        }
        if (item.kind === "permission") return <li ref={detailRef} key={item.item_id}>{eventTime}<WorkPermissionNotice request={p as unknown as PermissionRequest} agentId={agentId} online={Boolean(online)} turnStatus={turn.status} canManage={Boolean(canManage)} conversations={conversations} selfUserId={selfUserId} /></li>;
        if (["message", "message_delta", "text_delta", "assistant_message"].includes(item.kind)) {
          const originLabel = ["worker-report", "subagent-settled"].includes(str(p.source_kind)) ? "子执行返回"
            : p.source_kind === "agent-message" ? "Agent 消息"
            : p.source_kind === "dreaming-git-status" ? "校验修复反馈"
            : p.source_kind === "host_receipt" ? "结果回执"
            : (turn.scope === "worker" || isDreamingTurn(turn)) && p.role === "user" ? "任务输入"
            : (turn.scope === "worker" || isDreamingTurn(turn)) && p.role === "system" ? "系统消息" : "Agent 正文";
          const bodyText = str(p.text) || str(p.content) || str(p.delta);
          const source = str(linkUpdate?.payload.source_session_id || p.source_session_id);
          return <li ref={detailRef} className="im-work-body" key={item.item_id}>{eventTime}
            {str(p.reasoning_content) && <details open={expanded[itemKey] ?? false}
              onToggle={event => { if (event.target === event.currentTarget) expand(itemKey, event.currentTarget.open); }}>
              <summary>{tr("思考")}</summary><p className="whitespace-pre-wrap">{str(p.reasoning_content)}</p>
            </details>}
            {(bodyText || source) && <div className="im-work-assistant"><header className="im-work-message-head">
              <strong>{tr(originLabel)}</strong>
              {source && <button type="button" className="im-work-child-link" onClick={() => onChild(source)}>{tr("查看关联执行")}<span aria-hidden="true">↗</span></button>}
            </header><ReactMarkdown
              remarkPlugins={[remarkGfm, remarkStripBareUrlTrailingPunctuation]}
              urlTransform={(url) => (isDesktopClient() && url.startsWith("file://") ? url : defaultUrlTransform(url))}
              components={{
                a: ({ href, children, ...props }) =>
                  href?.startsWith("file://") ? (
                    <DesktopWorkspaceFileLink href={href}>{children}</DesktopWorkspaceFileLink>
                  ) : (
                    <TaskGraphLink href={href} {...props}>{children}</TaskGraphLink>
                  ),
              }}
            >{bodyText}</ReactMarkdown></div>}
            <WorkItemOmissionHint offlineOmitted={offlineOmitted} truncated={truncated} originalBytes={originalBytes} />
            {backgroundRows(p.background_returns, itemKey)}
          </li>;
        }
        if (["thinking", "thinking_delta", "reasoning"].includes(item.kind)) return <li ref={detailRef} key={item.item_id}>{eventTime}<details open={expanded[itemKey] ?? false} onToggle={event => { if (event.target === event.currentTarget) expand(itemKey,event.currentTarget.open); }}><summary>{tr("思考")}</summary><p className="whitespace-pre-wrap">{str(p.text) || str(p.content) || str(p.reasoning_content)}</p><WorkItemOmissionHint offlineOmitted={offlineOmitted} truncated={truncated} originalBytes={originalBytes} /></details></li>;
        if (item.kind === "cron_delivery" || item.kind === "cron_trigger") return <li ref={detailRef} key={item.item_id}>{eventTime}<SessionFacts items={[item]} /></li>;
        if (item.kind === "injection_consumed" && (str(p.source_session_id) || Array.isArray(p.background_returns) && p.background_returns.length > 0)) return <li ref={detailRef} key={item.item_id}>{eventTime}{str(p.source_session_id) && <WorkLink id={str(p.source_session_id)} label="查看关联执行" onChild={onChild} />}{backgroundRows(p.background_returns, itemKey)}</li>;
        if (item.kind === "background_return") return <li ref={detailRef} key={item.item_id}>{eventTime}{backgroundRows([p], itemKey)}</li>;
        if (item.kind === "injection_consumed" && Number(p.user_message_count) > 0) return <li ref={detailRef} className="im-work-assistant" key={item.item_id}>{eventTime}{tr("运行中收到补充输入")}</li>;
        if (item.kind === "recording_degraded") return <li ref={detailRef} className="im-work-callout" key={item.item_id}>{eventTime}{tr("工作记录存在缺口")}</li>;
        // Lifecycle/configuration events remain in the journal, not the user-facing trace.
        return null;
  };
  const dreaming = Boolean(preview && isDreamingTurn(turn));
  const title = dreaming ? dreamingTurnTitle(turn)
    : tr(turnTitle(separate ? {...turn, items} : turn));
  const usageOnly = turn.scope === "worker" && turn.status === "ended";
  const label = <span className={`im-work-status-label ${status}`}>{usageOnly ? tr("仅有轮次统计") : statusLabel(status)}</span>;
  const timing = <>
    <span>{turn.started_at ? new Date(turn.started_at).toLocaleTimeString(i18n.language, {hour12:false}) : tr("时间未报告")}{turn.finished_at ? ` — ${new Date(turn.finished_at).toLocaleTimeString(i18n.language, {hour12:false})}` : ""}</span>
    {(dreaming || usageOnly) && turn.tool_count === undefined ? <span>{tr("工具次数未报告")}</span>
      : (!separate || pages.data || typeof turn.tool_count === "number") && <span>{turn.tool_count ?? items.filter(item => item.kind === "tool").length}{turn.tool_count === undefined && cursor ? "+" : ""} {tr("次工具")}</span>}
  </>;
  const model = dreaming && turn.model_request_state === "none" ? tr("未发起模型请求") : turn.model_id || tr("模型未报告");
  const header = preview ? <>
    <div className="im-work-turn-title"><h3>{title}</h3>{label}{dreaming && nativeTrajectorySupported &&
      <button type="button" className="im-work-dreaming-link" onClick={() => onNative(turn.session_id)}>{tr("查看 Dreaming 轨迹")} <span aria-hidden="true">↗</span></button>}</div>
    <div className="im-work-turn-summary-meta">{timing}
      <details className="im-work-execution-id"><summary>{model}</summary><code>{turn.turn_id}</code></details>
      {dreaming && <span>{typeof turn.usage?.total_tokens === "number" ? `${turn.usage.total_tokens.toLocaleString(i18n.language)} tok`
        : tr(turn.model_request_state === "none" ? "无 token 消耗" : "Token 未报告")}</span>}
    </div>
  </> : <><strong>{title}</strong><div className="im-work-turn-summary-meta">{timing}{label}</div></>;
  const body = <div className="im-work-turn-body">
      {!preview && <div className="im-work-turn-meta"><code>{turn.turn_id}</code><span>{model}</span></div>}
      {turn.items_deferred && pages.isLoading && <p role="status">{tr("正在加载工作记录…")}</p>}
      <ul className="im-work-items">{items.map(item => item.detail_deferred ?
        <DeferredWorkItem key={item.item_id} item={item} target={target} agentId={agentId} visible={visible} linkRevision={item.execution_links_pending ? executionLinksRevision : 0}
          expanded={item.kind === "tool" && Boolean(str(item.payload.name)) && Boolean(expanded[`${key}:${item.item_id}`])}
          reveal={() => expand(`${key}:${item.item_id}`, true)} render={renderItem} /> : renderItem(item))}
        {showPhase && (retry ? renderRetry(retry, progress) : <li>
          {preview && <WorkEventTime value={new Date(progress.since_ms).toISOString()} />}
          <WorkPhase progress={progress} />
        </li>)}
      </ul>
      {stopTarget && <TurnStop key={stopTarget.segment_id} target={stopTarget} agentId={agentId} name={agentName || agentId}
        stoppedInHistory={items.some(item => item.kind === "retry_summary" && item.payload.segment_id === stopTarget.segment_id && item.payload.outcome === "interrupted")}
        close={() => setStopTarget(undefined)} refresh={refresh} />}
      {str(failure.message) && <p className="im-work-error">{str(failure.code) && `${str(failure.code)}: `}{str(failure.message)}</p>}
      <footer className="im-work-turn-footer">{(!dreaming || typeof turn.usage?.context_used === "number" && typeof turn.usage.output === "number") &&
        <Usage value={turn.usage} label="本轮统计" compact={Boolean(preview)} showCompactTotal={!dreaming} />}
        {typeof turn.elapsed_ms === "number" && <small>{preview ? `${tr("轮次耗时")} · ${formatWorkDuration(turn.elapsed_ms)}` : formatDuration(turn.elapsed_ms)}</small>}
      </footer>
      {separate && (changes.data?.next_cursor || changes.isError) && <button type="button" disabled={changes.isFetching} onClick={() => void changes.refetch()}>{tr(changes.isError ? "重试" : "加载更多更新")}</button>}
      {cursor && <button type="button" disabled={pages.isFetching} onClick={load}>{tr("加载更多过程")}</button>}{pages.error && <p role="alert">{pages.error.message}<button type="button" onClick={() => void pages.refetch()}>{tr("重试")}</button></p>}
    </div>;
  const id = turnElementId(turn.session_id, turn.turn_id);
  if (turn.origin === "context_compaction" && turn.items[0]) return <article id={id} ref={row} className="im-work-turn im-work-timeline-turn" aria-current={focusToken ? "location" : undefined}>
    <ul className="im-work-items">{renderItem(turn.items[0])}</ul>
  </article>;
  if (preview) return <article id={id} ref={row} tabIndex={-1} className="im-work-turn im-work-timeline-turn" aria-current={focusToken ? "location" : undefined}>
    <header>{header}</header>{body}
  </article>;
  return <details id={id} className="im-work-turn" open={expanded[key] ?? false}
    onToggle={event => { if (event.target === event.currentTarget) { expand(key, event.currentTarget.open); if (event.currentTarget.open && turn.items_deferred) setLoaded(true); } }}>
    <summary>{header}</summary>{body}
  </details>;
}

function DeferredWorkItem({item, target, agentId, visible, linkRevision, expanded, reveal, render}: {
  item: WorkItem; target: WorkItemTarget; agentId: string; visible: boolean; linkRevision: number; expanded: boolean;
  reveal(): void;
  render(item: WorkItem, detail?: ReactNode, ref?: Ref<HTMLLIElement>): ReactNode;
}) {
  const [opened, setOpened] = useState(false);
  const [inViewport, setInViewport] = useState(false);
  const started = useRef(false);
  const observer = useRef<IntersectionObserver | null>(null);
  const observe = useCallback((element: HTMLLIElement | null) => {
    observer.current?.disconnect();
    if (!element) return;
    observer.current = new IntersectionObserver(entries => {
      setInViewport(entries.some(entry => entry.isIntersecting));
    }, {root: element.closest(".im-agent-panel")});
    observer.current.observe(element);
  }, []);
  const detail = useQuery({
    queryKey: ["work-item-detail", agentId, workReads.items(target).path, item.item_id, item.revision, linkRevision],
    queryFn: ({signal}) => {
      started.current = true;
      return workRequest(workReads.item(target,item.item_id),signal);
    },
    enabled: visible && (opened || expanded) && (!started.current || inViewport),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
    retry: false,
  });
  if (detail.data && !workAccessLost(detail.error)) return render({...detail.data, payload: {
    ...detail.data.payload,
    ...(str(item.payload.child_session_id) && {child_session_id: item.payload.child_session_id}),
    ...(str(item.payload.source_session_id) && {source_session_id: item.payload.source_session_id}),
  }}, undefined, observe);
  return render(item, detail.isFetching ? <span role="status">{tr("正在加载原文…")}</span>
    : <button type="button" className="im-work-child-link" onClick={() => {
      if (opened || expanded) void detail.refetch();
      else {
        if (item.kind === "tool") reveal();
        setOpened(true);
      }
    }}>{tr(detail.isError ? "重试" : "加载原文")}</button>, observe);
}

function WorkFacts({facts, displayedText, rowOriginals}: {facts: unknown[]; displayedText: string[]; rowOriginals: ReadonlyMap<string, ReactNode>}) {
  const seen = new Set<string>();
  return <>{facts.map((raw, index) => {
    const fact = obj(raw);
    const target = str(fact.conversation_id) || str(fact.target);
    const message = str(fact.message_id);
    const text = str(fact.text) || str(fact.draft);
    const id = message ? JSON.stringify([fact.type, target, message]) : "";
    if (id && seen.has(id)) return null;
    if (id) seen.add(id);
    const refs = Array.isArray(fact.source_refs) ? fact.source_refs.map(obj) : [];
    return <div key={id || index} className="im-work-tool-fact">
      <p>{tr(fact.type === "draft_withheld" ? "原草稿 · 未发送" : fact.type === "dispatch_confirmed" ? "已确认派工" : "实际投递确认")}</p>
      {text && !displayedText.includes(text) && <pre className="chat-tool-call-pre">{text}</pre>}
      {target && !rowOriginals.has(JSON.stringify([target, message])) && <WorkThreadLink conversationId={target} messageId={message}>{tr(message ? "原消息" : "目标聊天")}</WorkThreadLink>}
      {refs.map((ref, i) => <WorkThreadLink key={i} conversationId={str(ref.conversation_id)} messageId={str(ref.message_id)}>{str(ref.name) || tr("新消息")}</WorkThreadLink>)}
    </div>;
  })}</>;
}
