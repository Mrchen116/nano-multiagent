import { humanizeModelLabel } from "../models/humanize-model-label";
import { defaultModelLabel } from "./agent-model-field";
import type { GuardrailStatus, WorkerRuntimeCatalogItem } from "./im-agent-config-api";
import { PersonalAgentPrivacyNote } from "../../personal-agent/personal-agent-privacy-note";
import { useSoloWorkspaceState } from "../../../desktop/solo-mode";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import { listConversations } from "../../chat/chat-api";
import { mentionNameMap, mentionPlainText } from "../../chat/components/mention-parser";
import type { AgentConfig } from "./im-agent-config-api";

import { Activity, ArrowRight, ArrowUpRight, Bot, ChevronDown, Cpu, Laptop, UsersRound } from "lucide-react";
import { workReads, workRequest } from "./agent-work-api";
import "./agent-overview.css";
import type { ReactNode } from "react";
import { ConversationAvatar } from "../../chat/components/avatar";
import { deviceStatusLabel, resolveAgentStatus, resolveDeviceStatus, type AgentDisplayStatus } from "../../chat/agent-presence";

function WorkPulse({agentId, agentStatus, onView}: {agentId: string; agentStatus?: AgentDisplayStatus; onView(): void}) {
  const {i18n} = useTranslation();
  const text = (zh: string, en: string) => i18n.language.startsWith("zh") ? zh : en;
  const activity = useQuery({
    queryKey: ["chat-work-activity", agentId],
    queryFn: ({signal}) => workRequest(workReads.activity(agentId), signal),
    retry: false,
    refetchOnMount: "always",
    refetchInterval: 15_000,
  });
  // A previous avatar popover may have cached an older activity read.
  const data = activity.isFetchedAfterMount ? activity.data : undefined;
  const effectiveStatus = agentStatus ?? (data ? resolveAgentStatus({
    node_status: data.node_connection_state,
    health: data.health ?? null,
    lifecycle_disabled: data.lifecycle_disabled,
    lifecycle_stopping: data.lifecycle_stopping,
  }) : undefined);
  const isDisabled = effectiveStatus === "disabled" || Boolean(data?.lifecycle_disabled);
  const isStopping = !isDisabled && (effectiveStatus === "stopping" || Boolean(data?.lifecycle_stopping));
  const isDegraded = !isDisabled && !isStopping && (effectiveStatus === "degraded" || data?.health?.state === "degraded");
  const online = !activity.isError && data?.node_connection_state === "online";
  const syncing = data?.record_sync_state === "catching_up";
  const status = isDisabled ? text("已停用", "Disabled")
    : isStopping ? text("正在停用", "Disabling")
    : activity.isError ? text("暂时无法获取工作状态", "Work status unavailable")
    : !data ? text("正在读取工作状态…", "Checking work status…")
    : data.node_connection_state === "offline" || effectiveStatus === "offline" ? text("设备离线", "Device offline")
    : isDegraded ? text("运行异常", "Degraded")
    : !online ? text("状态待确认", "Status unconfirmed")
    : data.main_execution === "waiting_permission" ? text("助手正在等待授权", "Waiting for permission")
    : data.main_execution === "running" ? text("助手正在工作", "Working")
    : data.main_execution === "idle" ? text("助手当前空闲", "Assistant idle")
    : syncing ? text("正在同步工作记录…", "Syncing work records…") : text("状态待确认", "Status unconfirmed");

  // Titles belong to running delegations. Tool output and old session names are not task summaries.
  const canShowWorkDetails = !isDisabled && !isStopping && !isDegraded && online;
  const current = canShowWorkDetails && data.record_sync_state === "current";
  const titles = current && data.running_count
    ? data.sessions.filter(item => item.status === "running" && item.title?.trim()).slice(0, 3)
    : [];
  const idle = current && data.main_execution === "idle" && data.running_count === 0 && data.waiting_permission_count === 0;
  // The counts exclude the main execution and can remain unknown after it is confirmed.
  let delegated = "";
  if (isDisabled) {
    delegated = text("重新启用后可以接收新工作", "Re-enable to receive new work");
  } else if (isStopping) {
    delegated = text("停用期间不接收新工作", "Not accepting new work while stopping");
  } else if (canShowWorkDetails) {
    const {running_count: running, waiting_permission_count: waiting} = data;
    if (data.record_sync_state === "current" && running !== null && waiting !== null) {
      const counts = [
        running && text(`${running} 个执行中`, `${running} running`),
        waiting && text(`${waiting} 个待授权`, `${waiting} awaiting permission`),
      ].filter(Boolean);
      if (counts.length) delegated = [text("已分派", "Delegated"), ...counts].join(" · ");
    } else {
      delegated = syncing ? text("分派状态同步中…", "Delegated work syncing…") : text("分派状态待确认", "Delegated work unconfirmed");
    }
  }
  const mainIdle = current && data.main_execution === "idle";
  const headline = mainIdle && data.waiting_permission_count
    ? text("有工作等你授权", "Permission needed")
    : mainIdle && data.running_count ? text("正在处理已分派的工作", "Delegated work in progress") : status;
  const waiting = canShowWorkDetails && (data.main_execution === "waiting_permission" ||
    (data.record_sync_state === "current" && data.running_count !== null && (data.waiting_permission_count ?? 0) > 0));
  const tone = isDisabled || isStopping || activity.isError || !data || data.node_connection_state === "offline" || effectiveStatus === "offline"
    ? "muted"
    : isDegraded || waiting
      ? "warning"
      : "healthy";
  return (
    <section className="agent-now">
      <h3>{text("当前工作", "Current work")}</h3>
      <div className="agent-pulse" data-tone={tone} data-idle={idle} data-waiting={waiting || isDegraded}>
        <Activity size={20} aria-hidden="true" />
        <div role="status">
          <strong>{headline}</strong>
          {delegated && <span>{delegated}</span>}
        </div>
        <button type="button" onClick={onView}>{text("查看工作", "View work")} <ArrowRight size={15} /></button>
      </div>
      {titles.length > 0 && <ul className="agent-live-list">
        {titles.map(item => <li key={item.session_id}>{item.title}</li>)}
      </ul>}
    </section>
  );
}

/** Saved settings remain separate from unsaved edits and live execution state. */
export function AgentOverviewPanel({
  config,
  model,
  runtimes,
  nodeName,
  nodeState,
  agentStatus,
  personal,
  guardrail,
  nodeId,
  children,
  onOpen,
  onConfigure,
}: {
  config: AgentConfig;
  model: string | null;
  runtimes: WorkerRuntimeCatalogItem[];
  nodeName: string;
  nodeState: string;
  agentStatus?: AgentDisplayStatus;
  personal: boolean;
  guardrail?: GuardrailStatus | null;
  nodeId?: string | null;
  children?: ReactNode;
  onConfigure(group?: string): void;
  onOpen(view: "work"): void;
}) {
  const { t, i18n } = useTranslation();
  const { isSoloPersonalOnly } = useSoloWorkspaceState();
  const zh = i18n.language.startsWith("zh");
  const mode =
    zh && !personal && config.work_mode !== "global"
      ? "独立对话"
      : t(personal ? "pa.label" : config.work_mode === "global" ? "agents.globalMode" : "agents.threadMode");
  const scope = t(
    config.collaboration_scope === "owner_only"
      ? "agents.form.behavior.ownerOnlyShort"
      : config.collaboration_scope === "project"
        ? "agents.form.behavior.projectShort"
        : "agents.form.behavior.team",
  );
  const external = (config.main_runtime ?? "dsh") !== "dsh";
  const fallback = external
    ? (runtimes.find((entry) => entry.runtime === config.main_runtime)?.default_model ?? null)
    : model;
  const savedModel = config.default_model ? humanizeModelLabel(config.default_model) : defaultModelLabel(external, fallback);
  const status = deviceStatusLabel(resolveDeviceStatus(nodeState), zh);
  const offline = resolveDeviceStatus(nodeState) === "offline";
  const guardrailModelLabel = humanizeModelLabel(guardrail?.model_display_name || guardrail?.model);
  const guardrailSummary = guardrail?.enabled
    ? zh
      ? `AI 安全把关（${guardrailModelLabel || "默认模型"}）${offline ? " · 离线缓存" : ""}`
      : `AI safety review (${guardrailModelLabel || "default"})${offline ? " · last known" : ""}`
    : !external
      ? zh
        ? "AI 安全把关（跟随助手模型）"
        : "AI safety review (follows assistant model)"
      : offline && !guardrail
        ? zh
          ? "电脑离线（暂无法确认）"
          : "Offline (unconfirmed)"
        : zh
          ? `未配模型 API（基础权限生效中）${offline ? " · 离线缓存" : ""}`
          : `No model API (standard permissions active)${offline ? " · last known" : ""}`;
  return (
    <section className="im-settings-overview agent-overview" aria-label={t("agents.detail.sections.overview")}>
      {config.work_mode === "global" && <WorkPulse agentId={config.agent_id} agentStatus={agentStatus} onView={() => onOpen("work")} />}
      {personal && (
        <PersonalAgentPrivacyNote
          compact
          runtime={config.main_runtime ?? "dsh"}
          privateScope={config.collaboration_scope === "owner_only"}
          soloMode={isSoloPersonalOnly}
          guardrail={guardrail}
          offline={offline}
          nodeId={nodeId ?? config.node_id}
          returnTo={`/settings/agents/${encodeURIComponent(config.agent_id)}?view=overview`}
        />
      )}
      {children}
      <details className="agent-technical">
        <summary>
          {zh ? "助手资料与技术详情" : "Technical details"}
          <ChevronDown size={16} />
        </summary>
        <div className="agent-facts">
          <div>
            <Bot />
            <span>{t("agents.mode")}</span>
            <strong>{mode}</strong>
          </div>
          <button type="button" onClick={() => onConfigure("behavior")}>
            <UsersRound />
            <span>{t("agents.form.behavior.scope")}</span>
            <strong>{scope}</strong>
            <ArrowUpRight />
          </button>
          <button type="button" onClick={() => onConfigure("model")}>
            <Cpu />
            <span>{t("agents.redesign.savedModel")}</span>
            <strong>{savedModel}</strong>
            <ArrowUpRight />
          </button>
          <button type="button" onClick={() => onConfigure("workspace")}>
            <Laptop />
            <span>{t("agents.device")}</span>
            <strong>
              {nodeName} · {status}
            </strong>
            <ArrowUpRight />
          </button>
        </div>
        <dl className="im-settings-metadata">
          <div>
            <dt>{t("agents.form.identity.agentId")}</dt>
            <dd>
              <code>{config.agent_id}</code>
            </dd>
          </div>
          <div>
            <dt>{t("agents.form.access.reasoning.label")}</dt>
            <dd>{config.reasoning_effort || t("agents.redesign.modelDefault")}</dd>
          </div>
          <div>
            <dt>{zh ? "安全审核" : "Safety review"}</dt>
            <dd data-testid="agent-overview-guardrail-fact">{guardrailSummary}</dd>
          </div>
          <div>
            <dt>{t("agents.form.workspace.workspaceRoot")}</dt>
            <dd>
              <code>{config.workspace_root || "—"}</code>
            </dd>
          </div>
          <div>
            <dt>{t("agents.form.workspace.profileVersion")}</dt>
            <dd>v{config.profile_version}</dd>
          </div>
          <div>
            <dt>{t("agents.form.workspace.lastUpdated")}</dt>
            <dd>{config.updated_at ? new Date(config.updated_at).toLocaleString() : "—"}</dd>
          </div>
        </dl>
      </details>
    </section>
  );
}

/** Only conversations already visible to this user are eligible for the Agent's list. */
export function AgentSessionsPanel({ agentId, onOpen }: { agentId: string; onOpen(path: string): void }) {
  const { t } = useTranslation();
  const userId = useAuthStore((state) => state.user?.id);
  const [search, setSearch] = useState("");
  const query = useQuery({ queryKey: ["chat", "conversations", userId], queryFn: listConversations });
  const sessions = (query.data ?? []).filter(
    (chat) =>
      chat.source_agent_id === agentId ||
      chat.participants.some((actor) => actor.type === "agent" && actor.id === agentId),
  );
  const visible = sessions
    .filter((chat) => chat.title.toLocaleLowerCase().includes(search.toLocaleLowerCase()))
    .sort((a, b) => (b.last_message_at ?? b.created_at).localeCompare(a.last_message_at ?? a.created_at));
  return (
    <section className="agent-sessions" aria-label={t("agents.detail.sections.sessions")}>
      <header className="im-settings-list-header">
        <h3>
          {t("agents.redesign.conversations")}
          {query.isSuccess && <span className="im-settings-count">{sessions.length}</span>}
        </h3>
        <input
          type="search"
          className="im-input im-settings-search"
          aria-label={t("agents.redesign.searchSessions")}
          placeholder={t("agents.redesign.searchSessions")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </header>
      {query.isPending && (
        <p className="im-settings-empty" role="status">
          {t("common.loading")}
        </p>
      )}
      {query.isError && (
        <div className="im-settings-empty" role="alert">
          {t("agents.redesign.sessionsFailed")}{" "}
          <button type="button" className="im-settings-action" onClick={() => void query.refetch()}>
            {t("agents.retry")}
          </button>
        </div>
      )}
      {query.isSuccess && visible.length === 0 && (
        <p className="im-settings-empty">{t(search ? "agents.redesign.noResults" : "agents.redesign.noSessions")}</p>
      )}
      {visible.map((chat) => (
        <Link
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
            event.preventDefault();
            onOpen(`/chat/${encodeURIComponent(chat.id)}`);
          }}
          className="im-settings-conversation"
          to={`/chat/${encodeURIComponent(chat.id)}`}
          key={chat.id}
        >
          <div className="agent-session-avatar">
            <ConversationAvatar groupLabel={chat.title} chat={chat} selfUserId={userId} size={38} />
          </div>
          <strong>{chat.title}</strong>
          <time dateTime={chat.last_message_at ?? chat.created_at}>
            {new Date(chat.last_message_at ?? chat.created_at).toLocaleDateString()}
          </time>
          {chat.last_message_preview && (
            <span>{mentionPlainText(chat.last_message_preview, mentionNameMap(chat.participants))}</span>
          )}
        </Link>
      ))}
    </section>
  );
}
