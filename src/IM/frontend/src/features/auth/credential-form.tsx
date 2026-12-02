import { createRef, type FormEvent, type ReactNode, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";

import { DesktopServerBar } from "../../desktop/desktop-server-bar";
import { useTranslation } from "../../i18n";
import { AuthApiError } from "./auth-api";
import { AuthPasswordField, AuthTextField } from "./auth-form-fields";
import { type AuthFeedbackCode, type FieldErrors, registrationFeedbackForApiError, validateLogin, validateRegistration } from "./auth-form-feedback";
import { AuthAlert, AuthPageFrame } from "./auth-page-frame";
import { useAuthCooldown } from "./use-auth-cooldown";

type Intent = "login" | "register";
type Values = { username: string; displayName: string; password: string };
type Field = keyof Values;
const fields = ["username", "displayName", "password"] as const;

export function useCredentialForm(intent: Intent, authenticate: (values: Values) => Promise<void>) {
  const cooldown = useAuthCooldown();
  const [values, setValues] = useState<Values>({username: "", displayName: "", password: ""});
  const [errors, setErrors] = useState<FieldErrors<Field>>({});
  const [formError, setFormError] = useState<AuthFeedbackCode | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [responseErrorField, setResponseErrorField] = useState<Field | null>(null);
  const refs = useMemo(() => ({
    username: createRef<HTMLInputElement>(),
    displayName: createRef<HTMLInputElement>(),
    password: createRef<HTMLInputElement>(),
  }), []);

  useEffect(() => {
    if (!submitting && responseErrorField) {
      refs[responseErrorField].current?.focus();
      setResponseErrorField(null);
    }
  }, [refs, responseErrorField, submitting]);

  function updateField(field: Field, value: string) {
    setValues(current => ({...current, [field]: value}));
    setErrors(current => ({...current, [field]: undefined}));
    setFormError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || cooldown.remaining > 0) return;
    const errors: FieldErrors<Field> = intent === "login" ? validateLogin(values) : validateRegistration(values);
    const first = fields.find(field => errors[field]);
    if (first) {
      setErrors(errors);
      refs[first].current?.focus();
      return;
    }
    setErrors({});
    setFormError(null);
    setSubmitting(true);
    try {
      await authenticate(values);
    } catch (error) {
      if (error instanceof AuthApiError && error.status === 429) {
        cooldown.start(error.retryAfter);
      } else if (intent === "login") {
        setFormError(error instanceof AuthApiError && error.status === 401 ? "invalidCredentials" : "serviceUnavailable");
      } else {
        const failure = registrationFeedbackForApiError(error);
        if (failure && (failure.field === "username" || failure.field === "displayName" || failure.field === "password")) {
          setErrors({[failure.field]: failure.code});
          setResponseErrorField(failure.field);
        } else if (failure) {
          setFormError(failure.code);
        } else setFormError("serviceUnavailable");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return {
    intent, values, errors, refs, updateField, submitting, remaining: cooldown.remaining,
    formError, setFormError, handleSubmit,
  };
}

export function CredentialForm({form, from, recovery}: {
  form: ReturnType<typeof useCredentialForm>;
  from: string;
  recovery?: ReactNode;
}) {
  const { t } = useTranslation();
  const {intent, submitting, remaining, formError} = form;
  const register = intent === "register";
  function input(field: Field) {
    const error = form.errors[field];
    return {
      id: field,
      label: t(`auth.${intent}.${field}`),
      value: form.values[field],
      onValueChange: (value: string) => form.updateField(field, value),
      error: error ? t(`auth.feedback.${error}`) : undefined,
      inputRef: form.refs[field],
      disabled: submitting,
    };
  }
  const footer = recovery ? null : <>
    <span>{t(register ? "auth.register.haveAccount" : "auth.login.noAccount")}</span>
    <Link className="im-auth-link" aria-disabled={submitting} tabIndex={submitting ? -1 : undefined}
      onClick={event => submitting && event.preventDefault()} to={register ? "/login" : "/register"} state={{from}}>
      {t(register ? "auth.register.loginLink" : "auth.login.registerLink")}
    </Link>
  </>;
  return <AuthPageFrame
    intent={intent}
    title={t(`auth.${intent}.title`)}
    subtitle={t(`auth.${intent}.subtitle`)}
    footer={footer}
  >
    <DesktopServerBar />
    {recovery ?? <form
      className="im-auth-form"
      onSubmit={form.handleSubmit}
      noValidate
      aria-describedby={remaining > 0 || formError ? "auth-feedback" : undefined}
    >
      <AuthTextField {...input("username")} autoComplete="username" />
      {register && <AuthTextField {...input("displayName")} optionalLabel={t("auth.common.optional")}
        autoComplete="name" hint={t("auth.register.displayHint")} required={false} />}
      <AuthPasswordField {...input("password")} autoComplete={register ? "new-password" : "current-password"}
        hint={register ? t("auth.register.passwordHint") : undefined}
        showLabel={t("auth.common.showPassword")} hideLabel={t("auth.common.hidePassword")} />
      {remaining > 0 && <AuthAlert id="auth-feedback">{t("company.cooldown", {seconds: remaining})}</AuthAlert>}
      {formError && <AuthAlert id="auth-feedback">{t(`auth.feedback.${formError}`)}</AuthAlert>}
      <button type="submit" className="im-auth-submit" disabled={submitting || remaining > 0}>
        <span>{t(`auth.${intent}.${submitting ? "submitting" : "submit"}`)}</span>
      </button>
    </form>}
  </AuthPageFrame>;
}
