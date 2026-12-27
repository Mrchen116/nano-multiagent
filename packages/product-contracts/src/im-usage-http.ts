import { z } from 'zod';
import { imJsonOperation } from './im-json-operation.js';

// Older strict decoders must receive their original field set.
export const usageExtendedAccept = 'application/json; usage=2';
export const usagePolicyVersion = '1';
export const usageMetricNames = [
  'consent_started','model_ready','assistant_ready','request_started','first_success',
  'active_minutes','requests','agents_created','agents_current','pa_current','agents_used',
  'runs_started','runs_completed','runs_failed','runs_cancelled','worker_runs',
  'duration_ms','duration_samples','first_response_ms','first_response_samples',
  'files','browser','schedule','memory','skills','delegation','other',
  'api','subscription','openai','anthropic','google','custom','dsh','codex','claude','antigravity',
  'error_network','error_auth','error_limit','error_other','feedback_helpful','feedback_problem',
] as const;
export type UsageMetric = typeof usageMetricNames[number];
const count = z.number().int().min(0).max(1_000_000_000);
export const usagePlatform = z.enum(['web','macos','windows','ios','linux','unknown']);
const total = z.number().int().nonnegative();
const label = z.string().max(80).regex(/^[a-zA-Z0-9._-]+$/);
export const usageConsent = z.object({
  enabled:z.boolean(), available:z.boolean(), receiver:z.string(), policy_version:z.literal(usagePolicyVersion),
  retention_days:z.literal(90), scope:z.literal('current_server_account'), generation:z.string(),
  suspended:z.boolean(), team_enabled:z.boolean().optional(), team_suspended:z.boolean().optional(),
  summary_available:z.boolean().optional(),
}).strict();
export const usageActivity = z.object({
  kind:z.enum(['active','model_ready','assistant_ready','feedback_helpful','feedback_problem']),
  client_id:z.uuid(), generation:z.string().max(80), platform:usagePlatform, version:label,
}).strict();
export const usageDaily = z.object({
  source:z.literal('local_agent').optional(), subject_id:z.uuid(), day:z.iso.date(), first_day:z.iso.date(),
  revision:z.number().int().positive(), channel:label, version:label, platform:usagePlatform,
  mode:z.enum(['personal','team']), devices:count, client_ids:z.array(z.uuid()).max(64), active_buckets:z.array(z.number().int().min(0).max(1439)).max(1440).default([]), metrics:z.partialRecord(z.enum(usageMetricNames),count),
}).strict();
const installation = z.object({
  current:count, cumulative:count, active_7d:count, uses_local:z.boolean(), switches:total,
  active_minutes:total, feedback_helpful:total, feedback_problem:total, model_ready:total, assistant_ready:total,
}).strict();
const team = z.object({
  members:count, pending:count, new_members:count, invites:count, invite_joins:count,
  agents:count, nodes:count, dau:count, wau:count, initial:count, peak:count,
}).strict();
const snapshot = {id:z.uuid(), day:z.iso.date(), revision:z.number().int().positive(), channel:label};
export const usageSnapshot = z.discriminatedUnion('kind',[
  installation.extend({...snapshot,kind:z.literal('installation'),platform:usagePlatform,version:label,
    active_minutes:count.max(1440), switches:count, feedback_helpful:count, feedback_problem:count, model_ready:count, assistant_ready:count}),
  team.extend({...snapshot,kind:z.literal('team')}),
]);
export type UsageSnapshot = z.infer<typeof usageSnapshot>;
export const usageSummary = z.object({
  days:z.number(), subjects:total, devices:total, active_subjects:total, weekly_active:total,
  downloads:total, modes:z.object({personal:total,team:total}), multi_device_subjects:total, metrics:z.partialRecord(z.enum(usageMetricNames),total),
  retention:z.array(z.object({day:z.number(),eligible:total,retained:total})),
  daily:z.array(z.object({day:z.string(),active:total,observed:total})),
  dimensions:z.object({channels:z.array(z.string()),versions:z.array(z.string()),platforms:z.array(z.string())}),
  generated_at:z.string(), installations:z.array(installation).optional(), teams:z.array(team).optional(),
}).strict();
const ok=z.object({status:z.literal('ok')}).strict();
export const usageHttp = {
  consent:imJsonOperation('/im/v1/usage/consent','GET',usageConsent),
  setConsent:imJsonOperation('/im/v1/usage/consent','PATCH',usageConsent,z.object({enabled:z.boolean(),receiver:z.string().max(2048),policy_version:z.literal(usagePolicyVersion)}).strict()),
  activity:imJsonOperation('/im/v1/usage/activity','POST',ok,usageActivity),
  ingest:imJsonOperation('/im/v1/usage/ingest','POST',ok,z.discriminatedUnion('schema_version',[
    z.object({schema_version:z.literal(1),records:z.array(usageDaily).min(1).max(50)}).strict(),
    z.object({schema_version:z.literal(2),records:z.array(usageSnapshot).min(1).max(50)}).strict(),
  ])),
  summary:imJsonOperation('/im/v1/usage/summary','GET',usageSummary),
};
export type UsageConsent = z.infer<typeof usageConsent>;
export type UsageDaily = z.infer<typeof usageDaily>;
export type UsageSummary = z.infer<typeof usageSummary>;
export type UsageActivity = z.infer<typeof usageActivity>;

/** Normalize release tags without confusing an archive digest with a product version. */
export function normalizeUsageVersion(value:unknown):string {
 if(typeof value!=='string')return 'unknown';
 const version=value.replace(/^v(?=\d+\.)/,'').replace(/^node-(?=[a-f0-9]{40}$)/,'');
 return /^[a-zA-Z0-9._-]{1,80}$/.test(version)?version:'unknown';
}
