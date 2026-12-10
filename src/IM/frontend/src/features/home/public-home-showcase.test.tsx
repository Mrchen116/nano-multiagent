import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import enLocale from '../../i18n/en.json';
import { setLanguage } from '../../i18n';
import zhLocale from '../../i18n/zh.json';
import { useAuthStore } from '../auth/auth-store';
import { PublicHomePage } from './public-home-page';
import { WALKTHROUGH_CHAPTERS, resolveLocalizedPublicMedia } from './showcase-videos';

function injectPublicMedia(payload: unknown) {
  document.getElementById('nano-public-media')?.remove();
  const script = document.createElement('script');
  script.id = 'nano-public-media';
  script.type = 'application/json';
  script.textContent = JSON.stringify(payload);
  document.body.appendChild(script);
}

function collectKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  return Object.keys(obj)
    .sort()
    .flatMap(key => {
      const path = prefix ? `${prefix}.${key}` : key;
      const value = obj[key];
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        return collectKeys(value as Record<string, unknown>, path);
      }
      return [path];
    });
}

describe('PublicHomePage interactive hero, 5 cohesive acts, bilingual media, and graceful degradation', () => {
  beforeEach(() => {
    setLanguage('zh');
    document.getElementById('nano-public-media')?.remove();
    document.getElementById('nano-public-install')?.remove();
    useAuthStore.setState({ user: null, accessToken: null, hydrated: true, hydrationError: false });
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  });

  afterEach(() => {
    document.getElementById('nano-public-media')?.remove();
    document.getElementById('nano-public-install')?.remove();
    vi.restoreAllMocks();
  });

  it('keeps zh.json and en.json homepage translation key trees strictly symmetric', () => {
    const zh = zhLocale as Record<string, Record<string, unknown>>;
    const en = enLocale as Record<string, Record<string, unknown>>;
    expect(collectKeys(zh.crewdenHome, 'crewdenHome')).toEqual(collectKeys(en.crewdenHome, 'crewdenHome'));
    expect(collectKeys(zh.crewdenDownload, 'crewdenDownload')).toEqual(collectKeys(en.crewdenDownload, 'crewdenDownload'));
    expect(collectKeys(zh.crewdenStory, 'crewdenStory')).toEqual(collectKeys(en.crewdenStory, 'crewdenStory'));
  });

  it('renders interactive multi-machine hero stage, Hero 38s trailer pill, 88s walkthrough chapters, 3-step cards, 6 collapsed FAQs, and peeking-buddy finale card', async () => {
    expect(WALKTHROUGH_CHAPTERS.map(c => c.timecode)).toEqual(['00:00', '00:15', '00:38', '01:08']);

    injectPublicMedia({
      hero: { video_url: '/media/crewden-hero-en.mp4' },
      hero_zh: { video_url: '/media/crewden-hero-zh.mp4' },
      walkthrough: { video_url: '/media/crewden-walkthrough-zh.mp4' },
      walkthrough_en: { video_url: '/media/crewden-walkthrough-en.mp4' },
    });

    const { container } = render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    // Verify section order: Hero -> #capabilities (4 tabs) -> #walkthrough -> #getting-started -> #questions -> #brand-film.
    const sections = Array.from(container.querySelectorAll('main > section'));
    expect(sections.map(s => s.id || s.className)).toEqual([
      'crew-hero',
      'capabilities',
      'walkthrough',
      'getting-started',
      'questions',
      'brand-film',
    ]);

    // Hero trailer pill is visible when hero video is available.
    expect(screen.getByTestId('hero-trailer-pill')).toHaveTextContent('38s 品牌短片');

    // Interactive headline tokens cycle who/team scenarios and bidirectionally sync Hero playground mode.
    const whoToken = screen.getByTestId('hero-title-who-token');
    expect(whoToken).toHaveTextContent('每个人的电脑');
    await userEvent.click(whoToken);
    const heroStage = screen.getByTestId('hero-multi-machine-stage');
    expect(whoToken).toHaveTextContent('你的 3 台电脑');
    expect(heroStage).toHaveAttribute('data-mode', 'solo');
    expect(within(heroStage).getByTestId('hero-room-panel')).toHaveTextContent(/我的跨机工作台/);

    // Switching back to Team mode from the stage resets the headline token back to Team copy.
    await userEvent.click(screen.getByTestId('hero-mode-team'));
    expect(heroStage).toHaveAttribute('data-mode', 'team');
    expect(whoToken).toHaveTextContent('每个人的电脑');

    // Switching to Solo mode from the stage and then clicking the headline token advances cleanly to who.2 + Team mode.
    await userEvent.click(screen.getByTestId('hero-mode-solo'));
    expect(whoToken).toHaveTextContent('你的 3 台电脑');
    await userEvent.click(whoToken);
    expect(whoToken).toHaveTextContent('异地搭档的电脑');
    expect(heroStage).toHaveAttribute('data-mode', 'team');

    await userEvent.click(screen.getByTestId('hero-machine-m1'));
    expect(screen.getByTestId('hero-machine-m1')).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(screen.getByTestId('hero-approve-btn'));
    expect(screen.getByTestId('hero-approved-pill')).toHaveTextContent('已合并');

    // Act 3 Chapter 03 highlights multi-machine local execution.
    expect(screen.getByTestId('walkthrough-chapter-parallel')).toHaveTextContent('跨电脑并行开发与 QA 抓虫');

    // Act 4 3-step cards and Act 5 6 collapsed FAQs.
    expect(container.querySelectorAll('#getting-started .crew-setup-steps > li')).toHaveLength(3);
    const details = Array.from(container.querySelectorAll('#questions details'));
    expect(details).toHaveLength(6);
    expect(details.every(d => !d.hasAttribute('open'))).toBe(true);
    expect(screen.getByText('关掉笔记本后，助手还能继续干活吗？')).toBeInTheDocument();

    // Consolidated peeking-buddy finale card contains both closing CTA and compact 38s trailer trigger.
    const finaleCard = screen.getByTestId('closing-cta-band');
    expect(finaleCard).toBeInTheDocument();
    expect(within(finaleCard).getByTestId('hero-cinema-stage')).toBeInTheDocument();
    expect(container.querySelectorAll('.crew-finale-buddies .crew-finale-buddy')).toHaveLength(5);
  });

  it('degrades cleanly to non-interactive poster figures, hides Hero trailer pill, and shows static chapter list when media is not deployed', () => {
    injectPublicMedia({ hero: null, hero_zh: null, walkthrough: null, walkthrough_en: null });

    render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByTestId('hero-trailer-pill')).not.toBeInTheDocument();

    const heroFallback = screen.getByTestId('hero-cinema-fallback');
    expect(within(heroFallback).queryByRole('button')).not.toBeInTheDocument();
    expect(within(heroFallback).getByRole('link', { name: /回看核心特性/ })).toHaveAttribute('href', '#capabilities');
    const defaultHero = screen.getByTestId('hero-default-actions');
    expect(within(defaultHero).getByRole('link', { name: '下载客户端' })).toHaveAttribute('href', '#download');
    expect(within(defaultHero).getByRole('link', { name: '打开网页版' })).toHaveAttribute('href', '/register');

    expect(screen.queryByTestId('walkthrough-video')).not.toBeInTheDocument();
    expect(screen.getByTestId('walkthrough-fallback-figure')).toBeInTheDocument();
    expect(screen.getByText(/四阶段真实研发协作脉络/)).toBeInTheDocument();
    const staticChapters = screen.getByTestId('walkthrough-fallback-chapters');
    expect(within(staticChapters).queryAllByRole('button')).toHaveLength(0);
    expect(within(staticChapters).getAllByRole('listitem')).toHaveLength(4);
  });

  it('opens 38s brand trailer from Hero pill and Finale card, closes on Escape, seeks preload=none walkthrough to updated timecodes, and enforces mutual exclusion', async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    injectPublicMedia({
      hero: { video_url: '/media/crewden-hero-en.mp4' },
      hero_zh: { video_url: '/media/crewden-hero-zh.mp4' },
      walkthrough: { video_url: '/media/crewden-walkthrough-zh.mp4' },
      walkthrough_en: { video_url: '/media/crewden-walkthrough-en.mp4' },
    });

    render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    // Clicking Hero trailer pill opens the localized ZH trailer modal directly and returns focus to Hero pill on Escape.
    await userEvent.click(screen.getByTestId('hero-trailer-pill'));
    expect(screen.getByTestId('hero-cinema-video')).toHaveAttribute('src', '/media/crewden-hero-zh.mp4');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('hero-cinema-video')).not.toBeInTheDocument();
    expect(screen.getByTestId('hero-trailer-pill')).toHaveFocus();

    const walkVideo = screen.getByTestId('walkthrough-video') as HTMLVideoElement;
    expect(walkVideo).toHaveAttribute('preload', 'none');
    expect(walkVideo).toHaveAttribute('src', '/media/crewden-walkthrough-zh.mp4');
    expect(screen.getByText('真实多机实录 · 01:28')).toBeInTheDocument();

    const chapter2Btn = screen.getByRole('button', { name: /00:15/ });
    expect(chapter2Btn).toBe(screen.getByTestId('walkthrough-chapter-memory'));
    await userEvent.click(chapter2Btn);
    expect(playSpy).toHaveBeenCalled();
    expect(screen.queryByTestId('walkthrough-overlay')).not.toBeInTheDocument();

    fireEvent.loadedMetadata(walkVideo);
    expect(walkVideo.currentTime).toBe(15);

    Object.defineProperty(walkVideo, 'paused', { configurable: true, get: () => false });
    await userEvent.click(screen.getByTestId('hero-cinema-trigger'));
    expect(screen.getByTestId('hero-cinema-video')).toHaveAttribute('src', '/media/crewden-hero-zh.mp4');
    expect(pauseSpy).toHaveBeenCalled();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('hero-cinema-video')).not.toBeInTheDocument();
    expect(screen.getByTestId('hero-cinema-trigger')).toHaveFocus();

    fireEvent.play(walkVideo);
    walkVideo.currentTime = 42;
    fireEvent.timeUpdate(walkVideo);
    expect(screen.getByTestId('walkthrough-chapter-parallel')).toHaveAttribute('aria-current', 'true');

    walkVideo.currentTime = 72;
    fireEvent.timeUpdate(walkVideo);
    expect(screen.getByTestId('walkthrough-chapter-proactive')).toHaveAttribute('aria-current', 'true');
  });

  it('selects localized zh vs en media URLs with cross-locale fallback and syncs SEO metadata without ZH-audio apologies', async () => {
    expect(
      resolveLocalizedPublicMedia(
        {
          hero: { video_url: '/media/crewden-hero-en.mp4' },
          hero_zh: null,
          walkthrough: { video_url: '/media/crewden-walkthrough-v4.mp4' },
          walkthrough_en: null,
        },
        'zh-CN',
      ),
    ).toEqual({
      isZh: true,
      heroVideoUrl: '/media/crewden-hero-en.mp4',
      walkthroughVideoUrl: '/media/crewden-walkthrough-v4.mp4',
    });

    expect(
      resolveLocalizedPublicMedia(
        {
          hero: null,
          hero_zh: { video_url: '/media/crewden-hero-zh.mp4' },
          walkthrough: { video_url: '/media/crewden-walkthrough-zh.mp4' },
          walkthrough_en: null,
        },
        'en-US',
      ),
    ).toEqual({
      isZh: false,
      heroVideoUrl: '/media/crewden-hero-zh.mp4',
      walkthroughVideoUrl: '/media/crewden-walkthrough-zh.mp4',
    });

    setLanguage('en');
    injectPublicMedia({
      hero: { video_url: '/media/crewden-hero-en.mp4' },
      hero_zh: { video_url: '/media/crewden-hero-zh.mp4' },
      walkthrough: { video_url: '/media/crewden-walkthrough-zh.mp4' },
      walkthrough_en: { video_url: '/media/crewden-walkthrough-en.mp4' },
    });

    const { rerender, unmount } = render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByText(/narrated in Chinese/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/ZH audio/i)).not.toBeInTheDocument();
    expect(screen.getByText('01:28 · Real multi-machine run')).toBeInTheDocument();
    expect(screen.getByTestId('hero-trailer-pill')).toHaveTextContent('38s trailer');
    expect(screen.getByTestId('walkthrough-video')).toHaveAttribute('src', '/media/crewden-walkthrough-en.mp4');
    expect(screen.getByTestId('walkthrough-chapter-parallel')).toHaveTextContent('Multi-machine coding & proactive QA');
    expect(screen.getByText('Can my crew keep working when I close my laptop?')).toBeInTheDocument();

    await userEvent.click(screen.getByTestId('hero-trailer-pill'));
    expect(screen.getByTestId('hero-cinema-video')).toHaveAttribute('src', '/media/crewden-hero-en.mp4');
    await userEvent.keyboard('{Escape}');

    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toContain('Every person, every machine');
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toContain('Claude Code');
    expect(document.querySelector('meta[property="og:image"]')?.getAttribute('content')).toContain('/og-image.png');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toContain('/about');

    const defaultHero = screen.getByTestId('hero-default-actions');
    expect(within(defaultHero).getAllByRole('link').filter(a => a.getAttribute('href') === '/register')).toHaveLength(1);
    expect(within(defaultHero).getByRole('link', { name: /Download Crewden/i })).toHaveAttribute('href', '#download');

    act(() => {
      setLanguage('zh');
    });
    rerender(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(document.documentElement.lang).toBe('zh-CN');
    expect(document.title).toContain('多人，多机');
    expect(screen.getByTestId('walkthrough-video')).toHaveAttribute('src', '/media/crewden-walkthrough-zh.mp4');

    unmount();
    expect(document.querySelector('link[rel="canonical"]')).toBeNull();
    expect(document.querySelector('meta[property="og:url"]')).toBeNull();
  });

  it('does not leak /about canonical or SEO tags when restoreSession immediately redirects a signed-in user', () => {
    document.title = 'Crewden';
    useAuthStore.setState({
      user: {
        id: 'u1',
        username: 'lin',
        display_name: 'Lin',
        role: 'member',
        personal_space_enabled: true,
        membership_status: 'active',
        is_company_admin: false,
      } as never,
      accessToken: 'tok',
      hydrated: true,
      hydrationError: false,
    });

    render(
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route path="/" element={<PublicHomePage restoreSession />} />
          <Route path="/chat" element={<div>Chat Workspace</div>} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.getByText('Chat Workspace')).toBeInTheDocument();
    expect(document.title).toBe('Crewden');
    expect(document.querySelector('link[rel="canonical"]')).toBeNull();
    expect(document.querySelector('meta[property="og:url"]')).toBeNull();
  });
});
