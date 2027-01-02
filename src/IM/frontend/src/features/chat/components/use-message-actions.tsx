import React from "react";
import { ContextMenu } from "./context-menu";
import {
  canReplyMessage,
  canShareMessage,
  MessageActionList,
  type MessageMenuRequestPayload
} from "./message-actions";
import {
  ForwardMessageModal,
  formatBatchAnnotationsCopyText,
  summarizeBatchAnnotations
} from "./forward-message-modal";
import { buildCanonicalMessageUrl } from "../message-references";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "../../../i18n";
import { copyText } from "../../../clipboard";
import { extractCodeText, serializeMessageBody } from "./message-content-policy";
import type { Conversation, Message } from "../chat-types";
import { normalizeSelectedQuoteText } from "./message-selection-utils";
import type { ComposerSnapshot } from "./composer-draft-store";
import type { ChatComposerHandle } from "./composer-focus-registry";
import type { MessagePaneProps } from "./message-pane-props";

interface MessageActionsOptions {
  conversation: MessagePaneProps["conversation"];
  forwardTargets: MessagePaneProps["forwardTargets"];
  selfUserId: string | null;
  isDirectChat: boolean;
  agentOnline: boolean;
  onFork: MessagePaneProps["onFork"];
  forkPending: boolean;
  messages: Message[];
  canStartThread: (message: Message) => boolean;
  composerSnapshots: Map<string, ComposerSnapshot>;
  editDraft: (patch: Partial<ComposerSnapshot>) => void;
  openThreadId: string | null;
  openThread: (id: string) => void;
  composerRef: React.RefObject<ChatComposerHandle | null>;
  composerBusy: boolean;
  mainMessagesById: ReadonlyMap<string, Message>;
  workHrefFor: (message: Message) => string | undefined;
}

export function useMessageActions({
  conversation, forwardTargets, selfUserId, isDirectChat, agentOnline, onFork, forkPending,
  messages, canStartThread, composerSnapshots, editDraft, openThreadId, openThread,
  composerRef, composerBusy, mainMessagesById, workHrefFor
}: MessageActionsOptions) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  // feat-484-M1: pane-level copy coordination.
  const conversationGenerationRef = useRef(0);
  const surfaceTokenRef = useRef(0);
  const attemptTokenRef = useRef(0);
  const noticeTokenRef = useRef(0);
  const noticeTimerRef = useRef<number | null>(null);
  const latestCopyAttemptRef = useRef<{
    attemptToken: number;
    conversationGeneration: number;
    surfaceToken: number | null;
  } | null>(null);

  type ActiveMessageAction = {
    surfaceToken: number;
    conversationId: string;
    messageId: string;
    message: Message;
    source: "timeline" | "thread";
    bodyElement: HTMLElement | null;
    anchor: { x: number; y: number };
    trigger: HTMLElement | null;
    onReply?: (message: Message, quotedText?: string) => void;
  };

  const [activeMessageAction, setActiveMessageAction] = useState<ActiveMessageAction | null>(null);
  // Mirror the latest active surface so async callbacks read current state, not a closure snapshot.
  const activeMessageActionRef = useRef<ActiveMessageAction | null>(null);
  const mountedRef = useRef(true);

  type CopyNotice = {
    noticeToken: number;
    attemptToken: number;
    conversationGeneration: number;
    kind: "success" | "error";
    message: string;
  } | null;

  const [copyNotice, setCopyNotice] = useState<CopyNotice>(null);

  useLayoutEffect(() => {
    // Bump generation before new conversation paint so any in-flight copy from the
    // previous conversation becomes a no-op.
    conversationGenerationRef.current += 1;
    setActiveMessageAction(null);
    activeMessageActionRef.current = null;
    setCopyNotice(null);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
      noticeTimerRef.current = null;
    }
  }, [conversation.id, composerSnapshots]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  // useCallback 稳定引用:ContextMenu 的 effect 依赖 onClose,不稳定会让
  // 每次 render 重挂监听并把键盘导航中的焦点抢回首项。
  const closeActionSurface = useCallback((reason: "copy-success" | "branch" | "dismiss") => {
    setActiveMessageAction((current) => {
      if (!current) return null;
      const trigger = current.trigger;
      const shouldRestoreFocus =
        reason !== "branch" && (reason !== "copy-success" || trigger?.isConnected === true);
      if (shouldRestoreFocus && trigger?.isConnected) {
        requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
      }
      return null;
    });
    activeMessageActionRef.current = null;
  }, []);

  const dismissActionSurface = useCallback(
    () => closeActionSurface("dismiss"),
    [closeActionSurface]
  );

  useEffect(() => {
    if (!activeMessageAction || activeMessageAction.source !== "timeline") return;
    if (!messages.find((m) => m.id === activeMessageAction.messageId)) {
      closeActionSurface("dismiss");
    }
  }, [activeMessageAction, messages, closeActionSurface]);

  useEffect(() => {
    if (!activeMessageAction || activeMessageAction.source !== "thread") return;
    closeActionSurface("dismiss");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openThreadId]);

  const showCopyNotice = useCallback((kind: "success" | "error", customMessage?: string) => {
    noticeTokenRef.current += 1;
    const token = noticeTokenRef.current;
    const generation = conversationGenerationRef.current;
    const message = customMessage ?? (kind === "success"
      ? t("chat.messagePane.copySuccess")
      : t("chat.messagePane.copyError"));
    setCopyNotice({ noticeToken: token, attemptToken: latestCopyAttemptRef.current?.attemptToken ?? token, conversationGeneration: generation, kind, message });
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      if (!mountedRef.current) return;
      setCopyNotice((current) => {
        if (!current) return null;
        if (current.noticeToken !== token || current.conversationGeneration !== generation) return current;
        return null;
      });
    }, kind === "success" ? 1600 : 4000);
  }, [t]);

  const [forwardingMessage, setForwardingMessage] = useState<Message | null>(null);
  const [forwardBanner, setForwardBanner] = useState<{ targetId: string; targetTitle: string } | null>(null);
  const forwardBannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (forwardBannerTimerRef.current !== null) window.clearTimeout(forwardBannerTimerRef.current);
    };
  }, []);

  const requestCopyLink = useCallback((message: Message, surfaceToken?: number) => {
    if (!canShareMessage(message)) return;
    const url = buildCanonicalMessageUrl(
      conversation.id,
      message.id,
      message.thread_root_message_id ?? null,
    );
    void copyText(url).then((ok) => {
      if (!mountedRef.current) return;
      if (ok) {
        if (surfaceToken !== undefined && activeMessageActionRef.current?.surfaceToken === surfaceToken) {
          closeActionSurface("copy-success");
        }
        showCopyNotice("success", t("chat.messagePane.copyLinkSuccess"));
      } else {
        showCopyNotice("error");
      }
    });
  }, [closeActionSurface, conversation.id, showCopyNotice, t]);

  const openForwardModal = useCallback((message: Message) => {
    if (!canShareMessage(message)) return;
    closeActionSurface("branch");
    setForwardingMessage(message);
  }, [closeActionSurface]);

  const handleForwarded = useCallback((result: { targetConversation: Conversation; messageId: string }) => {
    setForwardBanner({
      targetId: result.targetConversation.id,
      targetTitle: result.targetConversation.title,
    });
    if (forwardBannerTimerRef.current !== null) window.clearTimeout(forwardBannerTimerRef.current);
    forwardBannerTimerRef.current = window.setTimeout(() => {
      if (mountedRef.current) setForwardBanner(null);
    }, 4500);
  }, []);

  const publishCopyResult = useCallback((
    attemptToken: number,
    kind: "success" | "error",
    surfaceToken: number | null
  ) => {
    if (!mountedRef.current) return;
    const latest = latestCopyAttemptRef.current;
    if (!latest) return;
    if (latest.attemptToken !== attemptToken) return;
    if (latest.conversationGeneration !== conversationGenerationRef.current) return;

    if (surfaceToken !== null) {
      const surface = activeMessageActionRef.current;
      if (!surface || surface.surfaceToken !== surfaceToken) return;
    }

    if (kind === "success") {
      closeActionSurface("copy-success");
    }
    showCopyNotice(kind);
  }, [closeActionSurface, showCopyNotice]);

  const requestCopy = useCallback((payload: {
    conversationId: string;
    messageId: string;
    bodyElement?: HTMLElement;
    codeElement?: HTMLElement;
    plainText?: string;
    surfaceToken?: number;
  }) => {
    if (payload.conversationId !== conversation.id) return;
    const currentGeneration = conversationGenerationRef.current;

    let text: string;
    if (payload.codeElement) {
      if (!payload.codeElement.isConnected) return;
      text = extractCodeText(payload.codeElement);
    } else if (payload.bodyElement) {
      if (!payload.bodyElement.isConnected) return;
      text = serializeMessageBody(payload.bodyElement);
    } else if (typeof payload.plainText === "string" && payload.plainText.trim().length > 0) {
      text = payload.plainText;
    } else {
      return;
    }

    attemptTokenRef.current += 1;
    const attemptToken = attemptTokenRef.current;
    latestCopyAttemptRef.current = { attemptToken, conversationGeneration: currentGeneration, surfaceToken: payload.surfaceToken ?? null };

    void copyText(text).then((ok) =>
      publishCopyResult(attemptToken, ok ? "success" : "error", payload.surfaceToken ?? null),
    );
  }, [conversation.id, publishCopyResult]);

  const requestCopyPlainText = useCallback((text: string) => {
    if (!text.trim()) return;
    const currentGeneration = conversationGenerationRef.current;
    attemptTokenRef.current += 1;
    const attemptToken = attemptTokenRef.current;
    latestCopyAttemptRef.current = { attemptToken, conversationGeneration: currentGeneration, surfaceToken: null };
    void copyText(text).then((ok) => publishCopyResult(attemptToken, ok ? "success" : "error", null));
  }, [publishCopyResult]);

  const mainMessagesByIdRef = useRef(mainMessagesById);
  mainMessagesByIdRef.current = mainMessagesById;

  const requestMessageMenu = useCallback((payload: MessageMenuRequestPayload & {
    message?: Message;
    source?: "timeline" | "thread";
    onReply?: (message: Message, quotedText?: string) => void;
  }) => {
    if (payload.trigger?.isConnected !== true) return;
    if (payload.bodyElement !== null && !payload.bodyElement.isConnected) return;
    const resolvedMessage = payload.message ?? mainMessagesByIdRef.current.get(payload.messageId);
    if (!resolvedMessage) return;
    surfaceTokenRef.current += 1;
    const next: ActiveMessageAction = {
      surfaceToken: surfaceTokenRef.current,
      conversationId: conversation.id,
      messageId: payload.messageId,
      message: resolvedMessage,
      source: payload.source ?? "timeline",
      bodyElement: payload.bodyElement,
      anchor: { x: payload.x, y: payload.y },
      trigger: payload.trigger,
      onReply: payload.onReply,
    };
    activeMessageActionRef.current = next;
    setActiveMessageAction(next);
  }, [conversation.id]);

  const replyToMessage = useCallback((message: Message, quotedText?: string) => {
    if (composerBusy || conversation.can_write === false) return;
    closeActionSurface("branch");
    const trimmedQuote = quotedText ? normalizeSelectedQuoteText(quotedText) : undefined;
    const fallbackContent = message.content || summarizeBatchAnnotations(message.attachment_annotations, 240);
    editDraft({
      artifactQuote: undefined,
      replyTo: {
        message_id: message.id,
        sender: message.sender,
        content: fallbackContent,
        ...(trimmedQuote ? { quoted_text: trimmedQuote } : {}),
        attachments: message.attachments,
        ...(message.sticker ? { sticker: message.sticker } : {}),
      },
    });
    requestAnimationFrame(() => composerRef.current?.focus());
  }, [closeActionSurface, composerBusy, conversation.can_write, editDraft]);

  const activeSurface = activeMessageAction;
  const activeMessage = activeSurface
    ? (activeSurface.source === "timeline"
      ? messages.find((m) => m.id === activeSurface.messageId) ?? activeSurface.message
      : activeSurface.message)
    : null;

  const overlays = (
    <>
      {/* Pane-level notices, forward modal and context menu live outside `.chat-pane-main` so mobile thread view keeps them visible. */}
      {copyNotice && (
        <div
          className={`chat-copy-notice chat-copy-notice--${copyNotice.kind}`}
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {copyNotice.message}
        </div>
      )}
      {forwardBanner && (
        <div
          className="chat-forward-toast"
          role="status"
          aria-live="polite"
          data-testid="forward-success-toast"
        >
          <span>{t("chat.forward.sentToast", { title: forwardBanner.targetTitle })}</span>
          <Link
            to={`/chat/${encodeURIComponent(forwardBanner.targetId)}`}
            className="chat-forward-toast-link"
            onClick={() => setForwardBanner(null)}
          >
            {t("chat.forward.openTarget")}
          </Link>
        </div>
      )}
      <ForwardMessageModal
        open={Boolean(forwardingMessage)}
        sourceConversation={conversation}
        sourceMessage={forwardingMessage}
        conversations={forwardTargets ?? [conversation]}
        selfUserId={selfUserId ?? ""}
        onClose={() => setForwardingMessage(null)}
        onForwarded={handleForwarded}
      />
      {activeSurface && activeMessage && (() => {
        const activeBatchCopyText =
          activeSurface.bodyElement === null &&
          !activeMessage.content &&
          !activeMessage.sticker &&
          activeMessage.attachment_annotations?.length
            ? formatBatchAnnotationsCopyText(activeMessage.attachment_annotations, zh)
            : "";
        return (
          <ContextMenu
            anchor={activeSurface.anchor}
            onClose={dismissActionSurface}
          >
            <MessageActionList
              message={activeMessage}
              workHref={workHrefFor(activeMessage)}
              onOpenWork={dismissActionSurface}
              onReply={
                activeSurface.source === "thread"
                  ? activeSurface.onReply && canReplyMessage(activeMessage)
                    ? () => {
                        const handler = activeSurface.onReply!;
                        closeActionSurface("branch");
                        handler(activeMessage);
                      }
                    : undefined
                  : conversation.can_write !== false && !composerBusy && canReplyMessage(activeMessage)
                    ? () => replyToMessage(activeMessage)
                    : undefined
              }
              onOpenThread={
                activeSurface.source === "timeline" && canStartThread(activeMessage)
                  ? () => { openThread(activeMessage.id); closeActionSurface("branch"); }
                  : undefined
              }
              copyAvailable={activeSurface.bodyElement !== null || Boolean(activeBatchCopyText)}
              readOnly={conversation.can_write === false}
              isDirectChat={isDirectChat}
              allowFork={activeSurface.source !== "thread"}
              agentOnline={agentOnline}
              forkPending={forkPending}
              surface="context-menu"
              testIdPrefix={activeSurface.source === "thread" ? "thread-" : ""}
              onCopy={() =>
                requestCopy({
                  conversationId: activeSurface.conversationId,
                  messageId: activeSurface.messageId,
                  bodyElement: activeSurface.bodyElement ?? undefined,
                  ...(activeBatchCopyText ? { plainText: activeBatchCopyText } : {}),
                  surfaceToken: activeSurface.surfaceToken,
                })
              }
              onCopyLink={
                canShareMessage(activeMessage)
                  ? () => requestCopyLink(activeMessage, activeSurface.surfaceToken)
                  : undefined
              }
              onForward={
                canShareMessage(activeMessage)
                  ? () => openForwardModal(activeMessage)
                  : undefined
              }
              onFork={() => {
                closeActionSurface("branch");
                onFork?.(activeSurface.messageId);
              }}
            />
          </ContextMenu>
        );
      })()}
    </>
  );

  return {
    activeMessageAction, dismissActionSurface, requestCopyLink, openForwardModal,
    requestCopy, requestCopyPlainText, requestMessageMenu, replyToMessage, overlays
  };
}
