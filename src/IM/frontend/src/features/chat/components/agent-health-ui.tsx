import * as Dialog from "@radix-ui/react-dialog";
import { Check, Ellipsis, FileText, Settings2 } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

import { useTranslation } from "../../../i18n";
import type { Message } from "../chat-types";
import { failureCategoryLabel } from "../system-notice";
import { bindAnchoredPopover } from "./bind-anchored-popover";

function FailureDetails({ message }: { message: Message }) {
  const { t } = useTranslation();
  const { failed_model, turn_id, detail } = message.system_notice!;
  const dialog = useRef<HTMLDivElement>(null);
  const [copyState, setCopyState] = useState<"success" | "error" | null>(null);

  async function copy() {
    if (!detail || !dialog.current) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(detail);
        setCopyState("success");
      } else {
        // LAN HTTP lacks the Clipboard API. Selecting rendered text loses trailing newlines.
        const area = document.createElement("textarea");
        area.value = detail;
        area.readOnly = true;
        area.style.cssText = "position:fixed;opacity:0;pointer-events:none";
        dialog.current.append(area);
        try {
          area.select();
          setCopyState(document.execCommand("copy") ? "success" : "error");
        } finally {
          area.remove();
        }
      }
    } catch {
      setCopyState("error");
    }
  }

  return (
    <Dialog.Root onOpenChange={() => setCopyState(null)}>
      <Dialog.Trigger className="chat-failure-details">{t("chat.messagePane.failureNotice.detailsToggle")}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="chat-modal-backdrop">
          <Dialog.Content ref={dialog} className="chat-modal chat-failure-dialog" aria-describedby={undefined}>
            <div className="chat-modal-header">
              <Dialog.Title>{t("chat.messagePane.failureNotice.detailsTitle")}</Dialog.Title>
              {failed_model && <p>{t("chat.messagePane.failureNotice.modelLabel")}: {failed_model}</p>}
              {turn_id && <p>{t("chat.messagePane.failureNotice.turnLabel")}: {turn_id}</p>}
            </div>
            <pre className="chat-failure-diagnostics" tabIndex={0}>{detail || t("chat.messagePane.failureNotice.noDetails")}</pre>
            <div className="chat-modal-footer">
              <Dialog.Close className="chat-modal-btn-ghost">{t("common.close")}</Dialog.Close>
              {detail && <button type="button" className="chat-modal-btn-primary" onClick={copy} aria-live="polite">
                {copyState === "success" ? t("chat.messagePane.copySuccess") : copyState === "error"
                  ? t("chat.messagePane.copyError") : t("chat.messagePane.failureNotice.copy")}
              </button>}
            </div>
          </Dialog.Content>
        </Dialog.Overlay>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Keep management actions out of the timeline until the owner asks for them. */
function FailureActions({ message }: { message: Message }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const notice = message.system_notice!;
  const { agent_id, failure_category } = notice;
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

  const owner = notice.can_retry;
  const recovered = notice.retry_state === "recovered";
  const retrying = submitting || notice.retry_state === "retrying";
  const agent = notice.agent_display_name?.trim();
  function statusText() {
    if (recovered) return t("chat.messagePane.failureNotice.retryDone");
    if (retrying) return t("chat.messagePane.failureNotice.retrying");
    if (notice?.retry_interrupted) return t("chat.messagePane.failureNotice.interrupted");
    if (retryError) return t("chat.messagePane.failureNotice.retryFailed");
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
          {!retrying && onRetryProcessing && (
            <button type="button" className="chat-failure-retry" onClick={retry}>{t("chat.messagePane.failureNotice.retry")}</button>
          )}
          {!retrying && <FailureDetails message={message} />}
          <FailureActions message={message} />
        </span>
      )}
    </div>
  );
}
