import { useEffect, useState } from "react";
import { retryOfflineSessionNow } from "../../features/auth/auth-session";
import { useAuthStore } from "../../features/auth/auth-store";
import { useTranslation } from "../../i18n";
import { retryUserStreamNow, subscribeUserStream, type UserStreamConnectionStatus } from "./index";

/** Display a single unified top recovery banner for offline-cached auth or sustained stream disconnects. */
export function UserStreamConnectionNotice() {
  const { t } = useTranslation();
  const sessionMode = useAuthStore((s) => s.sessionMode);
  const offlineRecovering = useAuthStore((s) => s.offlineRecovering);
  const offlineRetryAt = useAuthStore((s) => s.offlineRetryAt);
  const [streamStatus, setStreamStatus] = useState<UserStreamConnectionStatus>(null);
  const [now, setNow] = useState(Date.now);

  useEffect(() => subscribeUserStream({ onEvent: () => undefined, onConnectionStatus: setStreamStatus }), []);

  const showOfflineBanner = sessionMode === "offline_cached" && offlineRecovering;
  const activeRetryAt = showOfflineBanner ? offlineRetryAt : streamStatus?.retryAt ?? null;
  const visible = showOfflineBanner || streamStatus !== null;

  useEffect(() => {
    if (!visible) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [visible, activeRetryAt]);

  if (!visible) return null;

  const seconds = activeRetryAt !== null ? Math.max(0, Math.ceil((activeRetryAt - now) / 1000)) : 0;

  if (showOfflineBanner) {
    return (
      <div className="im-stream-notice" role="status" data-testid="connection-notice">
        <span>{t(seconds > 0 ? "realtime.offlineCached" : "realtime.offlineRetrying", { seconds })}</span>
        <button type="button" className="im-stream-notice-action" onClick={() => retryOfflineSessionNow()}>
          {t("realtime.retryNow")}
        </button>
      </div>
    );
  }

  const kind = streamStatus!.kind;
  return (
    <div className="im-stream-notice" role="status" data-testid="connection-notice">
      <span>{t(seconds > 0 ? `realtime.${kind}` : "realtime.retrying", { seconds })}</span>
      {kind === "reconnecting" && (
        <button type="button" className="im-stream-notice-action" onClick={() => retryUserStreamNow()}>
          {t("realtime.retryNow")}
        </button>
      )}
    </div>
  );
}
