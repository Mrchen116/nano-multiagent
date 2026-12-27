import {workProgress, workStopTarget} from './work-progress.js';
export {workStopTarget, type WorkProgress, type WorkRetrySummary, type WorkStopTarget} from './work-progress.js';
import { z } from 'zod';
import { imJsonOperation } from './im-json-operation.js';
import { workerRuntimeSchema } from './worker-runtimes.js';
import { workObject } from './work-event-codec.js';
import { agentHealthSummarySchema } from './agent-health.js';
import type { WorkUsage } from './work-events.js';

const str = z.string(), num = z.number(), flag = z.boolean(), text = str.nullish();
const payload = z.custom<Record<string,unknown>>(workObject);
const link = z.object({kind:z.enum(['child','related']),session_id:str,title:str.optional(),turn_id:str.optional()});
const detailSource = z.enum(['node','im_skeleton']);
const item = z.looseObject({
  item_id:str, seq:num, kind:str, payload, revision:num.optional(), observed_at:text,
  execution_links:z.array(link).optional(), execution_links_pending:flag.optional(), detail_deferred:z.literal(true).optional(),
  offline_detail_omitted:z.literal(true).optional(), detail_source:detailSource.optional(),
});
const usage = z.looseObject({
  context_used:num.optional(),context_window:num.optional(),output:num.optional(),total:num.optional(),total_tokens:num.optional(),
  cache_read_tokens:num.optional(),cache_total_input_tokens:num.optional(),
}) satisfies z.ZodType<WorkUsage>;
const turn = z.looseObject({
  session_id:str,turn_id:str,seq:num,status:str,usage:usage.nullable(),items:z.array(item),next_items_cursor:str.nullable(),
  scope:str.optional(),job_id:text,run_id:text,description:text,origin:z.union([str,payload]).nullish(),trigger:payload.nullish(),
  model_id:text,started_at:text,finished_at:text,elapsed_ms:num.nullish(),error:z.unknown().optional(),
  items_deferred:flag.optional(),tool_count:num.optional(),native_trajectory_supported:flag.optional(),maintenance_stage:text,maintenance_title:text,model_request_state:text,
  has_background_returns:flag.optional(),background_task_type:text,
});
const worker = {runtime:workerRuntimeSchema.optional(),runtime_display_name:text,has_work_records:flag.optional()};
const session = z.looseObject({
  session_id:str,scope:str,...worker,retired:flag.optional(),title:text,status:text,description:text,parent_session_id:text,parent_tool_call_id:text,
  child_agent_id:text,trigger:text,job_id:text,
});
const items = z.looseObject({items:z.array(item),next_cursor:str.nullable(),revision:num.optional(),detail_source:detailSource.optional()});
const turns = z.looseObject({
  progress:workProgress.optional(),
  turns:z.array(turn),next_cursor:str.nullable(),next_turn_id:text,next_turn_seq:num.nullish(),control_items:z.array(item).optional(),
  detail_source:detailSource.optional(),
});
const focus = z.looseObject({turn,newer_turn_id:str.nullable(),older_turn_id:text,detail_source:detailSource.optional()});
const sync = z.enum(['current','catching_up','unknown']);
const view = turns.extend({
  root_agent_id:str,main_session_id:str.nullable(),main_runtime:workerRuntimeSchema.optional(),main_runtime_display_name:text,native_trajectory_supported:flag.optional(),
  revision:num,node_connection_state:str,record_sync_state:sync.optional(),
  main_execution:str,latest_main_usage:usage.extend({turn_id:str,model_id:text}).nullable(),other_executions:z.array(session),
  catalog:z.literal('separate').optional(),timeline:z.literal('combined').optional(),execution_links_revision:num.optional(),worker_records_revision:num.optional(),
  lifecycle_disabled:flag.optional(),lifecycle_stopping:flag.optional(),health:agentHealthSummarySchema.nullish(),
});
const latest = z.looseObject({name:str,label:text,status:text});
const activitySession = z.looseObject({
  session_id:str,parent_session_id:text,scope:str.optional(),...worker,title:text,status:str,turn_id:text,last_active_at:text,latest_tool:latest.nullish(),
});
const connection = {revision:num,node_connection_state:str,record_sync_state:sync,main_session_id:str.nullable(),next_cursor:str.nullable()};
const activity = z.looseObject({...connection,progress:workProgress.optional(),execution_mode:z.enum(['native','super']).optional(),main_execution:str,latest_tool:latest.extend({turn_id:str,item_id:str,session_id:str}).nullable(),
  running_count:num.nullable(),waiting_permission_count:num.nullable(),sessions:z.array(activitySession),
  health:agentHealthSummarySchema.nullish(),lifecycle_disabled:flag.optional(),lifecycle_stopping:flag.optional()});
const graphNode = activitySession.extend({ancestor_only:flag.optional(),usage:z.object({total_tokens:num.nullable(),reported_turns:num,missing_turns:num}).optional()});
const window = z.enum(['3d','2h']);
const delegation = z.looseObject({...connection,window,from:str,until:str,nodes:z.array(graphNode)});
const catalog = z.looseObject({sessions:z.array(session),next_cursor:str.nullable(),match_mode:z.enum(['exact','weak']).optional()});
const root = '/im/v1/agents/:agent_id/work';
const sessions = `${root}/sessions` as const;
const one = `${sessions}/:session_id` as const;
const timeline = `${one}/turns` as const;
const execution = `${timeline}/:turn_id` as const;

/** Read stored Work projections and submit a decision under the current viewer's scope. */
export const workHttp = {
  view: imJsonOperation(root,'GET',view),
  activity: imJsonOperation(`${root}/activity`,'GET',activity),
  delegation: imJsonOperation(`${root}/delegation`,'GET',delegation),
  focus: imJsonOperation(`${root}/focus`,'GET',z.object({focus:focus.nullable()})),
  catalog: imJsonOperation(sessions,'GET',catalog),
  session: imJsonOperation(one,'GET',session),
  turns: imJsonOperation(timeline,'GET',turns),
  turn: imJsonOperation(execution,'GET',focus),
  controls: imJsonOperation(`${one}/controls`,'GET',items),
  items: imJsonOperation(`${execution}/items`,'GET',items),
  item: imJsonOperation(`${execution}/items/:item_id`,'GET',item),
  stop: imJsonOperation(`${root}/stop`,'POST',
    z.object({status:z.enum(['stopped','stale','ended','pending']),paused:z.int().nonnegative().optional()}),
    z.strictObject({operation_id:str.trim().min(1).max(128),target:workStopTarget})),
  cancel: imJsonOperation(`${root}/cancel`,'POST',
    z.object({status:z.enum(['stopped','idle','stale','pending']),paused:z.int().nonnegative().optional()}),
    z.strictObject({operation_id:str.trim().min(1).max(128),session_id:str.trim().min(1).optional(),turn_id:str.trim().min(1).optional()})),
  permission: imJsonOperation(`${root}/permissions/:request_id`,'POST',z.object({ok:z.literal(true),request_id:str}),z.object({decision:str,reason:str.optional()})),
};
export type WorkExecutionLink = z.output<typeof link>;
export type WorkItem = z.output<typeof item>;
export type WorkTurn = z.output<typeof turn>;
export type WorkSession = z.output<typeof session>;
export type WorkItemsPage = z.output<typeof items>;
export type WorkCatalogPage = z.output<typeof catalog>;
export type WorkTurnPage = z.output<typeof turns>;
export type WorkFocus = z.output<typeof focus>;
export type WorkView = z.output<typeof view>;
export type WorkActivitySession = z.output<typeof activitySession>;
export type WorkActivity = z.output<typeof activity>;
export type WorkDelegationNode = z.output<typeof graphNode>;
export type WorkDelegationPage = z.output<typeof delegation>;

export interface WorkRead<T> {path:string; init:RequestInit; decode(value:unknown):T}
type Page<Q extends string> = Partial<Record<Q, string | number>>;
export interface WorkItemTarget {agent_id:string;session_id:string;turn_id:string}

type ViewQuery = {view?:'summary';message_id?:string} & (
  {timeline:'combined';catalog:'separate';before_seq?:string;before_turn?:never}
  | {timeline?:never;catalog?:'separate';before_turn?:string;before_seq?:never}
);

/** Construct read requests for the existing Work modes. The main and combined timelines use different cursors. */
export const workReads = {
  view(agent_id:string, q:ViewQuery) {
    return workHttp.view.request({params:{agent_id},query:q});
  },
  activity(agent_id:string, q?:Page<'after_session'>) {return workHttp.activity.request({params:{agent_id},query:q});},
  delegation(agent_id:string, q:{window:'3d'|'2h';limit:number;after_session?:string;until?:string}) {
    return workHttp.delegation.request({params:{agent_id},query:q});
  },
  focus(agent_id:string,message_id:string,separate:boolean) {
    return workHttp.focus.request({params:{agent_id},query:{message_id,catalog:separate?'separate':undefined}});
  },
  catalog(agent_id:string,q:Page<'after_session'|'parent_session_id'|'tool_call_id'|'child_agent_id'|'historical'|'limit'>) {
    return workHttp.catalog.request({params:{agent_id},query:q});
  },
  session(agent_id:string,session_id:string) {return workHttp.session.request({params:{agent_id,session_id}});},
  turns(agent_id:string,session_id:string,q:Page<'before_turn'|'limit'>&{view?:'summary';catalog?:'separate'}) {
    return workHttp.turns.request({params:{agent_id,session_id},query:q});
  },
  turn(agent_id:string,session_id:string,turn_id:string) {return workHttp.turn.request({params:{agent_id,session_id,turn_id}});},
  controls(agent_id:string,session_id:string,after_seq:number|string) {
    return workHttp.controls.request({params:{agent_id,session_id},query:{after_seq}});
  },
  items(params:WorkItemTarget,q:Page<'after_seq'|'after_revision'|'limit'>&{view?:'preview';catalog?:'separate'}={}): WorkRead<WorkItemsPage> {
    return workHttp.items.request({params,query:q});
  },
  item(params:WorkItemTarget,item_id:string) {return workHttp.item.request({params:{...params,item_id}});},
};
