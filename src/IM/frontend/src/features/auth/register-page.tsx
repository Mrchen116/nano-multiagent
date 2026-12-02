import { FormEvent, useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import type { OAuthProviderName } from "@nano/product-contracts/im-identity-http";

import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { getCurrentLanguage, useTranslation } from "../../i18n";
import { AuthApiError, oauthStartUrl, sendEmailCode } from "./auth-api";
import { AuthPasswordField, AuthTextField } from "./auth-form-fields";
import {
  AuthFeedbackCode,
  FieldErrors,
  isValidEmail,
  oauthErrorToFeedbackCode,
  registrationFeedbackForApiError,
  validateRegistration,
} from "./auth-form-feedback";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { register } from "./auth-session";
import { safeReturnPath } from "./membership-page";
import { OAuthButtons } from "./oauth-buttons";
import { DEFAULT_AUTH_CONFIG, useAuthConfig } from "./use-auth-config";
import { useAuthCooldown } from "./use-auth-cooldown";

type RegistrationField = "inviteCode" | "username" | "email" | "emailCode" | "displayName" | "password";

export function RegisterPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const state = location.state as { from?: string; oauthError?: string } | null;
  const from = safeReturnPath(state?.from);
  const initialInvite = searchParams.get("invite") ?? "";

  const cooldown = useAuthCooldown();
  const codeCooldown = useAuthCooldown();
  const { config: loadedConfig, error: configError, retry: retryConfig } = useAuthConfig();
  const config = loadedConfig ?? DEFAULT_AUTH_CONFIG;

  const [inviteCode, setInviteCode] = useState(initialInvite);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<RegistrationField>>({});
  const [formError, setFormError] = useState<AuthFeedbackCode | null>(
    state?.oauthError ? oauthErrorToFeedbackCode(state.oauthError) : null,
  );
  const [codeSentNotice, setCodeSentNotice] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [responseErrorField, setResponseErrorField] = useState<RegistrationField | null>(null);

  const inviteRef = useRef<HTMLInputElement>(null);
  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const emailCodeRef = useRef<HTMLInputElement>(null);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const emailRequired = config.email_verification_required;
  const inviteRequired = config.registration_mode === "invite";

  function feedback(code?: AuthFeedbackCode) {
    return code ? t(`auth.feedback.${code}`) : undefined;
  }

  function updateField(field: RegistrationField, value: string) {
    if (field === "inviteCode") setInviteCode(value);
    else if (field === "username") setUsername(value);
    else if (field === "email") setEmail(value);
    else if (field === "emailCode") setEmailCode(value);
    else if (field === "displayName") setDisplayName(value);
    else setPassword(value);
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
  }

  function focusField(field: RegistrationField) {
    ({
      inviteCode: inviteRef,
      username: usernameRef,
      email: emailRef,
      emailCode: emailCodeRef,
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

  function handleOAuth(provider: OAuthProviderName) {
    if (inviteRequired && !inviteCode.trim()) {
      setFieldErrors((prev) => ({ ...prev, inviteCode: "inviteCodeRequired" }));
      inviteRef.current?.focus();
      return;
    }
    window.location.assign(
      oauthStartUrl(provider, {
        returnTo: from,
        inviteCode: inviteRequired ? inviteCode.trim() : undefined,
        locale: getCurrentLanguage(),
      }),
    );
  }

  async function handleSendCode() {
    if (sendingCode || codeCooldown.remaining > 0) return;
    const errors: FieldErrors<RegistrationField> = {};
    if (inviteRequired && !inviteCode.trim()) errors.inviteCode = "inviteCodeRequired";
    if (!email.trim()) errors.email = "emailRequired";
    else if (!isValidEmail(email)) errors.email = "emailInvalid";
    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, ...errors }));
      focusField(errors.inviteCode ? "inviteCode" : "email");
      return;
    }
    setSendingCode(true);
    setFormError(null);
    setCodeSentNotice(false);
    try {
      const res = await sendEmailCode({
        purpose: "register",
        email: email.trim(),
        invite_code: inviteRequired ? inviteCode.trim() : undefined,
        locale: getCurrentLanguage(),
      });
      setCodeSentNotice(true);
      codeCooldown.start(res.cooldown_seconds || 60);
      emailCodeRef.current?.focus();
    } catch (error) {
      if (error instanceof AuthApiError && error.status === 429) {
        codeCooldown.start(error.retryAfter || 60);
        return;
      }
      const mapped = registrationFeedbackForApiError(error);
      if (mapped) {
        setFieldErrors((prev) => ({ ...prev, [mapped.field]: mapped.code }));
        focusField(mapped.field);
      } else if (error instanceof AuthApiError && error.code === "registration_closed") {
        setFormError("registrationClosed");
      } else {
        setFormError("serviceUnavailable");
      }
    } finally {
      setSendingCode(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || cooldown.remaining > 0) return;
    const errors = validateRegistration({
      username,
      email,
      emailCode,
      inviteCode,
      displayName,
      password,
      emailRequired,
      inviteRequired,
    });
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      const order: RegistrationField[] = ["inviteCode", "email", "emailCode", "username", "displayName", "password"];
      const first = order.find((field) => errors[field]);
      if (first) focusField(first);
      return;
    }

    setFieldErrors({});
    setFormError(null);
    setSubmitting(true);
    try {
      const normalizedUsername = username.trim();
      await register({
        ...(emailRequired
          ? {
              email: email.trim(),
              email_code: emailCode.trim(),
              display_name: displayName.trim() || undefined,
            }
          : {
              username: normalizedUsername,
              display_name: displayName.trim() || normalizedUsername,
            }),
        ...(inviteRequired ? { invite_code: inviteCode.trim() } : {}),
        password,
        locale: getCurrentLanguage(),
      });
      navigate(from.startsWith("/bind/confirm") ? from : "/onboarding", { replace: true, state: { from } });
    } catch (error) {
      if (error instanceof AuthApiError && error.status === 429) {
        cooldown.start(error.retryAfter);
        return;
      }
      const fieldFeedback = registrationFeedbackForApiError(error);
      if (fieldFeedback) {
        setFieldErrors({ [fieldFeedback.field]: fieldFeedback.code });
        setResponseErrorField(fieldFeedback.field);
      } else if (error instanceof AuthApiError && error.code === "registration_closed") {
        setFormError("registrationClosed");
      } else {
        setFormError("serviceUnavailable");
      }
    } finally {
      setSubmitting(false);
    }
  }

  const footer = (
    <>
      <span>{t("auth.register.haveAccount")}</span>
      <Link
        className="im-auth-link"
        aria-disabled={submitting}
        tabIndex={submitting ? -1 : undefined}
        onClick={(event) => submitting && event.preventDefault()}
        to="/login"
        state={{ from }}
      >
        {t("auth.register.loginLink")}
      </Link>
    </>
  );

  if (config.registration_mode === "closed") {
    return (
      <AuthPageFrame
        intent="register"
        title={t("auth.register.closedTitle")}
        subtitle={t("auth.register.closedDescription")}
        footer={footer}
      >
        <div className="crew-account-recovery">
          <Link className="im-auth-submit im-auth-submit-link" to="/login" state={{ from }}>
            {t("auth.common.backToLogin")}
          </Link>
        </div>
      </AuthPageFrame>
    );
  }

  return (
    <AuthPageFrame
      intent="register"
      title={t("auth.register.title")}
      subtitle={t("auth.register.subtitle")}
      footer={footer}
    >
      <DesktopServerBar />
      {configError && (
        <div className="im-auth-config-retry">
          <AuthAlert>{t("auth.login.configError")}</AuthAlert>
          <button type="button" className="im-auth-inline-btn" onClick={() => void retryConfig()}>
            {t("auth.common.retry")}
          </button>
        </div>
      )}
      {inviteRequired && (
        <div className="im-auth-invite-banner">
          <AuthTextField
            id="inviteCode"
            label={t("auth.register.inviteCode")}
            value={inviteCode}
            onValueChange={(value) => updateField("inviteCode", value)}
            autoComplete="off"
            hint={t("auth.register.inviteCodeHint")}
            error={feedback(fieldErrors.inviteCode)}
            inputRef={inviteRef}
            disabled={submitting}
          />
        </div>
      )}
      <OAuthButtons
        providers={config.oauth_providers}
        mode="register"
        disabled={submitting}
        onSelect={handleOAuth}
      />
      <form
        className="im-auth-form"
        onSubmit={handleSubmit}
        noValidate
        aria-describedby={cooldown.remaining > 0 || formError ? "auth-feedback" : undefined}
      >
        {emailRequired ? (
          <>
            <div className="im-auth-email-row">
              <AuthTextField
                id="email"
                label={t("auth.register.email")}
                value={email}
                onValueChange={(value) => updateField("email", value)}
                autoComplete="email"
                error={feedback(fieldErrors.email)}
                inputRef={emailRef}
                disabled={submitting}
              />
              <button
                type="button"
                className="im-auth-code-btn"
                disabled={submitting || sendingCode || codeCooldown.remaining > 0}
                onClick={() => void handleSendCode()}
              >
                {codeCooldown.remaining > 0
                  ? t("auth.register.resendIn", { seconds: codeCooldown.remaining })
                  : t("auth.register.sendCode")}
              </button>
            </div>
            {codeSentNotice && (
              <p role="status" className="im-auth-status">
                {t("auth.register.codeSent")}
              </p>
            )}
            <AuthTextField
              id="emailCode"
              label={t("auth.register.emailCode")}
              value={emailCode}
              onValueChange={(value) => updateField("emailCode", value)}
              autoComplete="one-time-code"
              hint={t("auth.register.emailCodeHint")}
              error={feedback(fieldErrors.emailCode)}
              inputRef={emailCodeRef}
              disabled={submitting}
            />
          </>
        ) : (
          <AuthTextField
            id="username"
            label={t("auth.register.username")}
            value={username}
            onValueChange={(value) => updateField("username", value)}
            autoComplete="username"
            error={feedback(fieldErrors.username)}
            inputRef={usernameRef}
            disabled={submitting}
          />
        )}
        <AuthTextField
          id="displayName"
          label={t("auth.register.displayName")}
          optionalLabel={t("auth.common.optional")}
          value={displayName}
          onValueChange={(value) => updateField("displayName", value)}
          autoComplete="name"
          hint={t(emailRequired ? "auth.register.displayHintEmail" : "auth.register.displayHint")}
          error={feedback(fieldErrors.displayName)}
          inputRef={displayNameRef}
          disabled={submitting}
          required={false}
        />
        <AuthPasswordField
          id="password"
          label={t("auth.register.password")}
          value={password}
          onValueChange={(value) => updateField("password", value)}
          autoComplete="new-password"
          hint={t("auth.register.passwordHint")}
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
          <span>{submitting ? t("auth.register.submitting") : t("auth.register.submit")}</span>
        </button>
      </form>
    </AuthPageFrame>
  );
}
