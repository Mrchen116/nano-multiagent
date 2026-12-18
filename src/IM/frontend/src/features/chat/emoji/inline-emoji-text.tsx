import React from "react";
import {
  isStandaloneInlineEmojiMessage,
  parseInlineEmojiSegments,
  type MessageSticker,
} from "@nano/product-contracts/default-emojis";
import { CrewdenStickerArt, InlineEmojiIcon } from "./emoji-art";

/**
 * Render a plain human text slice with built-in Crewden inline emoji artwork.
 * Caller is responsible for skipping code blocks, inline code, links, and URLs.
 */
export function renderInlineEmojiTextSlice(
  text: string,
  keyPrefix: string,
  lang: "zh" | "en",
  large = false,
): React.ReactNode {
  if (!text.includes("[") && !text.includes(":")) {
    return text;
  }
  const segments = parseInlineEmojiSegments(text);
  if (segments.length === 1 && segments[0]?.kind === "text") {
    return text;
  }
  return segments.map((seg, idx) => {
    const key = `${keyPrefix}-e-${idx}`;
    if (seg.kind === "text") {
      return <React.Fragment key={key}>{seg.text}</React.Fragment>;
    }
    return (
      <InlineEmojiIcon
        key={key}
        emoji={seg.emoji}
        token={seg.raw}
        lang={lang}
        size={large ? "large" : "inline"}
      />
    );
  });
}

/** Check whether a full human text message should enlarge 1–3 standalone inline emojis. */
export function shouldEnlargeInlineEmojis(text: string): boolean {
  return isStandaloneInlineEmojiMessage(text);
}

/** Frameless sticker message figure rendered in the timeline and thread column. */
export function StickerMessageBody({
  sticker,
  lang,
  bodyRef,
  conversationId,
  historyMessageId,
}: {
  sticker: MessageSticker;
  lang: "zh" | "en";
  bodyRef?: React.Ref<HTMLDivElement>;
  conversationId: string;
  historyMessageId?: string;
}) {
  return (
    <div
      ref={bodyRef}
      data-history-chat={conversationId}
      data-history-message={historyMessageId}
      className="chat-message-body chat-sticker-figure"
    >
      <CrewdenStickerArt sticker={sticker} lang={lang} size="message" />
    </div>
  );
}
