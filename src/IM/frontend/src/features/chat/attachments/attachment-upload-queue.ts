import {
  MAX_CONCURRENT_ATTACHMENT_UPLOADS,
  MAX_MESSAGE_ATTACHMENTS,
  resolveAttachmentUploadByteLimit,
} from "@nano/product-contracts/im-media-http";
import type { Attachment } from "../chat-types";
import {
  registerComposerCleanupHooks,
  type ComposerSnapshot,
  type ComposerUpload,
} from "../components/composer-draft-store";
import { AttachmentUploadError, type AttachmentUploadErrorCode } from "./use-attachment-upload";

const CANCELLED_SENTINEL = Symbol("attachment-upload-cancelled");

export interface AttachmentUploadJob {
  uploadId: string;
  userId: string;
  conversationId: string;
  scopeKey: string;
  run: (signal: AbortSignal) => Promise<Attachment>;
  onStart: () => void;
  onSuccess: (attachment: Attachment) => void;
  onError: (error: unknown) => void;
}

interface InternalUploadTask {
  job: AttachmentUploadJob;
  controller: AbortController;
  cancelled: boolean;
  abortNow: () => void;
  abortPromise: Promise<never>;
}

/**
 * Shared client-wide abortable attachment upload scheduler.
 *
 * Enforces a fixed concurrency ceiling (matching IM server's 2 concurrent upload
 * slots per owner) across main composer, thread composer, and repeated file adds.
 * Cancelling an active upload aborts its AbortSignal, immediately releases its
 * local slot (even if a custom transport/stub ignores the signal), and pumps
 * the next queued file.
 */
export class AttachmentUploadScheduler {
  private readonly maxConcurrency: number;
  private readonly queue: InternalUploadTask[] = [];
  private readonly active = new Map<string, InternalUploadTask>();

  constructor(maxConcurrency = MAX_CONCURRENT_ATTACHMENT_UPLOADS) {
    this.maxConcurrency = Math.max(1, maxConcurrency);
  }

  get activeCount(): number {
    return this.active.size;
  }

  get queuedCount(): number {
    return this.queue.length;
  }

  /** Enqueue an upload job; starts immediately if a concurrency slot is available. */
  enqueue(job: AttachmentUploadJob): void {
    this.cancel(job.uploadId);
    let abortNow!: () => void;
    const abortPromise = new Promise<never>((_resolve, reject) => {
      abortNow = () => reject(CANCELLED_SENTINEL);
    });
    // Prevent unhandled rejections if cancelled before Promise.race attaches.
    abortPromise.catch(() => {});
    const task: InternalUploadTask = {
      job,
      controller: new AbortController(),
      cancelled: false,
      abortNow,
      abortPromise,
    };
    this.queue.push(task);
    this.pump();
  }

  /** Cancel a queued or active upload by ID, freeing its slot and starting the next queued item. */
  cancel(uploadId: string): void {
    const queuedIdx = this.queue.findIndex((task) => task.job.uploadId === uploadId);
    if (queuedIdx >= 0) {
      const [removed] = this.queue.splice(queuedIdx, 1);
      if (removed) {
        removed.cancelled = true;
        removed.controller.abort();
        removed.abortNow();
      }
      return;
    }
    const activeTask = this.active.get(uploadId);
    if (!activeTask) return;
    activeTask.cancelled = true;
    this.active.delete(uploadId);
    activeTask.controller.abort();
    activeTask.abortNow();
    this.pump();
  }

  /** Cancel all queued and active uploads belonging to a user and conversation. */
  cancelConversation(userId: string, conversationId: string): void {
    this.cancelMatching(
      (job) => job.userId === userId && job.conversationId === conversationId,
    );
  }

  /** Cancel all queued and active uploads belonging to a user account. */
  cancelUser(userId: string): void {
    this.cancelMatching((job) => job.userId === userId);
  }

  /** Cancel every queued and active upload (used on global store reset). */
  cancelAll(): void {
    this.cancelMatching(() => true);
  }

  private cancelMatching(predicate: (job: AttachmentUploadJob) => boolean): void {
    for (let i = this.queue.length - 1; i >= 0; i -= 1) {
      const task = this.queue[i]!;
      if (!predicate(task.job)) continue;
      this.queue.splice(i, 1);
      task.cancelled = true;
      task.controller.abort();
      task.abortNow();
    }
    const toAbort: InternalUploadTask[] = [];
    for (const [id, task] of this.active.entries()) {
      if (!predicate(task.job)) continue;
      this.active.delete(id);
      toAbort.push(task);
    }
    for (const task of toAbort) {
      task.cancelled = true;
      task.controller.abort();
      task.abortNow();
    }
    if (toAbort.length > 0) {
      this.pump();
    }
  }

  private pump(): void {
    while (this.active.size < this.maxConcurrency && this.queue.length > 0) {
      const task = this.queue.shift()!;
      if (task.cancelled) continue;
      this.active.set(task.job.uploadId, task);
      try {
        task.job.onStart();
      } catch (error) {
        if (this.active.get(task.job.uploadId) === task) this.active.delete(task.job.uploadId);
        if (!task.cancelled && !task.controller.signal.aborted) {
          try {
            task.job.onError(error);
          } catch {
            // Isolate callback errors so remaining queued uploads still pump.
          }
        }
        continue;
      }
      if (task.cancelled || this.active.get(task.job.uploadId) !== task) continue;
      void this.runTask(task);
    }
  }

  private async runTask(task: InternalUploadTask): Promise<void> {
    const { job, controller, abortPromise } = task;
    let execution: Promise<Attachment>;
    try {
      execution = job.run(controller.signal);
    } catch (error) {
      if (this.active.get(job.uploadId) === task) this.active.delete(job.uploadId);
      try {
        if (!task.cancelled && !controller.signal.aborted) {
          job.onError(error);
        }
      } finally {
        this.pump();
      }
      return;
    }
    // Swallow late rejections from underlying transports after local cancellation.
    execution.catch(() => {});
    try {
      const attachment = await Promise.race([execution, abortPromise]);
      if (task.cancelled || controller.signal.aborted) return;
      if (this.active.get(job.uploadId) === task) this.active.delete(job.uploadId);
      job.onSuccess(attachment);
    } catch (error) {
      if (task.cancelled || controller.signal.aborted || error === CANCELLED_SENTINEL) {
        return;
      }
      if (this.active.get(job.uploadId) === task) this.active.delete(job.uploadId);
      job.onError(error);
    } finally {
      if (this.active.get(job.uploadId) === task) this.active.delete(job.uploadId);
      this.pump();
    }
  }
}

export const sharedAttachmentUploadScheduler = new AttachmentUploadScheduler(
  MAX_CONCURRENT_ATTACHMENT_UPLOADS,
);

registerComposerCleanupHooks({
  onReset: () => sharedAttachmentUploadScheduler.cancelAll(),
  onForgetConversation: (userId, conversationId) =>
    sharedAttachmentUploadScheduler.cancelConversation(userId, conversationId),
  onForgetUser: (userId) => sharedAttachmentUploadScheduler.cancelUser(userId),
});

/** Count deduplicated attachments (active upload cards + standalone pending attachments). */
export function countComposerAttachments(
  uploads: readonly ComposerUpload[],
  pending: readonly Attachment[],
): number {
  const uploadUrls = new Set(
    uploads.flatMap((item) => (item.attachment ? [item.attachment.url] : [])),
  );
  const standalonePendingCount = pending.filter((att) => !uploadUrls.has(att.url)).length;
  return uploads.length + standalonePendingCount;
}

/** Validate a local file's byte size against authoritative IM attachment limits before uploading. */
export function validateAttachmentFileBeforeUpload(
  file: File,
): { ok: true } | { ok: false; code: "emptyFile" | "tooLarge" } {
  if (file.size === 0) {
    return { ok: false, code: "emptyFile" };
  }
  const maxBytes = resolveAttachmentUploadByteLimit(file.name, file.type);
  if (file.size > maxBytes) {
    return { ok: false, code: "tooLarge" };
  }
  return { ok: true };
}

/** Pre-flight validate an incoming attachment batch for message count and per-file byte limits. */
export function prepareAttachmentUploadBatch(
  incomingFiles: readonly File[],
  existingUploads: readonly ComposerUpload[],
  existingPending: readonly Attachment[],
  createId: () => string,
):
  | { ok: false; error: "countLimit" }
  | { ok: true; items: ComposerUpload[]; uploadable: ComposerUpload[] } {
  const existingCount = countComposerAttachments(existingUploads, existingPending);
  if (incomingFiles.length + existingCount > MAX_MESSAGE_ATTACHMENTS) {
    return { ok: false, error: "countLimit" };
  }
  const items: ComposerUpload[] = [];
  const uploadable: ComposerUpload[] = [];
  for (const file of incomingFiles) {
    const check = validateAttachmentFileBeforeUpload(file);
    if (!check.ok) {
      items.push({ id: createId(), file, status: "failed", code: check.code });
    } else {
      const item: ComposerUpload = { id: createId(), file, status: "queued" };
      items.push(item);
      uploadable.push(item);
    }
  }
  return { ok: true, items, uploadable };
}

/** Apply an upload card update and project ready attachments in visible card order. */
export function patchComposerUpload(
  current: ComposerSnapshot,
  uploadId: string,
  patch: Partial<ComposerUpload>,
): Pick<ComposerSnapshot, "uploads" | "pending"> | null {
  const uploads = current.uploads ?? [];
  if (!uploads.some((file) => file.id === uploadId)) return null;
  const nextUploads = uploads.map((file) =>
    file.id === uploadId ? { ...file, ...patch } : file,
  );
  if (!patch.attachment) {
    return { uploads: nextUploads, pending: current.pending };
  }
  const localUrls = new Set(
    uploads.flatMap((file) => (file.attachment ? [file.attachment.url] : [])),
  );
  const standalonePending = current.pending.filter((att) => !localUrls.has(att.url));
  const orderedReady = nextUploads.flatMap((file) =>
    file.attachment ? [file.attachment] : [],
  );
  return {
    uploads: nextUploads,
    pending: [...standalonePending, ...orderedReady],
  };
}

/** Map a thrown upload error into card failure metadata. */
export function resolveAttachmentUploadError(error: unknown): {
  code: AttachmentUploadErrorCode;
  retryAt: number;
} {
  if (error instanceof AttachmentUploadError) {
    return { code: error.code, retryAt: error.retryAt };
  }
  return { code: "network", retryAt: 0 };
}
