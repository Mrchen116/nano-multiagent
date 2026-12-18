import { taskHttp } from '@nano/product-contracts/im-task-http';
import { isTaskStatus } from '@nano/product-contracts/task-graphs';
import { z } from 'zod';

const id = z.string().max(128).regex(/\S/, 'Must not be blank');
const title = z.string().max(240).regex(/\S/, 'Must not be blank');
const target = z.string().regex(/\S/).describe(
  'Chat or thread (<chat_id>:<root_id>, current:<root_id> in single_thread). Create fixes ownership and thread. Optional discussion source only for apply/delete.',
);
const request_key = id.describe(
  'Unique key per mutation. If write_outcome_unknown, check current state before retrying. Any retry must use identical arguments and key.',
);
const base_revision = z.int().positive().describe('Use revision from the latest get or confirmed write.');
const change_note = z.string().max(8000).describe('Required for apply. May be empty except when reopening done work as doing.');
const waitSchedule = z.strictObject({
  at: z.string().max(128).regex(/\S/).optional().describe('ISO 8601 instant with explicit offset or Z (within 180 days) for a one-shot task-managed reminder; mutually exclusive with rrule.'),
  rrule: z.string().max(512).regex(/\S/).optional().describe('RFC 5545 DTSTART+RRULE for a recurring task-managed reminder; mutually exclusive with at.'),
  title: z.string().max(120).optional().describe('Optional short title for the managed reminder; defaults to the task title.'),
  prompt: z.string().max(4000).optional().describe('Optional check instruction delivered when the reminder fires.'),
}).refine(s => Boolean(s.at) !== Boolean(s.rrule), 'Specify exactly one of wait.schedule.at or wait.schedule.rrule');

const wait = taskHttp.create.bodySchema.shape.wait.unwrap()
  .omit({ owner_agent_id: true, session_id: true, next_check_at: true })
  .extend({
    reason: z.string().max(8000).regex(/\S/),
    condition: z.string().max(300).nullish(),
    source_message_ids: z.array(id).max(10).nullish(),
    schedule: waitSchedule.nullish().describe('Task-managed reminder ({at|rrule, title?, prompt?}) created or rescheduled in place by task_graph; pass null to cancel while staying waiting; omit on text edits to preserve. Never combine with schedule_id.'),
    asked_user_id: id.nullish().describe('Only a human member of the task chat. For a reply in another chat use event_cue with condition, omit asked_user_id.'),
  }).strict()
  .refine(w => !(w.schedule != null && w.schedule_id != null), 'Specify either wait.schedule or wait.schedule_id, not both')
  .describe(
    'For waiting: specify reason. human_reply for a member, event_cue for future signals, external_state for external changes, scheduled for timed follow-up. Use short source_message_ids and ISO expires_at. Assign yourself for follow-up. Use wait.schedule ({at|rrule}) for timed checks (up to 180 days, requires Agent assignee); task_graph auto-creates, reschedules, and cleans up the bound reminder (never call schedule_edit on task-managed schedules).',
  );

// Reuse the IM operation union, tightening only the authoring boundary. IM owns membership,
// current graph state, and atomic validation of the resulting graph after the whole batch.
const [add, update, assignment, claim, dependency, derivation, candidate] =
  taskHttp.apply.bodySchema.shape.operations.element.options;
const editable = {
  title: title.optional(), description: z.string().max(32000).optional(),
  result: z.string().max(32000).optional(), wait: wait.nullish(),
};
const patch = update.shape.patch.extend(editable).strict().refine(p => Object.keys(p).length > 0, 'Empty patch');
const assignee = assignment.shape.assignee.unwrap().unwrap().extend({ id }).strict().nullable();
const operations = z.array(z.discriminatedUnion('op', [
  add.extend({ ...editable, title, client_ref: id.regex(/^[^@]/), container_id: id, assignee: assignee.optional() }).strict(),
  update.extend({ node_id: id, patch }).strict(),
  assignment.extend({ op: z.literal('approve_task'), node_id: id, assignee: assignee.optional() }).strict(),
  assignment.extend({ op: z.literal('set_assignee'), node_id: id, assignee }).strict(),
  claim.extend({ node_id: id }).strict(),
  dependency.extend({ from: id, to: id }).strict(),
  derivation.strict(),
  candidate.strict(),
])).min(1).max(100).describe(
  'Atomic batch. add_task defines client_ref "A" in container_id "n1" (new root) or another container. Reference earlier definitions only, e.g. add_dependency from "@A" (prerequisite) to "@B" (successor). update_task requires node_id and patch, e.g. {"status":"waiting","wait":{"reason":"Await reply"}}. Set ownership separately via set_assignee.',
);

const create = taskHttp.create.bodySchema.omit({ conversation_id: true, thread_root_id: true }).extend({
  action: z.literal('create'), request_key, target: target.optional(), ...editable, title,
  assignee: assignee.optional(), wait: wait.optional(), operations: operations.optional(),
}).strict();
const revision = { graph_id: id, target: target.optional(), request_key, base_revision };
const apply = z.strictObject({ action: z.literal('apply'), ...revision, change_note, operations });
const remove = z.strictObject({ action: z.literal('delete'), ...revision, node_id: id.optional() });
const get = z.strictObject({
  action: z.literal('get'), graph_id: id, scope_id: id.optional(), view: z.enum(['scope', 'all']).optional(),
});
const list = z.strictObject({
  action: z.literal('list'), target: target.optional(), query: z.string().max(240).optional(), cursor: z.string().optional(),
  limit: z.int().min(1).max(50).optional(), assignee_type: z.enum(['user', 'agent']).optional(), assignee_id: id.optional(),
  statuses: id.refine(value => value.split(',').every(s => isTaskStatus(s.trim())), 'Use comma-separated task statuses').optional(),
});
const command = z.discriminatedUnion('action', [create, apply, remove, get, list]);

// CLI clients need an object at the schema root. Keep the exact per-action union for dispatch.
const fields = z.strictObject({ ...create.shape, ...apply.shape, ...remove.shape, ...get.shape, ...list.shape });
const action = z.enum(command.options.map(option => option.shape.action.value)).describe(
  'Use only the chosen fields. create: title, request_key, target (optional for bound single_thread), optional mode (none for a card, dag/explore with initial operations), description (required for proposed), status, assignee, proposed_for_user_id, wait (required for waiting), result. '
  + 'apply: graph_id, base_revision, request_key, change_note, operations. delete: graph_id, base_revision, request_key, optional node_id for subtree. '
  + 'get: graph_id, optional scope_id and view. list: optional chat target, query, cursor, limit, comma-separated statuses, assignee_type with assignee_id. No target for get.',
);

/** Model-visible task tool fields derived from the validated commands. */
export const taskGraphInputSchema = z.toJSONSchema(fields.partial().extend({ action }), { target: 'draft-7' });

/** Check parameters without normalizing them or changing an idempotent mutation. */
export function taskGraphArgumentError(args: Record<string, unknown>, mode: 'global' | 'single_thread'): string | undefined {
  const parsed = command.safeParse(args);
  if (!parsed.success) return z.prettifyError(parsed.error);
  const value = parsed.data;
  if (value.action === 'list' && Boolean(value.assignee_id) !== Boolean(value.assignee_type)) {
    return 'Provide assignee_id and assignee_type together.';
  }
  if (value.action === 'create') {
    if (mode === 'global' && !value.target) return 'Global create requires target.';
    if (value.status === 'waiting' && !value.wait) return 'Waiting requires wait.reason.';
    if (value.status === 'proposed' && !value.description?.trim()) return 'Proposed tasks require description.';
  }
}
