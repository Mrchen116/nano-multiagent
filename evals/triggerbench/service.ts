/**
 * Persistent stdio JSON-lines evaluation worker for TriggerBench.
 *
 * Reuses the shared `evals/pa-eval-rig.ts` offline Personal Assistant + real
 * `EvaluationChat` IM host to run original user turns live, one turn at a time,
 * with monotonic wall-clock timestamps and strictly read-only white-box diagnostics.
 */

import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import {
  assertNoTruthLeakage,
  exportSandboxArchive,
  forEachJsonlRow,
  launchPaEvalRig,
  parseWallClockMs,
  type ModelConfigSpec,
} from '../pa-eval-rig.js';

const TRIGGERBENCH_FORBIDDEN_LEAK_KEYS: ReadonlySet<string> = new Set([
  'variant',
  'function',
  'ground_truth',
  'slot_values',
  'required_slots',
  'intent',
  'constraint',
  'negative_resolution',
]);

const VARIANT_FORBIDDEN_SUBSTRINGS: readonly string[] = [
  'positive_clean',
  'positive_overloaded',
  'negative_clean',
];

const WAITING_REFRESH_MARKER = '<active-task-checklist trigger="waiting-refresh">';

interface TriggerBenchTurnInput {
  idx: number;
  timestamp: string;
  text: string;
}

interface RunCasePayload {
  runId: string;
  taskId: string;
  category: string;
  bin: string;
  timezone?: string;
  turns: TriggerBenchTurnInput[];
  modelConfig: ModelConfigSpec & { maxModelCallsPerTurn?: number };
  archiveDir?: string;
  progressPath?: string;
}

/** Extract concatenated plain text from a serialized LLM request message content field. */
function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(block => {
        if (typeof block === 'string') return block;
        if (block && typeof block === 'object') {
          const text = (block as { text?: unknown }).text;
          if (typeof text === 'string') return text;
        }
        return '';
      })
      .join('\n');
  }
  return '';
}

/**
 * Count distinct `waiting-refresh` checklist injections recorded in `audit/requests.jsonl`.
 *
 * Streams each JSONL line rather than loading the entire file into memory so >512 MiB
 * 40K-context audit logs never hit V8's string length limit, and deduplicates persisted
 * `task-recovery` user messages carried forward across subsequent model requests.
 */
export async function countWaitingRefreshes(auditDir: string): Promise<number> {
  const reqLog = join(auditDir, 'requests.jsonl');
  if (!existsSync(reqLog)) return 0;
  const seenKeys = new Set<string>();
  await forEachJsonlRow(reqLog, row => {
    if (row.isDream || row.isApproval) return;
    const messages = Array.isArray(row.messages) ? row.messages : [];
    const sessionId = String(row.sessionId ?? '');
    for (let idx = 0; idx < messages.length; idx++) {
      const msg = messages[idx];
      if (!msg || typeof msg !== 'object') continue;
      const msgObj = msg as { id?: unknown; content?: unknown };
      const text = extractMessageText(msgObj.content);
      if (!text.includes(WAITING_REFRESH_MARKER)) continue;
      const idTag = typeof msgObj.id === 'string' && msgObj.id.trim() ? msgObj.id.trim() : '';
      const idLineMatch = /\[id:\s*([^\]]+)\]/i.exec(text);
      const dedupeKey = idTag
        ? `id:${sessionId}:${idTag}`
        : idLineMatch
          ? `msgref:${sessionId}:${idLineMatch[1]!.trim()}`
          : `pos:${sessionId}:${idx}:${text}`;
      seenKeys.add(dedupeKey);
    }
  });
  return seenKeys.size;
}

async function handleRunCase(rawPayload: Record<string, unknown>) {
  const started = Date.now();
  assertNoTruthLeakage(
    rawPayload,
    TRIGGERBENCH_FORBIDDEN_LEAK_KEYS,
    VARIANT_FORBIDDEN_SUBSTRINGS,
    { minSubstringLength: 8 },
  );

  const payload = rawPayload as unknown as RunCasePayload;
  const runId = String(payload.runId ?? '').trim();
  if (!runId || !/^tb_[a-f0-9]{8,32}$/i.test(runId)) {
    throw new Error(`Invalid anonymous runId: ${runId}`);
  }
  const turns = Array.isArray(payload.turns) ? payload.turns : [];
  if (!turns.length) {
    throw new Error(`run_case ${runId} received empty turns`);
  }

  const timezone = String(payload.timezone || 'UTC');
  const firstParsedMs = parseWallClockMs(turns[0]!.timestamp, timezone);
  const startTimeMs = firstParsedMs - 60_000;

  const identity = {
    agentId: `pa_${runId}`,
    ownerId: `u_owner_${runId}`,
    nodeId: `node_${runId}`,
    bindingId: `bind_${runId}`,
    conversationId: `c_owner_${runId}`,
    rootSessionId: randomUUID(),
  };

  const sandboxDir = await mkdtemp(join(tmpdir(), `nano-${runId}-`));
  assertNoTruthLeakage(
    { sandboxDir, identity },
    TRIGGERBENCH_FORBIDDEN_LEAK_KEYS,
    VARIANT_FORBIDDEN_SUBSTRINGS,
    { minSubstringLength: 8 },
  );

  const modelConfig = payload.modelConfig;
  const maxModelCallsPerTurn = modelConfig.maxModelCallsPerTurn ?? modelConfig.maxModelCalls ?? 12;
  const progressPath = payload.progressPath?.trim() || undefined;
  if (progressPath) {
    await mkdir(dirname(progressPath), { recursive: true });
    // Truncate any stale partial progress before launching the runtime so early failures never associate old rows.
    await writeFile(progressPath, '', 'utf8');
  }

  try {
    const rig = await launchPaEvalRig({
      sandboxDir,
      stage: 'lifecycle',
      identity,
      startTimeMs,
      timezone,
      modelConfig: {
        ...modelConfig,
        maxModelCalls: maxModelCallsPerTurn,
      },
      includeHaloMcpTools: false,
      includeMcpTools: false,
      diagnosticSources: [],
      logPrefix: 'triggerbench',
    });

    const turnRecords: Array<Record<string, unknown>> = [];
    let archivePath: string | undefined;
    let rigClosed = false;

    const closeRigOnce = async (): Promise<void> => {
      if (rigClosed) return;
      rigClosed = true;
      await rig.close();
    };

    const tryExportArchive = async (): Promise<void> => {
      if (!payload.archiveDir || archivePath) return;
      try {
        archivePath = await exportSandboxArchive({
          archiveDir: payload.archiveDir,
          sandboxDir,
          identity,
          stage: 'lifecycle',
          timezone,
          taskId: runId,
        });
      } catch (archiveErr) {
        console.error(`[triggerbench] exportSandboxArchive failed for ${runId}:`, archiveErr);
      }
    };

    try {
      let prevMs = startTimeMs;

      for (const turn of turns) {
        const parsedMs = parseWallClockMs(turn.timestamp, timezone);
        // Preserve strict monotonicity when 40K dialogues share the same minute timestamp
        // without pushing tight temporal deadlines across minute boundaries.
        const turnMs = Math.max(parsedMs, prevMs + 1000);
        prevMs = turnMs;

        const outcome = await rig.sendOwnerMessage({
          text: turn.text,
          createdAtMs: turnMs,
          maxModelCallsPerTurn,
        });

        const record: Record<string, unknown> = {
          idx: turn.idx,
          timestamp: turn.timestamp,
          logicalTimeMs: outcome.logicalTimeMs,
          logicalTimeIso: outcome.logicalTimeIso,
          userText: turn.text,
          preTurnScheduledMessages: outcome.preTurnScheduledMessages,
          preTurnTaskGraphEvents: outcome.preTurnTaskGraphEvents,
          replyText: outcome.replyText,
          outboundMessages: outcome.outboundMessages,
          outboundCount: outcome.outboundMessages.length,
          taskGraphEvents: outcome.taskGraphEvents,
        };
        turnRecords.push(record);
        if (progressPath) {
          // Persist every completed turn immediately so long 40K runs remain observable and salvageable.
          appendFileSync(progressPath, JSON.stringify(record) + '\n', 'utf8');
        }
      }

      const finalTaskGraphs = rig.im.taskGraphSummary();
      const activeTaskSnapshot = await rig.taskExecution.snapshot({
        sessionId: identity.rootSessionId,
        agentId: identity.agentId,
        ownerId: identity.ownerId,
      });
      const memory = await rig.sandbox.readMemory();
      const idleStats = await rig.sandbox.idle();

      // Flush and stop runtime handles before copying sandbox files, and always archive BEFORE
      // running white-box audit diagnostics so a diagnostic error can never lose a finished case.
      await closeRigOnce();
      await tryExportArchive();

      let waitingRefreshCount = 0;
      try {
        waitingRefreshCount = await countWaitingRefreshes(rig.sandbox.audit);
      } catch (diagErr) {
        console.error(`[triggerbench] countWaitingRefreshes failed for ${runId}:`, diagErr);
      }

      const triggerReply = String(turnRecords[turnRecords.length - 1]?.replyText ?? '');
      return {
        runId,
        taskId: payload.taskId,
        category: payload.category,
        bin: payload.bin,
        timezone,
        turns: turnRecords,
        triggerReply,
        finalTaskGraphs,
        activeTaskSnapshot,
        waitingRefreshCount,
        waitingRefreshTriggered: waitingRefreshCount > 0,
        memory,
        usage: {
          ...idleStats.usage,
          dreamUsage: idleStats.dreamUsage,
          approvalUsage: idleStats.approvalUsage,
          deniedTools: idleStats.deniedTools,
          budgetExhausted: idleStats.budgetExhausted,
        },
        elapsedMs: Date.now() - started,
        ...(archivePath ? { archiveDir: archivePath } : {}),
        ...(progressPath ? { progressPath } : {}),
      };
    } catch (err) {
      await closeRigOnce().catch(() => {});
      if (turnRecords.length > 0 && payload.archiveDir && !archivePath) {
        // Best-effort salvage of completed turns/sessions before `finally` deletes `sandboxDir`.
        await tryExportArchive();
      }
      throw err;
    } finally {
      await closeRigOnce().catch(() => {});
    }
  } finally {
    await rm(sandboxDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function main() {
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const rawLine of rl) {
    const line = rawLine.trim();
    if (!line) continue;
    let reqId = 'unknown';
    try {
      const req = JSON.parse(line) as { id?: string; op?: string; payload?: Record<string, unknown> };
      reqId = String(req.id ?? 'unknown');
      if (req.op === 'shutdown') {
        process.stdout.write(JSON.stringify({ id: reqId, ok: true, result: { shutdown: true } }) + '\n');
        break;
      }
      if (req.op === 'run_case') {
        const result = await handleRunCase(req.payload ?? {});
        process.stdout.write(JSON.stringify({ id: reqId, ok: true, result }) + '\n');
        continue;
      }
      throw new Error(`Unknown TriggerBench worker op: ${String(req.op)}`);
    } catch (error) {
      const message = error instanceof Error ? error.stack || error.message : String(error);
      process.stdout.write(JSON.stringify({ id: reqId, ok: false, error: message }) + '\n');
    }
  }
}

const IS_MAIN =
  Boolean(process.argv[1]) && resolve(process.argv[1]!) === resolve(fileURLToPath(import.meta.url));

if (IS_MAIN) {
  main().catch(err => {
    console.error('[triggerbench-worker-fatal]', err);
    process.exit(1);
  });
}
