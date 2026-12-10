import '@fontsource-variable/inter';
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { NanoBrand } from '../../app/shell/nano-brand';
import { useTranslation } from '../../i18n';
import { ProductHeader } from './product-header';
import { ProductStorySections } from './product-story';
import { HeroDownloadActions, usePublicInstallMaterials } from './public-download-section';
import { HeroMultiMachineStage, InteractiveHeroHeadline, type HeroStageMode } from './hero-stage';
import { AssistantPortrait } from './showcase-illustrations';
import {
  BrandCinemaStage,
  WalkthroughShowcase,
  resolveLocalizedPublicMedia,
  usePublicMediaMaterials,
} from './showcase-videos';
import { FeatureShowcase } from './feature-showcase';
import { isDesktopClient } from '../../desktop/desktop-context';
import { accountEnabled, useAuthStore } from '../auth/auth-store';
import { getCachedAuthConfig } from '../auth/use-auth-config';
import './public-home.css';

type ActiveVideo = 'none' | 'hero' | 'walkthrough';

function upsertMetaTag(attr: 'name' | 'property', key: string, content: string) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`) as HTMLMetaElement | null;
  const created = !el;
  const previous = el?.getAttribute('content') ?? null;
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute(attr, key);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
  return () => {
    if (created) el?.remove();
    else if (previous !== null) el?.setAttribute('content', previous);
  };
}

function upsertCanonicalLink(href: string) {
  let el = document.head.querySelector('link[rel="canonical"]') as HTMLLinkElement | null;
  const created = !el;
  const previous = el?.getAttribute('href') ?? null;
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', 'canonical');
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
  return () => {
    if (created) el?.remove();
    else if (previous !== null) el?.setAttribute('href', previous);
  };
}

/** Present the public product story while preserving returning users' entry route. */
export function PublicHomePage({ restoreSession = false }: { restoreSession?: boolean }) {
  const { t, i18n } = useTranslation();
  const location = useLocation();
  const text = (key: string) => t(`crewdenHome.${key}`);
  const user = useAuthStore(s => s.user);
  const hydrated = useAuthStore(s => s.hydrated);
  const hydrationError = useAuthStore(s => s.hydrationError);
  const sessionMode = useAuthStore(s => s.sessionMode);
  const { materials } = usePublicInstallMaterials();
  const media = usePublicMediaMaterials();
  const [activeVideo, setActiveVideo] = useState<ActiveVideo>('none');
  const [heroOpener, setHeroOpener] = useState<'hero' | 'finale'>('finale');
  const [heroMode, setHeroMode] = useState<HeroStageMode>('team');
  const desktop = isDesktopClient();
  const cachedAuthConfig = getCachedAuthConfig();

  const redirectTo =
    (restoreSession || desktop) && (hydrated || sessionMode === 'offline_cached') && user
      ? (accountEnabled(user) ? '/chat' : '/membership')
      : restoreSession && !user && cachedAuthConfig?.setup_required
        ? '/setup'
        : desktop && !user && (hydrated || hydrationError)
          ? '/login'
          : null;

  useEffect(() => {
    if ((restoreSession || desktop) && !hydrated) void useAuthStore.getState().hydrate();
  }, [restoreSession, desktop, hydrated]);

  useEffect(() => {
    if (typeof document === 'undefined' || redirectTo) return;
    const isZh = i18n.language?.startsWith('zh');
    const seoTitle = t('crewdenHome.seo.title');
    const seoDescription = t('crewdenHome.seo.description');
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const canonicalUrl = origin ? `${origin}/about` : '/about';
    const ogImageUrl = origin ? `${origin}/og-image.png` : '/og-image.png';
    const previousTitle = document.title;

    document.documentElement.lang = isZh ? 'zh-CN' : 'en';
    document.title = seoTitle;
    const restoreTags = [
      upsertMetaTag('name', 'description', seoDescription),
      upsertMetaTag('property', 'og:type', 'website'),
      upsertMetaTag('property', 'og:site_name', 'Crewden'),
      upsertMetaTag('property', 'og:title', seoTitle),
      upsertMetaTag('property', 'og:description', seoDescription),
      upsertMetaTag('property', 'og:image', ogImageUrl),
      upsertMetaTag('property', 'og:url', canonicalUrl),
      upsertMetaTag('property', 'og:locale', isZh ? 'zh_CN' : 'en_US'),
      upsertMetaTag('name', 'twitter:card', 'summary_large_image'),
      upsertMetaTag('name', 'twitter:title', seoTitle),
      upsertMetaTag('name', 'twitter:description', seoDescription),
      upsertMetaTag('name', 'twitter:image', ogImageUrl),
      upsertCanonicalLink(canonicalUrl),
    ];

    return () => {
      document.title = previousTitle;
      for (const restore of restoreTags) restore();
    };
  }, [i18n.language, redirectTo, t]);

  useEffect(() => {
    if (!location.hash) return;
    const targetId = location.hash.slice(1);
    if (!targetId) return;
    const el = document.getElementById(targetId);
    if (el && typeof el.scrollIntoView === 'function') {
      const reduced = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
    }
  }, [location.hash]);

  if (redirectTo) {
    return <Navigate to={redirectTo} replace />;
  }

  const { heroVideoUrl, walkthroughVideoUrl } = resolveLocalizedPublicMedia(media, i18n.language);
  const hasHeroVideo = Boolean(heroVideoUrl);
  const hasWalkthrough = Boolean(walkthroughVideoUrl);

  function scrollToShowcase() {
    const el = document.getElementById(hasWalkthrough ? 'walkthrough' : 'capabilities');
    if (el && typeof el.scrollIntoView === 'function') {
      const reduced = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
    }
  }

  const titleFirst = text('titleFirst');
  const needsDesktopSpace = /[A-Za-z0-9.!?,]$/.test(titleFirst);

  return (
    <div className="public-home product-entry">
      <a className="crew-skip" href="#home-main">{t('publicHome.skip')}</a>
      <ProductHeader />

      <main id="home-main">
        <section className="crew-hero" aria-labelledby="home-title">
          <div className="crew-hero-copy">
            <InteractiveHeroHeadline mode={heroMode} onModeChange={setHeroMode} />
            <p className="crew-hero-sub">
              {text('definition') ? (
                <>
                  <strong>{text('definition')}</strong>
                  {needsDesktopSpace ? ' ' : null}
                </>
              ) : null}
              {text('intro')}
            </p>
            <HeroDownloadActions
              materials={materials}
              hasWalkthrough={hasWalkthrough}
              onWatch={scrollToShowcase}
              hasHeroVideo={hasHeroVideo}
              onOpenTrailer={() => {
                setHeroOpener('hero');
                setActiveVideo('hero');
              }}
            />
          </div>

          <HeroMultiMachineStage mode={heroMode} onModeChange={setHeroMode} />
        </section>

        <FeatureShowcase />

        <WalkthroughShowcase
          videoUrl={walkthroughVideoUrl}
          isActive={activeVideo === 'walkthrough'}
          onActivate={() => setActiveVideo('walkthrough')}
        />

        <ProductStorySections materials={materials} />

        <section className="crew-band crew-band--white crew-finale" id="brand-film" aria-labelledby="crew-finale-title">
          <div className="crew-shell">
            <div className="crew-finale-wrap">
              <div className="crew-finale-buddies" aria-hidden="true">
                <span className="crew-finale-buddy crew-finale-buddy--1">
                  <AssistantPortrait personal variant={0} size={46} />
                </span>
                <span className="crew-finale-buddy crew-finale-buddy--2">
                  <AssistantPortrait personal={false} variant={2} size={46} />
                </span>
                <span className="crew-finale-buddy crew-finale-buddy--3">
                  <AssistantPortrait personal variant={5} size={48} />
                </span>
                <span className="crew-finale-buddy crew-finale-buddy--4">
                  <AssistantPortrait personal={false} variant={7} size={46} />
                </span>
                <span className="crew-finale-buddy crew-finale-buddy--5">
                  <AssistantPortrait personal variant={3} size={46} />
                </span>
              </div>

              <div className="crew-finale-card" data-testid="closing-cta-band">
                <div className="crew-finale-main">
                  <span className="crew-finale-kicker">{text('finale.title')}</span>
                  <h2 id="crew-finale-title">{text('finale.ctaTitle')}</h2>
                  <p>{text('finale.ctaSubtitle')}</p>
                  <div className="crew-finale-cta-actions">
                    <a className="crew-primary" href="#download">
                      {text('finale.ctaPrimary')}
                    </a>
                    <Link
                      className="crew-secondary-cta"
                      to={user ? (accountEnabled(user) ? '/chat' : '/membership') : '/register'}
                    >
                      {user ? t('crewdenDownload.openWorkspace') : text('finale.ctaSecondary')}
                    </Link>
                  </div>
                </div>

                <div className="crew-finale-trailer">
                  <BrandCinemaStage
                    videoUrl={heroVideoUrl}
                    isOpen={activeVideo === 'hero'}
                    openerTestId={heroOpener === 'hero' ? 'hero-trailer-pill' : 'hero-cinema-trigger'}
                    onOpen={() => {
                      setHeroOpener('finale');
                      setActiveVideo('hero');
                    }}
                    onClose={() => setActiveVideo(prev => (prev === 'hero' ? 'none' : prev))}
                    onPlay={() => setActiveVideo('hero')}
                  />
                </div>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="crew-footer">
        <div className="crew-footer-inner">
          <Link to="/about" aria-label={t('publicHome.home')}><NanoBrand variant="desktop" /></Link>
          <span>{text('footer')}</span>
          <Link to="/blog">{t('crewdenStory.nav.blog')}</Link>
          <a href="#download">{t('crewdenStory.nav.download')}</a>
          <a href="#questions">{t('crewdenStory.nav.faq')}</a>
          <Link to="/login">{t('publicHome.signIn')}</Link>
        </div>
      </footer>
    </div>
  );
}
