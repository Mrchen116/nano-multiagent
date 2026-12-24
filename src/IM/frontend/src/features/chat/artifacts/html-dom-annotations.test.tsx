import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as chatApi from "../chat-api";
import type { AttachmentAnnotationAnchor, Message } from "../chat-types";
import {
  MAX_ANNOTATION_JSON_BYTES,
  anchorQuoteText,
  anchorsOverlapSpot,
  enforceAnnotationAnchorByteBudget,
  formatAnchorBadgeLabel,
  serializeAnnotationAnchorKey,
} from "./attachment-annotations";
import { AttachmentAnnotationsPanel } from "./attachment-annotations-panel";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("html-dom helpers, duplicate-quote disambiguation, and orphaned badges", () => {
  it("formats html-dom badges, distinguishes repeated md-section/pdf-page quotes, and keeps byte payload under 4096 bytes", () => {
    const htmlDom: AttachmentAnnotationAnchor = {
      kind: "html-dom",
      target_kind: "element",
      css_selector: "#pane-main > .bubble:nth-of-type(2)",
      label: "div.bubble 本周上线清单",
      quote: "本周上线清单（含 iOS 回归）",
    };
    expect(formatAnchorBadgeLabel(htmlDom, true)).toBe("div.bubble 本周上线清单");
    expect(anchorQuoteText(htmlDom)).toBe("本周上线清单（含 iOS 回归）");

    // Repeated identical phrase at two distinct positions in the same Markdown heading must not collide
    const mdFirst: AttachmentAnnotationAnchor = {
      kind: "md-section",
      heading_id: "notes",
      heading_title: "Notes",
      quote: "latency budget",
      prefix: "first ",
      text_start: 10,
      text_end: 24,
    };
    const mdSecond: AttachmentAnnotationAnchor = {
      kind: "md-section",
      heading_id: "notes",
      heading_title: "Notes",
      quote: "latency budget",
      prefix: "second ",
      text_start: 80,
      text_end: 94,
    };
    expect(serializeAnnotationAnchorKey(mdFirst)).not.toBe(serializeAnnotationAnchorKey(mdSecond));
    expect(anchorsOverlapSpot(mdFirst, mdSecond)).toBe(false);

    // PDF page-level annotation vs PDF text-quote annotation on the same page must not collide
    const pdfPageOnly: AttachmentAnnotationAnchor = { kind: "pdf-page", page: 2 };
    const pdfQuoted: AttachmentAnnotationAnchor = {
      kind: "pdf-page",
      page: 2,
      quote: "opaque origin",
      text_start: 40,
      text_end: 53,
    };
    expect(anchorsOverlapSpot(pdfPageOnly, pdfQuoted)).toBe(false);

    // Oversized CJK html-dom anchor is trimmed safely under MAX_ANNOTATION_JSON_BYTES without corrupting CSS selector syntax
    const oversized: AttachmentAnnotationAnchor = {
      kind: "html-dom",
      target_kind: "element",
      css_selector: Array.from({ length: 24 }, (_, idx) => `div.level-${idx}-长容器`).join(" > "),
      quote: "中文摘录".repeat(100),
      prefix: "前文".repeat(30),
      suffix: "后文".repeat(30),
      label: "标签".repeat(50),
    };
    const envelope = {
      attachment_message_id: "msg_1234567890",
      attachment_url: "/im/v1/conversations/c1/attachments/a1",
      file_name: "prototype.html",
    };
    const budgeted = enforceAnnotationAnchorByteBudget(oversized, envelope);
    const bytes = new TextEncoder().encode(JSON.stringify({ ...envelope, anchor: budgeted })).length;
    expect(bytes).toBeLessThanOrEqual(MAX_ANNOTATION_JSON_BYTES);
    expect(budgeted.kind).toBe("html-dom");
    if (budgeted.kind === "html-dom" && budgeted.css_selector) {
      expect(budgeted.css_selector.startsWith(">")).toBe(false);
    }
  });

  it("renders an orphaned badge on HTML annotations unmatched in the active tab view", async () => {
    const htmlMsg: Message = {
      id: "ann-html-1",
      conversation_id: "conv-1",
      thread_root_message_id: "msg-host",
      sender: { type: "user", id: "u-1", display_name: "J" },
      sender_user_id: "u-1",
      sender_type: "user",
      content: "没必要高亮。",
      attachments: [],
      delivery_status: "completed",
      created_at: "2026-12-24T09:40:00Z",
      permission_requests: [],
      attachment_annotation: {
        attachment_message_id: "msg-host",
        attachment_url: "/im/v1/conversations/conv-1/attachments/proto",
        file_name: "prototype.html",
        anchor: {
          kind: "html-dom",
          target_kind: "element",
          css_selector: "#pane-main > .bubble",
          label: "div.bubble 本周上线清单",
          quote: "本周上线清单（含 iOS 回归）",
        },
      },
    };
    vi.spyOn(chatApi, "listAttachmentAnnotations").mockResolvedValue({
      thread_root_message_id: "msg-host",
      items: [htmlMsg],
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={qc}>
        <AttachmentAnnotationsPanel
          conversationId="conv-1"
          messageId="msg-host"
          attachmentUrl="/im/v1/conversations/conv-1/attachments/proto"
          canWrite
          zh
          expanded
          draftAnchor={null}
          orphanedAnnotationIds={new Set(["posted-ann-html-1"])}
          onClearDraftAnchor={vi.fn()}
          onJumpToAnchor={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const badge = await screen.findByTestId("artifact-annotation-orphaned-ann-html-1");
    expect(badge.textContent).toBe("当前视图未匹配");
  });
});
