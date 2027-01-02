import { QueryClientContext } from "@tanstack/react-query";
import { FormEvent, useContext, useEffect, useRef, useState } from "react";
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { isDesktopClient } from "../../desktop/desktop-context";
import { DesktopServerBar, DesktopSoloSwitchFooterLink } from "../../desktop/desktop-server-bar";
import type { OAuthProviderName } from "@nano/product-contracts/im-identity-http";

import { getCurrentLanguage, useTranslation } from "../../i18n";
import { createConversation } from "../chat/chat-api";
import { colorForAgentSeed, foregroundForAvatar } from "../chat/components/avatar";
import { AuthApiError, oauthStartUrl, previewInvite, sendEmailCode } from "./auth-api";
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
import { accountEnabled, useAuthStore } from "./auth-store";
import { safeReturnPath } from "./membership-page";
import { OAuthButtons } from "./oauth-buttons";
import { OptionalRegisterInviteField, useOptionalRegisterInvite } from "./optional-invite-field";
import { DEFAULT_AUTH_CONFIG, effectiveAdmissionMode, invalidateAuthConfig, useAuthConfig } from "./use-auth-config";
import { useAuthCooldown } from "./use-auth-cooldown";
import { resolveOAuthClientMode, useDesktopOAuthFlow } from "./use-desktop-oauth-flow";

import "./team-join.css";

type RegistrationField = "username" | "email" | "emailCode" | "displayName" | "password";
type RegistrationStep = "email" | "details";

export function RegisterPage() {
  const { t } = useTranslation();
  const queryClient = useContext(QueryClientContext);
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const state = location.state as { from?: string; oauthError?: string } | null;
  const from = safeReturnPath(state?.from);
  const inviteCode = (searchParams.get("invite") ?? "").trim();
  const sharedAgentId = (searchParams.get("agent") ?? "").trim();

  const cooldown = useAuthCooldown();
  const codeCooldown = useAuthCooldown();
  const codeRateLimit = useAuthCooldown();
  const { config: loadedConfig, loading: configLoading, error: configError, retry: retryConfig } = useAuthConfig(true, true);
  const config = loadedConfig ?? DEFAULT_AUTH_CONFIG;
  const oauthMode = resolveOAuthClientMode(config.oauth_providers, config.desktop_oauth_supported);
  const desktopOAuth = useDesktopOAuthFlow();

  const [step, setStep] = useState<RegistrationStep>("email");
  const [lastSentEmail, setLastSentEmail] = useState<string>("");
  const [invitePreview, setInvitePreview] = useState<({ code: string; agentId: string } & Awaited<ReturnType<typeof previewInvite>>) | null>(null);
  const [inviteError, setInviteError] = useState(false);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  useEffect(() => {
    if (!inviteCode) return;
    let active = true;
    setInviteError(false);
    void previewInvite(inviteCode, sharedAgentId || undefined).then(result => {
      if (active) setInvitePreview({ code: inviteCode, agentId: sharedAgentId, ...result });
    }).catch(() => { if (active) setInviteError(true); });
    return () => { active = false; };
  }, [inviteCode, sharedAgentId, previewAttempt]);
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors<RegistrationField>>({});
  const [formError, setFormError] = useState<AuthFeedbackCode | null>(
    state?.oauthError ? oauthErrorToFeedbackCode(state.oauthError) : null,
  );
  const [sendingCode, setSendingCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [responseErrorField, setResponseErrorField] = useState<RegistrationField | null>(null);

  const usernameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const emailCodeRef = useRef<HTMLInputElement>(null);
  const displayNameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const emailRequired = config.email_verification_required;
  const invited = searchParams.has("invite");
  const admissionMode = effectiveAdmissionMode(config);
  const openInstant = !invited && admissionMode === "open_instant";
  const capacityFallback = !invited && Boolean(config.open_join_capacity_reached);

  const optionalInvite = useOptionalRegisterInvite({
    invited,
    onInputEdit: () => setFormError(null),
  });

  const validOptionalInvite = optionalInvite.validPreview;
  const effectiveInviteCode = invited ? inviteCode : (validOptionalInvite?.code ?? "");
  const previewMatchesRequest = invitePreview?.code === inviteCode && invitePreview?.agentId === sharedAgentId;
  const previewAgent = invited
    ? (previewMatchesRequest && invitePreview?.valid ? invitePreview.agent : undefined)
    : validOptionalInvite?.agent;
  const teamName =
    (invited && previewMatchesRequest ? invitePreview?.team_name : undefined) ||
    validOptionalInvite?.team_name ||
    config.team_name;
  const directJoinReady = invited || Boolean(validOptionalInvite) || openInstant;
  const joiningTitle = t(
    invited
      ? "teamJoin.invitedTitle"
      : openInstant
        ? "teamJoin.openInstantTitle"
        : "teamJoin.applicationTitle",
    { name: teamName },
  );
  const joiningSubtitle = invited
    ? t("teamJoin.invitedSubtitle")
    : validOptionalInvite
      ? t("teamJoin.invitedSubtitle")
      : openInstant
        ? (config.team_welcome_note?.trim() || t("teamJoin.openInstantSubtitle"))
        : capacityFallback
          ? t("teamJoin.capacityFallbackSubtitle", { name: teamName })
          : t("teamJoin.applicationSubtitle");
  const inEmailDetailsStep = emailRequired && step === "details";

  function feedback(code?: AuthFeedbackCode) {
    return code ? t(`auth.feedback.${code}`) : undefined;
  }

  function updateField(field: RegistrationField, value: string) {
    if (field === "username") setUsername(value);
    else if (field === "email") setEmail(value);
    else if (field === "emailCode") setEmailCode(value);
    else if (field === "displayName") setDisplayName(value);
    else setPassword(value);
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
    setFormError(null);
  }

  function focusField(field: RegistrationField) {
    ({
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
  }, [responseErrorField, submitting, step]);

  useEffect(() => {
    if (inEmailDetailsStep && !responseErrorField) {
      emailCodeRef.current?.focus();
    }
  }, [inEmailDetailsStep]);

  async function handleOAuth(provider: OAuthProviderName) {
    if (oauthMode === "none" || oauthMode === "desktop_unsupported") return;
    const inviteResolution = await resolveInviteCodeForSubmission();
    if (!inviteResolution.ok) return;
    const resolvedAgent = invited ? previewAgent : (inviteResolution.agent ?? previewAgent);
    const oauthReturnTo = !from.startsWith("/bind/confirm") && resolvedAgent
      ? `/chat?openAgent=${encodeURIComponent(resolvedAgent.agent_id)}`
      : from;
    const resolvedInviteCode = inviteResolution.code.trim() || undefined;
    if (oauthMode === "desktop_relay") {
      setFormError(null);
      await desktopOAuth.startLogin({
        provider,
        returnTo: oauthReturnTo,
        inviteCode: resolvedInviteCode,
        locale: getCurrentLanguage(),
      });
      return;
    }
    window.location.assign(
      oauthStartUrl(provider, {
        returnTo: oauthReturnTo,
        inviteCode: resolvedInviteCode,
        locale: getCurrentLanguage(),
      }),
    );
  }

  /** Resolve either the URL invite code or the optional inline invite input before submission. */
  async function resolveInviteCodeForSubmission() {
    if (invited) return { ok: true as const, code: inviteCode.trim(), agent: previewAgent };
    return optionalInvite.resolveForSubmission();
  }

  async function requestEmailCode(advanceStep: boolean) {
    if (sendingCode || codeRateLimit.remaining > 0) return;
    const trimmedEmail = email.trim();
    const normalizedEmail = trimmedEmail.toLowerCase();
    const errors: FieldErrors<RegistrationField> = {};
    if (!trimmedEmail) errors.email = "emailRequired";
    else if (!isValidEmail(trimmedEmail)) errors.email = "emailInvalid";
    if (Object.keys(errors).length > 0) {
      setFieldErrors((prev) => ({ ...prev, ...errors }));
      focusField("email");
      return;
    }

    const inviteResolution = await resolveInviteCodeForSubmission();
    if (!inviteResolution.ok) return;
    const resolvedInviteCode = inviteResolution.code;

    // Reuse an already-sent active code when the user goes back and continues with the same email.
    if (normalizedEmail === lastSentEmail && codeCooldown.remaining > 0) {
      if (advanceStep) {
        setFieldErrors({});
        setFormError(null);
        setStep("details");
      }
      return;
    }

    setSendingCode(true);
    setFieldErrors({});
    setFormError(null);
    try {
      const res = await sendEmailCode({
        purpose: "register",
        email: trimmedEmail,
        invite_code: resolvedInviteCode || undefined,
        locale: getCurrentLanguage(),
      });
      if (lastSentEmail && lastSentEmail !== normalizedEmail) {
        setEmailCode("");
      }
      setLastSentEmail(normalizedEmail);
      codeCooldown.start(res.cooldown_seconds || 60);
      if (advanceStep) {
        setStep("details");
      } else {
        emailCodeRef.current?.focus();
      }
    } catch (error) {
      if (error instanceof AuthApiError && error.code === "invite_required") {
        invalidateAuthConfig();navigate("/join", {replace:true});return;
      }
      if (error instanceof AuthApiError && ["invite_invalid", "invite_code_invalid"].includes(error.code ?? "")) {
        if (!invited && optionalInvite.raw.trim()) {
          if (step === "details") setStep("email");
          optionalInvite.markInvalidFromServer(true);
          return;
        }
        navigate("/join?reason=invalid", {replace:true});
        return;
      }
      if (error instanceof AuthApiError && error.status === 429) {
        setLastSentEmail("");
        codeRateLimit.start(error.retryAfter || 60);
        return;
      }
      const mapped = registrationFeedbackForApiError(error);
      if (mapped && mapped.field !== "inviteCode") {
        if (mapped.field === "email") {
          setStep("email");
        }
        setFieldErrors((prev) => ({ ...prev, [mapped.field]: mapped.code }));
        setResponseErrorField(mapped.field);
      } else if (error instanceof AuthApiError && error.code === "registration_closed") {
        setFormError("registrationClosed");
      } else {
        setFormError("serviceUnavailable");
      }
    } finally {
      setSendingCode(false);
    }
  }

  function handleContinueEmail(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void requestEmailCode(true);
  }

  function handleChangeEmail() {
    if (submitting || sendingCode) return;
    setStep("email");
    setFieldErrors({});
    setFormError(null);
    setResponseErrorField("email");
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting || cooldown.remaining > 0) return;

    const inviteResolution = await resolveInviteCodeForSubmission();
    if (!inviteResolution.ok) return;
    const resolvedOptionalCode = inviteResolution.code;

    const errors = validateRegistration({
      username,
      email,
      emailCode,
      inviteCode: resolvedOptionalCode,
      displayName,
      password,
      emailRequired,
      inviteRequired: false,
    });
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      if (emailRequired && errors.email) {
        setStep("email");
        setResponseErrorField("email");
        return;
      }
      const order: RegistrationField[] = ["email", "emailCode", "username", "displayName", "password"];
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
        ...(resolvedOptionalCode ? { invite_code: resolvedOptionalCode } : {}),
        password,
        locale: getCurrentLanguage(),
      });
      // Desktop offers chat and local setup together once the account is active.
      const destination = config.solo_mode || isDesktopClient() ? "/chat" : "/onboarding";
      const activeAccount = accountEnabled(useAuthStore.getState().user);
      if (!activeAccount) {
        navigate("/membership", {
          replace: true,
          state: { from, ...(openInstant ? { openJoinFilled: true } : {}) },
        });
      } else if (from.startsWith("/bind/confirm")) {
        navigate(from, { replace: true, state: { from } });
      } else if (previewAgent) {
        try {
          const chat = await createConversation({
            type: "direct",
            title: previewAgent.display_name || previewAgent.agent_id,
            participants: [{ type: "agent", id: previewAgent.agent_id }],
          });
          await queryClient?.invalidateQueries({ queryKey: ["chat", "conversations"] });
          navigate(`/chat/${encodeURIComponent(chat.id)}`, { replace: true });
        } catch {
          navigate(destination, { replace: true, state: { from } });
        }
      } else {
        navigate(destination, { replace: true, state: { from } });
      }
    } catch (error) {
      if (error instanceof AuthApiError && error.code === "invite_required") {
        invalidateAuthConfig();navigate("/join", {replace:true});return;
      }
      if (error instanceof AuthApiError && ["invite_invalid", "invite_code_invalid"].includes(error.code ?? "")) {
        if (!invited && optionalInvite.raw.trim()) {
          optionalInvite.markInvalidFromServer(false);
          return;
        }
        navigate("/join?reason=invalid", {replace:true});
        return;
      }
      if (error instanceof AuthApiError && error.status === 429) {
        cooldown.start(error.retryAfter);
        return;
      }
      const fieldFeedback = registrationFeedbackForApiError(error);
      if (fieldFeedback && fieldFeedback.field !== "inviteCode") {
        if (emailRequired && (fieldFeedback.field === "email")) {
          setStep("email");
        }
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
      <div className="im-auth-footer-primary">
        <span>{t("auth.register.haveAccount")}</span>
        <Link
          className="im-auth-link"
          aria-disabled={submitting || sendingCode}
          tabIndex={submitting || sendingCode ? -1 : undefined}
          onClick={(event) => (submitting || sendingCode) && event.preventDefault()}
          to="/login"
          state={{ from }}
        >
          {t("auth.register.loginLink")}
        </Link>
      </div>
      {!invited && <DesktopSoloSwitchFooterLink disabled={submitting || sendingCode} />}
      {invited && <DesktopServerBar teamName={teamName || undefined} />}
    </>
  );

  if (loadedConfig?.setup_required && !configLoading) {
    return <Navigate to="/setup" replace />;
  }

  if (invited && !inviteCode) return <Navigate to="/join?reason=invalid" replace />;

  const checkingRedirectPolicy = configLoading && (config.setup_required || (!invited && !config.public_application_enabled));
  if (!loadedConfig || checkingRedirectPolicy || (invited && !previewMatchesRequest)) {
    return <AuthPageFrame intent="register" title={t("teamJoin.loadingTitle")} subtitle={t("teamJoin.loadingHint")} footer={footer}>
      {!invited && <DesktopServerBar />}
      {(configError || inviteError) ? <div className="im-auth-form"><AuthAlert>{t("auth.login.configError")}</AuthAlert><button type="button" className="im-auth-submit" onClick={() => {void retryConfig();setPreviewAttempt(value=>value+1);}}>{t("auth.common.retry")}</button></div> : <p role="status">{t("common.loading")}</p>}
    </AuthPageFrame>;
  }
  if (invited && !invitePreview?.valid) return <Navigate to="/join?reason=invalid" replace />;
  if (!invited && !config.public_application_enabled) return <Navigate to="/join" replace />;
  const inviter = invitePreview?.inviter_display_name;
  const agentMarkBg = previewAgent ? colorForAgentSeed(previewAgent.display_name) : undefined;
  const agentMarkFg = agentMarkBg ? foregroundForAvatar(agentMarkBg) : undefined;
  const zh = getCurrentLanguage() === "zh";
  const invitationBanner = invited ? (
    previewAgent ? (
      <div className="im-auth-admin-notice team-join-invite-banner team-join-invite-banner--agent">
        <div className="team-join-invite-meta">
          <span>
            {inviter
              ? (zh ? `${inviter} 邀请你加入「${teamName}」` : `${inviter} invited you to join ${teamName}`)
              : t("teamJoin.invitationBanner", { name: teamName })}
          </span>
          <span className="team-join-agent-chip">
            {zh ? "注册后直达对话" : "Direct chat on join"}
          </span>
        </div>
        <div className="team-join-agent-body" data-testid="register-shared-agent-preview">
          <span
            className="team-join-mark team-join-mark--agent"
            aria-hidden="true"
            style={agentMarkBg ? { background: agentMarkBg, color: agentMarkFg } : undefined}
          >
            {Array.from(previewAgent.display_name).slice(0, 1).join("")}
          </span>
          <div>
            <strong>{previewAgent.display_name}</strong>
            {previewAgent.signature && <small>{previewAgent.signature}</small>}
          </div>
        </div>
      </div>
    ) : (
      <div className="im-auth-admin-notice team-join-invite-banner">
        <span className="team-join-mark" aria-hidden="true">{Array.from(teamName).slice(0, 2).join("")}</span>
        <div>
          <strong>{t("teamJoin.invitationBanner", { name: teamName })}</strong>
          {inviter && <small>{t("teamJoin.inviter", { name: inviter })}</small>}
        </div>
      </div>
    )
  ) : <DesktopServerBar teamName={teamName || undefined} />;

  const optionalInviteControl = !invited ? (
    <OptionalRegisterInviteField
      controller={optionalInvite}
      openInstant={openInstant}
      disabled={submitting || sendingCode}
    />
  ) : null;

  const submitLabelKey = invited
    ? "teamJoin.join"
    : directJoinReady
      ? "teamJoin.registerAndJoin"
      : "teamJoin.apply";

  if (emailRequired && !inEmailDetailsStep) {
    return (
      <AuthPageFrame
        intent="register"
        title={joiningTitle}
        subtitle={joiningSubtitle}
        footer={footer}
      >
        {invitationBanner}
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
          mode="register"
          disabled={sendingCode || optionalInvite.busy || Boolean(optionalInvite.crossTarget)}
          onSelect={(provider) => void handleOAuth(provider)}
          unsupportedMessage={oauthMode === "desktop_unsupported" ? t("auth.oauth.desktopUnsupported") : undefined}
          pendingProvider={desktopOAuth.pending?.provider ?? null}
          pendingBusy={Boolean(desktopOAuth.startingProvider)}
          pendingError={desktopOAuth.error}
          onReopen={desktopOAuth.reopen}
          onCancel={desktopOAuth.cancel}
        />
        <form
          className="im-auth-form"
          onSubmit={handleContinueEmail}
          noValidate
          aria-describedby={formError || codeRateLimit.remaining > 0 ? "auth-feedback" : undefined}
        >
          <AuthTextField
            id="email"
            label={t("auth.register.email")}
            value={email}
            onValueChange={(value) => updateField("email", value)}
            autoComplete="email"
            inputMode="email"
            error={feedback(fieldErrors.email)}
            inputRef={emailRef}
            disabled={sendingCode}
          />
          {optionalInviteControl}
          {codeRateLimit.remaining > 0 && (
            <AuthAlert id="auth-feedback">{t("company.cooldown", { seconds: codeRateLimit.remaining })}</AuthAlert>
          )}
          {formError && <AuthAlert id="auth-feedback">{feedback(formError)}</AuthAlert>}
          {!optionalInvite.crossTarget && (
            <button type="submit" className="im-auth-submit" disabled={sendingCode || codeRateLimit.remaining > 0 || optionalInvite.busy}>
              <span>{sendingCode ? t("auth.register.sendingCode") : t("auth.register.continueEmail")}</span>
            </button>
          )}
        </form>
      </AuthPageFrame>
    );
  }

  const step2Subtitle = (
    <span role="status">
      {t("auth.register.verifySubtitlePrefix")}
      <strong className="im-auth-inline-email">{email.trim()}</strong>
      {t("auth.register.verifySubtitleSuffix")}{" "}
      <button
        type="button"
        className="im-auth-inline-link"
        disabled={submitting || sendingCode}
        onClick={handleChangeEmail}
      >
        {t("auth.register.changeEmail")}
      </button>
    </span>
  );

  const normalizedCurrentEmail = email.trim().toLowerCase();
  const resendWait = Math.max(
    codeRateLimit.remaining,
    normalizedCurrentEmail === lastSentEmail ? codeCooldown.remaining : 0,
  );
  const step2Cooldown = Math.max(cooldown.remaining, codeRateLimit.remaining);

  return (
    <AuthPageFrame
      intent="register"
      title={joiningTitle}
      subtitle={inEmailDetailsStep ? step2Subtitle : joiningSubtitle}
      footer={footer}
    >
      {invitationBanner}
      {configError && (
        <div className="im-auth-config-retry">
          <AuthAlert>{t("auth.login.configError")}</AuthAlert>
          <button type="button" className="im-auth-inline-btn" onClick={() => void retryConfig()}>
            {t("auth.common.retry")}
          </button>
        </div>
      )}
      {!inEmailDetailsStep && (
        <OAuthButtons
          providers={oauthMode === "none" ? [] : config.oauth_providers}
          mode="register"
          disabled={submitting || optionalInvite.busy || Boolean(optionalInvite.crossTarget)}
          onSelect={(provider) => void handleOAuth(provider)}
          unsupportedMessage={oauthMode === "desktop_unsupported" ? t("auth.oauth.desktopUnsupported") : undefined}
          pendingProvider={desktopOAuth.pending?.provider ?? null}
          pendingBusy={Boolean(desktopOAuth.startingProvider)}
          pendingError={desktopOAuth.error}
          onReopen={desktopOAuth.reopen}
          onCancel={desktopOAuth.cancel}
        />
      )}
      <form
        className="im-auth-form"
        onSubmit={handleSubmit}
        noValidate
        aria-describedby={step2Cooldown > 0 || formError ? "auth-feedback" : undefined}
      >
        {inEmailDetailsStep ? (
          <AuthTextField
            id="emailCode"
            label={t("auth.register.emailCode")}
            labelAction={
              <button
                type="button"
                className="im-auth-resend-link"
                disabled={submitting || sendingCode || resendWait > 0}
                onClick={() => void requestEmailCode(false)}
              >
                {resendWait > 0
                  ? t("auth.register.resendIn", { seconds: resendWait })
                  : t("auth.register.resendCode")}
              </button>
            }
            value={emailCode}
            onValueChange={(value) => updateField("emailCode", value)}
            autoComplete="one-time-code"
            inputMode="numeric"
            placeholder={t("auth.register.emailCodePlaceholder")}
            error={feedback(fieldErrors.emailCode)}
            inputRef={emailCodeRef}
            disabled={submitting}
          />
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
        {optionalInviteControl}
        {step2Cooldown > 0 && (
          <AuthAlert id="auth-feedback">{t("company.cooldown", { seconds: step2Cooldown })}</AuthAlert>
        )}
        {formError && <AuthAlert id="auth-feedback">{feedback(formError)}</AuthAlert>}
        {!optionalInvite.crossTarget && (
          <button type="submit" className="im-auth-submit" disabled={submitting || cooldown.remaining > 0 || optionalInvite.busy}>
            <span>{submitting ? t("auth.register.submitting") : t(submitLabelKey)}</span>
          </button>
        )}
      </form>
    </AuthPageFrame>
  );
}
