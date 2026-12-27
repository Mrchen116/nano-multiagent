// Recreate the locked pnpm graph across macOS and Windows using directory symlinks/junctions and hardlinks.
import { existsSync, readFileSync, readdirSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, linkSync, copyFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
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
  if (process.platform === 'win32') {
    const jobRunner = join(stage, 'packages/cli-runtime/lib/WindowsJobRunner.exe');
    if (!existsSync(jobRunner)) {
      throw new Error(`Missing required WindowsJobRunner.exe at ${jobRunner}`);
    }
  }
  // Verify bundled private Git only for real Desktop payloads (identified by apps/im-server/lib/main.js),
  // preserving compatibility with Headless Unix archives and synthetic update-publication fixtures.
  if (existsSync(imMain) && (process.platform === 'win32' || process.platform === 'darwin')) {
    const gitRel = process.platform === 'win32' ? 'runtime/git/git.exe' : 'runtime/git/bin/git';
    const gitBin = join(stage, gitRel);
    if (!existsSync(gitBin)) {
      throw new Error(`Missing required bundled private Git at ${gitBin}`);
    }
    const strippedEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value === undefined) continue;
      if (key.toUpperCase() === 'PATH' || key.toUpperCase().startsWith('GIT_')) continue;
      strippedEnv[key] = value;
    }
    strippedEnv.GIT_CONFIG_NOSYSTEM = '1';
    strippedEnv.GIT_ATTR_NOSYSTEM = '1';
    strippedEnv.GIT_CONFIG_GLOBAL = process.platform === 'win32' ? 'NUL' : '/dev/null';
    strippedEnv.GIT_TERMINAL_PROMPT = '0';
    strippedEnv.GIT_EXEC_PATH = dirname(gitBin);
    const probeDir = mkdtempSync(join(tmpdir(), 'nano-layout-git-'));
    try {
      execFileSync(gitBin, ['--version'], { env: strippedEnv, stdio: 'pipe', windowsHide: true });
      execFileSync(gitBin, ['init', '--quiet', '--template='], { cwd: probeDir, env: strippedEnv, stdio: 'pipe', windowsHide: true });
    } finally {
      rmSync(probeDir, { recursive: true, force: true });
    }
  }
} else {
  throw new Error('Unknown layout operation');
}
