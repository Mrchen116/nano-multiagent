import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { i18n } from "../../i18n";
import { TaskDetailDrawer } from "./task-detail-drawer";
import { TaskEditor } from "./task-editor";
import { TaskFocusDesk } from "./task-focus-desk";
import type { TaskGraph, TaskNode } from "./task-graphs-api";

function makeTaskFixture(): { graph: TaskGraph; node: TaskNode } {
  const node: TaskNode = {
    id: "node-1",
    graph_id: "graph-1",
    title: "Root task",
    description: "",
    status: "todo",
    mode: "none",
    container_id: null,
    depends_on: [],
    links: [],
    can_edit: true,
    can_delete: true,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  } as unknown as TaskNode;
  const graph: TaskGraph = {
    graph_id: "graph-1",
    root_node_id: "node-1",
    version: 1,
    conversation: { id: "conv-1", title: "General", type: "group" },
    nodes: [node],
    edges: [],
  } as unknown as TaskGraph;
  return { graph, node };
}

describe("bugfix-1220: task popover & tooltip portal convergence", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    window.localStorage.clear();
    await i18n.changeLanguage("en");
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("portals TaskFocusDesk scope menu and dismisses it on workspace blank click or Escape", async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/task-graphs/focus") || url.includes("/tasks/focus")) {
        return Response.json({
          needs_you: [],
          stashed: [],
          active: [],
          goals: [],
          completed: [],
          completed_count: 0,
          counts: { needs_you: 0, stashed: 0, active: 0, goals: 0, completed: 0 },
          next_cursors: { needs_you: null, stashed: null, active: null, goals: null, completed: null },
        });
      }
      return Response.json([]);
    }) as unknown as typeof fetch;

    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/tasks"]}>
          <TaskFocusDesk selectedKey={null} onSelectCard={vi.fn()} onOpenEditor={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const scopeBtn = await screen.findByRole("button", { name: /Mine|我的/i });
    fireEvent.click(scopeBtn);
    const scopeMenu = screen.getByRole("menu");
    expect(scopeMenu.parentElement).toBe(document.body);

    const workspace = container.querySelector(".tasks-focus-workspace") as HTMLElement;
    fireEvent.mouseDown(workspace);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(scopeBtn);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("keeps modal TaskDetailDrawer more menu focusable inside Radix FocusScope and reveals Delete confirmation without closing the drawer", () => {
    const { graph, node } = makeTaskFixture();
    const onClose = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TaskDetailDrawer
            graph={graph}
            node={node}
            docked={false}
            busy={false}
            error=""
            onClose={onClose}
            onSelect={vi.fn()}
            onEnter={vi.fn()}
            onDiscuss={vi.fn()}
            onCopy={vi.fn()}
            onEdit={vi.fn()}
            onAct={async () => {}}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const drawer = screen.getByRole("dialog", { name: "Node details" });
    fireEvent.click(within(drawer).getByRole("button", { name: "More" }));
    const moreMenu = within(drawer).getByRole("menu");
    expect(moreMenu.classList.contains("tasks-more-dropdown")).toBe(true);

    const deleteItem = within(moreMenu).getByRole("menuitem", { name: /Delete/i });
    act(() => {
      deleteItem.focus();
    });
    expect(document.activeElement).toBe(deleteItem);

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(within(drawer).getByRole("button", { name: "More" }));
    const deleteBtn = within(drawer).getByRole("menuitem", { name: /Delete/i });
    fireEvent.pointerDown(deleteBtn);
    fireEvent.click(deleteBtn);
    expect(onClose).not.toHaveBeenCalled();
    expect(within(drawer).getByRole("button", { name: /Delete 1 tasks/i })).toBeInTheDocument();
  });

  it("portals TaskEditor field help tooltip into document.body", () => {
    const { graph, node } = makeTaskFixture();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    function EditorHarness() {
      const [open] = useState(true);
      return open ? (
        <QueryClientProvider client={client}>
          <TaskEditor target={{ graph, node }} onClose={vi.fn()} onSaved={vi.fn()} />
        </QueryClientProvider>
      ) : null;
    }
    render(<EditorHarness />);
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: /assignee/i }));
    });
    const tooltip = screen.getByRole("tooltip");
    expect(tooltip.parentElement).toBe(document.body);
    expect(tooltip.classList.contains("tasks-field-help-tip")).toBe(true);
  });
});
