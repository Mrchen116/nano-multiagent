import {z} from 'zod';

const id = z.string().min(1);
const count = z.int().nonnegative();
const reason = z.enum(['timeout','connection','interrupted','unknown']);
const phase = z.enum(['preparing','waiting','generating','tool','retrying','unknown']);
const identity = {session_id:id,turn_id:id};
export const paWorkTurn = z.strictObject({agent_id:id,...identity});
export const paWorkInterrupt = z.strictObject({targets:paWorkTurn.array().min(1)});
export const paWorkFilter = z.strictObject({agent_id:id.optional()});
export const turnInterruption = z.strictObject({status:z.enum(['interrupted','stale','ended','unavailable','pending'])});
export const workStopTarget = z.strictObject({...identity,native_turn:count,segment_id:id,node_epoch:count});
export type WorkStopTarget = z.output<typeof workStopTarget>;

const retry = z.strictObject({
  segment_id:id.max(100),started_ms:count.nullable(),retry_count:count,last_retry_ms:count.nullable(),reason,
});
export const retryResult = retry.extend({ended_ms:count,outcome:z.enum(['recovered','failed','interrupted'])});
export type WorkRetrySummary = z.output<typeof retry> & Partial<Pick<z.output<typeof retryResult>,'ended_ms'|'outcome'>>;

/** The live stage is an observation, independent of journal acknowledgements. */
export const runtimeProgress = z.strictObject({
  native_turn:count,step:count,seq:count,phase,since_ms:count,started_ms:count.nullable(),
  retry_seq:count.optional(),
});
export type RuntimeProgress = z.output<typeof runtimeProgress>;

export const nodeProgress = z.strictObject({
  ...identity,native_turn:count,phase,since_ms:count,retry:retry.optional(),revision:count,
});
export type NodeProgress = z.output<typeof nodeProgress>;
export const workProgress = z.object({
  ...identity,phase,since_ms:count,server_ms:count,quiet:z.boolean(),retry:retry.optional(),stop_target:workStopTarget.optional(),
});
export type WorkProgress = z.output<typeof workProgress>;
export const agentWait = z.object({
  kind:z.enum(['quiet','retrying']),since_ms:count,server_ms:count,reason:reason.optional(),
  session_id:id.optional(),turn_id:id.optional(),
});
export type AgentWait = z.output<typeof agentWait>;
