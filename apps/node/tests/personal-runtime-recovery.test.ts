import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { prepareProfile, RuntimeSupervisor } from '@nano/dsh-integration/client';
import type {AgentConfiguration} from '@nano/product-contracts';
import {RuntimePartitions} from '../src/runtime-partitions.js';

const personal = (id: string) => ({
  agentId: id, revision: '1', mode: 'global', provider: 'test', model: 'test',
  personal: {bindingId: id, ownerId: id, conversationId: id, epoch: 1},
}) as AgentConfiguration;

function latch() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return {open, promise};
}

it.each(['model snapshot', 'unrelated initialisation error'] as const)('handles ordinary readiness during the last PA failure (%s)', async failure => {
  const root = await mkdtemp(join(tmpdir(), 'personal-dependency-'));
  const hosts = new Map<string, RuntimeSupervisor>();
  const ordinaryRestarting = latch(), allowOrdinary = latch(), ordinaryReady = latch();
  const lastFailure = latch(), releaseFailure = latch(), personalReady = latch();
  const errors: string[] = [];
  let ordinaryStarts = 0, rejectedSnapshots = 0, personalStarts = 0, recoveryAttempts = 0;
  const wakeSettled = latch();
  let partitions: RuntimePartitions;
  const onError = (error: unknown) => {errors.push(String(error));};
  partitions = new RuntimePartitions({
    agents: [personal('target'), personal('sibling')], bindings: () => [], onError,
    create(partition) {
      const home = join(root, Buffer.from(partition.key).toString('hex'));
      const ordinary = partition.key === 'ordinary';
      const supervisor = new RuntimeSupervisor({
        home, cwd: home, onError,
        onLaunchAttempt: () => partitions.beginLaunchAttempt(partition),
        initialize: async rpc => {
          await partitions.waitForStartup(partition);
          if (ordinary && ++ordinaryStarts === 2) {
            ordinaryRestarting.open();
            await allowOrdinary.promise;
          }
          if (!ordinary) {
            if (partition.key === 'personal:target:1' && personalStarts > 0) {
              recoveryAttempts++;
              if (failure === 'unrelated initialisation error' && recoveryAttempts > 1) {
                if (recoveryAttempts === 3) {lastFailure.open(); await releaseFailure.promise;}
                throw new Error('cannot write runtime pid');
              }
            }
            let snapshot: unknown;
            try { snapshot = await partitions.personalModelSnapshot(partition); }
            catch (error) {
              if (partition.key === 'personal:target:1' && ++rejectedSnapshots === 3) {
                lastFailure.open();
                await releaseFailure.promise;
              }
              throw error;
            }
            await rpc.request('model.setup.sync', snapshot);
          }
          await rpc.request('initialize', {protocol: 1, agents: [], bindings: []});
        },
        onReady: async () => {
          if (ordinary && ordinaryStarts > 1) {
            const instance = supervisor.processInstanceId;
            void partitions.resumeModelDependents(() => supervisor.available && supervisor.processInstanceId === instance).finally(wakeSettled.open);
            ordinaryReady.open();
          }
          if (partition.key === 'personal:target:1' && ++personalStarts === 2) personalReady.open();
        },
        onUnavailable: async () => { partitions.unavailable(partition); },
      });
      hosts.set(partition.key, supervisor);
      return {
        get available() {return supervisor.available;},
        request: supervisor.request.bind(supervisor), handle: supervisor.handle.bind(supervisor),
        onNotification: supervisor.onNotification.bind(supervisor), shutdown: supervisor.shutdown.bind(supervisor),
        resumeAfterDependency: supervisor.resumeAfterDependency.bind(supervisor),
        start: async () => {await mkdir(home, {recursive: true}); await prepareProfile(home); await supervisor.start();},
      };
    },
  });
  try {
    await partitions.start();
    const ordinary = hosts.get('ordinary')!, target = hosts.get('personal:target:1')!, sibling = hosts.get('personal:sibling:1')!;
    const originalTarget = target.processInstanceId, originalSibling = sibling.processInstanceId;
    ordinary.process!.kill();
    await ordinaryRestarting.promise;
    target.process!.kill();
    await lastFailure.promise;
    allowOrdinary.open();
    await ordinaryReady.promise;
    expect(target.available).toBe(false);
    releaseFailure.open();
    await wakeSettled.promise;
    if (failure === 'model snapshot') {
      await personalReady.promise;
      expect(rejectedSnapshots).toBe(3);
      expect(target.available).toBe(true);
    } else {
      await expect.poll(() => errors.some(line => line.includes('restart limit reached'))).toBe(true);
      expect(recoveryAttempts).toBe(3);
      expect(target.available).toBe(false);
    }
    expect(errors.some(line => line.includes('restart limit reached'))).toBe(true);
    expect(target.processInstanceId).not.toBe(originalTarget);
    expect(sibling.processInstanceId).toBe(originalSibling);
    expect(sibling.available).toBe(true);
    await sibling.request('runtime.health', {});
  } finally {
    allowOrdinary.open(); releaseFailure.open();
    await partitions.shutdown();
    await rm(root, {recursive: true, force: true});
  }
}, 90_000);

it('drains the preloaded child on ordinary failure and retries without PA crash recovery', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-cold-start-'));
  const spawned = latch();
  const errors: unknown[] = [];
  let fail = true, launches = 0;
  let child!: RuntimeSupervisor;
  const partitions = new RuntimePartitions({
    agents: [personal('target')], bindings: () => [], onError: error => errors.push(error),
    create(partition) {
      const ordinary = partition.key === 'ordinary';
      const home = join(root, ordinary ? 'ordinary' : 'personal');
      const supervisor = new RuntimeSupervisor({
        home, cwd: home, onError: error => errors.push(error),
        initialize: async rpc => {
          if (ordinary && fail) {
            await spawned.promise;
            throw new Error('ordinary failed');
          }
          if (!ordinary) {
            launches++;
            spawned.open();
            await partitions.waitForStartup(partition);
            await rpc.request('model.setup.sync', await partitions.personalModelSnapshot(partition));
          }
          await rpc.request('initialize', {protocol: 1, agents: [], bindings: []});
        },
        onReady: async () => {},
      });
      if (!ordinary) child = supervisor;
      return supervisor;
    },
  });
  try {
    for (const name of ['ordinary', 'personal']) {
      const home = join(root, name);
      await mkdir(home);
      await prepareProfile(home);
    }
    const results = await Promise.allSettled([partitions.startAgent('target'), partitions.start()]);
    for (const result of results) expect(result).toMatchObject({status: 'rejected', reason: new Error('ordinary failed')});
    expect(child.process!.exitCode !== null || child.process!.signalCode !== null).toBe(true);
    expect(child.available).toBe(false);
    expect(launches).toBe(1);
    fail = false;
    await partitions.start();
    expect(child.available).toBe(true);
    expect(launches).toBe(2);
    expect(errors).toEqual([]);
  } finally {
    await partitions.shutdown();
    await rm(root, {recursive: true, force: true});
  }
});
