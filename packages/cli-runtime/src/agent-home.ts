import { realpath } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * Resolve the dedicated Agent Home root (`~/.nanoassistant/agents/<agentId>`).
 * Falls back to `<workspace>/.nanoassistant` only for synthetic/evaluation configs that omit `agentHome`.
 *
 * Args:
 *   config: Partial agent configuration containing optional `agentHome` and `workspace`.
 *   fallbackCwd: Optional fallback directory when config omits both fields.
 * Returns:
 *   Resolved Agent Home path, or undefined if no root is available.
 */
export function resolveAgentHome(
  config?: { agentHome?: string; workspace?: string },
  fallbackCwd?: string,
): string | undefined {
  if (config?.agentHome) return config.agentHome;
  const base = config?.workspace ?? fallbackCwd;
  return base ? join(base, '.nanoassistant') : undefined;
}

/**
 * Canonicalize an existing or not-yet-created path by resolving its deepest existing ancestor.
 * Handles macOS `/var` -> `/private/var` symlinks even before the leaf directory exists on disk.
 *
 * Args:
 *   target: Candidate filesystem path.
 * Returns:
 *   Canonicalized absolute path.
 */
export async function canonicalAgentPath(target: string): Promise<string> {
  let current = resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.push(basename(current));
      current = parent;
    }
  }
}
