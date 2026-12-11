import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { canonicalAgentConfiguration } from '@nano/product-contracts/configuration';
import { NodeConfiguration } from '../src/configuration.js';

// Node generally allows delete sharing. FileShare.Read models an editor or scanner that denies it.
async function holdFile(path: string) {
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    "$held = [IO.File]::Open($env:NANO_HELD_FILE, 'Open', 'Read', 'Read')",
    "[Console]::WriteLine('held')",
    '[void][Console]::ReadLine()',
    '$held.Dispose()',
  ].join('; ')], { env: {...process.env, NANO_HELD_FILE: path}, windowsHide: true });
  const exited = once(child, 'close');
  try {
    const first = await Promise.race([once(child.stdout, 'data'), exited]);
    expect(String(first[0]).trim()).toBe('held');
  } catch (error) {
    child.stdin.end();
    throw error;
  }
  return async () => {
    if (!child.stdin.writableEnded) child.stdin.end('\n');
    await exited;
  };
}

it.runIf(process.platform === 'win32')('retries workspace and home locks and resumes a partially detached deletion', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-directory-lock-'));
  const release: (() => Promise<void>)[] = [];
  try {
    const path = join(dir, 'config.yaml');
    await writeFile(path, JSON.stringify({
      node: {workspace_base: join(dir, 'workspaces')}, agents: [],
      gateway: {environment: {NANO_OWNER_CONFIG_ROOT: dir}},
      llm: {default_model: 'test', providers: [{name: 'test', models: [{name: 'test'}]}]},
    }));
    const config = await NodeConfiguration.read(path);
    const target = await config.resolve(canonicalAgentConfiguration({
      agent_id: 'agent-a', features: {intelligent_ui: false, task_graph: false, dreaming: false},
    }), true);
    await config.persist(target);
    config.releaseWorkspace(target.agent_id);
    const workspace = await config.deletionWorkspace(target.agent_id, []);
    expect(workspace).toBeDefined();
    const home = config.agentHome(target.agent_id);
    await mkdir(home, {recursive: true});
    const role = join(home, 'ROLE.md');
    const note = join(workspace!.path, 'note');
    await writeFile(role, 'role');
    await writeFile(note, 'workspace');
    release.push(await holdFile(note));
    release.push(await holdFile(role));
    setTimeout(release[0]!, 150);
    const operationId = 'op-locked';
    await expect(config.removeAgent(target.agent_id, operationId, workspace, () => []))
      .rejects.toMatchObject({code: expect.stringMatching(/^(EPERM|EBUSY|EACCES)$/)});
    const stash = join(dirname(workspace!.path), '.nano-delete-' + operationId);
    expect(await readFile(join(stash, 'note'), 'utf8')).toBe('workspace');
    expect(await readFile(role, 'utf8')).toBe('role');
    const restored = await NodeConfiguration.read(path);
    expect(restored.current(target.agent_id)).toBeDefined();

    setTimeout(release[1]!, 150);
    await restored.removeAgent(target.agent_id, operationId, workspace, () => []);
    expect((await NodeConfiguration.read(path)).current(target.agent_id)).toBeUndefined();
    await expect(stat(stash)).rejects.toMatchObject({code: 'ENOENT'});
    await expect(stat(home)).rejects.toMatchObject({code: 'ENOENT'});
  } finally {
    await Promise.all(release.map(close => close()));
    await rm(dir, {recursive: true, force: true});
  }
});
