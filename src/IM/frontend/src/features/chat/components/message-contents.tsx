import React from "react";
import { shouldEnlargeInlineEmojis, StickerMessageBody } from "../emoji/inline-emoji-text";
import { canReplyMessage } from "./message-actions";
import { MessageReferenceCards } from "./message-reference-cards";
import { extractMessageReferences, splitFoldedMessageContent } from "../message-references";
import { useCallback, useMemo, useState } from "react";
import { WorkspaceAgentContext } from "../../../desktop/use-desktop-local-agents";
import { useTranslation } from "../../../i18n";
import { EventSourceProposalCard } from "./event-source-proposal-card";
import { EventSourceServiceCard } from "./event-source-service-card";
import { CredentialRequestCard } from "./credential-request-card";
import { MessageTaskCards } from "./message-task-cards";
import { isLegacyPermissionFallbackContent } from "@nano/product-contracts/permission-presentation";
import { isVideoAttachment } from "@nano/product-contracts/im-media-http";
import { AttachmentChip, isRasterImageMime } from "../attachments/attachment-chip";
import type { Actor, Message } from "../chat-types";
import { AgentProcessingFailedNotice } from "./agent-health-ui";
import { PermissionCard } from "./permission-card";
import { TokenChip } from "./token-chip";
import { ToolCallsPanel } from "./tool-calls-panel";
import { formatSystemNotice } from "../system-notice";
import { lazyWithChunkRecovery } from "../../../app/lazy-chunk-recovery";
import type { InteractionReplyInput } from "../interactive/types";
import { renderInlineContent } from "./message-inline-content";
import { MarkdownContent } from "./message-markdown";
import type { MessagePaneProps } from "./message-pane-props";

const InteractiveCard = lazyWithChunkRecovery(() => import("../interactive/interactive-card").then(module => ({default: module.InteractiveCard})));
export function SystemNoticeBody({
  message,
  isDirectChat,
  participants,
  onActorClick,
  onMentionClick,
  onRetryProcessing,
}: {
  message: Message;
  isDirectChat?: boolean;
  participants?: Actor[];
  onActorClick?: (actor: Actor, anchor: HTMLElement) => void;
  onMentionClick?: (targetId: string, displayName: string, element: HTMLElement) => void;
  onRetryProcessing?: (noticeMessageId: string) => Promise<void>;
}) {
  const { t } = useTranslation();
  if (message.event_source_service_card) {
    return <EventSourceServiceCard card={message.event_source_service_card} />;
  }
  if (message.system_notice?.kind === "agent_processing_failed") {
    return (
      <AgentProcessingFailedNotice
        message={message}
        isDirectChat={isDirectChat}
        onRetryProcessing={onRetryProcessing}
      />
    );
  }
  const noticeText = formatSystemNotice(t, message.system_notice, Boolean(isDirectChat));
  const parsedOperator =
    !noticeText && message.system_notice?.kind === "task_graph"
      ? parseTaskNoticeOperator(message.content, message.system_notice, participants)
      : null;
  return (
    <>
      {message.system_notice?.kind === "task_graph" && (
        <time dateTime={message.created_at}>
          {new Date(message.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} ·{" "}
        </time>
      )}
      {noticeText ? (
        noticeText
      ) : parsedOperator ? (
        <>
          {onActorClick ? (
            <button
              type="button"
              className="chat-system-actor-chip"
              aria-haspopup="dialog"
              aria-label={t("chat.actorCard.trigger", { name: parsedOperator.displayName })}
              onClick={event => onActorClick(parsedOperator.actor, event.currentTarget)}
            >
              {parsedOperator.displayName}
            </button>
          ) : (
            <span>{parsedOperator.displayName}</span>
          )}
          {parsedOperator.separator}
          <MarkdownContent
            content={parsedOperator.restMarkdown}
            participants={participants}
            onMentionClick={onMentionClick}
            inlineTaskTag={false}
          />
        </>
      ) : (
        <MarkdownContent
          content={message.content}
          participants={participants}
          onMentionClick={onMentionClick}
          inlineTaskTag={false}
        />
      )}
    </>
  );
}

function parseTaskNoticeOperator(
  content: string,
  notice: NonNullable<Message["system_notice"]>,
  participants: Actor[] | undefined,
) {
  const ref = notice.actor;
  if (!ref) return null;
  const actor = participants?.find(p => p.type === ref.type && (p.id === ref.id || p.user_id === ref.id));
  if (!actor || actor.is_deleted) return null;

  const displayName = notice.actor_display_name;
  if (displayName) {
    // The server escapes Markdown in the snapshot. Never derive identity from the text.
    const prefix = displayName.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
      .replace(/[\[\]()*_`]/g, "\\$&") + " ";
    if (!content.startsWith(prefix)) return null;
    return { actor, displayName, separator: " ", restMarkdown: content.slice(prefix.length) };
  }

  const match = /^((?:\\.|[^：\n\[])+?)\s*(?:：|:\s+)\s*([\s\S]+)$/.exec(content);
  if (!match) return null;
  const name = match[1]!.replace(/\\([\[\]()*_`])/g, "$1").trim();
  const suffix = ` (${ref.id})`;
  return { actor, displayName: name.endsWith(suffix) ? name.slice(0, -suffix.length) : name, separator: "：", restMarkdown: match[2]! };
}

/** Both reading surfaces preserve card actions, attachments, process history and approvals. */
export function MessageContents({message, participants, bodyRef, onCopyCode, readOnly, isGroup, interactiveReadOnly,
  submittedMessageId, onSend, onComposeMessage, onCredentialConverged, historyProcess, availableMessageIds, onNavigateMessage,
  onMentionClick}: {
  message: Message;
  participants?: Actor[];
  bodyRef?: React.Ref<HTMLDivElement>;
  onCopyCode?(element:HTMLElement):void;
  readOnly?:boolean;
  isGroup:boolean;
  interactiveReadOnly?:boolean;
  submittedMessageId?:string;
  onSend(input:InteractionReplyInput,key:string):Promise<unknown>;
  onComposeMessage?:MessagePaneProps["onComposeMessage"];
  onCredentialConverged?:MessagePaneProps["onCredentialConverged"];
  historyProcess?: MessagePaneProps["historyProcess"];
  availableMessageIds?:ReadonlySet<string>;
  onNavigateMessage(id:string):void;
  onMentionClick?(targetId:string,displayName:string,element:HTMLElement):void;
}) {
  const {t, i18n} = useTranslation();
  const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en";
  const isHuman = message.sender.type === "user";
  const isAgent = message.sender.type === "agent";
  const [shownAttachments, setShownAttachments] = useState<ReadonlyMap<string, number>>(() => new Map());
  const onAttachmentVisibility = useCallback((url: string, visible: boolean) => {
    setShownAttachments(current => {
      const next = new Map(current);
      const count = (next.get(url) ?? 0) + (visible ? 1 : -1);
      if (count > 0) next.set(url, count);
      else next.delete(url);
      return next;
    });
  }, []);
  const fallbackAttachments = message.attachments?.map((attachment, index) => ({attachment, index}))
    .filter(({attachment}) => !shownAttachments.has(attachment.url));

  const workspaceOwnerAgentId = message.pa_agent_id ?? (isAgent ? message.sender.id : null);
  const extractedRefs = useMemo(
    () => (message.content ? extractMessageReferences(message.content) : { references: [], foldedLines: [] }),
    [message.content],
  );
  const { visibleText, foldedUrls } = useMemo(
    () => splitFoldedMessageContent(message.content ?? "", extractedRefs.foldedLines),
    [message.content, extractedRefs.foldedLines],
  );
  const foldedOnly = Boolean(message.content) && !visibleText && foldedUrls.length > 0;

  const historyMessageId = !message.system_notice && (message.delivery_status === "completed" || message.delivery_status === "sent" ||
    (isHuman && message.delivery_status === "pending")) ? message.id : undefined;
  const enlargeHumanInlineEmoji = Boolean(visibleText) && isHuman && !message.pa_agent_id && !message.attachments?.length && shouldEnlargeInlineEmojis(visibleText);
  const permissionList = message.permission_requests ?? [];
  const hasNonEmptyProcessSummary = Boolean(
    message.process_summary && (
      (message.process_summary.tool_count ?? 0) > 0 ||
      (message.process_summary.thinking_count ?? 0) > 0 ||
      (message.process_summary.background_return_count ?? 0) > 0 ||
      Object.values(message.process_summary.reply_process_counts ?? {}).some((count) => count > 0)
    ),
  );
  const hasProcessPanel =
    hasNonEmptyProcessSummary ||
    Boolean(message.tool_calls && message.tool_calls.length > 0) ||
    Boolean(message.thinking && message.thinking.length > 0) ||
    Boolean(message.background_returns && message.background_returns.length > 0) ||
    Boolean(message.reply_process && message.reply_process.length > 0);
  const isStandalonePermissionMessage =
    isAgent &&
    permissionList.length > 0 &&
    !hasProcessPanel &&
    !(message.attachments && message.attachments.length > 0) &&
    !message.interactive &&
    !(message.task_cards && message.task_cards.length > 0) &&
    (permissionList.some((req) => Boolean(req.worker)) ||
      isLegacyPermissionFallbackContent(message.content, permissionList));

  return <WorkspaceAgentContext.Provider value={workspaceOwnerAgentId}>
    {message.sticker && !message.content && (
      <StickerMessageBody
        sticker={message.sticker}
        lang={lang}
        bodyRef={bodyRef}
        conversationId={message.conversation_id}
        historyMessageId={historyMessageId}
      />
    )}
    {message.content && !isStandalonePermissionMessage && (
      <div
        ref={bodyRef}
        data-history-chat={message.conversation_id}
        data-history-message={historyMessageId}
        data-message-selectable={canReplyMessage(message) ? "true" : undefined}
        data-selectable-message-id={message.id}
        className={`chat-message-body${isHuman && !message.pa_agent_id ? " chat-bubble-content" : ""}${enlargeHumanInlineEmoji ? " chat-message-body--emoji-large" : ""}${foldedOnly ? " chat-message-body--folded-only" : ""}`}
      >
        {visibleText && (
          isHuman && !message.pa_agent_id
            ? renderInlineContent(
                visibleText,
                participants,
                onMentionClick,
                (url) => t("chat.messagePane.linkOpensInNewTab", { label: url }),
                lang,
                enlargeHumanInlineEmoji,
              )
            : <MarkdownContent content={visibleText} messageId={message.id} participants={participants} onCopyCode={onCopyCode} onMentionClick={onMentionClick} streaming={message.delivery_status === "running"} />
        )}
        {foldedUrls.length > 0 && (
          <span className="sr-only">
            {foldedUrls.map((url, idx) => (
              <React.Fragment key={`${url}-${idx}`}>
                {(visibleText || idx > 0) ? <br /> : null}
                <a data-im-bare-url={url} href={url}>{url}</a>
              </React.Fragment>
            ))}
          </span>
        )}
      </div>
    )}
    {extractedRefs.references.length > 0 && (
      <MessageReferenceCards references={extractedRefs.references} />
    )}
    {!!message.task_cards?.length && (
      <MessageTaskCards
        refs={message.task_cards}
        conversationId={message.conversation_id}
        messageId={message.id}
        canWrite={!readOnly}
      />
    )}
    {message.interactive && <React.Suspense fallback={null}><InteractiveCard message={message} readOnly={interactiveReadOnly} isGroup={isGroup} submittedMessageId={submittedMessageId}
      onSend={onSend} onComposeMessage={onComposeMessage} onAttachmentVisibility={onAttachmentVisibility} /></React.Suspense>}
    {message.interaction_reply && <details className="interactive-snapshot" open>
      <summary>{t("chat.interactive.choices")}</summary>
      <dl>{message.interaction_reply.fields.map(field => <React.Fragment key={field.name}>
        <dt>{field.label}</dt><dd>{field.display_value ?? (typeof field.value === 'string' ? field.value : JSON.stringify(field.value))}</dd>
      </React.Fragment>)}</dl>
    </details>}
    {!!fallbackAttachments?.length && (() => {
      const imageItems = fallbackAttachments.filter(({ attachment }) => isRasterImageMime(attachment.content_type));
      const videoItems = fallbackAttachments.filter(({ attachment }) =>
        !isRasterImageMime(attachment.content_type) && isVideoAttachment(attachment.file_name ?? attachment.url, attachment.content_type));
      const fileItems = fallbackAttachments.filter(({ attachment }) =>
        !isRasterImageMime(attachment.content_type) && !isVideoAttachment(attachment.file_name ?? attachment.url, attachment.content_type));
      return (
        <div className="chat-bubble-attachments">
          {imageItems.length > 0 && (
            <div className="chat-bubble-attachment-images">
              {imageItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} messageId={message.id} threadRootMessageId={message.thread_root_message_id ?? undefined} />
              ))}
            </div>
          )}
          {videoItems.length > 0 && (
            <div className="chat-bubble-attachment-videos">
              {videoItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} messageId={message.id} threadRootMessageId={message.thread_root_message_id ?? undefined} />
              ))}
            </div>
          )}
          {fileItems.length > 0 && (
            <div className={`chat-bubble-attachment-files${fileItems.length === 1 ? " chat-bubble-attachment-files--single" : ""}`}>
              {fileItems.map(({ attachment, index }) => (
                <AttachmentChip key={`${attachment.url}:${index}`} attachment={attachment} messageId={message.id} threadRootMessageId={message.thread_root_message_id ?? undefined} />
              ))}
            </div>
          )}
        </div>
      );
    })()}
    {isAgent &&
      (message.process_summary ||
        (message.tool_calls && message.tool_calls.length > 0) ||
        (message.thinking && message.thinking.length > 0) ||
        (message.background_returns && message.background_returns.length > 0) ||
        (message.reply_process && message.reply_process.length > 0)) && (
        <ToolCallsPanel
          toolCalls={message.tool_calls ?? []}
          thinking={message.thinking}
          backgroundReturns={message.background_returns}
          replyProcess={message.reply_process}
          summary={message.process_summary}
          historyDetail={historyProcess && {
            key: ["chat", "message-process", message.conversation_id, historyProcess.revision, historyProcess.accountId, message.id],
            load: signal => historyProcess.load(message.id, signal)
          }}
          availableMessageIds={availableMessageIds}
          onNavigateMessage={onNavigateMessage}
        />
      )}
    {isAgent && message.delivery_status === "completed" && message.token_usage && (
      <TokenChip usage={message.token_usage} dataTestId={`message-token-chip-${message.id}`} />
    )}
    {isAgent && permissionList
      .filter((req) => isStandalonePermissionMessage || Boolean(req.worker) || req.status !== "resolved")
      .map((req) => (
        <PermissionCard
          key={req.request_id}
          request={req}
          standalone={isStandalonePermissionMessage || Boolean(req.worker)}
          readOnly={readOnly}
          disabled={!!req.agent_id && !(participants ?? []).some(p => p.type === "agent" && p.id === req.agent_id)}
          conversationId={message.conversation_id}
          messageId={message.id}
          onResolved={() => {/* WS event will update the message status */}}
        />
      ))}
    {isAgent && (message.event_source_proposals ?? []).map((proposal) => (
      <EventSourceProposalCard
        key={proposal.proposal_id}
        proposal={proposal}
        readOnly={readOnly}
      />
    ))}
    {isAgent && (message.credential_requests ?? []).map((credReq) => (
      <CredentialRequestCard
        key={credReq.request_id}
        request={credReq}
        readOnly={readOnly}
        onConverged={onCredentialConverged ? (updated) => onCredentialConverged(message.id, updated) : undefined}
      />
    ))}
  </WorkspaceAgentContext.Provider>;
}
