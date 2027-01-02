import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NanoEvaluationOptions, NanoEvaluationProduct } from '@nano/dsh-integration/evaluation';
import { EvaluationChat } from '@nano/im-server/evaluation';
import {
  assemblePersonalAssistantRuntime,
  InboxStore,
  NodeStore,
  type GlobalAgent,
  type ProductCall,
  type TaskContext,
} from '@nano/personal-assistant';

type ProductOptions = Parameters<NanoEvaluationOptions['createProduct']>[0];

/** Compose a case-local PA and durable IM chat with the benchmark's own question timestamps. */
export function createOwnerChatProduct(
  options: ProductOptions,
  questionDate: (raw: string) => { timestamp: number; createdAt: string },
  unavailableOperation: (type: string) => string,
): NanoEvaluationProduct {
  const { configuration: config, binding, runtime, directory, deliver, nodeId } = options;
  const { ownerId, bindingId, conversationId } = config.personal!;
  const chat = new EvaluationChat({
    path: join(directory, 'chat.sqlite'), snapshot: options.chatSnapshot, nodeId,
    agentId: config.agentId, ownerId, bindingId, conversationId, rootSessionId: binding.sessionId, startTime: options.startTime,
  });
  let currentTurnTime = options.startTime;
  const store = new NodeStore(join(directory, 'node.sqlite'), ownerId);
  const inbox = new InboxStore(join(directory, 'inbox.sqlite'), () => currentTurnTime);
  store.bind({ ...binding, conversationId: `global:${config.agentId}` });

  const relay: ConstructorParameters<typeof GlobalAgent>[0]['relay'] = {
    ready: true,
    async request(type, args) {
      const ok = (result: unknown = {}) => ({ type: `${type}.result`, payload: { ok: true, result } });
      if (type === 'agent.session.ensure' || type === 'node.delivery_receipt') return ok();
      if (type === 'pa.observations.read') return ok({ items: [], has_more: false });
      if (type === 'pa.product_signals.read') return ok({ signals: [], resolved_object_keys: [], revoked_object_keys: [], next_eligible_at: null });
      if (type === 'pa.product_signals.ack') return ok({ acknowledged: [] });
      if (type === 'pa.incidents.pending') return ok(chat.pendingIncidents());
      if (type === 'pa.sources' && args.action === 'list') return ok(chat.sources());
      if (type === 'pa.source.admit') {
        return ok({ allowed: args.conversation_id === conversationId, is_owner: true,
          delivery: 'participant', conversation_type: 'direct', channel: 'web' });
      }
      if (type === 'agent.message') {
        if (args.to !== `conversation:${conversationId}` || typeof args.text !== 'string') {
          throw new Error('Target is outside the connected owner chat');
        }
        const message = chat.append('assistant', args.text, currentTurnTime);
        await deliver(args.text);
        return { type: 'ack', payload: { message_id: message.id, conversation_id: conversationId } };
      }
      if (type === 'conversation.query') return ok(chat.query(args));
      if (type === 'task.context.sync') return ok(chat.taskContext(args));
      throw new Error(unavailableOperation(type));
    },
  };

  const paRuntime = assemblePersonalAssistantRuntime({
    nodeId,
    ownerId,
    agents: [config],
    store,
    inbox,
    runtime,
    relay,
    image: async () => { throw new Error('This chat has no image attachments'); },
    onError: error => appendFileSync(join(directory, 'product-errors.log'), String(error) + '\n'),
    clockNow: () => currentTurnTime,
    proactive: false,
  });
  paRuntime.useClock(() => currentTurnTime);
  chat.attachTaskRuntimeHooks(paRuntime.evaluationGatewayHooks({ defaultAgentId: config.agentId }));
  const product = paRuntime.globalAgent;
  const taskContext = paRuntime.taskContext;

  return {
    importSession: session => chat.importSession(session),
    snapshot: path => chat.snapshot(path),
    async submit(question) {
      const { timestamp, createdAt } = questionDate(question.date);
      currentTurnTime = timestamp;
      chat.setLogicalNow(timestamp);
      const saved = chat.append('user', question.text, timestamp);
      const relayId = randomUUID();
      await product.receive({
        agent_id: config.agentId, conversation_id: conversationId, relay_task_id: relayId, idempotency_key: relayId,
        metadata: { conversation_type: 'direct', conversation_title: 'Personal Assistant', channel: 'web' },
        message: { id: saved.id, content: question.text, sender_type: 'user', sender_user_id: ownerId,
          sender: { display_name: 'Owner' }, attachments: [], created_at: createdAt },
      });
      return `inbox-wake:${config.agentId}:${inbox.admittedWake(config.agentId)}`;
    },
    call: value => product.call(value as ProductCall),
    taskContext: {
      prepare: value => taskContext.prepare(value as Parameters<TaskContext['prepare']>[0]),
      commit: value => taskContext.commit(value as Parameters<TaskContext['commit']>[0]),
    },
    async close() { try { await paRuntime.stop(); } finally { inbox.close(); store.close(); chat.close(); } },
  };
}
