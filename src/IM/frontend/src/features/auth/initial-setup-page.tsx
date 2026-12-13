import { FormEvent, useEffect, useRef, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";

import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { getCurrentLanguage, useTranslation } from "../../i18n";
import { AuthApiError } from "./auth-api";
import { AuthPasswordField, AuthTextField } from "./auth-form-fields";
import {
  AuthFeedbackCode,
  FieldErrors,
  registrationFeedbackForApiError,
  validateRegistration,
} from "./auth-form-feedback";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { setupInitialAdmin } from "./auth-session";
import { accountEnabled, useAuthStore } from "./auth-store";
import { markAuthSetupCompleted, useAuthConfig } from "./use-auth-config";
import { useAuthCooldown } from "./use-auth-cooldown";

type SetupField = "username" | "displayName" | "password";

/** One-time initial administrator setup wizard shown only on blank self-hosted instances. */
export function InitialSetupPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const cooldown = useAuthCooldown();
  const user = useAuthStore((s) => s.user);
  const accessToken = useAuthStore((s) => s.accessToken);
  const sessionMode = useAuthStore((s) => s.sessionMode);
  const { config, loading: configLoading, error: configError, retry: retryConfig } = useAuthConfig();

  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [teamName, setTeamName] = useState<string | null>(null);
  const defaultTeamName = username.trim() ? t("auth.setup.defaultTeamName", { name: username.trim() }) : "";
  const [password, setPassword] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<SetupField>>({});
  const [formError, setFormError] = useState<AuthFeedbackCode | null>(null);
  const [alreadyCompleted, setAlreadyCompleted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [responseErrorField, setResponseErrorField] = useState<SetupField | null>(null);
  const setupSubmitted = useRef(false);

  const usernameRef = useRef<HTMLInputElement>(null);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  function feedback(code?: AuthFeedbackCode) {
    return code ? t(`auth.feedback.${code}`) : undefined;
  }

  function updateField(field: SetupField, value: string) {
    if (field === "username") setUsername(value);
    else if (field === "displayName") setDisplayName(value);
    else setPassword(value);
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
  }

  function focusField(field: SetupField) {
    ({
      username: usernameRef,
      displayName: displayNameRef,
      password: passwordRef,
    })[field].current?.focus();
  }

  useEffect(() => {
    if (!submitting && responseErrorField) {
      focusField(responseErrorField);
      setResponseErrorField(null);
    }
  }, [responseErrorField, submitting]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || cooldown.remaining > 0 || alreadyCompleted) return;
    const errors = validateRegistration({
      username,
      displayName,
      password,
      emailRequired: false,
      inviteRequired: false,
    });
    const scopedErrors: FieldErrors<SetupField> = {
      ...(errors.username ? { username: errors.username } : {}),
      ...(errors.displayName ? { displayName: errors.displayName } : {}),
      ...(errors.password ? { password: errors.password } : {}),
    };
    if (Object.keys(scopedErrors).length > 0) {
      setFieldErrors(scopedErrors);
      const order: SetupField[] = ["username", "displayName", "password"];
      const first = order.find((field) => scopedErrors[field]);
      if (first) focusField(first);
      return;
    }

    setFieldErrors({});
    setFormError(null);
    setupSubmitted.current = true;
    setSubmitting(true);
    try {
      await setupInitialAdmin({
        username: username.trim(),
        team_name: (teamName ?? defaultTeamName).trim(),
        password,
        display_name: displayName.trim() || undefined,
        locale: getCurrentLanguage(),
      });
      markAuthSetupCompleted();
      navigate("/onboarding", { replace: true });
    } catch (error) {
      setupSubmitted.current = false;
      if (error instanceof AuthApiError && error.status === 429) {
        cooldown.start(error.retryAfter);
        return;
      }
      if (error instanceof AuthApiError && (error.code === "setup_already_completed" || error.status === 409)) {
        markAuthSetupCompleted();
        setAlreadyCompleted(true);
        setFormError("setupAlreadyCompleted");
        return;
      }
      const mapped = registrationFeedbackForApiError(error);
      if (mapped && (mapped.field === "username" || mapped.field === "displayName" || mapped.field === "password")) {
        setFieldErrors({ [mapped.field]: mapped.code });
        setResponseErrorField(mapped.field);
        return;
      }
      setFormError("serviceUnavailable");
    } finally {
      setSubmitting(false);
    }
  }

  if (!setupSubmitted.current && user && (accessToken || sessionMode === "offline_cached")) {
    return <Navigate to={accountEnabled(user) ? "/chat" : "/membership"} replace />;
  }

  if (!setupSubmitted.current && !alreadyCompleted && config && !config.setup_required) {
    return <Navigate to="/login" replace />;
  }

  if (configLoading && !config) {
    return (
      <AuthPageFrame intent="register" title={t("auth.setup.title")} subtitle={t("auth.setup.subtitle")} footer={null}>
        <DesktopServerBar />
        <p className="crew-account-restoring" role="status">
          {t("auth.setup.loading")}
        </p>
      </AuthPageFrame>
    );
  }

  if (configError && !config) {
    return (
      <AuthPageFrame intent="register" title={t("auth.setup.title")} subtitle={t("auth.setup.subtitle")} footer={null}>
        <DesktopServerBar />
        <div className="im-auth-form">
          <AuthAlert>{t("auth.setup.configError")}</AuthAlert>
          <button type="button" className="im-btn im-btn-primary im-auth-submit" onClick={() => void retryConfig()}>
            {t("auth.common.retry")}
          </button>
        </div>
      </AuthPageFrame>
    );
  }

  return (
    <AuthPageFrame
      intent="register"
      title={t("auth.setup.title")}
      subtitle={t("auth.setup.subtitle")}
      footer={
        alreadyCompleted ? null : (
          <span>{t("auth.setup.oneTimeNote")}</span>
        )
      }
    >
      <DesktopServerBar />
      {alreadyCompleted ? (
        <div className="im-auth-form">
          <AuthAlert>{feedback("setupAlreadyCompleted")}</AuthAlert>
          <Link className="im-btn im-btn-primary im-auth-submit" to="/login">
            {t("auth.setup.goToLogin")}
          </Link>
        </div>
      ) : (
        <form className="im-auth-form" onSubmit={handleSubmit} noValidate>
          {formError && <AuthAlert>{feedback(formError)}</AuthAlert>}
          {cooldown.remaining > 0 && <AuthAlert>{t("company.cooldown", { seconds: cooldown.remaining })}</AuthAlert>}

          <AuthTextField
            id="setup-username"
            label={t("auth.setup.username")}
            value={username}
            onValueChange={(value) => updateField("username", value)}
            autoComplete="username"
            required
            disabled={submitting}
            error={feedback(fieldErrors.username)}
            inputRef={usernameRef}
          />

          <AuthTextField
            id="setup-display-name"
            label={t("auth.setup.displayName")}
            value={displayName}
            onValueChange={(value) => updateField("displayName", value)}
            autoComplete="name"
            optionalLabel={t("auth.common.optional")}
            hint={t("auth.setup.displayHint")}
            required={false}
            disabled={submitting}
            error={feedback(fieldErrors.displayName)}
            inputRef={displayNameRef}
          />

          <AuthTextField
            id="setup-team-name"
            autoComplete="organization"
            label={t("auth.setup.teamName")}
            value={teamName ?? defaultTeamName}
            onValueChange={setTeamName}
            required
            disabled={submitting}
          />

          <AuthPasswordField
            id="setup-password"
            label={t("auth.setup.password")}
            value={password}
            onValueChange={(value) => updateField("password", value)}
            autoComplete="new-password"
            showLabel={t("auth.common.showPassword")}
            hideLabel={t("auth.common.hidePassword")}
            hint={t("auth.setup.passwordHint")}
            disabled={submitting}
            error={feedback(fieldErrors.password)}
            inputRef={passwordRef}
          />

          <button
            type="submit"
            className="im-btn im-btn-primary im-auth-submit"
            disabled={submitting || cooldown.remaining > 0}
          >
            {submitting ? t("auth.setup.submitting") : t("auth.setup.submit")}
          </button>
        </form>
      )}
    </AuthPageFrame>
  );
}
