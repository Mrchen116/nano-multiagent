import { z } from 'zod';
import { decodeWorkEvent } from './work-event-codec.js';
import type { WorkJournalEvent } from './work-events.js';
import { imJsonOperation } from './im-json-operation.js';

/** Machine-only durable Work upload protocol; chat never waits for this stream. */
export const workSyncPrefix = '/im/v1/gateway/work-sync';
export const workSyncLimits = {
  batchTargetBytes: 32 * 1024,
  requestMaxBytes: 64 * 1024,
  batchEvents: 100,
  chunkBytes: 16 * 1024,
  eventMaxBytes: 16 * 1024 * 1024,
  nodeStagingBytes: 16 * 1024 * 1024,
  globalStagingBytes: 256 * 1024 * 1024,
  globalConcurrency: 8,
  requestTimeoutMs: 30_000,
  partialTtlMs: 24 * 60 * 60 * 1000,
} as const;

/** Required journal ACK for all activity, or only the settled main execution. */
export type WorkReadyCut = number | { main: number };

const sequence = z.number().int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pendingEvent = z.object({
  seq: sequence, event_id: z.string(), sha256: digest,
  received_parts: z.array(sequence), total_parts: z.number().int().positive(),
});
export const workSyncCursor = z.object({
  through_seq: sequence, expected_seq: sequence.optional(), pending_event: pendingEvent.optional(),
});
const part = z.object({
  event_id: z.string(), sha256: digest, total_bytes: sequence, total_parts: sequence,
  part_sha256: digest, data: z.string(),
});
const event = z.custom<WorkJournalEvent>(value => {
  try { decodeWorkEvent(value); return true; }
  catch { return false; }
});
const journal = `${workSyncPrefix}/journals/:journal_id` as const;
export const workSyncHttp = {
  cursor: imJsonOperation(journal, 'GET', workSyncCursor),
  append: imJsonOperation(`${journal}/events`, 'POST', workSyncCursor,
    z.object({ from_seq: z.number().int().positive(), events: z.array(event).min(1).max(workSyncLimits.batchEvents) })),
  uploadPart: imJsonOperation(`${journal}/events/:seq/parts/:part`, 'PUT', workSyncCursor, part),
};
export type WorkSyncPendingEvent = z.output<typeof pendingEvent>;
export type WorkSyncCursor = z.output<typeof workSyncCursor>;
export type WorkSyncPart = z.input<typeof part>;

/** Marker retaining the shared journal position after its execution data is erased. */
export const workRedactedType = 'work_redacted';

export interface WorkRedactionManifest {
  journal_id: string;
  entries: { seq: number; event_id: string }[];
}
