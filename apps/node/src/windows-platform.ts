import {windowsHostArgv, windowsHostResult, type WindowsHostCommand, type WindowsHostInput} from './windows-host-contract.js';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const standardHost = fileURLToPath(new URL('./GatewayHost.exe', import.meta.url));
const desktopHost = fileURLToPath(new URL('./DesktopGatewayHost.exe', import.meta.url));

/** Compute the Windows host `stop` exec timeout from configured shutdown grace seconds.
 *
 * Args:
 *   graceSeconds: Configured `gateway.shutdown_grace_seconds` value.
 *
 * Returns:
 *   Bounded timeout in milliseconds covering pipe connect (5s), grace wait, Job drain (5s), and Task Scheduler release (10s).
 */
export function windowsStopTimeoutMs(graceSeconds: number): number {
  const graceMs = Number.isFinite(graceSeconds) && graceSeconds > 0 ? Math.ceil(graceSeconds * 1000) : 15_000;
  return Math.max(30_000, graceMs + 25_000);
}

/** Bounded CLI timeouts for non-interactive Windows host adapter commands (`0` disables timeout for dialogs/daemons). */
export function windowsHostTimeoutMs(name: WindowsHostCommand): number {
  switch (name) {
    case 'birth':
    case 'boot':
    case 'boot-filetime':
    case 'open-browser':
    case 'prepare-install':
    case 'private-directory':
      return 15_000;
    case 'autostart-status':
    case 'autostart-on':
    case 'autostart-off':
    case 'start':
    case 'stop':
    case 'launch-worker':
    case 'retire-standalone':
      return 30_000;
    case 'confirm-transfer':
    case 'serve':
    case 'worker':
    case 'prepare-overwrite':
    case 'uninstall':
      return 0;
  }
}

function selectWindowsHost(args: string[]): string {
  // The standalone host can stop an independent Task Scheduler registration.
  if (args[0] === 'stop' && process.env.CREWDEN_DESKTOP_EXIT_DEADLINE_MS) return desktopHost;
  const configArg = args[1];
  const desktopActive = typeof configArg === 'string' && configArg.endsWith('.yaml') && existsSync(join(dirname(configArg), '.desktop-active.json'));
  if ((desktopActive || process.env.CREWDEN_DESKTOP_MANAGED === '1') && existsSync(desktopHost)) {
    return desktopHost;
  }
  if (!existsSync(standardHost) && existsSync(desktopHost)) {
    return desktopHost;
  }
  return standardHost;
}

/** Invoke the current release's current-user Windows lifecycle adapter with bounded timeouts and diagnostic logging. */
export async function windowsHost<K extends WindowsHostCommand>(
  name: K,
  input: WindowsHostInput<NoInfer<K>>,
  options: {
    execFn?: (
      file: string,
      args: readonly string[],
      opts: { windowsHide: boolean; encoding: 'utf8'; timeout?: number },
    ) => Promise<{ stdout: string; stderr?: string }>;
    timeoutMs?: number;
  } = {},
): Promise<string> {
  const args = windowsHostArgv(name, input);
  const binary = selectWindowsHost(args);
  const timeout = options.timeoutMs ?? windowsHostTimeoutMs(name);
  const startedAt = Date.now();
  try {
    const { stdout } = await (options.execFn ?? exec)(binary, args, {
      windowsHide: true,
      encoding: 'utf8',
      ...(timeout > 0 ? { timeout } : {}),
    });
    return windowsHostResult(name, stdout);
  } catch (error) {
    const elapsedMs = Date.now() - startedAt;
    const err = error as NodeJS.ErrnoException & { killed?: boolean; signal?: string; stderr?: string };
    const timedOut = Boolean(timeout > 0 && (err.killed || err.code === 'ETIMEDOUT' || err.signal === 'SIGTERM'));
    const detail = err.stderr?.trim() || err.message || String(error);
    process.stderr.write(
      `[windows-host] command "${name}" ${timedOut ? `timed out after ${elapsedMs}ms (limit ${timeout}ms)` : `failed after ${elapsedMs}ms`}: ${detail}\n`,
    );
    if (timedOut) {
      throw Object.assign(
        new Error(`Windows host command "${name}" timed out after ${timeout}ms`),
        { code: 'ETIMEDOUT', cause: error },
      );
    }
    throw error;
  }
}
