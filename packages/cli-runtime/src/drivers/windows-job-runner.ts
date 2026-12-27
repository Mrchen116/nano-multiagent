import { statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { WindowsSafeSpawnSpec } from './cli-process.js';

const DISABLE_FLAG = 'NANO_DISABLE_WINDOWS_JOB_RUNNER';
const PATH_OVERRIDE_FLAG = 'NANO_WINDOWS_JOB_RUNNER_PATH';
const DEFAULT_SPEC_ENV_PREFIX = 'NANO_JOB_RUNNER_SPEC';

export interface WrappedWindowsJobSpawnSpec extends WindowsSafeSpawnSpec {
  wrapped: boolean;
  specEnvKey?: string;
}

function lastEnvValue(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase();
  let value: string | undefined;
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower && env[key] !== undefined) {
      value = env[key];
    }
  }
  return value;
}

function isTruthyFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function isExistingFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Quote a single argument according to Microsoft `CommandLineToArgvW` / libuv rules.
 *
 * Args:
 *   value: Raw argument string (must not contain NUL).
 * Returns:
 *   Win32 command-line safe token.
 */
export function quoteWin32Argument(value: string): string {
  if (value.includes('\0')) {
    throw new Error('Invalid Windows worker argument');
  }
  if (value.length > 0 && !/[\s"]/.test(value)) {
    return value;
  }
  let out = '"';
  let backslashes = 0;
  for (const ch of value) {
    if (ch === '\\') {
      backslashes += 1;
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      if (backslashes > 0) {
        out += '\\'.repeat(backslashes);
        backslashes = 0;
      }
      out += ch;
    }
  }
  if (backslashes > 0) {
    out += '\\'.repeat(backslashes * 2);
  }
  out += '"';
  return out;
}

/** Format a Win32 `CreateProcessW` command line from an executable and argv tuple.
 *
 * Args:
 *   command: Target executable path or binary name.
 *   args: Target argument array.
 *   windowsVerbatimArguments: When true, preserve raw argument tokens (e.g. `cmd.exe /c`).
 * Returns:
 *   Formatted Win32 command-line string.
 */
export function formatWindowsCommandLine(
  command: string,
  args: readonly string[],
  windowsVerbatimArguments: boolean,
): string {
  if (command.includes('\0') || args.some(arg => arg.includes('\0'))) {
    throw new Error('Invalid Windows worker argument');
  }
  const quotedCommand = quoteWin32Argument(command);
  if (args.length === 0) {
    return quotedCommand;
  }
  if (windowsVerbatimArguments) {
    return `${quotedCommand} ${args.join(' ')}`;
  }
  return [quotedCommand, ...args.map(quoteWin32Argument)].join(' ');
}

/** Locate the compiled `WindowsJobRunner.exe` beside `@nano/cli-runtime` unless disabled.
 *
 * Args:
 *   env: Environment dictionary consulted for disable/override flags.
 * Returns:
 *   Absolute path to `WindowsJobRunner.exe`, or `null` when unavailable or disabled.
 */
export function resolveWindowsJobRunnerPath(env: NodeJS.ProcessEnv = process.env): string | null {
  if (isTruthyFlag(lastEnvValue(env, DISABLE_FLAG))) {
    return null;
  }
  const override = lastEnvValue(env, PATH_OVERRIDE_FLAG)?.trim();
  if (override) {
    return isExistingFile(override) ? override : null;
  }
  const bundled = fileURLToPath(new URL('../WindowsJobRunner.exe', import.meta.url));
  return isExistingFile(bundled) ? bundled : null;
}

function allocateFreeEnvKey(env: NodeJS.ProcessEnv, prefix: string): string {
  const existingUpper = new Set(Object.keys(env).map(k => k.toUpperCase()));
  let key = prefix;
  while (existingUpper.has(key.toUpperCase())) {
    key += '_';
  }
  return key;
}

/** Wrap a Windows CLI spawn specification with `WindowsJobRunner.exe` when available.
 *
 * Args:
 *   spec: Spawn specification produced by `buildWindowsSafeSpawnSpec`.
 *   options: Platform, runner path override, and parent PID for crash-orphan protection.
 * Returns:
 *   Wrapped spawn specification targeting `WindowsJobRunner.exe`, or unchanged `spec` on fallback.
 */
export function wrapWithWindowsJobRunner(
  spec: WindowsSafeSpawnSpec,
  options?: {
    platform?: NodeJS.Platform;
    runnerPath?: string | null;
    parentPid?: number;
  },
): WrappedWindowsJobSpawnSpec {
  const platform = options?.platform ?? process.platform;
  if (platform !== 'win32') {
    return { ...spec, wrapped: false };
  }
  const runnerPath =
    options?.runnerPath !== undefined ? options.runnerPath : resolveWindowsJobRunnerPath(spec.env);
  if (!runnerPath) {
    return { ...spec, wrapped: false };
  }
  const commandLine = formatWindowsCommandLine(
    spec.command,
    spec.args,
    spec.windowsVerbatimArguments,
  );
  const specEnvKey = allocateFreeEnvKey(spec.env, DEFAULT_SPEC_ENV_PREFIX);
  const nextEnv: NodeJS.ProcessEnv = {
    ...spec.env,
    [specEnvKey]: JSON.stringify({
      application: spec.command,
      commandLine,
      parentPid: options?.parentPid ?? process.pid,
    }),
  };
  return {
    command: runnerPath,
    args: ['--spec-env', specEnvKey],
    env: nextEnv,
    windowsVerbatimArguments: false,
    wrapped: true,
    specEnvKey,
  };
}
