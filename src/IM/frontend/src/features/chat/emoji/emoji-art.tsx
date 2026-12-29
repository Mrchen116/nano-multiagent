import React from "react";
import {
  DEFAULT_STICKER_PACK_ID,
  findInlineEmojiById,
  findSticker,
  formatStickerPreview,
  inlineEmojiInsertToken,
  type DefaultInlineEmoji,
  type DefaultSticker,
  type MessageSticker,
} from "@nano/product-contracts/default-emojis";
import DEFAULT_EMOJI_SVGS from "../../../../../shared/default-emoji-svgs.json";

const INLINE_SVG_MAP: Readonly<Record<string, string>> = DEFAULT_EMOJI_SVGS.inline;
const STICKER_SVG_MAP: Readonly<Record<string, string>> = DEFAULT_EMOJI_SVGS.stickers;

const dataUriCache = new Map<string, string>();

function toSvgDataUri(cacheKey: string, svg: string | undefined): string | null {
  if (!svg) return null;
  let uri = dataUriCache.get(cacheKey);
  if (!uri) {
    uri = `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
    dataUriCache.set(cacheKey, uri);
  }
  return uri;
}

/** Return the cached SVG data URI for a built-in Crewden inline emoji id. */
export function inlineEmojiDataUri(id: string): string | null {
  return toSvgDataUri(`inline:${id}`, INLINE_SVG_MAP[id]);
}

/** Render one built-in Crewden inline emoji icon with clipboard-preserving token metadata. */
export function InlineEmojiIcon({
  emoji,
  token,
  lang,
  size = "inline",
  decorative = false,
}: {
  emoji: DefaultInlineEmoji;
  token?: string;
  lang: "zh" | "en";
  size?: "inline" | "large" | "picker" | "mini";
  decorative?: boolean;
}) {
  const label = lang === "zh" ? emoji.label_zh : emoji.label_en;
  const resolvedToken = token ?? inlineEmojiInsertToken(emoji, lang);
  const src = toSvgDataUri(`inline:${emoji.id}`, INLINE_SVG_MAP[emoji.id]);
  const cls = `chat-inline-emoji chat-inline-emoji--${size}`;

  if (!src) {
    return (
      <span className={cls} data-emoji-token={resolvedToken} title={label}>
        {resolvedToken}
      </span>
    );
  }

  return (
    <span
      className={cls}
      data-emoji-id={emoji.id}
      data-emoji-token={resolvedToken}
      title={label}
    >
      <img
        src={src}
        alt={decorative ? "" : label}
        aria-hidden={decorative ? "true" : undefined}
        draggable={false}
        decoding="async"
      />
    </span>
  );
}

/** Look up a built-in inline emoji by id and render its picker preview icon. */
export function InlineEmojiById({
  id,
  lang,
  size = "picker",
  decorative = true,
}: {
  id: string;
  lang: "zh" | "en";
  size?: "inline" | "large" | "picker" | "mini";
  decorative?: boolean;
}) {
  const emoji = findInlineEmojiById(id);
  if (!emoji) return null;
  return <InlineEmojiIcon emoji={emoji} lang={lang} size={size} decorative={decorative} />;
}

/** Render one Crewden Buddies sticker illustration (frameless timeline art, picker tile, or mini quote thumb). */
export function CrewdenStickerArt({
  sticker,
  lang,
  size = "message",
  decorative = false,
}: {
  sticker: MessageSticker | DefaultSticker;
  lang: "zh" | "en";
  size?: "message" | "picker" | "mini";
  decorative?: boolean;
}) {
  const stickerId = "sticker_id" in sticker ? sticker.sticker_id : sticker.id;
  const packId = sticker.pack_id || DEFAULT_STICKER_PACK_ID;
  const spec = findSticker(packId, stickerId);
  const label = spec
    ? (lang === "zh" ? spec.label_zh : spec.label_en)
    : stickerId;
  const previewLabel = formatStickerPreview(
    { pack_id: packId, sticker_id: stickerId },
    lang,
  );
  const src = spec ? toSvgDataUri(`sticker:${spec.id}`, STICKER_SVG_MAP[spec.id]) : null;
  const cls = `chat-sticker-art chat-sticker-art--${size}`;

  if (!src) {
    return (
      <span
        className={`${cls} chat-sticker-art--fallback`}
        data-sticker-id={stickerId}
        data-sticker-label={previewLabel}
      >
        {previewLabel}
      </span>
    );
  }

  return (
    <span
      className={cls}
      data-sticker-id={stickerId}
      data-sticker-label={previewLabel}
      title={size === "mini" ? undefined : label}
    >
      <img
        src={src}
        alt={decorative ? "" : previewLabel}
        aria-hidden={decorative ? "true" : undefined}
        draggable={false}
        decoding="async"
      />
    </span>
  );
}
