import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Message } from "../chat-types";
import { composerStoreFor, editComposerDraft } from "./composer-draft-store";
import { MessageSelectionShortcut } from "./message-selection-shortcut";
import {
  computeSelectionPillPosition,
  resolveSingleMessageSelection,
} from "./message-selection-utils";

function makeMessage(id: string, content: string): Message {
  return {
    id,
    conversation_id: "conv-1",
    sender: { type: "agent", id: "agent-1", display_name: "Reviewer" },
    sender_user_id: "u-agent-1",
    sender_type: "agent",
    content,
    attachments: [],
    delivery_status: "completed",
    created_at: "2026-01-01T00:00:00Z",
    permission_requests: [],
  };
}

function mockSelectionOverText(
  startNode: Node,
  startOffset: number,
  endNode: Node,
  endOffset: number,
  text: string,
  rect: Partial<DOMRect> = {},
) {
  const domRect = {
    x: 120,
    y: 160,
    left: 120,
    top: 160,
    right: 260,
    bottom: 182,
    width: 140,
    height: 22,
    toJSON: () => ({}),
    ...rect,
  } as DOMRect;
  const range = {
    collapsed: false,
    startContainer: startNode,
    startOffset,
    endContainer: endNode,
    endOffset,
    commonAncestorContainer: startNode === endNode ? startNode : document.body,
    getBoundingClientRect: () => domRect,
    getClientRects: () => [domRect],
  } as unknown as Range;
  return {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => text,
    removeAllRanges: vi.fn(),
  } as unknown as Selection;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("message-selection-utils", () => {
  it("resolves a single-message selection and rejects multi-message or excluded targets", () => {
    const container = document.createElement("div");
    container.innerHTML = `
      <div class="msg" data-message-selectable="true" data-message-id="m1">
        <p id="p1">Alpha beta gamma</p>
        <div data-quote-reply-preview="true"><span id="q1">Quoted preview</span></div>
        <button id="b1">Copy</button>
      </div>
      <div class="msg" data-message-selectable="true" data-message-id="m2">
        <p id="p2">Delta epsilon</p>
      </div>
    `;
    document.body.appendChild(container);
    try {
      const p1Text = container.querySelector("#p1")!.firstChild!;
      const p2Text = container.querySelector("#p2")!.firstChild!;
      const q1Text = container.querySelector("#q1")!.firstChild!;
      const b1Text = container.querySelector("#b1")!.firstChild!;

      const valid = resolveSingleMessageSelection(
        mockSelectionOverText(p1Text, 0, p1Text, 10, "Alpha beta"),
        container,
      );
      expect(valid?.messageId).toBe("m1");
      expect(valid?.text).toBe("Alpha beta");

      // Multi-message selection is rejected.
      expect(
        resolveSingleMessageSelection(
          mockSelectionOverText(p1Text, 0, p2Text, 5, "Alpha\nDelta"),
          container,
        ),
      ).toBeNull();

      // Quote-reply preview and buttons are excluded.
      expect(
        resolveSingleMessageSelection(
          mockSelectionOverText(q1Text, 0, q1Text, 6, "Quoted"),
          container,
        ),
      ).toBeNull();
      expect(
        resolveSingleMessageSelection(
          mockSelectionOverText(b1Text, 0, b1Text, 4, "Copy"),
          container,
        ),
      ).toBeNull();
    } finally {
      container.remove();
    }
  });

  it("positions pill above selection and flips below when near top viewport edge", () => {
    const above = computeSelectionPillPosition(
      { left: 200, top: 180, right: 320, bottom: 200, width: 120, height: 20 } as DOMRect,
      140,
      34,
      { width: 1280, height: 800 },
    );
    expect(above.placement).toBe("above");
    expect(above.top).toBe(138);

    const below = computeSelectionPillPosition(
      { left: 10, top: 20, right: 90, bottom: 40, width: 80, height: 20 } as DOMRect,
      140,
      34,
      { width: 1280, height: 800 },
    );
    expect(below.placement).toBe("below");
    expect(below.top).toBe(48);
    expect(below.left).toBe(12);
  });
});

describe("MessageSelectionShortcut", () => {
  it("shows floating Copy | Quote pill on desktop, quotes selected excerpt, and suppresses on mobile", () => {
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    const msg = makeMessage("m1", "Deploy checklist: verify TLS and cache prefix.");
    const messagesById = new Map([[msg.id, msg]]);
    const onQuote = vi.fn();
    const onCopy = vi.fn();

    const containerRef = { current: null as HTMLDivElement | null };
    const { rerender } = render(
      <div>
        <div
          ref={(el) => {
            containerRef.current = el;
          }}
        >
          <div data-message-selectable="true" data-message-id="m1">
            <span>Deploy checklist: verify TLS and cache prefix.</span>
          </div>
        </div>
        <MessageSelectionShortcut
          surface="chat"
          containerRef={containerRef}
          messagesById={messagesById}
          canQuote
          onQuote={onQuote}
          onCopy={onCopy}
        />
      </div>,
    );

    const textNode = containerRef.current!.querySelector("span")!.firstChild!;
    const mockedSel = mockSelectionOverText(textNode, 18, textNode, 45, "verify TLS and cache prefix");
    vi.spyOn(window, "getSelection").mockReturnValue(mockedSel);

    fireEvent.mouseUp(document);
    expect(screen.getByTestId("selection-quote-pill-chat")).toBeTruthy();

    fireEvent.click(screen.getByTestId("selection-pill-quote-chat"));
    expect(onQuote).toHaveBeenCalledWith(msg, "verify TLS and cache prefix");
    expect(screen.queryByTestId("selection-quote-pill-chat")).toBeNull();

    // Mobile width (< 768px) suppresses desktop floating pill and shows composer-docked in-place bar.
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    const onReplyFull = vi.fn();
    const onOpenThread = vi.fn();
    const mobileSel = mockSelectionOverText(textNode, 0, textNode, 16, "Deploy checklist");
    vi.spyOn(window, "getSelection").mockReturnValue(mobileSel);
    rerender(
      <div>
        <div
          ref={(el) => {
            containerRef.current = el;
          }}
        >
          <div data-message-selectable="true" data-message-id="m1">
            <span>Deploy checklist: verify TLS and cache prefix.</span>
          </div>
        </div>
        <MessageSelectionShortcut
          surface="chat"
          containerRef={containerRef}
          messagesById={messagesById}
          canQuote
          onQuote={onQuote}
          onReplyFull={onReplyFull}
          onOpenThread={onOpenThread}
          onCopy={onCopy}
        />
      </div>,
    );
    fireEvent.mouseUp(document);
    expect(screen.queryByTestId("selection-quote-pill-chat")).toBeNull();
    expect(screen.getByTestId("mobile-selection-quote-bar-chat")).toBeTruthy();

    fireEvent.click(screen.getByTestId("mobile-selection-quote-btn-chat"));
    expect(onQuote).toHaveBeenCalledWith(msg, "Deploy checklist");
    expect(screen.queryByTestId("mobile-selection-quote-bar-chat")).toBeNull();

    // Re-selecting a different phrase on mobile enables Reply full and Thread shortcuts too.
    const mobileSel2 = mockSelectionOverText(textNode, 18, textNode, 28, "verify TLS");
    vi.spyOn(window, "getSelection").mockReturnValue(mobileSel2);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByTestId("mobile-selection-reply-full-btn-chat"));
    expect(onReplyFull).toHaveBeenCalledWith(msg);

    const mobileSel3 = mockSelectionOverText(textNode, 33, textNode, 45, "cache prefix");
    vi.spyOn(window, "getSelection").mockReturnValue(mobileSel3);
    fireEvent.mouseUp(document);
    fireEvent.click(screen.getByTestId("mobile-selection-thread-btn-chat"));
    expect(onOpenThread).toHaveBeenCalledWith(msg);
  });
});

describe("composer-draft-store partial quote revision", () => {
  it("bumps draft revision when quoted_text changes on the same replyTo message_id", () => {
    const store = composerStoreFor("u-quote-rev-test");
    const msg = makeMessage("m-rev", "Original full message body");
    editComposerDraft(store, "conv-rev", {
      replyTo: {
        message_id: msg.id,
        sender: msg.sender,
        content: msg.content,
        quoted_text: "Original",
        attachments: [],
      },
    });
    const rev1 = store.get("conv-rev")?.revision;
    editComposerDraft(store, "conv-rev", {
      replyTo: {
        message_id: msg.id,
        sender: msg.sender,
        content: msg.content,
        quoted_text: "message body",
        attachments: [],
      },
    });
    const rev2 = store.get("conv-rev")?.revision;
    expect(rev1).toBeTruthy();
    expect(rev2).toBeTruthy();
    expect(rev2).not.toBe(rev1);
  });
});
