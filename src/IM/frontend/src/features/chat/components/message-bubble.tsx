import * as Dialog from "@radix-ui/react-dialog";
import React from "react";
import { formatStickerPreview, localizeInlineEmojiPreview } from "@nano/product-contracts/default-emojis";
import type { PermissionCardProps } from "./permission-card";
import { MessageFrame } from "./message-frame";
import { CrewdenStickerArt } from "../emoji/emoji-art";
import {
  canReplyMessage,
  canShareMessage,
  isSystemMessage,
  MessageActionList,
  useMessageActionTriggers,
  type MessageMenuRequestPayload
} from "./message-actions";
import { MessageDeliveryStatus, MessageUpdateWaitNotice } from "./message-status-meta";
import { Check, CheckCheck, Ellipsis, PanelRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { isVideoAttachment } from "@nano/product-contracts/im-media-http";
import { isRasterImageMime } from "../attachments/attachment-chip";
import type { Actor, Conversation, Message, ReplyReference } from "../chat-types";
import { Avatar, AvatarIdentities } from "./avatar";
import { useMentionDirectory } from "./mention-directory";
import { mentionPlainText, plainPreviewText, mentionNameMap } from "./mention-parser";
import type { InteractionReplyInput } from "../interactive/types";
import { notifyMessageScrollerNavigation, flashMessageTarget } from "./message-navigation";
import { MessageContents, SystemNoticeBody } from "./message-contents";
import type { MessagePaneProps } from "./message-pane-props";

function plainQuoteText(content:string,participants:Actor[]|undefined,zh:boolean,directory:ReadonlyMap<string,string>):string {
  return mentionPlainText(content, mentionNameMap(participants), directory)
    .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt: string) => alt.trim() || (zh ? "[图片]" : "[Image]"))
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/(^|\s)__([^_]+)__(?=\s|$|[.,!?;:，。！？；：])/g, "$1$2")
    .replace(/^\s*(?:#{1,6}\s+|>\s?|[-*+]\s+)/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function replyPreview(reply:ReplyReference,participants:Actor[]|undefined,zh:boolean,directory:ReadonlyMap<string,string>):React.ReactNode {
  const lang: "zh" | "en" = zh ? "zh" : "en";
  const excerpt = reply.quoted_text?.trim();
  if (excerpt) {
    return localizeInlineEmojiPreview(excerpt.replace(/\s+/g, " "), lang).slice(0, 180);
  }
  if (reply.sticker) {
    return (
      <span className="chat-quote-sticker-preview">
        <CrewdenStickerArt sticker={reply.sticker} lang={lang} size="mini" decorative />
        <span>{formatStickerPreview(reply.sticker, lang)}</span>
      </span>
    );
  }
  const text=localizeInlineEmojiPreview(plainQuoteText(reply.content,participants,zh,directory), lang);
  return text ? text.slice(0,180)
    : reply.attachments.map(attachment=>attachment.file_name || (
      isRasterImageMime(attachment.content_type)
        ? (zh ? '[图片]' : '[Image]')
        : isVideoAttachment(attachment.file_name ?? '', attachment.content_type)
          ? (zh ? '[视频]' : '[Video]')
          : (zh ? '[文件]' : '[File]')
    )).join(' · ') || (zh?'[消息]':'[Message]');
}

export function MessageReceipt({ receipts: cached, load }: {
  receipts: NonNullable<Message["receipts"]>;
  load?: (signal: AbortSignal) => Promise<Message>;
}) {
  const { t } = useTranslation();
  const trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<React.CSSProperties>();
  const [fetched, setFetched] = useState<Message["receipts"]>();
  const loadRef = useRef(load);
  loadRef.current = load;
  const cachedKey = cached.map(receipt => `${receipt.recipient_id}:${receipt.status}`).join(",");
  useEffect(() => {
    if (!position) {
      setFetched(undefined);
      return;
    }
    setFetched(undefined);
    const request = new AbortController();
    void loadRef.current?.(request.signal).then(message => {
      if (!request.signal.aborted) setFetched(message.receipts);
    }).catch(() => {});
    const timeline = trigger.current?.closest(".chat-pane-messages");
    const close = () => setPosition(undefined);
    timeline?.addEventListener("scroll", close);
    window.addEventListener("resize", close);
    return () => {
      request.abort();
      timeline?.removeEventListener("scroll", close);
      window.removeEventListener("resize", close);
    };
  }, [position, cachedKey]);
  const order = { sent: 0, received: 1, read: 2 };
  const cachedById = new Map(cached.map(receipt => [receipt.recipient_id, receipt]));
  const receipts = fetched
    ? fetched.map(receipt => {
        const current = cachedById.get(receipt.recipient_id);
        return current && order[current.status] > order[receipt.status] ? current : receipt;
      })
    : cached;
  const status = receipts.some(receipt => receipt.status === "sent") ? "sent"
    : receipts.some(receipt => receipt.status === "received") ? "received" : "read";
  const Icon = status === "sent" ? Check : CheckCheck;
  const label = receipts.map(receipt => {
    const state = t(`chat.messagePane.receipt.${receipt.status}`);
    return receipts.length === 1 ? state : `${receipt.display_name} · ${state}`;
  }).join(", ");

  return (
    <Dialog.Root modal={false} open={position !== undefined} onOpenChange={open => {
      const rect = trigger.current?.getBoundingClientRect();
      if (!open || !rect) { setPosition(undefined); return; }
      const width = Math.min(240, window.innerWidth - 16);
      const below = window.innerHeight - rect.bottom;
      const above = below < 270 && rect.top > below;
      setPosition({ width, left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
        maxHeight: Math.min(256, (above ? rect.top : below) - 14),
        ...(above ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }) });
    }}>
      <Dialog.Trigger asChild>
        <button ref={trigger} type="button"
          className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded focus-visible:outline-2 focus-visible:outline-offset-1 ${status === "read" ? "text-[var(--im-action)]" : "text-[var(--im-text-muted)]"}`}
          aria-label={label}>
          <Icon size={14} strokeWidth={1.8} aria-hidden="true" />
        </button>
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Content style={position} tabIndex={0} aria-describedby={undefined}
          className="fixed z-50 overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl border border-[var(--im-border)] bg-[var(--im-surface)] text-left shadow-[var(--im-shadow-strong)]">
          <Dialog.Title className="sr-only">{t(`chat.messagePane.receipt.${status}`)}</Dialog.Title>
        <AvatarIdentities actors={receipts.flatMap(receipt => receipt.recipient ?? [])}>
        <span className="grid grid-cols-1 gap-1 px-3 py-2">
          {receipts.map(receipt => {
            const Mark = receipt.status === "sent" ? Check : CheckCheck;
            const tint = receipt.status === "read"
              ? "bg-[var(--im-tint)] text-[var(--im-action-hover)]"
              : "bg-[var(--im-surface-2)] text-[var(--im-text-muted)]";
            return (
              <span key={receipt.recipient_id} className="flex min-h-8 items-center gap-2">
                <Avatar id={receipt.recipient_id} size={24} />
                <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-[var(--im-text)]">{receipt.display_name}</span>
                <span className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${tint}`}>
                  <Mark size={12} strokeWidth={1.9} />
                  {t(receipt.status === "sent" ? "chat.messagePane.receipt.pending" : `chat.messagePane.receipt.${receipt.status}`)}
                </span>
              </span>
            );
          })}
        </span>
        </AvatarIdentities>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export const MessageBubble = React.memo(function MessageBubble({
  message, approval, revealApproval,
  threadEntry,
  hasTopic = false,
  topicPreview,
  onOpenThreadEntry,
  threadSelected,
  repeatedTime,
  grouped,
  historyProcess,
  selfUserId,
  workHref,
  avatar,
  renderTimelineAvatar,
  avatarIdentityExpanded = false,
  onActorClick,
  onMentionClick,
  onQuickMentionSender,
  onQuickMentionMessage,
  availableMessageIds,
  conversationId,
  participants,
  readOnly = false,
  isDirectChat = false,
  agentOnline = false,
  onFork,
  onReply,
  onOpenThread,
  forkPending = false,
  onCopyRequest,
  onCopyLink,
  onForward,
  onMenuRequest,
  interactiveReadOnly,
  interactiveSubmissionId,
  onInteractionSend,
  onComposeMessage,
  onCredentialConverged,
  onRetryProcessing,
  isGroup = false,
  showSender = true,
}: {
  message: Message;
  approval?: PermissionCardProps["timeline"];
  revealApproval?(messageId: string): void;
  threadEntry?: React.ReactNode;
  hasTopic?: boolean;
  topicPreview?: string;
  onOpenThreadEntry?(rootId: string): void;
  threadSelected?: boolean;
  repeatedTime?: boolean;
  grouped?: boolean;
  historyProcess?: MessagePaneProps["historyProcess"];
  onComposeMessage?(target: string, text: string): Promise<void>;
  onCredentialConverged?(messageId: string, updated: import("@nano/product-contracts/credential-requests").ChatCredentialRequest): void;
  onRetryProcessing?(noticeMessageId: string): Promise<void>;
  interactiveReadOnly?: boolean;
  isGroup?: boolean;
  showSender?: boolean;
  interactiveSubmissionId?: string;
  onInteractionSend(input: InteractionReplyInput, key: string): Promise<unknown>;
  selfUserId?: string | null;
  workHref?: string;
  avatar?: React.ReactNode;
  renderTimelineAvatar?(message: Message, expanded: boolean): React.ReactNode;
  avatarIdentityExpanded?: boolean;
  onActorClick?(actor: Actor, element: HTMLElement): void;
  onMentionClick?(targetId: string, displayName: string, element: HTMLElement): void;
  onQuickMentionSender?(): void;
  onQuickMentionMessage?(message: Message): void;
  availableMessageIds?: ReadonlySet<string>;
  conversationId: string;
  participants?: Actor[];
  readOnly?: boolean;
  isDirectChat?: boolean;
  agentOnline?: boolean;
  onFork?(messageId: string): void;
  onReply?(message:Message):void;
  onOpenThread?(messageId:string):void;
  forkPending?: boolean;
  onCopyRequest(payload: {
    conversationId: string;
    messageId: string;
    bodyElement?: HTMLElement;
    codeElement?: HTMLElement;
    surfaceToken?: number;
  }): void;
  onCopyLink?(message: Message): void;
  onForward?(message: Message): void;
  onMenuRequest(payload: MessageMenuRequestPayload & {
    message?: Message;
    source?: "timeline" | "thread";
  }): void;
}) {
  const { t } = useTranslation();
  const directory = useMentionDirectory();
  const isSystem = isSystemMessage(message);
  const isHuman = message.sender.type === "user";
  const isUser = isHuman && (message.sender.id === selfUserId || message.sender_user_id === selfUserId);
  const isAgent = message.sender.type === "agent";
  const deliveryStatus = message.delivery_status;

  const forkEligible =
    !readOnly &&
    isAgent &&
    deliveryStatus === "completed" &&
    isDirectChat &&
    Boolean(message.kernel_message_id);
  const forkAvailable = forkEligible && agentOnline && !forkPending;
  const hasCopyableBody = Boolean(message.content || message.sticker);
  const isStickerBubble = Boolean(message.sticker) && !message.content && !message.attachments?.length && !message.interactive;
  const shareEligible = canShareMessage(message);
  const replyAvailable = !readOnly && Boolean(onReply) && canReplyMessage(message);
  const hasMessageActions = hasCopyableBody || shareEligible || forkEligible || replyAvailable || Boolean(workHref);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const { cardRef, cardProps } = useMessageActionTriggers({
    messageId: message.id,
    bodyRef,
    hasMessageActions,
    onMenuRequest: (payload) => onMenuRequest({ ...payload, message, source: "timeline" }),
  });

  function handleCopy() {
    const body = bodyRef.current;
    if (!body) return;
    onCopyRequest({ conversationId, messageId: message.id, bodyElement: body });
  }

  const handleCopyCode = useCallback((codeElement: HTMLElement) => {
    onCopyRequest({ conversationId, messageId: message.id, codeElement });
  }, [conversationId, message.id, onCopyRequest]);

  function handleFork() {
    if (forkAvailable && onFork) {
      onFork(message.id);
    }
  }

  if (isSystem) {
    return (
      <div className="chat-bubble-system" id={`chat-message-${message.id}`} data-message-id={message.id}>
        <SystemNoticeBody
          message={message}
          isDirectChat={isDirectChat}
          participants={participants}
          onActorClick={onActorClick}
          onMentionClick={onMentionClick}
          onRetryProcessing={onRetryProcessing}
        />
      </div>
    );
  }

  const resolvedAvatar = avatar ?? renderTimelineAvatar?.(message, avatarIdentityExpanded);
  const resolvedQuickMention =
    onQuickMentionSender ?? (onQuickMentionMessage ? () => onQuickMentionMessage(message) : undefined);
  const resolvedThreadEntry =
    threadEntry ??
    ((message.thread || hasTopic) ? (
      <ThreadEntry
        rootId={message.id}
        thread={message.thread}
        preview={topicPreview}
        participants={participants}
        expanded={Boolean(threadSelected)}
        suppressUnread={Boolean(threadSelected)}
        onOpen={() => onOpenThreadEntry?.(message.id)}
      />
    ) : undefined);

  return (
    <MessageFrame message={message} self={isUser} avatar={resolvedAvatar} selected={threadSelected} repeatedTime={repeatedTime} grouped={grouped} streaming={message.delivery_status === "running"}
      receipt={isUser && !!message.receipts?.length && <MessageReceipt receipts={message.receipts}
        load={historyProcess && (signal => historyProcess.load(message.id, signal))} />}
      status={<MessageDeliveryStatus message={message} isUser={isUser} isAgent={isAgent} />}
      sender={(!isUser || message.pa_agent_id) && (showSender || message.pa_agent_id || message.delegation) && (
          <div className="chat-bubble-meta" aria-label={message.pa_agent_id ? t('pa.senderLabel', {name:message.sender.display_name ?? message.sender.id}) : undefined}>
            {!isUser && resolvedQuickMention ? (
              <button
                type="button"
                className="chat-bubble-sender chat-sender-mention-btn"
                aria-label={t("chat.identityCard.mentionSender", { name: message.sender.display_name ?? message.sender.id })}
                title={t("chat.identityCard.mentionSender", { name: message.sender.display_name ?? message.sender.id })}
                onClick={resolvedQuickMention}
              >
                {message.sender.display_name ?? message.sender.id}
              </button>
            ) : (
              <span className="chat-bubble-sender">
                {message.sender.display_name ?? message.sender.id}
              </span>
            )}
            {message.pa_agent_id ? <span className="pa-delegation pa-delegation--represented">{t('pa.sentOnBehalf')}</span> : message.delegation ? <span className="pa-delegation">{message.delegation.label}</span> : null}
          </div>
        )}>
        <div
          ref={cardRef}
          data-testid={`message-bubble-${message.id}`}
          className={isStickerBubble ? "chat-bubble-card chat-bubble-card--sticker" : "chat-bubble-card"}
          {...cardProps}
        >
          {message.reply_to && <Link className="chat-message-quote" data-quote-reply-preview="true" to={`/chat/${encodeURIComponent(conversationId)}?message_id=${encodeURIComponent(message.reply_to.message_id)}`}
            aria-label={t('chat.messagePane.viewOriginal','查看原消息')} onClick={event=>{
              revealApproval?.(message.reply_to!.message_id);
              const original=document.getElementById(`chat-message-${message.reply_to!.message_id}`);
              if (!original) return;
              event.preventDefault();
              notifyMessageScrollerNavigation(original);
              original.scrollIntoView?.({block:'center',behavior:'smooth'});
              flashMessageTarget(original);
            }}>
            <strong>{message.reply_to.sender.display_name ?? message.reply_to.sender.id}</strong>
            <span>{replyPreview(message.reply_to,participants,t('chat.messagePane.reply','回复')==='回复',directory)}</span>
          </Link>}
          <MessageContents message={message} approval={approval} bodyRef={bodyRef} onCopyCode={handleCopyCode}
            participants={participants} readOnly={readOnly} isGroup={isGroup} interactiveReadOnly={interactiveReadOnly}
            submittedMessageId={interactiveSubmissionId} onSend={onInteractionSend} onComposeMessage={onComposeMessage}
            onCredentialConverged={onCredentialConverged}
            historyProcess={historyProcess} availableMessageIds={availableMessageIds}
            onMentionClick={onMentionClick}
            onNavigateMessage={id => {
              revealApproval?.(id);
              const target = document.getElementById(`chat-message-${id}`);
              if (!target) return;
              notifyMessageScrollerNavigation(target);
              target.scrollIntoView({block:"center",behavior:"smooth"});
            }} />

          {/* Desktop fine-pointer / keyboard toolbar. */}
          {hasMessageActions && approval ? (
            <button type="button" className="approval-actions" aria-haspopup="menu"
              aria-label={t("chat.messagePane.messageActions")}
              onClick={event => {
                const trigger = event.currentTarget;
                const rect = trigger.getBoundingClientRect();
                onMenuRequest({
                  message, messageId: message.id, source: "timeline", trigger,
                  x: rect.left, y: rect.bottom, bodyElement: cardRef.current?.querySelector(".permission-timeline") ?? null,
                });
              }}>
              <Ellipsis size={16} aria-hidden />
            </button>
          ) : hasMessageActions && (
            <div
              className="chat-message-toolbar"
              role="toolbar"
              aria-label={t("chat.messagePane.messageActions")}
            >
              <MessageActionList
                message={message}
                copyAvailable={hasCopyableBody}
                readOnly={readOnly}
                isDirectChat={isDirectChat}
                agentOnline={agentOnline}
                forkPending={forkPending}
                surface="toolbar"
                workHref={workHref}
                onReply={replyAvailable ? ()=>onReply?.(message) : undefined}
                onOpenThread={!readOnly && onOpenThread ? () => onOpenThread(message.id) : undefined}
                onCopy={handleCopy}
                onCopyLink={shareEligible && onCopyLink ? () => onCopyLink(message) : undefined}
                onForward={shareEligible && onForward ? () => onForward(message) : undefined}
                onFork={handleFork}
              />
            </div>
          )}
          {resolvedThreadEntry}
        </div>
        <MessageUpdateWaitNotice message={message} alignRight={isUser} />
    </MessageFrame>
  );
});

export function ThreadEntry({rootId, thread, preview, participants, expanded, suppressUnread = false, onOpen}: {
  rootId: string; thread?: Message["thread"]; preview?: string; participants?: Conversation["participants"]; expanded: boolean; suppressUnread?: boolean; onOpen(): void;
}) {
  const {t, i18n} = useTranslation();
  const pressAt = useRef<{x:number; y:number} | null>(null);
  const directory = useMentionDirectory();
  const names = mentionNameMap(participants);
  const unreadCount = suppressUnread ? 0 : Math.max(0, thread?.unread_count ?? 0);
  const hasUnread = unreadCount > 0;
  // If a thumbnail resizes during a stationary mouse press, WebKit may
  // otherwise deliver the click to the message bubble underneath the button.
  return (
    <button type="button" className={`chat-thread-entry${hasUnread ? " chat-thread-entry--unread" : ""}`}
      aria-expanded={expanded} data-testid={`thread-entry-${rootId}`} data-unread-count={hasUnread ? unreadCount : undefined}
      onPointerDown={event => {
        pressAt.current = null;
        if (event.pointerType !== "mouse" || event.button !== 0 || !event.currentTarget.setPointerCapture) return;
        pressAt.current = {x: event.clientX, y: event.clientY};
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerCancel={() => { pressAt.current = null; }}
      onClick={event => {
        const start = pressAt.current;
        pressAt.current = null;
        if (event.detail > 0 && start && (event.clientX !== start.x || event.clientY !== start.y) &&
          !event.currentTarget.contains(document.elementFromPoint(event.clientX, event.clientY))) return;
        onOpen();
      }}>
      {thread?.title && (thread.title_source === "manual" || thread.title_source === "auto") && (
        <span className="chat-thread-entry-title" data-testid={`thread-entry-title-${rootId}`} title={thread.title}>
          {thread.title}
        </span>
      )}
      {!thread && preview && <span className="chat-thread-preview"><span>{preview}</span></span>}
      {thread?.recent_replies?.map(reply => <span className="chat-thread-preview" key={reply.id}>
        <strong>{reply.display_name}</strong>
        <span>{localizeInlineEmojiPreview(plainPreviewText(reply.preview, names, directory), i18n.language.startsWith("zh") ? "zh" : "en") || t("chat.messagePane.threadMessage")}</span>
      </span>)}
      <span className="chat-thread-entry-label">
        {expanded && <PanelRight size={13} aria-hidden="true" />}
        {hasUnread && <span className="chat-thread-entry-dot" aria-hidden="true" />}
        {!thread ? t("chat.messagePane.threadTitle") : hasUnread
          ? t("chat.messagePane.threadUnreadNew", {n: thread.reply_count, count: thread.reply_count, unread: unreadCount})
          : t(expanded ? "chat.messagePane.threadCount" : "chat.messagePane.threadViewAll", {n: thread.reply_count, count: thread.reply_count})}
      </span>
    </button>
  );
}
