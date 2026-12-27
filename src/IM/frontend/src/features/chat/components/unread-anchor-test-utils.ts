import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { Conversation, Message } from "../chat-types";

export const UNREAD_DIRECT_CONV: Conversation = {
  id: "conv-unread-dm",
  title: "Agent Helper",
  type: "direct",
  direct_kind: "user-agent",
  owner_id: "u-viewer",
  creator_id: "u-viewer",
  participants: [
    { type: "user", id: "u-viewer", user_id: "u-viewer", display_name: "Viewer" },
    { type: "agent", id: "agent-1", user_id: "agent:agent-1", display_name: "Agent Helper" },
  ],
  participant_ids: ["u-viewer", "agent:agent-1"],
  is_pinned: false,
  is_muted: false,
  unread_count: 1,
  main_unread_count: 1,
  unread_thread_count: 0,
  last_message_preview: "Long reply",
  last_message_at: "2026-12-24T10:05:00Z",
  created_at: "2026-12-24T10:00:00Z",
  is_member: true,
  is_observer: false,
  can_write: true,
};

export function makeUnreadTestMessage(
  id: string,
  content: string,
  overrides: Partial<Message> = {},
): Message {
  return {
    id,
    conversation_id: UNREAD_DIRECT_CONV.id,
    sender: { type: "agent", id: "agent-1", display_name: "Agent Helper" },
    sender_user_id: "agent:agent-1",
    sender_type: "agent",
    content,
    attachments: [],
    permission_requests: [],
    delivery_status: "completed",
    created_at: "2026-12-24T10:01:00Z",
    ...overrides,
  };
}

export interface MockLayoutRow {
  id: string;
  top: number;
  height: number;
}

export function installScrollerLayout(
  scroller: HTMLDivElement,
  viewportHeight: number,
  rows: MockLayoutRow[],
  divider?: { id: string; top: number; height: number },
) {
  let scrollTop = 0;
  const maxBottom = Math.max(
    viewportHeight,
    ...rows.map((r) => r.top + r.height),
    divider ? divider.top + divider.height : 0,
  );
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => viewportHeight });
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => maxBottom });
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (v: number) => {
      const maxTop = Math.max(0, maxBottom - viewportHeight);
      scrollTop = Math.max(0, Math.min(maxTop, v));
    },
  });
  scroller.getBoundingClientRect = () =>
    ({
      top: 0,
      bottom: viewportHeight,
      left: 0,
      right: 600,
      width: 600,
      height: viewportHeight,
      x: 0,
      y: 0,
      toJSON() {},
    }) as DOMRect;
  scroller.scrollTo = vi.fn((opts?: ScrollToOptions | number) => {
    if (typeof opts === "object" && opts && typeof opts.top === "number" && opts.behavior === "instant") {
      const maxTop = Math.max(0, maxBottom - viewportHeight);
      scrollTop = Math.max(0, Math.min(maxTop, opts.top));
    }
  }) as unknown as typeof scroller.scrollTo;

  const bindEl = (el: HTMLElement | null, top: number, height: number) => {
    if (!el) return;
    Object.defineProperty(el, "offsetTop", { configurable: true, get: () => top });
    Object.defineProperty(el, "offsetHeight", { configurable: true, get: () => height });
    el.getBoundingClientRect = () =>
      ({
        top: top - scrollTop,
        bottom: top + height - scrollTop,
        left: 0,
        right: 600,
        width: 600,
        height,
        x: 0,
        y: top - scrollTop,
        toJSON() {},
      }) as DOMRect;
  };

  const applyAll = () => {
    if (divider) bindEl(document.getElementById(divider.id), divider.top, divider.height);
    for (const row of rows) {
      bindEl(document.getElementById(row.id), row.top, row.height);
    }
  };
  applyAll();
  return {
    getScrollTop: () => scrollTop,
    setScrollTop: (v: number) => {
      const maxTop = Math.max(0, maxBottom - viewportHeight);
      scrollTop = Math.max(0, Math.min(maxTop, v));
    },
    rebind: applyAll,
  };
}

export async function flushDoubleRaf() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 40));
  });
}
