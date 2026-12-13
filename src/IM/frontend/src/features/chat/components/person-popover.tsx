import { ArrowUpRight, MessageSquare, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";

import { bindAnchoredPopover } from "./bind-anchored-popover";
import { useTranslation } from "../../../i18n";
import type { Contact } from "../contacts-api";
import { Avatar } from "./avatar";
import "./person-popover.css";

export interface PersonPopoverAnchor {
  userId: string;
  element: HTMLElement;
}

export interface PersonPopoverProps {
  anchor: PersonPopoverAnchor;
  contact: Contact;
  canMention?: boolean;
  onMessage(contact: Contact): Promise<void> | void;
  onMention?(contact: Contact): void;
  onClose(): void;
}

function swallowBackdropClick(target: EventTarget | null) {
  // Swallow a backdrop/scrim click that only meant to dismiss this popover
  // so GroupSettings drawer stays open underneath.
  if (target instanceof HTMLElement && (target.classList.contains("group-settings-scrim") || target.classList.contains("chat-modal-backdrop"))) {
    const swallowClick = (clickEvent: MouseEvent) => {
      clickEvent.stopPropagation();
      clickEvent.preventDefault();
      document.removeEventListener("click", swallowClick, true);
    };
    document.addEventListener("click", swallowClick, true);
    window.setTimeout(() => document.removeEventListener("click", swallowClick, true), 250);
  }
}

/** Show a colleague’s profile link and quick actions within the conversation. */
export function PersonPopover({
  anchor,
  contact,
  canMention = false,
  onMessage,
  onMention,
  onClose
}: PersonPopoverProps) {
  const { t } = useTranslation();
  const card = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  useLayoutEffect(() => bindAnchoredPopover(
    card,
    anchor.element,
    event => {
      if (event.type === "pointerdown") swallowBackdropClick(event.target);
      onClose();
    },
    () => anchor.element.isConnected ? anchor.element.getBoundingClientRect() : undefined,
  ), [anchor, onClose]);

  async function handleStartChat() {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      await onMessage(contact);
      onClose();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  return createPortal(
    <>
      <div className="chat-person-popover-scrim" aria-hidden="true" />
      <div
        ref={card}
        className="chat-person-popover"
        role="dialog"
        aria-labelledby="chat-person-popover-title"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="chat-person-popover-header">
          <Link className="chat-person-popover-profile" to={`/people/${encodeURIComponent(contact.user_id)}`} onClick={onClose}>
            <Avatar id={contact.user_id} size={38} />
            <div className="chat-person-popover-identity">
              <h3 id="chat-person-popover-title">{contact.display_name}</h3>
              <span>{contact.username ? `@${contact.username}` : t("chat.personPopover.colleague")}</span>
            </div>
            <ArrowUpRight size={15} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className="chat-person-popover-close"
            onClick={onClose}
            aria-label={t("chat.personPopover.close")}
          >
            <X size={16} />
          </button>
        </header>

        {contact.signature && <p className="chat-person-popover-signature">{contact.signature}</p>}

        {error && (
          <p className="chat-person-popover-error" role="alert">
            {t("chat.personPopover.failed")}
          </p>
        )}

        <footer className="chat-person-popover-actions">
          <button
            type="button"
            className="chat-person-popover-btn chat-person-popover-btn--primary"
            disabled={busy}
            onClick={() => void handleStartChat()}
          >
            <MessageSquare size={14} aria-hidden="true" />
            {t("chat.personPopover.message")}
          </button>
          {canMention && onMention && (
            <button
              type="button"
              className="chat-person-popover-btn"
              disabled={busy}
              onClick={() => {
                onMention(contact);
                onClose();
              }}
            >
              {t("chat.personPopover.mention")}
            </button>
          )}
        </footer>
      </div>
    </>,
    document.body
  );
}
