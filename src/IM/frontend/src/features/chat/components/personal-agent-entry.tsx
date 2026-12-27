import { localizeInlineEmojiPreview } from "@nano/product-contracts/default-emojis";
import { useState } from "react";
import { useMentionDirectory } from "./mention-directory";
import { Pin, Volume2, VolumeX } from 'lucide-react';
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { useTranslation } from '../../../i18n';
import type { Conversation } from '../chat-types';
import { AssistantIllustration, Avatar, agentAvatarId, type AvatarStatus } from './avatar';
import { ConversationMutedIcon, ConversationUnreadBadge } from './conversation-unread-badge';
import { conversationPreview, formatConversationDate } from './conversation-preview';
import { FailedSendRowIndicator } from './optimistic-send-bubble';
import { SidebarRowContextMenu, hasSidebarContextActions } from "./sidebar-context-menu";

/** Keep the owner's assistant pinned while showing the same live summary as other chats. */
export function PersonalAgentEntry({
  name,
  agentId,
  status,
  disabled = false,
  pending = false,
  conversation,
  active,
  hasFailedSend = false,
  draftPreview,
  onToggleMute,
  onMarkRead,
  onSelect,
}: {
  name?: string;
  agentId?: string;
  status?: AvatarStatus | null;
  disabled?: boolean;
  pending?: boolean;
  conversation?: Conversation;
  active: boolean;
  hasFailedSend?: boolean;
  draftPreview?: string;
  onToggleMute?(conversation: Conversation): void;
  onMarkRead?(conversation: Conversation): void;
  onSelect(): void;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const directory = useMentionDirectory();
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const sidebarAudio = !active && !pending && conversation ? artifactWorkspace?.conversationAudioMap.get(conversation.id) : undefined;
  const [menuAnchor, setMenuAnchor] = useState<{ x: number; y: number } | null>(null);
  const title = (!pending ? conversation?.title : undefined) || name || t('pa.create');
  const preview = !pending && conversation ? conversationPreview(conversation, t, directory) : '';
  const time = !pending ? formatConversationDate(conversation?.last_message_at ?? null) : null;
  const showDraft = !pending && !active && Boolean(draftPreview);

  return <div className="pa-entry">
    <button
      type="button"
      className={`chat-sidebar-row${active ? ' chat-sidebar-row--active' : ''}`}
      aria-current={active ? 'true' : undefined}
      onClick={onSelect}
      onContextMenu={(event) => {
        if (pending || !conversation) return;
        if (
          !hasSidebarContextActions(conversation, {
            allowPin: false,
            hasMute: Boolean(onToggleMute),
            hasMarkRead: Boolean(onMarkRead),
          })
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        setMenuAnchor({ x: event.clientX, y: event.clientY });
      }}
    >
      {agentId && !pending ? <Avatar id={agentAvatarId(agentId)} size={36} status={status} /> : <AssistantIllustration size={36} />}
      <span className="chat-sidebar-row-body">
        <span className="chat-sidebar-row-title-line">
          <span className="chat-sidebar-row-title">{title}</span>
          {disabled && !pending && <span className="im-agent-lifecycle-badge">{zh ? "已停用" : "Disabled"}</span>}
          <Pin className="pa-entry-pin" aria-hidden="true" />
          {sidebarAudio && (sidebarAudio.playingCount > 0 || sidebarAudio.mutedCount > 0) && (
            <span
              className={`chat-sidebar-audio-badge${sidebarAudio.playingCount > 0 ? " is-playing" : " is-muted"}`}
              data-testid={conversation ? `conv-audio-${conversation.id}` : "pa-conv-audio"}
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
          {!pending && <ConversationMutedIcon muted={conversation?.is_muted} />}
          {time && <span className="chat-sidebar-row-time">{time}</span>}
        </span>
        <span className="chat-sidebar-row-preview-line">
          {!pending && hasFailedSend && <FailedSendRowIndicator />}
          <span className="chat-sidebar-row-preview">
            {showDraft ? (
              <>
                <span className="chat-sidebar-draft-tag">{zh ? "[草稿]" : "[Draft]"}</span>{" "}
                {localizeInlineEmojiPreview(draftPreview ?? "", zh ? "zh" : "en")}
              </>
            ) : (
              preview || t(name && !pending ? 'pa.role' : 'firstUse.continue')
            )}
          </span>
          {!pending && conversation && <ConversationUnreadBadge conversation={conversation} />}
        </span>
      </span>
    </button>
    {menuAnchor && conversation && (
      <SidebarRowContextMenu
        conversation={conversation}
        anchor={menuAnchor}
        allowPin={false}
        onToggleMute={onToggleMute}
        onMarkRead={onMarkRead}
        onClose={() => setMenuAnchor(null)}
      />
    )}
  </div>;
}
