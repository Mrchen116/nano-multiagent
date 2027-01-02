import { desktopNavigation, desktopShellReady, desktopWindowEvents } from "@nano/product-contracts/window-bridge";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { reportDesktopAttention } from "./desktop-api";
import {
  getDesktopBootContext,
  getDesktopImOrigin,
  isDesktopClient,
  subscribeDesktopBootContext,
} from "./desktop-context";
import { DesktopLinkContextMenu, type DesktopExternalLinkMenuState } from "./desktop-link-context-menu";
import { openDesktopWebLink } from "./desktop-link-router";
import { DesktopNetworkProxyHost } from "./desktop-network-proxy-dialog";
import { useDesktopDisplayZoom } from "./desktop-display-zoom";
import { protectedResourceUrl } from "../features/chat/components/message-image";
import {
  resolveDesktopExternalFallbackUrl,
  resolveInAppImRoute,
} from "../features/navigation/in-app-im-link";

const ATTENTION_RETRY_DELAYS_MS = [300, 600, 1200, 2400, 5000] as const;

interface DesiredAttentionState {
  bundleSha?: string;
  currentRoute: string;
  hasUnsavedForm: boolean;
  signature: string;
}

const dirtySources = new Set<symbol>();
const subscribers = new Set<() => void>();

let desiredAttention: DesiredAttentionState | null = null;
let confirmedSignature: string | null = null;
let attentionInFlight = false;
let attentionRetryAttempt = 0;
let attentionRetryTimer: ReturnType<typeof setTimeout> | null = null;
let attentionReconcilerEpoch = 0;
let attentionMountedCount = 0;
let activeNavigate: ((to: string) => void) | null = null;
let activeRoute = "/";
let activeHasUnsavedForm = false;
let listenersAttached = false;
let unsubscribeBootContext: (() => void) | null = null;

function clearAttentionRetryTimer(): void {
  if (attentionRetryTimer !== null) {
    clearTimeout(attentionRetryTimer);
    attentionRetryTimer = null;
  }
}

function buildDesiredAttention(route: string, hasUnsavedForm: boolean): DesiredAttentionState | null {
  const boot = getDesktopBootContext();
  if (!boot) return null;
  return {
    bundleSha: boot.bundleSha,
    currentRoute: route,
    hasUnsavedForm,
    signature: `${boot.imOrigin}|${boot.contextEpoch}|${route}|${hasUnsavedForm ? "1" : "0"}`,
  };
}

function flushDesktopAttention(): void {
  if (attentionMountedCount <= 0 || !desiredAttention || !isDesktopClient()) return;
  if (confirmedSignature === desiredAttention.signature) {
    clearAttentionRetryTimer();
    attentionRetryAttempt = 0;
    return;
  }
  // Single-flight: never allow a slower stale POST (e.g. false) to resolve after a newer true POST.
  if (attentionInFlight) return;

  clearAttentionRetryTimer();
  const target = desiredAttention;
  const epoch = attentionReconcilerEpoch;
  attentionInFlight = true;

  void reportDesktopAttention({
    loaded_ui_sha: target.bundleSha,
    current_route: target.currentRoute,
    has_unsaved_form: target.hasUnsavedForm,
  })
    .then((data) => {
      if (epoch !== attentionReconcilerEpoch) return;
      attentionInFlight = false;
      confirmedSignature = target.signature;
      attentionRetryAttempt = 0;
      if (
        data?.navigate_to &&
        data.navigate_to !== target.currentRoute &&
        activeNavigate &&
        desiredAttention?.currentRoute === target.currentRoute
      ) {
        activeNavigate(data.navigate_to);
      }
      if (
        attentionMountedCount > 0 &&
        desiredAttention &&
        confirmedSignature !== desiredAttention.signature
      ) {
        flushDesktopAttention();
      }
    })
    .catch(() => {
      if (epoch !== attentionReconcilerEpoch) return;
      attentionInFlight = false;
      if (
        attentionMountedCount <= 0 ||
        !desiredAttention ||
        confirmedSignature === desiredAttention.signature
      ) {
        return;
      }
      if (desiredAttention.signature !== target.signature) {
        attentionRetryAttempt = 0;
        flushDesktopAttention();
        return;
      }
      const delay =
        ATTENTION_RETRY_DELAYS_MS[
          Math.min(attentionRetryAttempt, ATTENTION_RETRY_DELAYS_MS.length - 1)
        ]!;
      attentionRetryAttempt += 1;
      clearAttentionRetryTimer();
      attentionRetryTimer = setTimeout(() => {
        attentionRetryTimer = null;
        flushDesktopAttention();
      }, delay);
    });
}

function resyncDesktopAttentionNow(): void {
  desiredAttention = buildDesiredAttention(activeRoute, activeHasUnsavedForm);
  if (!desiredAttention || confirmedSignature === desiredAttention.signature) return;
  clearAttentionRetryTimer();
  attentionRetryAttempt = 0;
  flushDesktopAttention();
}

function sendBestEffortHiddenUnsavedProtection(): void {
  desiredAttention = buildDesiredAttention(activeRoute, activeHasUnsavedForm);
  if (!desiredAttention || !desiredAttention.hasUnsavedForm) return;
  if (confirmedSignature === desiredAttention.signature) return;
  const target = desiredAttention;
  const epoch = attentionReconcilerEpoch;
  void reportDesktopAttention(
    {
      loaded_ui_sha: target.bundleSha,
      current_route: target.currentRoute,
      has_unsaved_form: true,
    },
    { keepalive: true },
  )
    .then(() => {
      if (epoch !== attentionReconcilerEpoch) return;
      if (!attentionInFlight && desiredAttention?.signature === target.signature) {
        confirmedSignature = target.signature;
        attentionRetryAttempt = 0;
        clearAttentionRetryTimer();
      }
    })
    .catch(() => {});
}

function onVisibilityChange(): void {
  if (typeof document !== "undefined" && document.visibilityState === "hidden") {
    sendBestEffortHiddenUnsavedProtection();
    return;
  }
  resyncDesktopAttentionNow();
}

function onPageHide(): void {
  sendBestEffortHiddenUnsavedProtection();
}

function attachAttentionListeners(): void {
  if (listenersAttached || typeof window === "undefined") return;
  listenersAttached = true;
  window.addEventListener("focus", resyncDesktopAttentionNow);
  window.addEventListener("online", resyncDesktopAttentionNow);
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener(desktopWindowEvents.context, resyncDesktopAttentionNow);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  unsubscribeBootContext = subscribeDesktopBootContext(resyncDesktopAttentionNow);
}

function detachAttentionListeners(): void {
  if (!listenersAttached || typeof window === "undefined") return;
  listenersAttached = false;
  window.removeEventListener("focus", resyncDesktopAttentionNow);
  window.removeEventListener("online", resyncDesktopAttentionNow);
  window.removeEventListener("pagehide", onPageHide);
  window.removeEventListener(desktopWindowEvents.context, resyncDesktopAttentionNow);
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
  unsubscribeBootContext?.();
  unsubscribeBootContext = null;
}

/** Reset cached attention reconciler state, timers, and listeners between unit tests. */
export function resetDesktopAttentionReporterForTest(): void {
  attentionReconcilerEpoch += 1;
  clearAttentionRetryTimer();
  detachAttentionListeners();
  dirtySources.clear();
  desiredAttention = null;
  confirmedSignature = null;
  attentionInFlight = false;
  attentionRetryAttempt = 0;
  attentionMountedCount = 0;
  activeNavigate = null;
  activeRoute = "/";
  activeHasUnsavedForm = false;
}

function emitChange(): void {
  subscribers.forEach((fn) => fn());
}

function subscribe(listener: () => void): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

function getUnsavedFormSnapshot(): boolean {
  return dirtySources.size > 0;
}

/** Register an editable form's unsaved dirty state so Desktop background auto-updates never reload over unsaved edits.
 *
 * Args:
 *   isDirty: Whether the current form has unsaved user edits.
 */
export function useDesktopUnsavedForm(isDirty: boolean): void {
  useEffect(() => {
    if (!isDesktopClient() || !isDirty) return;
    const token = Symbol("desktop-unsaved-form");
    dirtySources.add(token);
    emitChange();
    return () => {
      if (dirtySources.delete(token)) {
        emitChange();
      }
    };
  }, [isDirty]);
}

/** Subscribe to aggregate unsaved-form state across mounted Desktop pages. */
export function useHasDesktopUnsavedForm(): boolean {
  return useSyncExternalStore(subscribe, getUnsavedFormSnapshot, () => false);
}

/** Synchronize active route (`pathname + search`) and aggregate `has_unsaved_form` to the Desktop loopback host across all routes (including `/onboarding`, `/login`, `/register`, and `/bind/confirm` outside `AppShell`) using a single-flight reconciler with retry backoff. */
export function useDesktopAttentionReporter(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const hasUnsavedForm = useHasDesktopUnsavedForm();

  useEffect(() => {
    if (!isDesktopClient()) return;
    attentionMountedCount += 1;
    if (attentionMountedCount === 1) {
      attachAttentionListeners();
    }
    return () => {
      attentionMountedCount = Math.max(0, attentionMountedCount - 1);
      if (attentionMountedCount === 0) {
        attentionReconcilerEpoch += 1;
        attentionInFlight = false;
        clearAttentionRetryTimer();
        detachAttentionListeners();
        activeNavigate = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!isDesktopClient()) return;
    const currentRoute = `${location.pathname}${location.search}`;
    activeRoute = currentRoute;
    activeHasUnsavedForm = hasUnsavedForm;
    activeNavigate = navigate;
    desiredAttention = buildDesiredAttention(currentRoute, hasUnsavedForm);
    if (!desiredAttention) return;
    if (confirmedSignature === desiredAttention.signature) {
      clearAttentionRetryTimer();
      attentionRetryAttempt = 0;
      return;
    }
    clearAttentionRetryTimer();
    attentionRetryAttempt = 0;
    flushDesktopAttention();
  }, [hasUnsavedForm, location.pathname, location.search, navigate]);
}

function useDesktopGlobalLinkNavigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const [linkMenu, setLinkMenu] = useState<DesktopExternalLinkMenuState | null>(null);
  const closeLinkMenu = useCallback(() => setLinkMenu(null), []);

  useEffect(() => {
    if (!isDesktopClient()) return;
    const onDocClick = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute("download")) return;
      const rawHref = anchor.getAttribute("href") ?? "";
      if (!rawHref.trim()) return;

      const desktopImOrigin = getDesktopImOrigin();
      const hasOpenModifier = event.metaKey || event.ctrlKey;
      const inAppRoute = resolveInAppImRoute(rawHref, window.location.href, desktopImOrigin);
      if (inAppRoute) {
        if (hasOpenModifier) return;
        event.preventDefault();
        if (inAppRoute.hasMessageLocation) {
          navigate(inAppRoute.appPath, {
            state: { sourceReturnUrl: `${location.pathname}${location.search}` },
          });
        } else {
          navigate(inAppRoute.appPath);
        }
        return;
      }

      if (protectedResourceUrl(rawHref)) {
        return;
      }

      const externalUrl = resolveDesktopExternalFallbackUrl(
        rawHref,
        window.location.href,
        desktopImOrigin,
      );
      if (externalUrl) {
        event.preventDefault();
        void openDesktopWebLink(externalUrl, { forceExternal: hasOpenModifier }).catch(() => {});
      }
    };

    const onDocContextMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      // Keep native Copy menu when user has a non-empty text selection spanning the link.
      const selection = window.getSelection?.();
      if (selection && !selection.isCollapsed && selection.toString().trim().length > 0) return;
      const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.hasAttribute("download")) return;
      const rawHref = anchor.getAttribute("href") ?? "";
      if (!rawHref.trim()) return;

      const desktopImOrigin = getDesktopImOrigin();
      if (resolveInAppImRoute(rawHref, window.location.href, desktopImOrigin)) return;
      if (protectedResourceUrl(rawHref)) return;

      const externalUrl = resolveDesktopExternalFallbackUrl(
        rawHref,
        window.location.href,
        desktopImOrigin,
      );
      if (!externalUrl || !/^https?:\/\//i.test(externalUrl)) return;
      event.preventDefault();
      event.stopPropagation();
      setLinkMenu({ url: externalUrl, x: event.clientX, y: event.clientY });
    };

    document.addEventListener("click", onDocClick);
    document.addEventListener("contextmenu", onDocContextMenu);
    return () => {
      document.removeEventListener("click", onDocClick);
      document.removeEventListener("contextmenu", onDocContextMenu);
    };
  }, [location.pathname, location.search, navigate]);

  return { linkMenu, closeLinkMenu };
}

function useDesktopShellNavigation(): void {
  const navigate = useNavigate();

  useEffect(() => {
    if (!isDesktopClient()) return;
    (window as Window & { [desktopShellReady]?: boolean })[desktopShellReady] = true;
    const onNavigate = (event: Event) => {
      const target = desktopNavigation.safeParse((event as CustomEvent<unknown>).detail);
      if (target.success && target.data.startsWith("/")) {
        navigate(target.data);
      }
    };
    window.addEventListener(desktopWindowEvents.navigate, onNavigate);
    return () => {
      (window as Window & { [desktopShellReady]?: boolean })[desktopShellReady] = false;
      window.removeEventListener(desktopWindowEvents.navigate, onNavigate);
    };
  }, [navigate]);
}

/** Root router layout wrapper ensuring standalone routes outside `AppShell` report Desktop route & dirty form state. */
export function DesktopRouteAttentionLayout() {
  useDesktopAttentionReporter();
  useDesktopShellNavigation();
  useDesktopDisplayZoom();
  const { linkMenu, closeLinkMenu } = useDesktopGlobalLinkNavigation();
  return (
    <>
      <DesktopNetworkProxyHost />
      <Outlet />
      <DesktopLinkContextMenu menu={linkMenu} onClose={closeLinkMenu} />
    </>
  );
}
