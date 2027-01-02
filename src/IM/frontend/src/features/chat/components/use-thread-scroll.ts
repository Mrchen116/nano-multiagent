import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { restoreDesktopReadingAnchor, useDesktopReadingAnchor, useDesktopHistory } from "../desktop-history-view";
import type { Message } from "../chat-types";
import { useReflowReadingAnchor } from "../hooks/use-reflow-reading-anchor";
import { useOptionalWorkspaceLayout } from "../use-workspace-layout";
import { listenForMessageBrowsing } from "./message-scroll-gestures";
import {
  type ViewportReadingAnchor,
  captureViewportReadingAnchor,
  viewportReadingAnchorDelta,
} from "./message-scroll-geometry";
import { isForegroundAndFocused, useMessageReadBoundary } from "./use-message-read-boundary";
import {
  countUnreadBelowViewport,
  isScrollerAtTrueBottom,
  useIncomingUnseenTracker,
  useUnreadAnchor,
} from "./use-unread-anchor";

type ThreadScrollMode = "following" | "browsing" | "jumping";

interface PendingProgrammaticScroll {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

const NEAR_BOTTOM_PX = 80;
const SCROLL_TO_BOTTOM_THRESHOLD_PX = 200;
const SMOOTH_SCROLL_MAX_DISTANCE_RATIO = 1.5;
const SCROLL_TO_BOTTOM_SETTLE_MS = 700;

export interface ThreadScrollOptions {
  conversationId: string;
  rootId: string;
  visitKey?: string;
  selfUserId?: string | null;
  /** Loaded online reply messages (excluding root). */
  replyMessages: readonly Message[];
  /** Whether online thread data has arrived. */
  hasOnlineData: boolean;
  /** True when desktop saved history rows are rendered before online hydration. */
  hasSavedReplies: boolean;
  /** Server-authoritative first unread reply id (`undefined` while loading, `null` when no unread). */
  firstUnreadMessageId: string | null | undefined;
  /** True while waiting for online metadata on a thread that may have unread replies. */
  awaitingUnreadAnchor: boolean;
  /** Fresh server unread retry token allowing one same-ID re-report when late mention adds unread. */
  unreadRetryToken?: string | null;
  /** True when another Slot 3 panel temporarily hides this thread column. */
  slot3Superseded?: boolean;
  /** Explicit message locator inside the thread (route target or quote jump). */
  pendingTarget: string | null | undefined;
  /** True when the thread column has an active route targetId. */
  hasRouteTarget: boolean;
  nextCursor: string | null | undefined;
  fetchingOlder: boolean;
  olderError: unknown;
  pageCount: number;
  tailOptimisticCount: number;
  onLoadOlder: () => void;
  onRead?: (id: string) => void | Promise<boolean | void>;
  locateMessage: (id: string) => boolean;
  onLocatedTarget: () => void;
  scrollerRef: RefObject<HTMLDivElement | null>;
  listRef: RefObject<HTMLDivElement | null>;
}

/** Interruptible scroll, unread anchor, and progressive read-boundary controller for ThreadColumn.
 *
 * Mirrors the main timeline's `following | browsing | jumping` state machine, preserves `#942`
 * ResizeObserver browsing anchor compensation and `#925` reflow pinning, anchors once to
 * `first_unread_message_id` on entry, and drives the bottom-right jump pill.
 *
 * Args:
 *   options: Thread scope, loaded replies, unread metadata, pagination hooks, and DOM refs.
 * Returns:
 *   Divider target, pill state/count, scroll handlers, and send/prepend helpers.
 */
export function useThreadScroll({
  conversationId,
  rootId,
  visitKey,
  selfUserId,
  replyMessages,
  hasOnlineData,
  hasSavedReplies,
  firstUnreadMessageId,
  awaitingUnreadAnchor,
  unreadRetryToken = null,
  slot3Superseded = false,
  pendingTarget,
  hasRouteTarget,
  nextCursor,
  fetchingOlder,
  olderError,
  pageCount,
  tailOptimisticCount,
  onLoadOlder,
  onRead,
  locateMessage,
  onLocatedTarget,
  scrollerRef,
  listRef,
}: ThreadScrollOptions) {
  const { session: desktopHistory } = useDesktopHistory();
  const workspaceLayout = useOptionalWorkspaceLayout();
  useDesktopReadingAnchor(scrollerRef, conversationId, rootId, !hasOnlineData && hasSavedReplies);

  const scrollStateRef = useRef<{
    mode: ThreadScrollMode;
    lastScrollHeight: number;
    lastClientHeight: number;
    lastClientWidth: number;
    browsingAnchor: ViewportReadingAnchor | null;
    pendingProgrammaticScroll: PendingProgrammaticScroll | null;
    unseenDuringJump: number;
    jumpTimer: ReturnType<typeof setTimeout> | null;
    cleanupScrollEnd: (() => void) | null;
  }>({
    mode: hasRouteTarget ? "browsing" : "following",
    lastScrollHeight: 0,
    lastClientHeight: 0,
    lastClientWidth: 0,
    browsingAnchor: null,
    pendingProgrammaticScroll: null,
    unseenDuringJump: 0,
    jumpTimer: null,
    cleanupScrollEnd: null,
  });

  const locatedRef = useRef<string | null>(null);
  const prependAnchorRef = useRef<{ id: string; top: number; pageCount: number } | null>(null);
  const initialHydratedRef = useRef(false);
  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [unseenWhileScrolledUp, setUnseenWhileScrolledUp] = useState(0);
  const [remainingUnreadBelow, setRemainingUnreadBelow] = useState(0);

  const recordThreadGeometry = useCallback((node: HTMLElement) => {
    const state = scrollStateRef.current;
    state.lastScrollHeight = node.scrollHeight;
    state.lastClientHeight = node.clientHeight;
    state.lastClientWidth = node.clientWidth;
    state.browsingAnchor = state.mode === "browsing" ? captureViewportReadingAnchor(node) : null;
  }, []);

  const writeThreadScrollTop = useCallback((node: HTMLElement, nextTop: number) => {
    const beforeTop = node.scrollTop;
    if (beforeTop !== nextTop) {
      node.scrollTop = nextTop;
      if (node.scrollTop !== beforeTop) {
        recordThreadGeometry(node);
        scrollStateRef.current.pendingProgrammaticScroll =
          node.scrollHeight > 0 || node.clientHeight > 0
            ? { scrollTop: node.scrollTop, scrollHeight: node.scrollHeight, clientHeight: node.clientHeight }
            : null;
        return;
      }
    }
    recordThreadGeometry(node);
  }, [recordThreadGeometry]);

  const cancelJumpTracking = useCallback(() => {
    const state = scrollStateRef.current;
    if (state.jumpTimer !== null) {
      clearTimeout(state.jumpTimer);
      state.jumpTimer = null;
    }
    if (state.cleanupScrollEnd) {
      state.cleanupScrollEnd();
      state.cleanupScrollEnd = null;
    }
  }, []);

  const syncScrollUI = useCallback((distanceFromBottom: number) => {
    setIsScrolledUp(distanceFromBottom > SCROLL_TO_BOTTOM_THRESHOLD_PX);
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      setUnseenWhileScrolledUp(0);
    }
  }, []);

  const refreshRemainingUnreadRef = useRef<() => void>(() => {});
  const reportReadBoundaryRef = useRef<() => void>(() => {});
  const scheduleScrollReadBoundaryRef = useRef<() => void>(() => {});

  const unreadAnchor = useUnreadAnchor({
    scopeKey: `${conversationId}:${rootId}`,
    firstUnreadMessageId,
    awaitingUnreadAnchor,
    hasExplicitTarget: Boolean(pendingTarget || hasRouteTarget),
    messages: replyMessages,
    hasMoreOlder: Boolean(nextCursor) && !olderError,
    isLoadingOlder: fetchingOlder,
    onLoadOlder: () => onLoadOlderRef.current(),
    maxAutoPages: 6,
    containerRef: scrollerRef,
    elementIdPrefix: "thread-message-",
    dividerElementId: "thread-unread-divider",
    writeScrollTop: writeThreadScrollTop,
    onAnchored: ({ atBottom }) => {
      cancelJumpTracking();
      prependAnchorRef.current = null;
      const state = scrollStateRef.current;
      state.mode = atBottom ? "following" : "browsing";
      state.unseenDuringJump = 0;
      initialHydratedRef.current = true;
      const node = scrollerRef.current;
      if (node) {
        recordThreadGeometry(node);
        syncScrollUI(Math.max(0, node.scrollHeight - node.clientHeight - node.scrollTop));
      }
      refreshRemainingUnreadRef.current();
    },
    onSettled: () => {
      const node = scrollerRef.current;
      if (node) {
        const atBottom = isScrollerAtTrueBottom(node, replyMessages, "thread-message-", NEAR_BOTTOM_PX);
        if (atBottom && scrollStateRef.current.mode !== "jumping") {
          scrollStateRef.current.mode = "following";
          recordThreadGeometry(node);
          syncScrollUI(0);
        }
      }
      refreshRemainingUnreadRef.current();
      reportReadBoundaryRef.current();
    },
    onSkipped: (reason) => {
      refreshRemainingUnreadRef.current();
      if (reason === "no-unread") reportReadBoundaryRef.current();
    },
  });
  const { tripUserScroll, clearBookmark } = unreadAnchor;
  const onLocatedTargetRef = useRef(onLocatedTarget);
  onLocatedTargetRef.current = onLocatedTarget;
  const onLoadOlderRef = useRef(onLoadOlder);
  onLoadOlderRef.current = onLoadOlder;
  const handleScrollRef = useRef<() => void>(() => {});
  const hasPendingAnchorRef = useRef(false);
  hasPendingAnchorRef.current = unreadAnchor.hasPendingAnchor;

  const { reportReadBoundary, scheduleScrollReadBoundary, lastReadRef } = useMessageReadBoundary({
    conversationId: `${conversationId}:thread:${rootId}`,
    isFollowing: () => scrollStateRef.current.mode === "following",
    messages: replyMessages,
    isMobile: false,
    openThreadId: null,
    onReadMessage: onRead,
    containerRef: scrollerRef,
    elementIdPrefix: "thread-message-",
    suppressInitialRead: unreadAnchor.shouldSuppressInitialRead,
    isAtBottom: () => {
      const node = scrollerRef.current;
      return node ? isScrollerAtTrueBottom(node, replyMessages, "thread-message-", NEAR_BOTTOM_PX) : true;
    },
    allowProgressiveBrowsingRead: true,
    unreadRetryToken,
    onWatermarkAdvanced: () => refreshRemainingUnreadRef.current(),
  });
  reportReadBoundaryRef.current = reportReadBoundary;
  scheduleScrollReadBoundaryRef.current = scheduleScrollReadBoundary;

  refreshRemainingUnreadRef.current = () => {
    setRemainingUnreadBelow(
      countUnreadBelowViewport(
        scrollerRef.current,
        replyMessages,
        unreadAnchor.entryFirstUnreadId,
        lastReadRef.current,
        selfUserId,
        "thread-message-",
      ),
    );
  };

  useReflowReadingAnchor(scrollerRef, {
    isPinnedToBottom: () => scrollStateRef.current.mode === "following",
    writeScrollTop: writeThreadScrollTop,
    registerCapture: (fn) => workspaceLayout?.registerAnchorCapture("thread", fn),
  });

  const jumpInstantToBottom = useCallback((el: HTMLElement) => {
    const beforeTop = el.scrollTop;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    if (el.scrollHeight - el.clientHeight - el.scrollTop > NEAR_BOTTOM_PX) {
      el.scrollTop = el.scrollHeight;
    }
    if (el.scrollTop !== beforeTop) {
      recordThreadGeometry(el);
      scrollStateRef.current.pendingProgrammaticScroll =
        el.scrollHeight > 0 || el.clientHeight > 0
          ? { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
          : null;
    } else {
      recordThreadGeometry(el);
    }
  }, [recordThreadGeometry]);

  const settleJumpToBottomRef = useRef<() => void>(() => {});
  settleJumpToBottomRef.current = () => {
    const state = scrollStateRef.current;
    if (state.mode !== "jumping") return;
    cancelJumpTracking();
    const el = scrollerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom > NEAR_BOTTOM_PX) {
      jumpInstantToBottom(el);
    } else {
      recordThreadGeometry(el);
    }
    state.mode = "following";
    state.unseenDuringJump = 0;
    syncScrollUI(0);
    setRemainingUnreadBelow(0);
    reportReadBoundary();
  };

  const scheduleJumpSettle = useCallback((el: HTMLDivElement) => {
    const state = scrollStateRef.current;
    if (state.jumpTimer !== null) {
      clearTimeout(state.jumpTimer);
      state.jumpTimer = null;
    }
    if (!state.cleanupScrollEnd) {
      const onScrollEnd = () => settleJumpToBottomRef.current();
      el.addEventListener("scrollend", onScrollEnd, { once: true });
      state.cleanupScrollEnd = () => {
        el.removeEventListener("scrollend", onScrollEnd);
      };
    }
    state.jumpTimer = setTimeout(() => settleJumpToBottomRef.current(), SCROLL_TO_BOTTOM_SETTLE_MS);
  }, []);

  const interruptToBrowsingRef = useRef<() => void>(() => {});
  interruptToBrowsingRef.current = () => {
    unreadAnchor.tripUserScroll();
    const el = scrollerRef.current;
    const state = scrollStateRef.current;
    if (!el || el.scrollHeight <= el.clientHeight) return;
    cancelJumpTracking();
    state.pendingProgrammaticScroll = null;
    if (state.mode === "browsing") return;
    const pendingUnseen = state.unseenDuringJump;
    state.unseenDuringJump = 0;
    state.mode = "browsing";
    if (pendingUnseen > 0) {
      setUnseenWhileScrolledUp((prev) => prev + pendingUnseen);
    }
    recordThreadGeometry(el);
    syncScrollUI(el.scrollHeight - el.clientHeight - el.scrollTop);
    refreshRemainingUnreadRef.current();
  };

  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    return listenForMessageBrowsing(el, () => interruptToBrowsingRef.current());
  }, [conversationId, rootId, scrollerRef]);

  useEffect(() => () => cancelJumpTracking(), [conversationId, rootId, cancelJumpTracking]);

  const scrollToLatestBottom = useCallback(() => {
    unreadAnchor.tripUserScroll();
    cancelJumpTracking();
    prependAnchorRef.current = null;
    const state = scrollStateRef.current;
    state.pendingProgrammaticScroll = null;
    state.unseenDuringJump = 0;
    setUnseenWhileScrolledUp(0);
    setRemainingUnreadBelow(0);
    setIsScrolledUp(false);
    const el = scrollerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      state.mode = "following";
      recordThreadGeometry(el);
      setRemainingUnreadBelow(0);
      reportReadBoundary();
      return;
    }
    if (distanceFromBottom > SMOOTH_SCROLL_MAX_DISTANCE_RATIO * el.clientHeight) {
      state.mode = "following";
      jumpInstantToBottom(el);
      setRemainingUnreadBelow(0);
      reportReadBoundary();
      return;
    }
    state.mode = "jumping";
    recordThreadGeometry(el);
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    const distanceAfter = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceAfter <= NEAR_BOTTOM_PX) {
      cancelJumpTracking();
      state.mode = "following";
      recordThreadGeometry(el);
      setRemainingUnreadBelow(0);
      reportReadBoundary();
      return;
    }
    scheduleJumpSettle(el);
  }, [
    unreadAnchor,
    cancelJumpTracking,
    scrollerRef,
    recordThreadGeometry,
    reportReadBoundary,
    jumpInstantToBottom,
    scheduleJumpSettle,
  ]);

  const handleScroll = useCallback(() => {
    const node = scrollerRef.current;
    if (!node) return;
    const state = scrollStateRef.current;
    const prevScrollHeight = state.lastScrollHeight;
    const prevClientHeight = state.lastClientHeight;
    const distanceFromBottom = node.scrollHeight - node.clientHeight - node.scrollTop;

    if (state.mode === "jumping") {
      if (distanceFromBottom <= NEAR_BOTTOM_PX) {
        cancelJumpTracking();
        state.mode = "following";
        state.unseenDuringJump = 0;
        state.pendingProgrammaticScroll = null;
        recordThreadGeometry(node);
        syncScrollUI(distanceFromBottom);
        setRemainingUnreadBelow(0);
        reportReadBoundary();
      } else {
        recordThreadGeometry(node);
        scheduleJumpSettle(node);
      }
      return;
    }

    const pending = state.pendingProgrammaticScroll;
    if (pending !== null && Math.abs(node.scrollTop - pending.scrollTop) <= 2) {
      const geometryMatches =
        node.scrollHeight === pending.scrollHeight && node.clientHeight === pending.clientHeight;
      state.pendingProgrammaticScroll = null;
      if (geometryMatches) {
        recordThreadGeometry(node);
        syncScrollUI(distanceFromBottom);
        refreshRemainingUnreadRef.current();
        scheduleScrollReadBoundary();
        return;
      }
      if (state.mode === "following") {
        // Content grew or viewport shrank before the async scroll event arrived; stay pinned.
        writeThreadScrollTop(node, node.scrollHeight);
        syncScrollUI(0);
        refreshRemainingUnreadRef.current();
        scheduleScrollReadBoundary();
        return;
      }
      if (state.mode === "browsing") {
        const prevWidth = state.lastClientWidth;
        const delta =
          prevWidth === 0 || Math.abs(node.clientWidth - prevWidth) < 1
            ? viewportReadingAnchorDelta(node, state.browsingAnchor)
            : 0;
        if (delta !== 0) {
          const maxTop = Math.max(0, node.scrollHeight - node.clientHeight);
          writeThreadScrollTop(node, Math.max(0, Math.min(maxTop, node.scrollTop + delta)));
        } else {
          recordThreadGeometry(node);
        }
        syncScrollUI(node.scrollHeight - node.clientHeight - node.scrollTop);
        refreshRemainingUnreadRef.current();
        scheduleScrollReadBoundary();
        return;
      }
    }
    state.pendingProgrammaticScroll = null;

    const atBottom = distanceFromBottom <= NEAR_BOTTOM_PX;
    if (state.mode === "following") {
      if (atBottom) {
        state.unseenDuringJump = 0;
        recordThreadGeometry(node);
        syncScrollUI(distanceFromBottom);
      } else if (
        prevScrollHeight > 0
        && (node.scrollHeight !== prevScrollHeight || node.clientHeight < prevClientHeight)
      ) {
        // Layout, streaming expansion, or composer resize shifted heights while following without an upward gesture.
        writeThreadScrollTop(node, node.scrollHeight);
        syncScrollUI(0);
      } else {
        tripUserScroll();
        state.mode = "browsing";
        recordThreadGeometry(node);
        syncScrollUI(distanceFromBottom);
      }
    } else {
      // Manual scroll during cached/initial paint immediately cancels pending unread anchor.
      tripUserScroll();
      state.mode = atBottom ? "following" : "browsing";
      if (atBottom) state.unseenDuringJump = 0;
      recordThreadGeometry(node);
      syncScrollUI(distanceFromBottom);
    }
    refreshRemainingUnreadRef.current();
    scheduleScrollReadBoundary();
  }, [
    scrollerRef,
    cancelJumpTracking,
    recordThreadGeometry,
    syncScrollUI,
    reportReadBoundary,
    scheduleJumpSettle,
    scheduleScrollReadBoundary,
    writeThreadScrollTop,
    tripUserScroll,
  ]);
  handleScrollRef.current = handleScroll;

  useIncomingUnseenTracker(
    `${conversationId}:${rootId}`,
    replyMessages,
    selfUserId,
    false,
    (incomingCount, firstIncomingId) => {
      const state = scrollStateRef.current;
      if (state.mode === "browsing") {
        setUnseenWhileScrolledUp((prev) => prev + incomingCount);
      } else if (state.mode === "jumping") {
        state.unseenDuringJump += incomingCount;
      }
      if (firstIncomingId && (state.mode !== "following" || (Boolean(onRead) && !isForegroundAndFocused()))) {
        unreadAnchor.recordLiveBookmark(firstIncomingId);
      }
    },
    () => refreshRemainingUnreadRef.current(),
  );

  useLayoutEffect(() => {
    locatedRef.current = null;
  }, [visitKey]);

  useLayoutEffect(() => {
    initialHydratedRef.current = false;
    prependAnchorRef.current = null;
    cancelJumpTracking();
    const state = scrollStateRef.current;
    state.mode = hasRouteTarget ? "browsing" : "following";
    state.browsingAnchor = null;
    state.pendingProgrammaticScroll = null;
    state.unseenDuringJump = 0;
    setIsScrolledUp(false);
    setUnseenWhileScrolledUp(0);
    setRemainingUnreadBelow(0);
  }, [conversationId, rootId, hasRouteTarget, cancelJumpTracking]);

  // Main layout synchronization for locate target, older-page prepend restore, desktop anchor, and tail follow.
  useLayoutEffect(() => {
    if (!hasOnlineData) {
      const node = scrollerRef.current;
      if (node && tailOptimisticCount > 0 && scrollStateRef.current.mode === "following") {
        node.scrollTop = node.scrollHeight;
      }
      return;
    }
    if (pendingTarget && pendingTarget !== locatedRef.current) {
      if (locateMessage(pendingTarget)) {
        locatedRef.current = hasRouteTarget ? pendingTarget : null;
        onLocatedTargetRef.current();
        prependAnchorRef.current = null;
        return;
      }
      if (nextCursor && !olderError) {
        if (!fetchingOlder) onLoadOlderRef.current();
        return;
      }
    }
    const previous = prependAnchorRef.current;
    if (previous && previous.pageCount !== pageCount) {
      prependAnchorRef.current = null;
      const row = document.getElementById(previous.id);
      if (row && scrollerRef.current) {
        writeThreadScrollTop(
          scrollerRef.current,
          scrollerRef.current.scrollTop + row.getBoundingClientRect().top - previous.top,
        );
      }
      return;
    }
    if (unreadAnchor.hasPendingAnchor) return;
    const node = scrollerRef.current;
    if (
      node
      && !hasRouteTarget
      && !unreadAnchor.entryFirstUnreadId
      && restoreDesktopReadingAnchor(desktopHistory, node, conversationId, rootId, true)
    ) {
      handleScrollRef.current();
      return;
    }
    if (node && scrollStateRef.current.mode === "following") {
      initialHydratedRef.current = true;
      writeThreadScrollTop(node, node.scrollHeight);
      syncScrollUI(0);
      reportReadBoundary();
    }
  }, [
    hasOnlineData,
    replyMessages,
    pageCount,
    pendingTarget,
    hasRouteTarget,
    visitKey,
    nextCursor,
    fetchingOlder,
    olderError,
    tailOptimisticCount,
    unreadAnchor.hasPendingAnchor,
    unreadAnchor.entryFirstUnreadId,
    conversationId,
    rootId,
    desktopHistory,
    scrollerRef,
    locateMessage,
    writeThreadScrollTop,
    syncScrollUI,
    reportReadBoundary,
  ]);

  // Preserve #942 ResizeObserver browsing anchor stability in WebKit/WKWebView.
  useLayoutEffect(() => {
    const scroller = scrollerRef.current;
    const list = listRef.current;
    const state = scrollStateRef.current;
    state.pendingProgrammaticScroll = null;
    state.browsingAnchor = null;
    state.lastScrollHeight = scroller?.scrollHeight ?? 0;
    state.lastClientHeight = scroller?.clientHeight ?? 0;
    state.lastClientWidth = scroller?.clientWidth ?? 0;
    if (!scroller || !list || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (prependAnchorRef.current || hasPendingAnchorRef.current) return;
      if (state.mode === "following") {
        if (scroller.scrollHeight !== state.lastScrollHeight || scroller.clientHeight !== state.lastClientHeight) {
          writeThreadScrollTop(scroller, scroller.scrollHeight);
          scheduleScrollReadBoundaryRef.current();
        } else {
          recordThreadGeometry(scroller);
        }
        return;
      }
      if (state.mode === "browsing") {
        if (state.lastClientWidth > 0 && Math.abs(scroller.clientWidth - state.lastClientWidth) >= 1) {
          recordThreadGeometry(scroller);
          return;
        }
        if (state.lastScrollHeight > 0 && scroller.scrollHeight !== state.lastScrollHeight) {
          const delta = viewportReadingAnchorDelta(scroller, state.browsingAnchor);
          if (delta !== 0) {
            const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            writeThreadScrollTop(scroller, Math.max(0, Math.min(maxTop, scroller.scrollTop + delta)));
          } else {
            recordThreadGeometry(scroller);
          }
        }
      }
    });
    observer.observe(list);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [conversationId, rootId, scrollerRef, listRef, unreadAnchor.hasPendingAnchor, writeThreadScrollTop, recordThreadGeometry]);

  const capturePrependAnchor = useCallback(() => {
    // Auto-paging older replies to locate first_unread_message_id must not restore the old top row afterward.
    if (unreadAnchor.phaseRef.current === "paging") {
      prependAnchorRef.current = null;
      scrollStateRef.current.mode = "browsing";
      return;
    }
    const pane = scrollerRef.current;
    const rows = pane?.querySelectorAll<HTMLElement>(".chat-thread-message[id], .chat-bubble-system[id]");
    const first =
      rows &&
      Array.from(rows).find(
        (row) => row.id !== `thread-message-${rootId}` && row.getBoundingClientRect().bottom >= pane!.getBoundingClientRect().top,
      );
    if (first) prependAnchorRef.current = { id: first.id, top: first.getBoundingClientRect().top, pageCount };
    scrollStateRef.current.mode = "browsing";
  }, [scrollerRef, rootId, pageCount, unreadAnchor.phaseRef]);

  const forceFollowTail = useCallback(() => {
    tripUserScroll();
    clearBookmark();
    cancelJumpTracking();
    scrollStateRef.current.mode = "following";
    scrollStateRef.current.unseenDuringJump = 0;
    setUnseenWhileScrolledUp(0);
    setIsScrolledUp(false);
    setRemainingUnreadBelow(0);
  }, [tripUserScroll, clearBookmark, cancelJumpTracking]);

  const flushReadOnClose = useCallback(() => {
    if (slot3Superseded) return;
    reportReadBoundary({ ignoreFocus: true });
  }, [slot3Superseded, reportReadBoundary]);

  const resetLocatedTarget = useCallback(() => {
    locatedRef.current = null;
  }, []);

  const pillCount = Math.max(remainingUnreadBelow, unseenWhileScrolledUp);
  const showScrollBottomPill = isScrolledUp || pillCount > 0;

  return {
    entryFirstUnreadId: unreadAnchor.entryFirstUnreadId,
    pillCount,
    showScrollBottomPill,
    handleScroll,
    scrollToLatestBottom,
    capturePrependAnchor,
    forceFollowTail,
    flushReadOnClose,
    resetLocatedTarget,
  };
}
