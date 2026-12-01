import { render } from "@testing-library/react";
import { createMemoryRouter } from "react-router-dom";
import { vi } from "vitest";

import { setLanguage } from "../../i18n";
import { createTestQueryClient, withDataRouter } from "../../test/query-providers";
import { TEST_ACCESS_TOKEN, TEST_AUTH_USER } from "../../test/render-router";
import { useAuthStore } from "../auth/auth-store";
import type { Conversation } from "../chat/chat-types";
import { composerStoreFor } from "../chat/components/composer-draft-store";
import { MessagePane, type MessagePaneProps } from "../chat/components/message-pane";
import type { TaskFocusResponse, TaskGraph, TaskGraphList, TaskNode } from "./task-graphs-api";
import { TaskGraphsPage } from "./task-graphs-page";

const node = (id: string, title: string, container: string | null = "root", overrides: Partial<TaskNode> = {}): TaskNode => ({
  id,
  title,
  last_chat_id: "home",
  last_chat_title: "Startup group",
  container_id: container,
  description: "Purpose",
  mode: "none",
  status: "todo",
  result: "",
  derived_from_id: null,
  selected_candidate_id: null,
  selection_reason: "",
  links: [],
  order: 0,
  created_at: "2026-09-22T01:00:00Z",
  updated_at: "2026-09-22T01:00:00Z",
  updated_by: "Nano",
  ...overrides,
});

export function createTaskGraphScene() {
  setLanguage("en");
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
  useAuthStore.getState().setSession({ access_token: TEST_ACCESS_TOKEN, user: TEST_AUTH_USER });
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });

  const sampleGraph: TaskGraph = {
    schema_version: 2,
    graph_id: "tg-1",
    root_node_id: "root",
    revision: 9,
    relative_url: "/tasks/tg-1",
    created_at: "2026-09-22T01:00:00Z",
    updated_at: "2026-09-22T01:00:00Z",
    updated_by: "Nano",
    nodes: [
      node("root", "Video product", null, { mode: "dag" }),
      node("A", "A Choose direction", "root", { mode: "explore", selected_candidate_id: "Z", selection_reason: "Lower cost" }),
      node("B", "B Implement"),
      node("C", "C Test"),
      node("D", "D Documentation"),
      node("E", "E Launch"),
      node("X", "X Generated video", "A", { status: "done", result: "Too expensive" }),
      node("Y", "Y Templates", "A", { status: "closed", result: "Does not meet the quality target", change_note: "User chose to stop this direction" }),
      node("Z", "Z Hybrid", "A", { derived_from_id: "X", mode: "dag" }),
      node("Z1", "Z1 Prototype", "Z"),
      node("Z2", "Z2 Evaluate", "Z"),
      node("Z3", "Z3 Decide", "Z"),
    ],
    dependencies: [
      { from: "A", to: "B" },
      { from: "B", to: "C" },
      { from: "A", to: "C" },
      { from: "A", to: "D" },
      { from: "C", to: "E" },
      { from: "D", to: "E" },
      { from: "Z1", to: "Z2" },
      { from: "Z2", to: "Z3" },
    ],
  };

  const home: Conversation = {
    id: "home",
    title: "Startup group",
    participants: [],
    participant_ids: [],
    type: "group",
    direct_kind: null,
    owner_id: "user-1",
    creator_id: "user-1",
    can_write: true,
    is_pinned: false,
    is_muted: false,
    unread_count: 0,
    last_message_preview: null,
    last_message_at: null,
    created_at: "2026-01-01",
  };
  const list: TaskGraphList = {
    items: [{ ...sampleGraph, title: "Video product", mode: "dag", status: "todo" }],
    next_cursor: null,
    total: 1,
  };
  // Detail edits leave the original graph used by list and search results intact.
  return { home, sampleGraph, currentGraph: structuredClone(sampleGraph), graphStatus: 200, list };
}

export type TaskGraphScene = ReturnType<typeof createTaskGraphScene>;

export function buildFocusFromList(items: TaskGraphList["items"]): TaskFocusResponse {
  const needs_you = items.filter(item => item.status === "proposed" || item.status === "in_review");
  const stashed = items.filter(item => item.status === "backlog" || item.status === "paused");
  const active = items.filter(item => ["todo", "doing", "waiting"].includes(item.status));
  const goals = items.filter(item => item.mode !== "none" && (!item.node_id || item.node_id === item.root_node_id));
  const completed = items.filter(item => item.status === "done" || item.status === "closed");
  return {
    needs_you,
    stashed,
    active,
    goals,
    completed,
    completed_count: completed.length,
    counts: {
      needs_you: needs_you.length,
      stashed: stashed.length,
      active: active.length,
      goals: goals.length,
      completed: completed.length,
    },
    next_cursors: { needs_you: null, stashed: null, active: null, goals: null, completed: null },
  };
}

export function taskResponse(
  url: string,
  { home, list, currentGraph, graphStatus }: TaskGraphScene,
  options: { nodes: TaskGraphList["items"]; filterListByStatus?: boolean },
): Response {
  if (url.includes("/conversations") && !url.includes("/task-activity")) {
    return Response.json({ items: [home] });
  }
  if (url.includes("/task-graphs/focus")) {
    const query = new URL(url, "http://test").searchParams.get("query")?.toLowerCase();
    const items = query ? list.items.filter(item => item.title.toLowerCase().includes(query)) : list.items;
    return Response.json(buildFocusFromList(items));
  }
  if (url.includes("/task-graphs/nodes")) return Response.json({ items: options.nodes });
  if (url.includes("/task-graphs/")) {
    return new Response(
      JSON.stringify(graphStatus === 200 ? currentGraph : { detail: { code: "read_failed", message: "Unavailable" } }),
      { status: graphStatus },
    );
  }
  if (options.filterListByStatus && url.includes("/task-graphs?")) {
    const statuses = new URL(url, "http://test").searchParams.get("statuses")?.split(",");
    if (statuses) {
      const items = list.items.filter(item => statuses.includes(item.status));
      return Response.json({ ...list, items, total: items.length });
    }
  }
  return new Response(JSON.stringify(list), { status: 200 });
}

export function renderTaskRoutes(
  path: string,
  home: Conversation,
  messagePane: Pick<MessagePaneProps, "messages" | "readingPositions">,
  gcTime: number,
) {
  const client = createTestQueryClient({ queries: { gcTime } });
  const onSend = vi.fn();
  const router = createMemoryRouter(
    [
      { path: "/chat/other", element: <div>Other discussion</div> },
      { path: "/tasks", element: <TaskGraphsPage /> },
      { path: "/tasks/:graphId", element: <TaskGraphsPage /> },
      {
        path: "/chat/home",
        element: (
          <MessagePane
            conversation={home}
            {...messagePane}
            mentionCandidates={[]}
            onSend={onSend}
            selfUserId="user-1"
            composerStore={composerStoreFor("user-1")}
          />
        ),
      },
    ],
    { initialEntries: [path] },
  );
  const result = render(withDataRouter(client, router));
  return { ...result, router, client, onSend };
}
