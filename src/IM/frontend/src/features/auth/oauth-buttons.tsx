import type { OAuthProviderName } from "@nano/product-contracts/im-identity-http";
import { useTranslation } from "../../i18n";

type OAuthButtonsProps = {
  providers: OAuthProviderName[];
  mode: "login" | "register";
  disabled?: boolean;
  onSelect: (provider: OAuthProviderName) => void;
  unsupportedMessage?: string;
  pendingProvider?: OAuthProviderName | null;
  pendingBusy?: boolean;
  pendingError?: string | null;
  onReopen?: () => void;
  onCancel?: () => void;
};

function providerDisplayName(provider: OAuthProviderName): string {
  return provider === "google" ? "Google" : "GitHub";
}

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.27c0-.82-.07-1.61-.21-2.37H12v4.49h6.46a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.74Z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.95-2.9l-3.87-3a7.17 7.17 0 0 1-10.67-3.77H1.41v3.09A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.41 14.33a7.2 7.2 0 0 1 0-4.66V6.58H1.41a12 12 0 0 0 0 10.84l4-3.09Z" />
      <path fill="#EA4335" d="M12 4.75c1.76 0 3.35.61 4.6 1.8l3.45-3.45C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.41 6.58l4 3.09A7.15 7.15 0 0 1 12 4.75Z" />
    </svg>
  );
}

function GithubIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.03c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.75.08-.73.08-.73 1.21.08 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.12-3.17 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.02 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.65.25 2.87.12 3.17.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.49 5.92.43.37.82 1.1.82 2.22v3.29c0 .32.22.7.83.58A12 12 0 0 0 12 .5Z" />
    </svg>
  );
}

/** Render enabled Google / GitHub sign-in buttons, external-browser waiting status, or legacy downgrade notice. */
export function OAuthButtons({
  providers,
  mode,
  disabled,
  onSelect,
  unsupportedMessage,
  pendingProvider,
  pendingBusy,
  pendingError,
  onReopen,
  onCancel,
}: OAuthButtonsProps) {
  const { t } = useTranslation();
  if (providers.length === 0) return null;

  if (unsupportedMessage) {
    return (
      <div className="im-auth-oauth-group">
        <p className="im-auth-oauth-notice" role="note" data-testid="desktop-oauth-unsupported">
          {unsupportedMessage}
        </p>
      </div>
    );
  }

  const compactGrid = providers.length > 1;
  return (
    <div className="im-auth-oauth-group">
      {pendingProvider ? (
        <div className="im-auth-oauth-waiting" role="status" data-testid="desktop-oauth-waiting">
          <span className="im-auth-oauth-waiting-text">
            {t("auth.oauth.desktopWaiting", { provider: providerDisplayName(pendingProvider) })}
          </span>
          <div className="im-auth-oauth-waiting-actions">
            {onReopen && (
              <button
                type="button"
                className="im-auth-inline-btn"
                disabled={pendingBusy}
                onClick={onReopen}
              >
                {t("auth.oauth.desktopReopen")}
              </button>
            )}
            {onCancel && (
              <button
                type="button"
                className="im-auth-inline-link"
                onClick={onCancel}
              >
                {t("auth.oauth.desktopCancel")}
              </button>
            )}
          </div>
        </div>
      ) : (
        <div className={compactGrid ? "im-auth-oauth-row im-auth-oauth-row--grid" : "im-auth-oauth-row"}>
          {providers.map((provider) => {
            const fullLabel =
              provider === "google"
                ? t(mode === "login" ? "auth.login.continueGoogle" : "auth.register.continueGoogle")
                : t(mode === "login" ? "auth.login.continueGithub" : "auth.register.continueGithub");
            const shortLabel = providerDisplayName(provider);
            return (
              <button
                key={provider}
                type="button"
                className="im-auth-oauth-btn"
                aria-label={fullLabel}
                disabled={disabled || pendingBusy}
                onClick={() => onSelect(provider)}
              >
                {provider === "google" ? <GoogleIcon /> : <GithubIcon />}
                <span>{compactGrid ? shortLabel : fullLabel}</span>
              </button>
            );
          })}
        </div>
      )}
      {pendingError && (
        <p className="im-auth-oauth-error" role="alert" data-testid="desktop-oauth-error">
          {pendingError === "oauth_open_failed" ? t("auth.oauth.desktopOpenFailed") : pendingError}
        </p>
      )}
      <div className="im-auth-divider" aria-hidden="true">
        <span>{t("auth.common.or")}</span>
      </div>
    </div>
  );
}
