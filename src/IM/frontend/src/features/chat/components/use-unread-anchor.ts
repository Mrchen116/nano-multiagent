import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { Message } from "../chat-types";
import { collapsedApprovalAnchor } from "./message-scroll-geometry";
import { isSystemMessage } from "./message-actions";

export type UnreadAnchorPhase = "idle" | "paging" | "anchored" | "skipped";

export const UNREAD_ANCHOR_TOP_MARGIN_PX = 12;
export const BOTTOM_EDGE_TOLERANCE_PX = 8;
const DEFAULT_NEAR_BOTTOM_PX = 80;

type AnchorableMessage = Pick<Message, "id" | "sender_user_id" | "sender" | "system_notice">;

function findMessageElement(
  container: HTMLElement,
  messageId: string,
  elementIdPrefix: "chat-message-" | "thread-message-",
): HTMLElement | null {
  const byId = document.getElementById(`${elementIdPrefix}${messageId}`);
  if (byId && container.contains(byId)) return byId;
  const rows = container.querySelectorAll<HTMLElement>("[data-message-id]");
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i]?.dataset.messageId === messageId) return rows[i]!;
  }
  return elementIdPrefix === "chat-message-" ? collapsedApprovalAnchor(container, messageId) ?? null : null;
}

/** Check whether a scroll container is genuinely pinned to the bottom including its last readable row.
 *
 * Args:
 *   container: Scrollable timeline viewport element.
 *   messages: Chronological messages currently rendered in the container.
 *   elementIdPrefix: DOM id prefix for main or thread rows.
 *   nearBottomPx: Maximum scroll distance from bottom considered pinned.
 *   tolerancePx: Subpixel tolerance for comparing row bottom edge against viewport bottom.
 * Returns:
 *   True when the container is at the true bottom (or unmeasured in a zero-layout test environment).
 */
export function isScrollerAtTrueBottom(
  container: HTMLElement,
  messages: readonly Pick<Message, "id">[],
  elementIdPrefix: "chat-message-" | "thread-message-",
  nearBottomPx = DEFAULT_NEAR_BOTTOM_PX,
  tolerancePx = BOTTOM_EDGE_TOLERANCE_PX,
): boolean {
  if (container.clientHeight <= 0 && container.scrollHeight <= 0) return true;
  const distanceFromBottom = container.scrollHeight - container.clientHeight - container.scrollTop;
  if (distanceFromBottom > nearBottomPx) return false;
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return true;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const id = messages[i]?.id;
    if (!id || id.includes(":relay:")) continue;
    const row = findMessageElement(container, id, elementIdPrefix);
    if (!row) break;
    const rowRect = row.getBoundingClientRect();
    if (rowRect.height > 0 && rowRect.bottom > containerRect.bottom + tolerancePx) {
      return false;
    }
    break;
  }
  return true;
}

/** Find the latest readable message whose bottom edge has entered the viewport.
 *
 * Args:
 *   container: Scrollable timeline viewport element.
 *   messages: Chronological messages rendered inside the container.
 *   elementIdPrefix: DOM id prefix for main or thread rows.
 *   tolerancePx: Subpixel tolerance when comparing bottom edges.
 * Returns:
 *   The latest readable message id whose bottom edge is at or above the viewport bottom,
 *   or undefined if no readable message has its bottom edge visible yet.
 */
export function findBottomEdgeVisibleMessageId(
  container: HTMLElement,
  messages: readonly Pick<Message, "id">[],
  elementIdPrefix: "chat-message-" | "thread-message-",
  tolerancePx = BOTTOM_EDGE_TOLERANCE_PX,
): string | undefined {
  const containerRect = container.getBoundingClientRect();
  if (containerRect.height <= 0) return undefined;
  let lastVisibleId: string | undefined;
  for (let i = 0; i < messages.length; i += 1) {
    const id = messages[i]?.id;
    if (!id || id.includes(":relay:")) continue;
    const row = findMessageElement(container, id, elementIdPrefix);
    if (!row) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height <= 0) continue;
    if (rect.bottom <= containerRect.bottom + tolerancePx) {
      lastVisibleId = id;
    }
  }
  return lastVisibleId;
}

/** Count unread peer messages from the latched unread boundary whose bottom edge remains below viewport.
 *
 * Args:
 *   container: Scrollable timeline viewport element (nullable before mount).
 *   messages: Chronological messages rendered in the container.
 *   entryFirstUnreadId: Visit-latched first unread message id.
 *   lastReadId: Latest personal read watermark already confirmed in this visit.
 *   selfUserId: Current viewer user id to exclude own authored messages.
 *   elementIdPrefix: DOM id prefix for main or thread rows.
 *   tolerancePx: Subpixel tolerance when comparing bottom edges.
 * Returns:
 *   Number of unread peer messages still extending below the viewport bottom.
 */
export function countUnreadBelowViewport(
  container: HTMLElement | null,
  messages: readonly AnchorableMessage[],
  entryFirstUnreadId: string | null,
  lastReadId: string | null,
  selfUserId: string | null | undefined,
  elementIdPrefix: "chat-message-" | "thread-message-",
  tolerancePx = BOTTOM_EDGE_TOLERANCE_PX,
): number {
  if (!entryFirstUnreadId || !messages.length) return 0;
  const firstUnreadIdx = messages.findIndex((m) => m.id === entryFirstUnreadId);
  if (firstUnreadIdx < 0) return 0;
  const lastReadIdx = lastReadId ? messages.findIndex((m) => m.id === lastReadId) : -1;
  const startIdx = Math.max(firstUnreadIdx, lastReadIdx + 1);
  if (startIdx >= messages.length) return 0;

  const containerRect = container?.getBoundingClientRect();
  const hasViewportRect = Boolean(container && containerRect && containerRect.height > 0);
  const farFromBottom = Boolean(
    container
    && container.scrollHeight > 0
    && container.scrollHeight - container.clientHeight - container.scrollTop > DEFAULT_NEAR_BOTTOM_PX,
  );
  if (container && !hasViewportRect && !farFromBottom) return 0;

  let count = 0;
  for (let i = startIdx; i < messages.length; i += 1) {
    const m = messages[i]!;
    if (m.id.includes(":relay:") || isSystemMessage(m as Message)) continue;
    const isSelf = Boolean(selfUserId)
      && (m.sender_user_id === selfUserId || (m.sender.type === "user" && m.sender.id === selfUserId));
    if (isSelf) continue;
    if (container && hasViewportRect && containerRect) {
      const row = findMessageElement(container, m.id, elementIdPrefix);
      if (row) {
        const rect = row.getBoundingClientRect();
        if (rect.height > 0) {
          if (rect.bottom > containerRect.bottom + tolerancePx) count += 1;
          continue;
        }
      }
    }
    if (farFromBottom) count += 1;
  }
  return count;
}

export interface UnreadAnchorOptions {
  /** Visit isolation key: `(conversationId, rootId ?? "main")`. */
  scopeKey: string;
  /** Server-authoritative first unread id (`undefined` = loading/absent, `null` = no unread). */
  firstUnreadMessageId: string | null | undefined;
  /** True while waiting for online metadata on a conversation/thread expected to have unread. */
  awaitingUnreadAnchor?: boolean;
  /** True when an explicit message locator or history context owns the initial scroll position. */
  hasExplicitTarget: boolean;
  messages: readonly AnchorableMessage[];
  hasMoreOlder: boolean | null | undefined;
  isLoadingOlder: boolean;
  onLoadOlder?: () => void;
  maxAutoPages?: number;
  containerRef: RefObject<HTMLElement | null>;
  elementIdPrefix: "chat-message-" | "thread-message-";
  dividerElementId: string;
  writeScrollTop: (el: HTMLElement, nextTop: number) => void;
  onAnchored: (info: { atBottom: boolean; targetId: string }) => void;
  onSettled?: () => void;
  onSkipped?: (reason: "no-unread" | "explicit-target" | "user-scroll") => void;
}

/** Entry-once irreversible unread anchor state machine (`idle -> paging -> anchored | skipped`).
 *
 * Guarantees that a timeline anchors to `first_unread_message_id` at most once per visit,
 * latches the quiet unread divider for the entire visit, protects initial paint against
 * premature read-clearing, and immediately yields to any manual user scroll or explicit locator.
 *
 * Args:
 *   options: Scope, unread metadata, paging hooks, and DOM scroll callbacks.
 * Returns:
 *   Latched divider target, phase accessors, initial-read suppression guard, and user-scroll tripwire.
 */
export function useUnreadAnchor({
  scopeKey,
  firstUnreadMessageId,
  awaitingUnreadAnchor = false,
  hasExplicitTarget,
  messages,
  hasMoreOlder,
  isLoadingOlder,
  onLoadOlder,
  maxAutoPages = 3,
  containerRef,
  elementIdPrefix,
  dividerElementId,
  writeScrollTop,
  onAnchored,
  onSettled,
  onSkipped,
}: UnreadAnchorOptions) {
  const phaseRef = useRef<UnreadAnchorPhase>("idle");
  const settlingRef = useRef(false);
  const settleRafsRef = useRef<[number | null, number | null]>([null, null]);
  const pagesRequestedRef = useRef(0);
  const lastRequestedOldestRef = useRef<string | null>(null);
  const latchedDividerRef = useRef<string | null>(null);
  const entryUnreadConsumedRef = useRef(false);
  const scopeKeyRef = useRef(scopeKey);
  const [latchedDividerId, setLatchedDividerId] = useState<string | null>(null);

  const onAnchoredRef = useRef(onAnchored);
  onAnchoredRef.current = onAnchored;
  const onSettledRef = useRef(onSettled);
  onSettledRef.current = onSettled;
  const onSkippedRef = useRef(onSkipped);
  onSkippedRef.current = onSkipped;
  const writeScrollTopRef = useRef(writeScrollTop);
  writeScrollTopRef.current = writeScrollTop;
  const onLoadOlderRef = useRef(onLoadOlder);
  onLoadOlderRef.current = onLoadOlder;

  const cancelSettleRafs = useCallback(() => {
    const [raf1, raf2] = settleRafsRef.current;
    if (raf1 !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf1);
    if (raf2 !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf2);
    settleRafsRef.current = [null, null];
  }, []);

  if (scopeKeyRef.current !== scopeKey) {
    scopeKeyRef.current = scopeKey;
    phaseRef.current = "idle";
    settlingRef.current = false;
    pagesRequestedRef.current = 0;
    lastRequestedOldestRef.current = null;
    latchedDividerRef.current = null;
    entryUnreadConsumedRef.current = false;
  }

  useLayoutEffect(() => {
    setLatchedDividerId(null);
    return () => {
      cancelSettleRafs();
      settlingRef.current = false;
    };
  }, [scopeKey, cancelSettleRafs]);

  const scheduleSettle = useCallback(() => {
    cancelSettleRafs();
    settlingRef.current = true;
    const finish = () => {
      settleRafsRef.current = [null, null];
      settlingRef.current = false;
      onSettledRef.current?.();
    };
    if (typeof requestAnimationFrame === "function") {
      settleRafsRef.current[0] = requestAnimationFrame(() => {
        settleRafsRef.current[0] = null;
        settleRafsRef.current[1] = requestAnimationFrame(finish);
      });
    } else {
      queueMicrotask(finish);
    }
  }, [cancelSettleRafs]);

  const tripUserScroll = useCallback(() => {
    if (phaseRef.current === "idle" || phaseRef.current === "paging") {
      phaseRef.current = "skipped";
      cancelSettleRafs();
      settlingRef.current = false;
      onSkippedRef.current?.("user-scroll");
    }
  }, [cancelSettleRafs]);

  const shouldSuppressInitialRead = useCallback(() => {
    if (settlingRef.current) return true;
    if (phaseRef.current === "anchored" || phaseRef.current === "skipped") return false;
    if (hasExplicitTarget) return false;
    return awaitingUnreadAnchor || typeof firstUnreadMessageId === "string";
  }, [awaitingUnreadAnchor, firstUnreadMessageId, hasExplicitTarget]);

  const recordLiveBookmark = useCallback((firstIncomingMessageId: string) => {
    if (hasExplicitTarget || !firstIncomingMessageId) return;
    if (latchedDividerRef.current !== null) return;
    entryUnreadConsumedRef.current = true;
    latchedDividerRef.current = firstIncomingMessageId;
    setLatchedDividerId(firstIncomingMessageId);
  }, [hasExplicitTarget]);

  const clearBookmark = useCallback(() => {
    entryUnreadConsumedRef.current = true;
    latchedDividerRef.current = null;
    setLatchedDividerId(null);
  }, []);

  // Synchronously expose the divider during the very first render carrying firstUnreadMessageId
  // so useLayoutEffect can measure the divider without a second-pass flash.
  const entryFirstUnreadId =
    latchedDividerId
    ?? (!entryUnreadConsumedRef.current && !hasExplicitTarget && typeof firstUnreadMessageId === "string"
      ? firstUnreadMessageId
      : null);

  useLayoutEffect(() => {
    if (hasExplicitTarget) {
      if (phaseRef.current === "idle" || phaseRef.current === "paging") {
        phaseRef.current = "skipped";
        cancelSettleRafs();
        settlingRef.current = false;
        onSkippedRef.current?.("explicit-target");
      }
      return;
    }

    // Passively latch the entry divider at most once per visit even if user scrolled early during cached paint.
    if (!entryUnreadConsumedRef.current && typeof firstUnreadMessageId === "string" && latchedDividerRef.current === null) {
      entryUnreadConsumedRef.current = true;
      latchedDividerRef.current = firstUnreadMessageId;
      setLatchedDividerId(firstUnreadMessageId);
    }

    // Terminal states are strictly irreversible for the remainder of this visit.
    if (phaseRef.current === "anchored" || phaseRef.current === "skipped") return;

    if (firstUnreadMessageId === null) {
      entryUnreadConsumedRef.current = true;
      phaseRef.current = "skipped";
      cancelSettleRafs();
      settlingRef.current = false;
      onSkippedRef.current?.("no-unread");
      return;
    }

    if (firstUnreadMessageId === undefined) return;
    if (messages.length === 0) return;

    const targetInLoaded = messages.some((m) => m.id === firstUnreadMessageId);
    const el = containerRef.current;

    if (targetInLoaded) {
      if (!el) return;
      const dividerEl = document.getElementById(dividerElementId);
      const targetRowEl = findMessageElement(el, firstUnreadMessageId, elementIdPrefix);
      const dividerRect = dividerEl && el.contains(dividerEl) ? dividerEl.getBoundingClientRect() : null;
      const dividerMeasured = Boolean(
        dividerEl
        && dividerRect
        && (dividerRect.height > 0 || dividerEl.offsetHeight > 0 || dividerEl.offsetTop > 0),
      );
      const anchorEl = (dividerMeasured ? dividerEl : null) ?? targetRowEl ?? dividerEl;
      if (!anchorEl) return;

      const containerRect = el.getBoundingClientRect();
      const anchorRect = anchorEl.getBoundingClientRect();
      const hasRectGeometry =
        containerRect.height > 0
        && (anchorRect.height > 0 || anchorRect.top !== 0 || containerRect.top !== 0);
      const anchorTop = hasRectGeometry
        ? el.scrollTop + (anchorRect.top - containerRect.top)
        : anchorEl.offsetTop;
      const topOverlay = el.parentElement?.querySelector<HTMLElement>(".chat-thread-jump-wrap--above");
      const topOverlayHeight = topOverlay ? Math.max(topOverlay.offsetHeight, topOverlay.getBoundingClientRect().height) : 0;
      const topMargin = topOverlayHeight > 0
        ? Math.max(UNREAD_ANCHOR_TOP_MARGIN_PX, Math.ceil(topOverlayHeight) + 18)
        : UNREAD_ANCHOR_TOP_MARGIN_PX;
      const desiredTop = Math.max(0, anchorTop - topMargin);
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      // Naturally clamp to maxTop so short unread never creates artificial whitespace at the bottom.
      const clampedTop = Math.min(desiredTop, maxTop);

      phaseRef.current = "anchored";
      settlingRef.current = true;
      writeScrollTopRef.current(el, clampedTop);
      const atBottom = isScrollerAtTrueBottom(el, messages, elementIdPrefix);
      onAnchoredRef.current({ atBottom, targetId: firstUnreadMessageId });
      scheduleSettle();
      return;
    }

    // Target is older than the currently loaded window: auto-page up to bounded cap.
    if (hasMoreOlder === true && pagesRequestedRef.current < maxAutoPages && onLoadOlderRef.current) {
      phaseRef.current = "paging";
      const oldestId = messages[0]?.id ?? "__empty__";
      if (!isLoadingOlder && lastRequestedOldestRef.current !== oldestId) {
        pagesRequestedRef.current += 1;
        lastRequestedOldestRef.current = oldestId;
        onLoadOlderRef.current();
      }
      return;
    }

    // Bounded paging exhausted or no older pages exist: anchor honestly to earliest loaded message.
    if (!isLoadingOlder && el) {
      const fallbackId = messages[0]!.id;
      entryUnreadConsumedRef.current = true;
      latchedDividerRef.current = fallbackId;
      setLatchedDividerId(fallbackId);
      phaseRef.current = "anchored";
      settlingRef.current = true;
      writeScrollTopRef.current(el, 0);
      const atBottom = isScrollerAtTrueBottom(el, messages, elementIdPrefix);
      onAnchoredRef.current({ atBottom, targetId: fallbackId });
      scheduleSettle();
    }
  }, [
    scopeKey,
    firstUnreadMessageId,
    hasExplicitTarget,
    messages,
    hasMoreOlder,
    isLoadingOlder,
    maxAutoPages,
    containerRef,
    elementIdPrefix,
    dividerElementId,
    cancelSettleRafs,
    scheduleSettle,
  ]);

  const hasPendingAnchor =
    !hasExplicitTarget
    && (phaseRef.current === "idle" || phaseRef.current === "paging")
    && (awaitingUnreadAnchor || typeof firstUnreadMessageId === "string");

  return {
    phaseRef,
    entryFirstUnreadId,
    hasPendingAnchor,
    shouldSuppressInitialRead,
    tripUserScroll,
    recordLiveBookmark,
    clearBookmark,
  };
}

/** Count newly appended peer messages beyond the previously observed timeline tail.
 *
 * Prepending older history pages never increments the unseen counter; only strictly
 * newer non-system messages authored by peers count while browsing or jumping.
 *
 * Args:
 *   scopeKey: Timeline scope key (resets tracking when switching conversation or thread).
 *   messages: Chronological messages currently loaded in the timeline.
 *   selfUserId: Current user id used to ignore self-authored messages.
 *   disabled: When true (e.g. historical context window), tracks known ids without counting.
 *   onIncoming: Callback invoked with the positive count and first newly appended peer message id.
 *   onUpdated: Optional callback invoked after processing each message list update.
 */
export function useIncomingUnseenTracker(
  scopeKey: string,
  messages: readonly AnchorableMessage[],
  selfUserId: string | null | undefined,
  disabled: boolean,
  onIncoming: (count: number, firstIncomingId: string | null) => void,
  onUpdated?: () => void,
) {
  const seenRef = useRef<{ scope: string; hydrated: boolean; tailId: string | null; knownIds: Set<string> }>({
    scope: scopeKey,
    hydrated: false,
    tailId: null,
    knownIds: new Set(),
  });
  const onIncomingRef = useRef(onIncoming);
  onIncomingRef.current = onIncoming;
  const onUpdatedRef = useRef(onUpdated);
  onUpdatedRef.current = onUpdated;

  useEffect(() => {
    const tracker = seenRef.current;
    if (tracker.scope !== scopeKey) {
      seenRef.current = {
        scope: scopeKey,
        hydrated: messages.length > 0,
        tailId: messages.at(-1)?.id ?? null,
        knownIds: new Set(messages.map((m) => m.id)),
      };
      onUpdatedRef.current?.();
      return;
    }
    if (disabled) {
      for (const m of messages) tracker.knownIds.add(m.id);
      tracker.tailId = messages.at(-1)?.id ?? tracker.tailId;
      tracker.hydrated = messages.length > 0;
      onUpdatedRef.current?.();
      return;
    }
    if (!tracker.hydrated) {
      if (messages.length > 0) {
        for (const m of messages) tracker.knownIds.add(m.id);
        tracker.tailId = messages.at(-1)?.id ?? null;
        tracker.hydrated = true;
      }
      onUpdatedRef.current?.();
      return;
    }
    let anchorIdx = tracker.tailId ? messages.findIndex((m) => m.id === tracker.tailId) : -1;
    if (anchorIdx < 0) {
      for (let i = messages.length - 1; i >= 0; i -= 1) {
        if (tracker.knownIds.has(messages[i]!.id)) {
          anchorIdx = i;
          break;
        }
      }
    }
    const appendedSlice = anchorIdx >= 0 ? messages.slice(anchorIdx + 1) : [];
    let incomingCount = 0;
    let firstIncomingId: string | null = null;
    for (const m of appendedSlice) {
      if (tracker.knownIds.has(m.id) || isSystemMessage(m as Message)) continue;
      const isSelf = Boolean(selfUserId)
        && (m.sender_user_id === selfUserId || (m.sender.type === "user" && m.sender.id === selfUserId));
      if (!isSelf) {
        incomingCount += 1;
        if (firstIncomingId === null) firstIncomingId = m.id;
      }
    }
    for (const m of messages) tracker.knownIds.add(m.id);
    if (messages.length > 0) {
      tracker.tailId = messages.at(-1)?.id ?? tracker.tailId;
    }
    if (incomingCount > 0) onIncomingRef.current(incomingCount, firstIncomingId);
    onUpdatedRef.current?.();
  }, [scopeKey, messages, selfUserId, disabled]);
}

