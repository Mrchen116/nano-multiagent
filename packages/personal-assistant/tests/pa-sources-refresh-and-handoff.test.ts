import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentConfiguration, RuntimeMethod, RuntimePort, SessionBinding } from '@nano/product-contracts';
import { GlobalAgent } from '../src/global-agent.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { TaskContext } from '../src/task-context.js';

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('PA memory.sources.refresh unconditional refresh (feat-1176 R1-C1)', () => {
  it('always refreshes pa.sources and calls knowledge.sources.sync even when personalAllowedSources cache is already warm', async () => {
    const dir = makeTempDir('nano-pa-refresh-');
    const store = new NodeStore(join(dir, 'node.sqlite3'), 'u_owner');
    const inbox = new InboxStore(join(dir, 'inbox.sqlite3'));
    const rawOwnerDm = 'conv-owner-dm';
    const rawProjGrp = 'conv-proj-grp';
    const paAgent: AgentConfiguration = {
      agentId: 'pa-1',
      agentHome: join(dir, 'pa-home'),
      workspace: join(dir, 'pa-ws'),
      mode: 'global',
      mainRuntime: 'codex',
      provider: 'codex',
      model: 'gpt-5',
      revision: 'rev-1',
      personal: { bindingId: 'pa-1', ownerId: 'u_owner', conversationId: rawOwnerDm, epoch: 1 },
    };
    mkdirSync(paAgent.workspace!, { recursive: true });
    const binding: SessionBinding = {
      agentId: paAgent.agentId,
      conversationId: `global:${paAgent.agentId}`,
      sessionId: 'sess-pa-1',
      ownerId: 'u_owner',
      cwd: paAgent.workspace!,
      revision: 'rev-1',
    };
    store.bind(binding);

    let paSourcesCalls = 0;
    let projExcluded = false;
    const syncedSnapshots: Array<{ revision: string; allowed: string[]; excluded: string[] }> = [];

    const mockRuntime: RuntimePort = {
      available: true,
      request: (async (method: RuntimeMethod, params: unknown) => {
        if (method === 'knowledge.sources.sync') {
          const p = params as { snapshot: { revision: string; allowed: string[]; excluded: string[] } };
          syncedSnapshots.push(p.snapshot);
          return { generation: syncedSnapshots.length };
        }
        return method === 'session.work.children'
          ? { children: [] }
          : { events: [], durable: true, status: 'idle', accepted: true };
      }) as RuntimePort['request'],
      onNotification: () => () => {},
      handle: () => {},
    };

    const mockRelay = {
      ready: true,
      async request(type: string) {
        if (type === 'pa.source.admit') {
          return {
            type: 'result',
            payload: { ok: true, result: { allowed: true, is_owner: true, delivery: 'participant', conversation_type: 'direct', channel: 'web' } },
          };
        }
        if (type === 'pa.sources') {
          paSourcesCalls += 1;
          return {
            type: 'result',
            payload: {
              ok: true,
              result: {
                policy: { revision: paSourcesCalls },
                items: [
                  { id: rawOwnerDm, excluded: false },
                  { id: rawProjGrp, excluded: projExcluded },
                ],
              },
            },
          };
        }
        if (type === 'task.context.sync') {
          return {
            type: 'result',
            payload: {
              ok: true,
              result: {
                through: 2,
                next: 2,
                revoked_message_ids: [],
                items: [
                  { message_id: 'msg-owner-1', conversation_id: rawOwnerDm, allowed: true },
                  { message_id: 'msg-proj-1', conversation_id: rawProjGrp, allowed: !projExcluded },
                ],
              },
            },
          };
        }
        return { type: 'result', payload: { ok: true, result: { items: [] } } };
      },
    };

    const product = new GlobalAgent({
      nodeId: 'node-1',
      ownerId: 'u_owner',
      agents: [paAgent],
      store,
      inbox,
      runtime: mockRuntime,
      relay: mockRelay as never,
      onError: err => { throw err; },
    });
    const taskContext = new TaskContext({
      nodeId: 'node-1',
      ownerId: 'u_owner',
      agents: [paAgent],
      store,
      inbox,
      runtime: mockRuntime,
      relay: mockRelay as never,
      refreshSources: async () => {},
    });
    product.attachTaskContext(taskContext);

    try {
      for (const [id, conv] of [['msg-owner-1', rawOwnerDm], ['msg-proj-1', rawProjGrp]] as const) {
        inbox.receive({
          agent_id: paAgent.agentId,
          conversation_id: conv,
          relay_task_id: `rt-${id}`,
          idempotency_key: `rt-${id}`,
          metadata: { conversation_type: conv === rawOwnerDm ? 'direct' : 'group' },
          message: {
            id,
            sender_user_id: 'u_owner',
            content: 'Owner closed proposed card',
            sender_type: 'system',
            created_at: '2026-12-26T10:00:00Z',
            attachments: [],
            system_notice: { kind: 'task_graph', conversation_id: conv, previous_status: 'proposed', status: 'closed', actor: { type: 'user', id: 'u_owner' } },
          },
        }, false);
      }

      // First call warms personalAllowedSources with both rawOwnerDm and rawProjGrp.
      const first = await product.call({
        operationId: 'op-1',
        callId: 'op-1',
        agentId: paAgent.agentId,
        sessionId: binding.sessionId,
        rootSessionId: binding.sessionId,
        ownerId: 'u_owner',
        method: 'memory.sources.refresh',
        args: { includePendingTaskContext: true },
      }) as { synchronized: boolean; pendingTaskContext?: Array<{ messageId: string }> };
      expect(first.synchronized).toBe(true);
      expect(paSourcesCalls).toBe(1);
      expect(syncedSnapshots).toHaveLength(1);
      expect(first.pendingTaskContext?.map(i => i.messageId)).toEqual(['msg-owner-1', 'msg-proj-1']);

      // Now IM excludes rawProjGrp! Second refresh MUST NOT short-circuit on cached personalAllowedSources!
      projExcluded = true;
      const second = await product.call({
        operationId: 'op-2',
        callId: 'op-2',
        agentId: paAgent.agentId,
        sessionId: binding.sessionId,
        rootSessionId: binding.sessionId,
        ownerId: 'u_owner',
        method: 'memory.sources.refresh',
        args: { includePendingTaskContext: true },
      }) as { synchronized: boolean; pendingTaskContext?: Array<{ messageId: string }> };
      expect(second.synchronized).toBe(true);
      expect(paSourcesCalls).toBe(2);
      expect(syncedSnapshots).toHaveLength(2);
      expect(syncedSnapshots[1]!.excluded).toHaveLength(1);
      expect(second.pendingTaskContext?.map(i => i.messageId)).toEqual(['msg-owner-1']);
    } finally {
      store.close();
      inbox.close();
    }
  });
});
