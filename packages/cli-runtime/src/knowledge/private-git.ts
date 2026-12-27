import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export type PrivateGitSource = 'env' | 'bundled' | 'system';

export interface ResolvedPrivateGit {
  /** Executable path or `'git'` fallback for non-bundled dev/headless environments. */
  binary: string;
  /** Directory containing the bundled private Git executable (only set when `source === 'bundled'`). */
  execPathDir?: string;
  /** Resolution origin used to control `GIT_EXEC_PATH` isolation behavior. */
  source: PrivateGitSource;
}

/** Return the platform null device path for isolating Git config and hooks. */
export function gitNullDevice(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'NUL' : '/dev/null';
}

/** Build deterministic `-c` flags that isolate memory Git operations from user/system settings. */
export function privateGitConfigArgs(platform: NodeJS.Platform = process.platform): string[] {
  const nullDev = gitNullDevice(platform);
  return [
    '-c', `core.hooksPath=${nullDev}`,
    '-c', 'commit.gpgsign=false',
    '-c', 'core.quotepath=false',
    '-c', 'safe.directory=*',
  ];
}

function isExistingFile(candidate: string): boolean {
  try {
    return statSync(candidate).isFile();
  } catch {
    return false;
  }
}

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, target: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== 'win32') return env[target];
  const upper = target.toUpperCase();
  let matched: string | undefined;
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === upper) matched = value;
  }
  return matched;
}

function readBundledPrivateGitFlag(versionRoot: string): boolean {
  const manifestPath = join(versionRoot, '.nano-release.json');
  if (!isExistingFile(manifestPath)) return false;
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8')) as { bundled_private_git?: unknown };
    return parsed?.bundled_private_git === true;
  } catch {
    return false;
  }
}

/** Resolve the private Git binary used exclusively by host memory management.
 *
 * Resolution order:
 * 1. Explicit `NANO_MEMORY_GIT_PATH` override (fail-closed if set to an invalid path).
 * 2. Bundled `runtime/git/` sibling next to packaged `node` (`process.execPath`) or version root.
 * 3. Fail-closed if the running release explicitly declares `bundled_private_git: true` in
 *    `.nano-release.json` yet the private binary is missing; otherwise fall back to `'git'`
 *    for development checkouts, Headless Unix archives, and online `nano-node.tgz` installs.
 *
 * Args:
 *   options: Optional platform, `execPath`, environment, and module URL overrides for tests.
 *
 * Returns:
 *   Resolved Git executable descriptor without ever mutating `PATH`.
 */
export function resolvePrivateGitBinary(options: {
  platform?: NodeJS.Platform;
  execPath?: string;
  env?: NodeJS.ProcessEnv;
  moduleUrl?: string;
} = {}): ResolvedPrivateGit {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const execPath = options.execPath ?? process.execPath;
  const moduleUrl = options.moduleUrl ?? import.meta.url;

  const explicit = readEnvCaseInsensitive(env, 'NANO_MEMORY_GIT_PATH', platform)?.trim();
  if (explicit) {
    if (!isExistingFile(explicit)) {
      throw new Error(`NANO_MEMORY_GIT_PATH points to a missing or non-file Git binary: ${explicit}`);
    }
    return { binary: explicit, source: 'env' };
  }

  const execDir = dirname(execPath);
  const bundledCandidates: string[] = [];
  const versionRoots: string[] = [];

  if (platform === 'win32') {
    bundledCandidates.push(resolve(execDir, 'git', 'git.exe'));
    versionRoots.push(resolve(execDir, '..'));
  } else if (platform === 'darwin') {
    bundledCandidates.push(resolve(execDir, '..', 'git', 'bin', 'git'));
    versionRoots.push(resolve(execDir, '..', '..'));
  }

  if (moduleUrl.startsWith('file:')) {
    try {
      const moduleDir = dirname(fileURLToPath(moduleUrl));
      // Packaged layout: <versionRoot>/packages/cli-runtime/lib/knowledge/private-git.js
      const rootFromModule = resolve(moduleDir, '..', '..', '..', '..');
      versionRoots.push(rootFromModule);
      if (platform === 'win32') {
        bundledCandidates.push(join(rootFromModule, 'runtime', 'git', 'git.exe'));
      } else if (platform === 'darwin') {
        bundledCandidates.push(join(rootFromModule, 'runtime', 'git', 'bin', 'git'));
      }
    } catch {
      // Ignore synthetic non-file URLs in test runners.
    }
  }

  for (const candidate of bundledCandidates) {
    if (isExistingFile(candidate)) {
      return { binary: candidate, execPathDir: dirname(candidate), source: 'bundled' };
    }
  }

  const checkedRoots = new Set<string>();
  for (const root of versionRoots) {
    if (checkedRoots.has(root)) continue;
    checkedRoots.add(root);
    if (readBundledPrivateGitFlag(root)) {
      const expectedRel = platform === 'win32' ? 'runtime/git/git.exe' : 'runtime/git/bin/git';
      throw new Error(
        `Bundled private Git is required by ${join(root, '.nano-release.json')} but missing at ${join(root, expectedRel)}`,
      );
    }
  }

  return { binary: 'git', source: 'system' };
}

/** Construct a completely isolated environment for private/host Git invocations.
 *
 * Clears all inherited `GIT_*` variables (case-insensitively), disables system/global Git
 * config & attributes and interactive prompts, and sets `GIT_EXEC_PATH` ONLY when running
 * the bundled single-purpose private Git binary (never overriding `GIT_EXEC_PATH` for system
 * or externally installed Git binaries).
 *
 * Args:
 *   options: Environment inputs and resolved private Git metadata.
 *
 * Returns:
 *   Clean environment dictionary safe to pass to `spawn` / `execFileSync`.
 */
export function buildIsolatedGitEnv(options: {
  baseEnv?: NodeJS.ProcessEnv;
  extraEnv?: Record<string, string>;
  platform?: NodeJS.Platform;
  execPathDir?: string;
  source?: PrivateGitSource;
} = {}): Record<string, string> {
  const platform = options.platform ?? process.platform;
  const baseEnv = options.baseEnv ?? process.env;
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (key.toUpperCase().startsWith('GIT_')) continue;
    clean[key] = value;
  }
  clean.GIT_CONFIG_NOSYSTEM = '1';
  clean.GIT_ATTR_NOSYSTEM = '1';
  clean.GIT_CONFIG_GLOBAL = gitNullDevice(platform);
  clean.GIT_TERMINAL_PROMPT = '0';
  if (options.source === 'bundled' && options.execPathDir) {
    clean.GIT_EXEC_PATH = options.execPathDir;
  }
  if (options.extraEnv) {
    for (const [key, value] of Object.entries(options.extraEnv)) {
      clean[key] = value;
    }
  }
  return clean;
}
