#!/usr/bin/env node
/**
 * Generate and verify Crewden default emoji & sticker shared catalog JSON and iOS 3x PNG assets
 * from the canonical `@nano/product-contracts/default-emojis` catalog and `src/IM/shared/default-emoji-svg.ts`.
 *
 * Usage:
 *   node scripts/generate-default-emoji-assets.mjs           # regenerate JSON + iOS Assets.xcassets PNGs
 *   node scripts/generate-default-emoji-assets.mjs --check   # verify catalog, SVG hash, and iOS assets are in sync
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHARED_JSON_PATH = resolve(ROOT, 'src/IM/shared/default-emoji-catalog.json');
const SHARED_SVGS_JSON_PATH = resolve(ROOT, 'src/IM/shared/default-emoji-svgs.json');
const IOS_ASSETS_ROOT = resolve(ROOT, 'src/IM/ios/NanoIM/Assets.xcassets');
const IOS_DATASET_DIR = resolve(IOS_ASSETS_ROOT, 'default-emoji-catalog.dataset');
const IOS_DATASET_JSON = resolve(IOS_DATASET_DIR, 'default-emoji-catalog.json');
const IOS_EMOJI_DIR = resolve(IOS_ASSETS_ROOT, 'DefaultEmojis');

const CHECK_ONLY = process.argv.includes('--check');

const contractsMod = await import(pathToFileURL(resolve(ROOT, 'packages/product-contracts/lib/default-emojis.js')).href);
const svgMod = await import(pathToFileURL(resolve(ROOT, 'src/IM/shared/default-emoji-svg.ts')).href);

const {
  DEFAULT_INLINE_EMOJIS,
  DEFAULT_STICKERS,
  DEFAULT_STICKER_PACK_META,
} = contractsMod;
const {
  INLINE_EMOJI_SVG_INNER,
  STICKER_SVG_INNER,
  buildInlineEmojiSvgDocument,
  buildStickerSvgDocument,
} = svgMod;

function inlineAssetName(id) {
  return `emoji_${id}`;
}

function stickerAssetName(id) {
  return `sticker_crewden_${id}`;
}

function computeArtworkDigest() {
  const hash = createHash('sha256');
  for (const item of DEFAULT_INLINE_EMOJIS) {
    const svg = INLINE_EMOJI_SVG_INNER[item.id];
    if (!svg) throw new Error(`Missing SVG artwork for inline emoji: ${item.id}`);
    hash.update(`inline:${item.id}:${svg}\n`);
  }
  for (const item of DEFAULT_STICKERS) {
    const svg = STICKER_SVG_INNER[item.id];
    if (!svg) throw new Error(`Missing SVG artwork for sticker: ${item.id}`);
    hash.update(`sticker:${item.id}:${svg}\n`);
  }
  return hash.digest('hex').slice(0, 16);
}

const catalogPayload = {
  version: 1,
  artwork_digest: computeArtworkDigest(),
  sticker_pack: DEFAULT_STICKER_PACK_META,
  inline_emojis: DEFAULT_INLINE_EMOJIS.map(item => ({
    ...item,
    asset_name: inlineAssetName(item.id),
  })),
  stickers: DEFAULT_STICKERS.map(item => ({
    ...item,
    asset_name: stickerAssetName(item.id),
  })),
};

const expectedJson = JSON.stringify(catalogPayload, null, 2) + '\n';
const svgsPayload = {
  version: 1,
  artwork_digest: catalogPayload.artwork_digest,
  inline: Object.fromEntries(DEFAULT_INLINE_EMOJIS.map(item => [item.id, buildInlineEmojiSvgDocument(item.id)])),
  stickers: Object.fromEntries(DEFAULT_STICKERS.map(item => [item.id, buildStickerSvgDocument(item.id)])),
};
const expectedSvgsJson = JSON.stringify(svgsPayload, null, 2) + '\n';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function checkPngFile(filePath) {
  if (!existsSync(filePath)) return `missing ${filePath}`;
  const buf = readFileSync(filePath);
  if (buf.length < 32 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return `invalid PNG ${filePath}`;
  }
  return null;
}

if (CHECK_ONLY) {
  const errors = [];
  if (!existsSync(SHARED_JSON_PATH) || readFileSync(SHARED_JSON_PATH, 'utf8') !== expectedJson) {
    errors.push(`Stale or missing ${SHARED_JSON_PATH}`);
  }
  if (!existsSync(SHARED_SVGS_JSON_PATH) || readFileSync(SHARED_SVGS_JSON_PATH, 'utf8') !== expectedSvgsJson) {
    errors.push(`Stale or missing ${SHARED_SVGS_JSON_PATH}`);
  }
  if (!existsSync(IOS_DATASET_JSON) || readFileSync(IOS_DATASET_JSON, 'utf8') !== expectedJson) {
    errors.push(`Stale or missing ${IOS_DATASET_JSON}`);
  }
  for (const item of DEFAULT_INLINE_EMOJIS) {
    const name = inlineAssetName(item.id);
    const pngPath = resolve(IOS_EMOJI_DIR, `${name}.imageset`, `${name}@3x.png`);
    const err = checkPngFile(pngPath);
    if (err) errors.push(err);
  }
  for (const item of DEFAULT_STICKERS) {
    const name = stickerAssetName(item.id);
    const pngPath = resolve(IOS_EMOJI_DIR, `${name}.imageset`, `${name}@3x.png`);
    const err = checkPngFile(pngPath);
    if (err) errors.push(err);
  }
  if (errors.length > 0) {
    console.error(`Default emoji asset check failed (${errors.length} issue(s)):\n  - ${errors.join('\n  - ')}`);
    console.error('Run: node scripts/generate-default-emoji-assets.mjs');
    process.exit(1);
  }
  console.log(
    `Default emoji assets OK (${DEFAULT_INLINE_EMOJIS.length} inline emojis + ${DEFAULT_STICKERS.length} stickers, digest=${catalogPayload.artwork_digest}).`,
  );
  process.exit(0);
}

// Write shared JSON and iOS dataset JSON
mkdirSync(dirname(SHARED_JSON_PATH), { recursive: true });
writeFileSync(SHARED_JSON_PATH, expectedJson, 'utf8');
writeFileSync(SHARED_SVGS_JSON_PATH, expectedSvgsJson, 'utf8');

mkdirSync(IOS_DATASET_DIR, { recursive: true });
writeFileSync(
  resolve(IOS_DATASET_DIR, 'Contents.json'),
  JSON.stringify({ data: [{ filename: 'default-emoji-catalog.json', idiom: 'universal' }], info: { author: 'xcode', version: 1 } }) + '\n',
  'utf8',
);
writeFileSync(IOS_DATASET_JSON, expectedJson, 'utf8');

// Rasterize all 48 SVGs into crisp @3x PNGs using Playwright Chromium
const { chromium } = await import(
  pathToFileURL(resolve(ROOT, 'src/IM/frontend/node_modules/playwright/index.mjs')).href
);

mkdirSync(IOS_EMOJI_DIR, { recursive: true });
writeFileSync(
  resolve(IOS_EMOJI_DIR, 'Contents.json'),
  JSON.stringify({ info: { author: 'xcode', version: 1 }, properties: { 'provides-namespace': false } }, null, 2) + '\n',
  'utf8',
);

const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 420 }, deviceScaleFactor: 1 });

  async function renderSvgToPng(svgMarkup, sizePx, outPath) {
    await page.setContent(
      `<!doctype html><html><body style="margin:0;padding:0;background:transparent;width:${sizePx}px;height:${sizePx}px;overflow:hidden;">` +
        `<div id="art" style="width:${sizePx}px;height:${sizePx}px;display:flex;align-items:center;justify-content:center;">${svgMarkup}</div>` +
        `</body></html>`,
    );
    await page.evaluate(size => {
      const svg = document.querySelector('#art svg');
      if (svg) {
        svg.setAttribute('width', String(size));
        svg.setAttribute('height', String(size));
      }
    }, sizePx);
    const el = page.locator('#art');
    await el.screenshot({ path: outPath, omitBackground: true, type: 'png' });
  }

  for (const item of DEFAULT_INLINE_EMOJIS) {
    const name = inlineAssetName(item.id);
    const dir = resolve(IOS_EMOJI_DIR, `${name}.imageset`);
    mkdirSync(dir, { recursive: true });
    const filename = `${name}@3x.png`;
    await renderSvgToPng(buildInlineEmojiSvgDocument(item.id), 72, resolve(dir, filename));
    writeFileSync(
      resolve(dir, 'Contents.json'),
      JSON.stringify(
        {
          images: [{ filename, idiom: 'universal', scale: '3x' }],
          info: { author: 'xcode', version: 1 },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }

  for (const item of DEFAULT_STICKERS) {
    const name = stickerAssetName(item.id);
    const dir = resolve(IOS_EMOJI_DIR, `${name}.imageset`);
    mkdirSync(dir, { recursive: true });
    const filename = `${name}@3x.png`;
    await renderSvgToPng(buildStickerSvgDocument(item.id), 384, resolve(dir, filename));
    writeFileSync(
      resolve(dir, 'Contents.json'),
      JSON.stringify(
        {
          images: [{ filename, idiom: 'universal', scale: '3x' }],
          info: { author: 'xcode', version: 1 },
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
  }
} finally {
  await browser.close();
}

console.log(
  `Generated default emoji assets: ${DEFAULT_INLINE_EMOJIS.length} inline emojis (72px @3x) + ${DEFAULT_STICKERS.length} stickers (384px @3x), digest=${catalogPayload.artwork_digest}.`,
);
