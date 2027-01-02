import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { agentConfigurationFingerprint, canonicalAgentConfiguration, type AgentConfiguration } from '@nano/product-contracts';
import { NodeStore } from '@nano/personal-assistant';
import { createAgentConfiguration } from '../src/agent-configuration-service.js';

const personal = { ownerId: 'owner', conversationId: 'dm', bindingId: 'pa-1', epoch: 1 };
async function fixture(mode: 'single_thread'|'global', architecture: boolean, toRuntime: 'claude'|'codex'|'dsh',
  nextIdentity?: typeof personal, fromRuntime: 'codex'|'dsh' = 'codex') {
  const home = await mkdtemp(join(tmpdir(), 'nano-recovery-switch-'));
  let current = canonicalAgentConfiguration({agent_id: 'a', work_mode: mode, main_runtime: fromRuntime, personal_agent: nextIdentity ? personal : undefined});
  const candidate = canonicalAgentConfiguration({
    ...current, main_runtime: toRuntime, personal_agent: nextIdentity, ...(architecture ? { execution_mode: 'native' } : {}),
  });
  const intent = { operation_id: 'op', agent: candidate, expected_previous_fingerprint: agentConfigurationFingerprint(current),
    candidate_fingerprint: agentConfigurationFingerprint(candidate), runtime_verification: { ticket: 'verified' } };
  const runtimeConfig = (value: typeof current): AgentConfiguration => ({
    agentId: 'a', mode, personal: value.personal_agent, mainRuntime: value.main_runtime, executionMode: value.execution_mode,
    provider: value.main_runtime, model: 'm', revision: agentConfigurationFingerprint(value), workspace: home, agentHome: home,
  });
  const conversationId = mode === 'global' ? 'global:a' : 'chat';
  let store = new NodeStore(join(home, 'sessions.sqlite'), 'owner');
  store.bind({ agentId: 'a', ownerId: 'owner', conversationId, sessionId: 'old', revision: '1', cwd: home });
  const handoffStore = { save: vi.fn(), consume: vi.fn() };
  const globalAgent = {
    holdRecovery: vi.fn(), settleRecovery: vi.fn(), releaseRecovery: vi.fn(), recordRuntimeSwitch: vi.fn(),
  };
  const snapshot = vi.fn(async () => ({ busy: false, summary: 'legacy' }));
  const cliMainRuntime = {
    unregisterAgent: vi.fn(), exportDreamingHandoff: vi.fn(), importDreamingHandoff: vi.fn(),
    recoverAgent: vi.fn(), releaseRecovery: vi.fn(), drainAgent: vi.fn(), exportHandoffSummary: vi.fn(() => 'old summary'),
  };
  const hostScheduler = { importLegacyDshSchedules: vi.fn(), rebindAgentSessions: vi.fn() };
  let interrupt: 'beforePersist'|'persistAckLost'|'afterPersist'|'afterRotation'|undefined;
  let service: ReturnType<typeof createAgentConfiguration>;
  const start = () => createAgentConfiguration({
    home, store, handoffStore, hostScheduler, agents: [runtimeConfig(current)],
    configuration: {
      value: {node: {node_id:'n'}}, current: () => current, runtime: runtimeConfig, resolve: async () => candidate,
      releaseWorkspace: vi.fn(), isFreshDefaultWorkspace: () => false,
      persist: async () => {
        if (interrupt === 'beforePersist') throw new Error(interrupt);
        current = candidate;
        if (interrupt === 'persistAckLost') throw new Error(interrupt);
      },
    },
    workerModelCatalog: { snapshot: async () => [] }, verification: { consume: async () => true },
    deletionLedger: { read: vi.fn() }, health: { begin: vi.fn() }, recovery: { reportPersonalAvailability: vi.fn() },
    inbox: { isDeletedAgent: () => false, readAgentHealth: vi.fn(), architectureHandoff: () => 'architecture background' },
    heartbeat: { release: vi.fn() }, scheduleDeletions: { recover: vi.fn() },
    paRuntime: { globalAgent, proactive: { hold: () => true, release: vi.fn() }, tasks: { recoverStops: vi.fn(), changed: vi.fn() } },
    hosts: {
      cliMainRuntime, reclaimDormantOrdinary: async () => {},
      runtime: {
        forAgent: () => ({ key: 'ordinary', runtime: { available: true, request: snapshot } }),
        availableFor: () => true,
        request: async (method: string) => {
          if (method === 'configuration.prepare') return {ready: true};
          if (method === 'configuration.apply') {
            if (interrupt === 'afterRotation') throw new Error(interrupt);
            return { effective: true };
          }
        },
      },
    },
    reportError: vi.fn(),
  } as unknown as Parameters<typeof createAgentConfiguration>[0]);
  service = start();
  return {
    intent, snapshot, cliMainRuntime, handoffStore, globalAgent, hostScheduler,
    get store() { return store; },
    rebind(identity: typeof personal, displayName = current.display_name) {
      current = { ...current, personal_agent: identity, display_name: displayName };
    },
    get service() { return service; },
    interruptAt(stage: typeof interrupt) {
      interrupt = stage;
      if (stage === 'afterPersist') cliMainRuntime.drainAgent.mockRejectedValueOnce(new Error(stage));
    },
    async restart() {
      await service.operations.close();
      store.close();
      store = new NodeStore(join(home, 'sessions.sqlite'), 'owner');
      interrupt = undefined;
      service = start();
      await service.restorePending();
    },
    async close() {
      await service.operations.close();
      store.close();
      await rm(home, { recursive: true, force: true });
    },
  };
}

it.each(['beforePersist','afterPersist','afterRotation'] as const)('recovers a SingleThread switch interrupted at %s', async stage => {
  const f = await fixture('single_thread', false, 'claude');
  try {
    f.interruptAt(stage);
    await expect(f.service.operations.handle('apply', f.intent)).rejects.toThrow(stage);
    const pending = f.service.operations.pending()[0]!;
    expect(pending.switch).toMatchObject({ fromRuntime: 'codex', toRuntime: 'claude', operationId: 'op', personal: null });
    const target = pending.switch!.bindings[0]!.newSessionId;
    expect(f.store.bindingFor('a','chat')?.sessionId).toBe(stage === 'afterRotation' ? target : 'old');
    expect(f.service.isRecovering('a')).toBe(stage !== 'beforePersist');
    await f.restart();
    expect(f.service.isRecovering('a')).toBe(true);
    expect(() => f.store.bind({ ...f.store.bindingFor('a', 'chat')!, conversationId: 'late', sessionId: 'late' })).toThrow('reconnecting');
    await expect(f.service.operations.handle('apply', {...f.intent, operation_id: 'competing'}))
      .resolves.toMatchObject({ status: 'rejected', error_code: 'agent_busy' });
    await f.service.operations.recover();
    expect(f.service.operations.status('op').status).toBe('applied');
    expect(f.service.isRecovering('a')).toBe(false);
    expect(f.store.bindingFor('a','chat')?.sessionId).toBe(target);
    expect(f.store.handoffSource(target)?.sessionId).toBe('old');
    expect(f.store.bindings('a')).toHaveLength(2);
    expect(f.cliMainRuntime.exportHandoffSummary).not.toHaveBeenCalled();
    expect(f.handoffStore.save).not.toHaveBeenCalled();
    expect(f.handoffStore.consume).toHaveBeenCalledWith('a', 'chat');
    expect(f.hostScheduler.rebindAgentSessions).toHaveBeenCalledWith('a', target, 'old');
  } finally { await f.close(); }
});

it('replays /new-retained reset session rebinds after an interrupted SingleThread rotation', async () => {
  const f = await fixture('single_thread', false, 'claude');
  try {
    // Simulate `/new` before runtime switch: `old` is moved to history:old while keeping binding.conversationId='chat'.
    const oldBinding = f.store.bindingFor('a', 'chat')!;
    f.store.reset(oldBinding, { ...oldBinding, sessionId: 'current' }, 'cmd-new');
    expect(f.store.bindingFor('a', 'chat')?.sessionId).toBe('current');
    f.interruptAt('afterRotation');
    await expect(f.service.operations.handle('apply', f.intent)).rejects.toThrow('afterRotation');
    const pending = f.service.operations.pending()[0]!;
    const target = pending.switch!.bindings[0]!.newSessionId;
    expect(pending.switch!.bindings[0]!.retiredResetSessionIds).toEqual(['old']);
    f.hostScheduler.rebindAgentSessions.mockClear();
    await f.restart();
    await f.service.operations.recover();
    expect(f.service.operations.status('op').status).toBe('applied');
    expect(f.hostScheduler.rebindAgentSessions).toHaveBeenCalledWith('a', target, 'current');
    expect(f.hostScheduler.rebindAgentSessions).toHaveBeenCalledWith('a', target, 'old');
  } finally { await f.close(); }
});

it.each([false, true])('recovers a Global switch with architecture change %s without saving a second summary', async mixed => {
  const f = await fixture('global', mixed, 'claude');
  try {
    f.interruptAt('afterRotation');
    await expect(f.service.operations.handle('apply', f.intent)).rejects.toThrow('afterRotation');
    const target = f.store.bindingFor('a','global:a')!;
    expect(target.sessionId).not.toBe('old');
    await f.restart();
    await f.service.operations.recover();
    expect(f.cliMainRuntime.recoverAgent).toHaveBeenCalledExactlyOnceWith('a', true, mixed, undefined);
    expect(f.store.handoffSource(target.sessionId)?.runtime).toBe('codex');
    expect(f.handoffStore.save).not.toHaveBeenCalled();
    expect(f.globalAgent.recordRuntimeSwitch).toHaveBeenCalledTimes(2);
    expect(f.globalAgent.recordRuntimeSwitch.mock.calls[1]).toEqual(f.globalAgent.recordRuntimeSwitch.mock.calls[0]);
    expect(f.service.isRecovering('a')).toBe(false);
  } finally { await f.close(); }
});

it('retains the pure architecture handoff and does not create a runtime link', async () => {
  const f = await fixture('global', true, 'codex');
  try {
    await expect(f.service.operations.handle('apply', f.intent)).resolves.toMatchObject({ status: 'applied' });
    expect(f.handoffStore.save).toHaveBeenCalledWith(expect.objectContaining({content:'architecture background'}));
    expect(f.store.handoffSource(f.store.bindingFor('a', 'global:a')!.sessionId)).toBeUndefined();
  } finally { await f.close(); }
});

it.each([
  ['persistAckLost', { ...personal, epoch: 2 }],
  ['persistAckLost', { ...personal, bindingId: 'pa-2' }],
  ['afterRotation', { ...personal, epoch: 2 }],
] as const)('restores configuration without carrying history across PA rebinding after %s %#', async (stage, identity) => {
    const f = await fixture('global', false, 'dsh', personal);
    try {
      f.interruptAt(stage);
      await expect(f.service.operations.handle('apply', f.intent)).rejects.toThrow(stage);
      expect(f.service.isRecovering('a')).toBe(true);
      f.rebind(identity);
      f.cliMainRuntime.exportDreamingHandoff.mockClear();
      await f.restart();
      const plan = f.service.operations.pending()[0]!.switch!;
      expect(plan.personal).toEqual({ bindingId: 'pa-1', epoch: 1 });
      await f.service.operations.recover();
      expect(f.service.operations.status('op')).toMatchObject({ status: 'applied', agent: { personal_agent: identity } });
      const target = f.store.bindingFor('a', 'global:a')!;
      expect(target.sessionId).toBe(plan.bindings[0]!.newSessionId);
      expect(f.store.handoffSource(target.sessionId)).toBeUndefined();
      expect(f.cliMainRuntime.exportDreamingHandoff).not.toHaveBeenCalled();
      expect(f.cliMainRuntime.unregisterAgent).toHaveBeenCalledWith('a');
    } finally { await f.close(); }
  },
);

it('rechecks chats added after a failed persist but keeps the original replacement identity', async () => {
  const f = await fixture('single_thread', false, 'codex', undefined, 'dsh');
  try {
    f.interruptAt('beforePersist');
    await expect(f.service.operations.handle('apply', f.intent)).rejects.toThrow('beforePersist');
    const original = f.service.operations.pending()[0]!.switch!.bindings[0]!;
    f.store.bind({ ...f.store.bindingFor('a', 'chat')!, conversationId: 'second', sessionId: 'added' });
    await f.restart();
    await f.service.operations.recover();
    expect(f.snapshot).toHaveBeenCalledWith('session.handoff.snapshot', {agentId: 'a', sessionId: 'added', maxBytes: 0});
    expect(f.store.bindingFor('a','chat')?.sessionId).toBe(original.newSessionId);
    expect(f.store.handoffSource(f.store.bindingFor('a', 'second')!.sessionId)?.sessionId).toBe('added');
    expect(f.hostScheduler.importLegacyDshSchedules).toHaveBeenCalledWith('a');
    expect(f.handoffStore.save).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('keeps active DSH workflow protection and releases the barrier after rejecting preparation', async () => {
  const f = await fixture('single_thread', false, 'codex', undefined, 'dsh');
  try {
    f.snapshot.mockResolvedValueOnce({ busy: true, summary: '' });
    await expect(f.service.operations.handle('apply', f.intent)).resolves.toMatchObject({
      status: 'rejected', error_code: 'capability_in_use',
    });
    expect(f.service.isRecovering('a')).toBe(false);
    expect(f.store.bindingFor('a','chat')?.sessionId).toBe('old');
  } finally { await f.close(); }
});

it('preserves optimistic conflict handling for drift beyond a reissued personal identity', async () => {
  const f = await fixture('global', false, 'dsh', personal);
  try {
    f.interruptAt('persistAckLost');
    await expect(f.service.operations.handle('apply', f.intent)).rejects.toThrow('persistAckLost');
    f.rebind({ ...personal, epoch: 2 }, 'different');
    await f.restart();
    await f.service.operations.recover();
    expect(f.service.operations.status('op')).toMatchObject({ status: 'rejected', error_code: 'operation_conflict' });
    expect(f.service.isRecovering('a')).toBe(false);
    expect(f.store.bindingFor('a', 'global:a')?.sessionId).toBe('old');
  } finally { await f.close(); }
});

it('does not retire a SingleThread root with unsettled local delivery work', async () => {
  const f = await fixture('single_thread', false, 'dsh');
  try {
    f.store.receive('old', {agent_id:'a',conversation_id:'chat',relay_task_id:'r',idempotency_key:'r',
      metadata:{conversation_type:'direct'},message:{id:'r',content:'request',sender_type:'user',sender_user_id:'owner',attachments:[]}});
    await expect(f.service.operations.handle('apply', f.intent)).resolves.toMatchObject({status:'rejected',error_code:'agent_busy'});
    expect(f.store.bindingFor('a','chat')?.sessionId).toBe('old');
    expect(f.service.isRecovering('a')).toBe(false);
  } finally { await f.close(); }
});
