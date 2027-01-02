import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeWorkspacePathForMatch } from '@nano/product-contracts';
import { sameWorkspacePath } from '../src/agent-deletion.js';
import { reconcileDormantDeletionOwners } from '../src/dormant-deletion-owners.js';

const temps: string[] = [];

afterEach(async () => {
  while (temps.length) {
    await rm(temps.pop()!, { recursive: true, force: true });
  }
});

describe('feat-1247 workspace path equivalence and dormant deletion owners reconciliation', () => {
  it('normalizes Windows drive-letter case, backslashes, UNC, and trailing slashes cross-platform', () => {
    expect(
      normalizeWorkspacePathForMatch('C:\\Users\\Alice\\.nanoassistant\\connections\\4b4f\\workspaces\\doubao1\\'),
    ).toBe('c:/users/alice/.nanoassistant/connections/4b4f/workspaces/doubao1');
    expect(
      normalizeWorkspacePathForMatch('c:/users/alice/.nanoassistant/connections/4b4f/workspaces/doubao1'),
    ).toBe('c:/users/alice/.nanoassistant/connections/4b4f/workspaces/doubao1');
    expect(normalizeWorkspacePathForMatch('\\\\?\\C:\\Work\\Agent\\')).toBe('c:/work/agent');
    expect(normalizeWorkspacePathForMatch('\\\\Server\\Share\\Dir\\')).toBe('//server/share/dir');
    expect(normalizeWorkspacePathForMatch('/Users/czj/workspace/')).toBe('/Users/czj/workspace');
  });

  it('treats symlinked migrated workspace directories as equivalent in sameWorkspacePath', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-ws-eq-'));
    temps.push(root);
    const currentDir = join(root, 'connections', 'new-hash', 'workspaces', 'doubao1');
    const oldParent = join(root, 'connections', 'old-hash', 'workspaces');
    const oldLink = join(oldParent, 'doubao1');
    await mkdir(currentDir, { recursive: true });
    await mkdir(oldParent, { recursive: true });
    await symlink(currentDir, oldLink);

    expect(await sameWorkspacePath(currentDir, oldLink)).toBe(true);
    expect(await sameWorkspacePath(join(currentDir, 'nested'), join(oldLink, 'nested'))).toBe(true);
    expect(await sameWorkspacePath(currentDir, join(root, 'other'))).toBe(false);
  });

  it('reconciles dormant DSH owners without waking DSH: removes unpurged orphans and retains purged/known fences', async () => {
    const dshHome = await mkdtemp(join(tmpdir(), 'nano-dormant-owners-'));
    temps.push(dshHome);
    const ownersDir = join(dshHome, 'storages', 'nano_agent_deletion', 'owners');
    await mkdir(ownersDir, { recursive: true });
    await writeFile(
      join(ownersDir, 'unpurged-orphan.json'),
      JSON.stringify({ version: 1, record: { revision: 2, sessionIds: [], purged: false } }),
    );
    await writeFile(
      join(ownersDir, 'purged-orphan.json'),
      JSON.stringify({ version: 1, record: { revision: 2, sessionIds: ['s1'], purged: true } }),
    );
    await writeFile(
      join(ownersDir, 'legacy-proven-unpurged.json'),
      JSON.stringify({ version: 1, record: { revision: 2, sessionIds: [] } }),
    );
    await writeFile(
      join(ownersDir, 'legacy-unknown.json'),
      JSON.stringify({ version: 1, record: { revision: 2, sessionIds: ['s2'] } }),
    );
    await writeFile(
      join(ownersDir, 'active-known.json'),
      JSON.stringify({ version: 1, record: { revision: 2, sessionIds: [], purged: false } }),
    );

    const result = await reconcileDormantDeletionOwners(
      dshHome,
      new Set(['active-known']),
      (agentId) => agentId === 'legacy-proven-unpurged',
    );
    expect(result.removed.sort()).toEqual(['legacy-proven-unpurged', 'unpurged-orphan']);
    expect(result.retainedPurged.sort()).toEqual(['legacy-unknown', 'purged-orphan']);
  });
});
