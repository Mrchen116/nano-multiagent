import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, resolve, win32 } from 'node:path';
import {
  cliEnvironmentKey,
  isWindowsBatch,
  mergeCliEnvironment,
  protectWindowsPrivateDirectory,
  resolveWindowsCmdShim,
  resolveWorkerExecutable,
} from '@nano/cli-runtime';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-sandbox';
import type {} from '@deepseek-ai/dsh-sandbox-policy';
import type {} from '@deepseek-ai/dsh-subprocess';
import type { CredentialTargetBinding } from '@nano/product-contracts';
import type { SecretRedactionRegistry } from './redaction.js';
import { assertCliInvocationMatchesBinding } from './target-binding.js';

const DEFAULT_CLI_TIMEOUT_MS = 30_000;
const MAX_CLI_TIMEOUT_MS = 120_000;
const MAX_STREAM_BYTES = 64 * 1024;
const GRACE_MS = 2_000;

export interface ControlledCliRunInput {
  agentId: string;
  consumerId: string;
  slotId: string;
  targetBinding: Extract<CredentialTargetBinding, { kind: 'cli' }>;
  values: Readonly<Record<string, string>>;
  command: string;
  args: readonly string[];
  cwd?: string;
  timeoutMs?: number;
  exec: Pick<ToolRunContext, 'agent' | 'signal' | 'callId'>;
  redaction: SecretRedactionRegistry;
  activeTempDirs: Set<string>;
}

export interface ControlledCliRunResult {
  exit_code: number | null;
  signal: string | null;
  timed_out: boolean;
  stdout: string;
  stderr: string;
  truncated: boolean;
}

function sanitizeOutputText(raw: string, redaction: SecretRedactionRegistry): string {
  if (!raw) return '';
  // Guard against raw binary streams containing NUL bytes.
  if (raw.includes('\0')) {
    return `[binary output omitted: ${Buffer.byteLength(raw, 'utf8')} bytes]`;
  }
  return redaction.redactText(raw);
}

function resolveCliCwd(rawCwd: string | undefined, sessionCwd: string | undefined): string {
  const base = sessionCwd || process.cwd();
  if (!rawCwd || !rawCwd.trim()) return base;
  if (rawCwd.includes('\0')) throw new Error('CLI cwd must not contain NUL bytes.');
  return isAbsolute(rawCwd) ? rawCwd : resolve(base, rawCwd);
}

function buildTempCredentialParentDir(): string {
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    return join(process.env.LOCALAPPDATA, 'NanoAssistant', 'cred-tmp');
  }
  return tmpdir();
}

/**
 * Resolve Windows `.cmd`/`.bat` shims and construct a `CreateProcessW`/`CommandLineToArgvW`-safe
 * argv + environment tuple for `ctx.subprocess.spawn` without exposing unrequested secrets.
 *
 * Args:
 *   input: Validated controlled CLI command, literal arguments, and explicit child environment.
 * Returns:
 *   Resolved `{ argv, env }` ready for `sandbox.confine` and `subprocess.spawn`.
 */
export async function prepareControlledCliSpawn(input: {
  command: string;
  args: readonly string[];
  childEnv: NodeJS.ProcessEnv;
  baseEnv?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}): Promise<{ argv: string[]; env: NodeJS.ProcessEnv }> {
  const platform = input.platform ?? process.platform;
  if (platform !== 'win32') {
    return { argv: [input.command, ...input.args], env: { ...input.childEnv } };
  }
  const baseEnv = input.baseEnv ?? process.env;
  const normalizedChildEnv = mergeCliEnvironment({}, input.childEnv, 'win32');
  const searchEnv = mergeCliEnvironment(baseEnv, normalizedChildEnv, 'win32');
  const rawSearchPath = searchEnv[cliEnvironmentKey(searchEnv, 'PATH', 'win32')] ?? '';
  const searchPath = rawSearchPath.split(';').join(delimiter);
  const resolvedCommand =
    (await resolveWorkerExecutable(input.command, searchPath, 'win32')) ?? input.command;

  if (!isWindowsBatch(resolvedCommand, 'win32')) {
    return { argv: [resolvedCommand, ...input.args], env: normalizedChildEnv };
  }

  // Unwrap verified standard npm/pnpm `.cmd` shims (e.g. `lark-cli.cmd`) directly to
  // `node.exe` / native `.exe` while keeping `normalizedChildEnv` strictly isolated from `baseEnv`.
  const unwrapped = resolveWindowsCmdShim(resolvedCommand, searchEnv);
  if (unwrapped) {
    for (const value of input.args) {
      if (value.includes('\0')) {
        throw new Error('Invalid Windows batch CLI argument');
      }
    }
    const nextEnv: NodeJS.ProcessEnv = { ...normalizedChildEnv };
    if (unwrapped.nodePathPrefix) {
      const key = cliEnvironmentKey(nextEnv, 'NODE_PATH', 'win32');
      const existing = nextEnv[key];
      nextEnv[key] = existing ? `${unwrapped.nodePathPrefix};${existing}` : unwrapped.nodePathPrefix;
    }
    return { argv: [unwrapped.program, ...unwrapped.prefixArgs, ...input.args], env: nextEnv };
  }

  const systemRoot =
    searchEnv[cliEnvironmentKey(searchEnv, 'SystemRoot', 'win32')]?.trim() || 'C:\\Windows';
  const nextEnv: NodeJS.ProcessEnv = { ...normalizedChildEnv };
  const existingKeys = new Set([
    ...Object.keys(baseEnv).map(k => k.toUpperCase()),
    ...Object.keys(nextEnv).map(k => k.toUpperCase()),
  ]);
  let bridgeKey = 'NANO_CLI_COMMAND';
  while (existingKeys.has(bridgeKey)) bridgeKey += '_';
  nextEnv[bridgeKey] = [resolvedCommand, ...input.args]
    .map(value => {
      if (/["\r\n\0]/.test(value)) {
        throw new Error(
          'Invalid Windows batch CLI argument: custom .cmd/.bat shims cannot safely accept double quotes, newlines, or NUL bytes; configure a native .exe or standard npm/pnpm CLI shim instead.',
        );
      }
      // Double trailing backslashes so the closing `"` is not parsed as an escaped literal quote by CommandLineToArgvW.
      return `"${value.replace(/(\\+)$/, '$1$1')}"`;
    })
    .join(' ');

  return {
    // Keep every argv token after cmd.exe free of spaces and quotes so CommandLineToArgvW/quoteArg
    // forwards `/d /v:off /c set <KEY>=&%<KEY>%` verbatim to cmd.exe without `\"` escapes.
    argv: [win32.join(systemRoot, 'System32', 'cmd.exe'), '/d', '/v:off', '/c', 'set', `${bridgeKey}=&%${bridgeKey}%`],
    env: nextEnv,
  };
}

function serializeCredentialFilePayload(values: Readonly<Record<string, string>>): string {
  const entries = Object.entries(values);
  if (entries.length === 1) {
    return entries[0]![1];
  }
  return JSON.stringify(values);
}

/**
 * Execute one controlled CLI command with single-invocation credential delivery.
 *
 * Security guarantees:
 * 1. Re-verifies `command` and `args` against the user-confirmed immutable `cli` `target_binding`
 *    (including bare-shell/interpreter prohibition).
 * 2. Resolves sandbox policy via `ctx.sandboxPolicy.resolve({ session })`: under `read-only` or
 *    `workspace-write`, confines argv via `ctx.sandbox.confine` (fail-closed if sandbox unavailable);
 *    only spawns directly when policy is explicitly `danger-full-access`.
 * 3. `env` mode injects ONLY declared `env_names` for this child process; `file` mode writes a
 *    `0600` file inside a `0700` private temp directory (without trailing newline) and always
 *    unlinks + removes it in `finally`.
 * 4. Captures stdout/stderr purely in memory (64 KiB cap, NO spill files) and redacts all
 *    registered secrets before returning.
 *
 * Args:
 *   ctx: DSH Cordis context providing `subprocess` and optional `sandboxPolicy`/`sandbox`.
 *   input: Controlled execution parameters and resolved slot secret values.
 * Returns:
 *   Redacted execution outcome `{ exit_code, signal, timed_out, stdout, stderr, truncated }`.
 */
export async function runControlledCli(
  ctx: Context,
  input: ControlledCliRunInput,
): Promise<ControlledCliRunResult> {
  const { targetBinding, values, command, args, exec, redaction, activeTempDirs } = input;
  redaction.registerValues(Object.values(values));
  assertCliInvocationMatchesBinding(targetBinding, command, args);

  const cwd = resolveCliCwd(input.cwd, exec.agent?.session.header.cwd);
  const timeoutMs = Math.max(
    1_000,
    Math.min(MAX_CLI_TIMEOUT_MS, Math.trunc(input.timeoutMs ?? DEFAULT_CLI_TIMEOUT_MS)),
  );

  let tempDir: string | undefined;
  let tempFile: string | undefined;
  const childEnv: NodeJS.ProcessEnv = {};
  let effectiveArgs = [...args];

  try {
    if (targetBinding.delivery === 'env') {
      const declaredNames = targetBinding.env_names ?? [];
      if (declaredNames.length === 0) {
        throw new Error('CLI env delivery requires declared env_names on target_binding.');
      }
      const fieldEntries = Object.entries(values);
      if (declaredNames.length === 1 && fieldEntries.length === 1) {
        childEnv[declaredNames[0]!] = fieldEntries[0]![1];
      } else {
        for (const envName of declaredNames) {
          const matched = values[envName]
            ?? values[envName.toLowerCase()]
            ?? fieldEntries.find(([k]) => k.toLowerCase() === envName.toLowerCase())?.[1];
          if (matched === undefined) {
            throw new Error(`Missing credential field value for declared env variable "${envName}".`);
          }
          childEnv[envName] = matched;
        }
      }
    } else {
      const parentDir = buildTempCredentialParentDir();
      await mkdir(parentDir, { recursive: true, mode: 0o700 });
      tempDir = join(parentDir, `nano-cred-cli-${randomUUID()}`);
      await mkdir(tempDir, { mode: 0o700 });
      activeTempDirs.add(tempDir);
      if (process.platform === 'win32') {
        await protectWindowsPrivateDirectory(tempDir);
      } else {
        await chmod(tempDir, 0o700);
      }
      tempFile = join(tempDir, 'credential');
      const payload = serializeCredentialFilePayload(values);
      await writeFile(tempFile, payload, { encoding: 'utf8', mode: 0o600 });
      if (process.platform !== 'win32') {
        await chmod(tempFile, 0o600);
      }
      childEnv.NANO_CREDENTIAL_FILE = tempFile;
      const placeholder = `\${credential_file:${input.slotId}}`;
      effectiveArgs = effectiveArgs.map(arg => (arg.includes(placeholder) ? arg.split(placeholder).join(tempFile!) : arg));
    }

    const subprocess = ctx.get('subprocess');
    if (!subprocess) {
      throw new Error('Subprocess runtime service is unavailable.');
    }

    const preparedSpawn = await prepareControlledCliSpawn({
      command,
      args: effectiveArgs,
      childEnv,
    });
    let spawnArgv: string[] = preparedSpawn.argv;
    const spawnEnv: NodeJS.ProcessEnv = preparedSpawn.env;
    const sandboxPolicy = ctx.get('sandboxPolicy');
    if (!sandboxPolicy) {
      throw new Error(
        'Refusing unconfined CLI execution: sandboxPolicy service is unavailable in this runtime.',
      );
    }
    const resolvedPolicy = sandboxPolicy.resolve({ session: exec.agent?.session });
    if (resolvedPolicy.mode !== 'danger-full-access') {
      const sandbox = ctx.get('sandbox');
      if (!sandbox) {
        throw new Error(
          `Refusing unconfined CLI execution under sandbox mode "${resolvedPolicy.mode}": sandbox service is unavailable.`,
        );
      }
      const confined = await sandbox.confine(
        spawnArgv,
        {
          ...resolvedPolicy,
          mode: resolvedPolicy.mode,
        },
        exec.signal,
      );
      spawnArgv = confined.argv;
    }

    const timeoutController = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      timeoutController.abort(new Error(`Controlled CLI timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    const fusedSignal = AbortSignal.any([exec.signal, timeoutController.signal]);

    try {
      const handle = subprocess.spawn({
        argv: spawnArgv,
        cwd,
        env: spawnEnv,
        graceMs: GRACE_MS,
        signal: fusedSignal,
        stdio: {
          stdin: 'ignore',
          // Explicitly omit `spill` so raw stdout/stderr NEVER touch disk before redaction.
          stdout: { maxBytes: MAX_STREAM_BYTES },
          stderr: { maxBytes: MAX_STREAM_BYTES },
        },
      });
      const outcome = await handle.done;
      const stdoutRead = handle.collected.stdout?.readFrom(0);
      const stderrRead = handle.collected.stderr?.readFrom(0);
      return {
        exit_code: outcome.exitCode,
        signal: outcome.signal,
        timed_out: timedOut,
        stdout: sanitizeOutputText(stdoutRead?.text ?? '', redaction),
        stderr: sanitizeOutputText(stderrRead?.text ?? '', redaction),
        truncated: Boolean(stdoutRead?.lossy || stderrRead?.lossy),
      };
    } finally {
      clearTimeout(timer);
    }
  } finally {
    if (tempFile) {
      await rm(tempFile, { force: true }).catch(() => {});
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {});
      activeTempDirs.delete(tempDir);
    }
  }
}
