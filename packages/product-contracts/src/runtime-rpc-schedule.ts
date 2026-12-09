import { z } from 'zod';
import { bool, count, id, input, rpc, text } from './runtime-rpc-schema.js';

const common = { agentId: id, sessionId: id };
const catalog = { ...common, sessionId: id.optional() };
export const scheduleStatus = z.enum(['active', 'paused', 'ended']);
const timing = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('after'), afterSeconds: count }),
  z.object({ kind: z.literal('at') }),
  z.object({ kind: z.literal('every'), everySeconds: count }),
  z.object({ kind: z.literal('daily'), time: text, timeZone: text }),
  z.object({ kind: z.literal('weekly'), time: text, timeZone: text, weekdays: z.array(z.int()) }),
  z.object({ kind: z.literal('cron'), expression: text, timeZone: text }),
  z.object({ kind: z.literal('rrule'), rrule: text }),
]);
const schedule = z.intersection(z.object({ scheduledAt: text }), timing);
const record = z.intersection(z.object({ id, title: text, prompt: text }), schedule);
const receipt = z.object({ scheduledAt: text, deliveredAt: text, messageId: id, prompt: text.optional() });
const deliverySummary = z.object({ scheduledAt: text, deliveredAt: text, targetSessionId: id });
const modelTask = z.intersection(record, z.object({
  scheduledAtLocal: text,
  status: scheduleStatus,
  updatedAt: text.optional(),
  lastDelivery: deliverySummary.optional(),
}));
const listPage = z.object({
  items: z.array(modelTask),
  shown: count,
  total: count,
  limit: count,
  offset: count,
});
const history = z.union([
  z.object({
    id,
    records: z.array(receipt),
    earlierRecordsUnavailable: bool,
    earlierRecordsPruned: bool.optional(),
    retention: z.object({ days: count, records: count }).optional(),
    nextBefore: id.optional(),
  }),
  z.object({ id, code: z.enum(['schedule_not_found', 'delivery_cursor_not_found']) }),
]);
const scheduleError = z.object({
  code: z.enum([
    'invalid_prompt',
    'invalid_selector',
    'invalid_rule',
    'invalid_time_zone',
    'not_future',
    'time_out_of_range',
    'frequency_too_high',
    'subagent_session',
    'internal_error',
  ]),
  message: text,
});
const viewResult = z.union([
  modelTask,
  z.object({ id, code: z.literal('schedule_not_found') }),
]);
const editResult = z.union([
  modelTask,
  z.object({ id, deleted: z.literal(true) }),
  z.object({ id, code: z.enum(['schedule_not_found', 'schedule_conflict']) }),
  scheduleError,
]);

export const scheduleActions = {
  jobs: rpc(input({ ...catalog, action: z.literal('jobs') }), z.array(z.object({
    id,
    sessionId: id,
    name: text,
    instruction: text,
    schedule,
    status: scheduleStatus,
    enabled: bool,
    delete_after_run: bool,
  }))),
  history: rpc(input({ ...common, action: z.literal('history'), args: z.object({ id, limit: z.int().min(1).max(100).optional() }) }), history),
  delete: rpc(input({
    ...common,
    action: z.literal('delete'),
    args: z.object({ id, expectedUpdatedAt: text.nullable().optional() }),
  }), z.discriminatedUnion('deleted', [
    z.object({ id, deleted: z.literal(true) }),
    z.object({ id, deleted: z.literal(false), code: z.enum(['schedule_not_found', 'schedule_conflict']) }),
  ])),
  catalog: rpc(input({ ...catalog, action: z.literal('catalog') }), z.array(z.intersection(record, z.object({
    sessionId: id,
    status: scheduleStatus,
    lastDelivery: receipt.optional(),
  })))),
  list: rpc(input({
    ...common,
    action: z.literal('list'),
    args: z.object({
      active: bool.optional(),
      limit: z.int().min(1).max(100).optional(),
      offset: z.int().min(0).optional(),
    }).optional(),
  }), listPage),
  view: rpc(input({ ...common, action: z.literal('view'), args: z.object({ id }) }), viewResult),
  create: rpc(input({
    ...common,
    action: z.literal('create'),
    args: z.object({ title: text, prompt: text, rrule: text }),
  }), modelTask),
  edit: rpc(input({
    ...common,
    action: z.literal('edit'),
    args: z.object({
      id,
      action: z.enum(['update', 'delete']),
      title: text.optional(),
      prompt: text.optional(),
      rrule: text.optional(),
      active: bool.optional(),
      expectedUpdatedAt: text.nullable().optional(),
    }),
  }), editResult),
};

export type ScheduleStatus = z.output<typeof scheduleStatus>;
export type ScheduleAction = keyof typeof scheduleActions;
export type ScheduleInput<A extends ScheduleAction> = z.output<(typeof scheduleActions)[A]['input']>;
export type ScheduleOutput<A extends ScheduleAction> = z.output<(typeof scheduleActions)[A]['result']>;
