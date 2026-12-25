import { describe, expect, it } from "vitest";
import type { Message } from "../chat-types";
import { extractStreamImages, findClickedImageIndex } from "./stream-images";

function msg(partial: Partial<Message> & { id: string }): Message {
  return {
    conversation_id: "conv_1",
    sender: { id: "u1", type: "user", display_name: "Alice" },
    content: "",
    created_at: "2026-12-24T00:00:00Z",
    ...partial,
  } as Message;
}

describe("stream-images extraction", () => {
  it("extracts raster images in reading order across messages and multi-image messages, skipping Excel/PDF/video", () => {
    const messages: Message[] = [
      msg({
        id: "m1",
        attachments: [
          {
            url: "/im/v1/conversations/conv_1/attachments/img_a",
            file_name: "north.png",
            content_type: "image/png",
          },
        ],
      }),
      msg({
        id: "m2",
        attachments: [
          {
            url: "/im/v1/conversations/conv_1/attachments/sheet_1",
            file_name: "report.xlsx",
            content_type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          },
          {
            url: "/im/v1/conversations/conv_1/attachments/clip_1",
            file_name: "demo.mp4",
            content_type: "video/mp4",
          },
        ],
      }),
      msg({
        id: "m3",
        attachments: [
          {
            url: "/im/v1/conversations/conv_1/attachments/img_b",
            file_name: "south.png",
            content_type: "image/png",
          },
          {
            url: "/im/v1/conversations/conv_1/attachments/img_c",
            file_name: "east.jpg",
            content_type: "image/jpeg",
          },
        ],
      }),
    ];

    const items = extractStreamImages(messages, "conv_1");
    expect(items.map((i) => i.fileName)).toEqual(["north.png", "south.png", "east.jpg"]);
    expect(items.map((i) => i.messageId)).toEqual(["m1", "m3", "m3"]);
  });

  it("extracts protected inline markdown images from markdown-rendered messages without duplicating attachments or scanning plain human text / code blocks", () => {
    const messages: Message[] = [
      msg({
        id: "m1",
        sender: { id: "a1", type: "agent", display_name: "Agent" },
        content:
          "![dup](/im/v1/conversations/conv_1/attachments/img_a) ![md](/im/v1/conversations/conv_1/images/md_1) ![ext](https://evil.example/a.png)\n```md\n![code](/im/v1/conversations/conv_1/images/in_code)\n```",
        attachments: [
          {
            url: "/im/v1/conversations/conv_1/attachments/img_a",
            file_name: "a.png",
            content_type: "image/png",
          },
        ],
      }),
      msg({
        id: "m2",
        sender: { id: "u1", type: "user", display_name: "Alice" },
        content: "![plain](/im/v1/conversations/conv_1/images/plain_human_text)",
      }),
    ];
    const items = extractStreamImages(messages, "conv_1");
    expect(items).toEqual([
      { url: "/im/v1/conversations/conv_1/attachments/img_a", fileName: "a.png", messageId: "m1" },
      { url: "/im/v1/conversations/conv_1/images/md_1", fileName: "md", messageId: "m1" },
    ]);
  });

  it("matches exact messageId when the same image URL appears in multiple messages", () => {
    const items = [
      { url: "/im/v1/conversations/conv_1/attachments/same", fileName: "a.png", messageId: "m1" },
      { url: "/im/v1/conversations/conv_1/attachments/same", fileName: "a.png", messageId: "m5" },
    ];
    expect(findClickedImageIndex(items, "/im/v1/conversations/conv_1/attachments/same", "m5")).toBe(1);
    expect(findClickedImageIndex(items, "/im/v1/conversations/conv_1/attachments/same", "m1")).toBe(0);
  });
});
