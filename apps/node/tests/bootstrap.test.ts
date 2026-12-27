import { expectPrivateFile } from './private-file.js';
import { execFileSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { bootstrapNode } from '../src/bootstrap.js';

it('keeps a fresh installation dormant and preserves its identity and files on rerun', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-bootstrap-'));
  vi.stubEnv('NANO_INSTALL_ROOT', root);
  vi.stubEnv('NANO_INSTALL_AUTOSTART', '0');
  try {
    const first = await bootstrapNode('https://nano.example/setup');
    expect(first.value).toMatchObject({ agents: [], node: { user_id: '' }, im_service: { url: 'https://nano.example', token: '' }, llm: { default_model: '', providers: [] } });
    expect(first.path.startsWith(root)).toBe(true);
    await expectPrivateFile(first.path, 'managed');
    const before = await readFile(first.path, 'utf8');
    const again = await bootstrapNode('https://nano.example');
    expect(again.value.node.node_id).toBe(first.value.node.node_id);
    expect(await readFile(first.path, 'utf8')).toBe(before);
    const other = await bootstrapNode('https://other.example');
    expect(other.path).not.toBe(first.path);
    expect(other.value.node.node_id).not.toBe(first.value.node.node_id);
    await expect(bootstrapNode('https://other.example', first.path)).rejects.toThrow('another IM service');
    expect(await readFile(first.path, 'utf8')).toBe(before);
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
});

it('pins a managed LAN configuration to its original directory and identity', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-lan-'));
  const path = join(root, 'config.yaml');
  const id = '5434e9ad-3414-4e20-9dbd-d6dcc5a97166';
  try {
    const first = await bootstrapNode('http://192.168.1.10', path, id);
    expect(first.value.im_service.lan_im_id).toBe(id);
    const {projectLanBinding} = await import('../src/bootstrap.js');
    await projectLanBinding(path, 'http://192.168.1.11', id);
    const moved = await bootstrapNode('http://192.168.1.11', path, id);
    expect(moved.value).toEqual({...first.value, im_service:{...first.value.im_service, url:'http://192.168.1.11'}});
    await expect(projectLanBinding(path, 'http://192.168.1.12', crypto.randomUUID())).rejects.toThrow();
    expect((await bootstrapNode('http://192.168.1.11', path, id)).value).toEqual(moved.value);
  } finally { await rm(root, {recursive:true, force:true}); }
});

it('rejects a file with an extra grant to ordinary readers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'nano-access-'));
  try {
    const path = join(dir, 'sample');
    await writeFile(path, 'fixture', { mode: 0o600 });
    if (process.platform === 'win32') execFileSync('icacls.exe', [path, '/grant', '*S-1-1-0:R']);
    else await chmod(path, 0o604);
    await expect(expectPrivateFile(path)).rejects.toThrow('unexpected access grants');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
