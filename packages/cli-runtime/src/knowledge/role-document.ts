import { createHash } from 'node:crypto';
import { dirname, join, win32 } from 'node:path';
import type { DocumentFileSystem } from './atomic-write.js';

export const roleLimit = 2000;
const rolePlaceholder = '# Role agreement pending\n\nActively ask the user to clarify your long-term responsibilities, goals and any relevant division of work. Keep asking at suitable interactions until the user confirms the wording.\n';
export const rolePath = (agentHome: string) => join(agentHome, 'ROLE.md');

export type RoleView = { content: string; version: string | null };
export type RoleError = { error: 'role_conflict' | 'role_unavailable' | 'role_too_long' };
export type RoleResult = RoleView | RoleError;

const visibleRole = (content: string) => {
  if (content.length > roleLimit) return content;
  const trimmed = content.trim();
  return !trimmed || trimmed === rolePlaceholder.trim() ? '' : content;
};
const token = (path: string, version: string) => createHash('sha256').update(path).update('\0').update(version).digest('hex');
const conflicted = (error: unknown) => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && (code === 'FS_STALE_VERSION' || code === 'FS_NOT_OBSERVED');
};

/**
 * Compare a resolved/realpath filesystem path against an expected path using target-OS case semantics.
 *
 * Callers must still verify `lstat` non-symlink types so symbolic links and junctions are rejected,
 * while harmless Windows drive-letter or directory case differences (`c:\Users` vs `C:\Users`) match.
 *
 * Args:
 *   actual: Canonical or resolved filesystem path returned by `realpath` / `fs.resolve`.
 *   expected: Expected target path prior to canonical case normalization.
 *   platform: Target platform override for cross-platform unit tests.
 * Returns:
 *   `true` when both paths denote the same canonical location on `platform`.
 */
export function sameCanonicalPath(
  actual: string,
  expected: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (!actual || !expected) return false;
  if (platform === 'win32') {
    const normalizeWin = (value: string) =>
      win32.toNamespacedPath(win32.resolve(value)).replace(/\\+$/, '').toLowerCase();
    return normalizeWin(actual) === normalizeWin(expected);
  }
  return actual === expected;
}

/**
 * Resolve the role path without following an aliased file or private directory.
 *
 * Args:
 *   fs: Document filesystem provider.
 *   agentHome: Canonical Agent Home directory owned by the Node.
 * Returns:
 *   Resolved target handle, or undefined when aliased/invalid.
 */
export async function resolveRoleFile<TPath>(fs: DocumentFileSystem<TPath>, agentHome: string): Promise<TPath | undefined> {
  const path = rolePath(agentHome);
  const directory = await fs.lstat(dirname(path));
  const file = await fs.lstat(path);
  if (directory && directory.type !== 'directory' || file && file.type !== 'file') return;
  const target = await fs.resolve(path);
  if (sameCanonicalPath(fs.processPath(target), path)) return target;
}

/**
 * Read or update the one role agreement in the trusted canonical Agent Home.
 *
 * Args:
 *   fs: Filesystem provider used by Agent file tools or Node runtime.
 *   agentHome: Canonical Agent Home directory owned by the Node.
 *   update: The Markdown and version observed by the settings editor, if saving.
 *   initialize: Whether a bound main request may create a missing placeholder.
 * Returns:
 *   Role view with optimistic version token, or structured role error.
 */
export async function roleDocument<TPath>(
  fs: DocumentFileSystem<TPath>,
  agentHome: string,
  update?: RoleView,
  initialize = false,
): Promise<RoleResult> {
  if (update && update.content.length > roleLimit) return { error: 'role_too_long' };
  const path = rolePath(agentHome);
  try {
    const target = await resolveRoleFile(fs, agentHome);
    if (!target) return { error: 'role_unavailable' };
    const info = await fs.stat(target);
    const version = info ? token(path, info.version) : null;
    if (update && update.version !== version) return { error: 'role_conflict' };
    if (update || initialize && !info) {
      const content = update?.content.trim() ? update.content : rolePlaceholder;
      try {
        const result = await fs.writeText(
          target,
          content,
          info ? { kind: 'replaceIfVersion', version: info.version } : { kind: 'createIfAbsent' },
          undefined,
          fs.sandboxMode ? { mode: fs.sandboxMode, workspaceRoot: agentHome } : undefined,
        );
        return { content: visibleRole(result.after), version: token(path, result.version) };
      } catch (error) {
        if (!conflicted(error)) throw error;
        return update ? { error: 'role_conflict' } : roleDocument(fs, agentHome);
      }
    }
    return { content: info ? visibleRole(await fs.readText(target)) : '', version };
  } catch {
    return { error: 'role_unavailable' };
  }
}

/**
 * Save a creation draft before configuration persistence, without replacing an existing agreement.
 *
 * Args:
 *   fs: Filesystem provider used by Agent file tools or Node runtime.
 *   agentHome: Canonical Agent Home directory owned by the Node.
 *   content: User-provided initial role, retained across creation retries.
 * Returns:
 *   Saved role view or a conflict/read/write error.
 */
export async function initializeRoleDocument<TPath>(
  fs: DocumentFileSystem<TPath>,
  agentHome: string,
  content: string,
): Promise<RoleResult> {
  if (content.length > roleLimit) return { error: 'role_too_long' };
  const current = await roleDocument(fs, agentHome);
  if ('error' in current || current.content === content) return current;
  if (current.content) return { error: 'role_conflict' };
  return roleDocument(fs, agentHome, { content, version: current.version });
}
