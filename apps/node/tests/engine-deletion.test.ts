import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { HostEventLedger } from '@nano/cli-runtime';
import { AgentDeletionLedger } from '../src/agent-deletion.js';
import { createAgentLifecycle } from '../src/agent-lifecycle-host.js';

it.each(['cli', 'cli-after-dsh', 'dsh-after-cli', 'conflict', 'reserved'])(
  'keeps native and host deletion manifests separate and retries CLI failure (%s)',
  async (kind) => {
    const home = mkdtempSync(join(tmpdir(), 'nano-engine-deletion-'));
    const deletionLedger = new AgentDeletionLedger(join(home, 'receipt.db'));
    const ledger = new HostEventLedger(home);
    const mixed = kind !== 'cli' && kind !== 'reserved';
    const currentDsh = kind === 'dsh-after-cli';
    const target = { agentId: 'a', mainRuntime: currentDsh ? 'dsh' : 'codex', agentHome: home };
    const agents = [target, { agentId: 'b', mainRuntime: 'dsh' }];
    const intent = { agent_id: 'a', operation_id: 'op', revision: 2 };
    const native = { agentId: 'a', version: 1, revision: 2, sessionIds: ['native'], entries: [] };
    const ordinary = {
      available: !mixed,
      request: vi.fn(async (method: string) =>
        method === 'agent.deletion.history'
          ? { sessionIds: mixed ? ['native'] : [] }
          : method === 'agent.disable'
            ? { confirmed: true }
            : method === 'agent.deletion.plan'
              ? native
              : { purged: true, sessionIds: ['native'] },
      ),
    };
    const cli = {
      request: vi.fn().mockRejectedValueOnce(new Error('ledger busy')).mockResolvedValue({ purged: true }),
      listAgentSessions: () => (currentDsh ? [] : [{ sessionId: 'cli' }]),
    };
    const purgeAgent = vi.fn();
    const cleanup = { purgeAgent };
    const runtime = {
      removeAgent: vi.fn(),
      startOrdinary: async () => {
        ordinary.available = true;
        return ordinary;
      },
    };
    const binding = (sessionId: string) => ({
      agentId: 'a',
      sessionId,
      revision: '1',
      cwd: home,
      ownerId: 'owner',
      conversationId: 'history:' + sessionId,
    });
    const report = vi.fn();
    const options = {
      agents,
      deletionLedger,
      configuration: {
        value: { node: { node_id: 'node' }, llm: { providers: [{}] } },
        agentHome: () => home,
        removeAgent: vi.fn(),
      },
      hosts: {
        runtime,
        supervisors: new Map([['ordinary', ordinary]]),
        cliMainRuntime: cli,
        cliDegradedAgents: new Set(),
        reclaimDormantOrdinary: async () => true,
      },
      connection: {
        relay: { request: report },
        localWorkHub: { revokeAgent: vi.fn() },
        workSync: { redacted: vi.fn() },
      },
      store: {
        ...cleanup,
        lifecycle: {
          snapshot: () => ({ revision: 2, applied_revision: 2, desired: 'disabled', observed: 'disabled' }),
        },
        bindings: () => [
          binding('cli'),
          ...(kind === 'reserved' ? [binding('new-cli')] : []),
          ...(mixed ? [binding('native')] : []),
          { ...binding('other'), agentId: 'b' },
        ],
      },
      inbox: {
        ...cleanup,
        deletionSessionIds: () => ['cli', ...(mixed ? ['native'] : [])],
        deletionWork: () => ({ entries: [] }),
        workStore: {
          allRegisteredSessions: () =>
            kind === 'conflict' ? [{ root_agent_id: 'b', session_id: 'cli', runtime: 'codex' }] : [],
        },
      },
      paRuntime: {},
      tools: { handoffStore: cleanup, hostCredentialVault: cleanup, hostDynamicMcp: { closeAgent: async () => {} } },
      hostScheduler: cleanup,
      managed: cleanup,
      managedEventSources: cleanup,
      eventInbox: cleanup,
      external: cleanup,
      heartbeat: cleanup,
      operations: cleanup,
      reportError: vi.fn(),
    };
    try {
      ledger.ensureSession({
        agentId: 'a',
        sessionId: 'cli',
        ownerId: 'owner',
        conversationId: 'chat',
        mainRuntime: 'codex',
        revision: '1',
        cwd: home,
      });
      ledger.close();
      const { deletions } = createAgentLifecycle(options as never);
      await deletions.apply(intent);
      if (kind === 'conflict') {
        expect(report).toHaveBeenLastCalledWith(
          'agent.deletion.report',
          expect.objectContaining({ state: 'failed', error_detail: 'Conflicting Agent ownership' }),
          expect.anything(),
        );
        expect(ordinary.request).not.toHaveBeenCalled();
        expect(cli.request).not.toHaveBeenCalled();
        return;
      }
      expect(report).toHaveBeenLastCalledWith(
        'agent.deletion.report',
        expect.objectContaining({ state: 'failed', error_detail: 'ledger busy' }),
        expect.anything(),
      );
      expect(runtime.removeAgent).not.toHaveBeenCalled();
      await deletions.apply(intent);
      expect(report).toHaveBeenLastCalledWith(
        'agent.deletion.report',
        expect.objectContaining({ state: 'deleted' }),
        expect.anything(),
      );
      if (mixed) {
        expect(ordinary.request).toHaveBeenCalledWith(
          'agent.deletion.plan',
          expect.objectContaining({ knownSessionIds: ['native'] }),
        );
        expect(ordinary.request).toHaveBeenCalledWith(
          'agent.deletion.purge',
          expect.objectContaining({ plan: native }),
        );
      } else if (kind === 'reserved') {
        expect(ordinary.request.mock.calls.map(([method]) => method)).toEqual(['agent.deletion.history']);
      } else expect(ordinary.request).not.toHaveBeenCalled();
      expect(agents.map((a) => a.agentId)).toEqual(['b']);
    } finally {
      deletionLedger.close();
      rmSync(home, { recursive: true, force: true });
    }
  },
);
