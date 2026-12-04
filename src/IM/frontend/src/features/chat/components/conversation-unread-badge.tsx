import { BellOff } from "lucide-react";
import { useTranslation } from "react-i18next";
import { computeConversationUnreadSegments } from "@nano/product-contracts/client-parity";
import type { Conversation } from "../chat-types";

function formatCompactCount(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** Muted bell-slash indicator rendered next to conversation titles in sidebar rows and PA entry. */
export function ConversationMutedIcon({ muted }: { muted?: boolean }) {
  const { t } = useTranslation();
  if (!muted) return null;
  return (
    <BellOff
      size={12}
      className="chat-sidebar-row-muted-icon"
      aria-label={t("chat.list.muted")}
    />
  );
}

/** Split main-timeline and unread-thread badge shared by ConversationSidebar and PersonalAgentEntry. */
export function ConversationUnreadBadge({
  conversation,
  localUnseen = false,
}: {
  conversation: Pick<
    Conversation,
    "id" | "unread_count" | "main_unread_count" | "unread_thread_count" | "is_muted"
  >;
  localUnseen?: boolean;
}) {
  const { t } = useTranslation();
  const { main, threads } = computeConversationUnreadSegments({
    id: conversation.id,
    unread_count: conversation.unread_count,
    main_unread_count: conversation.main_unread_count,
    unread_thread_count: conversation.unread_thread_count,
    is_muted: conversation.is_muted,
    local_unseen: localUnseen,
  });
  if (main === 0 && threads === 0) return null;

  const mutedClass = conversation.is_muted ? " chat-sidebar-row-unread--muted" : "";
  const threadText = t("chat.list.unreadThreads", {
    count: threads,
    defaultValue: threads === 1 ? "1 thread" : `${threads} threads`,
  });

  if (main > 0 && threads === 0) {
    return (
      <span
        className={`chat-sidebar-row-unread${mutedClass}`}
        aria-label={`${main} unread`}
      >
        {formatCompactCount(main)}
      </span>
    );
  }

  if (main === 0 && threads > 0) {
    return (
      <span
        className={`chat-sidebar-row-unread chat-sidebar-row-unread--thread${mutedClass}`}
        aria-label={threadText}
      >
        {threadText}
      </span>
    );
  }

  return (
    <span
      className={`chat-sidebar-row-unread chat-sidebar-row-unread--split${mutedClass}`}
      aria-label={`${main} unread, ${threadText}`}
    >
      <span>{formatCompactCount(main)}</span>
      <span className="chat-sidebar-row-unread-sep" aria-hidden="true">·</span>
      <span>{threadText}</span>
    </span>
  );
}
