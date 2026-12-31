import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCredentialProtection } from "../../node-secrets";
import { useAuthStore } from "../../auth/auth-store";
import { useState, useEffect, useRef, useCallback } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { copyText } from "../../../clipboard";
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
  defaultDelivery: EventDeliveryMode;
  overrideDelivery: "" | EventDeliveryMode;
  webhookNote: string;
  command: string;
  argsText: string;
  cwd: string;
  summaryNote: string;
  secretMode: "keep" | "replace";
  secretText: string;
  pollIntervalSeconds: string;
  wakeKeywordsText: string;
  wakeSendersText: string;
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

function formatTime(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(locale);
}

function SourceRecentEvents({ agentId, sourceId }: { agentId: string; sourceId: string }) {
  const { t, i18n } = useTranslation();
  const recentQuery = useQuery({
    queryKey: ["settings", "agents", agentId, "event-sources", sourceId, "recent"],
    queryFn: () => listEventSourceRecent(agentId, sourceId, 20),
  });

  if (recentQuery.isLoading) {
    return <p className="m-0 py-2 text-[12px] text-slate-500">{t("agents.eventSources.recent.loading")}</p>;
  }
  if (recentQuery.isError && recentQuery.data === undefined) {
    return (
      <p className="m-0 py-2 text-[12px] text-rose-600">
        {t("agents.eventSources.recent.error", { error: String(recentQuery.error) })}
      </p>
    );
  }
  const events = recentQuery.data?.events ?? [];
  const recentStaleNotice = recentQuery.isError ? (
    <p role="status" className="m-0 py-2 text-[12px] text-rose-600">
      {t("agents.eventSources.recent.error", { error: String(recentQuery.error) })}
    </p>
  ) : null;
  if (events.length === 0) {
    return (
      <>
        {recentStaleNotice}
        <p className="m-0 py-2 text-[12px] text-slate-500">{t("agents.eventSources.recent.empty")}</p>
      </>
    );
  }
  return (
    <>
      {recentStaleNotice}
      <ul className="m-0 mt-2 list-none divide-y divide-slate-100 p-0">
      {events.map(item => (
        <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-2 text-[12px]">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                className={
                  item.delivery_mode === "immediate_wake"
                    ? "rounded-full bg-[var(--im-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--im-text)]"
                    : "rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                }
              >
                {item.delivery_mode === "immediate_wake"
                  ? t("agents.eventSources.delivery.immediate_wake")
                  : t("agents.eventSources.delivery.silent_inbox")}
              </span>
              <span className="font-medium text-slate-900">{item.title}</span>
            </div>
            {item.summary ? (
              <p className="mt-0.5 mb-0 line-clamp-2 text-slate-500">{item.summary}</p>
            ) : null}
          </div>
          <span className="shrink-0 font-mono text-[11px] text-slate-400">
            {formatTime(item.occurred_at, i18n.language)}
          </span>
        </li>
      ))}
      </ul>
    </>
  );
}

/**
 * External event source management panel for global-mode Agents.
 *
 * Modals are portaled outside AgentDetailPage's outer `<form>` and use explicit
 * button handlers (no nested `<form>`) to prevent native browser form submissions.
 */
export function AgentEventSourcesPanel({
  agentId,
  agentName,
  nodeStatus,
  readOnly = false,
}: AgentEventSourcesPanelProps) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [modal, setModal] = useState<SourceModalState | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [deletingSource, setDeletingSource] = useState<EventSourceView | null>(null);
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
  const ownerId = useAuthStore(state => state.user?.owner_id);
  const nodeId = listQuery.data?.node_id;
  const pluginProtection = useCredentialProtection(nodeOnline && modal?.sourceType === "local_plugin" ? nodeId : undefined, "event-source");
  const gmailProtection = useCredentialProtection(nodeOnline && (modal?.sourceType === "gmail"
    || listQuery.data?.sources.some(s => s.source_type === "gmail")) ? nodeId : undefined, "gmail");
  const draft = useRef<{nodeId: string; sourceId?: string} | null>(null);
  useEffect(() => {
    setModal(null);
    setTokenReveal(null);
  }, [agentId, nodeId, ownerId]);
  useEffect(() => {
    if (!modal || modal.sourceType !== "local_plugin") draft.current = null;
  }, [modal]);
  const gmailOAuthConfigured = listQuery.data?.capabilities?.gmail_oauth_configured ?? true;
  const oauthStatus = searchParams.get("oauth");
  const oauthReason = searchParams.get("reason");

  const emptyModalState = (sourceType: EventSourceType = "gmail"): SourceModalState => ({
    mode: "create",
    sourceType,
    displayName:
      sourceType === "gmail"
        ? t("agents.eventSources.modal.defaultGmailName")
        : sourceType === "webhook"
          ? t("agents.eventSources.modal.defaultWebhookName")
          : t("agents.eventSources.modal.defaultPluginName"),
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
    wakeKeywordsText: t("agents.eventSources.modal.defaultKeywords"),
    wakeSendersText: "",
  });

  const editModalState = (source: EventSourceView): SourceModalState => {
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
  };

  const typeBadgeLabel = (type: EventSourceType) => t(`agents.eventSources.type.${type}`);

  const statusMeta = (source: EventSourceView) => {
    if (!source.enabled || source.observed.runtime_state === "disabled") {
      return {
        label: t("agents.eventSources.status.disabled"),
        dotClass: "bg-slate-400",
        badgeClass: "bg-slate-100 text-slate-600",
      };
    }
    if (source.observed.runtime_state === "auth_expired") {
      return {
        label: t("agents.eventSources.status.auth_expired"),
        dotClass: "bg-amber-500",
        badgeClass: "bg-amber-50 text-amber-800 border border-amber-200",
      };
    }
    if (source.observed.runtime_state === "error") {
      return {
        label: t("agents.eventSources.status.error"),
        dotClass: "bg-rose-500",
        badgeClass: "bg-rose-50 text-rose-700 border border-rose-200",
      };
    }
    if (source.observed.runtime_state === "starting") {
      return {
        label: t("agents.eventSources.status.starting"),
        dotClass: "bg-sky-500",
        badgeClass: "bg-sky-50 text-sky-700",
      };
    }
    return {
      label: t("agents.eventSources.status.running"),
      dotClass: "bg-emerald-500",
      badgeClass: "bg-emerald-50 text-emerald-700",
    };
  };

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
    gcTime: 0,
    mutationFn: async () => {
      const state = modal!;
      const displayName = state.displayName.trim();
      if (!displayName) throw new Error(t("agents.eventSources.modal.nameRequired"));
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
        if (!command) throw new Error(t("agents.eventSources.modal.pluginCommandRequired"));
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
        }, secret && nodeId ? (draft.current ??= { nodeId }) : undefined);
        if (state.sourceType === "gmail") {
          if (!gmailOAuthConfigured) {
            return { created, gmailOAuthSkipped: true as const };
          }
          try {
            const started = await startGmailOAuth(agentId, created.source.source_id);
            return { created, oauthUrl: started.authorize_url };
          } catch (oauthErr) {
            // Avoid leaving the create modal open after the source is already persisted (prevents duplicates on retry).
            return {
              created,
              gmailOAuthError: oauthErr instanceof Error ? oauthErr.message : String(oauthErr),
            };
          }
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
      }, state.editing);
      return { updated };
    },
    onSuccess: async result => {
      setModal(null);
      setModalError(null);
      setActionError(null);
      setActionNotice(null);
      await invalidate();
      if ("oauthUrl" in result && result.oauthUrl) {
        window.location.assign(result.oauthUrl);
        return;
      }
      if ("gmailOAuthSkipped" in result && result.gmailOAuthSkipped) {
        setActionNotice(t("agents.eventSources.banner.gmailSavedNoOAuth"));
        return;
      }
      if ("gmailOAuthError" in result && result.gmailOAuthError) {
        setActionNotice(result.gmailOAuthError);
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
      setDeletingSource(null);
      setActionError(null);
      void invalidate();
    },
    onError: error => {
      setDeletingSource(null);
      setActionError(error instanceof Error ? error.message : String(error));
    },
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
  const showProposalSource = useCallback((node: HTMLElement | null) => {
    node?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const clearOAuthBanner = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("oauth");
    next.delete("reason");
    next.delete("source_id");
    setSearchParams(next, { replace: true });
  };

  const renderModal = () => {
    if (!modal) return null;
    const dialog = (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
        role="dialog"
        aria-modal="true"
        aria-label={
          modal.mode === "create"
            ? t("agents.eventSources.modal.createTitle")
            : t("agents.eventSources.modal.editTitle")
        }
        data-testid="event-source-modal"
      >
        <div className="max-h-[90vh] w-full max-w-[560px] overflow-y-auto rounded-2xl border border-[var(--im-border)] bg-white p-6 shadow-xl">
          <div className="flex items-center justify-between gap-3">
            <h3 className="m-0 text-[16px] font-semibold text-slate-900">
              {modal.mode === "create"
                ? t("agents.eventSources.modal.createTitle")
                : t("agents.eventSources.modal.editTitle")}
            </h3>
            <button
              type="button"
              className="text-[13px] font-medium text-[var(--im-action)] hover:underline"
              onClick={() => setModal(null)}
            >
              {t("agents.eventSources.actions.close")}
            </button>
          </div>

          {modal.mode === "create" ? (
            <div
              className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-3"
              role="radiogroup"
              aria-label={t("agents.eventSources.modal.typeGroupLabel")}
            >
              {(["gmail", "webhook", "local_plugin"] as const).map(type => {
                const selected = modal.sourceType === type;
                return (
                  <button
                    key={type}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`event-source-type-${type}`}
                    className={`rounded-xl border p-3 text-left transition ${
                      selected
                        ? "border-[var(--im-action)] bg-[var(--im-tint-surface)]"
                        : "border-slate-200 bg-white hover:border-slate-300"
                    }`}
                    onClick={() => {
                      setModalError(null);
                      setModal(emptyModalState(type));
                    }}
                  >
                    <div className="text-[13px] font-semibold text-slate-900">
                      {t(`agents.eventSources.type.${type}`)}
                    </div>
                    <div className="mt-1 text-[11px] leading-snug text-slate-500">
                      {t(`agents.eventSources.type.${type}Desc`)}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="mt-3">
              <span className="rounded-md bg-slate-100 px-2.5 py-1 text-[12px] font-medium text-slate-700">
                {t("agents.eventSources.modal.typeLocked", { type: typeBadgeLabel(modal.sourceType) })}
              </span>
            </div>
          )}

          <div className="mt-4 space-y-3.5">
            {modal.mode === "create" && modal.sourceType === "gmail" && !gmailOAuthConfigured ? (
              <div
                role="note"
                className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] text-amber-900"
              >
                {t("agents.eventSources.banner.gmailNotConfigured")}
              </div>
            ) : null}

            <div>
              <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-display-name">
                {t("agents.eventSources.modal.nameLabel")}
              </label>
              <input
                id="es-display-name"
                type="text"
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
                    {t("agents.eventSources.modal.gmailIntervalLabel")}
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
                    {t("agents.eventSources.modal.gmailIntervalHelp")}
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-keywords">
                    {t("agents.eventSources.modal.gmailKeywordsLabel")}
                  </label>
                  <input
                    id="es-gmail-keywords"
                    type="text"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-[13px] text-slate-900"
                    value={modal.wakeKeywordsText}
                    onChange={e => setModal(prev => (prev ? { ...prev, wakeKeywordsText: e.target.value } : prev))}
                  />
                  <p className="mt-1 mb-0 text-[11px] text-slate-500">
                    {t("agents.eventSources.modal.gmailKeywordsHelp")}
                  </p>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-gmail-senders">
                    {t("agents.eventSources.modal.gmailSendersLabel")}
                  </label>
                  <input
                    id="es-gmail-senders"
                    type="text"
                    placeholder={t("agents.eventSources.modal.gmailSendersPlaceholder")}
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
                    {t("agents.eventSources.modal.webhookDeliveryLabel")}
                  </label>
                  <select
                    id="es-webhook-delivery"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-[13px] text-slate-900"
                    value={modal.defaultDelivery}
                    onChange={e =>
                      setModal(prev => (prev ? { ...prev, defaultDelivery: e.target.value as EventDeliveryMode } : prev))
                    }
                  >
                    <option value="silent_inbox">{t("agents.eventSources.delivery.defaultSilent")}</option>
                    <option value="immediate_wake">{t("agents.eventSources.delivery.defaultWake")}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-override">
                    {t("agents.eventSources.delivery.overrideLabel")}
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
                    <option value="">{t("agents.eventSources.delivery.overrideNone")}</option>
                    <option value="silent_inbox">{t("agents.eventSources.delivery.overrideSilent")}</option>
                    <option value="immediate_wake">{t("agents.eventSources.delivery.overrideWake")}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-webhook-note">
                    {t("agents.eventSources.modal.webhookNoteLabel")}
                  </label>
                  <input
                    id="es-webhook-note"
                    type="text"
                    placeholder={t("agents.eventSources.modal.webhookNotePlaceholder")}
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
                    {t("agents.eventSources.modal.pluginCommandLabel")}
                  </label>
                  <input
                    id="es-plugin-command"
                    type="text"
                    placeholder={t("agents.eventSources.modal.pluginCommandPlaceholder")}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[13px] text-slate-900"
                    value={modal.command}
                    onChange={e => setModal(prev => (prev ? { ...prev, command: e.target.value } : prev))}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-args">
                    {t("agents.eventSources.modal.pluginArgsLabel")}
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
                    {t("agents.eventSources.modal.pluginCwdLabel")}
                  </label>
                  <input
                    id="es-plugin-cwd"
                    type="text"
                    placeholder={t("agents.eventSources.modal.pluginCwdPlaceholder")}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[13px] text-slate-900"
                    value={modal.cwd}
                    onChange={e => setModal(prev => (prev ? { ...prev, cwd: e.target.value } : prev))}
                  />
                </div>
                {modal.mode === "edit" ? (
                  <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <span className="block text-[12px] font-semibold text-slate-700">
                      {t("agents.eventSources.modal.secretModeLabel")}
                    </span>
                    <div className="flex flex-wrap gap-4 text-[12px] text-slate-700">
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="radio"
                          name="event-source-secret-mode"
                          checked={modal.secretMode === "keep"}
                          onChange={() => setModal(prev => (prev ? { ...prev, secretMode: "keep" } : prev))}
                        />
                        {t("agents.eventSources.modal.secretKeep")}
                      </label>
                      <label className="inline-flex items-center gap-1.5">
                        <input
                          type="radio"
                          name="event-source-secret-mode"
                          checked={modal.secretMode === "replace"}
                          onChange={() => setModal(prev => (prev ? { ...prev, secretMode: "replace" } : prev))}
                        />
                        {t("agents.eventSources.modal.secretReplace")}
                      </label>
                    </div>
                  </div>
                ) : null}
                {modal.mode === "create" || modal.secretMode === "replace" ? (
                  <div>
                    <label className="mb-1 block text-[12px] font-semibold text-slate-700" htmlFor="es-plugin-secret">
                      {t("agents.eventSources.modal.secretLabel")}
                    </label>
                    <textarea
                      id="es-plugin-secret"
                      rows={3}
                      placeholder="API_TOKEN=..."
                      className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-[12px] text-slate-900"
                      value={modal.secretText}
                      onChange={e => setModal(prev => (prev ? { ...prev, secretText: e.target.value } : prev))}
                    />
                    {pluginProtection === "legacy" && (
                      <p className="m-0 text-xs text-slate-600">{t("app.legacyNodeConnection")}</p>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}

            {modal.sourceType === "gmail" && modal.mode === "create" && gmailOAuthConfigured && gmailProtection === "legacy" ? (
              <p className="m-0 text-xs text-slate-600">{t("app.legacyNodeConnection")}</p>
            ) : null}
            {modalError ? (
              <p role="alert" className="m-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
                {modalError}
              </p>
            ) : null}

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                className="rounded-lg border border-[var(--im-border)] bg-white px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
                onClick={() => setModal(null)}
              >
                {t("agents.eventSources.actions.cancel")}
              </button>
              <button
                type="button"
                disabled={writesDisabled || saveMutation.isPending}
                data-testid="event-source-modal-submit"
                onClick={() => {
                  setModalError(null);
                  saveMutation.mutate();
                }}
                className="rounded-lg bg-[var(--im-action)] px-4 py-2 text-[13px] font-medium text-white transition hover:opacity-95 disabled:opacity-50"
              >
                {saveMutation.isPending
                  ? t("agents.eventSources.actions.saving")
                  : modal.mode === "create" && modal.sourceType === "gmail" && gmailOAuthConfigured
                    ? t("agents.eventSources.actions.saveAndAuthorize")
                    : t("agents.eventSources.actions.save")}
              </button>
            </div>
          </div>
        </div>
      </div>
    );
    return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
  };

  const renderDeleteConfirm = () => {
    if (!deletingSource) return null;
    const dialog = (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
        role="dialog"
        aria-modal="true"
        aria-label={t("agents.eventSources.deleteConfirm.title")}
        data-testid="event-source-delete-confirm"
      >
        <div className="w-full max-w-[440px] rounded-2xl border border-[var(--im-border)] bg-white p-6 shadow-xl">
          <h3 className="m-0 text-[16px] font-semibold text-slate-900">
            {t("agents.eventSources.deleteConfirm.title")}
          </h3>
          <p className="mt-2 mb-0 text-[13px] leading-relaxed text-slate-600">
            {t("agents.eventSources.deleteConfirm.body", { name: deletingSource.display_name })}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button
              type="button"
              className="rounded-lg border border-[var(--im-border)] bg-white px-4 py-2 text-[13px] font-medium text-slate-700 hover:bg-slate-50"
              onClick={() => setDeletingSource(null)}
            >
              {t("agents.eventSources.actions.cancel")}
            </button>
            <button
              type="button"
              disabled={deleteMutation.isPending}
              data-testid="event-source-delete-confirm-btn"
              onClick={() => deleteMutation.mutate(deletingSource.source_id)}
              className="rounded-lg bg-rose-600 px-4 py-2 text-[13px] font-medium text-white hover:bg-rose-700 disabled:opacity-50"
            >
              {t("agents.eventSources.actions.confirmDelete")}
            </button>
          </div>
        </div>
      </div>
    );
    return typeof document !== "undefined" ? createPortal(dialog, document.body) : dialog;
  };

  return (
    <section
      className="space-y-4"
      aria-label={t("agents.eventSources.title")}
      data-testid="agent-event-sources-panel"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-[16px] font-semibold text-slate-900">{t("agents.eventSources.title")}</h3>
          <p className="mt-1 mb-0 text-[13px] text-slate-500">{t("agents.eventSources.subtitle")}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="im-settings-action"
            disabled={writesDisabled || openChatMutation.isPending}
            onClick={() => openChatMutation.mutate()}
            data-testid="event-sources-chat-assist-btn"
          >
            {t("agents.eventSources.chatAssist")}
          </button>
          <button
            type="button"
            className="rounded-lg bg-[var(--im-action)] px-3.5 py-2 text-[13px] font-medium text-white transition hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-50"
            disabled={writesDisabled}
            onClick={() => {
              setModalError(null);
              setModal(emptyModalState("gmail"));
            }}
            data-testid="event-sources-add-btn"
          >
            {t("agents.eventSources.addButton")}
          </button>
        </div>
      </div>

      {writesDisabled && !readOnly ? (
        <div
          role="status"
          data-testid="event-sources-offline-banner"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900"
        >
          {t("agents.eventSources.offlineBanner")}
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
              ? t("agents.eventSources.oauthSuccess")
              : t("agents.eventSources.oauthError", { reason: oauthReason ? ` (${oauthReason})` : "" })}
          </span>
          <button
            type="button"
            className="text-[12px] font-medium underline"
            onClick={clearOAuthBanner}
          >
            {t("agents.eventSources.dismiss")}
          </button>
        </div>
      ) : null}

      {actionNotice ? (
        <div
          role="status"
          className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900"
        >
          <span>{actionNotice}</span>
          <button type="button" className="text-[12px] font-medium underline" onClick={() => setActionNotice(null)}>
            {t("agents.eventSources.dismiss")}
          </button>
        </div>
      ) : null}

      {actionError ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-[13px] text-rose-800">
          {actionError}
        </div>
      ) : null}

      {listQuery.isLoading ? (
        <p className="text-[13px] text-slate-500">{t("agents.eventSources.loading")}</p>
      ) : listQuery.isError && listQuery.data === undefined ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-[13px] text-rose-700">
          {t("agents.eventSources.loadError", { error: String(listQuery.error) })}
          <button
            type="button"
            className="ml-3 underline"
            onClick={() => void listQuery.refetch()}
          >
            {t("agents.eventSources.retry")}
          </button>
        </div>
      ) : (
        <>
          {listQuery.isError && (
            <div role="status" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-[13px] text-rose-700">
              {t("agents.eventSources.loadError", { error: String(listQuery.error) })}
              <button
                type="button"
                className="ml-3 underline"
                onClick={() => void listQuery.refetch()}
              >
                {t("agents.eventSources.retry")}
              </button>
            </div>
          )}
          {sources.length === 0 ? (
        <div
          data-testid="event-sources-empty"
          className="rounded-2xl border border-[var(--im-border)] bg-white px-5 py-6 text-center"
        >
          <p className="m-0 text-[14px] font-medium text-slate-800">{t("agents.eventSources.emptyTitle")}</p>
          <p className="mx-auto mt-1.5 mb-0 max-w-[440px] text-[13px] text-slate-500">
            {t("agents.eventSources.emptyDesc")}
          </p>
        </div>
      ) : (
        <div className="divide-y divide-[var(--im-border)] rounded-2xl border border-[var(--im-border)] bg-white">
          {sources.map(source => {
            const status = statusMeta(source);
            const recentOpen = Boolean(expandedRecent[source.source_id]);
            const needsGmailAuth =
              source.source_type === "gmail" &&
              (!source.secret_configured || source.observed.runtime_state === "auth_expired");
            const isError =
              needsGmailAuth ||
              source.observed.runtime_state === "error" ||
              source.observed.runtime_state === "auth_expired";

            return (
              <article
                key={source.source_id}
                ref={!oauthStatus && searchParams.get("source_id") === source.source_id ? showProposalSource : undefined}
                data-testid={`event-source-item-${source.source_id}`}
                className="p-4 sm:p-5"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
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

                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-slate-500">
                      {source.source_type === "gmail" ? (
                        <>
                          {typeof source.config.account_email === "string" && source.config.account_email ? (
                            <span>{t("agents.eventSources.meta.account", { email: source.config.account_email })}</span>
                          ) : null}
                          <span>
                            {t("agents.eventSources.meta.interval", {
                              seconds: String(source.config.poll_interval_seconds ?? 60),
                            })}
                          </span>
                          {Array.isArray(source.config.wake_keywords) && source.config.wake_keywords.length > 0 ? (
                            <span>
                              {t("agents.eventSources.meta.wakeKeywords", {
                                keywords: source.config.wake_keywords.join(", "),
                              })}
                            </span>
                          ) : null}
                        </>
                      ) : source.source_type === "webhook" ? (
                        <>
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <span className="break-all font-mono text-[11px] text-slate-600">
                              {source.webhook_endpoint}
                            </span>
                            {source.webhook_endpoint ? (
                              <button
                                type="button"
                                className="text-[11px] font-medium text-[var(--im-action)] hover:underline"
                                onClick={async () => {
                                  if (await copyText(source.webhook_endpoint!)) {
                                    setCopiedId(source.source_id);
                                    setTimeout(() => setCopiedId(prev => (prev === source.source_id ? null : prev)), 2000);
                                  }
                                }}
                              >
                                {copiedId === source.source_id
                                  ? t("agents.eventSources.actions.copied")
                                  : t("agents.eventSources.actions.copyUrl")}
                              </button>
                            ) : null}
                          </span>
                          {source.webhook_token_preview ? (
                            <span>{t("agents.eventSources.meta.token", { preview: source.webhook_token_preview })}</span>
                          ) : null}
                          <span>
                            {t("agents.eventSources.delivery.defaultLabel")}
                            {source.config.default_delivery === "immediate_wake"
                              ? t("agents.eventSources.delivery.immediate_wake")
                              : t("agents.eventSources.delivery.silent_inbox")}
                          </span>
                          {source.observed.rejected_count > 0 ? (
                            <span className="text-amber-700">
                              {t("agents.eventSources.meta.rejected", { count: source.observed.rejected_count })}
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
                            <span className="break-all">
                              {t("agents.eventSources.meta.cwd", { cwd: source.config.cwd })}
                            </span>
                          ) : null}
                          {source.secret_configured ? (
                            <span>{t("agents.eventSources.meta.secretConfigured")}</span>
                          ) : null}
                        </>
                      )}
                      {source.observed.last_activity_at ? (
                        <span>
                          {t("agents.eventSources.meta.lastActivity", {
                            time: formatTime(source.observed.last_activity_at, i18n.language),
                          })}
                        </span>
                      ) : null}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="im-settings-action text-[12px]"
                      disabled={writesDisabled || toggleMutation.isPending}
                      onClick={() => toggleMutation.mutate(source)}
                      aria-label={`${source.enabled ? t("agents.eventSources.actions.disable") : t("agents.eventSources.actions.enable")} ${source.display_name}`}
                    >
                      {source.enabled
                        ? t("agents.eventSources.actions.disable")
                        : t("agents.eventSources.actions.enable")}
                    </button>

                    {source.source_type === "webhook" ? (
                      <button
                        type="button"
                        className="im-settings-action text-[12px]"
                        disabled={writesDisabled || rotateMutation.isPending}
                        onClick={() => rotateMutation.mutate(source.source_id)}
                      >
                        {t("agents.eventSources.actions.rotateToken")}
                      </button>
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
                      {t("agents.eventSources.actions.edit")}
                    </button>
                    <button
                      type="button"
                      className="rounded-lg border border-rose-200 px-2.5 py-1.5 text-[12px] font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                      disabled={writesDisabled || deleteMutation.isPending}
                      data-testid={`event-source-delete-${source.source_id}`}
                      onClick={() => setDeletingSource(source)}
                    >
                      {t("agents.eventSources.actions.delete")}
                    </button>
                  </div>
                </div>

                {isError ? (
                  <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/75 px-3.5 py-2.5 text-[12px] text-amber-950">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span>
                        {needsGmailAuth || source.observed.runtime_state === "auth_expired"
                          ? t("agents.eventSources.banner.authExpired")
                          : t("agents.eventSources.banner.runtimeError")}
                      </span>
                      <div className="flex items-center gap-2">
                        {needsGmailAuth && gmailProtection === "legacy" ? (
                          <span className="text-xs text-slate-600">{t("app.legacyNodeConnection")}</span>
                        ) : null}
                        {needsGmailAuth ? (
                          <button
                            type="button"
                            className="rounded-md bg-[var(--im-action)] px-2.5 py-1 text-[12px] font-medium text-white disabled:opacity-50"
                            disabled={writesDisabled || reauthMutation.isPending}
                            onClick={() => reauthMutation.mutate(source.source_id)}
                          >
                            {source.secret_configured
                              ? t("agents.eventSources.actions.reauthorize")
                              : t("agents.eventSources.actions.authorize")}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[12px] font-medium text-amber-900 disabled:opacity-50"
                            disabled={writesDisabled || retryMutation.isPending}
                            onClick={() => retryMutation.mutate(source.source_id)}
                          >
                            {t("agents.eventSources.actions.retryNow")}
                          </button>
                        )}
                      </div>
                    </div>
                    {(source.observed.error_code || source.observed.error_message) ? (
                      <details className="mt-1.5 text-[11px] text-amber-900/80">
                        <summary className="cursor-pointer select-none">
                          {t("agents.eventSources.banner.diagnostics")}
                        </summary>
                        <p className="mt-1 mb-0 break-all font-mono">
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
                    {recentOpen
                      ? t("agents.eventSources.actions.hideRecent")
                      : t("agents.eventSources.actions.showRecent")}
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
        </>
      )}

      {renderModal()}
      {renderDeleteConfirm()}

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
