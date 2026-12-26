import { onboardingHttp } from '@nano/product-contracts/im-onboarding-http';
import { publicInstall, readBootstrap } from '@nano/product-contracts/im-bootstrap';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { MacInstallGuide } from '../../desktop/mac-install-guide';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronDown, Copy, Download, Play } from 'lucide-react';
import { isDesktopClient } from '../../desktop/desktop-context';
import { useTranslation } from '../../i18n';
import { copyText } from '../../clipboard';
import { accountEnabled, useAuthStore } from '../auth/auth-store';
import {
  describeOriginUnavailableReason,
  describeUnixUnavailableReason,
  formatHeadlessPlatforms,
  publishedHeadlessPlatformsForOs,
} from '../onboarding/install-availability';
import type { PublicInstallMaterials } from '../onboarding/onboarding-api';
import './public-download-section.css';

export type VisitorPlatform = 'macos' | 'windows' | 'ios' | 'other';

/** Detect the visitor's current client OS so the homepage recommends the matching build first. */
export function detectVisitorPlatform(
  nav?: Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>,
): VisitorPlatform {
  const target = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined);
  if (!target) return 'other';
  const ua = target.userAgent ?? '';
  const platform = target.platform ?? '';
  if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && (target.maxTouchPoints ?? 0) > 1)) {
    return 'ios';
  }
  if (/Windows/i.test(ua) || /^Win/i.test(platform)) {
    return 'windows';
  }
  if (/Macintosh|Mac OS X/i.test(ua) || /^Mac/i.test(platform)) {
    return 'macos';
  }
  return 'other';
}

function readPublicInstallBootstrap(): PublicInstallMaterials | null {
  return typeof document === 'undefined' ? null : readBootstrap(document, publicInstall);
}

/** Load public client download metadata from HTML bootstrap (0 network calls on Web) or loopback/dev API. */
export function usePublicInstallMaterials() {
  const [materials, setMaterials] = useState<PublicInstallMaterials | null>(() => readPublicInstallBootstrap());
  const [loaded, setLoaded] = useState<boolean>(() => readPublicInstallBootstrap() !== null);

  useEffect(() => {
    const bootstrapped = readPublicInstallBootstrap();
    if (bootstrapped) {
      setMaterials(bootstrapped);
      setLoaded(true);
      return;
    }
    const shouldFetchFallback = isDesktopClient() || Boolean(import.meta.env.DEV && !import.meta.env.VITEST);
    if (!shouldFetchFallback || typeof globalThis.fetch !== 'function') {
      setLoaded(true);
      return;
    }
    const controller = new AbortController();
    const install = onboardingHttp.install.request({});
    Promise.resolve(
      fetchImHttp(install.path, {
        ...install.init,
        credentials: 'same-origin',
        signal: controller.signal,
      }),
    )
      .then(async response => {
        if (!response || !response.ok) return null;
        return install.decode(await response.json());
      })
      .then(data => {
        if (!controller.signal.aborted && data && typeof data === 'object') {
          setMaterials(data);
        }
      })
      .catch(() => {
        /* Keep graceful fallback actions when offline. */
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoaded(true);
      });

    return () => controller.abort();
  }, []);

  return { materials, loaded };
}

function AppleGlyph() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.81-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M15.96 6.32c.67-.81 1.12-1.94 1-3.07-.96.04-2.13.64-2.82 1.45-.61.7-.15 1.85-1.01 2.96 1.07.08 2.16-.53 2.83-1.34" />
    </svg>
  );
}

function WindowsGlyph() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M3 3h8.5v8.5H3V3zm9.5 0H21v8.5h-8.5V3zM3 12.5h8.5V21H3v-8.5zm9.5 0H21V21h-8.5v-8.5z" />
    </svg>
  );
}

function IphoneGlyph() {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="6" y="2" width="12" height="20" rx="3" />
      <line x1="10" y1="18" x2="14" y2="18" />
    </svg>
  );
}

function useIsMobileViewport(): boolean {
  const [mobile, setMobile] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return window.matchMedia('(max-width: 640px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(max-width: 640px)');
    setMobile(mq.matches);
    const onChange = (event: MediaQueryListEvent) => setMobile(event.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return mobile;
}

/** Render the focused Hero primary/secondary CTA pair matched to the visitor's detected OS. */
export function HeroDownloadActions({
  materials,
  hasWalkthrough = false,
  onWatch,
  hasHeroVideo = false,
  onOpenTrailer,
}: {
  materials: PublicInstallMaterials | null;
  hasWalkthrough?: boolean;
  onWatch(): void;
  hasHeroVideo?: boolean;
  onOpenTrailer?(): void;
}) {
  const { t } = useTranslation();
  const dl = (key: string, opts?: Record<string, unknown>) => t(`crewdenDownload.${key}`, opts);
  const user = useAuthStore(s => s.user);
  const [platform] = useState<VisitorPlatform>(() => detectVisitorPlatform());
  const isMobileViewport = useIsMobileViewport();
  const webEntryPath = user ? (accountEnabled(user) ? '/chat' : '/membership') : '/join';
  const webEntryLabel = user ? dl('openWorkspace') : t('teamJoin.siteJoin');
  const trailerPill =
    hasHeroVideo && onOpenTrailer ? (
      <button
        type="button"
        className="crew-trailer-pill"
        onClick={onOpenTrailer}
        data-testid="hero-trailer-pill"
      >
        <span className="crew-trailer-pill-disc" aria-hidden="true">
          <Play fill="currentColor" size={10} />
        </span>
        <span>{t('crewdenHome.video.heroPill')}</span>
      </button>
    ) : null;

  if (isDesktopClient()) {
    return (
      <div className="crew-hero-cta-group">
        <div className="crew-actions">
          <Link className="crew-primary" to={user ? (accountEnabled(user) ? '/chat' : '/membership') : '/login'}>
            {user ? dl('openWorkspace') : t('auth.login.submit')}
          </Link>
          <button type="button" className="crew-secondary-cta" onClick={onWatch}>
            {hasWalkthrough && <Play size={14} aria-hidden="true" />}
            <span>{hasWalkthrough ? t('crewdenHome.watchWalkthrough') : t('crewdenHome.exploreCapabilities')}</span>
          </button>
          {trailerPill}
        </div>
      </div>
    );
  }

  const mac = platform === 'macos' ? materials?.desktop_darwin_arm64 : null;
  const macDownload = mac?.download_url;
  const win = platform === 'windows' ? materials?.desktop_win32_x64 : null;
  const iosDownload = platform === 'ios' ? materials?.ios?.download_url : undefined;
  // On narrow mobile viewports, avoid pushing a desktop DMG/EXE installer as the primary Hero CTA.
  const suppressDesktopInstallerOnMobile = isMobileViewport && (platform === 'macos' || platform === 'windows');
  const matchedDownload = suppressDesktopInstallerOnMobile ? undefined : (macDownload || win?.download_url || iosDownload);

  if (matchedDownload) {
    const heroCtaLabel =
      platform === 'macos'
        ? dl('macosAction')
        : platform === 'windows'
          ? dl('heroWindows')
          : dl('heroIos');
    const heroMeta =
      platform === 'macos'
        ? dl('heroMetaMac')
        : platform === 'windows'
          ? dl('heroMetaWindows')
          : dl('heroMetaIos');
    const otherPlatformsLabel =
      platform === 'macos'
        ? dl('otherFromMac')
        : platform === 'windows'
          ? dl('otherFromWindows')
          : dl('otherFromIos');

    return (
      <div className="crew-hero-cta-group" data-testid="hero-smart-download">
        <div className="crew-actions">
          <a
            className="crew-primary crew-primary--download"
            href={matchedDownload}
            target="_blank"
            rel="noreferrer"
          >
            {platform === 'macos' ? <AppleGlyph /> : platform === 'windows' ? <WindowsGlyph /> : <IphoneGlyph />}
            <span>{heroCtaLabel}</span>
          </a>
          <Link className="crew-secondary-cta" to={webEntryPath}>
            {webEntryLabel}
          </Link>
          {trailerPill}
        </div>
        <div className="crew-hero-platforms">
          <span>{heroMeta}</span>
          {mac && <MacInstallGuide materials={mac} />}
          {win?.connect_url && (
            <a className="crew-hero-platforms-link" href={win.connect_url}>
              {dl('windowsConnect')}
            </a>
          )}
          <a className="crew-hero-platforms-link" href="#download">
            {otherPlatformsLabel}
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="crew-hero-cta-group" data-testid="hero-default-actions">
      <div className="crew-actions">
        <a className="crew-primary crew-primary--download" href="#download">
          <Download size={16} strokeWidth={2.2} aria-hidden="true" />
          <span>{t('crewdenHome.finale.ctaPrimary')}</span>
        </a>
        <Link className="crew-secondary-cta" to={webEntryPath}>
          {webEntryLabel}
        </Link>
        {trailerPill}
      </div>
      {platform === 'ios' && (
        <div className="crew-hero-platforms">
          <span>{dl('iosSoonHeroHint')}</span>
        </div>
      )}
    </div>
  );
}

/** Multi-platform client download hub (macOS · Windows · iOS + lightweight background node). */
export function PublicDownloadSection({
  materials,
  requirementsText,
}: {
  materials: PublicInstallMaterials | null;
  requirementsText?: string;
}) {
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith('zh');
  const dl = (key: string, opts?: Record<string, unknown>) => t(`crewdenDownload.${key}`, opts);
  const user = useAuthStore(s => s.user);
  const [platform] = useState<VisitorPlatform>(() => detectVisitorPlatform());
  const [headlessOpen, setHeadlessOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  const webEntryPath = user ? (accountEnabled(user) ? '/chat' : '/membership') : '/join';
  const webEntryLabel = user ? dl('openWorkspace') : t('teamJoin.siteJoin');
  const mac = materials?.desktop_darwin_arm64 ?? null;
  const win = materials?.desktop_win32_x64 ?? null;
  const ios = materials?.ios ?? null;
  const unixCommand = materials?.available ? materials.command : '';
  const originUnavailableReason = describeOriginUnavailableReason(materials, zh);
  const publishedHeadless = publishedHeadlessPlatformsForOs(materials, 'any');
  const disabledDesktopLabel = originUnavailableReason
    ? (zh ? '未开放下载' : 'Unavailable for this address')
    : materials?.release_source === 'private'
      ? (zh ? '当前服务未提供' : 'Not provided')
      : dl('desktopUnpublished');

  async function copyCommand() {
    if (!unixCommand) return;
    const ok = await copyText(unixCommand);
    setCopied(ok);
    if (ok) window.setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="crew-download-shell" id="download" aria-labelledby="crew-download-title">
      <div className="crew-download-head">
        <div className="crew-download-head-copy">
          <h3 id="crew-download-title">{dl('sectionTitle')}</h3>
          <p>{dl('sectionSubtitle')}</p>
        </div>
        <Link className="crew-secondary-cta crew-download-web-btn" to={webEntryPath}>
          {webEntryLabel}
        </Link>
      </div>

      {originUnavailableReason && (
        <div className="crew-headless-panel" role="status" data-testid="download-origin-status-notice">
          <p>{originUnavailableReason}</p>
        </div>
      )}

      <div className="crew-download-grid">
        <article
          className={`crew-plat-card${platform === 'macos' ? ' is-detected' : ''}`}
          data-testid="download-card-macos"
        >
          <div className="crew-plat-top">
            <span className="crew-plat-glyph">
              <AppleGlyph />
            </span>
            {platform === 'macos' && <span className="crew-plat-badge">{dl('currentDevice')}</span>}
          </div>
          <h4>macOS</h4>
          <div className="crew-plat-req">
            {dl('macosReq')}{mac && ` · v${mac.version}`}
          </div>
          {mac?.download_url && (
            <div className="crew-plat-subaction">
              <MacInstallGuide materials={mac} />
            </div>
          )}
          <p className="crew-plat-desc">{dl('macosDesc')}</p>
          {mac?.download_url ? (
            <a className="crew-plat-btn" href={mac.download_url} target="_blank" rel="noreferrer">
              {dl('macosAction')}
            </a>
          ) : (
            <span className="crew-plat-btn is-muted" aria-disabled="true">
              {disabledDesktopLabel}
            </span>
          )}
        </article>

        <article
          className={`crew-plat-card${platform === 'windows' ? ' is-detected' : ''}`}
          data-testid="download-card-windows"
        >
          <div className="crew-plat-top">
            <span className="crew-plat-glyph">
              <WindowsGlyph />
            </span>
            {platform === 'windows' && <span className="crew-plat-badge">{dl('currentDevice')}</span>}
          </div>
          <h4>Windows</h4>
          <div className="crew-plat-req">
            {win?.version ? `${dl('windowsReq')} · v${win.version}` : dl('windowsReq')}
          </div>
          {win?.connect_url && (
            <div className="crew-plat-subaction">
              <a className="crew-hero-platforms-link" href={win.connect_url}>
                {dl('windowsConnect')}
              </a>
            </div>
          )}
          <p className="crew-plat-desc">{dl('windowsDesc')}</p>
          {win?.download_url ? (
            <a className="crew-plat-btn" href={win.download_url} target="_blank" rel="noreferrer">
              {dl('windowsAction')}
            </a>
          ) : (
            <span className="crew-plat-btn is-muted" aria-disabled="true">
              {disabledDesktopLabel}
            </span>
          )}
        </article>

        <article
          className={`crew-plat-card${platform === 'ios' ? ' is-detected' : ''}`}
          data-testid="download-card-ios"
        >
          <div className="crew-plat-top">
            <span className="crew-plat-glyph">
              <IphoneGlyph />
            </span>
            {platform === 'ios' && <span className="crew-plat-badge">{dl('currentDevice')}</span>}
          </div>
          <h4>iOS</h4>
          <div className="crew-plat-req">{dl('iosReq')}</div>
          <p className="crew-plat-desc">{dl('iosDesc')}</p>
          {ios?.download_url ? (
            <a className="crew-plat-btn" href={ios.download_url} target="_blank" rel="noreferrer">
              {dl('iosAction')}
            </a>
          ) : (
            <span className="crew-plat-btn is-soon" aria-disabled="true">
              {dl('iosComingSoon')}
            </span>
          )}
        </article>
      </div>

      <div className="crew-headless-bar">
        <span>{requirementsText || dl('headlessPrompt')}</span>
        <button
          type="button"
          className="crew-headless-toggle"
          aria-expanded={headlessOpen}
          aria-controls="crew-headless-panel"
          onClick={() => setHeadlessOpen(prev => !prev)}
        >
          <span>{dl('headlessToggle')}</span>
          <ChevronDown />
        </button>
      </div>

      {headlessOpen && (
        <div className="crew-headless-panel" id="crew-headless-panel">
          <p>{dl('headlessBody')}</p>
          {unixCommand ? (
            <>
              {materials?.headless_unix && publishedHeadless.length > 0 && (
                <p data-testid="headless-supported-platforms">
                  {zh ? '当前已提供平台：' : 'Available platforms: '}
                  {formatHeadlessPlatforms(publishedHeadless, zh)}
                  {materials.headless_unix.mode === 'offline' ? (zh ? '（私有离线源）' : ' (private offline source)') : ''}
                </p>
              )}
              <div className="crew-headless-cmd-row">
                <pre>
                  <code>{unixCommand}</code>
                </pre>
                <button type="button" className="crew-headless-copy" onClick={() => void copyCommand()}>
                  {copied ? <Check size={14} /> : <Copy size={14} />}
                  <span>{copied ? t('nodeUpdate.copied') : t('computers.copyCommand')}</span>
                </button>
              </div>
            </>
          ) : (
            <p>{describeUnixUnavailableReason(materials, 'any', zh)}</p>
          )}
          {materials?.windows_x64?.download_url && (
            <div className="crew-headless-win-note">
              <span>{dl('headlessWindowsPrefix')} </span>
              <a href={materials.windows_x64.download_url} target="_blank" rel="noreferrer">
                {dl('headlessWindowsLink')}
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
