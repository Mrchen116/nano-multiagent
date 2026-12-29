import { Link } from "react-router-dom";
import type { ChatEventSourceServiceCard } from "@nano/product-contracts";
import { useTranslation } from "../../../i18n";

export interface EventSourceServiceCardProps {
  card: ChatEventSourceServiceCard;
}

function formatCompactTime(value: string | null | undefined, locale: string): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : date.toLocaleString(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

/**
 * Muted host-emitted fallback service card rendered in the owner's 1:1 DM when
 * the assistant itself could not reach the owner for a confirmed event source fault.
 */
export function EventSourceServiceCard({ card }: EventSourceServiceCardProps) {
  const { t, i18n } = useTranslation();
  const isRecovered = card.health_phase === "healthy" || card.reason_code === "recovered";
  const isAuthExpired = card.health_phase === "auth_expired" || card.reason_code === "auth_expired";

  const badge = isRecovered
    ? { label: t("agents.eventSources.serviceCard.statusRecovered"), cls: "bg-emerald-50 text-emerald-700" }
    : isAuthExpired
      ? { label: t("agents.eventSources.serviceCard.statusAuthExpired"), cls: "bg-amber-50 text-amber-800 border border-amber-200" }
      : { label: t("agents.eventSources.serviceCard.statusPaused"), cls: "bg-rose-50 text-rose-700 border border-rose-200" };

  const bodyText = isRecovered
    ? t("agents.eventSources.serviceCard.bodyRecovered", { name: card.display_name })
    : isAuthExpired
      ? t("agents.eventSources.serviceCard.bodyAuthExpired", { name: card.display_name })
      : t("agents.eventSources.serviceCard.bodyPaused", { name: card.display_name });

  return (
    <div
      data-testid={`event-source-service-card-${card.card_id}`}
      className="mx-auto my-2 w-full max-w-[480px] rounded-2xl border border-[var(--im-border)] bg-white p-4 text-left shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
            {t("agents.eventSources.serviceCard.hostTag")}
          </span>
          <span className="text-[14px] font-semibold text-slate-900">{card.display_name}</span>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.cls}`}>
          {badge.label}
        </span>
      </div>

      <p className="mt-2.5 mb-0 text-[13px] leading-relaxed text-slate-700">{bodyText}</p>

      {(card.last_success_at || (card.gap_from && card.gap_to)) ? (
        <div className="mt-2.5 flex flex-col gap-1 rounded-lg bg-slate-50 px-3 py-2 text-[12px] text-slate-600">
          {card.last_success_at ? (
            <span>
              {t("agents.eventSources.serviceCard.lastSuccess", {
                time: formatCompactTime(card.last_success_at, i18n.language),
              })}
            </span>
          ) : null}
          {card.gap_from && card.gap_to ? (
            <span className="text-amber-800">
              {t("agents.eventSources.serviceCard.gapWindow", {
                from: formatCompactTime(card.gap_from, i18n.language),
                to: formatCompactTime(card.gap_to, i18n.language),
              })}
            </span>
          ) : null}
        </div>
      ) : null}

      <div className="mt-3 flex items-center justify-between gap-2 text-[12px]">
        <span className="text-slate-400">{t("agents.eventSources.serviceCard.mutedNote")}</span>
        <Link
          to={card.settings_path}
          className="font-medium text-[var(--im-accent)] hover:underline"
        >
          {t("agents.eventSources.serviceCard.openSettings")}
        </Link>
      </div>
    </div>
  );
}
