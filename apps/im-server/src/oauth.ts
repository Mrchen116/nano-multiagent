import { GitHub, Google, decodeIdToken } from 'arctic';
import type { OAuthProviderName } from '@nano/product-contracts/im-identity-http';
import type { AuthServerConfig } from './auth-config.js';
import { IdentityError } from './identity.js';

export interface OAuthProfile {
  provider: OAuthProviderName;
  providerUserId: string;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  usernameHint: string | null;
}

export interface OAuthClient {
  enabledProviders(): OAuthProviderName[];
  createAuthorizationUrl(provider: OAuthProviderName, state: string, codeVerifier: string): string;
  exchangeProfile(provider: OAuthProviderName, code: string, codeVerifier: string): Promise<OAuthProfile>;
}

/** Keep browser OAuth CSRF nonces separate when isolated IMs share a hostname on different ports. */
export function oauthNonceCookieName(publicUrl: string): string {
  const port = new URL(publicUrl).port;
  return port ? `im_oauth_nonce_${port}` : 'im_oauth_nonce';
}

const DESKTOP_NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** Check whether a value is a valid 16-128 character URL-safe Desktop OAuth nonce. */
export function isValidDesktopNonce(raw: unknown): raw is string {
  return typeof raw === 'string' && DESKTOP_NONCE_RE.test(raw);
}

/** Validate a Desktop OAuth nonce supplied by the Desktop host, rejecting missing or malformed values with 422. */
export function validateDesktopNonce(raw: unknown): string {
  if (!isValidDesktopNonce(raw)) {
    throw new IdentityError(422, {
      code: 'invalid_desktop_nonce',
      message: 'desktop_nonce must be 16-128 URL-safe characters',
    });
  }
  return raw;
}

/** Build the `crewden-desktop://auth/callback` redirect URL with strict query encoding. */
export function buildDesktopOAuthCallbackUrl(input: {
  origin: string;
  desktopNonce: string;
  code?: string;
  error?: string;
  provider?: OAuthProviderName;
  returnTo?: string;
}): string {
  const params = new URLSearchParams();
  if (input.code) params.set('code', input.code);
  if (input.error) params.set('error', input.error);
  if (input.provider) params.set('provider', input.provider);
  params.set('origin', input.origin.replace(/\/$/, ''));
  params.set('desktop_nonce', input.desktopNonce);
  if (input.returnTo) params.set('return_to', sanitizeReturnTo(input.returnTo, '/chat'));
  return `crewden-desktop://auth/callback?${params.toString()}`;
}

/** Build the `crewden-desktop://auth/link` redirect URL with strict query encoding. */
export function buildDesktopOAuthLinkUrl(input: {
  origin: string;
  desktopNonce: string;
  provider: OAuthProviderName;
  status: 'linked' | 'error';
  error?: string;
}): string {
  const params = new URLSearchParams();
  params.set('provider', input.provider);
  params.set('status', input.status);
  if (input.error) params.set('error', input.error);
  params.set('origin', input.origin.replace(/\/$/, ''));
  params.set('desktop_nonce', input.desktopNonce);
  return `crewden-desktop://auth/link?${params.toString()}`;
}

/** Restrict post-auth navigation targets to safe same-origin relative paths. */
export function sanitizeReturnTo(value: string | undefined | null, fallback = '/chat'): string {
  if (!value || typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\') || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    return fallback;
  }
  if (/^\/[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return fallback;
  return trimmed.slice(0, 512);
}

/** Build the production Arctic-backed OAuth client for Google and GitHub. */
export function createArcticOAuthClient(publicUrl: string, config: AuthServerConfig): OAuthClient {
  const base = publicUrl.replace(/\/$/, '');
  const google = config.oauth.google
    ? new Google(config.oauth.google.clientId, config.oauth.google.clientSecret, `${base}/im/v1/auth/oauth/google/callback`)
    : null;
  const github = config.oauth.github
    ? new GitHub(config.oauth.github.clientId, config.oauth.github.clientSecret, `${base}/im/v1/auth/oauth/github/callback`)
    : null;

  return {
    enabledProviders(): OAuthProviderName[] {
      const list: OAuthProviderName[] = [];
      if (google) list.push('google');
      if (github) list.push('github');
      return list;
    },

    createAuthorizationUrl(provider: OAuthProviderName, state: string, codeVerifier: string): string {
      if (provider === 'google') {
        if (!google) throw new Error('google oauth is not configured');
        return google.createAuthorizationURL(state, codeVerifier, ['openid', 'email', 'profile']).toString();
      }
      if (!github) throw new Error('github oauth is not configured');
      return github.createAuthorizationURL(state, ['read:user', 'user:email']).toString();
    },

    async exchangeProfile(provider: OAuthProviderName, code: string, codeVerifier: string): Promise<OAuthProfile> {
      if (provider === 'google') {
        if (!google) throw new Error('google oauth is not configured');
        const tokens = await google.validateAuthorizationCode(code, codeVerifier);
        const claims = decodeIdToken(tokens.idToken()) as Record<string, unknown>;
        const sub = typeof claims.sub === 'string' ? claims.sub.trim() : '';
        if (!sub) throw new Error('google id token missing subject');
        const email = typeof claims.email === 'string' && claims.email.trim()
          ? claims.email.trim().toLowerCase()
          : null;
        const emailVerified = claims.email_verified === true;
        const name = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : null;
        return {
          provider: 'google',
          providerUserId: sub,
          email,
          emailVerified,
          displayName: name,
          usernameHint: email ? email.split('@')[0] ?? null : null,
        };
      }

      if (!github) throw new Error('github oauth is not configured');
      const tokens = await github.validateAuthorizationCode(code);
      const accessToken = tokens.accessToken();
      const headers = {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Crewden-IM',
      };
      const userRes = await fetch('https://api.github.com/user', { headers });
      if (!userRes.ok) throw new Error(`github user fetch failed: ${userRes.status}`);
      const user = (await userRes.json()) as Record<string, unknown>;
      const id = user.id != null ? String(user.id).trim() : '';
      if (!id) throw new Error('github user missing id');
      const login = typeof user.login === 'string' && user.login.trim() ? user.login.trim() : null;
      const name = typeof user.name === 'string' && user.name.trim() ? user.name.trim() : login;

      const emailsRes = await fetch('https://api.github.com/user/emails', { headers });
      if (!emailsRes.ok) throw new Error(`github emails fetch failed: ${emailsRes.status}`);
      const emails = (await emailsRes.json()) as Array<{ email?: string; primary?: boolean; verified?: boolean }>;
      const verifiedPrimary = emails.find(e => e.verified === true && e.primary === true && typeof e.email === 'string' && e.email.trim());
      const verifiedAny = verifiedPrimary ?? emails.find(e => e.verified === true && typeof e.email === 'string' && e.email.trim());
      return {
        provider: 'github',
        providerUserId: id,
        email: verifiedAny?.email ? verifiedAny.email.trim().toLowerCase() : null,
        emailVerified: Boolean(verifiedAny),
        displayName: name,
        usernameHint: login ?? (verifiedAny?.email ? verifiedAny.email.split('@')[0] ?? null : null),
      };
    },
  };
}
