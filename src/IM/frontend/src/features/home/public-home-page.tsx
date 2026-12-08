import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router-dom';
import { NanoBrand } from '../../app/shell/nano-brand';
import { useTranslation } from '../../i18n';
import { ProductHeader } from './product-header';
import { ProductStorySections } from './product-story';
import { HeroDownloadActions, usePublicInstallMaterials } from './public-download-section';
import { BrandCinemaStage, WalkthroughShowcase, usePublicMediaMaterials } from './showcase-videos';
import { FeatureShowcase } from './feature-showcase';
import { isDesktopClient } from '../../desktop/desktop-context';
import { accountEnabled, useAuthStore } from '../auth/auth-store';
import './public-home.css';

type ActiveVideo = 'none' | 'hero' | 'walkthrough';

/** Present the public product story while preserving returning users' entry route. */
export function PublicHomePage({ restoreSession = false }: { restoreSession?: boolean }) {
  const { t } = useTranslation();
  const location = useLocation();
  const text = (key: string) => t(`crewdenHome.${key}`);
  const user = useAuthStore(s => s.user);
  const hydrated = useAuthStore(s => s.hydrated);
  const hydrationError = useAuthStore(s => s.hydrationError);
  const sessionMode = useAuthStore(s => s.sessionMode);
  const { materials } = usePublicInstallMaterials();
  const media = usePublicMediaMaterials();
  const [activeVideo, setActiveVideo] = useState<ActiveVideo>('none');
  const desktop = isDesktopClient();

  useEffect(() => {
    if ((restoreSession || desktop) && !hydrated) void useAuthStore.getState().hydrate();
  }, [restoreSession, desktop, hydrated]);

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

  if ((restoreSession || desktop) && (hydrated || sessionMode === 'offline_cached') && user) {
    return <Navigate to={accountEnabled(user) ? '/chat' : '/membership'} replace />;
  }
  if (desktop && !user && (hydrated || hydrationError)) {
    return <Navigate to="/login" replace />;
  }

  const hasWalkthrough = Boolean(media.walkthrough?.video_url);

  function scrollToShowcase() {
    const el = document.getElementById(hasWalkthrough ? 'walkthrough' : 'capabilities');
    if (el && typeof el.scrollIntoView === 'function') {
      const reduced = typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      el.scrollIntoView({ behavior: reduced ? 'instant' : 'smooth', block: 'start' });
    }
  }

  const titleFirst = text('titleFirst');
  const titleSecond = text('titleSecond');
  const needsDesktopSpace = /[A-Za-z0-9.!?,]$/.test(titleFirst);

  return (
    <div className="public-home product-entry">
      <a className="crew-skip" href="#home-main">{t('publicHome.skip')}</a>
      <ProductHeader />

      <main id="home-main">
        <section className="crew-hero" aria-labelledby="home-title">
          <div className="crew-hero-copy">
            <h1 id="home-title">
              {titleFirst}
              {needsDesktopSpace ? <span className="crew-hero-space">{' '}</span> : null}
              <br className="crew-hero-br" />
              {titleSecond}
            </h1>
            <p className="crew-hero-sub">
              <strong>{text('definition')}</strong> {text('intro')}
            </p>
            <HeroDownloadActions
              materials={materials}
              hasWalkthrough={hasWalkthrough}
              onWatch={scrollToShowcase}
            />
          </div>

          <BrandCinemaStage
            videoUrl={media.hero?.video_url ?? null}
            isOpen={activeVideo === 'hero'}
            onOpen={() => setActiveVideo('hero')}
            onClose={() => setActiveVideo(prev => (prev === 'hero' ? 'none' : prev))}
            onPlay={() => setActiveVideo('hero')}
          />
        </section>

        <WalkthroughShowcase
          videoUrl={media.walkthrough?.video_url ?? null}
          isActive={activeVideo === 'walkthrough'}
          onActivate={() => setActiveVideo('walkthrough')}
        />

        <FeatureShowcase />

        <ProductStorySections materials={materials} />
      </main>

      <footer className="crew-footer">
        <div className="crew-footer-inner">
          <Link to="/about" aria-label={t('publicHome.home')}><NanoBrand /></Link>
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
