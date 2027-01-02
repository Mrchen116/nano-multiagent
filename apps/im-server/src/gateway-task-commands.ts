import { requireLifecycle } from './agent-lifecycle.js';
import { isDeepStrictEqual } from 'node:util';
import { canViewAgentWork } from './identity.js';
import { one, fail, type Row, type ImContext } from './context.js';
import { TaskGraphError } from './task-graphs.js';
import type { Connection, Gateway } from './gateway.js';

type TaskGateway = Pick<Gateway, 'ctx' | 'tasks' | 'requireAgent' | 'connectionActive'>;

/** Keep lifecycle checks, pause ordering and PA restrictions on the same set of writes. */
export function isTaskGraphMutation(action: unknown) {
  return action === 'create' || action === 'apply' || action === 'delete';
}

function personalTaskAccess(ctx: ImContext, c: Connection, agentId: string) {
  if (!one(ctx.db, 'SELECT 1 FROM personal_agent_bindings WHERE agent_id=?', agentId)) return;
  const binding = ctx.personal!.authority(c, { agent_id: agentId });
  return {
    ownerUserId: binding.owner_user_id,
    sourceAllowed: (id: string) => ctx.personal!.sourceAllowed(binding, id),
  };
}

/** Sync only sources available to the bound personal Agent. */
export function syncTaskContext(gateway: TaskGateway, c: Connection, p: Row) {
  gateway.requireAgent(c, p.agent_id);
  const policy = personalTaskAccess(gateway.ctx, c, p.agent_id);
  const result = gateway.ctx.messaging.syncTaskContext(
    p.agent_id,
    p.after ?? 0,
    p.through,
    p.limit,
    policy?.sourceAllowed,
    p.pending ?? [],
  );
  return { type: 'task.context.sync.result', payload: { request_id: p.request_id, ok: true, result } };
}

/** Apply the original human stop authority for both Work and chat controls. */
export async function taskExecution(gateway: TaskGateway, c: Connection, type: string, p: Row) {
  const db = gateway.ctx.db;
  try {
    const agent = gateway.requireAgent(c, p.agent_id);
    const actor = { kind: 'agent' as const, id: p.agent_id, node_id: c.node_id };
    if (type === 'task.execution.expire_waiting') {
      const allowLogicalClock = process.env.IM_PUBLIC_MODE !== '1' && process.env.NANO_E2E_LOGICAL_CLOCK === '1';
      const effectiveNowIso = gateway.ctx.now
        ? new Date(gateway.ctx.now()).toISOString()
        : allowLogicalClock && typeof p.now_iso === 'string' && Number.isFinite(Date.parse(p.now_iso))
          ? p.now_iso
          : new Date().toISOString();
      const personalBinding = () =>
        one(db, 'SELECT binding_id, conversation_id FROM personal_agent_bindings WHERE agent_id=?', p.agent_id);
      const initialPersonal = personalBinding();
      const personalPolicy = initialPersonal
        ? (() => {
            const pa = gateway.ctx.personal!;
            const binding = pa.authority(c, { agent_id: p.agent_id });
            return {
              ownerUserId: String(binding.owner_user_id),
              allowConversation: (conversationId: string) =>
                pa.pureOwnerPrivateDestination(binding, conversationId)
                && pa.sourceAllowed(binding, conversationId, 'write'),
            };
          })()
        : undefined;
      const result = await gateway.tasks.expireDueEventCues(actor, effectiveNowIso, personalPolicy, () => {
        if (!gateway.connectionActive(c)) fail(403, 'node_not_registered');
        gateway.requireAgent(c, p.agent_id);
        if (initialPersonal) {
          const verified = gateway.ctx.personal!.authority(c, {
            agent_id: p.agent_id,
            binding_id: String(initialPersonal.binding_id),
          });
          if (String(verified.conversation_id) !== String(initialPersonal.conversation_id)) {
            fail(403, 'personal_binding_not_authorized');
          }
        } else if (personalBinding()) {
          fail(403, 'personal_binding_not_authorized');
        }
      });
      return { type: `${type}.result`, payload: { request_id: p.request_id, ok: true, result } };
    }
    if (type === 'task.execution.pause' && !p.work_stop && typeof p.control_message_id !== 'string')
      throw new TaskGraphError('invalid_human_control', 'Missing original stop input');

    const policy = personalTaskAccess(gateway.ctx, c, p.agent_id);
    let result;
    if (type === 'task.execution.snapshot') result = gateway.tasks.executionSnapshot(actor, p.conversation_id, policy);
    else if (p.work_stop) {
      const { operation_id, target, claimed } = p.work_stop;
      requireLifecycle(db, p.agent_id, p.lifecycle_revision);
      const intent = one(
        db,
        `SELECT * FROM agent_work_stops WHERE operation_id=? AND node_id=?
            AND owner_id=? AND agent_id=? AND lifecycle_revision=?`,
        operation_id,
        c.node_id,
        c.owner_id,
        p.agent_id,
        p.lifecycle_revision,
      );
      const user = intent && gateway.ctx.identity.user(intent.actor_user_id);
      if (
        !intent ||
        !user ||
        user.owner_id !== agent.owner_id ||
        agent.work_mode !== 'global' ||
        !canViewAgentWork(db, user, agent) ||
        !isDeepStrictEqual(JSON.parse(intent.target_json), target) ||
        target.node_epoch !== c.node_epoch ||
        claimed !== true ||
        p.conversation_id !== undefined ||
        p.control_message_id !== undefined ||
        (intent.result_json && JSON.parse(intent.result_json).status !== 'stopped')
      )
        throw new TaskGraphError('invalid_human_control', 'Missing authenticated Work stop');
      result = gateway.tasks.pauseExecution(actor, undefined, 'work-stop:' + operation_id, policy, {
        workStopUserId: user.id,
      });
    } else {
      if (p.request_key?.startsWith('work-stop:'))
        throw new TaskGraphError('invalid_human_control', 'Reserved Work operation');
      result = gateway.tasks.pauseExecution(actor, p.conversation_id, p.request_key, policy, {
        messageId: p.control_message_id,
        nodeId: c.node_id,
      });
    }
    return { type: `${type}.result`, payload: { request_id: p.request_id, ok: true, result } };
  } catch (error) {
    return {
      type: `${type}.result`,
      payload: {
        request_id: p.request_id,
        ok: false,
        error:
          error instanceof TaskGraphError ? error.asDict() : { code: 'source_unavailable', message: String(error) },
      },
    };
  }
}

/** Keep shared task changes behind reviewed delivery for a personal Agent. */
export async function taskGraphCommand(gateway: TaskGateway, c: Connection, p: Row) {
  const db = gateway.ctx.db;
  try {
    const personal = one(db, 'SELECT conversation_id FROM personal_agent_bindings WHERE agent_id=?', p.agent_id);
    if (personal && isTaskGraphMutation(p.action)) {
      const destination =
        p.action === 'create'
          ? p.args?.conversation_id
          : one(db, 'SELECT conversation_id FROM task_graphs WHERE graph_id=?', p.args?.graph_id ?? '')
              ?.conversation_id;
      if (destination !== personal.conversation_id)
        throw new TaskGraphError(
          'personal_reviewed_delivery_required',
          'Shared task changes require reviewed delivery',
        );
    }
    if (!p.request_id) throw new TaskGraphError('invalid_arguments', 'request_id required');
    if (personal && ['get', 'list', 'activity', 'focus', 'nodes'].includes(p.action)) {
      const pa = gateway.ctx.personal!,
        binding = pa.authority(c, { agent_id: p.agent_id });
      return {
        type: 'task_graph.result',
        payload: {
          request_id: p.request_id,
          ok: true,
          result: gateway.tasks.readPersonal(
            { kind: 'agent', id: p.agent_id, node_id: c.node_id },
            binding.owner_user_id,
            p.action,
            p.args ?? {},
            (id) => pa.sourceAllowed(binding, id),
          ),
        },
      };
    }
    return {
      type: 'task_graph.result',
      payload: {
        request_id: p.request_id,
        ok: true,
        result: await gateway.tasks.executeChecked(
          {
            kind: 'agent',
            id: p.agent_id,
            node_id: c.node_id,
            source_message_id: p.source_message_id,
            lifecycle_revision: p.lifecycle_revision,
          },
          p.action,
          p.args ?? {},
          Array.isArray(p.force_wait_inspect_node_ids) ? p.force_wait_inspect_node_ids : undefined,
        ),
      },
    };
  } catch (e) {
    return {
      type: 'task_graph.result',
      payload: {
        request_id: p.request_id,
        ok: false,
        error:
          e instanceof TaskGraphError
            ? e.asDict()
            : {
                code: 'source_unavailable',
                message: 'Task storage is temporarily unavailable',
              },
      },
    };
  }
}
