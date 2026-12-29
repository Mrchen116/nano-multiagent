import type { AuthConfig, OAuthProviderName, RegistrationMode } from '@nano/product-contracts/im-identity-http';
import { isIP } from 'node:net';

export type MailerProvider = 'none' | 'resend' | 'smtp';

export interface SmtpConfig {
  host: string;
  port: number;
  secure: boolean;
  user?: string;
  pass?: string;
}

export interface OAuthProviderCredentials {
  clientId: string;
  clientSecret: string;
}

export interface AuthServerConfig {
  sharedEgressIps?: ReadonlySet<string>;
  registrationMode: RegistrationMode;
  mailerProvider: MailerProvider;
  mailFrom?: string;
  resendApiKey?: string;
  smtp?: SmtpConfig;
  oauth: Partial<Record<OAuthProviderName, OAuthProviderCredentials>>;
}

/** Parse the legacy registration policy used by configuration and data migration.
 *
 * Args:
 *   raw: Legacy IM_REGISTRATION_MODE value; empty values mean open registration.
 *
 * Returns:
 *   The validated registration mode.
 */
export function parseRegistrationMode(raw: string | undefined): RegistrationMode {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value || value === 'open') return 'open';
  if (value === 'invite' || value === 'closed') return value;
  throw new Error(`invalid IM_REGISTRATION_MODE: ${raw}`);
}

function parseMailerProvider(raw: string | undefined): MailerProvider {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value || value === 'none') return 'none';
  if (value === 'resend' || value === 'smtp') return value;
  throw new Error(`invalid IM_MAILER_PROVIDER: ${raw}`);
}

function parsePair(
  name: string,
  clientId: string | undefined,
  clientSecret: string | undefined,
): OAuthProviderCredentials | undefined {
  const id = clientId?.trim() ?? '';
  const secret = clientSecret?.trim() ?? '';
  if (!id && !secret) return undefined;
  if (!id || !secret) {
    throw new Error(`${name} OAuth requires both client ID and client secret`);
  }
  return { clientId: id, clientSecret: secret };
}

/** Resolve and fail-fast validate instance authentication configuration from environment or overrides. */
export function resolveAuthConfig(
  env: NodeJS.ProcessEnv = process.env,
  override?: Partial<AuthServerConfig>,
): AuthServerConfig {
  const sharedEgressIps = new Set(override?.sharedEgressIps ??
    (env.IM_SHARED_EGRESS_IPS?.trim() ? env.IM_SHARED_EGRESS_IPS.split(',').map(ip => ip.trim()) : []));
  for (const ip of sharedEgressIps) {
    if (!isIP(ip) || ip.includes('%')) throw new Error('IM_SHARED_EGRESS_IPS requires comma-separated IP addresses');
  }
  const registrationMode = override?.registrationMode ?? 'open';
  const mailerProvider = override?.mailerProvider ?? parseMailerProvider(env.IM_MAILER_PROVIDER);
  const mailFrom = (override?.mailFrom ?? env.IM_MAIL_FROM)?.trim() || undefined;
  const resendApiKey = (override?.resendApiKey ?? env.RESEND_API_KEY)?.trim() || undefined;

  let smtp: SmtpConfig | undefined = override?.smtp;
  if (mailerProvider === 'smtp' && !smtp) {
    const host = env.IM_SMTP_HOST?.trim() ?? '';
    if (!host) throw new Error('IM_MAILER_PROVIDER=smtp requires IM_SMTP_HOST');
    const port = Number(env.IM_SMTP_PORT ?? 587);
    if (!Number.isInteger(port) || port <= 0 || port > 65535) {
      throw new Error('invalid IM_SMTP_PORT');
    }
    const secure = env.IM_SMTP_SECURE !== undefined
      ? ['1', 'true', 'yes'].includes(env.IM_SMTP_SECURE.trim().toLowerCase())
      : port === 465;
    const user = env.IM_SMTP_USER?.trim() || undefined;
    const pass = env.IM_SMTP_PASS?.trim() || undefined;
    smtp = { host, port, secure, user, pass };
  }

  if (mailerProvider !== 'none' && !mailFrom) {
    throw new Error(`IM_MAILER_PROVIDER=${mailerProvider} requires IM_MAIL_FROM`);
  }
  if (mailerProvider === 'resend' && !resendApiKey) {
    throw new Error('IM_MAILER_PROVIDER=resend requires RESEND_API_KEY');
  }

  const oauth: Partial<Record<OAuthProviderName, OAuthProviderCredentials>> = {};
  const google = override?.oauth?.google
    ?? parsePair('Google', env.IM_OAUTH_GOOGLE_CLIENT_ID, env.IM_OAUTH_GOOGLE_CLIENT_SECRET);
  const github = override?.oauth?.github
    ?? parsePair('GitHub', env.IM_OAUTH_GITHUB_CLIENT_ID, env.IM_OAUTH_GITHUB_CLIENT_SECRET);
  if (google) oauth.google = google;
  if (github) oauth.github = github;

  return {
    sharedEgressIps,
    registrationMode,
    mailerProvider,
    mailFrom,
    resendApiKey,
    smtp,
    oauth,
  };
}

/** Project server authentication configuration to the public capabilities contract. */
export function publicAuthCapabilities(
  config: AuthServerConfig,
  emailEnabledOverride?: boolean,
): Omit<AuthConfig, 'team_name' | 'team_welcome_note' | 'public_application_enabled' | 'admission_mode' | 'open_join_capacity_reached'> {
  const emailEnabled = emailEnabledOverride ?? (config.mailerProvider !== 'none');
  const providers: OAuthProviderName[] = [];
  if (config.oauth.google) providers.push('google');
  if (config.oauth.github) providers.push('github');
  return {
    registration_mode: config.registrationMode,
    email_enabled: emailEnabled,
    email_verification_required: emailEnabled,
    password_reset_mode: emailEnabled ? 'email' : 'admin',
    oauth_providers: providers,
    setup_required: false,
    desktop_oauth_supported: true,
  };
}
