import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as desktopApi from "../../../desktop/desktop-api";
import {
  resetDesktopLinkRouterForTests,
  setCachedDesktopSidebarPreferences,
} from "../../../desktop/desktop-link-router";
import type { ArtifactTab } from "./artifact-types";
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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderControlledBrowser(initialTab: ArtifactTab) {
  let currentTab = initialTab;
  const baseProps: Omit<SidebarBrowserViewProps, "tab" | "onUpdateTab"> = {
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
    onEvictedTabs: vi.fn(),
    onDeleteRecent: vi.fn(),
    onDismissNotice: vi.fn(),
    onDismissDownload: vi.fn(),
    onToggleMute: vi.fn(),
  };

  let rerenderFn!: (ui: React.ReactElement) => void;
  const onUpdateTab = vi.fn((updater: (tab: ArtifactTab) => ArtifactTab) => {
    currentTab = updater(currentTab);
    rerenderFn(<SidebarBrowserView {...baseProps} tab={currentTab} onUpdateTab={onUpdateTab} />);
  });

  const utils = render(<SidebarBrowserView {...baseProps} tab={currentTab} onUpdateTab={onUpdateTab} />);
  rerenderFn = utils.rerender;

  return {
    ...utils,
    baseProps,
    onUpdateTab,
    getTab: () => currentTab,
    getBrowserSource: () => {
      if (currentTab.source.kind !== "browser") {
        throw new Error(`Expected browser source, got ${currentTab.source.kind}`);
      }
      return currentTab.source;
    },
    setTab: (next: ArtifactTab) => {
      currentTab = next;
      rerenderFn(<SidebarBrowserView {...baseProps} tab={currentTab} onUpdateTab={onUpdateTab} />);
    },
  };
}

describe("SidebarBrowserView navigation generation guard", () => {
  beforeEach(() => {
    enableDesktopBoot();
    resetDesktopLinkRouterForTests();
    setCachedDesktopSidebarPreferences({ link_open_mode: "sidebar", search_engine: "google" });
    // jsdom reports zero-size rects; give the mounted viewport a laid-out rect to measure.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(800, 60, 460, 700),
    );
  });

  afterEach(() => {
    cleanup();
    delete window.__CREWDEN_DESKTOP__;
    vi.restoreAllMocks();
  });

  it("keeps the newer URL when two rapid cold-start submissions resolve out of order (B before A)", async () => {
    const firstReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const secondReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);
    vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });

    const { getTab, getBrowserSource } = renderControlledBrowser(makeBrowserTab({ url: null, runtimeState: "empty" }));

    const input = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(input, { target: { value: "https://first.example/" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
    // Submitting switches the optimistic live address bar to a pill; re-enter edit mode
    // the way a user does before submitting the second URL.
    fireEvent.click(screen.getByTestId("sidebar-browser-domain-pill"));
    const secondInput = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(secondInput, { target: { value: "https://second.example/" } });
    fireEvent.keyDown(secondInput, { key: "Enter" });

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(2));
    expect(openSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        tab_id: "web-1",
        url: "https://first.example/",
        force_navigate: true,
      }),
    );
    expect(openSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        tab_id: "web-1",
        url: "https://second.example/",
        force_navigate: true,
      }),
    );

    // Second request resolves first -> UI switches to second.example.
    await act(async () => {
      secondReq.resolve({ ok: true, evicted_tab_ids: [] });
      await secondReq.promise;
    });
    expect(getBrowserSource().url).toBe("https://second.example/");
    expect(getTab().title).toBe("second.example");

    // Stale first request resolves late -> MUST NOT clobber second.example.
    await act(async () => {
      firstReq.resolve({ ok: true, evicted_tab_ids: [] });
      await firstReq.promise;
    });
    expect(getBrowserSource().url).toBe("https://second.example/");
    expect(getTab().title).toBe("second.example");
    expect(screen.getByTestId("sidebar-browser-domain-pill").textContent).toContain("second.example");
  });

  it("ignores a late failure from an earlier submission without clobbering live state or clearing initialization", async () => {
    const firstReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const secondReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);
    const actSpy = vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });

    const { getTab, getBrowserSource } = renderControlledBrowser(makeBrowserTab({ url: null, runtimeState: "empty" }));

    const input = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(input, { target: { value: "https://first.example/" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByTestId("sidebar-browser-domain-pill"));
    const secondInput = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(secondInput, { target: { value: "https://second.example/" } });
    fireEvent.keyDown(secondInput, { key: "Enter" });
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(2));

    await act(async () => {
      secondReq.resolve({ ok: true, evicted_tab_ids: [] });
      await secondReq.promise;
    });
    expect(getBrowserSource().runtimeState).toBe("live");
    expect(getBrowserSource().url).toBe("https://second.example/");

    // Stale first request rejects late -> MUST NOT turn tab into error or wipe live initialization.
    await act(async () => {
      firstReq.reject(new Error("first request timed out"));
      await Promise.resolve();
    });
    expect(getBrowserSource().runtimeState).toBe("live");
    expect(getBrowserSource().url).toBe("https://second.example/");
    expect(screen.queryByTestId("sidebar-browser-error")).toBeNull();
    expect(screen.queryByTestId("sidebar-browser-error-banner")).toBeNull();

    // Navigating again on the live tab uses fast `navigate` action (proving live state remained intact).
    fireEvent.click(screen.getByTestId("sidebar-browser-domain-pill"));
    const liveInput = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(liveInput, { target: { value: "https://third.example/" } });
    fireEvent.keyDown(liveInput, { key: "Enter" });

    await waitFor(() =>
      expect(actSpy).toHaveBeenCalledWith({
        tab_id: "web-1",
        action: "navigate",
        url: "https://third.example/",
      }),
    );
    expect(openSpy).toHaveBeenCalledTimes(2);
  });

  it("omits force_navigate on ensureLive reactivation to preserve SPA state, and lets explicit submit win if racing ensureLive", async () => {
    const ensureReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const explicitReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockReturnValueOnce(ensureReq.promise)
      .mockReturnValueOnce(explicitReq.promise);
    vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });

    const { getBrowserSource } = renderControlledBrowser(
      makeBrowserTab({ url: "https://spa.example/app", runtimeState: "live" }),
    );

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
    const ensurePayload = openSpy.mock.calls[0]![0];
    expect(ensurePayload.url).toBe("https://spa.example/app");
    expect(ensurePayload.force_navigate).not.toBe(true);

    // User submits a new URL before ensureLive resolves -> explicit open uses force_navigate: true and supersedes ensureLive.
    fireEvent.click(screen.getByTestId("sidebar-browser-domain-pill"));
    const input = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(input, { target: { value: "https://explicit.example/page" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(2));
    expect(openSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        tab_id: "web-1",
        url: "https://explicit.example/page",
        force_navigate: true,
      }),
    );

    await act(async () => {
      explicitReq.resolve({ ok: true, evicted_tab_ids: [] });
      await explicitReq.promise;
    });
    expect(getBrowserSource().url).toBe("https://explicit.example/page");

    // Stale ensureLive rejects late -> MUST NOT clobber the explicit navigation.
    await act(async () => {
      ensureReq.reject(new Error("stale ensureLive failed"));
      await Promise.resolve();
    });
    expect(getBrowserSource().runtimeState).toBe("live");
    expect(getBrowserSource().url).toBe("https://explicit.example/page");
  });

  it("retries an error card without showing the old window until valid bounds are measured", async () => {
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockResolvedValue({ ok: true, evicted_tab_ids: [] });
    const actSpy = vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });
    const rectSpy = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
    // Layout not ready: the viewport reports a zero rect.
    rectSpy.mockReturnValue(new DOMRect(0, 0, 0, 0));

    renderControlledBrowser(
      makeBrowserTab({ url: "https://retry.example/", runtimeState: "error", errorMessage: "timed out" }),
    );
    fireEvent.click(within(screen.getByTestId("sidebar-browser-error")).getByRole("button", { name: /重试|Retry/i }));

    // While waiting for a laid-out viewport, neither show nor open may be emitted.
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 40));
    });
    expect(screen.getByTestId("sidebar-browser-viewport")).toBeTruthy();
    expect(actSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();

    rectSpy.mockReturnValue(new DOMRect(800, 60, 460, 700));
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));
    expect(openSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tab_id: "web-1",
        url: "https://retry.example/",
        force_navigate: true,
        bounds: { x: 800, y: 60, width: 460, height: 700 },
      }),
    );
    expect(actSpy).not.toHaveBeenCalled();
  });

  it("restores the last confirmed state when two sequential opens are both rejected", async () => {
    const firstReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const secondReq = deferred<desktopApi.DesktopSidebarBrowserOpenResponse>();
    const openSpy = vi
      .spyOn(desktopApi, "openDesktopSidebarBrowser")
      .mockReturnValueOnce(firstReq.promise)
      .mockReturnValueOnce(secondReq.promise);
    vi.spyOn(desktopApi, "actOnDesktopSidebarBrowser").mockResolvedValue({ ok: true });

    const { getTab, getBrowserSource } = renderControlledBrowser(makeBrowserTab({ url: null, runtimeState: "empty" }));
    const input = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(input, { target: { value: "http://127.0.0.1:58229/1" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByTestId("sidebar-browser-domain-pill"));
    const secondInput = screen.getByTestId("sidebar-browser-address-input");
    fireEvent.change(secondInput, { target: { value: "http://127.0.0.1:58229/2" } });
    fireEvent.keyDown(secondInput, { key: "Enter" });
    await waitFor(() => expect(openSpy).toHaveBeenCalledTimes(2));

    const blocked = () => new desktopApi.DesktopApiError(403, "blocked", "blocked_internal_port");
    // Newest request rejects first: restore the confirmed blank state, not the first optimistic URL.
    await act(async () => {
      secondReq.reject(blocked());
      await Promise.resolve();
    });
    await waitFor(() => expect(getBrowserSource().url).toBeNull());
    expect(getBrowserSource().runtimeState).toBe("empty");
    expect(getTab().title).toBe("浏览器");
    expect(screen.getByTestId("sidebar-browser-blank")).toBeTruthy();
    expect(screen.getByTestId("sidebar-browser-error-banner")).toBeTruthy();

    // First (stale) rejection must not change the restored state or drop the rejection notice.
    await act(async () => {
      firstReq.reject(blocked());
      await Promise.resolve();
    });
    expect(getBrowserSource().url).toBeNull();
    expect(getBrowserSource().runtimeState).toBe("empty");
    expect(screen.getByTestId("sidebar-browser-blank")).toBeTruthy();
    expect(screen.getByTestId("sidebar-browser-error-banner")).toBeTruthy();
  });
});
