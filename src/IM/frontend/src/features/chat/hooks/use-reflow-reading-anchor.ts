import { useCallback, useEffect, useRef, type RefObject } from "react";

interface ReflowAnchorSnapshot {
  element: HTMLElement;
  offsetTop: number;
}

export interface UseReflowReadingAnchorOptions {
  /** Whether the scroller is currently pinned to the bottom (following live tail). */
  isPinnedToBottom(): boolean;
  /** Optional writer so programmatic scroll adjustments stay coordinated with useMessageScroll. */
  writeScrollTop?(el: HTMLElement, nextTop: number): void;
  /** Optional registration callback so WorkspaceLayoutProvider can trigger capture right before transitions. */
  registerCapture?(fn: (() => void) | null): void;
}

const ANCHOR_SELECTOR = "table.im-md-table tbody tr, [data-message-id], .chat-thread-message[id], .chat-bubble[id]";
const FOCAL_RATIO = 0.25;
const MAX_FOCAL_OFFSET_PX = 160;

function sampleFocalAnchor(container: HTMLElement): ReflowAnchorSnapshot | null {
  if (container.clientHeight <= 0 || container.clientWidth <= 0) return null;
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return null;
  const focalY = containerRect.top + Math.min(MAX_FOCAL_OFFSET_PX, containerRect.height * FOCAL_RATIO);

  const candidates = container.querySelectorAll<HTMLElement>(ANCHOR_SELECTOR);
  let bestRow: ReflowAnchorSnapshot | null = null;
  let bestRowDist = Infinity;
  let bestMsg: ReflowAnchorSnapshot | null = null;
  let bestMsgDist = Infinity;

  for (const el of candidates) {
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || r.bottom <= containerRect.top + 4 || r.top >= containerRect.bottom - 4) {
      continue;
    }
    const dist = Math.abs(r.top - focalY);
    if (el.tagName === "TR") {
      if (dist < bestRowDist) {
        bestRowDist = dist;
        bestRow = { element: el, offsetTop: r.top - containerRect.top };
      }
    } else if (dist < bestMsgDist) {
      bestMsgDist = dist;
      bestMsg = { element: el, offsetTop: r.top - containerRect.top };
    }
  }

  // Prefer a visible table row near the upper reading zone when reading wide tables.
  if (bestRow && bestRowDist <= 180) return bestRow;
  return bestMsg ?? bestRow;
}

/**
 * Silently preserves the user's visible reading line (table row or message block) across
 * horizontal container width reflows without moving pinned-to-bottom streams away from tail.
 */
export function useReflowReadingAnchor(
  containerRef: RefObject<HTMLDivElement | null>,
  options: UseReflowReadingAnchorOptions,
): { captureNow: () => void } {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const anchorRef = useRef<ReflowAnchorSnapshot | null>(null);
  const pinnedRef = useRef(true);
  const lastWidthRef = useRef(0);
  const scrollRafRef = useRef<number | null>(null);

  const captureNow = useCallback(() => {
    const el = containerRef.current;
    if (!el || el.clientWidth <= 0) return;
    pinnedRef.current = optionsRef.current.isPinnedToBottom();
    if (pinnedRef.current) {
      anchorRef.current = null;
      return;
    }
    anchorRef.current = sampleFocalAnchor(el);
  }, [containerRef]);

  useEffect(() => {
    optionsRef.current.registerCapture?.(captureNow);
    return () => {
      optionsRef.current.registerCapture?.(null);
    };
  }, [captureNow]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    lastWidthRef.current = el.clientWidth;

    const onScroll = () => {
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = window.requestAnimationFrame(() => {
        scrollRafRef.current = null;
        captureNow();
      });
    };

    el.addEventListener("scroll", onScroll, { passive: true });
    captureNow();

    if (typeof ResizeObserver === "undefined") {
      return () => {
        el.removeEventListener("scroll", onScroll);
        if (scrollRafRef.current !== null) {
          window.cancelAnimationFrame(scrollRafRef.current);
          scrollRafRef.current = null;
        }
      };
    }

    const observer = new ResizeObserver(() => {
      const nextWidth = el.clientWidth;
      if (nextWidth <= 0) return;
      const prevWidth = lastWidthRef.current;
      lastWidthRef.current = nextWidth;
      if (prevWidth <= 0 || Math.abs(nextWidth - prevWidth) < 1) return;

      const applyScroll = (nextTop: number) => {
        if (optionsRef.current.writeScrollTop) {
          optionsRef.current.writeScrollTop(el, nextTop);
        } else {
          el.scrollTop = nextTop;
        }
      };

      // If user was pinned to bottom before reflow, keep pinned to bottom so narrowing doesn't pop "Back to bottom".
      if (pinnedRef.current || optionsRef.current.isPinnedToBottom()) {
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        if (Math.abs(el.scrollTop - maxTop) > 1) {
          applyScroll(maxTop);
        }
        return;
      }

      const snap = anchorRef.current;
      if (!snap || !el.contains(snap.element)) {
        captureNow();
        return;
      }

      const containerRect = el.getBoundingClientRect();
      const newOffsetTop = snap.element.getBoundingClientRect().top - containerRect.top;
      const delta = newOffsetTop - snap.offsetTop;
      if (Math.abs(delta) > 0.5) {
        const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
        const clamped = Math.max(0, Math.min(maxTop, el.scrollTop + delta));
        applyScroll(clamped);
      }
    });

    observer.observe(el);

    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
      if (scrollRafRef.current !== null) {
        window.cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [containerRef, captureNow]);

  return { captureNow };
}
