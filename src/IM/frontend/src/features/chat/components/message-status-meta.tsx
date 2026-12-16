import { timelineDividerMessageIds } from "@nano/product-contracts/client-parity";
import { useEffect, useState } from "react";

import { useTranslation } from "../../../i18n";
import type { ReadingItem } from "../reading-timeline";
import type { Message } from "../chat-types";
import { formatDuration } from "./tool-calls-panel";

/** Notice shown when a message is waiting for a node update or recovery. */
export function MessageUpdateWaitNotice({
  message,
  alignRight = false,
}: {
  message: Message;
  alignRight?: boolean;
}) {
  const { t } = useTranslation();
  if (!message.update_wait) return null;
  return (
    <p
      className={`mb-0 mt-1 text-[11px] leading-4 text-[var(--im-text-muted)] ${alignRight ? "text-right" : ""}`}
      role="status"
    >
      {t(message.update_wait === "recovery_required" ? "nodeUpdate.waitRecovery" : "nodeUpdate.waitMessage")}
    </p>
  );
}

/** Shared delivery/running/elapsed/failed status indicators for both main timeline bubbles and thread replies. */
export function MessageDeliveryStatus({
  message,
  isUser,
  isAgent,
  testIdPrefix = "",
}: {
  message: Message;
  isUser: boolean;
  isAgent: boolean;
  testIdPrefix?: string;
}) {
  const { t } = useTranslation();
  const deliveryStatus = message.delivery_status;

  const [tickMs, setTickMs] = useState<number>(() => {
    if (deliveryStatus !== "running") return 0;
    return Math.max(0, Date.now() - new Date(message.created_at).getTime());
  });

  useEffect(() => {
    if (deliveryStatus !== "running") return;
    const origin = new Date(message.created_at).getTime();
    setTickMs(Math.max(0, Date.now() - origin));
    const id = setInterval(() => setTickMs(Math.max(0, Date.now() - origin)), 1000);
    return () => clearInterval(id);
  }, [deliveryStatus, message.created_at]);

  const elapsedDisplay: string | null = isAgent
    ? deliveryStatus === "completed" && message.elapsed_ms != null
      ? formatDuration(message.elapsed_ms)
      : deliveryStatus === "running"
        ? formatDuration(tickMs)
        : null
    : null;

  const showQueued = Boolean(message.interaction_reply && deliveryStatus === "pending");
  const showRunning = deliveryStatus === "running";
  const showElapsed = deliveryStatus === "completed" && Boolean(elapsedDisplay);
  const showFailed = deliveryStatus === "failed" && (!isUser || !message.receipts?.length);

  if (!showQueued && !showRunning && !showElapsed && !showFailed) return null;

  return (
    <>
      {showQueued && <span role="status">{t("chat.interactive.queued")}</span>}
      {showRunning && (
        <span className="flex items-center gap-1" style={{ color: "oklch(0.65 0.15 60)" }}>
          <span
            className="inline-block w-[6px] h-[6px] rounded-full animate-pulse"
            style={{ backgroundColor: "oklch(0.70 0.18 60)" }}
          />
          {elapsedDisplay != null ? `⏱ ${elapsedDisplay}` : t("chat.messagePane.running")}
        </span>
      )}
      {showElapsed && (
        <span
          data-testid={`${testIdPrefix}message-elapsed-${message.id}`}
          className="text-[oklch(0.55 0.01 240)]"
        >
          ⏱ {elapsedDisplay}
        </span>
      )}
      {showFailed && (
        <span className="text-[oklch(0.55 0.15 25)]">{t("chat.messagePane.failed")}</span>
      )}
    </>
  );
}

/** Collect interactive message IDs superseded by a later replacement card in the same stream. */
export function buildReplacedInteractiveIds(messages: readonly Message[]): Set<string> {
  return new Set(
    messages.flatMap((m) =>
      m.interactive?.supersedes_message_id ? [m.interactive.supersedes_message_id] : [],
    ),
  );
}

/** Compute localized date/time divider labels using the cross-client parity divider rule. */
export function timelineTimeDividers(
  items: ReadingItem[],
  locale: string,
  timeZone?: string,
): Map<string, string> {
  const labels = new Map<string, string>();
  const dividerIds = new Set(
    timelineDividerMessageIds(
      items.map((item) =>
        item.type !== "agent_config_changed"
          ? {
              type: "message",
              id: item.message.id,
              created_at: item.message.created_at,
              has_system_notice: item.type === "message" && Boolean(item.message.system_notice),
            }
          : { type: item.type, id: item.id },
      ),
      timeZone,
    ),
  );
  if (dividerIds.size === 0) return labels;

  const dayKeyFormat = new Intl.DateTimeFormat("en-CA", {
    ...(timeZone ? { timeZone } : {}),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const todayKey = dayKeyFormat.format(new Date());
  const timeOptions: Intl.DateTimeFormatOptions = {
    ...(timeZone ? { timeZone } : {}),
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  };
  const timeFormat = new Intl.DateTimeFormat(locale, timeOptions);
  const dateFormat = new Intl.DateTimeFormat(locale, {
    ...timeOptions,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  });
  for (const item of items) {
    if (item.type === "agent_config_changed" || !dividerIds.has(item.message.id)) continue;
    const date = new Date(item.message.created_at);
    if (Number.isNaN(date.getTime())) continue;
    labels.set(
      item.message.id,
      (dayKeyFormat.format(date) === todayKey ? timeFormat : dateFormat).format(date),
    );
  }
  return labels;
}
