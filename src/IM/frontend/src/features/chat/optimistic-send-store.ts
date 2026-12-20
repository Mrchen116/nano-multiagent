import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { desktopScopedKey } from "../../desktop/desktop-context";
import { i18n } from "../../i18n";
import { randomUuid } from "../../random-uuid";
import { useAuthStore } from "../auth/auth-store";
import {
  createMessage,
  getConversation,
  lookupMessageAttempt,
} from "./chat-api";
import type { Attachment, Message, MessageSticker, ReplyReference } from "./chat-types";
import {
  registerComposerCleanupHooks,
  type ComposerArtifactQuote,
  type ComposerDraftEmoji,
  type ComposerDraftMention,
  type ComposerDraftTaskLink,
  type ComposerSnapshot,
} from "./components/composer-draft-store";
import {
  forgetSendAttempts,
  listAllSendAttempts,
  prepareSendAttempt,
  removeSendAttempt,
  updateSendAttemptFailure,
  type SendAttempt,
} from "./components/send-attempt-store";
import { acquireDmSendBarrier, awaitPendingDiscard, beginSend } from "./interaction-background";

export const OPTIMISTIC_QUIET_WINDOW_MS = 300;

export type OptimisticSendState =
  | "queued"
  | "sending"
  | "recovering"
  | "failed_retryable"
  | "failed_non_retryable";

export interface OptimisticSendItem {
  key: string;
  userId: string;
  conversationId: string;
  threadRootMessageId?: string;
  text: string;
  sticker?: MessageSticker;
  displayDraft: string;
  draftMentions: ComposerDraftMention[];
  draftTaskLinks?: ComposerDraftTaskLink[];
  draftEmojis?: ComposerDraftEmoji[];
  attachments: Attachment[];
  replyTo?: ReplyReference;
  draftReplyTo?: ReplyReference;
  draftArtifactQuote?: ComposerArtifactQuote;
  replyToMessageId?: string;
  replyQuotedText?: string;
  createdAt: string;
  startedAtMs: number;
  enqueueSeq: number;
  state: OptimisticSendState;
  hasPosted: boolean;
  needsCardFlush: boolean;
  isDirectChat: boolean;
  errorMessage?: string;
  errorCode?: string;
  errorDetail?: string;
}

export interface OptimisticSendCallbacks {
  onConfirmed?: (message: Message) => void;
  onRevoked?: (conversationId: string) => void;
  onReadOnlyOrDissolved?: (conversationId: string, code: string) => void;
  onThreadUnavailable?: (conversationId: string, threadRootMessageId: string) => void;
}

export interface EnqueueOptimisticSendInput {
  userId: string;
  conversationId: string;
  threadRootMessageId?: string;
  isDirectChat: boolean;
  text: string;
  sticker?: MessageSticker;
  displayDraft: string;
  draftMentions: ComposerDraftMention[];
  draftTaskLinks?: ComposerDraftTaskLink[];
  draftEmojis?: ComposerDraftEmoji[];
  attachments: Attachment[];
  replyTo?: ReplyReference;
  draftSnapshot: ComposerSnapshot;
  /** Optional custom sender used by component tests that pass a mock onSend seam. */
  customSend?: (args: {
    text: string;
    sticker?: MessageSticker;
    attachments: Attachment[];
    idempotencyKey: string;
    replyToMessageId?: string;
    replyQuotedText?: string;
    threadRootMessageId?: string;
    signal: AbortSignal;
  }) => Promise<Message | void>;
}

interface OwnerBucket {
  userId: string;
  generation: number;
  items: Map<string, OptimisticSendItem>;
  orderedKeys: string[];
  activeScopes: Set<string>;
  controllers: Map<string, AbortController>;
  persistPromises: Map<string, Promise<boolean>>;
  dmBarrierReleases: Map<string, () => void>;
  customSenders: Map<string, NonNullable<EnqueueOptimisticSendInput["customSend"]>>;
  visualKeysByMessageId: Map<string, string>;
  hydrated: boolean;
  hydrating: Promise<void> | null;
  callbacks: Set<OptimisticSendCallbacks>;
  listeners: Set<() => void>;
  version: number;
  cachedSnapshotVersion: number;
  cachedItems: OptimisticSendItem[];
  cachedFailedConversationIds: ReadonlySet<string>;
}

const buckets = new Map<string, OwnerBucket>();
let globalSeq = 0;

function ownerKeyFor(userId: string): string {
  return desktopScopedKey(userId);
}

function scopeKeyFor(conversationId: string, threadRootMessageId?: string): string {
  return `${conversationId}::${threadRootMessageId ?? ""}`;
}

function getOrCreateBucket(userId: string): OwnerBucket {
  const key = ownerKeyFor(userId);
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = {
      userId,
      generation: 0,
      items: new Map(),
      orderedKeys: [],
      activeScopes: new Set(),
      controllers: new Map(),
      persistPromises: new Map(),
      dmBarrierReleases: new Map(),
      customSenders: new Map(),
      visualKeysByMessageId: new Map(),
      hydrated: false,
      hydrating: null,
      callbacks: new Set(),
      listeners: new Set(),
      version: 0,
      cachedSnapshotVersion: -1,
      cachedItems: [],
      cachedFailedConversationIds: new Set(),
    };
    buckets.set(key, bucket);
  }
  return bucket;
}

function notify(bucket: OwnerBucket): void {
  bucket.version += 1;
  for (const listener of bucket.listeners) listener();
}

function orderedItems(bucket: OwnerBucket): OptimisticSendItem[] {
  if (bucket.cachedSnapshotVersion !== bucket.version) {
    bucket.cachedItems = bucket.orderedKeys
      .map(key => bucket.items.get(key))
      .filter((item): item is OptimisticSendItem => Boolean(item));
    const failedIds = new Set<string>();
    for (const item of bucket.cachedItems) {
      if (item.state === "failed_retryable" || item.state === "failed_non_retryable") {
        failedIds.add(item.conversationId);
      }
    }
    bucket.cachedFailedConversationIds = failedIds;
    bucket.cachedSnapshotVersion = bucket.version;
  }
  return bucket.cachedItems;
}

function releaseDmBarrier(bucket: OwnerBucket, key: string): void {
  const release = bucket.dmBarrierReleases.get(key);
  if (release) {
    bucket.dmBarrierReleases.delete(key);
    release();
  }
}

function cancelItemController(bucket: OwnerBucket, key: string): void {
  const controller = bucket.controllers.get(key);
  if (controller) {
    bucket.controllers.delete(key);
    controller.abort(new DOMException("Cancelled", "AbortError"));
  }
}

function removeLocalItem(bucket: OwnerBucket, key: string, options?: { cancelInFlight?: boolean }): OptimisticSendItem | undefined {
  const item = bucket.items.get(key);
  if (!item) return undefined;
  if (options?.cancelInFlight !== false) {
    cancelItemController(bucket, key);
  }
  releaseDmBarrier(bucket, key);
  bucket.persistPromises.delete(key);
  bucket.customSenders.delete(key);
  bucket.items.delete(key);
  bucket.orderedKeys = bucket.orderedKeys.filter(existing => existing !== key);
  notify(bucket);
  return item;
}

function updateLocalItem(
  bucket: OwnerBucket,
  key: string,
  patch: Partial<OptimisticSendItem>,
): OptimisticSendItem | undefined {
  const current = bucket.items.get(key);
  if (!current) return undefined;
  const next = { ...current, ...patch };
  bucket.items.set(key, next);
  notify(bucket);
  return next;
}

function emitCallbacks(bucket: OwnerBucket, invoke: (cb: OptimisticSendCallbacks) => void): void {
  for (const cb of bucket.callbacks) invoke(cb);
}

/** Register workspace-level callbacks for confirmed messages and access transitions. */
export function registerOptimisticCallbacks(userId: string, callbacks: OptimisticSendCallbacks): () => void {
  const bucket = getOrCreateBucket(userId);
  bucket.callbacks.add(callbacks);
  return () => { bucket.callbacks.delete(callbacks); };
}

function errorMeta(error: unknown): {
  status?: number;
  code?: string;
  detail: string;
  isTimeout: boolean;
  isAbort: boolean;
} {
  const err = error as { status?: number; code?: string; detail?: string; isTimeout?: boolean; name?: string; message?: string } | null;
  const status = typeof err?.status === "number" ? err.status : undefined;
  const code = typeof err?.code === "string" ? err.code : undefined;
  const detail = typeof err?.detail === "string"
    ? err.detail
    : typeof err?.message === "string"
      ? err.message
      : "";
  const isTimeout = Boolean(err?.isTimeout) || err?.name === "TimeoutError";
  const isAbort = err?.name === "AbortError" && !isTimeout;
  return { status, code, detail, isTimeout, isAbort };
}

function localizedFailureMessage(error: unknown): string {
  const meta = errorMeta(error);
  if (meta.code === "interaction_background_too_large") {
    return i18n.t("chat.interactive.backgroundTooLarge");
  }
  return i18n.t("chat.messagePane.sendError");
}

function convergeConfirmed(
  bucket: OwnerBucket,
  key: string,
  message: Message,
  options?: { cancelInFlight?: boolean },
): void {
  const item = bucket.items.get(key);
  bucket.visualKeysByMessageId.set(message.id, key);
  if (item) {
    removeLocalItem(bucket, key, options);
    if (bucket.userId) {
      void removeSendAttempt({ userId: bucket.userId, conversationId: item.conversationId, key }).catch(() => {});
    }
  }
  emitCallbacks(bucket, cb => cb.onConfirmed?.(message));
}

async function markFailed(
  bucket: OwnerBucket,
  item: OptimisticSendItem,
  failureKind: "retryable" | "non_retryable",
  errorMessage: string,
  errorCode?: string,
  errorDetail?: string,
): Promise<void> {
  releaseDmBarrier(bucket, item.key);
  // Persist failure metadata before exposing Delete/Re-edit buttons so an immediate user click
  // never contends with or loses a race against an in-flight failure write.
  if (bucket.userId && errorCode !== "storage_unavailable") {
    await updateSendAttemptFailure(
      { userId: bucket.userId, conversationId: item.conversationId, key: item.key },
      { failureKind, errorMessage, errorCode },
    ).catch(() => {});
  }
  if (!bucket.items.has(item.key)) return;
  updateLocalItem(bucket, item.key, {
    state: failureKind === "retryable" ? "failed_retryable" : "failed_non_retryable",
    errorMessage,
    errorCode,
    errorDetail,
  });
}

function clearScopeItems(bucket: OwnerBucket, conversationId: string, threadRootMessageId?: string): void {
  const matching = orderedItems(bucket).filter(item =>
    item.conversationId === conversationId
    && (threadRootMessageId === undefined || item.threadRootMessageId === threadRootMessageId)
  );
  for (const item of matching) {
    removeLocalItem(bucket, item.key);
    if (bucket.userId) {
      void removeSendAttempt({ userId: bucket.userId, conversationId, key: item.key }).catch(() => {});
    }
  }
}

async function verifyCommittedOnServer(
  bucket: OwnerBucket,
  generation: number,
  item: OptimisticSendItem,
  signal: AbortSignal,
): Promise<{ status: "found"; message: Message } | { status: "missing" } | { status: "error"; error: unknown }> {
  try {
    const committed = await lookupMessageAttempt(item.conversationId, item.key, { signal });
    if (bucket.generation !== generation || !bucket.items.has(item.key)) return { status: "missing" };
    if (committed) return { status: "found", message: committed };
    return { status: "missing" };
  } catch (error) {
    return { status: "error", error };
  }
}

function startPersistAttempt(bucket: OwnerBucket, item: OptimisticSendItem): Promise<boolean> {
  return prepareSendAttempt(
    bucket.userId,
    item.conversationId,
    {
      revision: item.key,
      draft: item.displayDraft,
      draftMentions: item.draftMentions,
      draftTaskLinks: item.draftTaskLinks ?? [],
      draftEmojis: item.draftEmojis ?? [],
      pending: item.attachments,
      uploads: [],
      replyTo: item.draftReplyTo,
      ...(item.draftArtifactQuote ? { artifactQuote: { ...item.draftArtifactQuote } } : {}),
      slashDismissed: false,
    },
    {
      text: item.text,
      ...(item.sticker ? { sticker: item.sticker } : {}),
      attachments: item.attachments,
      ...(item.replyToMessageId ? { replyToMessageId: item.replyToMessageId } : {}),
      ...(item.replyQuotedText ? { replyQuotedText: item.replyQuotedText } : {}),
      ...(item.threadRootMessageId ? { threadRootMessageId: item.threadRootMessageId } : {}),
    },
    {
      key: item.key,
      replyTo: item.replyTo,
      createdAt: item.createdAt,
      enqueueSeq: item.enqueueSeq,
    },
  ).then(
    () => true,
    () => false,
  );
}

async function processItem(bucket: OwnerBucket, generation: number, key: string): Promise<void> {
  const initial = bucket.items.get(key);
  if (!initial || bucket.generation !== generation) return;
  const controller = new AbortController();
  bucket.controllers.set(key, controller);
  const startedAtMs = initial.startedAtMs || Date.now();
  const updated = updateLocalItem(bucket, key, {
    state: "sending",
    startedAtMs,
    errorMessage: undefined,
    errorCode: undefined,
    errorDetail: undefined,
  });
  if (!updated) {
    bucket.controllers.delete(key);
    return;
  }
  let item: OptimisticSendItem = updated;

  try {
    // Persist immutable attempt before first network POST (skip only for anonymous callers).
    // Await the enqueue-time persistence task when available so queued items are already durable
    // while an earlier message is in-flight without issuing duplicate writes.
    const customSend = bucket.customSenders.get(key);
    if (bucket.userId) {
      const pendingPersist = bucket.persistPromises.get(key) ?? startPersistAttempt(bucket, item);
      const persisted = await pendingPersist;
      if (bucket.persistPromises.get(key) === pendingPersist) {
        bucket.persistPromises.delete(key);
      }
      if (!persisted) {
        if (bucket.generation !== generation || !bucket.items.has(key)) return;
        await markFailed(bucket, item, "retryable", i18n.t("chat.messagePane.sendError"), "storage_unavailable");
        return;
      }
    }

    if (bucket.generation !== generation || !bucket.items.has(key) || controller.signal.aborted) return;

    // Retry sequence: if this attempt already initiated POST before, check server first so we
    // never duplicate work or unnecessarily flush card edits for an already-committed message.
    if (item.hasPosted && !customSend) {
      const lookup = await verifyCommittedOnServer(bucket, generation, item, controller.signal);
      if (bucket.generation !== generation || !bucket.items.has(key)) return;
      if (lookup.status === "found") {
        convergeConfirmed(bucket, key, lookup.message);
        return;
      }
      if (lookup.status === "error") {
        const meta = errorMeta(lookup.error);
        if (meta.isAbort) return;
        if (meta.status === 401 && useAuthStore.getState().user?.id !== bucket.userId) return;
        await markFailed(bucket, item, "retryable", localizedFailureMessage(lookup.error), meta.code, meta.detail);
        return;
      }
    }

    // DM private interaction background flush (bounded to 8s, protected by leave barrier).
    // Only flush before first POST, after a card-save failure, or after 422 oversized background;
    // retrying an already-posted unconfirmed message must not be blocked by a later unrelated card edit failure.
    if (item.isDirectChat && !item.threadRootMessageId && item.needsCardFlush) {
      await awaitPendingDiscard(item.conversationId);
      if (bucket.generation !== generation || !bucket.items.has(key) || controller.signal.aborted) return;
      const saved = await beginSend(item.conversationId);
      if (bucket.generation !== generation || !bucket.items.has(key) || controller.signal.aborted) return;
      if (!saved) {
        await markFailed(bucket, item, "retryable", i18n.t("chat.interactive.saveError"), "interaction_draft_save_failed");
        return;
      }
      item = updateLocalItem(bucket, key, { needsCardFlush: false }) ?? item;
    }

    item = updateLocalItem(bucket, key, { hasPosted: true }) ?? item;

    let created: Message | void;
    if (customSend) {
      created = await customSend({
        text: item.text,
        ...(item.sticker ? { sticker: item.sticker } : {}),
        attachments: item.attachments,
        idempotencyKey: item.key,
        replyToMessageId: item.replyToMessageId,
        replyQuotedText: item.replyQuotedText,
        threadRootMessageId: item.threadRootMessageId,
        signal: controller.signal,
      });
    } else {
      created = await createMessage({
        conversationId: item.conversationId,
        content: item.text,
        ...(item.sticker ? { sticker: item.sticker } : {}),
        attachments: item.attachments,
        idempotencyKey: item.key,
        replyToMessageId: item.replyToMessageId,
        replyQuotedText: item.replyQuotedText,
        threadRootMessageId: item.threadRootMessageId,
        signal: controller.signal,
      });
    }

    if (bucket.generation !== generation) return;
    if (created) {
      convergeConfirmed(bucket, key, created);
    } else if (bucket.items.has(key)) {
      removeLocalItem(bucket, key);
      if (bucket.userId) {
        void removeSendAttempt({ userId: bucket.userId, conversationId: item.conversationId, key }).catch(() => {});
      }
    }
  } catch (error) {
    if (bucket.generation !== generation || !bucket.items.has(key)) return;
    const meta = errorMeta(error);
    if (meta.isAbort) return;

    // 1. Account changed / signed out.
    if (meta.status === 401 && useAuthStore.getState().user?.id !== bucket.userId) {
      return;
    }

    // 2. Conversation dissolved or DM assistant tightened to read-only (keep history readable, clear outbox).
    if (
      (meta.status === 409 && meta.code === "conversation_dissolved")
      || (meta.status === 403 && (meta.code === "agent_private" || meta.code === "agent_project_restricted"))
    ) {
      clearScopeItems(bucket, item.conversationId);
      emitCallbacks(bucket, cb => cb.onReadOnlyOrDissolved?.(item.conversationId, meta.code!));
      return;
    }

    // 3. Thread root removed / unavailable (clear only this thread scope; keep parent conversation).
    if (
      item.threadRootMessageId
      && (
        (meta.status === 404 && /thread root not found/i.test(meta.detail))
        || (meta.status === 422 && /thread root is not available/i.test(meta.detail))
      )
    ) {
      const rootId = item.threadRootMessageId;
      clearScopeItems(bucket, item.conversationId, rootId);
      emitCallbacks(bucket, cb => cb.onThreadUnavailable?.(item.conversationId, rootId));
      return;
    }

    // 4. Explicit conversation revocation (403 non-readonly or 404 conversation_id not found).
    if (
      meta.status === 403
      || (meta.status === 404 && /conversation_id not found/i.test(meta.detail))
    ) {
      clearScopeItems(bucket, item.conversationId);
      emitCallbacks(bucket, cb => cb.onRevoked?.(item.conversationId));
      return;
    }

    // 5. DM private interaction background too large (retryable after user shrinks card or leaves chat).
    if (meta.status === 422 && meta.code === "interaction_background_too_large") {
      updateLocalItem(bucket, key, { needsCardFlush: true });
      await markFailed(
        bucket,
        item,
        "retryable",
        i18n.t("chat.interactive.backgroundTooLarge"),
        "interaction_background_too_large",
        meta.detail,
      );
      return;
    }

    // 6. Idempotency conflict (409 message_attempt_conflict): verify once to rule out lost-ack race.
    if (meta.status === 409 && meta.code === "message_attempt_conflict") {
      if (!bucket.customSenders.has(key)) {
        const lookup = await verifyCommittedOnServer(bucket, generation, item, controller.signal);
        if (bucket.generation !== generation || !bucket.items.has(key)) return;
        if (lookup.status === "found") {
          convergeConfirmed(bucket, key, lookup.message);
          return;
        }
      }
      await markFailed(
        bucket,
        item,
        "non_retryable",
        i18n.t("chat.messagePane.sendConflict"),
        "message_attempt_conflict",
        meta.detail,
      );
      return;
    }

    // 7. Disambiguate other 404s (reply target missing vs attachment missing vs revoked chat).
    if (meta.status === 404) {
      const isReplyMissing = /reply target not found/i.test(meta.detail);
      const isResourceMissing = /resource not found/i.test(meta.detail);
      if (!isReplyMissing && !isResourceMissing && !bucket.customSenders.has(key)) {
        try {
          const conv = await getConversation(item.conversationId, controller.signal);
          if (bucket.generation !== generation || !bucket.items.has(key)) return;
          if (conv.dissolved_at || conv.can_write === false) {
            clearScopeItems(bucket, item.conversationId);
            emitCallbacks(bucket, cb => cb.onReadOnlyOrDissolved?.(item.conversationId, conv.write_blocked_reason ?? "conversation_dissolved"));
            return;
          }
        } catch (probeError) {
          if (bucket.generation !== generation || !bucket.items.has(key)) return;
          const probeStatus = (probeError as { status?: number })?.status;
          if (probeStatus === 403 || probeStatus === 404) {
            clearScopeItems(bucket, item.conversationId);
            emitCallbacks(bucket, cb => cb.onRevoked?.(item.conversationId));
            return;
          }
        }
      }
      const code = isReplyMissing ? "reply_target_not_found" : isResourceMissing ? "resource_not_found" : "not_found";
      await markFailed(bucket, item, "non_retryable", localizedFailureMessage(error), code, meta.detail);
      return;
    }

    // 8. Other non-retryable 4xx (excluding 408, 429, 401).
    if (meta.status !== undefined && meta.status >= 400 && meta.status < 500 && meta.status !== 408 && meta.status !== 429 && meta.status !== 401) {
      await markFailed(bucket, item, "non_retryable", localizedFailureMessage(error), meta.code, meta.detail);
      return;
    }

    // 9. Timeout / network error / 408 / 429 / 5xx / transient 401: verify once before marking failed.
    if (!bucket.customSenders.has(key)) {
      const lookup = await verifyCommittedOnServer(bucket, generation, item, controller.signal);
      if (bucket.generation !== generation || !bucket.items.has(key)) return;
      if (lookup.status === "found") {
        convergeConfirmed(bucket, key, lookup.message);
        return;
      }
    }
    await markFailed(bucket, item, "retryable", localizedFailureMessage(error), meta.code, meta.detail);
  } finally {
    if (bucket.controllers.get(key) === controller) {
      bucket.controllers.delete(key);
    }
  }
}

async function drainScope(bucket: OwnerBucket, scopeKey: string): Promise<void> {
  if (bucket.activeScopes.has(scopeKey)) return;
  bucket.activeScopes.add(scopeKey);
  const generation = bucket.generation;
  try {
    while (bucket.generation === generation) {
      const next = orderedItems(bucket).find(
        item => item.state === "queued" && scopeKeyFor(item.conversationId, item.threadRootMessageId) === scopeKey,
      );
      if (!next) break;
      await processItem(bucket, generation, next.key);
    }
  } finally {
    bucket.activeScopes.delete(scopeKey);
  }
}

/** Synchronously enqueue a 0ms optimistic message and start its per-scope FIFO worker. */
export function enqueueOptimisticSend(input: EnqueueOptimisticSendInput): OptimisticSendItem {
  const bucket = getOrCreateBucket(input.userId);
  const key = randomUuid();
  const createdAt = new Date().toISOString();
  const enqueueSeq = ++globalSeq;
  const draftArtifactQuote = input.draftSnapshot.artifactQuote
    ? { ...input.draftSnapshot.artifactQuote }
    : undefined;
  // Distinguish user's explicit composer replyTo from synthetic effectiveReplyTo built from artifactQuote.
  const draftReplyTo = draftArtifactQuote
    ? input.draftSnapshot.replyTo
    : (input.draftSnapshot.replyTo ?? input.replyTo);
  const item: OptimisticSendItem = {
    key,
    userId: input.userId,
    conversationId: input.conversationId,
    ...(input.threadRootMessageId ? { threadRootMessageId: input.threadRootMessageId } : {}),
    text: input.text,
    ...(input.sticker ? { sticker: input.sticker } : {}),
    displayDraft: input.displayDraft,
    draftMentions: [...input.draftMentions],
    draftTaskLinks: [...(input.draftTaskLinks ?? [])],
    draftEmojis: [...(input.draftEmojis ?? [])],
    attachments: structuredClone(input.attachments),
    ...(draftReplyTo ? { draftReplyTo } : {}),
    ...(draftArtifactQuote ? { draftArtifactQuote } : {}),
    ...(input.replyTo
      ? {
          replyTo: input.replyTo,
          replyToMessageId: input.replyTo.message_id,
          ...(input.replyTo.quoted_text ? { replyQuotedText: input.replyTo.quoted_text } : {}),
        }
      : {}),
    createdAt,
    startedAtMs: Date.now(),
    enqueueSeq,
    state: "queued",
    hasPosted: false,
    needsCardFlush: input.isDirectChat && !input.threadRootMessageId,
    isDirectChat: input.isDirectChat,
  };
  if (input.isDirectChat && !input.threadRootMessageId) {
    bucket.dmBarrierReleases.set(key, acquireDmSendBarrier(input.conversationId));
  }
  if (input.customSend) {
    bucket.customSenders.set(key, input.customSend);
  }
  bucket.items.set(key, item);
  bucket.orderedKeys = [...bucket.orderedKeys, key];
  if (bucket.userId) {
    bucket.persistPromises.set(key, startPersistAttempt(bucket, item));
  }
  notify(bucket);
  void drainScope(bucket, scopeKeyFor(input.conversationId, input.threadRootMessageId));
  return item;
}

/** Retry one failed retryable optimistic message using its original immutable Idempotency-Key. */
export function retryOptimisticSend(
  userId: string,
  key: string,
  customSend?: EnqueueOptimisticSendInput["customSend"],
): void {
  const bucket = getOrCreateBucket(userId);
  const item = bucket.items.get(key);
  if (!item || item.state !== "failed_retryable") return;
  if (customSend && !bucket.customSenders.has(key)) {
    bucket.customSenders.set(key, customSend);
  }
  if (item.isDirectChat && !item.threadRootMessageId && !bucket.dmBarrierReleases.has(key)) {
    bucket.dmBarrierReleases.set(key, acquireDmSendBarrier(item.conversationId));
  }
  updateLocalItem(bucket, key, {
    state: "queued",
    startedAtMs: Date.now(),
    errorMessage: undefined,
    errorCode: undefined,
    errorDetail: undefined,
  });
  void drainScope(bucket, scopeKeyFor(item.conversationId, item.threadRootMessageId));
}

/** Delete one failed optimistic message immediately (zero extra confirmation). */
export function deleteOptimisticSend(userId: string, key: string): Promise<void> {
  const bucket = getOrCreateBucket(userId);
  const removed = removeLocalItem(bucket, key);
  if (removed && userId) {
    return removeSendAttempt({ userId, conversationId: removed.conversationId, key }).catch(() => {});
  }
  return Promise.resolve();
}

export interface ReeditDraftPayload {
  displayDraft: string;
  draftMentions: ComposerDraftMention[];
  draftTaskLinks: ComposerDraftTaskLink[];
  draftEmojis: ComposerDraftEmoji[];
  attachments: Attachment[];
  replyTo?: ReplyReference;
  artifactQuote?: ComposerArtifactQuote;
  errorCode?: string;
}

/** Remove a non-retryable failed bubble and return composer-safe content for re-editing. */
export function consumeOptimisticForReedit(userId: string, key: string): ReeditDraftPayload | null {
  const bucket = getOrCreateBucket(userId);
  const item = bucket.items.get(key);
  if (!item) return null;
  const isReplyMissing = item.errorCode === "reply_target_not_found";
  const originalReplyTo = item.draftArtifactQuote ? item.draftReplyTo : (item.draftReplyTo ?? item.replyTo);
  let restoredArtifactQuote: ComposerArtifactQuote | undefined;
  if (item.draftArtifactQuote) {
    if (isReplyMissing && item.draftArtifactQuote.messageId && item.draftArtifactQuote.messageId === item.replyToMessageId) {
      const { messageId: _deadMessageId, ...restQuote } = item.draftArtifactQuote;
      restoredArtifactQuote = restQuote;
    } else {
      restoredArtifactQuote = { ...item.draftArtifactQuote };
    }
  }
  const payload: ReeditDraftPayload = {
    displayDraft: item.displayDraft,
    draftMentions: [...item.draftMentions],
    draftTaskLinks: [...(item.draftTaskLinks ?? [])],
    draftEmojis: [...(item.draftEmojis ?? [])],
    attachments: item.errorCode === "resource_not_found" ? [] : structuredClone(item.attachments),
    replyTo: isReplyMissing ? undefined : originalReplyTo,
    ...(restoredArtifactQuote ? { artifactQuote: restoredArtifactQuote } : {}),
    errorCode: item.errorCode,
  };
  deleteOptimisticSend(userId, key);
  return payload;
}

/** Reconcile confirmed messages from WS echo, HTTP response, or history refresh against in-flight items. */
export function reconcileConfirmedMessages(userId: string | null | undefined, messages: readonly Message[]): void {
  if (!userId || !messages.length) return;
  const bucket = buckets.get(ownerKeyFor(userId));
  if (!bucket || bucket.items.size === 0) return;
  for (const message of messages) {
    const clientKey = message.client_idempotency_key;
    if (!clientKey) continue;
    if (bucket.items.has(clientKey)) {
      // Do not abort an in-flight POST on WS echo; HTTP 201 may carry response-only fields (e.g. update_wait).
      convergeConfirmed(bucket, clientKey, message, { cancelInFlight: false });
    }
  }
}

/** Return the stable React render key for a confirmed message so optimistic-to-confirmed swap never remounts. */
export function visualMessageKey(userId: string | null | undefined, message: Pick<Message, "id" | "client_idempotency_key">): string {
  if (message.client_idempotency_key) return message.client_idempotency_key;
  if (userId) {
    const bucket = buckets.get(ownerKeyFor(userId));
    const mapped = bucket?.visualKeysByMessageId.get(message.id);
    if (mapped) return mapped;
  }
  return message.id;
}

/** Hydrate persisted attempts after refresh/reload and run read-only idempotent verification (never auto-POST). */
export async function hydrateOptimisticSends(
  userId: string,
  options?: { isDirectChat?: (conversationId: string) => boolean },
): Promise<void> {
  if (!userId) return;
  const bucket = getOrCreateBucket(userId);
  if (bucket.hydrated) return;
  if (bucket.hydrating) return bucket.hydrating;
  const generation = bucket.generation;
  const task = (async () => {
    let attempts: SendAttempt[] = [];
    try {
      attempts = await listAllSendAttempts(userId);
    } catch {
      bucket.hydrated = true;
      return;
    }
    if (bucket.generation !== generation) return;
    const toVerify: OptimisticSendItem[] = [];
    for (const attempt of attempts) {
      if (bucket.items.has(attempt.key)) continue;
      const isNonRetryable = attempt.failureKind === "non_retryable";
      const draftArtifactQuote = attempt.draft?.artifactQuote
        ? { ...attempt.draft.artifactQuote }
        : undefined;
      const draftReplyTo = draftArtifactQuote
        ? attempt.draft?.replyTo
        : (attempt.draft?.replyTo ?? attempt.replyTo);
      const item: OptimisticSendItem = {
        key: attempt.key,
        userId,
        conversationId: attempt.conversationId,
        ...(attempt.threadRootMessageId ? { threadRootMessageId: attempt.threadRootMessageId } : {}),
        text: attempt.text,
        ...(attempt.sticker ? { sticker: attempt.sticker } : {}),
        displayDraft: attempt.draft?.draft ?? attempt.text,
        draftMentions: attempt.draft?.draftMentions ?? [],
        draftTaskLinks: attempt.draft?.draftTaskLinks ?? [],
        draftEmojis: attempt.draft?.draftEmojis ?? [],
        attachments: structuredClone(attempt.attachments ?? []),
        ...(draftReplyTo ? { draftReplyTo } : {}),
        ...(draftArtifactQuote ? { draftArtifactQuote } : {}),
        ...(attempt.replyTo ? { replyTo: attempt.replyTo } : attempt.draft?.replyTo ? { replyTo: attempt.draft.replyTo } : {}),
        ...(attempt.replyToMessageId ? { replyToMessageId: attempt.replyToMessageId } : {}),
        ...((attempt.replyQuotedText ?? attempt.replyTo?.quoted_text ?? attempt.draft?.replyTo?.quoted_text)
          ? { replyQuotedText: attempt.replyQuotedText ?? attempt.replyTo?.quoted_text ?? attempt.draft?.replyTo?.quoted_text }
          : {}),
        createdAt: attempt.createdAt ?? new Date().toISOString(),
        startedAtMs: 0,
        enqueueSeq: attempt.enqueueSeq ?? ++globalSeq,
        state: isNonRetryable ? "failed_non_retryable" : "recovering",
        hasPosted: true,
        needsCardFlush: attempt.errorCode === "interaction_draft_save_failed" || attempt.errorCode === "interaction_background_too_large",
        isDirectChat: options?.isDirectChat?.(attempt.conversationId) ?? false,
        errorMessage: attempt.errorMessage,
        errorCode: attempt.errorCode,
      };
      bucket.items.set(item.key, item);
      bucket.orderedKeys = [...bucket.orderedKeys, item.key];
      if (!isNonRetryable) toVerify.push(item);
    }
    if (attempts.length > 0) notify(bucket);
    bucket.hydrated = true;

    // Read-only verification only; never auto-POST on refresh/restart.
    await Promise.all(toVerify.map(async item => {
      if (bucket.generation !== generation || !bucket.items.has(item.key)) return;
      const controller = new AbortController();
      bucket.controllers.set(item.key, controller);
      try {
        const lookup = await verifyCommittedOnServer(bucket, generation, item, controller.signal);
        if (bucket.generation !== generation || !bucket.items.has(item.key)) return;
        if (lookup.status === "found") {
          convergeConfirmed(bucket, item.key, lookup.message);
          return;
        }
        const reason = item.errorMessage
          || (lookup.status === "error" ? localizedFailureMessage(lookup.error) : i18n.t("chat.messagePane.sendUnconfirmed"));
        await markFailed(bucket, item, "retryable", reason, item.errorCode);
      } finally {
        if (bucket.controllers.get(item.key) === controller) {
          bucket.controllers.delete(item.key);
        }
      }
    }));
  })().finally(() => {
    if (bucket.hydrating === task) bucket.hydrating = null;
  });
  bucket.hydrating = task;
  return task;
}

/** Update `isDirectChat` on restored items once conversation metadata loads. */
export function syncOptimisticConversationKind(userId: string | null | undefined, conversationId: string, isDirectChat: boolean): void {
  if (!userId) return;
  const bucket = buckets.get(ownerKeyFor(userId));
  if (!bucket) return;
  let changed = false;
  for (const item of bucket.items.values()) {
    if (item.conversationId === conversationId && item.isDirectChat !== isDirectChat) {
      bucket.items.set(item.key, { ...item, isDirectChat });
      changed = true;
    }
  }
  if (changed) notify(bucket);
}

/** Clear all local optimistic/failed sends for one conversation (on revocation or dissolution). */
export function forgetOptimisticConversation(userId: string | null | undefined, conversationId: string): void {
  if (!userId) return;
  const bucket = buckets.get(ownerKeyFor(userId));
  if (bucket) {
    clearScopeItems(bucket, conversationId);
  }
  void forgetSendAttempts(userId, conversationId).catch(() => {});
}

/** Clear all local optimistic/failed sends for a user on sign-out or account change. */
export function forgetOptimisticUser(userId: string | null | undefined): void {
  if (!userId) return;
  const bucket = buckets.get(ownerKeyFor(userId));
  if (bucket) {
    bucket.generation += 1;
    for (const key of [...bucket.items.keys()]) {
      cancelItemController(bucket, key);
      releaseDmBarrier(bucket, key);
    }
    bucket.items.clear();
    bucket.orderedKeys = [];
    bucket.activeScopes.clear();
    bucket.persistPromises.clear();
    bucket.customSenders.clear();
    bucket.visualKeysByMessageId.clear();
    bucket.hydrated = false;
    bucket.hydrating = null;
    notify(bucket);
  }
  void forgetSendAttempts(userId).catch(() => {});
}

/** Reset all in-memory optimistic send state (for isolated unit tests). */
export function resetOptimisticSendStores(): void {
  for (const bucket of buckets.values()) {
    bucket.generation += 1;
    for (const key of [...bucket.items.keys()]) {
      cancelItemController(bucket, key);
      releaseDmBarrier(bucket, key);
    }
  }
  buckets.clear();
  globalSeq = 0;
}

registerComposerCleanupHooks({
  onReset: resetOptimisticSendStores,
  onForgetConversation: forgetOptimisticConversation,
  onForgetUser: forgetOptimisticUser,
});

// Automatically clear the previous account's in-flight and failed sends on logout or account switch.
let lastAuthUserId: string | null = useAuthStore.getState().user?.id ?? null;
useAuthStore.subscribe(state => {
  const nextUserId = state.user?.id ?? null;
  if (lastAuthUserId && lastAuthUserId !== nextUserId) {
    forgetOptimisticUser(lastAuthUserId);
  }
  lastAuthUserId = nextUserId;
});

const EMPTY_ITEMS: OptimisticSendItem[] = [];
const EMPTY_FAILED_IDS: ReadonlySet<string> = new Set();

function useOwnerItems(userId: string | null | undefined): OptimisticSendItem[] {
  const bucket = userId !== null && userId !== undefined ? getOrCreateBucket(userId) : null;
  const subscribe = useCallback((notifyChange: () => void) => {
    if (!bucket) return () => {};
    bucket.listeners.add(notifyChange);
    return () => { bucket.listeners.delete(notifyChange); };
  }, [bucket]);
  const getSnapshot = useCallback(() => (bucket ? orderedItems(bucket) : EMPTY_ITEMS), [bucket]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Subscribe to ordered local tail items for one main chat or thread timeline. */
export function useOptimisticSends(
  userId: string | null | undefined,
  conversationId: string,
  threadRootMessageId?: string,
): OptimisticSendItem[] {
  const all = useOwnerItems(userId);
  const root = threadRootMessageId ?? undefined;
  return useMemo(
    () => all.filter(item => item.conversationId === conversationId && (item.threadRootMessageId ?? undefined) === root),
    [all, conversationId, root],
  );
}

/** Subscribe to the set of conversation IDs that currently have at least one failed send (main or thread). */
export function useFailedSendConversationIds(userId: string | null | undefined): ReadonlySet<string> {
  const bucket = userId ? getOrCreateBucket(userId) : null;
  const subscribe = useCallback((notifyChange: () => void) => {
    if (!bucket) return () => {};
    bucket.listeners.add(notifyChange);
    return () => { bucket.listeners.delete(notifyChange); };
  }, [bucket]);
  const getSnapshot = useCallback(() => {
    if (!bucket) return EMPTY_FAILED_IDS;
    orderedItems(bucket);
    return bucket.cachedFailedConversationIds;
  }, [bucket]);
  return useSyncExternalStore(subscribe, getSnapshot);
}

/** Delay showing a subtle sending indicator until the item has been in-flight past the 300ms quiet window. */
export function useQuietWindowElapsed(active: boolean, startedAtMs: number): boolean {
  const [elapsed, setElapsed] = useState(() => !active || Date.now() - startedAtMs >= OPTIMISTIC_QUIET_WINDOW_MS);
  useEffect(() => {
    if (!active) {
      setElapsed(false);
      return;
    }
    const remaining = OPTIMISTIC_QUIET_WINDOW_MS - (Date.now() - startedAtMs);
    if (remaining <= 0) {
      setElapsed(true);
      return;
    }
    setElapsed(false);
    const timer = setTimeout(() => setElapsed(true), remaining);
    return () => clearTimeout(timer);
  }, [active, startedAtMs]);
  return elapsed;
}
