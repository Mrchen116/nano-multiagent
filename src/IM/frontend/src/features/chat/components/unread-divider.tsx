import React from "react";
import { ArrowDown } from "lucide-react";

/** Quiet visit-latched reading separator placed above the first unread message.
 *
 * Args:
 *   id: Optional DOM element id used by the unread anchor geometry calculation.
 *   testId: Stable test selector for main timeline or side thread assertions.
 *   label: Localized divider caption (e.g. "以下为新消息" / "New messages").
 * Returns:
 *   A subtle hairline separator without pill fill or unread count.
 */
export function UnreadBoundaryDivider({
  id,
  testId = "chat-unread-divider",
  label,
}: {
  id?: string;
  testId?: string;
  label: string;
}) {
  return (
    <div id={id} className="chat-unread-divider" role="separator" data-testid={testId} aria-label={label}>
      <span>{label}</span>
    </div>
  );
}

/** Shared interruptible back-to-bottom pill for main timeline and side thread panes.
 *
 * Args:
 *   count: Number of unread or newly arrived messages below the viewport.
 *   zh: Whether to render Chinese copy instead of English.
 *   testId: Stable test selector for main or thread surface.
 *   onClick: Handler that initiates smooth or instant jump back to the latest tail.
 * Returns:
 *   Accessible floating button positioned above the bottom-right corner of the composer.
 */
export function ScrollToBottomPill({
  count,
  zh,
  testId,
  onClick,
}: {
  count: number;
  zh: boolean;
  testId: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="chat-scroll-to-bottom-pill"
      data-testid={testId}
      onClick={onClick}
      aria-label={
        count > 0
          ? zh
            ? `${count} 条新消息，回到底部`
            : `${count} new messages, jump to bottom`
          : zh
            ? "回到底部"
            : "Back to bottom"
      }
    >
      <ArrowDown size={14} aria-hidden="true" />
      <span>
        {count > 0
          ? zh
            ? `${count} 条新消息`
            : `${count} new`
          : zh
            ? "回到底部"
            : "Back to bottom"}
      </span>
    </button>
  );
}

/** Divider marking where an agent configuration update invalidated prior prompt cache. */
export function ConfigurationBoundaryDivider() {
  return (
    <div className="chat-configuration-boundary" role="separator" aria-label="Agent 配置已更新">
      <span>Agent 配置已更新 · 后续请求将不再命中此前的上下文缓存</span>
    </div>
  );
}
