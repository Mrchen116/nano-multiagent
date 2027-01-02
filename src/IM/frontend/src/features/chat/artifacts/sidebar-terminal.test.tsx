import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";
import {
  resetDesktopLinkRouterForTests,
  setCachedDesktopSidebarPreferences,
} from "../../../desktop/desktop-link-router";
import { useAuthStore } from "../../auth/auth-store";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import type { ArtifactTab } from "./artifact-types";
import { DesktopSidebarHostPanel } from "./desktop-sidebar-host-panel";
import * as terminalRuntime from "./sidebar-terminal-runtime";
import { SidebarTerminalView } from "./sidebar-terminal-view";

function enableDesktopBoot(): void {
  window.__CREWDEN_DESKTOP__ = {
    appVersion: "0.1.0",
    platform: "darwin-arm64",
    imOrigin: "https://im.example.test",
    storageKey: "https://im.example.test",
    contextEpoch: 1,
    workspaceMode: "remote",
  };
}

function makeFakePooledTerminal(
  tabId: string,
  metaOverrides: Partial<terminalRuntime.PooledTerminalMetadata> = {},
): terminalRuntime.PooledTerminalInstance {
  const listeners = new Set<(m: terminalRuntime.PooledTerminalMetadata) => void>();
  const containerEl = document.createElement("div");
  containerEl.setAttribute("data-testid", `fake-xterm-${tabId}`);
  const entry: terminalRuntime.PooledTerminalInstance = {
    tabId,
    containerEl,
    terminal: {} as never,
    fitAddon: {} as never,
    searchAddon: {} as never,
    stream: null,
    meta: {
      sessionId: "term-sess-1",
      cwd: "/Users/test/workspace",
      cwdLabel: "~/workspace",
      shellName: "zsh",
      status: "running",
      exitCode: null,
      errorMessage: null,
      truncatedCount: 0,
      searchMatch: { active: 0, total: 0 },
      ...metaOverrides,
    },
    listeners,
    fitAndSync: vi.fn(),
    focus: vi.fn(),
    find: vi.fn((query: string) => {
      entry.meta = {
        ...entry.meta,
        searchMatch: query ? { active: 1, total: 3 } : { active: 0, total: 0 },
      };
      listeners.forEach(fn => fn(entry.meta));
    }),
    clearFind: vi.fn(() => {
      entry.meta = { ...entry.meta, searchMatch: { active: 0, total: 0 } };
      listeners.forEach(fn => fn(entry.meta));
    }),
    reconnect: vi.fn(),
    restart: vi.fn(),
  };
  return entry;
}

describe("feat-1031 M3: SidebarTerminalView & active-child close guard", () => {
  beforeEach(() => {
    enableDesktopBoot();
    resetDesktopLinkRouterForTests();
    setCachedDesktopSidebarPreferences({ link_open_mode: "sidebar", search_engine: "google" });
    useAuthStore.setState({
      accessToken: "tok-1",
      user: { id: "user-1", username: "alice", display_name: "Alice" } as never,
    });
  });

  afterEach(() => {
    cleanup();
    delete window.__CREWDEN_DESKTOP__;
    vi.restoreAllMocks();
  });

  it("renders single-line terminal header, supports Cmd+F output search, truncation notice, and atomic restart/close", async () => {
    const fakeEntry = makeFakePooledTerminal("term-1", { status: "running" });
    vi.spyOn(terminalRuntime, "ensurePooledTerminal").mockReturnValue(fakeEntry);
    const closeSpy = vi.spyOn(desktopApi, "closeDesktopSidebarTerminal").mockResolvedValue({ ok: true });

    const tab: ArtifactTab = {
      key: "terminal:term-1",
      title: "终端",
      source: { kind: "terminal", tabId: "term-1", sessionId: "term-sess-1" },
      artifactKind: "terminal",
      openedAt: Date.now(),
    };
    const onUpdateTab = vi.fn();
    const onCloseTab = vi.fn();

    const { rerender } = render(
      <SidebarTerminalView
        tab={tab}
        conversationId="conv-1"
        findNonce={0}
        onUpdateTab={onUpdateTab}
        onCloseTab={onCloseTab}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("fake-xterm-term-1")).toBeTruthy());
    expect(screen.getByTestId("sidebar-terminal-cwd").textContent).toBe("~/workspace");

    // Cmd+F shortcut opens search bar, queries SearchAddon, supports Enter/Shift+Enter & Esc.
    rerender(
      <SidebarTerminalView
        tab={tab}
        conversationId="conv-1"
        findNonce={1}
        onUpdateTab={onUpdateTab}
        onCloseTab={onCloseTab}
      />,
    );
    const findInput = screen.getByTestId("sidebar-terminal-find-input");
    fireEvent.change(findInput, { target: { value: "localhost" } });
    expect(fakeEntry.find).toHaveBeenCalledWith("localhost", "start");
    await waitFor(() => expect(screen.getByTestId("sidebar-terminal-find-count").textContent).toBe("1 / 3"));

    fireEvent.keyDown(findInput, { key: "Enter" });
    expect(fakeEntry.find).toHaveBeenCalledWith("localhost", "next");

    fireEvent.keyDown(findInput, { key: "Escape" });
    expect(fakeEntry.clearFind).toHaveBeenCalled();

    // Shell exit retains output and displays exit code banner with Restart & Close actions.
    fakeEntry.meta = { ...fakeEntry.meta, status: "disconnected", errorMessage: null };
    fakeEntry.listeners.forEach(fn => fn(fakeEntry.meta));
    await waitFor(() => expect(screen.getByTestId("sidebar-terminal-banner-reconnect")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-terminal-banner-reconnect"));
    expect(fakeEntry.reconnect).toHaveBeenCalledTimes(1);
    expect(closeSpy).not.toHaveBeenCalled();

    fakeEntry.meta = { ...fakeEntry.meta, status: "exited", exitCode: 130 };
    fakeEntry.listeners.forEach(fn => fn(fakeEntry.meta));

    await waitFor(() => expect(screen.getByTestId("sidebar-terminal-exit-banner")).toBeTruthy());
    expect(screen.getByTestId("sidebar-terminal-exit-banner").textContent).toContain("130");

    // High-output omissions are shown inline inside the terminal stream without adding a top banner.
    fakeEntry.meta = { ...fakeEntry.meta, truncatedCount: 4 };
    fakeEntry.listeners.forEach(fn => fn(fakeEntry.meta));
    expect(screen.queryByTestId("sidebar-terminal-truncated-banner")).toBeNull();

    fireEvent.click(screen.getByTestId("sidebar-terminal-banner-restart"));
    await waitFor(() => expect(fakeEntry.restart).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("sidebar-terminal-banner-close"));
    expect(onCloseTab).toHaveBeenCalled();
  });

  it("does not detach or remount xterm container when parent re-renders with new inline onUpdateTab callbacks", async () => {
    const fakeEntry = makeFakePooledTerminal("term-stable", { status: "running" });
    const ensureSpy = vi.spyOn(terminalRuntime, "ensurePooledTerminal").mockReturnValue(fakeEntry);
    const removeSpy = vi.spyOn(fakeEntry.containerEl, "remove");

    const tab: ArtifactTab = {
      key: "terminal:term-stable",
      title: "终端 · ~/workspace",
      source: {
        kind: "terminal",
        tabId: "term-stable",
        sessionId: "term-sess-1",
        cwd: "/Users/test/workspace",
        cwdLabel: "~/workspace",
        shellName: "zsh",
        exitCode: null,
      },
      artifactKind: "terminal",
      openedAt: Date.now(),
    };

    const { rerender } = render(
      <SidebarTerminalView
        tab={tab}
        conversationId="conv-1"
        findNonce={0}
        onUpdateTab={() => {}}
        onCloseTab={() => {}}
      />,
    );

    await waitFor(() => expect(screen.getByTestId("fake-xterm-term-stable")).toBeTruthy());
    expect(ensureSpy).toHaveBeenCalledTimes(1);

    // Re-render multiple times with fresh inline callbacks (simulating host panel state updates during typing).
    rerender(
      <SidebarTerminalView
        tab={tab}
        conversationId="conv-1"
        findNonce={0}
        onUpdateTab={() => {}}
        onCloseTab={() => {}}
      />,
    );
    rerender(
      <SidebarTerminalView
        tab={tab}
        conversationId="conv-1"
        findNonce={0}
        onUpdateTab={() => {}}
        onCloseTab={() => {}}
      />,
    );

    expect(ensureSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).not.toHaveBeenCalled();
  });

  it("prompts before closing a terminal with an active child process and closes idle terminals immediately", async () => {
    vi.spyOn(desktopApi, "getDesktopSidebarState").mockResolvedValue({
      context_epoch: 1,
      preferences: { link_open_mode: "sidebar", search_engine: "google" },
      conversations: [],
      recent_urls: [],
      active_audio: [],
    });
    vi.spyOn(desktopApi, "prepareDesktopSidebarEvents").mockRejectedValue(new Error("ws disabled in unit test"));
    const statusSpy = vi.spyOn(desktopApi, "getDesktopSidebarTerminalStatus");

    const fakeEntry = makeFakePooledTerminal("term-live", { sessionId: "sess-busy" });
    vi.spyOn(terminalRuntime, "ensurePooledTerminal").mockImplementation(opts => {
      fakeEntry.tabId = opts.tabId;
      return fakeEntry;
    });
    vi.spyOn(terminalRuntime, "getPooledTerminalMeta").mockReturnValue(fakeEntry.meta);

    function Harness() {
      const ws = useArtifactWorkspace();
      return (
        <div>
          <button type="button" data-testid="open-term" onClick={() => ws.openTerminalTab({ agentId: "agent-1" })}>
            open
          </button>
          <span data-testid="tab-count">{ws.tabs.length}</span>
          <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1200} />
        </div>
      );
    }

    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <Harness />
      </ArtifactWorkspaceProvider>,
    );

    fireEvent.click(screen.getByTestId("open-term"));
    expect(screen.getByTestId("tab-count").textContent).toBe("1");

    // 1. Busy child -> shows confirmation modal, Cancel preserves tab.
    statusSpy.mockResolvedValueOnce({
      running: true,
      exit_code: null,
      has_active_child: true,
      active_process_name: "sleep",
    });
    const tabCloseBtn = document.querySelector(".artifact-tab-close") as HTMLButtonElement;
    expect(tabCloseBtn).toBeTruthy();
    fireEvent.click(tabCloseBtn);
    await waitFor(() => expect(screen.getByTestId("sidebar-terminal-close-confirm-modal")).toBeTruthy());
    expect(screen.getByTestId("sidebar-terminal-close-confirm-modal").textContent).toContain("sleep");

    fireEvent.click(screen.getByTestId("sidebar-terminal-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("sidebar-terminal-close-confirm-modal")).toBeNull());
    expect(screen.getByTestId("tab-count").textContent).toBe("1");

    // 2. Confirm closes tab cleanly.
    statusSpy.mockResolvedValueOnce({
      running: true,
      exit_code: null,
      has_active_child: true,
      active_process_name: "sleep",
    });
    fireEvent.click(document.querySelector(".artifact-tab-close") as HTMLButtonElement);
    await waitFor(() => expect(screen.getByTestId("sidebar-terminal-confirm-kill")).toBeTruthy());
    fireEvent.click(screen.getByTestId("sidebar-terminal-confirm-kill"));
    await waitFor(() => expect(screen.getByTestId("tab-count").textContent).toBe("0"));

    // 3. Idle terminal closes immediately with zero confirmation modal.
    fireEvent.click(screen.getByTestId("open-term"));
    expect(screen.getByTestId("tab-count").textContent).toBe("1");
    statusSpy.mockResolvedValueOnce({
      running: true,
      exit_code: null,
      has_active_child: false,
      active_process_name: null,
    });
    fireEvent.click(document.querySelector(".artifact-tab-close") as HTMLButtonElement);
    await waitFor(() => expect(screen.getByTestId("tab-count").textContent).toBe("0"));
    expect(screen.queryByTestId("sidebar-terminal-close-confirm-modal")).toBeNull();
  });

  it("guards handleRestart when view unmounts or switches to another tabId before restart resolves", async () => {
    const restartSpy = vi.spyOn(terminalRuntime, "restartPooledTerminal").mockReturnValue(true);
    const ensureSpy = vi.spyOn(terminalRuntime, "ensurePooledTerminal").mockImplementation(opts =>
      makeFakePooledTerminal(opts.tabId, { status: "starting" }),
    );
    const tabA: ArtifactTab = {
      key: "terminal:term-a",
      title: "终端 A",
      source: { kind: "terminal", tabId: "term-a", sessionId: null },
      artifactKind: "terminal",
      openedAt: Date.now(),
    };

    const { unmount } = render(
      <SidebarTerminalView
        tab={tabA}
        conversationId="conv-1"
        findNonce={0}
        onUpdateTab={() => {}}
        onCloseTab={() => {}}
      />,
    );

    // Trigger restart before dynamic import finishes hydrating instanceRef, then immediately unmount.
    fireEvent.click(screen.getByTestId("sidebar-terminal-restart-btn"));
    unmount();
    await Promise.resolve();
    await Promise.resolve();

    expect(restartSpy).not.toHaveBeenCalled();
    expect(ensureSpy).not.toHaveBeenCalled();
  });
});
