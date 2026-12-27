import { Service, type Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import { MAX_TITLE_LENGTH, ScheduleInputError, type ScheduleService } from '@deepseek-ai/dsh-schedule';
import { delegationDepthOf } from '@deepseek-ai/dsh-subagent';
import type { ToolExecution } from '@deepseek-ai/dsh-tools';
import type { ScheduleInput, ScheduleOutput } from '@nano/product-contracts/runtime-rpc';
import {
  NANO_DEFAULT_LIST_LIMIT,
  NANO_MAX_LIST_LIMIT,
  createSessionSchedule,
  editSessionSchedule,
  listSessionSchedules,
  viewSessionSchedule,
} from '../cron-owners.js';

export type ScheduleOwnerHandle =
  | { readonly mode: 'native'; readonly schedule: ScheduleService }
  | { readonly mode: 'logical' };

export interface LogicalCronClockImpl {
  readonly enabled: boolean;
  now(): number;
  createSchedule(
    agentId: string,
    sessionId: string,
    args: { title?: unknown; prompt?: unknown; rrule?: unknown },
    signal?: AbortSignal,
  ): Promise<ScheduleOutput<'create'> | { code: string; message: string }>;
  listSchedules(
    agentId: string,
    sessionId: string,
    args?: { active?: boolean; limit?: number; offset?: number },
  ): Promise<ScheduleOutput<'list'>>;
  viewSchedule(agentId: string, sessionId: string, id: string): Promise<ScheduleOutput<'view'>>;
  editSchedule(
    agentId: string,
    sessionId: string,
    args: ScheduleInput<'edit'>['args'],
    signal?: AbortSignal,
  ): Promise<ScheduleOutput<'edit'>>;
}

export class LogicalCronClock extends Service implements LogicalCronClockImpl {
  constructor(ctx: Context, private readonly impl: LogicalCronClockImpl) {
    super(ctx, 'nanoCronClock');
  }
  get enabled(): boolean { return this.impl.enabled; }
  now(): number { return this.impl.now(); }
  createSchedule(
    agentId: string,
    sessionId: string,
    args: { title?: unknown; prompt?: unknown; rrule?: unknown },
    signal?: AbortSignal,
  ) {
    return this.impl.createSchedule(agentId, sessionId, args, signal);
  }
  listSchedules(agentId: string, sessionId: string, args?: { active?: boolean; limit?: number; offset?: number }) {
    return this.impl.listSchedules(agentId, sessionId, args);
  }
  viewSchedule(agentId: string, sessionId: string, id: string) {
    return this.impl.viewSchedule(agentId, sessionId, id);
  }
  editSchedule(agentId: string, sessionId: string, args: ScheduleInput<'edit'>['args'], signal?: AbortSignal) {
    return this.impl.editSchedule(agentId, sessionId, args, signal);
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    nanoCronClock?: LogicalCronClock;
    nanoScheduleOwner?: ScheduleOwnerHandle;
  }
}

export const name = 'nano-cron';
export const inject = ['tools', 'systemPrompt', 'nanoProduct'];
export interface Config { agentId: string }
export const scheduleRealm = (agentId: string) => Symbol.for(`nano-schedule:${agentId}`);
export const scheduleOwnerRealm = (agentId: string) => Symbol.for(`nano-schedule-owner:${agentId}`);

const MANAGEMENT_AUTHORIZATION = 'Only create or modify scheduled tasks when requested or authorized under the source authority rules, or within a confirmed ROLE.md / proactive check-in rule; prior authorization for the running scheduled task remains valid.';

const CREATE_DESCRIPTION =
  'Create a scheduled task delivered to this main Session. At each occurrence of rrule, prompt is delivered to this main Session '
  + 'as a scheduled message from the user. The result includes the task id and the next occurrence as scheduledAt in UTC '
  + 'and scheduledAtLocal in the zone of rrule. '
  + 'After downtime, only the latest missed occurrence is delivered. Delivery can repeat after a crash.';

const LIST_DESCRIPTION =
  'List scheduled tasks bound to this main Session. Active tasks come first, ordered by scheduledAt.';

const VIEW_DESCRIPTION = 'View one scheduled task bound to this main Session by id.';

const EDIT_DESCRIPTION =
  'Update, pause, resume, or delete one standalone scheduled task bound to this main Session by id. '
  + 'Task-managed reminders created via task_graph must be rescheduled, cancelled, or closed through task_graph—schedule_edit rejects direct changes to task-managed schedules. '
  + 'Deleting does not retract queued messages.';

const TITLE_HELP = `Task name of at most ${MAX_TITLE_LENGTH} characters in the user's language: action plus object. `
  + 'Omit timing, status, ids, and bracketed suffixes.';

const RRULE_HELP =
  'Supported RFC 5545 subset: one DTSTART line, a newline, and one RRULE line. '
  + 'DTSTART ends in Z for UTC or carries TZID with an IANA time zone; '
  + 'a fixed offset such as UTC+5 is Etc/GMT-5, with the sign reversed. '
  + 'DTSTART must name an existing local time. A TZID rule keeps local clock time across daylight-saving changes; '
  + 'generated nonexistent local times are skipped, and repeated ones occur once, at the earlier instant. '
  + 'DTSTART may be in the past; delivery starts with the first occurrence after creation. '
  + 'A one-time delivery is RRULE:FREQ=DAILY;COUNT=1. '
  + 'No SECONDLY; BYSECOND takes one value. COUNT is at most 1000; use UNTIL for longer rules. '
  + 'MINUTELY and HOURLY accept no BY parts, so select clock times with DAILY or WEEKLY plus BYHOUR and BYMINUTE. '
  + 'BYMONTHDAY and ordinal BYDAY require MONTHLY or YEARLY; BYYEARDAY and BYWEEKNO require YEARLY. '
  + 'Ordinal BYDAY cannot combine with BYWEEKNO. Each FREQ period allows at most 10080 candidates before BYSETPOS, '
  + 'which accepts at most 31 values. '
  + 'UNTIL is a UTC instant ending in Z. '
  + 'Example: "DTSTART;TZID=Asia/Singapore:20260901T080000\\nRRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"';

const jsonOutput = {
  schema: { type: 'object' as const, additionalProperties: true },
  render: (_args: unknown, result: unknown) => [{ type: 'text' as const, text: JSON.stringify(result) }],
};

async function runForRootSession(exec: ToolExecution, operation: (agent: Agent) => Promise<unknown>): Promise<unknown> {
  const agent = exec.agent;
  if (!agent) return { code: 'internal_error', message: 'The schedule operation failed.' };
  if (delegationDepthOf(agent) > 0 || agent.session.header.origin === 'subagent') {
    return { code: 'subagent_session', message: 'A delegated subagent cannot use scheduled tasks.' };
  }
  try {
    return await operation(agent);
  } catch (error) {
    if (error instanceof ScheduleInputError) return { code: error.code, message: error.message };
    return { code: 'internal_error', message: 'The schedule operation failed.' };
  }
}

/** Session tools follow the long-lived owner for this product Agent with DSH 0.2.2's 4-tool surface locked to the main Session. */
export function apply(ctx: Context, config: Config) {
  const scoped = ctx.isolate('schedule', scheduleRealm(config.agentId))
    .isolate('nanoScheduleOwner', scheduleOwnerRealm(config.agentId));
  scoped.inject(['nanoScheduleOwner', 'tools', 'systemPrompt', 'nanoProduct'], child => {
    const ownerHandle = child.nanoScheduleOwner!;
    child.systemPrompt.section({
      name: 'tool:schedule',
      order: child.systemPrompt.getSectionOrder('TOOL_SCHEDULE'),
      text: ({ scope }) =>
        child.tools.get('schedule_create', scope) !== undefined || child.tools.get('schedule_edit', scope) !== undefined
          ? MANAGEMENT_AUTHORIZATION
          : '',
    });

    child.tools.register({
      name: 'schedule_create',
      description: CREATE_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: TITLE_HELP },
          prompt: { type: 'string', description: 'Instruction delivered at each occurrence.' },
          rrule: { type: 'string', description: RRULE_HELP },
        },
        required: ['title', 'prompt', 'rrule'],
        additionalProperties: false,
      },
      output: jsonOutput,
      execute: (args, exec) =>
        runForRootSession(exec, async agent => {
          const input = (args ?? {}) as { title: string; prompt: string; rrule: string };
          if (ownerHandle.mode === 'logical') {
            const clock = ctx.get('nanoCronClock');
            if (!clock) return { code: 'internal_error', message: 'The schedule operation failed.' };
            return clock.createSchedule(config.agentId, agent.session.id, input, exec.signal);
          }
          return createSessionSchedule(ownerHandle.schedule, agent.session.id, input, exec.signal);
        }),
    });

    child.tools.register({
      name: 'schedule_list',
      description: LIST_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          active: {
            type: 'boolean',
            description: 'true for active tasks only; false for paused and ended tasks only; omitted for all tasks in this main Session.',
          },
          limit: {
            type: 'integer',
            description: `Page size from 1 to ${NANO_MAX_LIST_LIMIT}; defaults to ${NANO_DEFAULT_LIST_LIMIT}.`,
          },
          offset: {
            type: 'integer',
            description: 'Number of tasks to skip; defaults to 0.',
          },
        },
        additionalProperties: false,
      },
      output: jsonOutput,
      isConcurrencySafe: () => true,
      execute: (args, exec) =>
        runForRootSession(exec, async agent => {
          const input = (args ?? {}) as { active?: boolean; limit?: number; offset?: number };
          if (ownerHandle.mode === 'logical') {
            const clock = ctx.get('nanoCronClock');
            if (!clock) return { code: 'internal_error', message: 'The schedule operation failed.' };
            return clock.listSchedules(config.agentId, agent.session.id, input);
          }
          return listSessionSchedules(ownerHandle.schedule, agent.session.id, input);
        }),
    });

    child.tools.register({
      name: 'schedule_view',
      description: VIEW_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task id.' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: jsonOutput,
      isConcurrencySafe: () => true,
      execute: (args, exec) =>
        runForRootSession(exec, async agent => {
          const id = String((args as { id: string }).id);
          if (ownerHandle.mode === 'logical') {
            const clock = ctx.get('nanoCronClock');
            if (!clock) return { code: 'internal_error', message: 'The schedule operation failed.' };
            return clock.viewSchedule(config.agentId, agent.session.id, id);
          }
          return viewSessionSchedule(ownerHandle.schedule, agent.session.id, id);
        }),
    });

    child.tools.register({
      name: 'schedule_edit',
      description: EDIT_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Task id.' },
          action: {
            type: 'string',
            enum: ['update', 'delete'],
            description: 'update applies the provided fields, at least one; delete removes the task.',
          },
          title: { type: 'string', description: TITLE_HELP },
          prompt: { type: 'string', description: 'New instruction delivered at each occurrence.' },
          rrule: { type: 'string', description: 'New recurrence in the schedule_create rrule format.' },
          active: {
            type: 'boolean',
            description: 'false pauses the task; true resumes only if its timing has a future occurrence. Otherwise provide a new rrule.',
          },
          expectedUpdatedAt: {
            type: 'string',
            description: 'updatedAt from the latest result that returned this task; if the task changed after that result, the result is schedule_conflict and nothing changes.',
          },
        },
        required: ['id', 'action'],
        additionalProperties: false,
      },
      output: jsonOutput,
      execute: (args, exec) =>
        runForRootSession(exec, async agent => {
          const input = (args ?? {}) as ScheduleInput<'edit'>['args'];
          if (typeof input.id === 'string' && input.id.trim()) {
            const guard = await child.nanoProduct.call('schedule.guard', { id: input.id.trim() }, exec) as {
              allowed?: boolean;
              code?: string;
              graph_id?: string;
              node_id?: string;
              message?: string;
            };
            if (guard && guard.allowed === false) {
              return {
                id: input.id,
                code: guard.code ?? 'task_managed_schedule',
                ...(guard.graph_id ? { graph_id: guard.graph_id } : {}),
                ...(guard.node_id ? { node_id: guard.node_id } : {}),
                message: guard.message ?? 'This schedule is managed by a task; use task_graph instead.',
              };
            }
          }
          if (input.action === 'delete') {
            if (input.title !== undefined || input.prompt !== undefined || input.rrule !== undefined || input.active !== undefined) {
              return { code: 'invalid_selector', message: 'delete accepts only id, action, and expectedUpdatedAt.' };
            }
            const deleted = await child.nanoProduct.call('schedule.delete', {
              id: input.id,
              ...(input.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: input.expectedUpdatedAt } : {}),
            }, exec) as { id: string; deleted?: boolean; code?: 'schedule_not_found' | 'schedule_conflict' };
            if (deleted.deleted) return { id: deleted.id, deleted: true };
            return { id: deleted.id, code: deleted.code ?? 'schedule_not_found' };
          }
          if (ownerHandle.mode === 'logical') {
            const clock = ctx.get('nanoCronClock');
            if (!clock) return { code: 'internal_error', message: 'The schedule operation failed.' };
            return clock.editSchedule(config.agentId, agent.session.id, input, exec.signal);
          }
          return editSessionSchedule(ownerHandle.schedule, agent.session.id, input, exec.signal);
        }),
    });
  });
}
