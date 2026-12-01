import { useLocation, useNavigate } from "react-router-dom";

import { getCurrentLanguage } from "../../i18n";
import { register } from "./auth-session";
import { CredentialForm, useCredentialForm } from "./credential-form";
import { safeReturnPath } from "./membership-page";

export function RegisterPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const from = safeReturnPath((location.state as { from?: string } | null)?.from);
  const form = useCredentialForm("register", async ({username, displayName, password}) => {
    const normalizedUsername = username.trim();
    await register({
      username: normalizedUsername,
      password,
      display_name: displayName.trim() || normalizedUsername,
      locale: getCurrentLanguage(),
    });
    navigate(from.startsWith("/bind/confirm") ? from : "/onboarding", {replace: true, state: {from}});
  });
  return <CredentialForm form={form} from={from} />;
}
