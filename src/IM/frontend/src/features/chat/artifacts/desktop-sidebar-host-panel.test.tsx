import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DesktopSidebarEvent } from "../../../desktop/desktop-sidebar-stream";
import { useAuthStore } from "../../auth/auth-store";
import { ConversationSidebar, GLOBAL_CHAT_SEARCH_EVENT } from "../components/conversation-sidebar";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { DesktopSidebarHostPanel } from "./desktop-sidebar-host-panel";

let capturedOnEvent: ((ev: DesktopSidebarEvent) => void) | null = null;
const wsStartSpy = vi.fn();
const wsStopSpy = vi.fn();
const wsSendBoundsSpy = vi.fn();
const wsClearCachedBoundsSpy = vi.fn();
let mockWorkspaceLayout: {
  isDesktopFourPane: boolean;
  isDraggingResize: boolean;
  solved: {
    visible: { list: boolean; main: boolean; thread: boolean; side: boolean };
    widths: { list: number; main: number; thread: number; side: number };
    splitters: { s1: boolean; s2: boolean; s3: boolean };
  };
  toggleList: ReturnType<typeof vi.fn>;
  toggleThreadFocus: ReturnType<typeof vi.fn>;
  revealList: ReturnType<typeof vi.fn>;
} | null = null;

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
  };
});

vi.mock("../../../desktop/desktop-sidebar-stream", () => ({
  DesktopSidebarEventsClient: class {
    constructor(opts: { onEvent: (ev: DesktopSidebarEvent) => void }) {
      capturedOnEvent = opts.onEvent;
    }
    start() {
      wsStartSpy();
    }
    stop() {
      wsStopSpy();
    }
    sendSidebarFocus() {}
    sendBounds(...args: unknown[]) {
      wsSendBoundsSpy(...args);
    }
    clearCachedBounds(...args: unknown[]) {
      wsClearCachedBoundsSpy(...args);
    }
  },
}));

vi.mock("../use-workspace-layout", async importOriginal => {
  const actual = await importOriginal<typeof import("../use-workspace-layout")>();
  return {
    ...actual,
    useOptionalWorkspaceLayout: () => mockWorkspaceLayout,
  };
});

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

describe("DesktopSidebarHostPanel sub-WebView shortcut forwarding", () => {
  beforeEach(() => {
    capturedOnEvent = null;
    wsStartSpy.mockClear();
    wsStopSpy.mockClear();
    wsSendBoundsSpy.mockClear();
    wsClearCachedBoundsSpy.mockClear();
    enableDesktopBoot();
    useAuthStore.setState({
      accessToken: "test-token",
      user: { id: "u-1", username: "tester", display_name: "Tester", role: "member" },
    } as never);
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
  });

  afterEach(() => {
    cleanup();
    delete window.__CREWDEN_DESKTOP__;
    useAuthStore.setState({ accessToken: null, user: null } as never);
  });

  it("forwards global_search, toggle_conversation_list, and toggle_thread_focus from child WebView events", () => {
    const onGlobalSearch = vi.fn((ev: Event) => ev.preventDefault());
    window.addEventListener(GLOBAL_CHAT_SEARCH_EVENT, onGlobalSearch);
    try {
      render(
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
        </ArtifactWorkspaceProvider>,
      );

      expect(capturedOnEvent).toBeTypeOf("function");
      expect(wsStartSpy).toHaveBeenCalledTimes(1);

      act(() => {
        capturedOnEvent?.({ type: "shortcut", action: "global_search" });
        capturedOnEvent?.({ type: "shortcut", action: "toggle_conversation_list" });
        capturedOnEvent?.({ type: "shortcut", action: "toggle_thread_focus" });
      });

      expect(onGlobalSearch).toHaveBeenCalledTimes(1);
      expect(mockWorkspaceLayout?.toggleList).toHaveBeenCalledTimes(1);
      expect(mockWorkspaceLayout?.toggleThreadFocus).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(GLOBAL_CHAT_SEARCH_EVENT, onGlobalSearch);
    }
  });

  it("reveals a collapsed ConversationSidebar and focuses its search input after list visibility commits", async () => {
    const renderTree = () => (
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <ConversationSidebar
          conversations={[]}
          activeConversationId="conv-1"
          onSelect={vi.fn()}
          onNewGroup={vi.fn()}
          searchMessages={vi.fn().mockResolvedValue({ messages: [], conversations: [], contacts: [] })}
        />
        <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
      </ArtifactWorkspaceProvider>
    );

    const { rerender } = render(renderTree());

    act(() => {
      capturedOnEvent?.({ type: "shortcut", action: "global_search" });
    });

    expect(mockWorkspaceLayout?.revealList).toHaveBeenCalledTimes(1);
    const input = document.querySelector("input.chat-sidebar-search");
    expect(input).not.toBeNull();
    // Before React commits visible.list = true, focus has not yet fired prematurely.
    expect(document.activeElement).not.toBe(input);

    // Once WorkspaceLayout commits visible.list = true, the commit effect focuses the search input.
    mockWorkspaceLayout = {
      ...mockWorkspaceLayout!,
      solved: {
        ...mockWorkspaceLayout!.solved,
        visible: { ...mockWorkspaceLayout!.solved.visible, list: true },
        widths: { ...mockWorkspaceLayout!.solved.widths, list: 260 },
      },
    };
    rerender(renderTree());

    await waitFor(() => {
      expect(document.activeElement).toBe(input);
    });
  });

  it("allows docked GroupSettings but blocks alertdialog, distillMode, and non-four-pane list toggle", () => {
    const dockedSettings = document.createElement("div");
    dockedSettings.setAttribute("role", "dialog");
    dockedSettings.className = "group-settings-drawer group-settings-drawer--docked";
    document.body.appendChild(dockedSettings);

    const { rerender } = render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <ConversationSidebar
          conversations={[]}
          activeConversationId="conv-1"
          onSelect={vi.fn()}
          onNewGroup={vi.fn()}
          distillMode={false}
          searchMessages={vi.fn().mockResolvedValue({ messages: [], conversations: [], contacts: [] })}
        />
        <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
      </ArtifactWorkspaceProvider>,
    );

    try {
      // Docked GroupSettings must NOT block global_search or toggle_conversation_list.
      act(() => {
        capturedOnEvent?.({ type: "shortcut", action: "global_search" });
        capturedOnEvent?.({ type: "shortcut", action: "toggle_conversation_list" });
      });
      expect(mockWorkspaceLayout?.revealList).toHaveBeenCalledTimes(1);
      expect(mockWorkspaceLayout?.toggleList).toHaveBeenCalledTimes(1);

      // Alertdialog MUST block both global_search and toggle_conversation_list.
      const alertDialog = document.createElement("div");
      alertDialog.setAttribute("role", "alertdialog");
      document.body.appendChild(alertDialog);
      try {
        act(() => {
          capturedOnEvent?.({ type: "shortcut", action: "global_search" });
          capturedOnEvent?.({ type: "shortcut", action: "toggle_conversation_list" });
        });
        expect(mockWorkspaceLayout?.revealList).toHaveBeenCalledTimes(1);
        expect(mockWorkspaceLayout?.toggleList).toHaveBeenCalledTimes(1);
      } finally {
        alertDialog.remove();
      }

      // distillMode suppresses global_search without leaking to fallback focusGlobalChatSearch.
      rerender(
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <ConversationSidebar
            conversations={[]}
            activeConversationId="conv-1"
            onSelect={vi.fn()}
            onNewGroup={vi.fn()}
            distillMode={true}
            searchMessages={vi.fn().mockResolvedValue({ messages: [], conversations: [], contacts: [] })}
          />
          <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
        </ArtifactWorkspaceProvider>,
      );
      act(() => {
        capturedOnEvent?.({ type: "shortcut", action: "global_search" });
      });
      expect(mockWorkspaceLayout?.revealList).toHaveBeenCalledTimes(1);

      // Narrow (<1024px) mode must not toggle userCollapsedList via sub-WebView shortcut.
      mockWorkspaceLayout = { ...mockWorkspaceLayout!, isDesktopFourPane: false };
      rerender(
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <DesktopSidebarHostPanel asDrawer={true} availableRowWidth={820} />
        </ArtifactWorkspaceProvider>,
      );
      act(() => {
        capturedOnEvent?.({ type: "shortcut", action: "toggle_conversation_list" });
      });
      expect(mockWorkspaceLayout?.toggleList).toHaveBeenCalledTimes(1);
    } finally {
      dockedSettings.remove();
    }
  });

  it("blocks sub-WebView workspace shortcuts while a modal dialog is open and avoids WS churn on layout updates", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.appendChild(dialog);
    const fallbackInput = document.createElement("input");
    fallbackInput.className = "chat-sidebar-search";
    document.body.appendChild(fallbackInput);

    try {
      const { rerender } = render(
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
        </ArtifactWorkspaceProvider>,
      );

      act(() => {
        capturedOnEvent?.({ type: "shortcut", action: "global_search" });
        capturedOnEvent?.({ type: "shortcut", action: "toggle_conversation_list" });
        capturedOnEvent?.({ type: "shortcut", action: "toggle_thread_focus" });
      });

      expect(document.activeElement).not.toBe(fallbackInput);
      expect(mockWorkspaceLayout?.toggleList).not.toHaveBeenCalled();
      expect(mockWorkspaceLayout?.toggleThreadFocus).not.toHaveBeenCalled();

      // Updating workspaceLayout object identity must not reconnect the sidebar events WebSocket.
      mockWorkspaceLayout = {
        ...mockWorkspaceLayout!,
        isDraggingResize: true,
      };
      rerender(
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
        </ArtifactWorkspaceProvider>,
      );
      expect(wsStartSpy).toHaveBeenCalledTimes(1);
      expect(wsStopSpy).toHaveBeenCalledTimes(0);
    } finally {
      dialog.remove();
      fallbackInput.remove();
    }
  });

  it("ignores passive nav_state events while a browser tab is in error state and recovers on active load events", async () => {
    let latestRuntimeState: string | undefined;
    let openedTabId = "";

    function Observer() {
      const ws = useArtifactWorkspace();
      const browserTab = ws.tabs.find(t => t.source.kind === "browser");
      if (browserTab && browserTab.source.kind === "browser") {
        openedTabId = browserTab.source.tabId;
        latestRuntimeState = browserTab.source.runtimeState;
      }
      return (
        <button type="button" data-testid="open-browser-btn" onClick={() => ws.openBrowserTab("https://bad.example.test/")}>
          open
        </button>
      );
    }

    const { getByTestId } = render(
      <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
        <Observer />
        <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
      </ArtifactWorkspaceProvider>,
    );

    act(() => {
      getByTestId("open-browser-btn").click();
    });
    expect(openedTabId).not.toBe("");

    act(() => {
      capturedOnEvent?.({
        type: "navigation_failed",
        tab_id: openedTabId,
        conversation_id: "conv-1",
        url: "https://bad.example.test/",
        code: 0,
        message: "页面加载失败",
        is_loopback: false,
      });
    });
    expect(latestRuntimeState).toBe("error");

    // Passive error-page title/history update (no is_loading transition) MUST NOT clobber error state.
    act(() => {
      capturedOnEvent?.({
        type: "nav_state",
        tab_id: openedTabId,
        conversation_id: "conv-1",
        title: "chrome-error",
        can_go_back: false,
        can_go_forward: false,
      });
    });
    expect(latestRuntimeState).toBe("error");

    // Explicit navigation start (is_loading: true) recovers back to live.
    act(() => {
      capturedOnEvent?.({
        type: "nav_state",
        tab_id: openedTabId,
        conversation_id: "conv-1",
        url: "https://bad.example.test/",
        is_loading: true,
      });
    });
    expect(latestRuntimeState).toBe("live");
  });

  it("passes the connected sidebar events client to browser views and syncs child WebView bounds", async () => {
    // jsdom reports zero-size rects; give the sidebar viewport a laid-out rect to measure.
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return this.dataset.testid === "sidebar-browser-viewport"
          ? new DOMRect(800, 60, 460, 700)
          : new DOMRect(0, 0, 0, 0);
      });
    try {
      function Opener() {
        const ws = useArtifactWorkspace();
        return (
          <button
            type="button"
            data-testid="open-browser-btn"
            onClick={() => ws.openBrowserTab("https://bounds.example.test/")}
          >
            open
          </button>
        );
      }

      const { getByTestId } = render(
        <ArtifactWorkspaceProvider conversationId="conv-1" inventory={[]}>
          <Opener />
          <DesktopSidebarHostPanel asDrawer={false} availableRowWidth={1440} />
        </ArtifactWorkspaceProvider>,
      );

      act(() => {
        getByTestId("open-browser-btn").click();
      });

      // The events client is created in an effect after mount; its bounds sync only works
      // once the host passes it to SidebarBrowserView through state (not a stale ref).
      await waitFor(() => expect(wsSendBoundsSpy).toHaveBeenCalled());
      expect(wsSendBoundsSpy.mock.calls[0]?.[1]).toMatchObject({
        x: 800,
        y: 60,
        width: 460,
        height: 700,
      });
    } finally {
      rectSpy.mockRestore();
    }
  });
});
