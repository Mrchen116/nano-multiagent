import { useEffect, useRef } from "react";
import { useNavigate } from "react-router-dom";

import { useTranslation } from "../../i18n";
import { AuthApiError } from "./auth-api";
import { AuthPageFrame } from "./auth-page-frame";
import { accountEnabled } from "./auth-store";
import { completeOAuthExchange } from "./auth-session";
import { safeReturnPath } from "./membership-page";

export function OAuthCompletePage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const hash = window.location.hash.replace(/^#/, "");
    const params = new URLSearchParams(hash);
    const error = params.get("error");
    const code = params.get("code");
    const returnTo = safeReturnPath(params.get("return_to"));

    if (error || !code) {
      const target =
        error === "invite_code_required" || error === "invite_code_invalid" || error === "registration_closed"
          ? "/register"
          : "/login";
      navigate(target, { replace: true, state: { oauthError: error || "oauth_code_invalid", from: returnTo } });
      return;
    }

    completeOAuthExchange(code)
      .then((exchanged) => {
        if (!accountEnabled(exchanged.user)) {
          navigate("/membership", { replace: true });
          return;
        }
        const safeNext = safeReturnPath(exchanged.return_to);
        if (exchanged.is_new_user && !safeNext.startsWith("/bind/confirm")) {
          navigate("/onboarding", { replace: true, state: { from: safeNext } });
          return;
        }
        navigate(safeNext, { replace: true });
      })
      .catch((err) => {
        const errorCode = err instanceof AuthApiError && err.code ? err.code : "oauth_code_invalid";
        navigate("/login", { replace: true, state: { oauthError: errorCode, from: returnTo } });
      });
  }, [navigate]);

  return (
    <AuthPageFrame intent="login" title={t("auth.login.title")} subtitle={t("auth.login.subtitle")} footer={null}>
      <p className="crew-account-restoring" role="status">
        {t("auth.oauth.completing")}
      </p>
    </AuthPageFrame>
  );
}
