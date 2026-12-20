import { Copy, Quote } from "lucide-react";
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
  message: Message;
  rawText: string;
  quoteText: string;
  signature: string;
  position: SelectionPillPosition;
}

const ESTIMATED_PILL_WIDTH = 148;
const ESTIMATED_PILL_HEIGHT = 34;

/**
 * Desktop (`>= 768px` & fine pointer) non-modal floating `Copy | Quote` pill anchored above/below
 * single-message text selections while preserving native `Cmd/Ctrl+C` and right-click context menu.
 *
 * Intentionally inactive on mobile web / coarse touch pointers (`< 768px`) to avoid competing with
 * OS native text selection; mobile partial-quote is provided natively on iOS via `UIEditMenuInteraction`.
 * Strictly routes Quote into the current pane's composer (Plan A).
 */
export function MessageSelectionShortcut({
  surface,
  containerRef,
  messagesById,
  canQuote,
  onQuote,
  onCopy,
}: {
  surface: "chat" | "thread";
  containerRef: RefObject<HTMLElement | null>;
  messagesById: ReadonlyMap<string, Message>;
  canQuote: boolean;
  onQuote(message: Message, quotedText: string): void;
  onCopy(text: string): void;
}) {
  const { t } = useTranslation();
  const [active, setActive] = useState<ActiveSelectionState | null>(null);
  const pillRef = useRef<HTMLDivElement | null>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissedSignatureRef = useRef<string | null>(null);
  const messagesRef = useRef(messagesById);
  messagesRef.current = messagesById;

  const clearTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const evaluateSelection = useCallback(() => {
    if (!isDesktopSelectionPillEligible()) {
      setActive(null);
      return;
    }
    const selection = window.getSelection();
    const resolved = resolveSingleMessageSelection(selection, containerRef.current);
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
    const signature = `${resolved.messageId}::${resolved.rawText}`;
    if (dismissedSignatureRef.current === signature) {
      return;
    }
    const pillWidth = pillRef.current?.offsetWidth || ESTIMATED_PILL_WIDTH;
    const pillHeight = pillRef.current?.offsetHeight || ESTIMATED_PILL_HEIGHT;
    const position = computeSelectionPillPosition(resolved.rect, pillWidth, pillHeight, {
      width: window.innerWidth,
      height: window.innerHeight,
    });
    setActive({
      message,
      rawText: resolved.rawText,
      quoteText: resolved.quoteText,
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
    const isInsidePill = (target: EventTarget | null) =>
      Boolean(pillRef.current && target instanceof Node && pillRef.current.contains(target));

    const onSelectionChange = () => scheduleEvaluation(false);
    const onMouseUp = (event: MouseEvent) => {
      if (isInsidePill(event.target)) return;
      scheduleEvaluation(true);
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Escape") return;
      scheduleEvaluation(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismissCurrent(true);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (isInsidePill(event.target)) return;
      setActive(null);
    };
    const onScrollOrResize = () => dismissCurrent(false);

    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("mouseup", onMouseUp);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("scroll", onScrollOrResize, true);
    window.addEventListener("resize", onScrollOrResize);
    return () => {
      clearTimer();
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("mouseup", onMouseUp);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("scroll", onScrollOrResize, true);
      window.removeEventListener("resize", onScrollOrResize);
    };
  }, [clearTimer, dismissCurrent, scheduleEvaluation]);

  // Suppress overlapping desktop hover toolbars while the desktop floating pill is visible.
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
    const selectedText = active.rawText;
    dismissCurrent(true);
    window.getSelection()?.removeAllRanges();
    onCopy(selectedText);
  }

  function handleQuote() {
    if (!active || !quoteAllowed) return;
    const { message, quoteText } = active;
    dismissCurrent(true);
    window.getSelection()?.removeAllRanges();
    onQuote(message, quoteText);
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
