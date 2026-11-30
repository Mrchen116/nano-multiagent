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

it('wakes the PA if ordinary readiness overlaps its last failing recovery attempt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'personal-dependency-'));
  const hosts = new Map<string, RuntimeSupervisor>();
  const ordinaryRestarting = latch(), allowOrdinary = latch(), ordinaryReady = latch();
  const lastFailure = latch(), releaseFailure = latch(), personalReady = latch();
  const errors: string[] = [];
  let ordinaryStarts = 0, rejectedSnapshots = 0, personalStarts = 0;
  let partitions: RuntimePartitions;
  const onError = (error: unknown) => {errors.push(String(error));};
  partitions = new RuntimePartitions({
    agents: [personal('target'), personal('sibling')], bindings: () => [], onError,
    create(partition) {
      const home = join(root, Buffer.from(partition.key).toString('hex'));
      const ordinary = partition.key === 'ordinary';
      const supervisor = new RuntimeSupervisor({
        home, cwd: home, onError,
        initialize: async rpc => {
          if (ordinary && ++ordinaryStarts === 2) {
            ordinaryRestarting.open();
            await allowOrdinary.promise;
          }
          if (!ordinary) {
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
            void partitions.resumeModelDependents(() => supervisor.available && supervisor.processInstanceId === instance);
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
    await personalReady.promise;
    expect(rejectedSnapshots).toBe(3);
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
