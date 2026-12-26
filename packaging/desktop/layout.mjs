// Recreate the locked pnpm graph across macOS and Windows using directory symlinks/junctions and hardlinks.
import { existsSync, readFileSync, readdirSync, mkdirSync, symlinkSync, linkSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const [action, stage, final, runtime, app] = process.argv.slice(2);
const linkType = process.platform === 'win32' ? 'junction' : 'dir';

function link(directory, name, target) {
  const path = join(directory, name);
  mkdirSync(dirname(path), { recursive: true });
  symlinkSync(resolve(target), path, linkType);
}

function mirror(source, dest) {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const srcPath = join(source, entry.name);
    const dstPath = join(dest, entry.name);
    if (entry.isDirectory()) {
      mirror(srcPath, dstPath);
    } else {
      try {
        linkSync(srcPath, dstPath);
      } catch {
        copyFileSync(srcPath, dstPath);
      }
    }
  }
}

if (action === 'runtime') {
  const edges = JSON.parse(readFileSync(join(stage, 'dependencies.json'), 'utf8'));
  for (const [path, target] of Object.entries(edges)) {
    link(stage, path, join(final, target));
  }
} else if (action === 'version') {
  mirror(app, stage);
  link(stage, 'runtime', runtime);
  const edges = JSON.parse(readFileSync(join(app, 'workspaces.json'), 'utf8'));
  for (const [path, target] of Object.entries(edges)) {
    link(stage, path, join(final, target));
  }
} else if (action === 'verify') {
  const at = createRequire(join(stage, 'apps/node/lib/cli.js'));
  await import(pathToFileURL(at.resolve('@nano/dsh-integration/client')).href);
  const dsh = createRequire(at.resolve('@nano/dsh-integration/client'));
  for (const name of ['@deepseek-ai/dsh', '@deepseek-ai/dsh-base']) {
    dsh.resolve(name + '/package.json');
  }
  await import(pathToFileURL(at.resolve('@nano/personal-assistant')).href);
  const imMain = join(stage, 'apps/im-server/lib/main.js');
  let sharpResolver;
  if (existsSync(imMain)) {
    const imAt = createRequire(imMain);
    imAt.resolve('fastify');
    sharpResolver = imAt;
  } else {
    sharpResolver = createRequire(at.resolve('@nano/channels'));
  }
  const sharpMod = await import(pathToFileURL(sharpResolver.resolve('sharp')).href);
  const sharp = sharpMod.default ?? sharpMod;
  const png = await sharp({
    create: { width: 1, height: 1, channels: 4, background: { r: 107, g: 67, b: 216, alpha: 1 } },
  }).png().toBuffer();
  if (!png || png.length < 8) {
    throw new Error('Bundled sharp native smoke failed to encode PNG');
  }
} else {
  throw new Error('Unknown layout operation');
}
