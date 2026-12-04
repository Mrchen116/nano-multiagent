import { DesktopHistoryRows, restoreDesktopReadingAnchor, useDesktopHistory } from "../desktop-history-view";
import { chatRelayHttp } from '@nano/product-contracts/im-chat-http';
import { randomUuid } from "../../../random-uuid";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowUp, Bell, BellRing, PanelRight, Reply, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { authFetchJson } from "../../auth/auth-fetch";
import { createMessage } from "../chat-api";
import type { Conversation, Message, MentionCandidate, ReplyReference } from "../chat-types";
import { AttachmentDropzone } from "../attachments/attachment-dropzone";
import { ComposerAttachmentCard, useUploadRetryClock } from "../attachments/composer-attachment-card";
import { AttachmentUploadError, pasteComposerImages, uploadOneAttachment } from "../attachments/use-attachment-upload";
import { composerStoreFor, EMPTY_COMPOSER_SNAPSHOT, useComposerDraft, threadDraftKey, writeComposerSnapshot, type ComposerSnapshot, type ComposerUpload } from "./composer-draft-store";
import { ComposerAttachmentButton, useComposerHeight } from "./composer-controls";
import { formatHM } from "../message-time";
import type { InteractionReplyInput } from "../interactive/types";
import { MentionPicker } from "./mention-picker";
import { MENTION_RE, reconstructWireContent } from "./mention-parser";

import { AvatarIdentities } from "./avatar";

interface ThreadPage {
  root: Message;
  following: boolean;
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
  renderReceipt?(message: Message): ReactNode;
  renderQuote(reference: ReplyReference): ReactNode;
}

/** A reader and composer scoped to one root, including its own scroll and draft state. */
export function ThreadColumn({ conversation, rootId, targetId, selfUserId, composerStore, mentionCandidates, isMobile,
  onRead, onSent, onClose, renderAvatar, renderBody, renderQuote, renderReceipt }: ThreadColumnProps) {
  const { t } = useTranslation();
  const {session:desktopHistory} = useDesktopHistory();
  const queryClient = useQueryClient();
  const key = ["chat", "thread", conversation.id, rootId, selfUserId];
  const params = {conversation_id:conversation.id,root_id:rootId};
  const thread = useQuery({
    queryKey: key, queryFn: async ({signal}) => {
      const op = chatRelayHttp.thread.request({params});
      return op.decode(await authFetchJson(op.path,{...op.init,signal},"readThread"));
    }, gcTime: 0,
    retry: (count,error) => ![403,404,422].includes((error as {status?:number}).status ?? 0) && count < 3,
  });
  const {isError,refetch} = thread;
  const needsConnection = desktopHistory && (thread.fetchStatus === "paused" || !navigator.onLine || isError);
  const status = (thread.error as {status?:number} | null)?.status;
  const goneRoot = (status === 404 && thread.error?.message.endsWith("thread root not found"))
    || (status === 422 && thread.error?.message.endsWith("thread root is not available"));
  const denied = goneRoot || status === 403 || status === 404;
  const data = denied ? undefined : thread.data;
  useEffect(() => {
    if (!denied || !desktopHistory) return;
    void desktopHistory.invalidate({action:"forget",conversation_id:conversation.id,...(goneRoot ? {message_id:rootId} : {})}).catch(() => {});
  },[denied,goneRoot,desktopHistory,conversation.id,rootId]);
  const store = composerStore ?? composerStoreFor(selfUserId ?? null);
  const draftKey = threadDraftKey(conversation.id, rootId);
  const { snapshot, readDraft, sending, isSending, setSending } = useComposerDraft(store, draftKey, conversation.id);
  const {draft, draftMentions: mentions, replyTo, uploads = []} = snapshot;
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
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const locatedRef = useRef<string | null>(null);
  const readRef = useRef<string | undefined>(undefined);

  const lastId = data?.items.at(-1)?.message.id;
  const canWrite = conversation.can_write !== false;
  const mentionMatch = conversation.type === "group" ? MENTION_RE.exec(draft) : null;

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
  function locate(id: string) {
    const element = document.getElementById(`thread-message-${id}`);
    if (!element) return false;
    setHighlight(id);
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
  useLayoutEffect(() => {
    if (!data) return;
    if (targetId && targetId !== locatedRef.current && locate(targetId)) {
      locatedRef.current = targetId;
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
  }, [data, targetId]);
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
    if (sending || !files.length) return;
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
    queryClient.setQueryData<ThreadPage>(key, page => page && ({...page, following: true,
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
  async function send() {
    const submitted = readDraft();
    const files = submitted.uploads ?? [];
    const text = reconstructWireContent(submitted.draft.trim(), submitted.draftMentions);
    const attachments = files.flatMap(item => item.attachment ? [item.attachment] : []);
    if ((!text && !attachments.length) || files.some(file => file.status !== "ready") || isSending()) return;
    setSending(true);
    setError("");
    const idempotencyKey = submitted.revision ?? randomUuid();
    if (!submitted.revision) save({revision: idempotencyKey});
    try {
      const created = await createMessage({conversationId: conversation.id, content: text,
        ...(attachments.length ? {attachments} : {}), threadRootMessageId: rootId, replyToMessageId: submitted.replyTo?.message_id, idempotencyKey});
      appendReply(created);
      if (readDraft().revision === idempotencyKey) save(EMPTY_COMPOSER_SNAPSHOT);
    } catch {
      setError(t("chat.messagePane.sendError"));
    } finally {
      setSending(false);
    }
  }
  async function toggleFollow() {
    if (!data || updatingFollow) return;
    setUpdatingFollow(true);
    setError("");
    try {
      const following = !data.following;
      const op = chatRelayHttp.follow.request({params,body:{following}});
      const result = op.decode(await authFetchJson(op.path,op.init,"followThread"));
      queryClient.setQueryData<ThreadPage>(key, page => page && {...page, following:result.following});
      void queryClient.invalidateQueries({queryKey: ["chat", "conversations"]});
    } catch {
      setError(t("chat.messagePane.threadFollowError"));
    } finally {
      setUpdatingFollow(false);
    }
  }
  function bubble(message: Message) {
    if (message.system_notice) {
      return <div key={message.id} id={`thread-message-${message.id}`} data-message-id={message.id} tabIndex={-1}
        className={`chat-bubble-system${highlight === message.id ? " im-work-message-target" : ""}`}>
        {message.content}
      </div>;
    }
    const sender = message.sender;
    const name = sender.display_name || sender.id;

    return <div key={message.id} id={`thread-message-${message.id}`} data-message-id={message.id} tabIndex={-1}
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
            <button type="button" className="chat-message-action" disabled={sending} title={t("chat.messagePane.reply")} aria-label={t("chat.messagePane.reply")}
              onClick={() => { save({replyTo: {message_id: message.id, sender, content: message.content, attachments: message.attachments}}); inputRef.current?.focus(); }}><Reply size={16} /></button>
          </div>}
        </div>
        <div className="chat-bubble-card">
          {message.reply_to && <button type="button" className="chat-message-quote" onClick={() => locate(message.reply_to!.message_id)}>
            <strong>{message.reply_to.sender.display_name ?? message.reply_to.sender.id}</strong>
            <span>{renderQuote(message.reply_to)}</span>
          </button>}
          {renderBody(message,sendCard,submissions.get(message.id),locate)}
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
          {(() => { const replyCount = data.items.filter(item => !item.message.system_notice).length; return <div className="chat-thread-replies" role="separator">{t("chat.messagePane.threadCount", {n: replyCount, count: replyCount})}</div>; })()}
          <DesktopHistoryRows id={conversation.id} root={rootId} onlineIds={new Set(data.items.map(item => item.message.id))}/>
          {data.items.map(item => bubble(item.message))}
        </>}
        {!data && !denied && <DesktopHistoryRows id={conversation.id} onlyId={rootId}/>}
        {!data && !denied && <DesktopHistoryRows id={conversation.id} root={rootId} empty={needsConnection ? <p role="status">{t("chat.messagePane.savedMiss")}</p> : !isError && <p role="status">{t("common.loading")}</p>} />}
        {isError && <button className="tasks-button" onClick={() => void refetch()}>{t("chat.messagePane.threadRetry")}</button>}
      </div>
    </div>
    {error && <p role="alert" className="tasks-notice">{error}</p>}
    {canWrite && data && <form className="chat-pane-composer" onSubmit={event => { event.preventDefault(); void send(); }}>
      {replyTo && <div className="chat-composer-reply"><div><strong>{t("chat.messagePane.reply")} {replyTo.sender.display_name ?? replyTo.sender.id}</strong>
        <span>{renderQuote(replyTo)}</span></div>
        <button type="button" aria-label={t("common.cancel")} disabled={sending} onClick={() => { save({replyTo: undefined}); inputRef.current?.focus(); }}>×</button></div>}
      <AttachmentDropzone className="chat-pane-composer-dropzone" onAdd={addFiles} disabled={sending}>
        <div className="chat-composer-input">
        {uploads.length > 0 && <div className="chat-pane-composer-chips">
          {uploads.map(item => <ComposerAttachmentCard key={item.id} item={item} busy={sending} retryClock={retryClock}
            onRemove={() => setUploads(current => current.filter(file => file.id !== item.id))} onRetry={() => void upload(item)} />)}
        </div>}
        <div className="chat-pane-composer-row">
        <ComposerAttachmentButton onAdd={addFiles} disabled={sending} />
        {mentionMatch && <MentionPicker candidates={mentionCandidates} query={mentionMatch[1]} onClose={() => save({draft: draft.replace(MENTION_RE, "")})}
          onSelect={candidate => {
            const label = "@" + candidate.display_name;
            save({draft: draft.slice(0, mentionMatch.index) + label + " ", draftMentions: [...mentions, {label, type: "user", target_id: candidate.user_id}]});
            inputRef.current?.focus();
          }}/>}
        <div className="chat-composer-highlight-wrapper"><textarea ref={inputRef} className="chat-pane-composer-input" rows={1}
          value={draft} disabled={sending} placeholder={t("chat.messagePane.threadPlaceholder")} aria-label={t("chat.messagePane.threadTitle")}
          onPaste={event => pasteComposerImages(event, addFiles)}
          onChange={event => save({draft: event.target.value})} onKeyDown={event => {
            if (event.key === "Enter" && !isMobile && !mentionMatch && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void send();
            }
          }}/></div>
        <button type="submit" className="chat-pane-composer-send" disabled={sending || !uploadsReady || (!draft.trim() && !uploads.length)} aria-label={t("chat.messagePane.send", "Send")}>
          <ArrowUp size={18}/></button>
      </div></div></AttachmentDropzone>
    </form>}
  </aside></AvatarIdentities>;
}
