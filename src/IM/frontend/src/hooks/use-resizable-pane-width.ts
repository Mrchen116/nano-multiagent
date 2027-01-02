import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type React from "react";

export const DEFAULT_LIST_PANE_WIDTH_PX = 280;
export const MIN_LIST_PANE_WIDTH_PX = 216;
export const MAX_LIST_PANE_WIDTH_PX = 380;
export const MIN_DETAIL_PANE_WIDTH_PX = 340;
export const SPLITTER_KEY_STEP_PX = 16;
export const SPLITTER_KEY_SHIFT_STEP_PX = 48;

export const AGENTS_RAIL_WIDTH_STORAGE_KEY = "crewden:pane-width:agents-rail:v1";
export const PEOPLE_SIDEBAR_WIDTH_STORAGE_KEY = "crewden:pane-width:people-sidebar:v1";

/**
 * Clamp a pane width between min and max bounds.
 *
 * Args:
 *   value: Candidate pixel width.
 *   min: Minimum allowed pixel width.
 *   max: Maximum allowed pixel width.
 *
 * Returns:
 *   Clamped pixel width.
 */
export function clampPaneWidth(value: number, min: number, max: number): number {
  if (max < min) return min;
  return Math.max(min, Math.min(max, value));
}

/**
 * Compute the maximum allowed left-pane width given the current container width.
 *
 * Reserves `minContentWidth` plus 1px for the splitter hairline so the right
 * detail pane never overflows horizontally in narrow desktop windows.
 *
 * Args:
 *   containerWidth: Measured flex container width in CSS px (0 when unmeasured).
 *   minWidth: Lower bound for the left pane.
 *   maxWidth: Upper bound for the left pane.
 *   minContentWidth: Minimum reserved width for the adjacent detail pane.
 *
 * Returns:
 *   Effective maximum width in CSS px.
 */
export function computeEffectiveMaxPaneWidth(
  containerWidth: number,
  minWidth: number,
  maxWidth: number,
  minContentWidth: number,
): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) {
    return maxWidth;
  }
  const availableForList = Math.floor(containerWidth) - minContentWidth - 1;
  return Math.min(maxWidth, Math.max(minWidth, availableForList));
}

/**
 * Read a persisted pane width from localStorage with safe fallback and clamping.
 *
 * Args:
 *   storageKey: localStorage key for this surface.
 *   defaultWidth: Fallback width when missing or malformed.
 *   minWidth: Lower width bound.
 *   maxWidth: Upper width bound.
 *
 * Returns:
 *   Sanitized persisted pixel width.
 */
export function loadResizablePaneWidth(
  storageKey: string,
  defaultWidth = DEFAULT_LIST_PANE_WIDTH_PX,
  minWidth = MIN_LIST_PANE_WIDTH_PX,
  maxWidth = MAX_LIST_PANE_WIDTH_PX,
): number {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return clampPaneWidth(defaultWidth, minWidth, maxWidth);
    }
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null || raw.trim() === "") {
      return clampPaneWidth(defaultWidth, minWidth, maxWidth);
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      return clampPaneWidth(defaultWidth, minWidth, maxWidth);
    }
    return clampPaneWidth(Math.round(parsed), minWidth, maxWidth);
  } catch {
    return clampPaneWidth(defaultWidth, minWidth, maxWidth);
  }
}

/**
 * Persist a user-chosen pane width to localStorage, ignoring storage failures.
 *
 * Args:
 *   storageKey: localStorage key for this surface.
 *   width: Pixel width to save.
 */
export function saveResizablePaneWidth(storageKey: string, width: number): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return;
    window.localStorage.setItem(storageKey, String(Math.round(width)));
  } catch {
    // Ignore private-browsing / quota errors.
  }
}

export interface UseResizablePaneWidthOptions {
  /** localStorage key isolating this surface's preferred width. */
  storageKey: string;
  /** Default width in CSS px (defaults to 280 to match Chat). */
  defaultWidth?: number;
  /** Minimum width in CSS px (defaults to 216). */
  minWidth?: number;
  /** Maximum width in CSS px (defaults to 380). */
  maxWidth?: number;
  /** Minimum width reserved for the right detail pane in CSS px (defaults to 340). */
  minContentWidth?: number;
  /** Ref to the flex container, or to the left pane when `observeParent` is true. */
  containerRef: React.RefObject<HTMLElement | null>;
  /** Measure `containerRef.current.parentElement` instead of `containerRef.current`. */
  observeParent?: boolean;
  /** Disable resize measurement and dragging (e.g. mobile single-column or inactive state). */
  disabled?: boolean;
}

export interface ResizablePaneWidthState {
  width: number;
  minWidth: number;
  maxWidth: number;
  isDragging: boolean;
  startDrag: (event: React.PointerEvent<HTMLElement>) => void;
  resetWidth: () => void;
  nudgeWidth: (deltaPx: number) => void;
}

/**
 * Manage a desktop left list pane's width with pointer drag, keyboard nudging,
 * double-click reset, narrow-window clamping, and per-surface localStorage persistence.
 *
 * Strictly separates the persisted `preferredWidth` from narrow-window clamping
 * so shrinking the window never overwrites the user's wide-screen preference.
 *
 * Args:
 *   options: Storage key, bounds, container reference, and disabled state.
 *
 * Returns:
 *   Effective width, bounds, dragging flag, and splitter event handlers.
 */
export function useResizablePaneWidth({
  storageKey,
  defaultWidth = DEFAULT_LIST_PANE_WIDTH_PX,
  minWidth = MIN_LIST_PANE_WIDTH_PX,
  maxWidth = MAX_LIST_PANE_WIDTH_PX,
  minContentWidth = MIN_DETAIL_PANE_WIDTH_PX,
  containerRef,
  observeParent = false,
  disabled = false,
}: UseResizablePaneWidthOptions): ResizablePaneWidthState {
  const [preferredWidth, setPreferredWidth] = useState<number>(() =>
    loadResizablePaneWidth(storageKey, defaultWidth, minWidth, maxWidth),
  );
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [containerWidth, setContainerWidth] = useState(0);

  const activeDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    setPreferredWidth(loadResizablePaneWidth(storageKey, defaultWidth, minWidth, maxWidth));
  }, [storageKey, defaultWidth, minWidth, maxWidth]);

  useLayoutEffect(() => {
    if (disabled) {
      setContainerWidth(0);
      return;
    }
    const node = containerRef.current;
    const target = observeParent ? node?.parentElement ?? null : node;
    if (!target) return;

    const measure = () => {
      const rectWidth = target.getBoundingClientRect().width;
      if (Number.isFinite(rectWidth) && rectWidth > 0) {
        setContainerWidth(rectWidth);
      }
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      const nextWidth = entry?.contentRect?.width ?? target.getBoundingClientRect().width;
      if (Number.isFinite(nextWidth) && nextWidth > 0) {
        setContainerWidth(nextWidth);
      }
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [containerRef, observeParent, disabled]);

  useEffect(() => {
    if (disabled) {
      activeDragCleanupRef.current?.();
    }
  }, [disabled]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
    };
  }, []);

  const effectiveMaxWidth = computeEffectiveMaxPaneWidth(
    containerWidth,
    minWidth,
    maxWidth,
    minContentWidth,
  );
  const effectiveWidth = clampPaneWidth(dragWidth ?? preferredWidth, minWidth, effectiveMaxWidth);

  const effectiveWidthRef = useRef(effectiveWidth);
  effectiveWidthRef.current = effectiveWidth;
  const effectiveMaxWidthRef = useRef(effectiveMaxWidth);
  effectiveMaxWidthRef.current = effectiveMaxWidth;

  const startDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (disabled || event.button !== 0) return;
      event.preventDefault();
      activeDragCleanupRef.current?.();

      const startX = event.clientX;
      const startWidth = effectiveWidthRef.current;
      let hasMoved = false;
      let latestWidth = startWidth;

      setIsDragging(true);
      document.body.classList.add("im-pane-resizing");

      const onMove = (moveEv: PointerEvent) => {
        const dx = moveEv.clientX - startX;
        if (dx === 0 && !hasMoved) return;
        hasMoved = true;
        latestWidth = clampPaneWidth(
          Math.round(startWidth + dx),
          minWidth,
          effectiveMaxWidthRef.current,
        );
        setDragWidth(latestWidth);
      };

      const cleanup = () => {
        setIsDragging(false);
        setDragWidth(null);
        document.body.classList.remove("im-pane-resizing");
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onCancel);
        if (activeDragCleanupRef.current === cleanup) {
          activeDragCleanupRef.current = null;
        }
      };

      const onUp = () => {
        cleanup();
        // Only commit and persist after an actual horizontal drag so clicking to focus
        // in a narrow window never overwrites the saved wide-screen preference.
        if (hasMoved) {
          setPreferredWidth(latestWidth);
          saveResizablePaneWidth(storageKey, latestWidth);
        }
      };

      const onCancel = () => {
        cleanup();
      };

      activeDragCleanupRef.current = cleanup;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onCancel);
    },
    [disabled, minWidth, storageKey],
  );

  const resetWidth = useCallback(() => {
    if (disabled) return;
    const next = clampPaneWidth(defaultWidth, minWidth, maxWidth);
    setPreferredWidth(next);
    saveResizablePaneWidth(storageKey, next);
  }, [disabled, defaultWidth, minWidth, maxWidth, storageKey]);

  const nudgeWidth = useCallback(
    (deltaPx: number) => {
      if (disabled || deltaPx === 0) return;
      const next = clampPaneWidth(
        effectiveWidthRef.current + deltaPx,
        minWidth,
        effectiveMaxWidthRef.current,
      );
      setPreferredWidth(next);
      saveResizablePaneWidth(storageKey, next);
    },
    [disabled, minWidth, storageKey],
  );

  return {
    width: effectiveWidth,
    minWidth,
    maxWidth: effectiveMaxWidth,
    isDragging,
    startDrag,
    resetWidth,
    nudgeWidth,
  };
}
