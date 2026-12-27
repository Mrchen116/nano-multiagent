import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "./desktop-context";
import {
  getDesktopDisplayZoomFactor,
  getDesktopDisplayZoomPercent,
  resetDesktopDisplayZoomForTest,
  useDesktopDisplayZoom,
} from "./desktop-display-zoom";
import { setLanguage } from "../i18n";

const getDesktopContextMock = vi.fn();
const updateDesktopDisplayPrefsMock = vi.fn();

vi.mock("./desktop-api", async importOriginal => {
  const actual = await importOriginal<typeof import("./desktop-api")>();
  return {
    ...actual,
    getDesktopContext: (...args: unknown[]) => getDesktopContextMock(...args),
    updateDesktopDisplayPreferences: (...args: unknown[]) => updateDesktopDisplayPrefsMock(...args),
  };
});

function ZoomTestHarness() {
  useDesktopDisplayZoom();
  return (
    <div>
      <main data-testid="main-area" tabIndex={0}>
        Main chat
      </main>
      <div className="sidebar-browser-root" data-testid="sidebar-browser-root">
        <input data-testid="sidebar-address-input" />
      </div>
    </div>
  );
}

describe("desktop-display-zoom and typography contract", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    setLanguage("zh");
    resetDesktopDisplayZoomForTest();
    setDesktopBootContextForTest(null);
    getDesktopContextMock.mockResolvedValue({ display_zoom_percent: 100 });
    updateDesktopDisplayPrefsMock.mockImplementation(
      async (input: { zoom_percent?: number; action?: string; locale?: string }) => {
        if (input.zoom_percent) return { zoom_percent: input.zoom_percent };
        if (input.action === "zoom_in") return { zoom_percent: 110 };
        if (input.action === "zoom_out") return { zoom_percent: 90 };
        if (input.action === "zoom_reset") return { zoom_percent: 100 };
        return { zoom_percent: getDesktopDisplayZoomPercent(), locale: input.locale };
      },
    );
  });

  afterEach(() => {
    resetDesktopDisplayZoomForTest();
    setDesktopBootContextForTest(null);
  });

  it("synchronously hydrates frame-0 zoom factor from desktopBootPayload before context resolves", () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "darwin-arm64",
      displayZoomPercent: 125,
    });

    expect(getDesktopDisplayZoomPercent()).toBe(125);
    expect(getDesktopDisplayZoomFactor()).toBe(1.25);
  });

  it("handles Windows main + Numpad shortcuts across standalone routes, yields inside .sidebar-browser-root, and syncs language to host", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "win32-x64",
      displayZoomPercent: 100,
    });
    getDesktopContextMock.mockResolvedValue({ display_zoom_percent: 100 });

    const { getByTestId } = render(
      <MemoryRouter initialEntries={["/login"]}>
        <Routes>
          <Route path="/login" element={<ZoomTestHarness />} />
        </Routes>
      </MemoryRouter>,
    );

    await waitFor(() => expect(getDesktopContextMock).toHaveBeenCalled());
    updateDesktopDisplayPrefsMock.mockClear();

    // Shortcut inside .sidebar-browser-root must yield to the sidebar browser without preventDefault.
    const addressInput = getByTestId("sidebar-address-input");
    const sidebarEvent = new KeyboardEvent("keydown", {
      key: "=",
      code: "Equal",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    addressInput.dispatchEvent(sidebarEvent);
    expect(sidebarEvent.defaultPrevented).toBe(false);
    expect(updateDesktopDisplayPrefsMock).not.toHaveBeenCalled();

    // Shortcut in main area (including NumpadAdd) triggers host display zoom.
    const mainArea = getByTestId("main-area");
    fireEvent.keyDown(mainArea, { key: "+", code: "NumpadAdd", ctrlKey: true });
    await waitFor(() =>
      expect(updateDesktopDisplayPrefsMock).toHaveBeenCalledWith({ action: "zoom_in" }),
    );
    expect(getDesktopDisplayZoomPercent()).toBe(110);

    // Numpad0 resets zoom to 100%.
    fireEvent.keyDown(mainArea, { key: "0", code: "Numpad0", ctrlKey: true });
    await waitFor(() =>
      expect(updateDesktopDisplayPrefsMock).toHaveBeenCalledWith({ action: "zoom_reset" }),
    );
    expect(getDesktopDisplayZoomPercent()).toBe(100);

    // Repeating Ctrl+0 at 100% absorbs the key without issuing redundant host writes.
    updateDesktopDisplayPrefsMock.mockClear();
    const boundaryEvent = new KeyboardEvent("keydown", {
      key: "0",
      code: "Digit0",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    mainArea.dispatchEvent(boundaryEvent);
    expect(boundaryEvent.defaultPrevented).toBe(true);
    expect(updateDesktopDisplayPrefsMock).not.toHaveBeenCalled();

    // Explicit UI language change pushes locale to Desktop host so native menus refresh immediately.
    setLanguage("en");
    await waitFor(() =>
      expect(updateDesktopDisplayPrefsMock).toHaveBeenCalledWith({ locale: "en" }),
    );
  });

  it("enforces feat-1158 chat default typography rules without altering bubble background or grouped spacing", () => {
    const globalCss = readFileSync(resolve(__dirname, "../styles/global.css"), "utf8");
    const popoverCss = readFileSync(
      resolve(__dirname, "../features/chat/components/identity-card-popover.css"),
      "utf8",
    );

    expect(globalCss).toContain('"Microsoft YaHei UI", "Microsoft YaHei"');
    expect(globalCss).toMatch(/\.chat-bubble-sender\s*\{[^}]*font-size:\s*13px;/);
    expect(globalCss).toMatch(/\.chat-thread-byline strong\s*\{[^}]*font-size:\s*13px;/);
    expect(globalCss).toMatch(/\.chat-bubble-avatar-spacer\s*\{[^}]*width:\s*32px;/);
    expect(globalCss).toMatch(/\.chat-thread-avatar-spacer\s*\{[^}]*width:\s*32px;/);
    expect(globalCss).toMatch(/\.chat-bubble-card\s*\{[^}]*font-size:\s*0\.875rem;/);
    expect(globalCss).toMatch(/--im-surface-2:\s*#f6f6f6;/);
    expect(globalCss).toMatch(/\.chat-bubble--grouped\s*\{\s*margin-top:\s*-5px;\s*\}/);

    // Group clickable sender names and thread mention buttons must not override back to 0.72rem / 0.8rem.
    expect(popoverCss).toMatch(/\.chat-sender-mention-btn\s*\{[^}]*font-size:\s*13px;/);
    expect(popoverCss).toMatch(
      /\.chat-thread-byline\s+\.chat-sender-mention-btn\s*\{[^}]*font-size:\s*13px;/,
    );
  });
});
