import { useCallback, useEffect, useRef } from "react";
import type { Message } from "../chat-types";

/** Scan backwards without allocating a reversed copy to find the latest readable message id. */
export function findLastReadableMessageId(messages: readonly Pick<Message, "id">[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const id = messages[i]?.id;
    if (id && !id.includes(":relay:")) return id;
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
  onReadMessage?: (id: string) => void;
}

/** Coalesce scroll reports and recheck eligibility when the document becomes visible. */
export function useMessageReadBoundary({
  conversationId, isFollowing, messages, directReadThroughId, isMobile, openThreadId, onReadMessage
}: ReadBoundaryOptions) {
  const lastReadRef = useRef<string | null>(null);
  const scrollReadRafRef = useRef<number | null>(null);

  function reportReadBoundary() {
    if (!onReadMessage || document.visibilityState === "hidden" || !isFollowing() || (isMobile && openThreadId)) return;
    const id = directReadThroughId ?? findLastReadableMessageId(messages);
    if (!id || id === lastReadRef.current) return;
    lastReadRef.current = id;
    onReadMessage(id);
  }
  const reportReadBoundaryRef = useRef(reportReadBoundary);
  reportReadBoundaryRef.current = reportReadBoundary;

  const cancelScheduledScrollReadBoundary = useCallback(() => {
    if (scrollReadRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollReadRafRef.current);
    }
    scrollReadRafRef.current = null;
  }, []);

  useEffect(() => () => cancelScheduledScrollReadBoundary(), [conversationId, cancelScheduledScrollReadBoundary]);

  function scheduleScrollReadBoundary() {
    if (scrollReadRafRef.current !== null) return;
    if (typeof requestAnimationFrame === "function") {
      scrollReadRafRef.current = requestAnimationFrame(() => {
        scrollReadRafRef.current = null;
        reportReadBoundaryRef.current();
      });
    } else {
      reportReadBoundaryRef.current();
    }
  }

  useEffect(() => {
    reportReadBoundary();
    document.addEventListener("visibilitychange", reportReadBoundary);
    return () => document.removeEventListener("visibilitychange", reportReadBoundary);
  }, [messages, onReadMessage, directReadThroughId, isMobile, openThreadId]);

  return { reportReadBoundary, scheduleScrollReadBoundary, lastReadRef };
}
