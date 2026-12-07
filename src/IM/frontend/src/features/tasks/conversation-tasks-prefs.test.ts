import { beforeEach, describe, expect, it } from "vitest";

import {
  groupConversationTasks,
  isConversationTasksEligible,
  readConversationTaskPrefs,
  resolveConversationTasksVisible,
  writeConversationTaskPrefs,
} from "./conversation-tasks-prefs";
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
      resolveConversationTasksVisible({
        eligible: true,
        isMobile: false,
        mobileOpen: false,
        desktopOpen: true,
        hasActiveThread: false,
      }),
    ).toBe(true);
    expect(
      resolveConversationTasksVisible({
        eligible: true,
        isMobile: false,
        mobileOpen: false,
        desktopOpen: true,
        hasActiveThread: true,
      }),
    ).toBe(false);
    expect(
      resolveConversationTasksVisible({
        eligible: false,
        isMobile: false,
        mobileOpen: false,
        desktopOpen: true,
        hasActiveThread: false,
      }),
    ).toBe(false);
    // Mobile ignores desktopOpen and never auto-opens unless mobileOpen is explicitly true.
    expect(
      resolveConversationTasksVisible({
        eligible: true,
        isMobile: true,
        mobileOpen: false,
        desktopOpen: true,
        hasActiveThread: false,
      }),
    ).toBe(false);
    expect(
      resolveConversationTasksVisible({
        eligible: true,
        isMobile: true,
        mobileOpen: true,
        desktopOpen: false,
        hasActiveThread: true,
      }),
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
