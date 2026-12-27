import { readFileSync, statSync, type Stats } from 'node:fs';
import { posix, win32 } from 'node:path';

const DISABLE_FLAG = 'NANO_DISABLE_CMD_SHIM_RESOLUTION';
const MAX_SHIM_BYTES = 64 * 1024;
const PARSE_CACHE_LIMIT = 256;
const NODE_CACHE_LIMIT = 256;

// `%dp0%` is ONLY valid in templates that execute `:find_dp0` (`SET dp0=%~dp0`);
// templates without `:find_dp0` must strictly use `%~dp0`.
const DP0_WITH_FIND = String.raw`(?:%~dp0|%dp0%)\\?`;
const DP0_TILDE_ONLY = String.raw`%~dp0\\?`;
const dp0NodeExe = (dp0: string): string => `"${dp0}node\\.exe"`;
const dp0Path = (dp0: string, group: string): string => `"${dp0}(?<${group}>[^"\\r\\n]+)"`;

const ECHO_OFF = String.raw`@echo off\n`;
const FIND_DP0 = String.raw`GOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n`;
const NODE_PATH_BLOCK = String.raw`(?:@IF NOT DEFINED NODE_PATH \(\n@SET "NODE_PATH=(?<nodePath>[^"\r\n]*)"\n\) ELSE \(\n@SET "NODE_PATH=(?<nodePathElse>[^"\r\n]*)"\n\)\n)?`;
const PATHEXT_STRIP = String.raw`SET PATHEXT=%PATHEXT:;\.JS;=;%`;

// Modern npm cmd-shim selects the interpreter through %_prog% after `:find_dp0`.
const NPM_PROG_NODE_SHIM = new RegExp(
  String.raw`^${ECHO_OFF}${FIND_DP0}IF EXIST ${dp0NodeExe(DP0_WITH_FIND)} \(\nSET "_prog=${DP0_WITH_FIND}node\.exe"\n\) ELSE \(\nSET "_prog=node"\n${PATHEXT_STRIP}\n\)\nendLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & "%_prog%" +${dp0Path(DP0_WITH_FIND, 'script')} +%\*$`,
  'i',
);

// Legacy npm and pnpm repeat the script path in both interpreter branches without `:find_dp0`.
const BRANCHED_NODE_SHIM = new RegExp(
  String.raw`^(?:@SETLOCAL\n)?${NODE_PATH_BLOCK}@?IF EXIST ${dp0NodeExe(DP0_TILDE_ONLY)} \(\n${dp0NodeExe(DP0_TILDE_ONLY)} +${dp0Path(DP0_TILDE_ONLY, 'script')} +%\*\n\) ELSE \(\n(?:@?SETLOCAL\n)?@?${PATHEXT_STRIP}\nnode +${dp0Path(DP0_TILDE_ONLY, 'scriptElse')} +%\*\n\)$`,
  'i',
);

// npm direct native-binary shims: `%dp0%` allowed only when `:find_dp0` ran.
const NPM_DIRECT_SHIM_WITH_FIND = new RegExp(
  String.raw`^${ECHO_OFF}${FIND_DP0}${dp0Path(DP0_WITH_FIND, 'target')} +%\*$`,
  'i',
);
const NPM_DIRECT_SHIM_PLAIN = new RegExp(
  String.raw`^${ECHO_OFF}${dp0Path(DP0_TILDE_ONLY, 'target')} +%\*$`,
  'i',
);

// pnpm native-executable shims may omit echo-off and never define `:find_dp0`.
const PNPM_DIRECT_SHIM = new RegExp(
  String.raw`^(?:@SETLOCAL\n)?@?${dp0Path(DP0_TILDE_ONLY, 'target')} +%\*$`,
  'i',
);

// Reject drive-relative paths, NTFS alternate data streams, and shell metacharacters.
const UNSAFE_SHIM_PATH = /[%^&|<>":\r\n\0]/;
const DIRECT_TARGET_EXTENSIONS = ['.exe', '.com'] as const;
const DEFAULT_PATHEXT = '.COM;.EXE;.BAT;.CMD;.VBS;.VBE;.JS;.JSE;.WSF;.WSH;.MSC';

export type ParsedWindowsCmdShim =
  | { kind: 'node'; script: string; nodePathPrefix?: string }
  | { kind: 'direct'; target: string };

export interface WindowsCmdShimResolution {
  program: string;
  prefixArgs: readonly string[];
  /** Literal NODE_PATH prefix declared by pnpm shims (safe to merge into isolated child envs). */
  nodePathPrefix?: string;
  /** Set only when the shim itself mutates the environment (e.g. pnpm's NODE_PATH prepend). */
  env?: NodeJS.ProcessEnv;
}

interface ParseCacheEntry {
  mtimeMs: number;
  size: number;
  parsed: ParsedWindowsCmdShim | null;
}

const parseCache = new Map<string, ParseCacheEntry>();
const nodeCache = new Map<string, string>();

function isPlainRelativePath(spelled: string): boolean {
  return (
    !UNSAFE_SHIM_PATH.test(spelled)
    && !win32.isAbsolute(spelled)
    && !posix.isAbsolute(spelled)
  );
}

function canonicalizeShim(contents: string): string {
  return contents
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .join('\n');
}

/** Parse a Windows `.cmd` file strictly against known npm/pnpm shim templates.
 *
 * Args:
 *   contents: UTF-8 text contents of a `.cmd` file.
 * Returns:
 *   Parsed relative target descriptor, or `null` for any non-standard or unsafe batch file.
 */
export function parseWindowsCmdShim(contents: string): ParsedWindowsCmdShim | null {
  const canonical = canonicalizeShim(contents);

  const prog = NPM_PROG_NODE_SHIM.exec(canonical)?.groups;
  if (prog?.script) {
    return isPlainRelativePath(prog.script) ? { kind: 'node', script: prog.script } : null;
  }

  const branched = BRANCHED_NODE_SHIM.exec(canonical)?.groups;
  if (branched?.script) {
    if (branched.script !== branched.scriptElse || !isPlainRelativePath(branched.script)) {
      return null;
    }
    const nodePath = branched.nodePath;
    if (nodePath === undefined) {
      return { kind: 'node', script: branched.script };
    }
    // Only reproduce a literal NODE_PATH prepend without variable expansion.
    if (
      /["\r\n\0%]/.test(nodePath)
      || branched.nodePathElse !== `${nodePath};%NODE_PATH%`
    ) {
      return null;
    }
    return { kind: 'node', script: branched.script, nodePathPrefix: nodePath };
  }

  for (const pattern of [NPM_DIRECT_SHIM_WITH_FIND, NPM_DIRECT_SHIM_PLAIN, PNPM_DIRECT_SHIM]) {
    const target = pattern.exec(canonical)?.groups?.target;
    if (target) {
      return isPlainRelativePath(target) ? { kind: 'direct', target } : null;
    }
  }
  return null;
}

function statFile(filePath: string): Stats | null {
  try {
    const stats = statSync(filePath);
    return stats.isFile() ? stats : null;
  } catch {
    return null;
  }
}

function readParsedShim(program: string): ParsedWindowsCmdShim | null {
  const stats = statFile(program);
  if (!stats || stats.size > MAX_SHIM_BYTES) {
    return null;
  }
  const cached = parseCache.get(program);
  if (cached && cached.mtimeMs === stats.mtimeMs && cached.size === stats.size) {
    return cached.parsed;
  }
  let contents: string;
  try {
    contents = readFileSync(program, 'utf8');
  } catch {
    return null;
  }
  const parsed = parseWindowsCmdShim(contents);
  if (parseCache.size >= PARSE_CACHE_LIMIT) {
    parseCache.clear();
  }
  parseCache.set(program, { mtimeMs: stats.mtimeMs, size: stats.size, parsed });
  return parsed;
}

/** Return the last defined case-insensitive key so `{ ...process.env, KEY: override }` honors overrides. */
function lastEnvKey(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const lower = name.toLowerCase();
  let match: string | undefined;
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === lower && env[key] !== undefined) {
      match = key;
    }
  }
  return match;
}

function isTruthyFlag(raw: string | undefined): boolean {
  if (!raw) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === '1' || normalized === 'true' || normalized === 'yes';
}

function isWindowsPathStyle(filePath: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(filePath) || filePath.startsWith('\\\\');
}

function resolveRelativeTarget(directory: string, relativePath: string, winStyle: boolean): string {
  if (winStyle) {
    return win32.resolve(directory, relativePath);
  }
  return posix.resolve(directory, relativePath.replace(/\\/g, '/'));
}

function joinDirFile(directory: string, leaf: string, winStyle: boolean): string {
  return winStyle ? win32.join(directory, leaf) : posix.join(directory, leaf);
}

function isAbsoluteInStyle(entry: string, winStyle: boolean): boolean {
  return winStyle ? win32.isAbsolute(entry) : posix.isAbsolute(entry);
}

function probeShimNode(
  directory: string,
  pathValue: string,
  pathExtValue: string,
  winStyle: boolean,
): string | null {
  const sibling = joinDirFile(directory, 'node.exe', winStyle);
  if (statFile(sibling)) {
    return sibling;
  }
  const extensions = pathExtValue
    .split(';')
    .map(ext => ext.trim().toLowerCase())
    .filter(ext => ext.startsWith('.'));
  const pathSep = winStyle ? ';' : pathValue.includes(';') ? ';' : ':';
  for (const rawEntry of pathValue.split(pathSep)) {
    const trimmed = rawEntry.trim().replace(/^"(.*)"$/, '$1');
    if (!trimmed || !isAbsoluteInStyle(trimmed, winStyle)) {
      continue;
    }
    // Preserve cmd.exe PATHEXT precedence: if node.com or node.cmd outranks node.exe,
    // stop and fall back to cmd.exe instead of invoking a different binary.
    for (const extension of extensions) {
      const candidate = joinDirFile(trimmed, `node${extension}`, winStyle);
      if (!statFile(candidate)) {
        continue;
      }
      return extension === '.exe' ? candidate : null;
    }
  }
  return null;
}

function resolveShimNode(directory: string, env: NodeJS.ProcessEnv, winStyle: boolean): string | null {
  const pathKey = lastEnvKey(env, 'PATH');
  const pathValue = (pathKey ? env[pathKey] : undefined) ?? '';
  const pathExtKey = lastEnvKey(env, 'PATHEXT');
  const pathExtValue = (pathExtKey ? env[pathExtKey] : undefined) || DEFAULT_PATHEXT;
  const key = `${winStyle ? 'w' : 'p'}\n${directory}\n${pathValue}\n${pathExtValue}`;
  const cached = nodeCache.get(key);
  if (cached !== undefined) {
    if (statFile(cached)) {
      return cached;
    }
    nodeCache.delete(key);
  }
  const resolved = probeShimNode(directory, pathValue, pathExtValue, winStyle);
  // Only cache verified positive hits so late Node installs or removed shadowing shims recover immediately.
  if (resolved !== null) {
    if (nodeCache.size >= NODE_CACHE_LIMIT) {
      nodeCache.clear();
    }
    nodeCache.set(key, resolved);
  }
  return resolved;
}

function withNodePath(env: NodeJS.ProcessEnv, prefix: string): NodeJS.ProcessEnv {
  const winningKey = lastEnvKey(env, 'NODE_PATH');
  const existing = winningKey ? env[winningKey] : undefined;
  const next: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) {
    if (k.toLowerCase() === 'node_path') continue;
    next[k] = v;
  }
  next[winningKey ?? 'NODE_PATH'] = existing ? `${prefix};${existing}` : prefix;
  return next;
}

/** Resolve a verified Windows npm/pnpm `.cmd` shim directly to its interpreter or executable.
 *
 * Returns `null` for unknown `.cmd` scripts, missing targets, or when explicitly disabled,
 * so callers fall back to `buildSafeWindowsBatchSpawn`.
 *
 * Args:
 *   program: Absolute path to a `.cmd` file.
 *   env: Effective child environment used for PATH/PATHEXT lookup and NODE_PATH mutation.
 * Returns:
 *   Direct spawn resolution (`program`, `prefixArgs`, optional `env`), or `null` to keep `cmd.exe`.
 */
export function resolveWindowsCmdShim(
  program: string,
  env: NodeJS.ProcessEnv,
): WindowsCmdShimResolution | null {
  if (!/\.cmd$/i.test(program)) {
    return null;
  }
  const disableKey = lastEnvKey(env, DISABLE_FLAG);
  if (disableKey && isTruthyFlag(env[disableKey])) {
    return null;
  }
  const winStyle = isWindowsPathStyle(program);
  if (!isAbsoluteInStyle(program, winStyle)) {
    return null;
  }
  const parsed = readParsedShim(program);
  if (!parsed) {
    return null;
  }
  const directory = winStyle ? win32.dirname(program) : posix.dirname(program);

  if (parsed.kind === 'direct') {
    const target = resolveRelativeTarget(directory, parsed.target, winStyle);
    const lower = target.toLowerCase();
    if (!DIRECT_TARGET_EXTENSIONS.some(ext => lower.endsWith(ext))) {
      return null;
    }
    return statFile(target) ? { program: target, prefixArgs: [] } : null;
  }

  const script = resolveRelativeTarget(directory, parsed.script, winStyle);
  if (!statFile(script)) {
    return null;
  }
  const nodeExe = resolveShimNode(directory, env, winStyle);
  if (!nodeExe) {
    return null;
  }
  return {
    program: nodeExe,
    prefixArgs: [script],
    ...(parsed.nodePathPrefix
      ? { nodePathPrefix: parsed.nodePathPrefix, env: withNodePath(env, parsed.nodePathPrefix) }
      : {}),
  };
}

/** Reset internal shim parse and interpreter caches (for deterministic unit tests). */
export function resetWindowsCmdShimCacheForTests(): void {
  parseCache.clear();
  nodeCache.clear();
}
