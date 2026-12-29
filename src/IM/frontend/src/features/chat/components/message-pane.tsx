import React from "react";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { ReadTextMessage } from "./message-frame";
import { shouldGroupWithPreviousMessage, type GroupableMessage } from "./message-grouping";
import { ThreadColumn } from "./thread-column";
import { WorkspaceSplitter } from "./workspace-splitter";
import { isImeComposing } from "../ime-guard";
import { hasBlockingOverlayOpen, useOptionalWorkspaceLayout } from "../use-workspace-layout";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { timelineTimeDividers } from "./message-status-meta";
import { ThreadUnreadJumpPill } from "./thread-unread-jump-pill";
import { CooperationGuide } from "./cooperation-guide";
import { IdentityCardPopover, resolveIdentitySubject } from "./identity-card-popover";
import { useCallback, useEffect, useRef, useState } from "react";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { classifyConversationKind, type Message } from "../chat-types";
import { AvatarIdentities } from "./avatar";
import { useMentionDirectory } from "./mention-directory";
import { AvailableMessageIdsContext } from "./tool-calls-panel";
import { MessageSelectionShortcut } from "./message-selection-shortcut";
import { persistDesktopComposerDrafts, composerStoreFor, type ComposerSnapshot } from "./composer-draft-store";
import {
  deleteOptimisticSend,
  hydrateOptimisticSends,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  syncOptimisticConversationKind,
  visualMessageKey
} from "../optimistic-send-store";
import {
  OptimisticFailedContextMenu,
  OptimisticMessageRow,
  ReeditConflictDialog,
  optimisticItemToMessage
} from "./optimistic-send-bubble";
import {
  notifyMessageScrollerNavigation
} from "./message-navigation";
import { MessageContents, SystemNoticeBody } from "./message-contents";
import { MessageBubble, MessageReceipt, ThreadEntry, replyPreview } from "./message-bubble";
import { ChatImageStreamProvider } from "../image-viewer/chat-image-stream-context";
import type { MessagePaneProps } from "./message-pane-props";
import { useMessageTimeline } from "./use-message-timeline";
import { useMessageIdentities } from "./use-message-identities";
import { useMessageScroll } from "./use-message-scroll";
import { useVisibleReadReceipts } from "./use-visible-read-receipts";
import { MessagePaneComposerHost } from "./message-pane-composer";
import type { ChatComposerHandle } from "./composer-focus-registry";
import { useMainComposer } from "./use-main-composer";
import { useMessageActions } from "./use-message-actions";
import { useBubbleActions } from "./use-bubble-actions";
import { MessagePaneHeader } from "./message-pane-header";
import { ConfigurationBoundaryDivider, ScrollToBottomPill, UnreadBoundaryDivider } from "./unread-divider";

export type { ComposerSnapshot };
export {
  clearMessageTargetHighlight,
  flashMessageTarget,
  MESSAGE_TARGET_HIGHLIGHT_MS,
  notifyMessageScrollerNavigation,
} from "./message-navigation";
export { timelineTimeDividers };

export { findLastReadableMessageId } from "./use-message-read-boundary";

export type { ReadingPosition, MessagePaneProps } from "./message-pane-props";


/**
 * Right-hand message pane — header (avatar / title / participants / node chip /
 * conversation actions) + messages list + composer (with @mention picker for groups).
 *
 * The component is fully controlled by the caller for `messages` and the
 * `onSend` callback fires when the user hits Send or desktop Enter. The composer holds
 * draft text + pending attachments locally, keyed by conversation so switching
 * chats restores that chat's unsent content instead of leaking it. On send it
 * returns the trimmed string + attachment snapshot, clearing those values only
 * after async success on the conversation that submitted. A failed send keeps
 * that conversation's draft and attachments available for retry.
 * Mention picker activates only when `classifyConversationKind` resolves to
 * `group` or `agent-network` (matches spec Q5 — mention only meaningful when
 * there are 2+ agents to disambiguate).
 */
export function MessagePane({
  conversation,
  forwardTargets,
  onExitContext,
  readingPositions,
  initialHistoryStatus,
  saved,
  historyProcess,
  collaborationContent,
  lifecycleNotice,
  headerActions,
  focusMessageId,
  firstUnreadMessageId,
  awaitingUnreadAnchor,
  initialThreadId,
  directReadThroughId,
  threadMessageId,
  threadVisitKey,
  unreadThreads,
  onJumpToUnreadThread,
  onOpenThread,
  onCloseLocatedThread,
  cooperationAgent,
  returnNavigation,
  timeline,
  messages: messagesProp,
  mentionCandidates,
  draftSeed = null,
  contacts,
  teamDiscoveryEnabled = true,
  onStartDirectChat,
  onComposeMessage,
  onCredentialConverged,
  slashSkills = [],
  slashCommands = [],
  singleThreadAgentIds,
  conversationAgentIds,
  nodeName,
  nodeStatus = "offline",
  headerAgentHealth,
  headerAgentDisplayStatus,
  onRetryProcessing,
  nodeId,
  nodeUpdate,
  isMobile = false,
  remoteEnabled = true,
  allowSavedHistory = true,
  isOffline = false,
  onSend,
  onSendSticker,
  useDirectOutbox = false,
  onRecovered,
  onSendFailure,
  onBack,
  onOpenConfig,
  configOpen,
  slot3Superseded = false,
  onJoin,
  onOpenTasks,
  tasksOpen,
  onThreadOpenChange,
  onRename,
  sendError,
  selfUserId = null,
  isSending,
  isDirectChat = false,
  agentOnline = false,
  onFork,
  forkPending = false,
  hasMoreHistory = null,
  isLoadingHistory = false,
  onLoadOlder,
  uploadAttachment,
  onReadMessage,
  configLabel,
  onPreferenceChange, onHide, hideDisabled,
  globalAgentIds = [],
  manageableWorkAgentIds = [],
  agentNodeNames = {},
  onDraftSeedConsumed,
  composerStore
}: MessagePaneProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const {
    messages, canStartThread, rows, timeDividers, rowFormattedHM, topics, missingRoots,
    anchoredMessageIds, anchoredMessageIdsStore, optimisticOwner, tailOptimistic,
    submittedMessages, replacedIds, mainMessagesById
  } = useMessageTimeline({
    conversation, saved, timeline, messagesProp, selfUserId
  });
  const directory = useMentionDirectory();

  const composerSnapshots = composerStore ?? composerStoreFor(selfUserId);
  const [openThreadId, setOpenThreadId] = useState<string | null>(initialThreadId ?? null);
  useEffect(() => { setOpenThreadId(initialThreadId ?? null); }, [initialThreadId]);
  useEffect(() => {
    onThreadOpenChange?.(Boolean(openThreadId));
    return () => onThreadOpenChange?.(false);
  }, [openThreadId, onThreadOpenChange]);
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const workspaceLayout = useOptionalWorkspaceLayout();
  const openThread = useCallback((id: string) => {
    setOpenThreadId(id);
    onOpenThread?.(id);
  }, [onOpenThread]);
  useEffect(() => {
    if (!artifactWorkspace) return;
    artifactWorkspace.registerThreadOpener(openThread);
    return () => artifactWorkspace.registerThreadOpener(null);
  }, [artifactWorkspace, openThread]);
  const onRecoveredRef = useRef(onRecovered);
  onRecoveredRef.current = onRecovered;
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const threadInputRef = useRef<ChatComposerHandle | null>(null);
  const [mainPickerOpen, setMainPickerOpen] = useState(false);
  const [threadPickerOpen, setThreadPickerOpen] = useState(false);
  const {
    messagesContainerRef, messageListRef, forceScrollToBottomRef, isScrolledUp,
    unseenWhileScrolledUp, entryFirstUnreadId, scrollToLatestBottom, handleMessagesScroll
  } = useMessageScroll({
    conversation, focusMessageId, firstUnreadMessageId, awaitingUnreadAnchor, onExitContext, readingPositions, directReadThroughId,
    isMobile, sendError, selfUserId, hasMoreHistory, isLoadingHistory, onLoadOlder,
    onReadMessage, messages, hasSavedRows: rows.length > 0, tailOptimistic, openThreadId
  });
  useVisibleReadReceipts({
    containerRef: messagesContainerRef,
    messages,
    enabled: !isOffline && conversation.is_member !== false && conversation.is_observer !== true,
    occluded: Boolean(isMobile && openThreadId) || Boolean(artifactWorkspace?.isExpanded)
      || Boolean(isMobile && artifactWorkspace?.isOpen)
      || Boolean(!isMobile && workspaceLayout?.isDesktopFourPane && !workspaceLayout.solved.visible.main),
  });
  const [joinError, setJoinError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [optimisticMenu, setOptimisticMenu] = useState<{ key: string; anchor: { x: number; y: number } } | null>(null);
  // Sending never locks the composer; only read-only or dissolved states disable input.
  const composerBusy = Boolean(conversation.can_write === false || conversation.dissolved_at);

  const {
    composerBlocksCooperationStart, attachmentError, clearAttachmentError, editDraft, insertMention, commit, sendSticker, retrySend,
    handleReeditOptimistic, pendingReeditKey, confirmReeditOptimistic, cancelReeditOptimistic,
    handleAdd, removeUpload, retryUpload
  } = useMainComposer({
    conversation, draftSeed, onSendSticker, useDirectOutbox, selfUserId, uploadAttachment,
    onDraftSeedConsumed, optimisticOwner, composerSnapshots, onSendRef, composerRef,
    threadInputRef, forceScrollToBottomRef, composerBusy, mainMessagesById
  });
  const {
    activeMessageAction, dismissActionSurface, requestCopyLink, openForwardModal, requestCopy,
    requestCopyPlainText, requestMessageMenu, replyToMessage, overlays
  } = useMessageActions({
    conversation, forwardTargets, selfUserId, isDirectChat, agentOnline, onFork, forkPending,
    messages, canStartThread, composerSnapshots, editDraft, openThreadId, openThread,
    composerRef, composerBusy, mainMessagesById, workHrefFor
  });
  useEffect(() => {
    if (!isDesktopClient()) return;
    const flush = () => persistDesktopComposerDrafts(composerSnapshots);
    window.addEventListener(desktopWindowEvents.reload, flush);
    return () => window.removeEventListener(desktopWindowEvents.reload, flush);
  }, [composerSnapshots]);

  useEffect(() => {
    if (!selfUserId || conversation.can_write === false) return;
    syncOptimisticConversationKind(selfUserId, conversation.id, conversation.type === "direct");
    void hydrateOptimisticSends(selfUserId, {
      isDirectChat: cid => cid === conversation.id && conversation.type === "direct",
    });
  }, [selfUserId, conversation.id, conversation.type, conversation.can_write]);

  useEffect(() => {
    if (!optimisticOwner || !messages.length) return;
    reconcileConfirmedMessages(optimisticOwner, messages);
  }, [optimisticOwner, messages]);

  useEffect(() => {
    if (useDirectOutbox || !optimisticOwner) return;
    return registerOptimisticCallbacks(optimisticOwner, {
      onConfirmed: message => {
        if (message.conversation_id === conversation.id) onRecoveredRef.current?.(message);
      },
    });
  }, [useDirectOutbox, optimisticOwner, conversation.id]);

  const kind = classifyConversationKind(conversation);
  const isGroup = conversation.type === "group";

  const placeholder = isGroup
    ? t("chat.messagePane.placeholderGroup", { title: conversation.title })
    : t("chat.messagePane.placeholderDirect", { title: conversation.title });

  const {
    identityAnchor, closeIdentityCard, directAgent, chatActors, header,
    handleActorClick, handleMentionChipClick, quickMentionTargetFor, handleQuickMentionTimelineSender,
    renderTimelineAvatar, renderMessageAvatar,
  } = useMessageIdentities({
    conversation, contacts, teamDiscoveryEnabled, nodeStatus, headerAgentHealth,
    headerAgentDisplayStatus, isMobile, selfUserId, messages, openThreadId, composerBusy,
    insertMention
  });
  const {
    stableHistoryProcess, handleForkMessage, handleComposeFromBubble, handleCredentialConverged,
    handleRetryProcessing, handleInteractionSend
  } = useBubbleActions({
    historyProcess, onComposeMessage, onCredentialConverged, onRetryProcessing, onFork,
    onSendRef
  });
  function workHrefFor(message: Message) {
    const { sender } = message;
    if (
      sender.type !== "agent" ||
      !(message.work_record_deleted || globalAgentIds.includes(sender.id)) ||
      (message.delegation && message.delegation.authorized_by !== selfUserId)
    ) return undefined;
    return `/settings/agents/${encodeURIComponent(sender.id)}?view=work&message_id=${encodeURIComponent(message.id)}`;
  }

  function closeThread() {
    if (!openThreadId) return;
    const origin = document.getElementById(`chat-message-${openThreadId}`);
    setOpenThreadId(null);
    if (initialThreadId) onCloseLocatedThread?.();
    requestAnimationFrame(() => {
      const target = origin?.querySelector<HTMLElement>(".chat-thread-entry")
        ?? origin?.querySelector<HTMLElement>(".chat-bubble-card");
      target?.focus({ preventScroll: true });
      if (isMobile && target) {
        const scroller = messagesContainerRef.current;
        if (scroller && target.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
          notifyMessageScrollerNavigation(target);
        }
        target.scrollIntoView?.({ block: "nearest" });
      }
    });
  }

  const writeBlockedNotice = conversation.can_write === false && !conversation.is_observer ? (
    <div className="tasks-notice" role="status">
      <span>{t(conversation.dissolved_at ? "tasks.history" : conversation.write_blocked_reason === "agent_private" ? "chat.messagePane.agentPrivateNotice" : conversation.write_blocked_reason === "agent_project_restricted" ? "chat.messagePane.agentProjectRestrictedNotice" : "tasks.readOnly")}</span>
      {conversation.visibility === "public" && !conversation.is_member && !conversation.dissolved_at && onJoin && (
        <button className="tasks-button" disabled={joining} onClick={() => { setJoining(true); setJoinError(null); void onJoin().catch(err => setJoinError(err instanceof Error ? err.message : t("tasks.writeFailed"))).finally(() => setJoining(false)); }}>{t("tasks.join")}</button>
      )}
    </div>
  ) : null;

  const readOnlyBanner = (
    <>
      {lifecycleNotice}
      {conversation.is_observer && (
        <div className="chat-observer-notice" role="status">
          <strong>{t("chat.messagePane.observerTitle")}</strong>
          <span>{t("chat.messagePane.observerDescription")}</span>
        </div>
      )}
    </>
  );

  const threadReadOnlyNotice = (writeBlockedNotice || lifecycleNotice || conversation.is_observer) ? (
    <>
      {writeBlockedNotice}
      {readOnlyBanner}
    </>
  ) : undefined;

  return (
    <AvatarIdentities actors={chatActors}>
    <section className={[
      "chat-pane",
      activeMessageAction ? "chat-pane--message-actions-open" : "",
      openThreadId && !slot3Superseded ? "chat-pane--with-thread" : "",
      slot3Superseded ? "chat-pane--slot3-superseded" : "",
    ].filter(Boolean).join(" ")} aria-label={conversation.title}
      onKeyDown={event => {
        if (event.key !== "Escape" || event.defaultPrevented || isImeComposing(event)) return;
        // Never intercept Escape when targeting a composer with an open mention/slash picker or a portaled menu/dialog.
        if (
          (mainPickerOpen && composerRef.current?.contains(event.target)) ||
          (threadPickerOpen && threadInputRef.current?.contains(event.target))
        ) return;
        if (hasBlockingOverlayOpen()) return;
        if (workspaceLayout && workspaceLayout.isDesktopFourPane && workspaceLayout.focusMode !== "normal") {
          event.preventDefault();
          workspaceLayout.exitFocusMode();
          return;
        }
        // When transient GroupSettings occupies Slot 3, let GroupSettings handle Escape without closing the hidden Thread.
        if (slot3Superseded) return;
        if (!openThreadId || conversation.external_source) return;
        event.preventDefault();
        closeThread();
      }}>
      <AttachmentDropzone
        className="chat-pane-main"
        scopeKey={conversation.id}
        onAdd={handleAdd}
        disabled={conversation.can_write === false || composerBusy}
        overlayLabel={zh ? "松开以上传文件到当前会话" : "Drop files to upload to this chat"}
      >
      <div
        className="chat-pane-main-focus-wrap"
        style={{ display: "contents" }}
        onPointerDownCapture={() => workspaceLayout?.setActiveDiscussion("main")}
        onFocusCapture={() => workspaceLayout?.setActiveDiscussion("main")}
      >
      <MessagePaneHeader
        conversation={conversation}
        headerActions={headerActions}
        nodeName={nodeName}
        nodeStatus={nodeStatus}
        headerAgentDisplayStatus={headerAgentDisplayStatus}
        nodeId={nodeId}
        nodeUpdate={nodeUpdate}
        isMobile={isMobile}
        onBack={onBack}
        onOpenConfig={
          onOpenConfig
            ? () => {
                if (configOpen && workspaceLayout?.isDesktopFourPane && workspaceLayout.solved.yielded.thread) {
                  workspaceLayout.setActiveDiscussion("thread");
                  return;
                }
                onOpenConfig();
              }
            : undefined
        }
        configOpen={
          configOpen !== undefined
            ? Boolean(configOpen && !(workspaceLayout?.isDesktopFourPane && workspaceLayout.solved.yielded.thread))
            : undefined
        }
        onOpenTasks={
          onOpenTasks
            ? () => {
                if (tasksOpen && workspaceLayout?.isDesktopFourPane && workspaceLayout.solved.yielded.thread) {
                  workspaceLayout.setActiveDiscussion("thread");
                  return;
                }
                onOpenTasks();
              }
            : undefined
        }
        tasksOpen={Boolean(
          tasksOpen && !(workspaceLayout?.isDesktopFourPane && workspaceLayout.solved.yielded.thread),
        )}
        onRename={onRename}
        configLabel={configLabel}
        onPreferenceChange={onPreferenceChange} onHide={onHide} hideDisabled={hideDisabled}
        header={header}
      />
      {returnNavigation && <div className="pa-source-return">{returnNavigation}</div>}

      {writeBlockedNotice}
      {joinError && <p role="alert" className="tasks-notice">{joinError}</p>}
      {(() => {
        const showScrollBottomPill = isScrolledUp || unseenWhileScrolledUp > 0 || Boolean(onExitContext);
        return (
      <div
        className={`chat-pane-messages-stage${
          showScrollBottomPill ? " chat-pane-messages-stage--has-scroll-bottom" : ""
        }`}
      >
      {unreadThreads && unreadThreads.length > 0 && onJumpToUnreadThread && (
        <ThreadUnreadJumpPill
          conversationId={conversation.id}
          unreadThreads={unreadThreads}
          loadedRootIds={messages.map(m => m.id)}
          scrollContainerRef={messagesContainerRef}
          onJumpToRoot={onJumpToUnreadThread}
          onOpenThreadFallback={openThread}
        />
      )}
      <div ref={messagesContainerRef} className="chat-pane-messages" onScroll={handleMessagesScroll}>
        <AvailableMessageIdsContext.Provider value={anchoredMessageIdsStore}>
        <ChatImageStreamProvider conversationId={conversation.id} sourceKind="chat" messages={messages}>
        <div ref={messageListRef} className="chat-pane-message-list">
          {!!missingRoots?.length && (
            <nav className="desktop-history-topics" aria-label={t("chat.messagePane.savedTopics")}>
              <strong>{t("chat.messagePane.savedTopics")}</strong>
              {missingRoots.map(topic => (
                <button key={topic.root_id} type="button" data-thread-root-id={topic.root_id}
                  className="chat-thread-entry" onClick={() => openThread(topic.root_id)}>
                  <span>{topic.preview || t("chat.messagePane.threadMessage")}</span>
                  <time dateTime={topic.created_at}>{new Date(topic.created_at).toLocaleDateString()}</time>
                </button>
              ))}
            </nav>
          )}
          {!rows.length && initialHistoryStatus}
          {rows.length === 0 && tailOptimistic.length === 0 && !initialHistoryStatus && cooperationAgent && <CooperationGuide key={conversation.id} agent={cooperationAgent}
            canStart={!composerBusy && !composerBlocksCooperationStart}
            onStart={text => { editDraft({ draft: text }); composerRef.current?.focus(); }} />}
          {rows.length === 0 && tailOptimistic.length === 0 ? (initialHistoryStatus !== undefined ? null : (cooperationAgent ? null : (
            <div className="chat-pane-empty">
              <div className="chat-pane-empty-icon" aria-hidden="true">✨</div>
              <p className="chat-pane-empty-title">{t('chat.messagePane.emptyTitle')}</p>
              {conversation.can_write !== false && <p className="chat-pane-empty-sub">{t('chat.messagePane.emptySubtitle')}</p>}
            </div>
          ))) : (
            <>
              {(isLoadingHistory || hasMoreHistory === false) && (
                <div className="chat-history-status" role="status">
                  {isLoadingHistory && <span className="chat-history-spinner" aria-hidden="true" />}
                  {isLoadingHistory
                    ? t("chat.messagePane.historyLoading")
                    : t("chat.messagePane.historyEnd")}
                </div>
              )}
              {rows.map((item, index) => {
                if (item.type === "agent_config_changed") {
                  return anchoredMessageIds.has(item.before_message_id)
                    ? <ConfigurationBoundaryDivider key={item.id} />
                    : null;
                }
                const m = item.message;
                const renderKey = visualMessageKey(optimisticOwner, m);
                const previous = rows[index - 1];
                const repeatedTime = timeDividers.has(m.id) || Boolean(previous && previous.type !== "agent_config_changed"
                  && rowFormattedHM[index - 1] === rowFormattedHM[index]);
                const prevGroupable: GroupableMessage | null =
                  previous && previous.type !== "agent_config_changed"
                    ? previous.type === "text"
                      ? { kind: "history", message: previous.message }
                      : { kind: "live", message: previous.message }
                    : null;
                const currGroupable: GroupableMessage =
                  item.type === "text"
                    ? { kind: "history", message: item.message }
                    : { kind: "live", message: item.message };
                const grouped = shouldGroupWithPreviousMessage(
                  prevGroupable,
                  currGroupable,
                  timeDividers.has(m.id) || entryFirstUnreadId === m.id,
                );
                const thread = item.type === "message" ? item.message.thread : undefined;
                const topic = topics.get(m.id);

                return (
                  <React.Fragment key={renderKey}>
                    {timeDividers.has(m.id) && (
                      <time dateTime={m.created_at} data-testid="chat-time-divider"
                        className="block my-3 text-center text-xs text-[var(--im-text-muted)]">
                        {timeDividers.get(m.id)}
                      </time>
                    )}
                    {entryFirstUnreadId === m.id && (
                      <UnreadBoundaryDivider
                        id="chat-unread-divider"
                        testId="chat-unread-divider"
                        label={t("chat.messagePane.unreadDivider")}
                      />
                    )}
                    {item.type === "text" ? (
                      <ReadTextMessage message={item.message}
                        conversationId={conversation.id} selfUserId={selfUserId} repeatedTime={repeatedTime} grouped={grouped}
                        selected={openThreadId === m.id} showSender={isGroup || !!conversation.is_observer || !conversation.participants.length}>
                        {(thread || topic) && (
                          <ThreadEntry
                            rootId={m.id}
                            thread={thread}
                            preview={topic?.preview}
                            participants={conversation.participants}
                            expanded={openThreadId === m.id}
                            onOpen={() => openThread(m.id)}
                          />
                        )}
                      </ReadTextMessage>
                    ) : (
                      <MessageBubble
                        hasTopic={Boolean(topic)}
                        topicPreview={topic?.preview}
                        onOpenThreadEntry={openThread}
                        key={renderKey}
                        message={item.message}
                        repeatedTime={repeatedTime}
                        grouped={grouped}
                        threadSelected={openThreadId === item.message.id}
                        historyProcess={stableHistoryProcess}
                        selfUserId={selfUserId}
                        workHref={workHrefFor(item.message)}
                        renderTimelineAvatar={renderTimelineAvatar}
                        avatarIdentityExpanded={identityAnchor?.element.dataset.identityAnchor === `timeline:${item.message.id}`}
                        onActorClick={handleActorClick}
                        onMentionClick={handleMentionChipClick}
                        onQuickMentionMessage={!isMobile && Boolean(quickMentionTargetFor(item.message, "timeline")) ? handleQuickMentionTimelineSender : undefined}
                        conversationId={conversation.id}
                        readOnly={conversation.can_write === false}
                        participants={conversation.participants}
                        isDirectChat={isDirectChat}
                        isGroup={isGroup}
                        showSender={isGroup || Boolean(conversation.is_observer)}
                        agentOnline={agentOnline}
                        onReply={composerBusy ? undefined : replyToMessage}
                        onOpenThread={canStartThread(item.message) || Boolean(item.message.thread) ? openThread : undefined}
                        onFork={onFork ? handleForkMessage : undefined}
                        forkPending={forkPending}
                        onCopyRequest={requestCopy}
                        onCopyLink={requestCopyLink}
                        onForward={openForwardModal}
                        onMenuRequest={requestMessageMenu}
                        interactiveReadOnly={conversation.can_write === false || Boolean(item.message.interactive?.read_only || item.message.interactive?.superseded_by || replacedIds.has(item.message.id))}
                        interactiveSubmissionId={submittedMessages.get(item.message.id)}
                        onComposeMessage={onComposeMessage ? handleComposeFromBubble : undefined}
                        onCredentialConverged={onCredentialConverged ? handleCredentialConverged : undefined}
                        onRetryProcessing={onRetryProcessing ? handleRetryProcessing : undefined}
                        onInteractionSend={handleInteractionSend}
                      />
                    )}
                  </React.Fragment>
                );
              })}
              {tailOptimistic.map(item => {
                const selfParticipant = conversation.participants.find(p => p.type === "user" && (p.user_id === selfUserId || p.id === selfUserId));
                const projected = optimisticItemToMessage(item, selfParticipant);
                const retryItem = () => retrySend(item.key);
                return (
                  <OptimisticMessageRow
                    key={item.key}
                    variant="timeline"
                    item={item}
                    projected={projected}
                    avatar={renderMessageAvatar(projected, "timeline")}
                    quote={projected.reply_to ? (
                      <div className="chat-message-quote" data-quote-reply-preview="true">
                        <strong>{projected.reply_to.sender.display_name ?? projected.reply_to.sender.id}</strong>
                        <span>{replyPreview(projected.reply_to, conversation.participants, zh, directory)}</span>
                      </div>
                    ) : undefined}
                    body={
                      <MessageContents
                        message={projected}
                        onSend={async () => undefined}
                        onNavigateMessage={id => {
                          const target = document.getElementById(`chat-message-${id}`);
                          if (!target) return;
                          notifyMessageScrollerNavigation(target);
                          target.scrollIntoView?.({ block: "center" });
                        }}
                        onCopyCode={codeEl => requestCopy({ conversationId: conversation.id, messageId: item.key, codeElement: codeEl })}
                        participants={conversation.participants}
                        readOnly
                        isGroup={isGroup}
                        interactiveReadOnly
                        availableMessageIds={anchoredMessageIds}
                      />
                    }
                    onRetry={retryItem}
                    onReedit={() => handleReeditOptimistic(item.key)}
                    onOpenFailedMenu={anchor => setOptimisticMenu({ key: item.key, anchor })}
                  />
                );
              })}
            </>
          )}
          {collaborationContent}
        </div>
        </ChatImageStreamProvider>
        </AvailableMessageIdsContext.Provider>
      </div>
      {showScrollBottomPill && (
        <ScrollToBottomPill
          count={unseenWhileScrolledUp}
          zh={zh}
          testId="chat-scroll-to-bottom-pill"
          onClick={scrollToLatestBottom}
        />
      )}
      </div>
        );
      })()}

      {readOnlyBanner}
      <MessageSelectionShortcut
        surface="chat"
        containerRef={messagesContainerRef}
        messagesById={mainMessagesById}
        canQuote={conversation.can_write !== false && !composerBusy}
        onQuote={replyToMessage}
        onCopy={requestCopyPlainText}
      />
      {conversation.can_write !== false && (
        <MessagePaneComposerHost
          composerSnapshots={composerSnapshots}
          conversationId={conversation.id}
          conversationParticipants={conversation.participants}
          selfUserId={selfUserId}
          isGroup={isGroup}
          isMobile={isMobile}
          visible={!(isMobile && openThreadId)}
          disabled={composerBusy}
          placeholder={placeholder}
          title={isMobile ? undefined : t(isGroup ? "chat.messagePane.helpDesktopGroup" : "chat.messagePane.helpDesktop")}
          cancelReplyLabel={zh ? "取消回复" : "Cancel reply"}
          zh={zh}
          directory={directory}
          inputRef={composerRef}
          mentionCandidates={mentionCandidates}
          slashSkills={slashSkills}
          slashCommands={slashCommands}
          singleThreadAgentIds={singleThreadAgentIds}
          conversationAgentIds={conversationAgentIds}
          onDraftPatch={editDraft}
          onAddFiles={handleAdd}
          onRemoveUpload={removeUpload}
          onRetryUpload={retryUpload}
          onSubmit={onlyText => void commit(onlyText)}
          onSendSticker={sendSticker}
          onPickerOpenChange={setMainPickerOpen}
          attachmentError={attachmentError}
          onClearAttachmentError={clearAttachmentError}
        />
      )}

      {identityAnchor && (() => {
        const subject = resolveIdentitySubject({
          actor: identityAnchor.actor,
          contacts,
          selfUserId,
          teamDiscoveryEnabled,
          inDirectWithPeer: identityAnchor.inDirectWithPeer,
          workRecordDeleted: identityAnchor.workRecordDeleted,
          canStartDirectChat: Boolean(onStartDirectChat),
          nodeNameOverride:
            identityAnchor.actor.type === "agent"
              ? agentNodeNames[identityAnchor.actor.id] ?? (identityAnchor.actor.id === directAgent?.id ? nodeName : null)
              : null,
          globalAgentIds,
          manageableWorkAgentIds,
        });
        return (
          <IdentityCardPopover
            key={`${subject.kind}:${subject.id}`}
            anchor={identityAnchor}
            subject={subject}
            onMessage={onStartDirectChat}
            onClose={closeIdentityCard}
          />
        );
      })()}
      </div>
      </AttachmentDropzone>
      {openThreadId && !conversation.external_source && (
        <>
        {!slot3Superseded && <WorkspaceSplitter kind="s2" />}
        <ThreadColumn key={openThreadId} composerStore={composerSnapshots} conversation={conversation} rootId={openThreadId}
          initialRootMessage={mainMessagesById.get(openThreadId) ?? null}
          visitKey={threadVisitKey} slot3Superseded={slot3Superseded}
          targetId={openThreadId === initialThreadId ? threadMessageId : null} selfUserId={selfUserId}
          mentionCandidates={mentionCandidates} slashSkills={slashSkills} slashCommands={slashCommands}
          singleThreadAgentIds={singleThreadAgentIds} conversationAgentIds={conversationAgentIds}
          uploadAttachment={uploadAttachment}
          isMobile={isMobile} remoteEnabled={remoteEnabled} allowSavedHistory={allowSavedHistory} isOffline={isOffline}
          readOnlyNotice={threadReadOnlyNotice} threadInputRef={threadInputRef}
          activeMenuMessageId={activeMessageAction?.source === "thread" ? activeMessageAction.messageId : null}
          onDismissMenu={dismissActionSurface}
          onRead={onReadMessage} onPickerOpenChange={setThreadPickerOpen}
          workHrefFor={workHrefFor}
          onCopyRequest={requestCopy} onCopyPlainText={requestCopyPlainText} onCopyLink={requestCopyLink} onForward={openForwardModal}
          onMenuRequest={payload => requestMessageMenu({ ...payload, source: "thread" })}
          quickMentionFor={!isMobile ? (message => {
            const target = quickMentionTargetFor(message, "thread");
            return target && openThreadId ? () => insertMention(target, openThreadId) : undefined;
          }) : undefined}
          renderAvatar={message => renderMessageAvatar(message, "thread")}
          renderQuote={quote => replyPreview(quote, conversation.participants, zh, directory)}
          renderBody={(message, sendCard, submittedMessageId, locate, context) => <MessageContents message={message}
            bodyRef={context?.bodyRef} onCopyCode={context?.onCopyCode}
            availableMessageIds={context?.availableMessageIds}
            participants={conversation.participants} readOnly={conversation.can_write===false} isGroup={isGroup}
            interactiveReadOnly={conversation.can_write===false || Boolean(message.interactive?.read_only || message.interactive?.superseded_by || context?.replacedIds.has(message.id))}
            submittedMessageId={submittedMessageId} onSend={sendCard} historyProcess={historyProcess}
            onComposeMessage={onComposeMessage} onCredentialConverged={onCredentialConverged} onNavigateMessage={locate}
            onMentionClick={handleMentionChipClick} />}
          renderSystemNotice={message => (
            <SystemNoticeBody
              message={message}
              isDirectChat={kind === "direct-agent"}
              participants={conversation.participants}
              onActorClick={handleActorClick}
              onMentionClick={handleMentionChipClick}
              onRetryProcessing={onRetryProcessing}
            />
          )}
          renderReceipt={message => message.sender_user_id === selfUserId && Boolean(message.receipts?.length) &&
              <MessageReceipt receipts={message.receipts ?? []} load={historyProcess && (signal => historyProcess.load(message.id,signal))} />}
          onClose={closeThread}
          onSent={message => onRecoveredRef.current?.(message)} />
        </>
      )}
      {optimisticMenu && (() => {
        const menuItem = tailOptimistic.find(candidate => candidate.key === optimisticMenu.key);
        if (!menuItem) return null;
        return (
          <OptimisticFailedContextMenu
            item={menuItem}
            anchor={optimisticMenu.anchor}
            onRetry={() => retrySend(menuItem.key)}
            onReedit={() => handleReeditOptimistic(menuItem.key)}
            onCancelSend={() => deleteOptimisticSend(optimisticOwner, menuItem.key)}
            onClose={() => setOptimisticMenu(null)}
          />
        );
      })()}
      <ReeditConflictDialog
        open={pendingReeditKey !== null}
        onCancel={cancelReeditOptimistic}
        onConfirm={confirmReeditOptimistic}
      />
      {overlays}
    </section>
    </AvatarIdentities>
  );
}
