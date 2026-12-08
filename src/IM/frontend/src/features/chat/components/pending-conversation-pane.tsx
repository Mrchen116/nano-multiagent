import { type ReactNode } from "react";

import { useTranslation } from "../../../i18n";
import type { Actor, Conversation } from "../chat-types";
import { Avatar, AvatarIdentities, GroupAvatar, directAvatarId } from "./avatar";

const EMPTY_ACTORS: Actor[] = [];

/** Keep the selected conversation identifiable while its access check completes. */
export function PendingConversationPane({
  conversation,
  fallbackTitle,
  selfUserId,
  isMobile,
  threadPane,
  children,
}: {
  conversation?: Conversation;
  fallbackTitle?: string;
  selfUserId: string | null;
  isMobile: boolean;
  threadPane?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const title = conversation?.title ?? fallbackTitle;
  return (
    <AvatarIdentities actors={conversation?.participants ?? EMPTY_ACTORS}>
      <section className={threadPane ? "chat-pane chat-pane--with-thread" : "chat-pane"} aria-label={title}>
        <div className="chat-pane-main">
          <header className="chat-pane-header chat-pane-pending-header">
            {!isMobile && conversation && (conversation.type === "group"
              ? <GroupAvatar groupId={conversation.id} size={34} label={t("chat.list.filters.group")} />
              : <Avatar id={directAvatarId(conversation, selfUserId)} size={34} />)}
            <div className="chat-pane-header-body">
              <h2 className="chat-pane-title">{title}</h2>
              {conversation?.type === "group" && <div className="chat-pane-header-meta">
                <span className="chat-pane-member-count">{t("chat.groupSettings.memberCount", { count: conversation.participants.length })}</span>
              </div>}
            </div>
          </header>
          <div className="chat-pane-messages-stage">
            <div className="chat-pane-messages">
              <div className="chat-pane-message-list">{children}</div>
            </div>
          </div>
          {conversation?.can_write !== false && <div aria-hidden="true" className="chat-pane-composer chat-pane-pending-composer" />}
        </div>
        {threadPane}
      </section>
    </AvatarIdentities>
  );
}
