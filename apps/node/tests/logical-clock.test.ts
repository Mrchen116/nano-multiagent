import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import { mkdir, readFile, writeFile, stat, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';
import { LogicalClockController } from '../src/logical-clock.js';

async function rpcCall(socketPath: string, method: string, params?: Record<string, unknown>, token?: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const rl = createInterface({ input: socket, crlfDelay: Infinity });
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params, token }) + '\n');
    });
    rl.once('line', line => {
      rl.close();
      socket.end();
      const parsed = JSON.parse(line) as { result?: unknown; error?: { message: string } };
      if (parsed.error) reject(new Error(parsed.error.message));
      else resolve(parsed.result);
    });
  });
}

describe('LogicalClockController', () => {
  const savedSocket = process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET;
  const savedInitial = process.env.NANO_E2E_INITIAL_LOGICAL_CLOCK_MS;
  const savedPublic = process.env.IM_PUBLIC_MODE;

  afterEach(() => {
    if (savedSocket === undefined) delete process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET;
    else process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET = savedSocket;
    if (savedInitial === undefined) delete process.env.NANO_E2E_INITIAL_LOGICAL_CLOCK_MS;
    else process.env.NANO_E2E_INITIAL_LOGICAL_CLOCK_MS = savedInitial;
    if (savedPublic === undefined) delete process.env.IM_PUBLIC_MODE;
    else process.env.IM_PUBLIC_MODE = savedPublic;
  });

  it('refuses activation when IM_PUBLIC_MODE=1 and stays inert when unset', () => {
    delete process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET;
    delete process.env.IM_PUBLIC_MODE;
    const noopTarget = { advancePartitions: async () => {}, tickNode: async () => {}, isNodeBusy: () => false };
    expect(LogicalClockController.fromEnvironment(noopTarget)).toBeUndefined();

    process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET = '/tmp/forbidden.sock';
    process.env.IM_PUBLIC_MODE = '1';
    expect(() => LogicalClockController.fromEnvironment(noopTarget)).toThrow('IM_PUBLIC_MODE=1');
  });

  it('never takes over a pre-existing clock directory or deletes it on failed startup', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-occupied-clock-'));
    const path = join(dir, 'clock.sock');
    await mkdir(path);
    await writeFile(join(path, 'sentinel'), 'keep');
    process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET = path;
    delete process.env.IM_PUBLIC_MODE;
    const clock = LogicalClockController.fromEnvironment({
      advancePartitions: async () => {}, tickNode: async () => {}, isNodeBusy: () => false,
    })!;
    try {
      await expect(clock.start()).rejects.toThrow();
      await clock.close();
      expect(await readFile(join(path, 'sentinel'), 'utf8')).toBe('keep');
    } finally { await rm(dir, {recursive:true, force:true}); }
  });

  it('serves 0600 Unix socket RPCs, enforces monotonicity, settles node work, and unlinks on close', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'nano-logical-clock-'));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const sockPath = join(dir, 'clock.sock');
    const baseMs = Date.now() + 3_600_000;
    process.env.NANO_E2E_LOGICAL_CLOCK_SOCKET = sockPath;
    process.env.NANO_E2E_INITIAL_LOGICAL_CLOCK_MS = String(baseMs);
    delete process.env.IM_PUBLIC_MODE;

    const events: string[] = [];
    let busyPolls = 0;
    const controller = LogicalClockController.fromEnvironment({
      advancePartitions: async (nowMs, settle) => {
        events.push(`partitions:${nowMs}:${settle}`);
      },
      tickNode: async nowMs => {
        events.push(`node:${nowMs}`);
        busyPolls = 1;
      },
      isNodeBusy: () => {
        if (busyPolls > 0) {
          busyPolls--;
          return true;
        }
        return false;
      },
    })!;

    try {
      if (process.platform !== 'win32') {
        // Simulate a killed previous run. A dead socket is reclaimable, a live one is not.
        await expect(promisify(execFile)(process.execPath, ['-e',
          "require('node:net').createServer().listen(process.argv[1], () => process.kill(process.pid, 'SIGKILL'))",
          sockPath])).rejects.toMatchObject({signal: 'SIGKILL'});
        expect((await stat(sockPath)).isSocket()).toBe(true);
      }
      await controller.start();
      const rival = LogicalClockController.fromEnvironment({
        advancePartitions: async () => {}, tickNode: async () => {}, isNodeBusy: () => false,
      })!;
      await expect(rival.start()).rejects.toThrow();
      await rival.close();
      let address = sockPath;
      let token: string | undefined;
      if (process.platform === 'win32') {
        ({address, token} = JSON.parse(await readFile(join(sockPath, 'endpoint.json'), 'utf8')));
        await expect(rpcCall(address, 'clock.advance', {targetMs: baseMs + 1}, 'wrong')).rejects.toThrow('credential');
        expect(events).toEqual([]);
      } else {
        expect((await stat(sockPath)).mode & 0o777).toBe(0o600);
      }

      const status = await rpcCall(address, 'clock.status', undefined, token) as { nowMs: number };
      expect(status.nowMs).toBeGreaterThanOrEqual(baseMs);

      const targetMs = baseMs + 1_800_000;
      const advanced = await rpcCall(address, 'clock.advance', { targetMs, settle: true }, token) as { nowMs: number };
      expect(advanced.nowMs).toBe(targetMs);
      expect(events).toEqual([
        `partitions:${targetMs}:true`,
        `node:${targetMs}`,
        `partitions:${targetMs}:true`,
        `partitions:${targetMs}:true`,
      ]);

      const pythonBin = process.platform === 'win32' ? 'python' : 'python3';
      const python = await promisify(execFile)(pythonBin, ['-c', [
        'from pathlib import Path',
        'from datetime import datetime, timezone',
        'from scripts.proactivity_evidence import ClockClient',
        'import json, sys',
        'clock = ClockClient(Path(sys.argv[1]))',
        'now = clock.status()',
        'print(json.dumps(clock.advance(datetime.fromtimestamp(now["nowMs"]/1000, timezone.utc))))',
      ].join('\n'), sockPath], {cwd: new URL('../../../', import.meta.url), timeout: 15_000});
      expect(JSON.parse(python.stdout)).toEqual(advanced);

      await expect(rpcCall(address, 'clock.advance', { targetMs: targetMs - 1000 }, token)).rejects.toThrow('monotonic');
    } finally {
      await controller.close();
    }
    await expect(stat(sockPath)).rejects.toThrow();
  });
});
