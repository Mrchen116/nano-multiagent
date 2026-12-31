import { useCallback, useEffect, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { isDesktopClient } from "../../desktop/desktop-context";
import { DesktopSoloSwitchFooterLink } from "../../desktop/desktop-server-bar";
import { useTranslation } from "../../i18n";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { AuthRecoveryScreen } from "./auth-recovery-screen";
import { redeemInvite } from "./auth-api";
import { currentUser } from "./member-api";
import { accountEnabled, useAuthStore } from "./auth-store";
import { TeamInviteForm } from "./team-invite-form";
import { useAuthConfig } from "./use-auth-config";

export function safeReturnPath(value: unknown): string {
  if (typeof value === "string" && /^\/join\?invitation_ref=[\w-]+$/.test(value)) return value;
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\") && !/^\/(login|register|membership|join)([/?#]|$)/.test(value) ? value : "/chat";
}

/** Show restricted admission state and automatically enter the crew when approval arrives. */
export function MembershipPage() {
  const { t } = useTranslation();
  const user = useAuthStore(s => s.user);
  const hydrated = useAuthStore(s => s.hydrated);
  const hydrationError = useAuthStore(s => s.hydrationError);
  const { config } = useAuthConfig();
  const retryHydrate = useCallback(() => {void useAuthStore.getState().hydrate();}, []);
  useEffect(() => {if (!hydrated) void useAuthStore.getState().hydrate();}, [hydrated]);
  const location = useLocation();
  const navigate = useNavigate();
  const [error, setError] = useState(false);
  const [approved, setApproved] = useState(false);
  useEffect(() => {
    if (!approved) return;
    const timer = window.setTimeout(() => setApproved(false),700);
    return () => window.clearTimeout(timer);
  },[approved]);
  useEffect(() => {
    if (!hydrated || user?.membership_status !== "pending") return;
    let disposed = false;
    let busy = false;
    const controller = new AbortController();
    async function refresh() {
      if (busy || disposed) return;
      busy = true;
      try {
        const snapshot = await currentUser(controller.signal);
        if (!disposed) { if (snapshot.membership_status === "active") setApproved(true);useAuthStore.getState().replaceUser(snapshot);setError(false); }
      } catch {if (!disposed) setError(true);}
      finally {busy=false;}
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5000);
    const focus = () => { void refresh(); };
    window.addEventListener("focus", focus);
    return () => { disposed=true;controller.abort();window.clearInterval(timer);window.removeEventListener("focus",focus); };
  }, [hydrated, user?.id, user?.membership_status]);
  if (!hydrated && hydrationError) return <AuthRecoveryScreen onRetry={retryHydrate} />;
  if (!hydrated) return null;
  if (!user) return <Navigate to="/login" replace />;
  const locationState = location.state as { from?: string; openJoinFilled?: boolean } | null;
  const from = safeReturnPath(locationState?.from);
  const openJoinFilled = Boolean(locationState?.openJoinFilled);
  if (accountEnabled(user) && !approved) return <Navigate to={from === "/chat" && !user.owned_node_ids.length && !isDesktopClient() ? "/onboarding" : from} replace />;
  const state = user.membership_status;
  const teamName = user.team?.name || config?.team_name || t("teamJoin.thisTeam");
  return <AuthPageFrame title={t(state === "active" ? "teamJoin.approvedTitle" : state === "rejected" ? "company.rejected" : state === "suspended" ? "company.suspended" : "company.pending")}
    subtitle={t(`teamJoin.stateHint.${state}`,{name:teamName})}
    footer={
      <>
        <div className="im-auth-footer-primary">
          <button className="im-auth-link" onClick={() => navigate("/login", {replace:true,state:{signOut:true}})}>{t("shell.userMenu.signOut")}</button>
        </div>
        {state === "pending" && <DesktopSoloSwitchFooterLink />}
      </>
    }>
    <div className="im-membership-content">
      <div className="team-join-status">
        <span className="team-join-mark" aria-hidden="true">{teamName.slice(0,2)}</span>
        <div className="team-join-status-meta"><strong>{teamName}</strong><span>{user.display_name || user.username} · @{user.username}</span></div>
        <span className={`team-join-pill is-${state}`}>{t(`company.statusLabel.${state}`)}</span>
      </div>
      {state === "active" && <p className="team-join-note" role="status">{t("teamJoin.entering")}</p>}
      {state === "pending" && openJoinFilled && <p className="im-auth-admin-notice" role="status">{t("teamJoin.openJoinFilledNotice")}</p>}
      {state === "pending" && <p className="team-join-note">{t("teamJoin.automaticEntry")}</p>}
      {error && state === "pending" && <AuthAlert>{t("teamJoin.statusUnavailable")}</AuthAlert>}
      {(state === "pending" || state === "rejected") && <TeamInviteForm redeem={async code => {const activeUser = await redeemInvite(code);setApproved(true);useAuthStore.getState().replaceUser(activeUser);}} />}
    </div>
  </AuthPageFrame>;
}
