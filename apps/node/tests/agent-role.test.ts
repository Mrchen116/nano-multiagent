import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleNodeAgentRoleRequest } from '../src/agent-role.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'nano-agent-role-')));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('handleNodeAgentRoleRequest', () => {
  it('reads an absent ROLE.md as empty with null version without touching any runtime', async () => {
    const home = await makeTempDir();
    const result = await handleNodeAgentRoleRequest({ agent_id: 'pa_1' }, async () => home);
    expect(result).toEqual({ role: { content: '', version: null } });
  });

  it('supports create, read, optimistic update, conflict detection, size limit, and clear locally', async () => {
    const home = await makeTempDir();

    const created = await handleNodeAgentRoleRequest(
      { agent_id: 'pa_1', update: { content: '# Role\nHelp coordinate daily work.', version: null } },
      async () => home,
    );
    expect('role' in created && created.role.content).toBe('# Role\nHelp coordinate daily work.');
    expect('role' in created && typeof created.role.version).toBe('string');
    if (!('role' in created)) return;

    const readBack = await handleNodeAgentRoleRequest({ agent_id: 'pa_1' }, async () => home);
    expect(readBack).toEqual(created);

    const conflict = await handleNodeAgentRoleRequest(
      { agent_id: 'pa_1', update: { content: 'stale edit', version: 'wrong-version' } },
      async () => home,
    );
    expect(conflict).toEqual({ error: 'role_conflict' });

    const tooLong = await handleNodeAgentRoleRequest(
      { agent_id: 'pa_1', update: { content: 'a'.repeat(2001), version: created.role.version } },
      async () => home,
    );
    expect(tooLong).toEqual({ error: 'role_too_long' });

    const cleared = await handleNodeAgentRoleRequest(
      { agent_id: 'pa_1', update: { content: '', version: created.role.version } },
      async () => home,
    );
    expect(cleared).toMatchObject({ role: { content: '', version: expect.any(String) } });
    if ('role' in cleared) {
      expect(cleared.role.version).not.toBe(created.role.version);
      const afterClear = await handleNodeAgentRoleRequest({ agent_id: 'pa_1' }, async () => home);
      expect(afterClear).toEqual(cleared);
    }
  });

  it('returns role_unavailable when agent is ineligible, roleHome throws, or ROLE.md is a symlink', async () => {
    expect(await handleNodeAgentRoleRequest({ agent_id: 'missing' }, async () => null)).toEqual({
      error: 'role_unavailable',
    });

    const failingResolver = vi.fn(async () => {
      throw new Error('disk failure');
    });
    expect(await handleNodeAgentRoleRequest({ agent_id: 'pa_1' }, failingResolver)).toEqual({
      error: 'role_unavailable',
    });

    const home = await makeTempDir();
    const outsideDir = await makeTempDir();
    const outsideFile = join(outsideDir, 'outside.md');
    await writeFile(outsideFile, 'secret role');
    await symlink(outsideFile, join(home, 'ROLE.md'));

    expect(await handleNodeAgentRoleRequest({ agent_id: 'pa_1' }, async () => home)).toEqual({
      error: 'role_unavailable',
    });
    expect(
      await handleNodeAgentRoleRequest(
        { agent_id: 'pa_1', update: { content: 'overwrite attempt', version: null } },
        async () => home,
      ),
    ).toEqual({ error: 'role_unavailable' });
  });
});

it('protects one private rollback per Agent, replays a lost receipt and refuses to overwrite newer work', async () => {
  const home = await makeTempDir();
  const call = (args = {}) => handleNodeAgentRoleRequest({ agent_id: 'a', ...args }, async () => home);
  const before = await call({ update: { content: 'First role', version: null } });
  const rewrite = { update: { content: 'Next role', version: before.role!.version }, recovery: { action: 'save', binding_id: 'pa', request_key: 'm1' } };
  const saved = await call(rewrite);
  expect(saved).toMatchObject({ role: { content: 'Next role' }, recoverable: true });
  expect(await call(rewrite)).toEqual(saved);
  expect(JSON.stringify(await call())).not.toContain('First role');
  const restore = { recovery: { action: 'restore', binding_id: 'pa', version: saved.role!.version } };
  expect(await call({ recovery: { ...restore.recovery, binding_id: 'other' } })).toEqual({ error: 'role_conflict' });
  expect(await call(restore)).toEqual(before);
  expect(await call(restore)).toEqual({ error: 'role_conflict' });
  await call({ ...rewrite, recovery: { ...rewrite.recovery, request_key: 'm2' } });
  await call({ update: { version: saved.role!.version, content: 'Third role' } });
  expect(await call(restore)).toEqual({ error: 'role_conflict' });
  expect(await call()).toMatchObject({ role: { content: 'Third role' } });
});
