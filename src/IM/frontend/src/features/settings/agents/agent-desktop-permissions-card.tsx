import { useEffect, useRef, useState } from "react";
import { openDesktopPermissions } from "../../../desktop/desktop-api";
import { getDesktopPlatform, isDesktopClient } from "../../../desktop/desktop-context";
import { useDesktopLocalNodeId } from "../../../desktop/use-desktop-local-agents";
import { useTranslation } from "../../../i18n";
import {
  ensureNodeDesktopControl,
  getAgentConfigRequestDetail,
  type DesktopPermissions,
} from "./im-agent-config-api";

export type ResolvedDesktopPermissionState =
  | "ready"
  | "needs_permissions"
  | "starting"
  | "start_failed"
  | "not_installed"
  | "unsupported";

/** Return true when the node platform supports native desktop window control. */
export function isDesktopControlSupportedPlatform(
  platform: DesktopPermissions["platform"] | null | undefined,
): platform is "darwin" | "win32" {
  return platform === "darwin" || platform === "win32";
}

/** Resolve a canonical permission state with backward-compatible fallback for older nodes. */
export function resolveDesktopPermissionState(
  perms: DesktopPermissions | null | undefined,
): ResolvedDesktopPermissionState {
  if (!perms || !isDesktopControlSupportedPlatform(perms.platform)) return "unsupported";
  if (perms.platform === "win32") {
    if (perms.state === "needs_permissions") {
      return perms.available ? "ready" : "start_failed";
    }
    if (perms.state) return perms.state;
    return perms.available ? "ready" : "start_failed";
  }
  if (perms.state) return perms.state;
  if (perms.available && perms.accessibility === true && perms.screen_recording === true) {
    return "ready";
  }
  return perms.available ? "needs_permissions" : "start_failed";
}

/** Return true when the desktop control layer requires user authorization or recovery. */
export function desktopPermissionsNeedAttention(
  perms: DesktopPermissions | null | undefined,
): boolean {
  const state = resolveDesktopPermissionState(perms);
  return state === "needs_permissions" || state === "start_failed" || state === "not_installed";
}

/** Return the distinct feature-card badge kind so Windows startup failures never display macOS permission wording. */
export function desktopPermissionsBadgeKind(
  perms: DesktopPermissions | null | undefined,
): "needs_permissions" | "needs_recovery" | null {
  const state = resolveDesktopPermissionState(perms);
  if (state === "needs_permissions") return "needs_permissions";
  if (state === "start_failed" || state === "not_installed") return "needs_recovery";
  return null;
}

interface AgentDesktopPermissionsCardProps {
  agentName: string;
  nodeId: string | null | undefined;
  computerName: string;
  perms: DesktopPermissions | null | undefined;
  refreshing: boolean;
  onRefresh: () => Promise<void>;
}

/** Focused macOS / Windows Computer Use readiness card: separates web capability from local desktop readiness. */
export function AgentDesktopPermissionsCard({
  agentName,
  nodeId,
  computerName,
  perms,
  refreshing,
  onRefresh,
}: AgentDesktopPermissionsCardProps) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const localNodeId = useDesktopLocalNodeId();
  const [retrying, setRetrying] = useState(false);
  const [openingSettings, setOpeningSettings] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const lastRefreshDoneAt = useRef(0);
  const refreshingRef = useRef(refreshing);
  refreshingRef.current = refreshing;

  const state = resolveDesktopPermissionState(perms);
  const shouldWatchFocus = state === "needs_permissions" || state === "starting";

  useEffect(() => {
    if (!shouldWatchFocus) return;
    let timer: number | undefined;
    const scheduleRefresh = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (refreshingRef.current) return;
      if (Date.now() - lastRefreshDoneAt.current < 1500) return;
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        if (refreshingRef.current) return;
        void onRefresh().finally(() => {
          lastRefreshDoneAt.current = Date.now();
        });
      }, 400);
    };
    window.addEventListener("focus", scheduleRefresh);
    document.addEventListener("visibilitychange", scheduleRefresh);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("focus", scheduleRefresh);
      document.removeEventListener("visibilitychange", scheduleRefresh);
    };
  }, [shouldWatchFocus, onRefresh]);

  if (state === "unsupported" || state === "ready") {
    return null;
  }

  const isMac = perms?.platform === "darwin";
  const isLocalMac =
    isMac &&
    isDesktopClient() &&
    getDesktopPlatform() === "darwin-arm64" &&
    Boolean(nodeId && localNodeId && localNodeId === nodeId);
  const agent = agentName.trim() || (zh ? "该助手" : "This assistant");
  const host = computerName.trim() || (isMac ? (zh ? "这台 Mac" : "your Mac") : (zh ? "这台电脑" : "this computer"));
  const appName = perms?.app_name?.trim() || "Cua Driver";
  const missingScreenRecording = perms?.screen_recording === false;
  const missingAccessibility = perms?.accessibility === false;

  const primarySettingsTarget: "screen_recording" | "accessibility" | "privacy" = missingScreenRecording
    ? "screen_recording"
    : missingAccessibility
      ? "accessibility"
      : "privacy";

  const handleOpenSettings = async () => {
    setActionError(null);
    setOpeningSettings(true);
    try {
      await openDesktopPermissions(primarySettingsTarget, true);
    } catch (error) {
      setActionError(
        error instanceof Error && error.message
          ? error.message
          : t("agents.settings.desktopPermissionsOpenFailed"),
      );
    } finally {
      setOpeningSettings(false);
    }
  };

  const handleRetryComponent = async () => {
    if (!nodeId) return;
    setActionError(null);
    setRetrying(true);
    try {
      await ensureNodeDesktopControl(nodeId, true);
      await onRefresh();
    } catch (error) {
      setActionError(getAgentConfigRequestDetail(error) || t("agents.settings.desktopPermissionsRetryFailed"));
    } finally {
      setRetrying(false);
    }
  };

  let bodyText: string;
  let hintText: string | null = null;
  if (state === "needs_permissions") {
    const missingBoth = (missingScreenRecording && missingAccessibility) || (!missingScreenRecording && !missingAccessibility);
    if (missingBoth) {
      bodyText = isLocalMac
        ? t("agents.settings.desktopPermissionsNeedBothLocal", { agent })
        : t("agents.settings.desktopPermissionsNeedBothRemote", { agent, computer: host });
    } else if (missingScreenRecording) {
      bodyText = isLocalMac
        ? t("agents.settings.desktopPermissionsNeedScreenLocal", { agent })
        : t("agents.settings.desktopPermissionsNeedScreenRemote", { agent, computer: host });
    } else {
      bodyText = isLocalMac
        ? t("agents.settings.desktopPermissionsNeedAccessibilityLocal", { agent })
        : t("agents.settings.desktopPermissionsNeedAccessibilityRemote", { agent, computer: host });
    }
    hintText = isLocalMac
      ? t("agents.settings.desktopPermissionsCheckHintLocal", { appName })
      : t("agents.settings.desktopPermissionsCheckHintRemote", { computer: host, appName });
  } else if (state === "starting") {
    bodyText = t("agents.settings.desktopPermissionsStarting", { agent });
  } else {
    bodyText = t("agents.settings.desktopPermissionsUnavailable", { agent, computer: host });
  }

  return (
    <div
      data-testid="desktop-permissions-card"
      data-state={state}
      className="im-desktop-permissions-card is-missing"
    >
      <div className="im-desktop-permissions-copy">
        <p className="im-desktop-permissions-title">
          {state === "needs_permissions"
            ? t("agents.settings.desktopPermissionsTitle")
            : state === "starting"
              ? t("agents.settings.desktopPermissionsStartingTitle")
              : t("agents.settings.desktopPermissionsRecoveryTitle")}
        </p>
        <p className="im-desktop-permissions-body">{bodyText}</p>
        {hintText && <p className="im-desktop-permissions-body">{hintText}</p>}
        {actionError && (
          <p role="alert" className="im-agent-field-error">
            {actionError}
          </p>
        )}
      </div>
      {state === "needs_permissions" ? (
        isLocalMac ? (
          <button
            type="button"
            data-testid="open-desktop-permissions-btn"
            className="im-settings-action shrink-0"
            disabled={openingSettings}
            onClick={() => void handleOpenSettings()}
          >
            {openingSettings
              ? t("agents.settings.desktopPermissionsOpening")
              : t("agents.settings.desktopPermissionsOpenSettings")}
          </button>
        ) : (
          <button
            type="button"
            data-testid="refresh-desktop-permissions-btn"
            className="im-settings-action shrink-0"
            disabled={refreshing}
            onClick={() => void onRefresh()}
          >
            {refreshing
              ? t("agents.settings.desktopPermissionsChecking")
              : t("agents.settings.desktopPermissionsRefresh")}
          </button>
        )
      ) : state === "start_failed" || state === "not_installed" ? (
        <button
          type="button"
          data-testid="retry-desktop-control-btn"
          className="im-settings-action shrink-0"
          disabled={retrying || !nodeId}
          onClick={() => void handleRetryComponent()}
        >
          {retrying
            ? t("agents.settings.desktopPermissionsRetrying")
            : t("agents.settings.desktopPermissionsRetry")}
        </button>
      ) : null}
    </div>
  );
}
