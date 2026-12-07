import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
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
import {
  groupConversationTasks,
  isConversationTasksEligible,
  readConversationTaskPrefs,
  resolveConversationTasksVisible,
  writeConversationTaskPrefs,
  type ConversationTaskFilter,
} from "./conversation-tasks-prefs";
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

describe("conversation-tasks-prefs", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("isolates persisted desktop open & filter preferences per account", () => {
    writeConversationTaskPrefs("user-a", { desktopOpen: true, filter: "mine" });
    writeConversationTaskPrefs("user-b", { desktopOpen: false, filter: "all" });

    expect(readConversationTaskPrefs("user-a")).toEqual({ desktopOpen: true, filter: "mine" });
    expect(readConversationTaskPrefs("user-b")).toEqual({ desktopOpen: false, filter: "all" });
    expect(readConversationTaskPrefs(null)).toEqual({ desktopOpen: false, filter: "all" });
  });

  it("enforces ordinary conversation eligibility and desktop/mobile rail visibility state machine", () => {
    expect(isConversationTasksEligible({ is_observer: false, external_source: null })).toBe(true);
    expect(isConversationTasksEligible({ is_observer: undefined, external_source: undefined })).toBe(true);
    expect(isConversationTasksEligible({ is_observer: true, external_source: null })).toBe(false);
    expect(isConversationTasksEligible({ is_observer: false, external_source: { kind: "feishu" } })).toBe(false);
    expect(isConversationTasksEligible(null)).toBe(false);

    // Desktop right rail yields to active thread without losing desktopOpen, and restores when thread closes.
    expect(
      resolveConversationTasksVisible({ eligible: true, isMobile: false, mobileOpen: false, desktopOpen: true, hasActiveThread: false }),
    ).toBe(true);
    expect(
      resolveConversationTasksVisible({ eligible: true, isMobile: false, mobileOpen: false, desktopOpen: true, hasActiveThread: true }),
    ).toBe(false);
    expect(
      resolveConversationTasksVisible({ eligible: false, isMobile: false, mobileOpen: false, desktopOpen: true, hasActiveThread: false }),
    ).toBe(false);
    // Mobile ignores desktopOpen and never auto-opens unless mobileOpen is explicitly true.
    expect(
      resolveConversationTasksVisible({ eligible: true, isMobile: true, mobileOpen: false, desktopOpen: true, hasActiveThread: false }),
    ).toBe(false);
    expect(
      resolveConversationTasksVisible({ eligible: true, isMobile: true, mobileOpen: true, desktopOpen: false, hasActiveThread: true }),
    ).toBe(true);
  });

  it("groups tasks in 9-status action priority order and counts only active 5 statuses", () => {
    const items: TaskActivity[] = [
      makeActivity({ graph_id: "g", node_id: "n-done", title: "Done item", status: "done", is_for_me: true }),
      makeActivity({ graph_id: "g", node_id: "n-todo", title: "Todo item", status: "todo", is_for_me: false }),
      makeActivity({ graph_id: "g", node_id: "n-prop", title: "Proposed item", status: "proposed", is_for_me: true }),
      makeActivity({ graph_id: "g", node_id: "n-wait", title: "Waiting item", status: "waiting", is_for_me: true }),
      makeActivity({ graph_id: "g", node_id: "n-back", title: "Backlog item", status: "backlog", is_for_me: true }),
    ];

    const all = groupConversationTasks(items, "all");
    expect(all.allActiveCount).toBe(3);
    expect(all.mineActiveCount).toBe(2);
    expect(all.groups.map(g => g.status)).toEqual(["proposed", "waiting", "todo", "backlog", "done"]);

    const mine = groupConversationTasks(items, "mine");
    expect(mine.allActiveCount).toBe(3);
    expect(mine.mineActiveCount).toBe(2);
    expect(mine.groups.map(g => g.status)).toEqual(["proposed", "waiting", "backlog", "done"]);
  });
});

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

    // Clicking Discuss appends reference into associated thread draft without overwriting existing draft and opens thread.
    const discussBtn = within(dialog).getByRole("button", { name: /Discuss|去聊天讨论/i });
    await userEvent.click(discussBtn);
    expect(openThreadSpy).toHaveBeenCalledWith("msg-thread-1");
    expect(store.get(tKey)?.draft).toContain("Existing thread draft");
    expect(store.get(tKey)?.draft).toContain("/tasks/g-1");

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

  it("notifies revocation once per conversation even across parent rerenders with new callbacks", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(null, { status: 403 })),
    );
    const onRevoked = vi.fn();
    const onClose = vi.fn();

    function RerenderHarness() {
      const [tick, setTick] = useState(0);
      return (
        <div>
          <button type="button" onClick={() => setTick(v => v + 1)}>
            rerender-{tick}
          </button>
          <ConversationTasksPanel
            conversationId="c-revoked"
            mobile
            filter="all"
            onFilterChange={() => {}}
            onClose={() => onClose()}
            onRevoked={() => onRevoked()}
          />
        </div>
      );
    }

    const router = createMemoryRouter(
      [{ path: "/chat/c-revoked", element: <RerenderHarness /> }],
      { initialEntries: ["/chat/c-revoked"] },
    );
    const client = createTestQueryClient({ queries: { gcTime: 0 } });
    render(withDataRouter(client, router));
    await waitFor(() => expect(onRevoked).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "rerender-0" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "rerender-1" })).toBeTruthy());
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("keeps existing task list visible on refresh failure (stale-while-error) and retries cleanly", async () => {
    let calls = 0;
    const item = makeActivity({
      graph_id: "g-stale",
      node_id: "n-keep",
      title: "Keep visible on error",
      status: "doing",
      is_for_me: true,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        if (calls === 2) return new Response("boom", { status: 500 });
        return new Response(JSON.stringify({ items: [item] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }),
    );

    const router = createMemoryRouter(
      [
        {
          path: "/chat/c-stale",
          element: (
            <ConversationTasksPanel
              conversationId="c-stale"
              canCreate
              filter="all"
              onFilterChange={() => {}}
              onClose={() => {}}
            />
          ),
        },
      ],
      { initialEntries: ["/chat/c-stale"] },
    );
    const client = createTestQueryClient({ queries: { gcTime: 0, retry: false } });
    render(withDataRouter(client, router));

    expect(await screen.findByText("Keep visible on error")).toBeTruthy();

    await act(async () => {
      await client.refetchQueries();
    });
    const staleBanner = await screen.findByRole("status");
    expect(screen.getByText("Keep visible on error")).toBeTruthy();

    await userEvent.click(within(staleBanner).getByRole("button"));
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByText("Keep visible on error")).toBeTruthy();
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
