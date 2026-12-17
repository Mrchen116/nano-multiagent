import { Check, Ellipsis, FileText, Info, Settings2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

import { useTranslation } from "../../../i18n";
import type { Message } from "../chat-types";
import { failureCategoryLabel } from "../system-notice";
import { bindAnchoredPopover } from "./bind-anchored-popover";

/** Keep management actions out of the timeline until the owner asks for them. */
function FailureActions({ message }: { message: Message }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const notice = message.system_notice!;
  const { agent_id, failed_model, turn_id, detail, failure_category } = notice;
  const config = agent_id && `/settings/agents/${encodeURIComponent(agent_id)}`;
  const cli = failure_category === "cli_auth_required" || failure_category === "cli_rate_limited";
  const label = t("chat.messagePane.failureNotice.more");

  useLayoutEffect(() => {
    if (!open || !trigger.current) return;
    return bindAnchoredPopover(panel, trigger.current, event => {
      setOpen(false);
      if (event.type === "keydown") trigger.current?.focus();
    }, undefined, undefined, "below");
  }, [open]);

  return (
    <>
      <button type="button" className="chat-failure-more" ref={trigger} aria-expanded={open}
        aria-label={label} onClick={() => setOpen(!open)}>
        <Ellipsis size={17} aria-hidden />
      </button>
      {open && createPortal(
        <div className="chat-sidebar-context-menu chat-failure-menu" role="group" aria-label={label}
          ref={panel} tabIndex={-1} onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== trigger.current) setOpen(false);
          }}>
          {config && (
            <>
              <Link className="chat-sidebar-context-menu-item" to={config} onClick={() => setOpen(false)}>
                <Settings2 size={16} aria-hidden />
                {t(cli ? "chat.messagePane.agentHealth.switchEngine" : "chat.messagePane.agentHealth.switchModel")}
              </Link>
              <Link className="chat-sidebar-context-menu-item" to={config + "?view=work"} onClick={() => setOpen(false)}>
                <FileText size={16} aria-hidden />{t("chat.messagePane.agentHealth.openWork")}
              </Link>
            </>
          )}
          {(failed_model || turn_id || detail) && (
            <details>
              <summary className="chat-sidebar-context-menu-item">
                <Info size={16} aria-hidden />{t("chat.messagePane.failureNotice.detailsToggle")}
              </summary>
              <div className="chat-failure-diagnostics" tabIndex={0}>
                {failed_model && <div>{t("chat.messagePane.failureNotice.modelLabel")}: {failed_model}</div>}
                {turn_id && <div>{t("chat.messagePane.failureNotice.turnLabel")}: {turn_id}</div>}
                {detail && <div>{detail}</div>}
              </div>
            </details>
          )}
        </div>,
        document.body,
      )}
    </>
  );
}

/** Render the original request's outcome independently of the avatar's current health. */
export function AgentProcessingFailedNotice({
  message, isDirectChat, onRetryProcessing,
}: {
  message: Message;
  isDirectChat?: boolean;
  onRetryProcessing?: (noticeMessageId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [submitting, setSubmitting] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const notice = message.system_notice;
  if (notice?.kind !== "agent_processing_failed") return null;

  // The server strips diagnostic fields and retry permission for other participants.
  const owner = Boolean(notice.can_retry || notice.failed_model || notice.turn_id || notice.detail);
  const recovered = notice.retry_state === "recovered";
  const retrying = submitting || notice.retry_state === "retrying";
  const agent = notice.agent_display_name?.trim();
  function statusText() {
    if (recovered) return t("chat.messagePane.failureNotice.retryDone");
    if (retrying) return t("chat.messagePane.failureNotice.retrying");
    if (notice?.retry_interrupted) return t("chat.messagePane.failureNotice.interrupted");
    if (retryError) return t("chat.messagePane.failureNotice.retryFailed");
    if (owner && notice?.failure_category === "memory_exhausted") return t("chat.messagePane.agentHealth.memoryGuidance");
    if (owner && notice?.failure_category === "cli_auth_required") return t("chat.messagePane.agentHealth.cliAuthGuidance");
    if (owner && notice?.failure_category === "cli_rate_limited") return t("chat.messagePane.agentHealth.cliRateLimitedGuidance");
    return failureCategoryLabel(t, notice?.failure_category);
  }

  async function retry() {
    if (!onRetryProcessing || retrying || recovered) return;
    setSubmitting(true);
    setRetryError(false);
    try {
      await onRetryProcessing(message.id);
    } catch {
      setRetryError(true);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="chat-failure-notice" data-testid={`agent-failure-notice-${message.id}`}
      data-retry-state={notice.retry_state ?? "failed"}>
      <span role="status">
        {recovered && <Check className="chat-failure-check" size={14} aria-hidden />}
        {!isDirectChat && agent && <>{agent} · </>}{statusText()}
      </span>
      {owner && !recovered && (
        <span className="chat-failure-actions">
          {!retrying && notice.can_retry && onRetryProcessing && (
            <button type="button" className="chat-failure-retry" onClick={retry}>{t("chat.messagePane.failureNotice.retry")}</button>
          )}
          <FailureActions message={message} />
        </span>
      )}
    </div>
  );
}
