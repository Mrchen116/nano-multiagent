import { useState } from "react";
import { Link } from "react-router-dom";
import type { ChatEventSourceProposal } from "@nano/product-contracts";
import { useTranslation } from "../../../i18n";
import {
  cancelEventSourceProposal,
  confirmEventSourceProposal,
} from "../../settings/agents/event-sources-api";
import { WebhookTokenModal } from "../../settings/agents/webhook-token-modal";

export interface EventSourceProposalCardProps {
  proposal: ChatEventSourceProposal;
  readOnly?: boolean;
}

const TECHNICAL_LABELS = /启动命令|启动参数|工作目录|command|args|cwd/i;

function isMonospaceField(label: string, value: string): boolean {
  if (/^(https?:\/\/|\/|~\/)/.test(value)) return true;
  return /命令|参数|目录|地址|command|args|cwd|url/i.test(label);
}

/** Host-controlled confirmation card for ordinary and same-source fault-repair event source proposals. */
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
  const isFaultRepair = effective.origin === "fault_repair";

  const actionTitle = isFaultRepair
    ? t("agents.eventSources.proposal.faultRepairTitle")
    : effective.action === "create"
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
          : isFaultRepair
            ? { text: t("agents.eventSources.proposal.statusFaultPending"), className: "bg-amber-50 text-amber-800 border border-amber-200" }
            : { text: t("agents.eventSources.proposal.statusPending"), className: "bg-purple-50 text-purple-700" };

  const confirmLabel = isFaultRepair
    ? t("agents.eventSources.proposal.confirmUpdate")
    : effective.action === "delete"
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

  const nonRedundant = effective.summary_items.filter(
    item => !((item.label === "名称" || item.label === "Name") && item.value.trim() === effective.display_name.trim()),
  );
  const humanItems = nonRedundant.filter(item => !TECHNICAL_LABELS.test(item.label));
  const primaryItems = humanItems.slice(0, 3);
  const technicalItems = [
    ...humanItems.slice(3),
    ...nonRedundant.filter(item => TECHNICAL_LABELS.test(item.label)),
  ];
  const settingsLink = `/settings/agents/${encodeURIComponent(effective.agent_id)}?view=events`;

  const handleConfirm = async () => {
    setBusy("confirm");
    setError(null);
    setOauthNotice(null);
    try {
      const result = await confirmEventSourceProposal(effective.proposal_id);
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
      data-proposal-origin={effective.origin ?? "owner_request"}
      className={`mt-2.5 max-w-[480px] rounded-2xl border bg-white p-4 shadow-xs ${
        isFaultRepair ? "border-amber-200" : "border-[var(--im-border)]"
      }`}
    >
      {isFaultRepair ? (
        <div
          data-testid="proposal-fault-repair-banner"
          className="mb-2.5 flex flex-wrap items-center gap-1.5 text-[11px] font-medium text-amber-800"
        >
          <span className="rounded-md bg-amber-100/80 px-2 py-0.5">
            {t("agents.eventSources.proposal.faultOriginTag")}
          </span>
          <span className="text-slate-500">
            {t("agents.eventSources.proposal.faultScopeUnchanged")}
          </span>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-[14px] font-semibold text-slate-900">
          {actionTitle}：{effective.display_name}
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
          {badge.text}
        </span>
      </div>

      {isFaultRepair ? (
        <dl className="mt-3 mb-0 space-y-2.5 text-[12px]">
          {effective.diagnosis_summary ? (
            <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
              <dt className="shrink-0 font-medium text-slate-500 sm:w-[88px]">
                {t("agents.eventSources.proposal.diagnosisLabel")}
              </dt>
              <dd className="m-0 min-w-0 flex-1 text-slate-800">{effective.diagnosis_summary}</dd>
            </div>
          ) : null}
          {effective.change_summary ? (
            <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
              <dt className="shrink-0 font-medium text-slate-500 sm:w-[88px]">
                {t("agents.eventSources.proposal.changeLabel")}
              </dt>
              <dd className="m-0 min-w-0 flex-1 text-slate-800">{effective.change_summary}</dd>
            </div>
          ) : null}
        </dl>
      ) : (
        <dl className="mt-3 mb-0 space-y-2 text-[12px]">
          {primaryItems.map(item => (
            <div key={`${item.label}-${item.value}`} className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
              <dt className="shrink-0 text-slate-500 sm:w-[88px]">{item.label}</dt>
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
      )}

      {effective.artifact_digest ? (
        <div className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-0.5 text-[11px] font-medium text-emerald-700">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
          {t("agents.eventSources.proposal.dryRunVerified")}
        </div>
      ) : null}

      {(technicalItems.length > 0 || effective.diff_preview || effective.artifact_digest) ? (
        <details className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2 text-[11px] text-slate-600">
          <summary className="cursor-pointer select-none font-medium text-slate-700">
            {isFaultRepair
              ? t("agents.eventSources.proposal.viewDiffAndTech")
              : t("agents.eventSources.proposal.viewTechDetails")}
          </summary>
          <div className="mt-2 space-y-2">
            {effective.diff_preview ? (
              <pre className="m-0 max-h-48 overflow-x-auto rounded-md bg-slate-900 p-2.5 font-mono text-[11px] leading-relaxed text-slate-100">
                {effective.diff_preview}
              </pre>
            ) : null}
            {technicalItems.length > 0 ? (
              <dl className="m-0 space-y-1">
                {technicalItems.map(item => (
                  <div key={`${item.label}-${item.value}`} className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
                    <dt className="shrink-0 text-slate-500 sm:w-[80px]">{item.label}</dt>
                    <dd className="m-0 min-w-0 flex-1 break-all font-mono text-slate-700">{item.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
            {effective.artifact_digest ? (
              <div className="break-all font-mono text-[10px] text-slate-500">
                SHA-256: {effective.artifact_digest.slice(0, 16)}…
              </div>
            ) : null}
          </div>
        </details>
      ) : null}

      <p
        data-testid="proposal-security-boundary"
        className="mt-3 mb-0 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] leading-relaxed text-slate-600"
      >
        {t("agents.eventSources.proposal.securityBoundary")}
      </p>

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
              effective.action === "delete" ? "bg-rose-600" : "bg-[var(--im-accent)]"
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
            className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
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
