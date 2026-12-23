import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PANE_WIDTHS,
  loadWorkspaceLayoutPrefs,
  MAX_LIST_WIDTH_PX,
  MIN_PANE_WIDTHS,
  RAIL_WIDTH_PX,
  saveWorkspaceLayoutPrefs,
  solveWorkspaceLayout,
  WORKSPACE_LAYOUT_STORAGE_KEY,
} from "./workspace-layout";

describe("solveWorkspaceLayout (feat-1134)", () => {
  const basePrefs = { ...DEFAULT_PANE_WIDTHS };

  beforeEach(() => {
    window.localStorage.clear();
  });

  it("coexists all 4 panes cleanly at 1440px MacBook Pro (workspaceWidth = 1352px with 88px rail)", () => {
    const solved = solveWorkspaceLayout({
      workspaceWidth: 1440 - RAIL_WIDTH_PX,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: true,
      sideOpen: true,
      focusMode: "normal",
      activeDiscussion: "thread",
      prefWidths: basePrefs,
    });
    expect(solved.visible).toEqual({ list: true, main: true, thread: true, side: true });
    expect(solved.yielded).toEqual({ list: false, main: false, thread: false });
    expect(solved.widths.list).toBeGreaterThanOrEqual(MIN_PANE_WIDTHS.list);
    expect(solved.widths.main).toBeGreaterThanOrEqual(MIN_PANE_WIDTHS.main);
    expect(solved.widths.thread).toBeGreaterThanOrEqual(MIN_PANE_WIDTHS.thread);
    expect(solved.widths.side).toBeGreaterThanOrEqual(MIN_PANE_WIDTHS.side);
    expect(solved.widths.list + solved.widths.main + solved.widths.thread + solved.widths.side).toBeLessThanOrEqual(
      1440 - RAIL_WIDTH_PX,
    );
  });

  it("yields Conversation List first at 1280px when 4 panes exceed minimum sum (1276px + splitters)", () => {
    const solved = solveWorkspaceLayout({
      workspaceWidth: 1280 - RAIL_WIDTH_PX,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: true,
      sideOpen: true,
      focusMode: "normal",
      activeDiscussion: "thread",
      prefWidths: basePrefs,
    });
    expect(solved.visible).toEqual({ list: false, main: true, thread: true, side: true });
    expect(solved.yielded).toEqual({ list: true, main: false, thread: false });
    expect(solved.widths.main).toBeGreaterThanOrEqual(MIN_PANE_WIDTHS.main);
    expect(solved.widths.thread).toBeGreaterThanOrEqual(MIN_PANE_WIDTHS.thread);
    expect(solved.widths.side).toBeGreaterThanOrEqual(MIN_PANE_WIDTHS.side);
  });

  it("yields non-anchor chat pane at 1040px, protecting Thread+Side when activeDiscussion is thread", () => {
    const threadAnchored = solveWorkspaceLayout({
      workspaceWidth: 1040 - RAIL_WIDTH_PX,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: true,
      sideOpen: true,
      focusMode: "normal",
      activeDiscussion: "thread",
      prefWidths: basePrefs,
    });
    expect(threadAnchored.visible).toEqual({ list: false, main: false, thread: true, side: true });
    expect(threadAnchored.yielded).toEqual({ list: true, main: true, thread: false });

    const mainAnchored = solveWorkspaceLayout({
      workspaceWidth: 1040 - RAIL_WIDTH_PX,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: true,
      sideOpen: true,
      focusMode: "normal",
      activeDiscussion: "main",
      prefWidths: basePrefs,
    });
    expect(mainAnchored.visible).toEqual({ list: false, main: true, thread: false, side: true });
    expect(mainAnchored.yielded).toEqual({ list: true, main: false, thread: true });
  });

  it("keeps userCollapsedList isolated from auto-yielding and never collapses List on welcome screen", () => {
    const collapsed = solveWorkspaceLayout({
      workspaceWidth: 1440 - RAIL_WIDTH_PX,
      hasConversation: true,
      userCollapsedList: true,
      threadOpen: true,
      sideOpen: false,
      focusMode: "normal",
      activeDiscussion: "thread",
      prefWidths: basePrefs,
    });
    expect(collapsed.visible.list).toBe(false);
    expect(collapsed.yielded.list).toBe(false);

    const welcome = solveWorkspaceLayout({
      workspaceWidth: 1440 - RAIL_WIDTH_PX,
      hasConversation: false,
      userCollapsedList: true,
      threadOpen: false,
      sideOpen: false,
      focusMode: "normal",
      activeDiscussion: "main",
      prefWidths: basePrefs,
    });
    expect(welcome.visible.list).toBe(true);
  });

  it("handles thread-focus, thread-side, and side-focus cleanly and hides list in side-focus", () => {
    const threadSolo = solveWorkspaceLayout({
      workspaceWidth: 1352,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: true,
      sideOpen: false,
      focusMode: "thread-focus",
      activeDiscussion: "thread",
      prefWidths: basePrefs,
    });
    expect(threadSolo.visible).toEqual({ list: false, main: false, thread: true, side: false });
    expect(threadSolo.widths.thread).toBe(1352);

    const pair = solveWorkspaceLayout({
      workspaceWidth: 1352,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: true,
      sideOpen: true,
      focusMode: "thread-side",
      activeDiscussion: "thread",
      prefWidths: { ...basePrefs, pairSideRatio: 0.45 },
    });
    expect(pair.visible).toEqual({ list: false, main: false, thread: true, side: true });
    expect(pair.widths.side).toBe(Math.round(1351 * 0.45));

    const sideSolo = solveWorkspaceLayout({
      workspaceWidth: 1352,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: true,
      sideOpen: true,
      focusMode: "side-focus",
      activeDiscussion: "thread",
      prefWidths: basePrefs,
    });
    expect(sideSolo.visible).toEqual({ list: false, main: false, thread: false, side: true });
    expect(sideSolo.widths.side).toBe(1352);
  });

  it("accounts for desktop ConversationTasksPanel width budget when tasksRailOpen is true", () => {
    const solved = solveWorkspaceLayout({
      workspaceWidth: 940,
      hasConversation: true,
      userCollapsedList: false,
      threadOpen: false,
      sideOpen: false,
      tasksRailOpen: true,
      tasksRailWidth: 384,
      focusMode: "normal",
      activeDiscussion: "main",
      prefWidths: basePrefs,
    });
    // usableW = 940 - 384 = 556 < 216 + 340 + 1 = 557 -> list yields so main stays >= 340
    expect(solved.visible).toEqual({ list: false, main: true, thread: false, side: false });
    expect(solved.yielded.list).toBe(true);
    expect(solved.widths.main).toBe(556);
  });

  it("persists and clamps preferences and migrates legacy artifact-panel-width", () => {
    window.localStorage.setItem("crewden:artifact-panel-width:v1", "520");
    expect(loadWorkspaceLayoutPrefs().side).toBe(520);

    saveWorkspaceLayoutPrefs({ list: 310, thread: 540, side: 500, pairSideRatio: 0.42 });
    const loaded = loadWorkspaceLayoutPrefs();
    expect(loaded).toEqual({ list: 310, thread: 540, side: 500, pairSideRatio: 0.42 });

    window.localStorage.setItem(
      WORKSPACE_LAYOUT_STORAGE_KEY,
      JSON.stringify({ list: 999, thread: 100, side: 50, pairSideRatio: 0.99 }),
    );
    const clamped = loadWorkspaceLayoutPrefs();
    expect(clamped.list).toBe(MAX_LIST_WIDTH_PX);
    expect(clamped.thread).toBe(MIN_PANE_WIDTHS.thread);
    expect(clamped.side).toBe(MIN_PANE_WIDTHS.side);
    expect(clamped.pairSideRatio).toBe(0.75);
  });
});
