import { FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";

import { useTranslation } from "../../i18n";
import { AuthApiError, confirmResetLink, inspectResetLink } from "./auth-api";
import { AuthPasswordField } from "./auth-form-fields";
import { AuthFeedbackCode, validateNewPassword } from "./auth-form-feedback";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { useAuthStore } from "./auth-store";

function extractHashToken(): string {
  const hash = window.location.hash.replace(/^#/, "");
  const params = new URLSearchParams(hash);
  return (params.get("token") ?? "").trim();
}

export function ResetPasswordPage() {
  const { t } = useTranslation();
  const [token] = useState<string>(() => extractHashToken());
  const [status, setStatus] = useState<"loading" | "valid" | "invalid" | "done">(token ? "loading" : "invalid");
  const [target, setTarget] = useState<{ username: string; display_name: string } | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [passwordError, setPasswordError] = useState<AuthFeedbackCode | undefined>();
  const [formError, setFormError] = useState<AuthFeedbackCode | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    inspectResetLink(token)
      .then((res) => {
        if (!active) return;
        setTarget({ username: res.username, display_name: res.display_name });
        setStatus("valid");
      })
      .catch(() => {
        if (!active) return;
        setStatus("invalid");
      });
    return () => {
      active = false;
    };
  }, [token]);

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (submitting) return;
    const err = validateNewPassword(newPassword);
    if (err) {
      setPasswordError(err);
      passwordRef.current?.focus();
      return;
    }
    setPasswordError(undefined);
    setFormError(null);
    setSubmitting(true);
    try {
      await confirmResetLink(token, newPassword);
      useAuthStore.getState().clear();
      setStatus("done");
    } catch (error) {
      if (error instanceof AuthApiError && (error.status === 410 || error.code === "reset_link_invalid")) {
        setStatus("invalid");
      } else {
        setFormError("serviceUnavailable");
      }
    } finally {
      setSubmitting(false);
    }
  }

  const footer = (
    <Link className="im-auth-link" to="/login">
      {t("auth.common.backToLogin")}
    </Link>
  );

  return (
    <AuthPageFrame
      intent="login"
      title={t("auth.resetLink.title")}
      subtitle={t("auth.resetLink.subtitle")}
      footer={status === "invalid" || status === "done" ? null : footer}
    >
      {status === "loading" && (
        <p role="status" className="crew-account-restoring">
          {t("auth.resetLink.checking")}
        </p>
      )}
      {status === "invalid" && (
        <div className="crew-account-recovery">
          <AuthAlert>{t("auth.feedback.resetLinkInvalid")}</AuthAlert>
          <Link className="im-auth-submit im-auth-submit-link" to="/login">
            {t("auth.common.backToLogin")}
          </Link>
        </div>
      )}
      {status === "done" && (
        <div className="crew-account-recovery">
          <p role="status" className="im-auth-status">
            {t("auth.resetLink.success")}
          </p>
          <Link className="im-auth-submit im-auth-submit-link" to="/login">
            {t("auth.common.backToLogin")}
          </Link>
        </div>
      )}
      {status === "valid" && target && (
        <form className="im-auth-form" onSubmit={handleSubmit} noValidate>
          <p className="im-auth-status">
            {t("auth.resetLink.targetAccount", { name: target.display_name, username: target.username })}
          </p>
          <AuthPasswordField
            id="reset-new-password"
            label={t("auth.resetLink.newPassword")}
            value={newPassword}
            onValueChange={(value) => {
              setNewPassword(value);
              setPasswordError(undefined);
              setFormError(null);
            }}
            autoComplete="new-password"
            hint={t("auth.register.passwordHint")}
            error={passwordError ? t(`auth.feedback.${passwordError}`) : undefined}
            inputRef={passwordRef}
            disabled={submitting}
            showLabel={t("auth.common.showPassword")}
            hideLabel={t("auth.common.hidePassword")}
          />
          {formError && <AuthAlert>{t(`auth.feedback.${formError}`)}</AuthAlert>}
          <button type="submit" className="im-auth-submit" disabled={submitting}>
            <span>{submitting ? t("auth.resetLink.submitting") : t("auth.resetLink.submit")}</span>
          </button>
        </form>
      )}
    </AuthPageFrame>
  );
}
