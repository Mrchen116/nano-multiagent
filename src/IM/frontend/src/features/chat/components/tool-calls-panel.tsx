import { createContext, type ReactNode, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";

import { useTranslation } from "../../../i18n";
import { mergeToolCall } from "../chat-stream-reducer";
import type { BackgroundReturn, ChatProcessSummary, Message, ReplyProcessItem, ThinkingSegment, ToolCall } from "../chat-types";
import { ToolDetailBody } from "./tool-detail-renderers";
import {
  collapsedSummary,
  failTag,
  gateVerdict,
  isCallFailed,
  isNotExecuted,
  toolEmojiFor
} from "./tool-presentation";

export interface AvailableMessageIdsStore {
  getSnapshot(): ReadonlySet<string>;
  subscribe(listener: () => void): () => void;
}

/**
 * Lets expanded reply-process rows observe message availability without passing
 * a fresh `ReadonlySet` prop into every memoized `MessageBubble` on append/prepend.
 */
export const AvailableMessageIdsContext = createContext<AvailableMessageIdsStore | null>(null);

const noopSubscribe = () => () => {};

interface ToolCallsPanelProps {
  toolCalls: ToolCall[];
  // feat-439-M2: 整轮多段思考。与 toolCalls 按 seq merge 成一条「过程」时间线。
  thinking?: ThinkingSegment[];
  /** feat-517: terminal task returns are independent process items, not tools. */
  backgroundReturns?: BackgroundReturn[];
  replyProcess?: ReplyProcessItem[];
  summary?: ChatProcessSummary;
  historyDetail?: { key: readonly unknown[]; load: (signal: AbortSignal) => Promise<Message> };
  availableMessageIds?: ReadonlySet<string>;
  onNavigateMessage?: (messageId: string) => void;
}

// feat-414: 抽共享工具，供单工具行与气泡耗时复用（message-pane.tsx import 它）。
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `${m}m ${rem.toFixed(0)}s` : `${m}m`;
}
// feat-414 决策 4: totalDuration 求和已移除 —— 该聚合值等于各工具并发重叠之和，
// 并不等于 wall-clock 墙钟；气泡现在展示后端计算的真实墙钟（elapsed_ms）。

type ProcessItem =
  | { kind: "thinking"; segment: ThinkingSegment; key: string }
  | { kind: "tool"; call: ToolCall; key: string }
  | { kind: "reply-process"; value: ReplyProcessItem; key: string }
  | { kind: "background-return"; value: BackgroundReturn; key: string };

/**
 * feat-439-M2: 把整轮的思考段与工具调用按真实时序 merge 成一条流。
 *
 * 思考与工具共享一个 per-message 单调递增 `seq`（由 IM 按真实到达序赋予、全局唯一），
 * 故直接按 seq 升序合并即得真实时序。旧持久化工具行无 seq（此时必无思考），回退到列表
 * 序（用一个大偏移保证它们落在所有带 seq 项之后、彼此保持原顺序）。所有 sortKey 互不
 * 相同（seq 唯一 / 旧行 base+index 唯一），ES2019 Array.sort 又是稳定排序，无需额外
 * 平手键。
 */
function buildTimeline(
  toolCalls: ToolCall[],
  thinking: ThinkingSegment[],
  backgroundReturns: BackgroundReturn[],
  replyProcess: ReplyProcessItem[],
): ProcessItem[] {
  const items: { sortKey: number; item: ProcessItem }[] = [];
  for (const s of thinking) {
    items.push({ sortKey: s.seq, item: { kind: "thinking", segment: s, key: `think-${s.seq}` } });
  }
  const LEGACY_BASE = 1e9; // 无 seq 的历史行排到末尾，保持彼此原顺序
  let legacyIndex = 0;
  toolCalls.forEach((c) => {
    const sortKey = typeof c.seq === "number" ? c.seq : LEGACY_BASE + legacyIndex++;
    items.push({ sortKey, item: { kind: "tool", call: c, key: `tool-${c.id}` } });
  });
  backgroundReturns.forEach((value) => {
    const sortKey = typeof value.seq === "number" ? value.seq : LEGACY_BASE + legacyIndex++;
    items.push({
      sortKey,
      item: {
        kind: "background-return",
        value,
        key: `background-return-${value.task_id}`,
      },
    });
  });
  replyProcess.forEach(value => items.push({sortKey: value.seq ?? LEGACY_BASE + legacyIndex++, item: {kind: "reply-process", value, key: `reply-process-${value.item_id}`}}));
  return items.sort((a, b) => a.sortKey - b.sortKey).map((entry) => entry.item);
}

/**
 * Collapsible "process" timeline attached to an agent message (feat-439-M2, 升级自
 * feat-340 的工具折叠盘). The top button shows the tool count, the thinking-segment
 * count, and a "running" hint while any call is in flight; expanding reveals one row
 * per process item — thinking segments (💭) and tool calls interleaved by real
 * chronology. Each row has its own expand/collapse. 无思考的轮里只出现工具行，无 💭。
 *
 * Dark-theme styling with expand/collapse animation (im-components.jsx).
 */
export function ToolCallsPanel({
  toolCalls,
  thinking,
  backgroundReturns,
  replyProcess,
  summary,
  historyDetail,
  availableMessageIds,
  onNavigateMessage,
}: ToolCallsPanelProps) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const segments = thinking ?? [];
  const returns = backgroundReturns ?? [];
  const replies = replyProcess ?? [];
  const toolCount = summary?.tool_count ?? toolCalls.length;
  const thinkingCount = summary?.thinking_count ?? segments.length;
  const backgroundCount = summary?.background_return_count ?? returns.length;
  const anyRunning = summary?.has_running_tool ?? toolCalls.some((c) => c.status === "running");
  // feat-439-M2 fix: 长对话避免每次渲染重排过程项。
  const timeline = useMemo(
    () => buildTimeline(toolCalls, segments, returns, replies),
    [toolCalls, segments, returns, replies],
  );

  if (!toolCount && !thinkingCount && !backgroundCount && !timeline.length
      && !Object.values(summary?.reply_process_counts ?? {}).some(Boolean)) return null;

  // feat-434-M1: collapsed-state approval count suffix「K 次授权 · X 允许 · Y 拒绝」.
  // Audits "how many times the user approved" (bugfix-367 risk保住) without the old
  // resolved-card wall. Only non-zero segments render (prototype). Empty when no call
  // was user-decided.
  const allowCount = summary?.approval_allow_count ?? toolCalls.filter((c) => gateVerdict(c) === "allow").length;
  const denyCount = summary?.approval_deny_count ?? toolCalls.filter((c) => gateVerdict(c) === "deny").length;
  const approvalCount = allowCount + denyCount;

  return (
    <div className="chat-tool-calls">
      <button
        type="button"
        className={`chat-tool-calls-toggle ${expanded ? "chat-tool-calls-toggle--open" : ""}`}
        onClick={() => setExpanded((e) => !e)}
        aria-expanded={expanded}
      >
        <span className="chat-tool-calls-arrow">{expanded ? "▾" : "▸"}</span>
        <span className="chat-process-label">{t("chat.messagePane.process")}</span>
        {toolCount > 0 && (
          <>
            <span className="chat-tool-calls-sep">·</span>
            <span>
              {anyRunning ? (
                <span className="chat-tool-calls-running-wrap">
                  <span className="chat-tool-calls-pulse" />
                  {t("chat.messagePane.toolCount", { count: toolCount })} ·{" "}
                  {t("chat.messagePane.running")}
                </span>
              ) : (
                t("chat.messagePane.toolCount", { count: toolCount })
              )}
            </span>
          </>
        )}
        {thinkingCount > 0 && (
          <>
            <span className="chat-tool-calls-sep">·</span>
            <span className="chat-process-think-count">
              {t("chat.messagePane.thinkingCount", { count: thinkingCount })}
            </span>
          </>
        )}
        {(["draft", "revalidation", "segment_handoff"] as const).map(kind => {
          const count = summary ? summary.reply_process_counts[kind] ?? 0 : replies.filter(item => item.kind === kind).length;
          return count > 0 ? <span key={kind} className="chat-reply-process-count">
            <span className="chat-tool-calls-sep">·</span>{" "}
            {t(`chat.messagePane.replyProcessCount.${kind}`, {count})}
          </span> : null;
        })}
        {backgroundCount > 0 && (
          <>
            <span className="chat-tool-calls-sep">·</span>
            <span className="chat-process-background-count">
              {t("chat.messagePane.backgroundReturnCount", { count: backgroundCount })}
            </span>
          </>
        )}
        {approvalCount > 0 && (
          <span className="chat-tool-calls-approvals">
            <span className="chat-tool-calls-sep">·</span>
            <span className="chat-tool-calls-approval-seg">
              {t("chat.messagePane.toolApprovalCount", { count: approvalCount })}
            </span>
            {allowCount > 0 && (
              <>
                <span className="chat-tool-calls-sep">·</span>
                <span
                  className="chat-tool-calls-dot chat-tool-calls-dot--allow"
                  aria-hidden="true"
                />
                <span className="chat-tool-calls-approval-seg">
                  {t("chat.messagePane.toolApprovalAllow", { count: allowCount })}
                </span>
              </>
            )}
            {denyCount > 0 && (
              <>
                <span className="chat-tool-calls-sep">·</span>
                <span
                  className="chat-tool-calls-dot chat-tool-calls-dot--deny"
                  aria-hidden="true"
                />
                <span className="chat-tool-calls-approval-seg">
                  {t("chat.messagePane.toolApprovalDeny", { count: denyCount })}
                </span>
              </>
            )}
          </span>
        )}
      </button>

      {expanded && (
        <div className="chat-tool-calls-panel chat-tool-calls-panel--open">
          {historyDetail
            ? <HistoryProcessRows detail={historyDetail} summarized={Boolean(summary)} liveTimeline={timeline}
                toolCalls={toolCalls} thinking={segments} backgroundReturns={returns}
                replyProcess={replies} availableMessageIds={availableMessageIds} onNavigateMessage={onNavigateMessage} />
            : <ProcessRows timeline={timeline} availableMessageIds={availableMessageIds} onNavigateMessage={onNavigateMessage} />}
        </div>
      )}
    </div>
  );
}

type ProcessNavigation = Pick<ToolCallsPanelProps, 'availableMessageIds' | 'onNavigateMessage'>;

function ProcessRows({timeline, availableMessageIds, onNavigateMessage}: ProcessNavigation & {timeline: ProcessItem[]}) {
  return <ul className="chat-tool-calls-list">{timeline.map(item => {
    if (item.kind === "thinking") return <ThinkingRow key={item.key} segment={item.segment} />;
    if (item.kind === "tool") return <ToolCallRow key={item.key} call={item.call} />;
    if (item.kind === "reply-process") return <ReplyProcessRow key={item.key} value={item.value}
      availableMessageIds={availableMessageIds} onNavigateMessage={onNavigateMessage} />;
    return <BackgroundReturnRow key={item.key} value={item.value} />;
  })}</ul>;
}

function mergeProcessItems<T>(stored: T[] | undefined, live: T[] | undefined, key: (item: T) => string | number,
  merge = (_previous: T, next: T) => next): T[] {
  const byId = new Map(stored?.map(item => [key(item), item]));
  for (const item of live ?? []) {
    const id = key(item), previous = byId.get(id);
    byId.set(id, previous ? merge(previous, item) : item);
  }
  return [...byId.values()];
}

function HistoryProcessRows({detail, summarized, liveTimeline, toolCalls, thinking, backgroundReturns, replyProcess, ...navigation}:
  Pick<ToolCallsPanelProps, 'toolCalls' | 'thinking' | 'backgroundReturns' | 'replyProcess'> &
  ProcessNavigation & {detail: NonNullable<ToolCallsPanelProps['historyDetail']>; summarized: boolean; liveTimeline: ProcessItem[]}) {
  const { t } = useTranslation();
  const query = useQuery({
    queryKey: detail.key, queryFn: ({signal}) => detail.load(signal), enabled: summarized, staleTime: Infinity, retry: false
  });
  const stored = summarized ? query.data : undefined;
  const timeline = stored ? buildTimeline(
    mergeProcessItems(stored.tool_calls, toolCalls, item => item.id, (stored, live) =>
      stored.status !== "running" && live.status === "running" ? mergeToolCall(live, stored) : mergeToolCall(stored, live)),
    mergeProcessItems(stored.thinking, thinking, item => item.seq),
    mergeProcessItems(stored.background_returns, backgroundReturns, item => item.task_id),
    mergeProcessItems(stored.reply_process, replyProcess, item => item.item_id, (stored, live) =>
      stored.status !== "running" && live.status === "running" ? stored : live),
  ) : liveTimeline;
  return <>
    {timeline.length > 0 && <ProcessRows timeline={timeline} {...navigation} />}
    {summarized && query.isFetching && <p role="status">{t("common.loading")}</p>}
    {summarized && query.isError && !query.isFetching && <div role="alert">{t("chat.messagePane.processLoadError")}{" "}
      <button type="button" onClick={() => void query.refetch()}>{t("common.retry")}</button>
    </div>}
  </>;
}

function ReplyProcessRow({value, availableMessageIds, onNavigateMessage}: {
  value: ReplyProcessItem;
  availableMessageIds?: ReadonlySet<string>;
  onNavigateMessage?: (id: string) => void;
}) {
  const store = useContext(AvailableMessageIdsContext);
  const referencedIds = useMemo(() => {
    if (value.kind === "revalidation") {
      const ids = (value.source_messages ?? []).map(ref => ref.message_id);
      if (value.predecessor_message_id) ids.push(value.predecessor_message_id);
      return ids;
    }
    if (value.kind === "segment_handoff" && value.successor_message_id) {
      return [value.successor_message_id];
    }
    return [];
  }, [value]);
  // Return a primitive availability mask so unrelated appends/prepends do not re-render even expanded rows.
  const subscribedMask = useSyncExternalStore(
    availableMessageIds || !store || referencedIds.length === 0 ? noopSubscribe : store.subscribe,
    () => {
      if (availableMessageIds || !store || referencedIds.length === 0) return "";
      const ids = store.getSnapshot();
      let mask = "";
      for (const id of referencedIds) mask += ids.has(id) ? "1" : "0";
      return mask;
    },
  );
  const availabilityById = useMemo(() => {
    if (availableMessageIds) return availableMessageIds;
    const resolved = new Set<string>();
    referencedIds.forEach((id, index) => {
      if (subscribedMask[index] === "1") resolved.add(id);
    });
    return resolved;
  }, [availableMessageIds, referencedIds, subscribedMask]);
  const reference = (id: string, label: string) => availabilityById.has(id)
    ? <button type="button" className="chat-reply-process-reference" onClick={() => onNavigateMessage?.(id)}>{label}</button>
    : <span>{label} · 消息不可用</span>;
  return <li className="chat-reply-process-row">
    {value.kind === "draft" ? <details>
      <summary>原草稿 · 未发送</summary>
      <p>这是当时生成的草稿，不是正式回复。</p>
      <div className="chat-reply-process-draft">{value.text}</div>
    </details> : value.kind === "revalidation" ? <>
      <span>{value.status === "failed" ? "复核失败" : value.status === "stopped" ? "复核已停止" : value.status === "completed" ? "复核已结束" : "正在复核新消息"}</span>
      {(value.source_messages ?? []).map(ref => <div key={ref.message_id}>{reference(ref.message_id, `${ref.sender} · ${ref.timestamp}`)}</div>)}
      {value.predecessor_message_id && <div>{reference(value.predecessor_message_id, "查看上一段处理 ↑")}</div>}
    </> : <>
      <span>本段结束 · 转入后续处理</span>
      {value.successor_message_id && <div>{reference(value.successor_message_id, "查看后续处理 ↓")}</div>}
    </>}
  </li>;
}

function BackgroundReturnField({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <div className="chat-process-background-field">
      <span className="chat-process-background-key">{label}</span>
      <span className="chat-process-background-value">{value}</span>
    </div>
  );
}

export function BackgroundReturnRow({ value, expanded, onExpandedChange, detailFooter }: { value: BackgroundReturn; expanded?: boolean; onExpandedChange?: (open: boolean) => void; detailFooter?: ReactNode }) {
  const { t } = useTranslation();
  const [localOpen, setLocalOpen] = useState(false);
  const open = expanded ?? localOpen;
  const setOpen = (next: boolean) => { setLocalOpen(next); onExpandedChange?.(next); };
  const failed = value.status === "failed" || value.status === "killed";
  const stopped = value.status === "stopped";
  const statusColor = failed
    ? "oklch(0.55 0.15 25)"
    : stopped
      ? "oklch(0.65 0.14 75)"
      : "oklch(0.55 0.18 145)";
  const statusIcon = failed ? "✕" : stopped ? "■" : "●";
  const rowStatus = failed ? "failed" : stopped ? "stopped" : "completed";
  const sourceType = value.task_type === "workflow" ? "Workflow" : "Agent";
  const sourceIdentity = value.task_type === "workflow"
    ? value.workflow_run_id || value.description
    : value.agent_id || value.description;
  const statusLabel = t(`chat.messagePane.backgroundStatus.${value.status}`);

  return (
    <li className="chat-tool-call-item chat-process-item" data-testid="process-item">
      <button
        type="button"
        className={`chat-tool-call-row chat-process-background-row chat-tool-call-row--${rowStatus}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        data-testid="process-background-return-toggle"
      >
        <span className="chat-tool-call-status-icon" style={{ color: statusColor }}>
          {statusIcon}
        </span>
        <span className="chat-tool-call-name chat-process-background-name">
          <span aria-hidden="true">↳</span>{" "}
          {t("chat.messagePane.backgroundReturn")}
        </span>
        <span className="chat-tool-call-summary chat-process-background-summary">
          {sourceType} {sourceIdentity} · {statusLabel}
        </span>
        {typeof value.duration_ms === "number" && (
          <span className="chat-tool-call-duration">{formatDuration(value.duration_ms)}</span>
        )}
        <span className="chat-tool-call-arrow">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="chat-tool-call-body chat-tool-call-body--open">
          <div
            className="chat-tool-call-body-inner chat-process-background-body"
            data-testid="process-background-return-body"
          >
            <div className="chat-tool-call-section">
              <span className="chat-tool-call-section-label">
                {t("chat.messagePane.backgroundTaskLabel")}
              </span>
              <div className="chat-process-background-fields">
                <BackgroundReturnField label="description" value={value.description} />
                <BackgroundReturnField label="task_id" value={value.task_id} />
                <BackgroundReturnField label="agent_id" value={value.agent_id ?? ""} />
                <BackgroundReturnField
                  label="workflow_run_id"
                  value={value.workflow_run_id ?? ""}
                />
                <BackgroundReturnField label="status" value={value.status} />
                <BackgroundReturnField
                  label="duration_ms"
                  value={typeof value.duration_ms === "number" ? String(value.duration_ms) : ""}
                />
                <BackgroundReturnField
                  label="tool_use_count"
                  value={typeof value.tool_use_count === "number" ? String(value.tool_use_count) : ""}
                />
              </div>
            </div>
            {value.result && (
              <div className="chat-tool-call-section">
                <span className="chat-tool-call-section-label">
                  {t("chat.messagePane.backgroundRawResultLabel")}
                </span>
                <pre className="chat-tool-call-pre chat-process-background-raw">{value.result}</pre>
              </div>
            )}
            {value.error && (
              <div className="chat-tool-call-section">
                <span className="chat-tool-call-section-label">
                  {t("chat.messagePane.backgroundRawErrorLabel")}
                </span>
                <pre className="chat-tool-call-pre chat-process-background-error">{value.error}</pre>
              </div>
            )}
            {value.usage && (
              <div className="chat-tool-call-section">
                <span className="chat-tool-call-section-label">
                  {t("chat.messagePane.backgroundUsageLabel")}
                </span>
                <pre className="chat-tool-call-pre chat-process-background-raw">
                  {JSON.stringify(value.usage, null, 2)}
                </pre>
              </div>
            )}
            {(value.output_file || value.diagnostics || value.resume_hint) && (
              <div className="chat-tool-call-section">
                <span className="chat-tool-call-section-label">
                  {t("chat.messagePane.backgroundArtifactsLabel")}
                </span>
                <div className="chat-process-background-fields">
                  <BackgroundReturnField label="output_file" value={value.output_file ?? ""} />
                  <BackgroundReturnField label="diagnostics" value={value.diagnostics ?? ""} />
                  <BackgroundReturnField label="resume_hint" value={value.resume_hint ?? ""} />
                </div>
              </div>
            )}
            {detailFooter}
          </div>
        </div>
      )}
    </li>
  );
}

// feat-439-M2: 一段思考行。默认收起为一行 💭 + 首行摘要；点开展示完整思考内容
// （整段呈现、不逐字滚动——内核事件管线无 token 流式）。靛紫调与工具行（青色）区分。
function ThinkingRow({ segment }: { segment: ThinkingSegment }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const firstLine = segment.text.split("\n", 1)[0] ?? "";
  const summary = firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
  return (
    <li className="chat-tool-call-item chat-process-item" data-testid="process-item">
      <button
        type="button"
        className={`chat-tool-call-row chat-process-think-row ${open ? "chat-process-think-row--open" : ""}`}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        data-testid="process-thinking-toggle"
      >
        <span
          className="chat-tool-call-status-icon chat-process-think-icon"
          aria-hidden="true"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11a8 8 0 0 1-8 8H5l-3 3V11a9 9 0 0 1 19 0Z" /><path d="M7 10h10M7 14h6" /></svg>
        </span>
        <span className="chat-tool-call-name chat-process-think-name">
          {t("chat.messagePane.thinking")}
        </span>
        <span className="chat-tool-call-summary chat-process-think-summary">{summary}</span>
        <span className="chat-tool-call-arrow">{open ? "▾" : "▸"}</span>
      </button>
      {open && (
        <div className="chat-tool-call-body chat-tool-call-body--open">
          <div
            className="chat-tool-call-body-inner chat-process-think-body"
            data-testid="process-thinking-body"
          >
            {segment.text}
          </div>
        </div>
      )}
    </li>
  );
}

// bugfix-410-M2 (#97): map a sidecar reason to its i18n badge label key. Unknown
// reasons fall through to no badge (status icon alone) rather than rendering a raw code.
// bugfix-417-M3 R4 (decision 5): tool_timeout (工具自身 deadline) → "执行超时";
// stalled (watchdog liveness 收尸) → "已中断". The legacy timed_out/interrupted keys are
// kept for rows persisted before this change.
// feat-434-M1 (F5): "denied" left this map — denied now renders in the inline GATE
// region (gateVerdict, 决策 4), and ToolCallRow already excludes reason==="denied"
// from reasonKey. Keeping it here was a dead branch that could mislead future edits.
const REASON_LABEL_KEYS: Record<string, string> = {
  timed_out: "chat.messagePane.toolReasonTimedOut",
  tool_timeout: "chat.messagePane.toolReasonTimedOut",
  interrupted: "chat.messagePane.toolReasonInterrupted",
  stalled: "chat.messagePane.toolReasonInterrupted",
};

export function ToolCallRow({ call, expanded, onExpandedChange, detailFooter }: { call: ToolCall; expanded?: boolean; onExpandedChange?: (open: boolean) => void; detailFooter?: ReactNode }) {
  const { t } = useTranslation();
  const [localOpen, setLocalOpen] = useState(false);
  const open = expanded ?? localOpen;
  const setOpen = (value: boolean) => { setLocalOpen(value); onExpandedChange?.(value); };
  // Failure derives from isCallFailed (status OR detail.success===false), so
  // never-raising tools (memory/skill failures) also render red (Round-3 fix).
  const failed = isCallFailed(call);
  const sendState = call.name === "send_message" ? call.detail?.status : null;
  const unsent = sendState === "pending_revalidation" || sendState === "held_for_revalidation";
  const statusColor = unsent ? "oklch(0.55 0.03 180)" : failed
    ? "oklch(0.55 0.15 25)"
    : call.status === "running"
      ? "oklch(0.70 0.18 60)"
      : "oklch(0.55 0.18 145)";
  const statusIcon = unsent ? "○" : failed ? "✕" : call.status === "running" ? "◌" : "●";
  const rowStatus = failed ? "failed" : call.status;
  // feat-434-M1 决策 4: two orthogonal regions.
  // GATE region (贴名称右侧): 是否经用户授权. Reads gateVerdict (approval, 历史 denied
  // 回退). denied here suppresses the row-tail reason badge —「已拒绝」只印一次.
  const verdict = gateVerdict(call);
  // RESULT region (行尾): 执行结果. Non-denied reason badges (timeout/interrupted)
  // stay here; "denied" is excluded (REASON_BADGE_NAMES dropped it → key undefined).
  const reasonKey =
    call.reason && call.reason !== "denied" ? REASON_LABEL_KEYS[call.reason] : undefined;
  // 决策 4: emoji is name-keyed (visual only, generic fallback); summary text is
  // the presenter-produced `output`, not derived by name.
  const summary = collapsedSummary(call);
  const tag = failTag(call, t);
  const notExecuted = isNotExecuted(call);

  return (
    <li className="chat-tool-call-item chat-process-item" data-testid="process-item">
      <button
        type="button"
        className={`chat-tool-call-row chat-tool-call-row--${rowStatus}`}
        onClick={() => setOpen(!open)}
        aria-expanded={open}
      >
        <span className="chat-tool-call-status-icon" style={{ color: statusColor }}>
          {statusIcon}
        </span>
        <span className="chat-tool-call-name">
          <span className="chat-tool-call-emoji" aria-hidden="true">
            {toolEmojiFor(call)}
          </span>{" "}
          {call.name}
        </span>
        {verdict && (
          <span className={`chat-tool-call-gate chat-tool-call-gate--${verdict}`}>
            {verdict === "allow"
              ? t("chat.messagePane.toolGateAllowed")
              : verdict === "timed_out"
                ? t("chat.messagePane.toolGateTimedOut")
                : verdict === "cancelled"
                  ? t("chat.messagePane.toolGateCancelled")
                  : verdict === "unavailable"
                    ? t("chat.messagePane.toolGateUnavailable")
                    : t("chat.messagePane.toolGateDenied")}
          </span>
        )}
        {unsent && <span>{sendState === "pending_revalidation" ? "待发送" : "未发送"}</span>}
        {summary && <span className="chat-tool-call-summary">{summary}</span>}
        {reasonKey && (
          <span className="chat-tool-call-reason" style={{ color: "oklch(0.55 0.15 25)" }}>
            {t(reasonKey)}
          </span>
        )}
        {tag && <span className="chat-tool-call-fail-tag">{tag}</span>}
        {notExecuted ? (
          <span className="chat-tool-call-not-executed">
            {t("chat.messagePane.toolNotExecuted")}
          </span>
        ) : (
          typeof call.duration_ms === "number" && (
            <span className="chat-tool-call-duration">{formatDuration(call.duration_ms)}</span>
          )
        )}
        <span className="chat-tool-call-arrow">{open ? "▾" : "▸"}</span>
      </button>

      {open && (
        <div className="chat-tool-call-body chat-tool-call-body--open">
          <div className="chat-tool-call-body-inner">
            <ToolDetailBody call={call} />
            {detailFooter}
          </div>
        </div>
      )}
    </li>
  );
}
