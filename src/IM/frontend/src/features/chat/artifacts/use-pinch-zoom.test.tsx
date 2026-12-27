import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { ImageArtifactView } from "./image-artifact-view";
import { usePinchZoom } from "./use-pinch-zoom";

function PinchHarness({
  initialZoom = 100,
  onCommit,
}: {
  initialZoom?: number;
  onCommit?: (z: number) => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(initialZoom);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  usePinchZoom({
    targetRef: ref,
    min: 25,
    max: 400,
    resolveCurrentZoom: () => zoomRef.current,
    onZoomUpdate: next => setZoom(next),
    onZoomCommit: onCommit,
    commitDebounceMs: 0,
  });

  return (
    <div ref={ref} data-testid="pinch-stage">
      <span data-testid="pinch-readout">{Math.round(zoom)}%</span>
    </div>
  );
}

function dispatchGesture(el: HTMLElement, type: "gesturestart" | "gesturechange" | "gestureend", scale: number) {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & {
    scale: number;
    clientX: number;
    clientY: number;
  };
  ev.scale = scale;
  ev.clientX = 120;
  ev.clientY = 90;
  act(() => {
    el.dispatchEvent(ev);
  });
  return ev;
}

describe("usePinchZoom dual-track gesture & wheel zoom + ImageArtifactView jump scroll", () => {
  it("handles WebKit gesturestart/gesturechange/gestureend with cumulative scale and suppresses duplicate wheel", () => {
    const onCommit = vi.fn();
    render(<PinchHarness initialZoom={100} onCommit={onCommit} />);
    const stage = screen.getByTestId("pinch-stage");

    const startEv = dispatchGesture(stage, "gesturestart", 1);
    expect(startEv.defaultPrevented).toBe(true);

    // Cumulative e.scale=1.5 from startZoom=100 -> 150%
    dispatchGesture(stage, "gesturechange", 1.5);
    expect(screen.getByTestId("pinch-readout").textContent).toBe("150%");

    // Second gesturechange e.scale=2.0 must be 100*2.0=200% (NOT 150*2.0=300%)
    dispatchGesture(stage, "gesturechange", 2.0);
    expect(screen.getByTestId("pinch-readout").textContent).toBe("200%");

    // Synthetic wheel during active gesture must be suppressed (no double-zoom) while still preventing page zoom
    const wheelDuringGesture = new WheelEvent("wheel", {
      deltaY: -20,
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      stage.dispatchEvent(wheelDuringGesture);
    });
    expect(wheelDuringGesture.defaultPrevented).toBe(true);
    expect(screen.getByTestId("pinch-readout").textContent).toBe("200%");

    dispatchGesture(stage, "gestureend", 2.0);
    expect(onCommit).toHaveBeenCalledWith(200, expect.any(Object));
  });

  it("handles Chromium/Windows ctrlKey+wheel continuous exponential zoom and clamps within [25, 400]", () => {
    render(<PinchHarness initialZoom={100} />);
    const stage = screen.getByTestId("pinch-stage");

    const zoomIn = new WheelEvent("wheel", { deltaY: -20, ctrlKey: true, bubbles: true, cancelable: true });
    act(() => {
      stage.dispatchEvent(zoomIn);
    });
    expect(zoomIn.defaultPrevented).toBe(true);
    const afterIn = Number.parseInt(screen.getByTestId("pinch-readout").textContent ?? "0", 10);
    expect(afterIn).toBeGreaterThan(105);
    expect(afterIn).toBeLessThan(125);

    // Plain wheel without ctrl/meta must not zoom or prevent normal scrolling
    const normalWheel = new WheelEvent("wheel", { deltaY: -50, bubbles: true, cancelable: true });
    stage.dispatchEvent(normalWheel);
    expect(normalWheel.defaultPrevented).toBe(false);
  });

  it("smoothly scrolls zoomed ImageArtifactView stage to center target pin on jump", () => {
    const onZoomChange = vi.fn();
    const onNaturalSize = vi.fn();
    const { rerender } = render(
      <ImageArtifactView
        src="data:image/png;base64,iVBORw0KGgo="
        alt="mockup.png"
        zoom={250}
        checkerboard={false}
        onZoomChange={onZoomChange}
        onNaturalSize={onNaturalSize}
      />,
    );

    const stage = document.querySelector('[data-artifact-image-stage="true"]') as HTMLDivElement;
    const frame = stage.querySelector(".artifact-image-frame") as HTMLDivElement;
    const img = stage.querySelector("img") as HTMLImageElement;
    const scrollToSpy = vi.fn();
    stage.scrollTo = scrollToSpy;

    Object.defineProperty(stage, "clientWidth", { value: 400, configurable: true });
    Object.defineProperty(stage, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(stage, "scrollWidth", { value: 1200, configurable: true });
    Object.defineProperty(stage, "scrollHeight", { value: 1000, configurable: true });
    Object.defineProperty(img, "complete", { value: true, configurable: true });
    Object.defineProperty(img, "naturalWidth", { value: 1200, configurable: true });
    stage.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 400, bottom: 300, width: 400, height: 300, x: 0, y: 0, toJSON() {} }) as DOMRect;
    frame.getBoundingClientRect = () =>
      ({ left: 0, top: 0, right: 1200, bottom: 1000, width: 1200, height: 1000, x: 0, y: 0, toJSON() {} }) as DOMRect;

    rerender(
      <ImageArtifactView
        src="data:image/png;base64,iVBORw0KGgo="
        alt="mockup.png"
        zoom={250}
        checkerboard={false}
        scrollToRegion={{ anchor: { kind: "image-region", x: 0.75, y: 0.8, w: 0.1, h: 0.05 }, nonce: 1 }}
        onZoomChange={onZoomChange}
        onNaturalSize={onNaturalSize}
      />,
    );

    expect(scrollToSpy).toHaveBeenCalledTimes(1);
    const arg = scrollToSpy.mock.calls[0]![0] as { left: number; top: number; behavior: string };
    expect(arg.behavior).toBe("smooth");
    // Center x = (0.75 + 0.05) * 1200 = 960; targetLeft = 960 - 200 = 760
    expect(arg.left).toBeCloseTo(760, 0);
    // Center y = (0.8 + 0.025) * 1000 = 825; targetTop = 825 - 150 = 675
    expect(arg.top).toBeCloseTo(675, 0);

    // WebKit gesturechange directly on ImageArtifactView invokes onZoomChange cleanly
    dispatchGesture(stage, "gesturestart", 1);
    dispatchGesture(stage, "gesturechange", 1.2);
    expect(onZoomChange).toHaveBeenCalledWith(300);
    fireEvent.doubleClick(img);
  });
});
