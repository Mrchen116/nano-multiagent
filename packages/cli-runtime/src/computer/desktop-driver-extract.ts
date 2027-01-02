import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { join, normalize, relative, resolve } from 'node:path';
import type { DesktopDriverRuntimeHooks, ResolvedCuaDriver } from './desktop-status.js';

export const CUA_DRIVER_MACOS_DESCRIPTOR_NAME = 'desktop-cua-driver-darwin-arm64.json';
export const CUA_DRIVER_WIN32_DESCRIPTOR_NAME = 'desktop-cua-driver-win32-x64.json';
export const CUA_DRIVER_READY_MARKER = '.cua-driver-ready.json';
const CUA_DRIVER_LOCK_DIR = '.cua-driver-extract.lock';
const WINDOWS_TRANSIENT_FS_CODES = new Set(['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY']);
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export const WINDOWS_REQUIRED_DRIVER_FILES = ['cua-driver.exe', 'cua-driver-uia.exe'] as const;
export const MACOS_REQUIRED_DRIVER_FILES = ['Contents/MacOS/cua-driver'] as const;

export interface ExtractBundledCuaDriverOptions {
  /** Skip the ready-marker shortcut and force an atomic re-extraction from the verified seed archive. */
  force?: boolean;
  /** Allow extracting the bundled driver even when a system candidate path exists on disk. */
  allowBundledOverSystem?: boolean;
}

interface CuaDriverReadyMarker {
  version?: string;
  sha256?: string;
  app_path?: string;
  binary_path?: string;
  files?: Record<string, string>;
}

interface SeedExtractionContext {
  platform: 'darwin' | 'win32';
  defaultVersion: string;
  helpersDir: string;
  seedDir: string;
  hooks: DesktopDriverRuntimeHooks;
  resolveExisting: () => ResolvedCuaDriver;
}

export function hasWindowsBundledFiles(dirPath: string): boolean {
  return WINDOWS_REQUIRED_DRIVER_FILES.every((file) => existsSync(join(dirPath, file)));
}

async function sha256NonEmptyFile(filePath: string): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size <= 0) return null;
    const bytes = await readFile(filePath);
    if (bytes.length === 0) return null;
    return createHash('sha256').update(bytes).digest('hex');
  } catch {
    return null;
  }
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash('sha256').update(bytes).digest('hex');
}

function safeRelativeTargetPath(targetRoot: string, relPath: string): string | null {
  const cleaned = relPath.trim().replaceAll('\\', '/');
  if (!cleaned || cleaned.startsWith('/') || cleaned.includes('\0')) return null;
  const candidate = resolve(targetRoot, normalize(cleaned));
  const rel = relative(resolve(targetRoot), candidate);
  if (!rel || rel.startsWith('..') || rel.includes(':')) return null;
  return candidate;
}

async function verifyReadyMarkerIntegrity(
  markerPath: string,
  targetRoot: string,
  expectedArchiveSha: string,
  requiredRelPaths: readonly string[],
): Promise<boolean> {
  const marker = await readFile(markerPath, 'utf8')
    .then((text) => JSON.parse(text) as CuaDriverReadyMarker)
    .catch(() => null);
  if (!marker || marker.sha256?.toLowerCase() !== expectedArchiveSha) {
    return false;
  }
  if (!marker.files || typeof marker.files !== 'object' || Array.isArray(marker.files)) {
    return false;
  }
  const entries = Object.entries(marker.files);
  if (entries.length === 0) return false;
  for (const required of requiredRelPaths) {
    if (!Object.hasOwn(marker.files, required)) return false;
  }
  for (const [relPath, expectedFileSha] of entries) {
    if (typeof expectedFileSha !== 'string' || !SHA256_HEX_RE.test(expectedFileSha)) {
      return false;
    }
    const resolvedFile = safeRelativeTargetPath(targetRoot, relPath);
    if (!resolvedFile) return false;
    const actualFileSha = await sha256NonEmptyFile(resolvedFile);
    if (!actualFileSha || actualFileSha.toLowerCase() !== expectedFileSha.toLowerCase()) {
      return false;
    }
  }
  return true;
}

async function computeRequiredFileHashes(
  targetRoot: string,
  requiredRelPaths: readonly string[],
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const relPath of requiredRelPaths) {
    const resolvedFile = safeRelativeTargetPath(targetRoot, relPath);
    if (!resolvedFile) {
      throw new Error(`Invalid bundled CuaDriver file path: ${relPath}`);
    }
    const digest = await sha256NonEmptyFile(resolvedFile);
    if (!digest) {
      throw new Error(`Extracted CuaDriver file is missing or empty: ${relPath}`);
    }
    files[relPath] = digest.toLowerCase();
  }
  return files;
}

async function renameWithWindowsRetry(
  src: string,
  dst: string,
  platform: 'darwin' | 'win32',
  hooks: DesktopDriverRuntimeHooks,
  signal: AbortSignal,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try {
      await rename(src, dst);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (platform !== 'win32' || attempt >= 6 || !WINDOWS_TRANSIENT_FS_CODES.has(code)) {
        throw error;
      }
      await hooks.sleep(50 * (attempt + 1), signal);
    }
  }
}

async function acquireExtractLock(
  helpersDir: string,
  hooks: DesktopDriverRuntimeHooks,
  signal: AbortSignal,
): Promise<() => Promise<void>> {
  const lockDir = join(helpersDir, CUA_DRIVER_LOCK_DIR);
  const deadline = Date.now() + 10_000;
  while (true) {
    signal.throwIfAborted();
    try {
      await mkdir(lockDir);
      return async () => {
        await rmdir(lockDir).catch(() => {});
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const info = await stat(lockDir).catch(() => undefined);
      if (info && Date.now() - info.mtimeMs > 60_000) {
        await rmdir(lockDir).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error('Timed out waiting for CuaDriver extraction lock.');
      }
      await hooks.sleep(80, signal);
    }
  }
}

async function findExtractedApp(stageRoot: string): Promise<string | null> {
  const direct = join(stageRoot, 'CuaDriver.app');
  if (existsSync(join(direct, 'Contents/MacOS/cua-driver'))) return direct;
  const entries = await readdir(stageRoot).catch(() => []);
  for (const entry of entries) {
    const nested = join(stageRoot, entry, 'CuaDriver.app');
    if (existsSync(join(nested, 'Contents/MacOS/cua-driver'))) return nested;
  }
  return null;
}

async function findExtractedWindowsDir(stageRoot: string): Promise<string | null> {
  if (hasWindowsBundledFiles(stageRoot)) return stageRoot;
  const entries = await readdir(stageRoot).catch(() => []);
  for (const entry of entries) {
    const nested = join(stageRoot, entry);
    if (hasWindowsBundledFiles(nested)) return nested;
  }
  return null;
}

function windowsTarExecutable(): string {
  const sysRoot = process.env.SystemRoot?.trim() || process.env.WINDIR?.trim() || 'C:\\Windows';
  const candidate = join(sysRoot, 'System32', 'tar.exe');
  return existsSync(candidate) ? candidate : 'tar.exe';
}

async function writeReadyMarkerAtomically(
  helpersDir: string,
  marker: CuaDriverReadyMarker,
  platform: 'darwin' | 'win32',
  hooks: DesktopDriverRuntimeHooks,
  signal: AbortSignal,
): Promise<void> {
  const markerPath = join(helpersDir, CUA_DRIVER_READY_MARKER);
  const tmpPath = join(helpersDir, `.cua-driver-ready.${process.pid}.${Date.now()}.tmp`);
  await writeFile(tmpPath, JSON.stringify(marker) + '\n', { mode: 0o600 });
  try {
    await renameWithWindowsRetry(tmpPath, markerPath, platform, hooks, signal);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/** Extract or repair the SHA-256-verified bundled CuaDriver seed archive with per-file integrity hashes. */
export async function extractBundledCuaDriverFromSeed(
  ctx: SeedExtractionContext,
  signal: AbortSignal,
  opts?: ExtractBundledCuaDriverOptions,
): Promise<ResolvedCuaDriver | null> {
  const { platform, defaultVersion, helpersDir, seedDir, hooks, resolveExisting } = ctx;
  const descriptorName =
    platform === 'darwin' ? CUA_DRIVER_MACOS_DESCRIPTOR_NAME : CUA_DRIVER_WIN32_DESCRIPTOR_NAME;
  const descriptorPath = join(seedDir, descriptorName);
  if (!existsSync(descriptorPath)) return null;
  const rawDesc = JSON.parse(await readFile(descriptorPath, 'utf8')) as {
    version?: string;
    archive?: string;
    sha256?: string;
  };
  if (
    !rawDesc.archive ||
    rawDesc.archive === '.' ||
    rawDesc.archive === '..' ||
    rawDesc.archive.includes('/') ||
    rawDesc.archive.includes('\\') ||
    !rawDesc.sha256 ||
    !SHA256_HEX_RE.test(rawDesc.sha256)
  ) {
    return null;
  }
  const expectedSha = rawDesc.sha256.toLowerCase();
  const archivePath = join(seedDir, rawDesc.archive);
  if (!existsSync(archivePath)) return null;

  await mkdir(helpersDir, { recursive: true });
  const release = await acquireExtractLock(helpersDir, hooks, signal);
  try {
    if (!opts?.allowBundledOverSystem) {
      const existing = resolveExisting();
      if (existing.binaryPath && existing.installSource === 'system') {
        return existing;
      }
    }

    const markerPath = join(helpersDir, CUA_DRIVER_READY_MARKER);
    const targetRoot = platform === 'darwin' ? join(helpersDir, 'CuaDriver.app') : join(helpersDir, 'cua-driver');
    const targetBinary =
      platform === 'darwin'
        ? join(targetRoot, 'Contents/MacOS/cua-driver')
        : join(targetRoot, 'cua-driver.exe');
    const requiredFiles =
      platform === 'darwin' ? MACOS_REQUIRED_DRIVER_FILES : WINDOWS_REQUIRED_DRIVER_FILES;

    if (!opts?.force) {
      const intact = await verifyReadyMarkerIntegrity(markerPath, targetRoot, expectedSha, requiredFiles);
      if (intact) {
        return {
          appPath: targetRoot,
          binaryPath: targetBinary,
          installSource: 'bundled',
        };
      }
    }

    const actualSha = (await sha256File(archivePath)).toLowerCase();
    if (actualSha !== expectedSha) {
      throw new Error('Bundled CuaDriver archive SHA-256 mismatch.');
    }

    const stage = await mkdtemp(join(helpersDir, '.cua-driver-stage-'));
    try {
      if (platform === 'darwin') {
        await hooks.execFile('/usr/bin/tar', ['-xzf', archivePath, '-C', stage], { signal, timeout: 30_000 });
        const stagedApp = await findExtractedApp(stage);
        if (!stagedApp) throw new Error('Extracted CuaDriver archive is missing CuaDriver.app.');
        const extractedFiles = await computeRequiredFileHashes(stagedApp, MACOS_REQUIRED_DRIVER_FILES);

        // Preserve macOS Gatekeeper / quarantine attributes; never strip com.apple.quarantine.
        const backupApp = join(stage, 'previous.app');
        const hadPrev = existsSync(targetRoot);
        if (hadPrev) await rename(targetRoot, backupApp);
        try {
          await rename(stagedApp, targetRoot);
        } catch (err) {
          if (hadPrev) await rename(backupApp, targetRoot).catch(() => {});
          throw err;
        }
        await writeReadyMarkerAtomically(
          helpersDir,
          {
            version: rawDesc.version ?? defaultVersion,
            sha256: expectedSha,
            app_path: targetRoot,
            binary_path: targetBinary,
            files: extractedFiles,
          },
          platform,
          hooks,
          signal,
        );
        return {
          appPath: targetRoot,
          binaryPath: targetBinary,
          installSource: 'bundled',
        };
      }

      // Windows: extract zip using inbox bsdtar (`tar.exe -xf`, without `-z`), verifying both executables.
      const extractDir = join(stage, 'unpacked');
      await mkdir(extractDir, { recursive: true });
      await hooks.execFile(windowsTarExecutable(), ['-xf', archivePath, '-C', extractDir], {
        signal,
        timeout: 30_000,
        windowsHide: true,
      });
      const stagedDir = await findExtractedWindowsDir(extractDir);
      if (!stagedDir) {
        throw new Error('Extracted CuaDriver archive is missing cua-driver.exe or cua-driver-uia.exe.');
      }
      const extractedFiles = await computeRequiredFileHashes(stagedDir, WINDOWS_REQUIRED_DRIVER_FILES);

      const backupDir = join(stage, 'previous');
      const hadPrev = existsSync(targetRoot);
      if (hadPrev) await renameWithWindowsRetry(targetRoot, backupDir, platform, hooks, signal);
      try {
        await renameWithWindowsRetry(stagedDir, targetRoot, platform, hooks, signal);
      } catch (err) {
        if (hadPrev) await renameWithWindowsRetry(backupDir, targetRoot, platform, hooks, signal).catch(() => {});
        throw err;
      }
      await writeReadyMarkerAtomically(
        helpersDir,
        {
          version: rawDesc.version ?? defaultVersion,
          sha256: expectedSha,
          app_path: targetRoot,
          binary_path: targetBinary,
          files: extractedFiles,
        },
        platform,
        hooks,
        signal,
      );
      return {
        appPath: targetRoot,
        binaryPath: targetBinary,
        installSource: 'bundled',
      };
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await release();
  }
}
