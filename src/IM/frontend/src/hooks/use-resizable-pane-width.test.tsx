import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ResizablePaneSplitter } from "../components/resizable-pane-splitter";
import {
  DEFAULT_LIST_PANE_WIDTH_PX,
  MAX_LIST_PANE_WIDTH_PX,
  MIN_LIST_PANE_WIDTH_PX,
  computeEffectiveMaxPaneWidth,
  loadResizablePaneWidth,
  useResizablePaneWidth,
} from "./use-resizable-pane-width";

const TEST_KEY = "crewden:test-pane-width:v1";

function mockRectWidth(el: HTMLElement, width: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () => ({
      width,
      height: 800,
      top: 0,
      left: 0,
      right: width,
      bottom: 800,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    }),
  });
}

function Harness({
  storageKey = TEST_KEY,
  disabled = false,
  initialContainerWidth = 1200,
}: {
  storageKey?: string;
  disabled?: boolean;
  initialContainerWidth?: number;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pane = useResizablePaneWidth({
    storageKey,
    containerRef,
    disabled,
  });

  return (
    <div
      ref={(node) => {
        if (node && initialContainerWidth > 0) {
          mockRectWidth(node, initialContainerWidth);
        }
        containerRef.current = node;
      }}
      data-testid="harness-container"
    >
      <aside data-testid="harness-pane" style={{ width: `${pane.width}px` }} />
      <ResizablePaneSplitter
        testId="harness-splitter"
        ariaLabel="Resize pane"
        width={pane.width}
        minWidth={pane.minWidth}
        maxWidth={pane.maxWidth}
        isDragging={pane.isDragging}
        onPointerDown={pane.startDrag}
        onDoubleClick={pane.resetWidth}
        onNudge={pane.nudgeWidth}
        onReset={pane.resetWidth}
      />
    </div>
  );
}

describe("useResizablePaneWidth & ResizablePaneSplitter", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.body.classList.remove("im-pane-resizing");
  });

  afterEach(() => {
    window.localStorage.clear();
    document.body.classList.remove("im-pane-resizing");
  });

  it("loads default 280px when empty or invalid and clamps stored widths", () => {
    expect(loadResizablePaneWidth(TEST_KEY)).toBe(DEFAULT_LIST_PANE_WIDTH_PX);

    window.localStorage.setItem(TEST_KEY, "not-a-number");
    expect(loadResizablePaneWidth(TEST_KEY)).toBe(DEFAULT_LIST_PANE_WIDTH_PX);

    window.localStorage.setItem(TEST_KEY, "120");
    expect(loadResizablePaneWidth(TEST_KEY)).toBe(MIN_LIST_PANE_WIDTH_PX);

    window.localStorage.setItem(TEST_KEY, "520");
    expect(loadResizablePaneWidth(TEST_KEY)).toBe(MAX_LIST_PANE_WIDTH_PX);

    expect(computeEffectiveMaxPaneWidth(680, 216, 380, 340)).toBe(339);
    expect(computeEffectiveMaxPaneWidth(1200, 216, 380, 340)).toBe(380);
    expect(computeEffectiveMaxPaneWidth(0, 216, 380, 340)).toBe(380);
  });

  it("drags smoothly, toggles body.im-pane-resizing, clamps bounds, and persists on pointerup", () => {
    render(<Harness />);
    const pane = screen.getByTestId("harness-pane");
    const splitter = screen.getByTestId("harness-splitter");

    expect(pane).toHaveStyle({ width: "280px" });
    expect(splitter).toHaveAttribute("aria-valuenow", "280");

    // Non-primary button should be ignored.
    fireEvent.pointerDown(splitter, { button: 2, clientX: 280 });
    expect(document.body).not.toHaveClass("im-pane-resizing");

    fireEvent.pointerDown(splitter, { button: 0, clientX: 280 });
    expect(document.body).toHaveClass("im-pane-resizing");
    expect(splitter).toHaveClass("is-dragging");

    fireEvent.pointerMove(window, { clientX: 350 });
    expect(pane).toHaveStyle({ width: "350px" });

    // Clamp at max 380px.
    fireEvent.pointerMove(window, { clientX: 600 });
    expect(pane).toHaveStyle({ width: "380px" });

    fireEvent.pointerUp(window);
    expect(document.body).not.toHaveClass("im-pane-resizing");
    expect(splitter).not.toHaveClass("is-dragging");
    expect(window.localStorage.getItem(TEST_KEY)).toBe("380");

    // Double-click resets to 280px and persists.
    fireEvent.doubleClick(splitter);
    expect(pane).toHaveStyle({ width: "280px" });
    expect(window.localStorage.getItem(TEST_KEY)).toBe("280");
  });

  it("supports keyboard arrow nudges (16px / Shift 48px) and Home reset", () => {
    render(<Harness />);
    const pane = screen.getByTestId("harness-pane");
    const splitter = screen.getByTestId("harness-splitter");

    fireEvent.keyDown(splitter, { key: "ArrowRight" });
    expect(pane).toHaveStyle({ width: "296px" });
    expect(window.localStorage.getItem(TEST_KEY)).toBe("296");

    fireEvent.keyDown(splitter, { key: "ArrowRight", shiftKey: true });
    expect(pane).toHaveStyle({ width: "344px" });
    expect(window.localStorage.getItem(TEST_KEY)).toBe("344");

    fireEvent.keyDown(splitter, { key: "ArrowLeft" });
    expect(pane).toHaveStyle({ width: "328px" });

    fireEvent.keyDown(splitter, { key: "Home" });
    expect(pane).toHaveStyle({ width: "280px" });
    expect(window.localStorage.getItem(TEST_KEY)).toBe("280");
  });

  it("does not overwrite wide-screen preference on narrow-window click, pointercancel, or disabled switch", () => {
    window.localStorage.setItem(TEST_KEY, "380");

    let resizeCallback: ResizeObserverCallback | null = null;
    const originalRO = globalThis.ResizeObserver;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;

    try {
      const { rerender } = render(<Harness initialContainerWidth={680} />);
      const pane = screen.getByTestId("harness-pane");
      const splitter = screen.getByTestId("harness-splitter");

      // Temporarily clamped to 339px (680 - 340 - 1) without mutating stored 380px preference.
      expect(pane).toHaveStyle({ width: "339px" });
      expect(splitter).toHaveAttribute("aria-valuemax", "339");
      expect(window.localStorage.getItem(TEST_KEY)).toBe("380");

      // Clicking splitter with zero horizontal movement must not overwrite 380px.
      fireEvent.pointerDown(splitter, { button: 0, clientX: 339 });
      fireEvent.pointerUp(window);
      expect(window.localStorage.getItem(TEST_KEY)).toBe("380");

      // pointercancel during drag reverts preview, cleans body class, and does not overwrite 380px.
      fireEvent.pointerDown(splitter, { button: 0, clientX: 339 });
      fireEvent.pointerMove(window, { clientX: 250 });
      expect(pane).toHaveStyle({ width: "250px" });
      fireEvent.pointerCancel(window);
      expect(document.body).not.toHaveClass("im-pane-resizing");
      expect(pane).toHaveStyle({ width: "339px" });
      expect(window.localStorage.getItem(TEST_KEY)).toBe("380");

      // Switching disabled=true mid-drag aborts and cleans body class without overwriting.
      fireEvent.pointerDown(splitter, { button: 0, clientX: 339 });
      fireEvent.pointerMove(window, { clientX: 260 });
      expect(document.body).toHaveClass("im-pane-resizing");
      rerender(<Harness initialContainerWidth={680} disabled />);
      expect(document.body).not.toHaveClass("im-pane-resizing");
      expect(window.localStorage.getItem(TEST_KEY)).toBe("380");

      // Re-enabling and widening back to 1200px restores saved 380px preference.
      rerender(<Harness initialContainerWidth={680} disabled={false} />);
      const container = screen.getByTestId("harness-container");
      mockRectWidth(container, 1200);
      act(() => {
        resizeCallback?.(
          [{ contentRect: { width: 1200 } } as ResizeObserverEntry],
          {} as ResizeObserver,
        );
      });
      expect(pane).toHaveStyle({ width: "380px" });
      expect(splitter).toHaveAttribute("aria-valuemax", "380");
    } finally {
      globalThis.ResizeObserver = originalRO;
    }
  });
});
