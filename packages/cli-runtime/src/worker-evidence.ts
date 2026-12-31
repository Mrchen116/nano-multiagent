import { z } from 'zod';
import type { RuntimeWorkerDetail } from '@nano/product-contracts';
import { extractToolSummary } from './drivers/work-details.js';
import {
  inspectionSummary, MAX_STORED_ENTRY_CHARS, redactSecrets, sanitizeWorkerValue, type WorkerHistoryEntry,
} from './worker-inspection.js';

// Keep the selected input small enough to accompany the first single-item slice.
// The retained output remains in text, so continuation offsets never need two units.
export const workerEvidenceSchema = z.object({
  command_input: z.string().optional(),
  patch: z.string().optional(),
  files: z.array(z.object({
    path: z.string(), operation: z.string().optional(), diff: z.string().optional(),
  })).optional(),
  todos: z.array(z.object({ text: z.string(), status: z.string().optional() })).optional(),
  truncated: z.boolean().optional(),
});
export type WorkerEvidence = z.infer<typeof workerEvidenceSchema>;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Select public inputs from known operations before masking and clipping. */
export function workerToolInput(name: string | undefined, args: unknown, redact?: (text: string) => string) {
  const input = record(args);
  const evidence: WorkerEvidence = {};
  let remaining = 1200;
  let redacted = false;
  function field(value: unknown, cap = remaining) {
    if (typeof value !== 'string' || !value) return undefined;
    const safe = redactSecrets(sanitizeWorkerValue(redact?.(value) ?? value, Infinity)).text;
    if (safe !== value || /\[REDACTED/i.test(safe)) redacted = true;
    let part = safe.slice(0, Math.min(cap, remaining));
    // Control characters can expand sixfold in JSON. Count the encoded payload.
    while (JSON.stringify(part).length - 2 > remaining) part = part.slice(0, Math.floor(part.length / 2));
    if (part !== safe) evidence.truncated = true;
    remaining -= JSON.stringify(part).length - 2;
    return part || undefined;
  }
  const tool = name?.toLowerCase();
  switch (tool) {
    case 'commandexecution': case 'bash': case 'pwsh': case 'shell': case 'terminal': case 'execute_command':
      evidence.command_input = field(input.command ?? input.CommandLine);
      break;
    case 'apply_patch':
      evidence.patch = field(input.input);
      break;
    case 'filechange': case 'edit': case 'write': case 'multiedit': {
      const changes = Array.isArray(input.changes) ? input.changes : [input];
      for (const raw of changes) {
        if (!remaining || evidence.files?.length === 6) { evidence.truncated = true; break; }
        const change = record(raw);
        const path = field(change.path ?? change.file_path ?? change.Path, 320);
        if (!path) continue;
        const operation = field(record(change.kind).type ?? change.kind ?? change.operation ??
          (tool === 'filechange' ? undefined : tool), 40);
        const diff = field(change.diff, 800);
        (evidence.files ??= []).push({ path, ...(operation && { operation }), ...(diff && { diff }) });
      }
      break;
    }
    case 'update_plan': case 'todowrite': case 'todo_write': case 'todo': {
      const tasks = input.todos ?? input.plan;
      if (!Array.isArray(tasks)) break;
      for (const raw of tasks) {
        if (!remaining || evidence.todos?.length === 8) { evidence.truncated = true; break; }
        const task = record(raw);
        const text = field(task.content ?? task.step ?? task.text, 300);
        if (!text) continue;
        const status = field(task.status, 32);
        (evidence.todos ??= []).push({ text, ...(status && { status }) });
      }
    }
  }
  return {
    ...(evidence.command_input || evidence.patch || evidence.files || evidence.todos ? { evidence } : {}),
    ...(redacted ? { redacted: true } : {}),
  };
}

type ToolFact = Extract<RuntimeWorkerDetail['fact'], { type: 'tool_start' | 'tool_end' }>;

/** Project external worker tools identically for the SQLite and DSH hosts. */
export function cliInspectionTool(
  turnId: string, fact: ToolFact, redact?: (text: string) => string,
): Omit<WorkerHistoryEntry, 'seq' | 'time' | 'dedupeKey'> {
  const { call_id, tool_name, presentation, arguments: args, is_error, exit_code, duration_ms, reason_code } = fact.payload;
  const input = workerToolInput(tool_name, args, redact);
  const clean = (s: string) => redactSecrets(redact?.(s) ?? s).text;
  const content = record(presentation?.detail).content;
  const observed = tool_name === 'commandExecution' && typeof content === 'object'
    ? record(content).output : content;
  const raw = sanitizeWorkerValue(content, Infinity);
  const output = clean(raw);
  const command = input.evidence?.command_input;
  const preview = command ?? presentation?.summary ?? extractToolSummary(args);
  const summary = preview && inspectionSummary({ command }, clean(preview));
  return {
    ...input, kind: 'tool', turnId, toolName: tool_name && clean(tool_name), callId: call_id,
    status: fact.type === 'tool_start' ? 'running' : is_error ? 'error' : 'ok',
    text: output.slice(0, MAX_STORED_ENTRY_CHARS),
    ...(fact.type === 'tool_end' && (observed == null || observed === '' || fact.payload.handoff_terminal === 'synthetic')
      ? { outputState: observed === '' && fact.payload.handoff_terminal !== 'synthetic' ? 'empty' : 'missing' } : {}),
    ...(output.length > MAX_STORED_ENTRY_CHARS ? { storageTruncated: true } : {}),
    ...(output !== raw || /\[REDACTED/i.test(output) ? { redacted: true } : {}),
    ...(summary ? { summary: summary.slice(0, 240) } : {}),
    ...(duration_ms !== undefined ? { durationMs: duration_ms } : {}),
    ...(Number.isSafeInteger(exit_code) ? { exitCode: exit_code } : {}),
    ...(reason_code ? { reasonCode: clean(reason_code) } : {}),
  };
}
