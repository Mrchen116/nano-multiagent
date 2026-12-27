import { useEffect, useRef, useState, type RefObject } from "react";
import {
  actOnDesktopSidebarBrowser,
  desktopSidebarSnapshotPath,
  snapshotDesktopSidebarBrowser,
} from "../../../desktop/desktop-api";
import { isDesktopClient } from "../../../desktop/desktop-context";

const OVERLAY_SELECTORS = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  "[data-radix-popper-content-wrapper]",
  '[data-sidebar-occluder="true"]',
  ".artifact-tab-menu",
  ".desktop-link-ctx-menu",
  ".im-modal-overlay",
  ".pa-dialog-overlay",
  ".chat-modal-overlay",
  ".modal-backdrop",
  ".identity-card-popover",
].join(", ");

function rectsIntersect(a: DOMRect, b: DOMRect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function isElementVisiblyRendered(el: Element): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.hidden || el.getAttribute("aria-hidden") === "true") return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const opacity = Number.parseFloat(style.opacity || "1");
  return Number.isNaN(opacity) || opacity > 0.01;
}

/** Detect whether any Radix or non-Radix portal/overlay currently overlaps the browser viewport box. */
export function hasIntersectingOverlay(viewportEl: HTMLElement | null): boolean {
  if (!viewportEl) return false;
  const vpRect = viewportEl.getBoundingClientRect();
  if (vpRect.width <= 0 || vpRect.height <= 0) return false;

  const rootEl = document.getElementById("root");
  const candidates = new Set<Element>();

  // 1. Any direct child of document.body outside #root (covers ALL createPortal(..., document.body) overlays).
  for (const child of Array.from(document.body.children)) {
    if (child === rootEl) continue;
    if (child.tagName === "SCRIPT" || child.tagName === "STYLE" || child.tagName === "LINK") continue;
    candidates.add(child);
  }

  // 2. Explicit overlay/dialog/menu selectors anywhere in the document (covers non-portaled fixed overlays too).
  for (const matched of Array.from(document.querySelectorAll(OVERLAY_SELECTORS))) {
    candidates.add(matched);
  }

  for (const el of candidates) {
    if (el === viewportEl || el.contains(viewportEl) || viewportEl.contains(el)) continue;
    if (!isElementVisiblyRendered(el)) continue;
    const rect = el.getBoundingClientRect();
    if (rectsIntersect(rect, vpRect)) {
      return true;
    }
    // Some portal wrappers have 0x0 wrapper boxes containing fixed/absolute positioned children.
    if (rect.width === 0 || rect.height === 0) {
      for (const descendant of Array.from(el.children)) {
        if (!isElementVisiblyRendered(descendant)) continue;
        if (rectsIntersect(descendant.getBoundingClientRect(), vpRect)) {
          return true;
        }
      }
    }
  }
  return false;
}

export interface OverlayOcclusionState {
  occluded: boolean;
  snapshotUrl: string | null;
}

/**
 * Coordinates native child WebView occlusion whenever a DOM overlay (Radix or custom createPortal)
 * or resize drag covers `.sidebar-browser-viewport`, capturing a 120ms snapshot before hiding.
 */
export function useOverlayOcclusion({
  viewportRef,
  tabId,
  live,
  forceOccluded = false,
  onUnoccluded,
}: {
  viewportRef: RefObject<HTMLDivElement | null>;
  tabId: string | null;
  live: boolean;
  forceOccluded?: boolean;
  onUnoccluded?: () => void;
}): OverlayOcclusionState {
  const [domOccluded, setDomOccluded] = useState(false);
  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(null);
  const prevOccludedRef = useRef(false);
  const onUnoccludedRef = useRef(onUnoccluded);
  onUnoccludedRef.current = onUnoccluded;

  useEffect(() => {
    if (!isDesktopClient() || !live || !tabId) {
      setDomOccluded(false);
      return;
    }

    let rafId: number | null = null;
    const evaluate = () => {
      rafId = null;
      const hit = hasIntersectingOverlay(viewportRef.current);
      setDomOccluded(prev => (prev === hit ? prev : hit));
    };
    const schedule = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(evaluate);
    };

    evaluate();
    const observer = new MutationObserver(schedule);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["style", "class", "hidden", "data-state", "aria-hidden"],
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);

    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
    };
  }, [live, tabId, viewportRef]);

  const occluded = live && Boolean(tabId) && (forceOccluded || domOccluded);

  useEffect(() => {
    if (!isDesktopClient() || !live || !tabId) {
      prevOccludedRef.current = false;
      setSnapshotUrl(null);
      return;
    }

    const wasOccluded = prevOccludedRef.current;
    prevOccludedRef.current = occluded;

    if (occluded && !wasOccluded) {
      let cancelled = false;
      void snapshotDesktopSidebarBrowser(tabId, true)
        .then(res => {
          if (cancelled) return;
          if (!res.timed_out && res.snapshot_seq > 0) {
            setSnapshotUrl(desktopSidebarSnapshotPath(tabId, res.snapshot_seq));
          } else {
            setSnapshotUrl(null);
          }
        })
        .catch(() => {
          if (cancelled) return;
          setSnapshotUrl(null);
          void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "hide" }).catch(() => {});
        });
      return () => {
        cancelled = true;
      };
    }

    if (!occluded && wasOccluded) {
      setSnapshotUrl(null);
      onUnoccludedRef.current?.();
      void actOnDesktopSidebarBrowser({ tab_id: tabId, action: "show" }).catch(() => {});
    }
  }, [live, occluded, tabId]);

  return { occluded, snapshotUrl };
}
