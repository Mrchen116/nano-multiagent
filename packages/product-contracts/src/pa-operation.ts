import {z} from 'zod';

const id = z.string().min(1);
const field = z.strictObject({label:z.string(),value:z.string()});
export const paOperationCard = z.strictObject({
  operation_ref:id, revision:z.int().positive(), action:id, title:id, summary:z.string(),
  impact:z.string(), details:field.array(),
  steps:field.extend({status:z.string()}).array().optional(),
  status:z.enum(['pending','running','completed','needs_owner','unknown','stopped','cancelled','expired','stale','failed']),
  expires_at:z.string().nullable(), actions:z.enum(['confirm','cancel','resume']).array(),
  result_conversation_id:id.nullish(),confirm_label:id.optional(),resume_label:id.optional(),
});
export type PaOperationCard = z.infer<typeof paOperationCard>;
export const paDecision = z.strictObject({revision:z.int().positive(),decision:z.enum(['confirm','cancel','resume'])});
export const crewdenInput = z.strictObject({
  action:z.enum(['describe','query','request','status','resume','cancel']),
  operation:id.optional(),args:z.record(id,z.unknown()).optional(),source_message_id:id.optional(),
  operation_ref:id.optional(),request_key:id.max(128).optional(),
});

const role = z.strictObject({
  display_name:id.max(80), initial_role:z.string().max(2000).optional(),
  workspace_root:id.optional(),extra_tools:id.array().optional(),
  extra_features:z.enum(['computer_use','plugin_management']).array().optional(),
});
export const teamAssembly = z.strictObject({
  title:id.max(128), pinned:z.boolean().default(false),node_id:id.optional(),
  agents:z.array(z.union([role,z.strictObject({agent_id:id})])).min(1).max(20),
});
