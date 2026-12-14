import { tmpdir } from 'node:os';
import { isCustomAcpWorkerRuntime, type CliAuthStatus, type ExternalCliMainRuntime } from '@nano/product-contracts';
import { spawnWindowsSafe } from './cli-process.js';
import { terminateRuntimeTree } from './process-tree.js';

export const DEFAULT_CLI_AUTH_PROBE_TIMEOUT_MS = 5_000;

export interface CliAuthProbeOutcome {
  auth_status: CliAuthStatus;
  detail: string;
  checked_at: string;
}

const NATIVE_SUBAGENT_TOOL_NAMES = new Set([
  'agent',
  'task',
  'subagent',
  'invoke_subagent',
  'define_subagent',
  'spawn_agent',
  'spawn_subagent',
  'dispatch_agent',
]);

/**
 * Determine whether a tool name represents an external CLI's native subagent mechanism.
 *
 * Args:
 *   toolName: Tool name reported by the external CLI permission or tool-call hook.
 * Returns:
 *   True when the tool invokes a native subagent instead of Nano's `delegate_worker`.
 */
export function isNativeSubagentToolName(toolName: string | undefined): boolean {
  if (!toolName) return false;
  const normalized = toolName.trim().toLowerCase();
  if (!normalized || normalized.startsWith('mcp__') || normalized.startsWith('mcp_')) return false;
  return NATIVE_SUBAGENT_TOOL_NAMES.has(normalized);
}

interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  error?: Error;
}

function runAuthCommand(
  executable: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<ExecResult> {
  return new Promise<ExecResult>(resolve => {
    let settled = false;
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    signal?.throwIfAborted();
    const proc = spawnWindowsSafe(executable, args, {
      cwd: tmpdir(),
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32',
    });

    const finish = (result: ExecResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      resolve(result);
    };

    const cancel = () => {
      timedOut = true;
      if (proc.pid && proc.exitCode === null && proc.signalCode === null) void terminateRuntimeTree(proc.pid).catch(() => {});
      finish({ code: null, stdout, stderr, timedOut: true });
    };
    signal?.addEventListener('abort', cancel, {once: true});
    const timer = setTimeout(cancel, timeoutMs);
    timer.unref();

    proc.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
      if (stdout.length < 16_384) stdout += chunk;
    });
    proc.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
      if (stderr.length < 8_192) stderr += chunk;
    });

    proc.once('error', error => {
      finish({ code: null, stdout, stderr, timedOut, error });
    });
    proc.once('close', code => {
      finish({ code, stdout, stderr, timedOut });
    });
  });
}

function parseClaudeAuthJson(rawStdout: string, nowMs: number): CliAuthProbeOutcome | null {
  const trimmed = rawStdout.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    // Handle leading log noise before JSON object if present.
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.loggedIn !== 'boolean') return null;
  const checkedAt = new Date(nowMs).toISOString();
  if (!record.loggedIn) {
    return {
      auth_status: 'unauthenticated',
      detail: 'Claude Code CLI is not logged in',
      checked_at: checkedAt,
    };
  }
  if (typeof record.loginExpiresAt === 'string' && record.loginExpiresAt.trim()) {
    const expiresMs = Date.parse(record.loginExpiresAt);
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      return {
        auth_status: 'unauthenticated',
        detail: 'Claude Code CLI login session has expired',
        checked_at: checkedAt,
      };
    }
  }
  return {
    auth_status: 'authenticated',
    detail: 'Claude Code CLI is signed in',
    checked_at: checkedAt,
  };
}

/**
 * Probe zero-token login readiness for an installed external CLI (`codex`, `claude`, or `antigravity`).
 *
 * Verified native commands:
 * - `codex`: `codex login status` (exit 0 => authenticated, non-zero => unauthenticated)
 * - `claude`: `claude auth status` (JSON `loggedIn === true` and unexpired `loginExpiresAt`)
 * - `antigravity`: `agy login --status` (exit 0 => authenticated, exit 1 => unauthenticated)
 *
 * Args:
 *   runtime: External CLI runtime identifier.
 *   executable: Resolved binary path on this host.
 *   env: Native environment dictionary for probing.
 *   timeoutMs: Probe timeout in milliseconds (defaults to 5000ms).
 *   now: Optional clock source for deterministic expiration tests.
 *   signal: Cancels the owned probe tree when its host shuts down.
 * Returns:
 *   Structured `CliAuthProbeOutcome` with `auth_status`, `detail`, and `checked_at`.
 */
export async function probeCliAuthStatus(
  runtime: ExternalCliMainRuntime,
  executable: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = DEFAULT_CLI_AUTH_PROBE_TIMEOUT_MS,
  now: () => Date = () => new Date(),
  signal?: AbortSignal,
): Promise<CliAuthProbeOutcome> {
  const nowMs = now().getTime();
  const checkedAt = new Date(nowMs).toISOString();

  if (runtime === 'codex') {
    const res = await runAuthCommand(executable, ['login', 'status'], env, timeoutMs, signal);
    if (res.timedOut || res.error) {
      return {
        auth_status: 'unknown',
        detail: res.timedOut ? 'Codex auth probe timed out' : res.error?.message || 'Codex auth probe failed',
        checked_at: checkedAt,
      };
    }
    if (res.code === 0) {
      return {
        auth_status: 'authenticated',
        detail: res.stdout.trim() || 'Codex CLI is signed in',
        checked_at: checkedAt,
      };
    }
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    if (/unknown command|unrecognized subcommand|invalid subcommand/i.test(combined)) {
      return {
        auth_status: 'unknown',
        detail: combined || 'Codex CLI version does not support login status',
        checked_at: checkedAt,
      };
    }
    return {
      auth_status: 'unauthenticated',
      detail: combined || 'Codex CLI is not logged in',
      checked_at: checkedAt,
    };
  }

  if (runtime === 'claude') {
    const res = await runAuthCommand(executable, ['auth', 'status'], env, timeoutMs, signal);
    if (res.timedOut || res.error) {
      return {
        auth_status: 'unknown',
        detail: res.timedOut ? 'Claude auth probe timed out' : res.error?.message || 'Claude auth probe failed',
        checked_at: checkedAt,
      };
    }
    const parsed = parseClaudeAuthJson(res.stdout, nowMs);
    if (parsed) return parsed;
    const combined = `${res.stdout}\n${res.stderr}`.trim();
    if (/not logged in|please run \/login|unauthenticated/i.test(combined)) {
      return {
        auth_status: 'unauthenticated',
        detail: combined,
        checked_at: checkedAt,
      };
    }
    return {
      auth_status: 'unknown',
      detail: combined || 'Unable to parse Claude auth status',
      checked_at: checkedAt,
    };
  }

  if (isCustomAcpWorkerRuntime(runtime)) {
    return {
      auth_status: 'unknown',
      detail: 'Custom ACP v1 auth readiness is determined by the ACP v1 handshake probe.',
      checked_at: checkedAt,
    };
  }

  // Antigravity (`agy login --status`)
  const res = await runAuthCommand(executable, ['login', '--status'], env, timeoutMs, signal);
  if (res.timedOut || res.error) {
    return {
      auth_status: 'unknown',
      detail: res.timedOut ? 'Antigravity auth probe timed out' : res.error?.message || 'Antigravity auth probe failed',
      checked_at: checkedAt,
    };
  }
  if (res.code === 0) {
    return {
      auth_status: 'authenticated',
      detail: res.stdout.trim() || 'Antigravity CLI is signed in',
      checked_at: checkedAt,
    };
  }
  if (res.code === 1) {
    return {
      auth_status: 'unauthenticated',
      detail: `${res.stdout}\n${res.stderr}`.trim() || 'Antigravity CLI is not signed in',
      checked_at: checkedAt,
    };
  }
  return {
    auth_status: 'unknown',
    detail: `${res.stdout}\n${res.stderr}`.trim() || `Antigravity auth probe exited with code ${res.code}`,
    checked_at: checkedAt,
  };
}
