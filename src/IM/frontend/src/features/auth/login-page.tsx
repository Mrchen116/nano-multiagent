import { useEffect, useRef } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";

import { useTranslation } from "../../i18n";
import { AuthAlert } from "./auth-page-frame";
import { login, logout } from "./auth-session";
import { accountEnabled, useAuthStore } from "./auth-store";
import { CredentialForm, useCredentialForm } from "./credential-form";
import { safeReturnPath } from "./membership-page";

export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const signOut = Boolean((location.state as { signOut?: boolean } | null)?.signOut);
  const from = safeReturnPath((location.state as { from?: string } | null)?.from);
  const hydrated = useAuthStore(state => state.hydrated);
  const hydrationError = useAuthStore(state => state.hydrationError);
  const user = useAuthStore(state => state.user);
  const accessToken = useAuthStore(state => state.accessToken);
  const loginSubmitted = useRef(false);
  const form = useCredentialForm("login", async ({username, password}) => {
    loginSubmitted.current = true;
    try {
      const pair = await login({username: username.trim(), password});
      navigate(accountEnabled(pair.user) ? from : "/membership", {replace: true, state: {from}});
    } catch (error) {
      loginSubmitted.current = false;
      throw error;
    }
  });
  const {setFormError} = form;
  useEffect(() => {
    if (signOut) void logout().catch(() => setFormError("serviceUnavailable"));
  }, [signOut, setFormError]);
  useEffect(() => {
    if (!signOut && !hydrated) void useAuthStore.getState().hydrate();
  }, [signOut, hydrated]);

  if (!signOut && !hydrated) {
    const recovery = hydrationError
      ? <div className="crew-account-recovery"><AuthAlert>{t("auth.feedback.serviceUnavailable")}</AuthAlert>
          <button className="im-auth-submit" onClick={() => void useAuthStore.getState().hydrate()}>{t("company.refresh")}</button></div>
      : <p className="crew-account-restoring" role="status">{t("auth.common.restoring")}</p>;
    return <CredentialForm form={form} from={from} recovery={recovery} />;
  }
  if (!signOut && !loginSubmitted.current && user && accessToken) {
    return <Navigate to={accountEnabled(user) ? "/chat" : "/membership"} replace />;
  }
  return <CredentialForm form={form} from={from} />;
}
