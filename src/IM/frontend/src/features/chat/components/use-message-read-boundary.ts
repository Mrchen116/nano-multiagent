import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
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
  onReadMessage?: (id: string) => void | Promise<boolean | void>;
}

function isForegroundAndFocused(): boolean {
  if (document.visibilityState !== "visible") return false;
  if (typeof document.hasFocus === "function" && !document.hasFocus()) return false;
  return true;
}

/** Coalesce scroll reports and recheck eligibility when the document becomes visible or focused. */
export function useMessageReadBoundary({
  conversationId, isFollowing, messages, directReadThroughId, isMobile, openThreadId, onReadMessage
}: ReadBoundaryOptions) {
  const lastReadRef = useRef<string | null>(null);
  const inFlightRef = useRef<string | null>(null);
  const generationRef = useRef(0);
  const scrollReadRafRef = useRef<number | null>(null);

  function reportReadBoundary() {
    if (!onReadMessage || !isForegroundAndFocused() || !isFollowing() || (isMobile && openThreadId)) return;
    const id = directReadThroughId ?? findLastReadableMessageId(messages);
    if (!id || id === lastReadRef.current || id === inFlightRef.current) return;
    const generation = generationRef.current;
    inFlightRef.current = id;
    const outcome = onReadMessage(id);
    if (outcome && typeof (outcome as Promise<boolean | void>).then === "function") {
      void (outcome as Promise<boolean | void>).then(
        ok => {
          if (inFlightRef.current === id) inFlightRef.current = null;
          if (generationRef.current !== generation) return;
          if (ok !== false) lastReadRef.current = id;
        },
        () => {
          if (inFlightRef.current === id) inFlightRef.current = null;
        },
      );
    } else {
      inFlightRef.current = null;
      lastReadRef.current = id;
    }
  }
  const reportReadBoundaryRef = useRef(reportReadBoundary);
  reportReadBoundaryRef.current = reportReadBoundary;

  const cancelScheduledScrollReadBoundary = useCallback(() => {
    if (scrollReadRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollReadRafRef.current);
    }
    scrollReadRafRef.current = null;
  }, []);

  useLayoutEffect(() => {
    generationRef.current += 1;
    inFlightRef.current = null;
    return () => {
      generationRef.current += 1;
      inFlightRef.current = null;
      cancelScheduledScrollReadBoundary();
    };
  }, [conversationId, cancelScheduledScrollReadBoundary]);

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
  }, [messages, onReadMessage, directReadThroughId, isMobile, openThreadId]);

  return { reportReadBoundary, scheduleScrollReadBoundary, lastReadRef };
}
