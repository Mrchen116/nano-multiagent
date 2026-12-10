import * as Dialog from '@radix-ui/react-dialog';
import { publicMedia, readBootstrap, type PublicMediaMaterials } from '@nano/product-contracts/im-bootstrap';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { Play, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from '../../i18n';
import heroPosterEnUrl from './assets/hero-poster-en.webp';
import heroPosterUrl from './assets/hero-poster.webp';
import walkthroughPosterEnUrl from './assets/walkthrough-poster-en.webp';
import walkthroughPosterUrl from './assets/walkthrough-poster.webp';
import { AssistantPortrait } from './showcase-illustrations';
import './showcase-videos.css';

export interface WalkthroughChapter {
  id: 'gap' | 'memory' | 'parallel' | 'proactive';
  seconds: number;
  timecode: string;
  order: string;
}

export const WALKTHROUGH_CHAPTERS: readonly WalkthroughChapter[] = [
  { id: 'gap', seconds: 0, timecode: '00:00', order: '01' },
  { id: 'memory', seconds: 15, timecode: '00:15', order: '02' },
  { id: 'parallel', seconds: 38, timecode: '00:38', order: '03' },
  { id: 'proactive', seconds: 68, timecode: '01:08', order: '04' },
];

const DEV_MEDIA_PATHS = {
  hero: '/media/crewden-hero-en.mp4',
  hero_zh: '/media/crewden-hero-zh.mp4',
  walkthrough: '/media/crewden-walkthrough-zh.mp4',
  walkthrough_legacy: '/media/crewden-walkthrough-v4.mp4',
  walkthrough_en: '/media/crewden-walkthrough-en.mp4',
} as const;

const EMPTY_PUBLIC_MEDIA: PublicMediaMaterials = {
  hero: null,
  hero_zh: null,
  walkthrough: null,
  walkthrough_en: null,
};

function readPublicMediaBootstrap(): PublicMediaMaterials | null {
  return typeof document === 'undefined' ? null : readBootstrap(document, publicMedia);
}

/** Resolve localized hero trailer and walkthrough video URLs with cross-locale fallback. */
export function resolveLocalizedPublicMedia(
  media: PublicMediaMaterials,
  language?: string | null,
): {
  isZh: boolean;
  heroVideoUrl: string | null;
  walkthroughVideoUrl: string | null;
} {
  const isZh = Boolean(language?.startsWith('zh'));
  const heroVideoUrl = isZh
    ? (media.hero_zh?.video_url ?? media.hero?.video_url ?? null)
    : (media.hero?.video_url ?? media.hero_zh?.video_url ?? null);
  const walkthroughVideoUrl = isZh
    ? (media.walkthrough?.video_url ?? media.walkthrough_en?.video_url ?? null)
    : (media.walkthrough_en?.video_url ?? media.walkthrough?.video_url ?? null);
  return { isZh, heroVideoUrl, walkthroughVideoUrl };
}

/** Resolve active chapter index for a given playback time in seconds. */
export function chapterIndexForTime(seconds: number): number {
  let index = 0;
  for (let i = 0; i < WALKTHROUGH_CHAPTERS.length; i += 1) {
    if (seconds >= WALKTHROUGH_CHAPTERS[i]!.seconds) index = i;
  }
  return index;
}

/** Read homepage video availability from HTML bootstrap (zero network probes in production).
 *
 * In local Vite dev where HTML is not server-injected, falls back to lightweight 1-byte range
 * probes against `/media/*` so the Vite proxy works seamlessly.
 */
export function usePublicMediaMaterials(): PublicMediaMaterials {
  const [materials, setMaterials] = useState<PublicMediaMaterials>(
    () => readPublicMediaBootstrap() ?? EMPTY_PUBLIC_MEDIA,
  );

  useEffect(() => {
    const bootstrapped = readPublicMediaBootstrap();
    if (bootstrapped) {
      setMaterials(bootstrapped);
      return;
    }
    const shouldProbeDev = Boolean(import.meta.env.DEV && !import.meta.env.VITEST);
    if (!shouldProbeDev || typeof globalThis.fetch !== 'function') return;

    const controller = new AbortController();
    const probe = async (url: string) => {
      try {
        const res = await fetchImHttp(url, {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
          signal: controller.signal,
        });
        void res.body?.cancel?.();
        return res.ok ? { video_url: url } : null;
      } catch {
        return null;
      }
    };

    void Promise.all([
      probe(DEV_MEDIA_PATHS.hero),
      probe(DEV_MEDIA_PATHS.hero_zh),
      probe(DEV_MEDIA_PATHS.walkthrough),
      probe(DEV_MEDIA_PATHS.walkthrough_legacy),
      probe(DEV_MEDIA_PATHS.walkthrough_en),
    ]).then(([hero, heroZh, walkthrough, walkthroughLegacy, walkthroughEn]) => {
      if (!controller.signal.aborted) {
        setMaterials({
          hero,
          hero_zh: heroZh,
          walkthrough: walkthrough ?? walkthroughLegacy,
          walkthrough_en: walkthroughEn,
        });
      }
    });

    return () => controller.abort();
  }, []);

  return materials;
}

/** Compact tactile 16:9 38s brand trailer preview card and cinema lightbox modal. */
export function BrandCinemaStage({
  videoUrl,
  isOpen,
  openerTestId = 'hero-cinema-trigger',
  onOpen,
  onClose,
  onPlay,
}: {
  videoUrl: string | null;
  isOpen: boolean;
  openerTestId?: string;
  onOpen(): void;
  onClose(): void;
  onPlay(): void;
}) {
  const { t, i18n } = useTranslation();
  const txt = (key: string) => t(`crewdenHome.video.${key}`);
  const isZh = Boolean(i18n.language?.startsWith('zh'));
  const heroPoster = isZh ? heroPosterUrl : heroPosterEnUrl;
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    if (!isOpen && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
  }, [isOpen]);

  if (!videoUrl) {
    return (
      <div className="crew-cinema-stage" data-testid="hero-cinema-fallback">
        <figure className="crew-cinema-frame">
          <img src={heroPoster} alt={txt('posterAlt')} loading="lazy" decoding="async" />
          <div className="crew-cinema-scrim" aria-hidden="true" />
        </figure>
        <div className="crew-cinema-fallback-bar">
          <span>{txt('fallbackCaption')}</span>
          <a href="#capabilities">{txt('fallbackAction')}</a>
        </div>
      </div>
    );
  }

  return (
    <div className="crew-cinema-stage" data-testid="hero-cinema-stage">
      <Dialog.Root
        open={isOpen}
        onOpenChange={open => {
          if (open) onOpen();
          else {
            videoRef.current?.pause();
            onClose();
          }
        }}
      >
        <Dialog.Trigger asChild>
          <button
            type="button"
            className="crew-cinema-frame is-clickable"
            aria-label={txt('triggerAria')}
            data-testid="hero-cinema-trigger"
          >
            <img src={heroPoster} alt={txt('posterAlt')} loading="lazy" decoding="async" />
            <div className="crew-cinema-scrim" aria-hidden="true" />
            <span className="crew-cinema-play-disc" aria-hidden="true">
              <Play fill="currentColor" size={18} />
            </span>
            <div className="crew-cinema-plaque">
              <span className="crew-cinema-pill">
                <span className="crew-cinema-dot" aria-hidden="true" />
                <span>{txt('plaqueLabel')}</span>
                <time>{txt('duration')}</time>
              </span>
            </div>
          </button>
        </Dialog.Trigger>

        <Dialog.Portal>
          <Dialog.Overlay className="crew-cinema-overlay" />
          <Dialog.Content
            className="crew-cinema-dialog"
            aria-describedby={undefined}
            onCloseAutoFocus={event => {
              const opener = document.querySelector<HTMLElement>(`[data-testid="${openerTestId}"]`);
              if (opener) {
                event.preventDefault();
                opener.focus();
              }
            }}
          >
            <div className="crew-cinema-dialog-head">
              <Dialog.Title className="crew-cinema-dialog-title">
                {txt('modalTitle')} · {txt('duration')}
              </Dialog.Title>
              <Dialog.Close asChild>
                <button type="button" className="crew-cinema-close" aria-label={txt('closeAria')}>
                  <X size={16} aria-hidden="true" />
                  <span>{txt('closeLabel')}</span>
                </button>
              </Dialog.Close>
            </div>
            <div className="crew-cinema-player-wrap">
              <video
                ref={videoRef}
                className="crew-cinema-video"
                src={videoUrl}
                poster={heroPoster}
                controls
                playsInline
                autoPlay
                preload="metadata"
                onPlay={onPlay}
                data-testid="hero-cinema-video"
              />
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

/** Act 3 tactile 88-second product walkthrough player + 4-chapter interactive rail. */
export function WalkthroughShowcase({
  videoUrl,
  isActive,
  onActivate,
}: {
  videoUrl: string | null;
  isActive: boolean;
  onActivate(): void;
}) {
  const { t, i18n } = useTranslation();
  const txt = (key: string, opts?: Record<string, unknown>) => t(`crewdenHome.walkthrough.${key}`, opts);
  const isZh = Boolean(i18n.language?.startsWith('zh'));
  const walkthroughPoster = isZh ? walkthroughPosterUrl : walkthroughPosterEnUrl;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingSeekRef = useRef<number | null>(null);
  const [activeChapter, setActiveChapter] = useState(0);
  const [hasStarted, setHasStarted] = useState(false);

  useEffect(() => {
    videoRef.current?.pause();
    pendingSeekRef.current = null;
    setActiveChapter(0);
    setHasStarted(false);
  }, [videoUrl]);

  useEffect(() => {
    if (!isActive && videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }
  }, [isActive]);

  function startAt(chapterIndex: number) {
    const target = WALKTHROUGH_CHAPTERS[chapterIndex] ?? WALKTHROUGH_CHAPTERS[0]!;
    setActiveChapter(chapterIndex);
    setHasStarted(true);
    onActivate();

    const video = videoRef.current;
    if (!video) return;

    // Seek synchronously when metadata is ready; otherwise queue a one-shot loadedmetadata seek
    // while calling play() inside the same user gesture so Safari/iOS permits playback.
    if (video.readyState >= 1) {
      pendingSeekRef.current = null;
      video.currentTime = target.seconds;
    } else {
      pendingSeekRef.current = target.seconds;
    }
    const maybePromise = video.play?.();
    if (maybePromise && typeof maybePromise.catch === 'function') {
      void maybePromise.catch(() => {
        /* Ignore autoplay rejection in headless/test environments. */
      });
    }
  }

  function handleLoadedMetadata() {
    const video = videoRef.current;
    if (!video || pendingSeekRef.current === null) return;
    const seekTo = pendingSeekRef.current;
    pendingSeekRef.current = null;
    video.currentTime = seekTo;
  }

  function handleTimeUpdate() {
    const video = videoRef.current;
    if (!video) return;
    const next = chapterIndexForTime(video.currentTime);
    setActiveChapter(prev => (prev === next ? prev : next));
  }

  const currentChapter = WALKTHROUGH_CHAPTERS[activeChapter] ?? WALKTHROUGH_CHAPTERS[0]!;

  return (
    <section className="crew-band crew-band--warm" id="walkthrough" aria-labelledby="crew-walkthrough-title">
      <div className="crew-shell">
        <div className="crew-section-head crew-walk-head">
          <div className="crew-walk-title-group">
            <span className="crew-walk-sticker">{txt('sticker')}</span>
            <h2 id="crew-walkthrough-title">{txt('title')}</h2>
          </div>
          <p>{videoUrl ? txt('subtitle') : txt('subtitleFallback')}</p>
        </div>

        <div className="crew-walk-grid">
          {videoUrl ? (
            <div className="crew-walk-player" data-testid="walkthrough-player-wrap">
              <video
                ref={videoRef}
                className="crew-walk-video"
                src={videoUrl}
                poster={walkthroughPoster}
                controls={hasStarted}
                playsInline
                preload="none"
                onClick={() => {
                  if (!hasStarted) startAt(activeChapter);
                }}
                onLoadedMetadata={handleLoadedMetadata}
                onTimeUpdate={handleTimeUpdate}
                onPlay={() => {
                  setHasStarted(true);
                  onActivate();
                }}
                data-testid="walkthrough-video"
              />
              {!hasStarted && (
                <div className="crew-walk-overlay" data-testid="walkthrough-overlay">
                  <button
                    type="button"
                    className="crew-walk-play-btn"
                    onClick={() => startAt(activeChapter)}
                    data-testid="walkthrough-play-btn"
                  >
                    <Play fill="currentColor" size={14} aria-hidden="true" />
                    <span>{txt('playAt', { timecode: currentChapter.timecode })}</span>
                  </button>
                  <span className="crew-walk-badge">{txt('badge')}</span>
                </div>
              )}
            </div>
          ) : (
            <figure className="crew-walk-player crew-walk-player--fallback" data-testid="walkthrough-fallback-figure">
              <img src={walkthroughPoster} alt={txt('posterAlt')} loading="lazy" decoding="async" />
            </figure>
          )}

          <div className="crew-chapter-rail-wrap">
            <div className="crew-chapter-buddies" aria-hidden="true">
              <AssistantPortrait personal={false} variant={2} size={36} />
              <AssistantPortrait personal={false} variant={7} size={36} />
            </div>

            {videoUrl ? (
              <ol className="crew-chapter-rail" aria-label={txt('chaptersAria')}>
                {WALKTHROUGH_CHAPTERS.map((chapter, index) => (
                  <li key={chapter.id}>
                    <button
                      type="button"
                      className={`crew-chapter-item${activeChapter === index ? ' is-active' : ''}`}
                      aria-current={activeChapter === index ? 'true' : undefined}
                      onClick={() => startAt(index)}
                      data-testid={`walkthrough-chapter-${chapter.id}`}
                    >
                      <span className="crew-chapter-time">{chapter.timecode}</span>
                      <span className="crew-chapter-title">{txt(`chapters.${chapter.id}.title`)}</span>
                      <p className="crew-chapter-desc">{txt(`chapters.${chapter.id}.desc`)}</p>
                    </button>
                  </li>
                ))}
              </ol>
            ) : (
              <ol
                className="crew-chapter-rail crew-chapter-rail--static"
                aria-label={txt('chaptersFallbackAria')}
                data-testid="walkthrough-fallback-chapters"
              >
                {WALKTHROUGH_CHAPTERS.map(chapter => (
                  <li key={chapter.id} className="crew-chapter-item">
                    <span className="crew-chapter-time">{chapter.order}</span>
                    <span className="crew-chapter-title">{txt(`chapters.${chapter.id}.title`)}</span>
                    <p className="crew-chapter-desc">{txt(`chapters.${chapter.id}.desc`)}</p>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
