import { execFile, spawn } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { promisify } from "node:util";
import {
  open,
  readdir,
  readFile,
  rmdir,
  writeFile,
  mkdir,
  rm,
  realpath,
  stat,
  unlink,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import {applyLanRoute} from './lan-identity.js';
import { setGlobalProxyFromEnv } from "node:http";
import lockfile from "proper-lockfile";
import { windowsHost, windowsStopTimeoutMs } from "./windows-platform.js";
import { renameWithRetry, syncDirectoryIfSupported, syncFileIfPermitted } from "./platform-io.js";
import { loadNodeRelease } from "./release.js";
import { cliEnvironmentKey, cliSearchPath } from "@nano/cli-runtime";
import { buildServicePath, configuredWorkerPath } from "./service-path.js";
import { DESKTOP_PROXY_MANAGED_KEYS, redactUrlCredentials } from "@nano/product-contracts/desktop-local";
import { gatewayStatePublisher, type GatewayState } from "./gateway-state-publisher.js";
export type { GatewayState } from "./gateway-state-publisher.js";
import type { NodeConfigurationFile } from "./configuration.js";
const exec = promisify(execFile);
// Capture the host's per-launch fence before applying any workspace environment.
const exitFile = process.env.CREWDEN_DESKTOP_EXIT_FILE;
function desktopExiting() {
  return Boolean(exitFile && existsSync(exitFile));
}
function checkDesktopStart() {
  if (desktopExiting()) throw new Error("Desktop is exiting");
}
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const entry = fileURLToPath(new URL("./cli.js", import.meta.url));
const root = resolve(dirname(entry), "../../..");
// Cold startup after Windows logon can take over a minute on an ordinary desktop.
export const defaultGatewayStartupSeconds = process.platform === "win32" ? 120 : 60;
export interface GatewayTiming {
  startup_timeout_seconds?: number;
  shutdown_grace_seconds?: number;
  poll_interval_seconds?: number;
}
const statePath = (config: string) =>
  join(dirname(config), ".gateway-state.json");
export async function atomicPrivate(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + "." + randomUUID() + ".tmp";
  const file = await open(temporary, "wx", 0o600);
  try {
    await file.writeFile(
      typeof value === "string" ? value : JSON.stringify(value),
    );
    await syncFileIfPermitted(file);
  } finally {
    await file.close();
  }
  await renameWithRetry(temporary, path);
  await syncDirectoryIfSupported(dirname(path));
}
export { processBirth } from "./process-identity.js";
import { processBirth, groupCommand } from "./process-identity.js";
export async function gatewayState(
  config: string,
): Promise<GatewayState | undefined> {
  try {
    return JSON.parse(
      await readFile(statePath(config), "utf8"),
    ) as GatewayState;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}
let windowsBootFileTime: Promise<bigint> | undefined;
async function currentWindowsBootFileTime(): Promise<bigint> {
  windowsBootFileTime ??= windowsHost("boot-filetime", {}).then(BigInt).catch(error => {
    windowsBootFileTime = undefined;
    throw error;
  });
  return windowsBootFileTime;
}
export const GATEWAY_CONFIG_MISMATCH_CODE = "gateway_config_mismatch";
export const GATEWAY_CONFIG_MISMATCH_MESSAGE =
  "Gateway state belongs to another config; refusing to signal it";

/** Structured error raised when `.gateway-state.json` tracks a live (or unverifiable) process from another config. */
export class GatewayConfigMismatchError extends Error {
  readonly code = GATEWAY_CONFIG_MISMATCH_CODE;
  constructor(
    readonly stateConfigPath: string,
    message = GATEWAY_CONFIG_MISMATCH_MESSAGE,
  ) {
    super(message);
    this.name = "GatewayConfigMismatchError";
  }
}

export type GatewayStateClassification =
  | { kind: "none" }
  | { kind: "same_config"; state: GatewayState }
  | { kind: "dead_mismatch"; state: GatewayState }
  | { kind: "live_mismatch"; state: GatewayState };

async function isBeforeCurrentWindowsBoot(processStart: unknown): Promise<boolean> {
  if (
    process.platform !== "win32" ||
    typeof processStart !== "string" ||
    !/^[1-9]\d*$/.test(processStart)
  ) {
    return false;
  }
  const bootFileTime = await currentWindowsBootFileTime().catch((error) => {
    process.stderr.write(
      `[lifecycle] windows boot-filetime probe failed, falling back to PID birth check: ${String(error)}\n`,
    );
    return null;
  });
  return bootFileTime !== null && BigInt(processStart) < bootFileTime;
}

/** Classify `.gateway-state.json` ownership and liveness without sending signals or deleting files. */
export async function inspectGatewayStateConflict(
  configPath: string,
  observed?: GatewayState,
): Promise<GatewayStateClassification> {
  const resolvedConfig = await realpath(configPath).catch(() => resolve(configPath));
  const state = observed ?? (await gatewayState(resolvedConfig));
  if (!state) return { kind: "none" };
  const resolvedStateConfig =
    typeof state.config_path === "string" && state.config_path.length > 0
      ? await realpath(state.config_path).catch(() => resolve(state.config_path))
      : "";
  if (process.platform === "win32" ? resolvedStateConfig.toLowerCase() === resolvedConfig.toLowerCase() : resolvedStateConfig === resolvedConfig) return { kind: "same_config", state };
  if (await isBeforeCurrentWindowsBoot(state.process_start)) {
    return { kind: "dead_mismatch", state };
  }
  if (
    typeof state.pid !== "number" ||
    !Number.isInteger(state.pid) ||
    state.pid <= 0
  ) {
    return { kind: "dead_mismatch", state };
  }
  const birth = await processBirth(state.pid);
  if (!birth) return { kind: "dead_mismatch", state };
  // Missing/blank/non-string process_start on a live PID cannot prove the foreign process exited; fail closed.
  if (
    typeof state.process_start !== "string" ||
    state.process_start.trim().length === 0 ||
    birth === state.process_start
  ) {
    return { kind: "live_mismatch", state };
  }
  // Birth mismatch proves the recorded foreign process exited and the OS reused its PID.
  return { kind: "dead_mismatch", state };
}

async function ownedState(
  config: string,
  observed?: GatewayState,
  options?: { cleanupStaleMismatch?: boolean },
) {
  const classification = await inspectGatewayStateConflict(config, observed);
  if (classification.kind === "none") return;
  if (classification.kind === "dead_mismatch") {
    if (options?.cleanupStaleMismatch) {
      process.stderr.write(
        `[lifecycle] removing stale .gateway-state.json for exited foreign config process (pid=${classification.state.pid}, state_config=${classification.state.config_path}, current_config=${config})\n`,
      );
      await rm(statePath(config), { force: true });
    }
    return;
  }
  if (classification.kind === "live_mismatch") {
    throw new GatewayConfigMismatchError(classification.state.config_path ?? "");
  }
  const state = classification.state;
  // A previous boot cannot own a live PID, even if Windows has reassigned it.
  if (await isBeforeCurrentWindowsBoot(state.process_start)) return;
  const birth = await processBirth(state.pid);
  if (!birth) return;
  if (!state.process_start || birth !== state.process_start)
    throw new Error(
      "Gateway PID identity changed; preserving evidence and refusing to signal it",
    );
  return state;
}

interface ProcessLockOwner {
  pid: number;
  process_start: string;
  acquired_at: number;
}
const ORPHAN_LOCK_WITHOUT_OWNER_MS = 3000;
const EMPTY_GUARD_STALE_MS = 1000;
const ownedOwnerFilesOnExit = new Set<string>();
let exitCleanupRegistered = false;

function ensureExitOwnerCleanup() {
  if (exitCleanupRegistered) return;
  exitCleanupRegistered = true;
  process.on("exit", () => {
    for (const file of ownedOwnerFilesOnExit) {
      try {
        rmSync(file, { force: true });
      } catch {
        // Best-effort sync cleanup matching proper-lockfile's signal-exit rmdirSync.
      }
    }
    ownedOwnerFilesOnExit.clear();
  });
}

const lockOwnerDir = (lockDir: string) => join(dirname(lockDir), ".gateway-owner");
const lockOwnerPath = (lockDir: string) =>
  join(lockOwnerDir(lockDir), `${basename(lockDir)}.json`);
const lockGuardDir = (lockDir: string) =>
  join(lockOwnerDir(lockDir), `${basename(lockDir)}.guard`);

async function isProcessIdentityAlive(
  pid: unknown,
  processStart: unknown,
): Promise<boolean> {
  if (
    typeof pid !== "number" ||
    pid <= 0 ||
    typeof processStart !== "string" ||
    processStart.length === 0
  ) {
    return false;
  }
  if (process.platform === "win32" && /^[1-9]\d*$/.test(processStart)) {
    const bootFileTime = await currentWindowsBootFileTime().catch(() => null);
    if (bootFileTime !== null && BigInt(processStart) < bootFileTime) {
      return false;
    }
  }
  return (await processBirth(pid)) === processStart;
}

async function reapDeadGuardDir(
  guardDir: string,
  probeAlive: (pid: unknown, processStart: unknown) => Promise<boolean> = isProcessIdentityAlive,
): Promise<void> {
  const gStat = await stat(guardDir).catch(() => undefined);
  if (!gStat) return;
  const entries = await readdir(guardDir).catch(() => []);
  if (entries.length === 0) {
    if (Date.now() - gStat.mtimeMs > EMPTY_GUARD_STALE_MS) {
      await rmdir(guardDir).catch(() => {});
    }
    return;
  }
  for (const name of entries) {
    const markerPath = join(guardDir, name);
    let parsed: Partial<ProcessLockOwner> | null;
    try {
      const raw = await readFile(markerPath, "utf8");
      parsed = JSON.parse(raw) as Partial<ProcessLockOwner> | null;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        const mStat = await stat(markerPath).catch(() => undefined);
        if (mStat && Date.now() - mStat.mtimeMs > EMPTY_GUARD_STALE_MS) {
          await unlink(markerPath).catch(() => {});
        }
      }
      continue;
    }
    const alive = await probeAlive(parsed?.pid, parsed?.process_start).catch(() => true);
    if (alive) return;
    await unlink(markerPath).catch(() => {});
  }
  // Non-recursive `rmdir` succeeds ONLY when zero live markers remain inside `guardDir`.
  await rmdir(guardDir).catch(() => {});
}

async function withLockTransitionGuard<T>(
  lockDir: string,
  selfBirth: string,
  fn: () => Promise<T>,
  acquiring = false,
  probeAlive: (pid: unknown, processStart: unknown) => Promise<boolean> = isProcessIdentityAlive,
): Promise<T> {
  const ownerRoot = lockOwnerDir(lockDir);
  const guardDir = lockGuardDir(lockDir);
  await mkdir(ownerRoot, { recursive: true });
  const birthTag = createHash("sha256").update(selfBirth).digest("hex").slice(0, 12);
  const myMarkerName = `owner-${process.pid}-${birthTag}.json`;
  const deadline = Date.now() + 15000;
  for (;;) {
    if (acquiring) checkDesktopStart();
    let createdDir = false;
    try {
      await mkdir(guardDir, { mode: 0o700 });
      createdDir = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    if (createdDir) {
      const markerPath = join(guardDir, myMarkerName);
      let markerReady = false;
      try {
        const fd = await open(markerPath, "wx", 0o600);
        try {
          await fd.writeFile(
            JSON.stringify({
              pid: process.pid,
              process_start: selfBirth,
              acquired_at: Date.now(),
            }),
          );
        } finally {
          await fd.close();
        }
        markerReady = existsSync(markerPath);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          await unlink(markerPath).catch(() => {});
          await rmdir(guardDir).catch(() => {});
          throw err;
        }
      }
      if (markerReady) {
        try {
          return await fn();
        } finally {
          await unlink(markerPath).catch(() => {});
          await rmdir(guardDir).catch(() => {});
        }
      }
    } else {
      await reapDeadGuardDir(guardDir, probeAlive);
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for lock transition guard ${guardDir}`);
      }
      await delay(25);
    }
  }
}

async function evictStaleLockDir(lockDir: string, ownerPath: string): Promise<boolean> {
  const staleDir = `${lockDir}.stale-${randomUUID()}`;
  try {
    await renameWithRetry(lockDir, staleDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      await rm(ownerPath, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
      return true;
    }
    return false;
  }
  await rm(ownerPath, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
  await rm(staleDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(() => {});
  return true;
}

async function reapDeadProcessLockUnlocked(
  lockDir: string,
  probeAlive: (pid: unknown, processStart: unknown) => Promise<boolean> = isProcessIdentityAlive,
): Promise<boolean> {
  const ownerPath = lockOwnerPath(lockDir);
  try {
    await stat(lockDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      // Clean up any leftover sidecar left behind when `signal-exit` removed `lockDir` on SIGINT/SIGTERM.
      await rm(ownerPath, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
      return false;
    }
    throw error;
  }
  let parsed: Partial<ProcessLockOwner> | null | undefined;
  let ownerMissing = false;
  try {
    const raw = await readFile(ownerPath, "utf8");
    parsed = JSON.parse(raw) as Partial<ProcessLockOwner> | null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      ownerMissing = true;
    } else {
      const freshStat = await stat(lockDir).catch(() => undefined);
      if (freshStat && Date.now() - freshStat.mtimeMs > ORPHAN_LOCK_WITHOUT_OWNER_MS) {
        return evictStaleLockDir(lockDir, ownerPath);
      }
      return false;
    }
  }
  if (!ownerMissing && parsed && typeof parsed === "object") {
    // Treat transient liveness probe failures conservatively as alive so we never steal an active lock.
    const alive = await probeAlive(parsed.pid, parsed.process_start).catch(() => true);
    if (alive) return false;
    return evictStaleLockDir(lockDir, ownerPath);
  }
  const freshStat = await stat(lockDir).catch(() => undefined);
  if (!freshStat || Date.now() - freshStat.mtimeMs <= ORPHAN_LOCK_WITHOUT_OWNER_MS) return false;
  return evictStaleLockDir(lockDir, ownerPath);
}

/** Reap a proper-lockfile directory immediately under a transition guard when its owner PID/birth is dead,
 * or when a legacy/interrupted lock directory has no owner metadata and no heartbeat.
 * Never mutates files inside `lockDir` so `proper-lockfile` mtime tracking stays intact.
 */
export async function reapDeadProcessLock(
  lockDir: string,
  options?: { isAlive?: (pid: unknown, processStart: unknown) => Promise<boolean> },
): Promise<boolean> {
  const selfBirth = await processBirth(process.pid);
  if (!selfBirth) return false;
  const probeAlive = options?.isAlive ?? isProcessIdentityAlive;
  return withLockTransitionGuard(
    lockDir,
    selfBirth,
    () => reapDeadProcessLockUnlocked(lockDir, probeAlive),
    false,
    probeAlive,
  );
}

async function acquireProcessLock(
  targetPath: string,
  lockDir: string,
  staleMs: number,
  waitTimeoutMs: number,
): Promise<{ process_start: string; release: () => Promise<void> }> {
  const selfBirth = await processBirth(process.pid);
  if (!selfBirth) {
    throw new Error("Cannot establish Gateway process identity");
  }
  ensureExitOwnerCleanup();
  await mkdir(dirname(lockDir), { recursive: true });
  const ownerPath = lockOwnerPath(lockDir);
  const deadline = Date.now() + waitTimeoutMs;
  for (;;) {
    const acquired = await withLockTransitionGuard(
      lockDir,
      selfBirth,
      async (): Promise<(() => Promise<void>) | undefined> => {
        await reapDeadProcessLockUnlocked(lockDir);
        try {
          const unlock = await lockfile.lock(targetPath, {
            realpath: false,
            lockfilePath: lockDir,
            stale: staleMs,
            update: 1000,
            retries: 0,
          });
          const ownerPayload: ProcessLockOwner = {
            pid: process.pid,
            process_start: selfBirth,
            acquired_at: Date.now(),
          };
          try {
            await atomicPrivate(ownerPath, ownerPayload);
            ownedOwnerFilesOnExit.add(ownerPath);
          } catch (writeError) {
            await rm(ownerPath, { force: true }).catch(() => {});
            await unlock().catch(() => {});
            throw writeError;
          }
          return unlock;
        } catch (error) {
          if ((error as { code?: string }).code === "ELOCKED") {
            return undefined;
          }
          throw error;
        }
      },
      true,
    );
    if (acquired) {
      return {
        process_start: selfBirth,
        async release() {
          await withLockTransitionGuard(lockDir, selfBirth, async () => {
            ownedOwnerFilesOnExit.delete(ownerPath);
            await rm(ownerPath, { force: true }).catch(() => {});
            await acquired().catch(() => {});
          }).catch(async () => {
            ownedOwnerFilesOnExit.delete(ownerPath);
            await acquired().catch(() => {});
          });
        },
      };
    }
    if (Date.now() >= deadline) {
      throw Object.assign(new Error("Lock file is already being held"), {
        code: "ELOCKED",
        file: targetPath,
      });
    }
    await delay(150);
  }
}
export function gatewayLabel(config: string) {
  return (
    "io.github.mrchen116.nano-multiagent.gateway." +
    createHash("sha256").update(config).digest("hex").slice(0, 16)
  );
}
export function gatewayPlist(config: string) {
  if (process.env.NANO_TEST_AUTOSTART_DIR) {
    return join(
      resolve(process.env.NANO_TEST_AUTOSTART_DIR),
      gatewayLabel(config) + ".plist",
    );
  }
  return join(
    homedir(),
    "Library/LaunchAgents",
    gatewayLabel(config) + ".plist",
  );
}
export function isDesktopManagedConfig(config: string): boolean {
  return (
    existsSync(join(dirname(config), ".desktop-active.json")) ||
    process.env.CREWDEN_DESKTOP_MANAGED === "1"
  );
}
const target = (config: string) =>
  `gui/${process.getuid!()}/${gatewayLabel(config)}`;
async function loaded(config: string) {
  if (process.env.NANO_TEST_AUTOSTART_DIR) return false;
  try {
    await exec("/bin/launchctl", ["print", target(config)]);
    return true;
  } catch {
    return false;
  }
}
async function unload(config: string) {
  if (process.platform !== "darwin" || process.env.NANO_TEST_AUTOSTART_DIR || !(await loaded(config))) return;
  await exec("/bin/launchctl", ["bootout", target(config)]);
  for (let i = 0; i < 50; i++) {
    if (!(await loaded(config))) return;
    await delay(100);
  }
  throw new Error("LaunchAgent remained loaded after bootout");
}
const xml = (text: string) =>
  text.replace(
    /[<>&"']/g,
    (char) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        '"': "&quot;",
        "'": "&apos;",
      })[char]!,
  );
export function launchDefinition(
  config: string,
  grace: number,
  args: string[] = [],
) {
  const argv = [
    process.execPath,
    entry,
    "--foreground",
    "--config",
    config,
    ...args,
  ];
  const servicePath = buildServicePath({ platform: "darwin" });
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>Label</key><string>${xml(gatewayLabel(config))}</string><key>ProgramArguments</key><array>${argv.map((arg) => `<string>${xml(arg)}</string>`).join("")}</array><key>WorkingDirectory</key><string>${xml(root)}</string><key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(servicePath)}</string></dict><key>StandardOutPath</key><string>${xml(join(dirname(config), "gateway.log"))}</string><key>StandardErrorPath</key><string>${xml(join(dirname(config), "gateway.log"))}</string><key>RunAtLoad</key><true/><key>KeepAlive</key><true/><key>ExitTimeOut</key><integer>${Math.ceil(grace)}</integer></dict></plist>`;
}
/** Keep Chrome pairing local to this configuration, physical node and bound owner. */
export function browserPairingFile(configPath: string, node: NodeConfigurationFile['node']) {
  const identity = createHash('sha256').update(JSON.stringify([node.node_id, node.user_id])).digest('hex');
  return join(dirname(configPath), '.nano-browser', identity + '.json');
}

/** Runtime lease prevents duplicate foreground, background and launchd consumers. */
export async function claimGateway(config: string) {
  const { process_start, release } = await acquireProcessLock(
    config,
    join(dirname(config), ".gateway-runtime.lock"),
    15000,
    15000,
  );
  const state: GatewayState = {
    pid: process.pid,
    config_path: config,
    process_start,
    ready: false,
    connected: false,
    entry,
    node_exec: process.execPath,
    desktop_managed: process.env.CREWDEN_DESKTOP_MANAGED === "1",
    ...(process.env.CREWDEN_DESKTOP_PROXY_GENERATION
      ? { desktop_proxy_generation: process.env.CREWDEN_DESKTOP_PROXY_GENERATION }
      : {}),
    release: await loadNodeRelease(),
  };
  checkDesktopStart();
  await atomicPrivate(statePath(config), state);
  checkDesktopStart();
  return gatewayStatePublisher(
    state,
    (snapshot) => atomicPrivate(statePath(config), snapshot),
    async () => {
      const current = await gatewayState(config);
      if (
        current?.pid === process.pid &&
        current.process_start === process_start
      )
        await rm(statePath(config), { force: true });
      await release();
    },
  );
}
/** Decide whether an `ordinary` DSH partition `onUnavailable` transition should keep the Gateway marked ready.
 *
 * Args:
 *   input: Shutdown/reclamation flags, partition states, and configured provider count.
 *
 * Returns:
 *   `true` when `ordinary` is being intentionally reclaimed to `dormant` (or is already unneeded while CLI runtime / zero-provider host is live); `false` on real crashes or Gateway shutdown.
 */
export function shouldKeepGatewayReadyOnOrdinaryUnavailable(input: {
  stopping: boolean;
  reclaimingDormantOrdinary: boolean;
  ordinaryDormant: boolean;
  hasDshAgents: boolean;
  cliMainAvailable: boolean;
  providerCount: number;
}): boolean {
  if (input.stopping) return false;
  if (input.reclaimingDormantOrdinary || input.ordinaryDormant) return true;
  if (input.hasDshAgents) return false;
  return input.cliMainAvailable || input.providerCount === 0;
}

const PROXY_MANAGED_KEY_SET = new Set<string>(DESKTOP_PROXY_MANAGED_KEYS);
const MINIMAL_LOOPBACK_NO_PROXY = "localhost,127.0.0.1,::1,[::1]";

/** Check whether a hostname targets loopback, RFC1918 private LAN, or Tailscale CGNAT (`100.64.0.0/10`).
 *
 * Args:
 *   hostname: URL hostname (with or without IPv6 brackets).
 * Returns:
 *   True when the host should bypass HTTP proxies.
 */
export function isLocalOrPrivateHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!normalized) return false;
  if (normalized === "localhost" || normalized === "::1") return true;
  if (normalized.startsWith("::ffff:")) return isLocalOrPrivateHostname(normalized.slice("::ffff:".length));
  if (normalized.includes(":")) {
    return /^f[cd][0-9a-f]{2}:/.test(normalized) || /^fe[89ab][0-9a-f]:/.test(normalized);
  }
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(normalized)) return false;
  const octets = normalized.split(".").map(Number);
  if (octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = octets as [number, number, number, number];
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Append a private/loopback/Tailscale `SEARXNG_URL` hostname to a `NO_PROXY` list without duplicates.
 *
 * Args:
 *   baseNoProxy: Existing comma-separated `NO_PROXY` value.
 *   searxngUrl: Configured `SEARXNG_URL` environment variable value.
 * Returns:
 *   Updated `NO_PROXY` value including the private `SEARXNG_URL` hostname when applicable.
 */
export function mergeNoProxyWithPrivateSearxng(baseNoProxy: string | undefined, searxngUrl: string | undefined): string | undefined {
  const rawUrl = searxngUrl?.trim();
  if (!rawUrl) return baseNoProxy;
  let host: string;
  try {
    host = new URL(rawUrl).hostname;
  } catch {
    return baseNoProxy;
  }
  if (!isLocalOrPrivateHostname(host)) return baseNoProxy;
  const entries = (baseNoProxy ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const normalizedHost = host.toLowerCase();
  if (entries.some((item) => item.toLowerCase() === normalizedHost)) return entries.join(",");
  return [...entries, host].join(",");
}

/** Apply configured environment and refresh clients created before config loading.
 *
 * Args:
 *   config: Local node configuration owning the stable service environment.
 */
export function applyGatewayEnvironment(config: NodeConfigurationFile) {
  const environment = config.gateway?.environment ?? {};
  const ambientPath = cliSearchPath(process.env);
  const desktopBrokerUrl =
    process.env.CREWDEN_DESKTOP_MANAGED === "1"
      ? process.env.CREWDEN_DESKTOP_PROXY_BROKER_URL?.trim() || undefined
      : undefined;
  for (const [key, value] of Object.entries(environment)) {
    if (
      !key ||
      key.includes("=") ||
      key.includes("\0") ||
      typeof value !== "string" ||
      value.includes("\0")
    )
      throw new Error(
        "gateway.environment requires valid string environment values",
      );
    // Desktop host owns proxy routing via its local dynamic broker; ignore legacy proxy keys on disk.
    if (desktopBrokerUrl && PROXY_MANAGED_KEY_SET.has(key)) continue;
    // bootstrap owns this hidden path. The running service installs it after capturing the user's value.
    if (key !== "NANO_OWNER_CONFIG_ROOT") process.env[key] = value;
  }
  if (desktopBrokerUrl) {
    process.env.NODE_USE_ENV_PROXY = "1";
    process.env.HTTP_PROXY = desktopBrokerUrl;
    process.env.http_proxy = desktopBrokerUrl;
    process.env.HTTPS_PROXY = desktopBrokerUrl;
    process.env.https_proxy = desktopBrokerUrl;
    process.env.ALL_PROXY = desktopBrokerUrl;
    process.env.all_proxy = desktopBrokerUrl;
    const noProxy = mergeNoProxyWithPrivateSearxng(MINIMAL_LOOPBACK_NO_PROXY, process.env.SEARXNG_URL) ?? MINIMAL_LOOPBACK_NO_PROXY;
    process.env.NO_PROXY = noProxy;
    process.env.no_proxy = noProxy;
  } else {
    const merged = mergeNoProxyWithPrivateSearxng(process.env.NO_PROXY ?? process.env.no_proxy, process.env.SEARXNG_URL);
    if (merged !== undefined && merged !== (process.env.NO_PROXY ?? process.env.no_proxy)) {
      process.env.NO_PROXY = merged;
      process.env.no_proxy = merged;
    }
  }
  // Keep configured PATH highest priority while ensuring launchd/systemd/Task Scheduler Gateways see standard & user CLI dirs.
  const pathKey = cliEnvironmentKey(process.env, "PATH");
  process.env[pathKey] = buildServicePath({
    configuredPath: configuredWorkerPath(environment),
    basePath: ambientPath,
  });
  // launchd starts Node before this config is read; assigning the flag alone
  // leaves the existing HTTP/HTTPS agents and fetch dispatcher on their old route.
  if (config.im_service?.lan_im_id) applyLanRoute(config.im_service.url);
  else if (process.env.NODE_USE_ENV_PROXY === "1") setGlobalProxyFromEnv();
}

const STARTUP_LOG_AUTH_HEADER_SECRET_RE = /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi;
const MAX_STARTUP_FAILURE_LOG_BYTES = 256 * 1024;

export interface GatewayLogBaseline {
  size: bigint;
  dev: bigint;
  ino: bigint;
  birthtimeNs: bigint;
}

export interface GatewayLogProgress {
  rotated: boolean;
  hasNewOutput: boolean;
  readOffset: number;
}

/** Capture file identity and byte length for `gateway.log` before launching the Gateway.
 *
 * Args:
 *   logPath: Path to `gateway.log`.
 *
 * Returns:
 *   File stat baseline (`size`, `dev`, `ino`, `birthtimeNs`), or `null` when the file does not exist.
 */
export async function captureGatewayLogBaseline(
  logPath: string,
): Promise<GatewayLogBaseline | null> {
  try {
    const info = await stat(logPath, { bigint: true });
    return {
      size: info.size,
      dev: info.dev,
      ino: info.ino,
      birthtimeNs: info.birthtimeNs,
    };
  } catch {
    return null;
  }
}

/** Detect `gateway.log` rotation or replacement since `before` and compute where current-launch output starts.
 *
 * Args:
 *   before: File baseline captured before spawning the Gateway (`null` if no log existed yet).
 *   current: Latest file baseline (`null` if `gateway.log` does not currently exist).
 *
 * Returns:
 *   Rotation status, whether new bytes have been written in this launch, and the byte offset to read from.
 */
export function inspectGatewayLogProgress(
  before: GatewayLogBaseline | null,
  current: GatewayLogBaseline | null,
): GatewayLogProgress {
  if (!current) {
    return {
      rotated: false,
      hasNewOutput: false,
      readOffset: before ? Number(before.size) : 0,
    };
  }
  const rotated =
    before !== null &&
    (current.size < before.size ||
      current.ino !== before.ino ||
      current.dev !== before.dev ||
      current.birthtimeNs !== before.birthtimeNs);
  const hasNewOutput = rotated
    ? current.size > 0n
    : current.size > (before?.size ?? 0n);
  const readOffset = rotated ? 0 : Number(before?.size ?? 0n);
  return { rotated, hasNewOutput, readOffset };
}

/** Poll for a launched Gateway to become ready, failing fast on startup crashes even after log rotation.
 *
 * Args:
 *   options: Startup wait configuration including resolved config path, log baseline, timing, and optional child exit probe.
 *
 * Returns:
 *   Verified `GatewayState` once the Gateway publishes ownership (and readiness unless `acceptUnready` is set).
 */
export async function waitForGatewayStartup(options: {
  configPath: string;
  logPath: string;
  logBaseline: GatewayLogBaseline | null;
  startupSeconds: number;
  pollSeconds: number;
  acceptUnready?: boolean;
  hasExited?: () => boolean;
}): Promise<GatewayState> {
  const {
    configPath,
    logPath,
    logBaseline,
    startupSeconds,
    pollSeconds,
    acceptUnready = false,
    hasExited,
  } = options;
  const extractLogFailure = async () => {
    const progress = inspectGatewayLogProgress(
      logBaseline,
      await captureGatewayLogBaseline(logPath),
    );
    if (!progress.hasNewOutput) return undefined;
    return readRecentGatewayLogFailure(logPath, progress.readOffset);
  };
  const deadline = Date.now() + startupSeconds * 1000;
  const runtimeLockPath = join(dirname(configPath), ".gateway-runtime.lock");
  while (Date.now() < deadline) {
    checkDesktopStart();
    const state = await gatewayState(configPath);
    if (state && (state.ready || acceptUnready) && (await ownedState(configPath, state))) {
      return state;
    }
    if (hasExited?.()) {
      await delay(50);
      const finalState = await gatewayState(configPath);
      if (finalState?.ready && (await ownedState(configPath, finalState))) {
        return finalState;
      }
      const detail = await extractLogFailure();
      throw new Error(
        `Gateway exited before becoming ready${detail ? `: ${detail}` : ""}; inspect ${logPath}`,
      );
    }
    if (!hasExited) {
      const progress = inspectGatewayLogProgress(
        logBaseline,
        await captureGatewayLogBaseline(logPath),
      );
      if (progress.hasNewOutput && !(await ownedState(configPath))) {
        const locked = await lockfile
          .check(configPath, { realpath: false, lockfilePath: runtimeLockPath })
          .catch(() => false);
        if (!locked) {
          await delay(250);
          const stillUnlocked = !(await lockfile
            .check(configPath, { realpath: false, lockfilePath: runtimeLockPath })
            .catch(() => false));
          if (stillUnlocked && !(await ownedState(configPath))) {
            const detail = await extractLogFailure();
            if (detail && /(Error|Exception|Invalid|Cannot find|ERR_)/i.test(detail)) {
              throw new Error(
                `Gateway exited before becoming ready: ${detail}; inspect ${logPath}`,
              );
            }
          }
        }
      }
    }
    await delay(exitFile ? Math.min(100, pollSeconds * 1000) : pollSeconds * 1000);
  }
  const detail = await extractLogFailure();
  throw new Error(
    `Gateway startup timed out${detail ? `: ${detail}` : ""}; inspect ${logPath}`,
  );
}

/** Read and redact the first startup failure line appended at or after `logStartByteOffset`.
 *
 * Args:
 *   logPath: Path to `gateway.log`.
 *   logStartByteOffset: Byte offset captured before spawning the Gateway process.
 *
 * Returns:
 *   Redacted single-line error summary (up to 240 chars), or `undefined` when no failure line is present.
 */
export async function readRecentGatewayLogFailure(
  logPath: string,
  logStartByteOffset: number,
): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(logPath, "r");
    const { size } = await handle.stat();
    if (size <= 0) return undefined;
    const startOffset = size >= logStartByteOffset ? Math.max(0, logStartByteOffset) : 0;
    const byteLength = Math.min(size - startOffset, MAX_STARTUP_FAILURE_LOG_BYTES);
    if (byteLength <= 0) return undefined;
    const buffer = Buffer.allocUnsafe(byteLength);
    const { bytesRead } = await handle.read(buffer, 0, byteLength, startOffset);
    if (bytesRead <= 0) return undefined;
    const recent = buffer.subarray(0, bytesRead).toString("utf8").trim();
    if (!recent) return undefined;
    const lines = recent
      .split(/\r?\n/)
      .map((l) => redactUrlCredentials(l.trim()).replace(STARTUP_LOG_AUTH_HEADER_SECRET_RE, "[redacted-auth]"))
      .filter(Boolean);
    const preferred = lines.find((l) =>
      /^(Error|[A-Za-z]+Error|Exception|Unhandled)/i.test(l),
    );
    return (preferred ?? lines[0])?.slice(0, 240);
  } catch {
    return undefined;
  } finally {
    await handle?.close().catch(() => {});
  }
}
/** Stop a verified Desktop gateway without waiting on, stealing or writing another CLI's lease. */
export async function stopForDesktopExit(configPath: string, deadline: number) {
  const path = await realpath(configPath);
  const dir = dirname(path);
  const active = JSON.parse(await readFile(join(dir, ".desktop-active.json"), "utf8"));
  if (active?.managed_by !== "crewden-desktop" || !desktopExiting() || !Number.isSafeInteger(deadline))
    throw new Error("Refusing unverified Desktop shutdown");
  // Give a cancelling start time to publish or reap its child. No state unlink here:
  // the writer may still own a newer generation after we observe its PID.
  const waitUntil = Math.min(Date.now() + 200, deadline);
  while (existsSync(join(dir, ".gateway-lifecycle.lock")) && Date.now() < waitUntil)
    await delay(20);
  const observed = await gatewayState(path);
  if (observed && ((process.platform === "win32" ? observed.config_path.toLowerCase() !== path.toLowerCase() : observed.config_path !== path) || observed.desktop_managed === false ||
      !Number.isSafeInteger(observed.pid) || observed.pid <= 1 || !observed.process_start))
    throw new Error("Refusing to stop a foreign gateway");
  if (process.platform === "win32") {
    // The Desktop adapter verifies the task instance even during crash backoff.
    const state = observed;
    await windowsHost("stop", {config:path, pid:String(state?.pid ?? 0), birth:state?.process_start ?? ""},
      {timeoutMs:Math.max(1, deadline - Date.now())});
    return;
  }
  if (!observed) return;
  const state = await ownedState(path, observed);
  if (!state) return;
  // Only our detached foreground CLI owns this group. A stale Desktop pointer
  // alone must never authorize killing a manually launched node or its shell.
  const stdout = await groupCommand(state.pid);
  const match = stdout.trim().match(/^(\d+)\s+(.+)$/);
  const command = `${state.node_exec} ${state.entry} --foreground --config ${path}`;
  if (!match || Number(match[1]) !== state.pid || !state.entry || !state.node_exec ||
      !(match[2] === command || match[2].startsWith(command + " --im-service-url ")))
    throw new Error("Refusing to stop an unrelated process group");
  if ((await processBirth(state.pid)) !== state.process_start) return;
  process.kill(state.pid, "SIGTERM");
  const gracefulUntil = Math.min(Date.now() + 5000, deadline - 500);
  while (Date.now() < gracefulUntil) {
    if ((await processBirth(state.pid)) !== state.process_start) return;
    await delay(50);
  }
  // DSH and CLI tools have their own process groups. Freeze the verified
  // Gateway and reap its descendants before the OS reparents them.
  const {terminateRuntimeTree} = await import("@nano/cli-runtime");
  if ((await processBirth(state.pid)) === state.process_start)
    await terminateRuntimeTree(state.pid);
  while (Date.now() < deadline) {
    if ((await processBirth(state.pid)) !== state.process_start) return;
    await delay(25);
  }
  throw new Error("Desktop gateway exceeded its shutdown deadline");
}

/** Serializes public lifecycle commands and rechecks process birth before every signal. */
export async function manageGateway(
  configPath: string,
  config: NodeConfigurationFile,
  action: "start" | "ensure-started" | "stop" | "restart" | "status" | "autostart-on" | "autostart-off" | "autostart-status",
  args: string[] = [],
) {
  const path = await realpath(configPath);
  const timing = config.gateway ?? {};
  const startup = timing.startup_timeout_seconds ?? defaultGatewayStartupSeconds,
    grace = timing.shutdown_grace_seconds ?? 15,
    poll = timing.poll_interval_seconds ?? 0.1;
  if (
    [startup, grace, poll].some(
      (value) => !Number.isFinite(value) || value <= 0,
    )
  )
    throw new Error("Gateway lifecycle timing must be positive");
  // Task/marker lookup is a read-only snapshot, including while a start or stop holds the writer lock.
  const lock = action === "autostart-status" ? undefined : await acquireProcessLock(
    path,
    join(dirname(path), ".gateway-lifecycle.lock"),
    120000,
    Math.max(30000, Math.ceil((startup + grace + 10) * 1000)),
  );
  try {
    if (action === "autostart-on" || action === "autostart-off" || action === "autostart-status") {
      if (process.platform === "win32") {
        if (process.env.NANO_TEST_AUTOSTART_DIR) {
          const marker = join(resolve(process.env.NANO_TEST_AUTOSTART_DIR), gatewayLabel(path) + ".win-autostart");
          if (action === "autostart-on") await atomicPrivate(marker, "enabled");
          else if (action === "autostart-off") await rm(marker, { force: true });
          return { text: existsSync(marker) ? "enabled" : "disabled", success: true };
        }
        const text = await windowsHost(action, {config:path, graceMs:String(Math.ceil(grace * 1000)), autostart:String(config.gateway?.autostart !== false)});
        return { text, success: true };
      }
      if (process.platform === "darwin" || process.env.NANO_TEST_AUTOSTART_DIR) {
        const desktopManaged = isDesktopManagedConfig(path);
        const plist = gatewayPlist(path);
        if (action === "autostart-status") {
          const enabled = desktopManaged ? config.gateway?.autostart !== false : existsSync(plist);
          return { text: enabled ? "enabled" : "disabled", success: true };
        }
        if (action === "autostart-on") {
          if (desktopManaged) {
            await rm(plist, { force: true });
          } else {
            await atomicPrivate(plist, launchDefinition(path, grace));
          }
          return { text: "enabled", success: true };
        }
        if (!desktopManaged && !(await ownedState(path))) {
          await unload(path);
        }
        await rm(plist, { force: true });
        return { text: "disabled", success: true };
      }
      throw new Error("Login autostart requires macOS or Windows");
    }
    if (action === "status") {
      const state = await ownedState(path);
      return {
        text: state
          ? `RUNNING pid=${state.pid} ready=${state.ready} DSH=${state.runtime_pid ?? "starting"}`
          : "NOT RUNNING",
        success: true,
        state,
      };
    }
    const stop = async () => {
      await unload(path);
      const state = await ownedState(path, undefined, { cleanupStaleMismatch: true });
      if (process.platform === "win32") {
        await windowsHost("stop", {config:path, pid:String(state?.pid ?? 0), birth:state?.process_start ?? ""}, {timeoutMs: windowsStopTimeoutMs(grace)});
        await rm(statePath(path), { force: true });
        return;
      }
      if (!state) {
        await rm(statePath(path), { force: true });
        return;
      }
      if ((await processBirth(state.pid)) !== state.process_start)
        throw new Error("Gateway PID identity changed before stop");
      process.kill(state.pid, "SIGTERM");
      const until = Date.now() + grace * 1000;
      while (
        Date.now() < until &&
        (await processBirth(state.pid)) === state.process_start
      )
        await delay(poll * 1000);
      if ((await processBirth(state.pid)) === state.process_start) {
        const { terminateRuntimeTree } = await import("@nano/cli-runtime");
        try {
          await terminateRuntimeTree(state.pid);
        } catch {
          // Fall through to single-process SIGKILL so non-PGID-leader gateways never stay SIGSTOPped.
        } finally {
          if ((await processBirth(state.pid)) === state.process_start) {
            try {
              process.kill(state.pid, "SIGKILL");
            } catch {
              // Process already exited.
            }
          }
        }
      }
      for (
        let i = 0;
        i < 50 && (await processBirth(state.pid)) === state.process_start;
        i++
      )
        await delay(100);
      if ((await processBirth(state.pid)) === state.process_start)
        throw new Error("Gateway process did not stop");
      await rm(statePath(path), { force: true });
    };
    if (action === "stop" || action === "restart") await stop();
    if (action === "stop") return { text: "STOPPED", success: true };
    const existing = await ownedState(path, undefined, { cleanupStaleMismatch: true });
    if (existing) {
      const expectedGen =
        process.env.CREWDEN_DESKTOP_MANAGED === "1"
          ? process.env.CREWDEN_DESKTOP_PROXY_GENERATION?.trim() || undefined
          : undefined;
      if (action === "ensure-started") {
        if (expectedGen && existing.desktop_proxy_generation !== expectedGen) {
          await stop();
        } else {
          return { text: `Gateway running (pid=${existing.pid})`, success: true, state: existing };
        }
      } else {
        throw new Error("Gateway is already running");
      }
    }
    const log = join(dirname(path), "gateway.log");
    const logBaseline = await captureGatewayLogBaseline(log);
    await rm(statePath(path), { force: true });
    // Desktop binding can acknowledge its verified process while IM observes the first heartbeat.
    // CLI starts, updates and configuration restarts still require a ready runtime.
    const waitForStartup = (hasExited?: () => boolean) =>
      waitForGatewayStartup({
        configPath: path,
        logPath: log,
        logBaseline,
        startupSeconds: startup,
        pollSeconds: poll,
        acceptUnready: action === "ensure-started",
        hasExited,
      });
    const background = async () => {
      let childExited = false;
      const fd = await open(log, "a", 0o600);
      let child: ReturnType<typeof spawn>;
      try {
        checkDesktopStart();
        child = spawn(
          process.execPath,
          [entry, "--foreground", "--config", path, ...args],
          {
            cwd: root,
            env: process.env,
            detached: true,
            stdio: ["ignore", fd.fd, fd.fd],
          },
        );
        child.once("exit", () => {
          childExited = true;
        });
        await new Promise<void>((resolve, reject) => {
          child.once("spawn", resolve);
          child.once("error", reject);
        });
        child.unref();
      } finally {
        await fd.close();
      }
      try {
        return await waitForStartup(() => childExited);
      } finally {
        // Until publication, only this launcher holds the detached child's identity.
        if (desktopExiting() && !childExited && (await gatewayState(path))?.pid !== child.pid)
          child.kill("SIGKILL");
      }
    };
    let autostart = "disabled";
    let failure: string | undefined;
    let state: GatewayState;
    if (process.platform === "win32") {
      if (args.length && (args.length !== 2 || args[0] !== "--im-service-url")) throw new Error("Unknown Windows start arguments");
      checkDesktopStart();
      const enabled = await windowsHost("start", {config:path, graceMs:String(Math.ceil(grace * 1000)),
        autostart:String(config.gateway?.autostart !== false), originFlag:args[0], origin:args[1]});
      state = await waitForStartup();
      const active = join(dirname(path), ".windows-active.json");
      if (state.release?.kind === "managed" && !isDesktopManagedConfig(path) && !existsSync(active) && !existsSync(join(dirname(path), ".windows-switch.json")))
        await atomicPrivate(active, {sha256: state.release.sha256});
      autostart = enabled === "enabled" ? "enabled (Windows login and crash recovery)" : "disabled";
    } else if (process.platform === "darwin" && config.gateway?.autostart !== false && !isDesktopManagedConfig(path)) {
      try {
        await unload(path);
        await atomicPrivate(gatewayPlist(path), launchDefinition(path, grace));
        if (process.env.NANO_TEST_AUTOSTART_DIR) {
          state = await background();
        } else {
          const temporary = join(
            dirname(path),
            ".gateway-launch-" + randomUUID() + ".plist",
          );
          try {
            await atomicPrivate(temporary, launchDefinition(path, grace, args));
            await exec("/bin/launchctl", [
              "bootstrap",
              `gui/${process.getuid!()}`,
              temporary,
            ]);
          } finally {
            await rm(temporary, { force: true });
          }
          state = await waitForStartup();
        }
        autostart = "enabled (macOS login and crash recovery)";
      } catch (error) {
        failure = String(error);
        await stop();
        state = await background();
        autostart = "failed (running without login recovery)";
      }
    } else {
      if (process.platform === "darwin") {
        await unload(path);
        await rm(gatewayPlist(path), { force: true });
      }
      state = await background();
      if (isDesktopManagedConfig(path) && config.gateway?.autostart !== false) {
        autostart = "enabled (Crewden Desktop login item)";
      }
    }
    return {
      text: `Gateway started (pid=${state.pid})\nAutostart: ${autostart}\nIM service: ${config.im_service.url}\nLog: ${log}${failure ? "\n" + failure : ""}`,
      success: !failure,
      state,
    };
  } finally {
    await lock?.release();
  }
}
