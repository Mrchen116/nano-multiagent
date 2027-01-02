import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Search, X } from "lucide-react";
import {
  DEFAULT_INLINE_EMOJIS,
  DEFAULT_STICKER_PACK_ID,
  DEFAULT_STICKERS,
  findInlineEmojiById,
  findSticker,
  inlineEmojiInsertToken,
  matchesEmojiQuery,
  type DefaultInlineEmoji,
  type DefaultSticker,
  type MessageSticker,
} from "@nano/product-contracts/default-emojis";
import { useTranslation } from "../../../i18n";
import { bindAnchoredPosition } from "../components/bind-anchored-popover";
import { CrewdenStickerArt, InlineEmojiIcon } from "./emoji-art";
import { isImeComposing } from "../ime-guard";
import { recordRecentEmoji, useRecentEmojis } from "./emoji-recent-store";

export type EmojiPickerTab = "inline" | "sticker";

export interface EmojiPickerProps {
  open: boolean;
  isMobile: boolean;
  userId?: string | null;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onSelectInlineEmoji(emoji: DefaultInlineEmoji, token: string): void;
  onSelectSticker(sticker: MessageSticker): void;
  onClose(): void;
}

export function EmojiPicker({
  open,
  isMobile,
  userId,
  triggerRef,
  onSelectInlineEmoji,
  onSelectSticker,
  onClose,
}: EmojiPickerProps) {
  const { t, i18n } = useTranslation();
  const lang: "zh" | "en" = i18n.language.startsWith("zh") ? "zh" : "en";
  const [activeTab, setActiveTab] = useState<EmojiPickerTab>("inline");
  const [query, setQuery] = useState("");
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const recent = useRecentEmojis(userId);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    if (!isMobile) {
      requestAnimationFrame(() => searchRef.current?.focus());
    }
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onCloseRef.current();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open, isMobile, triggerRef]);

  useLayoutEffect(() => {
    if (!open || isMobile) return;
    const anchor = triggerRef.current;
    if (!anchor) return;
    return bindAnchoredPosition(panelRef, anchor, {
      placement: "above-start",
      gap: 10,
      viewportPadding: 12,
      onAnchorHidden: () => onCloseRef.current(),
    });
  }, [open, isMobile, triggerRef]);

  const trimmedQuery = query.trim();

  const recentInline = useMemo(
    () =>
      recent
        .filter((entry) => entry.kind === "inline")
        .map((entry) => findInlineEmojiById(entry.id))
        .filter((item): item is DefaultInlineEmoji => Boolean(item)),
    [recent],
  );

  const recentStickers = useMemo(
    () =>
      recent
        .filter((entry) => entry.kind === "sticker")
        .map((entry) => findSticker(DEFAULT_STICKER_PACK_ID, entry.id))
        .filter((item): item is DefaultSticker => Boolean(item)),
    [recent],
  );

  const dailyInline = useMemo(
    () => DEFAULT_INLINE_EMOJIS.filter((item) => item.category === "emotion"),
    [],
  );
  const workInline = useMemo(
    () => DEFAULT_INLINE_EMOJIS.filter((item) => item.category === "work"),
    [],
  );

  const filteredInline = useMemo(
    () =>
      trimmedQuery
        ? DEFAULT_INLINE_EMOJIS.filter((item) => matchesEmojiQuery(item, trimmedQuery))
        : DEFAULT_INLINE_EMOJIS,
    [trimmedQuery],
  );

  const filteredStickers = useMemo(
    () =>
      trimmedQuery
        ? DEFAULT_STICKERS.filter((item) => matchesEmojiQuery(item, trimmedQuery))
        : DEFAULT_STICKERS,
    [trimmedQuery],
  );

  if (!open) return null;

  function handlePickInline(emoji: DefaultInlineEmoji) {
    recordRecentEmoji(userId, { kind: "inline", id: emoji.id });
    const token = inlineEmojiInsertToken(emoji, lang);
    onSelectInlineEmoji(emoji, token);
  }

  function handlePickSticker(sticker: DefaultSticker) {
    recordRecentEmoji(userId, { kind: "sticker", id: sticker.id });
    onSelectSticker({ pack_id: sticker.pack_id, sticker_id: sticker.id });
    onClose();
  }

  const renderInlineGrid = (items: readonly DefaultInlineEmoji[], keyPrefix: string) => (
    <div className="chat-emoji-grid">
      {items.map((emoji) => {
        const label = lang === "zh" ? emoji.label_zh : emoji.label_en;
        return (
          <button
            key={`${keyPrefix}-${emoji.id}`}
            type="button"
            className="chat-emoji-cell"
            title={label}
            aria-label={label}
            data-testid={`emoji-inline-${emoji.id}`}
            onClick={() => handlePickInline(emoji)}
          >
            <InlineEmojiIcon emoji={emoji} lang={lang} size="picker" decorative />
          </button>
        );
      })}
    </div>
  );

  const renderStickerGrid = (items: readonly DefaultSticker[], keyPrefix: string) => (
    <div className="chat-sticker-grid">
      {items.map((sticker) => {
        const label = lang === "zh" ? sticker.label_zh : sticker.label_en;
        return (
          <button
            key={`${keyPrefix}-${sticker.id}`}
            type="button"
            className="chat-sticker-cell"
            title={label}
            aria-label={label}
            data-testid={`emoji-sticker-${sticker.id}`}
            onClick={() => handlePickSticker(sticker)}
          >
            <CrewdenStickerArt sticker={sticker} lang={lang} size="picker" decorative />
            <span className="chat-sticker-cell-label">{label}</span>
          </button>
        );
      })}
    </div>
  );

  const noResults = trimmedQuery.length > 0 && filteredInline.length === 0 && filteredStickers.length === 0;
  const tabSmile = findInlineEmojiById("smile") ?? DEFAULT_INLINE_EMOJIS[0]!;
  const tabBuddy = findSticker(DEFAULT_STICKER_PACK_ID, "got_it") ?? DEFAULT_STICKERS[0]!;

  const panel = (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={t("chat.emoji.pickerTitle")}
      data-testid="emoji-picker"
      className={`chat-emoji-picker${isMobile ? " chat-emoji-picker--mobile" : ""}`}
    >
      <div className="chat-emoji-picker-search">
        <Search size={14} className="chat-emoji-picker-search-icon" aria-hidden="true" />
        <input
          ref={searchRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("chat.emoji.searchPlaceholder")}
          aria-label={t("chat.emoji.searchPlaceholder")}
          data-testid="emoji-picker-search"
        />
        {query && (
          <button
            type="button"
            className="chat-emoji-picker-search-clear"
            aria-label={t("chat.emoji.clearSearch")}
            onClick={() => {
              setQuery("");
              searchRef.current?.focus();
            }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        )}
      </div>

      <div className="chat-emoji-picker-body">
        {trimmedQuery ? (
          noResults ? (
            <div className="chat-emoji-picker-empty" role="status">
              {t("chat.emoji.emptySearch")}
            </div>
          ) : (
            <>
              {filteredInline.length > 0 && (
                <section className="chat-emoji-section">
                  <h3 className="chat-emoji-section-title">{t("chat.emoji.tabInline")}</h3>
                  {renderInlineGrid(filteredInline, "search-inline")}
                </section>
              )}
              {filteredStickers.length > 0 && (
                <section className="chat-emoji-section">
                  <h3 className="chat-emoji-section-title">{t("chat.emoji.tabStickers")}</h3>
                  {renderStickerGrid(filteredStickers, "search-sticker")}
                </section>
              )}
            </>
          )
        ) : activeTab === "inline" ? (
          <>
            {recentInline.length > 0 && (
              <section className="chat-emoji-section" data-testid="emoji-recent-section">
                <h3 className="chat-emoji-section-title">{t("chat.emoji.recent")}</h3>
                {renderInlineGrid(recentInline, "recent-inline")}
              </section>
            )}
            <section className="chat-emoji-section">
              <h3 className="chat-emoji-section-title">{t("chat.emoji.categoryDaily")}</h3>
              {renderInlineGrid(dailyInline, "daily")}
            </section>
            <section className="chat-emoji-section">
              <h3 className="chat-emoji-section-title">{t("chat.emoji.categoryWork")}</h3>
              {renderInlineGrid(workInline, "work")}
            </section>
          </>
        ) : (
          <>
            {recentStickers.length > 0 && (
              <section className="chat-emoji-section" data-testid="emoji-recent-stickers">
                <h3 className="chat-emoji-section-title">{t("chat.emoji.recent")}</h3>
                {renderStickerGrid(recentStickers, "recent-sticker")}
              </section>
            )}
            <section className="chat-emoji-section">
              <h3 className="chat-emoji-section-title">{t("chat.emoji.tabStickers")}</h3>
              {renderStickerGrid(DEFAULT_STICKERS, "pack")}
            </section>
          </>
        )}
      </div>

      <div className="chat-emoji-picker-tabs" role="tablist" aria-label={t("chat.emoji.pickerTitle")}>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "inline"}
          className={`chat-emoji-tab${activeTab === "inline" ? " chat-emoji-tab--active" : ""}`}
          data-testid="emoji-tab-inline"
          onClick={() => setActiveTab("inline")}
        >
          <InlineEmojiIcon emoji={tabSmile} lang={lang} size="mini" decorative />
          <span>{t("chat.emoji.tabInline")}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === "sticker"}
          className={`chat-emoji-tab${activeTab === "sticker" ? " chat-emoji-tab--active" : ""}`}
          data-testid="emoji-tab-sticker"
          onClick={() => setActiveTab("sticker")}
        >
          <CrewdenStickerArt sticker={tabBuddy} lang={lang} size="mini" decorative />
          <span>{t("chat.emoji.tabStickers")}</span>
        </button>
      </div>
    </div>
  );

  if (!isMobile && typeof document !== "undefined") {
    return createPortal(panel, document.body);
  }
  return panel;
}
