import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream, existsSync, realpathSync } from 'node:fs';
import { access, lstat, readFile, rm, unlink } from 'node:fs/promises';
import { join, resolve, win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type { NodeRelease, ReleaseManifest } from '@nano/product-contracts';
import { renameWithRetry } from './platform-io.js';
import { atomicPrivate } from './lifecycle.js';
import { loadNodeRelease } from './release.js';

const exec = promisify(execFile);
const TAR_BIN = resolveWindowsSystemBinary('tar');

export const RUNTIME_MANIFEST_FILE = '.runtime-manifest.json';

interface RuntimeIntegrityManifest {
  sha256: string;
  required_files: string[];
}

function lookupEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const target = key.toLowerCase();
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === target && typeof v === 'string' && v.trim().length > 0) {
      return v.trim();
    }
  }
  return undefined;
}

/** Resolve an inbox Windows System32 utility using `%SystemRoot%` / `%WINDIR%` rather than hardcoded `C:\Windows`. */
export function resolveWindowsSystemBinary(
  name: string,
  options: {
    platform?: NodeJS.Platform;
    env?: NodeJS.ProcessEnv;
    exists?: (candidate: string) => boolean;
  } = {},
): string {
  const platform = options.platform ?? process.platform;
  if (platform !== 'win32') return name;
  const env = options.env ?? process.env;
  const exists = options.exists ?? existsSync;
  const systemRoot =
    lookupEnvCaseInsensitive(env, 'SystemRoot') ??
    lookupEnvCaseInsensitive(env, 'WINDIR') ??
    'C:\\Windows';
  const exeName = name.toLowerCase().endsWith('.exe') ? name : `${name}.exe`;
  const candidate = win32.join(systemRoot, 'System32', exeName);
  return exists(candidate) ? candidate : exeName;
}

/** Strip Windows verbatim path prefixes (`\\?\UNC\` / `\\?\`) without altering normal paths. */
export function stripWindowsVerbatimPrefix(rawPath: string): string {
  if (/^\\\\\?\\UNC\\/i.test(rawPath)) {
    return `\\\\${rawPath.slice(8)}`;
  }
  if (rawPath.startsWith('\\\\?\\')) {
    return rawPath.slice(4);
  }
  return rawPath;
}

/** Extract a `.tar.gz` archive into `destDir` via stdin + `cwd` so Windows `tar.exe` narrow ANSI argv never corrupts Unicode paths. */
export async function extractTarGz(
  archivePath: string,
  destDir: string,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  await access(archivePath);
  const workDir = process.platform === 'win32' ? stripWindowsVerbatimPrefix(destDir) : destDir;
  await new Promise<void>((resolvePromise, rejectPromise) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (error) rejectPromise(error);
      else resolvePromise();
    };
    const stream = createReadStream(archivePath);
    const child = execFile(
      TAR_BIN,
      ['-xzf', '-'],
      { cwd: workDir, signal, windowsHide: true, maxBuffer: 10 * 1024 * 1024 },
      (error, _stdout, stderr) => {
        stream.destroy();
        if (error) {
          if (signal?.aborted) {
            finish(error);
            return;
          }
          const detail = typeof stderr === 'string' && stderr.trim() ? `: ${stderr.trim()}` : '';
          finish(new Error(`Extract ${archivePath} to ${workDir} failed${detail}`, { cause: error }));
          return;
        }
        finish();
      },
    );
    stream.on('error', (error) => {
      child.kill();
      finish(error);
    });
    if (!child.stdin) {
      stream.destroy();
      child.kill();
      finish(new Error(`tar process stdin unavailable for ${archivePath}`));
      return;
    }
    child.stdin.on('error', (error: NodeJS.ErrnoException) => {
      if (
        error.code === 'EPIPE' ||
        error.code === 'EOF' ||
        error.code === 'ECONNRESET' ||
        error.code === 'ERR_STREAM_DESTROYED'
      ) {
        return;
      }
      stream.destroy();
      child.kill();
      finish(error);
    });
    stream.pipe(child.stdin);
  });
}

/** Canonicalize a filesystem path for cross-process identity comparisons (handles 8.3 names, junctions, and win32 case). */
export function canonicalizePathForComparison(
  rawPath: string,
  options: {
    platform?: NodeJS.Platform;
    realpathFn?: (p: string) => string;
  } = {},
): string {
  const platform = options.platform ?? process.platform;
  const realpathFn = options.realpathFn ?? ((p: string) => realpathSync.native(p));
  let resolved: string;
  try {
    resolved = realpathFn(rawPath);
  } catch {
    resolved = platform === 'win32' ? win32.resolve(rawPath) : resolve(rawPath);
  }
  if (platform === 'win32') {
    return stripWindowsVerbatimPrefix(resolved).replaceAll('/', '\\').toLowerCase();
  }
  return resolved;
}

/** Determine whether `importMetaUrl` was invoked directly as `argv1`, resilient to Windows junctions/8.3/case differences. */
export function isDirectEntrypoint(
  importMetaUrl: string,
  argv1: string | undefined,
  options: {
    platform?: NodeJS.Platform;
    realpathFn?: (p: string) => string;
  } = {},
): boolean {
  if (!argv1) return false;
  let selfPath: string;
  try {
    selfPath = fileURLToPath(importMetaUrl);
  } catch {
    return false;
  }
  return (
    canonicalizePathForComparison(selfPath, options) ===
    canonicalizePathForComparison(argv1, options)
  );
}

/** Record required runtime assets discovered in the verified extracted stage so future cache hits can validate integrity. */
export async function writeRuntimeIntegrityManifest(
  runtimeStage: string,
  expectedSha256: string,
): Promise<void> {
  const candidates = [
    process.platform === 'win32' ? 'node.exe' : 'bin/node',
    'layout.mjs',
    'dependencies.json',
    'NODE-LICENSE',
    'tooling/node_modules/pnpm/bin/pnpm.cjs',
  ];
  const requiredFiles = candidates.filter(rel => existsSync(join(runtimeStage, rel)));
  const manifest: RuntimeIntegrityManifest = {
    sha256: expectedSha256,
    required_files: requiredFiles,
  };
  await atomicPrivate(join(runtimeStage, RUNTIME_MANIFEST_FILE), manifest);
}

/** Check whether an existing cached runtime slot is intact rather than blindly trusting `.ready`. */
export async function isRuntimeSlotHealthy(
  runtimeRoot: string,
  expectedSha256: string,
): Promise<boolean> {
  if (!existsSync(runtimeRoot) || !existsSync(join(runtimeRoot, '.ready'))) {
    return false;
  }
  const manifestPath = join(runtimeRoot, RUNTIME_MANIFEST_FILE);
  if (existsSync(manifestPath)) {
    try {
      const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as Partial<RuntimeIntegrityManifest>;
      if (parsed.sha256 !== expectedSha256 || !Array.isArray(parsed.required_files)) {
        return false;
      }
      for (const rel of parsed.required_files) {
        if (typeof rel !== 'string' || !existsSync(join(runtimeRoot, rel))) {
          return false;
        }
      }
    } catch {
      return false;
    }
  }
  const depsPath = join(runtimeRoot, 'dependencies.json');
  if (existsSync(depsPath)) {
    try {
      const edges = JSON.parse(await readFile(depsPath, 'utf8')) as Record<string, unknown>;
      if (!edges || typeof edges !== 'object' || Array.isArray(edges)) return false;
      for (const edgePath of Object.keys(edges)) {
        if (!existsSync(join(runtimeRoot, edgePath))) return false;
      }
    } catch {
      return false;
    }
  }
  // A real Node runtime archive always pairs NODE-LICENSE with the Node binary and layout script.
  if (existsSync(join(runtimeRoot, 'NODE-LICENSE'))) {
    const nodeRel = process.platform === 'win32' ? 'node.exe' : 'bin/node';
    if (!existsSync(join(runtimeRoot, nodeRel)) || !existsSync(join(runtimeRoot, 'layout.mjs'))) {
      return false;
    }
  }
  return true;
}

/** Quarantine and remove a broken directory or dangling symlink/junction without traversing into link targets. */
export async function retireBrokenSlot(
  parentDir: string,
  slotPath: string,
  prefix: string,
): Promise<void> {
  let info;
  try {
    info = await lstat(slotPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  if (info.isSymbolicLink()) {
    // On Windows a directory junction is reported as a symlink; unlink/rmdir removes only the link itself.
    await unlink(slotPath).catch(async () => {
      await rm(slotPath, { recursive: false, force: true });
    });
    return;
  }
  const rejected = join(parentDir, `${prefix}-${randomUUID()}`);
  await renameWithRetry(slotPath, rejected);
  await rm(rejected, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
}

export type ReadyVersionCheckResult = 'valid' | 'damaged' | 'conflict';

/** Validate a `.ready` version slot (marker digest, manifest match, layout verify, and required assets). */
export async function checkReadyVersionSlot(
  versionRoot: string,
  target: ReleaseManifest,
  versionsDirName: 'versions' | 'releases',
  matchesRelease: (actual: NodeRelease | undefined | null, expected: NodeRelease | ReleaseManifest) => boolean,
  signal?: AbortSignal,
): Promise<ReadyVersionCheckResult> {
  const readyPath = join(versionRoot, '.ready');
  if (!existsSync(readyPath)) return 'damaged';
  try {
    const readyText = (await readFile(readyPath, 'utf8')).trim();
    if (readyText !== target.sha256) {
      return 'damaged';
    }
  } catch {
    return 'damaged';
  }
  if (versionsDirName === 'releases' && !existsSync(join(versionRoot, '.installed'))) {
    return 'damaged';
  }
  if (!existsSync(join(versionRoot, '.release-manifest.json'))) {
    return 'damaged';
  }
  let installed: NodeRelease | undefined;
  try {
    installed = await loadNodeRelease(versionRoot);
  } catch {
    return 'damaged';
  }
  if (!matchesRelease(installed, target)) {
    return 'conflict';
  }
  const layoutScript = join(versionRoot, 'runtime', 'layout.mjs');
  if (existsSync(layoutScript)) {
    const nodeBin = join(versionRoot, 'runtime', process.platform === 'win32' ? 'node.exe' : 'bin/node');
    const execNode = existsSync(nodeBin) ? nodeBin : process.execPath;
    try {
      await exec(execNode, [layoutScript, 'verify', versionRoot], {
        signal,
        timeout: 60_000,
        windowsHide: true,
      });
    } catch (error) {
      if (signal?.aborted || typeof (error as { code?: unknown }).code !== 'number') {
        throw error;
      }
      return 'damaged';
    }
    return 'valid';
  }
  if (existsSync(join(versionRoot, 'workspaces.json'))) {
    // Layout-based release missing its runtime junction or layout.mjs verifier.
    return 'damaged';
  }
  if (!existsSync(join(versionRoot, 'apps/node/lib/cli.js'))) {
    return 'damaged';
  }
  return 'valid';
}
