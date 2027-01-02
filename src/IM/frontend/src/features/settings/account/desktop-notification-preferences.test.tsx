import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import {
  getDesktopNotificationPopupMode,
  resetDesktopNotificationPreferencesForTest,
} from "../../../desktop/desktop-notification-preferences";
import { DesktopNotificationPreferencesCard } from "./desktop-notification-preferences";

const updatePrefsMock = vi.fn();
const getContextMock = vi.fn();

vi.mock("../../../desktop/desktop-api", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    updateDesktopNotificationPreferences: (...args: unknown[]) => updatePrefsMock(...args),
    getDesktopContext: (...args: unknown[]) => getContextMock(...args),
  };
});

function setDesktopBoot(overrides: Partial<Parameters<typeof setDesktopBootContextForTest>[0]> = {}) {
  setDesktopBootContextForTest({
    imOrigin: "https://im.crewden.work",
    contextEpoch: 1,
    platform: "win32-x64",
    shellProtocol: 18,
    capabilities: {
      imageViewer: true,
      directoryPicker: true,
      externalOAuth: true,
      notificationPreferences: true,
    },
    notificationPopupMode: "all",
    ...overrides,
  });
}

describe("DesktopNotificationPreferencesCard", () => {
  beforeEach(() => {
    updatePrefsMock.mockReset();
    getContextMock.mockReset();
    getContextMock.mockResolvedValue({ notification_popup_mode: "all" });
    resetDesktopNotificationPreferencesForTest();
  });

  afterEach(() => {
    setDesktopBootContextForTest(undefined);
    resetDesktopNotificationPreferencesForTest();
  });

  it("does not render in regular Web browser mode", () => {
    setDesktopBootContextForTest(null);
    const { container } = render(<DesktopNotificationPreferencesCard />);
    expect(container.firstChild).toBeNull();
  });

  it("renders three popup tiers, persists selection, and rolls back on save failure", async () => {
    setDesktopBoot({ notificationPopupMode: "all" });
    updatePrefsMock.mockResolvedValueOnce({ popup_mode: "important", popups_paused: false });

    render(<DesktopNotificationPreferencesCard />);

    const allRadio = screen.getByTestId("desktop-notification-option-all").querySelector("input")!;
    const importantRadio = screen.getByTestId("desktop-notification-option-important").querySelector("input")!;
    const noneRadio = screen.getByTestId("desktop-notification-option-none").querySelector("input")!;

    expect(allRadio.checked).toBe(true);
    expect(importantRadio.checked).toBe(false);

    fireEvent.click(importantRadio);
    await waitFor(() => {
      expect(updatePrefsMock).toHaveBeenCalledWith({ popup_mode: "important" });
      expect(importantRadio.checked).toBe(true);
    });

    // Failure keeps the previous committed selection and shows inline error.
    updatePrefsMock.mockRejectedValueOnce(new Error("disk_full"));
    fireEvent.click(noneRadio);
    await waitFor(() => {
      expect(screen.getByTestId("desktop-notification-error")).toBeTruthy();
      expect(importantRadio.checked).toBe(true);
      expect(noneRadio.checked).toBe(false);
    });
  });

  it("syncs live tray toggle events and preserves updates received before mounting", async () => {
    setDesktopBoot({ notificationPopupMode: "all" });
    getContextMock.mockResolvedValue({ notification_popup_mode: "none" });

    // Tray toggles pause while Settings page is unmounted.
    (window as Window & { __CREWDEN_NOTIFICATION_PREFS__?: unknown }).__CREWDEN_NOTIFICATION_PREFS__ = {
      popup_mode: "none",
      popups_paused: true,
    };
    window.dispatchEvent(
      new CustomEvent(desktopWindowEvents.notifications, {
        detail: { popup_mode: "none", popups_paused: true },
      }),
    );
    expect(getDesktopNotificationPopupMode()).toBe("none");

    render(<DesktopNotificationPreferencesCard />);
    const noneRadio = screen.getByTestId("desktop-notification-option-none").querySelector("input")!;
    const importantRadio = screen.getByTestId("desktop-notification-option-important").querySelector("input")!;
    expect(noneRadio.checked).toBe(true);

    // Tray unpauses back to `important` while Settings page is open.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(desktopWindowEvents.notifications, {
          detail: { popup_mode: "important", popups_paused: false },
        }),
      );
    });
    expect(importantRadio.checked).toBe(true);
  });

  it("shows upgrade hint on older Desktop shells lacking capability or returning 404", async () => {
    setDesktopBoot({
      capabilities: { imageViewer: true, directoryPicker: true, externalOAuth: true },
    });
    const { rerender } = render(<DesktopNotificationPreferencesCard />);
    expect(screen.getByTestId("desktop-notification-upgrade-hint")).toBeTruthy();
    expect(screen.queryByTestId("desktop-notification-mode-group")).toBeNull();

    // Even if capability flag was injected, a 404 from host gracefully falls back to upgrade hint.
    setDesktopBoot({
      capabilities: { notificationPreferences: true },
    });
    rerender(<DesktopNotificationPreferencesCard />);
    const err404 = Object.assign(new Error("404 Not Found"), { status: 404 });
    updatePrefsMock.mockRejectedValueOnce(err404);
    fireEvent.click(screen.getByTestId("desktop-notification-option-none").querySelector("input")!);
    await waitFor(() => {
      expect(screen.getByTestId("desktop-notification-upgrade-hint")).toBeTruthy();
      expect(screen.queryByTestId("desktop-notification-error")).toBeNull();
    });
  });

  it("ignores stale PUT responses superseded by a concurrent tray toggle event", async () => {
    setDesktopBoot({ notificationPopupMode: "all" });
    let resolvePut!: (value: { popup_mode: "important"; popups_paused: false }) => void;
    updatePrefsMock.mockImplementationOnce(
      () =>
        new Promise<{ popup_mode: "important"; popups_paused: false }>(resolve => {
          resolvePut = resolve;
        }),
    );

    render(<DesktopNotificationPreferencesCard />);
    const importantRadio = screen.getByTestId("desktop-notification-option-important").querySelector("input")!;
    const noneRadio = screen.getByTestId("desktop-notification-option-none").querySelector("input")!;

    fireEvent.click(importantRadio);
    await waitFor(() => {
      expect(updatePrefsMock).toHaveBeenCalledWith({ popup_mode: "important" });
    });

    // While PUT("important") is still in flight, user pauses desktop popups from the system tray.
    act(() => {
      window.dispatchEvent(
        new CustomEvent(desktopWindowEvents.notifications, {
          detail: { popup_mode: "none", popups_paused: true },
        }),
      );
    });
    expect(noneRadio.checked).toBe(true);
    expect(getDesktopNotificationPopupMode()).toBe("none");

    // Stale PUT response settles afterwards and must not roll back the newer tray state.
    await act(async () => {
      resolvePut({ popup_mode: "important", popups_paused: false });
      await Promise.resolve();
    });

    expect(noneRadio.checked).toBe(true);
    expect(importantRadio.checked).toBe(false);
    expect(getDesktopNotificationPopupMode()).toBe("none");
  });
});
