import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Brain,
  CheckCircle2,
  ChevronRight,
  Cpu,
  Eye,
  FilePen,
  FileText,
  GitBranch,
  Globe,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  Terminal,
  WifiOff,
  Wrench,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { Link, useInRouterContext } from "react-router-dom";
import remarkGfm from "remark-gfm";

import { isDesktopClient } from "../../../desktop/desktop-context";
import { WorkspaceAgentContext } from "../../../desktop/use-desktop-local-agents";
import { DesktopWorkspaceFileLink, WorkspacePathActions } from "../../../desktop/workspace-path-actions";
import { useTranslation } from "../../../i18n";
import { remarkStripBareUrlTrailingPunctuation } from "../../navigation/in-app-im-link";
import { formatWorkerRuntimeName, type WorkItem, type WorkTurn } from "../../settings/agents/agent-work-api";
import { withVisibleReasoning } from "../../settings/agents/agent-work-presenters";
import { formatWorkDuration } from "../../settings/agents/agent-work-text";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import type { ToolCall } from "../chat-types";
import { ConversationToolCard } from "../components/conversation-tool-card";
import { ToolDetailBody } from "../components/tool-detail-renderers";
import type { ArtifactSource } from "./artifact-types";
import { useSidebarAgentWork } from "./sidebar-agent-work-stream";
import "./sidebar-agent-work.css";

type AgentWorkSource = Extract<ArtifactSource, { kind: "agent_work" }>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function formatClock(iso?: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
  } catch {
    return "";
  }
}

function turnTriggerLabel(turn: WorkTurn, zh: boolean): string {
  const trigger = rec(turn.trigger);
  const origin = typeof turn.origin === "string" ? turn.origin : str(rec(turn.origin).kind);
  const kind = str(trigger.kind) || origin;
  if (kind === "inbox") return zh ? "消息唤醒" : "Inbox wake";
  if (kind === "inbox-background") return zh ? "近况同步" : "Context sync";
  if (kind === "heartbeat") return "Heartbeat";
  if (turn.scope === "cron" || kind === "cron") return zh ? "定时任务" : "Cron";
  if (turn.scope === "workflow") return "Workflow";
  if (turn.scope === "worker") return zh ? "派工执行" : "Worker run";
  if (turn.scope === "subagent" || kind === "background_task") return zh ? "子执行" : "Subagent";
  if (kind === "human" || kind === "user") return zh ? "用户输入" : "User turn";
  return zh ? "执行轮次" : "Turn";
}

function turnStatusLabel(status: string, zh: boolean): string {
  const zhMap: Record<string, string> = {
    running: "运行中",
    waiting_permission: "等待授权",
    completed: "已完成",
    failed: "失败",
    partial: "部分完成",
    cancelled: "已取消",
    interrupted: "已中断",
    unknown: "状态未知",
    ended: "已结束",
  };
  const enMap: Record<string, string> = {
    running: "Running",
    waiting_permission: "Waiting approval",
    completed: "Completed",
    failed: "Failed",
    partial: "Partial",
    cancelled: "Cancelled",
    interrupted: "Interrupted",
    unknown: "Unknown",
    ended: "Ended",
  };
  return (zh ? zhMap : enMap)[status] ?? status;
}

function phaseLabel(phase: string | undefined, zh: boolean): string {
  if (!phase) return zh ? "执行中…" : "Working…";
  const zhMap: Record<string, string> = {
    preparing: "准备上下文…",
    waiting: "等待模型响应…",
    generating: "正在生成输出…",
    tool: "正在调用工具…",
    retrying: "正在重试请求…",
    unknown: "执行中…",
  };
  const enMap: Record<string, string> = {
    preparing: "Preparing context…",
    waiting: "Waiting for model…",
    generating: "Generating…",
    tool: "Running tool…",
    retrying: "Retrying…",
    unknown: "Working…",
  };
  return (zh ? zhMap : enMap)[phase] ?? (zh ? "执行中…" : "Working…");
}

function toolIconForName(name: string): ReactNode {
  const lower = name.toLowerCase();
  if (/(bash|shell|exec|command|terminal|pwsh|run_command)/.test(lower)) return <Terminal size={13} strokeWidth={2} />;
  if (/(read|view|cat|list|ls|notes|file_read)/.test(lower)) return <FileText size={13} strokeWidth={2} />;
  if (/(edit|write|patch|replace|filechange|file_write)/.test(lower)) return <FilePen size={13} strokeWidth={2} />;
  if (/(search|grep|find|glob|rg)/.test(lower)) return <Search size={13} strokeWidth={2} />;
  if (/(web|fetch|http|browser|url)/.test(lower)) return <Globe size={13} strokeWidth={2} />;
  if (/(delegate|subagent|agent|worker|spawn)/.test(lower)) return <GitBranch size={13} strokeWidth={2} />;
  if (/(send_message|inbox|conversations|threads|reply)/.test(lower)) return <MessageSquare size={13} strokeWidth={2} />;
  return <Wrench size={13} strokeWidth={2} />;
}

function summarizeToolCall(call: ToolCall, zh: boolean): { title: string; target: string } {
  const input = rec(call.input);
  const detail = rec(call.detail);
  const rawLabel = str((call as unknown as Record<string, unknown>).label);
  const name = call.name || "tool";

  if (name === "inbox") {
    const humanized =
      str(detail.target_name) ||
      str(detail.conversation_title) ||
      str(detail.chat_title) ||
      (rawLabel && !/^c_[a-z0-9]+$/i.test(rawLabel) ? rawLabel : "") ||
      str(input.target);
    return {
      title: input.action === "check" ? (zh ? "检查待读" : "Check inbox") : (zh ? "读取消息" : "Read inbox"),
      target: humanized,
    };
  }
  if (name === "send_message") {
    const target =
      str(detail.target_name) ||
      str(detail.conversation_title) ||
      str(detail.recipient_name) ||
      (rawLabel && !/^c_[a-z0-9]+$/i.test(rawLabel) ? rawLabel : "") ||
      str(input.target) ||
      str(input.to) ||
      str(input.agent_id);
    return { title: zh ? "发送消息" : "Send message", target };
  }
  if (name === "delegate_worker") {
    const action = str(input.action);
    const label =
      action === "start"
        ? zh ? "派工" : "Delegate"
        : action === "send"
          ? zh ? "补充派工" : "Update worker"
          : action === "stop"
            ? zh ? "停止派工" : "Stop worker"
            : name;
    return { title: label, target: str(input.label) || str(input.worker_id) };
  }

  const target =
    str(input.command) ||
    str(input.CommandLine) ||
    str(input.file_path) ||
    str(input.Path) ||
    str(input.path) ||
    str(input.query) ||
    str(input.url) ||
    str(input.toolSummary) ||
    str(input.description) ||
    str((call as unknown as Record<string, unknown>).label) ||
    str(call.output);
  const firstLine = target.split("\n", 1)[0]?.trim() ?? "";
  return { title: name, target: firstLine.slice(0, 120) };
}

function formatJsonBlock(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function SidebarToolRow({
  agentId,
  sessionId,
  turnId,
  item,
  zh,
  onOpenSubExecution,
  loadItemDetail,
}: {
  agentId: string;
  sessionId: string;
  turnId: string;
  item: WorkItem;
  zh: boolean;
  onOpenSubExecution(sessionId: string): void;
  loadItemDetail(
    target: { agent_id: string; session_id: string; turn_id: string },
    itemId: string,
    revision?: number,
  ): Promise<WorkItem | null>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [fullState, setFullState] = useState<{ revision: number | undefined; item: WorkItem } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  // Invalidate cached full detail whenever the item's revision advances or detail is no longer deferred.
  const validFullItem = item.detail_deferred && fullState && fullState.revision === item.revision ? fullState.item : null;
  const effective = validFullItem ?? item;
  const p = effective.payload;
  const call = {
    ...p,
    name: str(p.name) || str(p.tool_name) || "tool",
    input: p.input ?? p.arguments ?? {},
    output: p.output ?? p.summary ?? "",
  } as unknown as ToolCall;

  const { title, target } = summarizeToolCall(call, zh);
  const detail = rec(call.detail);
  const isError =
    call.status === "failed" ||
    Boolean(detail.error) ||
    detail.success === false ||
    call.approval === "user_deny" ||
    call.reason === "denied";
  const isRunning = call.status === "running";
  const durationText = typeof call.duration_ms === "number" ? formatWorkDuration(call.duration_ms) : "";
  const links =
    effective.execution_links && effective.execution_links.length > 0
      ? effective.execution_links
      : (item.execution_links ?? []);

  useEffect(() => {
    if (!expanded || !item.detail_deferred) return;
    if (fullState && fullState.revision === item.revision) return;
    let cancelled = false;
    setLoadingDetail(true);
    void loadItemDetail({ agent_id: agentId, session_id: sessionId, turn_id: turnId }, item.item_id, item.revision)
      .then(loaded => {
        if (!cancelled && loaded) {
          setFullState({ revision: item.revision, item: loaded });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, item.detail_deferred, item.revision, item.item_id, agentId, sessionId, turnId, fullState, loadItemDetail]);

  const handleToggle = () => {
    setExpanded(prev => !prev);
  };

  const outputPath = str(detail.output_file) || str(rec(call.input).file_path) || str(rec(call.input).path);

  return (
    <div
      className={`saw-tool-row${isRunning ? " is-running" : ""}${isError ? " is-error" : ""}${expanded ? " is-expanded" : ""}`}
      data-testid="sidebar-work-tool-row"
    >
      <div className="saw-tool-line">
        <button
          type="button"
          className="saw-tool-head"
          aria-expanded={expanded}
          onClick={handleToggle}
        >
          <ChevronRight size={13} className="saw-tool-chevron" aria-hidden="true" />
          <span className="saw-tool-icon" aria-hidden="true">
            {isRunning ? <LoaderCircle size={13} className="saw-spin" /> : toolIconForName(call.name)}
          </span>
          <span className="saw-tool-title">{title}</span>
          {target && <span className="saw-tool-target">{target}</span>}
          <span className="saw-tool-meta">
            {isRunning ? (
              <span className="saw-tool-state saw-tool-state--running">{zh ? "执行中" : "Running"}</span>
            ) : isError ? (
              <span className="saw-tool-state saw-tool-state--error">
                <XCircle size={12} aria-hidden="true" />
                {call.reason === "denied" ? (zh ? "已拒绝" : "Denied") : zh ? "失败" : "Failed"}
              </span>
            ) : (
              <span className="saw-tool-state saw-tool-state--done">
                {durationText || <CheckCircle2 size={12} aria-hidden="true" />}
              </span>
            )}
          </span>
        </button>
        {links.length > 0 && (
          <div className="saw-tool-links">
            {links.map(link => (
              <button
                key={`${link.session_id}:${link.turn_id ?? ""}`}
                type="button"
                className="saw-sub-exec-pill"
                onClick={() => onOpenSubExecution(link.session_id)}
              >
                <GitBranch size={11} aria-hidden="true" />
                <span>{link.title || (zh ? "查看子执行" : "View sub-execution")}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {expanded && (
        <div className="saw-tool-detail" data-testid="sidebar-work-tool-detail">
          {loadingDetail ? (
            <div className="saw-tool-detail-loading">
              <LoaderCircle size={13} className="saw-spin" aria-hidden="true" />
              <span>{zh ? "正在加载完整详情…" : "Loading full details…"}</span>
            </div>
          ) : (
            <>
              {Object.keys(rec(call.input)).length > 0 && (
                <div className="saw-tool-detail-block">
                  <div className="saw-tool-detail-label">{zh ? "参数" : "Input"}</div>
                  <pre className="saw-tool-detail-pre">{formatJsonBlock(call.input)}</pre>
                </div>
              )}
              <div className="saw-tool-detail-block">
                <div className="saw-tool-detail-label">{zh ? "结果" : "Output"}</div>
                {call.name === "inbox" ? (
                  <ConversationToolCard call={call} compact />
                ) : (
                  <ToolDetailBody
                    call={call}
                    renderResult={result => {
                      const rendered = formatJsonBlock(result);
                      return rendered ? <pre className="saw-tool-detail-pre">{rendered}</pre> : null;
                    }}
                  />
                )}
                {isDesktopClient() && outputPath && (
                  <div className="saw-tool-path-actions">
                    <WorkspacePathActions path={outputPath} />
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SidebarReasoningBlock({
  text,
  streaming = false,
  zh,
  onExpand,
}: {
  text: string;
  streaming?: boolean;
  zh: boolean;
  onExpand?(): void;
}) {
  const [open, setOpen] = useState(false);
  const preview = text.trim().split("\n", 1)[0]?.slice(0, 90) ?? "";

  return (
    <details
      className={`saw-reasoning${streaming ? " is-streaming" : ""}`}
      open={open}
      onToggle={event => {
        if (event.target === event.currentTarget) {
          const next = event.currentTarget.open;
          setOpen(next);
          if (next) onExpand?.();
        }
      }}
      data-testid="sidebar-work-reasoning"
    >
      <summary className="saw-reasoning-summary">
        <ChevronRight size={13} className="saw-reasoning-chevron" aria-hidden="true" />
        <Brain size={13} className="saw-reasoning-icon" aria-hidden="true" />
        <span className="saw-reasoning-label">
          {streaming ? (zh ? "正在思考…" : "Thinking…") : zh ? "思考过程" : "Thought process"}
        </span>
        {!open && preview && <span className="saw-reasoning-preview">{preview}</span>}
      </summary>
      <div className="saw-reasoning-body">{text}</div>
    </details>
  );
}

/** Hydrate large (>4 KiB) deferred message or reasoning items on demand so neither thinking nor long prose is lost. */
function SidebarDeferredTextItem({
  agentId,
  sessionId,
  turnId,
  item,
  mode,
  zh,
  onOpenSubExecution,
  loadItemDetail,
}: {
  agentId: string;
  sessionId: string;
  turnId: string;
  item: WorkItem;
  mode: "reasoning" | "message";
  zh: boolean;
  onOpenSubExecution(sessionId: string): void;
  loadItemDetail(
    target: { agent_id: string; session_id: string; turn_id: string },
    itemId: string,
    revision?: number,
  ): Promise<WorkItem | null>;
}) {
  const [fullState, setFullState] = useState<{ revision: number | undefined; item: WorkItem } | null>(null);
  const validFull = item.detail_deferred && fullState && fullState.revision === item.revision ? fullState.item : null;

  useEffect(() => {
    if (!item.detail_deferred || validFull) return;
    let cancelled = false;
    void loadItemDetail({ agent_id: agentId, session_id: sessionId, turn_id: turnId }, item.item_id, item.revision).then(
      loaded => {
        if (!cancelled && loaded) {
          setFullState({ revision: item.revision, item: loaded });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [agentId, sessionId, turnId, item.item_id, item.detail_deferred, item.revision, validFull, loadItemDetail]);

  const effective = validFull ?? item;
  const p = effective.payload;
  if (mode === "reasoning") {
    const content = str(p.text) || str(p.content) || str(p.reasoning_content);
    if (!content.trim() && !item.detail_deferred) return null;
    return <SidebarReasoningBlock text={content || (zh ? "正在加载思考内容…" : "Loading thought process…")} zh={zh} />;
  }
  const reasoning = str(p.reasoning_content).trim();
  const body = (str(p.text) || str(p.content) || str(p.delta)).trim();
  const sourceSession = str(p.source_session_id);
  if (!reasoning && !body && !sourceSession && !item.detail_deferred) return null;
  return (
    <div className="saw-message-block">
      {(reasoning || (!body && item.detail_deferred)) && (
        <SidebarReasoningBlock text={reasoning || (zh ? "正在加载思考内容…" : "Loading thought process…")} zh={zh} />
      )}
      {sourceSession && (
        <button type="button" className="saw-sub-exec-pill" onClick={() => onOpenSubExecution(sourceSession)}>
          <GitBranch size={11} aria-hidden="true" />
          <span>{zh ? "查看关联子执行" : "View linked execution"}</span>
        </button>
      )}
      {body && <SidebarMarkdown text={body} />}
    </div>
  );
}

function SidebarMarkdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <div className={`saw-prose${streaming ? " is-streaming" : ""}`} data-testid="sidebar-work-text">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkStripBareUrlTrailingPunctuation]}
        urlTransform={url => (isDesktopClient() && url.startsWith("file://") ? url : defaultUrlTransform(url))}
        components={{
          a: ({ href, children, ...props }) =>
            href?.startsWith("file://") ? (
              <DesktopWorkspaceFileLink href={href}>{children}</DesktopWorkspaceFileLink>
            ) : (
              <TaskGraphLink href={href} {...props}>
                {children}
              </TaskGraphLink>
            ),
        }}
      >
        {text}
      </ReactMarkdown>
      {streaming && <span className="saw-live-caret" aria-hidden="true" />}
    </div>
  );
}

export interface SidebarAgentWorkViewProps {
  source: AgentWorkSource;
  isDrawer?: boolean;
  onNavigateFullWork?(): void;
}

/** T3 Code–style strictly read-only multi-harness live Work stream inside the right chat sidebar. */
export function SidebarAgentWorkView({
  source,
  isDrawer = false,
  onNavigateFullWork,
}: SidebarAgentWorkViewProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const inRouter = useInRouterContext();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const [showJumpBottom, setShowJumpBottom] = useState(false);

  const {
    transport,
    loading,
    view,
    activeSessionId,
    activeSession,
    isSubExecution,
    turns,
    hasEarlier,
    loadingEarlier,
    liveStream,
    error,
    isWorking,
    refresh,
    loadEarlier,
    openSubExecution,
    backToParentExecution,
    backToMainExecution,
    loadItemDetail,
  } = useSidebarAgentWork({
    agentId: source.agentId,
    initialSessionId: source.sessionId,
  });

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setShowJumpBottom(false);
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= 48;
    pinnedRef.current = nearBottom;
    setShowJumpBottom(!nearBottom);
  }, []);

  // Auto-follow bottom only when user is already pinned near the tail.
  const latestItemSignature = useMemo(() => {
    const lastTurn = turns.at(-1);
    const lastItem = lastTurn?.items.at(-1);
    return `${turns.length}:${lastTurn?.turn_id ?? ""}:${lastTurn?.status ?? ""}:${lastTurn?.items.length ?? 0}:${lastItem?.revision ?? ""}:${liveStream?.text.length ?? 0}:${liveStream?.reasoning.length ?? 0}`;
  }, [turns, liveStream]);

  useEffect(() => {
    if (pinnedRef.current) {
      scrollToBottom(false);
    }
  }, [latestItemSignature, activeSessionId, scrollToBottom]);

  const fullWorkHref = useMemo(() => {
    if (isSubExecution && activeSessionId) {
      return `/settings/agents/${encodeURIComponent(source.agentId)}?view=work&work_session=${encodeURIComponent(activeSessionId)}`;
    }
    return source.workHref || `/settings/agents/${encodeURIComponent(source.agentId)}?view=work`;
  }, [activeSessionId, isSubExecution, source.agentId, source.workHref]);

  const runtimeLabel = formatWorkerRuntimeName(
    activeSession?.runtime ?? view?.main_runtime,
    activeSession?.runtime_display_name ?? view?.main_runtime_display_name,
  );
  const isOffline = view?.node_connection_state === "offline";
  const isDisabled = Boolean(view?.lifecycle_disabled);
  const isStopping = Boolean(view?.lifecycle_stopping);
  const isDegraded = view?.health?.state === "degraded";

  const statusText = isDisabled
    ? zh ? "已停用" : "Disabled"
    : isStopping
      ? zh ? "正在停用…" : "Stopping…"
      : isOffline
        ? zh ? "节点离线" : "Node offline"
        : isDegraded
          ? zh ? "运行异常" : "Degraded"
          : isWorking
            ? phaseLabel(view?.progress?.phase, zh)
            : zh ? "空闲" : "Idle";

  return (
    <WorkspaceAgentContext.Provider value={source.agentId}>
      <div className="saw-root" data-testid="sidebar-agent-work" data-transport={transport}>
        <header className="saw-header">
          <div className="saw-header-identity">
            <span
              className={`saw-status-dot${isWorking && !isOffline ? " is-working" : isOffline || isDegraded ? " is-warn" : ""}`}
              aria-hidden="true"
            />
            <span className="saw-agent-name" title={source.agentName}>
              {source.agentName}
            </span>
            {runtimeLabel && <span className="saw-pill saw-pill--runtime">{runtimeLabel}</span>}
            {transport === "local_direct" && (
              <span className="saw-pill saw-pill--local" data-testid="sidebar-work-local-badge">
                <Cpu size={11} aria-hidden="true" />
                {zh ? "本机直连" : "Local direct"}
              </span>
            )}
          </div>
          <div className="saw-header-actions">
            <button
              type="button"
              className="saw-icon-btn"
              onClick={refresh}
              aria-label={zh ? "刷新工作记录" : "Refresh work records"}
              title={zh ? "刷新" : "Refresh"}
            >
              <RefreshCw size={14} strokeWidth={1.9} />
            </button>
            {inRouter ? (
              <Link
                to={fullWorkHref}
                className="saw-full-link"
                data-testid="sidebar-work-open-full"
                onClick={() => onNavigateFullWork?.()}
              >
                <span>{zh ? "完整工作记录" : "Full work"}</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </Link>
            ) : (
              <a href={fullWorkHref} className="saw-full-link" data-testid="sidebar-work-open-full">
                <span>{zh ? "完整工作记录" : "Full work"}</span>
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            )}
          </div>
        </header>

        {isSubExecution && (
          <div className="saw-breadcrumb" data-testid="sidebar-work-sub-breadcrumb">
            <button type="button" className="saw-back-btn" onClick={backToParentExecution}>
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{zh ? "返回上级" : "Back"}</span>
            </button>
            <span className="saw-breadcrumb-title" title={activeSession?.title || activeSessionId || ""}>
              {activeSession?.title || activeSessionId}
            </span>
            <button type="button" className="saw-back-main-btn" onClick={backToMainExecution}>
              {zh ? "主执行" : "Main"}
            </button>
          </div>
        )}

        {(isOffline || isDegraded) && (
          <div className="saw-banner saw-banner--warn" role="status">
            <WifiOff size={13} aria-hidden="true" />
            <span>
              {isOffline
                ? zh ? "所在节点当前离线，仅展示已同步记录。" : "Node is offline; showing recorded steps."
                : zh ? "该助手当前存在运行异常，请检查最新失败步骤。" : "Agent reported a runtime issue."}
            </span>
          </div>
        )}

        <div
          ref={scrollRef}
          className="saw-stream"
          role="log"
          aria-live="polite"
          aria-label={zh ? `${source.agentName} 只读工作流` : `${source.agentName} read-only work stream`}
          onScroll={handleScroll}
        >
          {loading && !view && !error && (
            <div className="saw-center-state" role="status">
              <LoaderCircle size={18} className="saw-spin" aria-hidden="true" />
              <span>{zh ? "正在连接工作流…" : "Connecting to work stream…"}</span>
            </div>
          )}

          {error && !view && (
            <div className="saw-center-state saw-center-state--error" role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <p>{error.message}</p>
              {error.kind === "network" && (
                <button type="button" className="saw-retry-btn" onClick={refresh}>
                  {zh ? "重试" : "Retry"}
                </button>
              )}
            </div>
          )}

          {error && view && (
            <div className="saw-banner saw-banner--error" role="alert">
              <AlertCircle size={13} aria-hidden="true" />
              <span>{error.message}</span>
            </div>
          )}

          {!loading && !error && view && turns.length === 0 && !liveStream?.active && (
            <div className="saw-center-state" data-testid="sidebar-work-empty">
              <Eye size={20} strokeWidth={1.6} aria-hidden="true" />
              <p className="saw-empty-title">{zh ? "暂时还没有工作记录" : "No work activity yet"}</p>
              <p className="saw-empty-sub">
                {isDrawer
                  ? zh
                    ? "在聊天中发消息后，这里的思考、工具调用与中间文字会实时呈现。"
                    : "Send a message in chat to watch thinking, tool calls, and output appear live here."
                  : zh
                    ? "在左侧聊天中发消息后，这里的思考、工具调用与中间文字会实时呈现。"
                    : "Send a message in chat on the left to watch thinking, tool calls, and output appear live here."}
              </p>
            </div>
          )}

          {hasEarlier && (
            <div className="saw-load-earlier-wrap">
              <button
                type="button"
                className="saw-load-earlier-btn"
                disabled={loadingEarlier}
                onClick={() => void loadEarlier()}
              >
                {loadingEarlier
                  ? zh ? "正在加载更早轮次…" : "Loading earlier turns…"
                  : zh ? "加载更早轮次" : "Load earlier turns"}
              </button>
            </div>
          )}

          {turns.map(turn => {
            const visibleItems = withVisibleReasoning(turn.items);
            const clock = formatClock(turn.started_at ?? turn.finished_at);
            const elapsed = typeof turn.elapsed_ms === "number" ? formatWorkDuration(turn.elapsed_ms) : "";
            const turnIsRunning = turn.status === "running" || turn.status === "waiting_permission";
            return (
              <section
                key={`${turn.session_id}:${turn.turn_id}`}
                className={`saw-turn${turnIsRunning ? " is-running" : ""}`}
                data-testid="sidebar-work-turn"
              >
                <div className="saw-turn-header">
                  <span className="saw-turn-trigger">{turnTriggerLabel(turn, zh)}</span>
                  {clock && <time className="saw-turn-time">{clock}</time>}
                  {turn.model_id && <span className="saw-turn-model">{turn.model_id}</span>}
                  <span className={`saw-turn-status saw-turn-status--${turn.status}`}>
                    {turnIsRunning && <LoaderCircle size={11} className="saw-spin" aria-hidden="true" />}
                    {turnStatusLabel(turn.status, zh)}
                    {elapsed ? ` · ${elapsed}` : ""}
                  </span>
                </div>

                <div className="saw-turn-items">
                  {visibleItems.map(item => {
                    const p = item.payload;
                    if (item.kind === "tool" && (str(p.name) || str(p.tool_name))) {
                      return (
                        <SidebarToolRow
                          key={item.item_id}
                          agentId={source.agentId}
                          sessionId={turn.session_id}
                          turnId={turn.turn_id}
                          item={item}
                          zh={zh}
                          onOpenSubExecution={openSubExecution}
                          loadItemDetail={loadItemDetail}
                        />
                      );
                    }
                    if (["thinking", "thinking_delta", "reasoning"].includes(item.kind)) {
                      return (
                        <SidebarDeferredTextItem
                          key={item.item_id}
                          agentId={source.agentId}
                          sessionId={turn.session_id}
                          turnId={turn.turn_id}
                          item={item}
                          mode="reasoning"
                          zh={zh}
                          onOpenSubExecution={openSubExecution}
                          loadItemDetail={loadItemDetail}
                        />
                      );
                    }
                    if (["message", "message_delta", "text_delta", "assistant_message"].includes(item.kind)) {
                      return (
                        <SidebarDeferredTextItem
                          key={item.item_id}
                          agentId={source.agentId}
                          sessionId={turn.session_id}
                          turnId={turn.turn_id}
                          item={item}
                          mode="message"
                          zh={zh}
                          onOpenSubExecution={openSubExecution}
                          loadItemDetail={loadItemDetail}
                        />
                      );
                    }
                    if (item.kind === "permission") {
                      const toolName = str(p.tool_name) || str(p.name) || (zh ? "工具授权" : "Tool approval");
                      const status = str(p.status);
                      return (
                        <div key={item.item_id} className="saw-readonly-notice" data-testid="sidebar-work-permission-readonly">
                          <AlertCircle size={13} aria-hidden="true" />
                          <span>
                            {status === "pending"
                              ? zh
                                ? `等待聊天内审批：${toolName}（${isDrawer ? "请返回聊天处理" : "请在左侧聊天处理"}）`
                                : `Awaiting approval in chat: ${toolName}`
                              : zh
                                ? `审批记录：${toolName}（已处理）`
                                : `Approval recorded: ${toolName}`}
                          </span>
                        </div>
                      );
                    }
                    if (item.kind === "control_result" && p.command === "compact") {
                      return (
                        <div key={item.item_id} className="saw-readonly-notice">
                          <span>{zh ? "已完成上下文压缩" : "Context compacted"}</span>
                        </div>
                      );
                    }
                    return null;
                  })}

                  {turn.error != null && (
                    <div className="saw-turn-error" role="alert">
                      <XCircle size={13} aria-hidden="true" />
                      <span>{typeof turn.error === "string" ? turn.error : str(rec(turn.error).message) || formatJsonBlock(turn.error)}</span>
                    </div>
                  )}
                </div>
              </section>
            );
          })}

          {liveStream && (liveStream.active || liveStream.text || liveStream.reasoning) && (
            <div className="saw-live-tail" data-testid="sidebar-work-live-stream">
              {liveStream.reasoning && <SidebarReasoningBlock text={liveStream.reasoning} streaming={liveStream.active} zh={zh} />}
              {liveStream.text && <SidebarMarkdown text={liveStream.text} streaming={liveStream.active} />}
            </div>
          )}

          {showJumpBottom && (
            <button
              type="button"
              className="saw-jump-bottom"
              data-testid="sidebar-work-jump-bottom"
              onClick={() => scrollToBottom(true)}
            >
              <ArrowDown size={13} aria-hidden="true" />
              <span>{zh ? "回到底部" : "Jump to latest"}</span>
            </button>
          )}
        </div>

        <footer className="saw-footer" data-testid="sidebar-work-readonly-footer">
          <span className="saw-footer-status">
            {isWorking && !isOffline && <LoaderCircle size={12} className="saw-spin" aria-hidden="true" />}
            <span>{statusText}</span>
          </span>
          <span className="saw-footer-hint">
            <Eye size={12} aria-hidden="true" />
            <span>
              {isDrawer
                ? zh ? "只读工作流 · 返回聊天发言" : "Read-only · Reply in chat"
                : zh ? "只读工作流 · 请在左侧聊天发言" : "Read-only · Reply in chat on the left"}
            </span>
          </span>
        </footer>
      </div>
    </WorkspaceAgentContext.Provider>
  );
}
