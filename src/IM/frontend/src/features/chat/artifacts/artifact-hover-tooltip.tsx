import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface ActiveTooltip {
  target: HTMLElement;
  label: string;
  hint?: string;
}

interface TooltipCoords {
  left: number;
  top: number;
  placement: "below" | "above";
  arrowOffset: number;
}

const ENTER_DELAY_MS = 110;
const WARM_WINDOW_MS = 320;
const VIEWPORT_PAD = 8;
const GAP = 8;

/**
 * Delegated instant hover/focus tooltip for Artifact Panel icon buttons.
 *
 * Reads `data-tooltip` (and optional `data-tooltip-hint`) from any descendant element
 * inside `containerRef`, rendering a viewport-clamped portal tooltip with warm-group
 * zero-delay switching as the pointer sweeps across adjacent toolbar icons.
 */
export function ArtifactHoverTooltip({
  containerRef,
  disabled = false,
}: {
  containerRef: React.RefObject<HTMLElement | null>;
  disabled?: boolean;
}) {
  const [active, setActive] = useState<ActiveTooltip | null>(null);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const enterTimerRef = useRef<number | null>(null);
  const lastClosedAtRef = useRef(0);
  const activeTargetRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    activeTargetRef.current = active?.target ?? null;
  }, [active]);

  useEffect(() => {
    const root = containerRef.current;
    if (!root || disabled) {
      setActive(null);
      return;
    }

    const clearTimer = () => {
      if (enterTimerRef.current !== null) {
        window.clearTimeout(enterTimerRef.current);
        enterTimerRef.current = null;
      }
    };

    const dismiss = () => {
      clearTimer();
      if (activeTargetRef.current) {
        lastClosedAtRef.current = Date.now();
      }
      setActive(null);
    };

    const showFor = (el: HTMLElement, immediate: boolean) => {
      const label = el.dataset.tooltip?.trim();
      if (!label) {
        dismiss();
        return;
      }
      const hint = el.dataset.tooltipHint?.trim() || undefined;
      clearTimer();
      const warm = Boolean(activeTargetRef.current) || Date.now() - lastClosedAtRef.current <= WARM_WINDOW_MS;
      if (immediate || warm) {
        setActive({ target: el, label, hint });
      } else {
        enterTimerRef.current = window.setTimeout(() => {
          enterTimerRef.current = null;
          if (el.isConnected) {
            setActive({ target: el, label, hint });
          }
        }, ENTER_DELAY_MS);
      }
    };

    const findTooltipTarget = (node: EventTarget | null): HTMLElement | null => {
      if (!(node instanceof Element)) return null;
      const hit = node.closest<HTMLElement>("[data-tooltip]");
      return hit && root.contains(hit) ? hit : null;
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const hit = findTooltipTarget(event.target);
      if (!hit) return;
      if (hit === activeTargetRef.current) return;
      showFor(hit, false);
    };

    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const from = findTooltipTarget(event.target);
      if (!from) return;
      const to = findTooltipTarget(event.relatedTarget);
      if (to === from) return;
      if (to) {
        showFor(to, true);
      } else {
        dismiss();
      }
    };

    const onFocusIn = (event: FocusEvent) => {
      const hit = findTooltipTarget(event.target);
      if (!hit) return;
      // Show on keyboard focus-visible (avoid popping tooltip after a plain mouse click).
      if (typeof hit.matches === "function" && hit.matches(":focus-visible")) {
        showFor(hit, true);
      }
    };

    const onFocusOut = () => dismiss();
    const onPointerDown = () => dismiss();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") dismiss();
    };
    const onScroll = () => dismiss();

    root.addEventListener("pointerover", onPointerOver);
    root.addEventListener("pointerout", onPointerOut);
    root.addEventListener("focusin", onFocusIn);
    root.addEventListener("focusout", onFocusOut);
    root.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", onScroll, true);

    return () => {
      clearTimer();
      root.removeEventListener("pointerover", onPointerOver);
      root.removeEventListener("pointerout", onPointerOut);
      root.removeEventListener("focusin", onFocusIn);
      root.removeEventListener("focusout", onFocusOut);
      root.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [containerRef, disabled]);

  useLayoutEffect(() => {
    if (!active || !active.target.isConnected) {
      setCoords(null);
      return;
    }
    const rect = active.target.getBoundingClientRect();
    const tip = tooltipRef.current;
    const tipW = tip?.offsetWidth || 160;
    const tipH = tip?.offsetHeight || 34;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const anchorCenterX = rect.left + rect.width / 2;
    const rawLeft = anchorCenterX - tipW / 2;
    const left = Math.max(VIEWPORT_PAD, Math.min(vw - tipW - VIEWPORT_PAD, rawLeft));
    const arrowOffset = Math.max(12, Math.min(tipW - 12, anchorCenterX - left));

    const belowTop = rect.bottom + GAP;
    const aboveTop = rect.top - GAP - tipH;
    const placement: "below" | "above" =
      belowTop + tipH <= vh - VIEWPORT_PAD || aboveTop < VIEWPORT_PAD ? "below" : "above";
    const top = placement === "below" ? belowTop : aboveTop;

    setCoords({ left, top, placement, arrowOffset });
  }, [active]);

  if (!active || typeof document === "undefined") return null;

  return createPortal(
    <div
      ref={tooltipRef}
      role="tooltip"
      data-testid="artifact-hover-tooltip"
      className={`artifact-hover-tooltip artifact-hover-tooltip--${coords?.placement ?? "below"}`}
      style={
        coords
          ? {
              left: `${coords.left}px`,
              top: `${coords.top}px`,
              ["--tooltip-arrow-x" as string]: `${coords.arrowOffset}px`,
            }
          : { left: "-9999px", top: "-9999px", visibility: "hidden" }
      }
    >
      <span className="artifact-hover-tooltip-label">{active.label}</span>
      {active.hint && <span className="artifact-hover-tooltip-hint">{active.hint}</span>}
    </div>,
    document.body,
  );
}
