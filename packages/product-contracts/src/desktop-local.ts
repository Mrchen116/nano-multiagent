import {z} from 'zod';
import {macDistributions} from './node-update.js';
import {desktopBootPayload} from './desktop-local-wire.js';
import type { DesktopProxyConfigInput, DesktopProxySettings } from './desktop-local-wire.js';
import { redactUrlCredentials } from './agent-health.js';
export { redactUrlCredentials };

/** Managed proxy environment keys synchronized atomically from the Desktop proxy form. */
export const DESKTOP_PROXY_MANAGED_KEYS = [
  'NODE_USE_ENV_PROXY',
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NO_PROXY',
  'no_proxy',
] as const;

/** Internal or proxy-managed keys hidden from the generic user environment table. */
export const DESKTOP_HIDDEN_ENV_KEYS = [
  ...DESKTOP_PROXY_MANAGED_KEYS,
  'NANO_OWNER_CONFIG_ROOT',
] as const;

const HIDDEN_KEY_SET = new Set<string>(DESKTOP_HIDDEN_ENV_KEYS);

/** Executable or bundle extensions that may only be revealed in Finder/Explorer, never launched directly. */
export const DESKTOP_BLOCKED_OPEN_EXTENSIONS = [
  '.app',
  '.exe',
  '.bat',
  '.cmd',
  '.ps1',
  '.sh',
  '.command',
  '.msi',
  '.vbs',
  '.com',
  '.scr',
] as const;

export const DEFAULT_DESKTOP_NO_PROXY = 'localhost,127.0.0.1,::1';

export type {
  DesktopProxySettings, DesktopProxyConfigInput, DesktopLocalOwnership, DesktopWorkerProbeItem, DesktopBrowserPairingState, DesktopBrowserProfileItem,
  DesktopBrowserStatus, DesktopBrowserActionInput, DesktopBrowserActionResponse, DesktopLocalInspectResponse, DesktopLocalConfigInput,
  DesktopWorkspaceMode, DesktopSoloStartupState, DesktopSoloBridgeModelService, DesktopSoloBridgeAgentSummary,
  DesktopSoloBridgeAssets, DesktopImportSoloModelsInput, DesktopImportSoloModelsResponse, DesktopCloneSoloAgentInput,
  DesktopPrepareSoloAgentCloneResponse,
} from './desktop-local-wire.js';

export interface DesktopTrajectoryAuthorizeResponse {
  authorized: true;
  node_id: string;
  owner_id: string;
  node_epoch: number;
  auth_session_id: string;
}

const updaterPhase = z.enum([
  'idle', 'checking', 'up_to_date',
  'unpublished', 'source_mode', 'available',
  'preparing', 'ready_to_switch', 'waiting_for_tasks',
  'switching', 'downloading_installer', 'installer_ready',
  'failed',
]);
const updaterMode = z.enum(['hot_bundle', 'installer']);
const updaterErrorCode = z.enum([
  'network_unreachable', 'manifest_verification_failed', 'release_source_untrusted', 'verification_failed',
  'disk_or_unpack_failed', 'installer_network_interrupted', 'installer_http_error',
  'installer_unexpected_content', 'installer_size_mismatch', 'installer_hash_mismatch',
  'installer_write_failed', 'installer_launch_failed', 'switch_rolled_back',
]);
const updaterTarget = z.object({
  version: z.string(),
  release_notes: z.string().nullish(),
  size_bytes: z.number().int().nonnegative().nullish(),
  macos_distribution: z.enum(macDistributions).nullish(),
});
const count = z.number().int().nonnegative();
const updaterProgress = z.object({
  downloaded_bytes: count,
  total_bytes: count.nullable(),
  stage: z.enum(['downloading', 'verifying', 'unpacking']),
});

/** Serialized state returned by all updater operations on the loopback host. */
export const desktopUpdaterSnapshot = z.object({
  current_version: z.string(), platform: desktopBootPayload.shape.platform, auto_update: z.boolean(),
  phase: updaterPhase, mode: updaterMode.nullable(), target: updaterTarget.nullable(), progress: updaterProgress.nullable(),
  active_tasks: count, just_updated_version: z.string().nullable(), capsule_dismissed: z.boolean(),
  active_ui_sha256: z.string().nullable(), reload_generation: count, error_code: updaterErrorCode.nullable(),
  last_checked_at: z.string().nullable(),
});
export type DesktopUpdaterPhase = z.output<typeof updaterPhase>;
export type DesktopUpdaterMode = z.output<typeof updaterMode>;
export type DesktopUpdaterErrorCode = z.output<typeof updaterErrorCode>;
export type DesktopUpdaterTargetInfo = z.output<typeof updaterTarget>;
export type DesktopUpdaterProgress = z.output<typeof updaterProgress>;
export type DesktopUpdaterSnapshot = z.output<typeof desktopUpdaterSnapshot>;

export interface DesktopUpdaterPreferencesInput {
  auto_update: boolean;
}

export interface DesktopUpdaterDismissInput {
  kind: 'just_updated' | 'capsule' | 'reopen_capsule';
}

const CONTROL_CHAR_RE = /[\0\r\n]/;

/** Result of parsing a clean or authenticated HTTP(S) proxy URL. */
export interface SplitDesktopProxyUrlResult {
  origin: string;
  hasCredentials: boolean;
  username?: string;
  password?: string;
}

function safeDecodeUserinfoComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Options controlling which proxy URL schemes are accepted. */
export interface DesktopProxyUrlOptions {
  /** Allow `socks5://` in addition to `http://` and `https://` (defaults to true for Desktop unified proxy). */
  allowSocks5?: boolean;
}

/**
 * Validate a credential-free HTTP(S)/SOCKS5 proxy origin (`scheme://host[:port]`) and strip any trailing slash.
 *
 * Args:
 *   raw: Candidate proxy origin without userinfo, path, query, or hash.
 *   options: Optional scheme allowance override.
 * Returns:
 *   Canonical origin string such as `http://proxy.corp:8080` or `socks5://127.0.0.1:1080`.
 */
export function validateDesktopProxyOrigin(raw: string, options: DesktopProxyUrlOptions = {}): string {
  const allowSocks5 = options.allowSocks5 !== false;
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Proxy URL is required when proxy is enabled');
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error(
      allowSocks5
        ? 'Proxy URL must be a valid http://, https://, or socks5:// address'
        : 'Proxy URL must be a valid http:// or https:// address',
    );
  }
  const lower = trimmed.toLowerCase();
  if (/^socks\d*a?h?:/i.test(lower)) {
    if (!allowSocks5 || !lower.startsWith('socks5://')) {
      throw new Error(
        allowSocks5
          ? 'Only http://, https://, and socks5:// proxies are supported; socks:// is not supported'
          : 'Only http:// and https:// proxies are supported; socks:// is not supported',
      );
    }
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      allowSocks5
        ? 'Proxy URL must be a valid http://, https://, or socks5:// address'
        : 'Proxy URL must be a valid http:// or https:// address',
    );
  }
  const allowedSchemes = allowSocks5 ? ['http:', 'https:', 'socks5:'] : ['http:', 'https:'];
  if (!allowedSchemes.includes(parsed.protocol)) {
    throw new Error(
      allowSocks5
        ? 'Only http://, https://, and socks5:// proxies are supported; socks:// is not supported'
        : 'Only http:// and https:// proxies are supported; socks:// is not supported',
    );
  }
  if (!parsed.hostname) {
    throw new Error('Proxy URL must include a hostname');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Proxy URL must not embed credentials when validated as an origin');
  }
  const cleanPath = parsed.pathname === '' || parsed.pathname === '/';
  if (!cleanPath || parsed.search || parsed.hash) {
    throw new Error('Proxy URL must only include scheme, host, and optional port');
  }
  return `${parsed.protocol}//${parsed.host}`;
}

/**
 * Split a clean or authenticated HTTP(S)/SOCKS5 proxy URL into a canonical origin and decoded optional credentials.
 *
 * Supports unencoded special characters (`@`, `:`, `#`, `?`, `/`, `\`) inside passwords as well as
 * already percent-encoded userinfo (decoded once to avoid double-encoding on save).
 *
 * Args:
 *   raw: User-supplied proxy URL string.
 *   options: Optional scheme allowance override.
 * Returns:
 *   Canonical origin and extracted credentials when userinfo is present.
 */
export function splitDesktopProxyUrl(
  raw: string,
  options: DesktopProxyUrlOptions = {},
): SplitDesktopProxyUrlResult {
  const allowSocks5 = options.allowSocks5 !== false;
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Proxy URL is required when proxy is enabled');
  if (CONTROL_CHAR_RE.test(trimmed)) {
    throw new Error(
      allowSocks5
        ? 'Proxy URL must be a valid http://, https://, or socks5:// address'
        : 'Proxy URL must be a valid http:// or https:// address',
    );
  }
  const lower = trimmed.toLowerCase();
  if (/^socks\d*a?h?:/i.test(lower) && (!allowSocks5 || !lower.startsWith('socks5://'))) {
    throw new Error(
      allowSocks5
        ? 'Only http://, https://, and socks5:// proxies are supported; socks:// is not supported'
        : 'Only http:// and https:// proxies are supported; socks:// is not supported',
    );
  }
  const schemeMatch = allowSocks5
    ? /^(https?|socks5):\/\/(.*)$/i.exec(trimmed)
    : /^(https?):\/\/(.*)$/i.exec(trimmed);
  if (!schemeMatch) {
    throw new Error(
      allowSocks5
        ? 'Proxy URL must be a valid http://, https://, or socks5:// address'
        : 'Proxy URL must be a valid http:// or https:// address',
    );
  }
  const scheme = schemeMatch[1].toLowerCase();
  const rest = schemeMatch[2];
  if (!rest) {
    throw new Error('Proxy URL must include a hostname');
  }

  // Reject path/query/hash containing `@` (e.g. `http://proxy.corp/foo@bar`) before splitting on the last `@`.
  try {
    const std = new URL(trimmed);
    const hasPath = std.pathname !== '' && std.pathname !== '/';
    if (!std.username && !std.password && (hasPath || std.search || std.hash)) {
      throw new Error('Proxy URL must only include scheme, host, and optional port');
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Proxy URL')) {
      throw error;
    }
  }

  const lastAt = rest.lastIndexOf('@');
  if (lastAt === -1) {
    return {
      origin: validateDesktopProxyOrigin(`${scheme}://${rest}`, options),
      hasCredentials: false,
    };
  }

  const userinfo = rest.slice(0, lastAt);
  const hostPart = rest.slice(lastAt + 1);
  if (userinfo === '' || userinfo === ':') {
    throw new Error('Proxy credentials cannot be empty when @ is present in the proxy URL');
  }
  if (!hostPart) {
    throw new Error('Proxy URL must include a hostname');
  }

  const firstColon = userinfo.indexOf(':');
  const rawUser = firstColon === -1 ? userinfo : userinfo.slice(0, firstColon);
  const rawPass = firstColon === -1 ? '' : userinfo.slice(firstColon + 1);
  if (/[/?#]/.test(rawUser)) {
    throw new Error('Proxy URL must only include scheme, host, and optional port');
  }

  const origin = validateDesktopProxyOrigin(`${scheme}://${hostPart}`, options);
  return {
    origin,
    hasCredentials: true,
    username: safeDecodeUserinfoComponent(rawUser),
    password: safeDecodeUserinfoComponent(rawPass),
  };
}

/**
 * Format an HTTP(S)/SOCKS5 proxy origin and optional credentials into a standard RFC 3986 proxy URL.
 *
 * Uses `encodeURIComponent` directly instead of WHATWG `URL.password =` so literal `%20`/`%25`
 * sequences and symbols round-trip losslessly through `EnvHttpProxyAgent` and `ProxyAgent`.
 *
 * Args:
 *   origin: Clean proxy origin (`http://host:port` or `socks5://host:port`).
 *   username: Optional raw proxy username.
 *   password: Optional raw proxy password (never trimmed).
 *   options: Optional scheme allowance override.
 * Returns:
 *   Canonical encoded proxy URL string.
 */
export function formatDesktopProxyUrl(
  origin: string,
  username?: string,
  password?: string,
  options: DesktopProxyUrlOptions = {},
): string {
  const cleanOrigin = validateDesktopProxyOrigin(origin, options);
  const user = username ?? '';
  const pass = password ?? '';
  if (CONTROL_CHAR_RE.test(user) || CONTROL_CHAR_RE.test(pass)) {
    throw new Error('Proxy credentials cannot contain control characters');
  }
  if (!user && !pass) {
    return cleanOrigin;
  }
  const auth = pass
    ? `${encodeURIComponent(user)}:${encodeURIComponent(pass)}`
    : encodeURIComponent(user);
  const schemeEnd = cleanOrigin.indexOf('://') + 3;
  return `${cleanOrigin.slice(0, schemeEnd)}${auth}@${cleanOrigin.slice(schemeEnd)}`;
}

/** Alias of `formatDesktopProxyUrl` for callers composing authenticated proxy URLs. */
export const composeDesktopProxyUrl = formatDesktopProxyUrl;

/** Validate an HTTP(S)/SOCKS5 proxy URL (clean or authenticated) and reject unsupported schemes such as socks://.
 *
 * Args:
 *   raw: User-supplied proxy URL string.
 *   options: Optional scheme allowance override.
 * Returns:
 *   Canonical URL string with RFC 3986 encoded credentials when present.
 */
export function validateDesktopProxyUrl(raw: string, options: DesktopProxyUrlOptions = {}): string {
  const parsed = splitDesktopProxyUrl(raw, options);
  return formatDesktopProxyUrl(parsed.origin, parsed.username, parsed.password, options);
}

function readRawProxyEnvValue(environment?: Record<string, string>): string {
  const env = environment ?? {};
  return (
    env.HTTPS_PROXY ??
    env.HTTP_PROXY ??
    env.ALL_PROXY ??
    env.https_proxy ??
    env.http_proxy ??
    env.all_proxy ??
    ''
  ).trim();
}

function failClosedProxyInspect(rawUrl: string): { url: string; has_password?: boolean } {
  const stripped = redactUrlCredentials(rawUrl).replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/\s]*@/i, '$1');
  const hadPass = /^([a-z][a-z0-9+.-]*:\/\/)[^/\s]*:[^/\s]*@/i.test(rawUrl);
  return {
    url: stripped,
    ...(hadPass ? { has_password: true } : {}),
  };
}

/** Split `gateway.environment` into structured, password-free proxy settings and editable user variables.
 *
 * Args:
 *   environment: Raw `gateway.environment` map from `config.yaml`.
 * Returns:
 *   Desensitized proxy state (never containing plaintext password) and filtered non-internal user environment entries.
 */
export function extractDesktopProxySettings(environment?: Record<string, string>): {
  proxy: DesktopProxySettings;
  userEnvironment: { key: string; value: string }[];
} {
  const env = environment ?? {};
  const rawUrl = readRawProxyEnvValue(env);
  const noProxy = (env.NO_PROXY ?? env.no_proxy ?? DEFAULT_DESKTOP_NO_PROXY).trim();
  const enabled = env.NODE_USE_ENV_PROXY === '1' && rawUrl.length > 0;
  let proxy: DesktopProxySettings;
  if (!rawUrl) {
    proxy = { enabled, url: '', no_proxy: noProxy };
  } else {
    try {
      const parsed = splitDesktopProxyUrl(rawUrl);
      proxy = {
        enabled,
        url: parsed.origin,
        no_proxy: noProxy,
        ...(parsed.username ? { username: parsed.username } : {}),
        ...(parsed.password ? { has_password: true } : {}),
      };
    } catch {
      const safe = failClosedProxyInspect(rawUrl);
      proxy = {
        enabled,
        url: safe.url,
        no_proxy: noProxy,
        ...(safe.has_password ? { has_password: true } : {}),
      };
    }
  }
  const userEnvironment = Object.entries(env)
    .filter(([key]) => !HIDDEN_KEY_SET.has(key))
    .map(([key, value]) => ({ key, value }));
  return {
    proxy,
    userEnvironment,
  };
}

function extractRawExistingProxy(existing?: Record<string, string>): {
  username: string;
  password: string;
} {
  const raw = readRawProxyEnvValue(existing);
  if (!raw) return { username: '', password: '' };
  try {
    const parsed = splitDesktopProxyUrl(raw);
    return {
      username: parsed.username ?? '',
      password: parsed.password ?? '',
    };
  } catch {
    return { username: '', password: '' };
  }
}

/** Merge structured proxy settings and user environment rows back into `gateway.environment`.
 *
 * Preserves existing saved proxy passwords on unrelated edits, rejects conflicting embedded and
 * separate credentials, clears orphaned passwords when a previously non-empty username is cleared,
 * and deletes all managed proxy keys when disabled.
 *
 * Args:
 *   existing: Existing `gateway.environment` from `config.yaml` (to preserve owner root and write-only password).
 *   proxy: Structured HTTP(S) proxy configuration input.
 *   userEnvironment: Editable non-proxy environment entries.
 * Returns:
 *   Canonical `gateway.environment` map ready for persistence.
 */
export function mergeDesktopEnvironment(
  existing: Record<string, string> | undefined,
  proxy: DesktopProxyConfigInput | undefined,
  userEnvironment?: readonly { key: string; value: string }[],
): Record<string, string> {
  const next: Record<string, string> = {};
  if (existing?.NANO_OWNER_CONFIG_ROOT) {
    next.NANO_OWNER_CONFIG_ROOT = existing.NANO_OWNER_CONFIG_ROOT;
  }
  if (userEnvironment === undefined) {
    if (existing) {
      for (const [key, value] of Object.entries(existing)) {
        if (!HIDDEN_KEY_SET.has(key) && typeof value === 'string') {
          next[key] = value;
        }
      }
    }
  } else {
    const seen = new Set<string>();
    for (const row of userEnvironment) {
      const key = row.key.trim();
      if (!key) throw new Error('Environment variable name cannot be empty');
      if (key.includes('=') || key.includes('\0') || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
        throw new Error(`Invalid environment variable name: ${key}`);
      }
      if (HIDDEN_KEY_SET.has(key)) {
        throw new Error(`${key} is managed automatically and cannot be edited here`);
      }
      if (row.value.includes('\0')) {
        throw new Error(`Invalid value for environment variable ${key}`);
      }
      if (seen.has(key)) {
        throw new Error(`Duplicate environment variable name: ${key}`);
      }
      seen.add(key);
      next[key] = row.value;
    }
  }
  // When Desktop delegates proxy to the host broker and omits `proxy`, preserve any legacy
  // proxy keys on disk untouched so rollback stays intact and unrelated edits never restart.
  if (proxy === undefined) {
    if (existing) {
      for (const key of DESKTOP_PROXY_MANAGED_KEYS) {
        if (typeof existing[key] === 'string') {
          next[key] = existing[key];
        }
      }
    }
    return next;
  }
  if (proxy.enabled) {
    const parsedUrl = splitDesktopProxyUrl(proxy.url, { allowSocks5: false });
    const hasSeparateCredentialIntent =
      Boolean(proxy.username?.trim()) ||
      Boolean(proxy.password) ||
      Boolean(proxy.clear_password);
    if (parsedUrl.hasCredentials && hasSeparateCredentialIntent) {
      throw new Error(
        'Proxy credentials conflict: provide credentials either in the proxy URL or in the separate fields, not both',
      );
    }

    let finalUsername: string;
    let finalPassword: string;
    if (parsedUrl.hasCredentials) {
      finalUsername = parsedUrl.username ?? '';
      finalPassword = parsedUrl.password ?? '';
    } else {
      const rawInputUsername = proxy.username;
      const rawInputPassword = proxy.password ?? '';
      if (rawInputUsername !== undefined && CONTROL_CHAR_RE.test(rawInputUsername)) {
        throw new Error('Proxy credentials cannot contain control characters');
      }
      if (CONTROL_CHAR_RE.test(rawInputPassword)) {
        throw new Error('Proxy credentials cannot contain control characters');
      }
      const existingProxy = extractRawExistingProxy(existing);
      finalUsername = rawInputUsername === undefined ? existingProxy.username : rawInputUsername.trim();
      const clearedPreviousUsername =
        rawInputUsername !== undefined &&
        finalUsername === '' &&
        existingProxy.username !== '';
      if (rawInputPassword.length > 0) {
        finalPassword = rawInputPassword;
      } else if (proxy.clear_password || clearedPreviousUsername) {
        finalPassword = '';
      } else {
        finalPassword = existingProxy.password;
      }
    }

    const normalizedUrl = formatDesktopProxyUrl(parsedUrl.origin, finalUsername, finalPassword, { allowSocks5: false });
    const noProxy = proxy.no_proxy.trim();
    if (noProxy.includes('\0')) throw new Error('Invalid NO_PROXY value');
    next.NODE_USE_ENV_PROXY = '1';
    next.HTTP_PROXY = normalizedUrl;
    next.http_proxy = normalizedUrl;
    next.HTTPS_PROXY = normalizedUrl;
    next.https_proxy = normalizedUrl;
    next.ALL_PROXY = normalizedUrl;
    next.all_proxy = normalizedUrl;
    if (noProxy) {
      next.NO_PROXY = noProxy;
      next.no_proxy = noProxy;
    }
  }
  return next;
}

/** Determine whether a workspace target must be restricted to folder reveal instead of direct open.
 *
 * Args:
 *   targetPath: Resolved or relative path inside an Agent workspace.
 * Returns:
 *   True when launching the path directly could execute code or an application bundle.
 */
export function isBlockedDesktopOpenPath(targetPath: string): boolean {
  const normalized = targetPath.toLowerCase();
  const segments = normalized.split(/[\\/]/).filter(Boolean);
  if (segments.some(segment => segment.endsWith('.app'))) return true;
  const leaf = segments.at(-1) ?? '';
  return DESKTOP_BLOCKED_OPEN_EXTENSIONS.some(ext => leaf.endsWith(ext));
}
