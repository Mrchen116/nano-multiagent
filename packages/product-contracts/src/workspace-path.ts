/**
 * Absolute workspace path validation shared across Web, IM Server, and Node.
 *
 * Cross-platform pre-flight checks (Web and IM Server) use `'any'` when the target node OS
 * is unknown so creating an Agent across OS boundaries (for example, macOS browser -> Windows
 * node) accepts both POSIX and Windows absolute paths while rejecting drive-relative
 * (`C:reports`), root-relative (`\reports`), relative (`reports`, `./reports`, `../reports`),
 * and unexpanded (`~/reports`) paths. Each Node enforces its own OS platform authoritatively
 * before resolving or creating directories.
 */

export type WorkspacePathPlatform = 'win32' | 'posix' | 'any';

const WINDOWS_DRIVE_ABSOLUTE_RE = /^[A-Za-z]:[\\/]/;
const WINDOWS_UNC_ABSOLUTE_RE = /^\\\\[^\\/\s]+\\[^\\/\s][^\\/]*(?:[\\/].*)?$/;

function cleanWorkspacePath(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes('\0')) return null;
  return trimmed;
}

/** Return whether `raw` is a valid Windows absolute workspace path (drive-letter or UNC).
 *
 * Args:
 *   raw: Raw workspace path string.
 * Returns:
 *   True for drive-letter absolute paths (`C:\dir`, `C:/dir`, `C:\`) or UNC paths with both
 *   server and share segments (`\\server\share`, `\\server\share\dir`).
 */
export function isWindowsAbsoluteWorkspacePath(raw: string): boolean {
  const trimmed = cleanWorkspacePath(raw);
  if (!trimmed) return false;
  return WINDOWS_DRIVE_ABSOLUTE_RE.test(trimmed) || WINDOWS_UNC_ABSOLUTE_RE.test(trimmed);
}

/** Return whether `raw` is a valid POSIX absolute workspace path.
 *
 * Args:
 *   raw: Raw workspace path string.
 * Returns:
 *   True when the trimmed path starts with `/` and contains no NUL byte.
 */
export function isPosixAbsoluteWorkspacePath(raw: string): boolean {
  const trimmed = cleanWorkspacePath(raw);
  if (!trimmed) return false;
  return trimmed.startsWith('/');
}

/** Return whether `raw` is an unambiguous absolute workspace path for `platform`.
 *
 * Args:
 *   raw: Raw workspace path string.
 *   platform: Target platform (`'win32'`, `'posix'`, or `'any'` for cross-OS pre-flight).
 * Returns:
 *   True when `raw` is a valid absolute path on `platform`.
 */
export function isAbsoluteWorkspacePath(raw: string, platform: WorkspacePathPlatform = 'any'): boolean {
  const trimmed = cleanWorkspacePath(raw);
  if (!trimmed) return false;
  if (platform === 'win32') return isWindowsAbsoluteWorkspacePath(trimmed);
  if (platform === 'posix') return isPosixAbsoluteWorkspacePath(trimmed);
  return isWindowsAbsoluteWorkspacePath(trimmed) || isPosixAbsoluteWorkspacePath(trimmed);
}

/** Map a Node runtime `process.platform` value to an authoritative workspace path platform.
 *
 * Args:
 *   runtimePlatform: Platform string such as `process.platform`.
 * Returns:
 *   `'win32'` on Windows; `'posix'` on all POSIX platforms.
 */
export function workspacePathPlatformForRuntime(runtimePlatform: string): Exclude<WorkspacePathPlatform, 'any'> {
  return runtimePlatform === 'win32' ? 'win32' : 'posix';
}
