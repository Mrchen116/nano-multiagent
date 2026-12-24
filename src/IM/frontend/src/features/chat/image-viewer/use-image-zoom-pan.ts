import { useCallback, useEffect, useRef, useState } from "react";
import {
  clamp,
  clampCenter,
  classifyWheelEvent,
  computeFitDimensions,
  INITIAL_VIEW_STATE,
  MAX_VIEWER_SCALE,
  MIN_VIEWER_SCALE,
  panByDelta,
  zoomAtPoint,
  type ImageViewState,
} from "./zoom-math";

export interface StagePadding {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface GestureEventLike extends Event {
  scale: number;
  clientX?: number;
  clientY?: number;
}

export interface UseImageZoomPanOptions {
  stageRef: React.RefObject<HTMLDivElement | null>;
  naturalSize: { w: number; h: number } | null;
  padding: StagePadding;
  active: boolean;
  initialView?: ImageViewState | null;
}

export function useImageZoomPan({
  stageRef,
  naturalSize,
  padding,
  active,
  initialView,
}: UseImageZoomPanOptions) {
  const [stageSize, setStageSize] = useState<{ w: number; h: number }>({ w: 0, h: 0 });
  const [view, setView] = useState<ImageViewState>(() => initialView ?? INITIAL_VIEW_STATE);
  const [isDragging, setIsDragging] = useState(false);

  const viewRef = useRef(view);
  viewRef.current = view;
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;

  const availW = Math.max(1, stageSize.w - padding.left - padding.right);
  const availH = Math.max(1, stageSize.h - padding.top - padding.bottom);
  const availRef = useRef({ w: availW, h: availH });
  availRef.current = { w: availW, h: availH };

  const fit = naturalSize && stageSize.w > 0 && stageSize.h > 0
    ? computeFitDimensions(availW, availH, naturalSize.w, naturalSize.h)
    : { fitW: 0, fitH: 0, fitScale: 1 };

  const fitRef = useRef(fit);
  fitRef.current = fit;

  const lastWheelAtRef = useRef(0);
  const trackpadPanActiveRef = useRef(false);
  const gesturePinchRef = useRef<{ startScale: number; px: number; py: number } | null>(null);
  const dragRef = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  // Measure stage dimensions and re-clamp center whenever window resizes.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const measure = () => {
      const rect = stage.getBoundingClientRect();
      const nextW = rect.width;
      const nextH = rect.height;
      setStageSize((prev) =>
        Math.abs(prev.w - nextW) < 0.5 && Math.abs(prev.h - nextH) < 0.5
          ? prev
          : { w: nextW, h: nextH },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const obs = new ResizeObserver(measure);
    obs.observe(stage);
    return () => obs.disconnect();
  }, [stageRef]);

  const originX = (padding.left + (stageSize.w - padding.right)) / 2;
  const originY = (padding.top + (stageSize.h - padding.bottom)) / 2;
  const originRef = useRef({ x: originX, y: originY });
  originRef.current = { x: originX, y: originY };

  // Re-clamp center whenever stage size or natural image size updates.
  useEffect(() => {
    if (stageSize.w <= 0 || stageSize.h <= 0 || fit.fitW <= 0 || fit.fitH <= 0) return;
    setView((prev) => {
      const clamped = clampCenter(prev.cx, prev.cy, prev.scale, availW, availH, fit.fitW, fit.fitH);
      if (Math.abs(clamped.cx - prev.cx) < 1e-6 && Math.abs(clamped.cy - prev.cy) < 1e-6) {
        return prev;
      }
      return { ...prev, cx: clamped.cx, cy: clamped.cy };
    });
  }, [stageSize.w, stageSize.h, availW, availH, fit.fitW, fit.fitH]);

  const resetFit = useCallback((next?: ImageViewState) => {
    dragRef.current = null;
    gesturePinchRef.current = null;
    trackpadPanActiveRef.current = false;
    setIsDragging(false);
    setView(next ?? INITIAL_VIEW_STATE);
  }, []);

  const zoomTo = useCallback((nextScale: number, anchor?: { px: number; py: number }) => {
    const { fitW, fitH } = fitRef.current;
    const { x: ox, y: oy } = originRef.current;
    const { w: aw, h: ah } = availRef.current;
    if (fitW <= 0 || fitH <= 0) return;
    const px = anchor ? anchor.px : ox;
    const py = anchor ? anchor.py : oy;
    setView((prev) => zoomAtPoint(prev, nextScale, px, py, ox, oy, fitW, fitH, aw, ah));
  }, []);

  const zoomIn = useCallback(() => {
    zoomTo(viewRef.current.scale * 1.25);
  }, [zoomTo]);

  const zoomOut = useCallback(() => {
    zoomTo(viewRef.current.scale / 1.25);
  }, [zoomTo]);

  // Bind non-passive wheel and WebKit gesture* listeners directly on the stage container.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !active) return;

    const relativePoint = (clientX?: number, clientY?: number) => {
      const rect = stage.getBoundingClientRect();
      if (typeof clientX === "number" && typeof clientY === "number" && (clientX !== 0 || clientY !== 0)) {
        return { px: clientX - rect.left, py: clientY - rect.top };
      }
      return { px: rect.width / 2, py: rect.height / 2 };
    };

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (gesturePinchRef.current) return;
      const { w, h } = stageSizeRef.current;
      const { fitW, fitH } = fitRef.current;
      if (w <= 0 || h <= 0 || fitW <= 0 || fitH <= 0) return;

      const now = performance.now();
      const elapsed = now - lastWheelAtRef.current;
      const wheelDeltaY = (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
      const action = classifyWheelEvent(
        {
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
          deltaMode: event.deltaMode,
          deltaX: event.deltaX,
          deltaY: event.deltaY,
          wheelDeltaY,
        },
        trackpadPanActiveRef.current,
        elapsed,
      );
      if (!event.ctrlKey && !event.metaKey) {
        lastWheelAtRef.current = now;
      }
      trackpadPanActiveRef.current = action.trackpadPanActive;

      if (action.kind === "zoom") {
        const pt = relativePoint(event.clientX, event.clientY);
        const { x: ox, y: oy } = originRef.current;
        const { w: aw, h: ah } = availRef.current;
        setView((prev) =>
          zoomAtPoint(prev, prev.scale * action.factor, pt.px, pt.py, ox, oy, fitW, fitH, aw, ah),
        );
      } else if (action.kind === "pan") {
        const { w: aw, h: ah } = availRef.current;
        setView((prev) => panByDelta(prev, action.dx, action.dy, fitW, fitH, aw, ah));
      }
    };

    const onGestureStart = (raw: Event) => {
      raw.preventDefault();
      const event = raw as GestureEventLike;
      const pt = relativePoint(event.clientX, event.clientY);
      gesturePinchRef.current = { startScale: viewRef.current.scale, px: pt.px, py: pt.py };
    };

    const onGestureChange = (raw: Event) => {
      raw.preventDefault();
      const event = raw as GestureEventLike;
      const pinch = gesturePinchRef.current;
      if (!pinch || !Number.isFinite(event.scale) || event.scale <= 0) return;
      const { fitW, fitH } = fitRef.current;
      if (fitW <= 0 || fitH <= 0) return;
      const { x: ox, y: oy } = originRef.current;
      const { w: aw, h: ah } = availRef.current;
      const targetScale = clamp(pinch.startScale * event.scale, MIN_VIEWER_SCALE, MAX_VIEWER_SCALE);
      setView((prev) => zoomAtPoint(prev, targetScale, pinch.px, pinch.py, ox, oy, fitW, fitH, aw, ah));
    };

    const onGestureEnd = (raw: Event) => {
      raw.preventDefault();
      gesturePinchRef.current = null;
    };

    stage.addEventListener("wheel", onWheel, { passive: false });
    stage.addEventListener("gesturestart", onGestureStart, { passive: false });
    stage.addEventListener("gesturechange", onGestureChange, { passive: false });
    stage.addEventListener("gestureend", onGestureEnd, { passive: false });
    return () => {
      stage.removeEventListener("wheel", onWheel);
      stage.removeEventListener("gesturestart", onGestureStart);
      stage.removeEventListener("gesturechange", onGestureChange);
      stage.removeEventListener("gestureend", onGestureEnd);
    };
  }, [stageRef, active]);

  const renderedW = fit.fitW * view.scale;
  const renderedH = fit.fitH * view.scale;
  const canPan = active && view.scale > 1 + 1e-4;

  const onImagePointerDown = useCallback(
    (event: React.PointerEvent<HTMLImageElement>) => {
      if (event.button !== 0 || !canPan) return;
      event.preventDefault();
      event.stopPropagation();
      dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
      setIsDragging(true);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    },
    [canPan],
  );

  const onImagePointerMove = useCallback((event: React.PointerEvent<HTMLImageElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (event.buttons === 0) {
      dragRef.current = null;
      setIsDragging(false);
      return;
    }
    event.preventDefault();
    const dx = drag.x - event.clientX;
    const dy = drag.y - event.clientY;
    drag.x = event.clientX;
    drag.y = event.clientY;
    const { fitW, fitH } = fitRef.current;
    const { w: aw, h: ah } = availRef.current;
    setView((prev) => panByDelta(prev, dx, dy, fitW, fitH, aw, ah));
  }, []);

  const endDrag = useCallback((event: React.PointerEvent<HTMLImageElement>) => {
    if (!dragRef.current || dragRef.current.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setIsDragging(false);
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  }, []);

  const offsetLeft = originX - view.cx * renderedW;
  const offsetTop = originY - view.cy * renderedH;

  return {
    view,
    viewRef,
    stageSize,
    fit,
    renderedW,
    renderedH,
    offsetLeft,
    offsetTop,
    canPan,
    isDragging,
    canZoomIn: view.scale < MAX_VIEWER_SCALE - 0.001,
    canZoomOut: view.scale > MIN_VIEWER_SCALE + 0.001,
    zoomPercent: Math.round(view.scale * 100),
    zoomIn,
    zoomOut,
    resetFit,
    onImagePointerDown,
    onImagePointerMove,
    onImagePointerUp: endDrag,
    onImagePointerCancel: endDrag,
  };
}
