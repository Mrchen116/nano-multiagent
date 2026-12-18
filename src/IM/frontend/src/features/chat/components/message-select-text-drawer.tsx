import { Copy, Quote, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { useTranslation } from "../../../i18n";
import type { Message } from "../chat-types";
import { normalizeSelectedQuoteText } from "./message-selection-utils";

/**
 * Mobile-friendly bottom sheet for selecting a partial excerpt of a message to Copy or Quote.
 *
 * Uses a read-only `<textarea>` so native iOS/Android selection handles work reliably, and
 * captures `selectionStart..selectionEnd` on pointer-down so tapping footer actions never
 * loses the user's highlighted range.
 */
export function MessageSelectTextDrawer({
  message,
  readableText,
  canQuote,
  onClose,
  onCopy,
  onQuote,
}: {
  message: Message | null;
  readableText: string;
  canQuote: boolean;
  onClose(): void;
  onCopy(text: string): void;
  onQuote(message: Message, quotedText?: string): void;
}) {
  const { t } = useTranslation();
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedRangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const [selectedLength, setSelectedLength] = useState(0);

  useEffect(() => {
    selectedRangeRef.current = { start: 0, end: 0 };
    setSelectedLength(0);
    if (!message) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    const onSelectionChange = () => {
      const el = textareaRef.current;
      if (!el || document.activeElement !== el) return;
      const start = el.selectionStart ?? 0;
      const end = el.selectionEnd ?? 0;
      selectedRangeRef.current = { start, end };
      const snippet = end > start ? normalizeSelectedQuoteText(readableText.slice(start, end)) : "";
      setSelectedLength(snippet.length);
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [message, readableText, onClose]);

  if (!message || typeof document === "undefined") return null;

  function syncSelectionFromTextarea() {
    const el = textareaRef.current;
    if (!el) return;
    const start = el.selectionStart ?? 0;
    const end = el.selectionEnd ?? 0;
    selectedRangeRef.current = { start, end };
    const snippet = end > start ? normalizeSelectedQuoteText(readableText.slice(start, end)) : "";
    setSelectedLength(snippet.length);
  }

  function currentSelectedExcerpt(): string {
    const { start, end } = selectedRangeRef.current;
    if (end <= start) return "";
    return normalizeSelectedQuoteText(readableText.slice(start, end));
  }

  function handleCopy() {
    const excerpt = currentSelectedExcerpt();
    const textToCopy = excerpt || normalizeSelectedQuoteText(readableText);
    if (textToCopy) onCopy(textToCopy);
    onClose();
  }

  function handleQuote() {
    if (!message || !canQuote) return;
    const excerpt = currentSelectedExcerpt();
    onQuote(message, excerpt || undefined);
    onClose();
  }

  const hasPartial = selectedLength > 0;

  return createPortal(
    <div
      className="chat-select-drawer-backdrop"
      data-testid="message-select-text-drawer-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="chat-select-drawer"
        role="dialog"
        aria-modal="true"
        aria-label={t("chat.selectionQuote.drawerTitle", "划词引用")}
        data-testid="message-select-text-drawer"
      >
        <div className="chat-select-drawer-header">
          <span className="chat-select-drawer-title">
            {t("chat.selectionQuote.drawerTitle", "划词引用")}
          </span>
          <button
            type="button"
            className="chat-select-drawer-close"
            aria-label={t("common.close", "关闭")}
            onClick={onClose}
          >
            <X size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
        <p className="chat-select-drawer-hint">
          {hasPartial
            ? t("chat.selectionQuote.selectedHint", {
                count: selectedLength,
                defaultValue: "已选 {{count}} 字",
              })
            : t("chat.selectionQuote.drawerHint", "拖动选中部分文字，或直接引用整条消息")}
        </p>
        <textarea
          ref={textareaRef}
          className="chat-select-drawer-textarea"
          data-testid="message-select-text-textarea"
          readOnly
          value={readableText}
          aria-label={t("chat.selectionQuote.drawerTitle", "划词引用")}
          onSelect={syncSelectionFromTextarea}
          onKeyUp={syncSelectionFromTextarea}
          onMouseUp={syncSelectionFromTextarea}
          onTouchEnd={syncSelectionFromTextarea}
        />
        <div
          className="chat-select-drawer-footer"
          onPointerDownCapture={syncSelectionFromTextarea}
        >
          <button
            type="button"
            className="chat-select-drawer-btn"
            data-testid="select-drawer-copy-btn"
            onClick={handleCopy}
          >
            <Copy size={14} strokeWidth={1.8} aria-hidden="true" />
            <span>{t("chat.selectionQuote.copy", "复制")}</span>
          </button>
          {canQuote && (
            <button
              type="button"
              className="chat-select-drawer-btn chat-select-drawer-btn--primary"
              data-testid="select-drawer-quote-btn"
              onClick={handleQuote}
            >
              <Quote size={14} strokeWidth={1.8} aria-hidden="true" />
              <span>
                {hasPartial
                  ? t("chat.selectionQuote.quoteSelected", "引用选中内容")
                  : t("chat.selectionQuote.quoteFull", "引用整条消息")}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
