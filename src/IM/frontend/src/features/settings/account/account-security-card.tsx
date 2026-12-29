import { FormEvent, useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import type { OAuthProviderName } from "@nano/product-contracts/im-identity-http";

import { getDesktopCapability, isDesktopClient } from "../../../desktop/desktop-context";
import { useDesktopUnsavedForm } from "../../../desktop/use-desktop-unsaved-form";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import {
  AuthApiError,
  confirmBindEmail,
  getAccountSecurity,
  sendBindEmailCode,
  startOAuthLink,
  unlinkOAuth,
} from "../../auth/auth-api";
import { isValidEmail, oauthErrorToFeedbackCode, validateNewPassword } from "../../auth/auth-form-feedback";
import { changeAccountPassword } from "../../auth/auth-session";
import { useAuthCooldown } from "../../auth/use-auth-cooldown";
import { useDesktopOAuthFlow } from "../../auth/use-desktop-oauth-flow";

function providerLabel(provider: OAuthProviderName): string {
  return provider === "google" ? "Google" : "GitHub";
}

/** Independent sign-in & security card rendered outside the profile form on AccountPage. */
export function AccountSecurityCard() {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const emailCooldown = useAuthCooldown();
  const desktopOAuth = useDesktopOAuthFlow();
  const desktopMode = isDesktopClient();

  const securityQuery = useQuery({
    queryKey: ["settings", "account", "security"],
    queryFn: getAccountSecurity,
    retry: false,
  });

  const [banner, setBanner] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [newEmail, setNewEmail] = useState("");
  const [emailCode, setEmailCode] = useState("");
  const [emailSent, setEmailSent] = useState(false);

  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");

  useEffect(() => {
    const linked = searchParams.get("oauth_linked");
    const oauthErr = searchParams.get("oauth_error");
    if (!linked && !oauthErr) return;
    desktopOAuth.clearPending();
    if (linked === "google" || linked === "github") {
      setBanner({
        kind: "success",
        text: t("settings.account.security.oauthLinkedFeedback", { provider: providerLabel(linked) }),
      });
      void client.invalidateQueries({ queryKey: ["settings", "account", "security"] });
    } else if (oauthErr) {
      setBanner({
        kind: "error",
        text: t(`auth.feedback.${oauthErrorToFeedbackCode(oauthErr)}`),
      });
    }
    const next = new URLSearchParams(searchParams);
    next.delete("oauth_linked");
    next.delete("oauth_error");
    next.delete("provider");
    setSearchParams(next, { replace: true });
  }, [client, desktopOAuth.clearPending, searchParams, setSearchParams, t]);

  const sendCodeMutation = useMutation({
    mutationFn: () => sendBindEmailCode({ email: newEmail.trim(), locale: getCurrentLanguage() }),
    onSuccess(res) {
      setEmailSent(true);
      emailCooldown.start(res.cooldown_seconds || 60);
      setBanner({ kind: "success", text: t("auth.register.codeSent") });
    },
    onError(err) {
      if (err instanceof AuthApiError && err.status === 429) {
        emailCooldown.start(err.retryAfter || 60);
        setBanner({ kind: "error", text: t("company.cooldown", { seconds: err.retryAfter || 60 }) });
      } else if (err instanceof AuthApiError && err.code === "email_already_exists") {
        setBanner({ kind: "error", text: t("auth.feedback.emailTaken") });
      } else if (err instanceof AuthApiError && err.code === "invalid_email") {
        setBanner({ kind: "error", text: t("auth.feedback.emailInvalid") });
      } else {
        setBanner({ kind: "error", text: t("auth.feedback.serviceUnavailable") });
      }
    },
  });

  const confirmEmailMutation = useMutation({
    mutationFn: () => confirmBindEmail({ email: newEmail.trim(), code: emailCode.trim() }),
    onSuccess(updated) {
      client.setQueryData(["settings", "account", "security"], updated);
      setShowEmailForm(false);
      setNewEmail("");
      setEmailCode("");
      setEmailSent(false);
      setBanner({ kind: "success", text: t("settings.account.security.emailSaved") });
    },
    onError(err) {
      if (err instanceof AuthApiError && err.code === "invalid_email_code") {
        setBanner({ kind: "error", text: t("auth.feedback.emailCodeInvalid") });
      } else if (err instanceof AuthApiError && err.code === "email_already_exists") {
        setBanner({ kind: "error", text: t("auth.feedback.emailTaken") });
      } else {
        setBanner({ kind: "error", text: t("auth.feedback.serviceUnavailable") });
      }
    },
  });

  const passwordMutation = useMutation({
    mutationFn: () =>
      changeAccountPassword({
        ...(securityQuery.data?.has_password ? { current_password: currentPassword } : {}),
        new_password: newPassword,
      }),
    onSuccess() {
      setShowPasswordForm(false);
      setCurrentPassword("");
      setNewPassword("");
      void client.invalidateQueries({ queryKey: ["settings", "account", "security"] });
      setBanner({ kind: "success", text: t("settings.account.security.passwordSaved") });
    },
    onError(err) {
      if (err instanceof AuthApiError && err.code === "invalid_current_password") {
        setBanner({ kind: "error", text: t("auth.feedback.currentPasswordInvalid") });
      } else if (err instanceof AuthApiError && err.code === "current_password_required") {
        setBanner({ kind: "error", text: t("auth.feedback.currentPasswordRequired") });
      } else {
        setBanner({ kind: "error", text: t("auth.feedback.serviceUnavailable") });
      }
    },
  });

  const unlinkMutation = useMutation({
    mutationFn: (provider: OAuthProviderName) => unlinkOAuth(provider),
    onSuccess(updated, provider) {
      client.setQueryData(["settings", "account", "security"], updated);
      setBanner({
        kind: "success",
        text: t("settings.account.security.oauthUnlinkedFeedback", { provider: providerLabel(provider) }),
      });
    },
    onError(err) {
      if (err instanceof AuthApiError && err.code === "last_auth_method") {
        setBanner({ kind: "error", text: t("auth.feedback.lastAuthMethod") });
      } else {
        setBanner({ kind: "error", text: t("auth.feedback.serviceUnavailable") });
      }
    },
  });

  async function handleStartLink(provider: OAuthProviderName) {
    setBanner(null);
    if (desktopMode) {
      if (!(securityQuery.data?.desktop_oauth_supported === true && getDesktopCapability("externalOAuth") === true)) {
        return;
      }
      await desktopOAuth.startLink({ provider, returnTo: "/settings/account" });
      return;
    }
    try {
      const { authorize_url } = await startOAuthLink(provider, "/settings/account");
      window.location.assign(authorize_url);
    } catch {
      setBanner({ kind: "error", text: t("auth.feedback.serviceUnavailable") });
    }
  }

  function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault();
    setBanner(null);
    if (securityQuery.data?.has_password && !currentPassword) {
      setBanner({ kind: "error", text: t("auth.feedback.currentPasswordRequired") });
      return;
    }
    const pwErr = validateNewPassword(newPassword);
    if (pwErr) {
      setBanner({ kind: "error", text: t(`auth.feedback.${pwErr}`) });
      return;
    }
    passwordMutation.mutate();
  }

  function handleEmailConfirm(event: FormEvent) {
    event.preventDefault();
    setBanner(null);
    if (!isValidEmail(newEmail)) {
      setBanner({ kind: "error", text: t("auth.feedback.emailInvalid") });
      return;
    }
    if (!emailCode.trim()) {
      setBanner({ kind: "error", text: t("auth.feedback.emailCodeRequired") });
      return;
    }
    confirmEmailMutation.mutate();
  }

  const security = securityQuery.data;
  const inlineSecurityFormDirty =
    (showEmailForm && (newEmail.trim().length > 0 || emailCode.trim().length > 0 || emailSent)) ||
    (showPasswordForm && (currentPassword.length > 0 || newPassword.length > 0)) ||
    sendCodeMutation.isPending ||
    confirmEmailMutation.isPending ||
    passwordMutation.isPending;
  useDesktopUnsavedForm(inlineSecurityFormDirty);
  const linkedMap = new Map((security?.oauth_providers ?? []).map((item) => [item.provider, item]));
  const totalMethods = (security?.has_password ? 1 : 0) + (security?.oauth_providers.length ?? 0);
  const desktopLinkSupported =
    !desktopMode ||
    (security?.desktop_oauth_supported === true && getDesktopCapability("externalOAuth") === true);

  return (
    <section className="settings-card settings-section" data-testid="account-security-card">
      <header>
        <h2>{t("settings.account.security.heading")}</h2>
        <p>{t("settings.account.security.subtitle")}</p>
      </header>
      <div className="settings-section-content">
        {banner && (
          <p
            role={banner.kind === "error" ? "alert" : "status"}
            className={banner.kind === "error" ? "settings-error-text" : "settings-success-text"}
          >
            {banner.text}
          </p>
        )}

        {securityQuery.isLoading ? (
          <p role="status">{t("common.loading")}</p>
        ) : securityQuery.isError && !security ? (
          <div className="settings-state">
            <p role="alert">{t("settings.account.security.loadFailed")}</p>
            <button type="button" className="im-btn im-btn-muted" onClick={() => void securityQuery.refetch()}>
              {t("common.retry")}
            </button>
          </div>
        ) : !security ? null : (
          <>
            {securityQuery.isError && (
              <div className="settings-state" role="status">
                <p>{t("settings.account.security.loadFailed")}</p>
                <button type="button" className="im-btn im-btn-muted" onClick={() => void securityQuery.refetch()}>
                  {t("common.retry")}
                </button>
              </div>
            )}
            <div className="settings-row">
              <div>
                <h3>{t("settings.account.security.emailLabel")}</h3>
                <p>
                  {security.email
                    ? `${security.email} · ${t(
                        security.email_verified
                          ? "settings.account.security.emailVerified"
                          : "settings.account.security.emailUnverified",
                      )}`
                    : t("settings.account.security.emailUnlinked")}
                </p>
              </div>
              {security.email_enabled && (
                <button
                  type="button"
                  className="im-btn im-btn-muted"
                  onClick={() => {
                    setShowEmailForm((v) => !v);
                    setBanner(null);
                  }}
                >
                  {t(
                    security.email
                      ? "settings.account.security.changeEmail"
                      : "settings.account.security.bindEmail",
                  )}
                </button>
              )}
            </div>

            {showEmailForm && security.email_enabled && (
              <form className="grid gap-3 rounded-[10px] border border-im-border p-4" onSubmit={handleEmailConfirm}>
                <div className="flex flex-wrap items-end gap-2">
                  <div className="min-w-[200px] flex-1">
                    <label className="settings-field" htmlFor="security-new-email">
                      {t("settings.account.security.newEmail")}
                    </label>
                    <input
                      id="security-new-email"
                      className="im-input w-full"
                      type="email"
                      value={newEmail}
                      onChange={(e) => setNewEmail(e.target.value)}
                      disabled={sendCodeMutation.isPending || confirmEmailMutation.isPending}
                    />
                  </div>
                  <button
                    type="button"
                    className="im-btn im-btn-muted"
                    disabled={sendCodeMutation.isPending || emailCooldown.remaining > 0 || !isValidEmail(newEmail)}
                    onClick={() => sendCodeMutation.mutate()}
                  >
                    {emailCooldown.remaining > 0
                      ? t("auth.register.resendIn", { seconds: emailCooldown.remaining })
                      : t("auth.register.sendCode")}
                  </button>
                </div>
                {emailSent && (
                  <div>
                    <label className="settings-field" htmlFor="security-email-code">
                      {t("auth.register.emailCode")}
                    </label>
                    <input
                      id="security-email-code"
                      className="im-input w-full"
                      value={emailCode}
                      onChange={(e) => setEmailCode(e.target.value)}
                      disabled={confirmEmailMutation.isPending}
                    />
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="im-btn im-btn-muted"
                    onClick={() => setShowEmailForm(false)}
                  >
                    {t("company.cancel")}
                  </button>
                  <button
                    type="submit"
                    className="im-btn im-btn-primary"
                    disabled={confirmEmailMutation.isPending || !emailCode.trim()}
                  >
                    {t("company.confirm")}
                  </button>
                </div>
              </form>
            )}

            <div className="settings-row">
              <div>
                <h3>{t("settings.account.security.passwordLabel")}</h3>
                <p>
                  {t(
                    security.has_password
                      ? "settings.account.security.passwordSet"
                      : "settings.account.security.passwordNotSet",
                  )}
                </p>
              </div>
              <button
                type="button"
                className="im-btn im-btn-muted"
                onClick={() => {
                  setShowPasswordForm((v) => !v);
                  setBanner(null);
                }}
              >
                {t(
                  security.has_password
                    ? "settings.account.security.changePassword"
                    : "settings.account.security.setPassword",
                )}
              </button>
            </div>

            {showPasswordForm && (
              <form className="grid gap-3 rounded-[10px] border border-im-border p-4" onSubmit={handlePasswordSubmit}>
                {security.has_password && (
                  <div>
                    <label className="settings-field" htmlFor="security-current-password">
                      {t("settings.account.security.currentPassword")}
                    </label>
                    <input
                      id="security-current-password"
                      className="im-input w-full"
                      type="password"
                      autoComplete="current-password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      disabled={passwordMutation.isPending}
                    />
                  </div>
                )}
                <div>
                  <label className="settings-field" htmlFor="security-new-password">
                    {t("settings.account.security.newPassword")}
                  </label>
                  <input
                    id="security-new-password"
                    className="im-input w-full"
                    type="password"
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    disabled={passwordMutation.isPending}
                  />
                </div>
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className="im-btn im-btn-muted"
                    onClick={() => setShowPasswordForm(false)}
                  >
                    {t("company.cancel")}
                  </button>
                  <button
                    type="submit"
                    className="im-btn im-btn-primary"
                    disabled={passwordMutation.isPending}
                  >
                    {t(
                      passwordMutation.isPending
                        ? "settings.account.security.savingPassword"
                        : "settings.account.security.savePassword",
                    )}
                  </button>
                </div>
              </form>
            )}

            {security.available_oauth_providers.length > 0 && (
              <div className="grid gap-2 pt-2">
                <h3 className="m-0 text-[14px] font-semibold">{t("settings.account.security.oauthLabel")}</h3>
                {desktopMode && !desktopLinkSupported && (
                  <p className="text-[12.5px] text-im-muted" role="note" data-testid="account-oauth-desktop-unsupported">
                    {t("settings.account.security.oauthDesktopUnsupported")}
                  </p>
                )}
                {desktopOAuth.pending && (
                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-im-border bg-im-surface-subtle px-3 py-2 text-[12.5px]"
                    role="status"
                    data-testid="account-oauth-waiting"
                  >
                    <span>
                      {t("auth.oauth.desktopWaiting", { provider: providerLabel(desktopOAuth.pending.provider) })}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        className="im-btn im-btn-muted"
                        disabled={Boolean(desktopOAuth.startingProvider)}
                        onClick={desktopOAuth.reopen}
                      >
                        {t("auth.oauth.desktopReopen")}
                      </button>
                      <button
                        type="button"
                        className="im-btn im-btn-muted"
                        onClick={desktopOAuth.cancel}
                      >
                        {t("auth.oauth.desktopCancel")}
                      </button>
                    </div>
                  </div>
                )}
                {desktopOAuth.error && (
                  <p role="alert" className="settings-error-text" data-testid="account-oauth-error">
                    {desktopOAuth.error === "oauth_open_failed"
                      ? t("auth.oauth.desktopOpenFailed")
                      : desktopOAuth.error}
                  </p>
                )}
                {security.available_oauth_providers.map((provider) => {
                  const linked = linkedMap.get(provider);
                  const isLastMethod = Boolean(linked) && totalMethods <= 1;
                  return (
                    <div key={provider} className="settings-row">
                      <div>
                        <strong>{providerLabel(provider)}</strong>
                        <p>
                          {linked
                            ? `${t("settings.account.security.linked")}${linked.provider_email ? ` (${linked.provider_email})` : ""}`
                            : t("settings.account.security.notLinked")}
                        </p>
                      </div>
                      {linked ? (
                        <button
                          type="button"
                          className="im-btn im-btn-muted"
                          disabled={unlinkMutation.isPending || isLastMethod}
                          title={isLastMethod ? t("settings.account.security.lastMethodHint") : undefined}
                          onClick={() => unlinkMutation.mutate(provider)}
                        >
                          {t("settings.account.security.unlinkAction")}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="im-btn im-btn-muted"
                          disabled={!desktopLinkSupported || Boolean(desktopOAuth.startingProvider)}
                          title={!desktopLinkSupported ? t("settings.account.security.oauthDesktopUnsupported") : undefined}
                          onClick={() => void handleStartLink(provider)}
                        >
                          {t("settings.account.security.linkAction")}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
