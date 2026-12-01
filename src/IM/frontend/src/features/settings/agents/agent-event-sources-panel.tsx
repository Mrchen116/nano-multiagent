import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { createConversation } from "../../chat/chat-api";
import {
  createAgentEventSource,
  deleteAgentEventSource,
  listAgentEventSources,
  listEventSourceRecent,
  retryAgentEventSource,
  rotateWebhookToken,
  startGmailOAuth,
  updateAgentEventSource,
  type EventDeliveryMode,
  type EventSourceType,
  type EventSourceView,
} from "./event-sources-api";
import { WebhookTokenModal } from "./webhook-token-modal";

export interface AgentEventSourcesPanelProps {
  agentId: string;
  agentName?: string;
  nodeStatus?: string | null;
  readOnly?: boolean;
}

interface SourceModalState {
  mode: "create" | "edit";
  editing?: EventSourceView;
  sourceType: EventSourceType;
  displayName: string;
  // Webhook fields
  defaultDelivery: EventDeliveryMode;
  overrideDelivery: "" | EventDeliveryMode;
  webhookNote: string;
  // Local plugin fields
  command: string;
  argsText: string;
  cwd: string;
  summaryNote: string;
  secretMode: "keep" | "replace";
  secretText: string;
  // Gmail fields
  pollIntervalSeconds: string;
  wakeKeywordsText: string;
  wakeSendersText: string;
}

function emptyModalState(sourceType: EventSourceType = "gmail"): SourceModalState {
  return {
    mode: "create",
    sourceType,
    displayName: sourceType === "gmail" ? "个人 Gmail 邮箱" : sourceType === "webhook" ? "快捷指令推送" : "本机自定义监听",
    defaultDelivery: "silent_inbox",
    overrideDelivery: "",
    webhookNote: "",
    command: "",
    argsText: "",
    cwd: "",
    summaryNote: "",
    secretMode: "replace",
    secretText: "",
    pollIntervalSeconds: "60",
    wakeKeywordsText: "航班, 改签, 登机, 异常登录, 紧急账单",
    wakeSendersText: "",
  };
}

function editModalState(source: EventSourceView): SourceModalState {
  const cfg = source.config ?? {};
  return {
    mode: "edit",
    editing: source,
    sourceType: source.source_type,
    displayName: source.display_name,
    defaultDelivery: (cfg.default_delivery as EventDeliveryMode) ?? "silent_inbox",
    overrideDelivery: (cfg.override_delivery as EventDeliveryMode | null) ?? "",
    webhookNote: typeof cfg.note === "string" ? cfg.note : "",
    command: typeof cfg.command === "string" ? cfg.command : "",
    argsText: Array.isArray(cfg.args) ? cfg.args.map(String).join("\n") : "",
    cwd: typeof cfg.cwd === "string" ? cfg.cwd : "",
    summaryNote: typeof cfg.summary_note === "string" ? cfg.summary_note : "",
    secretMode: "keep",
    secretText: "",
    pollIntervalSeconds: String(cfg.poll_interval_seconds ?? 60),
    wakeKeywordsText: Array.isArray(cfg.wake_keywords) ? cfg.wake_keywords.join(", ") : "",
    wakeSendersText: Array.isArray(cfg.wake_senders) ? cfg.wake_senders.join(", ") : "",
  };
}

function parseCsvList(raw: string): string[] {
  return raw
    .split(/[,，\n]/)
    .map(item => item.trim())
    .filter(Boolean);
}

function parseSecretLines(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function typeBadgeLabel(type: EventSourceType): string {
  if (type === "gmail") return "Gmail 邮箱";
  if (type === "webhook") return "通用外部推送";
  return "节点本地监听";
}

function statusMeta(source: EventSourceView): { label: string; dotClass: string; badgeClass: string } {
  if (!source.enabled || source.observed.runtime_state === "disabled") {
    return { label: "已停用", dotClass: "bg-slate-400", badgeClass: "bg-slate-100 text-slate-600" };
  }
  if (source.observed.runtime_state === "auth_expired") {
    return { label: "需重新授权", dotClass: "bg-amber-500", badgeClass: "bg-amber-50 text-amber-800 border border-amber-200" };
  }
  if (source.observed.runtime_state === "error") {
    return { label: "运行异常", dotClass: "bg-rose-500", badgeClass: "bg-rose-50 text-rose-700 border border-rose-200" };
  }
  if (source.observed.runtime_state === "starting") {
    return { label: "启动中", dotClass: "bg-sky-500", badgeClass: "bg-sky-50 text-sky-700" };
  }
  return { label: "运行中", dotClass: "bg-emerald-500", badgeClass: "bg-emerald-50 text-emerald-700" };
}

function formatTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function SourceRecentEvents({ agentId, sourceId }: { agentId: string; sourceId: string }) {
  const recentQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "event-sources", sourceId, "recent"],
    queryFn: () => listEventSourceRecent(agentId, sourceId, 20),
  });

  if (recentQuery.isLoading) {
    return <p className="m-0 py-2 text-[12px] text-slate-500">正在加载最近事件…</p>;
  }
  if (recentQuery.isError) {
    return (
      <p className="m-0 py-2 text-[12px] text-rose-600">
        无法加载最近事件：{String(recentQuery.error)}
      </p>
    );
  }
  const events = recentQuery.data?.events ?? [];
  if (events.length === 0) {
    return <p className="m-0 py-2 text-[12px] text-slate-500">暂无已接收事件。</p>;
  }
  return (
    <ul className="m-0 mt-2 list-none divide-y divide-slate-100 p-0">
      {events.map(item => (
        <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-[12px]">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={
                  item.delivery_mode === "immediate_wake"
                    ? "rounded-full bg-purple-50 px-2 py-0.5 text-[11px] font-medium text-purple-700"
                    : "rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                }
              >
                {item.delivery_mode === "immediate_wake" ? "及时唤醒" : "静默入箱"}
              </span>
              <span className="font-medium text-slate-900">{item.title}</span>
            </div>
            {item.summary ? (
              <p className="mt-0.5 mb-0 line-clamp-2 text-slate-500">{item.summary}</p>
            ) : null}
          </div>
          <span className="shrink-0 font-mono text-[11px] text-slate-400">
            {formatTime(item.occurred_at)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * External event source management panel for global-mode Agents.
 *
 * Supports Gmail OAuth, generic Webhook endpoints with one-time Bearer tokens,
 * and supervised local plugin processes, with offline read-only guards and
 * live recent-event observability.
 */
export function AgentEventSourcesPanel({
  agentId,
  agentName,
  nodeStatus,
  readOnly = false,
}: AgentEventSourcesPanelProps) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [modal, setModal] = useState<SourceModalState | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expandedRecent, setExpandedRecent] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [tokenReveal, setTokenReveal] = useState<{
    displayName: string;
    endpoint: string;
    token: string;
    rotated?: boolean;
  } | null>(null);

  const listQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "event-sources"],
    queryFn: () => listAgentEventSources(agentId),
  });

  const nodeOnline = (listQuery.data?.node_online ?? nodeStatus === "online") && !readOnly;
  const writesDisabled = !nodeOnline;
  const oauthStatus = searchParams.get("oauth");
  const oauthReason = searchParams.get("reason");

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["settings", "agents", agentId, "event-sources"] });

  const openChatMutation = useMutation({
    mutationFn: () =>
      createConversation({
        type: "direct",
        title: agentName || agentId,
        participants: [{ type: "agent", id: agentId, display_name: agentName || agentId }],
      }),
    onSuccess: async chat => {
      await queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
      navigate(`/chat/${chat.id}`);
    },
    onError: error => setActionError(error instanceof Error ? error.message : String(error)),
  });

  const saveMutation = useMutation({
    mutationFn: async (state: SourceModalState) => {
      const displayName = state.displayName.trim();
      if (!displayName) throw new Error("请填写事件源名称");
      let config: Record<string, unknown> = {};
      let secret: Record<string, string> | undefined;

      if (state.sourceType === "webhook") {
        config = {
          default_delivery: state.defaultDelivery,
          override_delivery: state.overrideDelivery || null,
          ...(state.webhookNote.trim() ? { note: state.webhookNote.trim() } : {}),
        };
      } else if (state.sourceType === "local_plugin") {
        const command = state.command.trim();
        if (!command) throw new Error("请填写本地监听程序的启动命令");
        const args = state.argsText
          .split("\n")
          .map(line => line.trim())
          .filter(Boolean);
        config = {
          command,
          args,
          ...(state.cwd.trim() ? { cwd: state.cwd.trim() } : {}),
          ...(state.summaryNote.trim() ? { summary_note: state.summaryNote.trim() } : {}),
        };
        if (state.mode === "create" || state.secretMode === "replace") {
          secret = parseSecretLines(state.secretText);
        }
      } else if (state.sourceType === "gmail") {
        const interval = Math.max(15, Math.min(3600, Number.parseInt(state.pollIntervalSeconds, 10) || 60));
        config = {
          poll_interval_seconds: interval,
          wake_keywords: parseCsvList(state.wakeKeywordsText),
          wake_senders: parseCsvList(state.wakeSendersText),
        };
      }

      if (state.mode === "create") {
        const created = await createAgentEventSource(agentId, {
          source_type: state.sourceType,
          display_name: displayName,
          config,
          ...(secret ? { secret } : {}),
        });
        if (state.sourceType === "gmail") {
          const started = await startGmailOAuth(agentId, created.source.source_id);
          return { created, oauthUrl: started.authorize_url };
        }
        return { created };
      }

      const updated = await updateAgentEventSource(agentId, state.editing!.source_id, {
        display_name: displayName,
        config,
        ...(state.sourceType === "local_plugin"
          ? {
              secret_mode: state.secretMode,
              ...(state.secretMode === "replace" ? { secret: secret ?? {} } : {}),
            }
          : {}),
        expected_revision: state.editing!.source_revision,
      });
      return { updated };
    },
    onSuccess: async result => {
      setModal(null);
      setModalError(null);
      setActionError(null);
      await invalidate();
      if ("oauthUrl" in result && result.oauthUrl) {
        window.location.assign(result.oauthUrl);
        return;
      }
      const created = "created" in result ? result.created : undefined;
      if (created?.webhook_token && created.source.webhook_endpoint) {
        setTokenReveal({
          displayName: created.source.display_name,
          endpoint: created.source.webhook_endpoint,
          token: created.webhook_token,
          rotated: false,
        });
      }
    },
    onError: error => {
      setModalError(error instanceof Error ? error.message : String(error));
    },
  });

  const toggleMutation = useMutation({
    mutationFn: (source: EventSourceView) =>
      updateAgentEventSource(agentId, source.source_id, {
        enabled: !source.enabled,
        expected_revision: source.source_revision,
      }),
    onSuccess: () => {
      setActionError(null);
      void invalidate();
    },
    onError: error => setActionError(error instanceof Error ? error.message : String(error)),
  });

  const deleteMutation = useMutation({
    mutationFn: (sourceId: string) => deleteAgentEventSource(agentId, sourceId),
    onSuccess: () => {
      setActionError(null);
      void invalidate();
    },
    onError: error => setActionError(error instanceof Error ? error.message : String(error)),
  });

  const rotateMutation = useMutation({
    mutationFn: (sourceId: string) => rotateWebhookToken(agentId, sourceId),
    onSuccess: async res => {
      setActionError(null);
      await invalidate();
      if (res.source.webhook_endpoint) {
        setTokenReveal({
          displayName: res.source.display_name,
          endpoint: res.source.webhook_endpoint,
          token: res.webhook_token,
          rotated: true,
        });
      }
    },
    onError: error => setActionError(error instanceof Error ? error.message : String(error)),
  });

  const retryMutation = useMutation({
    mutationFn: (sourceId: string) => retryAgentEventSource(agentId, sourceId),
    onSuccess: () => {
      setActionError(null);
      void invalidate();
    },
    onError: error => setActionError(error instanceof Error ? error.message : String(error)),
  });

  const reauthMutation = useMutation({
    mutationFn: (sourceId: string) => startGmailOAuth(agentId, sourceId),
    onSuccess: res => {
      window.location.assign(res.authorize_url);
    },
    onError: error => setActionError(error instanceof Error ? error.message : String(error)),
  });

  const sources = listQuery.data?.sources ?? [];

  const clearOAuthBanner = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("oauth");
    next.delete("reason");
    next.delete("source_id");
    setSearchParams(next, { replace: true });
  };

  return (
    <section
      className="space-y-4"
      aria-label="外部事件源"
      data-testid="agent-event-sources-panel"
    >
      <div className="flex flex-col gap-3 border-b border-[var(--im-border)] pb-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-[16px] font-semibold text-slate-900">外部事件源</h3>
          <p className="mt-1 mb-0 text-[13px] text-slate-500">
            接入 Gmail、通用 Webhook 或本机监听程序，让助手在空闲时静默沉淀信息，紧急事项及时唤醒。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="im-settings-action"
            disabled={writesDisabled || openChatMutation.isPending}
            onClick={() => openChatMutation.mutate()}
            data-testid="event-sources-chat-assist-btn"
          >
            去聊天让助手帮我接入
          </button>
          <button
            type="button"
            className="rounded-lg bg-[var(--im-accent)] px-3.5 py-2 text-[13px] font-medium text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={writesDisabled}
            onClick={() => {
              setModalError(null);
              setModal(emptyModalState("gmail"));
            }}
            data-testid="event-sources-add-btn"
          >
            + 添加事件源
          </button>
        </div>
      </div>

      {writesDisabled ? (
        <div
          role="status"
          data-testid="event-sources-offline-banner"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900"
        >
          当前设备离线或处于只读状态，仅支持查看事件源与最近记录；设备恢复在线后可新增、编辑或重启事件源。
        </div>
      ) : null}

      {oauthStatus ? (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-3 text-[13px] ${
            oauthStatus === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          <span>
            {oauthStatus === "success"
              ? "Gmail 授权已完成，节点正在启动增量监听。"
              : `Gmail 授权未完成${oauthReason ? `（${oauthReason}）` : ""}，请稍后重试。`}
          </span>
          <button
            type="button"
            className="text-[12px] font-medium underline"
            onClick={clearOAuthBanner}
          >
            知道了
          </button>
        </div>
      ) : null}

      {actionError ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-800">
          {actionError}
        </div>
      ) : null}

      {listQuery.isLoading ? (
        <p className="text-[13px] text-slate-500">正在加载外部事件源…</p>
      ) : listQuery.isError ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-[13px] text-rose-700">
          无法加载外部事件源：{String(listQuery.error)}
          <button
            type="button"
            className="ml-3 underline"
            onClick={() => void listQuery.refetch()}
          >
            重试
          </button>
        </div>
      ) : sources.length === 0 ? (
        <div
          data-testid="event-sources-empty"
          className="rounded-2xl border border-dashed border-[var(--im-border)] bg-white px-6 py-10 text-center"
        >
          <p className="m-0 text-[14px] font-medium text-slate-800">尚未配置外部事件源</p>
          <p className="mx-auto mt-1.5 mb-0 max-w-[420px] text-[13px] text-slate-500">
            你可以接入个人 Gmail 邮箱、创建专属 Webhook 地址供手机快捷指令推送，或在聊天中让助手帮你编写并注册本机 SDK 监听脚本。
          </p>
          <button
            type="button"
            className="mt-4 rounded-lg bg-[var(--im-accent)] px-4 py-2 text-[13px] font-medium text-white transition hover:opacity-95 disabled:opacity-50"
            disabled={writesDisabled}
            onClick={() => {
              setModalError(null);
              setModal(emptyModalState("gmail"));
            }}
          >
            + 添加第一个事件源
          </button>
        </div>
      ) : (
        <div className="divide-y divide-[var(--im-border)] rounded-2xl border border-[var(--im-border)] bg-white">
          {sources.map(source => {
            const status = statusMeta(source);
            const recentOpen = Boolean(expandedRecent[source.source_id]);
            const isError = source.observed.runtime_state === "error" || source.observed.runtime_state === "auth_expired";

            return (
              <article
                key={source.source_id}
                data-testid={`event-source-item-${source.source_id}`}
                className="p-4 sm:p-5"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        {typeBadgeLabel(source.source_type)}
                      </span>
                      <h4 className="m-0 text-[15px] font-semibold text-slate-900">
                        {source.display_name}
                      </h4>
                      <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${status.badgeClass}`}>
                        <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
                        {status.label}
                      </span>
                    </div>

                    <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-slate-500">
                      {source.source_type === "gmail" ? (
                        <>
                          {typeof source.config.account_email === "string" && source.config.account_email ? (
                            <span>账号：{source.config.account_email}</span>
                          ) : null}
                          <span>检查间隔：{String(source.config.poll_interval_seconds ?? 60)} 秒</span>
                          {Array.isArray(source.config.wake_keywords) && source.config.wake_keywords.length > 0 ? (
                            <span>唤醒词：{source.config.wake_keywords.join("、")}</span>
                          ) : null}
                        </>
                      ) : source.source_type === "webhook" ? (
                        <>
                          <span className="break-all font-mono text-[11px] text-slate-600">
                            {source.webhook_endpoint}
                          </span>
                          {source.webhook_token_preview ? (
                            <span>令牌：{source.webhook_token_preview}</span>
                          ) : null}
                          <span>
                            默认投递：
                            {source.config.default_delivery === "immediate_wake" ? "及时唤醒" : "静默入箱"}
                          </span>
                          {source.observed.rejected_count > 0 ? (
                            <span className="text-amber-700">
                              已拦截无效请求 {source.observed.rejected_count} 次
                            </span>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <span className="break-all font-mono text-[11px] text-slate-700">
                            {String(source.config.command ?? "")}
                            {Array.isArray(source.config.args) && source.config.args.length > 0
                              ? ` ${source.config.args.join(" ")}`
                              : ""}
                          </span>
                          {typeof source.config.cwd === "string" && source.config.cwd ? (
                            <span className="break-all">目录：{source.config.cwd}</span>
                          ) : null}
                          {source.secret_configured ? <span>已配置环境变量凭据</span> : null}
                        </>
                      )}
                      {source.observed.last_activity_at ? (
                        <span>最近活跃：{formatTime(source.observed.last_activity_at)}</span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="im-settings-action text-[12px]"
                      disabled={writesDisabled || toggleMutation.isPending}
                      onClick={() => toggleMutation.mutate(source)}
                      aria-label={source.enabled ? `停用 ${source.display_name}` : `启用 ${source.display_name}`}
                    >
                      {source.enabled ? "停用" : "启用"}
                    </button>

                    {source.source_type === "webhook" && source.webhook_endpoint ? (
                      <>
                        <button
                          type="button"
                          className="im-settings-action text-[12px]"
                          onClick={async () => {
                            try {
                              await navigator.clipboard.writeText(source.webhook_endpoint!);
                              setCopiedId(source.source_id);
                              setTimeout(() => setCopiedId(prev => (prev === source.source_id ? null : prev)), 2000);
                            } catch { /* ignore */ }
                          }}
                        >
                          {copiedId === source.source_id ? "已复制地址" : "复制地址"}
                        </button>
                        <button
                          type="button"
                          className="im-settings-action text-[12px]"
                          disabled={writesDisabled || rotateMutation.isPending}
                          onClick={() => rotateMutation.mutate(source.source_id)}
                        >
                          轮换令牌
                        </button>
                      </>
                    ) : null}

                    <button
                      type="button"
                      className="im-settings-action text-[12px]"
                      disabled={writesDisabled}
                      onClick={() => {
                        setModalError(null);
                        setModal(editModalState(source));
                      }}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                      disabled={writesDisabled || deleteMutation.isPending}
                      onClick={() => deleteMutation.mutate(source.source_id)}
                    >
                      删除
                    </button>
                  </div>
                </div>

                {isError ? (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/75 px-3.5 py-2.5 text-[12px] text-amber-950">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {source.observed.runtime_state === "auth_expired"
                          ? "授权已失效或尚未完成，事件监听已暂停。重新授权后将自动恢复。"
                          : "事件源运行出现异常，请检查配置或尝试重新启动。"}
                      </span>
                      <div className="flex items-center gap-2">
                        {source.source_type === "gmail" && source.observed.runtime_state === "auth_expired" ? (
                          <button
                            type="button"
                            className="rounded-md bg-[var(--im-accent)] px-2.5 py-1 text-[12px] font-medium text-white disabled:opacity-50"
                            disabled={writesDisabled || reauthMutation.isPending}
                            onClick={() => reauthMutation.mutate(source.source_id)}
                          >
                            重新授权
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[12px] font-medium text-amber-900 disabled:opacity-50"
                            disabled={writesDisabled || retryMutation.isPending}
                            onClick={() => retryMutation.mutate(source.source_id)}
                          >
                            立即重试
                          </button>
                        )}
                      </div>
                    </div>
                    {(source.observed.error_code || source.observed.error_message) ? (
                      <details className="mt-1.5 text-[11px] text-amber-900/80">
                        <summary className="cursor-pointer select-none">查看诊断详情</summary>
                        <p className="mt-1 mb-0 font-mono break-all">
                          {[source.observed.error_code, source.observed.error_message].filter(Boolean).join(": ")}
                        </p>
                      </details>
                    ) : null}
                  </div>
                ) : null}

                <div className="mt-3 border-t border-slate-100 pt-2">
                  <button
                    type="button"
                    className="text-[12px] font-medium text-slate-600 hover:text-slate-900"
                    aria-expanded={recentOpen}
                    onClick={() =>
                      setExpandedRecent(prev => ({ ...prev, [source.source_id]: !prev[source.source_id] }))
                    }
                  >
                    {recentOpen ? "▾ 收起最近事件" : "▸ 查看最近事件"}
                  </button>
                  {recentOpen ? (
                    <SourceRecentEvents agentId={agentId} sourceId={source.source_id} />
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {modal ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={modal.mode === "create" ? "添加外部事件源" : "编辑外部事件源"}
          data-testid="event-source-modal"
        >
          <div className="max-h-[90vh] w-full max-w-[560px] overflow-y-auto rounded-2xl border border-[var(--im-border)] bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between gap-3">
              <h3 className="m-0 text-[16px] font-semibold text-slate-900">
                {modal.mode === "create" ? "添加外部事件源" : "编辑外部事件源"}
              </h3>
              <button
                type="button"
                className="text-[13px] font-medium text-[var(--im-accent)] hover:underline"
                onClick={() => setModal(null)}
              >
                关闭
              </button>
            </div>

            {modal.mode === "create" ? (
              <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3" role="radiogroup" aria-label="事件源类型">
                {([
                  {
                    type: "gmail" as const,
                    title: "Gmail 邮箱",
                    desc: "内置官方源 · 授权接入与增量监听",
                  },
                  {
                    type: "webhook" as const,
                    title: "通用外部推送",
                    desc: "专属推送地址 + 令牌（快捷指令/Webhook）",
                  },
                  {
                    type: "local_plugin" as const,
                    title: "节点本地监听",
                    desc: "受管本地程序（局域网/自定义脚本）",
                  },
                ]).map(option => {
                  const selected = modal.sourceType === option.type;
                  return (
                    <button
                      key={option.type}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      data-testid={`event-source-type-${option.type}`}
                      className={`rounded-xl border p-3 text-left transition ${
                        selected
                          ? "border-[var(--im-accent)] bg-purple-50/60"
                          : "border-slate-200 bg-white hover:border-slate-300"
                      }`}
                      onClick={() => setModal(emptyModalState(option.type))}
                    >
                      <div className="text-[13px] font-semibold text-slate-900">{option.title}</div>
                      <div className="mt-1 text-[11px] leading-snug text-slate-500">{option.desc}</div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="mt-3">
                <span className="rounded-md bg-slate-100 px-2.5 py-1 text-[12px] font-medium text-slate-700">
                  类型已锁定：{typeBadgeLabel(modal.sourceType)}
                </span>
              </div>
            )}

            <form
              className="mt-4 space-y-3.5"
              onSubmit={e => {
                e.preventDefault();
                setModalError(null);
                saveMutation.mutate(modal);
              }}
            >
              <div>
                <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-display-name">
                  事件源名称
                </label>
                <input
                  id="es-display-name"
                  type="text"
                  required
                  maxLength={80}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                  value={modal.displayName}
                  onChange={e => setModal(prev => (prev ? { ...prev, displayName: e.target.value } : prev))}
                />
              </div>

              {modal.sourceType === "gmail" ? (
                <>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-interval">
                      检查间隔（秒）
                    </label>
                    <input
                      id="es-gmail-interval"
                      type="number"
                      min={15}
                      max={3600}
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                      value={modal.pollIntervalSeconds}
                      onChange={e => setModal(prev => (prev ? { ...prev, pollIntervalSeconds: e.target.value } : prev))}
                    />
                    <p className="mt-1 mb-0 text-[11px] text-slate-500">
                      节点按增量变化定期检查新邮件，仅在有新变化时拉取摘要。
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-keywords">
                      及时唤醒关键词（逗号分隔）
                    </label>
                    <input
                      id="es-gmail-keywords"
                      type="text"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                      value={modal.wakeKeywordsText}
                      onChange={e => setModal(prev => (prev ? { ...prev, wakeKeywordsText: e.target.value } : prev))}
                    />
                    <p className="mt-1 mb-0 text-[11px] text-slate-500">
                      命中则立即唤醒；其余常规收件箱邮件静默入箱；推广与垃圾邮件自动忽略。
                    </p>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-senders">
                      及时唤醒发件人（可选，逗号分隔）
                    </label>
                    <input
                      id="es-gmail-senders"
                      type="text"
                      placeholder="例如 alerts@bank.com, vip@company.com"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                      value={modal.wakeSendersText}
                      onChange={e => setModal(prev => (prev ? { ...prev, wakeSendersText: e.target.value } : prev))}
                    />
                  </div>
                </>
              ) : null}

              {modal.sourceType === "webhook" ? (
                <>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-delivery">
                      默认投递方式
                    </label>
                    <select
                      id="es-webhook-delivery"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900"
                      value={modal.defaultDelivery}
                      onChange={e =>
                        setModal(prev => (prev ? { ...prev, defaultDelivery: e.target.value as EventDeliveryMode } : prev))
                      }
                    >
                      <option value="silent_inbox">静默入箱（默认）</option>
                      <option value="immediate_wake">及时唤醒</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-override">
                      强制覆写策略（可选）
                    </label>
                    <select
                      id="es-webhook-override"
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900"
                      value={modal.overrideDelivery}
                      onChange={e =>
                        setModal(prev =>
                          prev ? { ...prev, overrideDelivery: e.target.value as "" | EventDeliveryMode } : prev,
                        )
                      }
                    >
                      <option value="">不覆写（尊重推送请求中的 delivery 字段）</option>
                      <option value="silent_inbox">全部强制静默入箱</option>
                      <option value="immediate_wake">全部强制及时唤醒</option>
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-note">
                      备注（可选）
                    </label>
                    <input
                      id="es-webhook-note"
                      type="text"
                      placeholder="例如：iPhone 快捷指令自动化推送"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                      value={modal.webhookNote}
                      onChange={e => setModal(prev => (prev ? { ...prev, webhookNote: e.target.value } : prev))}
                    />
                  </div>
                </>
              ) : null}

              {modal.sourceType === "local_plugin" ? (
                <>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-command">
                      启动命令 (command)
                    </label>
                    <input
                      id="es-plugin-command"
                      type="text"
                      required
                      placeholder="例如 python3 或 /usr/local/bin/node"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[13px] text-slate-900"
                      value={modal.command}
                      onChange={e => setModal(prev => (prev ? { ...prev, command: e.target.value } : prev))}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-args">
                      启动参数（每行一个参数）
                    </label>
                    <textarea
                      id="es-plugin-args"
                      rows={2}
                      placeholder="./watch.py"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[12px] text-slate-900"
                      value={modal.argsText}
                      onChange={e => setModal(prev => (prev ? { ...prev, argsText: e.target.value } : prev))}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-cwd">
                      工作目录（可选）
                    </label>
                    <input
                      id="es-plugin-cwd"
                      type="text"
                      placeholder="例如 ~/.nano/event-plugins/my-watcher"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[13px] text-slate-900"
                      value={modal.cwd}
                      onChange={e => setModal(prev => (prev ? { ...prev, cwd: e.target.value } : prev))}
                    />
                  </div>
                  {modal.mode === "edit" ? (
                    <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                      <span className="block text-[12px] font-semibold text-slate-700">环境变量凭据处理</span>
                      <div className="flex flex-wrap gap-4 text-[12px] text-slate-700">
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="radio"
                            name="secret-mode"
                            checked={modal.secretMode === "keep"}
                            onChange={() => setModal(prev => (prev ? { ...prev, secretMode: "keep" } : prev))}
                          />
                          保留现有凭据
                        </label>
                        <label className="inline-flex items-center gap-1.5">
                          <input
                            type="radio"
                            name="secret-mode"
                            checked={modal.secretMode === "replace"}
                            onChange={() => setModal(prev => (prev ? { ...prev, secretMode: "replace" } : prev))}
                          />
                          替换或清空凭据
                        </label>
                      </div>
                    </div>
                  ) : null}
                  {modal.mode === "create" || modal.secretMode === "replace" ? (
                    <div>
                      <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-secret">
                        环境变量凭据（可选，每行 KEY=VALUE，端到端加密下发节点）
                      </label>
                      <textarea
                        id="es-plugin-secret"
                        rows={3}
                        placeholder="API_TOKEN=..."
                        className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[12px] text-slate-900"
                        value={modal.secretText}
                        onChange={e => setModal(prev => (prev ? { ...prev, secretText: e.target.value } : prev))}
                      />
                    </div>
                  ) : null}
                </>
              ) : null}

              {modalError ? (
                <p role="alert" className="m-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
                  {modalError}
                </p>
              ) : null}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  className="im-settings-action"
                  onClick={() => setModal(null)}
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saveMutation.isPending}
                  data-testid="event-source-modal-submit"
                  className="rounded-lg bg-[var(--im-accent)] px-4 py-2 text-[13px] font-medium text-white transition hover:opacity-95 disabled:opacity-50"
                >
                  {saveMutation.isPending
                    ? "保存中…"
                    : modal.mode === "create" && modal.sourceType === "gmail"
                      ? "保存并前往 Google 授权"
                      : "保存"}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {tokenReveal ? (
        <WebhookTokenModal
          displayName={tokenReveal.displayName}
          endpoint={tokenReveal.endpoint}
          token={tokenReveal.token}
          rotated={tokenReveal.rotated}
          onClose={() => setTokenReveal(null)}
        />
      ) : null}
    </section>
  );
}
