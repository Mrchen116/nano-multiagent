import { LanEntry } from "../../desktop/desktop-lan";
import { isDesktopClient } from "../../desktop/desktop-context";
import { openDesktopNetworkProxyDialog } from "../../desktop/desktop-network-proxy-dialog";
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
  const offline = useAuthStore(s => s.sessionMode === "offline_cached" && s.offlineRecovering);
  const [streamStatus, setStreamStatus] = useState<UserStreamConnectionStatus>(null);
  useEffect(() => subscribeUserStream({ onEvent: () => undefined, onConnectionStatus: setStreamStatus }), []);

  if (!offline && !streamStatus) return null;
  const kind = offline ? "offlineCached" : streamStatus!.kind;
  const retry = offline ? retryOfflineSessionNow : (kind === "reconnecting" || kind === "replaced") ? retryUserStreamNow : null;
  return (
    <div className="im-stream-notice" role="status" data-testid="connection-notice">
      <span>{t(`realtime.${kind}`)}{agentId && agentId !== "new" && streamStatus ? " " + t("realtime.agentReadOnly") : ""}</span>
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
