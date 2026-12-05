import { describe, expect, it } from 'vitest';
import type { AgentConfiguration, RelayInput, TaskResponsibility } from '@nano/product-contracts';
import { createGlobalAgent, agentSessionStores } from './global-agent-fixture.js';
import type { ProductCall } from '../src/global-agent.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';
import { TaskExecution } from '../src/task-execution.js';
import { MAX_AGENT_ID_LENGTH, splitThreadTarget } from '../src/tool-references.js';

const runtime = {
  onNotification: () => () => {},
  request: async (method: string) =>
    method === 'session.work.children' ? { children: [] } : { events: [], durable: true, status: 'idle' },
};

const LONG_CONV = 'conv_1234567890abcdef1234567890ab';
const LONG_ROOT = 'msg_root_9876543210fedcba98765432';
const LONG_EXT = 'external:personal-agent:feishu:cli_a449d9dfb789cd8:dm:ou_2c73e759316310c16a2ddf99fdec10ff';

function assertShortTarget(target: unknown): { base: string; root?: string } {
  expect(typeof target).toBe('string');
  const parsed = splitThreadTarget(target as string);
  expect(parsed.base.length).toBeGreaterThan(0);
  expect(parsed.base.length).toBeLessThanOrEqual(MAX_AGENT_ID_LENGTH);
  if (parsed.root !== undefined) {
    expect(parsed.root.length).toBeGreaterThan(0);
    expect(parsed.root.length).toBeLessThanOrEqual(MAX_AGENT_ID_LENGTH);
  }
  return parsed;
}

describe('personal-assistant task thread affinity', () => {
  it('splits thread targets on task_graph create only, handles single_thread current:<root>, and rejects global current:<root>', async () => {
    const { store, inbox } = agentSessionStores({
      agentId: 'alice',
      sessionId: 'main',
      ownerId: 'owner',
      conversationId: 'global:alice',
      cwd: '/tmp',
      revision: '1',
    });
    store.bind({
      agentId: 'solo',
      sessionId: 'solo-main',
      ownerId: 'owner',
      conversationId: LONG_CONV,
      cwd: '/tmp',
      revision: '1',
    });
    store.aliasConversation('alice', 'shadow_conv_1234567890', LONG_EXT);

    const observed: { action: string; args: Record<string, unknown> }[] = [];
    const product = createGlobalAgent({
      store,
      inbox,
      runtime,
      agents: [
        { agentId: 'alice', workspace: '/tmp', revision: '1', provider: 'test', model: 'test', mode: 'global', features: { task_graph: true } },
        { agentId: 'solo', workspace: '/tmp', revision: '1', provider: 'test', model: 'test', mode: 'single_thread', features: { task_graph: true } },
      ],
      relay: {
        async request(type, payload) {
          if (type === 'agent.session.ensure') return { type: 'ack', payload: {} };
          if (type === 'task_graph.command') {
            observed.push({ action: String(payload.action), args: payload.args as Record<string, unknown> });
            return {
              type: 'result',
              payload: {
                ok: true,
                result: {
                  graph_id: 'tg_1',
                  conversation_id: (payload.args as Record<string, unknown>).conversation_id ?? LONG_CONV,
                  thread_root_id: (payload.args as Record<string, unknown>).thread_root_id ?? LONG_ROOT,
                  feedback: {
                    conversation_id: (payload.args as Record<string, unknown>).conversation_id ?? LONG_CONV,
                    thread_root_id: LONG_ROOT,
                    tasks: [{ node_id: 'n1', title: 'T', status: 'in_review' }],
                  },
                },
              },
            };
          }
          throw new Error(`Unexpected relay ${type}`);
        },
      },
    });

    const callAs = (agentId: string, sessionId: string, args: Record<string, unknown>) =>
      product.call({
        method: 'task_graph',
        args,
        agentId,
        ownerId: 'owner',
        sessionId,
        rootSessionId: sessionId,
        callId: 'c1',
        operationId: `${sessionId}:c1`,
      }) as Promise<any>;

    try {
      const shortChat = store.toolReferences.conversationRef('alice', LONG_CONV);
      const shortRoot = store.toolReferences.messageRef('alice', LONG_ROOT);

      // Global create with <chat>:<root> forwards conversation_id + thread_root_id and projects delivery_target
      const created = await callAs('alice', 'main', {
        action: 'create',
        target: `${shortChat}:${shortRoot}`,
        title: 'Thread work',
        request_key: 'rk-create',
      });
      expect(observed[0]).toEqual({
        action: 'create',
        args: expect.objectContaining({
          conversation_id: LONG_CONV,
          thread_root_id: LONG_ROOT,
        }),
      });
      expect(created.ok).toBe(true);
      expect(created.result.conversation_id).toBe(shortChat);
      expect(created.result.thread_root_id).toBe(shortRoot);
      expect(created.result.delivery_target).toBe(`${shortChat}:${shortRoot}`);
      expect(created.result.feedback.delivery_target).toBe(`${shortChat}:${shortRoot}`);
      assertShortTarget(created.result.delivery_target);

      // Global apply with <chat>:<root> resolves conversation_id without injecting thread_root_id
      await callAs('alice', 'main', {
        action: 'apply',
        target: `${shortChat}:${shortRoot}`,
        graph_id: 'tg_1',
        base_revision: 1,
        request_key: 'rk-apply',
        change_note: 'Update',
        operations: [],
      });
      expect(observed[1].action).toBe('apply');
      expect(observed[1].args.conversation_id).toBe(LONG_CONV);
      expect(observed[1].args).not.toHaveProperty('thread_root_id');

      // Global create with literal current or current:<root> fails with conversation_required
      for (const badTarget of ['current', `current:${shortRoot}`]) {
        const res = await callAs('alice', 'main', {
          action: 'create',
          target: badTarget,
          title: 'Bad current',
          request_key: `rk-${badTarget}`,
        });
        expect(res).toMatchObject({ ok: false, error: { code: 'conversation_required' } });
      }

      // SingleThread create with current:<root> resolves bound conversation_id + thread_root_id
      const soloRoot = store.toolReferences.messageRef('solo', LONG_ROOT);
      await callAs('solo', 'solo-main', {
        action: 'create',
        target: `current:${soloRoot}`,
        title: 'Solo thread work',
        request_key: 'rk-solo',
      });
      expect(observed[2]).toEqual({
        action: 'create',
        args: expect.objectContaining({
          conversation_id: LONG_CONV,
          thread_root_id: LONG_ROOT,
        }),
      });

      // External target <ext>:<root> resolves shadow conversation_id and forwards thread_root_id on create
      const extRef = store.toolReferences.conversationRef('alice', LONG_EXT);
      await callAs('alice', 'main', {
        action: 'create',
        target: `${extRef}:${shortRoot}`,
        title: 'External thread attempt',
        request_key: 'rk-ext',
      });
      expect(observed[3]).toEqual({
        action: 'create',
        args: expect.objectContaining({
          conversation_id: 'shadow_conv_1234567890',
          thread_root_id: LONG_ROOT,
        }),
      });
    } finally {
      await product.stop();
      inbox.close();
      store.close();
    }
  });

  it('projects short thread_root_id and matching delivery_target across toolReferences, task-context, and TaskExecution snapshot', async () => {
    const store = new NodeStore(':memory:', 'owner');
    const inbox = new InboxStore(':memory:');
    inbox.attachToolReferences(store.toolReferences);
    try {
      // 1. toolReferences.result for task_graph (get / list / feedback / null thread)
      const getOut = store.toolReferences.result('alice', 'task_graph', {
        graph_id: 'tg_1',
        conversation: { id: LONG_CONV, title: 'DM' },
        thread_root_id: LONG_ROOT,
        items: [
          { graph_id: 'tg_2', conversation: { id: LONG_CONV }, thread_root_id: LONG_ROOT },
          { graph_id: 'tg_3', conversation: { id: LONG_CONV }, thread_root_id: null },
        ],
      }) as any;
      const expectedConv = store.toolReferences.conversationRef('alice', LONG_CONV);
      const expectedRoot = store.toolReferences.messageRef('alice', LONG_ROOT);
      expect(getOut.conversation.id).toBe(expectedConv);
      expect(getOut.thread_root_id).toBe(expectedRoot);
      expect(getOut.delivery_target).toBe(`${expectedConv}:${expectedRoot}`);
      expect(getOut.items[0].delivery_target).toBe(`${expectedConv}:${expectedRoot}`);
      expect(getOut.items[1].thread_root_id).toBeNull();
      expect(getOut.items[1].delivery_target).toBe(expectedConv);
      assertShortTarget(getOut.delivery_target);

      // 2. inbox pendingSystemContext emits short thread_root_message_id and delivery_target
      const relayInput: RelayInput = {
        agent_id: 'alice',
        conversation_id: LONG_CONV,
        relay_task_id: 'r1',
        idempotency_key: 'r1',
        metadata: { conversation_type: 'direct', thread_root_message_id: LONG_ROOT, task_context: true },
        message: {
          id: 'sys_msg_1',
          content: 'Owner: Task updated',
          sender_type: 'system',
          sender_user_id: 'system',
          attachments: [],
          system_notice: { kind: 'task_graph', graph_id: 'tg_1', node_id: 'n1', revision: 2 },
        },
      };
      inbox.receive(relayInput, true);
      const entry = inbox.prepareSystemContext('alice', 'main')[0]!;
      const text = entry.content.map(part => ('text' in part ? part.text : '')).join('\n');
      expect(text).toContain('Keep replies inside that conversation');
      expect(text).toContain('delivery_target');
      const jsonLine = text.split('\n').find(l => l.startsWith('{'))!;
      const payload = JSON.parse(jsonLine);
      expect(payload.conversation_id).toBe(expectedConv);
      expect(payload.thread_root_message_id).toBe(expectedRoot);
      expect(payload.delivery_target).toBe(`${expectedConv}:${expectedRoot}`);
      assertShortTarget(payload.delivery_target);

      // 3. TaskExecution.snapshot projects short conversation_ref, thread_root_id, delivery_target
      const agent: AgentConfiguration = {
        agentId: 'alice',
        mode: 'global',
        workspace: '/tmp',
        revision: '1',
        provider: 'p',
        model: 'm',
        features: { task_graph: true },
      };
      store.bind({ agentId: 'alice', sessionId: 'main', ownerId: 'owner', conversationId: 'global:alice', cwd: '/tmp', revision: '1' });
      const rawTask: TaskResponsibility = {
        graph_id: 'tg_1',
        node_id: 'n1',
        title: 'Follow up in thread',
        status: 'doing',
        revision: 2,
        updated_at: '2026-12-06T00:00:00Z',
        conversation: { id: LONG_CONV },
        thread_root_id: LONG_ROOT,
        relative_url: '/tasks/tg_1',
        doing_wake: { revision: 2, at: '2026-12-06T00:00:00Z', actor: { type: 'user', id: 'owner' }, assignee_id: 'alice' },
      };
      const exec = new TaskExecution({
        nodeId: 'node',
        ownerId: 'owner',
        store,
        agents: [agent],
        drain: async () => {},
        context: async () => ({ messages: [], revoked: [] }),
        runtime: { onNotification: () => () => {}, request: async () => ({}) },
        relay: {
          request: async () => ({ type: 'result', payload: { ok: true, result: { items: [rawTask] } } }),
        },
      });
      const snap = await exec.snapshot({ sessionId: 'main', agentId: 'alice', ownerId: 'owner' });
      expect(snap.kind).toBe('continue');
      expect(snap.tasks[0]).toMatchObject({
        conversation: { id: LONG_CONV },
        conversation_ref: expectedConv,
        thread_root_id: expectedRoot,
        delivery_target: `${expectedConv}:${expectedRoot}`,
      });
      assertShortTarget(snap.tasks[0].delivery_target);
    } finally {
      inbox.close();
      store.close();
    }
  });
});
