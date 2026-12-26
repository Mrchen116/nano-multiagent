import { createPortal } from "react-dom";
import { workHttp, type WorkStopTarget } from "@nano/product-contracts/im-work-http";
import { useQueryClient } from "@tanstack/react-query";
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowUpRight,
  Brain,
  ChevronDown,
  ChevronRight,
  Cpu,
  Eye,
  FilePen,
  FileText,
  GitBranch,
  Globe,
  Hammer,
  LoaderCircle,
  MessageSquare,
  RefreshCw,
  Search,
  Square,
  Terminal,
  WifiOff,
  Wrench,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import { Link, useInRouterContext } from "react-router-dom";
import remarkGfm from "remark-gfm";

import { isDesktopClient } from "../../../desktop/desktop-context";
import { WorkspaceAgentContext } from "../../../desktop/use-desktop-local-agents";
import { DesktopWorkspaceFileLink, WorkspacePathLink } from "../../../desktop/workspace-path-actions";
import { i18n, useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import { useAuthStore } from "../../auth/auth-store";
import { remarkStripBareUrlTrailingPunctuation } from "../../navigation/in-app-im-link";
import {
  formatWorkerRuntimeName,
  workRequest,
  WorkRequestError,
  type WorkItem,
  type WorkTurn,
} from "../../settings/agents/agent-work-api";
import { WorkNavigationContext } from "../components/work-thread-link";
import { WorkItemOmissionHint, dreamingTurnTitle, isDreamingTurn, withVisibleReasoning } from "../../settings/agents/agent-work-presenters";
import { tr } from "../../settings/agents/agent-work-text";
import { TaskGraphLink } from "../../tasks/task-graph-link";
import type { Conversation, ToolCall } from "../chat-types";
import { ConversationToolCard } from "../components/conversation-tool-card";
import { ToolDetailBody } from "../components/tool-detail-renderers";
import type { ArtifactSource } from "./artifact-types";
import { useSidebarAgentWork } from "./sidebar-agent-work-stream";
import "./sidebar-agent-work.css";

type AgentWorkSource = Extract<ArtifactSource, { kind: "agent_work" }>;

const str = (v: unknown): string => (typeof v === "string" ? v : "");
const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function formatDayDividerLabel(iso: string | null | undefined, zh: boolean): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (sameDay(date, now)) return zh ? "今天" : "Today";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (sameDay(date, yesterday)) return zh ? "昨天" : "Yesterday";
  if (date.getFullYear() === now.getFullYear()) {
    return zh
      ? `${date.getMonth() + 1}月${date.getDate()}日`
      : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
  return zh
    ? `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`
    : date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

function dayKeyForTurn(turn: WorkTurn): string {
  const iso = turn.started_at ?? turn.finished_at;
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

function formatWorkedDuration(ms: number | undefined | null, zh: boolean): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return zh ? "不到 1 秒" : "< 1s";
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return zh ? `${totalSec} 秒` : `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  const remSec = totalSec % 60;
  if (totalMin < 60) {
    if (remSec === 0) return zh ? `${totalMin} 分钟` : `${totalMin}m`;
    return zh ? `${totalMin} 分 ${remSec} 秒` : `${totalMin}m ${remSec}s`;
  }
  const hrs = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  return remMin === 0
    ? zh ? `${hrs} 小时` : `${hrs}h`
    : zh ? `${hrs} 小时 ${remMin} 分` : `${hrs}h ${remMin}m`;
}

function turnStatusSuffix(status: string, zh: boolean): string {
  if (status === "failed") return zh ? "失败" : "Failed";
  if (status === "cancelled") return zh ? "已取消" : "Cancelled";
  if (status === "interrupted") return zh ? "已中断" : "Interrupted";
  if (status === "partial") return zh ? "部分完成" : "Partial";
  if (status === "waiting_permission") return zh ? "等待授权" : "Waiting approval";
  return "";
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

function isCommandTool(name: string): boolean {
  return /(bash|shell|exec|command|terminal|pwsh|run_command)/i.test(name);
}

function isReadTool(name: string): boolean {
  return /(^inbox$|read|view|cat|list|ls|notes|conversations|threads|search|grep|find|glob|rg)/i.test(name);
}

function formatCompactToolDuration(ms: number | undefined | null): string {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec >= 10 ? sec.toFixed(0) : sec.toFixed(1)}s`;
  const mins = Math.floor(sec / 60);
  const remSec = Math.round(sec % 60);
  return remSec === 0 ? `${mins}m` : `${mins}m ${remSec}s`;
}

function isEditTool(name: string): boolean {
  if (/todo_write|task_graph/i.test(name)) return false;
  return /(edit|write|patch|replace|filechange|file_write)/i.test(name);
}

function isDelegateTool(name: string): boolean {
  return /(delegate|subagent|^agent$|worker|spawn)/i.test(name);
}

function toolIconForName(name: string): ReactNode {
  const lower = name.toLowerCase();
  if (isCommandTool(lower)) return <Terminal size={13} strokeWidth={1.9} />;
  if (/(send_message|inbox|conversations|threads|reply)/.test(lower)) return <MessageSquare size={13} strokeWidth={1.9} />;
  if (/(edit|write|patch|replace|filechange|file_write)/.test(lower)) return <FilePen size={13} strokeWidth={1.9} />;
  if (/(search|grep|find|glob|rg)/.test(lower)) return <Search size={13} strokeWidth={1.9} />;
  if (/(read|view|cat|list|ls|notes|file_read)/.test(lower)) return <FileText size={13} strokeWidth={1.9} />;
  if (/(web|fetch|http|browser|url)/.test(lower)) return <Globe size={13} strokeWidth={1.9} />;
  if (isDelegateTool(lower)) return <GitBranch size={13} strokeWidth={1.9} />;
  return <Wrench size={13} strokeWidth={1.9} />;
}

function resolveTargetName(
  rawId: string,
  names: Record<string, string>,
  people: Record<string, string>,
  detailName: string,
  zh: boolean,
): string {
  if (!rawId) return detailName;
  const colonIdx = rawId.startsWith("external:") ? -1 : rawId.indexOf(":");
  const baseId = colonIdx > 0 ? rawId.slice(0, colonIdx) : rawId;
  const resolved = names[baseId] || people[baseId] || detailName || baseId;
  if (colonIdx > 0 && resolved !== baseId) {
    return `${resolved} · ${zh ? "话题" : "Thread"}`;
  }
  return resolved;
}

function summarizeToolRow(
  call: ToolCall,
  names: Record<string, string>,
  people: Record<string, string>,
  zh: boolean,
): { primary: string; secondary: string; monoPrimary: boolean } {
  const input = rec(call.input);
  const detail = rec(call.detail);
  const rawLabel = str((call as unknown as Record<string, unknown>).label);
  const name = call.name || "tool";
  const detailName =
    str(detail.target_name) ||
    str(detail.conversation_title) ||
    str(detail.chat_title) ||
    str(detail.recipient_name) ||
    (rawLabel && !/^c_[a-z0-9]+$/i.test(rawLabel) ? rawLabel : "");

  if (name === "inbox") {
    const rawTarget = str(input.target) || str(detail.target);
    const target = resolveTargetName(rawTarget, names, people, detailName, zh);
    const actionLabel = input.action === "check" ? (zh ? "检查待读" : "Check inbox") : (zh ? "读取消息" : "Read messages");
    return { primary: actionLabel, secondary: target, monoPrimary: false };
  }
  if (name === "read_messages" || name === "conversations" || name === "threads") {
    const rawTarget = str(input.target) || str(input.conversation_id) || str(detail.target);
    const target = resolveTargetName(rawTarget, names, people, detailName, zh) || str(input.query);
    const actionLabel =
      name === "conversations"
        ? input.action === "list"
          ? zh ? "查找聊天" : "Find chats"
          : zh ? "查看聊天" : "View chat"
        : name === "threads"
          ? zh ? "查看话题" : "View thread"
          : zh ? "读取消息" : "Read messages";
    return { primary: actionLabel, secondary: target, monoPrimary: false };
  }
  if (name === "send_message") {
    const rawTarget = str(input.target) || str(input.to) || str(input.agent_id) || str(detail.target);
    const target = resolveTargetName(rawTarget, names, people, detailName, zh);
    return { primary: zh ? "发送消息" : "Send message", secondary: target, monoPrimary: false };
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
    return { primary: label, secondary: str(input.label) || str(input.worker_id), monoPrimary: false };
  }

  if (name === "todo_write") {
    return { primary: zh ? "更新计划" : "Update plan", secondary: str(input.toolSummary) || "", monoPrimary: false };
  }
  if (isCommandTool(name)) {
    const cmd = (str(input.command) || str(input.CommandLine) || str(input.cmd) || str(input.toolSummary)).split("\n", 1)[0]?.trim() ?? "";
    if (cmd) return { primary: cmd.slice(0, 140), secondary: "", monoPrimary: true };
  }

  const filePath = str(input.file_path) || str(input.Path) || str(input.path);
  if (filePath && (isReadTool(name) || isEditTool(name))) {
    const verb = isEditTool(name) ? (zh ? "修改" : "Edit") : (zh ? "读取" : "Read");
    return { primary: verb, secondary: filePath.slice(0, 120), monoPrimary: false };
  }

  const target =
    str(input.toolSummary) ||
    str(input.query) ||
    str(input.url) ||
    str(input.description) ||
    filePath ||
    rawLabel ||
    str(call.output);
  const firstLine = target.split("\n", 1)[0]?.trim() ?? "";
  return { primary: name, secondary: firstLine.slice(0, 120), monoPrimary: false };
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

function formatCompactKvValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const text = JSON.stringify(value);
    return text.length > 160 ? `${text.slice(0, 157)}…` : text;
  } catch {
    return String(value);
  }
}

type RenderUnit =
  | { kind: "tool"; key: string; item: WorkItem }
  | { kind: "reasoning"; key: string; item?: WorkItem; text: string; deferred?: boolean }
  | { kind: "notice"; key: string; item: WorkItem }
  | { kind: "prose"; key: string; item?: WorkItem; text: string; sourceSession?: string; deferred?: boolean };

type TurnSegment =
  | { kind: "activity_group"; key: string; units: Exclude<RenderUnit, { kind: "prose" }>[] }
  | { kind: "prose"; key: string; unit: Extract<RenderUnit, { kind: "prose" }> };

function dreamingStatusLabel(status: string): string {
  return tr(
    {
      running: "运行中",
      waiting_permission: "等待授权",
      completed: "已完成",
      failed: "失败",
      partial: "部分完成",
      cancelled: "已取消",
      interrupted: "已中断",
      unknown: "状态未知",
      idle: "空闲",
    }[status] ?? status,
  );
}

function buildTurnSegments(items: WorkItem[], dreaming = false): {
  workSegments: TurnSegment[];
  finalProse: Extract<RenderUnit, { kind: "prose" }> | null;
  allActivityUnits: Exclude<RenderUnit, { kind: "prose" }>[];
} {
  const units: RenderUnit[] = [];
  for (const item of items) {
    const p = item.payload;
    if (item.kind === "tool" && (str(p.name) || str(p.tool_name))) {
      units.push({ kind: "tool", key: item.item_id, item });
      continue;
    }
    if (["thinking", "thinking_delta", "reasoning"].includes(item.kind)) {
      const text = str(p.text) || str(p.content) || str(p.reasoning_content);
      if (text.trim() || item.detail_deferred || item.offline_detail_omitted || p.truncated === true) {
        units.push({ kind: "reasoning", key: item.item_id, item, text, deferred: Boolean(item.detail_deferred && !item.offline_detail_omitted) });
      }
      continue;
    }
    if (["message", "message_delta", "text_delta", "assistant_message"].includes(item.kind)) {
      const reasoning = str(p.reasoning_content).trim();
      const body = (str(p.text) || str(p.content) || str(p.delta)).trim();
      const sourceSession = str(p.source_session_id);
      const sourceKind = str(p.source_kind);
      const isFeedbackNotice =
        sourceKind === "dreaming-git-status" || (dreaming && p.role === "system" && sourceKind !== "host_receipt");
      if (reasoning) {
        units.push({ kind: "reasoning", key: `${item.item_id}::reasoning`, item, text: reasoning });
      }
      if (isFeedbackNotice) {
        if (body || item.detail_deferred || item.offline_detail_omitted || p.truncated === true) {
          units.push({ kind: "notice", key: item.item_id, item });
        }
        continue;
      }
      if (body || sourceSession || item.detail_deferred || item.offline_detail_omitted || p.truncated === true) {
        units.push({
          kind: "prose",
          key: `${item.item_id}::prose`,
          item,
          text: body,
          sourceSession: sourceSession || undefined,
          deferred: Boolean(item.detail_deferred && !body && !item.offline_detail_omitted),
        });
      }
      continue;
    }
    if (item.kind === "permission" || (item.kind === "control_result" && p.command === "compact")) {
      units.push({ kind: "notice", key: item.item_id, item });
    }
  }

  const segments: TurnSegment[] = [];
  const allActivityUnits: Exclude<RenderUnit, { kind: "prose" }>[] = [];
  for (const unit of units) {
    if (unit.kind === "prose") {
      segments.push({ kind: "prose", key: unit.key, unit });
    } else {
      allActivityUnits.push(unit);
      const prev = segments.at(-1);
      if (prev && prev.kind === "activity_group") {
        prev.units.push(unit);
      } else {
        segments.push({ kind: "activity_group", key: `grp:${unit.key}`, units: [unit] });
      }
    }
  }

  const last = segments.at(-1);
  if (last && last.kind === "prose" && allActivityUnits.length > 0) {
    return {
      workSegments: segments.slice(0, -1),
      finalProse: last.unit,
      allActivityUnits,
    };
  }
  return { workSegments: segments, finalProse: null, allActivityUnits };
}

function summarizeActivityUnits(units: Exclude<RenderUnit, { kind: "prose" }>[], zh: boolean): string {
  let commands = 0;
  let reads = 0;
  let edits = 0;
  let messages = 0;
  let delegations = 0;
  let feedbacks = 0;
  let otherTools = 0;
  let thoughts = 0;

  for (const u of units) {
    if (u.kind === "reasoning") {
      thoughts += 1;
    } else if (u.kind === "tool") {
      const name = str(u.item.payload.name) || str(u.item.payload.tool_name);
      if (isCommandTool(name)) commands += 1;
      else if (name === "send_message") messages += 1;
      else if (isEditTool(name)) edits += 1;
      else if (isDelegateTool(name)) delegations += 1;
      else if (isReadTool(name)) reads += 1;
      else otherTools += 1;
    } else if (u.kind === "notice" && (str(u.item.payload.source_kind) === "dreaming-git-status" || u.item.payload.role === "system")) {
      feedbacks += 1;
    } else {
      otherTools += 1;
    }
  }

  const parts: string[] = [];
  if (commands > 0) parts.push(zh ? `运行 ${commands} 条命令` : `Ran ${commands} ${commands === 1 ? "command" : "commands"}`);
  if (reads > 0) parts.push(zh ? `读取 ${reads} 项` : `read ${reads} ${reads === 1 ? "item" : "items"}`);
  if (edits > 0) parts.push(zh ? `修改 ${edits} 处` : `edited ${edits} ${edits === 1 ? "file" : "files"}`);
  if (messages > 0) parts.push(zh ? `发送 ${messages} 条消息` : `sent ${messages} ${messages === 1 ? "message" : "messages"}`);
  if (delegations > 0) parts.push(zh ? `派工 ${delegations} 次` : `delegated ${delegations} ${delegations === 1 ? "task" : "tasks"}`);
  if (feedbacks > 0) parts.push(zh ? `校验反馈 ${feedbacks} 次` : `${feedbacks} validation ${feedbacks === 1 ? "feedback" : "feedbacks"}`);
  if (otherTools > 0) parts.push(zh ? `其他 ${otherTools} 项` : `${otherTools} other ${otherTools === 1 ? "step" : "steps"}`);
  if (thoughts > 0 && parts.length === 0) {
    parts.push(zh ? `思考 ${thoughts} 次` : `${thoughts} ${thoughts === 1 ? "thought" : "thoughts"}`);
  } else if (thoughts > 0 && parts.length <= 2) {
    parts.push(zh ? `思考 ${thoughts} 次` : `${thoughts} ${thoughts === 1 ? "thought" : "thoughts"}`);
  }

  if (parts.length === 0) return zh ? `${units.length} 项步骤` : `${units.length} steps`;
  if (parts.length === 1) return parts[0]!;
  return zh
    ? parts.join(" · ")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

function useConversationNameMaps(agentId: string, explicitCanManage?: boolean): {
  names: Record<string, string>;
  people: Record<string, string>;
  canManage: boolean;
} {
  const queryClient = useQueryClient();
  const user = useAuthStore(state => state.user);

  // Subscribe reactively to React Query cache updates so late-loaded conversation/contact titles resolve immediately.
  const cacheVersion = useSyncExternalStore(
    useCallback(
      onStoreChange =>
        queryClient.getQueryCache().subscribe(event => {
          const key0 = event.query.queryKey[0];
          if (key0 === "chat" || key0 === "contacts" || key0 === "work-conversation-names") {
            onStoreChange();
          }
        }),
      [queryClient],
    ),
    () => {
      const convUpdated = queryClient.getQueryState(["chat", "conversations"])?.dataUpdatedAt ?? 0;
      const fallbackUpdated = queryClient.getQueryState(["work-conversation-names"])?.dataUpdatedAt ?? 0;
      const agentsUpdated = user?.id ? (queryClient.getQueryState(["contacts", user.id, "agents"])?.dataUpdatedAt ?? 0) : 0;
      const contactsUpdated = user?.id ? (queryClient.getQueryState(["contacts", user.id])?.dataUpdatedAt ?? 0) : 0;
      return `${convUpdated}:${fallbackUpdated}:${agentsUpdated}:${contactsUpdated}`;
    },
  );

  const conversations = queryClient.getQueryData<Conversation[]>(["chat", "conversations"]);
  const fallbackNames = queryClient.getQueryData<{ items?: Conversation[] }>(["work-conversation-names"]);
  const agentContacts = user?.id
    ? queryClient.getQueryData<Array<{ agent_id?: string; owner_user_id?: string; display_name?: string }>>(["contacts", user.id, "agents"])
    : undefined;
  const allContacts = user?.id
    ? queryClient.getQueryData<Array<{ agent_id?: string; user_id?: string; owner_user_id?: string; display_name?: string }>>(["contacts", user.id])
    : undefined;

  return useMemo(() => {
    void cacheVersion;
    const names: Record<string, string> = {};
    const people: Record<string, string> = {};
    const convList = conversations ?? fallbackNames?.items ?? [];

    for (const c of convList) {
      for (const p of c.participants ?? []) {
        if (p.display_name) {
          if (p.id) people[p.id] = p.display_name;
          if (p.user_id) people[p.user_id] = p.display_name;
        }
      }
      const title =
        c.title?.trim() ||
        c.participants?.find(p => p.id !== user?.id && p.user_id !== user?.id)?.display_name?.trim() ||
        "";
      if (c.id && title) {
        names[c.id] = title;
      }
    }

    for (const contact of [...(agentContacts ?? []), ...(allContacts ?? [])]) {
      if (contact.display_name) {
        if (contact.agent_id) people[contact.agent_id] = contact.display_name;
        if ("user_id" in contact && typeof contact.user_id === "string" && contact.user_id) {
          people[contact.user_id] = contact.display_name;
        }
      }
    }

    let canManage = explicitCanManage ?? false;
    if (explicitCanManage === undefined && user?.id) {
      const matched = [...(agentContacts ?? []), ...(allContacts ?? [])].find(c => c.agent_id === agentId);
      if (matched && matched.owner_user_id === user.id) {
        canManage = true;
      }
    }

    return { names, people, canManage };
  }, [cacheVersion, conversations, fallbackNames, agentContacts, allContacts, user?.id, agentId, explicitCanManage]);
}

function SidebarToolRow({
  agentId,
  sessionId,
  turnId,
  item,
  names,
  people,
  zh,
  recoveryNonce,
  onOpenSubExecution,
  loadItemDetail,
}: {
  agentId: string;
  sessionId: string;
  turnId: string;
  item: WorkItem;
  names: Record<string, string>;
  people: Record<string, string>;
  zh: boolean;
  recoveryNonce: number;
  onOpenSubExecution(sessionId: string): void;
  loadItemDetail(
    target: { agent_id: string; session_id: string; turn_id: string },
    itemId: string,
    revision?: number,
  ): Promise<WorkItem | null>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [fullState, setFullState] = useState<{ revision: number | undefined; recoveryNonce: number; item: WorkItem } | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);

  const validFullItem =
    item.detail_deferred &&
    !item.offline_detail_omitted &&
    fullState &&
    fullState.revision === item.revision &&
    fullState.recoveryNonce === recoveryNonce
      ? fullState.item
      : null;
  const effective = validFullItem ?? item;
  const p = effective.payload;
  const offlineOmitted = effective.offline_detail_omitted === true;
  const truncated = p.truncated === true;
  const originalBytes = typeof p.original_bytes === "number" ? p.original_bytes : undefined;
  const call = {
    ...p,
    name: str(p.name) || str(p.tool_name) || "tool",
    input: p.input ?? p.arguments ?? {},
    output: p.output ?? p.summary ?? "",
  } as unknown as ToolCall;

  const { primary, secondary, monoPrimary } = summarizeToolRow(call, names, people, zh);
  const inputObj = rec(call.input);
  const detail = rec(call.detail);
  const isError =
    call.status === "failed" ||
    Boolean(detail.error) ||
    detail.success === false ||
    call.approval === "user_deny" ||
    call.reason === "denied";
  const isRunning = call.status === "running";
  const durationText = typeof call.duration_ms === "number" ? formatCompactToolDuration(call.duration_ms) : "";
  const links =
    effective.execution_links && effective.execution_links.length > 0
      ? effective.execution_links
      : (item.execution_links ?? []);

  useEffect(() => {
    if (!expanded || !item.detail_deferred || item.offline_detail_omitted) return;
    if (fullState && fullState.revision === item.revision && fullState.recoveryNonce === recoveryNonce) return;
    let cancelled = false;
    setLoadingDetail(true);
    void loadItemDetail({ agent_id: agentId, session_id: sessionId, turn_id: turnId }, item.item_id, item.revision)
      .then(loaded => {
        if (!cancelled && loaded) {
          setFullState({ revision: item.revision, recoveryNonce, item: loaded });
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [expanded, item.detail_deferred, item.offline_detail_omitted, item.revision, item.item_id, agentId, sessionId, turnId, fullState, recoveryNonce, loadItemDetail]);

  const inputEntries = Object.entries(inputObj).filter(([, val]) => val !== undefined && val !== null && val !== "");

  return (
    <div
      className={`saw-flat-row saw-tool-row${isRunning ? " is-running" : ""}${isError ? " is-error" : ""}${expanded ? " is-expanded" : ""}`}
      data-testid="sidebar-work-tool-row"
    >
      <div className="saw-tool-line">
        <button
          type="button"
          className="saw-flat-trigger"
          aria-expanded={expanded}
          onClick={() => setExpanded(prev => !prev)}
        >
          <span className="saw-row-icon" aria-hidden="true">
            {isRunning ? <LoaderCircle size={13} className="saw-spin" /> : toolIconForName(call.name)}
          </span>
          {monoPrimary && <span className="saw-sr-only">{call.name} </span>}
          <span className={monoPrimary ? "saw-row-primary saw-row-primary--mono" : "saw-row-primary"}>{primary}</span>
          {secondary && <span className="saw-row-secondary">{secondary}</span>}
          <span className="saw-row-trailing">
            {isRunning ? (
              <span className="saw-row-state saw-row-state--running">{zh ? "执行中" : "Running"}</span>
            ) : isError ? (
              <span className="saw-row-state saw-row-state--error">
                {call.reason === "denied" ? (zh ? "已拒绝" : "Denied") : zh ? "失败" : "Failed"}
              </span>
            ) : durationText ? (
              <span className="saw-row-duration">{durationText}</span>
            ) : null}
            {expanded ? (
              <ChevronDown size={13} className="saw-row-chevron" aria-hidden="true" />
            ) : (
              <ChevronRight size={13} className="saw-row-chevron" aria-hidden="true" />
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
        <div className="saw-flat-detail" data-testid="sidebar-work-tool-detail">
          {loadingDetail ? (
            <div className="saw-tool-detail-loading">
              <LoaderCircle size={12} className="saw-spin" aria-hidden="true" />
              <span>{zh ? "正在加载完整详情…" : "Loading full details…"}</span>
            </div>
          ) : (
            <>
              {inputEntries.length > 0 && (
                <div className="saw-kv-list">
                  {inputEntries.map(([k, v]) => {
                    const isPathKey =
                      (k === "file_path" || k === "path" || k === "output_file") &&
                      typeof v === "string" &&
                      Boolean(v.trim());
                    const displayVal =
                      k === "target" && typeof v === "string"
                        ? resolveTargetName(v, names, people, "", zh)
                        : formatCompactKvValue(v);
                    return (
                      <div key={k} className="saw-kv-row">
                        <span className="saw-kv-key">{k}</span>
                        <span className="saw-kv-val">
                          {isPathKey ? <WorkspacePathLink path={v} /> : displayVal}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="saw-flat-output">
                <WorkItemOmissionHint offlineOmitted={offlineOmitted} truncated={truncated} originalBytes={originalBytes} />
                {call.name === "inbox" ? (
                  <ConversationToolCard call={call} compact />
                ) : (
                  <ToolDetailBody
                    call={call}
                    renderResult={result => {
                      const rendered = formatJsonBlock(result);
                      return rendered ? <pre className="saw-output-pre">{rendered}</pre> : null;
                    }}
                  />
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SidebarReasoningRow({
  text,
  streaming = false,
  zh,
  defaultOpen = false,
  offlineOmitted,
  truncated,
  originalBytes,
}: {
  text: string;
  streaming?: boolean;
  zh: boolean;
  defaultOpen?: boolean;
  offlineOmitted?: boolean;
  truncated?: boolean;
  originalBytes?: number;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const preview = text.trim().split("\n", 1)[0]?.slice(0, 120) ?? "";

  return (
    <div
      className={`saw-flat-row saw-reasoning-row${streaming ? " is-streaming" : ""}${open ? " is-expanded" : ""}`}
      data-testid="sidebar-work-reasoning"
    >
      <button
        type="button"
        className="saw-flat-trigger"
        aria-expanded={open}
        onClick={() => setOpen(prev => !prev)}
      >
        <span className="saw-row-icon saw-row-icon--brain" aria-hidden="true">
          <Brain size={13} strokeWidth={1.85} />
        </span>
        {open ? (
          <span className="saw-row-primary saw-reasoning-heading">
            {streaming ? (zh ? "正在思考…" : "Thinking…") : zh ? "已思考" : "Thought"}
          </span>
        ) : (
          <span className="saw-row-primary saw-reasoning-preview-line">
            {streaming
              ? preview
                ? `${zh ? "正在思考…" : "Thinking…"} ${preview}`
                : zh ? "正在思考…" : "Thinking…"
              : preview || (zh ? "思考过程" : "Thought process")}
          </span>
        )}
        <span className="saw-row-trailing">
          {open ? (
            <ChevronDown size={13} className="saw-row-chevron" aria-hidden="true" />
          ) : (
            <ChevronRight size={13} className="saw-row-chevron" aria-hidden="true" />
          )}
        </span>
      </button>
      {open && (
        <div className="saw-reasoning-prose">
          <WorkItemOmissionHint offlineOmitted={offlineOmitted} truncated={truncated} originalBytes={originalBytes} />
          {text}
        </div>
      )}
    </div>
  );
}

/** Hydrate large (>4 KiB) deferred reasoning or message items on demand so neither thinking nor long prose is lost. */
function SidebarDeferredUnit({
  agentId,
  sessionId,
  turnId,
  item,
  mode,
  zh,
  recoveryNonce,
  onOpenSubExecution,
  loadItemDetail,
}: {
  agentId: string;
  sessionId: string;
  turnId: string;
  item: WorkItem;
  mode: "reasoning" | "prose";
  zh: boolean;
  recoveryNonce: number;
  onOpenSubExecution(sessionId: string): void;
  loadItemDetail(
    target: { agent_id: string; session_id: string; turn_id: string },
    itemId: string,
    revision?: number,
  ): Promise<WorkItem | null>;
}) {
  const [fullState, setFullState] = useState<{ revision: number | undefined; recoveryNonce: number; item: WorkItem } | null>(null);
  const validFull =
    item.detail_deferred &&
    !item.offline_detail_omitted &&
    fullState &&
    fullState.revision === item.revision &&
    fullState.recoveryNonce === recoveryNonce
      ? fullState.item
      : null;

  useEffect(() => {
    if (!item.detail_deferred || item.offline_detail_omitted || validFull) return;
    let cancelled = false;
    void loadItemDetail({ agent_id: agentId, session_id: sessionId, turn_id: turnId }, item.item_id, item.revision).then(
      loaded => {
        if (!cancelled && loaded) {
          setFullState({ revision: item.revision, recoveryNonce, item: loaded });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [agentId, sessionId, turnId, item.item_id, item.detail_deferred, item.offline_detail_omitted, item.revision, validFull, recoveryNonce, loadItemDetail]);

  const effective = validFull ?? item;
  const p = effective.payload;
  const offlineOmitted = effective.offline_detail_omitted === true;
  const truncated = p.truncated === true;
  const originalBytes = typeof p.original_bytes === "number" ? p.original_bytes : undefined;
  if (mode === "reasoning") {
    const content = str(p.text) || str(p.content) || str(p.reasoning_content);
    if (!content.trim() && !item.detail_deferred && !offlineOmitted && !truncated) return null;
    return (
      <SidebarReasoningRow
        text={content || (offlineOmitted ? "" : zh ? "正在加载思考内容…" : "Loading thought process…")}
        zh={zh}
        offlineOmitted={offlineOmitted}
        truncated={truncated}
        originalBytes={originalBytes}
      />
    );
  }
  const reasoning = str(p.reasoning_content).trim();
  const body = (str(p.text) || str(p.content) || str(p.delta)).trim();
  const sourceSession = str(p.source_session_id);
  const isHostReceipt = p.source_kind === "host_receipt";
  if (!reasoning && !body && !sourceSession && !item.detail_deferred && !offlineOmitted && !truncated) return null;
  return (
    <div className="saw-message-block">
      {isHostReceipt && (
        <div className="saw-message-label" data-testid="sidebar-work-host-receipt-label">
          {tr("结果回执")}
        </div>
      )}
      {reasoning && <SidebarReasoningRow text={reasoning} zh={zh} />}
      {sourceSession && (
        <button type="button" className="saw-sub-exec-pill" onClick={() => onOpenSubExecution(sourceSession)}>
          <GitBranch size={11} aria-hidden="true" />
          <span>{zh ? "查看关联子执行" : "View linked execution"}</span>
        </button>
      )}
      {body && <SidebarMarkdown text={body} />}
      <WorkItemOmissionHint offlineOmitted={offlineOmitted} truncated={truncated} originalBytes={originalBytes} />
    </div>
  );
}

function SidebarFeedbackNotice({
  agentId,
  sessionId,
  turnId,
  item,
  zh,
  recoveryNonce,
  loadItemDetail,
}: {
  agentId: string;
  sessionId: string;
  turnId: string;
  item: WorkItem;
  zh: boolean;
  recoveryNonce: number;
  loadItemDetail(
    target: { agent_id: string; session_id: string; turn_id: string },
    itemId: string,
    revision?: number,
  ): Promise<WorkItem | null>;
}) {
  const [fullState, setFullState] = useState<{ revision: number | undefined; recoveryNonce: number; item: WorkItem } | null>(null);
  const validFull =
    item.detail_deferred &&
    !item.offline_detail_omitted &&
    fullState &&
    fullState.revision === item.revision &&
    fullState.recoveryNonce === recoveryNonce
      ? fullState.item
      : null;

  useEffect(() => {
    if (!item.detail_deferred || item.offline_detail_omitted || validFull) return;
    let cancelled = false;
    void loadItemDetail({ agent_id: agentId, session_id: sessionId, turn_id: turnId }, item.item_id, item.revision).then(
      loaded => {
        if (!cancelled && loaded) {
          setFullState({ revision: item.revision, recoveryNonce, item: loaded });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [agentId, sessionId, turnId, item.item_id, item.detail_deferred, item.offline_detail_omitted, item.revision, validFull, recoveryNonce, loadItemDetail]);

  const effective = validFull ?? item;
  const p = effective.payload;
  const isRepairFeedback = str(p.source_kind) === "dreaming-git-status";
  const body = (str(p.text) || str(p.content) || str(p.delta)).trim();
  const offlineOmitted = effective.offline_detail_omitted === true;
  const truncated = p.truncated === true;
  const originalBytes = typeof p.original_bytes === "number" ? p.original_bytes : undefined;
  return (
    <div
      className={`saw-feedback-card${isRepairFeedback ? " saw-feedback-card--repair" : ""}`}
      data-testid={isRepairFeedback ? "sidebar-work-dreaming-feedback" : "sidebar-work-system-notice"}
    >
      <div className="saw-feedback-head">
        <AlertCircle size={12.5} aria-hidden="true" />
        <span>{tr(isRepairFeedback ? "校验修复反馈" : "系统消息")}</span>
      </div>
      {body ? (
        <pre className="saw-feedback-text">{body}</pre>
      ) : (
        !offlineOmitted && item.detail_deferred && (
          <p className="saw-feedback-loading">{zh ? "正在加载反馈内容…" : "Loading feedback…"}</p>
        )
      )}
      <WorkItemOmissionHint offlineOmitted={offlineOmitted} truncated={truncated} originalBytes={originalBytes} />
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

function SidebarActivityGroup({
  agentId,
  sessionId,
  turnId,
  units,
  names,
  people,
  isDrawer,
  zh,
  recoveryNonce,
  onOpenSubExecution,
  loadItemDetail,
}: {
  agentId: string;
  sessionId: string;
  turnId: string;
  units: Exclude<RenderUnit, { kind: "prose" }>[];
  names: Record<string, string>;
  people: Record<string, string>;
  isDrawer: boolean;
  zh: boolean;
  recoveryNonce: number;
  onOpenSubExecution(sessionId: string): void;
  loadItemDetail(
    target: { agent_id: string; session_id: string; turn_id: string },
    itemId: string,
    revision?: number,
  ): Promise<WorkItem | null>;
}) {
  const [groupOpen, setGroupOpen] = useState(true);
  const showGroupSummary = units.length >= 2;
  const summaryText = useMemo(() => (showGroupSummary ? summarizeActivityUnits(units, zh) : ""), [showGroupSummary, units, zh]);

  const renderUnit = (unit: Exclude<RenderUnit, { kind: "prose" }>) => {
    if (unit.kind === "tool") {
      return (
        <SidebarToolRow
          key={unit.key}
          agentId={agentId}
          sessionId={sessionId}
          turnId={turnId}
          item={unit.item}
          names={names}
          people={people}
          zh={zh}
          recoveryNonce={recoveryNonce}
          onOpenSubExecution={onOpenSubExecution}
          loadItemDetail={loadItemDetail}
        />
      );
    }
    if (unit.kind === "reasoning") {
      if (unit.deferred && unit.item) {
        return (
          <SidebarDeferredUnit
            key={unit.key}
            agentId={agentId}
            sessionId={sessionId}
            turnId={turnId}
            item={unit.item}
            mode="reasoning"
            zh={zh}
            recoveryNonce={recoveryNonce}
            onOpenSubExecution={onOpenSubExecution}
            loadItemDetail={loadItemDetail}
          />
        );
      }
      const p = unit.item?.payload;
      return (
        <SidebarReasoningRow
          key={unit.key}
          text={unit.text}
          zh={zh}
          offlineOmitted={unit.item?.offline_detail_omitted === true}
          truncated={p?.truncated === true}
          originalBytes={typeof p?.original_bytes === "number" ? p.original_bytes : undefined}
        />
      );
    }
    const p = unit.item.payload;
    if (unit.item.kind === "permission") {
      const toolName = str(p.tool_name) || str(p.name) || (zh ? "工具授权" : "Tool approval");
      const status = str(p.status);
      return (
        <div key={unit.key} className="saw-readonly-notice" data-testid="sidebar-work-permission-readonly">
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
    if (["message", "message_delta", "text_delta", "assistant_message"].includes(unit.item.kind)) {
      return (
        <SidebarFeedbackNotice
          key={unit.key}
          agentId={agentId}
          sessionId={sessionId}
          turnId={turnId}
          item={unit.item}
          zh={zh}
          recoveryNonce={recoveryNonce}
          loadItemDetail={loadItemDetail}
        />
      );
    }
    return (
      <div key={unit.key} className="saw-readonly-notice">
        <span>{zh ? "已完成上下文压缩" : "Context compacted"}</span>
      </div>
    );
  };

  return (
    <div className="saw-activity-group" data-testid="sidebar-work-activity-group">
      {showGroupSummary && (
        <button
          type="button"
          className="saw-group-summary"
          data-testid="sidebar-work-group-toggle"
          aria-expanded={groupOpen}
          onClick={() => setGroupOpen(prev => !prev)}
        >
          <Hammer size={12.5} className="saw-group-icon" aria-hidden="true" />
          <span className="saw-group-summary-text">{summaryText}</span>
          {groupOpen ? (
            <ChevronDown size={12.5} className="saw-row-chevron" aria-hidden="true" />
          ) : (
            <ChevronRight size={12.5} className="saw-row-chevron" aria-hidden="true" />
          )}
        </button>
      )}
      {groupOpen && <div className="saw-group-rows">{units.map(renderUnit)}</div>}
    </div>
  );
}

function SidebarTurnSection({
  agentId,
  turn,
  isLatestTurn,
  nativeTrajectorySupported,
  inRouter,
  names,
  people,
  isDrawer,
  zh,
  recoveryNonce,
  scrollRootRef,
  onHydrateTurn,
  onOpenSubExecution,
  onNavigateFullWork,
  loadItemDetail,
}: {
  agentId: string;
  turn: WorkTurn;
  isLatestTurn: boolean;
  nativeTrajectorySupported: boolean;
  inRouter: boolean;
  names: Record<string, string>;
  people: Record<string, string>;
  isDrawer: boolean;
  zh: boolean;
  recoveryNonce: number;
  scrollRootRef: React.RefObject<HTMLDivElement | null>;
  onHydrateTurn(turn: WorkTurn): void;
  onOpenSubExecution(sessionId: string): void;
  onNavigateFullWork?(): void;
  loadItemDetail(
    target: { agent_id: string; session_id: string; turn_id: string },
    itemId: string,
    revision?: number,
  ): Promise<WorkItem | null>;
}) {
  const sectionRef = useRef<HTMLElement | null>(null);
  const dreaming = isDreamingTurn(turn);
  const turnIsRunning = turn.status === "running" || turn.status === "waiting_permission";
  const [workOpen, setWorkOpen] = useState<boolean>(isLatestTurn || turnIsRunning || dreaming);

  // Auto-open if a turn becomes active/latest while streaming.
  useEffect(() => {
    if (turnIsRunning || dreaming) setWorkOpen(true);
  }, [turnIsRunning, dreaming]);

  // Lazily hydrate older off-screen turns only when they approach the scroll viewport.
  useEffect(() => {
    if (!((turn.items_deferred && turn.items.length === 0) || Boolean(turn.next_items_cursor))) return;
    if (workOpen || isLatestTurn || typeof IntersectionObserver === "undefined") {
      onHydrateTurn(turn);
      return;
    }
    const el = sectionRef.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(e => e.isIntersecting)) {
          observer.disconnect();
          onHydrateTurn(turn);
        }
      },
      { root: scrollRootRef.current, rootMargin: "240px 0px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [turn, workOpen, isLatestTurn, scrollRootRef, onHydrateTurn]);

  const visibleItems = useMemo(() => withVisibleReasoning(turn.items), [turn.items]);
  const { workSegments, finalProse, allActivityUnits } = useMemo(
    () => buildTurnSegments(visibleItems, dreaming),
    [visibleItems, dreaming],
  );

  const workedText = formatWorkedDuration(turn.elapsed_ms, zh);
  const statusSuffix = turnStatusSuffix(turn.status, zh);
  const collapsedSummary = useMemo(
    () => (allActivityUnits.length > 0 ? summarizeActivityUnits(allActivityUnits, zh) : ""),
    [allActivityUnits, zh],
  );

  const hasWorkCollapsible = allActivityUnits.length > 0;
  const turnHeadingLabel = dreaming
    ? dreamingTurnTitle(turn)
    : turnIsRunning
      ? zh ? "正在工作…" : "Working…"
      : workedText
        ? zh ? `工作了 ${workedText}` : `Worked for ${workedText}`
        : zh ? "本轮工作过程" : "Work steps";
  const dreamingTraceHref = `/settings/agents/${encodeURIComponent(agentId)}?view=work&work_view=trajectory&execution=${encodeURIComponent(turn.session_id)}`;
  const dreamingModelLabel =
    turn.model_request_state === "none" ? tr("未发起模型请求") : turn.model_id || tr("模型未报告");
  const dreamingToolLabel =
    turn.tool_count === undefined
      ? tr("工具次数未报告")
      : `${turn.tool_count} ${tr("次工具")}`;
  const dreamingTokenLabel =
    typeof turn.usage?.total_tokens === "number"
      ? `${turn.usage.total_tokens.toLocaleString(i18n.language)} tok`
      : tr(turn.model_request_state === "none" ? "无 token 消耗" : "Token 未报告");

  const renderProseUnit = (unit: Extract<RenderUnit, { kind: "prose" }>) => {
    if (unit.deferred && unit.item) {
      return (
        <SidebarDeferredUnit
          key={unit.key}
          agentId={agentId}
          sessionId={turn.session_id}
          turnId={turn.turn_id}
          item={unit.item}
          mode="prose"
          zh={zh}
          recoveryNonce={recoveryNonce}
          onOpenSubExecution={onOpenSubExecution}
          loadItemDetail={loadItemDetail}
        />
      );
    }
    const p = unit.item?.payload;
    const isHostReceipt = p?.source_kind === "host_receipt";
    const isDreamingUserInput = dreaming && p?.role === "user";
    return (
      <div key={unit.key} className="saw-message-block">
        {isHostReceipt && (
          <div className="saw-message-label" data-testid="sidebar-work-host-receipt-label">
            {tr("结果回执")}
          </div>
        )}
        {isDreamingUserInput && (
          <div className="saw-message-label">{tr("任务输入")}</div>
        )}
        {unit.sourceSession && (
          <button type="button" className="saw-sub-exec-pill" onClick={() => onOpenSubExecution(unit.sourceSession!)}>
            <GitBranch size={11} aria-hidden="true" />
            <span>{zh ? "查看关联子执行" : "View linked execution"}</span>
          </button>
        )}
        {unit.text && <SidebarMarkdown text={unit.text} />}
        <WorkItemOmissionHint
          offlineOmitted={unit.item?.offline_detail_omitted === true}
          truncated={p?.truncated === true}
          originalBytes={typeof p?.original_bytes === "number" ? p.original_bytes : undefined}
        />
      </div>
    );
  };

  return (
    <section
      ref={sectionRef}
      className={`saw-turn${turnIsRunning ? " is-running" : ""}${dreaming ? " is-dreaming" : ""}`}
      data-testid="sidebar-work-turn"
    >
      {dreaming && (
        <header className="saw-dreaming-head" data-testid="sidebar-work-dreaming-header">
          <div className="saw-dreaming-title-row">
            <span className="saw-dreaming-title">{turnHeadingLabel}</span>
            <span className={`saw-dreaming-status saw-dreaming-status--${turn.status}`}>
              {dreamingStatusLabel(turn.status)}
            </span>
            {nativeTrajectorySupported && (
              inRouter ? (
                <Link
                  to={dreamingTraceHref}
                  className="saw-dreaming-link"
                  onClick={() => onNavigateFullWork?.()}
                >
                  {tr("查看 Dreaming 轨迹")} <span aria-hidden="true">↗</span>
                </Link>
              ) : (
                <a href={dreamingTraceHref} className="saw-dreaming-link">
                  {tr("查看 Dreaming 轨迹")} <span aria-hidden="true">↗</span>
                </a>
              )
            )}
          </div>
          <div className="saw-dreaming-meta">
            <span>{dreamingToolLabel}</span>
            <span>{dreamingModelLabel}</span>
            <span>{dreamingTokenLabel}</span>
          </div>
        </header>
      )}
      {hasWorkCollapsible && (
        <div className="saw-turn-work">
          <button
            type="button"
            className="saw-turn-fold-btn"
            data-testid="sidebar-work-turn-toggle"
            aria-expanded={workOpen}
            onClick={() => {
              onHydrateTurn(turn);
              setWorkOpen(prev => !prev);
            }}
          >
            {turnIsRunning && <LoaderCircle size={12} className="saw-spin saw-turn-fold-spin" aria-hidden="true" />}
            <span className="saw-turn-fold-label">{dreaming ? (zh ? "执行明细" : "Execution details") : turnHeadingLabel}</span>
            {!dreaming && statusSuffix && (
              <span className={`saw-turn-fold-status saw-turn-fold-status--${turn.status}`}>
                · {statusSuffix}
              </span>
            )}
            {workOpen ? (
              <ChevronDown size={13} className="saw-turn-fold-chevron" aria-hidden="true" />
            ) : (
              <ChevronRight size={13} className="saw-turn-fold-chevron" aria-hidden="true" />
            )}
            {!workOpen && collapsedSummary && (
              <span className="saw-turn-fold-summary">{collapsedSummary}</span>
            )}
          </button>

          {workOpen && (
            <div className="saw-turn-work-body">
              {workSegments.map(seg =>
                seg.kind === "activity_group" ? (
                  <SidebarActivityGroup
                    key={seg.key}
                    agentId={agentId}
                    sessionId={turn.session_id}
                    turnId={turn.turn_id}
                    units={seg.units}
                    names={names}
                    people={people}
                    isDrawer={isDrawer}
                    zh={zh}
                    recoveryNonce={recoveryNonce}
                    onOpenSubExecution={onOpenSubExecution}
                    loadItemDetail={loadItemDetail}
                  />
                ) : (
                  renderProseUnit(seg.unit)
                ),
              )}
            </div>
          )}
        </div>
      )}

      {dreaming && !hasWorkCollapsible && turn.items_deferred && turn.items.length === 0 && (
        <p className="saw-feedback-loading" role="status">{tr("正在加载工作记录…")}</p>
      )}
      {!dreaming && !hasWorkCollapsible && (turnIsRunning || statusSuffix || (!finalProse && workSegments.length === 0)) && (
        <div className="saw-turn-status-row" data-testid="sidebar-work-turn-status">
          {turnIsRunning && <LoaderCircle size={12} className="saw-spin saw-turn-fold-spin" aria-hidden="true" />}
          <span className="saw-turn-fold-label">{turnHeadingLabel}</span>
          {statusSuffix && (
            <span className={`saw-turn-fold-status saw-turn-fold-status--${turn.status}`}>
              · {statusSuffix}
            </span>
          )}
        </div>
      )}

      {!hasWorkCollapsible && workSegments.map(seg => (seg.kind === "prose" ? renderProseUnit(seg.unit) : null))}
      {finalProse && renderProseUnit(finalProse)}

      {turn.error != null && (
        <div className="saw-turn-error" role="alert">
          <XCircle size={13} aria-hidden="true" />
          <span>{typeof turn.error === "string" ? turn.error : str(rec(turn.error).message) || formatJsonBlock(turn.error)}</span>
        </div>
      )}
    </section>
  );
}

interface FrozenStopTargetSnapshot {
  operationId: string;
  stopTarget?: WorkStopTarget;
  sessionId?: string;
  turnId?: string;
}

function sameStopTarget(a?: WorkStopTarget, b?: WorkStopTarget): boolean {
  if (!a || !b) return a === b;
  return (
    a.session_id === b.session_id &&
    a.turn_id === b.turn_id &&
    a.native_turn === b.native_turn &&
    a.segment_id === b.segment_id &&
    a.node_epoch === b.node_epoch
  );
}

function stripWorkSessionParam(href: string): string {
  try {
    const parsed = new URL(href, "http://placeholder.local");
    if (!parsed.searchParams.has("work_session")) return href;
    parsed.searchParams.delete("work_session");
    if (!parsed.searchParams.has("view")) {
      parsed.searchParams.set("view", "work");
    }
    const qs = parsed.searchParams.toString();
    return `${parsed.pathname}${qs ? `?${qs}` : ""}${parsed.hash}`;
  } catch {
    return href;
  }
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
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const [showJumpBottom, setShowJumpBottom] = useState(false);

  const [stopDialogOpen, setStopDialogOpen] = useState(false);
  useEffect(() => {
    if (!stopDialogOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setStopDialogOpen(false);
      }
    }
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [stopDialogOpen]);
  const [stopState, setStopState] = useState<"idle" | "stopping" | "stopped" | "ended" | "stale" | "pending" | "forbidden">("idle");
  const frozenStopTargetRef = useRef<FrozenStopTargetSnapshot | null>(null);
  const pendingStopOpRef = useRef<FrozenStopTargetSnapshot | null>(null);

  const { names, people, canManage } = useConversationNameMaps(source.agentId, source.canManage);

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
    recoveryNonce,
    refresh,
    loadEarlier,
    hydrateTurn,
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
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance <= 48;
    // Only unpin when the user actually scrolled upward; content hydration growing scrollHeight must stay pinned!
    if (nearBottom) {
      pinnedRef.current = true;
      setShowJumpBottom(false);
    } else if (el.scrollTop < lastScrollTopRef.current - 4) {
      pinnedRef.current = false;
      setShowJumpBottom(true);
    }
    lastScrollTopRef.current = el.scrollTop;
  }, []);

  // Keep pinned at bottom while lazy/priority turns hydrate or stream grows content height.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (pinnedRef.current) {
        scrollToBottom(false);
      }
    });
    ro.observe(content);
    return () => ro.disconnect();
  }, [scrollToBottom]);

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

  // Reset transient stop notice when switching agents or after terminal feedback settles.
  useEffect(() => {
    setStopDialogOpen(false);
    frozenStopTargetRef.current = null;
    pendingStopOpRef.current = null;
    setStopState("idle");
  }, [source.agentId]);

  useEffect(() => {
    if (stopState !== "stopped" && stopState !== "ended" && stopState !== "stale" && stopState !== "forbidden") return;
    const timer = window.setTimeout(() => {
      setStopState("idle");
      pendingStopOpRef.current = null;
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [stopState]);

  const fullWorkHref = useMemo(() => {
    if (isSubExecution && activeSessionId) {
      return `/settings/agents/${encodeURIComponent(source.agentId)}?view=work&work_session=${encodeURIComponent(activeSessionId)}`;
    }
    const baseHref = source.workHref || `/settings/agents/${encodeURIComponent(source.agentId)}?view=work`;
    return stripWorkSessionParam(baseHref);
  }, [activeSessionId, isSubExecution, source.agentId, source.workHref]);

  const matchesSourceSession = Boolean(source.sessionId && activeSessionId === source.sessionId);
  const subExecutionTitle =
    activeSession?.title ||
    (matchesSourceSession ? source.sessionTitle : null) ||
    activeSessionId ||
    "";
  const runtimeLabel = isSubExecution
    ? formatWorkerRuntimeName(
        activeSession?.runtime ?? (matchesSourceSession ? source.sessionRuntime : undefined),
        activeSession?.runtime_display_name ??
          (matchesSourceSession ? source.sessionRuntimeDisplayName : undefined),
      )
    : formatWorkerRuntimeName(view?.main_runtime, view?.main_runtime_display_name);
  const isOffline = view?.node_connection_state === "offline";
  const isDisabled = Boolean(view?.lifecycle_disabled);
  const isStopping = Boolean(view?.lifecycle_stopping);
  const isDegraded = !isDisabled && !isStopping && !isOffline && view?.health?.state === "degraded";

  const runningTurn = useMemo(
    () => [...turns].reverse().find(t => t.status === "running" || t.status === "waiting_permission"),
    [turns],
  );
  const showStopButton = Boolean(canManage && !isSubExecution && isWorking && !isOffline && !isDisabled && !isStopping);

  const openStopConfirm = () => {
    frozenStopTargetRef.current = {
      operationId: randomUuid(),
      stopTarget: view?.progress?.stop_target,
      sessionId: runningTurn?.session_id ?? activeSessionId ?? undefined,
      turnId: runningTurn?.turn_id,
    };
    setStopDialogOpen(true);
  };

  const dispatchFrozenStopRequest = async (frozen: FrozenStopTargetSnapshot) => {
    setStopState("stopping");
    try {
      if (frozen.stopTarget) {
        const res = await workRequest(
          workHttp.stop.request({
            params: { agent_id: source.agentId },
            body: { operation_id: frozen.operationId, target: frozen.stopTarget },
          }),
        );
        if (res.status === "pending") {
          pendingStopOpRef.current = frozen;
        } else {
          pendingStopOpRef.current = null;
        }
        setStopState(res.status);
      } else {
        const res = await workRequest(
          workHttp.cancel.request({
            params: { agent_id: source.agentId },
            body: {
              operation_id: frozen.operationId,
              ...(frozen.sessionId ? { session_id: frozen.sessionId } : {}),
              ...(frozen.turnId ? { turn_id: frozen.turnId } : {}),
            },
          }),
        );
        const nextStatus = res.status === "idle" ? "ended" : res.status;
        if (nextStatus === "pending") {
          pendingStopOpRef.current = frozen;
        } else {
          pendingStopOpRef.current = null;
        }
        setStopState(nextStatus);
      }
    } catch (err) {
      if (err instanceof WorkRequestError && (err.status === 403 || err.status === 404)) {
        pendingStopOpRef.current = null;
        setStopState("forbidden");
      } else if (err instanceof WorkRequestError && err.status === 409) {
        pendingStopOpRef.current = null;
        setStopState("stale");
      } else {
        pendingStopOpRef.current = frozen;
        setStopState("pending");
      }
    }
    refresh();
  };

  const confirmStopFromDialog = async () => {
    const frozen = frozenStopTargetRef.current;
    frozenStopTargetRef.current = null;
    setStopDialogOpen(false);
    if (!frozen) return;

    const currentStopTarget = view?.progress?.stop_target;
    const stillMatches = (() => {
      if (!isWorking) return false;
      if (frozen.stopTarget) {
        if (currentStopTarget) return sameStopTarget(frozen.stopTarget, currentStopTarget);
        return Boolean(
          runningTurn &&
            runningTurn.session_id === frozen.stopTarget.session_id &&
            runningTurn.turn_id === frozen.stopTarget.turn_id,
        );
      }
      if (frozen.turnId) {
        if (!runningTurn || runningTurn.turn_id !== frozen.turnId) return false;
        if (frozen.sessionId && runningTurn.session_id !== frozen.sessionId) return false;
        return true;
      }
      if (frozen.sessionId && activeSessionId && activeSessionId !== frozen.sessionId) return false;
      return true;
    })();

    if (!stillMatches) {
      setStopState("ended");
      return;
    }

    pendingStopOpRef.current = frozen;
    await dispatchFrozenStopRequest(frozen);
  };

  const checkPendingStopResult = async () => {
    const pending = pendingStopOpRef.current;
    if (!pending) return;
    await dispatchFrozenStopRequest(pending);
  };

  const stopBannerText =
    stopState === "stopping"
      ? zh ? "正在停止本轮执行…" : "Stopping current turn…"
      : stopState === "stopped"
        ? zh ? "本轮已停止" : "Turn stopped"
        : stopState === "ended"
          ? zh ? "本轮已结束" : "This turn has ended"
          : stopState === "stale"
            ? zh ? "执行状态已变化，未停止" : "Execution state changed. Turn was not stopped."
            : stopState === "forbidden"
              ? zh ? "当前无权停止该助手的执行" : "No permission to stop this agent"
              : stopState === "pending"
                ? zh ? "停止结果待确认" : "Stop result unconfirmed"
                : "";

  const isRetrying = isWorking && view?.progress?.phase === "retrying";
  const statusText = isDisabled
    ? zh ? "已停用" : "Disabled"
    : isStopping
      ? zh ? "正在停用…" : "Stopping…"
      : isOffline
        ? zh ? "节点离线" : "Node offline"
        : isDegraded
          ? isRetrying
            ? zh ? "正在重试" : "Retrying"
            : zh ? "运行异常" : "Degraded"
          : isWorking
            ? phaseLabel(view?.progress?.phase, zh)
            : zh ? "空闲" : "Idle";

  return (
    <WorkspaceAgentContext.Provider value={source.agentId}>
      <WorkNavigationContext.Provider value={{ returnUrl: fullWorkHref, beforeLeave() {}, names, people }}>
        <div className="saw-root" data-testid="sidebar-agent-work" data-transport={transport}>
          <header className="saw-header">
            <div className="saw-header-identity">
              <span
                className={`saw-status-dot${isOffline || isDegraded ? " is-warn" : isWorking ? " is-working" : ""}`}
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
              <span className="saw-breadcrumb-title" title={subExecutionTitle}>
                {subExecutionTitle}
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

          {stopBannerText && (
            <div
              className={`saw-banner${stopState === "forbidden" ? " saw-banner--error" : " saw-banner--info"}`}
              role="status"
              data-testid="sidebar-work-stop-status"
            >
              {stopState === "stopping" && <LoaderCircle size={12.5} className="saw-spin" aria-hidden="true" />}
              <span>{stopBannerText}</span>
              {stopState === "pending" && (
                <button type="button" className="saw-banner-action" onClick={() => void checkPendingStopResult()}>
                  {zh ? "查询结果" : "Check result"}
                </button>
              )}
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
            <div ref={contentRef} className="saw-stream-content">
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

            {turns.map((turn, index) => {
              const curDay = dayKeyForTurn(turn);
              const prevDay = index > 0 ? dayKeyForTurn(turns[index - 1]!) : "";
              const dayLabel = curDay && curDay !== prevDay ? formatDayDividerLabel(turn.started_at ?? turn.finished_at, zh) : "";
              return (
                <div key={`${turn.session_id}:${turn.turn_id}`} className="saw-turn-wrap">
                  {dayLabel && (
                    <div className="saw-day-divider" data-testid="sidebar-work-day-divider">
                      <span>{dayLabel}</span>
                    </div>
                  )}
                  <SidebarTurnSection
                    agentId={source.agentId}
                    turn={turn}
                    isLatestTurn={index === turns.length - 1}
                    nativeTrajectorySupported={turn.native_trajectory_supported === true}
                    inRouter={inRouter}
                    names={names}
                    people={people}
                    isDrawer={isDrawer}
                    zh={zh}
                    recoveryNonce={recoveryNonce}
                    scrollRootRef={scrollRef}
                    onHydrateTurn={hydrateTurn}
                    onOpenSubExecution={openSubExecution}
                    onNavigateFullWork={onNavigateFullWork}
                    loadItemDetail={loadItemDetail}
                  />
                </div>
              );
            })}

            {liveStream && (liveStream.active || liveStream.text || liveStream.reasoning) && (
              <div className="saw-live-tail" data-testid="sidebar-work-live-stream">
                {liveStream.reasoning && (
                  <SidebarReasoningRow text={liveStream.reasoning} streaming={liveStream.active} zh={zh} />
                )}
                {liveStream.text && <SidebarMarkdown text={liveStream.text} streaming={liveStream.active} />}
              </div>
            )}
            </div>

            {showJumpBottom && (
              <button
                type="button"
                className="saw-jump-bottom"
                data-testid="sidebar-work-jump-bottom"
                onClick={() => scrollToBottom(true)}
              >
                <ArrowDown size={13} aria-hidden="true" />
                <span>{zh ? "滚动到底部" : "Scroll to bottom"}</span>
              </button>
            )}
          </div>

          <footer className="saw-footer" data-testid="sidebar-work-readonly-footer">
            <span className="saw-footer-status">
              {isWorking && !isOffline && <LoaderCircle size={12} className="saw-spin" aria-hidden="true" />}
              <span>{statusText}</span>
            </span>
            <div className="saw-footer-right">
              {showStopButton && (
                <button
                  type="button"
                  className="saw-stop-btn"
                  data-testid="sidebar-work-stop-btn"
                  disabled={stopState === "stopping"}
                  onClick={openStopConfirm}
                >
                  <Square size={10} fill="currentColor" aria-hidden="true" />
                  <span>{stopState === "stopping" ? (zh ? "停止中…" : "Stopping…") : zh ? "停止" : "Stop"}</span>
                </button>
              )}
              <span className="saw-footer-hint">
                <Eye size={12} aria-hidden="true" />
                <span>
                  {showStopButton
                    ? zh ? "只读工作流" : "Read-only"
                    : isDrawer
                      ? zh ? "只读工作流 · 返回聊天发言" : "Read-only · Reply in chat"
                      : zh ? "只读工作流 · 请在左侧聊天发言" : "Read-only · Reply in chat on the left"}
                </span>
              </span>
            </div>
          </footer>

          {stopDialogOpen && typeof document !== "undefined"
            ? createPortal(
                <div
                  className="chat-modal-backdrop"
                  onClick={(e) => {
                    if (e.target === e.currentTarget) setStopDialogOpen(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setStopDialogOpen(false);
                    }
                  }}
                >
                  <div
                    role="dialog"
                    aria-modal="true"
                    aria-label={zh ? `停止 ${source.agentName} 当前工作？` : `Stop ${source.agentName}'s current work?`}
                    className="chat-modal"
                    data-testid="sidebar-work-stop-dialog"
                    tabIndex={-1}
                  >
                    <header className="chat-modal-header">
                      <h2>
                        {zh ? `停止 ${source.agentName} 当前工作？` : `Stop ${source.agentName}'s current work?`}
                      </h2>
                    </header>
                    <div className="chat-modal-body">
                      <p>
                        {zh
                          ? `将立即中断 ${source.agentName} 正在进行的这一轮操作，它当前排队等待的其他消息也会一并暂停，直到下次重新触发。已经发出的消息或完成的操作不会被撤销。`
                          : `This will interrupt what ${source.agentName} is currently working on and pause any other queued messages until it is triggered again. Messages already sent and completed actions will not be undone.`}
                      </p>
                    </div>
                    <footer className="chat-modal-footer">
                      <button
                        type="button"
                        className="chat-modal-btn-ghost"
                        onClick={() => setStopDialogOpen(false)}
                      >
                        {zh ? "继续运行" : "Keep running"}
                      </button>
                      <button
                        type="button"
                        className="chat-modal-btn-primary im-work-confirm-stop"
                        data-testid="sidebar-work-confirm-stop"
                        onClick={() => void confirmStopFromDialog()}
                      >
                        {zh ? "确认停止" : "Confirm stop"}
                      </button>
                    </footer>
                  </div>
                </div>,
                document.body,
              )
            : null}
        </div>
      </WorkNavigationContext.Provider>
    </WorkspaceAgentContext.Provider>
  );
}
