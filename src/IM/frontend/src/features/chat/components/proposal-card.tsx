import type { ReactNode } from "react";
import { useTranslation } from "../../../i18n";

interface ProposalAction {
  id: string;
  label: string;
  run: () => void;
  destructive?: boolean;
  secondary?: boolean;
  testId?: string;
}

/** Shared presentation for IM-controlled decisions. Domain cards own the actual request. */
export function ProposalCard({ title, badge, children, impact, busy, error, actions, disabled, footer, testId, proposalOrigin, borderClassName }: {
  title: string;
  badge: { text: string; className: string };
  children: ReactNode;
  impact: string;
  busy: string | null;
  error: string | null;
  actions: ProposalAction[];
  disabled?: boolean;
  footer?: ReactNode;
  testId?: string;
  proposalOrigin?: string;
  borderClassName?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid={testId}
      data-proposal-origin={proposalOrigin}
      className={`mt-2.5 max-w-[480px] rounded-2xl border ${borderClassName ?? "border-[var(--im-border)]"} bg-white p-3 text-[13px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] shadow-xs sm:p-4`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-[15px] font-semibold text-slate-900">{title}</div>
        <span role="status" className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${badge.className}`}>{badge.text}</span>
      </div>
      {children}
      {impact && <p data-testid="proposal-security-boundary" className="mt-3 mb-0 rounded-lg bg-slate-50 px-3 py-2 text-slate-700">{impact}</p>}
      {error && <p role="alert" className="mt-2.5 mb-0 rounded-lg bg-rose-50 px-3 py-2 text-rose-700">{error}</p>}
      {actions.length > 0 && <div className="mt-3.5 flex flex-wrap items-center gap-2">
        {actions.map(action => (
          <button key={action.id} type="button" disabled={disabled || busy !== null}
            data-testid={action.testId} onClick={action.run}
            className={`min-h-11 max-w-full rounded-lg px-3.5 py-1.5 font-medium whitespace-normal hover:opacity-95 disabled:opacity-50 sm:min-h-9 ${
              action.secondary ? "border border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                : action.destructive ? "bg-rose-600 text-white" : "bg-[var(--im-action)] text-white"
            }`}>
            {busy === action.id
              ? t(action.id === "cancel" ? "agents.eventSources.proposal.cancelling" : "agents.eventSources.proposal.processing")
              : action.label}
          </button>
        ))}
      </div>}
      {footer}
    </div>
  );
}
