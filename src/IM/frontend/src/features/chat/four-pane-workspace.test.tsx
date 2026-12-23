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
import { DEFAULT_PANE_WIDTHS, WORKSPACE_LAYOUT_STORAGE_KEY } from "./workspace-layout";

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
});
