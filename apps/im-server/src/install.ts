import { installerLink } from './desktop-downloads.js';
import { serviceHttp } from '@nano/product-contracts/im-service-http';
import { onboardingHttp } from '@nano/product-contracts/im-onboarding-http';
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
  type ParseReleaseManifestOptions,
} from '@nano/product-contracts';
import type { OfficialReleaseRegistry } from './official-release.js';

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
export const defaultReleaseDirectory = fileURLToPath(new URL('../../../dist/node-release/', import.meta.url));

export interface InstallReleaseOptions {
  trackDownloads?: boolean;
  allowPrivateHttp?: boolean;
  allowSoloUnixPrivateHttp?: boolean;
  releaseBaseUrl?: string;
  officialReleases?: OfficialReleaseRegistry;
}

const desktopManifests = {
  'win32-x64':serviceHttp.windows, 'desktop-darwin-arm64':serviceHttp.macDesktop,
  'desktop-win32-x64':serviceHttp.windowsDesktop,
};

function manifestParseOptions(options?: InstallReleaseOptions): ParseReleaseManifestOptions {
  const allowPrivateHttp = Boolean(options?.allowPrivateHttp);
  const baseUrl = options?.releaseBaseUrl?.trim();
  return {
    ...(baseUrl ? { trustedReleaseBaseUrls: [baseUrl] } : {}),
    allowPrivateHttpReleaseBase: allowPrivateHttp,
  };
}

function allowsDesktopConnectOrigin(originUrl: URL, allowPrivateHttp = false): boolean {
  const security = classifyOriginSecurity(originUrl.origin);
  return (
    security.kind === 'https' ||
    security.kind === 'loopback_http' ||
    (allowPrivateHttp && security.kind === 'private_http')
  );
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
  if (platform !== undefined && !Object.hasOwn(desktopManifests,platform)) return null;
  const declaration = platform === undefined ? serviceHttp.unix : desktopManifests[platform as keyof typeof desktopManifests];
  const filename = declaration.route.url.split('/').at(-1)!;
  try {
    const data: unknown = JSON.parse(readFileSync(join(directory, filename), 'utf8'));
    const local = declaration.decode(data, manifestParseOptions(options));
    if (local) return local;
  } catch { /* Fall through to optional official release registry. */ }
  return options?.officialReleases?.get(platform) ?? null;
}

/** Return whether the local release directory currently holds any valid release manifest. */
export function hasLocalReleaseManifest(directory: string, options?: InstallReleaseOptions): boolean {
  const localOnly: InstallReleaseOptions = {
    allowPrivateHttp: options?.allowPrivateHttp,
    releaseBaseUrl: options?.releaseBaseUrl,
  };
  return (
    releaseManifest(directory, undefined, localOnly) !== null ||
    releaseManifest(directory, 'win32-x64', localOnly) !== null ||
    releaseManifest(directory, 'desktop-darwin-arm64', localOnly) !== null ||
    releaseManifest(directory, 'desktop-win32-x64', localOnly) !== null
  );
}

/** Format the Unix recovery command using the configured public IM origin. */
export function unixInstallCommand(origin: string) {
  return `curl -fsSL ${quote(new URL(origin).origin + '/install.sh')} -o /tmp/nano-install.sh && bash /tmp/nano-install.sh`;
}

function isUnixScriptInstallSupported(originUrl: URL, directory: string, options?: InstallReleaseOptions): boolean {
  const security = classifyOriginSecurity(originUrl.origin);
  const originAllowed =
    security.kind === 'https' ||
    security.kind === 'loopback_http' ||
    (Boolean(options?.allowSoloUnixPrivateHttp) && security.kind === 'private_http');
  if (!originAllowed) return false;
  const manifest = releaseManifest(directory, undefined, options);
  return manifest !== null && manifest.release_base_url === undefined;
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
  const available = isUnixScriptInstallSupported(originUrl, directory, options);
  const windows = releaseManifest(directory, 'win32-x64', options);
  const windows_x64 = windows?.platform === 'win32-x64' && originUrl.protocol === 'https:' && !windows.release_base_url
    ? { download_url: windows.installer.download_url, connect_url: `crewden://connect?origin=${encodeURIComponent(base)}` }
    : null;
  const macDesktop = releaseManifest(directory, 'desktop-darwin-arm64', options);
  const winDesktop = releaseManifest(directory, 'desktop-win32-x64', options);
  const desktopAllowed = allowsDesktopConnectOrigin(originUrl, options?.allowPrivateHttp);
  const desktopConnectUrl = `crewden-desktop://connect?origin=${encodeURIComponent(base)}`;
  const desktop_darwin_arm64 = macDesktop?.platform === 'desktop-darwin-arm64' && desktopAllowed
    ? { download_url: installerLink(base, macDesktop.installer.download_url, options?.trackDownloads), connect_url: desktopConnectUrl, version: macDesktop.version, macos_distribution: macDesktop.macos_distribution ?? 'unnotarized' }
    : null;
  const desktop_win32_x64 = winDesktop?.platform === 'desktop-win32-x64' && desktopAllowed
    ? { download_url: installerLink(base, winDesktop.installer.download_url, options?.trackDownloads), connect_url: desktopConnectUrl, version: winDesktop.version }
    : null;
  const ios = parseIosDownloadUrl(iosDownloadUrl);
  return {
    available,
    origin: base,
    command: unixInstallCommand(base),
    script_url: base + '/install.sh',
    windows_x64,
    desktop_darwin_arm64,
    desktop_win32_x64,
    ios,
  };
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
  const opts: InstallReleaseOptions = {
    trackDownloads: !!ctx.usage?.options.acceptToken,
    allowPrivateHttp: ctx.allowPrivateHttp,
    releaseBaseUrl: ctx.releaseBaseUrl,
    officialReleases: ctx.officialReleases,
  };
  const resolveInstallOriginAndOpts = (): { origin: string; options: InstallReleaseOptions } => {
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
            options: { ...opts, allowPrivateHttp: true, allowSoloUnixPrivateHttp: true },
          };
        }
      }
    }
    return { origin: ctx.publicUrl, options: opts };
  };
  app.route({ ...jsonRouteOptions(onboardingHttp.install), handler: async (_req, reply) => {
    const { origin, options: activeOpts } = resolveInstallOriginAndOpts();
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    return reply.header('Cache-Control', 'no-store').send(installMaterials(origin, directory, iosDownloadUrl, activeOpts));
  } });
  app.get(serviceHttp.script.url, async (_req, reply) => {
    const { origin, options: activeOpts } = resolveInstallOriginAndOpts();
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    const originUrl = new URL(origin);
    if (!isUnixScriptInstallSupported(originUrl, directory, activeOpts)) fail(503, 'Computer installer is not published yet');
    const template = readFileSync(new URL('../assets/install.sh', import.meta.url), 'utf8');
    return reply.header('Cache-Control', 'no-store').type('text/x-shellscript')
      .send(template.replace('__NANO_ORIGIN__', quote(originUrl.origin)));
  });
  app.get(serviceHttp.unix.route.url, async (_req, reply) => {
    const { options: activeOpts } = resolveInstallOriginAndOpts();
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    const manifest = releaseManifest(directory, undefined, activeOpts);
    if (!manifest) fail(503, 'Computer installer is not published yet');
    return reply.header('Cache-Control', 'no-store').send(manifest);
  });
  app.get(serviceHttp.windows.route.url, async (_req, reply) => {
    const { options: activeOpts } = resolveInstallOriginAndOpts();
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    const manifest = releaseManifest(directory, 'win32-x64', activeOpts);
    if (!manifest) fail(503, 'Windows installer is not published yet');
    return reply.header('Cache-Control', 'no-store').send(manifest);
  });
  app.get(serviceHttp.macDesktop.route.url, async (_req, reply) => {
    const { options: activeOpts } = resolveInstallOriginAndOpts();
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    const manifest = releaseManifest(directory, 'desktop-darwin-arm64', activeOpts);
    if (!manifest) fail(503, 'macOS Desktop installer is not published yet');
    return reply.header('Cache-Control', 'no-store').send(manifest);
  });
  if (opts.releaseBaseUrl) {
    // Only the publisher can stage a candidate on disk. Verify it against this running IM before promotion.
    app.get<{Params: {id: string}}>(serviceHttp.candidate.route.url, (req, reply) => {
      const {id} = req.params;
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) return reply.code(404).send();
      const manifest = releaseManifest(join(directory, '.activate-' + id), 'desktop-win32-x64', opts);
      if (!manifest || !allowsDesktopConnectOrigin(new URL(ctx.publicUrl), opts.allowPrivateHttp)) {
        fail(409, 'IM cannot offer this candidate. Check the manifest directory, release base and private HTTP configuration.');
      }
      return reply.header('Cache-Control', 'no-store').send(manifest);
    });
  }
  app.get(serviceHttp.windowsDesktop.route.url, async (_req, reply) => {
    const { options: activeOpts } = resolveInstallOriginAndOpts();
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    const manifest = releaseManifest(directory, 'desktop-win32-x64', activeOpts);
    if (!manifest) fail(503, 'Windows Desktop installer is not published yet');
    return reply.header('Cache-Control', 'no-store').send(manifest);
  });
  // Old scripts still request the IM path; redirect without reading the archive.
  app.get(serviceHttp.archiveRedirect.url, async (_req, reply) => {
    const { options: activeOpts } = resolveInstallOriginAndOpts();
    if (ctx.officialReleases && !hasLocalReleaseManifest(directory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    const manifest = releaseManifest(directory, undefined, activeOpts);
    if (!manifest) fail(503, 'Computer installer is not published yet');
    return reply.header('Cache-Control', 'no-store').redirect(manifest.download_url, 302);
  });
}
