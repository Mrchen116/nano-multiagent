import { FormEvent, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";

import { getCurrentLanguage, useTranslation } from "../../i18n";
import { AuthApiError, confirmPasswordReset, sendEmailCode } from "./auth-api";
import { AuthPasswordField, AuthTextField } from "./auth-form-fields";
import { AuthFeedbackCode, isValidEmail, validateNewPassword } from "./auth-form-feedback";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { safeReturnPath } from "./membership-page";
import { DEFAULT_AUTH_CONFIG, useAuthConfig } from "./use-auth-config";
import { useAuthCooldown } from "./use-auth-cooldown";

export function ForgotPasswordPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const from = safeReturnPath((location.state as { from?: string } | null)?.from);
  const { config: loadedConfig, loading: configLoading, error: configError, retry: retryConfig } = useAuthConfig();
  const config = loadedConfig ?? DEFAULT_AUTH_CONFIG;
  const codeCooldown = useAuthCooldown();

  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [step, setStep] = useState<"request" | "confirm" | "done">("request");
  const [emailError, setEmailError] = useState<AuthFeedbackCode | undefined>();
  const [codeError, setCodeError] = useState<AuthFeedbackCode | undefined>();
  const [passwordError, setPasswordError] = useState<AuthFeedbackCode | undefined>();
  const [formError, setFormError] = useState<AuthFeedbackCode | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const emailRef = useRef<HTMLInputElement>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  function feedback(fb?: AuthFeedbackCode) {
    return fb ? t(`auth.feedback.${fb}`) : undefined;
  }

  async function handleRequestCode(event?: FormEvent) {
    event?.preventDefault();
    if (submitting || codeCooldown.remaining > 0) return;
    if (!email.trim()) {
      setEmailError("emailRequired");
      emailRef.current?.focus();
      return;
    }
    if (!isValidEmail(email)) {
      setEmailError("emailInvalid");
      emailRef.current?.focus();
      return;
    }
    setEmailError(undefined);
    setFormError(null);
    setSubmitting(true);
    try {
      const res = await sendEmailCode({
        purpose: "password_reset",
        email: email.trim(),
        locale: getCurrentLanguage(),
      });
      codeCooldown.start(res.cooldown_seconds || 60);
      setStep("confirm");
    } catch (error) {
      if (error instanceof AuthApiError && error.status === 429) {
        codeCooldown.start(error.retryAfter || 60);
      } else {
        setFormError("serviceUnavailable");
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirm(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const nextCodeErr = code.trim() ? undefined : "emailCodeRequired";
    const nextPwErr = validateNewPassword(newPassword);
    if (nextCodeErr || nextPwErr) {
      setCodeError(nextCodeErr);
      setPasswordError(nextPwErr);
      (nextCodeErr ? codeRef : passwordRef).current?.focus();
      return;
    }
    setCodeError(undefined);
    setPasswordError(undefined);
    setFormError(null);
    setSubmitting(true);
    try {
      await confirmPasswordReset({
        email: email.trim(),
        code: code.trim(),
        new_password: newPassword,
      });
      setStep("done");
    } catch (error) {
      if (error instanceof AuthApiError && error.code === "invalid_email_code") {
        setCodeError("emailCodeInvalid");
        codeRef.current?.focus();
      } else if (error instanceof AuthApiError && error.status === 429) {
        codeCooldown.start(error.retryAfter || 60);
      } else {
        setFormError("serviceUnavailable");
      }
    } finally {
      setSubmitting(false);
    }
  }

  const footer = (
    <Link className="im-auth-link" to="/login" state={{ from }}>
      {t("auth.common.backToLogin")}
    </Link>
  );

  if (configLoading && !loadedConfig) {
    return (
      <AuthPageFrame
        intent="login"
        title={t("auth.forgot.title")}
        subtitle={t("auth.forgot.subtitle")}
        footer={footer}
      >
        <p className="crew-account-restoring" role="status">
          {t("common.loading")}
        </p>
      </AuthPageFrame>
    );
  }

  if (configError && !loadedConfig) {
    return (
      <AuthPageFrame
        intent="login"
        title={t("auth.forgot.title")}
        subtitle={t("auth.forgot.subtitle")}
        footer={footer}
      >
        <div className="im-auth-config-retry">
          <AuthAlert>{t("auth.login.configError")}</AuthAlert>
          <button type="button" className="im-auth-inline-btn" onClick={() => void retryConfig()}>
            {t("auth.common.retry")}
          </button>
        </div>
      </AuthPageFrame>
    );
  }

  if (config.password_reset_mode === "admin") {
    return (
      <AuthPageFrame
        intent="login"
        title={t("auth.forgot.title")}
        subtitle={t("auth.forgot.adminSubtitle")}
        footer={null}
      >
        <div className="crew-account-recovery">
          <p className="im-auth-admin-notice" role="status">
            {t("auth.forgot.adminNotice")}
          </p>
          <Link className="im-auth-submit im-auth-submit-link" to="/login" state={{ from }}>
            {t("auth.common.backToLogin")}
          </Link>
        </div>
      </AuthPageFrame>
    );
  }

  return (
    <AuthPageFrame
      intent="login"
      title={t("auth.forgot.title")}
      subtitle={t("auth.forgot.subtitle")}
      footer={step === "done" ? null : footer}
    >
      {step === "done" ? (
        <div className="crew-account-recovery">
          <p role="status" className="im-auth-status">
            {t("auth.forgot.success")}
          </p>
          <Link className="im-auth-submit im-auth-submit-link" to="/login" state={{ from }}>
            {t("auth.common.backToLogin")}
          </Link>
        </div>
      ) : step === "request" ? (
        <form className="im-auth-form" onSubmit={handleRequestCode} noValidate>
          <AuthTextField
            id="forgot-email"
            label={t("auth.forgot.email")}
            value={email}
            onValueChange={(value) => {
              setEmail(value);
              setEmailError(undefined);
              setFormError(null);
            }}
            autoComplete="email"
            error={feedback(emailError)}
            inputRef={emailRef}
            disabled={submitting}
          />
          {codeCooldown.remaining > 0 && (
            <AuthAlert>{t("company.cooldown", { seconds: codeCooldown.remaining })}</AuthAlert>
          )}
          {formError && <AuthAlert>{feedback(formError)}</AuthAlert>}
          <button type="submit" className="im-auth-submit" disabled={submitting || codeCooldown.remaining > 0}>
            <span>{submitting ? t("auth.forgot.sending") : t("auth.forgot.sendCode")}</span>
          </button>
        </form>
      ) : (
        <form className="im-auth-form" onSubmit={handleConfirm} noValidate>
          <p role="status" className="im-auth-status">
            {t("auth.forgot.sentNotice")}
          </p>
          <div className="im-auth-email-row">
            <AuthTextField
              id="forgot-code"
              label={t("auth.forgot.code")}
              value={code}
              onValueChange={(value) => {
                setCode(value);
                setCodeError(undefined);
                setFormError(null);
              }}
              autoComplete="one-time-code"
              error={feedback(codeError)}
              inputRef={codeRef}
              disabled={submitting}
            />
            <button
              type="button"
              className="im-auth-code-btn"
              disabled={submitting || codeCooldown.remaining > 0}
              onClick={() => void handleRequestCode()}
            >
              {codeCooldown.remaining > 0
                ? t("auth.register.resendIn", { seconds: codeCooldown.remaining })
                : t("auth.register.sendCode")}
            </button>
          </div>
          <AuthPasswordField
            id="forgot-new-password"
            label={t("auth.forgot.newPassword")}
            value={newPassword}
            onValueChange={(value) => {
              setNewPassword(value);
              setPasswordError(undefined);
              setFormError(null);
            }}
            autoComplete="new-password"
            hint={t("auth.register.passwordHint")}
            error={feedback(passwordError)}
            inputRef={passwordRef}
            disabled={submitting}
            showLabel={t("auth.common.showPassword")}
            hideLabel={t("auth.common.hidePassword")}
          />
          {formError && <AuthAlert>{feedback(formError)}</AuthAlert>}
          <button type="submit" className="im-auth-submit" disabled={submitting}>
            <span>{submitting ? t("auth.forgot.submitting") : t("auth.forgot.submit")}</span>
          </button>
        </form>
      )}
    </AuthPageFrame>
  );
}
