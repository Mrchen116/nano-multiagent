import {
  isHeadlessUnixPlatform,
  type HeadlessUnixPlatform,
} from '@nano/product-contracts/node-update';
import type { PublicInstallMaterials } from './onboarding-api';

export type UnixTargetOs = 'macos' | 'linux' | 'any';

const PLATFORM_LABELS: Record<HeadlessUnixPlatform, { zh: string; en: string }> = {
  'headless-linux-x64': { zh: 'Linux x64', en: 'Linux x64' },
  'headless-linux-arm64': { zh: 'Linux arm64', en: 'Linux arm64' },
  'headless-darwin-arm64': { zh: 'macOS Apple Silicon (arm64)', en: 'macOS Apple Silicon (arm64)' },
  'headless-darwin-x64': { zh: 'macOS Intel (x64)', en: 'macOS Intel (x64)' },
};

export function formatHeadlessPlatforms(platforms: readonly HeadlessUnixPlatform[], zh: boolean): string {
  return platforms.map(p => (zh ? PLATFORM_LABELS[p].zh : PLATFORM_LABELS[p].en)).join(' · ');
}

export function publishedHeadlessPlatformsForOs(
  install: PublicInstallMaterials | null | undefined,
  os: UnixTargetOs,
): HeadlessUnixPlatform[] {
  if (!install?.available) return [];
  const all = install.headless_unix?.platforms ?? [
    'headless-linux-x64',
    'headless-linux-arm64',
    'headless-darwin-arm64',
    'headless-darwin-x64',
  ];
  if (os === 'any') return [...all];
  if (os === 'macos') return all.filter(p => p.startsWith('headless-darwin-'));
  return all.filter(p => p.startsWith('headless-linux-'));
}

export function isUnixHeadlessAvailableForOs(
  install: PublicInstallMaterials | null | undefined,
  os: UnixTargetOs,
): boolean {
  return publishedHeadlessPlatformsForOs(install, os).length > 0;
}

export function describeOriginUnavailableReason(
  install: PublicInstallMaterials | null | undefined,
  zh: boolean,
): string | null {
  if (install?.origin_status === 'private_http_disabled' || install?.origin_status === 'public_http_rejected') {
    return zh
      ? '当前服务暂未开放安装包下载，请联系管理员。'
      : 'Installer downloads are not enabled on this server. Please contact your administrator.';
  }
  return null;
}

export function describeUnixUnavailableReason(
  install: PublicInstallMaterials | null | undefined,
  os: UnixTargetOs,
  zh: boolean,
  exactPlatform?: string,
): string {
  const originReason = describeOriginUnavailableReason(install, zh);
  if (originReason) return originReason;

  const allPublished = install?.headless_unix?.platforms ?? [];
  if (
    exactPlatform &&
    isHeadlessUnixPlatform(exactPlatform) &&
    allPublished.length > 0 &&
    !allPublished.includes(exactPlatform)
  ) {
    const targetLabel = zh ? PLATFORM_LABELS[exactPlatform].zh : PLATFORM_LABELS[exactPlatform].en;
    const availableText = formatHeadlessPlatforms(allPublished, zh);
    return zh
      ? `当前服务未提供 ${targetLabel} 后台节点安装包（当前已提供：${availableText}）。`
      : `This service does not publish a background node installer for ${targetLabel} (currently available: ${availableText}).`;
  }
  if (os !== 'any' && allPublished.length > 0 && publishedHeadlessPlatformsForOs(install, os).length === 0) {
    const osLabel = os === 'macos' ? 'macOS' : 'Linux / WSL';
    const availableText = formatHeadlessPlatforms(allPublished, zh);
    return zh
      ? `当前服务未提供 ${osLabel} 后台节点安装包（当前已提供：${availableText}）。`
      : `This service does not publish a background node installer for ${osLabel} (currently available: ${availableText}).`;
  }
  return zh
    ? '当前服务暂未提供后台节点安装包，请稍后重试。'
    : 'Background node installer is not available on this server yet. Please check again later.';
}

export function describeDesktopUnavailableReason(
  install: PublicInstallMaterials | null | undefined,
  os: 'macos' | 'windows',
  zh: boolean,
): string {
  const originReason = describeOriginUnavailableReason(install, zh);
  if (originReason) return originReason;
  const label = os === 'macos' ? 'macOS' : 'Windows';
  return zh
    ? `当前服务暂未提供 ${label} Desktop 安装包。`
    : `${label} Desktop installer is not available on this server.`;
}

/** Whether the Windows lightweight tab should guide users to Windows Desktop (private HTTP or private source). */
export function shouldGuideWindowsToDesktop(install: PublicInstallMaterials | null | undefined): boolean {
  if (!install || install.windows_x64) return false;
  if (install.origin_status && install.origin_status !== 'allowed') return false;
  return install.release_source === 'private' || install.origin.startsWith('http://');
}
