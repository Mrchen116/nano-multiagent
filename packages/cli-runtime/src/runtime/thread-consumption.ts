import type { RuntimeWorkerDetail } from '@nano/product-contracts';
import { InboxMediaStaging } from '../ledger/pending-context.js';

export interface ThreadDeliveryImage {
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  data: string;
  name?: string;
}

/**
 * Determine whether a normalized CLI worker detail proves the model produced valid output.
 *
 * Args:
 *   detail: Structured worker turn detail emitted by a CLI driver.
 * Returns:
 *   True when the detail represents assistant output, a tool invocation, or clean turn completion.
 */
export function isValidCliModelOutputDetail(detail: RuntimeWorkerDetail): boolean {
  const fact = detail.fact;
  if (fact.type === 'tool_start') return true;
  if (fact.type === 'message') {
    if (fact.payload.role !== 'assistant') return false;
    return Boolean(fact.payload.text || fact.payload.reasoning_content);
  }
  if (fact.type === 'turn_end') {
    return fact.payload.status === 'completed';
  }
  return false;
}

/**
 * Track pending `user_message` thread IDs per external CLI worker until model output confirms consumption.
 *
 * Separates active-turn pending IDs from queued next-turn IDs so non-steering runtimes
 * (Claude Code, Antigravity / ACP) never confirm a buffered M2 on M1's in-flight output or turn end.
 */
export class ThreadConsumptionTracker {
  private readonly pending = new Map<string, Set<string>>();
  private readonly queued = new Map<string, Set<string>>();

  /** Record a `user_message` ID sent to the worker; set `queuedForNextTurn` when buffered behind an active turn. */
  recordPending(workerId: string, messageId: string, options?: { queuedForNextTurn?: boolean }): void {
    if (!workerId || !messageId) return;
    const bucket = options?.queuedForNextTurn ? this.queued : this.pending;
    let ids = bucket.get(workerId);
    if (!ids) {
      ids = new Set<string>();
      bucket.set(workerId, ids);
    }
    ids.add(messageId);
  }

  /** Remove one pending or queued message ID (e.g. if `driver.send` threw before delivery). */
  removePending(workerId: string, messageId: string): void {
    for (const bucket of [this.pending, this.queued]) {
      const ids = bucket.get(workerId);
      if (!ids) continue;
      ids.delete(messageId);
      if (ids.size === 0) bucket.delete(workerId);
    }
  }

  /** Atomically drain and return only active-turn pending message IDs once model output occurs. */
  takePending(workerId: string): string[] {
    const ids = this.pending.get(workerId);
    if (!ids || ids.size === 0) return [];
    const out = [...ids];
    this.pending.delete(workerId);
    return out;
  }

  /** Promote buffered next-turn IDs into active pending after the preceding turn completes cleanly. */
  promoteQueued(workerId: string): void {
    const next = this.queued.get(workerId);
    if (!next || next.size === 0) return;
    let active = this.pending.get(workerId);
    if (!active) {
      active = new Set<string>();
      this.pending.set(workerId, active);
    }
    for (const id of next) active.add(id);
    this.queued.delete(workerId);
  }

  /** Discard all pending and queued IDs without confirming consumption (used on failure, interruption, or unbind). */
  clear(workerId: string): void {
    this.pending.delete(workerId);
    this.queued.delete(workerId);
  }

  /** Clear all tracked workers. */
  clearAll(): void {
    this.pending.clear();
    this.queued.clear();
  }
}

/**
 * Stage optional inline raster images for external CLI thread workers and append local paths to the prompt.
 *
 * Args:
 *   text: Formatted delegated thread text.
 *   images: Optional inline raster image payloads from `worker.thread.deliver`.
 *   agentHome: Agent home directory where staged images can be written.
 * Returns:
 *   The prompt text with staged local image paths appended when applicable.
 */
export function formatThreadDeliveryWithImages(
  text: string,
  images: readonly ThreadDeliveryImage[] | undefined,
  agentHome?: string,
): string {
  if (!images?.length || !agentHome) return text;
  const staging = new InboxMediaStaging(agentHome);
  const lines: string[] = [];
  for (const img of images) {
    try {
      const staged = staging.stageBase64(img.data, img.mediaType, img.name);
      if (!text.includes(staged.localPath)) {
        const label = img.name || 'image';
        lines.push(`- ${label} (${img.mediaType}) -> ${staged.localPath}`);
      }
    } catch {
      // Never block text delivery if local staging fails.
    }
  }
  if (!lines.length) return text;
  return `${text}\n[Staged thread images]\n${lines.join('\n')}`;
}
