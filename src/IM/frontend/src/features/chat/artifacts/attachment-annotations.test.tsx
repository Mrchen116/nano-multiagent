import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as chatApi from "../chat-api";
import type { AttachmentAnnotationAnchor, Message } from "../chat-types";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import {
  anchorQuoteText,
  captureCodeLineAnchor,
  captureCsvRowAnchor,
  captureMarkdownSectionAnchor,
  formatAnchorBadgeLabel,
  isAnnotatableArtifactKind,
  slugifyMarkdownHeading,
  sortAttachmentAnnotations,
} from "./attachment-annotations";
import { AttachmentAnnotationsPanel } from "./attachment-annotations-panel";
import { HtmlRegionOverlay } from "./html-region-overlay";

function makeAnnotationMessage(
  id: string,
  content: string,
  anchor: AttachmentAnnotationAnchor,
  createdAt = "2026-01-01T00:00:00Z",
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
    created_at: createdAt,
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

describe("attachment-annotations helpers", () => {
  it("classifies annotatable kinds and formats all 7 anchor labels", () => {
    expect(isAnnotatableArtifactKind("code", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("markdown", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("csv", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("html", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("video", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("audio", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("pdf", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("image", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("svg", "rich")).toBe(true);
    expect(isAnnotatableArtifactKind("excel", "rich")).toBe(false);

    expect(formatAnchorBadgeLabel({ kind: "lines", start: 12, end: 18 }, true)).toBe("L12–18");
    expect(formatAnchorBadgeLabel({ kind: "md-section", heading_id: "s1", heading_title: "架构" }, true)).toBe("§ 架构");
    expect(formatAnchorBadgeLabel({ kind: "csv-rows", start: 3, end: 5 }, false)).toBe("Rows 3–5");
    expect(
      formatAnchorBadgeLabel({ kind: "html-region", x: 120, y: 80, w: 200, h: 90, viewport_width: 800, viewport_height: 600, quote: "KPI Card" }, true),
    ).toBe("框选区域");
    expect(
      formatAnchorBadgeLabel({ kind: "html-region", x: 120, y: 80, w: 200, h: 90, viewport_width: 800, viewport_height: 600, quote: "KPI Card" }, false),
    ).toBe("Selected region");
    expect(
      anchorQuoteText({ kind: "html-region", x: 120, y: 80, w: 200, h: 90, viewport_width: 800, viewport_height: 600, quote: "KPI Card" }),
    ).toBe("KPI Card");
    expect(formatAnchorBadgeLabel({ kind: "image-region", x: 0.2, y: 0.3, w: 0.4, h: 0.2 }, true)).toBe("图片区域");
    expect(formatAnchorBadgeLabel({ kind: "image-region", x: 0.2, y: 0.3, w: 0, h: 0 }, false)).toBe("Image pin");
    expect(formatAnchorBadgeLabel({ kind: "pdf-page", page: 3, quote: "Summary" }, true)).toBe("第 3 页");
    expect(formatAnchorBadgeLabel({ kind: "pdf-page", page: 3, quote: "Summary" }, false)).toBe("p.3");
    expect(anchorQuoteText({ kind: "pdf-page", page: 3, quote: "Summary" })).toBe("Summary");
    expect(formatAnchorBadgeLabel({ kind: "media-timestamp", time_sec: 85 }, true)).toBe("01:25");
    expect(slugifyMarkdownHeading("2. 核心架构 Architecture!")).toBe("2-核心架构-architecture");
  });

  it("sorts annotations by anchor location and captures DOM anchors", () => {
    const lateLine = makeAnnotationMessage("a1", "Line 20", { kind: "lines", start: 20, end: 22 }, "2026-01-01T00:01:00Z");
    const earlyLine = makeAnnotationMessage("a2", "Line 4", { kind: "lines", start: 4, end: 6 }, "2026-01-01T00:05:00Z");
    expect(sortAttachmentAnnotations([lateLine, earlyLine]).map((m) => m.id)).toEqual(["a2", "a1"]);

    const root = document.createElement("div");
    root.innerHTML = `
      <table>
        <tr data-anchor-line="3"><td><code id="l3">const a = 1;</code></td></tr>
        <tr data-anchor-line="5"><td><code id="l5">const b = 2;</code></td></tr>
      </table>
      <table>
        <tr data-anchor-row="2"><td id="r2">Alice</td></tr>
        <tr data-anchor-row="4"><td id="r4">Bob</td></tr>
      </table>
      <article data-anchor-md-root="true">
        <h2 data-anchor-heading-id="deploy" data-anchor-heading-title="Deploy">Deploy</h2>
        <p id="md-p">Run migration first</p>
      </article>
    `;
    document.body.appendChild(root);
    try {
      const codeAnchor = captureCodeLineAnchor(
        root,
        selectionBetween(root.querySelector("#l3")!.firstChild!, root.querySelector("#l5")!.firstChild!, "const a = 1;\nconst b = 2;"),
      );
      expect(codeAnchor).toEqual({ kind: "lines", start: 3, end: 5, quote: "const a = 1;\nconst b = 2;" });

      const csvAnchor = captureCsvRowAnchor(
        root,
        selectionBetween(root.querySelector("#r2")!.firstChild!, root.querySelector("#r4")!.firstChild!, "Alice\nBob"),
      );
      expect(csvAnchor).toEqual({ kind: "csv-rows", start: 2, end: 4, quote: "Alice\nBob" });

      const mdAnchor = captureMarkdownSectionAnchor(
        root,
        selectionBetween(root.querySelector("#md-p")!.firstChild!, root.querySelector("#md-p")!.firstChild!, "Run migration first"),
        "doc.md",
      );
      expect(mdAnchor).toEqual({
        kind: "md-section",
        heading_id: "deploy",
        heading_title: "Deploy",
        quote: "Run migration first",
      });
    } finally {
      root.remove();
    }
  });
});

describe("HtmlRegionOverlay", () => {
  it("captures drag rectangle coords and renders scaled highlight box", () => {
    const onRegionSelected = vi.fn();
    const { rerender } = render(
      <HtmlRegionOverlay
        selecting
        highlightedRegion={null}
        zh
        onCancelSelect={vi.fn()}
        onRegionSelected={onRegionSelected}
      />,
    );
    const overlay = screen.getByTestId("artifact-html-region-overlay");
    vi.spyOn(overlay, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 50,
      width: 500,
      height: 400,
      right: 600,
      bottom: 450,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    } as DOMRect);

    fireEvent.pointerDown(overlay, { button: 0, clientX: 150, clientY: 90, pointerId: 1 });
    fireEvent.pointerMove(overlay, { clientX: 350, clientY: 210, pointerId: 1 });
    fireEvent.pointerUp(overlay, { clientX: 350, clientY: 210, pointerId: 1 });

    expect(onRegionSelected).toHaveBeenCalledWith(
      {
        kind: "html-region",
        x: 50,
        y: 40,
        w: 200,
        h: 120,
        viewport_width: 500,
        viewport_height: 400,
      },
      {
        left: 150,
        top: 90,
        right: 350,
        bottom: 210,
        width: 200,
        height: 120,
      },
    );

    rerender(
      <HtmlRegionOverlay
        selecting={false}
        highlightedRegion={{ kind: "html-region", x: 100, y: 80, w: 200, h: 100, viewport_width: 400, viewport_height: 400 }}
        zh
        onCancelSelect={vi.fn()}
        onRegionSelected={onRegionSelected}
      />,
    );
    const box = screen.getByTestId("artifact-html-region-highlight");
    expect(box.style.left).toBe("25%");
    expect(box.style.top).toBe("20%");
    expect(box.style.width).toBe("50%");
    expect(box.style.height).toBe("25%");
  });
});

describe("AttachmentAnnotationsPanel and ArtifactWorkspaceProvider jump", () => {
  it("lists per-attachment annotations, jumps on click, and posts new annotations into host Thread", async () => {
    const existing = makeAnnotationMessage("ann-1", "Check edge case", { kind: "lines", start: 8, end: 10, quote: "return x;" });
    vi.spyOn(chatApi, "listAttachmentAnnotations").mockResolvedValue({
      thread_root_message_id: "msg-root-thread",
      items: [existing],
    });
    const createSpy = vi.spyOn(chatApi, "createMessage").mockResolvedValue(
      makeAnnotationMessage("ann-2", "Add guard", { kind: "lines", start: 2, end: 2 }),
    );
    createSpy.mockRejectedValueOnce(new Error("timeout"));
    const onJump = vi.fn();
    const onOpenThread = vi.fn();
    const onClearDraft = vi.fn();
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
          draftAnchor={{ kind: "lines", start: 2, end: 2, quote: "const x = 1;" }}
          onClearDraftAnchor={onClearDraft}
          onJumpToAnchor={onJump}
          onOpenHostThread={onOpenThread}
        />
      </QueryClientProvider>,
    );

    const itemBtn = await screen.findByTestId("artifact-annotation-item-ann-1");
    fireEvent.click(itemBtn);
    expect(onJump).toHaveBeenCalledWith(existing.attachment_annotation!.anchor);

    fireEvent.click(screen.getByTestId("artifact-annotations-open-thread"));
    expect(onOpenThread).toHaveBeenCalledWith("msg-root-thread");

    fireEvent.change(screen.getByTestId("artifact-annotation-input"), { target: { value: "Add guard" } });
    fireEvent.click(screen.getByTestId("artifact-annotation-submit"));

    await screen.findByText("timeout");
    fireEvent.click(screen.getByTestId("artifact-annotation-submit"));
    await waitFor(() => expect(createSpy).toHaveBeenCalledTimes(2));
    const key = createSpy.mock.calls[0][0].idempotencyKey;
    expect(key).toBeTruthy();
    expect(createSpy.mock.calls[1][0].idempotencyKey).toBe(key);
    expect(createSpy).toHaveBeenCalledWith({
      conversationId: "conv-1",
      idempotencyKey: key,
      content: "Add guard",
      threadRootMessageId: "msg-root-thread",
      attachmentAnnotation: {
        attachment_message_id: "msg-host",
        attachment_url: "/im/v1/conversations/conv-1/resources/res-1",
        anchor: { kind: "lines", start: 2, end: 2, quote: "const x = 1;" },
      },
    });
    expect(onClearDraft).toHaveBeenCalledTimes(1);
  });

  it("backfills messageId on tab dedup and sets pendingJump via openAttachmentAtAnchor", () => {
    function Harness() {
      const ws = useArtifactWorkspace();
      return (
        <div>
          <span data-testid="active-msg-id">
            {ws.activeTab?.source.kind === "im_attachment" ? ws.activeTab.source.messageId ?? "none" : "none"}
          </span>
          <span data-testid="jump-kind">{ws.pendingJump?.anchor.kind ?? "none"}</span>
          <button
            type="button"
            data-testid="open-without-id"
            onClick={() =>
              ws.openArtifact({
                kind: "im_attachment",
                href: "/im/v1/conversations/conv-1/resources/res-9",
                fileName: "a.ts",
                conversationId: "conv-1",
              })
            }
          />
          <button
            type="button"
            data-testid="jump-with-id"
            onClick={() =>
              ws.openAttachmentAtAnchor(
                {
                  kind: "im_attachment",
                  href: "/im/v1/conversations/conv-1/resources/res-9",
                  fileName: "a.ts",
                  conversationId: "conv-1",
                  messageId: "msg-99",
                },
                { kind: "lines", start: 5, end: 5 },
              )
            }
          />
        </div>
      );
    }

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <Harness />
      </ArtifactWorkspaceProvider>,
    );

    fireEvent.click(screen.getByTestId("open-without-id"));
    expect(screen.getByTestId("active-msg-id").textContent).toBe("none");

    fireEvent.click(screen.getByTestId("jump-with-id"));
    expect(screen.getByTestId("active-msg-id").textContent).toBe("msg-99");
    expect(screen.getByTestId("jump-kind").textContent).toBe("lines");
  });
});
