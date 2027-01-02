import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCredentialProtection } from "../../node-secrets";
import { useAuthStore } from "../../auth/auth-store";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { createConversation } from "../../chat/chat-api";
import { EventSourceModal, type SourceModalState } from "./event-source-modal";
import { EventSourceRow } from "./event-source-row";
import {
  createAgentEventSource,
  deleteAgentEventSource,
  listAgentEventSources,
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

interface FloatingToast {
  id: number;
  tone: "info" | "error";
  message: string;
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

/**
 * De-noised external event source management panel for global-mode Agents.
 *
 * Uses a single Switch + `···` overflow menu per row, honest 4+1 health phases with
 * coverage progress/gap indicators, no inline buttons during transient `reconnecting`,
 * and zero-layout-shift floating toasts.
 */
export function AgentEventSourcesPanel({
  agentId,
  agentName,
  nodeStatus,
  readOnly = false,
}: AgentEventSourcesPanelProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [modal, setModal] = useState<SourceModalState | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [toast, setToast] = useState<FloatingToast | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [deletingSource, setDeletingSource] = useState<EventSourceView | null>(null);
  const [expandedRecent, setExpandedRecent] = useState<Record<string, boolean>>({});
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [tokenReveal, setTokenReveal] = useState<{
    displayName: string;
    endpoint: string;
    token: string;
    rotated?: boolean;
  } | null>(null);

  const showToast = (message: string, tone: "info" | "error" = "info") => {
    clearTimeout(toastTimerRef.current);
    const id = Date.now();
    setToast({ id, tone, message });
    toastTimerRef.current = setTimeout(() => {
      setToast(prev => (prev?.id === id ? null : prev));
    }, 3200);
  };

  useEffect(() => {
    const closeMenu = () => setOpenMenuId(null);
    if (!openMenuId) return;
    window.addEventListener("click", closeMenu);
    return () => window.removeEventListener("click", closeMenu);
  }, [openMenuId]);

  useEffect(() => () => clearTimeout(toastTimerRef.current), []);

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
    const managedArtifact =
      source.source_type === "local_plugin"
      && typeof cfg.artifact_digest === "string"
      && typeof cfg.runtime === "string"
      && typeof cfg.entry_filename === "string"
        ? {
            runtime: cfg.runtime,
            entry_filename: cfg.entry_filename,
            ...(typeof cfg.artifact_ref === "string" ? { artifact_ref: cfg.artifact_ref } : {}),
            artifact_digest: cfg.artifact_digest,
            ...(typeof cfg.scope_generation === "number" ? { scope_generation: cfg.scope_generation } : {}),
          }
        : undefined;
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
      managedArtifact,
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
    onError: error => showToast(error instanceof Error ? error.message : String(error), "error"),
  });

  const saveMutation = useMutation({
    gcTime: 0,
    mutationFn: async (state: SourceModalState) => {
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
        if (state.mode === "edit" && state.managedArtifact) {
          const interval = Math.max(15, Math.min(3600, Number.parseInt(state.pollIntervalSeconds, 10) || 60));
          config = {
            runtime: state.managedArtifact.runtime,
            entry_filename: state.managedArtifact.entry_filename,
            artifact_digest: state.managedArtifact.artifact_digest,
            ...(state.managedArtifact.artifact_ref ? { artifact_ref: state.managedArtifact.artifact_ref } : {}),
            ...(state.managedArtifact.scope_generation !== undefined
              ? { scope_generation: state.managedArtifact.scope_generation }
              : {}),
            ...(state.command.trim() ? { command: state.command.trim() } : {}),
            poll_interval_seconds: interval,
            args: [],
            ...(state.summaryNote.trim() ? { summary_note: state.summaryNote.trim() } : {}),
          };
        } else {
          const command = state.command.trim();
          if (!command) throw new Error(t("agents.eventSources.modal.pluginCommandRequired"));
          const args = state.argsText.split("\n").map(line => line.trim()).filter(Boolean);
          config = {
            command,
            args,
            ...(state.cwd.trim() ? { cwd: state.cwd.trim() } : {}),
            ...(state.summaryNote.trim() ? { summary_note: state.summaryNote.trim() } : {}),
          };
        }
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
          if (!gmailOAuthConfigured) return { created, gmailOAuthSkipped: true as const };
          try {
            const started = await startGmailOAuth(agentId, created.source.source_id);
            return { created, oauthUrl: started.authorize_url };
          } catch (oauthErr) {
            return { created, gmailOAuthError: oauthErr instanceof Error ? oauthErr.message : String(oauthErr) };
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
      await invalidate();
      if ("oauthUrl" in result && result.oauthUrl) {
        window.location.assign(result.oauthUrl);
        return;
      }
      if ("gmailOAuthSkipped" in result && result.gmailOAuthSkipped) {
        showToast(t("agents.eventSources.banner.gmailSavedNoOAuth"));
        return;
      }
      if ("gmailOAuthError" in result && result.gmailOAuthError) {
        showToast(result.gmailOAuthError, "error");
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
        return;
      }
      showToast(t("agents.eventSources.toast.saved"));
    },
    onError: error => setModalError(error instanceof Error ? error.message : String(error)),
  });

  const toggleMutation = useMutation({
    mutationFn: (source: EventSourceView) =>
      updateAgentEventSource(agentId, source.source_id, {
        enabled: !source.enabled,
        expected_revision: source.source_revision,
      }),
    onSuccess: (_res, source) => {
      showToast(
        source.enabled
          ? t("agents.eventSources.toast.disabled", { name: source.display_name })
          : t("agents.eventSources.toast.enabled", { name: source.display_name }),
      );
      void invalidate();
    },
    onError: error => showToast(error instanceof Error ? error.message : String(error), "error"),
  });

  const deleteMutation = useMutation({
    mutationFn: (sourceId: string) => deleteAgentEventSource(agentId, sourceId),
    onSuccess: () => {
      setDeletingSource(null);
      showToast(t("agents.eventSources.toast.deleted"));
      void invalidate();
    },
    onError: error => {
      setDeletingSource(null);
      showToast(error instanceof Error ? error.message : String(error), "error");
    },
  });

  const rotateMutation = useMutation({
    mutationFn: (sourceId: string) => rotateWebhookToken(agentId, sourceId),
    onSuccess: async res => {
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
    onError: error => showToast(error instanceof Error ? error.message : String(error), "error"),
  });

  const retryMutation = useMutation({
    mutationFn: (sourceId: string) => retryAgentEventSource(agentId, sourceId),
    onSuccess: () => {
      showToast(t("agents.eventSources.toast.retrying"));
      void invalidate();
    },
    onError: error => showToast(error instanceof Error ? error.message : String(error), "error"),
  });

  const reauthMutation = useMutation({
    mutationFn: (sourceId: string) => startGmailOAuth(agentId, sourceId),
    onSuccess: res => window.location.assign(res.authorize_url),
    onError: error => showToast(error instanceof Error ? error.message : String(error), "error"),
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

  const floatingToast = toast ? (
    <div
      role={toast.tone === "error" ? "alert" : "status"}
      data-testid="event-sources-toast"
      className={`pointer-events-auto fixed right-5 bottom-5 z-50 max-w-[360px] rounded-xl border px-4 py-2.5 text-[13px] shadow-lg ${
        toast.tone === "error"
          ? "border-rose-200 bg-rose-50 text-rose-800"
          : "border-slate-200 bg-slate-900 text-white"
      }`}
    >
      {toast.message}
    </div>
  ) : null;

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
          <button type="button" className="text-[12px] font-medium underline" onClick={clearOAuthBanner}>
            {t("agents.eventSources.dismiss")}
          </button>
        </div>
      ) : null}

      {listQuery.isLoading ? (
        <p className="text-[13px] text-slate-500">{t("agents.eventSources.loading")}</p>
      ) : listQuery.isError && listQuery.data === undefined ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-[13px] text-rose-700">
          {t("agents.eventSources.loadError", { error: String(listQuery.error) })}
          <button type="button" className="ml-3 underline" onClick={() => void listQuery.refetch()}>
            {t("agents.eventSources.retry")}
          </button>
        </div>
      ) : sources.length === 0 ? (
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
          {sources.map(source => (
            <EventSourceRow
              key={source.source_id}
              articleRef={!oauthStatus && searchParams.get("source_id") === source.source_id ? showProposalSource : undefined}
              agentId={agentId}
              source={source}
              writesDisabled={writesDisabled}
              gmailProtection={gmailProtection}
              togglePending={toggleMutation.isPending}
              retryPending={retryMutation.isPending}
              reauthPending={reauthMutation.isPending}
              menuOpen={openMenuId === source.source_id}
              recentOpen={Boolean(expandedRecent[source.source_id])}
              onToggleEnabled={() => toggleMutation.mutate(source)}
              onToggleMenu={() => setOpenMenuId(prev => (prev === source.source_id ? null : source.source_id))}
              onCloseMenu={() => setOpenMenuId(null)}
              onToggleRecent={() =>
                setExpandedRecent(prev => ({ ...prev, [source.source_id]: !prev[source.source_id] }))
              }
              onEdit={() => {
                setModalError(null);
                setModal(editModalState(source));
              }}
              onDelete={() => setDeletingSource(source)}
              onRotateToken={() => rotateMutation.mutate(source.source_id)}
              onRetry={() => retryMutation.mutate(source.source_id)}
              onReauth={() => reauthMutation.mutate(source.source_id)}
              onCopied={() => showToast(t("agents.eventSources.actions.copied"))}
            />
          ))}
        </div>
      )}

      {modal ? (
        <EventSourceModal
          modal={modal}
          modalError={modalError}
          saving={saveMutation.isPending}
          gmailOAuthConfigured={gmailOAuthConfigured}
          pluginProtection={pluginProtection}
          gmailProtection={gmailProtection}
          onChange={setModal}
          onSwitchType={type => {
            setModalError(null);
            setModal(emptyModalState(type));
          }}
          onChatAssist={() => {
            setModal(null);
            openChatMutation.mutate();
          }}
          onSubmit={state => {
            setModalError(null);
            saveMutation.mutate(state);
          }}
          onClose={() => setModal(null)}
        />
      ) : null}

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

      {floatingToast && typeof document !== "undefined" ? createPortal(floatingToast, document.body) : floatingToast}
    </section>
  );
}
