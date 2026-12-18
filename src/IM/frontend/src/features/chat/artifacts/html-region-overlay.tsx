import { useEffect, useRef, useState } from "react";
import type { AttachmentAnnotationAnchor } from "../chat-types";

type HtmlRegionAnchor = Extract<AttachmentAnnotationAnchor, { kind: "html-region" }>;

interface DragState {
  startX: number;
  startY: number;
  currX: number;
  currY: number;
  width: number;
  height: number;
}

export interface OverlayScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface HtmlRegionPin {
  id: string;
  anchor: HtmlRegionAnchor;
  variant: "posted" | "draft";
  index: number;
  title?: string;
}

/**
 * Parent-owned transparent overlay over a sandboxed HTML preview iframe.
 *
 * Captures viewport-relative drag rectangles without loosening `sandbox="allow-scripts"`,
 * renders persistent clickable pins/outlines for existing annotations & pending drafts,
 * and shows scaled highlight boxes when jumping to an `html-region` annotation.
 */
export function HtmlRegionOverlay({
  selecting,
  highlightedRegion,
  pins = [],
  zh,
  onCancelSelect,
  onRegionSelected,
  onPinClick,
}: {
  selecting: boolean;
  highlightedRegion: HtmlRegionAnchor | null;
  pins?: readonly HtmlRegionPin[];
  zh: boolean;
  onCancelSelect(): void;
  onRegionSelected(anchor: HtmlRegionAnchor, screenRect: OverlayScreenRect | null): void;
  onPinClick?(anchor: HtmlRegionAnchor, screenRect: OverlayScreenRect): void;
}) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);
  const [hoveredPinId, setHoveredPinId] = useState<string | null>(null);

  useEffect(() => {
    if (!selecting) {
      setDrag(null);
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onCancelSelect();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selecting, onCancelSelect]);

  if (!selecting && !highlightedRegion && pins.length === 0) return null;

  function relativeCoords(clientX: number, clientY: number) {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    const y = Math.max(0, Math.min(rect.height, clientY - rect.top));
    return { x, y, width: rect.width, height: rect.height };
  }

  function handlePointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (!selecting || event.button !== 0) return;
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
    const x = Math.round(Math.min(drag.startX, drag.currX));
    const y = Math.round(Math.min(drag.startY, drag.currY));
    const w = Math.round(Math.abs(drag.currX - drag.startX));
    const h = Math.round(Math.abs(drag.currY - drag.startY));
    const vw = Math.max(1, Math.round(drag.width));
    const vh = Math.max(1, Math.round(drag.height));
    const overlayRect = overlayRef.current?.getBoundingClientRect();
    setDrag(null);
    if (w >= 8 && h >= 8) {
      const screenRect: OverlayScreenRect | null = overlayRect
        ? {
            left: overlayRect.left + x,
            top: overlayRect.top + y,
            right: overlayRect.left + x + w,
            bottom: overlayRect.top + y + h,
            width: w,
            height: h,
          }
        : null;
      onRegionSelected(
        {
          kind: "html-region",
          x,
          y,
          w,
          h,
          viewport_width: vw,
          viewport_height: vh,
        },
        screenRect,
      );
    }
  }

  const dragBox = drag
    ? {
        left: Math.min(drag.startX, drag.currX),
        top: Math.min(drag.startY, drag.currY),
        width: Math.abs(drag.currX - drag.startX),
        height: Math.abs(drag.currY - drag.startY),
      }
    : null;

  const highlightStyle = highlightedRegion
    ? {
        left: `${(highlightedRegion.x / Math.max(1, highlightedRegion.viewport_width)) * 100}%`,
        top: `${(highlightedRegion.y / Math.max(1, highlightedRegion.viewport_height)) * 100}%`,
        width: `${(highlightedRegion.w / Math.max(1, highlightedRegion.viewport_width)) * 100}%`,
        height: `${(highlightedRegion.h / Math.max(1, highlightedRegion.viewport_height)) * 100}%`,
      }
    : null;

  return (
    <div
      ref={overlayRef}
      className={`artifact-html-overlay${selecting ? " artifact-html-overlay--selecting" : ""}`}
      data-testid="artifact-html-region-overlay"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => setDrag(null)}
    >
      {selecting && (
        <div className="artifact-html-overlay-hint" role="status">
          <span>{zh ? "拖动框选页面区域以添加批注（Esc 取消）" : "Drag to select a region to annotate (Esc to cancel)"}</span>
          <button
            type="button"
            className="artifact-html-overlay-cancel"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => {
              e.stopPropagation();
              onCancelSelect();
            }}
          >
            {zh ? "取消" : "Cancel"}
          </button>
        </div>
      )}
      {!selecting &&
        pins.map(pin => {
          const leftPct = (pin.anchor.x / Math.max(1, pin.anchor.viewport_width)) * 100;
          const topPct = (pin.anchor.y / Math.max(1, pin.anchor.viewport_height)) * 100;
          const widthPct = (pin.anchor.w / Math.max(1, pin.anchor.viewport_width)) * 100;
          const heightPct = (pin.anchor.h / Math.max(1, pin.anchor.viewport_height)) * 100;
          const isHovered = hoveredPinId === pin.id;
          return (
            <div key={pin.id} className="artifact-region-pin-group">
              <div
                className={`artifact-region-pin-box artifact-region-pin-box--${pin.variant}${isHovered ? " is-hovered" : ""}`}
                style={{
                  left: `${leftPct}%`,
                  top: `${topPct}%`,
                  width: `${widthPct}%`,
                  height: `${heightPct}%`,
                }}
              />
              <button
                type="button"
                className={`artifact-region-pin artifact-region-pin--${pin.variant}`}
                data-testid={`artifact-html-pin-${pin.variant}`}
                style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                title={pin.title || (zh ? "查看此处批注" : "View annotation")}
                aria-label={pin.title || (zh ? `查看第 ${pin.index} 处批注` : `View annotation ${pin.index}`)}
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
      {highlightStyle && (
        <div
          className="artifact-html-overlay-highlight"
          data-testid="artifact-html-region-highlight"
          style={highlightStyle}
        />
      )}
    </div>
  );
}
