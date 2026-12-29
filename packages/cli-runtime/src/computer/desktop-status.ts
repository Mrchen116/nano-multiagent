import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { checkDesktopRole, checkMacDesktopNameRole, checkWindowsDesktopRole } from './desktop-app-policy.js';
import {
  type ExtractBundledCuaDriverOptions,
  extractBundledCuaDriverFromSeed,
  hasWindowsBundledFiles,
} from './desktop-driver-extract.js';
import {
  evaluateWindowsDoctorOutput,
  evaluateWindowsDoctorResult,
  isWindowsSessionZeroText,
} from './desktop-windows-doctor.js';

export { checkDesktopRole, checkMacDesktopNameRole, checkWindowsDesktopRole, evaluateWindowsDoctorOutput };
export type { ExtractBundledCuaDriverOptions };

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

export const CUA_DRIVER_VERSION = '0.87.0';
export const cuaDriver = '/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
export const CUA_DRIVER_APP_DISPLAY_NAME = 'Cua Driver';
const exec = promisify(execFile);

export type DesktopInstallSource = 'system' | 'bundled' | 'missing';

export interface ResolvedCuaDriver {
  appPath: string | null;
  binaryPath: string | null;
  installSource: DesktopInstallSource;
}

export interface DesktopDriverRuntimeHooks {
  platform?: NodeJS.Platform;
  execFile: (
    file: string,
    args: readonly string[],
    options: { signal?: AbortSignal; timeout?: number; windowsHide?: boolean },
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
  execFile: (file, args, options) =>
    exec(file, [...args], { ...options, windowsHide: options.windowsHide ?? true }),
  launchSilent: async (resolved, signal) => {
    if (activePlatform() === 'win32') {
      // Windows interactive sessions own the runtime directly inside `cua-driver.exe mcp`;
      // never spawn a detached unowned `serve` daemon that can hang or block installer upgrades.
      return;
    }
    if (!resolved.appPath) throw new Error('Desktop control component path is missing.');
    if (resolved.appPath.endsWith('.app')) {
      await exec('/usr/bin/open', ['-g', '-j', '-a', resolved.appPath, '--args', 'serve', '--no-permissions-gate'], {
        signal,
        timeout: 5000,
      });
    } else if (resolved.binaryPath) {
      await exec(resolved.binaryPath, ['serve', '--no-permissions-gate'], { signal, timeout: 5000, windowsHide: true });
    }
  },
  sleep: defaultSleep,
};

let runtimeHooks: DesktopDriverRuntimeHooks = defaultHooks;
let lastVerifiedDriver: { platform: NodeJS.Platform; driver: ResolvedCuaDriver } | null = null;

/** Override command execution, platform, and launch hooks in unit tests. */
export function setDesktopDriverHooksForTest(overrides?: Partial<DesktopDriverRuntimeHooks>): void {
  runtimeHooks = overrides ? { ...defaultHooks, ...overrides } : defaultHooks;
  lastVerifiedDriver = null;
}

function activePlatform(): NodeJS.Platform {
  return runtimeHooks.platform ?? process.platform;
}

/** Return true when the given platform supports native desktop window control. */
export function isSupportedDesktopPlatform(platform: string = activePlatform()): platform is 'darwin' | 'win32' {
  return platform === 'darwin' || platform === 'win32';
}

function currentPlatform(): DesktopPermissionsStatus['platform'] {
  const platform = activePlatform();
  return platform === 'darwin' || platform === 'win32' || platform === 'linux' ? platform : 'other';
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

function explicitDriverOverride(): string | null {
  const value =
    process.env.CREWDEN_CUA_DRIVER_APP?.trim() ||
    process.env.NANO_CUA_DRIVER_APP?.trim() ||
    process.env.CREWDEN_CUA_DRIVER_PATH?.trim();
  return value || null;
}

function configuredHelpersDir(): string | null {
  const explicit = process.env.CREWDEN_DESKTOP_HELPERS_DIR?.trim();
  if (explicit) return explicit;
  const desktopHome = process.env.CREWDEN_DESKTOP_HOME?.trim();
  if (desktopHome) return join(desktopHome, 'helpers');
  return null;
}

function normalizeWinPath(value: string): string {
  return value.replaceAll('/', '\\').toLowerCase();
}

function windowsSystemCandidates(): string[] {
  const candidates: string[] = [];
  const push = (value: string | undefined) => {
    const trimmed = value?.trim();
    if (trimmed) candidates.push(trimmed);
  };
  const explicitSystem = process.env.CREWDEN_SYSTEM_CUA_DRIVER_EXE?.trim();
  if (explicitSystem) {
    // Allow tests or operators to pin a single system location without scanning host PATH/AppData.
    return [explicitSystem];
  }
  const localAppData = process.env.LOCALAPPDATA?.trim();
  if (localAppData) {
    // Official cua-driver 0.87.0 install.ps1 default + legacy install.ps1 path + standalone local folder.
    push(join(localAppData, 'Programs', 'Cua', 'cua-driver', 'bin', 'cua-driver.exe'));
    push(join(localAppData, 'Programs', 'trycua', 'cua-driver-rs', 'bin', 'cua-driver.exe'));
    push(join(localAppData, 'cua-driver', 'cua-driver.exe'));
  }
  const userProfile = process.env.USERPROFILE?.trim() || homedir();
  if (userProfile) {
    push(join(userProfile, '.local', 'bin', 'cua-driver.exe'));
  }
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const segment of pathEnv.split(activePlatform() === 'win32' ? ';' : ':')) {
    const trimmed = segment.trim().replace(/^"|"$/g, '');
    if (!trimmed) continue;
    push(join(trimmed, 'cua-driver.exe'));
  }
  return candidates;
}

function windowsBundledHelpersDir(): string {
  const configured = configuredHelpersDir();
  if (configured) return configured;
  const localAppData = process.env.LOCALAPPDATA?.trim() || join(homedir(), 'AppData', 'Local');
  return join(localAppData, 'CrewdenDesktop', 'helpers');
}

function hasCompleteWindowsDriverAtExe(exePath: string): boolean {
  return existsSync(exePath) && hasWindowsBundledFiles(dirname(exePath));
}

function resolveWindowsCuaDriverCandidates(): { candidates: ResolvedCuaDriver[]; hasExplicitOverride: boolean } {
  const helpersDir = windowsBundledHelpersDir();
  const bundledDir = join(helpersDir, 'cua-driver');
  const bundledExe = join(bundledDir, 'cua-driver.exe');
  const bundledNorm = normalizeWinPath(resolve(bundledExe));
  const explicit = explicitDriverOverride();
  if (explicit) {
    const exePath = explicit.toLowerCase().endsWith('.exe') ? explicit : join(explicit, 'cua-driver.exe');
    if (existsSync(exePath)) {
      const isBundled = normalizeWinPath(resolve(exePath)) === bundledNorm;
      return {
        candidates: [
          {
            appPath: dirname(exePath),
            binaryPath: exePath,
            installSource: isBundled ? 'bundled' : 'system',
          },
        ],
        hasExplicitOverride: true,
      };
    }
  }

  const candidates: ResolvedCuaDriver[] = [];
  const seen = new Set<string>();
  for (const candidate of windowsSystemCandidates()) {
    const normalized = normalizeWinPath(resolve(candidate));
    if (normalized === bundledNorm || seen.has(normalized)) continue;
    seen.add(normalized);
    // Require sibling cua-driver-uia.exe for system candidates so incomplete/legacy binaries do not mask bundled 0.87.0.
    if (hasCompleteWindowsDriverAtExe(candidate)) {
      candidates.push({
        appPath: dirname(candidate),
        binaryPath: candidate,
        installSource: 'system',
      });
    }
  }
  if (hasWindowsBundledFiles(bundledDir)) {
    candidates.push({
      appPath: bundledDir,
      binaryPath: bundledExe,
      installSource: 'bundled',
    });
  }
  return { candidates, hasExplicitOverride: false };
}

/** Resolve the installed macOS `CuaDriver.app` or Windows `cua-driver.exe`, preferring complete system installs. */
export function resolveCuaDriverApp(): ResolvedCuaDriver {
  const platform = activePlatform();
  if (platform === 'darwin') {
    const sysPath = systemAppPath();
    const explicit = explicitDriverOverride();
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

  if (platform === 'win32') {
    const { candidates } = resolveWindowsCuaDriverCandidates();
    return candidates[0] ?? { appPath: null, binaryPath: null, installSource: 'missing' };
  }

  return { appPath: null, binaryPath: null, installSource: 'missing' };
}

/** Return the most recently probe-verified CuaDriver binary when it still exists and matches current candidates. */
export function getLastVerifiedCuaDriver(preferredSource?: DesktopInstallSource): ResolvedCuaDriver | null {
  const platform = activePlatform();
  if (!lastVerifiedDriver || lastVerifiedDriver.platform !== platform) return null;
  const { driver } = lastVerifiedDriver;
  if (!driver.binaryPath || !existsSync(driver.binaryPath)) return null;
  if (preferredSource && driver.installSource !== preferredSource) return null;
  if (platform === 'win32') {
    const { candidates } = resolveWindowsCuaDriverCandidates();
    const targetNorm = normalizeWinPath(resolve(driver.binaryPath));
    const match = candidates.find(
      (candidate) => candidate.binaryPath && normalizeWinPath(resolve(candidate.binaryPath)) === targetNorm,
    );
    return match ?? null;
  }
  return driver;
}

/** Extract the SHA-256-verified seed archive into `<helpers>/`, verifying extracted file hashes or forcing repair. */
export async function extractBundledCuaDriverIfSeedPresent(
  signal: AbortSignal,
  opts?: ExtractBundledCuaDriverOptions,
): Promise<ResolvedCuaDriver | null> {
  const platform = activePlatform();
  if (!isSupportedDesktopPlatform(platform)) return null;
  const seedDir = process.env.CREWDEN_DESKTOP_SEED_ARCHIVES_DIR?.trim();
  const helpersDir = configuredHelpersDir();
  if (!seedDir || !helpersDir) return null;
  return extractBundledCuaDriverFromSeed(
    {
      platform,
      defaultVersion: CUA_DRIVER_VERSION,
      helpersDir,
      seedDir,
      hooks: runtimeHooks,
      resolveExisting: resolveCuaDriverApp,
    },
    signal,
    opts,
  );
}

interface ProbeOutcome {
  status: DesktopPermissionsStatus;
  resolved: ResolvedCuaDriver;
  isSessionZero: boolean;
}

async function probeWindowsCandidate(candidate: ResolvedCuaDriver, signal: AbortSignal): Promise<ProbeOutcome> {
  const binaryPath = candidate.binaryPath!;
  try {
    const { stdout } = await runtimeHooks.execFile(binaryPath, ['doctor', '--json'], {
      signal,
      timeout: 5000,
      windowsHide: true,
    });
    const evaluated = evaluateWindowsDoctorResult(stdout, candidate.installSource, CUA_DRIVER_APP_DISPLAY_NAME);
    return { status: evaluated.status, resolved: candidate, isSessionZero: evaluated.isSessionZero };
  } catch (error) {
    signal.throwIfAborted();
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return {
        status: {
          platform: 'win32',
          available: false,
          state: 'not_installed',
          app_name: CUA_DRIVER_APP_DISPLAY_NAME,
          install_source: 'missing',
          message: 'Desktop control component is not installed on this Windows PC.',
        },
        resolved: { appPath: null, binaryPath: null, installSource: 'missing' },
        isSessionZero: false,
      };
    }
    const errText = error instanceof Error ? error.message : String(error);
    const errStdout =
      typeof (error as { stdout?: unknown }).stdout === 'string' ? (error as { stdout: string }).stdout : '';
    const errStderr =
      typeof (error as { stderr?: unknown }).stderr === 'string' ? (error as { stderr: string }).stderr : '';
    if (errStdout.trim().startsWith('{')) {
      const evaluated = evaluateWindowsDoctorResult(errStdout, candidate.installSource, CUA_DRIVER_APP_DISPLAY_NAME);
      return { status: evaluated.status, resolved: candidate, isSessionZero: evaluated.isSessionZero };
    }
    if (isWindowsSessionZeroText(errText) || isWindowsSessionZeroText(errStdout) || isWindowsSessionZeroText(errStderr)) {
      return {
        status: {
          platform: 'win32',
          available: false,
          state: 'start_failed',
          app_name: CUA_DRIVER_APP_DISPLAY_NAME,
          install_source: candidate.installSource,
          message: 'Desktop control requires an interactive Windows user session (Session 0 is unsupported).',
        },
        resolved: candidate,
        isSessionZero: true,
      };
    }
    const incompatible = /unexpected argument|unrecognized|unknown option/i.test(`${errText}\n${errStderr}`);
    return {
      status: {
        platform: 'win32',
        available: false,
        state: 'start_failed',
        app_name: CUA_DRIVER_APP_DISPLAY_NAME,
        install_source: candidate.installSource,
        message: incompatible
          ? 'Installed desktop control driver is incompatible (missing `doctor --json` support).'
          : errText || 'Unable to reach desktop control component.',
      },
      resolved: candidate,
      isSessionZero: false,
    };
  }
}

async function probeWindowsDesktopStatus(signal: AbortSignal): Promise<ProbeOutcome & { hasExplicitOverride: boolean }> {
  const { candidates, hasExplicitOverride } = resolveWindowsCuaDriverCandidates();
  if (candidates.length === 0) {
    lastVerifiedDriver = null;
    return {
      status: {
        platform: 'win32',
        available: false,
        state: 'not_installed',
        app_name: CUA_DRIVER_APP_DISPLAY_NAME,
        install_source: 'missing',
        message: 'Desktop control component is not installed on this Windows PC.',
      },
      resolved: { appPath: null, binaryPath: null, installSource: 'missing' },
      isSessionZero: false,
      hasExplicitOverride,
    };
  }

  let lastFailure: ProbeOutcome | null = null;
  for (const candidate of candidates) {
    const outcome = await probeWindowsCandidate(candidate, signal);
    if (outcome.status.available) {
      lastVerifiedDriver = { platform: 'win32', driver: candidate };
      return { ...outcome, hasExplicitOverride };
    }
    if (outcome.isSessionZero) {
      lastVerifiedDriver = null;
      return { ...outcome, hasExplicitOverride };
    }
    lastFailure = outcome;
  }
  lastVerifiedDriver = null;
  return { ...lastFailure!, hasExplicitOverride };
}

/** Query the platform desktop control component without requesting macOS grants or spawning background daemons on Windows. */
export async function desktopStatus(signal: AbortSignal): Promise<DesktopPermissionsStatus> {
  const platform = currentPlatform();
  if (!isSupportedDesktopPlatform(platform)) {
    return {
      platform,
      available: false,
      state: 'unsupported',
      message: 'Native window control requires a macOS or Windows node.',
    };
  }

  if (platform === 'win32') {
    return (await probeWindowsDesktopStatus(signal)).status;
  }

  const resolved = resolveCuaDriverApp();
  if (!resolved.binaryPath) {
    lastVerifiedDriver = null;
    return {
      platform,
      available: false,
      state: 'not_installed',
      app_name: CUA_DRIVER_APP_DISPLAY_NAME,
      install_source: 'missing',
      message: 'Desktop control component is not installed on this Mac.',
    };
  }

  // macOS path: query `CuaDriver.app` daemon & TCC permission grants.
  let stdout: string;
  try {
    ({ stdout } = await runtimeHooks.execFile(resolved.binaryPath, ['permissions', 'status', '--json'], {
      signal,
      timeout: 5000,
    }));
  } catch (error) {
    signal.throwIfAborted();
    lastVerifiedDriver = null;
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
    lastVerifiedDriver = null;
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
    lastVerifiedDriver = null;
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
  lastVerifiedDriver = { platform: 'darwin', driver: resolved };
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
  if (!isSupportedDesktopPlatform(platform)) {
    return {
      status: { platform, available: false, state: 'unsupported' },
      recovered: false,
    };
  }

  if (platform === 'win32') {
    const initial = await probeWindowsDesktopStatus(signal);
    if (initial.isSessionZero) {
      return { status: initial.status, recovered: false };
    }
    if (initial.status.available && !opts?.repair) {
      return { status: initial.status, recovered: false };
    }
    if (initial.status.available && opts?.repair && initial.resolved.installSource === 'system') {
      return { status: initial.status, recovered: true };
    }
    if (initial.hasExplicitOverride) {
      return { status: initial.status, recovered: initial.status.available };
    }

    const shouldExtractBundled = !initial.status.available || (opts?.repair === true && initial.resolved.installSource === 'bundled');
    if (shouldExtractBundled) {
      try {
        await extractBundledCuaDriverIfSeedPresent(signal, {
          force: opts?.repair === true,
          allowBundledOverSystem: true,
        });
      } catch (error) {
        return {
          status: {
            platform: 'win32',
            available: false,
            state: 'start_failed',
            app_name: CUA_DRIVER_APP_DISPLAY_NAME,
            install_source: initial.resolved.installSource,
            message: error instanceof Error ? error.message : 'Failed to prepare desktop control component.',
          },
          recovered: false,
        };
      }
    }

    // Windows uses direct in-process MCP runtimes per interactive session; verify readiness directly.
    const verified = await probeWindowsDesktopStatus(signal);
    return { status: verified.status, recovered: verified.status.available };
  }

  const initial = await desktopStatus(signal);
  if (initial.available && !opts?.repair) {
    return { status: initial, recovered: false };
  }
  let resolved = resolveCuaDriverApp();
  let stoppedForRepair = false;
  if (opts?.repair && resolved.binaryPath && resolved.installSource === 'bundled') {
    // Stop any wedged bundled LaunchServices instance before forced archive replacement.
    await runtimeHooks
      .execFile(resolved.binaryPath, ['stop'], { signal, timeout: 1500 })
      .catch(() => {});
    stoppedForRepair = true;
  }
  if (!resolved.binaryPath || resolved.installSource === 'bundled') {
    try {
      const extracted = await extractBundledCuaDriverIfSeedPresent(signal, {
        force: opts?.repair === true,
      });
      if (extracted) resolved = extracted;
      else resolved = resolveCuaDriverApp();
    } catch (error) {
      return {
        status: {
          platform,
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
        platform,
        available: false,
        state: 'not_installed',
        app_name: CUA_DRIVER_APP_DISPLAY_NAME,
        install_source: 'missing',
        message: 'Desktop control component is not installed on this Mac.',
      },
      recovered: false,
    };
  }

  if (opts?.repair && !stoppedForRepair) {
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

/** Ensure the bundled or system macOS/Windows desktop component is ready, with single-flight serialization. */
export async function ensureDesktopDriverRunning(
  signal: AbortSignal,
  opts?: { repair?: boolean; timeoutMs?: number },
): Promise<{ status: DesktopPermissionsStatus; recovered: boolean }> {
  signal.throwIfAborted();
  while (opts?.repair && inFlightEnsure) {
    await raceWithSignal(inFlightEnsure.catch(() => undefined), signal);
  }
  if (!inFlightEnsure) {
    const minBudgetMs = opts?.repair ? 12_000 : 8_000;
    const internalSignal = AbortSignal.timeout(Math.max(minBudgetMs, (opts?.timeoutMs ?? 3500) + 4_500));
    const task = runEnsureDesktopDriver(internalSignal, opts).finally(() => {
      if (inFlightEnsure === task) inFlightEnsure = null;
    });
    inFlightEnsure = task;
  }
  return raceWithSignal(inFlightEnsure, signal);
}

/** Check the running application's installed bundle on macOS, using only a path observed by Cua. */
export async function verifyDesktopApp(bundleId: string, path: string | undefined, signal: AbortSignal) {
  if (activePlatform() === 'win32') {
    checkWindowsDesktopRole({ app: bundleId, launchPath: path, aumid: bundleId.includes('!') ? bundleId : undefined });
    return;
  }
  if (!path?.startsWith('/') || !path.endsWith('.app'))
    throw new Error('Cannot verify the installed desktop bundle.');
  const { stdout } = await runtimeHooks.execFile(
    '/usr/bin/plutil',
    ['-convert', 'json', '-o', '-', path + '/Contents/Info.plist'],
    { signal, timeout: 3000 },
  );
  const info = JSON.parse(stdout);
  if (info.CFBundleIdentifier !== bundleId)
    throw new Error('Desktop bundle identity changed. Select the application again.');
  checkDesktopRole(info);
}
