import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { AgentDeletionLedger } from '../src/agent-deletion.js';
import { createAgentLifecycle } from '../src/agent-lifecycle-host.js';
import { RuntimePartitions } from '../src/runtime-partitions.js';

it.each(['dsh-pa', 'cli-mixed-pa'])('tears down isolated PA partition and directory without touching ordinary (%s)', async (mode) => {
  const home = mkdtempSync(join(tmpdir(), 'nano-pa-delete-'));
  try {
    const partitionKey = 'personal:bind-pa-1:3';
    const partitionDir = join(home, 'pa', Buffer.from(partitionKey).toString('base64url'));
    mkdirSync(partitionDir, { recursive: true });
    writeFileSync(join(partitionDir, 'runtime.pid'), '99999');

    const deletionLedger = new AgentDeletionLedger(join(home, 'receipt.db'));
    const paAgent = {
      agentId: 'pa_1',
      mainRuntime: mode === 'dsh-pa' ? 'dsh' : 'codex',
      agentHome: join(home, 'agents', 'pa_1'),
      personal: { bindingId: 'bind-pa-1', ownerId: 'owner-1', conversationId: 'c-pa', epoch: 3 },
    };
    const sibling = { agentId: 'sibling', mainRuntime: 'dsh' };
    const agents = [paAgent, sibling];

    const startOrdinary = vi.fn(async () => {
      throw new Error('PA deletion must never wake or touch ordinary partition');
    });
    const paShutdown = vi.fn(async () => {});
    const removeAgent = vi.fn();
    const disposePartition = vi.fn(async () => {});
    const removeDirectorySafely = vi.fn(async (dir: string) => {
      rmSync(dir, { recursive: true, force: true });
    });
    const partitions = new Map<string, any>();
    const supervisors = new Map<string, any>();
    const runningSessionsByPartition = new Map<string, Set<string>>();
    const removePartition = vi.fn((key: string) => {
      partitions.delete(key);
    });
    if (mode === 'dsh-pa') {
      partitions.set(partitionKey, { key: partitionKey, runtime: { shutdown: paShutdown } });
      supervisors.set(partitionKey, { shutdown: paShutdown });
      runningSessionsByPartition.set(partitionKey, new Set(['s-pa']));
    }

    const cliPurge = vi.fn(async () => ({ purged: true }));
    const cleanup = { purgeAgent: vi.fn() };
    const report = vi.fn(async () => ({ payload: {} }));

    const { deletions } = createAgentLifecycle({
      home,
      agents: agents as any,
      deletionLedger,
      configuration: {
        value: { node: { node_id: 'node-1' }, llm: { providers: [] } },
        agentHome: (id: string) => join(home, 'agents', id),
        removeAgent: vi.fn(async () => {}),
        removeDirectorySafely,
      } as any,
      hosts: {
        runtime: {
          partitions,
          removePartition,
          removeAgent,
          startOrdinary,
        },
        supervisors,
        runningSessionsByPartition,
        cliMainRuntime: { request: cliPurge },
        reclaimDormantOrdinary: async () => false,
      } as any,
      recovery: { disposePartition },
      connection: {
        relay: { request: report },
        localWorkHub: { revokeAgent: vi.fn() },
        workSync: { redacted: vi.fn() },
      } as any,
      store: {
        ...cleanup,
        lifecycle: {
          snapshot: () => ({ revision: 2, applied_revision: 2, desired: 'disabled', observed: 'disabled' }),
        },
        bindings: () => [
          { agentId: 'pa_1', sessionId: 's-pa', revision: '1', cwd: home, ownerId: 'owner-1', conversationId: 'c-pa' },
          { agentId: 'sibling', sessionId: 's-sib', revision: '1', cwd: home, ownerId: 'owner-1', conversationId: 'c-sib' },
        ],
      } as any,
      inbox: {
        ...cleanup,
        deletionSessionIds: () => ['s-pa'],
        deletionWork: () => ({ journal_id: 'j1', entries: [] }),
        workStore: { allRegisteredSessions: () => [] },
      } as any,
      eventInbox: cleanup as any,
      machineBoot: 'boot-1',
      paRuntime: { tasks: {}, globalAgent: {} } as any,
      tools: { handoffStore: cleanup, hostCredentialVault: cleanup, hostDynamicMcp: { closeAgent: async () => {} } } as any,
      hostScheduler: cleanup as any,
      managed: cleanup as any,
      managedEventSources: cleanup as any,
      external: cleanup as any,
      heartbeat: cleanup as any,
      operations: { ...cleanup, pending: () => [] } as any,
      workerApprovals: cleanup as any,
      product: cleanup as any,
      admitted: async (fn) => fn(),
      reportError: vi.fn(),
      isRecovering: () => false,
      updating: () => false,
    });

    await deletions.apply({ agent_id: 'pa_1', operation_id: 'op-pa-del', revision: 2 });

    expect(startOrdinary).not.toHaveBeenCalled();
    expect(disposePartition).toHaveBeenCalledWith(partitionKey);
    expect(runningSessionsByPartition.has(partitionKey)).toBe(false);
    if (mode === 'dsh-pa') {
      expect(paShutdown).toHaveBeenCalledTimes(1);
      expect(removePartition).toHaveBeenCalledWith(partitionKey);
      expect(supervisors.has(partitionKey)).toBe(false);
    }
    expect(cliPurge).toHaveBeenCalled();
    expect(removeDirectorySafely).toHaveBeenCalledWith(partitionDir, 'op-pa-del', 'pa-partition');
    expect(existsSync(partitionDir)).toBe(false);
    expect(agents.map((a) => a.agentId)).toEqual(['sibling']);
    expect(report).toHaveBeenCalledWith(
      'agent.deletion.report',
      expect.objectContaining({ agent_id: 'pa_1', operation_id: 'op-pa-del', state: 'deleted' }),
      { priority: 'control' },
    );
    deletionLedger.close();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it('skips starting retired personal partitions on cold boot recovery', async () => {
  const started: string[] = [];
  const paConfig = {
    agentId: 'pa_retired',
    mainRuntime: 'dsh',
    personal: { bindingId: 'b-ret', ownerId: 'o1', conversationId: 'c1', epoch: 1 },
  } as any;
  const partitions = new RuntimePartitions({
    agents: [paConfig],
    bindings: () => [],
    onError: vi.fn(),
    retired: (id) => id === 'pa_retired',
    create: (partition) => ({
      available: false,
      request: vi.fn(async () => ({})),
      onNotification: () => () => {},
      handle: vi.fn(),
      start: async () => {
        started.push(partition.key);
      },
      resumeAfterDependency: async () => {},
      shutdown: async () => {},
    }),
  });
  await partitions.start();
  expect(started).toEqual(['ordinary']);
});
