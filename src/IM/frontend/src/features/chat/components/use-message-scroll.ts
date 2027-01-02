import { useDesktopReadingAnchor, restoreDesktopReadingAnchor, useDesktopHistory } from "../desktop-history-view";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Message } from "../chat-types";
import type { MessagePaneProps } from "./message-pane-props";
import type { OptimisticSendItem } from "../optimistic-send-store";
import { listenForMessageBrowsing } from "./message-scroll-gestures";
import {
  type HistoryScrollAnchor,
  type ViewportReadingAnchor,
  captureViewportReadingAnchor,
  collapsedApprovalAnchor,
  historyAnchorAt,
  restoredScrollTop,
  viewportReadingAnchorDelta,
} from "./message-scroll-geometry";
import { isForegroundAndFocused, useMessageReadBoundary } from "./use-message-read-boundary";
import {
  countUnreadBelowViewport,
  isScrollerAtTrueBottom,
  useIncomingUnseenTracker,
  useUnreadAnchor,
} from "./use-unread-anchor";
import { useReflowReadingAnchor } from "../hooks/use-reflow-reading-anchor";
import { useOptionalWorkspaceLayout } from "../use-workspace-layout";

type ScrollMode = "following" | "browsing" | "jumping";

interface PendingProgrammaticScroll {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

const NEAR_BOTTOM_PX = 80;
const SCROLL_TO_BOTTOM_THRESHOLD_PX = 200;
const SMOOTH_SCROLL_MAX_DISTANCE_RATIO = 1.5;
const HISTORY_LOAD_THRESHOLD_MAX_PX = 600;
const SCROLL_TO_BOTTOM_SETTLE_MS = 700;

interface MessageScrollOptions {
  conversation: MessagePaneProps["conversation"];
  focusMessageId: MessagePaneProps["focusMessageId"];
  firstUnreadMessageId: MessagePaneProps["firstUnreadMessageId"];
  awaitingUnreadAnchor: MessagePaneProps["awaitingUnreadAnchor"];
  onExitContext: MessagePaneProps["onExitContext"];
  readingPositions: MessagePaneProps["readingPositions"];
  directReadThroughId: MessagePaneProps["directReadThroughId"];
  isMobile: boolean;
  sendError: MessagePaneProps["sendError"];
  selfUserId: string | null;
  hasMoreHistory: MessagePaneProps["hasMoreHistory"];
  isLoadingHistory: boolean;
  onLoadOlder: MessagePaneProps["onLoadOlder"];
  onReadMessage: MessagePaneProps["onReadMessage"];
  messages: Message[];
  hasSavedRows: boolean;
  tailOptimistic: OptimisticSendItem[];
  openThreadId: string | null;
}

export function useMessageScroll({
  conversation, focusMessageId, firstUnreadMessageId, awaitingUnreadAnchor, onExitContext, readingPositions, directReadThroughId, isMobile,
  sendError, selfUserId, hasMoreHistory, isLoadingHistory, onLoadOlder, onReadMessage,
  messages, hasSavedRows, tailOptimistic, openThreadId
}: MessageScrollOptions) {
  const hasFocusedMessage = Boolean(focusMessageId);
  // A link can target the live timeline. Only a separate history window has an exit action.
  const isHistoryContext = Boolean(onExitContext);
  const {session:desktopHistory} = useDesktopHistory();
  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  useDesktopReadingAnchor(messagesContainerRef, conversation.id, null, !messages.length && hasSavedRows);
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const historyWasLoadingRef = useRef(false);
  const scrollStateRef = useRef<{
    mode: ScrollMode;
    lastScrollTop: number;
    lastScrollHeight: number;
    lastClientHeight: number;
    lastClientWidth: number;
    browsingAnchor: ViewportReadingAnchor | null;
    pendingProgrammaticScroll: PendingProgrammaticScroll | null;
    historyAnchor: HistoryScrollAnchor | null;
    anchorEpoch: number;
    skipNextAutoScroll: boolean;
    unseenDuringJump: number;
    jumpTimer: ReturnType<typeof setTimeout> | null;
    cleanupScrollEnd: (() => void) | null;
  }>({
    mode: hasFocusedMessage ? "browsing" : "following",
    lastScrollTop: 0,
    lastScrollHeight: 0,
    lastClientHeight: 0,
    lastClientWidth: 0,
    browsingAnchor: null,
    pendingProgrammaticScroll: null,
    historyAnchor: null,
    anchorEpoch: 0,
    skipNextAutoScroll: false,
    unseenDuringJump: 0,
    jumpTimer: null,
    cleanupScrollEnd: null,
  });
  const returnPosition = useRef(readingPositions?.get(conversation.id));
  const oldestRequestedForReturn = useRef<string | undefined>(undefined);
  const lastMessageIdRef = useRef<string | null>(null);
  const forceScrollToBottomRef = useRef(false);
  const workspaceLayout = useOptionalWorkspaceLayout();
  function messageRows(): HTMLElement[] {
    const el = messagesContainerRef.current;
    if (!el) return [];
    return Array.from(el.querySelectorAll<HTMLElement>("[data-message-id]"));
  }

  const [isScrolledUp, setIsScrolledUp] = useState(false);
  const [unseenWhileScrolledUp, setUnseenWhileScrolledUp] = useState(0);
  const [remainingUnreadBelow, setRemainingUnreadBelow] = useState(0);

  function recordScrollGeometry(el: HTMLElement) {
    const state = scrollStateRef.current;
    state.lastScrollTop = el.scrollTop;
    state.lastScrollHeight = el.scrollHeight;
    state.lastClientHeight = el.clientHeight;
    state.lastClientWidth = el.clientWidth;
    state.browsingAnchor = state.mode === "browsing" ? captureViewportReadingAnchor(el) : null;
  }

  function recordProgrammaticScroll(el: HTMLElement) {
    const state = scrollStateRef.current;
    recordScrollGeometry(el);
    state.pendingProgrammaticScroll =
      el.scrollHeight > 0 || el.clientHeight > 0
        ? {
            scrollTop: el.scrollTop,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
          }
        : null;
  }

  function writeScrollTop(el: HTMLElement, nextTop: number) {
    const beforeTop = el.scrollTop;
    if (beforeTop !== nextTop) {
      el.scrollTop = nextTop;
      // Only arm pendingProgrammaticScroll if the clamped assignment actually moved scrollTop and will emit scroll.
      if (el.scrollTop !== beforeTop) {
        recordProgrammaticScroll(el);
      } else {
        recordScrollGeometry(el);
      }
    } else {
      recordScrollGeometry(el);
    }
  }

  useReflowReadingAnchor(messagesContainerRef, {
    isPinnedToBottom: () => scrollStateRef.current.mode === "following",
    writeScrollTop,
    registerCapture: (fn) => workspaceLayout?.registerAnchorCapture("main", fn),
  });

  function jumpInstantToBottom(el: HTMLElement) {
    const beforeTop = el.scrollTop;
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "instant" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    // Guarantee bottom landing when a stubbed scrollTo ignores writes or content-visibility expands synchronously.
    if (el.scrollHeight - el.clientHeight - el.scrollTop > NEAR_BOTTOM_PX) {
      el.scrollTop = el.scrollHeight;
    }
    if (el.scrollTop !== beforeTop) {
      recordProgrammaticScroll(el);
    } else {
      recordScrollGeometry(el);
    }
  }

  function syncScrollUI(distanceFromBottom: number) {
    setIsScrolledUp(distanceFromBottom > SCROLL_TO_BOTTOM_THRESHOLD_PX);
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      setUnseenWhileScrolledUp(0);
    }
  }

  function syncModeFromDom(el: HTMLElement) {
    cancelJumpTracking();
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    scrollStateRef.current.mode = distanceFromBottom <= NEAR_BOTTOM_PX ? "following" : "browsing";
    if (scrollStateRef.current.mode === "following") {
      scrollStateRef.current.unseenDuringJump = 0;
    }
    recordScrollGeometry(el);
    syncScrollUI(distanceFromBottom);
  }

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

  function invalidateHistoryAnchor() {
    const state = scrollStateRef.current;
    state.historyAnchor = null;
    state.skipNextAutoScroll = false;
    state.anchorEpoch += 1;
    returnPosition.current = undefined;
    oldestRequestedForReturn.current = undefined;
  }

  function captureHistoryAnchor() {
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    if (
      !el
      || state.mode === "jumping"
      || (state.mode === "following" && el.scrollHeight <= el.clientHeight)
    ) return;
    state.historyAnchor = historyAnchorAt(el, state.anchorEpoch);
  }

  function restoreHistoryAnchor() {
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    const anchor = state.historyAnchor;
    if (!el || !anchor) return;
    state.historyAnchor = null;
    if (anchor.epoch !== state.anchorEpoch || state.mode === "jumping") return;
    writeScrollTop(el, restoredScrollTop(el, anchor));
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      state.mode = "following";
      state.unseenDuringJump = 0;
      state.browsingAnchor = null;
    } else {
      state.mode = "browsing";
      state.browsingAnchor = captureViewportReadingAnchor(el);
    }
    // Always skip auto-scroll on the restore commit itself so the anchor position holds;
    // subsequent arrivals still follow when distanceFromBottom stayed near bottom.
    state.skipNextAutoScroll = true;
    syncScrollUI(distanceFromBottom);
  }

  function maybeLoadOlderFromScroll(isDownwardScroll: boolean) {
    const el = messagesContainerRef.current;
    if (
      !el
      || scrollStateRef.current.mode !== "browsing"
      || isDownwardScroll
      || hasMoreHistory !== true
      || isLoadingHistory
      || !onLoadOlder
    ) return;
    const scrollable = el.scrollHeight - el.clientHeight;
    if (scrollable <= 0) return;
    const threshold = Math.min(HISTORY_LOAD_THRESHOLD_MAX_PX, scrollable / 3);
    if (el.scrollTop <= threshold) onLoadOlder();
  }

  useEffect(() => {
    return () => cancelJumpTracking();
  }, [conversation.id, cancelJumpTracking]);

  const settleJumpToBottomRef = useRef<() => void>(() => {});
  settleJumpToBottomRef.current = () => {
    const state = scrollStateRef.current;
    if (state.mode !== "jumping") return;
    cancelJumpTracking();
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom > NEAR_BOTTOM_PX) {
      jumpInstantToBottom(el);
    } else {
      recordScrollGeometry(el);
    }
    state.mode = "following";
    state.unseenDuringJump = 0;
    syncScrollUI(0);
    reportReadBoundary();
  };

  function scheduleJumpSettle(el: HTMLDivElement) {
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
  }

  const interruptToBrowsingRef = useRef<(intent?: "navigation") => void>(() => {});
  interruptToBrowsingRef.current = intent => {
    unreadAnchor.tripUserScroll();
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    if (!el || el.scrollHeight <= el.clientHeight) return;
    cancelJumpTracking();
    state.pendingProgrammaticScroll = null;
    if (state.mode === "browsing") {
      // Revealing a quoted member changes the list height before smooth scrolling.
      // Discard the pre-navigation anchor so resize compensation cannot undo the jump.
      if (intent === "navigation") recordScrollGeometry(el);
      return;
    }
    const pendingUnseen = state.unseenDuringJump;
    state.unseenDuringJump = 0;
    state.mode = "browsing";
    if (pendingUnseen > 0) {
      setUnseenWhileScrolledUp((prev) => prev + pendingUnseen);
    }
    recordScrollGeometry(el);
    syncScrollUI(el.scrollHeight - el.clientHeight - el.scrollTop);
  };

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el) return;
    return listenForMessageBrowsing(el, intent => interruptToBrowsingRef.current(intent));
  }, [conversation.id]);

  function scrollToLatestBottom() {
    unreadAnchor.tripUserScroll();
    cancelJumpTracking();
    invalidateHistoryAnchor();
    const state = scrollStateRef.current;
    state.pendingProgrammaticScroll = null;
    state.unseenDuringJump = 0;
    setUnseenWhileScrolledUp(0);
    setRemainingUnreadBelow(0);
    setIsScrolledUp(false);
    if (onExitContext) {
      state.mode = "following";
      onExitContext();
      return;
    }
    const el = messagesContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceFromBottom <= NEAR_BOTTOM_PX) {
      state.mode = "following";
      recordScrollGeometry(el);
      reportReadBoundary();
      return;
    }
    if (distanceFromBottom > SMOOTH_SCROLL_MAX_DISTANCE_RATIO * el.clientHeight) {
      // Long jumps bypass smooth scrolling so content-visibility height expansion cannot strand the viewport.
      state.mode = "following";
      jumpInstantToBottom(el);
      reportReadBoundary();
      return;
    }
    state.mode = "jumping";
    recordScrollGeometry(el);
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      el.scrollTop = el.scrollHeight;
    }
    const distanceAfter = el.scrollHeight - el.clientHeight - el.scrollTop;
    if (distanceAfter <= NEAR_BOTTOM_PX) {
      cancelJumpTracking();
      state.mode = "following";
      recordScrollGeometry(el);
      reportReadBoundary();
      return;
    }
    scheduleJumpSettle(el);
  }

  const refreshRemainingUnreadRef = useRef<() => void>(() => {});
  const reportReadBoundaryRef = useRef<() => void>(() => {});
  const unreadAnchor = useUnreadAnchor({
    scopeKey: conversation.id,
    firstUnreadMessageId,
    awaitingUnreadAnchor: Boolean(awaitingUnreadAnchor),
    hasExplicitTarget: hasFocusedMessage || isHistoryContext,
    messages,
    hasMoreOlder: hasMoreHistory,
    isLoadingOlder: isLoadingHistory,
    onLoadOlder,
    maxAutoPages: 3,
    containerRef: messagesContainerRef,
    elementIdPrefix: "chat-message-",
    dividerElementId: "chat-unread-divider",
    writeScrollTop,
    onAnchored: ({ atBottom }) => {
      cancelJumpTracking();
      invalidateHistoryAnchor();
      const state = scrollStateRef.current;
      state.mode = atBottom ? "following" : "browsing";
      state.unseenDuringJump = 0;
      lastMessageIdRef.current = tailOptimistic.at(-1)?.key ?? messages.at(-1)?.id ?? null;
      const el = messagesContainerRef.current;
      if (el) {
        recordScrollGeometry(el);
        syncScrollUI(Math.max(0, el.scrollHeight - el.clientHeight - el.scrollTop));
      }
      refreshRemainingUnreadRef.current();
    },
    onSettled: () => {
      const el = messagesContainerRef.current;
      if (el && isScrollerAtTrueBottom(el, messages, "chat-message-", NEAR_BOTTOM_PX) && scrollStateRef.current.mode !== "jumping") {
        scrollStateRef.current.mode = "following";
        recordScrollGeometry(el);
        syncScrollUI(0);
      }
      refreshRemainingUnreadRef.current();
      reportReadBoundaryRef.current();
    },
    onSkipped: (reason) => {
      refreshRemainingUnreadRef.current();
      if (reason === "no-unread") reportReadBoundaryRef.current();
    },
  });
  const hasPendingAnchorRef = useRef(false);
  hasPendingAnchorRef.current = unreadAnchor.hasPendingAnchor;

  const { reportReadBoundary, scheduleScrollReadBoundary, lastReadRef } = useMessageReadBoundary({
    conversationId: conversation.id,
    isFollowing: () => scrollStateRef.current.mode === "following",
    messages, directReadThroughId, isMobile, openThreadId, onReadMessage,
    containerRef: messagesContainerRef,
    elementIdPrefix: "chat-message-",
    suppressInitialRead: unreadAnchor.shouldSuppressInitialRead,
    isAtBottom: () => {
      const el = messagesContainerRef.current;
      return el ? isScrollerAtTrueBottom(el, messages, "chat-message-", NEAR_BOTTOM_PX) : true;
    },
    allowProgressiveBrowsingRead: Boolean(unreadAnchor.entryFirstUnreadId),
    onWatermarkAdvanced: () => refreshRemainingUnreadRef.current(),
  });
  reportReadBoundaryRef.current = reportReadBoundary;
  refreshRemainingUnreadRef.current = () => {
    setRemainingUnreadBelow(
      countUnreadBelowViewport(
        messagesContainerRef.current, messages, unreadAnchor.entryFirstUnreadId,
        lastReadRef.current, selfUserId, "chat-message-",
      ),
    );
  };

  function handleMessagesScroll() {
    const el = messagesContainerRef.current;
    if (!el) return;
    const state = scrollStateRef.current;
    const prevScrollTop = state.lastScrollTop;
    const prevScrollHeight = state.lastScrollHeight;
    const prevClientHeight = state.lastClientHeight;
    const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;

    if (state.mode === "jumping") {
      if (distanceFromBottom <= NEAR_BOTTOM_PX) {
        cancelJumpTracking();
        state.mode = "following";
        state.unseenDuringJump = 0;
        state.pendingProgrammaticScroll = null;
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
        reportReadBoundary();
      } else {
        // Keep jumping across smooth-scroll frames and DOM height jitter; only real gestures interrupt.
        recordScrollGeometry(el);
        scheduleJumpSettle(el);
      }
      return;
    }

    const pending = state.pendingProgrammaticScroll;
    if (pending !== null && Math.abs(el.scrollTop - pending.scrollTop) <= 2) {
      const geometryMatches =
        el.scrollHeight === pending.scrollHeight && el.clientHeight === pending.clientHeight;
      state.pendingProgrammaticScroll = null;
      if (geometryMatches) {
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
        scheduleScrollReadBoundary();
        return;
      }
      if (state.mode === "browsing") {
        // Content height changed (e.g. an image decoded) between our programmatic scroll write
        // and this async scroll event: keep the existing browsingAnchor anchored instead of
        // baking the uncompensated shift into recordScrollGeometry, while still suppressing
        // an immediate onLoadOlder cascade.
        const delta =
          state.lastClientWidth === 0 || Math.abs(el.clientWidth - state.lastClientWidth) < 1
            ? viewportReadingAnchorDelta(el, state.browsingAnchor)
            : 0;
        if (delta !== 0) {
          const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
          writeScrollTop(el, Math.max(0, Math.min(maxTop, el.scrollTop + delta)));
        } else {
          recordScrollGeometry(el);
        }
        syncScrollUI(el.scrollHeight - el.clientHeight - el.scrollTop);
        scheduleScrollReadBoundary();
        return;
      }
    }
    state.pendingProgrammaticScroll = null;
    unreadAnchor.tripUserScroll();

    const isDownwardScroll = prevScrollHeight > 0 && el.scrollTop > prevScrollTop;

    if (state.mode === "following") {
      if (distanceFromBottom <= NEAR_BOTTOM_PX) {
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
      } else if (
        prevScrollHeight > 0
        && (el.scrollHeight !== prevScrollHeight || el.clientHeight < prevClientHeight)
      ) {
        // Layout, overflow-anchor, or content-visibility shifted heights while following without an upward gesture.
        writeScrollTop(el, el.scrollHeight);
        syncScrollUI(0);
      } else {
        state.mode = "browsing";
        recordScrollGeometry(el);
        syncScrollUI(distanceFromBottom);
        maybeLoadOlderFromScroll(isDownwardScroll);
      }
    } else {
      if (distanceFromBottom <= NEAR_BOTTOM_PX && (isDownwardScroll || prevScrollHeight === 0)) {
        state.mode = "following";
      }
      recordScrollGeometry(el);
      syncScrollUI(distanceFromBottom);
      maybeLoadOlderFromScroll(isDownwardScroll);
    }

    refreshRemainingUnreadRef.current();
    scheduleScrollReadBoundary();
  }

  // The workspace keys the pane by conversation. Capture geometry before React removes its DOM.
  const latest = messages.at(-1);
  const latestAt = Math.max(Date.parse(latest?.created_at ?? "") || 0, Date.parse(conversation.last_message_at ?? "") || 0);
  const latestRef = useRef({ id: latest?.id, at: latestAt });
  useLayoutEffect(() => { latestRef.current = { id: latest?.id, at: latestAt }; }, [latest?.id, latestAt]);
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    if (!readingPositions || !el) return;
    return () => {
      const tail = latestRef.current;
      if (!tail.id || returnPosition.current) return;
      const top = el.getBoundingClientRect().top;
      const row = el.scrollHeight - el.clientHeight - el.scrollTop > NEAR_BOTTOM_PX
        ? messageRows().find(item => item.getBoundingClientRect().bottom > top) : undefined;
      if (row?.dataset.messageId) {
        readingPositions.set(conversation.id, {
          anchorId: row.dataset.messageId, offset: row.getBoundingClientRect().top - top,
          latestId: tail.id, latestAt: tail.at
        });
      } else {
        readingPositions.delete(conversation.id);
      }
    };
  }, [conversation.id, readingPositions]);

  useLayoutEffect(() => {
    lastMessageIdRef.current = null;
    lastReadRef.current = null;
    forceScrollToBottomRef.current = false;
    historyWasLoadingRef.current = false;
    cancelJumpTracking();
    const state = scrollStateRef.current;
    state.mode = hasFocusedMessage ? "browsing" : "following";
    state.lastScrollTop = 0;
    state.lastScrollHeight = 0;
    state.lastClientHeight = 0;
    state.lastClientWidth = 0;
    state.browsingAnchor = null;
    state.pendingProgrammaticScroll = null;
    state.historyAnchor = null;
    state.anchorEpoch += 1;
    state.skipNextAutoScroll = false;
    state.unseenDuringJump = 0;
    setIsScrolledUp(false);
    setUnseenWhileScrolledUp(0);
    setRemainingUnreadBelow(0);
  }, [conversation.id, hasFocusedMessage, cancelJumpTracking]);

  useIncomingUnseenTracker(
    `${conversation.id}:${hasFocusedMessage ? "focus" : "live"}`,
    messages,
    selfUserId,
    isHistoryContext,
    (incomingCount, firstIncomingId) => {
      const state = scrollStateRef.current;
      if (state.mode === "browsing") {
        setUnseenWhileScrolledUp((prev) => prev + incomingCount);
      } else if (state.mode === "jumping") {
        state.unseenDuringJump += incomingCount;
      }
      if (firstIncomingId && (state.mode !== "following" || (Boolean(onReadMessage) && !isForegroundAndFocused()))) {
        unreadAnchor.recordLiveBookmark(firstIncomingId);
      }
    },
    () => refreshRemainingUnreadRef.current(),
  );

  useEffect(() => {
    if (sendError) forceScrollToBottomRef.current = false;
  }, [sendError]);

  useLayoutEffect(() => {
    if (isLoadingHistory && !historyWasLoadingRef.current && !returnPosition.current) {
      captureHistoryAnchor();
    }
    if (!isLoadingHistory && historyWasLoadingRef.current) {
      restoreHistoryAnchor();
    }
    historyWasLoadingRef.current = isLoadingHistory;
  }, [isLoadingHistory, messages]);

  // Auto-scroll only when the user is already following the bottom, or when the
  // local user just sent a message. Prepending history and off-bottom arrivals
  // must not steal the reading position.
  useLayoutEffect(() => {
    const el = messagesContainerRef.current;
    const state = scrollStateRef.current;
    // An empty chat is an introduction to read from the top, not a message stream.
    if (!el || (messages.length === 0 && tailOptimistic.length === 0)) return;
    const lastTailId = tailOptimistic.at(-1)?.key ?? null;
    const lastMessage = messages[messages.length - 1] ?? null;
    const lastMessageId = lastTailId ?? lastMessage?.id ?? null;
    const lastMessageChanged = lastMessageIdRef.current !== lastMessageId;
    const lastMessageIsSelfAuthored =
      Boolean(lastTailId)
      || (lastMessage?.sender.type === "user" &&
      selfUserId !== null &&
      (lastMessage.sender_user_id === selfUserId || lastMessage.sender.id === selfUserId));
    const isInitialHydration = lastMessageIdRef.current === null;
    const forceSendFollow = forceScrollToBottomRef.current && lastMessageChanged && lastMessageIsSelfAuthored;
    if (forceSendFollow) {
      // Sending a message always overrides in-flight history anchors, returnPosition, and skipNextAutoScroll.
      unreadAnchor.tripUserScroll();
      unreadAnchor.clearBookmark();
      cancelJumpTracking();
      invalidateHistoryAnchor();
      lastMessageIdRef.current = lastMessageId;
      state.mode = "following";
      state.unseenDuringJump = 0;
      setRemainingUnreadBelow(0);
      writeScrollTop(el, el.scrollHeight);
      syncScrollUI(0);
      reportReadBoundary();
      forceScrollToBottomRef.current = false;
      return;
    }
    if (unreadAnchor.hasPendingAnchor) return;
    if (!hasFocusedMessage && !unreadAnchor.entryFirstUnreadId && !forceScrollToBottomRef.current && restoreDesktopReadingAnchor(desktopHistory,el,conversation.id,null,true)) {
      lastMessageIdRef.current = latest?.id ?? null;
      syncModeFromDom(el);
      returnPosition.current = undefined;
      return;
    }
    if (returnPosition.current) {
      if (messages.length === 0) {
        if (!forceScrollToBottomRef.current) return;
        returnPosition.current = undefined;
      } else {
        const saved = returnPosition.current;
        if (!hasFocusedMessage && latest?.id === saved.latestId && latestAt <= saved.latestAt) {
          const row = messageRows().find(item => item.dataset.messageId === saved.anchorId) ?? collapsedApprovalAnchor(el, saved.anchorId);
          if (row) {
            writeScrollTop(el, el.scrollTop + row.getBoundingClientRect().top - el.getBoundingClientRect().top - saved.offset);
            lastMessageIdRef.current = saved.latestId;
            syncModeFromDom(el);
            returnPosition.current = undefined;
            return;
          }
          if (hasMoreHistory !== false) {
            // The anchor can be on an older page. Fetch each cursor once during restoration.
            cancelJumpTracking();
            state.mode = "browsing";
            const oldest = messages[0].id;
            if (hasMoreHistory && !isLoadingHistory && oldestRequestedForReturn.current !== oldest) {
              oldestRequestedForReturn.current = oldest;
              onLoadOlder?.();
            }
            return;
          }
        }
        returnPosition.current = undefined;
      }
    }
    if (isHistoryContext && !forceScrollToBottomRef.current) {
      lastMessageIdRef.current = messages.at(-1)?.id ?? null;
      cancelJumpTracking();
      state.mode = "browsing";
      return;
    }
    if (state.skipNextAutoScroll) {
      state.skipNextAutoScroll = false;
      return;
    }
    if (state.historyAnchor) return;
    const shouldFollowBottom =
      state.mode === "following"
      && (!isInitialHydration || (!hasFocusedMessage && !unreadAnchor.entryFirstUnreadId));
    lastMessageIdRef.current = lastMessageId;
    if (shouldFollowBottom) {
      state.mode = "following";
      state.unseenDuringJump = 0;
      writeScrollTop(el, el.scrollHeight);
      syncScrollUI(0);
      reportReadBoundary();
    }
    forceScrollToBottomRef.current = false;
  }, [messages, tailOptimistic, conversation.id, hasFocusedMessage, isHistoryContext, latestAt, hasMoreHistory, isLoadingHistory, unreadAnchor.hasPendingAnchor, unreadAnchor.entryFirstUnreadId]);

  useLayoutEffect(() => {
    const scroller = messagesContainerRef.current;
    const list = messageListRef.current;
    if (!scroller || !list || (messages.length === 0 && tailOptimistic.length === 0) || typeof ResizeObserver === "undefined") return;

    // Cards and media can grow after message data has already rendered.
    // Follow the tail when following, and preserve the browsing reading anchor in WebKit/WKWebView
    // (which lacks CSS overflow-anchor) when content above the viewport expands asynchronously.
    const observer = new ResizeObserver(() => {
      const state = scrollStateRef.current;
      if (state.historyAnchor || hasPendingAnchorRef.current) return;
      if (state.mode === "following" && !isHistoryContext) {
        writeScrollTop(scroller, scroller.scrollHeight);
        return;
      }
      if (state.mode === "browsing") {
        // Horizontal width reflows are owned by `useReflowReadingAnchor`; refresh our baseline
        // width/geometry without writing scrollTop so subsequent vertical resizes stay armed.
        if (state.lastClientWidth > 0 && Math.abs(scroller.clientWidth - state.lastClientWidth) >= 1) {
          recordScrollGeometry(scroller);
          return;
        }
        if (state.lastScrollHeight > 0 && scroller.scrollHeight !== state.lastScrollHeight) {
          const delta = viewportReadingAnchorDelta(scroller, state.browsingAnchor);
          if (delta !== 0) {
            const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            const nextTop = Math.max(0, Math.min(maxTop, scroller.scrollTop + delta));
            writeScrollTop(scroller, nextTop);
          } else {
            recordScrollGeometry(scroller);
          }
        }
      }
    });
    observer.observe(list);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [isHistoryContext, messages.length === 0 && tailOptimistic.length === 0]);

  useEffect(() => {
    const el = messagesContainerRef.current;
    if (!el || hasMoreHistory !== true || isLoadingHistory || !onLoadOlder) return;
    if (el.scrollHeight > 0 && el.scrollHeight <= el.clientHeight) onLoadOlder();
  }, [hasMoreHistory, isLoadingHistory, messages.length, onLoadOlder]);

  return {
    messagesContainerRef, messageListRef, forceScrollToBottomRef, isScrolledUp,
    unseenWhileScrolledUp: Math.max(remainingUnreadBelow, unseenWhileScrolledUp),
    entryFirstUnreadId: unreadAnchor.entryFirstUnreadId,
    scrollToLatestBottom, handleMessagesScroll
  };
}
