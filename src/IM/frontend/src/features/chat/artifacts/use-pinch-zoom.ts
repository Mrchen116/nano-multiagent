import { type RefObject, useEffect, useRef } from "react";

export interface PinchFocalPoint {
  clientX: number;
  clientY: number;
}

export interface UsePinchZoomOptions {
  targetRef: RefObject<HTMLElement | null>;
  min: number;
  max: number;
  enabled?: boolean;
  /** Resolve the current numeric zoom percentage when a pinch gesture or wheel burst starts. */
  resolveCurrentZoom: () => number;
  /** Called continuously during active pinch/wheel updates (e.g. CSS preview or direct zoom). */
  onZoomUpdate: (nextZoom: number, focalPoint: PinchFocalPoint) => void;
  /** Optional callback fired when a gesture ends or a wheel zoom burst settles. */
  onZoomCommit?: (finalZoom: number, focalPoint: PinchFocalPoint) => void;
  /** Wheel burst settle delay in ms before calling `onZoomCommit` (default 140ms). */
  commitDebounceMs?: number;
}

interface WebKitGestureEvent extends UIEvent {
  scale?: number;
  clientX?: number;
  clientY?: number;
}

const GESTURE_SAFETY_UNLOCK_MS = 600;
const WHEEL_SENSITIVITY = 0.006;
const MAX_ABS_WHEEL_DELTA = 40;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function resolveEventFocalPoint(
  event: { clientX?: number; clientY?: number },
  el: HTMLElement,
): PinchFocalPoint {
  if (
    typeof event.clientX === "number" &&
    typeof event.clientY === "number" &&
    Number.isFinite(event.clientX) &&
    Number.isFinite(event.clientY) &&
    (event.clientX !== 0 || event.clientY !== 0)
  ) {
    return { clientX: event.clientX, clientY: event.clientY };
  }
  const rect = el.getBoundingClientRect();
  return {
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
}

/**
 * Dual-track pinch-to-zoom hook supporting both Chromium/Windows `wheel (ctrlKey || metaKey)`
 * and WebKit/Safari/macOS `WKWebView` `gesturestart`/`gesturechange`/`gestureend` events.
 *
 * Prevents browser full-page zoom, prevents double-firing when WebKit emits both gesture and
 * synthetic wheel events, and computes smooth continuous exponential/cumulative zoom ratios.
 */
export function usePinchZoom({
  targetRef,
  min,
  max,
  enabled = true,
  resolveCurrentZoom,
  onZoomUpdate,
  onZoomCommit,
  commitDebounceMs = 140,
}: UsePinchZoomOptions): void {
  const resolveZoomRef = useRef(resolveCurrentZoom);
  resolveZoomRef.current = resolveCurrentZoom;
  const onUpdateRef = useRef(onZoomUpdate);
  onUpdateRef.current = onZoomUpdate;
  const onCommitRef = useRef(onZoomCommit);
  onCommitRef.current = onZoomCommit;

  useEffect(() => {
    if (!enabled) return;
    const el = targetRef.current;
    if (!el) return;

    let gestureActive = false;
    let gestureStartZoom = 100;
    let latestZoom = 100;
    let latestFocal: PinchFocalPoint = resolveEventFocalPoint({}, el);
    let gestureSafetyTimer: number | null = null;
    let wheelCommitTimer: number | null = null;
    let wheelBurstZoom: number | null = null;

    const clearGestureSafetyTimer = () => {
      if (gestureSafetyTimer !== null) {
        window.clearTimeout(gestureSafetyTimer);
        gestureSafetyTimer = null;
      }
    };

    const clearWheelCommitTimer = () => {
      if (wheelCommitTimer !== null) {
        window.clearTimeout(wheelCommitTimer);
        wheelCommitTimer = null;
      }
    };

    const armGestureSafetyUnlock = () => {
      clearGestureSafetyTimer();
      gestureSafetyTimer = window.setTimeout(() => {
        gestureSafetyTimer = null;
        if (gestureActive) {
          gestureActive = false;
          onCommitRef.current?.(latestZoom, latestFocal);
        }
      }, GESTURE_SAFETY_UNLOCK_MS);
    };

    const onGestureStart = (rawEvent: Event) => {
      const event = rawEvent as WebKitGestureEvent;
      event.preventDefault();
      clearWheelCommitTimer();
      wheelBurstZoom = null;
      gestureActive = true;
      gestureStartZoom = clamp(resolveZoomRef.current(), min, max);
      latestZoom = gestureStartZoom;
      latestFocal = resolveEventFocalPoint(event, el);
      armGestureSafetyUnlock();
    };

    const onGestureChange = (rawEvent: Event) => {
      const event = rawEvent as WebKitGestureEvent;
      event.preventDefault();
      if (!gestureActive) {
        gestureActive = true;
        gestureStartZoom = clamp(resolveZoomRef.current(), min, max);
      }
      armGestureSafetyUnlock();
      const scale =
        typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale > 0
          ? event.scale
          : 1;
      latestZoom = clamp(gestureStartZoom * scale, min, max);
      latestFocal = resolveEventFocalPoint(event, el);
      onUpdateRef.current(latestZoom, latestFocal);
    };

    const onGestureEnd = (rawEvent: Event) => {
      const event = rawEvent as WebKitGestureEvent;
      event.preventDefault();
      clearGestureSafetyTimer();
      if (!gestureActive) return;
      gestureActive = false;
      const scale =
        typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale > 0
          ? event.scale
          : null;
      if (scale !== null) {
        latestZoom = clamp(gestureStartZoom * scale, min, max);
      }
      latestFocal = resolveEventFocalPoint(event, el);
      onUpdateRef.current(latestZoom, latestFocal);
      onCommitRef.current?.(latestZoom, latestFocal);
    };

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (gestureActive) return;

      const normalizedDeltaY = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      if (!Number.isFinite(normalizedDeltaY) || normalizedDeltaY === 0) return;
      const clampedDelta = Math.max(-MAX_ABS_WHEEL_DELTA, Math.min(MAX_ABS_WHEEL_DELTA, normalizedDeltaY));
      const baseZoom = wheelBurstZoom ?? clamp(resolveZoomRef.current(), min, max);
      const nextZoom = clamp(baseZoom * Math.exp(-clampedDelta * WHEEL_SENSITIVITY), min, max);
      wheelBurstZoom = nextZoom;
      latestZoom = nextZoom;
      latestFocal = resolveEventFocalPoint(event, el);

      onUpdateRef.current(nextZoom, latestFocal);

      clearWheelCommitTimer();
      if (commitDebounceMs <= 0) {
        wheelBurstZoom = null;
        onCommitRef.current?.(nextZoom, latestFocal);
      } else {
        wheelCommitTimer = window.setTimeout(() => {
          wheelCommitTimer = null;
          wheelBurstZoom = null;
          onCommitRef.current?.(latestZoom, latestFocal);
        }, commitDebounceMs);
      }
    };

    el.addEventListener("gesturestart", onGestureStart, { passive: false });
    el.addEventListener("gesturechange", onGestureChange, { passive: false });
    el.addEventListener("gestureend", onGestureEnd, { passive: false });
    el.addEventListener("wheel", onWheel, { passive: false });

    return () => {
      clearGestureSafetyTimer();
      clearWheelCommitTimer();
      el.removeEventListener("gesturestart", onGestureStart);
      el.removeEventListener("gesturechange", onGestureChange);
      el.removeEventListener("gestureend", onGestureEnd);
      el.removeEventListener("wheel", onWheel);
    };
  }, [targetRef, min, max, enabled, commitDebounceMs]);
}
