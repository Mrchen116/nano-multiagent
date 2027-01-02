import { useQuery } from "@tanstack/react-query";
import type { EventSourceHealthPhase } from "@nano/product-contracts";
import { copyText } from "../../../clipboard";
import { useTranslation } from "../../../i18n";
import { listEventSourceRecent, type EventSourceView } from "./event-sources-api";

export function formatEventTime(value: string | null | undefined, locale: string, withSeconds = false): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(locale, {
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        ...(withSeconds ? { second: "2-digit" } : {}),
      });
}

export function resolveHealthPhase(source: EventSourceView): EventSourceHealthPhase {
  if (!source.enabled || source.observed.runtime_state === "disabled") return "disabled";
  if (source.source_type === "gmail" && !source.secret_configured) return "auth_expired";
  if (source.observed.health_phase) return source.observed.health_phase;
  if (source.observed.runtime_state === "auth_expired") return "auth_expired";
  if (source.observed.runtime_state === "error") return "paused_error";
  if (source.observed.runtime_state === "starting") return "starting";
  return "healthy";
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
  if (events.length === 0) {
    return <p className="m-0 py-2 text-[12px] text-slate-500">{t("agents.eventSources.recent.empty")}</p>;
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
                    ? "rounded-full bg-[var(--im-tint)] px-2 py-0.5 text-[11px] font-medium text-[var(--im-tint-fg)]"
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
            {formatEventTime(item.occurred_at, i18n.language)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export interface EventSourceRowProps {
  articleRef?: (node: HTMLElement | null) => void;
  agentId: string;
  source: EventSourceView;
  writesDisabled: boolean;
  gmailProtection?: string;
  togglePending: boolean;
  retryPending: boolean;
  reauthPending: boolean;
  menuOpen: boolean;
  recentOpen: boolean;
  onToggleEnabled: () => void;
  onToggleMenu: () => void;
  onCloseMenu: () => void;
  onToggleRecent: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onRotateToken: () => void;
  onRetry: () => void;
  onReauth: () => void;
  onCopied: () => void;
}

/** Single de-noised event source row with 4+1 honest health phases, Switch + overflow menu, and action strip. */
export function EventSourceRow({
  articleRef,
  agentId,
  source,
  writesDisabled,
  gmailProtection,
  togglePending,
  retryPending,
  reauthPending,
  menuOpen,
  recentOpen,
  onToggleEnabled,
  onToggleMenu,
  onCloseMenu,
  onToggleRecent,
  onEdit,
  onDelete,
  onRotateToken,
  onRetry,
  onReauth,
  onCopied,
}: EventSourceRowProps) {
  const { t, i18n } = useTranslation();
  const phase = resolveHealthPhase(source);
  const coveredAt = source.observed.covered_through ?? source.observed.last_success_at ?? source.observed.last_activity_at;
  const gap = source.observed.coverage_gap;
  const showActionStrip = phase === "auth_expired" || phase === "paused_error";

  const status =
    phase === "disabled"
      ? { label: t("agents.eventSources.status.disabled"), dotClass: "bg-slate-400", badgeClass: "bg-slate-100 text-slate-600" }
      : phase === "reconnecting"
        ? { label: t("agents.eventSources.status.reconnecting"), dotClass: "bg-amber-500", badgeClass: "bg-amber-50 text-amber-800 border border-amber-200" }
        : phase === "auth_expired"
          ? { label: t("agents.eventSources.status.auth_expired"), dotClass: "bg-amber-500", badgeClass: "bg-amber-50 text-amber-800 border border-amber-200" }
          : phase === "paused_error"
            ? { label: t("agents.eventSources.status.paused_error"), dotClass: "bg-rose-500", badgeClass: "bg-rose-50 text-rose-700 border border-rose-200" }
            : phase === "starting"
              ? { label: t("agents.eventSources.status.starting"), dotClass: "bg-sky-500", badgeClass: "bg-sky-50 text-sky-700" }
              : { label: t("agents.eventSources.status.running"), dotClass: "bg-emerald-500", badgeClass: "bg-emerald-50 text-emerald-700" };

  return (
    <article
      ref={articleRef}
      data-testid={`event-source-item-${source.source_id}`}
      data-health-phase={phase}
      className="p-4 sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
              {t(`agents.eventSources.type.${source.source_type}`)}
            </span>
            <h4 className="m-0 text-[15px] font-semibold text-slate-900">{source.display_name}</h4>
            <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${status.badgeClass}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${status.dotClass}`} />
              {status.label}
            </span>
          </div>

          <div className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[12px] text-slate-500">
            {coveredAt ? (
              <span>
                {t("agents.eventSources.meta.coveredThrough", {
                  time: formatEventTime(coveredAt, i18n.language),
                })}
              </span>
            ) : phase === "starting" ? (
              <span>{t("agents.eventSources.meta.awaitingFirstCheck")}</span>
            ) : null}
            {gap ? (
              <span className="text-amber-700" data-testid={`event-source-gap-${source.source_id}`}>
                {(() => {
                  const sameMinute =
                    formatEventTime(gap.from, i18n.language) === formatEventTime(gap.to, i18n.language);
                  return t("agents.eventSources.meta.coverageGap", {
                    from: formatEventTime(gap.from, i18n.language, sameMinute),
                    to: formatEventTime(gap.to, i18n.language, sameMinute),
                  });
                })()}
              </span>
            ) : null}
            {phase === "reconnecting" ? (
              <span className="text-amber-700">{t("agents.eventSources.banner.reconnectingQuiet")}</span>
            ) : null}
            {source.source_type === "gmail" && typeof source.config.account_email === "string" && source.config.account_email ? (
              <span>{source.config.account_email}</span>
            ) : null}
            {source.source_type === "local_plugin" && typeof source.config.poll_interval_seconds === "number" ? (
              <span>
                {t("agents.eventSources.meta.interval", {
                  seconds: String(source.config.poll_interval_seconds),
                })}
              </span>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            role="switch"
            aria-checked={source.enabled}
            aria-label={`${source.enabled ? t("agents.eventSources.actions.disable") : t("agents.eventSources.actions.enable")} ${source.display_name}`}
            data-testid={`event-source-switch-${source.source_id}`}
            disabled={writesDisabled || togglePending}
            onClick={onToggleEnabled}
            className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              source.enabled ? "bg-[var(--im-action)]" : "bg-slate-300"
            }`}
          >
            <span
              className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
                source.enabled ? "translate-x-4" : "translate-x-0.5"
              }`}
            />
          </button>

          <div className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              aria-label={t("agents.eventSources.actions.more")}
              data-testid={`event-source-more-${source.source_id}`}
              disabled={writesDisabled}
              onClick={event => {
                event.stopPropagation();
                onToggleMenu();
              }}
              className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[13px] font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50"
            >
              ···
            </button>

            {menuOpen ? (
              <div
                role="menu"
                onClick={event => event.stopPropagation()}
                className="absolute right-0 z-20 mt-1 w-40 rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="block w-full px-3 py-1.5 text-left text-[12px] text-slate-700 hover:bg-slate-50"
                  onClick={() => { onCloseMenu(); onEdit(); }}
                >
                  {t("agents.eventSources.actions.edit")}
                </button>
                {source.source_type === "webhook" && source.webhook_endpoint ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full px-3 py-1.5 text-left text-[12px] text-slate-700 hover:bg-slate-50"
                    onClick={async () => {
                      onCloseMenu();
                      if (await copyText(source.webhook_endpoint!)) onCopied();
                    }}
                  >
                    {t("agents.eventSources.actions.copyUrl")}
                  </button>
                ) : null}
                {source.source_type === "webhook" ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="block w-full px-3 py-1.5 text-left text-[12px] text-slate-700 hover:bg-slate-50"
                    onClick={() => { onCloseMenu(); onRotateToken(); }}
                  >
                    {t("agents.eventSources.actions.rotateToken")}
                  </button>
                ) : null}
                {source.enabled && source.source_type !== "webhook" ? (
                  <button
                    type="button"
                    role="menuitem"
                    data-testid={`event-source-menu-retry-${source.source_id}`}
                    className="block w-full px-3 py-1.5 text-left text-[12px] text-slate-700 hover:bg-slate-50"
                    onClick={() => { onCloseMenu(); onRetry(); }}
                  >
                    {t("agents.eventSources.actions.retryNow")}
                  </button>
                ) : null}
                <div className="my-1 border-t border-slate-100" />
                <button
                  type="button"
                  role="menuitem"
                  data-testid={`event-source-delete-${source.source_id}`}
                  className="block w-full px-3 py-1.5 text-left text-[12px] font-medium text-rose-600 hover:bg-rose-50"
                  onClick={() => { onCloseMenu(); onDelete(); }}
                >
                  {t("agents.eventSources.actions.delete")}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {showActionStrip ? (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50/75 px-3.5 py-2.5 text-[12px] text-amber-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {phase === "auth_expired"
                ? t("agents.eventSources.banner.authExpired")
                : t("agents.eventSources.banner.runtimeError")}
            </span>
            {phase === "auth_expired" && source.source_type === "gmail" ? (
              <div className="flex items-center gap-2">
                {gmailProtection === "legacy" ? (
                  <span className="text-xs text-slate-600">{t("app.legacyNodeConnection")}</span>
                ) : null}
                <button
                  type="button"
                  className="rounded-md bg-[var(--im-action)] px-2.5 py-1 text-[12px] font-medium text-white disabled:opacity-50"
                  disabled={writesDisabled || reauthPending}
                  onClick={onReauth}
                >
                  {source.secret_configured
                    ? t("agents.eventSources.actions.reauthorize")
                    : t("agents.eventSources.actions.authorize")}
                </button>
              </div>
            ) : (
              <button
                type="button"
                data-testid={`event-source-retry-${source.source_id}`}
                className="rounded-md border border-amber-300 bg-white px-2.5 py-1 text-[12px] font-medium text-amber-900 disabled:opacity-50"
                disabled={writesDisabled || retryPending}
                onClick={onRetry}
              >
                {t("agents.eventSources.actions.retryNow")}
              </button>
            )}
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

      <div className="mt-2.5 border-t border-slate-100 pt-2">
        <button
          type="button"
          className="text-[12px] font-medium text-slate-600 hover:text-slate-900"
          aria-expanded={recentOpen}
          onClick={onToggleRecent}
        >
          {recentOpen
            ? t("agents.eventSources.actions.hideRecent")
            : t("agents.eventSources.actions.showRecent")}
        </button>
        {recentOpen ? <SourceRecentEvents agentId={agentId} sourceId={source.source_id} /> : null}
      </div>
    </article>
  );
}
