import { taskReceipt } from '../../test/task-receipt';
import { createTestQueryClient, withDataRouter } from "../../test/query-providers";
import { completedMessage } from "../../test/chat-records";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  composerStoreFor,
  readingPositionStoreFor,
  writeComposerSnapshot,
  EMPTY_COMPOSER_SNAPSHOT,
} from "../chat/components/composer-draft-store";
import { readComposerSnapshot } from "../chat/components/composer-test-helpers";
import type { Message } from "../chat/chat-types";
import { TaskGraphsPage } from "./task-graphs-page";
import { layoutTaskScope } from "./task-graph-layout";
import {
  buildFocusFromList,
  createTaskGraphScene,
  renderTaskRoutes,
  taskResponse,
  type TaskGraphScene,
} from "./task-graph-fixture";

let scene: TaskGraphScene;
let fetchMock: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;

function renderTasks(path: string, messages: Message[] = [], gcTime = 0) {
  return renderTaskRoutes(path, scene.home, { messages, readingPositions: readingPositionStoreFor("user-1") }, gcTime);
}

beforeEach(() => {
  scene = createTaskGraphScene();
  fetchMock = vi.fn(async (url: string) => taskResponse(url, scene, {
    nodes: [{ ...scene.sampleGraph, node_id: "C", scope_id: "root", title: "C Test", mode: "none", status: "todo" }],
  }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("panorama, focus pagination, and chat return context", () => {
  it("retains old records with a stale warning but removes protected cached content after access is revoked", async () => {
    const { client } = renderTasks("/tasks/tg-1?scope=root");
    await screen.findByRole("button", { name: "View A Choose direction" });
    scene.graphStatus = 503;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("previously loaded graph");
    expect(screen.getByRole("button", { name: "View A Choose direction" })).toBeInTheDocument();
    scene.graphStatus = 404;
    await userEvent.click(within(screen.getByRole("alert")).getByRole("button", { name: "Refresh" }));
    await screen.findByRole("heading", { name: "This task does not exist or you no longer have access." });
    expect(screen.queryByText("Video product")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "View A Choose direction" })).not.toBeInTheDocument();
    expect(client.getQueriesData({ queryKey: ["task-graphs"] }).every(([, value]) => value === null)).toBe(true);
  });

  it("opens an Agent task link and returns a reference while preserving the full composer without sending", async () => {
    const pending = [{ url: "/im/uploads/design.pdf", file_name: "design.pdf", content_type: "application/pdf" }];
    writeComposerSnapshot(composerStoreFor("user-1"), "home", {
      draft: "@Nano Please check",
      draftMentions: [{ label: "@Nano", type: "agent", target_id: "nano" }],
      pending,
      slashDismissed: true,
    });
    const { router, onSend } = renderTasks("/chat/home", [
      completedMessage({
        id: "saved-plan",
        conversation_id: "home",
        sender: { type: "agent", id: "nano", display_name: "Nano" },
        content: `[Saved plan](${window.location.origin}/tasks/tg-1?scope=A&node=Z)`,
      }),
    ]);
    await userEvent.click(screen.getByRole("link", { name: "Saved plan" }));
    await screen.findByRole("button", { name: "Discuss this task in chat" });
    await userEvent.click(screen.getByRole("button", { name: "Discuss this task in chat" }));
    expect(router.state.location.pathname).toBe("/chat/home");
    const expectedToken = "\u2003\u2060Task · Z Hybrid";
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe(`@Nano Please check\n\n${expectedToken}`);
    expect(screen.getByText("design.pdf")).toBeInTheDocument();
    expect(composerStoreFor("user-1").get("home")?.draftMentions).toEqual([{ label: "@Nano", type: "agent", target_id: "nano", start: 0, end: 5 }]);
    expect(composerStoreFor("user-1").get("home")?.draftTaskLinks).toEqual([
      { label: expectedToken, title: "Z Hybrid", url: "/tasks/tg-1?scope=A&node=Z", start: 20, end: 20 + expectedToken.length },
    ]);
    expect(document.querySelector(".chat-composer-task-link")).toHaveTextContent("Task · Z Hybrid");
    expect(document.querySelector(".chat-composer-task-link-title")).toHaveTextContent("Z Hybrid");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("keeps a task reference added while an earlier optimistic send is awaiting confirmation", async () => {
    const store = composerStoreFor("user-1");
    writeComposerSnapshot(store, "home", { ...EMPTY_COMPOSER_SNAPSHOT, draft: "Discuss" });
    const { router, onSend } = renderTasks("/chat/home");
    let confirm!: () => void;
    onSend.mockImplementation(() => new Promise<void>(resolve => { confirm = resolve; }));
    fireEvent.submit(screen.getByRole("textbox").closest("form")!);
    // 0ms optimistic send clears the composer immediately while keeping the send in flight.
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe("");
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await act(() => router.navigate("/tasks/tg-1?scope=A&node=Z"));
    await userEvent.click(await screen.findByRole("button", { name: "Discuss this task in chat" }));
    await act(async () => { confirm(); });
    await waitFor(() => {
      const textbox = screen.getByRole("textbox");
      expect(textbox).not.toHaveAttribute("aria-disabled", "true");
      expect(textbox).toHaveAttribute("contenteditable", "true");
    });
    const expectedToken = "\u2003\u2060Task · Z Hybrid";
    expect(readComposerSnapshot(screen.getByRole("textbox")).draft).toBe(expectedToken);
    expect(composerStoreFor("user-1").get("home")?.draftTaskLinks).toEqual([
      { label: expectedToken, title: "Z Hybrid", url: "/tasks/tg-1?scope=A&node=Z", start: 0, end: expectedToken.length },
    ]);
  });

  it("restores a mobile nested deep link, closes detail without moving canvas, and rejects invalid scopes", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const { router, unmount } = renderTasks("/tasks/tg-1?scope=Z&node=Z2");
    const dialog = await screen.findByRole("dialog", { name: "Node details" });
    expect(within(dialog).getByRole("heading", { name: "Z2 Evaluate" })).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: "Internal structure" }));
    const scroll = screen.getByLabelText("Task graph canvas, scroll to explore");
    scroll.scrollLeft = 112;
    await userEvent.click(screen.getByRole("button", { name: "View Z2 Evaluate" }));
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(router.state.location.search).toBe("?scope=Z");
    expect(scroll.scrollLeft).toBe(112);
    await userEvent.click(screen.getByRole("link", { name: "‹ Back to Tasks" }));
    expect(router.state.location.pathname).toBe("/tasks");
    unmount();

    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 });
    renderTasks("/tasks/tg-1?scope=unknown&node=C");
    expect(await screen.findByRole("alert")).toHaveTextContent("scope or node does not exist");
    await userEvent.click(screen.getByRole("button", { name: "Back to root goal" }));
    expect(screen.getByRole("button", { name: "View A Choose direction" })).toBeInTheDocument();
  });

  it.each([
    ["Paused", "paused", "To do"],
    ["Resume progress", "doing", "In progress"],
  ])("%s saves an explicit status and refreshes waiting details", async (label, status, group) => {
    const waiting = scene.currentGraph.nodes.find(node => node.id === "B")!;
    Object.assign(waiting, {
      status: "waiting",
      can_edit: true,
      wait: { reason: "Wait for budget, then purchase", schedule_id: "s", owner_agent_id: "a", session_id: "main", next_check_at: "2026-10-22T12:00:00Z" },
    });
    const fetchBefore = fetchMock.getMockImplementation()!;
    const writes: Record<string, any>[] = [];
    fetchMock.mockImplementation(async (url: string, ...args: unknown[]) => {
      const init = args[0] as RequestInit | undefined;
      if (init?.method === "POST") {
        const body = JSON.parse(init.body as string);
        writes.push(body);
        Object.assign(waiting, { status: body.operations[0].patch.status, wait: undefined });
        return Response.json(taskReceipt(scene.currentGraph.graph_id,scene.currentGraph.revision + 1));
      }
      return fetchBefore(url);
    });
    renderTasks("/tasks/tg-1?node=B");
    const dialog = await screen.findByRole("dialog", { name: "Node details" });
    await userEvent.click(within(dialog).getByRole("button", { name: label }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ base_revision: 9, change_note: "", operations: [{ op: "update_task", node_id: "B", patch: { status } }] });
    await waitFor(() => expect(within(dialog).queryByText("Wait for budget, then purchase")).not.toBeInTheDocument());
    await userEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: "Progress" }));
    expect(within(screen.getByRole("region", { name: group })).getByText("B Implement")).toBeVisible();
  });

  it("loads focus section cursors (including completed) on demand and resets for search", async () => {
    const firstActive = { ...scene.list.items[0], title: "Todo first", mode: "none" as const };
    const appendedActive = { ...firstActive, graph_id: "tg-more", title: "Todo tail", status: "doing" as const };
    const doneSubtask = { ...firstActive, graph_id: "tg-done", node_id: "n2", title: "Finished stage", status: "done" as const };
    fetchMock.mockImplementation(async url => {
      if (url.includes("/conversations")) return Response.json({ items: [scene.home] });
      const params = new URL(url, "http://test").searchParams;
      if (url.includes("/task-graphs/focus")) {
        if (params.get("query") === "other") return Response.json(buildFocusFromList([]));
        if (params.get("section") === "completed") {
          return Response.json({
            ...buildFocusFromList([]),
            completed: [doneSubtask],
            completed_count: 1,
            counts: { needs_you: 0, stashed: 0, active: 2, goals: 0, completed: 1 },
          });
        }
        if (params.get("section") === "active" && params.get("cursor") === "active-next") {
          return Response.json({ ...buildFocusFromList([appendedActive]), next_cursors: { needs_you: null, stashed: null, active: null, goals: null, completed: null } });
        }
        return Response.json({
          ...buildFocusFromList([firstActive]),
          completed_count: 1,
          counts: { needs_you: 0, stashed: 0, active: 2, goals: 0, completed: 1 },
          next_cursors: { needs_you: null, stashed: null, active: "active-next", goals: null, completed: null },
        });
      }
      return Response.json(scene.list);
    });

    const { router, client } = renderTasks("/tasks", [], 300_000);
    await screen.findByRole("button", { name: "View Todo first" });
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByRole("button", { name: "View Todo tail" });
    await userEvent.click(screen.getByRole("button", { name: /View completed records/i }));
    await screen.findByRole("button", { name: "View Finished stage" });
    expect(fetchMock.mock.calls.some(([url]) => url.includes("/task-graphs/focus") && url.includes("section=completed"))).toBe(true);
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["task-graphs"] });
    });
    expect(screen.getByRole("button", { name: "View Todo tail" })).toBeInTheDocument();
    await act(async () => { window.dispatchEvent(new Event("im:task-access-reset")); });
    expect(screen.queryByRole("button", { name: "View Todo tail" })).not.toBeInTheDocument();

    fetchMock.mockClear();
    await userEvent.type(screen.getByRole("textbox", { name: "Search goal names" }), "other{Enter}");
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.includes("query=other"))).toBe(true));
    expect(router.state.location.search).toContain("query=other");
  });

  it("retains active work on completed read failure and never revives a revoked row on collapse", async () => {
    const visible = { ...scene.list.items[0], title: "Shared work", mode: "none" as const };
    const privateItem = { ...visible, graph_id: "private", title: "Private work" };
    let fail = true, revoked = false;
    fetchMock.mockImplementation(async url => {
      if (url.includes("/conversations")) return Response.json({items: [scene.home]});
      if (url.includes("section=completed") && fail) return new Response(null, {status: 503});
      if (!url.includes("section=completed") && revoked) return new Promise<Response>(() => {});
      return Response.json(buildFocusFromList(revoked ? [visible] : [visible, privateItem]));
    });
    renderTasks("/tasks", [], 300_000);
    await screen.findByText("Private work");
    await userEvent.click(screen.getByRole("button", { name: /View completed records/i }));
    await screen.findByRole("button", { name: "Refresh" });
    expect(screen.getByText("Shared work")).toBeVisible();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull());
    revoked = true;
    await act(async () => { window.dispatchEvent(new Event("im:task-access-reset")); });
    await waitFor(() => expect(screen.queryByText("Private work")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: /Collapse/i }));
    expect(screen.getByText("Shared work")).toBeVisible();
    expect(screen.queryByText("Private work")).toBeNull();
  });

  it("discards a delayed focus page after access changes even when the current read succeeds", async () => {
    const first = { ...scene.list.items[0], title: "First task", mode: "none" as const };
    const tail = { ...first, graph_id: "private", title: "Revoked tail" };
    let finish!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { finish = resolve; });
    let removed = false;
    fetchMock.mockImplementation(async url => {
      if (url.includes("/conversations")) return Response.json({items: [scene.home]});
      if (url.includes("cursor=")) return delayed;
      return Response.json({
        ...buildFocusFromList([first]),
        counts: { needs_you: 0, stashed: 0, active: removed ? 1 : 2, goals: 0, completed: 0 },
        next_cursors: { needs_you: null, stashed: null, active: removed ? null : "next", goals: null, completed: null },
      });
    });
    renderTasks("/tasks");
    await userEvent.click(await screen.findByRole("button", {name: "Next"}));
    removed = true;
    await act(async () => { window.dispatchEvent(new Event("im:task-access-reset")); });
    await waitFor(() => expect(screen.queryByRole("button", {name: "Next"})).toBeNull());
    await act(async () => { finish(Response.json(buildFocusFromList([tail]))); });
    expect(screen.queryByText("Revoked tail")).toBeNull();
    expect(screen.getByText("First task")).toBeVisible();
  });

  it("orders DAG layout columns cleanly and preserves embedded task_cards return reading context", async () => {
    const { positions, routes } = layoutTaskScope(scene.sampleGraph, scene.sampleGraph.nodes[0]);
    expect(positions.get("B")!.x).toBe(positions.get("D")!.x);
    expect(routes).toHaveLength(6);
    expect(positions.has("Z1")).toBe(false);

    const { container, router } = renderTasks("/chat/home", [
      {
        id: "m-brief",
        conversation_id: "home",
        sender: { type: "agent", id: "nano", display_name: "Nano" },
        sender_user_id: "nano",
        sender_type: "agent",
        content: "Morning brief",
        attachments: [],
        task_cards: [{ graph_id: "tg-1", node_id: "C" }],
        delivery_status: "completed",
        created_at: "2026-01-01T00:00:00Z",
        permission_requests: [],
      },
      completedMessage({
        id: "m-later",
        conversation_id: "home",
        sender: { type: "user", id: "user-1", display_name: "Owner" },
        content: "Later note",
        created_at: "2026-01-01T00:05:00Z",
      }),
    ]);
    const card = await screen.findByTestId("chat-task-card-tg-1-C");
    const scroller = container.querySelector(".chat-pane-messages") as HTMLElement;
    Object.defineProperty(scroller, "scrollHeight", { configurable: true, value: 1200 });
    Object.defineProperty(scroller, "clientHeight", { configurable: true, value: 400 });
    scroller.scrollTop = 180;
    const briefRow = container.querySelector<HTMLElement>('[data-message-id="m-brief"]')!;
    vi.spyOn(briefRow, "getBoundingClientRect").mockReturnValue(new DOMRect(0, -10, 100, 60));

    await userEvent.click(card);
    expect(router.state.location.pathname).toBe("/tasks/tg-1");
    expect(router.state.location.search).toContain("return_message=m-brief");
    expect(readingPositionStoreFor("user-1").get("home")).toMatchObject({ anchorId: "m-brief", latestId: "m-later" });
    await userEvent.click(await screen.findByRole("link", { name: "Discuss in chat" }));
    expect(router.state.location.pathname).toBe("/chat/home");
  });

  it("opens conversation task in-place, enters panorama with return_chat, and returns without changing the chat draft", async () => {
    const { GroupTaskPanel } = await import("./group-task-panel");
    const originalFetch = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("/task-activity")
        ? Response.json({
            items: [{ graph_id: "tg-1", node_id: "C", root_node_id: "root", scope_id: "root", title: "C Test", root_title: "Video product", status: "todo", updated_at: "2026-09-30T01:00:00Z", is_for_me: true }],
          })
        : originalFetch(url),
    );
    writeComposerSnapshot(composerStoreFor("user-1"), "home", { ...EMPTY_COMPOSER_SNAPSHOT, draft: "Keep my draft" });
    const router = createMemoryRouter(
      [
        { path: "/chat/home", element: <GroupTaskPanel conversationId="home" onClose={() => undefined} /> },
        { path: "/tasks/:graphId", element: <TaskGraphsPage /> },
      ],
      { initialEntries: ["/chat/home"] },
    );
    const client = createTestQueryClient({ queries: { gcTime: 0 } });
    render(withDataRouter(client, router));
    await userEvent.click(await screen.findByRole("button", { name: /C Test/ }));
    expect(router.state.location.pathname).toBe("/chat/home");
    await userEvent.click(await screen.findByRole("button", { name: /Video product/ }));
    expect(router.state.location.pathname).toBe("/tasks/tg-1");
    expect(router.state.location.search).toContain("return_chat=home");
    await userEvent.click(await screen.findByRole("link", { name: "Discuss in chat" }));
    expect(router.state.location.pathname).toBe("/chat/home");
    expect(composerStoreFor("user-1").get("home")?.draft).toBe("Keep my draft");
  });
});
