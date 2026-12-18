import { Copy, MessagesSquare, Quote, Reply, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

import { useTranslation } from "../../../i18n";
import type { Message } from "../chat-types";
import { canReplyMessage } from "./message-actions";
import {
  computeSelectionPillPosition,
  isDesktopSelectionPillEligible,
  resolveSingleMessageSelection,
  type SelectionPillPosition,
} from "./message-selection-utils";

interface ActiveSelectionState {
  mode: "desktop-pill" | "mobile-bar";
  message: Message;
  text: string;
  signature: string;
  position: SelectionPillPosition;
}

const ESTIMATED_PILL_WIDTH = 148;
const ESTIMATED_PILL_HEIGHT = 34;

/**
 * Unified single-message text-selection quote shortcut:
 * - Desktop (`>= 768px` & fine pointer): non-modal floating `Copy | Quote` pill anchored above/below
 *   the selection while preserving native `Cmd/Ctrl+C` and right-click context menu.
 * - Mobile / coarse pointer (`< 768px` or touch): lets users select text directly in-place on the
 *   original message bubble using native OS handles, and docks a clean bottom action bar right above
 *   the active composer (completely avoiding the OS Copy/Look Up callout above the selection).
 *
 * Strictly routes Quote into the current pane's composer (Plan A).
 */
export function MessageSelectionShortcut({
  surface,
  containerRef,
  messagesById,
  canQuote,
  onQuote,
  onReplyFull,
  onOpenThread,
  onCopy,
}: {
  surface: "chat" | "thread";
  containerRef: RefObject<HTMLElement | null>;
  messagesById: ReadonlyMap<string, Message>;
  canQuote: boolean;
  onQuote(message: Message, quotedText: string): void;
  onReplyFull?(message: Message): void;
  onOpenThread?(message: Message): void;
  onCopy(text: string): void;
}) {
  const { t } = useTranslation();
  const [active, setActive] = useState<ActiveSelectionState | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const mobileBarRef = useRef<HTMLDivElement | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pointerGraceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissedSignatureRef = useRef<string | null>(null);
  const pointerInsideBarRef = useRef(false);
  const messagesRef = useRef(messagesById);
  messagesRef.current = messagesById;

  const clearTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const clearPointerGrace = useCallback(() => {
    if (pointerGraceTimerRef.current !== null) {
      clearTimeout(pointerGraceTimerRef.current);
      pointerGraceTimerRef.current = null;
    }
    pointerInsideBarRef.current = false;
  }, []);

  const evaluateSelection = useCallback(() => {
    if (pointerInsideBarRef.current) return;
    const isDesktop = isDesktopSelectionPillEligible();
    const selection = window.getSelection();
    const resolved = resolveSingleMessageSelection(selection, containerRef.current, {
      requireRect: isDesktop,
    });
    if (!resolved) {
      dismissedSignatureRef.current = null;
      setActive(null);
      return;
    }
    const message = messagesRef.current.get(resolved.messageId);
    if (!message) {
      setActive(null);
      return;
    }
    const signature = `${resolved.messageId}::${resolved.text}`;
    if (dismissedSignatureRef.current === signature) {
      return;
    }
    const pillWidth = pillRef.current?.offsetWidth || ESTIMATED_PILL_WIDTH;
    const pillHeight = pillRef.current?.offsetHeight || ESTIMATED_PILL_HEIGHT;
    const position = isDesktop
      ? computeSelectionPillPosition(resolved.rect, pillWidth, pillHeight, {
          width: window.innerWidth,
          height: window.innerHeight,
        })
      : { left: 0, top: 0, placement: "below" as const };
    setActive({
      mode: isDesktop ? "desktop-pill" : "mobile-bar",
      message,
      text: resolved.text,
      signature,
      position,
    });
  }, [containerRef]);

  const scheduleEvaluation = useCallback(
    (immediate = false) => {
      clearTimer();
      if (immediate) {
        evaluateSelection();
        return;
      }
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        evaluateSelection();
      }, 80);
    },
    [clearTimer, evaluateSelection],
  );

  const dismissCurrent = useCallback(
    (rememberSignature = true) => {
      clearTimer();
      setActive((current) => {
        if (rememberSignature && current) {
          dismissedSignatureRef.current = current.signature;
        }
        return null;
      });
    },
    [clearTimer],
  );

  useEffect(() => {
    const isInsideUi = (target: EventTarget | null) =>
      Boolean(
        (pillRef.current && target instanceof Node && pillRef.current.contains(target))
        || (mobileBarRef.current && target instanceof Node && mobileBarRef.current.contains(target)),
      );

    const onSelectionChange = () => scheduleEvaluation(false);
    const onMouseUp = (event: MouseEvent) => {
      if (isInsideUi(event.target)) return;
      scheduleEvaluation(true);
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (isInsideUi(event.target)) return;
      scheduleEvaluation(false);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      scheduleEvaluation(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissCurrent(true);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (isInsideUi(event.target)) {
        if (pointerGraceTimerRef.current !== null) {
          clearTimeout(pointerGraceTimerRef.current);
          pointerGraceTimerRef.current = null;
        }
        pointerInsideBarRef.current = true;
        return;
      }
      clearPointerGrace();
      // On desktop, clear floating pill immediately when starting a new click/drag outside.
      // On mobile, let native handle dragging keep the docked bar responsive via selectionchange.
      if (isDesktopSelectionPillEligible()) {
        setActive(null);
      }
    };
    const onPointerUpGlobal = () => {
      if (!pointerInsideBarRef.current) return;
      // Hold guard briefly across pointerup -> selectionchange -> click on mobile touch browsers.
      if (pointerGraceTimerRef.current !== null) {
        clearTimeout(pointerGraceTimerRef.current);
      }
      pointerGraceTimerRef.current = setTimeout(() => {
        pointerGraceTimerRef.current = null;
        pointerInsideBarRef.current = false;
      }, 180);
    };
    const onScrollOrResize = () => {
      // Only dismiss the coordinate-anchored desktop floating pill on scroll/resize;
      // the mobile bottom bar is docked in-flow above the composer and stays stable.
      if (isDesktopSelectionPillEligible()) {
        dismissCurrent(false);
      }
    };

    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("touchend", onTouchEnd);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUpGlobal, true);
    window.addEventListener("pointercancel", onPointerUpGlobal, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      clearTimer();
      clearPointerGrace();
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("touchend", onTouchEnd);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUpGlobal, true);
      window.removeEventListener("pointercancel", onPointerUpGlobal, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [clearPointerGrace, clearTimer, dismissCurrent, scheduleEvaluation]);

  // Suppress overlapping hover toolbars whenever a selection shortcut (desktop pill or mobile bar) is active.
  useEffect(() => {
    if (typeof document === "undefined") return;
    if (active) {
      document.documentElement.dataset.imSelectionPillOpen = "true";
      return () => {
        delete document.documentElement.dataset.imSelectionPillOpen;
      };
    }
    delete document.documentElement.dataset.imSelectionPillOpen;
  }, [active]);

  if (!active || typeof document === "undefined") return null;

  const quoteAllowed = canQuote && canReplyMessage(active.message);

  function handleCopy() {
    if (!active) return;
    const selectedText = active.text;
    clearPointerGrace();
    dismissCurrent(true);
    window.getSelection()?.removeAllRanges();
    onCopy(selectedText);
  }

  function handleQuote() {
    if (!active || !quoteAllowed) return;
    const { message, text } = active;
    clearPointerGrace();
    dismissCurrent(true);
    window.getSelection()?.removeAllRanges();
    onQuote(message, text);
  }

  function handleReplyFull() {
    if (!active || !quoteAllowed || !onReplyFull) return;
    const { message } = active;
    clearPointerGrace();
    dismissCurrent(true);
    window.getSelection()?.removeAllRanges();
    onReplyFull(message);
  }

  function handleOpenThread() {
    if (!active || !onOpenThread) return;
    const { message } = active;
    clearPointerGrace();
    dismissCurrent(true);
    window.getSelection()?.removeAllRanges();
    onOpenThread(message);
  }

  function handleCloseBar() {
    clearPointerGrace();
    dismissCurrent(true);
    window.getSelection()?.removeAllRanges();
  }

  if (active.mode === "mobile-bar") {
    const preview = active.text.replace(/\s+/g, " ");
    return (
      <div
        ref={mobileBarRef}
        className="chat-mobile-selection-bar"
        role="toolbar"
        aria-label={t("chat.selectionQuote.toolbarLabel", "选中文字操作")}
        data-testid={`mobile-selection-quote-bar-${surface}`}
        data-selection-ignore="true"
        onMouseDown={(e) => e.preventDefault()}
        onTouchStart={() => {
          pointerInsideBarRef.current = true;
        }}
      >
        <div className="chat-mobile-selection-preview-row">
          <Quote size={13} strokeWidth={2} className="chat-mobile-selection-icon" aria-hidden="true" />
          <span className="chat-mobile-selection-preview" title={preview}>
            {preview}
          </span>
          <button
            type="button"
            className="chat-mobile-selection-close"
            aria-label={t("common.close", "关闭")}
            onClick={handleCloseBar}
          >
            <X size={15} strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
        <div className="chat-mobile-selection-actions">
          {quoteAllowed && (
            <button
              type="button"
              className="chat-mobile-selection-btn chat-mobile-selection-btn--primary"
              data-testid={`mobile-selection-quote-btn-${surface}`}
              onClick={handleQuote}
            >
              <Quote size={13} strokeWidth={2} aria-hidden="true" />
              <span>{t("chat.selectionQuote.quoteSelected", "引用选中")}</span>
            </button>
          )}
          <button
            type="button"
            className="chat-mobile-selection-btn"
            data-testid={`mobile-selection-copy-btn-${surface}`}
            onClick={handleCopy}
          >
            <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>{t("chat.selectionQuote.copy", "复制")}</span>
          </button>
          {quoteAllowed && onReplyFull && (
            <button
              type="button"
              className="chat-mobile-selection-btn"
              data-testid={`mobile-selection-reply-full-btn-${surface}`}
              onClick={handleReplyFull}
            >
              <Reply size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{t("chat.selectionQuote.replyFull", "回复整条")}</span>
            </button>
          )}
          {onOpenThread && !active.message.thread_root_message_id && (
            <button
              type="button"
              className="chat-mobile-selection-btn"
              data-testid={`mobile-selection-thread-btn-${surface}`}
              onClick={handleOpenThread}
            >
              <MessagesSquare size={13} strokeWidth={1.9} aria-hidden="true" />
              <span>{t("chat.selectionQuote.thread", "话题")}</span>
            </button>
          )}
        </div>
      </div>
    );
  }

  return createPortal(
    <div
      ref={pillRef}
      className={`chat-selection-pill chat-selection-pill--${active.position.placement}`}
      style={{ left: `${active.position.left}px`, top: `${active.position.top}px` }}
      role="toolbar"
      aria-label={t("chat.selectionQuote.toolbarLabel", "选中文字操作")}
      data-testid={`selection-quote-pill-${surface}`}
      data-selection-ignore="true"
      onMouseDown={(event) => {
        // Prevent collapsing the user's text selection before click fires.
        event.preventDefault();
      }}
    >
      <button
        type="button"
        className="chat-selection-pill-btn"
        data-testid={`selection-pill-copy-${surface}`}
        onClick={handleCopy}
      >
        <Copy size={13} strokeWidth={1.9} aria-hidden="true" />
        <span>{t("chat.selectionQuote.copy", "复制")}</span>
      </button>
      {quoteAllowed && (
        <>
          <span className="chat-selection-pill-sep" aria-hidden="true" />
          <button
            type="button"
            className="chat-selection-pill-btn chat-selection-pill-btn--primary"
            data-testid={`selection-pill-quote-${surface}`}
            onClick={handleQuote}
          >
            <Quote size={13} strokeWidth={1.9} aria-hidden="true" />
            <span>{t("chat.selectionQuote.quote", "引用")}</span>
          </button>
        </>
      )}
    </div>,
    document.body,
  );
}
