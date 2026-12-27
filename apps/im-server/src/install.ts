import { installerLink } from './desktop-downloads.js';
import { serviceHttp } from '@nano/product-contracts/im-service-http';
import { onboardingHttp } from '@nano/product-contracts/im-onboarding-http';
import type {
  HeadlessUnixInstall,
  InstallOriginStatus,
  InstallReleaseSource,
} from '@nano/product-contracts/im-bootstrap';
import { jsonRouteOptions } from './json-response.js';
import type { FastifyInstance } from 'fastify';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ImContext } from './context.js';
import { fail } from './context.js';
import { soloShareOrigin } from './identity.js';
import {
  classifyOriginSecurity,
  headlessUnixPlatforms,
  isHeadlessUnixPlatform,
  type HeadlessUnixPlatform,
  type ParseReleaseManifestOptions,
  type ReleaseManifest,
} from '@nano/product-contracts';
import type { OfficialReleaseRegistry } from './official-release.js';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export const defaultReleaseDirectory = fileURLToPath(new URL('../../../dist/node-release/', import.meta.url));

export interface InstallReleaseOptions {
  trackDownloads?: boolean;
  allowPrivateHttp?: boolean;
  releaseBaseUrl?: string;
  officialReleases?: OfficialReleaseRegistry;
  requireTrustedReleaseBase?: boolean;
}

const platformManifests = {
  'win32-x64': serviceHttp.windows,
  'desktop-darwin-arm64': serviceHttp.macDesktop,
  'desktop-win32-x64': serviceHttp.windowsDesktop,
  'headless-linux-x64': serviceHttp.headlessLinuxX64,
  'headless-linux-arm64': serviceHttp.headlessLinuxArm64,
  'headless-darwin-arm64': serviceHttp.headlessDarwinArm64,
  'headless-darwin-x64': serviceHttp.headlessDarwinX64,
} as const;

const privateCandidateManifests: Readonly<Record<string, keyof typeof platformManifests>> = {
  'manifest.desktop-win32-x64.json': 'desktop-win32-x64',
  'manifest.desktop-darwin-arm64.json': 'desktop-darwin-arm64',
  'manifest.headless-linux-x64.json': 'headless-linux-x64',
  'manifest.headless-linux-arm64.json': 'headless-linux-arm64',
  'manifest.headless-darwin-arm64.json': 'headless-darwin-arm64',
  'manifest.headless-darwin-x64.json': 'headless-darwin-x64',
};

function manifestParseOptions(options?: InstallReleaseOptions): ParseReleaseManifestOptions {
  const allowPrivateHttp = Boolean(options?.allowPrivateHttp);
  const baseUrl = options?.releaseBaseUrl?.trim();
  return {
    ...(baseUrl ? { trustedReleaseBaseUrls: [baseUrl] } : {}),
    allowPrivateHttpReleaseBase: allowPrivateHttp,
    requireTrustedReleaseBase: Boolean(options?.requireTrustedReleaseBase ?? baseUrl),
  };
}

/** Classify whether an IM origin is permitted to offer client and node installation materials.
 *
 * Args:
 *   originUrl: Parsed IM origin URL.
 *   allowPrivateHttp: Whether RFC1918/RFC4193/`.local` cleartext HTTP is explicitly enabled.
 * Returns:
 *   `'allowed'`, `'private_http_disabled'`, or `'public_http_rejected'`.
 */
export function classifyInstallOrigin(originUrl: URL, allowPrivateHttp = false): InstallOriginStatus {
  const security = classifyOriginSecurity(originUrl.origin);
  if (security.kind === 'https' || security.kind === 'loopback_http') return 'allowed';
  if (security.kind === 'private_http') {
    return allowPrivateHttp ? 'allowed' : 'private_http_disabled';
  }
  return 'public_http_rejected';
}

function parseIosDownloadUrl(raw?: string): { download_url: string } | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    return { download_url: parsed.toString() };
  } catch {
    return null;
  }
}

/** Read the selected platform's verified metadata.
 *
 * Args:
 *   directory: Deployment's release selection directory.
 *   platform: Registered platform, or undefined for the original Unix package.
 *   options: Optional private-HTTP and self-hosted release base configuration.
 * Returns:
 *   Manifest matching the requested platform, or null when unavailable.
 */
export function releaseManifest(directory: string, platform?: string, options?: InstallReleaseOptions) {
  if (platform !== undefined && !Object.hasOwn(platformManifests, platform)) return null;
  const declaration =
    platform === undefined
      ? serviceHttp.unix
      : platformManifests[platform as keyof typeof platformManifests];
  const filename = declaration.route.url.split('/').at(-1)!;
  const parseOpts = manifestParseOptions(options);
  try {
    const data: unknown = JSON.parse(readFileSync(join(directory, filename), 'utf8'));
    const local = declaration.decode(data, parseOpts);
    if (local) return local;
  } catch { /* Fall through to optional official release registry. */ }
  if (parseOpts.requireTrustedReleaseBase) return null;
  return options?.officialReleases?.get(platform) ?? null;
}

/** Return whether the local release directory currently holds any valid release manifest. */
export function hasLocalReleaseManifest(directory: string, options?: InstallReleaseOptions): boolean {
  const localOnly: InstallReleaseOptions = {
    allowPrivateHttp: options?.allowPrivateHttp,
    releaseBaseUrl: options?.releaseBaseUrl,
    requireTrustedReleaseBase: options?.requireTrustedReleaseBase,
  };
  if (releaseManifest(directory, undefined, localOnly) !== null) return true;
  for (const platform of Object.keys(platformManifests)) {
    if (releaseManifest(directory, platform, localOnly) !== null) return true;
  }
  return false;
}

/** Format the Unix recovery command using the configured public IM origin. */
export function unixInstallCommand(origin: string) {
  return `curl -fsSL ${quote(new URL(origin).origin + '/install.sh')} -o /tmp/nano-install.sh && bash /tmp/nano-install.sh`;
}

/** Resolve the effective IM origin and release options across public, onboarding, SSR, and update routes. */
export function resolveInstallOriginAndOpts(
  ctx: ImContext,
  baseOpts?: Partial<InstallReleaseOptions>,
): { origin: string; options: InstallReleaseOptions } {
  const opts: InstallReleaseOptions = {
    trackDownloads: baseOpts?.trackDownloads ?? !!ctx.usage?.options.acceptToken,
    allowPrivateHttp: baseOpts?.allowPrivateHttp ?? ctx.allowPrivateHttp,
    releaseBaseUrl: baseOpts?.releaseBaseUrl ?? ctx.releaseBaseUrl,
    officialReleases: baseOpts?.officialReleases ?? ctx.officialReleases,
  };
  if (ctx.soloMode) {
    const synced = soloShareOrigin(ctx.db);
    if (synced) {
      const sec = classifyOriginSecurity(synced);
      if (
        (sec.kind === 'https' || sec.kind === 'private_http' || sec.kind === 'loopback_http') &&
        sec.normalizedOrigin
      ) {
        return {
          origin: sec.normalizedOrigin,
          options: { ...opts, allowPrivateHttp: true },
        };
      }
    }
  }
  return { origin: ctx.publicUrl, options: opts };
}

function resolveHeadlessUnix(
  originStatus: InstallOriginStatus,
  directory: string,
  options?: InstallReleaseOptions,
): {
  headlessUnix: HeadlessUnixInstall | null;
  offlinePlatforms: HeadlessUnixPlatform[];
  releaseMode: 'official' | 'private';
} {
  const privateSource = Boolean(options?.releaseBaseUrl?.trim());
  const loadedOfflineManifests = originStatus === 'allowed'
    ? headlessUnixPlatforms
        .map(platform => releaseManifest(directory, platform, options))
        .filter((manifest): manifest is Extract<ReleaseManifest, { platform: HeadlessUnixPlatform }> =>
          manifest !== null && isHeadlessUnixPlatform(manifest.platform),
        )
    : [];
  const offlinePlatforms = loadedOfflineManifests.map(manifest => manifest.platform);
  const hasPrivateOfflineManifest = loadedOfflineManifests.some(manifest => Boolean(manifest.release_base_url));
  if (originStatus !== 'allowed') {
    return {
      headlessUnix: null,
      offlinePlatforms: [],
      releaseMode: privateSource ? 'private' : 'official',
    };
  }
  if (privateSource) {
    return {
      headlessUnix: offlinePlatforms.length > 0 ? { mode: 'offline', platforms: offlinePlatforms } : null,
      offlinePlatforms,
      releaseMode: 'private',
    };
  }
  const onlineManifest = releaseManifest(directory, undefined, options);
  const onlineValid = onlineManifest !== null && onlineManifest.release_base_url === undefined;
  if (onlineValid) {
    return {
      headlessUnix: { mode: 'online', platforms: [...headlessUnixPlatforms] },
      offlinePlatforms,
      releaseMode: 'official',
    };
  }
  if (offlinePlatforms.length > 0) {
    return {
      headlessUnix: { mode: 'offline', platforms: offlinePlatforms },
      offlinePlatforms,
      releaseMode: hasPrivateOfflineManifest ? 'private' : 'official',
    };
  }
  return { headlessUnix: null, offlinePlatforms: [], releaseMode: 'official' };
}

/** Return whether the configured IM can currently serve `/install.sh` for the requested Unix platform. */
export function isUnixScriptInstallSupportedForPlatform(
  originUrl: URL,
  directory: string,
  platform?: string,
  options?: InstallReleaseOptions,
): boolean {
  const originStatus = classifyInstallOrigin(originUrl, options?.allowPrivateHttp);
  const { headlessUnix } = resolveHeadlessUnix(originStatus, directory, options);
  if (!headlessUnix) return false;
  if (platform === undefined) return true;
  if (isHeadlessUnixPlatform(platform)) return headlessUnix.platforms.includes(platform);
  return false;
}

/** Describe the explicitly selected installer using only validated release metadata.
 *
 * Args:
 *   origin: Configured public IM URL; request Host must not influence commands.
 *   directory: Deployment directory containing the verified manifest.
 *   iosDownloadUrl: Optional HTTPS iOS download URL.
 *   options: Optional private-HTTP and self-hosted release base configuration.
 * Returns:
 *   Installation availability and platform-specific download/connect materials for this IM.
 */
export function installMaterials(
  origin: string,
  directory: string,
  iosDownloadUrl?: string,
  options?: InstallReleaseOptions,
) {
  const originUrl = new URL(origin);
  const base = originUrl.origin;
  const origin_status = classifyInstallOrigin(originUrl, options?.allowPrivateHttp);
  const originAllowed = origin_status === 'allowed';
  const { headlessUnix, releaseMode } = resolveHeadlessUnix(origin_status, directory, options);
  const windows = originAllowed ? releaseManifest(directory, 'win32-x64', options) : null;
  const windows_x64 = windows?.platform === 'win32-x64' && originUrl.protocol === 'https:' && !windows.release_base_url
    ? { download_url: windows.installer.download_url, connect_url: `crewden://connect?origin=${encodeURIComponent(base)}` }
    : null;
  const macDesktop = originAllowed ? releaseManifest(directory, 'desktop-darwin-arm64', options) : null;
  const winDesktop = originAllowed ? releaseManifest(directory, 'desktop-win32-x64', options) : null;
  const desktopConnectUrl = `crewden-desktop://connect?origin=${encodeURIComponent(base)}`;
  const desktop_darwin_arm64 = macDesktop?.platform === 'desktop-darwin-arm64'
    ? { download_url: installerLink(base, macDesktop.installer.download_url, options?.trackDownloads), connect_url: desktopConnectUrl, version: macDesktop.version, macos_distribution: macDesktop.macos_distribution ?? 'unnotarized' }
    : null;
  const desktop_win32_x64 = winDesktop?.platform === 'desktop-win32-x64'
    ? { download_url: installerLink(base, winDesktop.installer.download_url, options?.trackDownloads), connect_url: desktopConnectUrl, version: winDesktop.version }
    : null;
  const ios = parseIosDownloadUrl(iosDownloadUrl);
  const hasPrivateManifest =
    releaseMode === 'private' ||
    Boolean(macDesktop?.release_base_url) ||
    Boolean(winDesktop?.release_base_url);
  const release_source: InstallReleaseSource = hasPrivateManifest ? 'private' : 'official';
  return {
    available: headlessUnix !== null,
    origin: base,
    command: unixInstallCommand(base),
    script_url: base + '/install.sh',
    origin_status,
    release_source,
    headless_unix: headlessUnix,
    windows_x64,
    desktop_darwin_arm64,
    desktop_win32_x64,
    ios,
  };
}

/** Normalize shell installer templates to LF so Windows hosts never serve CRLF bash scripts. */
export function normalizeShellScriptLineEndings(template: string): string {
  return template.replace(/\r\n/g, '\n');
}

/** Register metadata and script routes without serving package bytes.
 *
 * Args:
 *   app: IM HTTP server.
 *   ctx: IM context with the configured public URL.
 *   directory: Deployment directory containing the verified manifest.
 *   iosDownloadUrl: Optional HTTPS store/distribution URL for the iOS client.
 */
export function registerInstallRoutes(app: FastifyInstance, ctx: ImContext, directory: string, iosDownloadUrl?: string) {
  const waitIfNeeded = async (activeOpts: InstallReleaseOptions) => {
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
  };
  app.route({ ...jsonRouteOptions(onboardingHttp.install), handler: async (_req, reply) => {
    const { origin, options: activeOpts } = resolveInstallOriginAndOpts(ctx);
    await waitIfNeeded(activeOpts);
    return reply.header('Cache-Control', 'no-store').send(installMaterials(origin, directory, iosDownloadUrl, activeOpts));
  } });
  app.get(serviceHttp.script.url, async (_req, reply) => {
    const { origin, options: activeOpts } = resolveInstallOriginAndOpts(ctx);
    await waitIfNeeded(activeOpts);
    const originUrl = new URL(origin);
    const originStatus = classifyInstallOrigin(originUrl, activeOpts.allowPrivateHttp);
    const { headlessUnix, offlinePlatforms, releaseMode } = resolveHeadlessUnix(originStatus, directory, activeOpts);
    if (!headlessUnix) fail(503, 'Computer installer is not published yet');
    const security = classifyOriginSecurity(originUrl.origin);
    const allowPrivateHttpDownload =
      security.kind === 'loopback_http' || Boolean(activeOpts.allowPrivateHttp);
    const template = normalizeShellScriptLineEndings(readFileSync(new URL('../assets/install.sh', import.meta.url), 'utf8'));
    const rendered = template
      .replace('__NANO_ORIGIN__', quote(originUrl.origin))
      .replace('__NANO_RELEASE_MODE__', quote(releaseMode))
      .replace('__NANO_OFFLINE_PLATFORMS__', quote(offlinePlatforms.join(' ')))
      .replace('__NANO_ALLOW_PRIVATE_HTTP_DOWNLOAD__', quote(allowPrivateHttpDownload ? '1' : '0'));
    return reply.header('Cache-Control', 'no-store').type('text/x-shellscript').send(rendered);
  });
  app.get(serviceHttp.unix.route.url, async (_req, reply) => {
    const { options: activeOpts } = resolveInstallOriginAndOpts(ctx);
    await waitIfNeeded(activeOpts);
    const manifest = releaseManifest(directory, undefined, activeOpts);
    if (!manifest) fail(503, 'Computer installer is not published yet');
    return reply.header('Cache-Control', 'no-store').send(manifest);
  });
  for (const [platform, declaration] of Object.entries(platformManifests)) {
    const unavailableMessage =
      platform === 'win32-x64' ? 'Windows installer is not published yet'
      : platform === 'desktop-darwin-arm64' ? 'macOS Desktop installer is not published yet'
      : platform === 'desktop-win32-x64' ? 'Windows Desktop installer is not published yet'
      : `Headless installer (${platform}) is not published yet`;
    app.get(declaration.route.url, async (_req, reply) => {
      const { options: activeOpts } = resolveInstallOriginAndOpts(ctx);
      await waitIfNeeded(activeOpts);
      const manifest = releaseManifest(directory, platform, activeOpts);
      if (!manifest) fail(503, unavailableMessage);
      return reply.header('Cache-Control', 'no-store').send(manifest);
    });
  }
  if (ctx.releaseBaseUrl) {
    // Only the publisher can stage a candidate on disk. Verify it against this running IM before promotion.
    app.get<{Params: {id: string; manifest: string}}>(serviceHttp.candidate.url, (req, reply) => {
      const { id, manifest: manifestName } = req.params;
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return reply.code(404).send();
      const platform = privateCandidateManifests[manifestName];
      if (!platform) return reply.code(404).send();
      const candidateOpts: InstallReleaseOptions = {
        allowPrivateHttp: ctx.allowPrivateHttp,
        releaseBaseUrl: ctx.releaseBaseUrl,
        requireTrustedReleaseBase: true,
      };
      const manifest = releaseManifest(join(directory, '.activate-' + id), platform, candidateOpts);
      if (!manifest || classifyInstallOrigin(new URL(ctx.publicUrl), ctx.allowPrivateHttp) !== 'allowed') {
        fail(409, 'IM cannot offer this candidate. Check the manifest directory, release base and private HTTP configuration.');
      }
      return reply.header('Cache-Control', 'no-store').send(manifest);
    });
  }
  // Old scripts still request the IM path; redirect without reading the archive.
  app.get(serviceHttp.archiveRedirect.url, async (_req, reply) => {
    const { options: activeOpts } = resolveInstallOriginAndOpts(ctx);
    await waitIfNeeded(activeOpts);
    const manifest = releaseManifest(directory, undefined, activeOpts);
    if (!manifest) fail(503, 'Computer installer is not published yet');
    return reply.header('Cache-Control', 'no-store').redirect(manifest.download_url, 302);
  });
}
