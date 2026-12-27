import { useEffect } from "react";
import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { useTranslation } from "../../i18n";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";

export interface AuthRecoveryScreenProps {
  onRetry: () => void;
  title?: string;
  subtitle?: string;
  message?: string;
  retryLabel?: string;
}

/** Full-frame recovery view for unauthenticated or unverified offline/unreachable states.
 *
 * Replaces bare unstyled alerts on RequireAuth, MembershipPage, and LoginPage so both Web
 * and Desktop users see the Crewden shell, Desktop server switcher, clear Retry CTA, and
 * automatic recovery when connectivity returns.
 */
export function AuthRecoveryScreen({
  onRetry,
  title,
  subtitle,
  message,
  retryLabel,
}: AuthRecoveryScreenProps) {
  const { t } = useTranslation();

  useEffect(() => {
    const handleOnline = () => {
      onRetry();
    };
    window.addEventListener("online", handleOnline);
    return () => {
      window.removeEventListener("online", handleOnline);
    };
  }, [onRetry]);

  return (
    <AuthPageFrame
      intent="login"
      title={title ?? t("auth.feedback.recoveryTitle")}
      subtitle={subtitle ?? t("auth.feedback.recoverySubtitle")}
      footer={null}
    >
      <DesktopServerBar showProxyAction />
      <div className="crew-account-recovery" data-testid="auth-recovery-screen">
        <AuthAlert>{message ?? t("auth.feedback.serviceUnavailable")}</AuthAlert>
        <button type="button" className="im-auth-submit" onClick={onRetry}>
          {retryLabel ?? t("company.refresh")}
        </button>
      </div>
    </AuthPageFrame>
  );
}
