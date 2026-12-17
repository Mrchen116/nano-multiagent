import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";

import { useAuthStore } from "../auth/auth-store";
import {
  composerStoreFor,
  EMPTY_COMPOSER_SNAPSHOT,
  threadDraftKey,
  writeComposerSnapshot,
} from "../chat/components/composer-draft-store";
import { createTestQueryClient, withDataRouter } from "../../test/query-providers";
import { ConversationTasksPanel } from "./conversation-tasks-panel";
import type { ConversationTaskFilter } from "./conversation-tasks-prefs";
import type { TaskActivity, TaskGraph } from "./task-graphs-api";
import { useState } from "react";

function makeActivity(overrides: Partial<TaskActivity> & Pick<TaskActivity, "graph_id" | "node_id" | "title" | "status">): TaskActivity {
  return {
    root_node_id: overrides.root_node_id ?? overrides.node_id,
    scope_id: overrides.scope_id ?? null,
    root_title: overrides.root_title ?? overrides.title,
    updated_at: overrides.updated_at ?? "2026-12-07T10:00:00Z",
    is_for_me: overrides.is_for_me ?? false,
    is_cross_chat: overrides.is_cross_chat ?? false,
    is_goal_graph: overrides.is_goal_graph ?? false,
    child_count: overrides.child_count ?? 0,
    ...overrides,
  };
}

function makeGraph(overrides: Partial<TaskGraph> = {}): TaskGraph {
  return {
    schema_version: 2,
    graph_id: "g-1",
    root_node_id: "n-root",
    revision: 3,
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-07T10:00:00Z",
    updated_by: "u-1",
    relative_url: "/tasks/g-1",
    conversation_id: "c-dm",
    thread_root_id: "msg-thread-1",
    conversation: {
      id: "c-dm",
      title: "PA Chat",
      visibility: "private",
      dissolved_at: null,
      is_member: true,
      can_write: true,
    },
    nodes: [
      {
        id: "n-root",
        container_id: null,
        title: "Ship Q4 launch",
        description: "Coordinate release and announce",
        mode: "dag",
        status: "doing",
        result: "",
        derived_from_id: null,
        selected_candidate_id: null,
        selection_reason: "",
        links: [],
        order: 0,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-07T10:00:00Z",
        updated_by: "u-1",
        created_by: { type: "user", id: "u-1", display_name: "Alice" },
        assignee: { type: "user", id: "u-1", display_name: "Alice" },
        last_chat_id: null,
        last_chat_title: null,
        can_edit: true,
        can_delete: true,
        can_claim: true,
      },
      {
        id: "n-prop",
        container_id: "n-root",
        title: "Approve launch email",
        description: "Send to beta users once approved",
        mode: "none",
        status: "proposed",
        proposed_for_user_id: "u-1",
        result: "",
        derived_from_id: null,
        selected_candidate_id: null,
        selection_reason: "",
        links: [],
        order: 1,
        created_at: "2026-12-01T00:00:00Z",
        updated_at: "2026-12-07T10:05:00Z",
        updated_by: "a-1",
        created_by: { type: "agent", id: "a-1", display_name: "PA" },
        assignee: { type: "agent", id: "a-1", display_name: "PA" },
        last_chat_id: null,
        last_chat_title: null,
        can_edit: true,
        can_delete: true,
        can_claim: true,
      },
    ],
    dependencies: [],
    ...overrides,
  };
}

describe("ConversationTasksPanel", () => {
  beforeEach(() => {
    useAuthStore.setState({
      user: { id: "u-1", username: "alice", display_name: "Alice", role: "member", company_status: "active" } as any,
      accessToken: "tok",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders action-priority groups, folds inactive lanes, approves in-place with conversation_id, appends draft without overwriting, and opens panorama with return_chat", async () => {
    const applyBodies: any[] = [];
    const graph = makeGraph();
    const activityItems: TaskActivity[] = [
      makeActivity({
        graph_id: "g-1",
        node_id: "n-prop",
        root_node_id: "n-root",
        scope_id: "n-root",
        title: "Approve launch email",
        root_title: "Ship Q4 launch",
        description: "Send to beta users once approved",
        status: "proposed",
        is_for_me: true,
        assignee: { type: "agent", id: "a-1", display_name: "PA" },
      }),
      makeActivity({
        graph_id: "g-1",
        node_id: "n-root",
        root_node_id: "n-root",
        scope_id: null,
        title: "Ship Q4 launch",
        root_title: "Ship Q4 launch",
        status: "doing",
        is_for_me: true,
        is_goal_graph: true,
        child_count: 1,
        direct_counts: { done: 0, total: 1 },
      }),
      makeActivity({
        graph_id: "g-2",
        node_id: "n-done",
        title: "Archive old notes",
        status: "done",
        is_for_me: false,
      }),
    ];

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/task-activity")) {
          return new Response(JSON.stringify({ items: activityItems }), { status: 200 });
        }
        if (url.includes("/im/v1/task-graphs/g-1/apply")) {
          applyBodies.push(JSON.parse(String(init?.body ?? "{}")));
          return new Response(
            JSON.stringify({ ...graph, revision: 4, changed_ids: ["n-prop"], client_refs: {} }),
            { status: 200 },
          );
        }
        if (url.includes("/im/v1/task-graphs/g-1")) {
          return new Response(JSON.stringify(graph), { status: 200 });
        }
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      }),
    );

    const openThreadSpy = vi.fn();
    const store = composerStoreFor("u-1");
    const tKey = threadDraftKey("c-dm", "msg-thread-1");
    writeComposerSnapshot(store, tKey, { ...EMPTY_COMPOSER_SNAPSHOT, draft: "Existing thread draft" });

    function Harness() {
      const [filter, setFilter] = useState<ConversationTaskFilter>("all");
      return (
        <ConversationTasksPanel
          conversationId="c-dm"
          canCreate
          filter={filter}
          onFilterChange={setFilter}
          onClose={() => {}}
          onOpenThread={openThreadSpy}
        />
      );
    }

    const router = createMemoryRouter(
      [
        { path: "/chat/c-dm", element: <Harness /> },
        { path: "/tasks/:graphId", element: <div data-testid="panorama-page">Panorama</div> },
      ],
      { initialEntries: ["/chat/c-dm"] },
    );
    const client = createTestQueryClient({ queries: { gcTime: 0 } });
    render(withDataRouter(client, router));

    // Active groups expanded; done group collapsed by default; active counts = 2 / 2.
    expect(await screen.findByText("Approve launch email")).toBeTruthy();
    expect(screen.getByTestId("conversation-tasks-count-all").textContent).toBe("2");
    expect(screen.getByTestId("conversation-tasks-count-mine").textContent).toBe("2");
    expect(screen.queryByText("Archive old notes")).toBeNull();

    // Expanding Done reveals the folded item.
    const doneGroup = screen.getByTestId("conversation-tasks-group-done");
    await userEvent.click(within(doneGroup).getByRole("button"));
    expect(screen.getByText("Archive old notes")).toBeTruthy();

    // Clicking proposed task opens non-modal docked detail inside the right rail (no backdrop overlay blocking chat).
    await userEvent.click(screen.getByText("Approve launch email"));
    expect(router.state.location.pathname).toBe("/chat/c-dm");
    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    expect(document.querySelector(".tasks-dialog-overlay")).toBeNull();
    expect(screen.getByTestId("conversation-tasks-detail-back")).toBeTruthy();

    // In-place approve forwards writable conversation_id to preserve last_chat_id.
    const approveBtn = within(dialog).getByRole("button", { name: /Approve|批准/i });
    await userEvent.click(approveBtn);
    await waitFor(() => expect(applyBodies.length).toBe(1));
    expect(applyBodies[0].conversation_id).toBe("c-dm");

    // Clicking Discuss appends a structured clickable inline task tag into associated thread draft without raw Markdown.
    const discussBtn = within(dialog).getByRole("button", { name: /Discuss|去聊天讨论/i });
    await userEvent.click(discussBtn);
    expect(openThreadSpy).toHaveBeenCalledWith("msg-thread-1");
    const expectedToken = "\u2003\u2060Task · Approve launch email";
    expect(store.get(tKey)?.draft).toBe(`Existing thread draft\n\n${expectedToken}`);
    expect(store.get(tKey)?.draftTaskLinks).toEqual([
      {
        label: expectedToken,
        title: "Approve launch email",
        url: "/tasks/g-1?scope=n-root&node=n-prop",
        start: 23,
        end: 23 + expectedToken.length,
      },
    ]);

    // Re-open root goal, verify back button returns to list cleanly, then open and enter panorama with return_chat=c-dm.
    await userEvent.click(screen.getByText("Ship Q4 launch"));
    const rootDialog = await screen.findByRole("dialog");
    expect(document.querySelector(".tasks-dialog-overlay")).toBeNull();
    await userEvent.click(screen.getByTestId("conversation-tasks-detail-back"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByText("Ship Q4 launch"));
    const reopenedRootDialog = await screen.findByRole("dialog");
    await userEvent.click(within(reopenedRootDialog).getByRole("button", { name: /Enter subgraph|进入子图/i }));
    await waitFor(() => expect(router.state.location.pathname).toBe("/tasks/g-1"));
    expect(router.state.location.search).toContain("return_chat=c-dm");
  });

  it("forwards actionConversationId when expanding a paused single card into a goal graph", async () => {
    const applyBodies: Array<Record<string, unknown>> = [];
    const pausedItem = makeActivity({
      graph_id: "g-paused",
      root_node_id: "n-root",
      node_id: "n-root",
      title: "Paused single card",
      status: "paused",
      is_for_me: true,
    });
    const pausedGraph = makeGraph({
      graph_id: "g-paused",
      conversation_id: "c-expand",
      conversation: {
        id: "c-expand",
        title: "Alpha",
        visibility: "private",
        dissolved_at: null,
        is_member: true,
        can_write: true,
      },
      nodes: [
        {
          id: "n-root",
          container_id: null,
          title: "Paused single card",
          description: "Paused work",
          mode: "none",
          status: "paused",
          result: "",
          derived_from_id: null,
          selected_candidate_id: null,
          selection_reason: "",
          links: [],
          order: 0,
          created_at: "2026-12-01T00:00:00Z",
          updated_at: "2026-12-07T10:00:00Z",
          updated_by: "u-1",
          created_by: { type: "user", id: "u-1", display_name: "Alice" },
          assignee: { type: "user", id: "u-1", display_name: "Alice" },
          last_chat_id: null,
          last_chat_title: null,
          can_edit: true,
          can_claim: true,
          can_delete: true,
        },
      ],
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.includes("/task-activity")) {
          return new Response(JSON.stringify({ items: [pausedItem] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.includes("/im/v1/task-graphs/g-paused/apply") && init?.method === "POST") {
          applyBodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
          return new Response(
            JSON.stringify({ ...pausedGraph, revision: 4, changed_ids: ["n-root"], client_refs: {} }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/im/v1/task-graphs/g-paused")) {
          return new Response(JSON.stringify(pausedGraph), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const router = createMemoryRouter(
      [
        {
          path: "/chat/c-expand",
          element: (
            <ConversationTasksPanel
              conversationId="c-expand"
              canCreate
              filter="all"
              onFilterChange={() => {}}
              onClose={() => {}}
            />
          ),
        },
        { path: "/tasks/:graphId", element: <div data-testid="panorama-page">Panorama</div> },
      ],
      { initialEntries: ["/chat/c-expand"] },
    );
    const client = createTestQueryClient({ queries: { gcTime: 0 } });
    render(withDataRouter(client, router));

    const pausedGroup = await screen.findByTestId("conversation-tasks-group-paused");
    await userEvent.click(within(pausedGroup).getByRole("button"));
    await userEvent.click(screen.getByText("Paused single card"));
    const dialog = await screen.findByRole("dialog");
    await userEvent.click(within(dialog).getByRole("button", { name: /Expand into goal graph|拆成多步目标图|展开为目标图/i }));
    await waitFor(() => expect(applyBodies.length).toBe(1));
    expect(applyBodies[0].conversation_id).toBe("c-expand");
  });
});
