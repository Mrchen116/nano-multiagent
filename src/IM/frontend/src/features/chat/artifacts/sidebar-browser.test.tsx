import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import * as desktopApi from "../../../desktop/desktop-api";
import { resetDesktopDisplayZoomForTest } from "../../../desktop/desktop-display-zoom";
import {
  resetDesktopLinkRouterForTests,
  setCachedDesktopSidebarPreferences,
} from "../../../desktop/desktop-link-router";
import { DesktopSidebarEventsClient } from "../../../desktop/desktop-sidebar-stream";
import type { ArtifactTab } from "./artifact-types";
import { hasIntersectingOverlay } from "./overlay-occlusion";
import { SidebarBrowserView, type SidebarBrowserViewProps } from "./sidebar-browser-view";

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

function makeBrowserTab(overrides: Partial<Extract<ArtifactTab["source"], { kind: "browser" }>> = {}): ArtifactTab {
  const source: Extract<ArtifactTab["source"], { kind: "browser" }> = {
    kind: "browser",
    tabId: "web-1",
    url: null,
    runtimeState: "empty",
    canGoBack: false,
    canGoForward: false,
    zoomPercent: 100,
    ...overrides,
  };
  return {
    key: `browser:${source.tabId}`,
    title: source.title ?? (source.url ? new URL(source.url).host : "浏览器"),
    source,
    artifactKind: "browser",
    openedAt: Date.now(),
  };
}

function renderBrowserView(overrides: Partial<SidebarBrowserViewProps> = {}) {
  const onUpdateTab = vi.fn();
  const onEvictedTabs = vi.fn();
  const onDeleteRecent = vi.fn();
  const onDismissNotice = vi.fn();
  const onDismissDownload = vi.fn();
  const onToggleMute = vi.fn();

  const props: SidebarBrowserViewProps = {
    tab: makeBrowserTab(),
    conversationId: "conv-1",
    eventsClient: null,
    recentUrls: [],
    notice: null,
    download: null,
    findState: { active: 0, total: 0 },
    resizeDragging: false,
    focusAddressNonce: 0,
    toggleFindNonce: 0,
    reloadNonce: 0,
    onUpdateTab,
    onEvictedTabs,
    onDeleteRecent,
    onDismissNotice,
    onDismissDownload,
    onToggleMute,
    ...overrides,
  };

  const utils = render(<SidebarBrowserView {...props} />);
  return { ...utils, props, onUpdateTab, onEvictedTabs, onDeleteRecent, onDismissNotice, onDismissDownload, onToggleMute };
}

/** Controlled host: applies `onUpdateTab` updaters to real state so optimistic live flips render. */
function StatefulBrowser({
  initialTab,
  overrides = {},
}: {
  initialTab: ArtifactTab;
  overrides?: Partial<SidebarBrowserViewProps>;
}) {
  const [tab, setTab] = useState(initialTab);
  return (
    <SidebarBrowserView
      conversationId="conv-1"
      eventsClient={null}
      recentUrls={[]}
      notice={null}
      download={null}
      findState={{ active: 0, total: 0 }}
      resizeDragging={false}
      focusAddressNonce={0}
      toggleFindNonce={0}
      reloadNonce={0}
      onEvictedTabs={vi.fn()}
      onDeleteRecent={vi.fn()}
      onDismissNotice={vi.fn()}
      onDismissDownload={vi.fn()}
      onToggleMute={vi.fn()}
      {...overrides}
      tab={tab}
      onUpdateTab={updater => {
        setTab(prev => updater(prev));
        overrides.onUpdateTab?.(updater);
      }}
    />
  );
}

describe("feat-1031 M2: SidebarBrowserView & Overlay Occlusion", () => {
  beforeEach(() => {
    enableDesktopBoot();
    resetDesktopLinkRouterForTests();
    setCachedDesktopSidebarPreferences({ link_open_mode: "sidebar", search_engine: "google" });
    // jsdom reports zero-size rects; give the sidebar viewport a realistic laid-out rect so
    // bounds are measured like in a real window (other elements stay zero-sized).
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === "sidebar-browser-viewport"
        ? new DOMRect(800, 60, 460, 700)
        : new DOMRect(0, 0, 0, 0);
    });
  });

  afterEach(() => {
    cleanup();
    delete window.__CREWDEN_DESKTOP__;
    vi.restoreAllMocks();
  });

  it("renders blank view with Recent URLs, normalizes domains/localhost/search, and rejects dangerous schemes", async () => {
    const openSpy = vi.spyOn(desktopApi, "openDesktopSidebarBrowser").mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    const onDeleteRecent = vi.fn();

    render(
      <StatefulBrowser
        initialTab={makeBrowserTab()}
        overrides={{
          recentUrls: [
            {
              url: "https://v2.tauri.app/develop/",
              title: "Tauri v2 Docs",
              host: "v2.tauri.app",
              favicon_url: null,
              last_visited_at: Math.floor(Date.now() / 1000) - 120,
            },
          ],
          onDeleteRecent,
        }}
      />,
    );

    expect(screen.getByTestId("sidebar-browser-blank")).toBeTruthy();
    expect(screen.getByText("Tauri v2 Docs")).toBeTruthy();

    // Remove a recent entry.
    fireEvent.click(screen.getByLabelText(/移除 Tauri v2 Docs|Remove Tauri v2 Docs/i));
    expect(onDeleteRecent).toHaveBeenCalledWith("https://v2.tauri.app/develop/");

    // Dangerous scheme rejected inline without invoking backend open.
    const input = screen.getByTestId("sidebar-browser-address-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "file:///etc/hosts" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByTestId("sidebar-browser-error-banner")).toBeTruthy();
    expect(openSpy).not.toHaveBeenCalled();

    // IME composition Enter does not prematurely submit.
    fireEvent.change(input, { target: { value: "react hooks" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(openSpy).not.toHaveBeenCalled();

    // Normal Enter submits search engine query.
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          tab_id: "web-1",
          url: "https://www.google.com/search?q=react%20hooks",
        }),
      ),
    );
  });

  it("shows compact domain pill on live page, expands on click, and drives in-page Cmd+F search", async () => {
    vi.spyOn(desktopApi, "openDesktopSidebarBrowser").mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    const actSpy = vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });

    const liveTab = makeBrowserTab({
      url: "https://v2.tauri.app/develop/guides/",
      runtimeState: "live",
      canGoBack: true,
      canGoForward: false,
    });

    const { rerender, props } = renderBrowserView({
      tab: liveTab,
      findState: { active: 2, total: 5 },
    });

    // Blurred state shows compact domain pill.
    const pill = screen.getByTestId("sidebar-browser-domain-pill");
    expect(pill.textContent).toContain("v2.tauri.app");

    // Clicking domain pill enters edit mode with full URL; Esc restores compact pill.
    fireEvent.click(pill);
    const input = screen.getByTestId("sidebar-browser-address-input") as HTMLInputElement;
    expect(input.value).toBe("https://v2.tauri.app/develop/guides/");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.getByTestId("sidebar-browser-domain-pill")).toBeTruthy();

    // Toggle find bar via shortcut nonce, type query, navigate next/prev, close on Esc.
    rerender(<SidebarBrowserView {...props} toggleFindNonce={1} />);
    const findInput = screen.getByTestId("sidebar-browser-find-input");
    fireEvent.change(findInput, { target: { value: "tauri" } });
    expect(actSpy).toHaveBeenCalledWith({ tab_id: "web-1", action: "find_start", query: "tauri" });
    expect(screen.getByTestId("sidebar-browser-find-count").textContent).toBe("2 / 5");

    fireEvent.keyDown(findInput, { key: "Enter" });
    expect(actSpy).toHaveBeenCalledWith({ tab_id: "web-1", action: "find_next" });

    fireEvent.keyDown(findInput, { key: "Enter", shiftKey: true });
    expect(actSpy).toHaveBeenCalledWith({ tab_id: "web-1", action: "find_prev" });

    fireEvent.keyDown(findInput, { key: "Escape" });
    expect(actSpy).toHaveBeenCalledWith({ tab_id: "web-1", action: "find_stop" });
  });

  it("waits for a laid-out viewport before open from a blank tab and never uses placeholder bounds", async () => {
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === "sidebar-browser-viewport"
        ? new DOMRect(820, 96, 440, 640)
        : new DOMRect(0, 0, 0, 0);
    });
    render(<StatefulBrowser initialTab={makeBrowserTab()} />);

    const input = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(input, { target: { value: "https://bounds.example/" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://bounds.example/",
          bounds: { x: 820, y: 96, width: 440, height: 640 },
        }),
      ),
    );
    // The native WebView is only ever opened with the measured viewport rect.
    for (const call of openSpy.mock.calls) {
      expect((call[0] as { bounds: unknown }).bounds).toEqual({ x: 820, y: 96, width: 440, height: 640 });
    }
  });

  it("renders permission, external scheme, download reveal/cancel, crash, lazy restore, and localhost error states", async () => {
    const dlActionSpy = vi.spyOn(desktopApi, "actOnDesktopSidebarDownload").mockResolvedValue({ ok: true });
    const extSpy = vi.spyOn(desktopApi, "openDesktopExternal").mockResolvedValue();

    // 1. Lazy restore card does NOT auto-open on mount.
    const openSpy = vi.spyOn(desktopApi, "openDesktopSidebarBrowser").mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    const lazyView = render(
      <StatefulBrowser
        initialTab={makeBrowserTab({ url: "https://example.com/docs", runtimeState: "lazy_restore", title: "Docs" })}
      />,
    );
    expect(screen.getByTestId("sidebar-browser-lazy-restore")).toBeTruthy();
    expect(openSpy).not.toHaveBeenCalled();

    // Clicking Restore wakes the page and measures the freshly rendered viewport (never {0,0}).
    fireEvent.click(screen.getByRole("button", { name: /恢复页面|Restore page/i }));
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://example.com/docs",
          bounds: { x: 800, y: 60, width: 460, height: 700 },
        }),
      ),
    );
    lazyView.unmount();

    // 2. Crash recovery card.
    render(
      <StatefulBrowser
        initialTab={makeBrowserTab({ url: "https://heavy.example.com", runtimeState: "crashed" })}
      />,
    );
    expect(screen.getByTestId("sidebar-browser-crashed")).toBeTruthy();
    cleanup();

    // 3. Loopback unreachable error shows multiplayer localhost sharing hint and retries into loading state.
    const onUpdateTabSpy = vi.fn();
    render(
      <StatefulBrowser
        initialTab={makeBrowserTab({
          url: "http://localhost:5173",
          runtimeState: "error",
          errorMessage: "Connection refused",
          isLoopbackError: true,
        })}
        overrides={{ onUpdateTab: onUpdateTabSpy }}
      />,
    );
    expect(screen.getByTestId("sidebar-browser-loopback-hint")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /重试|Retry/i }));
    await waitFor(() => expect(openSpy).toHaveBeenCalledWith(expect.objectContaining({ url: "http://localhost:5173" })));
    await waitFor(() => expect(onUpdateTabSpy).toHaveBeenCalled());
    const retryUpdater = onUpdateTabSpy.mock.calls.at(-1)![0] as (t: ArtifactTab) => ArtifactTab;
    const retried = retryUpdater(
      makeBrowserTab({
        url: "http://localhost:5173",
        runtimeState: "error",
        errorMessage: "Connection refused",
        isLoopbackError: true,
      }),
    );
    expect(retried.isLoading).toBe(true);
    expect(retried.source.kind === "browser" && retried.source.runtimeState).toBe("live");
    cleanup();

    // 4. External scheme banner & completed download reveal action.
    render(
      <StatefulBrowser
        initialTab={makeBrowserTab({ url: "https://example.com", runtimeState: "live" })}
        overrides={{
          notice: { id: "n1", kind: "external_scheme", scheme: "mailto", url: "mailto:hi@example.com", message: "打开外部应用" },
          download: {
            downloadId: "dl-1",
            fileName: "report.pdf",
            status: "completed",
            receivedBytes: 2048,
            totalBytes: 2048,
          },
        }}
      />,
    );
    const actSpy = vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });
    fireEvent.click(screen.getByRole("button", { name: /允许打开|Allow/i }));
    expect(actSpy).toHaveBeenCalledWith({
      tab_id: "web-1",
      action: "open_external_scheme",
      url: "mailto:hi@example.com",
    });
    expect(extSpy).not.toHaveBeenCalledWith("mailto:hi@example.com");

    fireEvent.click(screen.getByRole("button", { name: /Finder|Explorer/i }));
    expect(dlActionSpy).toHaveBeenCalledWith("dl-1", "reveal");
  });

  it("keeps blocked-internal-port banner visible and preserves blank tab state on 403 rejection", async () => {
    vi.spyOn(desktopApi, "openDesktopSidebarBrowser").mockRejectedValue(
      new desktopApi.DesktopApiError(403, "protected port", "blocked_internal_port"),
    );
    let currentTab = makeBrowserTab({ url: null, runtimeState: "empty" });
    const observedStates: string[] = [];
    const onUpdateTab = vi.fn((updater: (tab: ArtifactTab) => ArtifactTab) => {
      currentTab = updater(currentTab);
      if (currentTab.source.kind === "browser") {
        observedStates.push(currentTab.source.runtimeState ?? "");
      }
    });
    render(
      <StatefulBrowser
        initialTab={currentTab}
        overrides={{ onUpdateTab }}
      />,
    );
    const input = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(input, { target: { value: "http://127.0.0.1:58229/chat" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.getByTestId("sidebar-browser-error-banner")).toBeTruthy());
    // The optimistic live flip is rolled back: the tab returns to its blank state for retry.
    await waitFor(() => {
      expect(currentTab.source.kind === "browser" && currentTab.source.url).toBeNull();
      expect(currentTab.source.kind === "browser" && currentTab.source.runtimeState).toBe("empty");
    });
    // Optimistic live flip happened first and was then rolled back, including the tab title.
    expect(observedStates).toContain("live");
    expect(currentTab.title).toBe("浏览器");
    expect(screen.getByTestId("sidebar-browser-blank")).toBeTruthy();
  });

  it("waits for a valid viewport rect before ensureLive opens a restored live tab", async () => {
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    let laidOut = false;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.dataset.testid === "sidebar-browser-viewport" && laidOut
        ? new DOMRect(800, 60, 460, 700)
        : new DOMRect(0, 0, 0, 0);
    });
    render(
      <StatefulBrowser
        initialTab={makeBrowserTab({ url: "https://restored.example/", runtimeState: "live" })}
      />,
    );
    // While the panel has no layout yet, ensureLive must not open with placeholder bounds.
    expect(openSpy).not.toHaveBeenCalled();
    laidOut = true;
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          url: "https://restored.example/",
          bounds: { x: 800, y: 60, width: 460, height: 700 },
        }),
      ),
    );
  });

  it("transitions empty -> error -> live/loading cleanly when retrying after an initial open failure", async () => {
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockRejectedValueOnce(new Error("create webview timed out"))
      .mockResolvedValueOnce({ ok: true, evicted_tab_ids: [] });
    vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });

    let currentTab = makeBrowserTab({ url: null, runtimeState: "empty" });
    render(
      <StatefulBrowser
        initialTab={currentTab}
        overrides={{
          onUpdateTab: updater => {
            currentTab = updater(currentTab);
          },
        }}
      />,
    );

    const input = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(input, { target: { value: "https://recover-after-empty.example.test/" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(currentTab.source.kind === "browser" && currentTab.source.runtimeState).toBe("error"));
    expect(screen.getByTestId("sidebar-browser-error")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /重试|Retry/i }));
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(currentTab.source.kind === "browser" && currentTab.source.runtimeState).toBe("live"));
    expect(currentTab.isLoading).toBe(true);
  });

  it("does not re-invoke openDesktopSidebarBrowser when props like findState or download re-render a live tab", async () => {
    const openSpy = vi.spyOn(desktopApi, "openDesktopSidebarBrowser").mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });
    const liveTab = makeBrowserTab({ url: "https://example.com/live", runtimeState: "live" });
    const { rerender, props } = renderBrowserView({ tab: liveTab, findState: { active: 0, total: 0 } });
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));

    // Re-rendering with fresh callback closures + new download/findState MUST NOT re-open or re-download.
    rerender(
      <SidebarBrowserView
        {...props}
        tab={liveTab}
        findState={{ active: 1, total: 4 }}
        download={{ downloadId: "dl-2", fileName: "a.txt", status: "downloading", receivedBytes: 10, totalBytes: 100 }}
        onUpdateTab={vi.fn()}
        onEvictedTabs={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("sidebar-browser-download-banner")).toBeTruthy());
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it("detects intersecting DOM portal overlays and triggers snapshot-before-hide occlusion", async () => {
    vi.spyOn(desktopApi, "openDesktopSidebarBrowser").mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    const snapSpy = vi
      .spyOn(desktopApi, "snapshotDesktopSidebarBrowser")
      .mockResolvedValue({ ok: true, snapshot_seq: 42, timed_out: false });
    const actSpy = vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });

    const { rerender, props } = renderBrowserView({
      tab: makeBrowserTab({ url: "https://example.com", runtimeState: "live" }),
      resizeDragging: false,
    });

    // Resize drag forces occlusion snapshot immediately.
    rerender(
      <SidebarBrowserView
        {...props}
        tab={makeBrowserTab({ url: "https://example.com", runtimeState: "live" })}
        resizeDragging={true}
      />,
    );

    await waitFor(() => expect(snapSpy).toHaveBeenCalledWith("web-1", true));
    await waitFor(() => {
      const img = screen.getByTestId("sidebar-browser-snapshot-img") as HTMLImageElement;
      expect(img.getAttribute("src")).toContain("tab_id=web-1");
      expect(img.getAttribute("src")).toContain("v=42");
    });

    // Ending resize drag restores live native view via show.
    rerender(
      <SidebarBrowserView
        {...props}
        tab={makeBrowserTab({ url: "https://example.com", runtimeState: "live" })}
        resizeDragging={false}
      />,
    );
    await waitFor(() => expect(actSpy).toHaveBeenCalledWith({ tab_id: "web-1", action: "show" }));

    // Direct portal geometry intersection check covers non-Radix createPortal overlays too.
    const vp = document.createElement("div");
    vp.getBoundingClientRect = () => new DOMRect(800, 80, 460, 700);
    document.body.appendChild(vp);
    const portalModal = document.createElement("div");
    portalModal.className = "desktop-link-ctx-menu";
    portalModal.getBoundingClientRect = () => new DOMRect(820, 120, 200, 120);
    document.body.appendChild(portalModal);
    expect(hasIntersectingOverlay(vp)).toBe(true);
    portalModal.remove();
    expect(hasIntersectingOverlay(vp)).toBe(false);
    vp.remove();
  });

  it("scales viewport CSS pixels by Desktop display zoom factor and re-syncs bounds in rAF on zoom events", async () => {
    resetDesktopDisplayZoomForTest();
    window.__CREWDEN_DESKTOP__ = {
      appVersion: "0.1.0",
      platform: "darwin-arm64",
      imOrigin: "https://im.example.test",
      storageKey: "https://im.example.test",
      contextEpoch: 1,
      workspaceMode: "remote",
      displayZoomPercent: 125,
    };

    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(400, 80, 320, 480));
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });
    const sendBounds = vi.fn();
    const clearCachedBounds = vi.fn();
    const mockEventsClient = {
      sendBounds,
      clearCachedBounds,
    } as unknown as SidebarBrowserViewProps["eventsClient"];

    try {
      renderBrowserView({
        tab: makeBrowserTab({ url: "https://example.com/zoomed", runtimeState: "live" }),
        eventsClient: mockEventsClient,
      });

      // Frame-0 open must scale CSS rect (400, 80, 320, 480) by 1.25 -> (500, 100, 400, 600).
      await waitFor(() =>
        expect(openSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            tab_id: "web-1",
            bounds: { x: 500, y: 100, width: 400, height: 600 },
          }),
        ),
      );
      await waitFor(() =>
        expect(sendBounds).toHaveBeenCalledWith("web-1", {
          x: 500,
          y: 100,
          width: 400,
          height: 600,
        }),
      );

      sendBounds.mockClear();
      clearCachedBounds.mockClear();

      // Host zoom change event updates global zoom to 140% and triggers clearCachedBounds + rAF sendBounds.
      (window as Window & { __CREWDEN_DISPLAY_ZOOM__?: number }).__CREWDEN_DISPLAY_ZOOM__ = 140;
      window.dispatchEvent(
        new CustomEvent(desktopWindowEvents.zoom, { detail: { zoom_percent: 140 } }),
      );

      expect(clearCachedBounds).toHaveBeenCalledWith("web-1");
      await waitFor(() =>
        expect(sendBounds).toHaveBeenCalledWith("web-1", {
          x: 560,
          y: 112,
          width: 448,
          height: 672,
        }),
      );
    } finally {
      rectSpy.mockRestore();
      resetDesktopDisplayZoomForTest();
    }
  });

  it("includes window.devicePixelRatio in bounds dedup key so mixed-DPI moves always resync", () => {
    const sent: string[] = [];
    const client = new DesktopSidebarEventsClient({ onEvent: () => {} });
    (client as unknown as { ws: { readyState: number; send: (data: string) => void } }).ws = {
      readyState: WebSocket.OPEN,
      send: (data: string) => {
        sent.push(data);
      },
    };
    const origDpr = window.devicePixelRatio;
    try {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
      client.sendBounds("web-1", { x: 800, y: 74, width: 420, height: 600 });
      // Same rect & same DPR is deduplicated.
      client.sendBounds("web-1", { x: 800, y: 74, width: 420, height: 600 });
      expect(sent).toHaveLength(1);

      // Moving to a 150%-DPI monitor with the exact same logical CSS rect MUST NOT be dropped.
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1.5 });
      client.sendBounds("web-1", { x: 800, y: 74, width: 420, height: 600 });
      expect(sent).toHaveLength(2);
      expect(JSON.parse(sent[1])).toEqual({
        type: "bounds",
        tab_id: "web-1",
        x: 800,
        y: 74,
        width: 420,
        height: 600,
      });
    } finally {
      Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: origDpr });
    }
  });

  it("keeps bounds retryable while the socket is connecting and replays the latest bounds on reconnect", () => {
    const sent: string[] = [];
    const client = new DesktopSidebarEventsClient({ onEvent: () => {} });
    const socket: { readyState: number; send: (data: string) => void } = {
      readyState: WebSocket.CONNECTING,
      send: (data: string) => {
        sent.push(data);
      },
    };
    (client as unknown as { ws: { readyState: number; send: (data: string) => void } }).ws = socket;

    // While connecting the frame is dropped, but the signature is not cached as sent.
    client.sendBounds("web-1", { x: 800, y: 74, width: 420, height: 600 });
    expect(sent).toHaveLength(0);
    socket.readyState = WebSocket.OPEN;
    client.sendBounds("web-1", { x: 800, y: 74, width: 420, height: 600 });
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0])).toEqual({
      type: "bounds",
      tab_id: "web-1",
      x: 800,
      y: 74,
      width: 420,
      height: 600,
    });

    // Same rect on an open socket stays deduplicated.
    client.sendBounds("web-1", { x: 800, y: 74, width: 420, height: 600 });
    expect(sent).toHaveLength(1);

    // A layout change while reconnecting is remembered and replayed once the socket opens.
    socket.readyState = WebSocket.CLOSED;
    client.sendBounds("web-1", { x: 810, y: 90, width: 430, height: 610 });
    expect(sent).toHaveLength(1);
    socket.readyState = WebSocket.OPEN;
    (client as unknown as { resendAfterOpen: () => void }).resendAfterOpen();
    expect(sent).toHaveLength(2);
    expect(JSON.parse(sent[1])).toEqual({
      type: "bounds",
      tab_id: "web-1",
      x: 810,
      y: 90,
      width: 430,
      height: 610,
    });

    // stop() forgets cached focus/bounds so a later open-replay sends nothing stale.
    client.stop();
    socket.readyState = WebSocket.OPEN;
    (client as unknown as { resendAfterOpen: () => void }).resendAfterOpen();
    expect(sent).toHaveLength(2);
  });
});
