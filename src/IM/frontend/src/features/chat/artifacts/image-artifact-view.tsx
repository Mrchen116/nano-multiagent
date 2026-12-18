import { useEffect, useRef } from "react";

import { bindImagePan } from "./image-pan";

export interface ImageArtifactViewProps {
  src: string;
  alt: string;
  zoom: number | "fit";
  checkerboard: boolean;
  onZoomChange(next: number | "fit"): void;
  onNaturalSize(size: { w: number; h: number }): void;
}

const MIN_IMG_ZOOM = 25;
const MAX_IMG_ZOOM = 400;

/** Image & safe static SVG viewer with pointer drag-to-pan, Ctrl/pinch wheel zoom, and double-click toggle. */
export function ImageArtifactView({
  src,
  alt,
  zoom,
  checkerboard,
  onZoomChange,
  onNaturalSize,
}: ImageArtifactViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const zoomRef = useRef<number | "fit">(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    const img = imgRef.current;
    const stage = stageRef.current;
    if (!img || !stage) return;
    return bindImagePan(img, stage);
  }, [src]);

  // Re-evaluate pan availability whenever zoom changes.
  useEffect(() => {
    const img = imgRef.current;
    const stage = stageRef.current;
    if (!img || !stage) return;
    const raf = window.requestAnimationFrame(() => {
      const overflowing =
        stage.scrollWidth > stage.clientWidth + 1 || stage.scrollHeight > stage.clientHeight + 1;
      img.dataset.pan = overflowing ? "available" : "none";
      img.draggable = !overflowing;
    });
    return () => window.cancelAnimationFrame(raf);
  }, [zoom]);

  // Ctrl/Cmd + wheel & trackpad pinch zoom inside the image stage.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const base = zoomRef.current === "fit" ? 100 : zoomRef.current;
      const step = event.deltaY < 0 ? 15 : -15;
      const next = Math.max(MIN_IMG_ZOOM, Math.min(MAX_IMG_ZOOM, Math.round(base + step)));
      onZoomChange(next);
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [onZoomChange]);

  const handleDoubleClick = () => {
    onZoomChange(zoom === "fit" ? 150 : "fit");
  };

  return (
    <div
      ref={stageRef}
      className={`artifact-image-stage${checkerboard ? " artifact-image-stage--checker" : ""}${zoom !== "fit" ? " artifact-image-stage--zoomed" : ""}`}
      data-artifact-image-stage="true"
    >
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        className={`artifact-image-img${zoom === "fit" ? " artifact-image-img--fit" : ""}`}
        style={zoom === "fit" ? undefined : { width: `${zoom}%`, maxWidth: "none", maxHeight: "none" }}
        onDoubleClick={handleDoubleClick}
        onLoad={e => {
          const img = e.currentTarget;
          if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            onNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
          }
        }}
      />
    </div>
  );
}
