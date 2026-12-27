import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifacts/artifact-context";
import { LeftEdgePullHandle, WorkspaceSplitter } from "./components/workspace-splitter";
import {
  CHAT_RAIL_CLICK_EVENT,
  useWorkspaceLayout,
  WorkspaceLayoutProvider,
} from "./use-workspace-layout";
import {
  DEFAULT_PANE_WIDTHS,
  formatWorkspaceShiftShortcut,
  WORKSPACE_LAYOUT_STORAGE_KEY,
} from "./workspace-layout";

function FourPaneHarness({
  initialViewport = 1440,
  initialThreadOpen = true,
  initialConversationId = "conv-1",
}: {
  initialViewport?: number;
  initialThreadOpen?: boolean;
  initialConversationId?: string | undefined;
}) {
  const [viewportWidth, setViewportWidth] = useState(initialViewport);
  const [threadOpen, setThreadOpen] = useState(initialThreadOpen);
  const [conversationId, setConversationId] = useState<string | undefined>(initialConversationId);

  return (
    <ArtifactWorkspaceProvider conversationId={conversationId ?? null} inventory={[]}>
      <WorkspaceLayoutProvider
        conversationId={conversationId}
        showFirstUseWelcome={false}
        isMobile={false}
        viewportWidth={viewportWidth}
        workspaceWidth={viewportWidth - 88}
        threadOpen={threadOpen}
        tasksRailOpen={false}
      >
        <HarnessBody
          setViewportWidth={setViewportWidth}
          setThreadOpen={setThreadOpen}
          setConversationId={setConversationId}
        />
      </WorkspaceLayoutProvider>
    </ArtifactWorkspaceProvider>
  );
}

function HarnessBody({
  setViewportWidth,
  setThreadOpen,
  setConversationId,
}: {
  setViewportWidth: (w: number) => void;
  setThreadOpen: (open: boolean) => void;
  setConversationId: (id: string | undefined) => void;
}) {
  const layout = useWorkspaceLayout();
  const artifact = useArtifactWorkspace();

  return (
    <div className="chat-workspace" data-testid="ws-root" data-focus-mode={layout.focusMode}>
      <LeftEdgePullHandle />
      <div data-testid="state-json">
        {JSON.stringify({
          visible: layout.solved.visible,
          widths: layout.solved.widths,
          yielded: layout.solved.yielded,
          focusMode: layout.focusMode,
          userCollapsedList: layout.userCollapsedList,
          isDraggingResize: layout.isDraggingResize,
          hasHiddenLiveSideTabs: layout.hasHiddenLiveSideTabs,
        })}
      </div>

      <WorkspaceSplitter kind="s1" />
      <WorkspaceSplitter kind="s2" />
      <WorkspaceSplitter kind="s3" testId="artifact-resize-handle" />

      <button type="button" data-testid="act-expand-thread" onClick={() => layout.toggleThreadFocus()}>
        expand-thread
      </button>
      <button type="button" data-testid="act-expand-side" onClick={() => layout.toggleSideFocus()}>
        expand-side
      </button>
      <button
        type="button"
        data-testid="act-open-side"
        onClick={() =>
          artifact.openArtifact({
            kind: "inline_snippet",
            id: "doc-1",
            title: "notes.md",
            language: "markdown",
            content: "# Notes",
            conversationId: "conv-1",
          })
        }
      >
        open-side
      </button>
      <button type="button" data-testid="act-close-side" onClick={() => artifact.closePanel()}>
        close-side
      </button>
      <button type="button" data-testid="act-close-thread" onClick={() => setThreadOpen(false)}>
        close-thread
      </button>
      <button type="button" data-testid="act-w-1440" onClick={() => setViewportWidth(1440)}>
        1440
      </button>
      <button type="button" data-testid="act-w-1280" onClick={() => setViewportWidth(1280)}>
        1280
      </button>
      <button type="button" data-testid="act-w-1040" onClick={() => setViewportWidth(1040)}>
        1040
      </button>
      <button type="button" data-testid="act-switch-conv" onClick={() => setConversationId("conv-2")}>
        switch-conv
      </button>
    </div>
  );
}

function readState() {
  return JSON.parse(screen.getByTestId("state-json").textContent ?? "{}");
}

describe("WorkspaceLayoutProvider & splitters integration (feat-1134)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("supports thread-focus -> open side -> thread-side pair -> close side -> Esc restore", () => {
    render(<FourPaneHarness />);
    expect(readState().focusMode).toBe("normal");
    expect(readState().visible).toEqual({ list: true, main: true, thread: true, side: false });

    // Expand thread
    fireEvent.click(screen.getByTestId("act-expand-thread"));
    expect(readState().focusMode).toBe("thread-focus");
    expect(readState().visible).toEqual({ list: false, main: false, thread: true, side: false });

    // Open side resource while focused in thread -> pairs into thread-side!
    fireEvent.click(screen.getByTestId("act-open-side"));
    expect(readState().focusMode).toBe("thread-side");
    expect(readState().visible).toEqual({ list: false, main: false, thread: true, side: true });

    // Drag S3 in pair mode updates pairSideRatio without overwriting normal preferred side width
    const s3 = screen.getByTestId("artifact-resize-handle");
    fireEvent.pointerDown(s3, { button: 0, clientX: 800 });
    expect(readState().isDraggingResize).toBe(true);
    fireEvent.pointerMove(window, { clientX: 740 });
    fireEvent.pointerUp(window);
    expect(readState().isDraggingResize).toBe(false);
    const savedAfterPair = JSON.parse(window.localStorage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY) ?? "{}");
    expect(savedAfterPair.side).toBe(DEFAULT_PANE_WIDTHS.side);
    expect(savedAfterPair.pairSideRatio).toBeGreaterThan(DEFAULT_PANE_WIDTHS.pairSideRatio);

    // Collapse side panel -> returns to thread-focus with live tabs indicator
    fireEvent.click(screen.getByTestId("act-close-side"));
    expect(readState().focusMode).toBe("thread-focus");
    expect(readState().hasHiddenLiveSideTabs).toBe(true);

    // Escape exits focus mode cleanly back to normal 3-pane
    fireEvent.keyDown(window, { key: "Escape" });
    expect(readState().focusMode).toBe("normal");
    expect(readState().visible).toEqual({ list: true, main: true, thread: true, side: false });
  });

  it("supports live S1 snap-to-collapse before mouseup with hysteresis and Gaussian edge pull restore", () => {
    render(<FourPaneHarness />);
    const s1 = screen.getByTestId("workspace-splitter-s1");

    // Drag S1 left from 280 past 152 threshold -> collapses LIVE before mouseup
    fireEvent.pointerDown(s1, { button: 0, clientX: 368 });
    fireEvent.pointerMove(window, { clientX: 200 });
    expect(readState().visible.list).toBe(false);
    expect(readState().userCollapsedList).toBe(true);

    // Pull back right before mouseup past hysteresis -> pops LIVE back open
    fireEvent.pointerMove(window, { clientX: 330 });
    expect(readState().visible.list).toBe(true);
    expect(readState().userCollapsedList).toBe(false);

    // Drag left again and release -> stays collapsed and shows left-edge Gaussian bell
    fireEvent.pointerMove(window, { clientX: 200 });
    fireEvent.pointerUp(window);
    expect(readState().visible.list).toBe(false);
    const pullBell = screen.getByTestId("workspace-expand-list-bell");

    // Clicking the Gaussian bell restores list
    fireEvent.pointerDown(pullBell, { button: 0, clientX: 90 });
    fireEvent.pointerUp(window);
    expect(readState().visible.list).toBe(true);
    expect(readState().userCollapsedList).toBe(false);
  });

  it("handles S1 Gaussian collapse bell, left-rail chat click, keyboard nudge, and double-click reset", () => {
    render(<FourPaneHarness />);
    // Collapse via S1 Gaussian bell
    fireEvent.click(screen.getByTestId("workspace-collapse-list-bell"));
    expect(readState().visible.list).toBe(false);
    expect(readState().userCollapsedList).toBe(true);

    // Restore via left-rail active chat click event
    act(() => {
      window.dispatchEvent(new CustomEvent(CHAT_RAIL_CLICK_EVENT));
    });
    expect(readState().visible.list).toBe(true);

    // Keyboard arrow nudge on S2 widens thread; double-click resets to default 460
    const s2 = screen.getByTestId("workspace-splitter-s2");
    fireEvent.keyDown(s2, { key: "ArrowLeft", shiftKey: true });
    expect(readState().widths.thread).toBe(DEFAULT_PANE_WIDTHS.thread + 48);
    fireEvent.doubleClick(s2);
    expect(readState().widths.thread).toBe(DEFAULT_PANE_WIDTHS.thread);
  });

  it("isolates auto-yielded list recovery from user-collapsed list and resets focus on conversation switch", () => {
    render(<FourPaneHarness />);
    fireEvent.click(screen.getByTestId("act-open-side"));
    expect(readState().visible).toEqual({ list: true, main: true, thread: true, side: true });

    // Narrow to 1280 -> list auto-yields
    fireEvent.click(screen.getByTestId("act-w-1280"));
    expect(readState().visible.list).toBe(false);
    expect(readState().yielded.list).toBe(true);

    // Widen back to 1440 -> auto-yielded list springs back
    fireEvent.click(screen.getByTestId("act-w-1440"));
    expect(readState().visible.list).toBe(true);

    // User manually collapses list -> narrow -> widen -> stays collapsed!
    fireEvent.click(screen.getByTestId("workspace-collapse-list-bell"));
    fireEvent.click(screen.getByTestId("act-w-1040"));
    fireEvent.click(screen.getByTestId("act-w-1440"));
    expect(readState().visible.list).toBe(false);

    // Switching conversation exits focus mode cleanly
    fireEvent.click(screen.getByTestId("act-expand-thread"));
    expect(readState().focusMode).toBe("thread-side");
    fireEvent.click(screen.getByTestId("act-switch-conv"));
    expect(readState().focusMode).toBe("normal");
  });

  it("widens Side 1:1 on S3 drag/nudge at compressed 1440px 4-pane without jumping backwards", () => {
    render(<FourPaneHarness initialViewport={1440} />);
    fireEvent.click(screen.getByTestId("act-open-side"));
    const before = readState().widths;
    expect(before.side).toBeGreaterThanOrEqual(360);

    const s3 = screen.getByTestId("artifact-resize-handle");
    fireEvent.keyDown(s3, { key: "ArrowLeft" });
    const afterNudge = readState().widths;
    expect(afterNudge.side).toBe(before.side + 16);
    expect(afterNudge.thread).toBe(before.thread - 16);
  });

  it("returns to thread-focus when closing Side directly from side-focus entered via thread-side", () => {
    render(<FourPaneHarness />);
    fireEvent.click(screen.getByTestId("act-expand-thread"));
    fireEvent.click(screen.getByTestId("act-open-side"));
    expect(readState().focusMode).toBe("thread-side");

    fireEvent.click(screen.getByTestId("act-expand-side"));
    expect(readState().focusMode).toBe("side-focus");

    // Closing side panel from side-focus must restore thread-focus (not clobber to normal).
    fireEvent.click(screen.getByTestId("act-close-side"));
    expect(readState().focusMode).toBe("thread-focus");
  });

  it("allows Escape in side-focus with Desktop SidebarLauncher mounted, while yielding to real popup menus", () => {
    render(
      <>
        <FourPaneHarness />
        <div className="sidebar-launcher-list" role="menu" />
      </>,
    );
    fireEvent.click(screen.getByTestId("act-open-side"));
    fireEvent.click(screen.getByTestId("act-expand-side"));
    expect(readState().focusMode).toBe("side-focus");

    // Mount a real popup menu -> Escape must NOT exit side-focus yet.
    const popupMenu = document.createElement("div");
    popupMenu.setAttribute("role", "menu");
    document.body.appendChild(popupMenu);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(readState().focusMode).toBe("side-focus");
    popupMenu.remove();

    // With only permanent .sidebar-launcher-list[role="menu"] present, Escape exits side-focus cleanly.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(readState().focusMode).toBe("normal");
  });

  it("forbids collapsing List on welcome screen (no selected conversation) and preserves preCollapseListWidth on S1 live snap", () => {
    const { unmount } = render(<FourPaneHarness initialConversationId={undefined} initialThreadOpen={false} />);
    expect(readState().visible.list).toBe(true);
    act(() => {
      window.dispatchEvent(new CustomEvent(CHAT_RAIL_CLICK_EVENT));
    });
    fireEvent.keyDown(window, { key: "S", metaKey: true, shiftKey: true });
    expect(readState().visible.list).toBe(true);
    unmount();

    // Verify S1 live snap persists preCollapseListWidth (310) rather than 216 when released immediately.
    window.localStorage.setItem(
      WORKSPACE_LAYOUT_STORAGE_KEY,
      JSON.stringify({ list: 310, thread: 460, side: 480, pairSideRatio: 0.48 }),
    );
    render(<FourPaneHarness initialConversationId="conv-1" initialThreadOpen={true} />);
    const s1 = screen.getByTestId("workspace-splitter-s1");
    fireEvent.pointerDown(s1, { button: 0, clientX: 398 });
    fireEvent.pointerMove(window, { clientX: 200 });
    fireEvent.pointerUp(window);
    const persisted = JSON.parse(window.localStorage.getItem(WORKSPACE_LAYOUT_STORAGE_KEY) ?? "{}");
    expect(persisted.list).toBe(310);
  });

  it("shows platform-appropriate shortcut tooltips for Windows and macOS", () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(window.navigator, "platform");
    const originalUA = Object.getOwnPropertyDescriptor(window.navigator, "userAgent");
    try {
      Object.defineProperty(window.navigator, "platform", { value: "Win32", configurable: true });
      Object.defineProperty(window.navigator, "userAgent", {
        value: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
        configurable: true,
      });
      const winRender = render(<FourPaneHarness initialConversationId="conv-1" initialThreadOpen={true} />);
      const winCollapse = screen.getByTestId("workspace-collapse-list-bell");
      expect(winCollapse.getAttribute("title")).toContain("Ctrl+Shift+S");
      expect(winCollapse.getAttribute("title")).not.toContain("⌘");
      fireEvent.click(winCollapse);
      const winExpand = screen.getByTestId("workspace-expand-list-bell");
      expect(winExpand.getAttribute("title")).toContain("Ctrl+Shift+S");
      expect(winExpand.getAttribute("title")).not.toContain("⌘");
      expect(formatWorkspaceShiftShortcut("E")).toBe("Ctrl+Shift+E");
      winRender.unmount();

      Object.defineProperty(window.navigator, "platform", { value: "MacIntel", configurable: true });
      Object.defineProperty(window.navigator, "userAgent", {
        value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
        configurable: true,
      });
      render(<FourPaneHarness initialConversationId="conv-1" initialThreadOpen={true} />);
      expect(screen.getByTestId("workspace-collapse-list-bell").getAttribute("title")).toContain("⌘⇧S");
      expect(formatWorkspaceShiftShortcut("E")).toBe("⌘⇧E");
    } finally {
      if (originalPlatform) {
        Object.defineProperty(window.navigator, "platform", originalPlatform);
      } else {
        delete (window.navigator as { platform?: string }).platform;
      }
      if (originalUA) {
        Object.defineProperty(window.navigator, "userAgent", originalUA);
      } else {
        delete (window.navigator as { userAgent?: string }).userAgent;
      }
    }
  });
});
