import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../auth/auth-store';
import { PublicHomePage } from './public-home-page';

function injectPublicMedia(payload: unknown) {
  document.getElementById('nano-public-media')?.remove();
  const script = document.createElement('script');
  script.id = 'nano-public-media';
  script.type = 'application/json';
  script.textContent = JSON.stringify(payload);
  document.body.appendChild(script);
}

describe('PublicHomePage dual-video showcase and graceful degradation', () => {
  beforeEach(() => {
    setLanguage('zh');
    document.getElementById('nano-public-media')?.remove();
    document.getElementById('nano-public-install')?.remove();
    useAuthStore.setState({ user: null, accessToken: null, hydrated: true, hydrationError: false });
  });

  afterEach(() => {
    document.getElementById('nano-public-media')?.remove();
    document.getElementById('nano-public-install')?.remove();
    vi.restoreAllMocks();
  });

  it('degrades cleanly to non-interactive poster figures and static chapter list when media is not deployed', () => {
    injectPublicMedia({ hero: null, walkthrough: null });

    render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    const heroFallback = screen.getByTestId('hero-cinema-fallback');
    expect(within(heroFallback).queryByRole('button')).not.toBeInTheDocument();
    expect(within(heroFallback).getByRole('link', { name: /了解核心协作特性/ })).toHaveAttribute('href', '#capabilities');
    const defaultHero = screen.getByTestId('hero-default-actions');
    expect(within(defaultHero).getByRole('button', { name: '了解核心特性' })).toBeInTheDocument();
    expect(within(defaultHero).queryByRole('button', { name: /观看产品实录/ })).not.toBeInTheDocument();

    expect(screen.queryByTestId('walkthrough-video')).not.toBeInTheDocument();
    expect(screen.getByTestId('walkthrough-fallback-figure')).toBeInTheDocument();
    expect(screen.getByText(/四阶段真实研发协作脉络/)).toBeInTheDocument();
    const staticChapters = screen.getByTestId('walkthrough-fallback-chapters');
    expect(within(staticChapters).queryAllByRole('button')).toHaveLength(0);
    expect(within(staticChapters).getAllByRole('listitem')).toHaveLength(4);
  });

  it('opens brand film cinema lightbox, closes on Escape, seeks preload=none walkthrough on loadedmetadata, and enforces mutual exclusion', async () => {
    const playSpy = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});

    injectPublicMedia({
      hero: { video_url: '/media/crewden-hero-en.mp4' },
      walkthrough: { video_url: '/media/crewden-walkthrough-v4.mp4' },
    });

    render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    const walkVideo = screen.getByTestId('walkthrough-video') as HTMLVideoElement;
    expect(walkVideo).toHaveAttribute('preload', 'none');
    expect(walkVideo).toHaveAttribute('src', '/media/crewden-walkthrough-v4.mp4');

    // Deployed chapter items must keep native ARIA button role inside list items (F3).
    const chapter2Btn = screen.getByRole('button', { name: /00:35/ });
    expect(chapter2Btn).toBe(screen.getByTestId('walkthrough-chapter-memory'));
    await userEvent.click(chapter2Btn);
    expect(playSpy).toHaveBeenCalled();
    expect(screen.queryByTestId('walkthrough-overlay')).not.toBeInTheDocument();

    fireEvent.loadedMetadata(walkVideo);
    expect(walkVideo.currentTime).toBe(35);

    // Simulate walkthrough actively playing, then open Hero cinema lightbox -> walkthrough must pause.
    Object.defineProperty(walkVideo, 'paused', { configurable: true, get: () => false });
    await userEvent.click(screen.getByTestId('hero-cinema-trigger'));
    expect(screen.getByTestId('hero-cinema-video')).toHaveAttribute('src', '/media/crewden-hero-en.mp4');
    expect(pauseSpy).toHaveBeenCalled();

    // Escape closes cinema modal and returns focus to trigger button.
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByTestId('hero-cinema-video')).not.toBeInTheDocument();
    expect(screen.getByTestId('hero-cinema-trigger')).toHaveFocus();

    // Clicking native play on walkthrough updates active chapter via timeupdate.
    fireEvent.play(walkVideo);
    walkVideo.currentTime = 105;
    fireEvent.timeUpdate(walkVideo);
    expect(screen.getByTestId('walkthrough-chapter-proactive')).toHaveAttribute('aria-current', 'true');
  });

  it('keeps clean English walkthrough copy without parenthetical patch, syncs SEO metadata and html lang, and avoids duplicate register CTAs', () => {
    setLanguage('en');
    injectPublicMedia({
      hero: { video_url: '/media/crewden-hero-en.mp4' },
      walkthrough: { video_url: '/media/crewden-walkthrough-v4.mp4' },
    });

    const { rerender, unmount } = render(
      <MemoryRouter initialEntries={['/about']}>
        <Routes>
          <Route path="/about" element={<PublicHomePage />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(screen.queryByText(/narrated in Chinese/i)).not.toBeInTheDocument();
    expect(screen.getByText('02:08 · ZH audio')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('en');
    expect(document.title).toContain('Beyond chat');
    expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toContain('specialist AI colleagues');
    expect(document.querySelector('meta[property="og:image"]')?.getAttribute('content')).toContain('/og-image.png');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toContain('/about');

    const defaultHero = screen.getByTestId('hero-default-actions');
    expect(within(defaultHero).getAllByRole('link').filter(a => a.getAttribute('href') === '/register')).toHaveLength(1);
    expect(within(defaultHero).getByRole('button', { name: /Watch walkthrough/i })).toBeInTheDocument();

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
    expect(document.title).toContain('从一问一答');
    expect(screen.queryByText(/数字员工/)).not.toBeInTheDocument();
    expect(screen.queryByText(/专职 Agent/)).not.toBeInTheDocument();

    // Unmounting /about restores prior document title and removes dynamically added canonical/og:url tags.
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
