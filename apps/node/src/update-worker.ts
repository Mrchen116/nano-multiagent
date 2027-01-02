import { desktopRequest } from '@nano/product-contracts/desktop-http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, access, symlink, lstat, utimes } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import lockfile from 'proper-lockfile';
import {
  DESKTOP_SHELL_PROTOCOL,
  classifyOriginSecurity,
  isHeadlessUnixPlatform,
  normalizeReleaseBaseUrl,
  parseReleaseManifest,
  nodeUpdateTerminal,
  type DesktopPlatform,
  type HeadlessUnixPlatform,
  type NodeRelease,
  type NodeUpdateReport,
  type ParseReleaseManifestOptions,
  type ReleaseManifest,
} from '@nano/product-contracts';
import { renameWithRetry } from './platform-io.js';
import { windowsStopTimeoutMs } from './windows-platform.js';
import {
  canonicalizePathForComparison,
  checkReadyVersionSlot,
  extractTarGz,
  isDirectEntrypoint,
  isRuntimeSlotHealthy,
  resolveWindowsSystemBinary,
  retireBrokenSlot,
  writeRuntimeIntegrityManifest,
} from './update-slot-integrity.js';
import { NodeConfiguration } from './configuration.js';
import { applyGatewayEnvironment, atomicPrivate, defaultGatewayStartupSeconds, gatewayState, processBirth, type GatewayState } from './lifecycle.js';
import { readUpdateFile, reportUpdate, updatePath, validLease, type UpdateLease, type UpdateHandoff } from './node-updater.js';
import { loadNodeRelease, loadTrustedReleaseOptions, verifyReleaseMetadata } from './release.js';

export { canonicalizePathForComparison, extractTarGz, isDirectEntrypoint, resolveWindowsSystemBinary } from './update-slot-integrity.js';

const exec = promisify(execFile);
const CURL_BIN = resolveWindowsSystemBinary('curl');
export const CURL_CONNECT_TIMEOUT_SECONDS = 30;
export const CURL_SPEED_TIME_SECONDS = 60;
export const CURL_SPEED_LIMIT_BYTES_PER_SEC = 1024;
export const CURL_DOWNLOAD_EXEC_TIMEOUT_MS = 15 * 60 * 1000;
/** Must stay strictly above `Package.PrepareMutexTimeout` (5 min) so Crewden.exe returns a clean error instead of getting killed. */
export const WINDOWS_PREPARE_EXEC_TIMEOUT_MS = 15 * 60 * 1000;
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const matches = (actual: NodeRelease | undefined | null, expected: NodeRelease | ReleaseManifest) =>
  !!actual && actual.platform === expected.platform && actual.version === expected.version
  && actual.sha256 === expected.sha256 && actual.source_commit === (expected.source_commit ?? expected.version)
  && (expected.shell_protocol === undefined || actual.shell_protocol === expected.shell_protocol);

function isDesktopPlatform(platform: string | undefined): platform is DesktopPlatform {
  return platform === 'desktop-darwin-arm64' || platform === 'desktop-win32-x64';
}

function expectedHostHeadlessPlatform(): HeadlessUnixPlatform | null {
  if (process.platform === 'linux' && process.arch === 'x64') return 'headless-linux-x64';
  if (process.platform === 'linux' && process.arch === 'arm64') return 'headless-linux-arm64';
  if (process.platform === 'darwin' && process.arch === 'arm64') return 'headless-darwin-arm64';
  if (process.platform === 'darwin' && process.arch === 'x64') return 'headless-darwin-x64';
  return null;
}

const GITHUB_RELEASE_PREFIX = 'https://github.com/Mrchen116/nano-multiagent/releases/download/';

function resolveDownloadUrl(url: string): string {
  const override = process.env.NANO_LOOPBACK_RELEASE_ORIGIN?.trim();
  if (override && url.startsWith(GITHUB_RELEASE_PREFIX)) {
    const parsed = new URL(override);
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
      return `${parsed.origin}/${url.slice(GITHUB_RELEASE_PREFIX.length)}`;
    }
  }
  return url;
}

function curlProtoArgs(url: string, trustedOptions?: ParseReleaseManifestOptions): string[] {
  if (process.env.NANO_ALLOW_LOOPBACK_UPDATE_HTTP === '1' || process.env.NANO_LOOPBACK_RELEASE_ORIGIN) {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')) {
      return ['--proto', '=http,https', '--proto-redir', '=http,https'];
    }
  }
  const allowPrivateHttp = Boolean(trustedOptions?.allowPrivateHttpReleaseBase);
  for (const rawBase of trustedOptions?.trustedReleaseBaseUrls ?? []) {
    const normalizedBase = normalizeReleaseBaseUrl(rawBase, allowPrivateHttp);
    if (!normalizedBase || !url.startsWith(normalizedBase)) continue;
    const security = classifyOriginSecurity(normalizedBase);
    if (security.kind === 'loopback_http' || (allowPrivateHttp && security.kind === 'private_http')) {
      // Cleartext loopback/private self-hosted release feeds forbid cross-host/protocol redirects.
      return ['--proto', '=http,https', '--max-redirs', '0'];
    }
  }
  return ['--proto', '=https', '--proto-redir', '=https'];
}

/** Compute a file's SHA-256 hex digest using streaming I/O so large archives are never buffered whole in RAM. */
export async function sha256File(filePath: string): Promise<string> {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) {
    digest.update(chunk);
  }
  return digest.digest('hex');
}

/** Build curl download arguments with bounded connect/stall detection and protocol guardrails. */
export function buildCurlDownloadArgs(
  url: string,
  outputPath: string,
  trustedOptions?: ParseReleaseManifestOptions,
): string[] {
  return [
    '--disable',
    '--fail',
    '--location',
    '--silent',
    '--show-error',
    '--retry', '2',
    '--connect-timeout', String(CURL_CONNECT_TIMEOUT_SECONDS),
    '--speed-time', String(CURL_SPEED_TIME_SECONDS),
    '--speed-limit', String(CURL_SPEED_LIMIT_BYTES_PER_SEC),
    ...curlProtoArgs(url, trustedOptions),
    url,
    '-o', outputPath,
  ];
}

async function downloadVerifiedAsset(
  rawUrl: string,
  dest: string,
  expectedSha256: string,
  signal?: AbortSignal,
  trustedOptions?: ParseReleaseManifestOptions,
): Promise<boolean> {
  const url = resolveDownloadUrl(rawUrl);
  if (existsSync(dest)) {
    const cachedDigest = await sha256File(dest);
    if (cachedDigest === expectedSha256) return true;
    await rm(dest, { force: true });
  }
  const tmp = `${dest}.part-${process.pid}-${Date.now()}`;
  try {
    await exec(
      CURL_BIN,
      buildCurlDownloadArgs(url, tmp, trustedOptions),
      { signal, timeout: CURL_DOWNLOAD_EXEC_TIMEOUT_MS, windowsHide: true },
    );
    const actualDigest = await sha256File(tmp);
    if (actualDigest !== expectedSha256) {
      throw new Error(`Archive checksum mismatch for ${url}`);
    }
    await renameWithRetry(tmp, dest);
    return false;
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

interface DesktopArchiveEntry {
  name: string;
  size: number;
  sha256: string;
  download_url: string;
}

interface SplitArchiveDescriptor {
  version: string;
  source_commit: string;
  updater_protocol: 1;
  data_epoch: 1;
  shell_protocol?: number;
  runtime: DesktopArchiveEntry;
  app: DesktopArchiveEntry;
}

/** Download and install a validated immutable Unix package without touching the running installation. */
export async function installRelease(
  target: ReleaseManifest,
  root: string,
  onInstalling: () => Promise<void>,
  signal?: AbortSignal,
  trustedOptions?: ParseReleaseManifestOptions,
): Promise<string> {
  const opts = trustedOptions ?? await loadTrustedReleaseOptions(root);
  if (target.package !== 'nano-node.tgz' || !parseReleaseManifest(target, opts) || target.updater_protocol !== 1 || target.data_epoch !== 1) throw new Error('Incompatible release');
  await mkdir(join(root, 'releases'), {recursive: true});
  const release = join(root, 'releases', target.sha256);
  try { await access(join(release, '.installed')); await verifyReleaseMetadata(release, target); await onInstalling(); return release; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const stage = await mkdtemp(join(root, 'releases', '.update-'));
  try {
    const archive = join(stage, 'package.tgz');
    await exec(CURL_BIN, buildCurlDownloadArgs(target.download_url, archive, opts), {signal, timeout: CURL_DOWNLOAD_EXEC_TIMEOUT_MS});
    if (await sha256File(archive) !== target.sha256) throw new Error('Package checksum mismatch');
    const payload = join(stage, 'payload'); await mkdir(payload);
    await extractTarGz(archive, payload, signal);
    await verifyReleaseMetadata(payload, target);
    await onInstalling();
    const pnpm = join(root, 'tooling/node_modules/pnpm/bin/pnpm.cjs');
    await exec(process.execPath, [pnpm, 'install', '--prod', '--frozen-lockfile'], {cwd: payload, signal, timeout: 600000, maxBuffer: 10 * 1024 * 1024});
    await atomicPrivate(join(payload, '.release-manifest.json'), target);
    await atomicPrivate(join(payload, '.installed'), '');
    try { await rename(payload, release); }
    catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await verifyReleaseMetadata(release, target); await access(join(release, '.installed'));
    }
    return release;
  } finally { await rm(stage, {recursive: true, force: true}); }
}

/** Prepare the operation's pinned version with the current Windows lightweight bootstrap. */
async function prepareWindowsUpdate(target: ReleaseManifest, oldEntry: string, origin: string, signal: AbortSignal) {
  const oldRoot = resolve(dirname(oldEntry), '../../..');
  const versionRoot = resolve(oldRoot, '..', target.sha256);
  await exec(join(oldRoot, 'Crewden.exe'), ['prepare', new URL(origin).origin, target.sha256], {
    signal, timeout: WINDOWS_PREPARE_EXEC_TIMEOUT_MS, windowsHide: true,
  });
  const installed = await loadNodeRelease(versionRoot);
  if (installed.platform !== 'win32-x64' || !matches(installed, target))
    throw new Error('The prepared Windows installation does not match the selected target');
  return versionRoot;
}

// Rust's installer and updates from other node configurations share these digest slots.
async function publishDirectory(stage: string, target: string): Promise<boolean> {
  if (existsSync(target)) return false;
  try {
    await renameWithRetry(stage, target);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code && ['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY'].includes(code) && existsSync(target)) return false;
    throw error;
  }
}

async function prepareSplitArchiveUpdate(
  target: ReleaseManifest,
  baseDir: string,
  versionsDirName: 'versions' | 'releases',
  onInstalling: () => Promise<void>,
  signal: AbortSignal | undefined,
  opts: ParseReleaseManifestOptions,
  expectedShellProtocol?: number,
): Promise<{ versionRoot: string; runtimeReused: boolean }> {
  const cacheDir = join(baseDir, 'cache');
  const runtimesDir = join(baseDir, 'runtimes');
  const versionsDir = join(baseDir, versionsDirName);
  await mkdir(cacheDir, { recursive: true });
  await mkdir(runtimesDir, { recursive: true });
  await mkdir(versionsDir, { recursive: true });

  const finalVersionRoot = join(versionsDir, target.sha256);
  if (existsSync(join(finalVersionRoot, '.ready'))) {
    const readyCheck = await checkReadyVersionSlot(finalVersionRoot, target, versionsDirName, matches, signal);
    if (readyCheck === 'conflict') {
      throw new Error('Installed split-archive version does not match the selected target');
    }
    if (readyCheck === 'valid') {
      await onInstalling();
      return { versionRoot: finalVersionRoot, runtimeReused: true };
    }
  }

  // Hold a unique preparation lease across downloads, runtime extraction, and version staging
  // so Desktop background GC never prunes in-flight cache archives or freshly published runtimes.
  const prepareLeasePath = join(cacheDir, `.prepare-${randomUUID()}.publish-lock`);
  await mkdir(prepareLeasePath);
  const prepareLeaseTimer = setInterval(() => {
    const now = new Date();
    void utimes(prepareLeasePath, now, now).catch(() => {});
  }, 5000);
  prepareLeaseTimer.unref();
  try {
    const descriptorPath = join(cacheDir, `descriptor-${target.sha256}.json`);
  await downloadVerifiedAsset(target.download_url, descriptorPath, target.sha256, signal, opts);
  const desc = JSON.parse(await readFile(descriptorPath, 'utf8')) as SplitArchiveDescriptor;
  const base = target.download_url.slice(0, target.download_url.lastIndexOf('/') + 1);
  if (
    desc.version !== target.version ||
    desc.source_commit !== (target.source_commit ?? target.version) ||
    desc.updater_protocol !== 1 ||
    desc.data_epoch !== 1 ||
    (expectedShellProtocol !== undefined && desc.shell_protocol !== expectedShellProtocol) ||
    (expectedShellProtocol === undefined && desc.shell_protocol !== undefined) ||
    !/^[a-f0-9]{64}$/.test(desc.runtime?.sha256 ?? '') ||
    !/^[a-f0-9]{64}$/.test(desc.app?.sha256 ?? '') ||
    desc.runtime.download_url !== base + desc.runtime.name ||
    desc.app.download_url !== base + desc.app.name
  ) {
    throw new Error('Invalid split-archive release descriptor');
  }

  const finalRuntimeRoot = join(runtimesDir, desc.runtime.sha256);
  let runtimeReused = await isRuntimeSlotHealthy(finalRuntimeRoot, desc.runtime.sha256);
  if (!runtimeReused) {
    const runtimeArchive = join(cacheDir, `${desc.runtime.sha256}-${desc.runtime.name}`);
    const archiveCached = await downloadVerifiedAsset(desc.runtime.download_url, runtimeArchive, desc.runtime.sha256, signal, opts);
    const unlockRuntime = await lockfile.lock(runtimesDir, {
      lockfilePath: finalRuntimeRoot + '.publish-lock',
      realpath: false,
      retries: { retries: 120, minTimeout: 100, maxTimeout: 1000 },
    });
    try {
      signal?.throwIfAborted();
      if (await isRuntimeSlotHealthy(finalRuntimeRoot, desc.runtime.sha256)) {
        runtimeReused = true;
      } else {
        await retireBrokenSlot(runtimesDir, finalRuntimeRoot, '.rejected-runtime');
        runtimeReused = archiveCached;
        const runtimeStage = await mkdtemp(join(runtimesDir, '.runtime-stage-'));
        let keepBacking = false;
        try {
          await extractTarGz(runtimeArchive, runtimeStage, signal);
          const nodeBin = join(runtimeStage, process.platform === 'win32' ? 'node.exe' : 'bin/node');
          if (process.platform !== 'win32' && existsSync(nodeBin)) {
            await chmod(nodeBin, 0o755);
          }
          if (existsSync(join(runtimeStage, 'layout.mjs'))) {
            await exec(existsSync(nodeBin) ? nodeBin : process.execPath, [join(runtimeStage, 'layout.mjs'), 'runtime', runtimeStage, finalRuntimeRoot], { signal, windowsHide: true });
          }
          await writeRuntimeIntegrityManifest(runtimeStage, desc.runtime.sha256);
          await atomicPrivate(join(runtimeStage, '.ready'), '');
          if (process.platform === 'win32') {
            // A child handle can block renaming the backing tree even after layout exits.
            const junction = runtimeStage + '.junction';
            await symlink(runtimeStage, junction, 'junction');
            try {
              keepBacking = await publishDirectory(junction, finalRuntimeRoot);
            } finally {
              await rm(junction, { force: true });
            }
          } else {
            await publishDirectory(runtimeStage, finalRuntimeRoot);
          }
          await access(join(finalRuntimeRoot, '.ready'));
        } finally {
          if (!keepBacking) await rm(runtimeStage, { recursive: true, force: true }).catch(() => {});
        }
      }
    } finally {
      await unlockRuntime();
    }
  }

  const nodeBin = join(finalRuntimeRoot, process.platform === 'win32' ? 'node.exe' : 'bin/node');
  const execNode = existsSync(nodeBin) ? nodeBin : process.execPath;
  const layoutScript = join(finalRuntimeRoot, 'layout.mjs');
  const hasLayout = existsSync(layoutScript);
  const ready = join(finalVersionRoot, '.ready');
  async function finishVersion(): Promise<Error | undefined> {
    const hadReadyAtStart = existsSync(ready);
    let verifyError: Error | undefined;
    if (hadReadyAtStart) {
      const readyCheck = await checkReadyVersionSlot(finalVersionRoot, target, versionsDirName, matches, signal);
      if (readyCheck === 'conflict') {
        throw new Error('Installed split-archive version does not match the selected target');
      }
      if (readyCheck === 'valid') return;
      verifyError = new Error('Cached split-archive version failed integrity verification');
    } else if (existsSync(join(finalVersionRoot, '.release-manifest.json'))) {
      let installed: NodeRelease | undefined;
      try {
        installed = await loadNodeRelease(finalVersionRoot);
      } catch (error) {
        verifyError = error as Error;
      }
      if (!verifyError && !matches(installed, target)) {
        throw new Error('Installed split-archive version does not match the selected target');
      }
    } else {
      verifyError = new Error('Incomplete split-archive version is missing .release-manifest.json');
    }
    const slot = await lstat(finalVersionRoot, { bigint: true });
    if (!verifyError && hasLayout) {
      try {
        await exec(execNode, [layoutScript, 'verify', finalVersionRoot], { signal, timeout: 60000, windowsHide: true });
      } catch (error) {
        // Only the verifier's rejection establishes a bad layout. Cancellation or spawn failure is retryable in place.
        if (signal?.aborted || typeof (error as {code?: unknown}).code !== 'number') throw error;
        verifyError = error as Error;
      }
    }
    if (verifyError) {
      if (!hadReadyAtStart && existsSync(ready)) return;
      const rejected = join(versionsDir, '.rejected-' + randomUUID());
      const changed = new Error('Release version changed during layout verification');
      const isSameSlot = async (path: string) => {
        const entry = await lstat(path, { bigint: true });
        return entry.dev === slot.dev && entry.ino === slot.ino && entry.birthtimeNs === slot.birthtimeNs;
      };
      try {
        // The native desktop publisher can finish an unready slot during a Windows sharing-violation retry.
        await renameWithRetry(finalVersionRoot, rejected, async () => {
          if ((!hadReadyAtStart && existsSync(ready)) || !(await isSameSlot(finalVersionRoot))) throw changed;
        });
      } catch (moveError) {
        if (moveError === changed && existsSync(ready) && matches(await loadNodeRelease(finalVersionRoot), target)) return;
        throw moveError;
      }
      // Check the detached entry too: a native publication can race the last check and the syscall.
      if ((!hadReadyAtStart && existsSync(join(rejected, '.ready'))) || !(await isSameSlot(rejected))) {
        await publishDirectory(rejected, finalVersionRoot);
        throw changed;
      }
      await rm(rejected, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
      return verifyError;
    }
    await atomicPrivate(ready, `${target.sha256}\n`);
    if (versionsDirName === 'releases') {
      await atomicPrivate(join(finalVersionRoot, '.installed'), '');
    }
  }

  const result = { versionRoot: finalVersionRoot, runtimeReused };
  const appArchive = join(cacheDir, `${desc.app.sha256}-${desc.app.name}`);
  const fetchApp = () => downloadVerifiedAsset(desc.app.download_url, appArchive, desc.app.sha256, signal, opts);
  const fetched = !existsSync(finalVersionRoot);
  if (fetched) await fetchApp();
  await onInstalling();

  // Updates from different node configurations share the slot and must agree on recovery vs. promotion.
  const unlock = await lockfile.lock(versionsDir, {
    lockfilePath: finalVersionRoot + '.publish-lock', realpath: false,
    retries: { retries: 120, minTimeout: 100, maxTimeout: 1000 },
  });
  try {
    signal?.throwIfAborted();
    if (!existsSync(finalVersionRoot)) {
      // Remove any dangling symlink/junction occupying finalVersionRoot before publishing.
      await retireBrokenSlot(versionsDir, finalVersionRoot, '.rejected');
    }
    if (existsSync(finalVersionRoot) && !(await finishVersion())) return result;
    if (!fetched) await fetchApp();

    const versionStage = await mkdtemp(join(versionsDir, '.version-stage-'));
    let appExtract = versionStage;
    try {
      if (hasLayout) appExtract = await mkdtemp(join(versionsDir, '.app-extract-'));
      await extractTarGz(appArchive, appExtract, signal);
      if (hasLayout) {
        await exec(execNode, [layoutScript, 'version', versionStage, finalVersionRoot, finalRuntimeRoot, appExtract], { signal, windowsHide: true });
      }
      await atomicPrivate(join(versionStage, '.release-manifest.json'), target);
      await verifyReleaseMetadata(versionStage, target);
      await publishDirectory(versionStage, finalVersionRoot);
      const rejected = await finishVersion();
      if (rejected) throw rejected;
      return result;
    } finally {
      await rm(versionStage, { recursive: true, force: true }).catch(() => {});
      if (appExtract !== versionStage) await rm(appExtract, { recursive: true, force: true }).catch(() => {});
    }
  } finally {
    await unlock();
  }
  } finally {
    clearInterval(prepareLeaseTimer);
    await rm(prepareLeasePath, { recursive: true, force: true }).catch(() => {});
  }
}

/** Prepare a Desktop split-archive (`runtime` + `app` + `ui/`) release while reusing cached `runtime` bytes. */
export async function prepareDesktopUpdate(
  target: ReleaseManifest,
  oldEntry: string,
  onInstalling: () => Promise<void>,
  signal?: AbortSignal,
  trustedOptions?: ParseReleaseManifestOptions,
): Promise<{ versionRoot: string; runtimeReused: boolean }> {
  if (!isDesktopPlatform(target.platform) || target.shell_protocol !== DESKTOP_SHELL_PROTOCOL[target.platform] || target.updater_protocol !== 1 || target.data_epoch !== 1) {
    throw new Error('Incompatible desktop release');
  }
  const oldVersionRoot = resolve(dirname(oldEntry), '../../..');
  const opts = trustedOptions ?? await loadTrustedReleaseOptions(oldVersionRoot);
  const desktopHome = resolve(process.env.CREWDEN_DESKTOP_HOME ?? resolve(oldVersionRoot, '../..'));
  return prepareSplitArchiveUpdate(target, desktopHome, 'versions', onInstalling, signal, opts, target.shell_protocol);
}

/** Prepare a self-contained Unix Headless split-archive release without touching Desktop home env vars. */
export async function prepareHeadlessUpdate(
  target: ReleaseManifest,
  oldEntry: string,
  onInstalling: () => Promise<void>,
  signal?: AbortSignal,
  trustedOptions?: ParseReleaseManifestOptions,
): Promise<{ versionRoot: string; runtimeReused: boolean }> {
  if (!isHeadlessUnixPlatform(target.platform) || target.updater_protocol !== 1 || target.data_epoch !== 1) {
    throw new Error('Incompatible headless release');
  }
  const oldVersionRoot = resolve(dirname(oldEntry), '../../..');
  const baseTrusted = trustedOptions ?? await loadTrustedReleaseOptions(oldVersionRoot);
  const opts: ParseReleaseManifestOptions =
    baseTrusted.trustedReleaseBaseUrls && baseTrusted.trustedReleaseBaseUrls.length > 0
      ? { ...baseTrusted, requireTrustedReleaseBase: true }
      : baseTrusted;
  if (!parseReleaseManifest(target, opts)) {
    throw new Error('Untrusted or invalid headless release manifest');
  }
  const installRoot = resolve(oldVersionRoot, '../..');
  return prepareSplitArchiveUpdate(target, installRoot, 'releases', onInstalling, signal, opts);
}

async function notifyDesktopHostReload(desktopHome: string, imUrl: string): Promise<void> {
  try {
    const stateRaw = await readFile(join(desktopHome, 'host-state.json'), 'utf8');
    const hostState = JSON.parse(stateRaw) as { port?: number; reload_token?: string };
    if (hostState.port && hostState.reload_token) {
      const reload = desktopRequest('internalReload');
      await fetch(new URL(reload.path, `http://127.0.0.1:${hostState.port}`), {
        ...reload.init,
        headers: { 'x-crewden-reload-token': hostState.reload_token, 'x-crewden-im-origin': new URL(imUrl).origin },
        signal: AbortSignal.timeout(3000),
      }).catch(() => {});
    }
  } catch {
    // Host also watches .desktop-active.json directly or may not be running in headless tests.
  }
}

/** Execute an authorized update under one config-scoped lock, independently of the Node it replaces. */
export async function runUpdate(configPath: string, operationId: string): Promise<void> {
  const canonicalConfigPath = await realpath(resolve(configPath)).catch(() => resolve(configPath));
  const config = await NodeConfiguration.read(canonicalConfigPath);
  if (process.platform === 'win32') applyGatewayEnvironment(config.value);
  else if (config.value.im_service.lan_im_id) {
    const {applyLanRoute} = await import('./lan-identity.js');
    applyLanRoute(config.value.im_service.url);
  }
  const unlock = await lockfile.lock(config.path, {realpath: false, lockfilePath: updatePath(config.path, '.node-update.lock'), stale: 15000, update: 1000});
  let heartbeat: NodeJS.Timeout | undefined;
  let poller: NodeJS.Timeout | undefined;
  let journalWrite = Promise.resolve();
  let switched = false;
  let gated = false;
  let old: GatewayState | undefined;
  let report: NodeUpdateReport;
  const abort = new AbortController();
  const birth = await processBirth(process.pid);
  const lease: UpdateLease = {operation_id: operationId, worker_pid: process.pid, worker_birth: birth!, heartbeat: Date.now(), state: 'requested', sequence: 0};
  const write = () => { lease.heartbeat = Date.now(); const snapshot = {...lease}; journalWrite = journalWrite.then(() => atomicPrivate(updatePath(config.path), snapshot)); return journalWrite; };
  const send = async (event: Parameters<typeof reportUpdate>[2]) => {
    report = await reportUpdate(config.value, operationId, event); return report;
  };
  const phase = async (state: UpdateLease['state']) => { lease.state = state; await write(); await send({action:'progress', state}); };
  const command = async (value: 'prepare' | 'resume'): Promise<UpdateHandoff> => {
    lease.command = value; lease.sequence++; await write();
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const h = await readUpdateFile<UpdateHandoff>(updatePath(config.path, '.node-update-handoff.json'));
      if (h?.operation_id === operationId && h.sequence === lease.sequence && h.worker_pid === process.pid && h.worker_birth === birth
          && await processBirth(h.node_pid) === h.node_birth) return h;
      await delay(100);
    }
    throw new Error('Node barrier response timed out');
  };
  const resume = async () => {
    await command('resume'); gated = false;
    if (lease.state !== 'switching') await send({action:'resume', resumed: true});
  };
  const terminal = async (state: UpdateLease['state'], error_code?: string, resumed?: boolean) => {
    await send({action:'terminal', state, error_code, resumed}); lease.state = state; delete lease.command; await write();
  };
  const startupSeconds = config.value.gateway?.startup_timeout_seconds ?? defaultGatewayStartupSeconds;
  const graceSeconds = config.value.gateway?.shutdown_grace_seconds ?? 15;
  const cli = async (state: Pick<GatewayState, 'entry' | 'node_exec'>, action: string) => {
    const timeout = action === 'stop'
      ? (process.platform === 'win32'
          ? Math.max(120_000, windowsStopTimeoutMs(graceSeconds) + 15_000)
          : Math.max(120_000, Math.ceil(graceSeconds * 1000) + 30_000))
      : process.platform === 'win32' && action === 'start'
        ? Math.max(120, startupSeconds + 30) * 1000
        : 120000;
    await exec(state.node_exec!, [state.entry!, action, '--config', config.path], {timeout, maxBuffer: 1024 * 1024, windowsHide: true});
  };
  const expectedConfigKey = canonicalizePathForComparison(config.path);
  const verify = async (expected: NodeRelease | ReleaseManifest, previousPid: number) => {
    const deadline = Date.now() + startupSeconds * 1000;
    while (Date.now() < deadline) {
      const state = await gatewayState(config.path);
      if (state && state.pid !== previousPid && canonicalizePathForComparison(state.config_path) === expectedConfigKey && state.ready && state.connected && state.runtime_pid
          && await processBirth(state.pid) === state.process_start && await processBirth(state.runtime_pid) && matches(state.release, expected)) {
        const r = await send({action:'poll'});
        if (r.registered.online && matches(r.registered.release, expected)) return;
      }
      await delay(500);
    }
    throw new Error('Updated process did not become ready and register the expected release');
  };
  try {
    if (!birth) throw new Error('Cannot establish updater process identity');
    report = await send({action:'poll'});
    if (nodeUpdateTerminal(report.operation.state)) return;
    if (!['requested', 'downloading', 'installing', 'waiting'].includes(report.operation.state)) throw new Error('Interrupted switch requires recovery');
    old = await gatewayState(config.path);
    if (!old?.entry || !old.node_exec || old.release?.kind !== 'managed' || old.release.updater_protocol !== 1
        || await processBirth(old.pid) !== old.process_start) throw new Error('Running Node does not support safe updates');
    const baseTrustedOptions = await loadTrustedReleaseOptions(resolve(dirname(old.entry), '../../..'));
    const headlessCurrent = isHeadlessUnixPlatform(old.release.platform);
    const trustedOptions: ParseReleaseManifestOptions =
      headlessCurrent && baseTrustedOptions.trustedReleaseBaseUrls && baseTrustedOptions.trustedReleaseBaseUrls.length > 0
        ? { ...baseTrustedOptions, requireTrustedReleaseBase: true }
        : baseTrustedOptions;
    const target = parseReleaseManifest(report.operation.target, trustedOptions);
    const desktop = isDesktopPlatform(target?.platform);
    const headless = isHeadlessUnixPlatform(target?.platform);
    const windows = target?.platform === 'win32-x64';
    const expectedWinHost = windows || target?.platform === 'desktop-win32-x64';
    if (!target || target.platform !== old.release.platform || expectedWinHost !== (process.platform === 'win32')
        || (target.platform === 'desktop-darwin-arm64' && process.platform !== 'darwin')
        || (headless && target.platform !== expectedHostHeadlessPlatform())
        || target.data_epoch !== old.release.data_epoch || target.updater_protocol !== 1
        || (isDesktopPlatform(target.platform) && (target.shell_protocol !== DESKTOP_SHELL_PROTOCOL[target.platform] || old.release.shell_protocol !== target.shell_protocol))) {
      throw new Error('Incompatible target');
    }
    await write();
    heartbeat = setInterval(() => { void write().catch(() => abort.abort()); }, 1000);
    let polling = false;
    poller = setInterval(() => {
      if (polling) return; polling = true;
      void send({action:'poll'}).then(r => { if (r.operation.cancel_requested && !switched) abort.abort(); }).catch(() => {}).finally(() => {polling = false;});
    }, 3000);
    if (report.operation.cancel_requested) { await terminal('cancelled', undefined, true); return; }
    await phase('downloading');
    let targetRoot: string;
    let runtimeReused = false;
    if (desktop) {
      const prepared = await prepareDesktopUpdate(target, old.entry, () => phase('installing'), abort.signal, trustedOptions);
      targetRoot = prepared.versionRoot;
      runtimeReused = prepared.runtimeReused;
    } else if (headless) {
      const prepared = await prepareHeadlessUpdate(target, old.entry, () => phase('installing'), abort.signal, trustedOptions);
      targetRoot = prepared.versionRoot;
      runtimeReused = prepared.runtimeReused;
    } else if (windows) {
      targetRoot = await prepareWindowsUpdate(target, old.entry, config.value.im_service.url, abort.signal);
      await phase('installing');
    } else {
      targetRoot = await installRelease(target, resolve(dirname(old.entry), '../../../../..'), () => phase('installing'), abort.signal, trustedOptions);
    }
    await phase('waiting');
    for (;;) {
      const r = await send({action:'poll'});
      if (r.operation.cancel_requested) { await terminal('cancelled', undefined, true); return; }
      await send({action:'prepare'}); gated = true;
      const h = await command('prepare');
      if (!h.ready) { await resume(); await delay(1000); continue; }
      const validHandoff = async () => {
        const current = await readUpdateFile<UpdateHandoff>(updatePath(config.path, '.node-update-handoff.json'));
        const currentLease = await readUpdateFile<UpdateLease>(updatePath(config.path));
        return currentLease?.operation_id === operationId && currentLease.worker_pid === process.pid
          && currentLease.worker_birth === birth && await validLease(currentLease) && current?.ready && current.operation_id === operationId && current.sequence === h.sequence
          && current.node_pid === old!.pid && current.node_birth === old!.process_start
          && await processBirth(old!.pid) === old!.process_start;
      };
      if (!await validHandoff()) throw new Error('Update barrier expired');
      try { await send({action:'claim_switch'}); }
      catch (error) {
        const latest = await send({action:'poll'});
        if (latest.operation.state !== 'switching') { await resume(); if (latest.operation.cancel_requested) { await terminal('cancelled', undefined, true); return; } throw error; }
      }
      lease.state = 'switching'; await write();
      if (!await validHandoff()) throw new Error('Update barrier expired before stop');
      delete lease.command; await write();

      const oldVersionRoot = resolve(dirname(old.entry), '../../..');
      const desktopHome = resolve(process.env.CREWDEN_DESKTOP_HOME ?? resolve(oldVersionRoot, '../..'));
      const switchPath = updatePath(config.path, desktop ? '.desktop-switch.json' : '.windows-switch.json');
      const activePath = updatePath(config.path, desktop ? '.desktop-active.json' : '.windows-active.json');
      if (windows || desktop) await atomicPrivate(switchPath, {
        operation_id: operationId, worker_pid: process.pid, worker_birth: birth,
        previous_sha256: old.release.sha256, target_sha256: target.sha256,
      });
      switched = true;
      const bundledNodeExec = join(targetRoot, process.platform === 'win32' ? 'runtime/node.exe' : 'runtime/bin/node');
      const targetProcess = {
        entry: join(targetRoot, 'apps/node/lib/cli.js'),
        node_exec: desktop || headless
          ? (existsSync(bundledNodeExec) ? bundledNodeExec : old.node_exec)
          : windows
            ? join(targetRoot, 'runtime', 'node.exe')
            : process.execPath,
      };
      try {
        await cli(old, 'stop');
        await cli(targetProcess, 'start');
        await phase('verifying');
        await verify(target, old.pid);
        if (windows) {
          await atomicPrivate(activePath, {sha256: target.sha256});
          await rm(switchPath, {force: true});
        } else if (desktop) {
          await atomicPrivate(activePath, {
            managed_by: 'crewden-desktop',
            sha256: target.sha256,
            version: target.version,
            version_root: targetRoot,
            ui_root: join(targetRoot, 'ui'),
            runtime_reused: runtimeReused,
            updated_at: new Date().toISOString(),
          });
          await rm(switchPath, {force: true});
          await notifyDesktopHostReload(desktopHome, config.value.im_service.url);
        }
        await terminal('succeeded').catch(async () => {
          await terminal('succeeded').catch(error => console.error(error));
        });
      } catch (error) {
        console.error(error);
        await phase('rolling_back').catch(error => console.error(error));
        try {
          const failed = await gatewayState(config.path);
          await cli(targetProcess, 'stop').catch(() => {});
          if (windows) {
            await atomicPrivate(activePath, {sha256: old.release.sha256});
          } else if (desktop) {
            await atomicPrivate(activePath, {
              managed_by: 'crewden-desktop',
              sha256: old.release.sha256,
              version: old.release.version,
              version_root: oldVersionRoot,
              ui_root: join(oldVersionRoot, 'ui'),
              updated_at: new Date().toISOString(),
            });
            await notifyDesktopHostReload(desktopHome, config.value.im_service.url);
          }
          await cli(old, 'start');
          await verify(old.release!, failed?.pid ?? old.pid);
          if (windows || desktop) await rm(switchPath, {force: true});
          await terminal('rolled_back', 'start_failed');
        } catch (rollbackError) { console.error(rollbackError); await terminal('recovery_required', 'rollback_failed'); }
      }
      return;
    }
  } catch (error) {
    console.error(error);
    if (!switched) {
      let resumed = !gated;
      if (gated) { try { await resume(); resumed = true; } catch {} }
      const cancelled = (await send({action:'poll'}).catch(() => undefined))?.operation.cancel_requested;
      await terminal(resumed ? cancelled ? 'cancelled' : lease.state === 'switching' ? 'interrupted' : 'failed' : 'interrupted', cancelled ? undefined : 'update_failed', resumed).catch(() => {});
    }
  } finally {
    clearInterval(heartbeat); clearInterval(poller);
    await journalWrite;
    await unlock();
  }
}
if (isDirectEntrypoint(import.meta.url, process.argv[1])) {
  runUpdate(process.argv[2]!, process.argv[3]!).catch(error => { console.error(error); process.exitCode = 1; });
}
