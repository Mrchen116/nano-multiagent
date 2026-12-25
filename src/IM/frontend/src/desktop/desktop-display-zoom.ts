import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { useEffect, useState } from "react";
import { getCurrentLanguage, subscribeLanguageChange, type Locale } from "../i18n";
import {
  getDesktopContext,
  updateDesktopDisplayPreferences,
  type DesktopDisplayZoomAction,
} from "./desktop-api";
import { getDesktopBootContext, isDesktopClient, subscribeDesktopBootContext } from "./desktop-context";

export const DEFAULT_DISPLAY_ZOOM_PERCENT = 100;
export const MIN_DISPLAY_ZOOM_PERCENT = 80;
export const MAX_DISPLAY_ZOOM_PERCENT = 150;
export const DISPLAY_ZOOM_STOPS = [80, 90, 100, 110, 125, 140, 150] as const;

type DisplayZoomWindow = Window & {
  __CREWDEN_DISPLAY_ZOOM__?: unknown;
};

let cachedZoomPercent: number | null = null;
const zoomListeners = new Set<(zoomPercent: number) => void>();

/** Clamp any zoom value into the supported Desktop `[80, 150]` percentage bounds. */
export function clampDesktopDisplayZoomPercent(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_DISPLAY_ZOOM_PERCENT;
  }
  const rounded = Math.round(raw);
  if (rounded < MIN_DISPLAY_ZOOM_PERCENT) return MIN_DISPLAY_ZOOM_PERCENT;
  if (rounded > MAX_DISPLAY_ZOOM_PERCENT) return MAX_DISPLAY_ZOOM_PERCENT;
  return rounded;
}

function readWindowGlobalZoom(): number | null {
  if (typeof window === "undefined") return null;
  const raw = (window as DisplayZoomWindow).__CREWDEN_DISPLAY_ZOOM__;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return clampDesktopDisplayZoomPercent(raw);
  }
  return null;
}

function readBootZoom(): number | null {
  const raw = getDesktopBootContext()?.displayZoomPercent;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return clampDesktopDisplayZoomPercent(raw);
  }
  return null;
}

function writeDisplayZoomCache(nextRaw: number): number {
  const next = clampDesktopDisplayZoomPercent(nextRaw);
  const changed = cachedZoomPercent !== next;
  cachedZoomPercent = next;
  if (typeof window !== "undefined") {
    (window as DisplayZoomWindow).__CREWDEN_DISPLAY_ZOOM__ = next;
  }
  if (changed) {
    for (const listener of zoomListeners) {
      listener(next);
    }
  }
  return next;
}

/** Return the synchronous Desktop main-window zoom percentage (frame-0 safe via boot payload). */
export function getDesktopDisplayZoomPercent(): number {
  if (!isDesktopClient()) return DEFAULT_DISPLAY_ZOOM_PERCENT;
  const fromGlobal = readWindowGlobalZoom();
  if (fromGlobal !== null) {
    cachedZoomPercent = fromGlobal;
    return fromGlobal;
  }
  if (cachedZoomPercent !== null) return cachedZoomPercent;
  const fromBoot = readBootZoom();
  if (fromBoot !== null) {
    cachedZoomPercent = fromBoot;
    return fromBoot;
  }
  return DEFAULT_DISPLAY_ZOOM_PERCENT;
}

/** Return the multiplicative Desktop zoom factor used to convert main-webview CSS px to window logical points. */
export function getDesktopDisplayZoomFactor(): number {
  return getDesktopDisplayZoomPercent() / 100;
}

function handleWindowDisplayZoomEvent(event: Event): void {
  const detail = (event as CustomEvent<{ zoom_percent?: number }>).detail;
  if (typeof detail?.zoom_percent === "number") {
    writeDisplayZoomCache(detail.zoom_percent);
  } else {
    const fromGlobal = readWindowGlobalZoom();
    if (fromGlobal !== null) writeDisplayZoomCache(fromGlobal);
  }
}

/** Subscribe to live Desktop main-window display zoom updates. */
export function subscribeDesktopDisplayZoom(listener: (zoomPercent: number) => void): () => void {
  const firstSubscriber = zoomListeners.size === 0;
  zoomListeners.add(listener);
  if (firstSubscriber && typeof window !== "undefined") {
    window.addEventListener(desktopWindowEvents.zoom, handleWindowDisplayZoomEvent);
  }
  return () => {
    zoomListeners.delete(listener);
    if (zoomListeners.size === 0 && typeof window !== "undefined") {
      window.removeEventListener(desktopWindowEvents.zoom, handleWindowDisplayZoomEvent);
    }
  };
}

/** Reset internal zoom cache for isolated unit tests. */
export function resetDesktopDisplayZoomForTest(): void {
  cachedZoomPercent = null;
  if (typeof window !== "undefined") {
    delete (window as DisplayZoomWindow).__CREWDEN_DISPLAY_ZOOM__;
  }
}

/** Persist and apply a specific Desktop zoom percentage via the loopback host. */
export async function setDesktopDisplayZoomPercent(zoomPercent: number): Promise<number> {
  const target = clampDesktopDisplayZoomPercent(zoomPercent);
  const reply = await updateDesktopDisplayPreferences({ zoom_percent: target });
  return writeDisplayZoomCache(reply.zoom_percent);
}

/** Trigger a step (`zoom_in` / `zoom_out`) or `zoom_reset` action on the Desktop host. */
export async function triggerDesktopDisplayZoomAction(
  action: DesktopDisplayZoomAction,
): Promise<number> {
  const reply = await updateDesktopDisplayPreferences({ action });
  return writeDisplayZoomCache(reply.zoom_percent);
}

/** Push the active UI language to the Desktop host so native macOS menus and tray items stay synced. */
export function syncDesktopDisplayLocale(locale: Locale): Promise<void> {
  if (!isDesktopClient()) return Promise.resolve();
  return updateDesktopDisplayPreferences({ locale }).then(
    () => undefined,
    () => undefined,
  );
}

/** React hook returning the live Desktop main-window zoom percentage (`80`–`150`). */
export function useDesktopDisplayZoomPercent(): number {
  const [zoomPercent, setZoomPercent] = useState<number>(getDesktopDisplayZoomPercent);

  useEffect(() => {
    setZoomPercent(getDesktopDisplayZoomPercent());
    const unsubZoom = subscribeDesktopDisplayZoom(setZoomPercent);
    const unsubBoot = subscribeDesktopBootContext(() => {
      const fromBoot = readBootZoom();
      if (fromBoot !== null) {
        writeDisplayZoomCache(fromBoot);
      } else {
        setZoomPercent(getDesktopDisplayZoomPercent());
      }
    });
    return () => {
      unsubZoom();
      unsubBoot();
    };
  }, []);

  return zoomPercent;
}

/** Resolve a keyboard event to a main-window display zoom action, supporting main keys and Numpad. */
export function resolveDisplayZoomShortcut(event: KeyboardEvent, isMac: boolean): DesktopDisplayZoomAction | null {
  const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  if (!mod || event.altKey) return null;

  if (
    event.key === "=" ||
    event.key === "+" ||
    event.code === "Equal" ||
    event.code === "NumpadAdd"
  ) {
    return "zoom_in";
  }
  if (!event.shiftKey && (event.key === "-" || event.code === "Minus" || event.code === "NumpadSubtract")) {
    return "zoom_out";
  }
  if (!event.shiftKey && (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0")) {
    return "zoom_reset";
  }
  return null;
}

function isTargetInsideSidebarBrowser(target: EventTarget | null): boolean {
  if (!target || typeof (target as { closest?: unknown }).closest !== "function") return false;
  return Boolean((target as Element).closest(".sidebar-browser-root"));
}

/**
 * Mount once at the root Desktop layout (`DesktopRouteAttentionLayout`) so every route—including
 * login, onboarding, and chat—hydrates zoom, syncs UI language to native menus, and handles zoom hotkeys.
 */
export function useDesktopDisplayZoom(): void {
  useEffect(() => {
    if (!isDesktopClient()) return;

    let active = true;
    const bootZoom = readBootZoom();
    if (bootZoom !== null) {
      writeDisplayZoomCache(bootZoom);
    }

    const hydrateFromContext = () => {
      void getDesktopContext()
        .then(ctx => {
          if (!active) return;
          if (typeof ctx.display_zoom_percent === "number") {
            writeDisplayZoomCache(ctx.display_zoom_percent);
          }
        })
        .catch(() => {});
    };
    hydrateFromContext();

    // Keep native macOS View/tray menus aligned with the active rendered UI language on Desktop boot.
    void syncDesktopDisplayLocale(getCurrentLanguage());

    const onDisplayZoomEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ zoom_percent?: number }>).detail;
      if (typeof detail?.zoom_percent === "number") {
        writeDisplayZoomCache(detail.zoom_percent);
      } else {
        const fromGlobal = readWindowGlobalZoom();
        if (fromGlobal !== null) writeDisplayZoomCache(fromGlobal);
      }
    };

    const onHostContext = () => hydrateFromContext();
    const unsubLanguage = subscribeLanguageChange(locale => {
      void syncDesktopDisplayLocale(locale);
    });

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (isTargetInsideSidebarBrowser(event.target)) return;

      const isMac = getDesktopBootContext()?.platform === "darwin-arm64";
      const action = resolveDisplayZoomShortcut(event, isMac);
      if (!action) return;

      event.preventDefault();
      const current = getDesktopDisplayZoomPercent();
      // Silently absorb disabled-menu or repeated boundary presses without redundant host writes.
      if (
        (action === "zoom_in" && current >= MAX_DISPLAY_ZOOM_PERCENT) ||
        (action === "zoom_out" && current <= MIN_DISPLAY_ZOOM_PERCENT) ||
        (action === "zoom_reset" && current === DEFAULT_DISPLAY_ZOOM_PERCENT)
      ) {
        return;
      }
      void triggerDesktopDisplayZoomAction(action).catch(() => {});
    };

    window.addEventListener(desktopWindowEvents.zoom, onDisplayZoomEvent);
    window.addEventListener(desktopWindowEvents.context, onHostContext);
    window.addEventListener("keydown", onKeyDown);

    return () => {
      active = false;
      unsubLanguage();
      window.removeEventListener(desktopWindowEvents.zoom, onDisplayZoomEvent);
      window.removeEventListener(desktopWindowEvents.context, onHostContext);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);
}
