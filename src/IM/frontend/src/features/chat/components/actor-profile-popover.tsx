import { ArrowUpRight, X } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { Link, useInRouterContext } from "react-router-dom";

import { bindAnchoredPopover } from "./bind-anchored-popover";
import { useTranslation } from "../../../i18n";
import type { Actor } from "../chat-types";
import { Avatar, AvatarIdentities, actorAvatarId } from "./avatar";
import "./agent-activity-popover.css";

export interface ActorProfileAnchor {
  type: "user" | "agent";
  id: string;
  userId?: string | null;
  name: string;
  role?: "personal";
  avatarVariant?: number | null;
  avatarVersion?: string | null;
  isSelf?: boolean;
  canConfigure?: boolean;
  element: HTMLElement;
}

export function ActorProfilePopover({
  anchor,
  signature,
  onClose,
}: {
  signature?: string;
  anchor: ActorProfileAnchor;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const inRouter = useInRouterContext();
  const card = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => bindAnchoredPopover(card, anchor.element, event => {
    onClose();
    if (event.type === "keydown") anchor.element.focus({ preventScroll: true });
  }), [anchor, onClose]);

  const isAgent = anchor.type === "agent";
  const isPersonal = isAgent && (anchor.role === "personal" || anchor.id.startsWith("pa_"));
  const roleLabel = isAgent
    ? isPersonal
      ? t("pa.label")
      : t("chat.actorCard.agent")
    : t("chat.actorCard.member");
  const footerHref =
    inRouter && isAgent && anchor.canConfigure
      ? `/settings/agents/${encodeURIComponent(anchor.id)}`
      : inRouter && !isAgent && anchor.isSelf
        ? "/settings/account"
        : null;
  const footerLabel = isAgent ? t("chat.agentActivity.config") : t("chat.actorCard.openAccount");

  const actor: Actor = {
    type: anchor.type,
    id: anchor.id,
    ...(anchor.userId ? { user_id: anchor.userId } : {}),
    display_name: anchor.name,
    ...(isPersonal ? { role: "personal" as const } : {}),
    ...(anchor.avatarVariant != null ? { avatar_variant: anchor.avatarVariant } : {}),
    ...(anchor.avatarVersion !== undefined ? { avatar_version: anchor.avatarVersion } : {}),
  };

  return createPortal(
    <AvatarIdentities actors={[actor]} source="names">
    <div
      ref={card}
      className="chat-agent-activity chat-actor-card"
      role="dialog"
      aria-labelledby="chat-actor-card-title"
      tabIndex={-1}
    >
      <header className="chat-agent-activity-header chat-actor-card-header">
        <Avatar id={actorAvatarId(actor)} size={36} />
        <div>
          <div className="chat-actor-card-title-row">
            <h3 id="chat-actor-card-title">{anchor.name}</h3>
            {anchor.isSelf && <em className="chat-actor-card-self">{t("chat.groupSettings.self")}</em>}
          </div>
          <span>{roleLabel}</span>
        </div>
        <button
          className="chat-agent-activity-icon"
          type="button"
          onClick={() => {
            onClose();
            anchor.element.focus({ preventScroll: true });
          }}
          aria-label={t("chat.agentActivity.close")}
        >
          <X size={17} />
        </button>
      </header>
      {signature && <p className="chat-agent-signature">{signature}</p>}
      <dl className="chat-agent-activity-computer chat-actor-card-id">
        <dt>{t("chat.actorCard.idLabel")}</dt>
        <dd>
          <code>{anchor.id}</code>
        </dd>
      </dl>
      {footerHref && (
        <footer>
          <Link to={footerHref} onClick={onClose}>
            {footerLabel}
            <ArrowUpRight size={16} aria-hidden="true" />
          </Link>
        </footer>
      )}
    </div>
    </AvatarIdentities>,
    document.body,
  );
}
