import type React from "react";
import {
  SPLITTER_KEY_SHIFT_STEP_PX,
  SPLITTER_KEY_STEP_PX,
} from "../hooks/use-resizable-pane-width";

export interface ResizablePaneSplitterProps {
  /** Current effective width of the controlled left pane in CSS px. */
  width: number;
  /** Minimum allowed width in CSS px. */
  minWidth: number;
  /** Current effective maximum width in CSS px. */
  maxWidth: number;
  /** True while an active pointer drag is in progress. */
  isDragging: boolean;
  /** Localized accessible label describing the splitter and double-click reset. */
  ariaLabel: string;
  /** Optional `data-testid` attribute for component and browser tests. */
  testId?: string;
  /** Optional extra CSS classes (e.g. `hidden lg:block` to match desktop rail breakpoints). */
  className?: string;
  onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  onDoubleClick: () => void;
  onNudge: (deltaPx: number) => void;
  onReset: () => void;
}

/**
 * Draggable 1px vertical pane divider reusing the Chat S1 `.ws-splitter` visual
 * treatment (11px hit zone, accent hover/focus/drag highlight) without collapse handles.
 */
export function ResizablePaneSplitter({
  width,
  minWidth,
  maxWidth,
  isDragging,
  ariaLabel,
  testId,
  className,
  onPointerDown,
  onDoubleClick,
  onNudge,
  onReset,
}: ResizablePaneSplitterProps) {
  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      const step = event.shiftKey ? SPLITTER_KEY_SHIFT_STEP_PX : SPLITTER_KEY_STEP_PX;
      onNudge(event.key === "ArrowLeft" ? -step : step);
    } else if (event.key === "Home") {
      event.preventDefault();
      onReset();
    }
  };

  const classes = ["ws-splitter", isDragging ? "is-dragging" : "", className ?? ""]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      className={classes}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={ariaLabel}
      aria-valuenow={width}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      data-testid={testId}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onKeyDown={handleKeyDown}
    />
  );
}
