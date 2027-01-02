import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setDesktopBootContextForTest } from "./desktop-context";
import {
  getDesktopDisplayZoomFactor,
  getDesktopDisplayZoomPercent,
  resetDesktopDisplayZoomForTest,
  setDesktopDisplayZoomPercent,
  useDesktopDisplayZoom,
} from "./desktop-display-zoom";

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

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function ZoomOrderingHarness() {
  useDesktopDisplayZoom();
  return <main data-testid="main-area" tabIndex={0}>Main</main>;
}

describe("desktop-display-zoom FIFO ordering and stale-response protection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetDesktopDisplayZoomForTest();
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "win32-x64",
      displayZoomPercent: 100,
    });
    getDesktopContextMock.mockResolvedValue({ display_zoom_percent: 100 });
    updateDesktopDisplayPrefsMock.mockImplementation(
      async (input: { zoom_percent?: number; action?: string; locale?: string }) => {
        if (input.locale && !input.zoom_percent && !input.action) {
          return { zoom_percent: getDesktopDisplayZoomPercent(), locale: input.locale };
        }
        return { zoom_percent: input.zoom_percent ?? 100 };
      },
    );
  });

  afterEach(() => {
    resetDesktopDisplayZoomForTest();
    setDesktopBootContextForTest(null);
  });

  it("serializes Ctrl+0 then Ctrl++ from 125% without rolling back to 100% and never swallows follow-up Ctrl+0", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "win32-x64",
      displayZoomPercent: 125,
    });
    getDesktopContextMock.mockResolvedValue({ display_zoom_percent: 125 });

    const { getByTestId } = render(<ZoomOrderingHarness />);
    await waitFor(() => expect(getDesktopContextMock).toHaveBeenCalled());
    updateDesktopDisplayPrefsMock.mockClear();

    const resetFirst = createDeferred<{ zoom_percent: number }>();
    const zoomInSecond = createDeferred<{ zoom_percent: number }>();
    const resetThird = createDeferred<{ zoom_percent: number }>();
    const actions: string[] = [];

    updateDesktopDisplayPrefsMock.mockImplementation((input: { action?: string }) => {
      if (input.action) actions.push(input.action);
      if (actions.length === 1) return resetFirst.promise;
      if (actions.length === 2) return zoomInSecond.promise;
      return resetThird.promise;
    });

    const mainArea = getByTestId("main-area");
    fireEvent.keyDown(mainArea, { key: "0", code: "Digit0", ctrlKey: true });
    fireEvent.keyDown(mainArea, { key: "=", code: "Equal", ctrlKey: true });

    // Second request must wait behind first request in strict FIFO order.
    await waitFor(() => expect(actions).toEqual(["zoom_reset"]));

    await act(async () => {
      resetFirst.resolve({ zoom_percent: 100 });
      await resetFirst.promise;
    });

    await waitFor(() => expect(actions).toEqual(["zoom_reset", "zoom_in"]));
    expect(getDesktopDisplayZoomPercent()).toBe(100);

    await act(async () => {
      zoomInSecond.resolve({ zoom_percent: 110 });
      await zoomInSecond.promise;
    });

    await waitFor(() => expect(getDesktopDisplayZoomPercent()).toBe(110));
    expect(getDesktopDisplayZoomFactor()).toBe(1.1);

    // Follow-up Ctrl+0 must never be swallowed and must reset cleanly to 100%.
    fireEvent.keyDown(mainArea, { key: "0", code: "Digit0", ctrlKey: true });
    await waitFor(() => expect(actions).toEqual(["zoom_reset", "zoom_in", "zoom_reset"]));

    await act(async () => {
      resetThird.resolve({ zoom_percent: 100 });
      await resetThird.promise;
    });

    await waitFor(() => expect(getDesktopDisplayZoomPercent()).toBe(100));
    expect(getDesktopDisplayZoomFactor()).toBe(1);
  });

  it("does not swallow Ctrl+0 pressed immediately after Ctrl+= from 100% while first request is pending", async () => {
    const { getByTestId } = render(<ZoomOrderingHarness />);
    await waitFor(() => expect(getDesktopContextMock).toHaveBeenCalled());
    updateDesktopDisplayPrefsMock.mockClear();

    const firstZoomIn = createDeferred<{ zoom_percent: number }>();
    const secondReset = createDeferred<{ zoom_percent: number }>();
    const actions: string[] = [];

    updateDesktopDisplayPrefsMock.mockImplementation((input: { action?: string }) => {
      if (input.action) actions.push(input.action);
      return actions.length === 1 ? firstZoomIn.promise : secondReset.promise;
    });

    const mainArea = getByTestId("main-area");
    fireEvent.keyDown(mainArea, { key: "=", code: "Equal", ctrlKey: true });
    // Still at cached 100% because firstZoomIn has not resolved yet — Ctrl+0 must NOT be dropped.
    fireEvent.keyDown(mainArea, { key: "0", code: "Digit0", ctrlKey: true });

    await waitFor(() => expect(actions).toEqual(["zoom_in"]));
    expect(getDesktopDisplayZoomPercent()).toBe(100);

    await act(async () => {
      firstZoomIn.resolve({ zoom_percent: 110 });
      await firstZoomIn.promise;
    });

    await waitFor(() => expect(actions).toEqual(["zoom_in", "zoom_reset"]));

    await act(async () => {
      secondReset.resolve({ zoom_percent: 100 });
      await secondReset.promise;
    });

    await waitFor(() => expect(getDesktopDisplayZoomPercent()).toBe(100));
  });

  it("does not swallow Ctrl+= pressed immediately after Ctrl+- from 150% max boundary", async () => {
    setDesktopBootContextForTest({
      imOrigin: "https://im.example.com",
      contextEpoch: 1,
      platform: "win32-x64",
      displayZoomPercent: 150,
    });
    getDesktopContextMock.mockResolvedValue({ display_zoom_percent: 150 });

    const { getByTestId } = render(<ZoomOrderingHarness />);
    await waitFor(() => expect(getDesktopContextMock).toHaveBeenCalled());
    updateDesktopDisplayPrefsMock.mockClear();

    const zoomOut = createDeferred<{ zoom_percent: number }>();
    const zoomIn = createDeferred<{ zoom_percent: number }>();
    const actions: string[] = [];
    updateDesktopDisplayPrefsMock.mockImplementation((input: { action?: string }) => {
      if (input.action) actions.push(input.action);
      return actions.length === 1 ? zoomOut.promise : zoomIn.promise;
    });

    const mainArea = getByTestId("main-area");
    fireEvent.keyDown(mainArea, { key: "-", code: "Minus", ctrlKey: true });
    fireEvent.keyDown(mainArea, { key: "=", code: "Equal", ctrlKey: true });

    await waitFor(() => expect(actions).toEqual(["zoom_out"]));
    await act(async () => {
      zoomOut.resolve({ zoom_percent: 140 });
      await zoomOut.promise;
    });
    await waitFor(() => expect(actions).toEqual(["zoom_out", "zoom_in"]));
    await act(async () => {
      zoomIn.resolve({ zoom_percent: 150 });
      await zoomIn.promise;
    });
    await waitFor(() => expect(getDesktopDisplayZoomPercent()).toBe(150));
  });

  it("ignores stale HTTP response if a newer native zoom event arrived while the request was in flight", async () => {
    const delayed = createDeferred<{ zoom_percent: number }>();
    updateDesktopDisplayPrefsMock.mockReturnValueOnce(delayed.promise);

    const pending = setDesktopDisplayZoomPercent(100);
    await waitFor(() => expect(updateDesktopDisplayPrefsMock).toHaveBeenCalledTimes(1));

    // Native host event delivers a newer 140% zoom before the earlier 100% HTTP response returns.
    act(() => {
      (window as Window & { __CREWDEN_DISPLAY_ZOOM__?: number }).__CREWDEN_DISPLAY_ZOOM__ = 140;
      window.dispatchEvent(
        new CustomEvent(desktopWindowEvents.zoom, { detail: { zoom_percent: 140 } }),
      );
    });
    expect(getDesktopDisplayZoomPercent()).toBe(140);

    await act(async () => {
      delayed.resolve({ zoom_percent: 100 });
      await pending;
    });

    // Stale 100% HTTP reply must not roll back the live 140% cache or global.
    expect(getDesktopDisplayZoomPercent()).toBe(140);
    expect(getDesktopDisplayZoomFactor()).toBe(1.4);
  });

  it("discards late getDesktopContext hydration after a newer zoom mutation or native event", async () => {
    const slowContext = createDeferred<{ display_zoom_percent: number }>();
    getDesktopContextMock.mockReturnValueOnce(slowContext.promise);

    render(<ZoomOrderingHarness />);
    await waitFor(() => expect(getDesktopContextMock).toHaveBeenCalledTimes(1));

    // Zoom advances to 125% while initial getDesktopContext() is still in flight.
    updateDesktopDisplayPrefsMock.mockResolvedValueOnce({ zoom_percent: 125 });
    await act(async () => {
      await setDesktopDisplayZoomPercent(125);
    });
    expect(getDesktopDisplayZoomPercent()).toBe(125);

    // Late hydration resolves with stale 100% — must be discarded.
    await act(async () => {
      slowContext.resolve({ display_zoom_percent: 100 });
      await slowContext.promise;
    });
    expect(getDesktopDisplayZoomPercent()).toBe(125);

    // Also verify late context hydration after a native zoom event is discarded.
    const secondContext = createDeferred<{ display_zoom_percent: number }>();
    getDesktopContextMock.mockReturnValueOnce(secondContext.promise);
    act(() => {
      window.dispatchEvent(new CustomEvent(desktopWindowEvents.context));
    });
    await waitFor(() => expect(getDesktopContextMock).toHaveBeenCalledTimes(2));

    act(() => {
      (window as Window & { __CREWDEN_DISPLAY_ZOOM__?: number }).__CREWDEN_DISPLAY_ZOOM__ = 140;
      window.dispatchEvent(
        new CustomEvent(desktopWindowEvents.zoom, { detail: { zoom_percent: 140 } }),
      );
    });
    await act(async () => {
      secondContext.resolve({ display_zoom_percent: 125 });
      await secondContext.promise;
    });
    expect(getDesktopDisplayZoomPercent()).toBe(140);
  });

  it("keeps the FIFO queue healthy after a failed mutation", async () => {
    const firstFailure = createDeferred<{ zoom_percent: number }>();
    const secondSuccess = createDeferred<{ zoom_percent: number }>();
    updateDesktopDisplayPrefsMock
      .mockReturnValueOnce(firstFailure.promise)
      .mockReturnValueOnce(secondSuccess.promise);

    const p1 = setDesktopDisplayZoomPercent(110);
    const p2 = setDesktopDisplayZoomPercent(125);

    firstFailure.reject(new Error("transient host error"));
    await expect(p1).rejects.toThrow("transient host error");

    await waitFor(() => expect(updateDesktopDisplayPrefsMock).toHaveBeenCalledTimes(2));
    secondSuccess.resolve({ zoom_percent: 125 });
    await expect(p2).resolves.toBe(125);
    expect(getDesktopDisplayZoomPercent()).toBe(125);
  });

  it("does not let a delayed native echo of mutation 1 discard mutation 2 HTTP reply", async () => {
    const m1 = createDeferred<{ zoom_percent: number }>();
    const m2 = createDeferred<{ zoom_percent: number }>();
    updateDesktopDisplayPrefsMock
      .mockReturnValueOnce(m1.promise)
      .mockReturnValueOnce(m2.promise);

    const p1 = setDesktopDisplayZoomPercent(110);
    const p2 = setDesktopDisplayZoomPercent(125);

    m1.resolve({ zoom_percent: 110 });
    await expect(p1).resolves.toBe(110);
    await waitFor(() => expect(updateDesktopDisplayPrefsMock).toHaveBeenCalledTimes(2));

    // Delayed native WINDOW_ZOOM(110) from M1 arrives while M2(125) is in flight.
    window.dispatchEvent(
      new CustomEvent(desktopWindowEvents.zoom, { detail: { zoom_percent: 110 } }),
    );

    m2.resolve({ zoom_percent: 125 });
    await expect(p2).resolves.toBe(125);
    expect(getDesktopDisplayZoomPercent()).toBe(125);
  });
});
