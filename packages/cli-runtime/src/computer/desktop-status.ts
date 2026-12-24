import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

export type DesktopPermissionState =
  | 'ready'
  | 'needs_permissions'
  | 'starting'
  | 'start_failed'
  | 'not_installed'
  | 'unsupported';

export interface DesktopPermissionsStatus {
  platform: 'darwin' | 'win32' | 'linux' | 'other';
  available: boolean;
  state?: DesktopPermissionState;
  accessibility?: boolean;
  screen_recording?: boolean;
  app_name?: string;
  install_source?: 'system' | 'bundled' | 'missing';
  message?: string;
}

export const cuaDriver = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
export const CUA_DRIVER_APP_DISPLAY_NAME = 'Cua Driver';
const CUA_DRIVER_DESCRIPTOR_NAME = 'desktop-cua-driver-darwin-arm64.json';
const CUA_DRIVER_READY_MARKER = '.cua-driver-ready.json';
const CUA_DRIVER_LOCK_DIR = '.cua-driver-extract.lock';
const exec = promisify(execFile);

export type DesktopInstallSource = 'system' | 'bundled' | 'missing';

export interface ResolvedCuaDriver {
  appPath: string | null;
  binaryPath: string | null;
  installSource: DesktopInstallSource;
}

export interface DesktopDriverRuntimeHooks {
  execFile: (
    file: string,
    args: readonly string[],
    options: { signal?: AbortSignal; timeout?: number },
  ) => Promise<{ stdout: string; stderr: string }>;
  launchSilent: (resolved: ResolvedCuaDriver, signal: AbortSignal) => Promise<void>;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}

const defaultSleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolvePromise, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolvePromise();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });

const defaultHooks: DesktopDriverRuntimeHooks = {
  execFile: (file, args, options) => exec(file, [...args], options),
  launchSilent: async (resolved, signal) => {
    if (!resolved.appPath) throw new Error('Desktop control component path is missing.');
    if (resolved.appPath.endsWith('.app')) {
      await exec('/usr/bin/open', ['-g', '-j', '-a', resolved.appPath, '--args', 'serve', '--no-permissions-gate'], {
        signal,
        timeout: 5000,
      });
    } else if (resolved.binaryPath) {
      await exec(resolved.binaryPath, ['serve', '--no-permissions-gate'], { signal, timeout: 5000 });
    }
  },
  sleep: defaultSleep,
};

let runtimeHooks: DesktopDriverRuntimeHooks = defaultHooks;

/** Override command execution and launch hooks in unit tests. */
export function setDesktopDriverHooksForTest(overrides?: Partial<DesktopDriverRuntimeHooks>): void {
  runtimeHooks = overrides ? { ...defaultHooks, ...overrides } : defaultHooks;
}

function currentPlatform(): DesktopPermissionsStatus['platform'] {
  return process.platform === 'darwin' || process.platform === 'win32' || process.platform === 'linux'
    ? process.platform
    : 'other';
}

function binaryForCandidate(candidate: string): { appPath: string; binaryPath: string } {
  const trimmed = candidate.trim();
  if (trimmed.endsWith('.app')) {
    return { appPath: trimmed, binaryPath: join(trimmed, 'Contents/MacOS/cua-driver') };
  }
  const suffix = '/Contents/MacOS/cua-driver';
  if (trimmed.endsWith(suffix)) {
    return { appPath: trimmed.slice(0, -suffix.length), binaryPath: trimmed };
  }
  return { appPath: trimmed, binaryPath: trimmed };
}

function systemAppPath(): string {
  return process.env.CREWDEN_SYSTEM_CUA_DRIVER_APP?.trim() || '/Applications/CuaDriver.app';
}

function configuredHelpersDir(): string | null {
  const explicit = process.env.CREWDEN_DESKTOP_HELPERS_DIR?.trim();
  if (explicit) return explicit;
  const desktopHome = process.env.CREWDEN_DESKTOP_HOME?.trim();
  if (desktopHome) return join(desktopHome, 'helpers');
  return null;
}

/** Resolve the installed macOS CuaDriver.app without preferring a duplicate over an existing system install. */
export function resolveCuaDriverApp(): ResolvedCuaDriver {
  if (process.platform !== 'darwin') {
    return { appPath: null, binaryPath: null, installSource: 'missing' };
  }
  const sysPath = systemAppPath();
  const explicit = process.env.CREWDEN_CUA_DRIVER_APP?.trim() || process.env.NANO_CUA_DRIVER_APP?.trim();
  if (explicit) {
    const candidate = binaryForCandidate(explicit);
    if (existsSync(candidate.binaryPath)) {
      return {
        ...candidate,
        installSource: resolve(candidate.appPath) === resolve(sysPath) ? 'system' : 'bundled',
      };
    }
  }
  const sysCandidate = binaryForCandidate(sysPath);
  if (existsSync(sysCandidate.binaryPath)) {
    return { ...sysCandidate, installSource: 'system' };
  }
  const helpersDir = configuredHelpersDir();
  const bundledCandidates = helpersDir
    ? [join(helpersDir, 'CuaDriver.app')]
    : [join(homedir(), 'Library/Application Support/CrewdenDesktop/helpers/CuaDriver.app')];
  for (const appDir of bundledCandidates) {
    const candidate = binaryForCandidate(appDir);
    if (existsSync(candidate.binaryPath)) {
      return { ...candidate, installSource: 'bundled' };
    }
  }
  return { appPath: null, binaryPath: null, installSource: 'missing' };
}

async function sha256File(filePath: string): Promise<string> {
  const bytes = await readFile(filePath);
  return createHash('sha256').update(bytes).digest('hex');
}

async function acquireExtractLock(helpersDir: string, signal: AbortSignal): Promise<() => Promise<void>> {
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
      await runtimeHooks.sleep(80, signal);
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

/** Extract the SHA-256-verified seed archive into `<helpers>/CuaDriver.app` when no system/bundled copy exists. */
export async function extractBundledCuaDriverIfSeedPresent(signal: AbortSignal): Promise<ResolvedCuaDriver | null> {
  if (process.platform !== 'darwin') return null;
  const seedDir = process.env.CREWDEN_DESKTOP_SEED_ARCHIVES_DIR?.trim();
  const helpersDir = configuredHelpersDir();
  if (!seedDir || !helpersDir) return null;
  const descriptorPath = join(seedDir, CUA_DRIVER_DESCRIPTOR_NAME);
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
    !/^[a-f0-9]{64}$/i.test(rawDesc.sha256)
  ) {
    return null;
  }
  const expectedSha = rawDesc.sha256.toLowerCase();
  const archivePath = join(seedDir, rawDesc.archive);
  if (!existsSync(archivePath)) return null;

  await mkdir(helpersDir, { recursive: true });
  const release = await acquireExtractLock(helpersDir, signal);
  try {
    const existing = resolveCuaDriverApp();
    if (existing.binaryPath) {
      if (existing.installSource === 'system') return existing;
      const markerPath = join(helpersDir, CUA_DRIVER_READY_MARKER);
      const marker = await readFile(markerPath, 'utf8')
        .then((text) => JSON.parse(text) as { sha256?: string })
        .catch(() => null);
      if (marker?.sha256?.toLowerCase() === expectedSha) return existing;
    }

    const actualSha = (await sha256File(archivePath)).toLowerCase();
    if (actualSha !== expectedSha) {
      throw new Error('Bundled CuaDriver archive SHA-256 mismatch.');
    }

    const stage = await mkdtemp(join(helpersDir, '.cua-driver-stage-'));
    try {
      await runtimeHooks.execFile('/usr/bin/tar', ['-xzf', archivePath, '-C', stage], { signal, timeout: 30_000 });
      const stagedApp = await findExtractedApp(stage);
      if (!stagedApp) throw new Error('Extracted CuaDriver archive is missing CuaDriver.app.');
      await runtimeHooks
        .execFile('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', stagedApp], { signal, timeout: 5_000 })
        .catch(() => {});

      const targetApp = join(helpersDir, 'CuaDriver.app');
      const backupApp = join(stage, 'previous.app');
      const hadPrev = existsSync(targetApp);
      if (hadPrev) await rename(targetApp, backupApp);
      try {
        await rename(stagedApp, targetApp);
      } catch (err) {
        if (hadPrev) await rename(backupApp, targetApp).catch(() => {});
        throw err;
      }
      await writeFile(
        join(helpersDir, CUA_DRIVER_READY_MARKER),
        JSON.stringify({ version: rawDesc.version ?? '0.38.0', sha256: expectedSha, app_path: targetApp }) + '\n',
        { mode: 0o600 },
      );
      return {
        appPath: targetApp,
        binaryPath: join(targetApp, 'Contents/MacOS/cua-driver'),
        installSource: 'bundled',
      };
    } finally {
      await rm(stage, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await release();
  }
}

/** Query the application-owned daemon without starting it or requesting macOS grants. */
export async function desktopStatus(signal: AbortSignal): Promise<DesktopPermissionsStatus> {
  const platform = currentPlatform();
  if (platform !== 'darwin') {
    return {
      platform,
      available: false,
      state: 'unsupported',
      message: 'Native window control requires a macOS node.',
    };
  }
  const resolved = resolveCuaDriverApp();
  if (!resolved.binaryPath) {
    return {
      platform: 'darwin',
      available: false,
      state: 'not_installed',
      app_name: CUA_DRIVER_APP_DISPLAY_NAME,
      install_source: 'missing',
      message: 'Desktop control component is not installed on this Mac.',
    };
  }
  let stdout: string;
  try {
    ({ stdout } = await runtimeHooks.execFile(resolved.binaryPath, ['permissions', 'status', '--json'], {
      signal,
      timeout: 5000,
    }));
  } catch (error) {
    signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        platform: 'darwin',
        available: false,
        state: 'not_installed',
        app_name: CUA_DRIVER_APP_DISPLAY_NAME,
        install_source: 'missing',
        message: 'Desktop control component is not installed on this Mac.',
      };
    }
    return {
      platform: 'darwin',
      available: false,
      state: 'start_failed',
      app_name: CUA_DRIVER_APP_DISPLAY_NAME,
      install_source: resolved.installSource,
      message: error instanceof Error ? error.message : 'Unable to reach desktop control component.',
    };
  }
  let status: {
    daemon_running?: boolean;
    status?: string;
    accessibility?: boolean;
    screen_recording?: boolean;
  };
  try {
    status = JSON.parse(stdout) as typeof status;
  } catch {
    return {
      platform: 'darwin',
      available: false,
      state: 'start_failed',
      app_name: CUA_DRIVER_APP_DISPLAY_NAME,
      install_source: resolved.installSource,
      message: 'Desktop control component returned invalid status output.',
    };
  }
  if (status.daemon_running === false || status.status === 'unknown') {
    return {
      platform: 'darwin',
      available: false,
      state: 'start_failed',
      app_name: CUA_DRIVER_APP_DISPLAY_NAME,
      install_source: resolved.installSource,
      message: 'Desktop control component is not running on this Mac.',
    };
  }
  const accessibility = status.accessibility === true;
  const screenRecording = status.screen_recording === true;
  return {
    platform: 'darwin',
    available: true,
    state: accessibility && screenRecording ? 'ready' : 'needs_permissions',
    accessibility,
    screen_recording: screenRecording,
    app_name: CUA_DRIVER_APP_DISPLAY_NAME,
    install_source: resolved.installSource,
  };
}

let inFlightEnsure: Promise<{ status: DesktopPermissionsStatus; recovered: boolean }> | null = null;

async function runEnsureDesktopDriver(
  signal: AbortSignal,
  opts?: { repair?: boolean; timeoutMs?: number },
): Promise<{ status: DesktopPermissionsStatus; recovered: boolean }> {
  const platform = currentPlatform();
  if (platform !== 'darwin') {
    return {
      status: { platform, available: false, state: 'unsupported' },
      recovered: false,
    };
  }
  const initial = await desktopStatus(signal);
  if (initial.available && !opts?.repair) {
    return { status: initial, recovered: false };
  }
  let resolved = resolveCuaDriverApp();
  if (!resolved.binaryPath || (opts?.repair && resolved.installSource !== 'system')) {
    try {
      const extracted = await extractBundledCuaDriverIfSeedPresent(signal);
      if (extracted) resolved = extracted;
      else resolved = resolveCuaDriverApp();
    } catch (error) {
      return {
        status: {
          platform: 'darwin',
          available: false,
          state: 'start_failed',
          app_name: CUA_DRIVER_APP_DISPLAY_NAME,
          install_source: resolved.installSource,
          message: error instanceof Error ? error.message : 'Failed to prepare desktop control component.',
        },
        recovered: false,
      };
    }
  }
  if (!resolved.binaryPath || !resolved.appPath) {
    return {
      status: {
        platform: 'darwin',
        available: false,
        state: 'not_installed',
        app_name: CUA_DRIVER_APP_DISPLAY_NAME,
        install_source: 'missing',
        message: 'Desktop control component is not installed on this Mac.',
      },
      recovered: false,
    };
  }
  if (opts?.repair) {
    // Clear any wedged/non-serving LaunchServices instance so `open --args serve` takes effect.
    await runtimeHooks
      .execFile(resolved.binaryPath, ['stop'], { signal, timeout: 1500 })
      .catch(() => {});
  }
  try {
    await runtimeHooks.launchSilent(resolved, signal);
  } catch (error) {
    return {
      status: {
        platform: 'darwin',
        available: false,
        state: 'start_failed',
        app_name: CUA_DRIVER_APP_DISPLAY_NAME,
        install_source: resolved.installSource,
        message: error instanceof Error ? error.message : 'Failed to launch desktop control component.',
      },
      recovered: false,
    };
  }

  const deadline = Date.now() + (opts?.timeoutMs ?? 3500);
  let lastStatus: DesktopPermissionsStatus = {
    platform: 'darwin',
    available: false,
    state: 'start_failed',
    app_name: CUA_DRIVER_APP_DISPLAY_NAME,
    install_source: resolved.installSource,
    message: 'Desktop control component did not respond in time.',
  };
  while (Date.now() < deadline) {
    signal.throwIfAborted();
    const polled = await desktopStatus(signal);
    lastStatus = polled;
    if (polled.available) {
      return { status: polled, recovered: true };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await runtimeHooks.sleep(Math.min(250, remaining), signal);
  }
  return {
    status: { ...lastStatus, state: 'start_failed' },
    recovered: false,
  };
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolvePromise, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolvePromise(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

/** Ensure the bundled or system macOS desktop component is silently running, with single-flight serialization. */
export async function ensureDesktopDriverRunning(
  signal: AbortSignal,
  opts?: { repair?: boolean; timeoutMs?: number },
): Promise<{ status: DesktopPermissionsStatus; recovered: boolean }> {
  signal.throwIfAborted();
  while (opts?.repair && inFlightEnsure) {
    await raceWithSignal(inFlightEnsure.catch(() => undefined), signal);
  }
  if (!inFlightEnsure) {
    const internalSignal = AbortSignal.timeout(Math.max(8_000, (opts?.timeoutMs ?? 3500) + 4_500));
    const task = runEnsureDesktopDriver(internalSignal, opts).finally(() => {
      if (inFlightEnsure === task) inFlightEnsure = null;
    });
    inFlightEnsure = task;
  }
  return raceWithSignal(inFlightEnsure, signal);
}

/** Reject desktop targets whose normal control surface belongs to the browser or shell tools. */
export function checkDesktopRole(info: {
  CFBundleIdentifier?: string;
  LSApplicationCategoryType?: string;
  CFBundleURLTypes?: { CFBundleURLSchemes?: string[] }[];
}) {
  const identifier = info.CFBundleIdentifier?.toLowerCase();
  if (!identifier) throw new Error('The application bundle identity is unavailable.');
  const schemes = new Set(
    (info.CFBundleURLTypes ?? []).flatMap((type) => type.CFBundleURLSchemes ?? []).map((s) => s.toLowerCase()),
  );
  if (
    schemes.has('http') ||
    schemes.has('https') ||
    /^(com\.apple\.safari|com\.google\.chrome|org\.mozilla\.firefox|com\.microsoft\.edgemac|com\.brave\.browser|org\.chromium\.chromium)(\.|$)/.test(
      identifier,
    )
  ) {
    throw new Error('Use the browser surface for this browser; native control is unavailable.');
  }
  const codeApps = new Set([
    'com.apple.terminal',
    'com.apple.scripteditor2',
    'com.apple.automator',
    'com.apple.shortcuts',
    'com.apple.dt.xcode',
    'com.googlecode.iterm2',
    'com.mitchellh.ghostty',
    'dev.warp.warp-stable',
    'net.kovidgoyal.kitty',
    'org.alacritty',
    'com.github.wez.wezterm',
    'org.hammerspoon.hammerspoon',
    'com.microsoft.vscode',
    'com.microsoft.vscodeinsiders',
    'com.todesktop.230313mzl4w4u92',
    'dev.zed.zed',
  ]);
  if (
    codeApps.has(identifier) ||
    info.LSApplicationCategoryType === 'public.app-category.developer-tools' ||
    ['ssh', 'telnet', 'applescript'].some((scheme) => schemes.has(scheme))
  ) {
    throw new Error(
      'Use the task’s approved shell tools for terminal, scripting and development applications.',
    );
  }
}

/** Check the running application's installed bundle, using only a path observed by Cua. */
export async function verifyDesktopApp(bundleId: string, path: string | undefined, signal: AbortSignal) {
  if (!path?.startsWith('/') || !path.endsWith('.app'))
    throw new Error('Cannot verify the installed desktop bundle.');
  const { stdout } = await exec(
    '/usr/bin/plutil',
    ['-convert', 'json', '-o', '-', path + '/Contents/Info.plist'],
    { signal, timeout: 3000 },
  );
  const info = JSON.parse(stdout);
  if (info.CFBundleIdentifier !== bundleId)
    throw new Error('Desktop bundle identity changed. Select the application again.');
  checkDesktopRole(info);
}
