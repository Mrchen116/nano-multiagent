import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import type { Message } from "../chat-types";
import { findBottomEdgeVisibleMessageId } from "./use-unread-anchor";

/** Scan backwards without allocating a reversed copy to find the latest readable message id. */
export function findLastReadableMessageId(
  messages: readonly (Pick<Message, "id"> & { conversation_id?: string })[],
  conversationId?: string,
): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    const id = msg?.id;
    if (!id || id.includes(":relay:")) continue;
    if (conversationId && msg.conversation_id && msg.conversation_id !== conversationId) continue;
    return id;
  }
  return undefined;
}


interface ReadBoundaryOptions {
  conversationId: string;
  isFollowing: () => boolean;
  messages: readonly Message[];
  directReadThroughId?: string;
  isMobile: boolean;
  openThreadId: string | null;
  onReadMessage?: (id: string) => void | Promise<boolean | void>;
  /** Optional scroller element for progressive bottom-edge visibility watermarking. */
  containerRef?: RefObject<HTMLElement | null>;
  /** Row element id prefix for main or thread messages. */
  elementIdPrefix?: "chat-message-" | "thread-message-";
  /** Suppresses automatic read reporting during initial unread-anchor setup and settle. */
  suppressInitialRead?: () => boolean;
  /** True only when the scroller is genuinely pinned at the bottom with the tail bottom edge visible. */
  isAtBottom?: () => boolean;
  /** When true, advances personal read monotonically while browsing as message bottom edges enter viewport. */
  allowProgressiveBrowsingRead?: boolean;
  /** Optional fresh server unread token allowing one same-ID re-report (e.g. group streaming late mention). */
  unreadRetryToken?: string | null;
  /** Notified whenever the confirmed local watermark advances. */
  onWatermarkAdvanced?: (id: string) => void;
}

export function isForegroundAndFocused(): boolean {
  if (typeof document === "undefined") return true;
  if (document.visibilityState !== "visible") return false;
  if (typeof document.hasFocus === "function" && !document.hasFocus()) return false;
  return true;
}

/** Coalesce scroll reports and recheck eligibility when the document becomes visible or focused. */
export function useMessageReadBoundary({
  conversationId, isFollowing, messages, directReadThroughId, isMobile, openThreadId, onReadMessage,
  containerRef, elementIdPrefix = "chat-message-", suppressInitialRead, isAtBottom,
  allowProgressiveBrowsingRead = false, unreadRetryToken = null, onWatermarkAdvanced,
}: ReadBoundaryOptions) {
  const lastReadRef = useRef<string | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const lastRetriedTokenRef = useRef<string | null>(null);
  const onReadMessageRef = useRef(onReadMessage);
  onReadMessageRef.current = onReadMessage;
  const hasReadHandler = Boolean(onReadMessage);
  const generationRef = useRef(0);
  const scrollReadRafRef = useRef<number | null>(null);

  const targetConversationId = conversationId.split(":thread:")[0] ?? conversationId;
  const scopedMessages = messages.filter(
    (m) => !m.conversation_id || m.conversation_id === targetConversationId,
  );
  const hasForeignMessages = messages.length > 0 && scopedMessages.length === 0;

  function resolveCandidateId(): string | undefined {
    if (hasForeignMessages) return undefined;
    const atBottom = isFollowing() && (isAtBottom ? isAtBottom() : true);
    if (atBottom) {
      return directReadThroughId ?? findLastReadableMessageId(scopedMessages, targetConversationId);
    }
    if (!allowProgressiveBrowsingRead || !containerRef?.current) return undefined;
    return findBottomEdgeVisibleMessageId(containerRef.current, scopedMessages, elementIdPrefix);
  }

  function isRegressingWatermark(nextId: string): boolean {
    const prevId = lastReadRef.current;
    if (!prevId || prevId === nextId) return prevId === nextId;
    const prevIdx = scopedMessages.findIndex((m) => m.id === prevId);
    const nextIdx = scopedMessages.findIndex((m) => m.id === nextId);
    if (prevIdx >= 0 && nextIdx >= 0) return nextIdx <= prevIdx;
    return false;
  }

  function reportReadBoundary(options?: { ignoreFocus?: boolean }) {
    const readHandler = onReadMessageRef.current;
    if (
      !readHandler
      || (!options?.ignoreFocus && !isForegroundAndFocused())
      || (isMobile && openThreadId)
      || suppressInitialRead?.()
    ) return;
    const id = resolveCandidateId();
    if (!id || id === inFlightRef.current) return;
    const canRetrySameId =
      id === lastReadRef.current
      && Boolean(unreadRetryToken)
      && unreadRetryToken !== lastRetriedTokenRef.current;
    if (!canRetrySameId && (id === lastReadRef.current || isRegressingWatermark(id))) return;
    if (canRetrySameId && unreadRetryToken) {
      lastRetriedTokenRef.current = unreadRetryToken;
    }
    const generation = generationRef.current;
    inFlightRef.current = id;
    const outcome = readHandler(id);
    if (outcome && typeof (outcome as Promise<boolean | void>).then === "function") {
      void (outcome as Promise<boolean | void>).then(
        ok => {
          if (inFlightRef.current === id) inFlightRef.current = null;
          if (generationRef.current !== generation) return;
          if (ok !== false) {
            lastReadRef.current = id;
            onWatermarkAdvanced?.(id);
          }
        },
        () => {
          if (inFlightRef.current === id) inFlightRef.current = null;
        },
      );
    } else {
      inFlightRef.current = null;
      lastReadRef.current = id;
      onWatermarkAdvanced?.(id);
    }
  }
  const reportReadBoundaryRef = useRef(reportReadBoundary);
  reportReadBoundaryRef.current = reportReadBoundary;
  const stableReportReadBoundary = useCallback(
    (options?: { ignoreFocus?: boolean }) => reportReadBoundaryRef.current(options),
    [],
  );

  const cancelScheduledScrollReadBoundary = useCallback(() => {
    if (scrollReadRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollReadRafRef.current);
    }
    scrollReadRafRef.current = null;
  }, []);

  useLayoutEffect(() => {
    generationRef.current += 1;
    lastReadRef.current = null;
    inFlightRef.current = null;
    lastRetriedTokenRef.current = null;
    return () => {
      generationRef.current += 1;
      inFlightRef.current = null;
      lastRetriedTokenRef.current = null;
      cancelScheduledScrollReadBoundary();
    };
  }, [conversationId, cancelScheduledScrollReadBoundary]);

  const scheduleScrollReadBoundary = useCallback(() => {
    if (scrollReadRafRef.current !== null) return;
    if (typeof requestAnimationFrame === "function") {
      scrollReadRafRef.current = requestAnimationFrame(() => {
        scrollReadRafRef.current = null;
        reportReadBoundaryRef.current();
      });
    } else {
      reportReadBoundaryRef.current();
    }
  }, []);

  useEffect(() => {
    const check = () => reportReadBoundaryRef.current();
    check();
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    return () => {
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
    };
  }, [conversationId, messages, hasReadHandler, directReadThroughId, isMobile, openThreadId, unreadRetryToken]);

  return { reportReadBoundary: stableReportReadBoundary, scheduleScrollReadBoundary, lastReadRef };
}
