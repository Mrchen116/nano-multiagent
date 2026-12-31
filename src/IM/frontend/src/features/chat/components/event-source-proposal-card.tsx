import { useQuery } from "@tanstack/react-query";
import { useCredentialProtection } from "../../node-secrets";
import { useState } from "react";
import { Link } from "react-router-dom";
import type { ChatEventSourceProposal } from "@nano/product-contracts";
import { useTranslation } from "../../../i18n";
import {
  listAgentEventSources,
  cancelEventSourceProposal,
  confirmEventSourceProposal,
} from "../../settings/agents/event-sources-api";
import { WebhookTokenModal } from "../../settings/agents/webhook-token-modal";

export interface EventSourceProposalCardProps {
  proposal: ChatEventSourceProposal;
  readOnly?: boolean;
}

function isMonospaceField(label: string, value: string): boolean {
  if (/^(https?:\/\/|\/|~\/)/.test(value)) return true;
  return /命令|参数|目录|地址|command|args|cwd|url/i.test(label);
}

/** Host-controlled confirmation card for conversational event source proposals. */
export function EventSourceProposalCard({
  proposal,
  readOnly = false,
}: EventSourceProposalCardProps) {
  const { t } = useTranslation();
  const [resolvedOverride, setResolvedOverride] = useState<ChatEventSourceProposal | null>(null);
  const [busy, setBusy] = useState<"confirm" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const [tokenReveal, setTokenReveal] = useState<{
    displayName: string;
    endpoint: string;
    token: string;
  } | null>(null);

  const effective = proposal.status !== "pending" ? proposal : (resolvedOverride ?? proposal);

  const gmail = !readOnly && effective.status === "pending" && effective.action === "create" && effective.source_type === "gmail";
  const list = useQuery({
    queryKey: ["settings", "agents", effective.agent_id, "event-sources"],
    queryFn: () => listAgentEventSources(effective.agent_id),
    enabled: gmail,
  });
  const protection = useCredentialProtection(gmail ? list.data?.node_id : undefined, "gmail");

  const actionTitle =
    effective.action === "create"
      ? t("agents.eventSources.proposal.actionCreate")
      : effective.action === "update"
        ? t("agents.eventSources.proposal.actionUpdate")
        : effective.action === "disable"
          ? t("agents.eventSources.proposal.actionDisable")
          : t("agents.eventSources.proposal.actionDelete");

  const badge =
    effective.status === "confirmed"
      ? { text: t("agents.eventSources.proposal.statusConfirmed"), className: "bg-emerald-50 text-emerald-700" }
      : effective.status === "cancelled"
        ? { text: t("agents.eventSources.proposal.statusCancelled"), className: "bg-slate-100 text-slate-600" }
        : effective.status === "expired"
          ? { text: t("agents.eventSources.proposal.statusExpired"), className: "bg-amber-50 text-amber-700" }
          : { text: t("agents.eventSources.proposal.statusPending"), className: "bg-[var(--im-tint)] text-[var(--im-text)]" };

  const confirmLabel =
    effective.action === "delete"
      ? t("agents.eventSources.proposal.confirmDelete")
      : effective.action === "disable"
        ? t("agents.eventSources.proposal.confirmDisable")
        : effective.action === "update"
          ? t("agents.eventSources.proposal.confirmUpdate")
          : effective.source_type === "gmail"
            ? t("agents.eventSources.proposal.confirmGmail")
            : effective.source_type === "webhook"
              ? t("agents.eventSources.proposal.confirmWebhook")
              : t("agents.eventSources.proposal.confirmPlugin");

  const settingsLink = `/settings/agents/${encodeURIComponent(effective.agent_id)}?view=events` + (effective.created_source_id ? `&source_id=${encodeURIComponent(effective.created_source_id)}` : "");

  const handleConfirm = async () => {
    setBusy("confirm");
    setError(null);
    setOauthNotice(null);
    try {
      const result = await confirmEventSourceProposal(effective);
      if (result.proposal) setResolvedOverride(result.proposal);
      if (result.webhook_token && result.source?.webhook_endpoint) {
        setTokenReveal({
          displayName: result.source.display_name,
          endpoint: result.source.webhook_endpoint,
          token: result.webhook_token,
        });
      } else if (result.oauth_start_url) {
        window.location.assign(result.oauth_start_url);
      } else if (result.oauth_not_configured) {
        setOauthNotice(t("agents.eventSources.proposal.oauthNotConfigured"));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const handleCancel = async () => {
    setBusy("cancel");
    setError(null);
    try {
      const result = await cancelEventSourceProposal(effective.proposal_id);
      if (result.proposal) setResolvedOverride(result.proposal);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-testid={`event-source-proposal-card-${effective.proposal_id}`}
      className="mt-2.5 max-w-[480px] rounded-2xl border border-[var(--im-border)] bg-white p-4 shadow-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-[14px] font-semibold text-slate-900">
          {actionTitle}：{effective.display_name}
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
          {badge.text}
        </span>
      </div>

      <dl className="mt-3 mb-0 space-y-1.5 text-[12px]">
        {effective.summary_items.map(item => (
          <div key={`${item.label}-${item.value}`} className="flex gap-2">
            <dt className="w-[88px] shrink-0 text-slate-500">{item.label}</dt>
            <dd
              className={`m-0 min-w-0 flex-1 break-all text-slate-800 ${
                isMonospaceField(item.label, item.value) ? "font-mono text-[11px]" : ""
              }`}
            >
              {item.value}
            </dd>
          </div>
        ))}
      </dl>

      <p
        data-testid="proposal-security-boundary"
        className="mt-3 mb-0 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600"
      >
        {t("agents.eventSources.proposal.securityBoundary")}
      </p>

      {gmail && protection === "legacy" ? <p className="mt-2 text-xs text-slate-600">
        {t("app.legacyNodeConnection")}
      </p> : null}

      {error ? (
        <p role="alert" className="mt-2.5 mb-0 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
          {error}
        </p>
      ) : null}

      {oauthNotice ? (
        <p role="status" className="mt-2.5 mb-0 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-900">
          {oauthNotice}
        </p>
      ) : null}

      {effective.status === "pending" ? (
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={readOnly || busy !== null}
            data-testid={`proposal-confirm-${effective.proposal_id}`}
            onClick={() => void handleConfirm()}
            className={`rounded-lg px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:opacity-95 disabled:opacity-50 ${
              effective.action === "delete" ? "bg-rose-600" : "bg-[var(--im-action)]"
            }`}
          >
            {busy === "confirm" ? t("agents.eventSources.proposal.processing") : confirmLabel}
          </button>
          <button
            type="button"
            disabled={readOnly || busy !== null}
            data-testid={`proposal-cancel-${effective.proposal_id}`}
            onClick={() => void handleCancel()}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {busy === "cancel" ? t("agents.eventSources.proposal.cancelling") : t("agents.eventSources.proposal.cancel")}
          </button>
        </div>
      ) : effective.status === "confirmed" ? (
        <div className="mt-3">
          <Link
            to={settingsLink}
            className="text-[12px] font-medium text-[var(--im-action)] hover:underline"
          >
            {t("agents.eventSources.proposal.viewInSettings")}
          </Link>
        </div>
      ) : null}

      {tokenReveal ? (
        <WebhookTokenModal
          displayName={tokenReveal.displayName}
          endpoint={tokenReveal.endpoint}
          token={tokenReveal.token}
          onClose={() => setTokenReveal(null)}
        />
      ) : null}
    </div>
  );
}
