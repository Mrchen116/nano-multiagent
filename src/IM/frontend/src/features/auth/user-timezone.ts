import { useEffect } from "react";
import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { sendImJson } from "./auth-fetch";
import { useAuthStore } from "./auth-store";

/** Read the browser's current system timezone without asking the user to configure it. */
export function browserTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Refresh account timezone only while the authenticated user is online and using this page. */
export function useUserTimezone(): void {
  const userId = useAuthStore(state => state.user?.id);
  const hasAccessToken = useAuthStore(state => Boolean(state.accessToken));
  useEffect(() => {
    if (!userId || !hasAccessToken) return;
    let pending: string | undefined;
    const refresh = (event?: Event) => {
      if (document.visibilityState !== "visible") return;
      const timezone = browserTimezone();
      const state = useAuthStore.getState();
      if (!state.accessToken) return;
      const user = state.user;
      const verifiedAt=state.verifiedAt;
      if (!event && verifiedAt !== null && Date.now()-verifiedAt<5000 && user?.timezone===timezone) return;
      // Another device may have changed the account timezone since this page was active.
      if (user?.id !== userId || pending === timezone) return;
      pending = timezone;
      void sendImJson(settingsHttp.timezone.request({body:{timezone}})).then(result => {
        const current = useAuthStore.getState().user;
        if (current?.id === userId) useAuthStore.getState().replaceUser({ ...current, timezone: result.timezone });
      }).catch(() => {
        // Retain the last confirmed timezone; the next foreground visit or message retries.
      }).finally(() => { if (pending === timezone) pending = undefined; });
    };
    refresh();
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("focus", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [userId, hasAccessToken]);
}
