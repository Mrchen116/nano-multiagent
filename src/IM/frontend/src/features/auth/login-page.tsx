import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import type { OAuthProviderName } from "@nano/product-contracts/im-identity-http";

import { isDesktopClient, isDesktopSoloMode } from "../../desktop/desktop-context";
import { DesktopServerBar, DesktopSoloSwitchFooterLink } from "../../desktop/desktop-server-bar";
import { getCurrentLanguage, useTranslation } from "../../i18n";
import { AuthApiError, oauthStartUrl } from "./auth-api";
import { AuthPasswordField, AuthTextField } from "./auth-form-fields";
import { AuthFeedbackCode, FieldErrors, oauthErrorToFeedbackCode, validateLogin } from "./auth-form-feedback";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { AuthRecoveryScreen } from "./auth-recovery-screen";
import { accountEnabled, useAuthStore } from "./auth-store";
import { login, logout } from "./auth-session";
import { safeReturnPath } from "./membership-page";
import { OAuthButtons } from "./oauth-buttons";
import { DEFAULT_AUTH_CONFIG, effectiveAdmissionMode, useAuthConfig } from "./use-auth-config";
import { useAuthCooldown } from "./use-auth-cooldown";
import { resolveOAuthClientMode, useDesktopOAuthFlow } from "./use-desktop-oauth-flow";

type LoginField = "username" | "password";

export function LoginPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { signOut?: boolean; from?: string; oauthError?: string } | null;
  const signOut = Boolean(state?.signOut);
  const from = safeReturnPath(state?.from);
  const cooldown = useAuthCooldown();
  const hydrated = useAuthStore((s) => s.hydrated);
  const hydrationError = useAuthStore((s) => s.hydrationError);
  const sessionMode = useAuthStore((s) => s.sessionMode);
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const retryHydrate = useCallback(() => {
    void useAuthStore.getState().hydrate();
  }, []);
  const { config: loadedConfig, error: configError, retry: retryConfig } = useAuthConfig(hydrated || signOut);
  const config = loadedConfig ?? DEFAULT_AUTH_CONFIG;
  const oauthMode = resolveOAuthClientMode(config.oauth_providers, config.desktop_oauth_supported);
  const desktopOAuth = useDesktopOAuthFlow();

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<LoginField>>({});
  const [formError, setFormError] = useState<AuthFeedbackCode | null>(
    state?.oauthError ? oauthErrorToFeedbackCode(state.oauthError) : null,
  );
  const [submitting, setSubmitting] = useState(false);
  const loginSubmitted = useRef(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (state?.oauthError) {
      desktopOAuth.clearPending();
      setFormError(oauthErrorToFeedbackCode(state.oauthError));
    }
  }, [desktopOAuth.clearPending, state?.oauthError]);

  useEffect(() => {
    if (signOut) {
      // Account changes remount this route. Consume the logout request before the next login.
      navigate(location.pathname + location.search + location.hash, { replace: true, state: { ...state, signOut: false } });
      void logout().catch(() => setFormError("serviceUnavailable"));
    }
  }, [signOut]);

  useEffect(() => {
    if (!signOut && !hydrated) void useAuthStore.getState().hydrate();
  }, [signOut, hydrated]);

  function feedback(code?: AuthFeedbackCode) {
    return code ? t(`auth.feedback.${code}`) : undefined;
  }

  function updateField(field: LoginField, value: string) {
    if (field === "username") setUsername(value);
    else setPassword(value);
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
  }

  function handleOAuth(provider: OAuthProviderName) {
    if (oauthMode === "desktop_relay") {
      setFormError(null);
      void desktopOAuth.startLogin({
        provider,
        returnTo: from,
        locale: getCurrentLanguage(),
      });
      return;
    }
    if (oauthMode !== "web") return;
    window.location.assign(
      oauthStartUrl(provider, { returnTo: from, locale: getCurrentLanguage() }),
    );
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || cooldown.remaining > 0) return;
    const errors = validateLogin({ username, password });
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      (errors.username ? usernameRef : passwordRef).current?.focus();
      return;
    }

    setFieldErrors({});
    setFormError(null);
    loginSubmitted.current = true;
    setSubmitting(true);
    try {
      const pair = await login({ username: username.trim(), password });
      navigate(accountEnabled(pair.user) ? from : "/membership", { replace: true, state: { from } });
    } catch (error) {
      loginSubmitted.current = false;
      if (error instanceof AuthApiError && error.status === 429) {
        cooldown.start(error.retryAfter);
        return;
      }
      setFormError(error instanceof AuthApiError && error.status === 401 ? "invalidCredentials" : "serviceUnavailable");
    } finally {
      setSubmitting(false);
    }
  }

  if (!signOut && !hydrated) {
    if (hydrationError) {
      return <AuthRecoveryScreen onRetry={retryHydrate} />;
    }
    return (
      <AuthPageFrame intent="login" title={t("auth.login.title")} subtitle={t("auth.login.subtitle")} footer={null}>
        <DesktopServerBar />
        <p className="crew-account-restoring" role="status">
          {t("auth.common.restoring")}
        </p>
      </AuthPageFrame>
    );
  }
  if (!signOut && !loginSubmitted.current && user && (accessToken || sessionMode === "offline_cached")) {
    return <Navigate to={accountEnabled(user) ? "/chat" : "/membership"} replace />;
  }
  if (!signOut && !loginSubmitted.current && loadedConfig?.setup_required) {
    return <Navigate to="/setup" replace />;
  }

  const showRegisterFooter = config.registration_mode !== "closed";
  const admissionMode = effectiveAdmissionMode(config);
  const canRegisterDirectly = admissionMode === "open_instant" || admissionMode === "approval_required";
  const teamName = config.team_name?.trim() || "";
  const loginTitle = teamName ? t("auth.login.teamTitle", { name: teamName }) : t("auth.login.title");
  const defaultDesktopSubtitle =
    isDesktopClient() && !isDesktopSoloMode() && teamName
      ? t("auth.login.desktopRemoteDefaultSubtitle")
      : t("auth.login.subtitle");
  const loginSubtitle = config.team_welcome_note?.trim() || defaultDesktopSubtitle;

  return (
    <AuthPageFrame
      intent="login"
      title={loginTitle}
      subtitle={loginSubtitle}
      footer={
        <>
          {showRegisterFooter && (
            <div className="im-auth-footer-primary">
              <span>{t("auth.login.noAccount")}</span>
              <Link
                className="im-auth-link"
                aria-disabled={submitting}
                tabIndex={submitting ? -1 : undefined}
                onClick={(event) => submitting && event.preventDefault()}
                to={canRegisterDirectly ? "/register" : "/join"}
                state={{ from }}
              >
                {canRegisterDirectly ? t("auth.login.registerLink") : t("auth.login.inviteJoinLink")}
              </Link>
            </div>
          )}
          <DesktopSoloSwitchFooterLink disabled={submitting} />
        </>
      }
    >
      <DesktopServerBar teamName={teamName || undefined} />
      {configError && (
        <div className="im-auth-config-retry">
          <AuthAlert>{t("auth.login.configError")}</AuthAlert>
          <button type="button" className="im-auth-inline-btn" onClick={() => void retryConfig()}>
            {t("auth.common.retry")}
          </button>
        </div>
      )}
      <OAuthButtons
        providers={oauthMode === "none" ? [] : config.oauth_providers}
        mode="login"
        disabled={submitting}
        onSelect={handleOAuth}
        unsupportedMessage={oauthMode === "desktop_unsupported" ? t("auth.oauth.desktopUnsupported") : undefined}
        pendingProvider={desktopOAuth.pending?.provider ?? null}
        pendingBusy={Boolean(desktopOAuth.startingProvider)}
        pendingError={desktopOAuth.error}
        onReopen={desktopOAuth.reopen}
        onCancel={desktopOAuth.cancel}
      />
      <form
        className="im-auth-form"
        onSubmit={handleSubmit}
        noValidate
        aria-describedby={cooldown.remaining > 0 || formError ? "auth-feedback" : undefined}
      >
        <AuthTextField
          id="username"
          label={t(config.email_enabled ? "auth.login.emailOrUsername" : "auth.login.username")}
          value={username}
          onValueChange={(value) => updateField("username", value)}
          autoComplete="username"
          error={feedback(fieldErrors.username)}
          inputRef={usernameRef}
          disabled={submitting}
        />
        <AuthPasswordField
          id="password"
          label={t("auth.login.password")}
          labelAction={
            <Link className="im-auth-link im-auth-forgot-link" to="/forgot-password" state={{ from }}>
              {t("auth.login.forgotPassword")}
            </Link>
          }
          value={password}
          onValueChange={(value) => updateField("password", value)}
          autoComplete="current-password"
          error={feedback(fieldErrors.password)}
          inputRef={passwordRef}
          disabled={submitting}
          showLabel={t("auth.common.showPassword")}
          hideLabel={t("auth.common.hidePassword")}
        />
        {cooldown.remaining > 0 && (
          <AuthAlert id="auth-feedback">{t("company.cooldown", { seconds: cooldown.remaining })}</AuthAlert>
        )}
        {formError && <AuthAlert id="auth-feedback">{feedback(formError)}</AuthAlert>}
        <button type="submit" className="im-auth-submit" disabled={submitting || cooldown.remaining > 0}>
          <span>{submitting ? t("auth.login.submitting") : t("auth.login.submit")}</span>
        </button>
      </form>
    </AuthPageFrame>
  );
}
