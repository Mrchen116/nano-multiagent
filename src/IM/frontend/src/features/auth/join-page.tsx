import { useState } from "react";
import { copyText } from "../../clipboard";
import { claimPublishedInvite } from "./auth-api";
import { RequireAuth } from "./require-auth";
import { Link, Navigate, useLocation, useSearchParams } from "react-router-dom";
import { DesktopServerBar, DesktopSoloSwitchFooterLink } from "../../desktop/desktop-server-bar";
import { useTranslation } from "../../i18n";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { TeamInviteForm } from "./team-invite-form";
import { useAuthConfig } from "./use-auth-config";

/** Public crew admission page for invitation-only and invalid-invitation states; open registration goes straight to /register. */
export function JoinPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const [params] = useSearchParams();
  const { config, error, retry } = useAuthConfig(true, true);
  if (config?.setup_required) return <Navigate to="/setup" replace />;
  const publication = params.get("invitation_ref");
  if (publication) return <RequireAuth><PublishedInvitation key={publication} reference={publication} /></RequireAuth>;
  const invalid = params.get("reason") === "invalid";
  const open = config?.public_application_enabled === true;
  if (config && open && !invalid) {
    return <Navigate to="/register" replace state={location.state} />;
  }
  const teamName = config?.team_name?.trim() || "";
  const title = !config
    ? t("teamJoin.loadingTitle")
    : invalid
      ? t("teamJoin.invalidTitle")
      : t("teamJoin.inviteOnlyTitle", { name: teamName });
  return (
    <AuthPageFrame
      intent="register"
      title={title}
      subtitle={t(invalid ? "teamJoin.invalidHint" : "teamJoin.inviteOnlyHint")}
      footer={
        <>
          <div className="im-auth-footer-primary">
            <span>{t("auth.register.haveAccount")}</span>
            <Link className="im-auth-link" to="/login">
              {t("auth.register.loginLink")}
            </Link>
          </div>
          <DesktopSoloSwitchFooterLink />
        </>
      }
    >
      <DesktopServerBar teamName={teamName || undefined} />
      {!config ? (
        error ? (
          <div className="im-auth-form">
            <AuthAlert>{t("auth.login.configError")}</AuthAlert>
            <button className="im-auth-submit" onClick={() => void retry()}>
              {t("common.retry")}
            </button>
          </div>
        ) : (
          <p role="status">{t("common.loading")}</p>
        )
      ) : (
        <div className="im-membership-content">
          <TeamInviteForm defaultExpanded />
          {invalid && open && (
            <div className="team-join-fallback-link">
              <Link className="im-auth-link" to="/register" state={location.state}>
                {t("teamJoin.applyToJoin")}
              </Link>
            </div>
          )}
        </div>
      )}
    </AuthPageFrame>
  );
}

function PublishedInvitation({ reference }: { reference: string }) {
  const { t } = useTranslation();
  const [state, setState] = useState<"ready" | "busy" | "copied" | "error">("ready");
  async function copy() {
    setState("busy");
    try {
      const { invite_url } = await claimPublishedInvite(reference);
      setState(await copyText(invite_url) ? "copied" : "error");
    } catch {
      setState("error");
    }
  }
  return <AuthPageFrame title={t("teamJoin.claimTitle")} subtitle={t("teamJoin.claimHint")}
    footer={<Link to="/chat" className="im-auth-link">{t("common.back")}</Link>}>
    {state === "error" && <AuthAlert>{t("teamJoin.claimError")}</AuthAlert>}
    <button className="im-auth-submit" type="button" onClick={() => void copy()} disabled={state === "busy" || state === "copied"}>
      {t(state === "copied" ? "auth.common.copied" : state === "busy" ? "common.loading" : "teamJoin.claim")}
    </button>
  </AuthPageFrame>;
}
