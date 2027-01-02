import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';

export interface DormantDeletionOwnersReconcileResult {
  removed: string[];
  retainedPurged: string[];
}

interface StoredDeletionOwnerRecord {
  revision?: number;
  sessionIds?: unknown;
  purged?: unknown;
}

/**
 * Remove a single dormant Agent's pre-purge deletion owner file directly on disk without scanning peers
 * or waking a dormant DSH process.
 *
 * Refuses to remove records that have already recorded `purged: true`, or legacy records lacking `purged`
 * unless `options.forceUnpurged === true` is explicitly proven by the node ledger and inbox state.
 *
 * Args:
 *   dshHome: DSH home directory (e.g. `<configDir>/.dsh-runtime/<nodeId>`).
 *   agentId: Target product Agent ID.
 *   options: Optional revision check and legacy force-unpurged proof.
 *
 * Returns:
 *   `true` when the target owner file existed and was safely removed; `false` otherwise.
 */
export async function rollbackDormantDeletionOwner(
  dshHome: string,
  agentId: string,
  options: { revision?: number; forceUnpurged?: boolean } = {},
): Promise<boolean> {
  if (!agentId || agentId.includes('/') || agentId.includes('\\') || agentId.includes('..')) {
    return false;
  }
  const filePath = join(dshHome, 'storages', 'nano_agent_deletion', 'owners', `${agentId}.json`);
  let parsed: { version?: unknown; record?: StoredDeletionOwnerRecord } | undefined;
  try {
    parsed = JSON.parse(await readFile(filePath, 'utf8')) as { version?: unknown; record?: StoredDeletionOwnerRecord };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  if (!parsed || parsed.version !== 1 || !parsed.record || typeof parsed.record !== 'object') {
    return false;
  }
  if (options.revision !== undefined && parsed.record.revision !== options.revision) {
    return false;
  }
  const purged = parsed.record.purged;
  const safeToRemove = purged === false || (purged === undefined && options.forceUnpurged === true);
  if (!safeToRemove) return false;
  await rm(filePath, { force: true });
  return true;
}

/**
 * Reconcile orphan DSH `nano_agent_deletion/owners` records directly on disk without waking a dormant DSH process.
 *
 * Only removes records absent from `knownDeletionAgentIds` when the stored record is explicitly
 * pre-purge (`purged === false`) or when a legacy record lacks `purged` and the caller proves no
 * runtime purge or inbox tombstone occurred (`canForceUnpurged(agentId) === true`).
 *
 * Args:
 *   dshHome: DSH home directory (e.g. `<configDir>/.dsh-runtime/<nodeId>`).
 *   knownDeletionAgentIds: Agent IDs that still have a blocking deletion on IM.
 *   canForceUnpurged: Optional predicate proving a legacy record without `purged` never purged data.
 *
 * Returns:
 *   Lists of removed unpurged orphan agent IDs and retained purged agent IDs.
 */
export async function reconcileDormantDeletionOwners(
  dshHome: string,
  knownDeletionAgentIds: ReadonlySet<string>,
  canForceUnpurged?: (agentId: string) => boolean,
): Promise<DormantDeletionOwnersReconcileResult> {
  const ownersDir = join(dshHome, 'storages', 'nano_agent_deletion', 'owners');
  const removed: string[] = [];
  const retainedPurged: string[] = [];
  let dirEntries;
  try {
    dirEntries = await readdir(ownersDir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { removed, retainedPurged };
    }
    throw error;
  }

  for (const entry of dirEntries) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const agentId = entry.name.slice(0, -'.json'.length);
    if (!agentId || knownDeletionAgentIds.has(agentId)) continue;
    const filePath = join(ownersDir, entry.name);
    let parsed: { version?: unknown; record?: StoredDeletionOwnerRecord } | undefined;
    try {
      parsed = JSON.parse(await readFile(filePath, 'utf8')) as { version?: unknown; record?: StoredDeletionOwnerRecord };
    } catch {
      continue;
    }
    if (!parsed || parsed.version !== 1 || !parsed.record || typeof parsed.record !== 'object') {
      continue;
    }
    const purged = parsed.record.purged;
    const safeToRemove =
      purged === false || (purged === undefined && canForceUnpurged?.(agentId) === true);
    if (!safeToRemove) {
      retainedPurged.push(agentId);
      continue;
    }
    await rm(filePath, { force: true });
    removed.push(agentId);
  }
  return { removed, retainedPurged };
}
