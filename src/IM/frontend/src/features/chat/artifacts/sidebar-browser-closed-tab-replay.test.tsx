import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetDesktopLinkRouterForTests } from "../../../desktop/desktop-link-router";
import { DesktopSidebarEventsClient } from "../../../desktop/desktop-sidebar-stream";
import { useAuthStore } from "../../auth/auth-store";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { DesktopSidebarHostPanel } from "./desktop-sidebar-host-panel";

class MockSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = MockSocket.CONNECTING;
  sent: string[] = [];
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(url: string) {
    this.url = url;
    sockets.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = MockSocket.CLOSED;
  }
}

let sockets: MockSocket[] = [];

vi.mock("../../../desktop/desktop-api", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    getDesktopSidebarState: vi.fn().mockResolvedValue({
      context_epoch: 1,
      preferences: { link_open_mode: "sidebar", search_engine: "google" },
      conversations: [],
      recent_urls: [],
      active_audio: [],
    }),
    getDesktopSidebarTerminalStatus: vi.fn().mockResolvedValue({ running: false, process_name: null }),
    openDesktopSidebarBrowser: vi.fn().mockResolvedValue({ ok: true, evicted_tab_ids: [] }),
    actOnDesktopSidebarBrowser: vi.fn().mockResolvedValue({ ok: true }),
    deleteDesktopSidebarRecent: vi.fn().mockResolvedValue({ ok: true }),
    prepareDesktopSidebarEvents: vi.fn().mockResolvedValue({ ticket: "ticket-1" }),
    snapshotDesktopSidebarBrowser: vi.fn().mockResolvedValue({ ok: true, snapshot_seq: 0, timed_out: false }),
  };
});

vi.mock("../use-workspace-layout", async importOriginal => {
  const actual = await importOriginal<typeof import("../use-workspace-layout")>();
  return {
    ...actual,
    useOptionalWorkspaceLayout: () => mockWorkspaceLayout,
  };
});

let mockWorkspaceLayout: unknown = null;

let workspace: ReturnType<typeof useArtifactWorkspace> | null = null;
function WorkspaceBridge() {
  workspace = useArtifactWorkspace();
  return null;
}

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

describe("DesktopSidebarHostPanel closed-tab bounds cache", () => {
  beforeEach(() => {
    sockets = [];
    workspace = null;
    mockWorkspaceLayout = {
      isDesktopFourPane: true,
      isDraggingResize: false,
      solved: {
        visible: { list: false, main: true, thread: true, side: true },
        widths: { list: 0, main: 420, thread: 420, side: 420 },
        splitters: { s1: false, s2: true, s3: true },
      },
      toggleList: vi.fn(),
      toggleThreadFocus: vi.fn(),
      revealList: vi.fn(),
    };
    enableDesktopBoot();
    resetDesktopLinkRouterForTests();
    vi.stubGlobal("WebSocket", MockSocket);
    useAuthStore.setState({
      accessToken: "test-token",
      user: { id: "u-1", username: "tester", display_name: "Tester", role: "member" },
    } as never);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === "sidebar-browser-viewport"
        ? new DOMRect(800, 60, 460, 700)
        : new DOMRect(0, 0, 0, 0);
    });
  });

  afterEach(() => {
    cleanup();
    delete window.__CREWDEN_DESKTOP__;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useAuthStore.setState({ accessToken: null, user: null } as never);
  });

  it("drops cached bounds when a tab closes so a later socket open does not replay it", async () => {
    const sendBoundsSpy = vi.spyOn(DesktopSidebarEventsClient.prototype, "sendBounds");
    const onTabClosed = vi.fn();
    render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]} onTabClosed={onTabClosed}>
        <WorkspaceBridge />
        <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
      </ArtifactWorkspaceProvider>,
    );

    await waitFor(() => expect(sockets).toHaveLength(1));
    expect(sockets[0]!.readyState).toBe(MockSocket.CONNECTING);
    expect(sockets[0]!.onopen).toBeTypeOf("function");

    const closedTabId = workspace!.openBrowserTab("https://closed.example.test/");
    await waitFor(() => expect(sendBoundsSpy).toHaveBeenCalledWith(closedTabId, expect.anything()));
    expect(sockets[0]!.sent).toEqual([]);

    const tabKey = workspace!.tabs.find(t => t.source.kind === "browser" && t.source.tabId === closedTabId)?.key;
    expect(tabKey).toBeTruthy();
    await act(async () => {
      workspace!.closeTab(tabKey!);
      await Promise.resolve();
    });
    await waitFor(() => expect(onTabClosed).toHaveBeenCalledTimes(1));
    expect(workspace!.tabs).toHaveLength(0);
    expect(document.querySelector('[data-testid="sidebar-browser-viewport"]')).toBeNull();

    // The socket opens after the tab closed: no bounds frame for the closed tab may be replayed.
    sockets[0]!.readyState = MockSocket.OPEN;
    act(() => {
      sockets[0]!.onopen?.();
    });
    expect(sockets[0]!.sent).toEqual([]);

    // Opening another tab still replays its bounds on the next socket open.
    const openTabId = workspace!.openBrowserTab("https://open.example.test/");
    await waitFor(() => expect(sendBoundsSpy).toHaveBeenCalledWith(openTabId, expect.anything()));
    await waitFor(() =>
      expect(sockets[0]!.sent.some(frame => frame.includes(openTabId))).toBe(true),
    );
    sockets[0]!.sent = [];
    sockets[0]!.readyState = MockSocket.CLOSED;
    sockets[0]!.readyState = MockSocket.OPEN;
    act(() => {
      sockets[0]!.onopen?.();
    });
    const replayed = sockets[0]!.sent.map(frame => JSON.parse(frame) as { type: string; tab_id?: string });
    expect(replayed.filter(frame => frame.type === "bounds").map(frame => frame.tab_id)).toEqual([openTabId]);
  });
});
