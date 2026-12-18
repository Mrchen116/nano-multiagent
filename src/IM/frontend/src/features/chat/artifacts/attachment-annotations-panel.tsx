import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, MessageSquarePlus, Send, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { createMessage, listAttachmentAnnotations } from "../chat-api";
import type { AttachmentAnnotationAnchor } from "../chat-types";
import {
  anchorQuoteText,
  formatAnchorBadgeLabel,
  sortAttachmentAnnotations,
} from "./attachment-annotations";

/**
 * Collapsible per-attachment annotation drawer embedded inside the Artifact Panel.
 *
 * Shows strictly annotations anchored to this `(attachment_message_id, attachment_url)` inside
 * the host message's Thread, supports anchor-sorted click-to-jump, and posts new annotations
 * without creating nested threads.
 */
export function AttachmentAnnotationsPanel({
  conversationId,
  messageId,
  threadRootMessageId,
  attachmentUrl,
  canWrite,
  zh,
  expanded,
  draftAnchor,
  headingOrder,
  onCountChange,
  onClearDraftAnchor,
  onJumpToAnchor,
  onOpenHostThread,
}: {
  conversationId: string;
  messageId: string;
  threadRootMessageId?: string;
  attachmentUrl: string;
  canWrite: boolean;
  zh: boolean;
  expanded: boolean;
  draftAnchor: AttachmentAnnotationAnchor | null;
  headingOrder?: ReadonlyMap<string, number>;
  onCountChange?(count: number): void;
  onClearDraftAnchor(): void;
  onJumpToAnchor(anchor: AttachmentAnnotationAnchor): void;
  onOpenHostThread?(threadRootMessageId: string): void;
}) {
  const queryClient = useQueryClient();
  const [comment, setComment] = useState("");
  const [submitError, setSubmitError] = useState<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  const queryKey = useMemo(
    () => ["chat", "attachment-annotations", conversationId, messageId, attachmentUrl] as const,
    [conversationId, messageId, attachmentUrl],
  );

  const annotationsQuery = useQuery({
    queryKey,
    queryFn: () => listAttachmentAnnotations(conversationId, messageId, attachmentUrl),
    enabled: Boolean(conversationId && messageId && attachmentUrl),
    staleTime: 10_000,
  });

  const sortedItems = useMemo(
    () => sortAttachmentAnnotations(annotationsQuery.data?.items ?? [], headingOrder),
    [annotationsQuery.data?.items, headingOrder],
  );

  useEffect(() => {
    onCountChange?.(sortedItems.length);
  }, [sortedItems.length, onCountChange]);

  useEffect(() => {
    if (draftAnchor && expanded) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [draftAnchor, expanded]);

  const hostThreadRootId = annotationsQuery.data?.thread_root_message_id ?? threadRootMessageId ?? messageId;
  const threadRootReady = Boolean(annotationsQuery.data?.thread_root_message_id || threadRootMessageId);
  const submitBlockedByLoad = !threadRootReady && (annotationsQuery.isLoading || annotationsQuery.isError);

  const postMutation = useMutation({
    mutationFn: async (payload: { content: string; anchor: AttachmentAnnotationAnchor }) => {
      return createMessage({
        conversationId,
        content: payload.content,
        threadRootMessageId: hostThreadRootId,
        attachmentAnnotation: {
          attachment_message_id: messageId,
          attachment_url: attachmentUrl,
          anchor: payload.anchor,
        },
      });
    },
    onSuccess: () => {
      setComment("");
      setSubmitError(null);
      onClearDraftAnchor();
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({ queryKey: ["chat", "messages", conversationId] });
      void queryClient.invalidateQueries({ queryKey: ["chat", "thread", conversationId] });
      void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
    },
    onError: (err) => {
      setSubmitError(
        err instanceof Error ? err.message : zh ? "发送批注失败，请重试" : "Failed to post annotation.",
      );
    },
  });

  if (!expanded) return null;

  function handleSubmit(event?: React.FormEvent) {
    event?.preventDefault();
    if (!canWrite || !draftAnchor || postMutation.isPending || submitBlockedByLoad) return;
    const trimmed = comment.trim();
    if (!trimmed) return;
    setSubmitError(null);
    postMutation.mutate({ content: trimmed, anchor: draftAnchor });
  }

  const draftQuote = draftAnchor ? anchorQuoteText(draftAnchor) : undefined;

  return (
    <section
      className="artifact-annotations-panel"
      aria-label={zh ? "附件批注" : "Attachment annotations"}
      data-testid="artifact-annotations-panel"
    >
      <div className="artifact-annotations-header">
        <span className="artifact-annotations-title">
          {zh ? `批注 (${sortedItems.length})` : `Annotations (${sortedItems.length})`}
        </span>
        {onOpenHostThread && sortedItems.length > 0 && (
          <button
            type="button"
            className="artifact-annotations-thread-link"
            data-testid="artifact-annotations-open-thread"
            onClick={() => onOpenHostThread(hostThreadRootId)}
          >
            <span>{zh ? "查看原话题" : "Open Thread"}</span>
            <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
      </div>

      {canWrite && draftAnchor && (
        <form
          className="artifact-annotations-composer"
          data-testid="artifact-annotation-composer"
          onSubmit={handleSubmit}
        >
          <div className="artifact-annotations-draft-anchor">
            <span className="artifact-annotation-badge" data-testid="artifact-draft-anchor-badge">
              {formatAnchorBadgeLabel(draftAnchor, zh)}
            </span>
            {draftQuote && (
              <span className="artifact-annotation-draft-quote" title={draftQuote}>
                “{draftQuote.slice(0, 96)}”
              </span>
            )}
            <button
              type="button"
              className="artifact-annotations-clear-btn"
              aria-label={zh ? "取消批注锚点" : "Clear annotation anchor"}
              onClick={onClearDraftAnchor}
            >
              <X size={13} strokeWidth={2} aria-hidden="true" />
            </button>
          </div>
          <div className="artifact-annotations-input-row">
            <textarea
              ref={inputRef}
              className="artifact-annotations-textarea"
              data-testid="artifact-annotation-input"
              rows={2}
              value={comment}
              onChange={e => setComment(e.target.value)}
              onKeyDown={e => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={zh ? "写下对这个位置的意见或修改建议…（⌘/Ctrl+Enter 发送）" : "Add feedback for this location… (Cmd/Ctrl+Enter to send)"}
              disabled={postMutation.isPending}
            />
            <button
              type="submit"
              className="artifact-annotations-submit"
              data-testid="artifact-annotation-submit"
              disabled={postMutation.isPending || submitBlockedByLoad || !comment.trim()}
              aria-label={zh ? "发送批注" : "Post annotation"}
            >
              <Send size={13} strokeWidth={2} aria-hidden="true" />
              <span>{postMutation.isPending ? (zh ? "发送中" : "Sending") : (zh ? "发送" : "Post")}</span>
            </button>
          </div>
          {annotationsQuery.isError && !threadRootReady && (
            <p className="artifact-annotations-error" role="alert">
              {zh ? "无法定位原话题，请重试加载批注。" : "Unable to resolve host thread. Retry loading annotations."}
              {" "}
              <button type="button" className="artifact-annotations-thread-link" onClick={() => void annotationsQuery.refetch()}>
                {zh ? "重试" : "Retry"}
              </button>
            </p>
          )}
          {submitError && (
            <p className="artifact-annotations-error" role="alert">
              {submitError}
            </p>
          )}
        </form>
      )}

      <div className="artifact-annotations-list" data-testid="artifact-annotations-list">
        {annotationsQuery.isLoading ? (
          <p className="artifact-annotations-empty">{zh ? "正在加载批注…" : "Loading annotations…"}</p>
        ) : sortedItems.length === 0 ? (
          <p className="artifact-annotations-empty">
            <MessageSquarePlus size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>
              {zh
                ? "暂无批注。选中代码行/文本/表格行、框选 HTML 区域或点击音视频时间点即可批注。"
                : "No annotations yet. Select lines, Markdown text, CSV rows, an HTML region, or a media timestamp to annotate."}
            </span>
          </p>
        ) : (
          sortedItems.map((item) => {
            const anchor = item.attachment_annotation?.anchor;
            if (!anchor) return null;
            const quote = anchorQuoteText(anchor);
            const author = item.sender.display_name ?? item.sender.id;
            return (
              <button
                key={item.id}
                type="button"
                className="artifact-annotation-item"
                data-testid={`artifact-annotation-item-${item.id}`}
                onClick={() => onJumpToAnchor(anchor)}
              >
                <div className="artifact-annotation-item-top">
                  <span className="artifact-annotation-badge">{formatAnchorBadgeLabel(anchor, zh)}</span>
                  <span className="artifact-annotation-author">{author}</span>
                </div>
                {quote && <div className="artifact-annotation-quote">“{quote.slice(0, 120)}”</div>}
                <div className="artifact-annotation-body">{item.content}</div>
              </button>
            );
          })
        )}
      </div>
    </section>
  );
}
