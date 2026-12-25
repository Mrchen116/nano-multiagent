import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Check, ListPlus, MessageSquarePlus, Pencil, Plus, Send, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { randomUuid } from "../../../random-uuid";
import { createMessage, listAttachmentAnnotations } from "../chat-api";
import { isImeComposing } from "../ime-guard";
import type { AttachmentAnnotationAnchor } from "../chat-types";
import {
  MAX_ANNOTATION_COMMENT_LENGTH,
  MAX_DRAFTS_PER_ATTACHMENT,
  anchorQuoteText,
  anchorsOverlapSpot,
  enforceAnnotationAnchorByteBudget,
  expandAttachmentAnnotations,
  formatAnchorBadgeLabel,
  serializeAnnotationAnchorKey,
  sortAnnotationEntries,
  type AnnotationEntry,
  type QueuedDraftAnnotation,
  type SaveQueuedDraftsResult,
} from "./attachment-annotations";

export type { AnnotationEntry, QueuedDraftAnnotation };

export interface AnchorScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface LiveAnchorPosition {
  rect: AnchorScreenRect | null;
  inView: boolean;
  edge?: "top" | "bottom";
}

export interface InspectAnchorTarget {
  anchor: AttachmentAnnotationAnchor;
  rect: AnchorScreenRect;
}

const POPOVER_GAP = 10;
const BOUNDARY_MARGIN = 12;
const DEFAULT_POPOVER_WIDTH = 340;
const DEFAULT_POPOVER_HEIGHT = 176;

function computeAnchoredPopoverPosition(
  anchorRect: AnchorScreenRect | null,
  boundaryEl: HTMLElement | null,
  popoverWidth: number,
  popoverHeight: number,
): { left: number; top: number; width: number; placement: "below" | "above" } {
  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const b = boundaryEl?.getBoundingClientRect();
  const minLeft = (b ? Math.max(0, b.left) : 0) + BOUNDARY_MARGIN;
  const maxRight = (b ? Math.min(vw, b.right) : vw) - BOUNDARY_MARGIN;
  const minTop = (b ? Math.max(0, b.top) : 0) + BOUNDARY_MARGIN;
  const maxBottom = (b ? Math.min(vh, b.bottom) : vh) - BOUNDARY_MARGIN;

  const availWidth = Math.max(220, maxRight - minLeft);
  const width = Math.min(popoverWidth, availWidth);

  if (!anchorRect) {
    const left = Math.max(minLeft, minLeft + (availWidth - width) / 2);
    const top = Math.max(minTop, Math.min(maxBottom - popoverHeight, minTop + 48));
    return { left, top, width, placement: "below" };
  }

  const desiredLeft = anchorRect.left + Math.min(anchorRect.width, width) / 2 - width / 2;
  const left = Math.max(minLeft, Math.min(maxRight - width, desiredLeft));

  const belowTop = anchorRect.bottom + POPOVER_GAP;
  if (belowTop + popoverHeight <= maxBottom) {
    return { left, top: belowTop, width, placement: "below" };
  }
  const aboveTop = anchorRect.top - POPOVER_GAP - popoverHeight;
  if (aboveTop >= minTop) {
    return { left, top: aboveTop, width, placement: "above" };
  }
  return {
    left,
    top: Math.max(minTop, Math.min(maxBottom - popoverHeight, belowTop)),
    width,
    placement: "below",
  };
}

/**
 * Per-attachment annotations controller (Raft-style):
 * 1. Anchored floating compose popover (`createPortal`) with "Add to review" + "Post now".
 * 2. Anchored floating in-place comment card (`inspectTarget`) when clicking persistent document
 *    markers (gutter dots, Markdown/PDF highlights, HTML/Image pins, or media timestamp chips).
 * 3. Collapsible review & annotations drawer (`expanded`) with inline draft editing,
 *    single-draft send, batch "Submit all (N)", and posted annotations list.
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
  draftAnchorRect,
  inspectTarget,
  boundaryRef,
  resolveLiveAnchorPosition,
  trackingRevision = 0,
  orphanedAnnotationIds,
  headingOrder,
  queuedDrafts = [],
  externalSyncNotice,
  storageQuotaWarning = false,
  onQueueDraft,
  onUpdateQueuedDraft,
  onRemoveQueuedDraft,
  onRemoveSentQueuedDrafts,
  onBeforeSubmitQueued,
  onClearQueuedDrafts,
  onCountChange,
  onPostedAnchorsChange,
  onPostedEntriesChange,
  onClearDraftAnchor,
  onCloseInspect,
  onAddNoteAtAnchor,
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
  draftAnchorRect?: AnchorScreenRect | null;
  inspectTarget?: InspectAnchorTarget | null;
  boundaryRef?: React.RefObject<HTMLElement | null>;
  resolveLiveAnchorPosition?(anchor: AttachmentAnnotationAnchor, mode: "draft" | "inspect"): LiveAnchorPosition | null;
  trackingRevision?: number;
  orphanedAnnotationIds?: ReadonlySet<string>;
  headingOrder?: ReadonlyMap<string, number>;
  queuedDrafts?: readonly QueuedDraftAnnotation[];
  externalSyncNotice?: string | null;
  storageQuotaWarning?: boolean;
  onQueueDraft?(anchor: AttachmentAnnotationAnchor, content: string): boolean | SaveQueuedDraftsResult | void;
  onUpdateQueuedDraft?(draftId: string, content: string): boolean | SaveQueuedDraftsResult | void;
  onRemoveQueuedDraft?(draftId: string): void;
  onRemoveSentQueuedDrafts?(items: readonly QueuedDraftAnnotation[]): void;
  onBeforeSubmitQueued?(items: readonly QueuedDraftAnnotation[]): { ok: true } | { ok: false; message: string };
  onClearQueuedDrafts?(): void;
  onCountChange?(count: number): void;
  onPostedAnchorsChange?(anchors: AttachmentAnnotationAnchor[]): void;
  onPostedEntriesChange?(entries: AnnotationEntry[]): void;
  onClearDraftAnchor(): void;
  onCloseInspect?(): void;
  onAddNoteAtAnchor?(anchor: AttachmentAnnotationAnchor, rect: AnchorScreenRect): void;
  onJumpToAnchor(anchor: AttachmentAnnotationAnchor): void;
  onOpenHostThread?(threadRootMessageId: string): void;
}) {
  const queryClient = useQueryClient();
  const [draftCommentsByAnchor, setDraftCommentsByAnchor] = useState<Map<string, string>>(() => new Map());
  const [composeError, setComposeError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [editingDraftText, setEditingDraftText] = useState("");
  const activeAnchorKey = useMemo(
    () =>
      draftAnchor
        ? `${conversationId}\0${messageId}\0${attachmentUrl}\0${serializeAnnotationAnchorKey(draftAnchor)}`
        : null,
    [conversationId, messageId, attachmentUrl, draftAnchor],
  );
  const comment = activeAnchorKey ? (draftCommentsByAnchor.get(activeAnchorKey) ?? "") : "";
  const prevAnchorKeyRef = useRef<string | null>(activeAnchorKey);

  const setCommentForActiveAnchor = (value: string) => {
    if (!activeAnchorKey) return;
    setDraftCommentsByAnchor(prev => {
      const next = new Map(prev);
      if (value.length === 0) {
        next.delete(activeAnchorKey);
      } else {
        next.set(activeAnchorKey, value);
      }
      return next;
    });
  };

  const clearCommentForAnchorKey = (anchorKey: string | null) => {
    if (!anchorKey) return;
    setDraftCommentsByAnchor(prev => {
      if (!prev.has(anchorKey)) return prev;
      const next = new Map(prev);
      next.delete(anchorKey);
      return next;
    });
  };

  useEffect(() => {
    if (prevAnchorKeyRef.current !== activeAnchorKey) {
      prevAnchorKeyRef.current = activeAnchorKey;
      directAttempt.current = null;
      setComposeError(null);
    }
  }, [activeAnchorKey]);
  const mutationKey = ["annotation-send", conversationId, messageId, attachmentUrl] as const;
  const sendingQueue = useIsMutating({ mutationKey }) > 0;
  const directAttempt = useRef<string | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const popoverRef = useRef<HTMLFormElement | null>(null);
  const edgePillRef = useRef<HTMLButtonElement | null>(null);
  const pendingFocusOnReturnRef = useRef(false);
  const inspectPopoverRef = useRef<HTMLDivElement | null>(null);
  const [popoverCoords, setPopoverCoords] = useState<{
    left: number;
    top: number;
    width: number;
    placement: "below" | "above";
  } | null>(null);
  const [draftOffscreenEdge, setDraftOffscreenEdge] = useState<"top" | "bottom" | null>(null);
  const [draftEdgeCoords, setDraftEdgeCoords] = useState<{ left: number; top: number } | null>(null);
  const [inspectCoords, setInspectCoords] = useState<{
    left: number;
    top: number;
    width: number;
    placement: "below" | "above";
  } | null>(null);
  const [inspectOffscreen, setInspectOffscreen] = useState(false);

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

  const sortedEntries = useMemo(
    () =>
      sortAnnotationEntries(
        expandAttachmentAnnotations(annotationsQuery.data?.items ?? [], attachmentUrl),
        headingOrder,
      ),
    [annotationsQuery.data?.items, attachmentUrl, headingOrder],
  );

  useEffect(() => {
    onCountChange?.(sortedEntries.length);
  }, [sortedEntries.length, onCountChange]);

  useEffect(() => {
    onPostedEntriesChange?.(sortedEntries);
    if (!onPostedAnchorsChange) return;
    onPostedAnchorsChange(sortedEntries.map((entry) => entry.anchor));
  }, [sortedEntries, onPostedAnchorsChange, onPostedEntriesChange]);

  useEffect(() => {
    if (draftAnchor && canWrite) {
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [draftAnchor, canWrite]);

  useEffect(() => {
    if (draftAnchor && canWrite && draftOffscreenEdge === null && pendingFocusOnReturnRef.current) {
      pendingFocusOnReturnRef.current = false;
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [draftAnchor, canWrite, draftOffscreenEdge]);

  useEffect(() => {
    if (!draftAnchor) pendingFocusOnReturnRef.current = false;
  }, [draftAnchor]);

  useLayoutEffect(() => {
    if (!draftAnchor || !canWrite) {
      setPopoverCoords(null);
      setDraftOffscreenEdge(null);
      setDraftEdgeCoords(null);
      return;
    }
    let rafId: number | null = null;
    const updatePosition = () => {
      rafId = null;
      const boundaryEl = boundaryRef?.current ?? null;
      const live = resolveLiveAnchorPosition?.(draftAnchor, "draft") ?? null;
      const effectiveRect = live ? live.rect : (draftAnchorRect ?? null);
      if (live && !live.inView) {
        const previewEl = boundaryEl?.querySelector<HTMLElement>(".artifact-body") ?? boundaryEl;
        const b = previewEl?.getBoundingClientRect();
        const edge: "top" | "bottom" =
          live.edge ??
          (effectiveRect && b && effectiveRect.bottom < b.top ? "top" : "bottom");
        setDraftOffscreenEdge(edge);
        if (b && b.width > 0 && b.height > 0) {
          setDraftEdgeCoords({
            left: Math.max(12, b.left + b.width / 2),
            top: edge === "top" ? Math.max(12, b.top + 10) : Math.max(12, b.bottom - 44),
          });
        } else {
          setDraftEdgeCoords({
            left: typeof window !== "undefined" ? window.innerWidth / 2 : 640,
            top: edge === "top" ? 56 : (typeof window !== "undefined" ? window.innerHeight - 48 : 720),
          });
        }
        return;
      }
      setDraftOffscreenEdge(null);
      setDraftEdgeCoords(null);
      const measuredHeight = popoverRef.current?.offsetHeight || DEFAULT_POPOVER_HEIGHT;
      setPopoverCoords(
        computeAnchoredPopoverPosition(
          effectiveRect,
          boundaryEl,
          DEFAULT_POPOVER_WIDTH,
          measuredHeight,
        ),
      );
    };
    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updatePosition);
    };
    updatePosition();
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [draftAnchor, draftAnchorRect, canWrite, boundaryRef, resolveLiveAnchorPosition, trackingRevision]);

  const inspectPosted = useMemo(() => {
    if (!inspectTarget) return [];
    return sortedEntries.filter(entry => anchorsOverlapSpot(entry.anchor, inspectTarget.anchor));
  }, [inspectTarget, sortedEntries]);

  const inspectDrafts = useMemo(() => {
    if (!inspectTarget) return [];
    return queuedDrafts.filter(d => anchorsOverlapSpot(d.anchor, inspectTarget.anchor));
  }, [inspectTarget, queuedDrafts]);

  useLayoutEffect(() => {
    if (!inspectTarget || draftAnchor) {
      setInspectCoords(null);
      setInspectOffscreen(false);
      return;
    }
    let rafId: number | null = null;
    const updatePosition = () => {
      rafId = null;
      const live = resolveLiveAnchorPosition?.(inspectTarget.anchor, "inspect") ?? null;
      if (live && !live.inView) {
        setInspectOffscreen(true);
        return;
      }
      setInspectOffscreen(false);
      const effectiveRect = live?.rect ?? inspectTarget.rect;
      const measuredHeight = inspectPopoverRef.current?.offsetHeight || 200;
      setInspectCoords(
        computeAnchoredPopoverPosition(
          effectiveRect,
          boundaryRef?.current ?? null,
          DEFAULT_POPOVER_WIDTH,
          measuredHeight,
        ),
      );
    };
    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(updatePosition);
    };
    updatePosition();
    window.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
    };
  }, [inspectTarget, draftAnchor, boundaryRef, resolveLiveAnchorPosition, trackingRevision, inspectPosted.length, inspectDrafts.length, editingDraftId]);

  // Esc closes the floating compose popover; clicking outside closes when empty.
  useEffect(() => {
    if (!draftAnchor || !canWrite) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        onClearDraftAnchor();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (popoverRef.current && target && popoverRef.current.contains(target)) return;
      if (edgePillRef.current && target && edgePillRef.current.contains(target)) return;
      if (comment.trim().length > 0) return;
      onClearDraftAnchor();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [draftAnchor, canWrite, comment, onClearDraftAnchor]);

  // Esc or click outside closes the in-place comment inspector card (unless actively editing a draft).
  useEffect(() => {
    if (!inspectTarget || draftAnchor) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        if (editingDraftId) {
          setEditingDraftId(null);
          return;
        }
        onCloseInspect?.();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (inspectPopoverRef.current && target && inspectPopoverRef.current.contains(target)) return;
      if (editingDraftId) return;
      onCloseInspect?.();
    };
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [inspectTarget, draftAnchor, editingDraftId, onCloseInspect]);

  const hostThreadRootId = annotationsQuery.data?.thread_root_message_id ?? threadRootMessageId ?? messageId;
  const threadRootReady = Boolean(annotationsQuery.data?.thread_root_message_id || threadRootMessageId);
  const submitBlockedByLoad = !threadRootReady && (annotationsQuery.isLoading || annotationsQuery.isError);

  const invalidateAfterPost = () => {
    void queryClient.invalidateQueries({ queryKey });
    void queryClient.invalidateQueries({ queryKey: ["chat", "messages", conversationId] });
    void queryClient.invalidateQueries({ queryKey: ["chat", "thread", conversationId] });
    void queryClient.invalidateQueries({ queryKey: ["chat", "conversations"] });
  };

  // Draft identities survive a reload. An edit or a different batch must not reuse
  // an acknowledged attempt, even if the original response never reached the panel.
  function sendAnnotations(items: readonly QueuedDraftAnnotation[]) {
    const budgetedItems = items.map(item => ({
      ...item,
      anchor: enforceAnnotationAnchorByteBudget(item.anchor, {
        attachment_message_id: messageId,
        attachment_url: attachmentUrl,
      }),
    }));
    const fingerprint = JSON.stringify([conversationId, messageId, attachmentUrl, hostThreadRootId, budgetedItems]);
    const idempotencyKey = bytesToHex(sha256(new TextEncoder().encode(fingerprint)));
    const host = { attachment_message_id: messageId, attachment_url: attachmentUrl };
    const request = { conversationId, threadRootMessageId: hostThreadRootId, idempotencyKey };
    if (budgetedItems.length === 1) {
      const [item] = budgetedItems;
      return createMessage({
        ...request,
        content: item.content,
        attachmentAnnotation: { ...host, anchor: item.anchor },
      });
    }
    return createMessage({
      ...request,
      content: "",
      attachmentAnnotations: budgetedItems.map(({ anchor, content }) => ({ ...host, anchor, comment: content })),
    });
  }

  const charCountThreshold = Math.floor(MAX_ANNOTATION_COMMENT_LENGTH * 0.9);
  const formatCommentTooLongError = (len: number) =>
    zh
      ? `单条批注不能超过 ${MAX_ANNOTATION_COMMENT_LENGTH} 字（当前 ${len} 字）。`
      : `Each annotation must be ${MAX_ANNOTATION_COMMENT_LENGTH} characters or fewer (currently ${len}).`;
  const formatQueueFullError = () =>
    zh
      ? `单个附件最多暂存 ${MAX_DRAFTS_PER_ATTACHMENT} 条待发批注，请先发送或清理后再添加。`
      : `You can queue at most ${MAX_DRAFTS_PER_ATTACHMENT} pending annotations per attachment. Submit or remove some first.`;

  const postMutation = useMutation({
    mutationFn: ({ item }: { item: QueuedDraftAnnotation; anchorKey: string | null }) => sendAnnotations([item]),
    onSuccess: (_, vars) => {
      directAttempt.current = null;
      clearCommentForAnchorKey(vars.anchorKey);
      setComposeError(null);
      onClearDraftAnchor();
      invalidateAfterPost();
    },
    onError: (err) => {
      setComposeError(
        err instanceof Error ? err.message : zh ? "发送批注失败，请重试" : "Failed to post annotation.",
      );
    },
  });

  const queueMutation = useMutation({
    mutationKey,
    mutationFn: sendAnnotations,
    onSuccess: (_, items) => {
      if (onRemoveSentQueuedDrafts) {
        onRemoveSentQueuedDrafts(items);
      } else {
        for (const item of items) onRemoveQueuedDraft?.(item.id);
      }
    },
    onError: (err) => {
      setSubmitError(err instanceof Error ? err.message : zh ? "发送批注失败，请重试" : "Failed to post annotation.");
    },
    onSettled: invalidateAfterPost,
  });

  function submitQueued(items: readonly QueuedDraftAnnotation[]) {
    // React Query publishes the busy state asynchronously. Guard the click itself too.
    if (queryClient.isMutating({ mutationKey }) || !items.length || submitBlockedByLoad || !canWrite) return;
    if (onBeforeSubmitQueued) {
      const precheck = onBeforeSubmitQueued(items);
      if (!precheck.ok) {
        setSubmitError(precheck.message);
        return;
      }
    }
    if (items.length > MAX_DRAFTS_PER_ATTACHMENT) {
      setSubmitError(
        zh
          ? `单次最多合并发送 ${MAX_DRAFTS_PER_ATTACHMENT} 条批注（当前 ${items.length} 条），请分批或删除部分草稿后再发送。`
          : `Cannot submit more than ${MAX_DRAFTS_PER_ATTACHMENT} annotations at once (currently ${items.length}).`,
      );
      return;
    }
    const overLimitItems: string[] = [];
    items.forEach((candidate, idx) => {
      if (candidate.content.length > MAX_ANNOTATION_COMMENT_LENGTH) {
        const queuePos = queuedDrafts.findIndex(q => q.id === candidate.id);
        const humanIndex = (queuePos >= 0 ? queuePos : idx) + 1;
        const badge = formatAnchorBadgeLabel(candidate.anchor, zh);
        overLimitItems.push(
          zh
            ? `第 ${humanIndex} 条（${badge}，${candidate.content.length} 字）`
            : `#${humanIndex} (${badge}, ${candidate.content.length} chars)`,
        );
      }
    });
    if (overLimitItems.length > 0) {
      setSubmitError(
        zh
          ? `存在超过 ${MAX_ANNOTATION_COMMENT_LENGTH} 字上限的待发批注：${overLimitItems.join("、")}，请精简后再发送。`
          : `Pending annotation exceeds the ${MAX_ANNOTATION_COMMENT_LENGTH}-character limit: ${overLimitItems.join(", ")}. Shorten before submitting.`,
      );
      return;
    }
    setSubmitError(null);
    queueMutation.mutate(items);
  }

  function handleSubmitNow(event?: React.FormEvent) {
    event?.preventDefault();
    if (!canWrite || !draftAnchor || postMutation.isPending || submitBlockedByLoad) return;
    const trimmed = comment.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_ANNOTATION_COMMENT_LENGTH) {
      setComposeError(formatCommentTooLongError(trimmed.length));
      return;
    }
    setComposeError(null);
    directAttempt.current ??= randomUuid();
    postMutation.mutate({
      item: { id: directAttempt.current, content: trimmed, anchor: draftAnchor },
      anchorKey: activeAnchorKey,
    });
  }

  function handleAddToQueue() {
    if (!canWrite || !draftAnchor || !onQueueDraft) return;
    const trimmed = comment.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_ANNOTATION_COMMENT_LENGTH) {
      setComposeError(formatCommentTooLongError(trimmed.length));
      return;
    }
    if (queuedDrafts.length >= MAX_DRAFTS_PER_ATTACHMENT) {
      setComposeError(formatQueueFullError());
      return;
    }
    const queueRes = onQueueDraft(draftAnchor, trimmed);
    if (queueRes === false || (queueRes && typeof queueRes === "object" && !queueRes.ok)) {
      const reason = queueRes && typeof queueRes === "object" ? queueRes.reason : undefined;
      setComposeError(
        reason === "comment_too_long" ? formatCommentTooLongError(trimmed.length) : formatQueueFullError(),
      );
      return;
    }
    directAttempt.current = null;
    clearCommentForAnchorKey(activeAnchorKey);
    setComposeError(null);
    onClearDraftAnchor();
  }

  function startEditDraft(draft: QueuedDraftAnnotation) {
    setSubmitError(null);
    setEditingDraftId(draft.id);
    setEditingDraftText(draft.content);
  }

  function commitEditDraft(draftId: string) {
    const trimmed = editingDraftText.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_ANNOTATION_COMMENT_LENGTH) {
      setSubmitError(formatCommentTooLongError(trimmed.length));
      return;
    }
    const updateRes = onUpdateQueuedDraft?.(draftId, trimmed);
    if (updateRes === false || (updateRes && typeof updateRes === "object" && !updateRes.ok)) {
      const reason = updateRes && typeof updateRes === "object" ? updateRes.reason : undefined;
      setSubmitError(
        reason === "comment_too_long" ? formatCommentTooLongError(trimmed.length) : formatQueueFullError(),
      );
      return;
    }
    setSubmitError(null);
    setEditingDraftId(null);
  }

  function renderDraftRow(item: QueuedDraftAnnotation, compact = false) {
    const quote = anchorQuoteText(item.anchor);
    const isEditing = editingDraftId === item.id;
    const isDraftOrphaned = orphanedAnnotationIds?.has(`draft-${item.id}`) ?? false;

    return (
      <div
        key={item.id}
        className={`artifact-annotation-draft-item${compact ? " artifact-annotation-draft-item--compact" : ""}`}
        data-testid={`artifact-draft-item-${item.id}`}
      >
        <div className="artifact-annotation-draft-item-top">
          {compact ? (
            <span className="artifact-annotation-badge artifact-annotation-badge--draft">
              {zh ? "待发草稿" : "Pending draft"}
            </span>
          ) : (
            <button
              type="button"
              className="artifact-annotation-draft-jump"
              onClick={() => onJumpToAnchor(item.anchor)}
            >
              <span className="artifact-annotation-badge artifact-annotation-badge--draft">
                {formatAnchorBadgeLabel(item.anchor, zh)}
              </span>
            </button>
          )}
          {!compact && isDraftOrphaned && (
            <span
              className="artifact-annotation-orphaned-badge"
              data-testid={`artifact-draft-orphaned-${item.id}`}
            >
              {zh ? "当前视图未匹配" : "Not in view"}
            </span>
          )}
          <div className="artifact-annotation-draft-item-actions">
            {!isEditing && onUpdateQueuedDraft && (
              <button
                type="button"
                className="artifact-annotations-clear-btn"
                data-testid={`artifact-draft-edit-${item.id}`}
                aria-label={zh ? "编辑待发批注" : "Edit pending annotation"}
                title={zh ? "编辑" : "Edit"}
                disabled={sendingQueue}
                onClick={() => startEditDraft(item)}
              >
                <Pencil size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
            {!isEditing && canWrite && (
              <button
                type="button"
                className="artifact-annotations-clear-btn"
                data-testid={`artifact-draft-send-${item.id}`}
                aria-label={zh ? "立即发送此条批注" : "Post this annotation now"}
                title={zh ? "单条发送" : "Post now"}
                disabled={sendingQueue || submitBlockedByLoad}
                onClick={() => submitQueued([item])}
              >
                <Send size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
            {onRemoveQueuedDraft && (
              <button
                type="button"
                className="artifact-annotations-clear-btn"
                data-testid={`artifact-draft-delete-${item.id}`}
                aria-label={zh ? "移除待发批注" : "Remove pending annotation"}
                title={zh ? "删除" : "Delete"}
                disabled={sendingQueue}
                onClick={() => {
                  if (editingDraftId === item.id) setEditingDraftId(null);
                  onRemoveQueuedDraft(item.id);
                }}
              >
                <Trash2 size={12} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>
        {!compact && quote && <div className="artifact-annotation-quote">“{quote.slice(0, 120)}”</div>}
        {isEditing ? (
          <div className="artifact-draft-editor" data-testid="artifact-draft-inline-editor">
            <textarea
              className="artifact-annotations-textarea"
              data-testid="artifact-draft-edit-input"
              rows={2}
              value={editingDraftText}
              autoFocus
              onChange={(e) => setEditingDraftText(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  commitEditDraft(item.id);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setEditingDraftId(null);
                }
              }}
            />
            <div className="artifact-draft-editor-actions">
              {editingDraftText.length >= charCountThreshold && (
                <span
                  className={
                    editingDraftText.length > MAX_ANNOTATION_COMMENT_LENGTH
                      ? "artifact-annotations-error"
                      : "artifact-annotation-author"
                  }
                  data-testid="artifact-draft-edit-char-count"
                >
                  {editingDraftText.length} / {MAX_ANNOTATION_COMMENT_LENGTH}
                </span>
              )}
              <button
                type="button"
                className="artifact-annotations-secondary"
                onClick={() => setEditingDraftId(null)}
              >
                {zh ? "取消" : "Cancel"}
              </button>
              <button
                type="button"
                className="artifact-annotations-submit"
                data-testid="artifact-draft-edit-save"
                disabled={!editingDraftText.trim()}
                onClick={() => commitEditDraft(item.id)}
              >
                <Check size={12} strokeWidth={2.2} aria-hidden="true" />
                <span>{zh ? "保存" : "Save"}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="artifact-annotation-body">{item.content}</div>
        )}
      </div>
    );
  }

  const draftQuote = draftAnchor ? anchorQuoteText(draftAnchor) : undefined;
  const hasDraftText = comment.trim().length > 0;
  const hideComposeCard = draftOffscreenEdge !== null;
  const draftEdgePill =
    canWrite && draftAnchor && draftOffscreenEdge !== null && hasDraftText && draftEdgeCoords && typeof document !== "undefined"
      ? createPortal(
          <button
            ref={edgePillRef}
            type="button"
            className={`artifact-draft-edge-pill artifact-draft-edge-pill--${draftOffscreenEdge}`}
            data-testid="artifact-draft-edge-pill"
            style={{ left: `${draftEdgeCoords.left}px`, top: `${draftEdgeCoords.top}px` }}
            onClick={() => {
              pendingFocusOnReturnRef.current = true;
              onJumpToAnchor(draftAnchor);
            }}
          >
            <span>
              {draftOffscreenEdge === "top" ? "↑" : "↓"}{" "}
              {zh ? "有未发送批注草稿 · 点击回到位置" : "Unsent annotation draft · Return to anchor"}
            </span>
          </button>,
          document.body,
        )
      : null;

  const floatingPopover =
    canWrite && draftAnchor && !hideComposeCard && typeof document !== "undefined"
      ? createPortal(
          <form
            ref={popoverRef}
            className={`artifact-annotation-popover artifact-annotation-popover--${popoverCoords?.placement ?? "below"}`}
            data-testid="artifact-annotation-composer"
            role="dialog"
            aria-label={zh ? "添加批注" : "Add annotation"}
            style={
              popoverCoords
                ? {
                    left: `${popoverCoords.left}px`,
                    top: `${popoverCoords.top}px`,
                    width: `${popoverCoords.width}px`,
                  }
                : { visibility: "hidden" }
            }
            onSubmit={handleSubmitNow}
          >
            <div className="artifact-annotations-draft-anchor">
              <span className="artifact-annotation-badge" data-testid="artifact-draft-anchor-badge">
                {formatAnchorBadgeLabel(draftAnchor, zh)}
              </span>
              {draftQuote && (
                <span className="artifact-annotation-draft-quote" data-testid="artifact-draft-anchor-quote" title={draftQuote}>
                  “{draftQuote.slice(0, 88)}”
                </span>
              )}
              <button
                type="button"
                className="artifact-annotations-clear-btn"
                aria-label={zh ? "取消批注锚点" : "Clear annotation anchor"}
                onClick={onClearDraftAnchor}
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>
            <textarea
              ref={inputRef}
              className="artifact-annotations-textarea"
              data-testid="artifact-annotation-input"
              rows={2}
              value={comment}
              onChange={(e) => setCommentForActiveAnchor(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  handleSubmitNow();
                }
              }}
              placeholder={zh ? "写下对这个位置的意见…（⌘/Ctrl+Enter 立即发送）" : "Add feedback for this spot… (Cmd/Ctrl+Enter)"}
              disabled={postMutation.isPending}
            />
            {annotationsQuery.isError && !threadRootReady && (
              <p className="artifact-annotations-error" role="alert">
                {zh ? "无法定位原话题，请重试加载批注。" : "Unable to resolve host thread. Retry loading annotations."}{" "}
                <button
                  type="button"
                  className="artifact-annotations-thread-link"
                  onClick={() => void annotationsQuery.refetch()}
                >
                  {zh ? "重试" : "Retry"}
                </button>
              </p>
            )}
            {storageQuotaWarning && (
              <p className="artifact-annotations-error" role="status" data-testid="artifact-annotations-quota-warning">
                {zh
                  ? "浏览器本地存储空间不足，待发批注仅保存在当前页内存中，请尽快发送。"
                  : "Browser local storage is full. Pending drafts are kept in tab memory only—please submit soon."}
              </p>
            )}
            {composeError && (
              <p className="artifact-annotations-error" role="alert">
                {composeError}
              </p>
            )}
            <div className="artifact-annotation-popover-footer">
              {comment.length >= charCountThreshold && (
                <span
                  className={
                    comment.length > MAX_ANNOTATION_COMMENT_LENGTH
                      ? "artifact-annotations-error"
                      : "artifact-annotation-author"
                  }
                  data-testid="artifact-annotation-char-count"
                >
                  {comment.length} / {MAX_ANNOTATION_COMMENT_LENGTH}
                </span>
              )}
              <div className="artifact-annotation-popover-actions">
                {onQueueDraft && (
                  <button
                    type="button"
                    className="artifact-annotations-secondary"
                    data-testid="artifact-annotation-queue-btn"
                    disabled={postMutation.isPending || !comment.trim()}
                    onClick={handleAddToQueue}
                    title={zh ? "先暂存，评完多处后一次性提交" : "Save to review batch and submit all at once"}
                  >
                    <ListPlus size={13} strokeWidth={2} aria-hidden="true" />
                    <span>{zh ? "加入待发" : "Add to review"}</span>
                  </button>
                )}
                <button
                  type="submit"
                  className="artifact-annotations-submit"
                  data-testid="artifact-annotation-submit"
                  disabled={postMutation.isPending || submitBlockedByLoad || !comment.trim()}
                  aria-label={zh ? "立即发送批注" : "Post annotation now"}
                >
                  <Send size={13} strokeWidth={2} aria-hidden="true" />
                  <span>{postMutation.isPending ? (zh ? "发送中" : "Sending") : zh ? "发送" : "Post"}</span>
                </button>
              </div>
            </div>
          </form>,
          document.body,
        )
      : null;

  const inspectQuote = inspectTarget ? anchorQuoteText(inspectTarget.anchor) : undefined;
  const inspectPopover =
    inspectTarget && !draftAnchor && !inspectOffscreen && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={inspectPopoverRef}
            className={`artifact-annotation-popover artifact-annotation-inspector artifact-annotation-popover--${inspectCoords?.placement ?? "below"}`}
            data-testid="artifact-annotation-inspector"
            role="dialog"
            aria-label={zh ? "查看此处批注" : "Inspect annotations at this spot"}
            style={
              inspectCoords
                ? {
                    left: `${inspectCoords.left}px`,
                    top: `${inspectCoords.top}px`,
                    width: `${inspectCoords.width}px`,
                  }
                : { visibility: "hidden" }
            }
          >
            <div className="artifact-annotations-draft-anchor">
              <span className="artifact-annotation-badge" data-testid="artifact-inspect-anchor-badge">
                {formatAnchorBadgeLabel(inspectTarget.anchor, zh)}
              </span>
              {inspectQuote && (
                <span className="artifact-annotation-draft-quote" title={inspectQuote}>
                  “{inspectQuote.slice(0, 88)}”
                </span>
              )}
              <button
                type="button"
                className="artifact-annotations-clear-btn"
                aria-label={zh ? "关闭批注卡片" : "Close annotation card"}
                onClick={() => {
                  setEditingDraftId(null);
                  onCloseInspect?.();
                }}
              >
                <X size={14} strokeWidth={2} aria-hidden="true" />
              </button>
            </div>

            <div className="artifact-inspector-list">
              {inspectDrafts.map(draft => renderDraftRow(draft, true))}
              {inspectPosted.map(entry => {
                const author = entry.sender.display_name ?? entry.sender.id;
                const itemQuote = anchorQuoteText(entry.anchor);
                return (
                  <div
                    key={entry.id}
                    className="artifact-inspector-entry"
                    data-testid={`artifact-inspector-entry-${entry.id}`}
                  >
                    <div className="artifact-inspector-entry-head">
                      <span className="artifact-annotation-author">{author}</span>
                    </div>
                    {itemQuote && itemQuote !== inspectQuote && (
                      <div className="artifact-annotation-quote">“{itemQuote.slice(0, 100)}”</div>
                    )}
                    <div className="artifact-annotation-body">{entry.content}</div>
                  </div>
                );
              })}
              {inspectPosted.length === 0 && inspectDrafts.length === 0 && (
                <p className="artifact-annotations-empty">
                  {zh ? "该位置暂无批注。" : "No annotations at this spot yet."}
                </p>
              )}
            </div>

            {submitError && (
              <p className="artifact-annotations-error" role="alert">
                {submitError}
              </p>
            )}

            <div className="artifact-inspector-footer">
              {canWrite && onAddNoteAtAnchor && (
                <button
                  type="button"
                  className="artifact-annotations-secondary"
                  data-testid="artifact-inspector-add-btn"
                  onClick={() => {
                    const target = inspectTarget;
                    onCloseInspect?.();
                    onAddNoteAtAnchor(target.anchor, target.rect);
                  }}
                >
                  <Plus size={12} strokeWidth={2.2} aria-hidden="true" />
                  <span>{zh ? "在此批注" : "Add note"}</span>
                </button>
              )}
              {onOpenHostThread && inspectPosted.length > 0 && (
                <button
                  type="button"
                  className="artifact-annotations-thread-link"
                  data-testid="artifact-inspector-open-thread"
                  onClick={() => {
                    onCloseInspect?.();
                    onOpenHostThread(hostThreadRootId);
                  }}
                >
                  <span>{zh ? "在话题中回复" : "Reply in Thread"}</span>
                  <ArrowUpRight size={12} strokeWidth={2} aria-hidden="true" />
                </button>
              )}
            </div>
          </div>,
          document.body,
        )
      : null;

  return (
    <>
      {draftEdgePill}
      {floatingPopover}
      {inspectPopover}
      {expanded && (
        <section
          className="artifact-annotations-panel"
          aria-label={zh ? "附件批注" : "Attachment annotations"}
          data-testid="artifact-annotations-panel"
        >
          <div className="artifact-annotations-header">
            <span className="artifact-annotations-title">
              {zh ? `批注 (${sortedEntries.length})` : `Annotations (${sortedEntries.length})`}
            </span>
            {onOpenHostThread && sortedEntries.length > 0 && (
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

          {canWrite && queuedDrafts.length > 0 && (
            <div className="artifact-annotations-drafts-block" data-testid="artifact-annotations-drafts-block">
              <div className="artifact-annotations-drafts-bar">
                <span className="artifact-annotations-drafts-heading">
                  {zh ? `待发批注 (${queuedDrafts.length})` : `Pending review (${queuedDrafts.length})`}
                </span>
                <div className="artifact-annotations-drafts-actions">
                  {onClearQueuedDrafts && (
                    <button
                      type="button"
                      className="artifact-annotations-secondary"
                      disabled={sendingQueue}
                      onClick={() => { setEditingDraftId(null); onClearQueuedDrafts(); }}
                    >
                      {zh ? "清空" : "Clear"}
                    </button>
                  )}
                  <button
                    type="button"
                    className="artifact-annotations-submit"
                    data-testid="artifact-annotations-submit-all"
                    disabled={sendingQueue || submitBlockedByLoad || editingDraftId !== null}
                    onClick={() => submitQueued(queuedDrafts)}
                  >
                    <Send size={12} strokeWidth={2} aria-hidden="true" />
                    <span>
                      {sendingQueue
                        ? zh
                          ? "提交中…"
                          : "Submitting…"
                        : zh
                          ? `全部发送 (${queuedDrafts.length})`
                          : `Submit all (${queuedDrafts.length})`}
                    </span>
                  </button>
                </div>
              </div>
              {storageQuotaWarning && (
                <p className="artifact-annotations-error" role="status" data-testid="artifact-annotations-quota-warning">
                  {zh
                    ? "浏览器本地存储空间不足，待发批注仅保存在当前页内存中，请尽快发送。"
                    : "Browser local storage is full. Pending drafts are kept in tab memory only—please submit soon."}
                </p>
              )}
              {externalSyncNotice && externalSyncNotice !== submitError && (
                <p className="artifact-annotations-error" role="alert" data-testid="artifact-annotations-sync-notice">
                  {externalSyncNotice}
                </p>
              )}
              {submitError && (
                <p className="artifact-annotations-error" role="alert">
                  {submitError}
                </p>
              )}
              {queuedDrafts.map((item) => renderDraftRow(item, false))}
            </div>
          )}

          {canWrite && queuedDrafts.length === 0 && (externalSyncNotice || submitError) && (
            <div className="artifact-annotations-drafts-block">
              {externalSyncNotice && externalSyncNotice !== submitError && (
                <p className="artifact-annotations-error" role="alert" data-testid="artifact-annotations-sync-notice">
                  {externalSyncNotice}
                </p>
              )}
              {submitError && (
                <p className="artifact-annotations-error" role="alert">
                  {submitError}
                </p>
              )}
            </div>
          )}

          <div className="artifact-annotations-list" data-testid="artifact-annotations-list">
            {annotationsQuery.isLoading ? (
              <p className="artifact-annotations-empty">{zh ? "正在加载批注…" : "Loading annotations…"}</p>
            ) : sortedEntries.length === 0 ? (
              <p className="artifact-annotations-empty">
                <MessageSquarePlus size={14} strokeWidth={1.8} aria-hidden="true" />
                <span>
                  {zh
                    ? "暂无已发批注。点击代码/表格行号、划选正文/HTML/PDF 文字、点选 HTML 元素、标点/框选图片或点击播放器下方时间点即可就地批注。"
                    : "No posted annotations yet. Click a line/row number, select document/HTML/PDF text, pick an HTML element, pin/box an image, or click the timestamp button below the player."}
                </span>
              </p>
            ) : (
              sortedEntries.map((entry) => {
                const anchor = entry.anchor;
                const quote = anchorQuoteText(anchor);
                const author = entry.sender.display_name ?? entry.sender.id;
                const isOrphaned = orphanedAnnotationIds?.has(`posted-${entry.id}`) ?? false;
                return (
                  <button
                    key={entry.id}
                    type="button"
                    className="artifact-annotation-item"
                    data-testid={`artifact-annotation-item-${entry.id}`}
                    onClick={() => onJumpToAnchor(anchor)}
                  >
                    <div className="artifact-annotation-item-top">
                      <span className="artifact-annotation-badge">{formatAnchorBadgeLabel(anchor, zh)}</span>
                      {isOrphaned && (
                        <span
                          className="artifact-annotation-orphaned-badge"
                          data-testid={`artifact-annotation-orphaned-${entry.id}`}
                        >
                          {zh ? "当前视图未匹配" : "Not in view"}
                        </span>
                      )}
                      <span className="artifact-annotation-author">{author}</span>
                    </div>
                    {quote && <div className="artifact-annotation-quote">“{quote.slice(0, 120)}”</div>}
                    <div className="artifact-annotation-body">{entry.content}</div>
                  </button>
                );
              })
            )}
          </div>
        </section>
      )}
    </>
  );
}
