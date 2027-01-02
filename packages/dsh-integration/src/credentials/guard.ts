import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, normalize, posix, resolve, sep, win32 } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';

const FILE_PATH_TOOLS = new Set([
  'read',
  'read_image',
  'write',
  'edit',
  'apply_patch',
  'glob',
  'grep',
]);

const ATTACHMENT_TOOLS = new Set(['send_message', 'send_user_message']);
const CREDENTIALS_BASENAME_RE = /^\.credentials\.yaml(?:[.\-~].*)?$/i;
const ACP_SECRETS_BASENAME_RE = /^acp-worker-secrets\.json(?:[.\-~].*)?$/i;

export interface CredentialGuardOptions {
  /** Shared node DSH root containing ordinary `.credentials.yaml` and per-PA `.credentials.yaml`. */
  nodeDshHome?: string;
  /** Current partition's own DSH home. */
  partitionHome?: string;
  /** Node-owned HostCredentialVault directory (`<nodeStateDir>/credentials/`). */
  nodeCredentialsDir?: string;
  /** Exact node channel private key file path (`join(dirname(configPath), 'channel-credentials-v1.pem')`). */
  channelKeyPath?: string;
  /** Exact host-managed custom ACP worker secrets file path (`join(ownerRoot, 'acp-worker-secrets.json')`). */
  acpWorkerSecretsPath?: string;
  /** Dynamic list of temporary CLI credential directories currently active in this process. */
  getActiveTempCredentialDirs?: () => readonly string[];
  /** Optional platform override for cross-platform unit tests. */
  platform?: NodeJS.Platform;
  /** Optional home directory override for unit tests. */
  homeDir?: string;
}

/**
 * Expand `~` and resolve symlinks through the nearest existing ancestor so that
 * macOS `/var` -> `/private/var` and non-existent `.tmp`/`.lock` siblings normalize reliably.
 *
 * Args:
 *   rawPath: Candidate filesystem path.
 *   baseDir: Session working directory used to resolve relative paths.
 *   options: Optional platform and homeDir overrides.
 * Returns:
 *   Canonical normalized absolute path string.
 */
export function canonicalizeGuardPath(
  rawPath: string,
  baseDir: string,
  options: { platform?: NodeJS.Platform; homeDir?: string } = {},
): string {
  const platform = options.platform ?? process.platform;
  const home = options.homeDir ?? homedir();
  let expanded = rawPath.trim();
  if (expanded === '~') {
    expanded = home;
  } else if (expanded.startsWith('~/') || expanded.startsWith('~\\')) {
    expanded = join(home, expanded.slice(2));
  }
  // Use `resolve(baseDir, expanded)` rather than `isAbsolute(expanded) ? normalize(expanded) : ...`
  // because on Windows `isAbsolute('/foo')` is true for drive-relative paths; `resolve` anchors
  // them to `baseDir`'s drive instead of `process.cwd()`'s drive.
  const isWin = platform === 'win32';
  const hasWindowsRoot = /^[A-Za-z]:[/\\]/.test(baseDir) || /^\\\\[^\\]/.test(baseDir);
  const abs = isWin && hasWindowsRoot
    ? win32.resolve(baseDir, expanded)
    : (isWin ? resolve(baseDir, expanded) : posix.resolve(baseDir, expanded));
  const resolved = hasWindowsRoot && process.platform !== 'win32'
    ? abs
    : resolveWithExistingAncestor(abs);
  const normalized = isWin && hasWindowsRoot ? win32.normalize(resolved) : normalize(resolved);
  return isWin ? normalized.toLowerCase() : normalized;
}

function resolveWithExistingAncestor(target: string): string {
  const trailing: string[] = [];
  let cursor = target;
  while (true) {
    try {
      // Use realpathSync.native so Windows 8.3 short paths (e.g. ADMINI~1 / CREDEN~1.YAM)
      // expand canonically before matching protected credential targets.
      const real = realpathSync.native(cursor);
      return trailing.length ? join(real, ...trailing.reverse()) : real;
    } catch {
      const parent = dirname(cursor);
      if (parent === cursor) return target;
      trailing.push(cursor.slice(parent.length).replace(/^[/\\]+/, ''));
      cursor = parent;
    }
  }
}

function isSameOrChild(candidate: string, parentDir: string, platform: NodeJS.Platform): boolean {
  const cleanParent = parentDir.replace(/[/\\]+$/, '');
  if (candidate === cleanParent) return true;
  const prefix = platform === 'win32' ? `${cleanParent}\\` : `${cleanParent}${sep}`;
  if (candidate.startsWith(prefix)) return true;
  return candidate.startsWith(`${cleanParent}/`);
}

function extractPatchPaths(patchText: string): string[] {
  const found: string[] = [];
  for (const line of patchText.split(/\r?\n/)) {
    const match = /^\*\*\*\s+(?:Update|Add|Delete|Move to)\s+File:\s+(.+)$/.exec(line.trim());
    if (match?.[1]) found.push(match[1].trim());
  }
  return found;
}

function extractCandidatePaths(exec: ToolExecution): { paths: string[]; isSearchTool: boolean; pattern?: string } {
  const args = (exec.arguments && typeof exec.arguments === 'object' ? exec.arguments : {}) as Record<string, unknown>;
  const paths: string[] = [];
  if (FILE_PATH_TOOLS.has(exec.name)) {
    for (const key of ['path', 'file_path', 'filePath', 'target', 'directory', 'dir', 'cwd']) {
      if (typeof args[key] === 'string' && args[key].trim()) {
        paths.push(args[key].trim());
      }
    }
    if (Array.isArray(args.paths)) {
      for (const item of args.paths) {
        if (typeof item === 'string' && item.trim()) paths.push(item.trim());
      }
    }
    if (exec.name === 'apply_patch' && typeof args.patch === 'string') {
      paths.push(...extractPatchPaths(args.patch));
    }
    if (exec.name === 'apply_patch' && typeof args.input === 'string') {
      paths.push(...extractPatchPaths(args.input));
    }
    const pattern = typeof args.pattern === 'string' ? args.pattern : typeof args.glob === 'string' ? args.glob : undefined;
    if (pattern && (pattern.includes('.credentials') || pattern.includes('channel-credentials'))) {
      paths.push(pattern);
    }
    return { paths, isSearchTool: exec.name === 'glob' || exec.name === 'grep', pattern };
  }
  if (ATTACHMENT_TOOLS.has(exec.name)) {
    for (const key of ['local_files', 'local_images']) {
      const value = args[key];
      if (Array.isArray(value)) {
        for (const item of value) {
          if (typeof item === 'string' && item.trim()) paths.push(item.trim());
        }
      }
    }
  }
  return { paths, isSearchTool: false };
}

/**
 * Evaluate whether a candidate path targets any Layer 1 protected credential file
 * across all partitions on the node, the node channel private key, or active CLI temp credential dirs.
 *
 * Args:
 *   candidatePath: Path argument from a tool call.
 *   baseDir: Session working directory.
 *   options: Guard configuration roots.
 *   isSearchTool: Whether the tool is a directory-scanning search tool (`glob` / `grep`).
 * Returns:
 *   Denial reason string when blocked, or `undefined` when permitted.
 */
export function isProtectedCredentialTarget(
  candidatePath: string,
  baseDir: string,
  options: CredentialGuardOptions,
  isSearchTool = false,
): string | undefined {
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? homedir();
  const canonical = canonicalizeGuardPath(candidatePath, baseDir, { platform, homeDir });

  // 1. Protect all `.credentials.yaml*` files under nodeDshHome and partitionHome.
  const dshRoots = [options.nodeDshHome, options.partitionHome]
    .filter((item): item is string => Boolean(item))
    .map(root => canonicalizeGuardPath(root, baseDir, { platform, homeDir }));

  const base = basename(canonical);
  if (CREDENTIALS_BASENAME_RE.test(base)) {
    for (const root of dshRoots) {
      if (isSameOrChild(canonical, root, platform)) {
        return 'Access to host-managed credential store (.credentials.yaml) is blocked. Use external_credential instead.';
      }
    }
  }

  // Block directory-wide search directly over DSH home roots that would expose `.credentials.yaml`.
  if (isSearchTool) {
    for (const root of dshRoots) {
      if (isSameOrChild(root, canonical, platform) || canonical === root) {
        return 'Searching across host-managed DSH credential directories is blocked.';
      }
    }
  }

  // 2. Protect the node-authoritative HostCredentialVault directory (`vault.key`, `*.enc.json`, `grants.sqlite3`).
  if (options.nodeCredentialsDir) {
    const vaultCanonical = canonicalizeGuardPath(options.nodeCredentialsDir, baseDir, { platform, homeDir });
    if (
      isSameOrChild(canonical, vaultCanonical, platform) ||
      (isSearchTool && isSameOrChild(vaultCanonical, canonical, platform))
    ) {
      return 'Access to node host credential vault directory is blocked. Use external_credential instead.';
    }
  }

  // 3. Protect the node X25519 channel private key.
  if (options.channelKeyPath) {
    const keyCanonical = canonicalizeGuardPath(options.channelKeyPath, baseDir, { platform, homeDir });
    if (canonical === keyCanonical || (isSearchTool && isSameOrChild(keyCanonical, canonical, platform))) {
      return 'Access to the node credential private key (channel-credentials-v1.pem) is blocked.';
    }
  }

  // 2b. Protect the node-managed local custom ACP worker secrets store (`acp-worker-secrets.json*`).
  if (options.acpWorkerSecretsPath) {
    const secretsCanonical = canonicalizeGuardPath(options.acpWorkerSecretsPath, baseDir, { platform, homeDir });
    const secretsDir = dirname(secretsCanonical);
    if (
      canonical === secretsCanonical ||
      (ACP_SECRETS_BASENAME_RE.test(base) && isSameOrChild(canonical, secretsDir, platform)) ||
      (isSearchTool && isSameOrChild(secretsCanonical, canonical, platform))
    ) {
      return 'Access to host-managed custom ACP worker secrets (acp-worker-secrets.json) is blocked.';
    }
  }

  // 3. Protect active ephemeral CLI credential directories.
  for (const tempDir of options.getActiveTempCredentialDirs?.() ?? []) {
    if (!tempDir) continue;
    const tempCanonical = canonicalizeGuardPath(tempDir, baseDir, { platform, homeDir });
    if (isSameOrChild(canonical, tempCanonical, platform) || (isSearchTool && isSameOrChild(tempCanonical, canonical, platform))) {
      return 'Access to ephemeral host-managed CLI credential files is blocked.';
    }
  }

  return undefined;
}

/**
 * Install a monotonic `ctx.tools.guard(...)` protecting host credential stores, node private key,
 * and active temporary CLI credential directories across file and attachment tools.
 *
 * Args:
 *   ctx: Root DSH Cordis context.
 *   options: Guard root configuration.
 * Returns:
 *   Disposer function from `ctx.tools.guard`.
 */
export function installCredentialFileGuard(ctx: Context, options: CredentialGuardOptions): () => void {
  return ctx.tools.guard((exec: Readonly<ToolExecution>) => {
    const { paths, isSearchTool } = extractCandidatePaths(exec);
    if (!paths.length) return undefined;
    const baseDir = exec.agent?.session.header.cwd || process.cwd();
    for (const candidate of paths) {
      const reason = isProtectedCredentialTarget(candidate, baseDir, options, isSearchTool);
      if (reason) {
        return {
          reason,
          info: {
            name: 'CredentialGuardDenied',
            code: 'protected_credential_path',
          },
        };
      }
    }
    return undefined;
  });
}
