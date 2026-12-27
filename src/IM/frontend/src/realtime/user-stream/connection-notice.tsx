import { LanEntry } from "../../desktop/desktop-lan";
import { isDesktopClient } from "../../desktop/desktop-context";
import { openDesktopNetworkProxyDialog } from "../../desktop/desktop-network-proxy-dialog";
import {
  SOLO_STARTUP_SLOW_THRESHOLD_MS,
  formatDesktopSoloLogDetail,
  refreshDesktopSoloStartupContext,
  retryDesktopSoloStartupNow,
  useDesktopSoloStartupMonitor,
} from "../../desktop/desktop-solo-startup";
import { useEffect, useState } from "react";
import { useMatch } from "react-router-dom";
import { retryOfflineSessionNow } from "../../features/auth/auth-session";
import { useAuthStore } from "../../features/auth/auth-store";
import { useTranslation } from "../../i18n";
import { retryUserStreamNow, subscribeUserStream, type UserStreamConnectionStatus } from "./index";

/** Keep the recovery action with the cause, including when agent settings become read-only. */
export function UserStreamConnectionNotice() {
  const { t } = useTranslation();
  const agentId = useMatch("/settings/agents/:agentId")?.params.agentId;
  const sessionMode = useAuthStore(s => s.sessionMode);
  const offline = useAuthStore(s => s.sessionMode === "offline_cached" && s.offlineRecovering);
  const soloStartup = useDesktopSoloStartupMonitor();
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [streamStatus, setStreamStatus] = useState<UserStreamConnectionStatus>(null);
  useEffect(() => subscribeUserStream({ onEvent: () => undefined, onConnectionStatus: setStreamStatus }), []);
  const showSoloBanner =
    soloStartup.active &&
    (soloStartup.state === "starting" ||
      soloStartup.state === "failed" ||
      (soloStartup.handoffPending && sessionMode === "offline_cached"));
  const soloElapsedMs = soloStartup.elapsedMs ?? 0;
  const soloIsSlow =
    soloStartup.state === "starting" && soloElapsedMs >= SOLO_STARTUP_SLOW_THRESHOLD_MS;
  const soloShowActions = soloStartup.state === "failed" || soloIsSlow;

  useEffect(() => {
    if (!showSoloBanner || !soloShowActions) {
      setLogsExpanded(false);
    }
  }, [showSoloBanner, soloShowActions]);

  if (showSoloBanner) {
    if (soloStartup.state === "ready") {
      return (
        <div className="im-stream-notice" role="status" data-testid="solo-startup-notice">
          <div className="im-stream-notice-main">
            <span>{t("realtime.soloStartup.syncingAfterReady")}</span>
          </div>
        </div>
      );
    }
    const elapsedSecs = Math.max(0, Math.floor(soloElapsedMs / 1000));
    const timeoutMinutes = Math.max(1, Math.round(soloStartup.timeoutSecs / 60));
    const phaseLabel = soloStartup.phase
      ? t(`realtime.soloStartup.phases.${soloStartup.phase}`)
      : null;

    let message: string;
    if (soloStartup.state === "failed") {
      message = soloStartup.error
        ? t("realtime.soloStartup.failedWithError", { error: soloStartup.error })
        : t("realtime.soloStartup.failed");
    } else if (soloIsSlow) {
      message = phaseLabel
        ? t("realtime.soloStartup.startingSlowWithPhase", {
            phase: phaseLabel,
            seconds: elapsedSecs,
            minutes: timeoutMinutes,
          })
        : t("realtime.soloStartup.startingSlow", {
            seconds: elapsedSecs,
            minutes: timeoutMinutes,
          });
    } else {
      message = phaseLabel
        ? t("realtime.soloStartup.startingWithPhase", {
            phase: phaseLabel,
            seconds: elapsedSecs,
          })
        : t("realtime.soloStartup.starting");
    }

    const logDetail = formatDesktopSoloLogDetail(soloStartup, {
      soloLogLabel: t("realtime.soloStartup.soloLogLabel"),
      hostLogLabel: t("realtime.soloStartup.hostLogLabel"),
    });
    const toggleLogs = () => {
      const next = !logsExpanded;
      setLogsExpanded(next);
      if (next && !soloStartup.soloLogTail && !soloStartup.hostLogTail) {
        void refreshDesktopSoloStartupContext();
      }
    };

    return (
      <div
        className={`im-stream-notice${soloStartup.state === "failed" ? " im-stream-notice--solo-failed" : ""}`}
        role={soloStartup.state === "failed" ? "alert" : "status"}
        data-testid="solo-startup-notice"
      >
        <div className="im-stream-notice-main">
          <span>{message}</span>
          {soloShowActions && (
            <>
              <button
                type="button"
                className="im-stream-notice-action"
                data-testid="solo-startup-retry-btn"
                disabled={soloStartup.retrying}
                onClick={() => {
                  setLogsExpanded(false);
                  void retryDesktopSoloStartupNow();
                }}
              >
                {soloStartup.state === "failed"
                  ? t("realtime.soloStartup.retryStart")
                  : t("realtime.soloStartup.retry")}
              </button>
              <button
                type="button"
                className="im-stream-notice-action"
                data-testid="solo-startup-view-logs-btn"
                onClick={toggleLogs}
              >
                {logsExpanded
                  ? t("realtime.soloStartup.hideLogs")
                  : t("realtime.soloStartup.viewLogs")}
              </button>
            </>
          )}
        </div>
        {soloShowActions && logsExpanded && (
          <pre className="im-stream-notice-logs" data-testid="solo-startup-log-panel">
            {logDetail || t("realtime.soloStartup.noLogsYet")}
          </pre>
        )}
      </div>
    );
  }

  if (!offline && !streamStatus) return null;
  const kind = offline ? "offlineCached" : streamStatus!.kind;
  const message = !offline && streamStatus?.kind === "cooldown" && streamStatus.policyRejected
    ? "policyRejected" : kind;
  const retry = offline ? retryOfflineSessionNow : (kind === "reconnecting" || kind === "replaced") ? retryUserStreamNow : null;
  return (
    <div className="im-stream-notice" role="status" data-testid="connection-notice">
      <span>{t(`realtime.${message}`)}{agentId && agentId !== "new" && streamStatus ? " " + t("realtime.agentReadOnly") : ""}</span>
      {retry && (
        <button type="button" className="im-stream-notice-action" onClick={() => retry()}>
          {t("realtime.retryNow")}
        </button>
      )}
      {isDesktopClient() && (
        <button
          type="button"
          className="im-stream-notice-action"
          data-testid="connection-notice-proxy-btn"
          onClick={() => openDesktopNetworkProxyDialog()}
        >
          {t("realtime.networkProxy")}
        </button>
      )}
      <LanEntry mode="offline" />
    </div>
  );
}
