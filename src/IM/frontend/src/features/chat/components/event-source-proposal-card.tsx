import { useState } from "react";
import { Link } from "react-router-dom";
import type { ChatEventSourceProposal } from "@nano/product-contracts";
import {
  cancelEventSourceProposal,
  confirmEventSourceProposal,
} from "../../settings/agents/event-sources-api";
import { WebhookTokenModal } from "../../settings/agents/webhook-token-modal";

export interface EventSourceProposalCardProps {
  proposal: ChatEventSourceProposal;
  readOnly?: boolean;
}

function actionTitle(action: ChatEventSourceProposal["action"]): string {
  if (action === "create") return "新增外部事件源";
  if (action === "update") return "更新外部事件源";
  if (action === "disable") return "停用外部事件源";
  return "删除外部事件源";
}

function statusBadge(status: ChatEventSourceProposal["status"]): { text: string; className: string } {
  if (status === "confirmed") return { text: "已确认生效", className: "bg-emerald-50 text-emerald-700" };
  if (status === "cancelled") return { text: "已取消", className: "bg-slate-100 text-slate-600" };
  if (status === "expired") return { text: "已过期", className: "bg-amber-50 text-amber-700" };
  return { text: "待主人确认", className: "bg-purple-50 text-purple-700" };
}

/** Host-controlled confirmation card for conversational event source proposals. */
export function EventSourceProposalCard({
  proposal,
  readOnly = false,
}: EventSourceProposalCardProps) {
  const [busy, setBusy] = useState<"confirm" | "cancel" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const [tokenReveal, setTokenReveal] = useState<{
    displayName: string;
    endpoint: string;
    token: string;
  } | null>(null);

  const badge = statusBadge(proposal.status);
  const settingsLink = `/settings/agents/${encodeURIComponent(proposal.agent_id)}?view=events`;

  const handleConfirm = async () => {
    setBusy("confirm");
    setError(null);
    setOauthNotice(null);
    try {
      const result = await confirmEventSourceProposal(proposal.proposal_id);
      if (result.webhook_token && result.source?.webhook_endpoint) {
        setTokenReveal({
          displayName: result.source.display_name,
          endpoint: result.source.webhook_endpoint,
          token: result.webhook_token,
        });
      } else if (result.oauth_start_url) {
        window.location.assign(result.oauth_start_url);
      } else if (result.oauth_not_configured) {
        setOauthNotice("事件源已保存，但服务端尚未配置 Google OAuth 凭据。请前往事件源设置页查看。");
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
      await cancelEventSourceProposal(proposal.proposal_id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div
      data-testid={`event-source-proposal-card-${proposal.proposal_id}`}
      className="mt-2.5 max-w-[480px] rounded-2xl border border-[var(--im-border)] bg-white p-4 shadow-xs"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="text-[14px] font-semibold text-slate-900">
          {actionTitle(proposal.action)}：{proposal.display_name}
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.className}`}>
          {badge.text}
        </span>
      </div>

      <dl className="mt-3 mb-0 space-y-1.5 text-[12px]">
        {proposal.summary_items.map(item => (
          <div key={`${item.label}-${item.value}`} className="flex gap-2">
            <dt className="w-[88px] shrink-0 text-slate-500">{item.label}</dt>
            <dd className="m-0 min-w-0 flex-1 break-all font-mono text-slate-800">{item.value}</dd>
          </div>
        ))}
      </dl>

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

      {proposal.status === "pending" ? (
        <div className="mt-3.5 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={readOnly || busy !== null}
            data-testid={`proposal-confirm-${proposal.proposal_id}`}
            onClick={() => void handleConfirm()}
            className="rounded-lg bg-[var(--im-accent)] px-3.5 py-1.5 text-[12px] font-medium text-white transition hover:opacity-95 disabled:opacity-50"
          >
            {busy === "confirm" ? "处理中…" : "确认并生效"}
          </button>
          <button
            type="button"
            disabled={readOnly || busy !== null}
            data-testid={`proposal-cancel-${proposal.proposal_id}`}
            onClick={() => void handleCancel()}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-[12px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {busy === "cancel" ? "取消中…" : "取消"}
          </button>
        </div>
      ) : proposal.status === "confirmed" ? (
        <div className="mt-3">
          <Link
            to={settingsLink}
            className="text-[12px] font-medium text-[var(--im-accent)] hover:underline"
          >
            前往事件源设置页查看 →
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
