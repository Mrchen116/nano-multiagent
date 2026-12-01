import { taskReceipt } from '../../test/task-receipt';
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Message } from "../chat/chat-types";
import { composerStoreFor } from "../chat/components/composer-draft-store";
import { createTaskGraphScene, renderTaskRoutes, taskResponse, type TaskGraphScene } from "./task-graph-fixture";

let scene: TaskGraphScene;
let fetchMock: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;

function renderTasks(path: string, messages: Message[] = [], gcTime = 0) {
  return renderTaskRoutes(path, scene.home, { messages }, gcTime);
}

beforeEach(() => {
  scene = createTaskGraphScene();
  fetchMock = vi.fn(async (url: string) => taskResponse(url, scene, { nodes: [], filterListByStatus: true }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("task graph browsing", () => {
  it("opens the action focus desk without selecting a tree and drills into direct children", async () => {
    scene.list.items[0].status = "waiting";
    const { router } = renderTasks("/tasks");
    await screen.findByRole("button", { name: "View Video product" });
    expect(within(screen.getByRole("region", { name: "In progress" })).getByText("Video product")).toBeInTheDocument();
    expect(screen.queryByText("A Choose direction")).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe("/tasks");
    await userEvent.click(screen.getByRole("button", { name: "Enter subgraph of Video product" }));
    await screen.findByRole("button", { name: "View A Choose direction" });
    expect(screen.queryByText("Z1 Prototype")).not.toBeInTheDocument();
  });

  it("keeps waiting with ongoing while paused and review retain their groups in progress view", async () => {
    scene.currentGraph.nodes.find(node => node.id === "B")!.status = "paused";
    scene.currentGraph.nodes.find(node => node.id === "C")!.status = "in_review";
    scene.currentGraph.nodes.find(node => node.id === "D")!.status = "waiting";
    renderTasks("/tasks/tg-1");
    await screen.findByRole("button", { name: "View B Implement" });
    await userEvent.click(screen.getByRole("button", { name: "Progress" }));
    expect(within(screen.getByRole("region", { name: "To do" })).getByText("Paused")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "In review" })).getByText("C Test")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "In progress" })).getByText("D Documentation")).toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: "In progress" })).getByText("Waiting")).toBeInTheDocument();
    expect(screen.queryByText("Z1 Prototype")).not.toBeInTheDocument();
  });

  it("queries assignees across levels and opens a result at its original containing scope", async () => {
    scene.list.items = [
      {
        ...scene.list.items[0],
        node_id: "Z2",
        scope_id: "Z",
        title: "Z2 Evaluate",
        parent_path: [
          { id: "root", title: "Video product" },
          { id: "A", title: "A Choose direction" },
          { id: "Z", title: "Z Hybrid" },
        ],
      },
    ];
    const base = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async url =>
      url.includes("/contacts")
        ? Response.json({ items: [{ user_id: "user-1", kind: "human", display_name: "Human" }], next_cursor: null })
        : base(url),
    );
    const { router } = renderTasks("/tasks?collection=assignee&assignee_type=user&assignee_id=user-1");
    await screen.findByRole("button", { name: "View Z2 Evaluate" });
    expect(fetchMock.mock.calls.some(([url]) => url.includes("assignee_type=user") && url.includes("assignee_id=user-1"))).toBe(true);
    expect(screen.getByText(/Video product \/ A Choose direction \/ Z Hybrid/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "View Z2 Evaluate" }));
    expect(router.state.location.pathname).toBe("/tasks/tg-1");
    expect(router.state.location.search).toBe("?scope=Z&node=Z2");
    expect(await screen.findByRole("dialog", { name: "Node details" })).toBeInTheDocument();
  });

  it("renders a task system event as linked content with effective mentions and opens the original task", async () => {
    scene.home.participants = [{ type: "agent", id: "nano", user_id: "agent-user", display_name: "Nano" }];
    const { router } = renderTasks("/chat/home", [
      {
        id: "task-event",
        permission_requests: [],
        conversation_id: "home",
        sender: { type: "system", id: "system" },
        sender_type: "system",
        sender_user_id: "system",
        content: 'Owner assigned [C Test](/tasks/tg-1?scope=root&node=C) to <mention type="user" target_id="agent-user"/>',
        attachments: [],
        delivery_status: "completed",
        created_at: "2026-10-12T12:00:00Z",
        system_notice: { kind: "task_graph", graph_id: "tg-1", node_id: "C", scope_id: "root" },
      },
    ]);
    expect(await screen.findByText("@Nano")).toHaveAttribute("data-target-id", "agent-user");
    await userEvent.click(screen.getByRole("link", { name: "C Test" }));
    expect(router.state.location.search).toBe("?scope=root&node=C");
    expect(await screen.findByRole("dialog", { name: "Node details" })).toBeInTheDocument();
    scene.home.participants = [];
  });

  it("claims an available task with the required revision and change-note envelope", async () => {
    scene.currentGraph.nodes.find(node => node.id === "C")!.can_claim = true;
    const writes: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST") {
          writes.push(JSON.parse(init.body as string));
          return Response.json(taskReceipt('tg-1',10));
        }
        return fetchMock(url);
      }),
    );
    renderTasks("/tasks/tg-1?scope=root&node=C");
    await userEvent.click(await screen.findByRole("button", { name: "Claim and start" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ base_revision: 9, change_note: "", operations: [{ op: "claim_task", node_id: "C" }] });
  });

  it("returns a selected node to its own latest update chat", async () => {
    scene.currentGraph.nodes.find(node => node.id === "C")!.last_chat_id = "other";
    scene.currentGraph.nodes.find(node => node.id === "C")!.last_chat_title = "Other discussion";
    const { router } = renderTasks("/tasks/tg-1?node=C");
    const detail = await screen.findByRole("dialog", { name: "Node details" });
    await userEvent.click(within(detail).getByRole("button", { name: "Discuss this task in chat" }));
    expect(router.state.location.pathname).toBe("/chat/other");
    expect(composerStoreFor("user-1").get("other")?.draft).toContain("C Test");
  });

  it("keeps a goal without an accessible source usable and copies a node reference", async () => {
    scene.currentGraph.nodes.forEach(node => {
      node.last_chat_id = null;
      node.last_chat_title = null;
    });
    const user = userEvent.setup();
    renderTasks("/tasks/tg-1?node=C");
    const detail = await screen.findByRole("dialog", { name: "Node details" });
    expect(screen.queryByRole("button", { name: "Back to chat" })).not.toBeInTheDocument();
    expect(within(detail).queryByRole("button", { name: "Discuss this task in chat" })).not.toBeInTheDocument();
    await user.click(within(detail).getByRole("button", { name: "Copy reference" }));
    expect(await navigator.clipboard.readText()).toContain("/tasks/tg-1?scope=root&node=C");
    expect(await screen.findByText("Copied. Paste this reference into any chat to discuss it.")).toHaveAttribute("role", "status");
  });

  it("shows all direct DAG edges and relationships, preserves view on reread, and navigates both nesting modes", async () => {
    const { container, router } = renderTasks("/tasks/tg-1?scope=root&node=C");
    const detail = await screen.findByRole("dialog", { name: "Node details" });
    expect(within(detail).getByRole("button", { name: "B Implement" })).toBeInTheDocument();
    expect(within(detail).getByRole("button", { name: "A Choose direction" })).toBeInTheDocument();
    expect(within(detail).getByRole("button", { name: "E Launch" })).toBeInTheDocument();
    await userEvent.click(within(detail).getByRole("button", { name: "Close" }));
    expect(container.querySelectorAll("path[data-edge]")).toHaveLength(6);
    expect(screen.getByText("Layer 2")).toBeInTheDocument();
    expect(screen.getByText("Parallel")).toBeInTheDocument();
    expect(container.querySelector('[data-edge="A:C"]')).toHaveTextContent("A Choose direction → C Test");
    const scroll = screen.getByLabelText("Task graph canvas, scroll to explore");
    scroll.scrollLeft = 150;
    await userEvent.click(screen.getByRole("button", { name: "Zoom out" }));
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Refresh" })).not.toBeDisabled());
    expect(screen.getByText("90%")).toBeInTheDocument();
    expect(scroll.scrollLeft).toBe(150);
    expect(router.state.location.search).toContain("scope=root");
    await userEvent.click(screen.getByRole("button", { name: "Enter subgraph of A Choose direction" }));
    expect(router.state.location.search).toContain("scope=A");
    expect(container.querySelector('[data-edge="X:Z"]')).toHaveAttribute("stroke-dasharray", "5 4");
    await userEvent.click(screen.getByRole("button", { name: "View Z Hybrid" }));
    expect(within(screen.getByRole("dialog", { name: "Node details" })).getByRole("button", { name: "X Generated video" })).toBeInTheDocument();
    await userEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: "Enter subgraph of Z Hybrid" }));
    expect(router.state.location.search).toBe("?scope=Z");
    expect(screen.getByRole("button", { name: "View Z2 Evaluate" })).toBeInTheDocument();
    const crumbs = screen.getByRole("navigation", { name: "Task hierarchy" });
    await userEvent.click(within(crumbs).getByRole("button", { name: "A Choose direction" }));
    await userEvent.click(screen.getByRole("button", { name: "View Y Templates" }));
    expect(screen.getByText("Does not meet the quality target")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Latest change" })).not.toBeInTheDocument();
    expect(screen.getByText(/User chose to stop this direction/)).toBeInTheDocument();
  });
});
