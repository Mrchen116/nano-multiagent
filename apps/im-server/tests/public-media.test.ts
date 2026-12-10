import { JSDOM } from 'jsdom';
import { publicMedia, readBootstrap } from '@nano/product-contracts/im-bootstrap';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createServer } from '../src/server.js';
import { PUBLIC_MEDIA_FILES } from '../src/public-media.js';

const heroBytes = Buffer.from('0123456789abcdefghij');
const heroZhBytes = Buffer.from('ZH_HERO_89abcdefghij');
const walkBytes = Buffer.from('ABCDEFGHIJ0123456789');
const walkEnBytes = Buffer.from('EN_WALK_IJ0123456789');
const walkLegacyBytes = Buffer.from('LEGACY_V4_0123456789');
let dir: string;
let mediaRoot: string;
let frontendDist: string;
let server: Awaited<ReturnType<typeof createServer>>;

async function start(withMediaDir: boolean) {
  server = await createServer({
    dbPath: join(dir, 'im.db'),
    publicUrl: 'https://im.example.test',
    nodeReleaseDir: dir,
    frontendDistDir: frontendDist,
    publicMediaDir: withMediaDir ? mediaRoot : undefined,
  });
  return server.listen({ host: '127.0.0.1', port: 0 });
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'im-public-media-'));
  mediaRoot = join(dir, 'public-media');
  frontendDist = join(dir, 'dist');
  await mkdir(mediaRoot, { recursive: true });
  await mkdir(join(frontendDist, 'assets'), { recursive: true });
  await writeFile(join(frontendDist, 'index.html'), '<html><body><div id="root"></div></body></html>');
  await writeFile(join(frontendDist, 'assets', 'hero-poster-12345678.webp'), Buffer.from('RIFF....WEBP'));
  await writeFile(join(mediaRoot, PUBLIC_MEDIA_FILES.hero), heroBytes);
  await writeFile(join(mediaRoot, PUBLIC_MEDIA_FILES.hero_zh), heroZhBytes);
  await writeFile(join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough), walkBytes);
  await writeFile(join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough_en), walkEnBytes);
});

afterEach(async () => {
  await server?.close();
  await rm(dir, { recursive: true, force: true });
});

it('serves whitelisted homepage MP4s with full GET, HEAD, byte ranges, If-Range, 416, and open query params', async () => {
  const origin = await start(true);
  const url = `${origin}/media/${PUBLIC_MEDIA_FILES.hero}`;

  const head = await fetch(url, { method: 'HEAD' });
  expect(head.status).toBe(200);
  expect(head.headers.get('content-type')).toBe('video/mp4');
  expect(head.headers.get('content-length')).toBe(String(heroBytes.length));
  expect(head.headers.get('accept-ranges')).toBe('bytes');
  expect(head.headers.get('cache-control')).toContain('max-age=86400');
  const tag = head.headers.get('etag')!;
  expect(tag).toBeTruthy();
  expect(await head.text()).toBe('');

  // Query parameters such as cache-busters must be accepted via im-http-query open:true.
  const withQuery = await fetch(`${url}?v=2026`, { headers: { range: 'bytes=0-4' } });
  expect(withQuery.status).toBe(206);
  expect(withQuery.headers.get('content-range')).toBe('bytes 0-4/20');
  expect(await withQuery.text()).toBe('01234');

  for (const [range, contentRange, body] of [
    ['bytes=10-', 'bytes 10-19/20', 'abcdefghij'],
    ['bytes=-4', 'bytes 16-19/20', 'ghij'],
    ['bytes=2-7', 'bytes 2-7/20', '234567'],
  ]) {
    const response = await fetch(url, { headers: { range, 'if-range': tag } });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe(contentRange);
    expect(Number(response.headers.get('content-length'))).toBe(body.length);
    expect(await response.text()).toBe(body);
  }

  const staleIfRange = await fetch(url, { headers: { range: 'bytes=0-4', 'if-range': '"stale"' } });
  expect(staleIfRange.status).toBe(200);
  expect(await staleIfRange.text()).toBe(heroBytes.toString());

  for (const range of ['bytes=99-', 'bytes=8-3', 'bytes=-0', 'bytes=0-2,4-6']) {
    const invalid = await fetch(url, { headers: { range } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get('content-range')).toBe('bytes */20');
  }
});

it('rejects non-whitelisted files, subdirectories, path traversal, and symlinks in both /media/* and bootstrap', async () => {
  await writeFile(join(mediaRoot, 'secret.txt'), 'private');
  await writeFile(join(dir, 'outside.mp4'), 'outside');
  await rm(join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough));
  await rm(join(mediaRoot, PUBLIC_MEDIA_FILES.hero_zh));
  await symlink(join(dir, 'outside.mp4'), join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough));
  await symlink(join(dir, 'outside.mp4'), join(mediaRoot, PUBLIC_MEDIA_FILES.hero_zh));
  await symlink(join(dir, 'outside.mp4'), join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough_legacy));

  const origin = await start(true);
  for (const path of [
    '/media',
    '/media/',
    '/media/secret.txt',
    '/media/hero-poster.webp',
    '/media/nested/' + PUBLIC_MEDIA_FILES.hero,
    '/media/../outside.mp4',
    '/media/' + PUBLIC_MEDIA_FILES.walkthrough,
    '/media/' + PUBLIC_MEDIA_FILES.hero_zh,
    '/media/' + PUBLIC_MEDIA_FILES.walkthrough_legacy,
  ]) {
    const res = await fetch(origin + path);
    expect(res.status, path).toBe(404);
    await res.text();
  }

  // Bootstrap must agree with /media/* and exclude symlinked files.
  const html = await (await fetch(origin + '/about')).text();
  const { window } = new JSDOM(html);
  try {
    expect(readBootstrap(window.document, publicMedia)).toEqual({
      hero: { video_url: `/media/${PUBLIC_MEDIA_FILES.hero}` },
      hero_zh: null,
      walkthrough: null,
      walkthrough_en: { video_url: `/media/${PUBLIC_MEDIA_FILES.walkthrough_en}` },
    });
  } finally {
    window.close();
  }
});

it('falls back to legacy crewden-walkthrough-v4.mp4 when crewden-walkthrough-zh.mp4 is absent, and prefers zh when both exist', async () => {
  await rm(join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough));
  await writeFile(join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough_legacy), walkLegacyBytes);

  const origin = await start(true);
  const legacyRes = await fetch(`${origin}/media/${PUBLIC_MEDIA_FILES.walkthrough_legacy}`, {
    headers: { range: 'bytes=0-8' },
  });
  expect(legacyRes.status).toBe(206);
  expect(await legacyRes.text()).toBe('LEGACY_V4');

  const fallbackHtml = await (await fetch(`${origin}/about`)).text();
  const fallbackDom = new JSDOM(fallbackHtml);
  try {
    expect(readBootstrap(fallbackDom.window.document, publicMedia)).toEqual({
      hero: { video_url: `/media/${PUBLIC_MEDIA_FILES.hero}` },
      hero_zh: { video_url: `/media/${PUBLIC_MEDIA_FILES.hero_zh}` },
      walkthrough: { video_url: `/media/${PUBLIC_MEDIA_FILES.walkthrough_legacy}` },
      walkthrough_en: { video_url: `/media/${PUBLIC_MEDIA_FILES.walkthrough_en}` },
    });
  } finally {
    fallbackDom.window.close();
  }

  // Once crewden-walkthrough-zh.mp4 is written alongside legacy v4, walkthrough prefers zh.
  await writeFile(join(mediaRoot, PUBLIC_MEDIA_FILES.walkthrough), walkBytes);
  const preferredHtml = await (await fetch(`${origin}/about`)).text();
  const preferredDom = new JSDOM(preferredHtml);
  try {
    expect(readBootstrap(preferredDom.window.document, publicMedia)?.walkthrough).toEqual({
      video_url: `/media/${PUBLIC_MEDIA_FILES.walkthrough}`,
    });
  } finally {
    preferredDom.window.close();
  }
});

it('injects bilingual publicMedia bootstrap on all SPA routes before #root and serves Vite /assets/*.webp without shadowing', async () => {
  const origin = await start(true);

  const heroZhRes = await fetch(`${origin}/media/${PUBLIC_MEDIA_FILES.hero_zh}`);
  expect(heroZhRes.status).toBe(200);
  expect(await heroZhRes.text()).toBe(heroZhBytes.toString());

  const walkEnRes = await fetch(`${origin}/media/${PUBLIC_MEDIA_FILES.walkthrough_en}`);
  expect(walkEnRes.status).toBe(200);
  expect(await walkEnRes.text()).toBe(walkEnBytes.toString());

  for (const route of ['/', '/about', '/login', '/register', '/chat']) {
    const html = await (await fetch(origin + route)).text();
    const { window } = new JSDOM(html);
    try {
      expect(readBootstrap(window.document, publicMedia), route).toEqual({
        hero: { video_url: `/media/${PUBLIC_MEDIA_FILES.hero}` },
        hero_zh: { video_url: `/media/${PUBLIC_MEDIA_FILES.hero_zh}` },
        walkthrough: { video_url: `/media/${PUBLIC_MEDIA_FILES.walkthrough}` },
        walkthrough_en: { video_url: `/media/${PUBLIC_MEDIA_FILES.walkthrough_en}` },
      });
    } finally {
      window.close();
    }
    const scriptPos = html.indexOf('id="nano-public-media"');
    const rootPos = html.indexOf('<div id="root">');
    expect(scriptPos).toBeGreaterThan(-1);
    expect(scriptPos).toBeLessThan(rootPos);
  }

  const poster = await fetch(`${origin}/assets/hero-poster-12345678.webp`);
  expect(poster.status).toBe(200);
  expect(poster.headers.get('content-type')).toBe('image/webp');
  expect(poster.headers.get('cache-control')).toContain('immutable');
  expect(Buffer.from(await poster.arrayBuffer()).toString()).toBe('RIFF....WEBP');
});

it('degrades gracefully when IM_PUBLIC_MEDIA_DIR is unset', async () => {
  const origin = await start(false);
  for (const filename of [
    PUBLIC_MEDIA_FILES.hero,
    PUBLIC_MEDIA_FILES.hero_zh,
    PUBLIC_MEDIA_FILES.walkthrough,
    PUBLIC_MEDIA_FILES.walkthrough_en,
    PUBLIC_MEDIA_FILES.walkthrough_legacy,
  ]) {
    const res = await fetch(`${origin}/media/${filename}`);
    expect(res.status, filename).toBe(404);
    await res.text();
  }

  const html = await (await fetch(`${origin}/about`)).text();
  const { window } = new JSDOM(html);
  try {
    expect(readBootstrap(window.document, publicMedia)).toEqual({
      hero: null,
      hero_zh: null,
      walkthrough: null,
      walkthrough_en: null,
    });
  } finally {
    window.close();
  }

  // Bundled Vite WebP posters still serve cleanly when IM_PUBLIC_MEDIA_DIR is absent.
  const poster = await fetch(`${origin}/assets/hero-poster-12345678.webp`);
  expect(poster.status).toBe(200);
  expect(poster.headers.get('content-type')).toBe('image/webp');
  expect(Buffer.from(await poster.arrayBuffer()).toString()).toBe('RIFF....WEBP');
});
