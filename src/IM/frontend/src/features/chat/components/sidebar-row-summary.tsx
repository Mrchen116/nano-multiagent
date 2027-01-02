import { localizeInlineEmojiPreview } from "@nano/product-contracts/default-emojis";
import { memo, type ReactNode } from "react";
import { Pin, Volume2, VolumeX } from "lucide-react";
import { useTranslation } from "../../../i18n";
import type { ConversationAudioSummary } from "../artifacts/artifact-context";
import type { Conversation } from "../chat-types";
import { ConversationAvatar, type AvatarStatus } from "./avatar";
import { formatConversationDate } from "./conversation-preview";
import { ConversationMutedIcon, ConversationUnreadBadge } from "./conversation-unread-badge";
import { FailedSendRowIndicator } from "./optimistic-send-bubble";

export function formatSearchDate(iso: string): string {
  const date = new Date(iso);
  if (!Number.isNaN(date.getTime()) && date.getFullYear() !== new Date().getFullYear())
    return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  return formatConversationDate(iso);
}

export function highlightMatch(text: string, query: string): ReactNode {
  const index = text.toLowerCase().indexOf(query.trim().toLowerCase());
  if (!query.trim() || index < 0) return text;
  return (
    <>
      {text.slice(0, index)}
      <mark>{text.slice(index, index + query.trim().length)}</mark>
      {text.slice(index + query.trim().length)}
    </>
  );
}

export function SidebarRowContents({
  avatar,
  avatarTestId,
  title,
  titleSuffix,
  detail,
  previewLeading,
  preview,
  badge,
}: {
  avatar: ReactNode;
  avatarTestId?: string;
  title: ReactNode;
  titleSuffix?: ReactNode;
  detail: ReactNode;
  previewLeading?: ReactNode;
  preview: ReactNode;
  badge?: ReactNode;
}) {
  return (
    <>
      <span data-testid={avatarTestId} className="chat-sidebar-row-avatar">
        {avatar}
      </span>
      <span className="chat-sidebar-row-body">
        <span className="chat-sidebar-row-title-line">
          <span className="chat-sidebar-row-title">{title}</span>
          {titleSuffix}
          {detail}
        </span>
        <span className="chat-sidebar-row-preview-line">
          {previewLeading}
          <span className="chat-sidebar-row-preview">{preview}</span>
          {badge}
        </span>
      </span>
    </>
  );
}

// Selection changes the row button. Keep the other conversations' message previews and avatars mounted.
export const ChatRowSummary = memo(function ChatRowSummary({
  chat,
  selfUserId,
  agentStatus,
  agentDisabled = false,
  preview,
  draftPreview,
  query,
  reason,
  hasFailedSend,
  sidebarAudio,
}: {
  chat: Conversation;
  selfUserId: string | null;
  agentStatus: AvatarStatus | null;
  agentDisabled?: boolean;
  preview: string;
  draftPreview?: string;
  query: string;
  reason: string | null;
  hasFailedSend?: boolean;
  sidebarAudio?: ConversationAudioSummary;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const date = formatConversationDate(chat.last_message_at);
  return (
    <SidebarRowContents
      avatar={
        <ConversationAvatar
          chat={chat}
          selfUserId={selfUserId}
          size={36}
          status={agentStatus}
          groupLabel={t("chat.list.filters.group")}
        />
      }
      avatarTestId={`conv-avatar-${chat.id}`}
      title={query ? highlightMatch(chat.title, query) : chat.title}
      titleSuffix={
        <>
          {agentDisabled && (
            <span className="im-agent-lifecycle-badge">{t("chat.identityCard.disabledBadge")}</span>
          )}
          {chat.is_pinned && (
            <Pin
              size={12}
              className="chat-sidebar-pin-icon"
              aria-hidden="true"
              data-testid={`conv-pin-${chat.id}`}
            />
          )}
          {sidebarAudio && (sidebarAudio.playingCount > 0 || sidebarAudio.mutedCount > 0) && (
            <span
              className={`chat-sidebar-audio-badge${sidebarAudio.playingCount > 0 ? " is-playing" : " is-muted"}`}
              data-testid={`conv-audio-${chat.id}`}
              title={
                sidebarAudio.playingCount > 0
                  ? zh
                    ? "该会话侧边栏网页正在播放声音"
                    : "Sidebar page playing audio in this chat"
                  : zh
                    ? "该会话侧边栏网页已静音"
                    : "Sidebar page muted in this chat"
              }
            >
              {sidebarAudio.playingCount > 0 ? <Volume2 size={12} /> : <VolumeX size={12} />}
            </span>
          )}
          <ConversationMutedIcon muted={chat.is_muted} />
        </>
      }
      detail={
        reason ? (
          <span className="chat-sidebar-run-state">{reason}</span>
        ) : (
          date && <span className="chat-sidebar-row-time">{date}</span>
        )
      }
      previewLeading={hasFailedSend ? <FailedSendRowIndicator /> : undefined}
      preview={
        draftPreview && !query ? (
          <>
            <span className="chat-sidebar-draft-tag">{zh ? "[草稿]" : "[Draft]"}</span>{" "}
            {localizeInlineEmojiPreview(draftPreview, zh ? "zh" : "en")}
          </>
        ) : query ? (
          highlightMatch(preview, query)
        ) : (
          preview
        )
      }
      badge={<ConversationUnreadBadge conversation={chat} />}
    />
  );
});
