import type { PublicMediaMaterials } from '@nano/product-contracts/im-bootstrap';
import { serviceHttp } from '@nano/product-contracts/im-service-http';
import type { FastifyInstance } from 'fastify';
import { isSafeRegularFile, openSafeFile, sendStaticRangeFile } from './static-range.js';

export const PUBLIC_MEDIA_FILES = {
  hero: 'crewden-hero-en.mp4',
  hero_zh: 'crewden-hero-zh.mp4',
  walkthrough: 'crewden-walkthrough-zh.mp4',
  walkthrough_en: 'crewden-walkthrough-en.mp4',
  walkthrough_legacy: 'crewden-walkthrough-v4.mp4',
} as const;

const allowedMediaFiles: Readonly<Record<string, string>> = {
  [PUBLIC_MEDIA_FILES.hero]: 'video/mp4',
  [PUBLIC_MEDIA_FILES.hero_zh]: 'video/mp4',
  [PUBLIC_MEDIA_FILES.walkthrough]: 'video/mp4',
  [PUBLIC_MEDIA_FILES.walkthrough_en]: 'video/mp4',
  [PUBLIC_MEDIA_FILES.walkthrough_legacy]: 'video/mp4',
};

/** Inspect which whitelisted public homepage videos exist as regular files under `directory`.
 *
 * Args:
 *   directory: Optional configured `IM_PUBLIC_MEDIA_DIR` path.
 *
 * Returns:
 *   Validated `PublicMediaMaterials` bootstrap payload with `null` entries when media is absent.
 */
export async function inspectPublicMedia(directory?: string): Promise<PublicMediaMaterials> {
  const root = directory?.trim();
  if (!root) {
    return { hero: null, hero_zh: null, walkthrough: null, walkthrough_en: null };
  }
  const [hasHero, hasHeroZh, hasWalkthrough, hasWalkthroughLegacy, hasWalkthroughEn] = await Promise.all([
    isSafeRegularFile(root, [PUBLIC_MEDIA_FILES.hero]),
    isSafeRegularFile(root, [PUBLIC_MEDIA_FILES.hero_zh]),
    isSafeRegularFile(root, [PUBLIC_MEDIA_FILES.walkthrough]),
    isSafeRegularFile(root, [PUBLIC_MEDIA_FILES.walkthrough_legacy]),
    isSafeRegularFile(root, [PUBLIC_MEDIA_FILES.walkthrough_en]),
  ]);
  const walkthroughUrl = hasWalkthrough
    ? `/media/${PUBLIC_MEDIA_FILES.walkthrough}`
    : hasWalkthroughLegacy
      ? `/media/${PUBLIC_MEDIA_FILES.walkthrough_legacy}`
      : null;
  return {
    hero: hasHero ? { video_url: `/media/${PUBLIC_MEDIA_FILES.hero}` } : null,
    hero_zh: hasHeroZh ? { video_url: `/media/${PUBLIC_MEDIA_FILES.hero_zh}` } : null,
    walkthrough: walkthroughUrl ? { video_url: walkthroughUrl } : null,
    walkthrough_en: hasWalkthroughEn ? { video_url: `/media/${PUBLIC_MEDIA_FILES.walkthrough_en}` } : null,
  };
}

/** Register same-origin `/media` and `/media/*` routes for whitelisted public homepage videos.
 *
 * Routes are always mounted so contract inventory profiles stay uniform; when `directory`
 * is unset or a requested file is missing or not whitelisted, routes return `404`.
 */
export function registerPublicMedia(app: FastifyInstance, directory?: string) {
  const missing = { detail: 'Media not found' };
  const root = directory?.trim();
  app.get(serviceHttp.media.url, (_req, reply) => reply.code(404).send(missing));
  app.route({
    method: ['GET', 'HEAD'],
    url: serviceHttp.mediaAsset.url,
    exposeHeadRoute: false,
    async handler(req, reply) {
      if (!root) return reply.code(404).send(missing);
      const raw = (req.params as { '*': string })['*'];
      if (!raw || raw.includes('/') || raw.includes('\\')) {
        return reply.code(404).send(missing);
      }
      const contentType = Object.hasOwn(allowedMediaFiles, raw) ? allowedMediaFiles[raw] : undefined;
      if (!contentType) return reply.code(404).send(missing);
      const file = await openSafeFile(root, [raw]);
      if (!file) return reply.code(404).send(missing);
      return sendStaticRangeFile(req, reply, file, {
        contentType,
        cacheControl: 'public, max-age=86400',
        missingDetail: missing.detail,
      });
    },
  });
}
