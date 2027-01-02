import { desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { useEffect, useState } from "react";
import {
  getDesktopContext,
  updateDesktopNotificationPreferences,
  type DesktopNotificationPopupMode,
} from "./desktop-api";
import {
  getDesktopBootContext,
  getDesktopCapability,
  isDesktopClient,
  subscribeDesktopBootContext,
} from "./desktop-context";

export const DEFAULT_DESKTOP_NOTIFICATION_POPUP_MODE: DesktopNotificationPopupMode = "all";

interface NotificationPrefsGlobalPayload {
  popup_mode?: unknown;
  popups_paused?: unknown;
}

type NotificationPrefsWindow = Window & {
  __CREWDEN_NOTIFICATION_PREFS__?: NotificationPrefsGlobalPayload;
};

let cachedMode: DesktopNotificationPopupMode | null = null;
let stateVersion = 0;
let pendingMutations = 0;
let mutationChain: Promise<unknown> = Promise.resolve();
let windowListenerBound = false;
const listeners = new Set<(mode: DesktopNotificationPopupMode) => void>();

/** Validate and normalize a raw notification popup mode value. */
export function parseDesktopNotificationPopupMode(raw: unknown): DesktopNotificationPopupMode | null {
  return raw === "all" || raw === "important" || raw === "none" ? raw : null;
}

function readWindowGlobalMode(): DesktopNotificationPopupMode | null {
  if (typeof window === "undefined") return null;
  const payload = (window as NotificationPrefsWindow).__CREWDEN_NOTIFICATION_PREFS__;
  return parseDesktopNotificationPopupMode(payload?.popup_mode);
}

function readBootMode(): DesktopNotificationPopupMode | null {
  return parseDesktopNotificationPopupMode(getDesktopBootContext()?.notificationPopupMode);
}

function writeModeCache(next: DesktopNotificationPopupMode): DesktopNotificationPopupMode {
  const changed = cachedMode !== next;
  cachedMode = next;
  if (changed) {
    stateVersion += 1;
  }
  if (typeof window !== "undefined") {
    (window as NotificationPrefsWindow).__CREWDEN_NOTIFICATION_PREFS__ = {
      popup_mode: next,
      popups_paused: next === "none",
    };
  }
  if (changed) {
    for (const listener of listeners) {
      listener(next);
    }
  }
  return next;
}

function handleWindowNotificationPrefsEvent(event: Event): void {
  const detail = (event as CustomEvent<NotificationPrefsGlobalPayload | undefined>).detail;
  const fromDetail = parseDesktopNotificationPopupMode(detail?.popup_mode);
  if (fromDetail !== null) {
    writeModeCache(fromDetail);
    return;
  }
  const fromGlobal = readWindowGlobalMode();
  if (fromGlobal !== null) {
    writeModeCache(fromGlobal);
  }
}

function ensureWindowListener(): void {
  if (windowListenerBound || typeof window === "undefined") return;
  window.addEventListener(desktopWindowEvents.notifications, handleWindowNotificationPrefsEvent);
  windowListenerBound = true;
}

ensureWindowListener();

/** Return whether the active Desktop shell supports machine-local notification popup preferences. */
export function supportsDesktopNotificationPreferences(): boolean {
  return isDesktopClient() && getDesktopCapability("notificationPreferences") === true;
}

/** Read the best known Desktop notification popup mode synchronously. */
export function getDesktopNotificationPopupMode(): DesktopNotificationPopupMode {
  const fromGlobal = readWindowGlobalMode();
  if (fromGlobal !== null) return fromGlobal;
  if (cachedMode !== null) return cachedMode;
  return readBootMode() ?? DEFAULT_DESKTOP_NOTIFICATION_POPUP_MODE;
}

/** Subscribe to live Desktop notification popup mode updates (including tray/menu-bar toggles). */
export function subscribeDesktopNotificationPopupMode(
  listener: (mode: DesktopNotificationPopupMode) => void,
): () => void {
  ensureWindowListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Return true when an error indicates an older Desktop shell that does not implement this route. */
export function isDesktopNotificationPreferencesUnsupportedError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const status = (error as { status?: unknown }).status;
  if (status === 404 || status === 405) return true;
  const message = error instanceof Error ? error.message : String(error);
  return /\b(?:404|405)\b/.test(message);
}

/** Persist and apply a new machine-local Desktop notification popup mode. */
export function setDesktopNotificationPopupMode(
  popupMode: DesktopNotificationPopupMode,
): Promise<DesktopNotificationPopupMode> {
  const run = mutationChain.then(async () => {
    pendingMutations += 1;
    const versionBefore = stateVersion;
    try {
      const reply = await updateDesktopNotificationPreferences({ popup_mode: popupMode });
      // Only commit the HTTP response when no newer native tray event superseded it.
      if (stateVersion === versionBefore) {
        return writeModeCache(reply.popup_mode);
      }
      return getDesktopNotificationPopupMode();
    } finally {
      pendingMutations = Math.max(0, pendingMutations - 1);
    }
  });
  mutationChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** Hydrate the latest mode from `GET /desktop/v1/context` unless a newer local mutation raced ahead. */
export function hydrateDesktopNotificationPopupMode(): Promise<void> {
  if (!supportsDesktopNotificationPreferences()) return Promise.resolve();
  const versionBefore = stateVersion;
  const hadPending = pendingMutations > 0;
  return getDesktopContext()
    .then(ctx => {
      if (hadPending || pendingMutations > 0 || stateVersion !== versionBefore) return;
      const fromContext = parseDesktopNotificationPopupMode(ctx.notification_popup_mode);
      if (fromContext !== null) {
        writeModeCache(fromContext);
      }
    })
    .catch(() => {});
}

/** React hook returning the live machine-local Desktop notification popup mode and hydrating on mount. */
export function useDesktopNotificationPopupMode(): DesktopNotificationPopupMode {
  const [mode, setMode] = useState<DesktopNotificationPopupMode>(getDesktopNotificationPopupMode);

  useEffect(() => {
    setMode(getDesktopNotificationPopupMode());
    const unsub = subscribeDesktopNotificationPopupMode(setMode);
    const unsubBoot = subscribeDesktopBootContext(() => {
      const fromBoot = readBootMode();
      if (
        fromBoot !== null &&
        stateVersion === 0 &&
        pendingMutations === 0 &&
        readWindowGlobalMode() === null
      ) {
        writeModeCache(fromBoot);
      } else {
        setMode(getDesktopNotificationPopupMode());
      }
    });
    void hydrateDesktopNotificationPopupMode();
    return () => {
      unsub();
      unsubBoot();
    };
  }, []);

  return mode;
}

/** Reset module-level notification preferences state between unit tests. */
export function resetDesktopNotificationPreferencesForTest(): void {
  cachedMode = null;
  stateVersion = 0;
  pendingMutations = 0;
  mutationChain = Promise.resolve();
  listeners.clear();
  if (typeof window !== "undefined") {
    delete (window as NotificationPrefsWindow).__CREWDEN_NOTIFICATION_PREFS__;
  }
}
