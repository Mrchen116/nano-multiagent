import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { reportDesktopAttention } from "./desktop-api";
import { getDesktopBootContext, getDesktopImOrigin, isDesktopClient } from "./desktop-context";
import { DesktopLinkContextMenu, type DesktopExternalLinkMenuState } from "./desktop-link-context-menu";
import { openDesktopWebLink } from "./desktop-link-router";
import { DesktopNetworkProxyHost } from "./desktop-network-proxy-dialog";
import { useDesktopDisplayZoom } from "./desktop-display-zoom";
import { protectedResourceUrl } from "../features/chat/components/message-image";
import {
  resolveDesktopExternalFallbackUrl,
  resolveInAppImRoute,
} from "../features/navigation/in-app-im-link";

const dirtySources = new Set<symbol>();
const subscribers = new Set<() => void>();
let lastReportedSignature: string | null = null;

/** Reset cached attention report signature between unit tests. */
export function resetDesktopAttentionReporterForTest(): void {
  lastReportedSignature = null;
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

function getSnapshot(): boolean {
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
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** Synchronize active route (`pathname + search`) and aggregate `has_unsaved_form` to the Desktop loopback host across all routes (including `/onboarding`, `/login`, `/register`, and `/bind/confirm` outside `AppShell`). */
export function useDesktopAttentionReporter(): void {
  const location = useLocation();
  const navigate = useNavigate();
  const hasUnsavedForm = useHasDesktopUnsavedForm();

  useEffect(() => {
    if (!isDesktopClient()) return;
    const boot = getDesktopBootContext();
    const current_route = `${location.pathname}${location.search}`;
    const sig = `${boot?.imOrigin ?? ""}|${boot?.contextEpoch ?? 0}|${current_route}|${hasUnsavedForm ? "1" : "0"}`;
    if (lastReportedSignature === sig) return;
    lastReportedSignature = sig;
    void reportDesktopAttention({
      loaded_ui_sha: boot?.bundleSha,
      current_route,
      has_unsaved_form: hasUnsavedForm,
    })
      .then((data) => {
        if (data?.navigate_to && data.navigate_to !== current_route) {
          navigate(data.navigate_to);
        }
      })
      .catch(() => {
        if (lastReportedSignature === sig) {
          lastReportedSignature = null;
        }
      });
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

/** Root router layout wrapper ensuring standalone routes outside `AppShell` report Desktop route & dirty form state. */
export function DesktopRouteAttentionLayout() {
  useDesktopAttentionReporter();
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
