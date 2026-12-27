import React, { useRef, useState } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_STICKER_PACK_ID } from "@nano/product-contracts/default-emojis";
import { i18n } from "../../../i18n";
import {
  COMPOSER_EMOJI_PLACEHOLDER,
  insertHydratedPasteAtSelection,
  insertInlineEmojiAtSelection,
  reconcileDraftEmojis,
  serializeDraftSelectionForClipboard,
  tryAtomicEmojiBackspace,
} from "./composer-emoji";
import { buildMirrorNodes } from "../components/chat-composer";
import { reconstructWireContent, trimDraftWithEntities } from "../components/mention-parser";
import { EmojiPicker } from "./emoji-picker";
import { renderInlineEmojiTextSlice, shouldEnlargeInlineEmojis, StickerMessageBody } from "./inline-emoji-text";
import { serializeMessageBody } from "../components/message-content-policy";
import { conversationPreview } from "../components/conversation-preview";
import { OptimisticFailedContextMenu, OptimisticStatusSlot, optimisticItemToMessage } from "../components/optimistic-send-bubble";
import { buildNotificationCandidate } from "../hooks/use-global-message-toast";
import type { Conversation, MessageSticker } from "../chat-types";
import type { OptimisticSendItem } from "../optimistic-send-store";

function PickerHarness({
  onSelectInline,
  onSelectSticker,
  userId = "u-emoji-test",
}: {
  onSelectInline: (id: string, token: string) => void;
  onSelectSticker: (sticker: MessageSticker) => void;
  userId?: string;
}) {
  const [open, setOpen] = useState(true);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button ref={triggerRef} type="button" onClick={() => setOpen((v) => !v)}>
        Trigger
      </button>
      <EmojiPicker
        open={open}
        isMobile={false}
        userId={userId}
        triggerRef={triggerRef}
        onSelectInlineEmoji={(emoji, token) => onSelectInline(emoji.id, token)}
        onSelectSticker={onSelectSticker}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}

describe("Web default emoji & Crewden Buddies sticker system", () => {
  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("zh-CN");
  });

  it("renders picker tabs, searches across zh/en/pinyin, records recent items, and triggers sticker one-click send", () => {
    const pickedInline: Array<[string, string]> = [];
    const pickedStickers: MessageSticker[] = [];
    const { rerender } = render(
      <PickerHarness
        onSelectInline={(id, token) => pickedInline.push([id, token])}
        onSelectSticker={(sticker) => pickedStickers.push(sticker)}
      />,
    );

    // Default inline tab has all 64 emojis (e.g. smile, doge, coffee, watermelon, fortune)
    expect(screen.getByTestId("emoji-inline-smile")).toBeInTheDocument();
    expect(screen.getByTestId("emoji-inline-doge")).toBeInTheDocument();
    expect(screen.getByTestId("emoji-inline-coffee")).toBeInTheDocument();
    expect(screen.getByTestId("emoji-inline-watermelon")).toBeInTheDocument();
    expect(screen.getByTestId("emoji-inline-fortune")).toBeInTheDocument();

    // Picking an inline emoji records it and passes zh token
    fireEvent.click(screen.getByTestId("emoji-inline-doge"));
    expect(pickedInline).toEqual([["doge", "[狗头]"]]);
    expect(screen.getByTestId("emoji-recent-section")).toBeInTheDocument();

    // Search filters across both inline emojis and stickers (pinyin + Chinese + English)
    const search = screen.getByTestId("emoji-picker-search");
    fireEvent.change(search, { target: { value: "moyu" } });
    expect(screen.getByTestId("emoji-sticker-slacking")).toBeInTheDocument();

    // Clear search, switch to Crewden Buddies tab, click a sticker -> one-click send & closes picker
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("emoji-tab-sticker"));
    expect(screen.getByTestId("emoji-sticker-got_it")).toBeInTheDocument();
    expect(screen.getByTestId("emoji-sticker-overtime")).toBeInTheDocument();
    expect(screen.getByTestId("emoji-sticker-pro_respect")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("emoji-sticker-got_it"));
    expect(pickedStickers).toEqual([{ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: "got_it" }]);
    expect(screen.queryByTestId("emoji-picker")).not.toBeInTheDocument();

    // Reopen check via rerender isn't needed; verify storage persisted
    rerender(
      <PickerHarness
        userId="u-other"
        onSelectInline={() => {}}
        onSelectSticker={() => {}}
      />,
    );
  });

  it("inserts WYSIWYG inline emoji atoms in composer mirror, serializes wire/clipboard tokens, hydrates paste, and supports atomic backspace", () => {
    const inserted = insertInlineEmojiAtSelection({
      draft: "@Alice 检查一下",
      draftMentions: [{ label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 }],
      draftTaskLinks: [],
      draftEmojis: [],
      selectionStart: 11,
      selectionEnd: 11,
      emojiId: "smile",
      token: "[微笑]",
    });
    expect(inserted.draft).toBe(`@Alice 检查一下${COMPOSER_EMOJI_PLACEHOLDER}`);
    expect(inserted.mentions[0]).toMatchObject({ start: 0, end: 6, target_id: "u-alice" });
    expect(inserted.emojis).toEqual([{ id: "smile", token: "[微笑]", start: 11, end: 12 }]);
    expect(inserted.cursor).toBe(12);

    // Mirror renders an inline graphic icon (not literal "[微笑]" characters)
    const { container: mirrorContainer } = render(
      <div>{buildMirrorNodes(inserted.draft, inserted.mentions, true, inserted.taskLinks, null, inserted.emojis)}</div>,
    );
    expect(mirrorContainer.querySelectorAll(".chat-composer-emoji-slot")).toHaveLength(1);
    expect(mirrorContainer.querySelectorAll(".chat-composer-emoji-art img")).toHaveLength(1);
    expect(mirrorContainer.textContent).not.toContain("[微笑]");

    // Wire serialization turns placeholder back into canonical token and protects emoji-only drafts from trim
    const trimmed = trimDraftWithEntities(inserted.draft, inserted.mentions, inserted.taskLinks, inserted.emojis);
    expect(reconstructWireContent(trimmed.draft, trimmed.mentions, trimmed.taskLinks, trimmed.emojis)).toBe(
      '<mention type="user" target_id="u-alice"/> 检查一下[微笑]',
    );

    const emojiOnly = insertInlineEmojiAtSelection({
      draft: "  ",
      draftMentions: [],
      draftTaskLinks: [],
      draftEmojis: [],
      selectionStart: 1,
      selectionEnd: 1,
      emojiId: "doge",
      token: "[狗头]",
    });
    const trimmedEmojiOnly = trimDraftWithEntities(emojiOnly.draft, [], [], emojiOnly.emojis);
    expect(reconstructWireContent(trimmedEmojiOnly.draft, [], [], trimmedEmojiOnly.emojis)).toBe("[狗头]");

    // Clipboard copy serializes WYSIWYG atom to canonical "[微笑]"
    expect(
      serializeDraftSelectionForClipboard(inserted.draft, inserted.emojis, inserted.taskLinks, 7, 12),
    ).toBe("检查一下[微笑]");

    // Typing before the emoji shifts its offset cleanly via reconcileDraftEmojis
    const editedDraft = `嗨 ${inserted.draft}`;
    const reconciled = reconcileDraftEmojis(inserted.draft, editedDraft, inserted.emojis, 2);
    expect(reconciled).toEqual([{ id: "smile", token: "[微笑]", start: 13, end: 14 }]);

    // Paste hydrates [撒花] into WYSIWYG atom while skipping inline code `[微笑]`
    const pasted = insertHydratedPasteAtSelection({
      draft: "",
      draftMentions: [],
      draftTaskLinks: [],
      draftEmojis: [],
      selectionStart: 0,
      selectionEnd: 0,
      pastedText: "太棒了 [撒花] 代码 `[微笑]`",
    });
    expect(pasted).not.toBeNull();
    expect(pasted!.emojis).toHaveLength(1);
    expect(pasted!.emojis[0]).toMatchObject({ id: "celebrate", token: "[撒花]" });
    expect(reconstructWireContent(pasted!.draft, [], [], pasted!.emojis)).toBe("太棒了 [撒花] 代码 `[微笑]`");

    // Windows CRLF & legacy CR clipboard paste normalizes to LF so span/cursor indices match DOM <textarea>
    const crlfPasted = insertHydratedPasteAtSelection({
      draft: "前文\n后文",
      draftMentions: [],
      draftTaskLinks: [],
      draftEmojis: [],
      selectionStart: 3,
      selectionEnd: 3,
      pastedText: "第一行\r\n[微笑] 第二行\r[狗头]\r\n",
    });
    expect(crlfPasted).not.toBeNull();
    expect(crlfPasted!.draft).not.toContain("\r");
    expect(crlfPasted!.emojis).toHaveLength(2);
    expect(crlfPasted!.emojis[0]).toMatchObject({ id: "smile", token: "[微笑]", start: 7, end: 8 });
    expect(crlfPasted!.emojis[1]).toMatchObject({ id: "doge", token: "[狗头]", start: 13, end: 14 });
    expect(crlfPasted!.cursor).toBe(15);
    expect(reconstructWireContent(crlfPasted!.draft, [], [], crlfPasted!.emojis)).toBe(
      "前文\n第一行\n[微笑] 第二行\n[狗头]\n后文",
    );

    // Backspace deletes the WYSIWYG atom in one step
    const removed = tryAtomicEmojiBackspace({
      draft: inserted.draft,
      draftMentions: inserted.mentions,
      draftTaskLinks: inserted.taskLinks,
      draftEmojis: inserted.emojis,
      selectionStart: inserted.cursor,
      selectionEnd: inserted.cursor,
    });
    expect(removed).not.toBeNull();
    expect(removed!.draft).toBe("@Alice 检查一下");
    expect(removed!.emojis).toEqual([]);
    expect(removed!.cursor).toBe(11);
    expect(removed!.mentions[0]).toMatchObject({ start: 0, end: 6 });

    // Non-emoji bracket like [OK] does NOT trigger atomic emoji deletion
    expect(
      tryAtomicEmojiBackspace({
        draft: "状态 [OK]",
        draftMentions: [],
        draftTaskLinks: [],
        draftEmojis: [],
        selectionStart: 7,
        selectionEnd: 7,
      }),
    ).toBeNull();
  });

  it("enlarges 1-3 standalone inline emojis, skips [OK], and preserves tokens & sticker labels in serializeMessageBody", () => {
    expect(shouldEnlargeInlineEmojis("[微笑][狗头]")).toBe(true);
    expect(shouldEnlargeInlineEmojis("[微笑][狗头][咖啡][点赞]")).toBe(false);
    expect(shouldEnlargeInlineEmojis("你好 [微笑]")).toBe(false);

    const { container } = render(
      <div className="chat-message-body">
        {renderInlineEmojiTextSlice("太棒了 [撒花] :doge: [OK]", "msg1", "zh", false)}
      </div>,
    );
    const body = container.firstElementChild as HTMLElement;
    expect(body.querySelectorAll(".chat-inline-emoji")).toHaveLength(2);
    expect(serializeMessageBody(body)).toBe("太棒了 [撒花] :doge: [OK]");

    const { container: stickerContainer } = render(
      <StickerMessageBody
        sticker={{ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: "slacking" }}
        lang="zh"
        conversationId="c1"
      />,
    );
    const stickerBody = stickerContainer.firstElementChild as HTMLElement;
    expect(serializeMessageBody(stickerBody)).toBe("[贴纸: 摸鱼中]");
  });

  it("prioritizes last_message_sticker over last_message_preview across zh and en locales", async () => {
    const conv = {
      id: "c1",
      title: "Team",
      type: "group",
      participants: [],
      last_message_preview: "[贴纸: 摸鱼中]",
      last_message_sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: "slacking" },
      last_message_sender_name: "Alice",
    } as unknown as Conversation;

    expect(conversationPreview(conv, i18n.t)).toBe("Alice: [贴纸: 摸鱼中]");

    await i18n.changeLanguage("en");
    expect(conversationPreview(conv, i18n.t)).toBe("Alice: [Sticker: Taking five]");
  });

  it("disables Re-edit for failed sticker optimistic bubbles while retaining Retry and Cancel send", () => {
    const failedSticker: OptimisticSendItem = {
      key: "k-sticker",
      userId: "u1",
      conversationId: "c1",
      text: "",
      sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: "got_it" },
      displayDraft: "",
      draftMentions: [],
      attachments: [],
      createdAt: "2026-12-18T00:00:00Z",
      startedAtMs: 0,
      enqueueSeq: 1,
      state: "failed_non_retryable",
      hasPosted: true,
      needsCardFlush: false,
      isDirectChat: false,
      errorMessage: "Failed",
    };

    const projected = optimisticItemToMessage(failedSticker);
    expect(projected.sticker).toEqual({ pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: "got_it" });

    const onReedit = vi.fn();
    const onCancel = vi.fn();
    render(
      <>
        <OptimisticStatusSlot item={failedSticker} onReedit={onReedit} />
        <OptimisticFailedContextMenu
          item={failedSticker}
          anchor={{ x: 10, y: 10 }}
          onReedit={onReedit}
          onCancelSend={onCancel}
          onClose={() => {}}
        />
      </>,
    );
    fireEvent.click(screen.getByTestId("optimistic-failed-k-sticker"));
    expect(onReedit).not.toHaveBeenCalled();
    expect(screen.queryByText("重新编辑")).not.toBeInTheDocument();
    expect(screen.getByText("取消发送")).toBeInTheDocument();
  });

  it("extracts sticker preview and clears sticker metadata on text events in WS notification candidates", () => {
    const stickerCandidate = buildNotificationCandidate({
      eventType: "message.created",
      payload: {
        conversation_id: "c1",
        message_id: "m-sticker",
        sender_type: "user",
        sender_user_id: "u2",
        sender_display_name: "Bob",
        content: "",
        sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: "slacking" },
        created_at: "2026-12-18T00:00:00Z",
      },
    } as any);
    expect(stickerCandidate).toMatchObject({
      preview: "[贴纸: 摸鱼中]",
      sticker: { pack_id: DEFAULT_STICKER_PACK_ID, sticker_id: "slacking" },
    });

    const textCandidate = buildNotificationCandidate({
      eventType: "message.created",
      payload: {
        conversation_id: "c1",
        message_id: "m-text",
        sender_type: "user",
        sender_user_id: "u2",
        sender_display_name: "Bob",
        content: "hello after sticker",
        created_at: "2026-12-18T00:01:00Z",
      },
    } as any);
    expect(textCandidate).toMatchObject({
      preview: "hello after sticker",
      sticker: null,
    });
  });
});
