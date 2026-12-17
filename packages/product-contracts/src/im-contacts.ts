import {z} from 'zod';
import {agentHealthSummarySchema} from './agent-health.js';

const string = z.string(), number = z.number(), bool = z.boolean(), text = string.nullish();
// LEFT JOINs leave node_name and owner_display_name nullable for unbound or retired agent nodes.
export const contactKind = z.enum(['human','agent']);
const contactBase = z.object({
  user_id:string,display_name:string,username:string.optional(),agent_id:string.optional(),
  role:z.literal('personal').optional(),lifecycle_disabled:bool.optional(),lifecycle_stopping:bool.optional(),runtime_unavailable:bool.optional(),avatar_variant:number.nullish(),avatar_version:text,
  owner_id:string.optional(),owner_user_id:string.optional(),space_id:string.optional(),owner_display_name:text,node_name:text,
  status:z.enum(['online','offline','degraded']).optional(),work_mode:z.enum(['global','single_thread']).optional(),
  collaboration_scope:z.enum(['team','project','owner_only']).optional(),
  health:agentHealthSummarySchema.nullish(),
});
export const humanContact = contactBase.extend({kind:z.literal('human'),username:string,signature:string.optional()});
export const agentContact = contactBase.extend({kind:z.literal('agent'),agent_id:string,signature:string.optional()});
export const contact = z.discriminatedUnion('kind',[humanContact,agentContact]);

export const contactDelta = z.object({
  upserts: z.array(contact),
  removed_user_ids: z.array(z.string().min(1)),
});
export type ContactDelta = z.output<typeof contactDelta>;
