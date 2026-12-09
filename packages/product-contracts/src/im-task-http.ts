import { z } from 'zod';
import { imJsonOperation } from './im-json-operation.js';
import { TASK_MODES, TASK_STATUSES, TASK_WAIT_KINDS } from './task-graphs.js';

const text = z.string(), nullableText = text.nullable(), flag = z.boolean(), integer = z.number().int();
const status = z.enum(TASK_STATUSES), mode = z.enum(TASK_MODES), waitKind = z.enum(TASK_WAIT_KINDS);
const actorRef = z.object({type:z.enum(['user','agent']), id:text});
const actor = actorRef.extend({display_name:text.nullish(), user_id:text.nullish(), avatar_version:text.nullish()});
const wait = z.object({reason:text, schedule_id:text.nullish(), owner_agent_id:text.nullish(), session_id:text.nullish(),
  next_check_at:text.nullish(), asked_user_id:text.nullish(), kind:waitKind.nullish(), condition:text.nullish(),
  expires_at:text.nullish(), source_message_ids:z.array(text).nullish()});
const counts = z.partialRecord(z.enum([...TASK_STATUSES, 'total']), integer);
const health = z.object({state:z.enum(['valid','invalid','unknown']), checked_at:text, reason_code:text.optional()});
const conversation = z.object({id:text, title:text, visibility:z.enum(['public','private']), dissolved_at:nullableText, is_member:flag, can_write:flag});
const details = {
  title:text, mode, status, proposed_for_user_id:text.nullish(), wait:wait.optional(), wait_asked_user:actor.nullish(), wait_health:health.optional(),
  prereq_blocked:flag.optional(), blocked_by_dag:flag.optional(), root_title:text.optional(), root_goal_summary:text.optional(),
  created_by:actor.nullish(), assignee:actor.nullish(), can_edit:flag.optional(), can_delete:flag.optional(),
  can_claim:flag.optional(), direct_counts:counts.optional(),
};
const meta = {graph_id:text, root_node_id:text, revision:integer, updated_at:text, updated_by:text, relative_url:text, conversation_id:text.optional(), thread_root_id:nullableText.optional()};
const node = z.object({...details, id:text, container_id:nullableText, description:text, result:text,
  change_note:text.optional(), derived_from_id:nullableText, selected_candidate_id:nullableText, selection_reason:text,
  links:z.array(text), order:integer, created_at:text, updated_at:text, updated_by:text, updated_by_actor:actor.nullish(),
  last_chat_id:nullableText, last_chat_title:nullableText});
const edge = z.object({from:text,to:text});
const graph = z.object({...meta, schema_version:z.literal(2), conversation:conversation.optional(), created_at:text,
  nodes:z.array(node), dependencies:z.array(edge)});
const card = z.object({...meta, ...details, description:text.optional(), result:text.optional(), node_id:text.optional(),
  conversation:conversation.optional(), scope_id:text.nullish(),
  parent_path:z.array(z.object({id:text,title:text,mode:mode.optional()})).optional()});
const goalStage = z.object({id:text,title:text,status,mode,child_count:integer});
const goal = card.extend({progress:z.object({done:integer,total:integer}).optional(),stage_nodes:z.array(goalStage).optional()});
const sections = z.enum(['needs_you','stashed','active','goals','completed']);
const focus = z.object({needs_you:z.array(card),stashed:z.array(card),active:z.array(card),goals:z.array(goal),
  completed:z.array(card).optional(),completed_count:integer,counts:z.record(sections,integer),next_cursors:z.record(sections,nullableText)});
const activity = card.partial().extend({
  graph_id: text,
  node_id: text,
  scope_id: nullableText,
  title: text,
  root_title: text,
  status,
  updated_at: text,
  is_for_me: flag.optional(),
  is_cross_chat: flag.optional(),
  is_goal_graph: flag.optional(),
  child_count: integer.optional(),
});
const editable = z.object({ title:text.optional(), description:text.optional(), mode:mode.optional(), status:status.optional(),
  result:text.optional(), links:z.array(text).optional(), order:integer.optional(), wait:wait.nullish(), proposed_for_user_id:text.nullish() });
const operation = z.discriminatedUnion('op', [
  editable.extend({op:z.literal('add_task'),client_ref:text,container_id:text,derived_from_id:text.nullish(),assignee:actorRef.nullish()}),
  z.object({op:z.literal('update_task'),node_id:text,patch:editable}),
  z.object({op:z.enum(['approve_task','set_assignee']),node_id:text,assignee:actorRef.nullish()}),
  z.object({op:z.literal('claim_task'),node_id:text}),
  z.object({op:z.enum(['add_dependency','remove_dependency']),from:text,to:text}),
  z.object({op:z.literal('set_derivation'),node_id:text,derived_from_id:nullableText}),
  z.object({op:z.literal('select_candidate'),scope_id:text,node_id:nullableText,reason:text.optional()}),
]);
const refs = z.record(text,text);
const created = card.extend({created_at:text, client_refs:refs.optional()});
const changed = created.extend({client_refs:refs, changed_ids:z.array(text)});
const deleted = z.object({graph_id:text,revision:integer,deleted_ids:z.array(text),deleted:flag,updated_by:text});
const write = {request_key:text,conversation_id:text.optional()};
const revision = {...write,base_revision:integer};
const base = '/im/v1/task-graphs';
const graphPath = `${base}/:graph_id` as const;
const scoped = card.extend({schema_version:z.literal(2),root:node,scope:node,breadcrumbs:z.array(node),
  children:z.array(node.extend({child_count:integer})),dependencies:z.array(edge),derivations:z.array(edge)});
export const taskHttp = {
  list: imJsonOperation(base,'GET',z.object({items:z.array(card),total:integer,next_cursor:nullableText})),
  focus: imJsonOperation(`${base}/focus`,'GET',focus),
  nodes: imJsonOperation(`${base}/nodes`,'GET',z.object({items:z.array(card)})),
  get: imJsonOperation(graphPath,'GET',z.union([graph,scoped])),
  activity: imJsonOperation('/im/v1/conversations/:conversation_id/task-activity','GET',z.object({items:z.array(activity)})),
  runtime: imJsonOperation(`${graphPath}/runtime`,'GET',z.object({state:z.enum(['running','idle','offline','unknown'])})),
  create: imJsonOperation(base,'POST',created,z.object({...write,title:text,description:text.optional(),result:text.optional(),
    mode:mode.optional(),status:status.optional(),assignee:actorRef.nullish(),proposed_for_user_id:text.nullish(),wait:wait.optional(),
    thread_root_id:text.nullish(),operations:z.array(operation).optional()})),
  apply: imJsonOperation(`${graphPath}/apply`,'POST',changed,z.object({...revision,operations:z.array(operation),change_note:text.optional()})),
  delete: imJsonOperation(graphPath,'DELETE',deleted,z.object({...revision,node_id:text.optional()})),
};

export const fullTaskGraph = graph;
export type TaskActor = z.output<typeof actor>;
export type DirectCounts = z.output<typeof counts>;
export type TaskConversation = z.output<typeof conversation>;
export type TaskWaitHealth = z.output<typeof health>;
export type TaskNode = z.output<typeof node>;
export type TaskDependency = z.output<typeof edge>;
export type TaskGraph = z.output<typeof graph>;
export type TaskGraphSummary = z.output<typeof card>;
export type TaskGoalStageSummary = z.output<typeof goalStage>;
export type TaskFocusGoalItem = z.output<typeof goal>;
export type TaskFocusSection = z.output<typeof sections>;
export type TaskFocusResponse = z.output<typeof focus>;
export type TaskGraphList = z.output<typeof taskHttp.list.response>;
export type TaskActivity = z.output<typeof activity>;
export type TaskGraphOperation = z.input<typeof operation>;
