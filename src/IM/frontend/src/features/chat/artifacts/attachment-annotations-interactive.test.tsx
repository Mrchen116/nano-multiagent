import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as chatApi from "../chat-api";
import type { AttachmentAnnotationAnchor, Message } from "../chat-types";
import {
  applyPersistentTextHighlights,
  capturePdfPageAnchor,
  clearQueuedDraftsForConversation,
  clearQueuedDraftsForUser,
  expandAttachmentAnnotations,
  loadQueuedDrafts,
  saveQueuedDrafts,
} from "./attachment-annotations";
import { AttachmentAnnotationsPanel } from "./attachment-annotations-panel";
import { ImageArtifactView } from "./image-artifact-view";

function makeAnnotationMessage(
  id: string,
  content: string,
  anchor: AttachmentAnnotationAnchor,
): Message {
  return {
    id,
    conversation_id: "conv-1",
    thread_root_message_id: "msg-host",
    sender: { type: "user", id: "u-1", display_name: "Alice" },
    sender_user_id: "u-1",
    sender_type: "user",
    content,
    attachments: [],
    attachment_annotation: {
      attachment_message_id: "msg-host",
      attachment_url: "/im/v1/conversations/conv-1/resources/res-1",
      file_name: "app.ts",
      content_type: "text/typescript",
      anchor,
    },
    delivery_status: "sent",
    created_at: "2026-01-01T00:00:00Z",
    permission_requests: [],
  };
}

function selectionBetween(startNode: Node, endNode: Node, text: string): Selection {
  const range = {
    collapsed: false,
    startContainer: startNode,
    endContainer: endNode,
  } as unknown as Range;
  return {
    isCollapsed: false,
    rangeCount: 1,
    getRangeAt: () => range,
    toString: () => text,
  } as unknown as Selection;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("attachment annotations persistent drafts, highlights, inspector & image/PDF", () => {
  it("persists queued drafts in localStorage scoped by user/conversation, captures PDF selections, and highlights clickable quotes", () => {
    window.localStorage.clear();
    const key = "conv-1:msg-1:/att/1";
    saveQueuedDrafts(key, [{ id: "d1", anchor: { kind: "lines", start: 2, end: 2 }, content: "Draft note" }], "user-a");
    expect(loadQueuedDrafts(key, "user-a")).toEqual([
      { id: "d1", anchor: { kind: "lines", start: 2, end: 2 }, content: "Draft note" },
    ]);
    // Different user must never see user-a's unsent annotation drafts
    expect(loadQueuedDrafts(key, "user-b")).toEqual([]);
    // Revoking conversation purges drafts for that conversation
    clearQueuedDraftsForConversation("user-a", "conv-1");
    expect(loadQueuedDrafts(key, "user-a")).toEqual([]);
    // Sign-out purges all drafts for the user
    saveQueuedDrafts(key, [{ id: "d2", anchor: { kind: "lines", start: 3, end: 3 }, content: "Private note" }], "user-a");
    clearQueuedDraftsForUser("user-a");
    expect(loadQueuedDrafts(key, "user-a")).toEqual([]);

    const root = document.createElement("div");
    root.innerHTML = `
      <div data-pdf-page="2"><div class="textLayer"><span id="pdf-span">Quarterly revenue grew 42%</span></div></div>
      <article data-anchor-md-root="true"><p id="md-hl">Please double-check TLS certificate rotation.</p></article>
    `;
    document.body.appendChild(root);
    try {
      const pdfAnchor = capturePdfPageAnchor(
        root,
        selectionBetween(root.querySelector("#pdf-span")!.firstChild!, root.querySelector("#pdf-span")!.firstChild!, "revenue grew 42%"),
      );
      expect(pdfAnchor).toEqual({ kind: "pdf-page", page: 2, quote: "revenue grew 42%" });

      const onClick = vi.fn();
      const cleanup = applyPersistentTextHighlights(
        root.querySelector('[data-anchor-md-root="true"]'),
        [{ id: "t1", anchor: { kind: "md-section", heading_id: "h1", heading_title: "TLS", quote: "TLS certificate rotation" }, quote: "TLS certificate rotation", variant: "posted" }],
        onClick,
      );
      const mark = root.querySelector<HTMLElement>('[data-artifact-doc-highlight="posted"]');
      expect(mark?.textContent).toBe("TLS certificate rotation");
      fireEvent.click(mark!);
      expect(onClick).toHaveBeenCalledTimes(1);
      cleanup();
      expect(root.querySelector('[data-artifact-doc-highlight]')).toBeNull();
      expect(root.querySelector("#md-hl")?.textContent).toBe("Please double-check TLS certificate rotation.");
    } finally {
      root.remove();
    }
  });

  it("supports inline draft editing, single-draft posting, and in-place comment inspector popover", async () => {
    const existing = makeAnnotationMessage("ann-9", "Looks solid", { kind: "lines", start: 4, end: 4, quote: "const x = 1;" });
    vi.spyOn(chatApi, "listAttachmentAnnotations").mockResolvedValue({
      thread_root_message_id: "msg-root-thread",
      items: [existing],
    });
    const createSpy = vi.spyOn(chatApi, "createMessage").mockResolvedValue(
      makeAnnotationMessage("ann-10", "Updated draft text", { kind: "lines", start: 4, end: 4 }),
    );
    const onUpdateDraft = vi.fn();
    const onRemoveDraft = vi.fn();
    const onAddNoteAtAnchor = vi.fn();
    const onCloseInspect = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <AttachmentAnnotationsPanel
          conversationId="conv-1"
          messageId="msg-host"
          attachmentUrl="/im/v1/conversations/conv-1/resources/res-1"
          canWrite
          zh
          expanded={false}
          draftAnchor={null}
          inspectTarget={{
            anchor: { kind: "lines", start: 4, end: 4 },
            rect: { left: 100, top: 100, right: 200, bottom: 120, width: 100, height: 20 },
          }}
          queuedDrafts={[{ id: "d-1", anchor: { kind: "lines", start: 4, end: 4 }, content: "Initial draft" }]}
          onUpdateQueuedDraft={onUpdateDraft}
          onRemoveQueuedDraft={onRemoveDraft}
          onAddNoteAtAnchor={onAddNoteAtAnchor}
          onCloseInspect={onCloseInspect}
          onClearDraftAnchor={vi.fn()}
          onJumpToAnchor={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("artifact-inspector-entry-ann-9")).toBeTruthy();
    fireEvent.click(screen.getByTestId("artifact-draft-edit-d-1"));
    fireEvent.change(screen.getByTestId("artifact-draft-edit-input"), { target: { value: "Updated draft text" } });
    fireEvent.click(screen.getByTestId("artifact-draft-edit-save"));
    expect(onUpdateDraft).toHaveBeenCalledWith("d-1", "Updated draft text");

    fireEvent.click(screen.getByTestId("artifact-draft-send-d-1"));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(onRemoveDraft).toHaveBeenCalledWith("d-1");

    fireEvent.click(screen.getByTestId("artifact-inspector-add-btn"));
    expect(onAddNoteAtAnchor).toHaveBeenCalledTimes(1);
  });

  it("captures normalized image pin/region annotations and invokes pin inspector", () => {
    const onRegionSelected = vi.fn();
    const onPinClick = vi.fn();
    const { rerender } = render(
      <ImageArtifactView
        src="blob:test-img"
        alt="mockup.png"
        zoom="fit"
        checkerboard={false}
        zh
        selectingRegion
        onZoomChange={vi.fn()}
        onNaturalSize={vi.fn()}
        onCancelSelect={vi.fn()}
        onRegionSelected={onRegionSelected}
        onPinClick={onPinClick}
      />,
    );
    const overlay = screen.getByTestId("artifact-image-region-overlay");
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 50,
      top: 40,
      width: 400,
      height: 200,
      right: 450,
      bottom: 240,
      x: 50,
      y: 40,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(overlay, { button: 0, clientX: 150, clientY: 90, pointerId: 1 });
    fireEvent.pointerMove(overlay, { clientX: 250, clientY: 140, pointerId: 1 });
    fireEvent.pointerUp(overlay, { clientX: 250, clientY: 140, pointerId: 1 });

    expect(onRegionSelected).toHaveBeenCalledWith(
      { kind: "image-region", x: 0.25, y: 0.25, w: 0.25, h: 0.25 },
      expect.objectContaining({ left: 150, top: 90, width: 100, height: 50 }),
    );

    rerender(
      <ImageArtifactView
        src="blob:test-img"
        alt="mockup.png"
        zoom="fit"
        checkerboard={false}
        zh
        selectingRegion={false}
        pins={[{ id: "p1", anchor: { kind: "image-region", x: 0.25, y: 0.25, w: 0.25, h: 0.25 }, variant: "posted", index: 1, title: "Adjust contrast" }]}
        onZoomChange={vi.fn()}
        onNaturalSize={vi.fn()}
        onPinClick={onPinClick}
      />,
    );
    fireEvent.click(screen.getByTestId("artifact-image-pin-posted"));
    expect(onPinClick).toHaveBeenCalledWith(
      { kind: "image-region", x: 0.25, y: 0.25, w: 0.25, h: 0.25 },
      expect.any(Object),
    );
  });

  it("serializes single and batch posts and reuses only unchanged queued attempts", async () => {
    vi.spyOn(chatApi, "listAttachmentAnnotations").mockResolvedValue({ thread_root_message_id: "root", items: [] });
    const created = makeAnnotationMessage("posted", "first", { kind: "lines", start: 1, end: 1 });
    let resolveSingle!: (message: Message) => void;
    const post = vi.spyOn(chatApi, "createMessage")
      .mockImplementationOnce(() => new Promise(resolve => { resolveSingle = resolve; }))
      .mockRejectedValue(new Error("timeout"));
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const drafts = ["first", "second", "third"].map((content, i) => ({
      id: String(i), content, anchor: { kind: "lines" as const, start: i + 1, end: i + 1 },
    }));
    const panel = (items: typeof drafts) => (
      <QueryClientProvider client={qc}>
        <AttachmentAnnotationsPanel conversationId="chat" messageId="root" attachmentUrl="/file"
          threadRootMessageId="root" canWrite zh expanded draftAnchor={null} queuedDrafts={items}
          onUpdateQueuedDraft={vi.fn()} onClearQueuedDrafts={vi.fn()}
          onClearDraftAnchor={vi.fn()} onJumpToAnchor={vi.fn()} />
      </QueryClientProvider>
    );
    const view = render(panel(drafts));
    fireEvent.click(screen.getByTestId("artifact-draft-edit-0"));
    fireEvent.click(screen.getByText("清空"));
    view.rerender(panel([]));
    view.rerender(panel(drafts));
    let all = screen.getByTestId("artifact-annotations-submit-all");
    expect(all).toBeEnabled();
    fireEvent.click(screen.getByTestId("artifact-draft-send-0"));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(all).toBeDisabled();
    view.rerender(<></>);
    view.rerender(panel(drafts));
    all = screen.getByTestId("artifact-annotations-submit-all");
    expect(all).toBeDisabled();
    fireEvent.click(all);
    resolveSingle(created);
    await waitFor(() => expect(all).toBeEnabled());
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0].idempotencyKey).toBeTruthy();
    const remaining = drafts.slice(1);
    view.rerender(panel(remaining));
    async function retry(n: number) {
      fireEvent.click(all);
      await waitFor(() => expect(post).toHaveBeenCalledTimes(n));
      await waitFor(() => expect(all).toBeEnabled());
      return post.mock.calls[n - 1][0];
    }
    const first = await retry(2);
    expect(first.attachmentAnnotations?.map(item => item.comment)).toEqual(["second", "third"]);
    expect(first.idempotencyKey).toBeTruthy();
    expect((await retry(3)).idempotencyKey).toBe(first.idempotencyKey);
    view.rerender(panel([{ ...remaining[0], content: "edited" }, remaining[1]]));
    expect((await retry(4)).idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it("submits multiple queued drafts as ONE atomic batched message and expands batch items per anchor", async () => {
    const batchMsg: Message = {
      id: "batch-msg-1",
      conversation_id: "conv-1",
      thread_root_message_id: "msg-host",
      sender: { type: "user", id: "u-1", display_name: "Alice" },
      sender_user_id: "u-1",
      sender_type: "user",
      content: "",
      attachments: [],
      attachment_annotations: [
        {
          attachment_message_id: "msg-host",
          attachment_url: "/im/v1/conversations/conv-1/resources/res-1",
          file_name: "app.ts",
          content_type: "text/typescript",
          anchor: { kind: "lines", start: 3, end: 3, quote: "const capped = Math.min(attempt, 6);" },
          comment: "Extract constant",
        },
        {
          attachment_message_id: "msg-host",
          attachment_url: "/im/v1/conversations/conv-1/resources/res-1",
          file_name: "app.ts",
          content_type: "text/typescript",
          anchor: { kind: "lines", start: 2, end: 2, quote: "const baseMs = 250;" },
          comment: "Make baseMs injectable",
        },
      ],
      delivery_status: "sent",
      created_at: "2026-01-01T00:00:00Z",
      permission_requests: [],
    };
    const expanded = expandAttachmentAnnotations([batchMsg], "/im/v1/conversations/conv-1/resources/res-1");
    expect(expanded).toHaveLength(2);
    expect(expanded.map((e) => e.id)).toEqual(["batch-msg-1#0", "batch-msg-1#1"]);

    vi.spyOn(chatApi, "listAttachmentAnnotations").mockResolvedValue({
      thread_root_message_id: "msg-host",
      items: [batchMsg],
    });
    const createSpy = vi.spyOn(chatApi, "createMessage").mockResolvedValue(batchMsg);
    const onRemoveDraft = vi.fn();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <AttachmentAnnotationsPanel
          conversationId="conv-1"
          messageId="msg-host"
          attachmentUrl="/im/v1/conversations/conv-1/resources/res-1"
          canWrite
          zh
          expanded
          draftAnchor={null}
          queuedDrafts={[
            { id: "q1", anchor: { kind: "lines", start: 3, end: 3 }, content: "Extract constant" },
            { id: "q2", anchor: { kind: "lines", start: 2, end: 2 }, content: "Make baseMs injectable" },
          ]}
          onRemoveQueuedDraft={onRemoveDraft}
          onClearDraftAnchor={vi.fn()}
          onJumpToAnchor={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId("artifact-annotation-item-batch-msg-1#0")).toBeTruthy();
    expect(await screen.findByTestId("artifact-annotation-item-batch-msg-1#1")).toBeTruthy();

    fireEvent.click(screen.getByTestId("artifact-annotations-submit-all"));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(1));
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        content: "",
        threadRootMessageId: "msg-host",
        attachmentAnnotations: [
          expect.objectContaining({ anchor: { kind: "lines", start: 3, end: 3 }, comment: "Extract constant" }),
          expect.objectContaining({ anchor: { kind: "lines", start: 2, end: 2 }, comment: "Make baseMs injectable" }),
        ],
      }),
    );
    expect(onRemoveDraft).toHaveBeenCalledTimes(2);
  });
});
