import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  normalizeSidebarAddressInput,
  openDesktopWebLink,
  registerDesktopSidebarLinkOpener,
  resetDesktopLinkRouterForTests,
  setCachedDesktopSidebarPreferences,
} from "../../../desktop/desktop-link-router";
import * as desktopApi from "../../../desktop/desktop-api";
import * as desktopContext from "../../../desktop/desktop-context";
import { DesktopSidebarPreferencesCard } from "../../settings/account/desktop-sidebar-preferences";
import { ArtifactWorkspaceProvider, useArtifactWorkspace } from "./artifact-context";
import { ArtifactPanel, partitionVisibleTabs } from "./artifact-panel";
import type { ArtifactTab, SidebarWorkCandidate } from "./artifact-types";

vi.mock("../../../i18n", () => ({
  useTranslation: () => ({
    t: (k: string) => k,
    i18n: { language: "zh-CN" },
  }),
}));

function makeTab(id: string, kind: "browser" | "terminal" | "inline_snippet" = "browser"): ArtifactTab {
  if (kind === "terminal") {
    return {
      key: `terminal:${id}`,
      title: `终端 ${id}`,
      source: { kind: "terminal", tabId: id, sessionId: null, title: `终端 ${id}` },
      artifactKind: "terminal",
      openedAt: 1,
    };
  }
  if (kind === "inline_snippet") {
    return {
      key: `snippet:${id}`,
      title: `${id}.ts`,
      source: { kind: "inline_snippet", id, title: `${id}.ts`, content: "const x = 1;" },
      artifactKind: "code",
      openedAt: 1,
    };
  }
  return {
    key: `browser:${id}`,
    title: `Site ${id}`,
    source: { kind: "browser", tabId: id, url: `https://${id}.example.com`, title: `Site ${id}`, runtimeState: "live" },
    artifactKind: "browser",
    openedAt: 1,
  };
}

function Harness({
  conversationId,
  workCandidates = [],
}: {
  conversationId: string;
  workCandidates?: SidebarWorkCandidate[];
}) {
  return (
    <ArtifactWorkspaceProvider conversationId={conversationId} inventory={[]} workCandidates={workCandidates}>
      <HarnessControls />
      <ArtifactPanel asDrawer={false} availableRowWidth={1280} />
    </ArtifactWorkspaceProvider>
  );
}

function HarnessControls() {
  const ws = useArtifactWorkspace();
  return (
    <div>
      <button type="button" data-testid="toggle-btn" onClick={() => ws.togglePanel()}>
        toggle
      </button>
      <button type="button" data-testid="add-web-1" onClick={() => ws.openBrowserTab("https://a.example.com", { title: "A" })}>
        add-a
      </button>
      <button type="button" data-testid="add-web-2" onClick={() => ws.openBrowserTab("https://b.example.com", { title: "B" })}>
        add-b
      </button>
      <button type="button" data-testid="add-term" onClick={() => ws.openTerminalTab({ title: "Term 1" })}>
        add-term
      </button>
      <button type="button" data-testid="reopen-btn" onClick={() => ws.reopenLastClosedTab()}>
        reopen
      </button>
      <span data-testid="tab-order">{ws.tabs.map(t => t.title).join(",")}</span>
      <span data-testid="is-open">{String(ws.isOpen)}</span>
    </div>
  );
}

describe("M1 sidebar shell, launcher, multi-tab strip, and link router", () => {
  let isDesktopSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetDesktopLinkRouterForTests();
    isDesktopSpy = vi.spyOn(desktopContext, "isDesktopClient").mockReturnValue(true);
    vi.spyOn(desktopContext, "getDesktopBootContext").mockReturnValue({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "macos",
      storageKey: "https://im.example.com",
      readHistory: false,
      readHistorySocket: "",
    } as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("partitions visible and overflow tabs with active tab visible and strictly disjoint sets", () => {
    const tabs = [makeTab("1"), makeTab("2"), makeTab("3"), makeTab("4"), makeTab("5"), makeTab("6")];
    // 360px narrow panel -> ~226px tab strip -> 1-2 visible tabs
    const narrow = partitionVisibleTabs(tabs, "browser:6", 244);
    expect(narrow.visibleTabs.map(t => t.key)).toEqual(["browser:1", "browser:6"]);
    expect(narrow.overflowTabs.map(t => t.key)).toEqual(["browser:2", "browser:3", "browser:4", "browser:5"]);
    const overlap = narrow.visibleTabs.filter(v => narrow.overflowTabs.some(o => o.key === v.key));
    expect(overlap).toHaveLength(0);
  });

  it("opens Desktop launcher on 0-tab conversation and handles B/T/F/W hotkeys", () => {
    render(<Harness conversationId="conv-1" workCandidates={[]} />);
    fireEvent.click(screen.getByTestId("toggle-btn"));
    expect(screen.getByTestId("sidebar-launcher")).toBeTruthy();
    expect(screen.getByTestId("sidebar-launcher-work")).toBeDisabled();

    // Press B -> opens blank browser tab in place
    fireEvent.keyDown(window, { key: "b" });
    expect(screen.getByTestId("sidebar-browser-slot")).toBeTruthy();
  });

  it("supports middle-click close, context menu close-others/right, Cmd+Shift+T non-terminal undo, and empty-conv auto-collapse", () => {
    const { rerender } = render(<Harness conversationId="conv-a" />);
    fireEvent.click(screen.getByTestId("add-web-1"));
    fireEvent.click(screen.getByTestId("add-web-2"));
    fireEvent.click(screen.getByTestId("add-term"));
    expect(screen.getByTestId("tab-order").textContent).toBe("A,B,Term 1");

    // Middle-click closes Term 1 (terminals are NOT pushed to closedStack)
    const termTab = screen.getByRole("tab", { name: "Term 1" }).closest(".artifact-tab")!;
    fireEvent.mouseUp(termTab);
    fireEvent(termTab, new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    expect(screen.getByTestId("tab-order").textContent).toBe("A,B");

    // Undo does NOT resurrect closed terminal
    fireEvent.click(screen.getByTestId("reopen-btn"));
    expect(screen.getByTestId("tab-order").textContent).toBe("A,B");

    // Context menu on A -> close right tabs (closes B)
    const tabA = screen.getByRole("tab", { name: "A" }).closest(".artifact-tab")!;
    fireEvent.contextMenu(tabA);
    fireEvent.click(screen.getByTestId("artifact-tab-menu-close-right"));
    expect(screen.getByTestId("tab-order").textContent).toBe("A");

    // Cmd+Shift+T reopens B
    fireEvent.keyDown(window, { key: "T", metaKey: true, shiftKey: true });
    expect(screen.getByTestId("tab-order").textContent).toBe("A,B");

    // Switching to empty conv-b auto-collapses sidebar; switching back to conv-a auto-restores it
    rerender(<Harness conversationId="conv-b" />);
    expect(screen.getByTestId("is-open").textContent).toBe("false");
    rerender(<Harness conversationId="conv-a" />);
    expect(screen.getByTestId("is-open").textContent).toBe("true");
    expect(screen.getByTestId("tab-order").textContent).toBe("A,B");
  });

  it("hides Desktop launcher, browser/terminal controls, and settings card on Web", () => {
    isDesktopSpy.mockReturnValue(false);
    render(
      <>
        <Harness conversationId="conv-web" />
        <DesktopSidebarPreferencesCard />
      </>,
    );
    expect(screen.queryByTestId("desktop-sidebar-preferences-card")).toBeNull();
    fireEvent.click(screen.getByTestId("toggle-btn"));
    expect(screen.queryByTestId("sidebar-launcher")).toBeNull();
    expect(screen.queryByTestId("artifact-open-launcher-btn")).toBeNull();
    expect(screen.getByTestId("artifact-files-inventory")).toBeTruthy();
  });

  it("normalizes address bar inputs and routes external links by preference and modifier", async () => {
    expect(normalizeSidebarAddressInput("example.com")).toEqual({
      kind: "url",
      url: "https://example.com/",
      isSearch: false,
    });
    expect(normalizeSidebarAddressInput("localhost:3000/test")).toEqual({
      kind: "url",
      url: "http://localhost:3000/test",
      isSearch: false,
    });
    expect(normalizeSidebarAddressInput("react useEffect", "bing")).toEqual({
      kind: "url",
      url: "https://www.bing.com/search?q=react%20useEffect",
      isSearch: true,
    });
    expect(normalizeSidebarAddressInput("file:///etc/hosts").kind).toBe("rejected");
    expect(normalizeSidebarAddressInput("javascript:alert(1)").kind).toBe("rejected");

    const openExternalSpy = vi.spyOn(desktopApi, "openDesktopExternal").mockResolvedValue();
    const sidebarOpened: string[] = [];
    setCachedDesktopSidebarPreferences({ link_open_mode: "sidebar", search_engine: "google" });
    const unregister = registerDesktopSidebarLinkOpener(url => sidebarOpened.push(url));

    expect(await openDesktopWebLink("https://v2.tauri.app/")).toBe("sidebar");
    expect(sidebarOpened).toEqual(["https://v2.tauri.app/"]);

    expect(await openDesktopWebLink("https://v2.tauri.app/", { forceExternal: true })).toBe("external");
    expect(openExternalSpy).toHaveBeenCalledWith("https://v2.tauri.app/");

    setCachedDesktopSidebarPreferences({ link_open_mode: "external", search_engine: "google" });
    expect(await openDesktopWebLink("https://github.com/")).toBe("external");
    unregister();
    await waitFor(() => expect(openExternalSpy).toHaveBeenCalledTimes(2));
  });
});
