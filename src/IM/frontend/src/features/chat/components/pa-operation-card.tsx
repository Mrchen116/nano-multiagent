import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { PaOperationCard } from "@nano/product-contracts/im-personal-http";
import { useTranslation } from "../../../i18n";
import { decidePaOperation, getPaOperation } from "../../personal-agent/personal-agent-api";
import { latestOperation } from "../chat-stream-reducer";
import { getConversation } from "../chat-api";
import type { Message } from "../chat-types";
import { DesktopOperation } from "../../../desktop/pa-desktop-operation";
import { ProposalCard } from "./proposal-card";

// Only the signed-in owner's live private chat provides a decision target.
export const OperationOwner = createContext<{
  agentId: string;
  conversationId: string;
  updated(messageId: string, card: PaOperationCard): void;
} | null>(null);

type Decision = PaOperationCard["actions"][number];

export function OperationCard({ message, operation, readOnly }: {
  message: Message; operation: PaOperationCard; readOnly: boolean;
}) {
  const { t, i18n } = useTranslation();
  const owner = useContext(OperationOwner);
  const allowed = !readOnly && owner?.conversationId === message.conversation_id && owner.agentId === message.sender.id;
  const client = useQueryClient();
  const key = ["chat", "pa-operation", message.conversation_id, operation.operation_ref];
  const [busy, setBusy] = useState<Decision | null>(null);
  const [failedRevision, setFailedRevision] = useState<number>();
  const [, setNow] = useState(Date.now);
  const live = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getPaOperation(operation.operation_ref, signal),
    enabled: allowed && (operation.actions.length > 0 || operation.status === "running"),
    refetchOnMount: "always",
    retry: false,
  });
  const card = latestOperation(operation, live.data)!;
  const expires = card.expires_at ? Date.parse(card.expires_at) : null;
  const expired = card.actions.length > 0 && expires !== null && !(expires > Date.now());
  const status = expired ? "expired" : card.status;
  useEffect(() => {
    if (expires === null || expired || !card.actions.length) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(2147483647, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expires, expired, card.actions.length]);

  const decide = async (decision: Decision) => {
    if (!allowed || busy || (expires !== null && !(expires > Date.now()))) return;
    setBusy(decision);
    setFailedRevision(undefined);
    try {
      const receipt = await decidePaOperation(card.operation_ref, card.revision, decision);
      client.setQueryData<PaOperationCard>(key, previous => latestOperation(previous, receipt));
      owner.updated(message.id, receipt);
    } catch {
      // A conflict or lost reply is not proof of failure. Read the outcome without replaying the decision.
      setFailedRevision(card.revision);
      await live.refetch();
    } finally {
      setBusy(null);
    }
  };
  const labels = {
    confirm: card.confirm_label ?? t("pa.operation.confirm", { title: card.title }),
    cancel: t(status === "pending" ? "agents.eventSources.proposal.cancel" : "pa.operation.stop"),
  };
  const actionable = ["pending", "unknown", "failed", "needs_owner", "running"].includes(status);
  const canDecide = allowed && actionable && live.isSuccess && live.isFetchedAfterMount;
  const showError = allowed && actionable && (live.isError || failedRevision === card.revision);
  return (
    <ProposalCard title={card.title} testId={`pa-operation-${card.operation_ref}`}
      badge={{
        text: t(`pa.operation.${status}`),
        className: status === "completed" ? "bg-emerald-50 text-emerald-700"
          : ["unknown", "stale", "failed"].includes(status) ? "bg-amber-50 text-amber-800"
            : actionable ? "bg-[var(--im-tint)] text-[var(--im-text)]" : "bg-slate-100 text-slate-600",
      }}
      busy={busy} impact={card.impact}
      error={showError ? t(live.isError ? "pa.operation.unavailable" : "pa.operation.unconfirmed") : null}
      actions={canDecide ? card.actions.map(id => ({
        id, label: labels[id], secondary: id === "cancel", run: () => void decide(id),
      })) : []}
      footer={showError && live.isError
        ? <button className="im-btn mt-2" type="button" onClick={() => void live.refetch()}>{t("pa.operation.refresh")}</button>
        : status === "completed" && card.result_conversation_id && !["chat.leave","chat.delete"].includes(card.action)
          ? <OperationResult id={card.result_conversation_id} allowed={allowed} action={card.action} />
          : null}>
      {card.summary && <p className="mt-3 mb-0">{card.summary}</p>}
      {canDecide && status === "needs_owner" && card.settings_url && !busy &&
        <Link className="im-btn mt-3" to={card.settings_url}>{t("pa.operation.settings")}</Link>}
      {allowed && card.action.startsWith("desktop.") && <DesktopOperation card={card}
        ready={canDecide && status === "needs_owner" && !busy}
        updated={receipt => {
          client.setQueryData<PaOperationCard>(key, previous => latestOperation(previous, receipt));
          owner.updated(message.id, receipt);
        }} />}
      {card.details.length > 0 && <details className="mt-3">
        <summary className="cursor-pointer font-medium text-[var(--im-action)]">
          {t(card.action === "agent.create" ? "pa.operation.roles" : "pa.operation.details")}
        </summary>
        <dl>{card.details.map((item, index) => <div key={index} className="mt-2">
          <dt className="font-semibold">{item.label}</dt><dd className="m-0">{item.value}</dd>
        </div>)}</dl>
      </details>}
      {actionable && expires !== null && <p className="mt-2 mb-0 text-xs text-slate-600">
        {t("pa.operation.expiry", { time: new Date(expires).toLocaleString(i18n.language) })}
      </p>}
    </ProposalCard>
  );
}

function OperationResult({ id, allowed, action }: { id: string; allowed: boolean; action: string }) {
  const isGroup = ["chat.create_group", "chat.add_participants", "chat.remove_participant",
    "chat.join_as_owner", "chat.set_visibility"].includes(action);
  const { t } = useTranslation();
  const [show, setShow] = useState(false);
  const group = useQuery({
    queryKey: ["chat", "conversation", id],
    queryFn: ({ signal }) => getConversation(id, signal),
    enabled: allowed && isGroup && show,
    retry: false,
  });
  return <div className="mt-3 flex flex-wrap items-center gap-3 text-[var(--im-action)]">
    <Link className="font-medium hover:underline" to={`/chat/${encodeURIComponent(id)}`}>{t(isGroup ? "pa.operation.open" : "pa.operation.openChat")}</Link>
    {allowed && isGroup && <button type="button" aria-expanded={show} onClick={() => setShow(!show)}>{t("pa.operation.members")}</button>}
    {allowed && isGroup && show && <div role="status" className="basis-full text-slate-700">
      {group.isError ? t("pa.operation.memberError")
        : group.data?.participants.map(person => person.display_name || person.id).join(" · ") ?? t("common.loading")}
    </div>}
  </div>;
}
