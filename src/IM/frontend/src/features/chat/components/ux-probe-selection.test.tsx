import { act, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import "../../../i18n";
import { testConversation } from "../../../test/chat-records";
import { createTestQueryClient, withQueryClient } from "../../../test/query-providers";
import { authFetchJson } from "../../auth/auth-fetch";
import * as api from "../chat-api";
import type { Conversation, Message } from "../chat-types";
import { composerStoreFor, resetComposerStores, threadDraftKey } from "./composer-draft-store";
import { ForwardMessageModal } from "./forward-message-modal";
import { MessagePane } from "./message-pane";
import { MessageSelectionShortcut } from "./message-selection-shortcut";
import { normalizeSelectedQuoteText } from "./message-selection-utils";
import { ThreadColumn } from "./thread-column";

vi.mock("../chat-api", () => ({
  lookupMessageAttempt: vi.fn(async () => null),
  createMessage: vi.fn(),
  getConversation: vi.fn(),
  resolveMessagePreviews: vi.fn(async () => ({ items: [] })),
}));

vi.mock("../../auth/auth-fetch", () => ({
  authFetchJson: vi.fn(),
}));

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  vi.mocked(api.lookupMessageAttempt).mockReset().mockResolvedValue(null);
  vi.mocked(api.createMessage).mockReset();
  vi.mocked(authFetchJson).mockReset();
});

afterEach(() => {
  resetComposerStores();
  vi.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe("bugfix-1029 batch annotation copy/preview & selection UTF-16 regressions", () => {
  it("#15: renders readable batch annotation summary in forward preview & thread reply banner, and copies batch annotations from both thread toolbar and context menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const conv: Conversation = {
      ...testConversation("grp-ann", "Design Review", "u1"),
      type: "group",
      visibility: "public",
      can_write: true,
      is_member: true,
    };
    const rootMsg: Message = {
      id: "root-ann",
      conversation_id: conv.id,
      sender: { type: "user", id: "u1", display_name: "Alice" },
      sender_user_id: "u1",
      sender_type: "user",
      content: "Please review spec.md",
      attachments: [
        {
          url: "/im/v1/conversations/grp-ann/resources/f1",
          file_name: "spec.md",
          content_type: "text/markdown",
        },
      ],
      delivery_status: "completed",
      created_at: "2026-12-20T01:00:00Z",
      permission_requests: [],
    };
    const batchMsg: Message = {
      id: "batch-ann-1",
      conversation_id: conv.id,
      thread_root_message_id: rootMsg.id,
      sender: { type: "user", id: "u2", display_name: "Bob" },
      sender_user_id: "u2",
      sender_type: "user",
      content: "",
      attachments: [],
      attachment_annotations: [
        {
          attachment_message_id: rootMsg.id,
          attachment_url: "/im/v1/conversations/grp-ann/resources/f1",
          file_name: "spec.md",
          content_type: "text/markdown",
          anchor: { kind: "lines", start: 3, end: 5, quote: "old title" },
          comment: "建议统一术语命名",
        },
        {
          attachment_message_id: rootMsg.id,
          attachment_url: "/im/v1/conversations/grp-ann/resources/f1",
          file_name: "spec.md",
          content_type: "text/markdown",
          anchor: { kind: "lines", start: 12, end: 12 },
          comment: "补充空列表边界说明",
        },
      ],
      delivery_status: "completed",
      created_at: "2026-12-20T01:02:00Z",
      permission_requests: [],
    };

    const { unmount: unmountModal } = render(
      <ForwardMessageModal
        open
        sourceConversation={conv}
        sourceMessage={batchMsg}
        selfUserId="u1"
        conversations={[conv]}
        onClose={vi.fn()}
        onForwarded={vi.fn()}
      />,
    );
    expect(screen.getByTestId("forward-message-modal").textContent).toContain(
      "re: spec.md (2): 建议统一术语命名 · 补充空列表边界说明",
    );
    unmountModal();

    vi.mocked(authFetchJson).mockResolvedValue({
      root: rootMsg,
      following: true,
      items: [{ type: "message", message: batchMsg }],
    });

    const store = composerStoreFor("u1");
    const client = createTestQueryClient();
    const { unmount: unmountPane } = render(
      withQueryClient(
        client,
        <MemoryRouter>
          <MessagePane
            conversation={conv}
            composerStore={store}
            messages={[rootMsg]}
            initialThreadId={rootMsg.id}
            mentionCandidates={[]}
            selfUserId="u1"
            onSend={vi.fn()}
          />
        </MemoryRouter>,
      ),
    );

    await screen.findByTestId(`thread-annotation-batch-${batchMsg.id}`);

    fireEvent.click(screen.getByTestId(`thread-message-reply-${batchMsg.id}`));
    const threadSnap = store.get(threadDraftKey(conv.id, rootMsg.id));
    expect(threadSnap?.replyTo?.content).toContain("re: spec.md (2): 建议统一术语命名 · 补充空列表边界说明");

    fireEvent.click(screen.getByTestId(`thread-message-copy-${batchMsg.id}`));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0]).toContain("re: spec.md");
    expect(writeText.mock.calls[0]?.[0]).toContain("建议统一术语命名");
    expect(writeText.mock.calls[0]?.[0]).toContain("补充空列表边界说明");

    const batchEl = screen.getByTestId(`thread-annotation-batch-${batchMsg.id}`);
    const cardEl = batchEl.closest(".chat-bubble-card") as HTMLElement;
    const rightClick = createEvent.contextMenu(cardEl, { button: 2, buttons: 2 });
    Object.defineProperty(rightClick, "pointerType", { value: "mouse" });
    fireEvent(cardEl, rightClick);

    const menu = await screen.findByRole("menu");
    const menuCopyBtn = within(menu).getByTestId(`thread-message-copy-${batchMsg.id}`);
    fireEvent.click(menuCopyBtn);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect(writeText.mock.calls[1]?.[0]).toBe(writeText.mock.calls[0]?.[0]);
    unmountPane();

    const plainCopySpy = vi.fn();
    const { unmount: unmountStandalone } = render(
      withQueryClient(
        createTestQueryClient(),
        <ThreadColumn
          conversation={conv}
          rootId={rootMsg.id}
          selfUserId="u1"
          isMobile={false}
          mentionCandidates={[]}
          onSent={vi.fn()}
          onClose={vi.fn()}
          onCopyPlainText={plainCopySpy}
          renderAvatar={() => <span />}
          renderBody={(m) => m.content}
          renderQuote={(r) => r.content}
        />,
      ),
    );
    await screen.findByTestId(`thread-annotation-batch-${batchMsg.id}`);
    fireEvent.click(screen.getByTestId(`thread-message-copy-${batchMsg.id}`));
    expect(plainCopySpy).toHaveBeenCalledWith(expect.stringContaining("建议统一术语命名"));
    unmountStandalone();
  });

  it("#16 + R2-W1: floating selection Copy preserves leading indentation, >1200 chars, and intact emoji through MessagePane, while Quote truncates <= 1200 UTF-16 units on grapheme boundaries", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const text = "    " + "字".repeat(1199) + "😀tail";
    const conv = testConversation("c-sel", "Code Review", "u1");
    const msg: Message = {
      id: "m-code",
      conversation_id: conv.id,
      sender: { type: "user", id: "u2", display_name: "Bob" },
      sender_user_id: "u2",
      sender_type: "user",
      content: text,
      attachments: [],
      delivery_status: "sent",
      created_at: "2026-12-20T02:00:00Z",
      permission_requests: [],
    };

    const store = composerStoreFor("u1");
    render(
      <MemoryRouter>
        <MessagePane
          conversation={conv}
          composerStore={store}
          messages={[msg]}
          mentionCandidates={[]}
          selfUserId="u1"
          onSend={vi.fn()}
        />
      </MemoryRouter>,
    );

    const selectable = document.querySelector<HTMLElement>(`[data-selectable-message-id="${msg.id}"]`)!;
    const textNode = selectable.querySelector("span")?.firstChild ?? selectable.firstChild!;
    let collapsed = false;
    const selObj = {
      rangeCount: 1,
      get isCollapsed() {
        return collapsed;
      },
      toString: () => (collapsed ? "" : text),
      removeAllRanges: () => {
        collapsed = true;
        document.dispatchEvent(new Event("selectionchange"));
      },
      getRangeAt: () => ({
        get collapsed() {
          return collapsed;
        },
        startContainer: textNode,
        endContainer: textNode,
        commonAncestorContainer: textNode,
        getBoundingClientRect: () => new DOMRect(40, 120, 160, 22),
      }),
    };

    const isWellFormedUtf16 = (value: string) =>
      !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value);

    const selSpy = vi.spyOn(window, "getSelection").mockReturnValue(selObj as unknown as Selection);
    try {
      fireEvent.mouseUp(document);
      fireEvent.click(await screen.findByTestId("selection-pill-copy-chat"));
      await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      expect(writeText.mock.calls[0]?.[0]).toBe(text);

      await act(async () => {
        await new Promise((r) => setTimeout(r, 90));
      });
      collapsed = false;
      fireEvent.mouseUp(document);
      fireEvent.click(await screen.findByTestId("selection-pill-quote-chat"));
      const quoted = store.get(conv.id)?.replyTo?.quoted_text ?? "";
      expect(quoted).toBe("字".repeat(1199));
      expect(quoted.length).toBeLessThanOrEqual(1200);
      expect(isWellFormedUtf16(quoted)).toBe(true);
    } finally {
      selSpy.mockRestore();
    }

    const zwjFamily = "👨‍👩‍👧‍👦";
    const straddling = "a".repeat(1195) + zwjFamily + "end";
    const truncatedZwj = normalizeSelectedQuoteText(straddling);
    expect(truncatedZwj).toBe("a".repeat(1195));
    expect(truncatedZwj.length).toBeLessThanOrEqual(1200);
    expect(isWellFormedUtf16(truncatedZwj)).toBe(true);

    const fittingZwj = normalizeSelectedQuoteText("a".repeat(1189) + zwjFamily + "end");
    expect(fittingZwj).toBe("a".repeat(1189) + zwjFamily);
    expect(fittingZwj.length).toBe(1200);
    expect(isWellFormedUtf16(fittingZwj)).toBe(true);

    const ref = createRef<HTMLDivElement>();
    const onCopy = vi.fn();
    const onQuote = vi.fn();
    render(
      <>
        <div ref={ref}>
          <span data-message-selectable="true" data-message-id="m-code">
            {text}
          </span>
        </div>
        <MessageSelectionShortcut
          surface="chat"
          containerRef={ref}
          messagesById={new Map([["m-code", msg]])}
          canQuote
          onQuote={onQuote}
          onCopy={onCopy}
        />
      </>,
    );
    const directNode = ref.current!.firstChild!.firstChild!;
    const sel2 = vi.spyOn(window, "getSelection").mockReturnValue({
      rangeCount: 1,
      isCollapsed: false,
      toString: () => text,
      removeAllRanges: vi.fn(),
      getRangeAt: () => ({
        collapsed: false,
        startContainer: directNode,
        endContainer: directNode,
        commonAncestorContainer: directNode,
        getBoundingClientRect: () => new DOMRect(10, 10, 90, 20),
      }),
    } as unknown as Selection);
    try {
      fireEvent.mouseUp(document);
      const copyPills = await screen.findAllByTestId("selection-pill-copy-chat");
      fireEvent.click(copyPills[copyPills.length - 1]!);
      expect(onCopy).toHaveBeenCalledWith(text);
    } finally {
      sel2.mockRestore();
    }
  });
});
