import {desktopClaim,desktopFinish} from './pa-desktop-operation.js';
export {desktopActions,desktopSelection,desktopProofInput,type DesktopReceipt} from './pa-desktop-operation.js';
import {paOperationCard,paDecision} from './pa-operation.js';
export {paOperationCard,type PaOperationCard} from './pa-operation.js';
import {runtimeVerification} from './node-rpc.js';
import { z } from 'zod';
import { PERSONAL_COLLABORATION_SCOPES } from './collaboration.js';
import { imJsonOperation } from './im-json-operation.js';
import { workerRuntimeSchema } from './worker-runtimes.js';

const scope = z.enum(PERSONAL_COLLABORATION_SCOPES);
export const personalBinding = z.looseObject({
  binding_id: z.string(), agent_id: z.string(), owner_id: z.string(), owner_user_id: z.string(),
  node_id: z.string(), node_epoch: z.number().int(), conversation_id: z.string(), display_name: z.string(),
  status: z.enum(['pending', 'active', 'unavailable']), request_key: z.string().optional(),
  collaboration_scope: scope.optional(), avatar_variant: z.number().nullable().optional(),
  execution_mode: z.enum(['native','super']).optional(), main_runtime: workerRuntimeSchema.optional(),
});
export const personalPolicy = z.object({ revision: z.number().int(), excluded_conversation_ids: z.array(z.string()) });
export const personalState = z.object({
  binding: personalBinding.nullable(), policy: personalPolicy.nullable(),
  creation: z.object({ request_key: z.string(), collaboration_scope: scope.optional(), execution_mode: z.enum(['native','super']).optional(), main_runtime: workerRuntimeSchema.optional() }).nullish(),
});
const createBody = z.object({
  runtime_verification:runtimeVerification.optional(),
  request_key: z.string(), node_id: z.string(), display_name: z.string(), confirm_binding_id: z.string().optional(),
  avatar_variant: z.number().optional(), collaboration_scope: scope.optional(),
  execution_mode: z.enum(['native','super']).optional(), main_runtime: workerRuntimeSchema.optional(),
  default_model: z.string().nullish(),
  reasoning_effort: z.string().nullish(),
});
const incident = z.looseObject({
  id: z.string(), actor_id: z.string(), avatar_id: z.string().optional(), avatar_version: z.string().nullish(),
  actor_name: z.string(), conversation_id: z.string(), source_message_id: z.string(), category: z.string(),
  reason: z.string(), count: z.number().int(), status: z.string(), owner_notice_message_id: z.string().nullable(),
  peer_notice_message_id: z.string().nullish(),
});
const block = z.object({
  actor_id: z.string(), avatar_id: z.string().optional(), avatar_version: z.string().nullish(), actor_name: z.string(),
  reason: z.string(), evidence: z.array(z.object({
    id: z.string(), reason: z.string(), original: z.boolean(), conversation_id: z.string(), message_id: z.string().nullable(),
  })),
});
const base = '/im/v1/personal-agent';
export const personalHttp = {
  operation: imJsonOperation('/im/v1/pa/operations/:operation_ref','GET',paOperationCard),
  claimDesktopOperation: imJsonOperation('/im/v1/pa/operations/:operation_ref/desktop/claim','POST',
    z.strictObject({ticket:z.string().min(1),revision:z.int().positive()}),desktopClaim),
  finishDesktopOperation: imJsonOperation('/im/v1/pa/operations/:operation_ref/desktop/finish','POST',paOperationCard,desktopFinish),
  decideOperation: imJsonOperation('/im/v1/pa/operations/:operation_ref/decision','POST',paOperationCard,paDecision),
  state: imJsonOperation(base, 'GET', personalState),
  create: imJsonOperation(base, 'POST', personalState, createBody),
  rename: imJsonOperation(base, 'PATCH', personalState, z.object({display_name: z.string()})),
  policy: imJsonOperation(`${base}/policy`, 'PATCH', personalPolicy, z.object({
    expected_revision: z.number().int(), excluded_conversation_ids: z.array(z.string()).optional(),
  })),
  sources: imJsonOperation(`${base}/sources`, 'GET', z.object({
    policy: personalPolicy.nullable(), items: z.array(z.looseObject({id: z.string(), excluded: z.boolean()})),
  })),
  incidents: imJsonOperation(`${base}/incidents`, 'GET', z.object({items: z.array(incident)})),
  decide: imJsonOperation(`${base}/incidents/:id`, 'POST', incident, z.object({
    action: z.enum(['block', 'misunderstanding', 'dismiss']),
  })),
  blocks: imJsonOperation(`${base}/blocked-contacts`, 'GET', z.object({items: z.array(block)})),
  unblock: imJsonOperation(`${base}/blocked-contacts/:actorId`, 'DELETE', z.object({ok: z.boolean()})),
};
export type CreatePersonalAgent = z.input<typeof createBody>;
export type PersonalIncident = z.output<typeof incident>;
export type BlockedPersonalContact = z.output<typeof block>;
export type PersonalAgentBinding = z.output<typeof personalBinding>;
export type PersonalAgentPolicy = z.output<typeof personalPolicy>;
export type PersonalAgentState = z.output<typeof personalState>;
export {teamAssembly} from './pa-operation.js';
export {chatOperationGuide,chatQueries,parseChatOperation} from './pa-chat-operation.js';
