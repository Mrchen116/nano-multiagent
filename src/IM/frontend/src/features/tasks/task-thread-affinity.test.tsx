import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLanguage } from "../../i18n";
import { createTestQueryClient, withDataRouter } from "../../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../test/render-router";
import { useAuthStore } from "../auth/auth-store";
import {
  composerStoreFor,
  resetComposerStores,
  threadDraftKey,
} from "../chat/components/composer-draft-store";
import type { TaskFocusResponse, TaskGraph, TaskGraphSummary, TaskNode } from "./task-graphs-api";
import { taskChatPath } from "./task-graphs-api";
import { TaskGraphsPage } from "./task-graphs-page";

const makeSummary = (overrides: Partial<TaskGraphSummary>): TaskGraphSummary => ({
  graph_id: "tg-1",
  root_node_id: "root",
  node_id: "root",
  revision: 3,
  updated_at: "2026-12-06T00:00:00Z",
  updated_by: "pa-1",
  relative_url: "/tasks/tg-1",
  title: "Thread task",
  description: "Background",
  mode: "none",
  status: "waiting",
  can_edit: true,
  conversation: {
    id: "conv-1",
    title: "Zen DM",
    visibility: "private",
    dissolved_at: null,
    is_member: true,
    can_write: true,
  },
  ...overrides,
});

const makeNode = (id: string, title: string, overrides: Partial<TaskNode> = {}): TaskNode => ({
  id,
  container_id: null,
  title,
  description: "Details",
  mode: "dag",
  status: "doing",
  result: "",
  derived_from_id: null,
  selected_candidate_id: null,
  selection_reason: "",
  links: [],
  order: 0,
  created_at: "2026-12-06T00:00:00Z",
  updated_at: "2026-12-06T00:00:00Z",
  updated_by: "pa-1",
  last_chat_id: "conv-1",
  last_chat_title: "Zen DM",
  can_edit: true,
  ...overrides,
});

describe("Web task thread affinity navigation & drafts", () => {
  let focusPayload: TaskFocusResponse;
  let graphPayload: TaskGraph;

  beforeEach(() => {
    setLanguage("zh");
    resetComposerStores();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    useAuthStore.getState().setSession({ access_token: TEST_ACCESS_TOKEN, user: TEST_AUTH_USER });

    focusPayload = {
      needs_you: [],
      stashed: [],
      active: [
        makeSummary({
          graph_id: "tg-threaded",
          node_id: "n-threaded",
          root_node_id: "n-threaded",
          title: "Waiting in thread",
          thread_root_id: "msg-root-42",
          wait: { reason: "Please confirm in thread", asked_user_id: "user-1" },
        }),
        makeSummary({
          graph_id: "tg-plain",
          node_id: "n-plain",
          root_node_id: "n-plain",
          title: "Waiting in main",
          thread_root_id: null,
          wait: { reason: "Please confirm in main", asked_user_id: "user-1" },
        }),
      ],
      goals: [],
      completed_count: 0,
      counts: { needs_you: 0, stashed: 0, active: 2, goals: 0, completed: 0 },
      next_cursors: { needs_you: null, stashed: null, active: null, goals: null, completed: null },
    };

    graphPayload = {
      schema_version: 2,
      graph_id: "tg-threaded",
      root_node_id: "root",
      revision: 3,
      relative_url: "/tasks/tg-threaded",
      created_at: "2026-12-06T00:00:00Z",
      updated_at: "2026-12-06T00:00:00Z",
      updated_by: "pa-1",
      thread_root_id: "msg-root-42",
      conversation: {
        id: "conv-1",
        title: "Zen DM",
        visibility: "private",
        dissolved_at: null,
        is_member: true,
        can_write: true,
      },
      nodes: [
        makeNode("root", "Thread root goal", { last_chat_id: "conv-1" }),
        makeNode("child-other", "Cross-chat child", {
          container_id: "root",
          mode: "none",
          last_chat_id: "conv-other",
          last_chat_title: "Other Group",
        }),
      ],
      dependencies: [],
    };

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/im/v1/task-graphs/focus")) {
          return new Response(JSON.stringify(focusPayload), { status: 200 });
        }
        if (url.includes("/im/v1/task-graphs/tg-threaded")) {
          return new Response(JSON.stringify(graphPayload), { status: 200 });
        }
        if (url.includes("/im/v1/conversations")) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        if (url.includes("/im/v1/contacts")) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetComposerStores();
  });

  it("formats taskChatPath with ?thread= only when threadRootId is present", () => {
    expect(taskChatPath("conv-1", "msg-root-42")).toBe("/chat/conv-1?thread=msg-root-42");
    expect(taskChatPath("conv-1", null)).toBe("/chat/conv-1");
    expect(taskChatPath("conv-1")).toBe("/chat/conv-1");
  });

  it("navigates waiting focus cards to ?thread=<root> when associated and plain /chat/<id> when unassociated", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient({ queries: { gcTime: 0 } });
    const router = createMemoryRouter(
      [
        { path: "/tasks", element: <TaskGraphsPage /> },
        { path: "/chat/:conversationId", element: <div>Chat target</div> },
      ],
      { initialEntries: ["/tasks"] },
    );
    render(withDataRouter(client, router));

    const buttons = await screen.findAllByRole("button", { name: "回聊天答复" });
    expect(buttons).toHaveLength(2);
    await user.click(buttons[0]);
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/chat/conv-1");
      expect(router.state.location.search).toBe("?thread=msg-root-42");
    });

    // Now test the second (unassociated) waiting card
    const router2 = createMemoryRouter(
      [
        { path: "/tasks", element: <TaskGraphsPage /> },
        { path: "/chat/:conversationId", element: <div>Chat target</div> },
      ],
      { initialEntries: ["/tasks"] },
    );
    render(withDataRouter(createTestQueryClient({ queries: { gcTime: 0 } }), router2));
    const buttons2 = await screen.findAllByRole("button", { name: "回聊天答复" });
    await user.click(buttons2[1]);
    await waitFor(() => {
      expect(router2.state.location.pathname).toBe("/chat/conv-1");
      expect(router2.state.location.search).toBe("");
    });
  });

  it("writes reference draft to threadDraftKey and opens ?thread= for owning chat, but skips thread_root_id for another chat", async () => {
    const user = userEvent.setup();
    const client = createTestQueryClient({ queries: { gcTime: 0 } });
    const router = createMemoryRouter(
      [
        { path: "/tasks/:graphId", element: <TaskGraphsPage /> },
        { path: "/chat/:conversationId", element: <div>Chat target</div> },
      ],
      { initialEntries: ["/tasks/tg-threaded?node=root"] },
    );
    render(withDataRouter(client, router));

    // Panorama conversation link should point to ?thread=msg-root-42
    const chatLink = await screen.findByRole("link", { name: /Zen DM/ });
    expect(chatLink.getAttribute("href")).toBe("/chat/conv-1?thread=msg-root-42");

    // Clicking "去聊天讨论" on root node (same conversation) writes to threadDraftKey and navigates to ?thread=
    await user.click(screen.getByRole("button", { name: "去聊天讨论" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/chat/conv-1");
      expect(router.state.location.search).toBe("?thread=msg-root-42");
    });
    const store = composerStoreFor(TEST_AUTH_USER.id);
    const threadSnap = store.get(threadDraftKey("conv-1", "msg-root-42"));
    const expectedToken = "\u2003\u2060任务 · Thread root goal";
    expect(threadSnap?.draft).toBe(expectedToken);
    expect(threadSnap?.draftTaskLinks).toEqual([
      { label: expectedToken, title: "Thread root goal", url: "/tasks/tg-threaded?scope=root&node=root", start: 0, end: expectedToken.length },
    ]);
    expect(store.get("conv-1")?.draft ?? "").toBe("");

    // Now test child node whose last_chat_id !== graph.conversation.id: MUST NOT append thread_root_id
    resetComposerStores();
    const router2 = createMemoryRouter(
      [
        { path: "/tasks/:graphId", element: <TaskGraphsPage /> },
        { path: "/chat/:conversationId", element: <div>Chat target</div> },
      ],
      { initialEntries: ["/tasks/tg-threaded?node=child-other"] },
    );
    render(withDataRouter(createTestQueryClient({ queries: { gcTime: 0 } }), router2));
    const discussBtn = await screen.findByRole("button", { name: "去聊天讨论" });
    await user.click(discussBtn);
    await waitFor(() => {
      expect(router2.state.location.pathname).toBe("/chat/conv-other");
      expect(router2.state.location.search).toBe("");
    });
    const store2 = composerStoreFor(TEST_AUTH_USER.id);
    expect(store2.get("conv-other")?.draft ?? "").toContain("Cross-chat child");
    expect(store2.get(threadDraftKey("conv-other", "msg-root-42"))?.draft ?? "").toBe("");
  });
});
