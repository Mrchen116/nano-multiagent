/**
 * Pointer-capture drag-to-pan for overflowing image/SVG previews.
 *
 * When the rendered image fits entirely within its scrollport, native drag stays enabled
 * and `data-pan="none"`. Once zoomed beyond the scrollport bounds, `data-pan="available"`
 * switches the cursor to a grab hand and left-mouse dragging pans the viewport smoothly.
 */
export function bindImagePan(image: HTMLImageElement, scrollport: HTMLElement): () => void {
  let activePointer: { id: number; x: number; y: number; panning: boolean } | undefined;

  const isOverflowing = (): boolean =>
    scrollport.scrollWidth > scrollport.clientWidth + 1 ||
    scrollport.scrollHeight > scrollport.clientHeight + 1;

  const measure = (): void => {
    if (activePointer !== undefined) return;
    const canPan = isOverflowing();
    image.dataset.pan = canPan ? "available" : "none";
    image.draggable = !canPan;
  };

  const finish = (): void => {
    const prev = activePointer;
    activePointer = undefined;
    if (prev !== undefined && typeof image.hasPointerCapture === "function" && image.hasPointerCapture(prev.id)) {
      image.releasePointerCapture(prev.id);
    }
    measure();
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0 || event.pointerType !== "mouse") return;
    measure();
    const panning = isOverflowing();
    activePointer = { id: event.pointerId, x: event.clientX, y: event.clientY, panning };
    if (!panning) return;
    event.preventDefault();
    image.dataset.pan = "active";
    if (typeof image.setPointerCapture === "function") {
      image.setPointerCapture(event.pointerId);
    }
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!activePointer || !activePointer.panning || event.pointerId !== activePointer.id) return;
    if (event.buttons !== 1) {
      finish();
      return;
    }
    event.preventDefault();
    const maxLeft = Math.max(0, scrollport.scrollWidth - scrollport.clientWidth);
    const maxTop = Math.max(0, scrollport.scrollHeight - scrollport.clientHeight);
    scrollport.scrollLeft = Math.max(0, Math.min(maxLeft, scrollport.scrollLeft + activePointer.x - event.clientX));
    scrollport.scrollTop = Math.max(0, Math.min(maxTop, scrollport.scrollTop + activePointer.y - event.clientY));
    activePointer.x = event.clientX;
    activePointer.y = event.clientY;
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (activePointer && event.pointerId === activePointer.id) finish();
  };

  const onDragStart = (event: DragEvent): void => {
    if (activePointer?.panning ?? isOverflowing()) {
      event.preventDefault();
    } else {
      finish();
    }
  };

  const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
  observer?.observe(image);
  observer?.observe(scrollport);

  image.addEventListener("load", measure);
  image.addEventListener("pointerenter", measure);
  image.addEventListener("pointerdown", onPointerDown);
  image.addEventListener("pointermove", onPointerMove);
  image.addEventListener("pointerup", onPointerUp);
  image.addEventListener("pointercancel", onPointerUp);
  image.addEventListener("lostpointercapture", finish);
  image.addEventListener("dragstart", onDragStart);
  image.addEventListener("dragend", finish);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("blur", finish);
  measure();

  return () => {
    observer?.disconnect();
    image.removeEventListener("load", measure);
    image.removeEventListener("pointerenter", measure);
    image.removeEventListener("pointerdown", onPointerDown);
    image.removeEventListener("pointermove", onPointerMove);
    image.removeEventListener("pointerup", onPointerUp);
    image.removeEventListener("pointercancel", onPointerUp);
    image.removeEventListener("lostpointercapture", finish);
    image.removeEventListener("dragstart", onDragStart);
    image.removeEventListener("dragend", finish);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("blur", finish);
    finish();
  };
}
