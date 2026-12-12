import { Link, Navigate, useSearchParams } from "react-router-dom";
import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { useTranslation } from "../../i18n";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { TeamInviteForm } from "./team-invite-form";
import { useAuthConfig } from "./use-auth-config";

/** Public crew admission page for invitation-only, open-application, and invalid-invitation states. */
export function JoinPage() {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const {config,error,retry} = useAuthConfig(true, true);
  if (config?.setup_required) return <Navigate to="/setup" replace />;
  const invalid = params.get("reason") === "invalid";
  const open = config?.public_application_enabled === true;
  const title = !config ? t("teamJoin.loadingTitle") : invalid ? t("teamJoin.invalidTitle") : t(open ? "teamJoin.invitedTitle" : "teamJoin.inviteOnlyTitle",{name:config.team_name});
  return <AuthPageFrame intent="register" title={title} subtitle={t(invalid ? "teamJoin.invalidHint" : open ? "teamJoin.openHint" : "teamJoin.inviteOnlyHint")} footer={<><span>{t("auth.register.haveAccount")}</span> <Link className="im-auth-link" to="/login">{t("auth.login.submit")}</Link></>}>
    <DesktopServerBar />
    {!config ? error ? <div className="im-auth-form"><AuthAlert>{t("auth.login.configError")}</AuthAlert><button className="im-auth-submit" onClick={() => void retry()}>{t("common.retry")}</button></div> : <p role="status">{t("common.loading")}</p> : <div className="im-membership-content">
      {open && <Link className="im-auth-submit im-auth-submit-link" to="/register">{t("teamJoin.applyToJoin")}</Link>}
      <TeamInviteForm />
    </div>}
  </AuthPageFrame>;
}
