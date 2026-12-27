import { fail, type Row } from './context.js';

/** Check whether a PA task proposal declares any `wait.schedule` directive (object or null). */
export function taskHasWaitSchedule(command: Row | undefined): boolean {
  const args = command?.arguments;
  if (!args || typeof args !== 'object') return false;
  if (
    command.action === 'create' &&
    args.wait &&
    typeof args.wait === 'object' &&
    Object.prototype.hasOwnProperty.call(args.wait, 'schedule')
  ) {
    return true;
  }
  if (Array.isArray(args.operations)) {
    for (const op of args.operations) {
      if (!op || typeof op !== 'object') continue;
      if (op.op === 'add_task' && op.wait && typeof op.wait === 'object' && Object.prototype.hasOwnProperty.call(op.wait, 'schedule')) {
        return true;
      }
      if (
        op.op === 'update_task' &&
        op.patch?.wait &&
        typeof op.patch.wait === 'object' &&
        Object.prototype.hasOwnProperty.call(op.patch.wait, 'schedule')
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Strip transient `wait.schedule` directives and bind node-materialized `schedule_id` values
 * onto a PA task proposal before IM executes the reviewed or pure-owner-private commit.
 *
 * Args:
 *   command: Frozen PA task proposal payload (`action` + `arguments`).
 *   resolved: Deterministic `nodeKey` (`root` | `op:<i>`) to `schedule_id` map supplied at commit.
 * Returns:
 *   Deep-cloned task command with resolved `wait.schedule_id` bindings and no transient fields.
 */
export function applyResolvedManagedSchedules(command: Row, resolved: unknown): Row {
  const cloned: Row = JSON.parse(JSON.stringify(command));
  const map = resolved && typeof resolved === 'object' && !Array.isArray(resolved) ? (resolved as Record<string, unknown>) : {};
  const consumed = new Set<string>();
  const resolveWait = (nodeKey: string, wait: Row | undefined) => {
    if (!wait || typeof wait !== 'object' || !Object.prototype.hasOwnProperty.call(wait, 'schedule')) return;
    const raw = wait.schedule;
    delete wait.schedule;
    delete wait.next_check_at;
    delete wait.owner_agent_id;
    delete wait.session_id;
    if (raw === null) {
      delete wait.schedule_id;
      return;
    }
    if (raw === undefined) return;
    const scheduleId = map[nodeKey];
    if (typeof scheduleId !== 'string' || !scheduleId.trim()) {
      fail(422, 'invalid_managed_schedule_binding');
    }
    wait.schedule_id = scheduleId.trim();
    consumed.add(nodeKey);
  };
  if (cloned.action === 'create') resolveWait('root', cloned.arguments?.wait);
  if (Array.isArray(cloned.arguments?.operations)) {
    for (let i = 0; i < cloned.arguments.operations.length; i += 1) {
      const op = cloned.arguments.operations[i];
      if (!op || typeof op !== 'object') continue;
      if (op.op === 'add_task') resolveWait(`op:${i}`, op.wait);
      else if (op.op === 'update_task') resolveWait(`op:${i}`, op.patch?.wait);
    }
  }
  for (const key of Object.keys(map)) {
    if (!consumed.has(key)) fail(422, 'invalid_managed_schedule_binding');
  }
  return cloned;
}
