import {z} from 'zod';
import {AGENT_LIFECYCLE_DESIRED_STATES, AGENT_LIFECYCLE_OBSERVED_STATES, type AgentLifecycleSnapshot} from './agent-lifecycle.js';
import {agentDeletionFailureStages, agentDeletionStates, type AgentDeletionView} from './agent-deletion.js';
import {nodeCommands} from './node-rpc.js';
import {imJsonOperation} from './im-json-operation.js';
import {identityUser} from './im-identity-http.js';
import {nodeInfo, profile} from './im-control-catalog.js';

export type {AgentDeletionView} from './agent-deletion.js';
export {nodeUpdateHttp, nodeUpdateView, type NodeUpdateEvent} from './im-node-update-http.js';
const text = z.string();
export const accountProfile = identityUser.pick({
  id:true,username:true,display_name:true,owner_id:true,locale:true,default_entry_node_id:true,owned_node_ids:true,created_at:true,avatar_version:true,
}).extend({user_id:text,signature:text.optional()});
const signature = text.regex(/^[^\r\n\u2028\u2029]*$/).trim().refine(value => [...value].length <= 80);
const accountPatch = z.object({display_name:text,signature:signature.optional(), default_entry_node_id:text.nullish(),locale:text.nullish()});
const timezone = z.object({timezone:text});
const policy = z.object({default_model:text,max_turn_per_run:z.int().positive(),max_attachment_size_mb:z.int().positive(),retention_days:z.int().positive(),
  audit_level:z.enum(['off','basic','strict']),rate_limit_per_min:z.int().positive()});
const patchNode = z.object({alias:text.nullish(),relay_enabled:z.boolean().nullish(),reporting_enabled:z.boolean().nullish()});
const lifecycle = z.object({
  agent_id:text, desired:z.enum(AGENT_LIFECYCLE_DESIRED_STATES), revision:z.int(),disabled_through_revision:z.int(),
  request_id:text.nullable(),actor_user_id:text.nullable(),requested_at:text,applied_revision:z.int(),observed:z.enum(AGENT_LIFECYCLE_OBSERVED_STATES),
  process_instance_id:text.nullable(),confirmed_at:text.nullable(),error_code:text.nullable(),error_detail:text.nullable(),
}) satisfies z.ZodType<AgentLifecycleSnapshot>;
const requestId = z.object({request_id:text.min(1).max(200)});
const deletion = z.object({
  agent_id:text, eligible:z.boolean(), requires_stop:z.boolean().optional(), has_pending_config:z.boolean().optional(), reason:text.optional(), revision:z.int(), profile_version:z.int(),
  workspace:nodeCommands['agent.deletion.preview'].result.shape.workspace,
  operation:z.object({operation_id:text,state:z.enum(agentDeletionStates),failure_stage:z.enum(agentDeletionFailureStages).optional(),purged:z.boolean().optional(),error_detail:text.optional(),delete_workspace:z.boolean()}).optional(),
}) satisfies z.ZodType<AgentDeletionView>;
const deleteAgent = requestId.extend({expected_revision:z.int(),expected_profile_version:z.int(),workspace_witness:text.optional()});
export type AgentDeletionRequest = z.input<typeof deleteAgent>;
const agent = '/im/v1/agents/:agent_id';
export const settingsHttp = {
  account:imJsonOperation('/im/v1/me','GET',accountProfile), updateAccount:imJsonOperation('/im/v1/me','PATCH',accountProfile,accountPatch),
  timezone:imJsonOperation('/im/v1/me/timezone','PATCH',timezone,timezone),
  policies:imJsonOperation('/im/v1/policies','GET',policy), updatePolicies:imJsonOperation('/im/v1/policies','PATCH',policy,policy),
  nodeConfig:imJsonOperation('/im/v1/nodes/:node_id/config','PATCH',nodeInfo,patchNode),
  lifecycle:imJsonOperation(`${agent}/lifecycle`,'GET',lifecycle),
  changeLifecycle:imJsonOperation(`${agent}/lifecycle`,'PUT',lifecycle,requestId.extend({enabled:z.boolean(),expected_revision:z.int()})),
  retryLifecycle:imJsonOperation(`${agent}/lifecycle/retry`,'POST',lifecycle,requestId),
  deletion:imJsonOperation(`${agent}/deletion`,'GET',deletion),
  deleteAgent:imJsonOperation(`${agent}/deletion`,'POST',deletion,deleteAgent),
  retryDeletion:imJsonOperation(`${agent}/deletion/retry`,'POST',deletion,z.object({operation_id:text})),
  dismissDeletion:imJsonOperation(`${agent}/deletion`,'DELETE',deletion),
};
