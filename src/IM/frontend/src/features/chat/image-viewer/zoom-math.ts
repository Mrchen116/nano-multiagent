export const MIN_VIEWER_SCALE = 0.5;
export const MAX_VIEWER_SCALE = 6.0;
export const WHEEL_TRACKPAD_WINDOW_MS = 220;

export interface ImageViewState {
  scale: number;
  cx: number;
  cy: number;
}

export interface FitDimensions {
  fitW: number;
  fitH: number;
  fitScale: number;
}

export const INITIAL_VIEW_STATE: ImageViewState = {
  scale: 1,
  cx: 0.5,
  cy: 0.5,
};

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Compute base fit dimensions inside the available stage box.
 *
 * Small images are capped at 100% natural pixel size (`fitScale <= 1`) so
 * default view never blurs low-resolution images, while large screenshots fill
 * the tight content-first stage cleanly.
 */
export function computeFitDimensions(
  availW: number,
  availH: number,
  naturalW: number,
  naturalH: number,
): FitDimensions {
  const safeAvailW = Math.max(1, availW);
  const safeAvailH = Math.max(1, availH);
  const safeNatW = Math.max(1, naturalW);
  const safeNatH = Math.max(1, naturalH);
  const fitScale = Math.min(safeAvailW / safeNatW, safeAvailH / safeNatH, 1);
  return {
    fitW: Math.max(1, safeNatW * fitScale),
    fitH: Math.max(1, safeNatH * fitScale),
    fitScale,
  };
}

/**
 * Clamp normalized viewport center `(cx, cy)` using the `design.md` half-viewport
 * bounds `halfX = Math.min(0.5, availW / (2 * fitW * scale))` so:
 * - Any axis whose rendered size does not exceed `availW`/`availH` stays centered at `0.5`.
 * - Any overflowing axis cannot be panned past the image edges into empty margin.
 * - At or below fit scale (`scale <= 1`), the image always centers at `(0.5, 0.5)`.
 */
export function clampCenter(
  cx: number,
  cy: number,
  scale: number,
  availW: number,
  availH: number,
  fitW: number,
  fitH: number,
): { cx: number; cy: number } {
  if (scale <= 1 + 1e-4 || fitW <= 0 || fitH <= 0 || availW <= 0 || availH <= 0) {
    return { cx: 0.5, cy: 0.5 };
  }
  const halfX = Math.min(0.5, availW / (2 * fitW * scale));
  const halfY = Math.min(0.5, availH / (2 * fitH * scale));
  return {
    cx: clamp(cx, halfX, 1 - halfX),
    cy: clamp(cy, halfY, 1 - halfY),
  };
}

/**
 * Zoom around a pointer coordinate `(px, py)` relative to the stage top-left corner,
 * anchored to the stage's stable layout center `(originX, originY)` so the image
 * pixel under the pointer stays stationary within `< 1 CSS px` whenever within viewport bounds.
 */
export function zoomAtPoint(
  current: ImageViewState,
  targetScale: number,
  px: number,
  py: number,
  originX: number,
  originY: number,
  fitW: number,
  fitH: number,
  availW: number,
  availH: number,
): ImageViewState {
  const nextScale = clamp(targetScale, MIN_VIEWER_SCALE, MAX_VIEWER_SCALE);
  if (fitW <= 0 || fitH <= 0) {
    return { ...current, scale: nextScale };
  }
  if (nextScale <= 1 + 1e-4) {
    return { scale: nextScale, cx: 0.5, cy: 0.5 };
  }
  const factorDelta = 1 / current.scale - 1 / nextScale;
  const rawCx = current.cx + ((px - originX) * factorDelta) / fitW;
  const rawCy = current.cy + ((py - originY) * factorDelta) / fitH;
  const clamped = clampCenter(rawCx, rawCy, nextScale, availW, availH, fitW, fitH);
  return {
    scale: nextScale,
    cx: clamped.cx,
    cy: clamped.cy,
  };
}

/**
 * Pan the image by screen-pixel deltas `(dx, dy)` (positive moves the viewport
 * right/down, matching wheel scroll deltas and pointer drag start - current),
 * strictly clamped to the image's rendered edges inside `(availW, availH)`.
 */
export function panByDelta(
  current: ImageViewState,
  dx: number,
  dy: number,
  fitW: number,
  fitH: number,
  availW: number,
  availH: number,
): ImageViewState {
  if (current.scale <= 1 + 1e-4 || fitW <= 0 || fitH <= 0) {
    return current;
  }
  const renderedW = fitW * current.scale;
  const renderedH = fitH * current.scale;
  const clamped = clampCenter(
    current.cx + dx / renderedW,
    current.cy + dy / renderedH,
    current.scale,
    availW,
    availH,
    fitW,
    fitH,
  );
  return {
    scale: current.scale,
    cx: clamped.cx,
    cy: clamped.cy,
  };
}

export interface WheelClassificationInput {
  ctrlKey: boolean;
  metaKey: boolean;
  deltaMode: number;
  deltaX: number;
  deltaY: number;
  wheelDeltaY?: number;
}

export type WheelAction =
  | { kind: "zoom"; factor: number; trackpadPanActive: false }
  | { kind: "pan"; dx: number; dy: number; trackpadPanActive: true }
  | { kind: "noop"; trackpadPanActive: boolean };

/**
 * Classify a DOM wheel event into pinch/wheel zoom vs two-finger trackpad pan.
 */
export function classifyWheelEvent(
  event: WheelClassificationInput,
  trackpadPanActive: boolean,
  elapsedSinceLastWheelMs: number,
): WheelAction {
  const dedicatedPinch = event.ctrlKey || event.metaKey;
  const absX = Math.abs(event.deltaX);
  const absY = Math.abs(event.deltaY);

  if (dedicatedPinch) {
    if (absY === 0) return { kind: "noop", trackpadPanActive: false };
    const strength = clamp(absY * 0.012, 0.002, 0.32);
    return {
      kind: "zoom",
      factor: Math.exp(-Math.sign(event.deltaY) * strength),
      trackpadPanActive: false,
    };
  }

  const resetWindow = elapsedSinceLastWheelMs > WHEEL_TRACKPAD_WINDOW_MS;
  const wheelDeltaY = event.wheelDeltaY;
  const isNotchedWheelDelta =
    typeof wheelDeltaY === "number" &&
    wheelDeltaY !== 0 &&
    Math.abs(wheelDeltaY) % 120 === 0;
  const isDiscreteMouseTick =
    event.deltaMode !== 0 ||
    (absX === 0 && (isNotchedWheelDelta || absY >= 40));

  const nextTrackpadPan = (!resetWindow && trackpadPanActive) || absX > 0 || !isDiscreteMouseTick;
  if (nextTrackpadPan) {
    return {
      kind: "pan",
      dx: event.deltaX,
      dy: event.deltaY,
      trackpadPanActive: true,
    };
  }

  if (absY === 0) {
    return { kind: "noop", trackpadPanActive: false };
  }
  const strength = 0.185;
  return {
    kind: "zoom",
    factor: Math.exp(-Math.sign(event.deltaY) * strength),
    trackpadPanActive: false,
  };
}
