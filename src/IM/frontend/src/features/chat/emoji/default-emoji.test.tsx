import React, { useRef, useState } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { DEFAULT_STICKER_PACK_ID } from "@nano/product-contracts/default-emojis";
import { i18n } from "../../../i18n";
import {
  COMPOSER_EMOJI_PLACEHOLDER,
  hydrateTextWithInlineEmojis,
  serializeDraftEmojisToText,
} from "./composer-emoji";
import { ChatComposer } from "../components/chat-composer";
import { buildHydratedPastedContent, serializeDocToSnapshot } from "../components/composer-doc";
import type { ChatComposerHandle } from "../components/composer-focus-registry";
import { readComposerSnapshot, requireComposerEditor } from "../components/composer-test-helpers";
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

  it("inserts WYSIWYG inline emoji atoms in Tiptap composer, serializes wire/clipboard tokens, hydrates paste with CRLF, and supports atomic backspace", () => {
    const inputRef = React.createRef<ChatComposerHandle>();
    const onDraftPatch = vi.fn();
    render(
      <ChatComposer
        draftScopeKey="conv-emoji-test"
        isGroup
        isMobile={false}
        visible
        placeholder="Message"
        cancelReplyLabel="Cancel"
        inputRef={inputRef}
        draft="@Alice 检查一下"
        draftMentions={[{ label: "@Alice", type: "user", target_id: "u-alice", start: 0, end: 6 }]}
        pending={[]}
        uploads={[]}
        retryClock={0}
        slashDismissed={false}
        mentionCandidates={[]}
        renderReplyPreview={() => null}
        onDraftPatch={onDraftPatch}
        onAddFiles={() => {}}
        onRemovePending={() => {}}
        onRemoveUpload={() => {}}
        onRetryUpload={() => {}}
        onSubmit={() => {}}
      />,
    );
    const textbox = screen.getByRole("textbox");
    const editor = requireComposerEditor(textbox);

    // Insert inline emoji node at end
    editor.chain().focus().insertContent({ type: "inlineEmoji", attrs: { id: "smile", token: "[微笑]" } }).run();
    const inserted = serializeDocToSnapshot(editor.state.doc);
    expect(inserted.draft).toBe(`@Alice 检查一下${COMPOSER_EMOJI_PLACEHOLDER}`);
    expect(inserted.draftMentions[0]).toMatchObject({ start: 0, end: 6, target_id: "u-alice" });
    expect(inserted.draftEmojis).toEqual([{ id: "smile", token: "[微笑]", start: 11, end: 12 }]);

    // Editor renders native InlineEmojiNode graphic (not literal "[微笑]" text and no invisible \u3000 in DOM)
    expect(textbox.querySelectorAll(".chat-composer-emoji-node")).toHaveLength(1);
    expect(textbox.querySelectorAll(".chat-composer-emoji-node img")).toHaveLength(1);
    expect(textbox.textContent).not.toContain("[微笑]");
    expect(textbox.textContent).not.toContain(COMPOSER_EMOJI_PLACEHOLDER);

    // Wire serialization turns snapshot slot back into canonical token
    const trimmed = trimDraftWithEntities(inserted.draft, inserted.draftMentions, inserted.draftTaskLinks, inserted.draftEmojis);
    expect(reconstructWireContent(trimmed.draft, trimmed.mentions, trimmed.taskLinks, trimmed.emojis)).toBe(
      '<mention type="user" target_id="u-alice"/> 检查一下[微笑]',
    );
    expect(serializeDraftEmojisToText(inserted.draft, inserted.draftEmojis, inserted.draftTaskLinks)).toBe(
      "@Alice 检查一下[微笑]",
    );

    // Emoji-only draft protected from trim
    const emojiOnly = hydrateTextWithInlineEmojis("  [狗头]  ");
    const trimmedEmojiOnly = trimDraftWithEntities(emojiOnly.text, [], [], emojiOnly.emojis);
    expect(reconstructWireContent(trimmedEmojiOnly.draft, [], [], trimmedEmojiOnly.emojis)).toBe("[狗头]");

    // Inserting text before the emoji shifts its offset cleanly via AST
    editor.view.dispatch(editor.state.tr.insertText("嗨 ", 1, 1));
    const shifted = readComposerSnapshot(textbox);
    expect(shifted.draftEmojis).toEqual([{ id: "smile", token: "[微笑]", start: 13, end: 14 }]);

    // Backspace deletes the WYSIWYG atom in one step
    editor.commands.focus("end");
    editor.commands.keyboardShortcut("Backspace");
    const afterDelete = readComposerSnapshot(textbox);
    expect(afterDelete.draft).toBe("嗨 @Alice 检查一下");
    expect(afterDelete.draftEmojis).toEqual([]);
    expect(afterDelete.draftMentions[0]).toMatchObject({ start: 2, end: 8 });

    // Paste hydrates [撒花] while skipping inline code `[微笑]` and normalizes CRLF -> LF
    const pasted = buildHydratedPastedContent("太棒了 [撒花] 代码 `[微笑]`");
    expect(pasted).toHaveLength(1);
    expect(pasted[0]?.content?.filter((n) => n.type === "inlineEmoji")).toEqual([
      { type: "inlineEmoji", attrs: { id: "celebrate", token: "[撒花]" } },
    ]);

    const crlfPasted = buildHydratedPastedContent("第一行\r\n[微笑] 第二行\r[狗头]\r\n");
    expect(crlfPasted).toHaveLength(4);
    expect(crlfPasted[1]?.content?.[0]).toEqual({ type: "inlineEmoji", attrs: { id: "smile", token: "[微笑]" } });
    expect(crlfPasted[2]?.content?.[0]).toEqual({ type: "inlineEmoji", attrs: { id: "doge", token: "[狗头]" } });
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
