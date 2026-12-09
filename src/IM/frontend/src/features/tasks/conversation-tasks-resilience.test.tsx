import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { createMemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useAuthStore } from "../auth/auth-store";
import { createTestQueryClient, withDataRouter } from "../../test/query-providers";
import { ConversationTasksPanel } from "./conversation-tasks-panel";
import type { TaskActivity } from "./task-graphs-api";

function makeActivity(
  overrides: Partial<TaskActivity> & Pick<TaskActivity, "graph_id" | "node_id" | "title" | "status">,
): TaskActivity {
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

describe("ConversationTasksPanel — resilience & revocation", () => {
  beforeEach(() => {
    useAuthStore.setState({
      user: { id: "u-1", username: "alice", display_name: "Alice", role: "member", company_status: "active" } as any,
      accessToken: "tok",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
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
});
