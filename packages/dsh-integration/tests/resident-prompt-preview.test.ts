import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { definitionsForRole } from '@nano/product-contracts/capabilities';
import { ConfigurationInspector } from '../lib/client.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function makeConfig(id: string, workspace: string) {
  const features = Object.fromEntries(
    definitionsForRole(false, undefined, 'single_thread').map(feature => [feature.key, false]),
  );
  return {
    agentId: id,
    displayName: id,
    workspace,
    features,
    revision: '1',
    provider: 'fixture',
    model: 'test',
  };
}

const providers = {
  fixture: {
    api: 'openai-completions',
    baseURL: 'http://127.0.0.1:9',
    apiKeyEnv: 'NANO_TEST_PROVIDER_KEY',
    models: [{ id: 'test', contextWindow: 128000 }],
  },
};

describe('ConfigurationInspector resident prompt preview worker', () => {
  it('reuses the warm resident worker across prompt previews, falls back on crash, and cleans up on invalidate/close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-resident-preview-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const root = join(dir, 'inspections');
    const ws1 = join(dir, 'ws-1');
    const ws2 = join(dir, 'ws-2');
    await Promise.all([mkdir(ws1, { recursive: true }), mkdir(ws2, { recursive: true })]);

    const events: Array<{ event: string; worker_pid?: number; prewarmed?: boolean; resident?: boolean; reason?: string }> = [];
    const inspector = new ConfigurationInspector({
      root,
      maxWorkers: 1,
      env: { NANO_TEST_PROVIDER_KEY: 'test-key' },
      onLog: line => {
        if (line.startsWith('{"component":"node.configuration-inspector"')) {
          events.push(JSON.parse(line));
        }
      },
    });
    cleanups.push(() => inspector.close());

    // 1. First prompt preview cold-starts and promotes the worker to resident.
    const first = await inspector.inspect({
      method: 'preview',
      cwd: ws1,
      config: makeConfig('agent-a', ws1),
      providers,
    }) as { prompt: string; section_count: number };
    expect(first.prompt).toContain('agent-a');
    expect(inspector.metrics().preview_active).toBe(0);

    const startsAfterFirst = events.filter(e => e.event === 'inspection.start');
    expect(startsAfterFirst).toHaveLength(1);
    const residentPid = startsAfterFirst[0]!.worker_pid!;
    expect(startsAfterFirst[0]!.prewarmed).toBe(false);

    // 2. Second prompt preview (different agent/workspace) reuses the SAME warm resident worker PID!
    const second = await inspector.inspect({
      method: 'preview',
      cwd: ws2,
      config: makeConfig('agent-b', ws2),
      providers,
    }) as { prompt: string; section_count: number };
    expect(second.prompt).toContain('agent-b');
    expect(inspector.metrics().preview_active).toBe(0);

    const startsAfterSecond = events.filter(e => e.event === 'inspection.start');
    expect(startsAfterSecond).toHaveLength(2);
    expect(startsAfterSecond[1]!.worker_pid).toBe(residentPid);
    expect(startsAfterSecond[1]!.prewarmed).toBe(true);
    expect(startsAfterSecond[1]!.resident).toBe(true);

    // 3. If the resident worker dies unexpectedly, the next preview falls back cleanly to a fresh cold worker.
    process.kill(residentPid, 'SIGKILL');
    await expect.poll(() => {
      try {
        process.kill(residentPid, 0);
        return true;
      } catch {
        return false;
      }
    }, { timeout: 5000 }).toBe(false);

    const third = await inspector.inspect({
      method: 'preview',
      cwd: ws1,
      config: makeConfig('agent-c', ws1),
      providers,
    }) as { prompt: string; section_count: number };
    expect(third.prompt).toContain('agent-c');
    const startsAfterThird = events.filter(e => e.event === 'inspection.start');
    const replacementPid = startsAfterThird.at(-1)!.worker_pid!;
    expect(replacementPid).not.toBe(residentPid);

    // 4. invalidate() evicts the resident worker and close() leaves zero temp directories behind.
    inspector.invalidate();
    await inspector.close();
    expect(await readdir(root)).toEqual([]);
    expect(inspector.metrics().preview_active).toBe(0);
  }, 45_000);

  it('kills and evicts a timed-out resident preview worker immediately, freeing the concurrency slot', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-resident-preview-timeout-'));
    cleanups.push(() => rm(dir, { recursive: true, force: true }));
    const root = join(dir, 'inspections');
    const ws = join(dir, 'ws');
    await mkdir(ws, { recursive: true });

    const events: Array<{ event: string; worker_pid?: number; timeout_reason?: string; resident?: boolean }> = [];
    const inspector = new ConfigurationInspector({
      root,
      maxWorkers: 1,
      residentTimeoutMs: 25,
      retryMs: 0,
      env: { NANO_TEST_PROVIDER_KEY: 'test-key' },
      onLog: line => {
        if (line.startsWith('{"component":"node.configuration-inspector"')) {
          events.push(JSON.parse(line));
        }
      },
    });
    cleanups.push(() => inspector.close());

    // Warm the resident worker via initial cold preview.
    await inspector.inspect({
      method: 'preview',
      cwd: ws,
      config: makeConfig('warm', ws),
      providers,
    });
    const warmPid = events.find(e => e.event === 'inspection.start')!.worker_pid!;

    // Trigger resident timeout (1ms budget) -> must fail fast with catalog_timeout, kill/evict warmPid, and free slot!
    await expect(
      inspector.inspect({
        method: 'preview',
        cwd: ws,
        config: makeConfig('timed-out', ws),
        providers,
      }),
    ).rejects.toMatchObject({ code: 'catalog_timeout' });

    expect(inspector.metrics().preview_active).toBe(0);
    expect(() => process.kill(warmPid, 0)).toThrow();
    expect(events.some(e => e.event === 'inspection.operation_failed' && e.resident === true && e.timeout_reason === 'resident_limit')).toBe(true);

    // Because the wedged worker was killed and evicted, a subsequent request on maxWorkers=1 succeeds immediately!
    const recovered = await inspector.inspect({
      method: 'preview',
      cwd: ws,
      config: makeConfig('recovered', ws),
      providers,
    }) as { prompt: string };
    expect(recovered.prompt).toContain('recovered');

    await inspector.close();
    expect(await readdir(root)).toEqual([]);
  }, 45_000);
});
