import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { setDesktopBootContextForTest } from "../../../desktop/desktop-context";
import { resetDesktopDisplayZoomForTest } from "../../../desktop/desktop-display-zoom";
import { getCurrentLanguage, I18N_STORAGE_KEY, setLanguage } from "../../../i18n";
import { DisplayPreferencesCard } from "./display-preferences-card";

const updateDisplayPrefsMock = vi.fn();

vi.mock("../../../desktop/desktop-api", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    updateDesktopDisplayPreferences: (...args: unknown[]) => updateDisplayPrefsMock(...args),
  };
});

describe("DisplayPreferencesCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    setLanguage("zh");
    resetDesktopDisplayZoomForTest();
    setDesktopBootContextForTest(null);
  });

  afterEach(() => {
    resetDesktopDisplayZoomForTest();
    setDesktopBootContextForTest(null);
  });

  it("renders only interface language in Web browsers without desktop zoom or font-size controls", () => {
    render(<DisplayPreferencesCard />);

    expect(screen.getByTestId("display-preferences-card")).toBeInTheDocument();
    expect(screen.getByText("界面与显示")).toBeInTheDocument();
    const langSelect = screen.getByTestId("display-pref-language") as HTMLSelectElement;
    expect(langSelect.value).toBe("zh");
    expect(Array.from(langSelect.options).map(o => o.value)).toEqual(["system", "zh", "en"]);
    expect(screen.queryByTestId("display-pref-zoom-row")).not.toBeInTheDocument();
    expect(screen.queryByText(/聊天文字大小|Chat font size/i)).not.toBeInTheDocument();

    fireEvent.change(langSelect, { target: { value: "en" } });
    expect(getCurrentLanguage()).toBe("en");
    expect(window.localStorage.getItem(I18N_STORAGE_KEY)).toBe("en");
    expect(screen.getByText("Display & Interface")).toBeInTheDocument();

    fireEvent.change(langSelect, { target: { value: "system" } });
    expect(window.localStorage.getItem(I18N_STORAGE_KEY)).toBeNull();
  });

  it("renders 7-stop zoom controls with platform hints, mutations, and boundary disabled states on Desktop", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "darwin-arm64",
      displayZoomPercent: 100,
    });
    updateDisplayPrefsMock.mockImplementation(async (input: { zoom_percent?: number; action?: string }) => {
      if (input.zoom_percent) return { zoom_percent: input.zoom_percent };
      if (input.action === "zoom_in") return { zoom_percent: 150 };
      if (input.action === "zoom_out") return { zoom_percent: 80 };
      return { zoom_percent: 100 };
    });

    render(<DisplayPreferencesCard />);

    expect(screen.getByTestId("display-pref-zoom-row")).toBeInTheDocument();
    expect(screen.getByText("调整主窗口显示比例。")).toBeInTheDocument();
    expect(screen.queryByText(/顶部「显示」菜单|⌘ \+/)).not.toBeInTheDocument();

    const select = screen.getByTestId("display-zoom-select") as HTMLSelectElement;
    const zoomOutBtn = screen.getByTestId("display-zoom-out-btn") as HTMLButtonElement;
    const zoomInBtn = screen.getByTestId("display-zoom-in-btn") as HTMLButtonElement;
    const resetBtn = screen.getByTestId("display-zoom-reset-btn") as HTMLButtonElement;

    expect(Array.from(select.options).map(o => o.value)).toEqual([
      "80",
      "90",
      "100",
      "110",
      "125",
      "140",
      "150",
    ]);
    expect(select.value).toBe("100");
    expect(resetBtn).toBeDisabled();
    expect(zoomOutBtn).not.toBeDisabled();
    expect(zoomInBtn).not.toBeDisabled();

    // Select 125% stop.
    fireEvent.change(select, { target: { value: "125" } });
    await waitFor(() => expect(updateDisplayPrefsMock).toHaveBeenCalledWith({ zoom_percent: 125 }));
    await waitFor(() => expect(select.value).toBe("125"));
    await waitFor(() => expect(resetBtn).not.toBeDisabled());

    // Zoom in to upper bound 150% -> zoom-in button disabled.
    fireEvent.click(zoomInBtn);
    await waitFor(() => expect(select.value).toBe("150"));
    await waitFor(() => expect(zoomInBtn).toBeDisabled());
    expect(zoomOutBtn).not.toBeDisabled();

    // Host event updates live to lower bound 80% -> zoom-out button disabled.
    act(() => {
      (window as Window & { __CREWDEN_DISPLAY_ZOOM__?: number }).__CREWDEN_DISPLAY_ZOOM__ = 80;
      window.dispatchEvent(
        new CustomEvent(desktopWindowEvents.zoom, { detail: { zoom_percent: 80 } }),
      );
    });
    expect(select.value).toBe("80");
    expect(zoomOutBtn).toBeDisabled();
    expect(zoomInBtn).not.toBeDisabled();

    // Reset returns to 100% and disables reset button.
    fireEvent.click(resetBtn);
    await waitFor(() => expect(updateDisplayPrefsMock).toHaveBeenCalledWith({ action: "zoom_reset" }));
    await waitFor(() => expect(select.value).toBe("100"));
    await waitFor(() => expect(resetBtn).toBeDisabled());
  });

  it("renders consistent concise zoom description and state on win32-x64", () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "win32-x64",
      displayZoomPercent: 110,
    });

    render(<DisplayPreferencesCard />);
    expect(screen.getByText("调整主窗口显示比例。")).toBeInTheDocument();
    expect((screen.getByTestId("display-zoom-select") as HTMLSelectElement).value).toBe("110");
  });
});
