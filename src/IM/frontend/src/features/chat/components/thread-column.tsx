import { DesktopHistoryRows, restoreDesktopReadingAnchor, useDesktopHistory } from "../desktop-history-view";
import { chatRelayHttp } from '@nano/product-contracts/im-chat-http';
import { randomUuid } from "../../../random-uuid";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, Bell, BellRing, PanelRight, Reply, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { authFetchJson } from "../../auth/auth-fetch";
import { createMessage } from "../chat-api";
import type { Conversation, Message, MentionCandidate, ReplyReference } from "../chat-types";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { ComposerAttachmentCard, useUploadRetryClock } from "../attachments/composer-attachment-card";
import { AttachmentUploadError, pasteComposerImages, uploadOneAttachment } from "../attachments/use-attachment-upload";
import { composerStoreFor, EMPTY_COMPOSER_SNAPSHOT, useComposerDraft, threadDraftKey, writeComposerSnapshot, type ComposerSnapshot, type ComposerUpload } from "./composer-draft-store";
import { ComposerAttachmentButton, handleNativeComposerEnter, useComposerHeight } from "./composer-controls";
import { formatHM } from "../message-time";
import type { InteractionReplyInput } from "../interactive/types";
import { MentionPicker } from "./mention-picker";
import { MENTION_RE, reconstructWireContent } from "./mention-parser";
import {
  consumeOptimisticForReedit,
  deleteOptimisticSend,
  enqueueOptimisticSend,
  reconcileConfirmedMessages,
  registerOptimisticCallbacks,
  retryOptimisticSend,
  useOptimisticSends,
  visualMessageKey,
} from "../optimistic-send-store";
import {
  OptimisticFailedContextMenu,
  OptimisticStatusSlot,
  ReeditConflictDialog,
  optimisticItemToMessage,
} from "./optimistic-send-bubble";

import { AvatarIdentities } from "./avatar";

interface ThreadPage {
  root: Message;
  following: boolean;
  next_before?: string | null;
  items: {message: Message}[];
}

interface ThreadColumnProps {
  conversation: Conversation;
  rootId: string;
  composerStore?: Map<string, ComposerSnapshot>;
  targetId?: string | null;
  selfUserId?: string | null;
  mentionCandidates: MentionCandidate[];
  isMobile: boolean;
  onRead?(id: string): void;
  onSent(message: Message): void;
  onClose(): void;
  renderAvatar(message: Message): ReactNode;
  renderBody(message: Message, sendCard:(input:InteractionReplyInput, key:string)=>Promise<Message>,
    submissionId:string | undefined, locate:(id:string)=>void): ReactNode;
  renderSystemNotice?(message: Message): ReactNode;
  renderReceipt?(message: Message): ReactNode;
  renderQuote(reference: ReplyReference): ReactNode;
}

/** A reader and composer scoped to one root, including its own scroll and draft state. */
export function ThreadColumn({ conversation, rootId, targetId, selfUserId, composerStore, mentionCandidates, isMobile,
  onRead, onSent, onClose, renderAvatar, renderBody, renderSystemNotice, renderQuote, renderReceipt }: ThreadColumnProps) {
  const { t } = useTranslation();
  const {session:desktopHistory} = useDesktopHistory();
  const queryClient = useQueryClient();
  const key = ["chat", "thread", conversation.id, rootId, selfUserId];
  const params = {conversation_id:conversation.id,root_id:rootId};
  const [cursors, setCursors] = useState<string[]>([]);
  async function readPage(signal: AbortSignal, before?: string, lower?: string): Promise<ThreadPage> {
    const op = chatRelayHttp.thread.request({params, query:{limit:lower ? 50 : 15, before, from_cursor:lower}});
    return op.decode(await authFetchJson(op.path,{...op.init,signal,priority:"high"},"readThread"));
  }
  const retry = (count: number, error: Error) => ![403,404,422].includes((error as {status?:number}).status ?? 0) && count < 3;
  const latest = useQuery({
    queryKey:key, gcTime:0, retry, queryFn: async ({signal}) => {
      // Older pages retain their own fixed cursors. Revalidate the live range
      // down to its original boundary, including when that reply was deleted.
      const lower = cursors[0];
      const page = await readPage(signal, undefined, lower);
      if (!lower) return page;
      let before = page.next_before;
      const batches = [page.items];
      while (before) {
        const chunk = await readPage(signal, before, lower);
        batches.push(chunk.items);
        before = chunk.next_before;
      }
      return {...page, items:batches.reverse().flat(), next_before:lower};
    },
  });
  const older = useQueries({queries:cursors.map(before => ({
    queryKey:[...key,before], gcTime:0, retry, queryFn:({signal}:{signal:AbortSignal}) => readPage(signal,before),
  }))});
  const pageCount = older.filter(q => q.data).length;
  const pages = older.flatMap(query => query.data ? [query.data] : []);
  const oldest = pages.at(-1) ?? latest.data;
  const nextCursor = oldest?.next_before;
  const olderError = older.find(query => query.isError);
  const pausedOlder = older.some(query => query.isPending && query.fetchStatus === "paused");
  const fetchingOlder = pausedOlder || older.some(query => query.isPending && query.isFetching);
  const needsConnection = desktopHistory && (latest.fetchStatus === "paused" || !navigator.onLine || latest.isError);
  const rejectedPage = [latest, ...older].find(query => {
    const status = (query.error as {status?:number} | null)?.status;
    return status === 403 || status === 404 || (status === 422 && query.error?.message.endsWith("thread root is not available"));
  });
  const accessError = rejectedPage?.error;
  const status = (accessError as {status?:number} | null)?.status;
  const goneRoot = (status === 404 && accessError?.message.endsWith("thread root not found"))
    || (status === 422 && accessError?.message.endsWith("thread root is not available"));
  const denied = goneRoot || status === 403 || status === 404;
  const data = (() => {
    if (denied || !latest.data) return undefined;
    const byId = new Map<string, ThreadPage["items"][number]>();
    for (const page of [...pages].reverse().concat(latest.data)) {
      for (const item of page.items) byId.set(item.message.id,item);
    }
    return {...latest.data,items:[...byId.values()]};
  })();
  function updateLatest(update: (page:ThreadPage) => ThreadPage) {
    queryClient.setQueryData<ThreadPage>(key, page => page && update(page));
  }
  useEffect(() => {
    if (!denied || !desktopHistory) return;
    void desktopHistory.invalidate({action:"forget",conversation_id:conversation.id,...(goneRoot ? {message_id:rootId} : {})}).catch(() => {});
  },[denied,goneRoot,desktopHistory,conversation.id,rootId]);
  const store = composerStore ?? composerStoreFor(selfUserId ?? null);
  const draftKey = threadDraftKey(conversation.id, rootId);
  const { snapshot, readDraft } = useComposerDraft(store, draftKey, conversation.id);
  const {draft, draftMentions: mentions, replyTo, uploads = []} = snapshot;
  const optimisticOwner = selfUserId ?? "";
  const optimisticItems = useOptimisticSends(optimisticOwner, conversation.id, rootId);
  const confirmedThreadKeys = new Set<string>();
  for (const item of data?.items ?? []) {
    confirmedThreadKeys.add(item.message.id);
    if (item.message.client_idempotency_key) confirmedThreadKeys.add(item.message.client_idempotency_key);
  }
  const tailOptimistic = optimisticItems.filter(item => !confirmedThreadKeys.has(item.key));
  const retryClock = useUploadRetryClock(uploads);
  const uploadsReady = uploads.every(item => item.status === "ready");
  function save(patch: Partial<ComposerSnapshot>) {
    writeComposerSnapshot(store, draftKey, {...readDraft(), revision: randomUuid(), ...patch}, conversation.id);
  }
  function setUploads(update: (items: ComposerUpload[]) => ComposerUpload[]) {
    save({uploads: update(readDraft().uploads ?? [])});
  }
  const [updatingFollow, setUpdatingFollow] = useState(false);
  const [error, setError] = useState("");
  const [highlight, setHighlight] = useState<string>();
  const highlightTimerRef = useRef<number | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const locatedRef = useRef<string | null>(null);
  const [quoteTarget, setQuoteTarget] = useState<{id:string; route?:string|null} | null>(null);
  const pendingTarget = quoteTarget && quoteTarget.route === targetId ? quoteTarget.id : targetId;
  const anchor = useRef<{id:string; top:number; pageCount:number} | null>(null);
  const readRef = useRef<string | undefined>(undefined);
  const onSentRef = useRef(onSent);
  onSentRef.current = onSent;
  const refetchLatestRef = useRef(() => { void latest.refetch(); });
  refetchLatestRef.current = () => { void latest.refetch(); };

  const lastId = data?.items.at(-1)?.message.id;
  const canWrite = conversation.can_write !== false;
  const mentionMatch = conversation.type === "group" ? MENTION_RE.exec(draft) : null;

  useEffect(() => {
    if (!data?.items.length) return;
    reconcileConfirmedMessages(optimisticOwner, data.items.map(item => item.message));
  }, [optimisticOwner, data?.items]);

  useEffect(() => {
    return registerOptimisticCallbacks(optimisticOwner, {
      onConfirmed: created => {
        if (created.conversation_id !== conversation.id || created.thread_root_message_id !== rootId) return;
        stickRef.current = true;
        queryClient.setQueryData<ThreadPage>(key, page => page && ({
          ...page,
          following: true,
          items: page.items.some(item => item.message.id === created.id)
            ? page.items
            : [...page.items, { message: created }],
        }));
        onSentRef.current(created);
      },
      onThreadUnavailable: (cid, unavailableRootId) => {
        if (cid === conversation.id && unavailableRootId === rootId) {
          refetchLatestRef.current();
        }
      },
    });
  }, [optimisticOwner, conversation.id, rootId, queryClient]);

  const ready = Boolean(data && canWrite);
  useComposerHeight(inputRef, draft, ready);
  useLayoutEffect(() => {
    if (ready && !isMobile && !targetId) inputRef.current?.focus({preventScroll: true});
  }, [ready, isMobile, targetId]);

  function markVisibleTail() {
    if (stickRef.current && document.visibilityState !== "hidden" && lastId && readRef.current !== lastId) {
      readRef.current = lastId;
      onRead?.(lastId);
    }
  }
  useEffect(() => () => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
  }, []);

  function locate(id: string) {
    const element = document.getElementById(`thread-message-${id}`);
    if (!element) return false;
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    setHighlight(id);
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlight(current => (current === id ? undefined : current));
      highlightTimerRef.current = null;
    }, 1800);
    element.scrollIntoView?.({block: "center"});
    element.focus({preventScroll: true});
    trackScroll();
    return true;
  }
  function trackScroll() {
    const node = scrollerRef.current;
    if (!node) return;
    stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
    markVisibleTail();
  }
  function loadOlder() {
    if (!nextCursor || fetchingOlder || cursors.includes(nextCursor)) return;
    // The first historical cursor must match the live page that settles.
    if (!cursors.length && (queryClient.getQueryState(key)?.fetchStatus === "fetching" ||
      queryClient.getQueryData<ThreadPage>(key)?.next_before !== nextCursor)) return;
    const pane = scrollerRef.current;
    const rows = pane?.querySelectorAll<HTMLElement>(".chat-thread-message[id], .chat-bubble-system[id]");
    const first = rows && Array.from(rows).find(row => row.id !== `thread-message-${rootId}` && row.getBoundingClientRect().bottom >= pane!.getBoundingClientRect().top);
    if (first) anchor.current = {id:first.id, top:first.getBoundingClientRect().top, pageCount};
    stickRef.current = false;
    setCursors(current => current.includes(nextCursor) ? current : [...current,nextCursor]);
  }
  useLayoutEffect(() => {
    if (!data) return;
    if (pendingTarget && pendingTarget !== locatedRef.current) {
      if (locate(pendingTarget)) {
        locatedRef.current = targetId ?? null;
        if (quoteTarget) setQuoteTarget(null);
        anchor.current = null;
        return;
      }
      if (nextCursor && !olderError) {
        if (!fetchingOlder && !cursors.includes(nextCursor)) loadOlder();
        return;
      }
    }
    const previous = anchor.current;
    if (previous && previous.pageCount !== pageCount) {
      anchor.current = null;
      const row = document.getElementById(previous.id);
      if (row && scrollerRef.current) scrollerRef.current.scrollTop += row.getBoundingClientRect().top - previous.top;
      return;
    }
    const node = scrollerRef.current;
    if (node && !targetId && restoreDesktopReadingAnchor(desktopHistory,node,conversation.id,rootId,true)) {
      trackScroll();
      return;
    }
    if (node && stickRef.current) {
      node.scrollTop = node.scrollHeight;
      markVisibleTail();
    }
  }, [latest.data, pageCount, pendingTarget, nextCursor, fetchingOlder, latest.isFetching, olderError?.error, tailOptimistic.length]);
  useLayoutEffect(() => {
    document.addEventListener("visibilitychange", markVisibleTail);
    return () => document.removeEventListener("visibilitychange", markVisibleTail);
  }, [lastId, onRead]);

  async function upload(item: ComposerUpload) {
    const update = (patch: Partial<ComposerUpload>) => {
      const current = readDraft().uploads ?? [];
      if (current.some(file => file.id === item.id)) save({uploads: current.map(file => file.id === item.id ? {...file, ...patch} : file)});
    };
    update({status: "uploading"});
    try {
      update({status: "ready", attachment: await uploadOneAttachment(item.file, conversation.id)});
    } catch (cause) {
      update({status: "failed", code: cause instanceof AttachmentUploadError ? cause.code : "network",
        retryAt: cause instanceof AttachmentUploadError ? cause.retryAt : undefined});
    }
  }
  function addFiles(files: File[]) {
    if (!files.length) return;
    if (files.length + uploads.length > 5) {
      setError(t("chat.messagePane.threadFileLimit"));
      return;
    }
    setError("");
    const items: ComposerUpload[] = files.map(file => ({id: randomUuid(), file, status: "queued"}));
    setUploads(current => [...current, ...items]);
    items.forEach(item => void upload(item));
  }

  function appendReply(created:Message) {
    stickRef.current = true;
    updateLatest(page => ({...page, following: true,
      items: page.items.some(item => item.message.id === created.id) ? page.items : [...page.items, {message: created}]}));
    onSent(created);
  }
  async function sendCard(input:InteractionReplyInput, idempotencyKey:string) {
    const created = await createMessage({conversationId:conversation.id, threadRootMessageId:rootId, content:"",
      interactionReply:input, idempotencyKey});
    appendReply(created);
    return created;
  }
  const submissions=new Map(data?.items.map(item => item.message)
    .filter(m => m.sender_user_id===selfUserId && m.interaction_reply)
    .map(m => [m.interaction_reply!.source_message_id,m.id]));
  function send() {
    const submitted = readDraft();
    const files = submitted.uploads ?? [];
    const text = reconstructWireContent(submitted.draft.trim(), submitted.draftMentions);
    const attachments = files.flatMap(item => item.attachment ? [item.attachment] : []);
    if ((!text && !attachments.length) || files.some(file => file.status !== "ready")) return;
    setError("");
    stickRef.current = true;
    enqueueOptimisticSend({
      userId: optimisticOwner,
      conversationId: conversation.id,
      threadRootMessageId: rootId,
      isDirectChat: conversation.type === "direct",
      text,
      displayDraft: submitted.draft.trim(),
      draftMentions: submitted.draftMentions,
      attachments,
      replyTo: submitted.replyTo,
      draftSnapshot: submitted,
    });
    save(EMPTY_COMPOSER_SNAPSHOT);
  }
  const [pendingReeditKey, setPendingReeditKey] = useState<string | null>(null);
  const [optimisticMenu, setOptimisticMenu] = useState<{ key: string; anchor: { x: number; y: number } } | null>(null);
  const optimisticLongPressRef = useRef<number | null>(null);
  function applyReedit(itemKey: string) {
    const payload = consumeOptimisticForReedit(optimisticOwner, itemKey);
    if (!payload) return;
    save({
      draft: payload.displayDraft,
      draftMentions: payload.draftMentions,
      pending: payload.attachments,
      uploads: payload.attachments.map(att => ({
        id: randomUuid(),
        file: new File([], att.file_name ?? "attachment", { type: att.content_type ?? "application/octet-stream" }),
        status: "ready" as const,
        attachment: att,
      })),
      replyTo: payload.replyTo,
      slashDismissed: false,
    });
    requestAnimationFrame(() => inputRef.current?.focus());
  }
  function handleReedit(itemKey: string) {
    const current = readDraft();
    const hasConflict = Boolean(
      current.draft.trim()
      || current.pending.length > 0
      || (current.uploads?.length ?? 0) > 0,
    );
    if (hasConflict) {
      setPendingReeditKey(itemKey);
      return;
    }
    applyReedit(itemKey);
  }
  async function toggleFollow() {
    if (!data || updatingFollow) return;
    setUpdatingFollow(true);
    setError("");
    try {
      const following = !data.following;
      const op = chatRelayHttp.follow.request({params,body:{following}});
      const result = op.decode(await authFetchJson(op.path,op.init,"followThread"));
      updateLatest(page => ({...page, following:result.following}));
      void queryClient.invalidateQueries({queryKey: ["chat", "conversations"]});
    } catch {
      setError(t("chat.messagePane.threadFollowError"));
    } finally {
      setUpdatingFollow(false);
    }
  }
  function bubble(message: Message) {
    const renderKey = visualMessageKey(optimisticOwner, message);
    if (message.system_notice) {
      return <div key={renderKey} id={`thread-message-${message.id}`} data-message-id={message.id} tabIndex={-1}
        className={`chat-bubble-system${highlight === message.id ? " im-work-message-target" : ""}`}>
        {renderSystemNotice ? renderSystemNotice(message) : message.content}
      </div>;
    }
    const sender = message.sender;
    const name = sender.display_name || sender.id;

    return <div key={renderKey} id={`thread-message-${message.id}`} data-message-id={message.id} tabIndex={-1}
      className={`chat-thread-message${highlight === message.id ? " im-work-message-target" : ""}`}>
      {renderAvatar(message)}
      <div className="chat-thread-message-body">
        <div className="chat-thread-byline">
          <strong>{name}</strong>
          {message.pa_agent_id && <span>{t("pa.sentOnBehalf")}</span>}
          {message.delegation && <span>{message.delegation.label}</span>}
          <time dateTime={message.created_at}>{formatHM(message.created_at)}</time>
          {renderReceipt?.(message)}
          {canWrite && ["completed", "sent", "pending"].includes(message.delivery_status) && <div className="chat-thread-reply-action">
            <button type="button" className="chat-message-action" title={t("chat.messagePane.reply")} aria-label={t("chat.messagePane.reply")}
              onClick={() => { save({replyTo: {message_id: message.id, sender, content: message.content, attachments: message.attachments}}); inputRef.current?.focus(); }}><Reply size={16} /></button>
          </div>}
        </div>
        <div className="chat-bubble-card">
          {message.reply_to && <button type="button" className="chat-message-quote" onClick={() => { const id = message.reply_to!.message_id; if (!locate(id)) { locatedRef.current = null; setQuoteTarget({id,route:targetId}); } }}>
            <strong>{message.reply_to.sender.display_name ?? message.reply_to.sender.id}</strong>
            <span>{renderQuote(message.reply_to)}</span>
          </button>}
          {renderBody(message,sendCard,submissions.get(message.id),locate)}
        </div>
      </div>
    </div>;
  }
  const selfParticipant = conversation.participants.find(p => p.type === "user" && (p.user_id === selfUserId || p.id === selfUserId));
  function optimisticBubble(item: (typeof tailOptimistic)[number]) {
    const projected = optimisticItemToMessage(item, selfParticipant);
    const name = projected.sender.display_name || projected.sender.id;
    const isFailed = item.state === "failed_retryable" || item.state === "failed_non_retryable";
    return <div key={item.key} id={`thread-message-${item.key}`} data-message-id={item.key} data-optimistic-state={item.state}
      className="chat-thread-message chat-thread-message--optimistic">
      {renderAvatar(projected)}
      <div className="chat-thread-message-body">
        <div className="chat-thread-byline">
          <strong>{name}</strong>
          <time dateTime={projected.created_at}>{formatHM(projected.created_at)}</time>
          <OptimisticStatusSlot
            item={item}
            onRetry={() => retryOptimisticSend(optimisticOwner, item.key)}
            onReedit={() => handleReedit(item.key)}
          />
        </div>
        <div
          className="chat-bubble-card"
          onContextMenu={isFailed ? event => {
            event.preventDefault();
            setOptimisticMenu({ key: item.key, anchor: { x: event.clientX, y: event.clientY } });
          } : undefined}
          onTouchStart={isFailed ? event => {
            const touch = event.touches[0];
            if (!touch) return;
            const anchor = { x: touch.clientX, y: touch.clientY };
            if (optimisticLongPressRef.current !== null) window.clearTimeout(optimisticLongPressRef.current);
            optimisticLongPressRef.current = window.setTimeout(() => {
              optimisticLongPressRef.current = null;
              setOptimisticMenu({ key: item.key, anchor });
            }, 450);
          } : undefined}
          onTouchEnd={() => {
            if (optimisticLongPressRef.current !== null) {
              window.clearTimeout(optimisticLongPressRef.current);
              optimisticLongPressRef.current = null;
            }
          }}
          onTouchMove={() => {
            if (optimisticLongPressRef.current !== null) {
              window.clearTimeout(optimisticLongPressRef.current);
              optimisticLongPressRef.current = null;
            }
          }}
        >
          {projected.reply_to && <button type="button" className="chat-message-quote" onClick={() => { const id = projected.reply_to!.message_id; if (!locate(id)) { locatedRef.current = null; setQuoteTarget({id,route:targetId}); } }}>
            <strong>{projected.reply_to.sender.display_name ?? projected.reply_to.sender.id}</strong>
            <span>{renderQuote(projected.reply_to)}</span>
          </button>}
          {renderBody(projected, sendCard, undefined, locate)}
        </div>
      </div>
    </div>;
  }
  const actors = data ? [data.root, ...data.items.map(item => item.message)]
    .map(message => ({ ...message.sender, user_id: message.sender_user_id })) : [];
  return <AvatarIdentities actors={actors}><aside className="chat-thread-column" aria-label={t("chat.messagePane.threadTitle")}>
    <header className="chat-pane-header">
      {isMobile && <button type="button" className="chat-pane-back" onClick={onClose} aria-label={t("common.back", "Back")}><ArrowLeft size={20}/></button>}
      <div className="chat-pane-header-body"><h2 className="chat-pane-title"><PanelRight size={14} aria-hidden="true" />{t("chat.messagePane.threadTitle")}</h2>
        {isMobile && <span className="chat-thread-source">{conversation.title}</span>}
      </div>
      {conversation.type === "group" && canWrite && data && <button type="button" className="chat-thread-follow"
        aria-label={t("chat.messagePane.follow")} title={t(data.following ? "chat.messagePane.unfollowThread" : "chat.messagePane.follow")}
        disabled={updatingFollow} aria-pressed={data.following} onClick={() => void toggleFollow()}>
        {data.following ? <BellRing size={17} /> : <Bell size={17} />}
      </button>}
      {!isMobile && <button type="button" className="chat-pane-back" onClick={onClose} aria-label={t("common.close", "Close")}><X size={18}/></button>}
    </header>
    <div ref={scrollerRef} className="chat-pane-messages" onScroll={trackScroll}>
      <div className="chat-pane-message-list">
        {data && <>{bubble(data.root)}
          {(() => { const replyCount = data.root.thread?.reply_count ?? data.items.filter(item => !item.message.system_notice).length; return <div className="chat-thread-replies" role="separator">{t("chat.messagePane.threadCount", {n: replyCount, count: replyCount})}</div>; })()}
          {nextCursor && !olderError && <button type="button" className="tasks-button" disabled={fetchingOlder || (!cursors.length && latest.isFetching)} onClick={loadOlder}>
            {t(pausedOlder ? "chat.messagePane.savedMiss" : fetchingOlder ? "common.loading" : "chat.messagePane.olderReplies")}
          </button>}
          <DesktopHistoryRows id={conversation.id} root={rootId} onlineIds={new Set(data.items.map(item => item.message.id))}/>
          {data.items.map(item => bubble(item.message))}
          {tailOptimistic.map(item => optimisticBubble(item))}
        </>}
        {!data && !denied && <DesktopHistoryRows id={conversation.id} onlyId={rootId}/>}
        {!data && !denied && <DesktopHistoryRows id={conversation.id} root={rootId} empty={needsConnection ? <p role="status">{t("chat.messagePane.savedMiss")}</p> : !latest.isError && <p role="status">{t("common.loading")}</p>} />}
        {(latest.isError || olderError) && <button className="tasks-button" onClick={() => void (rejectedPage ?? olderError ?? latest).refetch()}>{t("chat.messagePane.threadRetry")}</button>}
      </div>
    </div>
    {error && <p role="alert" className="tasks-notice">{error}</p>}
    {canWrite && data && <form className="chat-pane-composer" onSubmit={event => { event.preventDefault(); send(); }}>
      {replyTo && <div className="chat-composer-reply"><div><strong>{t("chat.messagePane.reply")} {replyTo.sender.display_name ?? replyTo.sender.id}</strong>
        <span>{renderQuote(replyTo)}</span></div>
        <button type="button" aria-label={t("common.cancel")} onClick={() => { save({replyTo: undefined}); inputRef.current?.focus(); }}>×</button></div>}
      <AttachmentDropzone className="chat-pane-composer-dropzone" onAdd={addFiles}>
        <div className="chat-composer-input">
        {uploads.length > 0 && <div className="chat-pane-composer-chips">
          {uploads.map(item => <ComposerAttachmentCard key={item.id} item={item} busy={false} retryClock={retryClock}
            onRemove={() => setUploads(current => current.filter(file => file.id !== item.id))} onRetry={() => void upload(item)} />)}
        </div>}
        <div className="chat-pane-composer-row">
        <ComposerAttachmentButton onAdd={addFiles} disabled={false} />
        {mentionMatch && <MentionPicker candidates={mentionCandidates} query={mentionMatch[1]} onClose={() => save({draft: draft.replace(MENTION_RE, "")})}
          onSelect={candidate => {
            const label = "@" + candidate.display_name;
            save({draft: draft.slice(0, mentionMatch.index) + label + " ", draftMentions: [...mentions, {label, type: "user", target_id: candidate.user_id}]});
            inputRef.current?.focus();
          }}/>}
        <div className="chat-composer-highlight-wrapper"><textarea ref={inputRef} className="chat-pane-composer-input" rows={1}
          value={draft} placeholder={t("chat.messagePane.threadPlaceholder")} aria-label={t("chat.messagePane.threadTitle")}
          onPaste={event => pasteComposerImages(event, addFiles)}
          onChange={event => save({draft: event.target.value})} onKeyDown={event => {
            if (handleNativeComposerEnter(event, isMobile)) return;
            if (event.key === "Enter" && !mentionMatch && !event.shiftKey) {
              event.preventDefault();
              send();
            }
          }}/></div>
        <button type="submit" className="chat-pane-composer-send" disabled={!uploadsReady || (!draft.trim() && !uploads.length)} aria-label={t("chat.messagePane.send", "Send")}>
          <ArrowUp size={18}/></button>
      </div></div></AttachmentDropzone>
    </form>}
    {optimisticMenu && (() => {
      const menuItem = tailOptimistic.find(candidate => candidate.key === optimisticMenu.key);
      if (!menuItem) return null;
      return (
        <OptimisticFailedContextMenu
          item={menuItem}
          anchor={optimisticMenu.anchor}
          onRetry={() => retryOptimisticSend(optimisticOwner, menuItem.key)}
          onReedit={() => handleReedit(menuItem.key)}
          onCancelSend={() => deleteOptimisticSend(optimisticOwner, menuItem.key)}
          onClose={() => setOptimisticMenu(null)}
        />
      );
    })()}
    <ReeditConflictDialog
      open={pendingReeditKey !== null}
      onCancel={() => setPendingReeditKey(null)}
      onConfirm={() => {
        const key = pendingReeditKey;
        setPendingReeditKey(null);
        if (key) applyReedit(key);
      }}
    />
  </aside></AvatarIdentities>;
}
