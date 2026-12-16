import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";

export interface AttachmentDropzoneProps {
  onAdd(files: File[]): void;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  /** Container tag so full-pane surfaces preserve existing semantic/CSS structure. */
  as?: "div" | "aside";
  ariaLabel?: string;
  /** Changing scope (conversation or thread) resets any stuck drag counter. */
  scopeKey?: string;
  /** Translucent overlay hint rendered while dragging files over an active dropzone. */
  overlayLabel?: string;
}

function hasDraggedFiles(e: DragEvent<HTMLElement>): boolean {
  const types = e.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes("Files");
}

/**
 * Pane-level drag-and-drop surface that emits dropped files via `onAdd`.
 *
 * Uses a `dragenter`/`dragleave` counter to prevent overlay flicker when the pointer
 * crosses child elements, resets on `disabled`/scope switches and global `dragend`/`drop`,
 * and blocks default browser navigation when files are dropped onto a read-only pane.
 */
export function AttachmentDropzone({
  onAdd,
  children,
  className,
  disabled = false,
  as = "div",
  ariaLabel,
  scopeKey,
  overlayLabel,
}: AttachmentDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const dragCounterRef = useRef(0);

  useEffect(() => {
    dragCounterRef.current = 0;
    setDragging(false);
  }, [disabled, scopeKey]);

  useEffect(() => {
    function resetDrag() {
      dragCounterRef.current = 0;
      setDragging(false);
    }
    window.addEventListener("dragend", resetDrag);
    window.addEventListener("drop", resetDrag);
    return () => {
      window.removeEventListener("dragend", resetDrag);
      window.removeEventListener("drop", resetDrag);
    };
  }, []);

  function handleDragOver(e: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = disabled ? "none" : "copy";
    }
  }

  function handleDragEnter(e: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    if (disabled) {
      if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
      return;
    }
    dragCounterRef.current += 1;
    setDragging(true);
  }

  function handleDragLeave(e: DragEvent<HTMLElement>) {
    if (!hasDraggedFiles(e)) return;
    if (disabled) return;
    e.preventDefault();
    dragCounterRef.current = Math.max(0, dragCounterRef.current - 1);
    if (dragCounterRef.current === 0) {
      setDragging(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLElement>) {
    const isFileDrop = hasDraggedFiles(e) || (e.dataTransfer?.files?.length ?? 0) > 0;
    if (!isFileDrop) return;
    e.preventDefault();
    dragCounterRef.current = 0;
    setDragging(false);
    if (disabled) return;
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length === 0) return;
    onAdd(dropped);
  }

  const Tag = as;
  return (
    <Tag
      className={className}
      aria-label={ariaLabel}
      data-dragging={dragging && !disabled}
      data-disabled={disabled}
      onDragOver={handleDragOver}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {children}
      {dragging && !disabled && overlayLabel && (
        <div
          className="chat-dropzone-overlay"
          role="status"
          aria-live="polite"
          data-testid="chat-dropzone-overlay"
        >
          <div className="chat-dropzone-overlay-card">{overlayLabel}</div>
        </div>
      )}
    </Tag>
  );
}
