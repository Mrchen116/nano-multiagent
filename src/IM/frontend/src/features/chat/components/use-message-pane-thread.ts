import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { UnreadThreadSummary } from "../chat-types";
import { hasBlockingOverlayOpen } from "../use-workspace-layout";
import { isImeComposing } from "../ime-guard";
import { notifyMessageScrollerNavigation } from "./message-navigation";
import type { ChatComposerHandle } from "./composer-focus-registry";

interface UseMessagePaneThreadOptions {
  initialThreadId?: string | null;
  isMobile: boolean;
  getMessagesContainer: () => HTMLDivElement | null;
  unreadThreads?: readonly UnreadThreadSummary[];
  pendingReadThreadIds?: ReadonlySet<string>;
  onOpenThread?: (rootId: string) => void;
  onCloseLocatedThread?: () => void;
  onThreadOpenChange?: (open: boolean) => void;
  onOpenThreadIdChange?: (rootId: string | null) => void;
  registerFlushThreadReadOnClose?: (fn: (() => void) | null) => void;
  onReadThreadMessage?: (rootId: string, messageId: string) => void | Promise<boolean | void>;
  onReadMessage?: (messageId: string) => void | Promise<boolean | void>;
}

/** Manage the active side thread open/close lifecycle, close read flush, Escape handling, and unread filtering. */
export function useMessagePaneThread({
  initialThreadId,
  isMobile,
  getMessagesContainer,
  unreadThreads,
  pendingReadThreadIds,
  onOpenThread,
  onCloseLocatedThread,
  onThreadOpenChange,
  onOpenThreadIdChange,
  registerFlushThreadReadOnClose,
  onReadThreadMessage,
  onReadMessage,
}: UseMessagePaneThreadOptions) {
  const [openThreadId, setOpenThreadId] = useState<string | null>(initialThreadId ?? null);
  const flushThreadReadOnCloseRef = useRef<(() => void) | null>(null);

  const registerThreadFlush = useCallback(
    (fn: (() => void) | null) => {
      flushThreadReadOnCloseRef.current = fn;
      registerFlushThreadReadOnClose?.(fn);
    },
    [registerFlushThreadReadOnClose],
  );

  useEffect(() => {
    setOpenThreadId(initialThreadId ?? null);
  }, [initialThreadId]);

  useEffect(() => {
    onThreadOpenChange?.(Boolean(openThreadId));
    onOpenThreadIdChange?.(openThreadId);
    return () => {
      onThreadOpenChange?.(false);
      onOpenThreadIdChange?.(null);
    };
  }, [openThreadId, onThreadOpenChange, onOpenThreadIdChange]);

  const openThread = useCallback(
    (id: string) => {
      setOpenThreadId(id);
      onOpenThread?.(id);
    },
    [onOpenThread],
  );

  const closeThread = useCallback(() => {
    if (!openThreadId) return;
    flushThreadReadOnCloseRef.current?.();
    const origin = document.getElementById(`chat-message-${openThreadId}`);
    setOpenThreadId(null);
    if (initialThreadId) onCloseLocatedThread?.();
    requestAnimationFrame(() => {
      const target =
        origin?.querySelector<HTMLElement>(".chat-thread-entry")
        ?? origin?.querySelector<HTMLElement>(".chat-bubble-card");
      target?.focus({ preventScroll: true });
      if (isMobile && target) {
        const scroller = getMessagesContainer();
        if (scroller && target.getBoundingClientRect().top < scroller.getBoundingClientRect().top) {
          notifyMessageScrollerNavigation(target);
        }
        target.scrollIntoView?.({ block: "nearest" });
      }
    });
  }, [openThreadId, initialThreadId, onCloseLocatedThread, isMobile, getMessagesContainer]);

  const handlePaneEscape = useCallback(
    (
      event: ReactKeyboardEvent<HTMLElement>,
      context: {
        mainPickerOpen: boolean;
        threadPickerOpen: boolean;
        composerRef: React.RefObject<ChatComposerHandle | null>;
        threadInputRef: React.RefObject<ChatComposerHandle | null>;
        slot3Superseded: boolean;
        externalSource?: string | null;
        exitFocusMode?: () => void;
      },
    ) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeComposing(event)) return;
      if (
        (context.mainPickerOpen && context.composerRef.current?.contains(event.target))
        || (context.threadPickerOpen && context.threadInputRef.current?.contains(event.target))
      ) {
        return;
      }
      if (hasBlockingOverlayOpen()) return;
      if (context.exitFocusMode) {
        event.preventDefault();
        context.exitFocusMode();
        return;
      }
      if (context.slot3Superseded) return;
      if (!openThreadId || context.externalSource) return;
      event.preventDefault();
      closeThread();
    },
    [openThreadId, closeThread],
  );

  const onReadThreadRef = useRef(onReadThreadMessage);
  onReadThreadRef.current = onReadThreadMessage;
  const onReadMainRef = useRef(onReadMessage);
  onReadMainRef.current = onReadMessage;
  const handleThreadRead = useCallback(
    (messageId: string) => {
      if (onReadThreadRef.current && openThreadId) {
        return onReadThreadRef.current(openThreadId, messageId);
      }
      return onReadMainRef.current?.(messageId);
    },
    [openThreadId],
  );

  const visibleUnreadThreads = useMemo(
    () =>
      unreadThreads?.filter(
        (item) => item.root_message_id !== openThreadId && !pendingReadThreadIds?.has(item.root_message_id),
      ),
    [unreadThreads, openThreadId, pendingReadThreadIds],
  );

  return {
    openThreadId,
    setOpenThreadId,
    registerThreadFlush,
    openThread,
    closeThread,
    handlePaneEscape,
    handleThreadRead: onReadThreadMessage || onReadMessage ? handleThreadRead : undefined,
    visibleUnreadThreads,
  };
}
