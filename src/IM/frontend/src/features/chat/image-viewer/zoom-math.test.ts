import { describe, expect, it } from "vitest";
import {
  clampCenter,
  classifyWheelEvent,
  computeFitDimensions,
  INITIAL_VIEW_STATE,
  panByDelta,
  zoomAtPoint,
} from "./zoom-math";

describe("image-viewer zoom-math", () => {
  it("caps small images at 100% natural pixel size while fitting large images tightly", () => {
    const small = computeFitDimensions(800, 600, 240, 180);
    expect(small.fitScale).toBe(1);
    expect(small.fitW).toBe(240);
    expect(small.fitH).toBe(180);

    const large = computeFitDimensions(800, 500, 1800, 1020);
    expect(large.fitScale).toBeCloseTo(800 / 1800, 5);
    expect(large.fitW).toBeCloseTo(800, 3);
    expect(large.fitH).toBeCloseTo(1020 * (800 / 1800), 3);
  });

  it("anchors zoom around an off-center pointer within < 1 CSS px on zoom-in and zoom-out", () => {
    const availW = 800;
    const availH = 460;
    const originX = 420;
    const originY = 290;
    const fitW = 800;
    const fitH = 460;
    const px = 690; // off-center right detail (e.g., Sunday 5,840 bar)
    const py = 175;

    // Image normalized coordinate under pointer before zoom
    const imgU0 = (px - (originX - INITIAL_VIEW_STATE.cx * fitW)) / fitW;
    const imgV0 = (py - (originY - INITIAL_VIEW_STATE.cy * fitH)) / fitH;

    const zoomedIn = zoomAtPoint(INITIAL_VIEW_STATE, 1.2, px, py, originX, originY, fitW, fitH, availW, availH);
    const w1 = fitW * zoomedIn.scale;
    const h1 = fitH * zoomedIn.scale;
    const screenX1 = originX - zoomedIn.cx * w1 + imgU0 * w1;
    const screenY1 = originY - zoomedIn.cy * h1 + imgV0 * h1;
    expect(Math.abs(screenX1 - px)).toBeLessThan(1);
    expect(Math.abs(screenY1 - py)).toBeLessThan(1);

    const zoomedFurther = zoomAtPoint(zoomedIn, 2.4, px, py, originX, originY, fitW, fitH, availW, availH);
    const zoomedOut = zoomAtPoint(zoomedFurther, 1.6, px, py, originX, originY, fitW, fitH, availW, availH);
    const w2 = fitW * zoomedOut.scale;
    const h2 = fitH * zoomedOut.scale;
    const screenX2 = originX - zoomedOut.cx * w2 + imgU0 * w2;
    const screenY2 = originY - zoomedOut.cy * h2 + imgV0 * h2;
    expect(Math.abs(screenX2 - px)).toBeLessThan(1);
    expect(Math.abs(screenY2 - py)).toBeLessThan(1);
  });

  it("pans without changing scale and clamps overflowing vs non-overflowing axes strictly to image edges", () => {
    const availW = 760;
    const availH = 440;
    const zoomed = { scale: 2.0, cx: 0.5, cy: 0.5 };
    const panned = panByDelta(zoomed, 200, 150, 760, 440, availW, availH);
    expect(panned.scale).toBe(2.0);
    expect(panned.cx).toBeGreaterThan(0.5);
    expect(panned.cy).toBeGreaterThan(0.5);

    // Overflowing both axes: max center is 1 - avail / (2 * fit * scale) = 0.75 (never 1.0 half-screen blank)
    const far = panByDelta(zoomed, 99999, 99999, 760, 440, availW, availH);
    const bounds = clampCenter(1, 1, 2.0, availW, availH, 760, 440);
    expect(bounds.cx).toBeCloseTo(0.75, 6);
    expect(bounds.cy).toBeCloseTo(0.75, 6);
    expect(far.cx).toBeCloseTo(0.75, 6);
    expect(far.cy).toBeCloseTo(0.75, 6);

    // Tall portrait image zoomed 1.5x: Y overflows (1.5 * 440 > 440) while X does NOT overflow (1.5 * 220 < 760)
    const portrait = panByDelta({ scale: 1.5, cx: 0.5, cy: 0.5 }, 500, 500, 220, 440, availW, availH);
    expect(portrait.cx).toBeCloseTo(0.5, 6); // non-overflowing X stays centered
    expect(portrait.cy).toBeCloseTo(1 - 440 / (2 * 440 * 1.5), 6); // overflowing Y stops flush at edge

    // At fit (not zoomed), pan is a no-op
    const atFit = panByDelta(INITIAL_VIEW_STATE, 100, 100, 760, 440, availW, availH);
    expect(atFit).toEqual(INITIAL_VIEW_STATE);
  });

  it("separates discrete mouse wheel, ctrl/meta pinch, and two-finger trackpad pan", () => {
    // 1. Ctrl+wheel (trackpad pinch on Chromium/WebView2) -> zoom
    const pinch = classifyWheelEvent(
      { ctrlKey: true, metaKey: false, deltaMode: 0, deltaX: 0, deltaY: -20 },
      false,
      500,
    );
    expect(pinch.kind).toBe("zoom");
    if (pinch.kind === "zoom") expect(pinch.factor).toBeGreaterThan(1);

    // 2. Discrete mouse wheel (unmodified) -> zoom
    const wheelIn = classifyWheelEvent(
      { ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 0, deltaY: -120, wheelDeltaY: 120 },
      false,
      500,
    );
    expect(wheelIn.kind).toBe("zoom");
    if (wheelIn.kind === "zoom") expect(wheelIn.factor).toBeGreaterThan(1);

    // 3. Trackpad two-finger scroll (horizontal or small pixel deltas) -> pan
    const trackpadH = classifyWheelEvent(
      { ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 14, deltaY: 6 },
      false,
      500,
    );
    expect(trackpadH.kind).toBe("pan");
    expect(trackpadH.trackpadPanActive).toBe(true);

    // 4. Subsequent vertical event within 220ms stays in pan mode (no accidental zoom!)
    const trackpadFollow = classifyWheelEvent(
      { ctrlKey: false, metaKey: false, deltaMode: 0, deltaX: 0, deltaY: 48 },
      true,
      50,
    );
    expect(trackpadFollow.kind).toBe("pan");
  });
});
