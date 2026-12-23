import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { ConfigurationInspector } from '../lib/client.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(timeoutMs = 7000) {
  const home = await mkdtemp(join(tmpdir(), 'nano-inspection-recovery-'));
  cleanups.push(() => rm(home, { recursive: true, force: true }));
  const root = join(home, 'inspections');
  const inspector = new ConfigurationInspector({ root, timeoutMs, retryMs: 10 });
  cleanups.push(() => inspector.close());
  const input = {
    method: 'catalog' as const,
    cwd: home,
    config: { agentId: 'a', revision: '1', provider: 'deepseek-official', model: 'deepseek-flash' },
  };
  return { home, root, inspector, input };
}

function processAlive(pid: number): boolean {
  try {
    const state = execFileSync('ps', ['-p', String(pid), '-o', 'stat='], { encoding: 'utf8' }).trim();
    return state.length > 0 && !state.startsWith('Z');
  } catch (error) {
    if ((error as { status?: number }).status === 1) return false;
    throw error;
  }
}

it('reclaims a residual inspection directory that crashed before writing inspection.json', async () => {
  const { root, inspector, input } = await fixture();
  const id = randomUUID();
  const leftover = join(root, `inspection-${id}-orphan`);
  await mkdir(join(leftover, 'profile'), { recursive: true });
  await writeFile(join(leftover, 'profile', 'partial.json'), '{}');

  await inspector.initialize();
  expect(await readdir(root)).toEqual([]);
  expect(inspector.metrics().preview_orphan_total).toBe(1);
  await expect(inspector.inspect(input)).resolves.toMatchObject({ tools: expect.any(Array) });
  await expect.poll(() => readdir(root)).toEqual([]);
}, 15000);

it('still fails closed when inspection.json exists but is malformed', async () => {
  const { root, inspector, input } = await fixture();
  const id = randomUUID();
  const leftover = join(root, `inspection-${id}-corrupt`);
  await mkdir(leftover, { recursive: true });
  await writeFile(join(leftover, 'inspection.json'), '{not-json');

  await expect(inspector.initialize()).rejects.toMatchObject({ code: 'catalog_cleanup_failed' });
  await expect(inspector.inspect(input)).rejects.toMatchObject({ code: 'catalog_cleanup_failed' });
  expect(await readdir(root)).toEqual([`inspection-${id}-corrupt`]);
});

it.skipIf(process.platform === 'win32')(
  'recovers a Windows lease when a privileged process reuses the PID with null CommandLine',
  async () => {
    const { root, home, inspector, input } = await fixture();
    const id = randomUUID();
    const dir = join(root, `inspection-${id}-priv`);
    await mkdir(dir, { recursive: true });
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    const exited = new Promise(resolve => unrelated.once('exit', resolve));
    cleanups.push(async () => { unrelated.kill(); await exited; });
    const lease = join(dir, 'inspection.json');
    await writeFile(lease, JSON.stringify({ id, pid: unrelated.pid }));
    const { mtimeMs } = await stat(lease);

    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const oldPath = process.env.PATH;
    try {
      process.env.PATH = `${home}:${oldPath}`;
      Object.defineProperty(process, 'platform', { value: 'win32' });
      const writeMockPs = (payload: Record<string, unknown>) =>
        writeFile(join(home, 'powershell.exe'), `#!/bin/sh\necho '${JSON.stringify(payload)}'\n`, { mode: 0o700 });

      // Privileged process born at or before lease time must still be retained.
      await writeMockPs({ command: null, startMs: Math.floor(mtimeMs), children: [] });
      await expect(inspector.initialize()).rejects.toMatchObject({ code: 'catalog_cleanup_failed' });
      expect(await readdir(dir)).toEqual(['inspection.json']);

      // Privileged process born after lease time with an older surviving child must still be retained.
      const replacement = Math.ceil(mtimeMs) + 2000;
      await writeMockPs({ command: null, startMs: replacement, children: [replacement - 1] });
      const retryWithOldChild = new ConfigurationInspector({ root });
      cleanups.push(() => retryWithOldChild.close());
      await expect(retryWithOldChild.initialize()).rejects.toMatchObject({ code: 'catalog_cleanup_failed' });
      expect(await readdir(dir)).toEqual(['inspection.json']);

      // Privileged process born after lease time with no older children proves PID reuse.
      await writeMockPs({ command: null, startMs: replacement, children: [] });
      const restarted = new ConfigurationInspector({ root });
      cleanups.push(() => restarted.close());
      await restarted.initialize();
      expect(restarted.metrics().preview_orphan_total).toBe(1);
    } finally {
      Object.defineProperty(process, 'platform', platform);
      process.env.PATH = oldPath;
    }

    expect(await readdir(root)).toEqual([]);
    expect(processAlive(unrelated.pid!)).toBe(true);
    await expect(inspector.inspect(input)).resolves.toMatchObject({ tools: expect.any(Array) });
    await expect.poll(() => readdir(root)).toEqual([]);
  },
  15000,
);

it.skipIf(process.platform === 'win32')(
  'recovers a POSIX lease when a newer unrelated process reused the PID',
  async () => {
    const { root, inspector, input } = await fixture();
    const id = randomUUID();
    const dir = join(root, `inspection-${id}-posix`);
    await mkdir(dir, { recursive: true });
    const lease = join(dir, 'inspection.json');
    await writeFile(lease, '{}');
    const { birthtimeMs } = await stat(lease);
    const psOptions = { encoding: 'utf8' as const, timeout: 1000, env: { ...process.env, LC_ALL: 'C' } };
    // Observe the same whole-second clock used by recovery. exec keeps the shell PID for ps.
    await expect.poll(() => Date.parse(execFileSync('sh', ['-c', 'exec ps -p "$$" -o lstart='], psOptions).trim()),
      { timeout: 4000, interval: 100 }).toBeGreaterThan(birthtimeMs);

    const newer = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {
      stdio: 'ignore',
      detached: true,
    });
    await once(newer, 'spawn');
    const exited = once(newer, 'close');
    cleanups.push(async () => {
      newer.kill('SIGKILL');
      await exited;
    });
    const start = Date.parse(execFileSync('ps', ['-p', String(newer.pid), '-o', 'lstart='], psOptions).trim());
    expect(start).toBeGreaterThan(birthtimeMs);
    await writeFile(lease, JSON.stringify({ id, pid: newer.pid }));

    // Equality cannot establish PID reuse. The same live process must survive both decisions.
    const same = new Date(start);
    await utimes(lease, same, same);
    expect((await stat(lease)).mtimeMs).toBe(start);
    const uncertain = new ConfigurationInspector({ root });
    cleanups.push(() => uncertain.close());
    await expect(uncertain.initialize()).rejects.toMatchObject({ code: 'catalog_cleanup_failed' });
    expect(JSON.parse(await readFile(lease, 'utf8'))).toEqual({ id, pid: newer.pid });
    expect(processAlive(newer.pid!)).toBe(true);

    const past = new Date(start - 1000);
    await utimes(lease, past, past);
    const file = await stat(lease);
    expect(Math.max(file.birthtimeMs, file.mtimeMs)).toBeLessThan(start);
    await inspector.initialize();
    expect(inspector.metrics().preview_orphan_total).toBe(1);
    expect(await readdir(root)).toEqual([]);
    expect(processAlive(newer.pid!)).toBe(true);
    await expect(inspector.inspect(input)).resolves.toMatchObject({ tools: expect.any(Array) });
    await expect.poll(() => readdir(root)).toEqual([]);
  },
  15000,
);
