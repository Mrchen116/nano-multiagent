import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ChatMessage } from '@nano/product-contracts';
import { fail, now, one, transaction, type Row } from './context.js';
import { lifecycle, requireLifecycle } from './agent-lifecycle.js';
import type { TaskGraphService } from './task-graphs.js';

export type PureOwnerPrivateDestinationKind = 'owner_web_dm' | 'owner_external_dm' | 'owner_only_internal' | 'reviewed';

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/**
 * Prepare or commit a pure-owner-private PA task proposal (`owner_external_dm` or `owner_only_internal`).
 *
 * Args:
 *   db: IM server SQLite handle.
 *   params: Current binding, proposal args, task service, and callbacks for destination/audience/publish.
 * Returns:
 *   Direct `confirmed` / `pure_owner_private_allowed` receipt, or `undefined` to fall through to reviewed/Web-DM paths.
 */
export async function preparePureOwnerPrivateTask(
  db: DatabaseSync,
  params: {
    binding: Row;
    args: Row;
    taskService: TaskGraphService;
    sourceAllowed: (conversationId: string) => boolean;
    resolveTaskDestination: (command: Row) => string;
    classifyDestination: (conversationId: string) => PureOwnerPrivateDestinationKind;
    validateDestination: (conversationId: string, payload: Row) => void;
    audienceFor: (conversationId: string) => unknown;
    publishMessages: (messages: ChatMessage[]) => void;
  },
): Promise<Row | undefined> {
  const { binding: b, args, taskService } = params;
  const command = args.task;
  const destination = params.resolveTaskDestination(command);
  const domain = params.classifyDestination(destination);
  // Web owner DM returns { owner_private: true } via prepare() so direct task_graph.command runs;
  // bound external owner DMs (Feishu/WeChat) and owner_only internal chats commit atomically here
  // while keeping gateway-task-commands fail-closed for non-Web destinations.
  if (domain !== 'owner_external_dm' && domain !== 'owner_only_internal') return undefined;
  if (args.lifecycle_revision !== undefined) requireLifecycle(db, b.agent_id, args.lifecycle_revision);
  if (typeof args.request_key !== 'string' || !args.request_key) fail(422, 'concrete_proposal_required');
  const taskPayload = {
    action: command.action,
    arguments: command.arguments,
    ...(command.source_message_id ? { source_message_id: command.source_message_id } : {}),
  };
  const payload = {
    representation: 'self',
    content: 'Shared task change',
    attachments: [],
    attachment_snapshots: [],
    task: taskPayload,
  };
  const hash = digest(payload);
  const previous = one(db, 'SELECT * FROM pa_operations WHERE binding_id=? AND request_key=?', b.binding_id, args.request_key);
  if (previous) {
    if (previous.conversation_id !== destination || previous.payload_digest !== hash) {
      fail(409, 'operation_key_content_conflict');
    }
    if (previous.state === 'confirmed') {
      return {
        state: 'confirmed',
        conversation_id: previous.conversation_id,
        result: previous.result_json ? JSON.parse(previous.result_json) : undefined,
      };
    }
    if (previous.state === 'allowed' && previous.verdict_ref && taskHasWaitSchedule(command)) {
      return {
        state: 'pure_owner_private_allowed',
        proposal_ref: previous.operation_id,
        verdict_ref: previous.verdict_ref,
        conversation_id: previous.conversation_id,
      };
    }
  }
  if (taskHasWaitSchedule(command)) {
    return allowPureOwnerPrivateManagedScheduleTask(db, {
      binding: b,
      destination,
      requestKey: args.request_key,
      payload,
      payloadDigest: hash,
      lifecycleRevision: args.lifecycle_revision,
      previous,
      classifyDestination: params.classifyDestination,
      validateDestination: params.validateDestination,
      audienceFor: params.audienceFor,
    });
  }
  const waits = await taskService.prepareWaits(
    { kind: 'agent', id: b.agent_id, node_id: b.node_id },
    command.action,
    command.arguments,
    { ownerUserId: b.owner_user_id, sourceAllowed: params.sourceAllowed },
  );
  const hint = taskService.changeHint(command.arguments.graph_id);
  const notices: ChatMessage[] = [];
  const committed = transaction(db, () => {
    const currentDomain = params.classifyDestination(destination);
    if (currentDomain !== 'owner_external_dm' && currentDomain !== 'owner_only_internal') return undefined;
    if (args.lifecycle_revision !== undefined) requireLifecycle(db, b.agent_id, args.lifecycle_revision);
    params.validateDestination(destination, payload);
    const policy = one(db, 'SELECT * FROM pa_policies WHERE binding_id=?', b.binding_id)!;
    const opId = previous?.operation_id ?? randomUUID();
    const result = taskService.executeDelegated(
      {
        kind: 'agent',
        id: b.agent_id,
        node_id: b.node_id,
        source_message_id: taskPayload.source_message_id,
        lifecycle_revision: args.lifecycle_revision,
      },
      b.owner_user_id,
      taskPayload.action,
      taskPayload.arguments,
      notices,
      waits,
    );
    if (previous) {
      db.prepare(
        "UPDATE pa_operations SET policy_revision=?,audience_json=?,payload_json=?,payload_digest=?,evidence_json=?,state='confirmed',result_json=?,verdict_json=NULL,verdict_ref=NULL WHERE operation_id=?",
      ).run(policy.revision, JSON.stringify(params.audienceFor(destination)), JSON.stringify(payload), hash, JSON.stringify({ pure_owner_private: true }), JSON.stringify(result), opId);
    } else {
      db.prepare(
        "INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,result_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'confirmed',?,?)",
      ).run(opId, b.binding_id, args.request_key, policy.revision, 0, destination, JSON.stringify(params.audienceFor(destination)), JSON.stringify(payload), hash, JSON.stringify({ pure_owner_private: true }), JSON.stringify(result), now());
    }
    return { state: 'confirmed', conversation_id: destination, result };
  });
  if (!committed) return undefined;
  taskService.notifyChange(hint, committed.result?.graph_id);
  params.publishMessages(notices);
  return committed;
}

/**
 * Validate a frozen pure-owner-private PA task operation before commit.
 *
 * Args:
 *   db: IM server SQLite handle.
 *   binding: Active PA binding record.
 *   op: Persisted `pa_operations` row.
 *   classifyDestination: Current destination classifier for `binding`.
 *   validateDestination: Destination authorization validator for frozen payload.
 *   lifecycleRevision: Optional caller-asserted lifecycle revision.
 */
export function validatePureOwnerPrivateOperation(
  db: DatabaseSync,
  binding: Row,
  op: Row,
  classifyDestination: (conversationId: string) => PureOwnerPrivateDestinationKind,
  validateDestination: (conversationId: string, frozenPayload: Row) => void,
  lifecycleRevision?: number,
): void {
  const evidence = JSON.parse(op.evidence_json);
  requireLifecycle(db, binding.agent_id, lifecycleRevision ?? evidence.lifecycle_revision);
  const domain = classifyDestination(op.conversation_id);
  if (domain !== 'owner_external_dm' && domain !== 'owner_only_internal') {
    fail(409, 'audience_changed');
  }
  const frozen = JSON.parse(op.payload_json);
  validateDestination(op.conversation_id, frozen);
}

/**
 * Persist or reuse an allowed pure-owner-private PA task proposal carrying `wait.schedule`
 * directives so the Node can materialize native schedules before calling `pa.action.commit`.
 *
 * Args:
 *   db: IM server SQLite handle.
 *   params: Current binding, destination, payload digest, and callbacks for destination/audience checks.
 * Returns:
 *   `pure_owner_private_allowed` receipt, or `undefined` if destination is no longer pure owner-private.
 */
export function allowPureOwnerPrivateManagedScheduleTask(
  db: DatabaseSync,
  params: {
    binding: Row;
    destination: string;
    requestKey: string;
    payload: Row;
    payloadDigest: string;
    lifecycleRevision?: number;
    previous?: Row;
    classifyDestination: (conversationId: string) => PureOwnerPrivateDestinationKind;
    validateDestination: (conversationId: string, payload: Row) => void;
    audienceFor: (conversationId: string) => unknown;
  },
): { state: 'pure_owner_private_allowed'; proposal_ref: string; verdict_ref: string; conversation_id: string } | undefined {
  const { binding, destination, requestKey, payload, payloadDigest, lifecycleRevision, previous } = params;
  return transaction(db, () => {
    const currentDomain = params.classifyDestination(destination);
    if (currentDomain !== 'owner_external_dm' && currentDomain !== 'owner_only_internal') return undefined;
    if (lifecycleRevision !== undefined) requireLifecycle(db, binding.agent_id, lifecycleRevision);
    params.validateDestination(destination, payload);
    const policy = one(db, 'SELECT * FROM pa_policies WHERE binding_id=?', binding.binding_id)!;
    const opId = previous?.operation_id ?? randomUUID();
    const verdictRef = randomUUID();
    const evidenceJson = JSON.stringify({
      pure_owner_private: true,
      lifecycle_revision: lifecycleRevision ?? lifecycle(db, binding.agent_id).revision,
    });
    if (previous) {
      db.prepare(
        "UPDATE pa_operations SET policy_revision=?,audience_json=?,payload_json=?,payload_digest=?,evidence_json=?,state='allowed',verdict_ref=?,verdict_json=NULL WHERE operation_id=?",
      ).run(policy.revision, JSON.stringify(params.audienceFor(destination)), JSON.stringify(payload), payloadDigest, evidenceJson, verdictRef, opId);
    } else {
      db.prepare(
        "INSERT INTO pa_operations(operation_id,binding_id,request_key,policy_revision,disclosure_revision,conversation_id,audience_json,payload_json,payload_digest,evidence_json,state,verdict_ref,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,'allowed',?,?)",
      ).run(opId, binding.binding_id, requestKey, policy.revision, 0, destination, JSON.stringify(params.audienceFor(destination)), JSON.stringify(payload), payloadDigest, evidenceJson, verdictRef, now());
    }
    return { state: 'pure_owner_private_allowed' as const, proposal_ref: opId, verdict_ref: verdictRef, conversation_id: destination };
  });
}

/** Check whether a PA task proposal declares any `wait.schedule` directive (object or null). */
export function taskHasWaitSchedule(command: Row | undefined): boolean {
  const args = command?.arguments;
  if (!args || typeof args !== 'object') return false;
  if (
    command.action === 'create' &&
    args.wait &&
    typeof args.wait === 'object' &&
    Object.prototype.hasOwnProperty.call(args.wait, 'schedule')
  ) {
    return true;
  }
  if (Array.isArray(args.operations)) {
    for (const op of args.operations) {
      if (!op || typeof op !== 'object') continue;
      if (op.op === 'add_task' && op.wait && typeof op.wait === 'object' && Object.prototype.hasOwnProperty.call(op.wait, 'schedule')) {
        return true;
      }
      if (
        op.op === 'update_task' &&
        op.patch?.wait &&
        typeof op.patch.wait === 'object' &&
        Object.prototype.hasOwnProperty.call(op.patch.wait, 'schedule')
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Strip transient `wait.schedule` directives and bind node-materialized `schedule_id` values
 * onto a PA task proposal before IM executes the reviewed or pure-owner-private commit.
 *
 * Args:
 *   command: Frozen PA task proposal payload (`action` + `arguments`).
 *   resolved: Deterministic `nodeKey` (`root` | `op:<i>`) to `schedule_id` map supplied at commit.
 * Returns:
 *   Deep-cloned task command with resolved `wait.schedule_id` bindings and no transient fields.
 */
export function applyResolvedManagedSchedules(command: Row, resolved: unknown): Row {
  const cloned: Row = JSON.parse(JSON.stringify(command));
  const map = resolved && typeof resolved === 'object' && !Array.isArray(resolved) ? (resolved as Record<string, unknown>) : {};
  const consumed = new Set<string>();
  const resolveWait = (nodeKey: string, wait: Row | undefined) => {
    if (!wait || typeof wait !== 'object' || !Object.prototype.hasOwnProperty.call(wait, 'schedule')) return;
    const raw = wait.schedule;
    delete wait.schedule;
    delete wait.next_check_at;
    delete wait.owner_agent_id;
    delete wait.session_id;
    if (raw === null) {
      delete wait.schedule_id;
      return;
    }
    if (raw === undefined) return;
    const scheduleId = map[nodeKey];
    if (typeof scheduleId !== 'string' || !scheduleId.trim()) {
      fail(422, 'invalid_managed_schedule_binding');
    }
    wait.schedule_id = scheduleId.trim();
    consumed.add(nodeKey);
  };
  if (cloned.action === 'create') resolveWait('root', cloned.arguments?.wait);
  if (Array.isArray(cloned.arguments?.operations)) {
    for (let i = 0; i < cloned.arguments.operations.length; i += 1) {
      const op = cloned.arguments.operations[i];
      if (!op || typeof op !== 'object') continue;
      if (op.op === 'add_task') resolveWait(`op:${i}`, op.wait);
      else if (op.op === 'update_task') resolveWait(`op:${i}`, op.patch?.wait);
    }
  }
  for (const key of Object.keys(map)) {
    if (!consumed.has(key)) fail(422, 'invalid_managed_schedule_binding');
  }
  return cloned;
}
