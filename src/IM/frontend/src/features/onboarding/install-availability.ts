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
  if (install?.origin_status === 'private_http_disabled') {
    return zh
      ? '当前服务使用内网明文 HTTP，且尚未开启内网接入支持。请管理员在服务端设置 IM_ALLOW_PRIVATE_HTTP=1 后重试。'
      : 'This service uses cleartext private-network HTTP without private HTTP support enabled. Ask your administrator to set IM_ALLOW_PRIVATE_HTTP=1 and retry.';
  }
  if (install?.origin_status === 'public_http_rejected') {
    return zh
      ? '公网地址必须使用 HTTPS 访问，明文 HTTP 不可开放客户端与节点安装入口。请为该服务配置 HTTPS 反向代理。'
      : 'Public deployments require HTTPS. Cleartext HTTP cannot serve client or node installers; configure an HTTPS reverse proxy.';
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
  if (install?.release_source === 'private') {
    return zh
      ? '当前服务使用自托管私有软件源，尚未托管轻量后台节点离线安装包。'
      : 'This service uses a self-hosted private release source and has not published offline background node packages yet.';
  }
  return zh
    ? '当前服务尚未发布后台节点安装包，请稍后重试。'
    : 'This service has not published a background node installer yet. Please check again later.';
}

export function describeDesktopUnavailableReason(
  install: PublicInstallMaterials | null | undefined,
  os: 'macos' | 'windows',
  zh: boolean,
): string {
  const originReason = describeOriginUnavailableReason(install, zh);
  if (originReason) return originReason;
  const label = os === 'macos' ? 'macOS' : 'Windows';
  if (install?.release_source === 'private') {
    return zh
      ? `当前私有软件源未提供 ${label} Desktop 安装包。`
      : `This private release source does not publish a ${label} Desktop installer.`;
  }
  return zh
    ? `当前服务暂未发布 ${label} Desktop 安装包。`
    : `This service has not published a ${label} Desktop installer yet.`;
}

/** Whether the Windows lightweight tab should guide users to Windows Desktop (private HTTP or private source). */
export function shouldGuideWindowsToDesktop(install: PublicInstallMaterials | null | undefined): boolean {
  if (!install || install.windows_x64) return false;
  if (install.origin_status && install.origin_status !== 'allowed') return false;
  return install.release_source === 'private' || install.origin.startsWith('http://');
}
