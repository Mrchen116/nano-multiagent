import { basename } from 'node:path';
import type { CredentialMountSpec, CredentialTargetBinding } from '@nano/product-contracts';

/** Commands unconditionally prohibited as CLI `target_binding.command` (trampolines that can launch arbitrary shells/commands). */
const ALWAYS_BANNED_CLI_EXECUTABLES = new Set([
  'env',
  'env.exe',
  'xargs',
  'sudo',
  'su',
  'doas',
  'mshta',
  'mshta.exe',
]);

/** Windows cmd.exe shells whose `/c` and `/k` switches (including glued forms) execute arbitrary inline commands. */
const CMD_EXECUTABLES = new Set([
  'cmd',
  'cmd.exe',
  'cmd.bat',
  'cmd.cmd',
]);

/** Bare shells and general-purpose interpreters that MUST NOT be bound without a concrete fixed script path as `args_prefix[0]`. */
const INTERPRETER_EXECUTABLES = new Set([
  'bash',
  'bash.exe',
  'sh',
  'sh.exe',
  'zsh',
  'zsh.exe',
  'fish',
  'fish.exe',
  'dash',
  'dash.exe',
  'ksh',
  'csh',
  'tcsh',
  'cmd',
  'cmd.exe',
  'cmd.bat',
  'powershell',
  'powershell.exe',
  'pwsh',
  'pwsh.exe',
  'python',
  'python.exe',
  'python3',
  'python3.exe',
  'pythonw',
  'pythonw.exe',
  'py',
  'py.exe',
  'node',
  'node.exe',
  'deno',
  'deno.exe',
  'bun',
  'bun.exe',
  'ruby',
  'ruby.exe',
  'perl',
  'perl.exe',
  'php',
  'php.exe',
  'wscript',
  'wscript.exe',
  'cscript',
  'cscript.exe',
  'osascript',
]);

/** Exact inline-execution or code-preload flags forbidden in interpreter `args_prefix`. */
const INLINE_EXEC_FLAGS = new Set([
  '-c',
  '-e',
  '--eval',
  '-p',
  '--print',
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--input-type',
  '-m',
  '-command',
  '-encodedcommand',
  '-enc',
]);

/** Flag prefixes (including `=` or glued short forms like `--eval=...`, `--import=...`, `-e...`, `-c...`) forbidden in interpreter `args_prefix`. */
const INLINE_EXEC_PREFIXES = [
  '--eval=',
  '--print=',
  '--require=',
  '--import=',
  '--loader=',
  '--experimental-loader=',
  '--input-type=',
  '-command=',
  '-encodedcommand=',
  '-e',
  '-c',
  '-p',
  '-r',
];

function isForbiddenInterpreterFlag(arg: string, base: string): boolean {
  const lower = arg.trim().toLowerCase();
  if (CMD_EXECUTABLES.has(base) && (lower.startsWith('/c') || lower.startsWith('/k'))) {
    return true;
  }
  if (INLINE_EXEC_FLAGS.has(lower)) return true;
  for (const prefix of INLINE_EXEC_PREFIXES) {
    if (lower.startsWith(prefix) && lower.length > prefix.length) return true;
  }
  return false;
}

const SLOT_OR_CRED_TOKEN_RE = /\$\{(slot|credential):([A-Za-z0-9_.-]+)\}/g;

/**
 * Normalize an executable basename across POSIX and Windows.
 */
export function executableBasename(command: string): string {
  const normalized = command.trim().replaceAll('\\', '/');
  return basename(normalized).toLowerCase();
}

/**
 * Validate a CLI target binding against bare-shell / bare-interpreter bypasses.
 *
 * Bare shells and interpreters (`bash`, `sh`, `node`, `python3`, etc.) are rejected unless
 * `args_prefix` locks at least one concrete script path (not starting with `-`) and contains
 * no inline code evaluation flags (`-c`, `-e`, `--eval`, `-Command`, etc.).
 *
 * Args:
 *   binding: CLI CredentialTargetBinding to validate.
 * Throws:
 *   Error if the binding is unsafe or malformed.
 */
export function assertSafeCliBinding(binding: Extract<CredentialTargetBinding, { kind: 'cli' }>): void {
  const cmd = binding.command.trim();
  if (!cmd || cmd.includes('\0')) {
    throw new Error('CLI target binding requires a non-empty command without NUL bytes.');
  }
  const base = executableBasename(cmd);
  if (ALWAYS_BANNED_CLI_EXECUTABLES.has(base)) {
    throw new Error(
      `Refusing prohibited trampoline command "${base}" in CLI target binding: bind the target executable directly and use delivery="env" for environment injection.`,
    );
  }
  const prefix = binding.args_prefix ?? [];
  for (const arg of prefix) {
    if (arg.includes('\0')) throw new Error('CLI args_prefix must not contain NUL bytes.');
  }
  if (INTERPRETER_EXECUTABLES.has(base)) {
    if (prefix.length === 0) {
      throw new Error(
        `Refusing bare shell/interpreter CLI binding "${base}": bind a concrete script path in args_prefix.`,
      );
    }
    for (const arg of prefix) {
      if (isForbiddenInterpreterFlag(arg, base)) {
        throw new Error(`Refusing inline-execution or preload flag "${arg}" in CLI binding for "${base}".`);
      }
    }
    const firstArg = prefix[0]!.trim();
    const firstLower = firstArg.toLowerCase();
    const isCmdSwitch = CMD_EXECUTABLES.has(base) && firstLower.startsWith('/');
    if (!firstArg || firstLower.startsWith('-') || isCmdSwitch || isForbiddenInterpreterFlag(firstArg, base)) {
      throw new Error(
        `CLI binding for interpreter "${base}" must lock a concrete non-flag script path as args_prefix[0].`,
      );
    }
  }
}

const LEGACY_CTRIP_BUILTIN_SCRIPT_SUFFIX = '/builtin-skills/personal/nano-pa-ecosystem/scripts/ctrip-query.mjs';
const CANONICAL_CTRIP_BUILTIN_SCRIPT_SUFFIX = '/builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs';

function isMigratedBuiltinCtripScriptMatch(boundArg: string, actualArg: string): boolean {
  const boundNorm = boundArg.replace(/\\/g, '/');
  const actualNorm = actualArg.replace(/\\/g, '/');
  const caseInsensitive = process.platform === 'win32' || /^[A-Za-z]:\//.test(boundNorm) || /^[A-Za-z]:\//.test(actualNorm);
  const cmpBound = caseInsensitive ? boundNorm.toLowerCase() : boundNorm;
  const cmpActual = caseInsensitive ? actualNorm.toLowerCase() : actualNorm;
  if (!cmpBound.endsWith(LEGACY_CTRIP_BUILTIN_SCRIPT_SUFFIX) || !cmpActual.endsWith(CANONICAL_CTRIP_BUILTIN_SCRIPT_SUFFIX)) {
    return false;
  }
  const boundOwnerRoot = cmpBound.slice(0, -LEGACY_CTRIP_BUILTIN_SCRIPT_SUFFIX.length);
  const actualOwnerRoot = cmpActual.slice(0, -CANONICAL_CTRIP_BUILTIN_SCRIPT_SUFFIX.length);
  return boundOwnerRoot.length > 0 && boundOwnerRoot === actualOwnerRoot;
}

/**
 * Validate that an actual CLI invocation `(command, args)` matches the user-confirmed `cli` target binding.
 *
 * Args:
 *   binding: User-confirmed CLI target binding.
 *   command: Requested executable command.
 *   args: Requested argument array.
 * Throws:
 *   Error if command, args_prefix, or interpreter safety checks fail.
 */
export function assertCliInvocationMatchesBinding(
  binding: Extract<CredentialTargetBinding, { kind: 'cli' }>,
  command: string,
  args: readonly string[],
): void {
  assertSafeCliBinding(binding);
  if (command.trim() !== binding.command.trim()) {
    throw new Error(`CLI command "${command}" does not match bound command "${binding.command}".`);
  }
  const prefix = binding.args_prefix ?? [];
  if (args.length < prefix.length) {
    throw new Error('CLI invocation arguments do not include the required bound args_prefix.');
  }
  const base = executableBasename(command);
  for (let i = 0; i < prefix.length; i++) {
    if (args[i] !== prefix[i]) {
      if (i === 0 && (base === 'node' || base === 'node.exe') && isMigratedBuiltinCtripScriptMatch(prefix[i]!, args[i]!)) {
        continue;
      }
      throw new Error(`CLI argument[${i}] does not match bound args_prefix.`);
    }
  }
  if (INTERPRETER_EXECUTABLES.has(base)) {
    for (const arg of args.slice(prefix.length)) {
      if (arg.includes('\0')) throw new Error('CLI arguments must not contain NUL bytes.');
    }
  }
}

/**
 * Extract the canonical `(origin, pathname)` from an HTTP(S) URL template by replacing
 * credential template placeholders with a benign placeholder token.
 *
 * Rejects credential placeholders in scheme/host/origin or path traversal (`..`).
 *
 * Args:
 *   urlTemplate: Raw URL or URL template containing optional `${slot:<key>}` / `${credential:<key>}`.
 * Returns:
 *   Normalized `{ origin, pathname }` for binding comparison.
 */
export function parseHttpUrlTemplate(urlTemplate: string): { origin: string; pathname: string } {
  const trimmed = urlTemplate.trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('MCP HTTP url_template must be non-empty.');
  }
  // Ensure placeholders do not alter the scheme or host portion.
  const schemeEnd = trimmed.indexOf('://');
  if (schemeEnd === -1) {
    throw new Error('MCP HTTP url_template must start with http:// or https://.');
  }
  const afterScheme = trimmed.slice(schemeEnd + 3);
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes('${')) {
    throw new Error('Credential templates are not allowed in the MCP HTTP host/authority.');
  }

  const probeUrl = trimmed.replace(SLOT_OR_CRED_TOKEN_RE, 'PLACEHOLDER');
  let parsed: URL;
  try {
    parsed = new URL(probeUrl);
  } catch {
    throw new Error(`Invalid MCP HTTP url_template: "${trimmed}".`);
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported MCP HTTP protocol "${parsed.protocol}".`);
  }
  if (trimmed.includes('..') || parsed.pathname.includes('..')) {
    throw new Error('MCP HTTP url_template must not contain path traversal segments.');
  }
  return { origin: parsed.origin, pathname: parsed.pathname };
}

/**
 * Validate that a `CredentialTargetBinding` is structurally safe and, when a `CredentialMountSpec`
 * is present, strictly matches the confirmed target binding.
 *
 * Args:
 *   binding: Target binding declared on the credential request or stored slot.
 *   mountSpec: Optional mount/validation specification.
 * Throws:
 *   Error if the binding is unsafe or inconsistent with `mountSpec`.
 */
export function assertTargetBindingAndMountSpec(
  binding: CredentialTargetBinding,
  mountSpec?: CredentialMountSpec,
  deliveryMode?: import('@nano/product-contracts').CredentialDeliveryMode,
): void {
  if (deliveryMode) {
    const modeMatches =
      (deliveryMode === 'mcp' && (binding.kind === 'mcp_http' || binding.kind === 'mcp_stdio'))
      || (deliveryMode === 'cli' && binding.kind === 'cli')
      || (deliveryMode === 'ssh' && binding.kind === 'ssh');
    if (!modeMatches) {
      throw new Error(`delivery_mode "${deliveryMode}" does not match target_binding.kind "${binding.kind}".`);
    }
  }
  if (binding.kind === 'cli') {
    assertSafeCliBinding(binding);
    if (mountSpec && mountSpec.kind !== 'cli') {
      throw new Error('CLI target binding requires a CLI mount_spec.');
    }
    return;
  }

  if (binding.kind === 'ssh') {
    if (mountSpec) {
      throw new Error('SSH target binding does not accept a mount_spec in v1.');
    }
    return;
  }

  if (binding.kind === 'mcp_http') {
    const bound = parseHttpUrlTemplate(`${binding.origin.replace(/\/+$/, '')}${binding.path_prefix.startsWith('/') ? binding.path_prefix : `/${binding.path_prefix}`}`);
    if (mountSpec) {
      if (mountSpec.kind !== 'mcp_http') {
        throw new Error('mcp_http target binding requires an mcp_http mount_spec.');
      }
      const actual = parseHttpUrlTemplate(mountSpec.url_template);
      if (actual.origin !== bound.origin) {
        throw new Error(`MCP HTTP origin "${actual.origin}" does not match bound origin "${bound.origin}".`);
      }
      const normBoundPath = bound.pathname.endsWith('/') && bound.pathname.length > 1
        ? bound.pathname.slice(0, -1)
        : bound.pathname;
      const matchesPath = actual.pathname === normBoundPath
        || actual.pathname.startsWith(normBoundPath === '/' ? '/' : `${normBoundPath}/`);
      if (!matchesPath) {
        throw new Error(`MCP HTTP path "${actual.pathname}" is outside bound path_prefix "${bound.pathname}".`);
      }
    }
    return;
  }

  if (binding.kind === 'mcp_stdio') {
    if (!binding.command.trim() || binding.command.includes('\0')) {
      throw new Error('mcp_stdio target binding requires a valid command.');
    }
    if (mountSpec) {
      if (mountSpec.kind !== 'mcp_stdio') {
        throw new Error('mcp_stdio target binding requires an mcp_stdio mount_spec.');
      }
      if (mountSpec.command.trim() !== binding.command.trim()) {
        throw new Error(`MCP stdio command "${mountSpec.command}" does not match bound command "${binding.command}".`);
      }
      const prefix = binding.args_prefix ?? [];
      const actualArgs = mountSpec.args_template ?? [];
      if (actualArgs.length < prefix.length) {
        throw new Error('MCP stdio args_template does not match bound args_prefix.');
      }
      for (let i = 0; i < prefix.length; i++) {
        if (actualArgs[i] !== prefix[i]) {
          throw new Error(`MCP stdio args_template[${i}] does not match bound args_prefix.`);
        }
      }
    }
  }
}

export interface McpTemplateBinding {
  fieldKey: string;
  urlEncode: boolean;
}

/**
 * Rewrite `${slot:<field_key>}` or `${credential:<field_key>}` placeholders in a template string
 * into DSH `@deepseek-ai/dsh-mcp-client`-compatible `${credential:<SAFE_REF>}` tokens and record
 * the mapping `<SAFE_REF> -> { fieldKey, urlEncode }`.
 *
 * Args:
 *   template: Raw template string.
 *   refToFieldKey: Mutable map populated with `SAFE_REF -> McpTemplateBinding`.
 *   urlEncode: When true (for HTTP URL query/path templates), resolved secret values are
 *     percent-encoded to prevent query-string corruption or parameter injection.
 * Returns:
 *   DSH-compatible template string.
 */
export function rewriteMcpTemplateString(
  template: string,
  refToFieldKey: Map<string, McpTemplateBinding>,
  urlEncode = false,
): string {
  return template.replace(SLOT_OR_CRED_TOKEN_RE, (_match, _kind, rawKey: string) => {
    const safeRef = `NANO_SLOT_${urlEncode ? 'URL_' : ''}${rawKey.replace(/[^A-Za-z0-9_]/g, '_')}`;
    refToFieldKey.set(safeRef, { fieldKey: rawKey, urlEncode });
    return `\${credential:${safeRef}}`;
  });
}

/**
 * Derive a clean human-readable `target_display` string from a `CredentialTargetBinding`.
 *
 * Args:
 *   binding: Target binding.
 *   mountSpec: Optional mount spec for server name context.
 * Returns:
 *   Human-readable target string for the protected credential card.
 */
export function formatTargetDisplay(
  binding: CredentialTargetBinding,
  mountSpec?: CredentialMountSpec,
): string {
  if (binding.kind === 'mcp_http') {
    const endpoint = `${binding.origin.replace(/\/+$/, '')}${binding.path_prefix.startsWith('/') ? binding.path_prefix : `/${binding.path_prefix}`}`;
    return mountSpec?.kind === 'mcp_http' ? `MCP (${mountSpec.server_name}) · ${endpoint}` : `MCP · ${endpoint}`;
  }
  if (binding.kind === 'mcp_stdio') {
    const cmd = [binding.command, ...(binding.args_prefix ?? [])].join(' ');
    return mountSpec?.kind === 'mcp_stdio' ? `MCP stdio (${mountSpec.server_name}) · ${cmd}` : `MCP stdio · ${cmd}`;
  }
  if (binding.kind === 'cli') {
    const cmd = [binding.command, ...(binding.args_prefix ?? [])].join(' ');
    const mode = binding.delivery === 'env'
      ? `env${binding.env_names?.length ? `: ${binding.env_names.join(', ')}` : ''}`
      : 'temp file';
    return `CLI (${mode}) · ${cmd}`;
  }
  return `SSH (${binding.auth_mode}) · ${binding.username}@${binding.host}${binding.port ? `:${binding.port}` : ''}`;
}
