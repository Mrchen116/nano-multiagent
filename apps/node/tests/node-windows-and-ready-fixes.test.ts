import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as platformIO from '../src/platform-io.js';
import { gatewayStatePublisher } from '../src/gateway-state-publisher.js';
import type { AgentConfiguration } from '@nano/product-contracts';
import {
  claimGateway,
  gatewayState,
  readRecentGatewayLogFailure,
  reapDeadProcessLock,
  shouldKeepGatewayReadyOnOrdinaryUnavailable,
} from '../src/lifecycle.js';
import { readLogTail } from '../src/local-admin.js';
import { RuntimePartitions, type PartitionRuntime, type RuntimePartition } from '../src/runtime-partitions.js';
import { copyCleanMemorySnapshot } from '../src/solo-bridge.js';

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe('Solo-to-Team copyCleanMemorySnapshot without git.exe', () => {
  it('copies Markdown memory pages and _index.md cleanly when git is absent instead of throwing ENOENT', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-solo-no-git-'));
    tempDirs.push(root);
    const srcMemory = join(root, 'src-memory');
    const dstMemory = join(root, 'dst-memory');
    await mkdir(join(srcMemory, 'knowledge'), { recursive: true });
    await writeFile(join(srcMemory, 'MEMORY.md'), '# Team Expert\n\n- [Guide](knowledge/guide.md)\n', 'utf8');
    await writeFile(join(srcMemory, 'knowledge', 'guide.md'), '# Guide\n\nWindows notes.\n', 'utf8');

    await expect(
      copyCleanMemorySnapshot(srcMemory, dstMemory, 'global', {
        gitBinary: 'nonexistent-git-binary-for-windows-test',
      }),
    ).resolves.toBeUndefined();

    expect(await readFile(join(dstMemory, 'MEMORY.md'), 'utf8')).toContain('Team Expert');
    expect(await readFile(join(dstMemory, 'knowledge', 'guide.md'), 'utf8')).toContain('Windows notes.');
    expect(existsSync(join(dstMemory, '_index.md'))).toBe(true);
    expect(existsSync(join(dstMemory, '.git'))).toBe(false);
  });
});

it('orders overlapping relay and runtime publications and fences the closed lease', async () => {
  const root = await mkdtemp(join(tmpdir(), 'nano-gateway-publish-'));
  tempDirs.push(root);
  const config = join(root, 'gateway.yaml');
  const lease = await claimGateway(config);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const rename = platformIO.renameWithRetry;
  const hook = vi.spyOn(platformIO, 'renameWithRetry').mockImplementationOnce(async (...args) => {
    entered.resolve();
    await release.promise;
    return rename(...args);
  });
  try {
    const registering = lease.connected(false);
    await entered.promise;
    const active = lease.ready(1234).then(() => lease.connected(true));
    // Give an unordered writer a chance to overtake the blocked rename.
    await Promise.race([active, new Promise(resolve => setTimeout(resolve, 100))]);
    release.resolve();
    await Promise.all([registering, active]);
    expect(await gatewayState(config)).toMatchObject({ ready: true, runtime_pid: 1234, connected: true });
  } finally {
    release.resolve();
    hook.mockRestore();
    await lease.close();
  }
  await lease.connected(false);
  expect(await gatewayState(config)).toBeUndefined();
});

it('reports a failed publication, drains later snapshots in order and releases ownership last', async () => {
  const blocked = Promise.withResolvers<void>();
  const events: string[] = [];
  const lease = gatewayStatePublisher(
    { pid: 1, process_start: 'start', config_path: 'test', ready: false },
    async snapshot => {
      if (!snapshot.ready) await blocked.promise;
      events.push([snapshot.ready, snapshot.connected].join('/'));
    },
    async () => { events.push('release'); },
  );
  const first = expect(lease.connected(false)).rejects.toThrow('write failed');
  const ready = lease.ready(1234);
  const connected = lease.connected(true);
  const closed = lease.close();
  await Promise.resolve();
  expect(events).toEqual([]);
  blocked.reject(new Error('write failed'));
  await Promise.all([first, ready, connected, closed]);
  expect(events).toEqual(['true/false', 'true/true', 'release']);
});

describe('Dormant ordinary DSH partition reclamation preserves Gateway ready state', () => {
  it('keeps .gateway-state.json ready=true (with runtime_pid=process.pid) when reclaiming dormant ordinary while CLI agents remain active', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-dormant-ready-'));
    tempDirs.push(root);
    const configPath = join(root, 'gateway.yaml');
    await writeFile(configPath, 'node:\n  node_id: n1\n', 'utf8');

    const lifecycle = await claimGateway(configPath);
    try {
      const dshAgent: AgentConfiguration = {
        agentId: 'agent-1',
        displayName: 'Agent 1',
        executionMode: 'local',
        mode: 'global',
        mainRuntime: 'dsh',
        revision: '1',
      };
      const agents: AgentConfiguration[] = [dshAgent];
      let stopping = false;
      let reclaimingDormantOrdinary = false;

      let partitions!: RuntimePartitions;
      partitions = new RuntimePartitions({
        agents,
        bindings: () => [],
        onError: () => {},
        create: (partition: RuntimePartition): PartitionRuntime => {
          let isAvailable = false;
          return {
            get available() {
              return isAvailable;
            },
            request: async () => ({}),
            onNotification: () => () => {},
            handle: () => {},
            start: async () => {
              isAvailable = true;
              if (partition.key === 'ordinary') {
                await lifecycle.ready(99991);
              } else if (partition.key === 'cli-main' && partitions.isDormant('ordinary')) {
                await lifecycle.ready(process.pid);
              }
            },
            resumeAfterDependency: async () => {},
            shutdown: async () => {
              isAvailable = false;
              if (partition.key === 'ordinary') {
                if (
                  shouldKeepGatewayReadyOnOrdinaryUnavailable({
                    stopping,
                    reclaimingDormantOrdinary,
                    ordinaryDormant: partitions.isDormant('ordinary'),
                    hasDshAgents: [...partitions.partitions.values()].some(
                      p => p.key !== 'cli-main' && p.agents.length > 0,
                    ),
                    cliMainAvailable: partitions.partitions.get('cli-main')?.runtime.available === true,
                    providerCount: 1,
                  })
                ) {
                  await lifecycle.ready(process.pid);
                } else {
                  await lifecycle.unavailable();
                }
              }
            },
          };
        },
      });

      await partitions.start();
      expect((await gatewayState(configPath))?.ready).toBe(true);
      expect((await gatewayState(configPath))?.runtime_pid).toBe(99991);

      // Simulate unexpected crash while DSH agent still owns `ordinary` -> must mark unavailable.
      await partitions.partitions.get('ordinary')!.runtime.shutdown();
      expect((await gatewayState(configPath))?.ready).toBe(false);

      // Recover `ordinary`, then hot-switch last DSH agent to Codex CLI and reclaim dormant `ordinary`.
      await partitions.startAgent('agent-1');
      expect((await gatewayState(configPath))?.ready).toBe(true);

      const cliAgent: AgentConfiguration = { ...dshAgent, mainRuntime: 'codex', revision: '2' };
      partitions.removeAgent('agent-1');
      agents[0] = cliAgent;
      // Assign & start CLI agent via public configuration routing
      (partitions as unknown as { assign(c: AgentConfiguration): void }).assign(cliAgent);
      await partitions.startAgent('agent-1');

      reclaimingDormantOrdinary = true;
      try {
        const reclaimed = await partitions.reclaimDormantOrdinaryIfEmpty();
        expect(reclaimed).toBe(true);
      } finally {
        reclaimingDormantOrdinary = false;
      }

      const afterSwitch = await gatewayState(configPath);
      expect(partitions.isDormant('ordinary')).toBe(true);
      expect(afterSwitch?.ready).toBe(true);
      expect(afterSwitch?.runtime_pid).toBe(process.pid);

      // Real Gateway shutdown must still transition to unavailable before closing.
      stopping = true;
      expect(
        shouldKeepGatewayReadyOnOrdinaryUnavailable({
          stopping,
          reclaimingDormantOrdinary: false,
          ordinaryDormant: true,
          hasDshAgents: false,
          cliMainAvailable: true,
          providerCount: 1,
        }),
      ).toBe(false);
    } finally {
      await lifecycle.close();
    }
  });
});

describe('Bounded gateway.log tail and startup failure reads', () => {
  it('reads and redacts tail lines from multi-megabyte UTF-8 logs without corrupting multibyte boundaries or leaking secrets to query filters', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-log-tail-'));
    tempDirs.push(root);
    const configPath = join(root, 'gateway.yaml');
    const logPath = join(root, 'gateway.log');

    const fillerLine = '2026-12-20T00:00:00Z [info] 节点心跳正常 · 中文多字节日志填充行 · padding-0123456789abcdef\n';
    const chunks: string[] = [];
    // Build >1.2 MiB of historical multibyte UTF-8 log content
    for (let i = 0; i < 12_000; i++) {
      chunks.push(fillerLine);
    }
    chunks.push('2026-12-20T01:00:00Z [warn] upstream https://admin:topSecretPass123@example.com/v1/chat failed\n');
    chunks.push('2026-12-20T01:00:01Z [error] Authorization: Bearer sk-super-secret-token-999 rejected\n');
    chunks.push('2026-12-20T01:00:02Z [info] 最终尾部中文行恢复成功\n');
    await writeFile(logPath, chunks.join(''), 'utf8');
    expect((await stat(logPath)).size).toBeGreaterThan(1_200_000);

    const tail = await readLogTail(configPath, undefined, 5);
    expect(tail).toHaveLength(5);
    expect(tail.at(-1)).toBe('2026-12-20T01:00:02Z [info] 最终尾部中文行恢复成功');
    expect(tail.at(-2)).toContain('[redacted-auth]');
    expect(tail.at(-2)).not.toContain('sk-super-secret-token-999');
    expect(tail.at(-3)).not.toContain('topSecretPass123');
    expect(tail.some(line => line.includes('\uFFFD'))).toBe(false);

    // Password-oracle guard: searching for raw secret substring must return 0 matches because redaction runs first.
    expect(await readLogTail(configPath, 'topSecretPass123', 20)).toEqual([]);
    expect(await readLogTail(configPath, 'sk-super-secret-token-999', 20)).toEqual([]);
    const redactedQuery = await readLogTail(configPath, 'example.com/v1/chat', 20);
    expect(redactedQuery).toHaveLength(1);
    expect(redactedQuery[0]).not.toContain('topSecretPass123');
  });

  it('slices startup failure logs by exact byte offset even when prior gateway.log contains multibyte UTF-8 characters', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-startup-log-'));
    tempDirs.push(root);
    const logPath = join(root, 'gateway.log');

    const priorChineseHistory = '历史启动记录：节点已完成初始化（含大量多字节中文字符以使字节长度大于 UTF-16 长度）\n'.repeat(50);
    await writeFile(logPath, priorChineseHistory, 'utf8');
    const logStartByteOffset = (await stat(logPath)).size;

    const appendedFailure =
      'Starting gateway...\nError: connect ECONNREFUSED https://user:secretpw@127.0.0.1:8011 with Bearer tok_12345\n';
    await writeFile(logPath, priorChineseHistory + appendedFailure, 'utf8');

    const failure = await readRecentGatewayLogFailure(logPath, logStartByteOffset);
    expect(failure).toBeDefined();
    expect(failure).toContain('Error: connect ECONNREFUSED');
    expect(failure).not.toContain('secretpw');
    expect(failure).not.toContain('tok_12345');
    expect(failure).toContain('[redacted-auth]');
  });
});

describe('Gateway process lock reaping conservative degradation', () => {
  it('does not steal an active lock when liveness probe rejects (e.g. Windows boot-filetime timeout) and tolerates null JSON markers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'nano-lock-reap-'));
    tempDirs.push(root);
    const lockDir = join(root, '.gateway-lifecycle.lock');
    const ownerDir = join(root, '.gateway-owner');
    const ownerFile = join(ownerDir, '.gateway-lifecycle.lock.json');
    await mkdir(lockDir, { recursive: true });
    await mkdir(ownerDir, { recursive: true });
    await writeFile(ownerFile, JSON.stringify({ pid: process.pid, process_start: 'fake-birth', acquired_at: Date.now() }));
    // Age lockDir well past ORPHAN_LOCK_WITHOUT_OWNER_MS so only the conservative probe guard prevents reaping.
    const oldTime = new Date(Date.now() - 60_000);
    await utimes(lockDir, oldTime, oldTime);

    const reapedOnProbeFailure = await reapDeadProcessLock(lockDir, {
      isAlive: async () => {
        throw new Error('ETIMEDOUT querying boot-filetime');
      },
    });
    expect(reapedOnProbeFailure).toBe(false);
    expect(existsSync(lockDir)).toBe(true);

    // Corrupt/null JSON marker with a fresh lockDir must not throw TypeError or steal the lock.
    const nowTime = new Date();
    await utimes(lockDir, nowTime, nowTime);
    await writeFile(ownerFile, 'null', 'utf8');
    const reapedOnFreshNull = await reapDeadProcessLock(lockDir, {
      isAlive: async () => false,
    });
    expect(reapedOnFreshNull).toBe(false);
    expect(existsSync(lockDir)).toBe(true);
  });
});
