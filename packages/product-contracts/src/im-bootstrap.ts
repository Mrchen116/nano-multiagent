import { z } from 'zod';
import { identityHttp } from './im-identity-http.js';
import { headlessUnixPlatforms, macDistributions } from './node-update.js';

const windowsInstall = z.object({ download_url: z.string(), connect_url: z.string() });
const desktopInstall = windowsInstall.extend({ version: z.string(), macos_distribution: z.enum(macDistributions).optional() });
const iosInstall = z.object({ download_url: z.string() });
const installOriginStatus = z.enum(['allowed', 'private_http_disabled', 'public_http_rejected']);
const installReleaseSource = z.enum(['official', 'private']);
const headlessUnixInstall = z.object({
  mode: z.enum(['online', 'offline']),
  platforms: z.array(z.enum(headlessUnixPlatforms)),
});
const publicMediaItem = z.object({ video_url: z.string(), poster_url: z.string().optional() });

export const publicInstall = {
  id: 'nano-public-install',
  schema: z.object({
    available: z.boolean(), origin: z.string(), command: z.string(), script_url: z.string(),
    origin_status: installOriginStatus.optional(),
    release_source: installReleaseSource.optional(),
    headless_unix: headlessUnixInstall.nullish(),
    windows_x64: windowsInstall.nullish(), desktop_darwin_arm64: desktopInstall.nullish(),
    desktop_win32_x64: desktopInstall.nullish(), ios: iosInstall.nullish(),
  }),
} as const;
export const publicMedia = {
  id: 'nano-public-media',
  schema: z.object({
    hero: publicMediaItem.nullish(),
    hero_zh: publicMediaItem.nullish(),
    walkthrough: publicMediaItem.nullish(),
    walkthrough_en: publicMediaItem.nullish(),
  }),
} as const;
export const agentPage = {
  id: 'nano-page-bootstrap',
  schema: z.object({ session: identityHttp.login.session.browser, data: z.record(z.string(), z.unknown()) }),
} as const;

export type PublicInstallMaterials = z.output<typeof publicInstall.schema>;
export type PublicMediaItem = z.output<typeof publicMediaItem>;
export type PublicMediaMaterials = z.output<typeof publicMedia.schema>;
export type DesktopInstall = z.output<typeof desktopInstall>;
export type WindowsInstall = z.output<typeof windowsInstall>;
export type IosInstall = z.output<typeof iosInstall>;
export type InstallOriginStatus = z.output<typeof installOriginStatus>;
export type InstallReleaseSource = z.output<typeof installReleaseSource>;
export type HeadlessUnixInstall = z.output<typeof headlessUnixInstall>;
export type AgentPageBootstrap = z.output<typeof agentPage.schema>;

/** Embed a validated payload as inert JSON in an HTML script element. */
export function renderBootstrap<S extends z.ZodType>(contract: { id: string; schema: S }, value: z.input<NoInfer<S>>): string {
  const json = JSON.stringify(contract.schema.parse(value)).replace(/</g, '\\u003c');
  return `<script id="${contract.id}" type="application/json">${json}</script>`;
}

/** Read an optional embedded payload; missing or malformed data falls back to normal page loading. */
export function readBootstrap<S extends z.ZodType>(doc: Pick<Document, 'getElementById'>, contract: { id: string; schema: S }): z.output<S> | null {
  const text = doc.getElementById(contract.id)?.textContent;
  if (!text) return null;
  try {
    return contract.schema.parse(JSON.parse(text));
  } catch {
    return null;
  }
}
