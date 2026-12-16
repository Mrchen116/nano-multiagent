import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ArrowDown, ArrowUp, Loader2, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { selectUnreadThreadJumpTarget } from "@nano/product-contracts/client-parity";
import type { UnreadThreadSummary } from "../chat-types";

export type UnreadThreadJumpOutcome = "located" | "limit_exceeded" | "failed";

interface ThreadUnreadJumpPillProps {
  conversationId: string;
  unreadThreads: readonly UnreadThreadSummary[];
  loadedRootIds: readonly string[];
  scrollContainerRef: RefObject<HTMLDivElement | null>;
  onJumpToRoot(rootId: string): Promise<UnreadThreadJumpOutcome>;
  onOpenThreadFallback(rootId: string): void;
}

/** Floating jump pill guiding users to off-screen unread threads without forcing the drawer open. */
export function ThreadUnreadJumpPill({
  conversationId,
  unreadThreads,
  loadedRootIds,
  scrollContainerRef,
  onJumpToRoot,
  onOpenThreadFallback,
}: ThreadUnreadJumpPillProps) {
  const { t } = useTranslation();
  const [visibleRootIds, setVisibleRootIds] = useState<Set<string>>(() => new Set());
  const [dismissed, setDismissed] = useState<{ conversationId: string; rootIds: Set<string> } | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "failed" | "limit_exceeded">("idle");
  const [activeTargetId, setActiveTargetId] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset jump UI state when switching conversations.
  useEffect(() => {
    setStatus("idle");
    setActiveTargetId(null);
    setVisibleRootIds(new Set());
  }, [conversationId]);

  const unreadIdsKey = useMemo(
    () => unreadThreads.map((item) => item.root_message_id).join(","),
    [unreadThreads]
  );
  const loadedIdsKey = useMemo(() => loadedRootIds.join(","), [loadedRootIds]);

  // Track which loaded messages intersect the scroll container viewport.
  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || unreadThreads.length === 0) {
      setVisibleRootIds(new Set());
      return;
    }

    if (typeof IntersectionObserver !== "function") {
      return;
    }

    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        let changed = false;
        for (const entry of entries) {
          const messageId = (entry.target as HTMLElement).dataset.messageId;
          if (!messageId) continue;
          if (entry.isIntersecting) {
            if (!visible.has(messageId)) {
              visible.add(messageId);
              changed = true;
            }
          } else if (visible.delete(messageId)) {
            changed = true;
          }
        }
        if (changed) {
          setVisibleRootIds(new Set(visible));
        }
      },
      { root: container, threshold: 0.1 }
    );

    const nodes = container.querySelectorAll<HTMLElement>("[data-message-id]");
    nodes.forEach((node) => observer.observe(node));

    return () => {
      observer.disconnect();
    };
  }, [conversationId, unreadIdsKey, loadedIdsKey, scrollContainerRef, unreadThreads.length]);

  const jumpTarget = useMemo(
    () =>
      selectUnreadThreadJumpTarget({
        unreadThreads,
        loadedRootIds,
        visibleRootIds,
      }),
    [unreadThreads, loadedRootIds, visibleRootIds]
  );

  // Clear stale error/fallback states if the target thread is read or disappears.
  useEffect(() => {
    if (!activeTargetId) return;
    if (!unreadThreads.some((item) => item.root_message_id === activeTargetId)) {
      setStatus("idle");
      setActiveTargetId(null);
    }
  }, [activeTargetId, unreadThreads]);

  // Clear dismissed memory once all unread threads are read so future unread threads always surface.
  useEffect(() => {
    if (unreadThreads.length === 0) {
      setDismissed(null);
    }
  }, [unreadThreads.length]);

  const isDismissed =
    dismissed !== null &&
    dismissed.conversationId === conversationId &&
    unreadThreads.length > 0 &&
    unreadThreads.every((item) => dismissed.rootIds.has(item.root_message_id));

  if (!jumpTarget || isDismissed) return null;

  const targetRootId = activeTargetId ?? jumpTarget.targetRootId;
  const directionClass =
    jumpTarget.direction === "below"
      ? "chat-thread-jump-wrap chat-thread-jump-wrap--below"
      : "chat-thread-jump-wrap chat-thread-jump-wrap--above";

  async function triggerJump(rootId: string) {
    if (status === "loading") return;
    setStatus("loading");
    setActiveTargetId(rootId);
    try {
      const outcome = await onJumpToRoot(rootId);
      if (!mountedRef.current) return;
      if (outcome === "located") {
        setStatus("idle");
        setActiveTargetId(null);
      } else {
        setStatus(outcome);
      }
    } catch {
      if (!mountedRef.current) return;
      setStatus("failed");
    }
  }

  function dismiss() {
    setStatus("idle");
    setActiveTargetId(null);
    setDismissed({
      conversationId,
      rootIds: new Set(unreadThreads.map((item) => item.root_message_id)),
    });
  }

  const label = t("chat.messagePane.threadJumpLabel", {
    count: jumpTarget.totalUnreadThreads,
    defaultValue:
      jumpTarget.totalUnreadThreads === 1
        ? "1 unread thread"
        : `${jumpTarget.totalUnreadThreads} unread threads`,
  });

  return (
    <div className={directionClass} data-testid="thread-unread-jump-wrap">
      <div className="chat-thread-jump-group" role="region" aria-label={label}>
        {status === "failed" ? (
          <>
            <span className="chat-thread-jump-status" role="alert">
              {t("chat.messagePane.threadJumpFailed")}
            </span>
            <button
              type="button"
              className="chat-thread-jump-action"
              onClick={() => void triggerJump(targetRootId)}
            >
              {t("chat.messagePane.threadJumpRetry")}
            </button>
          </>
        ) : status === "limit_exceeded" ? (
          <>
            <span className="chat-thread-jump-status">
              {t("chat.messagePane.threadJumpTooOld")}
            </span>
            <button
              type="button"
              className="chat-thread-jump-action"
              onClick={() => {
                setStatus("idle");
                setActiveTargetId(null);
                onOpenThreadFallback(targetRootId);
              }}
            >
              {t("chat.messagePane.threadJumpOpen")}
            </button>
          </>
        ) : (
          <button
            type="button"
            className="chat-thread-jump-pill"
            data-testid="thread-unread-jump-pill"
            disabled={status === "loading"}
            onClick={() => void triggerJump(jumpTarget.targetRootId)}
          >
            {status === "loading" ? (
              <>
                <Loader2 size={14} className="chat-thread-jump-spinner" aria-hidden="true" />
                <span>{t("chat.messagePane.threadJumpLoading")}</span>
              </>
            ) : (
              <>
                {jumpTarget.direction === "below" ? (
                  <ArrowDown size={14} aria-hidden="true" />
                ) : (
                  <ArrowUp size={14} aria-hidden="true" />
                )}
                <span>{label}</span>
              </>
            )}
          </button>
        )}
        <button
          type="button"
          className="chat-thread-jump-dismiss"
          data-testid="thread-unread-jump-dismiss"
          aria-label={t("chat.messagePane.threadJumpDismiss")}
          onClick={dismiss}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
