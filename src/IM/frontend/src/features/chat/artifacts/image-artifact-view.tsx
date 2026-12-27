import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AttachmentAnnotationAnchor } from "../chat-types";

import { bindImagePan } from "./image-pan";
import { type PinchFocalPoint, usePinchZoom } from "./use-pinch-zoom";

type ImageRegionAnchor = Extract<AttachmentAnnotationAnchor, { kind: "image-region" }>;

export interface ImagePin {
  id: string;
  anchor: ImageRegionAnchor;
  variant: "posted" | "draft";
  index: number;
  title?: string;
}

export interface ImageScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface ImageArtifactViewProps {
  src: string;
  alt: string;
  zoom: number | "fit";
  checkerboard: boolean;
  zh?: boolean;
  selectingRegion?: boolean;
  highlightedRegion?: ImageRegionAnchor | null;
  activeDraftRegion?: ImageRegionAnchor | null;
  scrollToRegion?: { anchor: ImageRegionAnchor; nonce: number } | null;
  pins?: readonly ImagePin[];
  onZoomChange(next: number | "fit"): void;
  onNaturalSize(size: { w: number; h: number }): void;
  onCancelSelect?(): void;
  onRegionSelected?(anchor: ImageRegionAnchor, rect: ImageScreenRect | null): void;
  onPinClick?(anchor: ImageRegionAnchor, rect: ImageScreenRect): void;
}

const MIN_IMG_ZOOM = 25;
const MAX_IMG_ZOOM = 400;

interface DragState {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  width: number;
  height: number;
}

function round4(n: number): number {
  return Math.max(0, Math.min(1, Math.round(n * 10_000) / 10_000));
}

/** Image & safe static SVG viewer with zoom/pan plus anchored region/pin annotations. */
export function ImageArtifactView({
  src,
  alt,
  zoom,
  checkerboard,
  zh = false,
  selectingRegion = false,
  highlightedRegion = null,
  activeDraftRegion = null,
  scrollToRegion = null,
  pins = [],
  onZoomChange,
  onNaturalSize,
  onCancelSelect,
  onRegionSelected,
  onPinClick,
}: ImageArtifactViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const zoomRef = useRef<number | "fit">(zoom);
  zoomRef.current = zoom;
  const pendingFocalRef = useRef<{
    relX: number;
    relY: number;
    viewX: number;
    viewY: number;
  } | null>(null);
  const deferredScrollRef = useRef<ImageRegionAnchor | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [hoveredPinId, setHoveredPinId] = useState<string | null>(null);

  useEffect(() => {
    if (selectingRegion) return;
    const img = imgRef.current;
    const stage = stageRef.current;
    if (!img || !stage) return;
    return bindImagePan(img, stage);
  }, [src, selectingRegion]);

  useEffect(() => {
    if (!selectingRegion) {
      setDrag(null);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancelSelect?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectingRegion, onCancelSelect]);

  // Re-evaluate pan availability whenever zoom changes.
  useEffect(() => {
    const img = imgRef.current;
    const stage = stageRef.current;
    if (!img || !stage) return;
    const raf = window.requestAnimationFrame(() => {
      const overflowing =
        !selectingRegion &&
        (stage.scrollWidth > stage.clientWidth + 1 || stage.scrollHeight > stage.clientHeight + 1);
      img.dataset.pan = overflowing ? "available" : "none";
      img.draggable = !overflowing && !selectingRegion;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [zoom, selectingRegion]);

  const resolveCurrentNumericZoom = useCallback((): number => {
    if (typeof zoomRef.current === "number" && Number.isFinite(zoomRef.current)) {
      return zoomRef.current;
    }
    const stage = stageRef.current;
    const frame = frameRef.current;
    if (stage && frame) {
      const style = typeof window.getComputedStyle === "function" ? window.getComputedStyle(stage) : null;
      const padX = style ? (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0) : 0;
      const innerWidth = stage.clientWidth - padX;
      const frameWidth = frame.offsetWidth || frame.getBoundingClientRect().width;
      if (innerWidth > 0 && frameWidth > 0) {
        return Math.max(MIN_IMG_ZOOM, Math.min(MAX_IMG_ZOOM, (frameWidth / innerWidth) * 100));
      }
    }
    return 100;
  }, []);

  const captureFocalPoint = useCallback((focal: PinchFocalPoint) => {
    const stage = stageRef.current;
    const frame = frameRef.current;
    if (!stage || !frame) return;
    const stageRect = stage.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    if (frameRect.width <= 0 || frameRect.height <= 0 || stageRect.width <= 0 || stageRect.height <= 0) {
      return;
    }
    pendingFocalRef.current = {
      relX: Math.max(0, Math.min(1, (focal.clientX - frameRect.left) / frameRect.width)),
      relY: Math.max(0, Math.min(1, (focal.clientY - frameRect.top) / frameRect.height)),
      viewX: focal.clientX - stageRect.left,
      viewY: focal.clientY - stageRect.top,
    };
  }, []);

  // Dual-track Ctrl/Cmd+wheel and WebKit gesturestart/gesturechange/gestureend pinch zoom.
  usePinchZoom({
    targetRef: stageRef,
    min: MIN_IMG_ZOOM,
    max: MAX_IMG_ZOOM,
    resolveCurrentZoom: resolveCurrentNumericZoom,
    onZoomUpdate: (nextZoom, focal) => {
      captureFocalPoint(focal);
      const rounded = Math.round(nextZoom * 10) / 10;
      zoomRef.current = rounded;
      onZoomChange(rounded);
    },
    commitDebounceMs: 0,
  });

  // Keep the pointer/pinch focal point visually stable after zoom layout commits.
  useLayoutEffect(() => {
    const focal = pendingFocalRef.current;
    if (!focal) return;
    pendingFocalRef.current = null;
    const stage = stageRef.current;
    const frame = frameRef.current;
    if (!stage || !frame) return;
    const stageRect = stage.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    if (frameRect.width <= 0 || frameRect.height <= 0) return;
    const maxLeft = Math.max(0, stage.scrollWidth - stage.clientWidth);
    const maxTop = Math.max(0, stage.scrollHeight - stage.clientHeight);
    const nextLeft = (frameRect.left - stageRect.left) + stage.scrollLeft + focal.relX * frameRect.width - focal.viewX;
    const nextTop = (frameRect.top - stageRect.top) + stage.scrollTop + focal.relY * frameRect.height - focal.viewY;
    stage.scrollLeft = Math.max(0, Math.min(maxLeft, nextLeft));
    stage.scrollTop = Math.max(0, Math.min(maxTop, nextTop));
  }, [zoom]);

  const scrollToImageAnchor = useCallback((anchor: ImageRegionAnchor): boolean => {
    const stage = stageRef.current;
    const frame = frameRef.current;
    if (!stage || !frame) return false;
    const stageRect = stage.getBoundingClientRect();
    const frameRect = frame.getBoundingClientRect();
    if (frameRect.width <= 0 || frameRect.height <= 0 || stageRect.width <= 0 || stageRect.height <= 0) {
      return false;
    }
    const centerX = (anchor.x + anchor.w / 2) * frameRect.width;
    const centerY = (anchor.y + anchor.h / 2) * frameRect.height;
    const maxLeft = Math.max(0, stage.scrollWidth - stage.clientWidth);
    const maxTop = Math.max(0, stage.scrollHeight - stage.clientHeight);
    const rawLeft = (frameRect.left - stageRect.left) + stage.scrollLeft + centerX - stage.clientWidth / 2;
    const rawTop = (frameRect.top - stageRect.top) + stage.scrollTop + centerY - stage.clientHeight / 2;
    const left = Math.max(0, Math.min(maxLeft, rawLeft));
    const top = Math.max(0, Math.min(maxTop, rawTop));
    if (typeof stage.scrollTo === "function") {
      stage.scrollTo({ left, top, behavior: "smooth" });
    } else {
      stage.scrollLeft = left;
      stage.scrollTop = top;
    }
    return true;
  }, []);

  useEffect(() => {
    if (!scrollToRegion) return;
    const img = imgRef.current;
    const ready = Boolean(img && (img.complete || img.naturalWidth > 0));
    if (ready && scrollToImageAnchor(scrollToRegion.anchor)) {
      deferredScrollRef.current = null;
      return;
    }
    deferredScrollRef.current = scrollToRegion.anchor;
  }, [scrollToRegion, scrollToImageAnchor]);

  const handleDoubleClick = () => {
    if (selectingRegion) return;
    onZoomChange(zoom === "fit" ? 150 : "fit");
  };

  function relativeCoords(clientX: number, clientY: number) {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    return { x, y, width: rect.width, height: rect.height };
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!selectingRegion || event.button !== 0) return;
    const pos = relativeCoords(event.clientX, event.clientY);
    if (!pos) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({
      startX: pos.x,
      startY: pos.y,
      currX: pos.x,
      currY: pos.y,
      width: pos.width,
      height: pos.height,
    });
  }

  function handlePointerMove(event: React.PointerEvent<HTMLDivElement>) {
    if (!drag) return;
    const pos = relativeCoords(event.clientX, event.clientY);
    if (!pos) return;
    setDrag(prev => (prev ? { ...prev, currX: pos.x, currY: pos.y, width: pos.width, height: pos.height } : null));
  }

  function handlePointerUp() {
    if (!drag) return;
    const leftPx = Math.min(drag.startX, drag.currX);
    const topPx = Math.min(drag.startY, drag.currY);
    const wPx = Math.abs(drag.currX - drag.startX);
    const hPx = Math.abs(drag.currY - drag.startY);
    const overlayRect = overlayRef.current?.getBoundingClientRect();
    const totalW = Math.max(1, drag.width);
    const totalH = Math.max(1, drag.height);
    setDrag(null);

    const isBox = wPx >= 8 && hPx >= 8;
    const nx = round4(leftPx / totalW);
    const ny = round4(topPx / totalH);
    const nw = isBox ? round4(Math.min(wPx / totalW, 1 - nx)) : 0;
    const nh = isBox ? round4(Math.min(hPx / totalH, 1 - ny)) : 0;

    const screenRect: ImageScreenRect | null = overlayRect
      ? {
          left: overlayRect.left + leftPx,
          top: overlayRect.top + topPx,
          right: overlayRect.left + leftPx + (isBox ? wPx : 12),
          bottom: overlayRect.top + topPx + (isBox ? hPx : 12),
          width: isBox ? wPx : 12,
          height: isBox ? hPx : 12,
        }
      : null;

    onRegionSelected?.({ kind: "image-region", x: nx, y: ny, w: nw, h: nh }, screenRect);
  }

  const dragBox = drag
    ? {
        left: Math.min(drag.startX, drag.currX),
        top: Math.min(drag.startY, drag.currY),
        width: Math.abs(drag.currX - drag.startX),
        height: Math.abs(drag.currY - drag.startY),
      }
    : null;

  const showOverlay = selectingRegion || Boolean(highlightedRegion) || Boolean(activeDraftRegion) || pins.length > 0;

  return (
    <div
      ref={stageRef}
      className={`artifact-image-stage${checkerboard ? " artifact-image-stage--checker" : ""}${zoom !== "fit" ? " artifact-image-stage--zoomed" : ""}`}
      data-artifact-image-stage="true"
    >
      <div
        ref={frameRef}
        className={`artifact-image-frame${zoom === "fit" ? " artifact-image-frame--fit" : ""}`}
        style={zoom === "fit" ? undefined : { width: `${zoom}%` }}
      >
        <img
          ref={imgRef}
          src={src}
          alt={alt}
          className={`artifact-image-img${zoom === "fit" ? " artifact-image-img--fit" : ""}`}
          style={zoom === "fit" ? undefined : { width: "100%", maxWidth: "none", maxHeight: "none" }}
          onDoubleClick={handleDoubleClick}
          onLoad={e => {
            const img = e.currentTarget;
            if (img.naturalWidth > 0 && img.naturalHeight > 0) {
              onNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
            }
            const deferred = deferredScrollRef.current;
            if (deferred) {
              deferredScrollRef.current = null;
              window.requestAnimationFrame(() => {
                scrollToImageAnchor(deferred);
              });
            }
          }}
        />
        {showOverlay && (
          <div
            ref={overlayRef}
            className={`artifact-image-overlay${selectingRegion ? " artifact-image-overlay--selecting" : ""}`}
            data-testid="artifact-image-region-overlay"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={() => setDrag(null)}
          >
            {selectingRegion && (
              <div className="artifact-html-overlay-hint" role="status">
                <span>
                  {zh
                    ? "单击打点或拖动框选图片区域（Esc 取消）"
                    : "Click to pin or drag to select a region (Esc to cancel)"}
                </span>
                <button
                  type="button"
                  className="artifact-html-overlay-cancel"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => {
                    e.stopPropagation();
                    onCancelSelect?.();
                  }}
                >
                  {zh ? "取消" : "Cancel"}
                </button>
              </div>
            )}
            {!selectingRegion &&
              pins.map(pin => {
                const isBox = pin.anchor.w > 0 && pin.anchor.h > 0;
                const isHovered = hoveredPinId === pin.id;
                return (
                  <div key={pin.id} className="artifact-region-pin-group">
                    {isBox && (
                      <div
                        className={`artifact-region-pin-box artifact-region-pin-box--${pin.variant}${isHovered ? " is-hovered" : ""}`}
                        style={{
                          left: `${pin.anchor.x * 100}%`,
                          top: `${pin.anchor.y * 100}%`,
                          width: `${pin.anchor.w * 100}%`,
                          height: `${pin.anchor.h * 100}%`,
                        }}
                      />
                    )}
                    <button
                      type="button"
                      className={`artifact-region-pin artifact-region-pin--${pin.variant}`}
                      data-testid={`artifact-image-pin-${pin.variant}`}
                      data-artifact-image-pin-id={pin.id}
                      style={{
                        left: `${pin.anchor.x * 100}%`,
                        top: `${pin.anchor.y * 100}%`,
                      }}
                      title={pin.title || (zh ? "查看图片批注" : "View image annotation")}
                      aria-label={pin.title || (zh ? `查看第 ${pin.index} 处图片批注` : `View image annotation ${pin.index}`)}
                      onMouseEnter={() => setHoveredPinId(pin.id)}
                      onMouseLeave={() => setHoveredPinId(prev => (prev === pin.id ? null : prev))}
                      onPointerDown={e => e.stopPropagation()}
                      onClick={e => {
                        e.stopPropagation();
                        const r = e.currentTarget.getBoundingClientRect();
                        onPinClick?.(pin.anchor, {
                          left: r.left,
                          top: r.top,
                          right: r.right,
                          bottom: r.bottom,
                          width: r.width,
                          height: r.height,
                        });
                      }}
                    >
                      {pin.index}
                    </button>
                  </div>
                );
              })}
            {dragBox && (
              <div
                className="artifact-html-overlay-dragbox"
                style={{
                  left: `${dragBox.left}px`,
                  top: `${dragBox.top}px`,
                  width: `${dragBox.width}px`,
                  height: `${dragBox.height}px`,
                }}
              />
            )}
            {activeDraftRegion && (
              <div
                className={
                  activeDraftRegion.w > 0 && activeDraftRegion.h > 0
                    ? "artifact-html-overlay-highlight"
                    : "artifact-image-pin-highlight"
                }
                data-artifact-highlight-id="__active-draft__"
                style={
                  activeDraftRegion.w > 0 && activeDraftRegion.h > 0
                    ? {
                        left: `${activeDraftRegion.x * 100}%`,
                        top: `${activeDraftRegion.y * 100}%`,
                        width: `${activeDraftRegion.w * 100}%`,
                        height: `${activeDraftRegion.h * 100}%`,
                      }
                    : {
                        left: `${activeDraftRegion.x * 100}%`,
                        top: `${activeDraftRegion.y * 100}%`,
                      }
                }
              />
            )}
            {highlightedRegion && (
              <div
                className={
                  highlightedRegion.w > 0 && highlightedRegion.h > 0
                    ? "artifact-html-overlay-highlight"
                    : "artifact-image-pin-highlight"
                }
                data-testid="artifact-image-region-highlight"
                style={
                  highlightedRegion.w > 0 && highlightedRegion.h > 0
                    ? {
                        left: `${highlightedRegion.x * 100}%`,
                        top: `${highlightedRegion.y * 100}%`,
                        width: `${highlightedRegion.w * 100}%`,
                        height: `${highlightedRegion.h * 100}%`,
                      }
                    : {
                        left: `${highlightedRegion.x * 100}%`,
                        top: `${highlightedRegion.y * 100}%`,
                      }
                }
              />
            )}
          </div>
        )}
      </div>
    </div>
  );
}
