import { useCallback, useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { useTranslation } from "../../i18n";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { AuthRecoveryScreen } from "./auth-recovery-screen";
import { currentUser, joinTeam } from "./member-api";
import { accountEnabled, useAuthStore } from "./auth-store";

export function safeReturnPath(value: unknown): string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") && !/^\/(login|register|membership)([/?#]|$)/.test(value) ? value : "/chat";
}

export function MembershipPage() {
  const { t } = useTranslation();
  const user = useAuthStore(s => s.user);
  const hydrated = useAuthStore(s => s.hydrated);
  const hydrationError = useAuthStore(s => s.hydrationError);
  const retryHydrate = useCallback(() => {
    void useAuthStore.getState().hydrate();
  }, []);
  useEffect(() => { if (!hydrated) useAuthStore.getState().hydrate(); }, [hydrated]);
  const location = useLocation();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  if (!hydrated && hydrationError) return <AuthRecoveryScreen onRetry={retryHydrate} />;
  if (!hydrated) return null;
  if (!user) return <Navigate to="/login" replace />;
  const from = safeReturnPath((location.state as { from?: string } | null)?.from);
  const suspended = user.membership_status === "suspended";
  const notJoined = user.membership_status === "none";
  async function join() {
    setBusy(true); setError(false);
    try {
      const snapshot = await joinTeam();
      useAuthStore.getState().replaceUser(snapshot);
    } catch { setError(true); } finally { setBusy(false); }
  }
  async function refresh() {
    setBusy(true); setError(false);
    try {
      const snapshot = await currentUser();
      useAuthStore.getState().replaceUser(snapshot);
      if (snapshot.membership_status === "active") navigate(from, { replace: true });
    } catch { setError(true); } finally { setBusy(false); }
  }
  return <AuthPageFrame title={t(notJoined ? "company.notJoined" : suspended ? "company.suspended" : "company.pending")} subtitle={t(notJoined ? "company.notJoinedHint" : suspended ? "company.suspendedHint" : "company.pendingHint")} footer={<button className="im-auth-link" onClick={() => navigate("/login", { replace: true, state: { signOut: true } })}>{t("shell.userMenu.signOut")}</button>}>
    <div className="im-membership-content">
      <p className="im-membership-account">{user.display_name || user.username}</p>
      {error && <AuthAlert>{t("auth.feedback.serviceUnavailable")}</AuthAlert>}
      <div className="im-membership-actions">
        {notJoined ? <button className="im-auth-submit" disabled={busy} onClick={() => void join()}>{t("company.join")}</button>
          : <button className="im-auth-submit" disabled={busy} onClick={() => void refresh()}>{t("company.refresh")}</button>}
        {accountEnabled(user) && <button className="im-auth-link im-membership-secondary" onClick={() => navigate(from === "/chat" && !user.owned_node_ids.length ? "/onboarding" : from, { replace: true })}>{t("company.continuePersonal")}</button>}
      </div>
    </div>
  </AuthPageFrame>;
}
