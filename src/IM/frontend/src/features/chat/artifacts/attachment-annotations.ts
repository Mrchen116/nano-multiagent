import { create } from "zustand";
import type { AttachmentAnnotationAnchor, AttachmentAnnotationRef } from "@nano/product-contracts";

import * as desktopContext from "../../../desktop/desktop-context";
import type { Message } from "../chat-types";
import { registerComposerCleanupHooks } from "../components/composer-draft-store";
import type { ArtifactKind } from "./artifact-types";
import {
  applyMultiNodeTextHighlights,
  captureTextSelectionContext,
  type TextAnchorSelector,
} from "./text-anchor-matching";

// Matches MAX_ANNOTATION_JSON_BYTES in @nano/product-contracts (kept local to avoid bundling node:crypto from root barrel).
export const MAX_ANNOTATION_JSON_BYTES = 4096;

/** One individual posted annotation entry expanded from either a single-annotation or batched message. */
export interface AnnotationEntry {
  /** Stable UI key (`msg.id` for single-annotation messages, `${msg.id}#${idx}` for batch items). */
  id: string;
  messageId: string;
  sender: Message["sender"];
  created_at: string;
  content: string;
  anchor: AttachmentAnnotationAnchor;
  annotation: AttachmentAnnotationRef;
}

function normalizeComparableAttachmentUrl(raw: string): string {
  const trimmed = raw.trim();
  try {
    const parsed = new URL(trimmed, "http://placeholder.local");
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return trimmed;
  }
}

/** Expand single and batched annotation messages into flat per-spot entries for the Artifact Panel. */
export function expandAttachmentAnnotations(
  messages: readonly Message[],
  attachmentUrl?: string,
): AnnotationEntry[] {
  const targetNorm = attachmentUrl ? normalizeComparableAttachmentUrl(attachmentUrl) : null;
  const matches = (url: string) =>
    !targetNorm || url === attachmentUrl || normalizeComparableAttachmentUrl(url) === targetNorm;

  const entries: AnnotationEntry[] = [];
  for (const msg of messages) {
    if (msg.attachment_annotation?.anchor && matches(msg.attachment_annotation.attachment_url)) {
      entries.push({
        id: msg.id,
        messageId: msg.id,
        sender: msg.sender,
        created_at: msg.created_at,
        content: msg.content,
        anchor: msg.attachment_annotation.anchor,
        annotation: msg.attachment_annotation,
      });
    }
    if (msg.attachment_annotations?.length) {
      msg.attachment_annotations.forEach((item, idx) => {
        if (!item.anchor || !matches(item.attachment_url)) return;
        entries.push({
          id: `${msg.id}#${idx}`,
          messageId: msg.id,
          sender: msg.sender,
          created_at: msg.created_at,
          content: item.comment,
          anchor: item.anchor,
          annotation: item,
        });
      });
    }
  }
  return entries;
}

export interface QueuedDraftAnnotation {
  id: string;
  anchor: AttachmentAnnotationAnchor;
  content: string;
}

export interface SaveQueuedDraftsResult {
  ok: boolean;
  reason?: "noop" | "limit_exceeded" | "comment_too_long";
  quotaExceeded?: boolean;
}

// An earlier preview can finish posting after Files has remounted the current one.
// Keep the revision shared so the current preview rereads its own scoped drafts.
export const useQueuedDraftsVersion = create<number>(() => 0);

/** Per-bucket quota warning map so the panel can alert the user when drafts only live in tab memory. */
export const useAnnotationDraftQuotaBuckets = create<Record<string, boolean>>(() => ({}));

const DRAFT_STORAGE_PREFIX = "crewden:annotation-drafts:v2::";
const LEGACY_DRAFT_STORAGE_KEY = "crewden:annotation-drafts:v1";
export const MAX_DRAFTS_PER_ATTACHMENT = 50;
export const MAX_ANNOTATION_COMMENT_LENGTH = 4000;

// Keyed by scoped bucket (`desktopScopedKey(prefix + userId)`) → attachment storageKey → drafts.
const inMemoryDraftFallback = new Map<string, Map<string, QueuedDraftAnnotation[]>>();
// Buckets whose most recent `localStorage.setItem` failed (e.g. QuotaExceededError);
// while dirty and `localStorage` still holds the stale pre-failure snapshot, reads MUST prefer `inMemoryDraftFallback`.
const dirtyFallbackBuckets = new Set<string>();
const dirtyFallbackRawSnapshot = new Map<string, string | null>();

function draftBucketKey(userId: string): string {
  const baseKey = `${DRAFT_STORAGE_PREFIX}${userId}`;
  if (typeof desktopContext.desktopScopedKey === "function") {
    return desktopContext.desktopScopedKey(baseKey);
  }
  const scope =
    typeof desktopContext.getDesktopBootContext === "function"
      ? desktopContext.getDesktopBootContext()?.storageKey
      : undefined;
  return scope ? `${baseKey}::${scope}` : baseKey;
}

function setQuotaWarningForBucket(bucketKey: string, active: boolean): void {
  const cur = Boolean(useAnnotationDraftQuotaBuckets.getState()[bucketKey]);
  if (cur === active) return;
  useAnnotationDraftQuotaBuckets.setState(prev => {
    if (active) return { ...prev, [bucketKey]: true };
    if (!(bucketKey in prev)) return prev;
    const next = { ...prev };
    delete next[bucketKey];
    return next;
  });
}

/** Reactively read whether the signed-in user's draft bucket hit a localStorage quota failure. */
export function useHasAnnotationStorageQuotaWarning(userId?: string | null): boolean {
  const bucketKey = userId ? draftBucketKey(userId) : "";
  return useAnnotationDraftQuotaBuckets(state => (bucketKey ? Boolean(state[bucketKey]) : false));
}

/** Check whether a browser `storage` event targets `userId`'s annotation draft bucket. */
export function isAnnotationDraftStorageEvent(
  event: Pick<StorageEvent, "key">,
  userId?: string | null,
): boolean {
  if (!userId) return false;
  if (event.key === null) return true;
  return event.key === draftBucketKey(userId);
}

function cloneFallbackBucket(bucketKey: string): Record<string, QueuedDraftAnnotation[]> {
  const fallbackBucket = inMemoryDraftFallback.get(bucketKey);
  const fallback: Record<string, QueuedDraftAnnotation[]> = {};
  if (fallbackBucket) {
    for (const [k, v] of fallbackBucket.entries()) {
      if (v.length > 0) fallback[k] = [...v];
    }
  }
  return fallback;
}

function setFallbackBucketFromRecord(bucketKey: string, all: Record<string, QueuedDraftAnnotation[]>): void {
  const entries = Object.entries(all).filter(([, list]) => list.length > 0);
  if (entries.length === 0) {
    inMemoryDraftFallback.delete(bucketKey);
    return;
  }
  const bucket = new Map<string, QueuedDraftAnnotation[]>();
  for (const [k, v] of entries) {
    bucket.set(k, [...v]);
  }
  inMemoryDraftFallback.set(bucketKey, bucket);
}

function readAllStoredDrafts(bucketKey: string): Record<string, QueuedDraftAnnotation[]> {
  if (dirtyFallbackBuckets.has(bucketKey)) {
    let currentRaw: string | null = null;
    let canReadRaw = false;
    if (typeof window !== "undefined") {
      try {
        currentRaw = window.localStorage.getItem(bucketKey);
        canReadRaw = true;
      } catch {
        canReadRaw = false;
      }
    }
    const staleRaw = dirtyFallbackRawSnapshot.get(bucketKey) ?? null;
    if (!canReadRaw || currentRaw === staleRaw) {
      return cloneFallbackBucket(bucketKey);
    }
    // External tab or `localStorage.clear()` modified the underlying storage since the quota error.
    dirtyFallbackBuckets.delete(bucketKey);
    dirtyFallbackRawSnapshot.delete(bucketKey);
    setQuotaWarningForBucket(bucketKey, false);
    inMemoryDraftFallback.delete(bucketKey);
  }

  if (typeof window !== "undefined") {
    try {
      const raw = window.localStorage.getItem(bucketKey);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const out: Record<string, QueuedDraftAnnotation[]> = {};
          for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
            if (!Array.isArray(v)) continue;
            const valid = v.filter(
              (item): item is QueuedDraftAnnotation =>
                Boolean(item) &&
                typeof item === "object" &&
                typeof (item as QueuedDraftAnnotation).id === "string" &&
                typeof (item as QueuedDraftAnnotation).content === "string" &&
                Boolean((item as QueuedDraftAnnotation).anchor) &&
                typeof (item as QueuedDraftAnnotation).anchor.kind === "string",
            );
            if (valid.length > 0) out[k] = valid;
          }
          setFallbackBucketFromRecord(bucketKey, out);
          return out;
        }
      } else {
        inMemoryDraftFallback.delete(bucketKey);
        return {};
      }
    } catch {
      // Fall back to in-memory store when localStorage is unavailable or corrupted.
    }
  }
  return cloneFallbackBucket(bucketKey);
}

function writeAllStoredDrafts(bucketKey: string, all: Record<string, QueuedDraftAnnotation[]>): boolean {
  const cleaned: Record<string, QueuedDraftAnnotation[]> = {};
  for (const [key, list] of Object.entries(all)) {
    if (list && list.length > 0) {
      cleaned[key] = [...list];
    }
  }
  setFallbackBucketFromRecord(bucketKey, cleaned);
  if (typeof window !== "undefined") {
    try {
      if (Object.keys(cleaned).length === 0) {
        window.localStorage.removeItem(bucketKey);
      } else {
        window.localStorage.setItem(bucketKey, JSON.stringify(cleaned));
      }
      dirtyFallbackBuckets.delete(bucketKey);
      dirtyFallbackRawSnapshot.delete(bucketKey);
      setQuotaWarningForBucket(bucketKey, false);
      return false;
    } catch {
      let staleRaw: string | null = null;
      try {
        staleRaw = window.localStorage.getItem(bucketKey);
      } catch {
        staleRaw = null;
      }
      dirtyFallbackBuckets.add(bucketKey);
      dirtyFallbackRawSnapshot.set(bucketKey, staleRaw);
      setQuotaWarningForBucket(bucketKey, true);
      return true;
    }
  }
  return false;
}

/** Sync external `storage` mutations from other tabs into the shared version counter. */
export function syncAnnotationDraftsFromExternalStorage(userId?: string | null): void {
  if (!userId) return;
  const bucketKey = draftBucketKey(userId);
  dirtyFallbackBuckets.delete(bucketKey);
  dirtyFallbackRawSnapshot.delete(bucketKey);
  setQuotaWarningForBucket(bucketKey, false);
  readAllStoredDrafts(bucketKey);
  useQueuedDraftsVersion.setState(version => version + 1);
}

/** Load persisted queued draft annotations for one attachment scoped to the signed-in user & origin. */
export function loadQueuedDrafts(
  storageKey: string | null,
  userId?: string | null,
): QueuedDraftAnnotation[] {
  if (!storageKey || !userId) return [];
  const all = readAllStoredDrafts(draftBucketKey(userId));
  return all[storageKey] ?? [];
}

/** Persist the queued draft list for one attachment scoped to the signed-in user & origin. */
export function saveQueuedDrafts(
  storageKey: string | null,
  drafts: readonly QueuedDraftAnnotation[],
  userId?: string | null,
): SaveQueuedDraftsResult {
  if (!storageKey || !userId) return { ok: false, reason: "noop" };
  if (drafts.length > MAX_DRAFTS_PER_ATTACHMENT) {
    return { ok: false, reason: "limit_exceeded" };
  }
  if (drafts.some(item => item.content.length > MAX_ANNOTATION_COMMENT_LENGTH)) {
    return { ok: false, reason: "comment_too_long" };
  }
  const bucketKey = draftBucketKey(userId);
  const all = readAllStoredDrafts(bucketKey);
  if (drafts.length === 0) {
    delete all[storageKey];
  } else {
    all[storageKey] = [...drafts];
  }
  const quotaExceeded = writeAllStoredDrafts(bucketKey, all);
  useQueuedDraftsVersion.setState(version => version + 1);
  return { ok: true, quotaExceeded };
}

/** Compare two queued draft arrays by `(id, content, anchor)` to detect cross-tab edits. */
export function areQueuedDraftListsEqual(
  a: readonly QueuedDraftAnnotation[],
  b: readonly QueuedDraftAnnotation[],
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!;
    const right = b[i]!;
    if (left.id !== right.id || left.content !== right.content) return false;
    if (JSON.stringify(left.anchor) !== JSON.stringify(right.anchor)) return false;
  }
  return true;
}

/** Remove only persisted drafts whose `(id, content)` match the snapshot actually posted. */
export function removeSentQueuedDrafts(
  storageKey: string | null,
  sentItems: readonly Pick<QueuedDraftAnnotation, "id" | "content">[],
  userId?: string | null,
): void {
  if (!storageKey || !userId || sentItems.length === 0) return;
  const bucketKey = draftBucketKey(userId);
  const all = readAllStoredDrafts(bucketKey);
  const current = all[storageKey];
  if (!current || current.length === 0) return;
  const sentContentById = new Map<string, string>();
  for (const sent of sentItems) {
    sentContentById.set(sent.id, sent.content);
  }
  const remaining = current.filter(item => {
    const sentContent = sentContentById.get(item.id);
    if (sentContent === undefined) return true;
    return item.content !== sentContent;
  });
  if (remaining.length === current.length) return;
  if (remaining.length === 0) {
    delete all[storageKey];
  } else {
    all[storageKey] = remaining;
  }
  writeAllStoredDrafts(bucketKey, all);
  useQueuedDraftsVersion.setState(version => version + 1);
}

/** Stable string key identifying an annotation anchor for per-spot in-memory draft isolation. */
export function serializeAnnotationAnchorKey(anchor: AttachmentAnnotationAnchor): string {
  switch (anchor.kind) {
    case "lines":
      return `lines:${anchor.start}:${anchor.end}`;
    case "csv-rows":
      return `csv-rows:${anchor.start}:${anchor.end}`;
    case "md-section":
      return `md-section:${anchor.heading_id}:${anchor.text_start ?? ""}:${anchor.text_end ?? ""}:${anchor.prefix ?? ""}:${anchor.quote?.trim() ?? ""}:${anchor.suffix ?? ""}`;
    case "pdf-page":
      return `pdf-page:${anchor.page}:${anchor.text_start ?? ""}:${anchor.text_end ?? ""}:${anchor.prefix ?? ""}:${anchor.quote?.trim() ?? ""}:${anchor.suffix ?? ""}`;
    case "html-region":
      return `html-region:${Math.round(anchor.x)}:${Math.round(anchor.y)}:${Math.round(anchor.w)}:${Math.round(anchor.h)}`;
    case "html-dom":
      return `html-dom:${anchor.target_kind}:${anchor.css_selector ?? ""}:${anchor.text_start ?? ""}:${anchor.text_end ?? ""}:${anchor.prefix ?? ""}:${anchor.quote?.trim() ?? ""}:${anchor.suffix ?? ""}`;
    case "image-region":
      return `image-region:${anchor.x.toFixed(4)}:${anchor.y.toFixed(4)}:${anchor.w.toFixed(4)}:${anchor.h.toFixed(4)}`;
    case "media-timestamp":
      return `media-timestamp:${anchor.time_sec.toFixed(1)}`;
  }
}

function trimCssSelectorBySegments(selector: string, maxLength: number): string | undefined {
  if (selector.length <= maxLength) return selector;
  const segments = selector.split(" > ");
  while (segments.length > 1 && segments.join(" > ").length > maxLength) {
    segments.shift();
  }
  const joined = segments.join(" > ");
  return joined.length <= maxLength ? joined : undefined;
}

/** Trim optional re-anchoring fields when an annotation payload would exceed `MAX_ANNOTATION_JSON_BYTES` (4096 UTF-8 bytes). */
export function enforceAnnotationAnchorByteBudget(
  anchor: AttachmentAnnotationAnchor,
  envelope: { attachment_message_id: string; attachment_url: string; file_name?: string; content_type?: string },
): AttachmentAnnotationAnchor {
  const encoder = new TextEncoder();
  // Reserve 256 bytes of headroom for server-derived file_name/content_type when omitted by caller.
  const limit = envelope.file_name ? MAX_ANNOTATION_JSON_BYTES : MAX_ANNOTATION_JSON_BYTES - 256;
  const fits = (candidate: AttachmentAnnotationAnchor) =>
    encoder.encode(
      JSON.stringify({
        attachment_message_id: envelope.attachment_message_id,
        attachment_url: envelope.attachment_url,
        file_name: envelope.file_name ?? "attachment",
        ...(envelope.content_type ? { content_type: envelope.content_type } : {}),
        anchor: candidate,
      }),
    ).length <= limit;

  if (fits(anchor)) return anchor;

  if (anchor.kind === "md-section" || anchor.kind === "pdf-page") {
    const noCtx = { ...anchor, prefix: undefined, suffix: undefined };
    delete noCtx.prefix;
    delete noCtx.suffix;
    if (fits(noCtx)) return noCtx;
    if (noCtx.quote && noCtx.quote.length > 120) {
      return { ...noCtx, quote: noCtx.quote.slice(0, 120).trimEnd() };
    }
    return noCtx;
  }

  if (anchor.kind === "html-dom") {
    const next: Extract<AttachmentAnnotationAnchor, { kind: "html-dom" }> = { ...anchor };
    delete next.prefix;
    delete next.suffix;
    if (fits(next)) return next;
    delete next.region;
    delete next.headings;
    if (fits(next)) return next;
    if (next.css_selector && next.css_selector.length > 240) {
      const shortened = trimCssSelectorBySegments(next.css_selector, 240);
      if (shortened) next.css_selector = shortened;
      else if (next.quote) delete next.css_selector;
      if (fits(next)) return next;
    }
    if (next.label && next.label.length > 60) {
      next.label = next.label.slice(0, 60).trimEnd();
      if (fits(next)) return next;
    }
    if (next.quote && next.quote.length > 160) {
      next.quote = next.quote.slice(0, 160).trimEnd();
      if (fits(next)) return next;
    }
    if (next.css_selector && next.quote) {
      delete next.css_selector;
    }
    return next;
  }

  return anchor;
}

/** Remove all queued annotation drafts for a revoked conversation belonging to `userId`. */
export function clearQueuedDraftsForConversation(
  userId: string | null | undefined,
  conversationId: string,
): void {
  if (!userId || !conversationId) return;
  const bucketKey = draftBucketKey(userId);
  const prefix = `${conversationId}:`;
  const all = readAllStoredDrafts(bucketKey);
  let mutated = false;
  for (const key of Object.keys(all)) {
    if (key.startsWith(prefix)) {
      delete all[key];
      mutated = true;
    }
  }
  if (mutated) writeAllStoredDrafts(bucketKey, all);
}

/** Purge persisted and in-memory annotation drafts for one user (or all users when omitted). */
export function clearQueuedDraftsForUser(userId?: string | null): void {
  if (userId) {
    const bucketKey = draftBucketKey(userId);
    inMemoryDraftFallback.delete(bucketKey);
    dirtyFallbackBuckets.delete(bucketKey);
    dirtyFallbackRawSnapshot.delete(bucketKey);
    setQuotaWarningForBucket(bucketKey, false);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(bucketKey);
        window.localStorage.removeItem(LEGACY_DRAFT_STORAGE_KEY);
      } catch {
        // Ignore storage errors.
      }
    }
    return;
  }
  inMemoryDraftFallback.clear();
  dirtyFallbackBuckets.clear();
  dirtyFallbackRawSnapshot.clear();
  useAnnotationDraftQuotaBuckets.setState({});
  if (typeof window !== "undefined") {
    try {
      const toRemove: string[] = [LEGACY_DRAFT_STORAGE_KEY];
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const key = window.localStorage.key(i);
        if (key && key.includes(DRAFT_STORAGE_PREFIX)) toRemove.push(key);
      }
      for (const key of toRemove) window.localStorage.removeItem(key);
    } catch {
      // Ignore storage errors.
    }
  }
}

registerComposerCleanupHooks({
  onReset: () => clearQueuedDraftsForUser(),
  onForgetUser: (userId) => clearQueuedDraftsForUser(userId),
  onForgetConversation: (userId, conversationId) => clearQueuedDraftsForConversation(userId, conversationId),
});

/** Format a non-negative playback timestamp in seconds as `MM:SS` or `H:MM:SS`. */
export function formatMediaTimestamp(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

// Matches MAX_ANNOTATION_QUOTE_LENGTH in @nano/product-contracts.
const MAX_ANCHOR_QUOTE_LENGTH = 400;

/** Return whether an artifact kind/mode supports one of the 7 anchored annotation kinds. */
export function isAnnotatableArtifactKind(kind: ArtifactKind, _viewMode: "rich" | "raw"): boolean {
  return (
    kind === "code" ||
    kind === "diff" ||
    kind === "json" ||
    kind === "markdown" ||
    kind === "csv" ||
    kind === "html" ||
    kind === "image" ||
    kind === "svg" ||
    kind === "pdf" ||
    kind === "video" ||
    kind === "audio"
  );
}

/** Build a deterministic heading slug for Markdown section anchors. */
export function slugifyMarkdownHeading(text: string): string {
  const slug = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]+/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "section";
}

function clampQuote(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw.replace(/\r\n?/g, "\n").trim();
  if (!cleaned) return undefined;
  return cleaned.length > MAX_ANCHOR_QUOTE_LENGTH
    ? cleaned.slice(0, MAX_ANCHOR_QUOTE_LENGTH).trimEnd()
    : cleaned;
}

function compactBadgeText(value: string | undefined, maxChars = 36): string {
  if (!value) return "";
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const chars = Array.from(clean);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join("").trimEnd()}…` : clean;
}

/** Format a localized compact label for an attachment annotation anchor badge. */
export function formatAnchorBadgeLabel(anchor: AttachmentAnnotationAnchor, zh: boolean): string {
  switch (anchor.kind) {
    case "lines":
      return anchor.start === anchor.end ? `L${anchor.start}` : `L${anchor.start}–${anchor.end}`;
    case "md-section":
      return `§ ${anchor.heading_title}`;
    case "csv-rows":
      return anchor.start === anchor.end
        ? `Row ${anchor.start}`
        : `Rows ${anchor.start}–${anchor.end}`;
    case "html-region":
      return zh ? "旧框选区域" : "Legacy region";
    case "html-dom": {
      const label = compactBadgeText(anchor.label, 34);
      if (label) return label;
      const quote = compactBadgeText(anchor.quote, 34);
      if (quote) return quote;
      return anchor.target_kind === "element"
        ? zh
          ? "页面元素"
          : "HTML element"
        : zh
          ? "页面文字"
          : "HTML text";
    }
    case "image-region":
      if (anchor.w > 0 && anchor.h > 0) {
        return zh ? "图片区域" : "Image region";
      }
      return zh ? "图片标点" : "Image pin";
    case "pdf-page":
      return zh ? `第 ${anchor.page} 页` : `p.${anchor.page}`;
    case "media-timestamp":
      return formatMediaTimestamp(anchor.time_sec);
  }
}

/** Return the optional quoted snippet carried on an anchor. */
export function anchorQuoteText(anchor: AttachmentAnnotationAnchor): string | undefined {
  if (
    anchor.kind === "lines" ||
    anchor.kind === "md-section" ||
    anchor.kind === "csv-rows" ||
    anchor.kind === "html-region" ||
    anchor.kind === "html-dom" ||
    anchor.kind === "image-region" ||
    anchor.kind === "pdf-page"
  ) {
    return anchor.quote?.trim() || undefined;
  }
  return undefined;
}

/** Numeric sort key ordering annotations by document/media position rather than raw message time. */
export function anchorSortKey(
  anchor: AttachmentAnnotationAnchor,
  headingOrder?: ReadonlyMap<string, number>,
): number {
  switch (anchor.kind) {
    case "lines":
      return anchor.start * 10000 + anchor.end;
    case "csv-rows":
      return anchor.start * 10000 + anchor.end;
    case "pdf-page":
      return anchor.page * 1000000 + (anchor.text_start ?? 0);
    case "media-timestamp":
      return Math.round(anchor.time_sec * 1000);
    case "html-region": {
      const ny = Math.round((anchor.y / Math.max(1, anchor.viewport_height)) * 1000);
      const nx = Math.round((anchor.x / Math.max(1, anchor.viewport_width)) * 1000);
      return ny * 10000 + nx;
    }
    case "html-dom":
      return typeof anchor.text_start === "number" ? anchor.text_start : Number.MAX_SAFE_INTEGER;
    case "image-region": {
      const ny = Math.round(anchor.y * 1000);
      const nx = Math.round(anchor.x * 1000);
      return ny * 10000 + nx;
    }
    case "md-section": {
      const idx = headingOrder?.get(anchor.heading_id);
      if (idx !== undefined) return idx * 1000000 + (anchor.text_start ?? 0);
      return typeof anchor.text_start === "number" ? anchor.text_start : Number.MAX_SAFE_INTEGER;
    }
  }
}

/** Sort expanded annotation entries by anchor location (falling back to creation timestamp). */
export function sortAnnotationEntries(
  entries: readonly AnnotationEntry[],
  headingOrder?: ReadonlyMap<string, number>,
): AnnotationEntry[] {
  return [...entries].sort((a, b) => {
    const keyA = anchorSortKey(a.anchor, headingOrder);
    const keyB = anchorSortKey(b.anchor, headingOrder);
    if (keyA !== keyB) return keyA - keyB;
    const ta = Date.parse(a.created_at ?? "");
    const tb = Date.parse(b.created_at ?? "");
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

/** Sort attachment annotations by anchor location (falling back to creation timestamp). */
export function sortAttachmentAnnotations(
  items: readonly Message[],
  headingOrder?: ReadonlyMap<string, number>,
): Message[] {
  return [...items].sort((a, b) => {
    const anchorA = a.attachment_annotation?.anchor ?? a.attachment_annotations?.[0]?.anchor;
    const anchorB = b.attachment_annotation?.anchor ?? b.attachment_annotations?.[0]?.anchor;
    if (anchorA && anchorB) {
      const keyA = anchorSortKey(anchorA, headingOrder);
      const keyB = anchorSortKey(anchorB, headingOrder);
      if (keyA !== keyB) return keyA - keyB;
    }
    const ta = Date.parse(a.created_at ?? "");
    const tb = Date.parse(b.created_at ?? "");
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
}

/** Check whether two anchors target the same visual spot (for grouping in-place comment cards). */
export function anchorsOverlapSpot(
  a: AttachmentAnnotationAnchor,
  b: AttachmentAnnotationAnchor,
): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "lines": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "lines" }>;
      return a.start <= bb.end && bb.start <= a.end;
    }
    case "csv-rows": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "csv-rows" }>;
      return a.start <= bb.end && bb.start <= a.end;
    }
    case "md-section": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "md-section" }>;
      if (a.heading_id !== bb.heading_id) return false;
      const qa = a.quote?.trim();
      const qb = bb.quote?.trim();
      if (qa && qb) {
        if (qa !== qb) return false;
        if (a.text_start !== undefined && bb.text_start !== undefined && a.text_end !== undefined && bb.text_end !== undefined) {
          return a.text_start === bb.text_start && a.text_end === bb.text_end;
        }
        if ((a.prefix || bb.prefix) && a.prefix !== bb.prefix) return false;
        if ((a.suffix || bb.suffix) && a.suffix !== bb.suffix) return false;
        return true;
      }
      return !qa && !qb;
    }
    case "pdf-page": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "pdf-page" }>;
      if (a.page !== bb.page) return false;
      const qa = a.quote?.trim();
      const qb = bb.quote?.trim();
      if (qa && qb) {
        if (qa !== qb) return false;
        if (a.text_start !== undefined && bb.text_start !== undefined && a.text_end !== undefined && bb.text_end !== undefined) {
          return a.text_start === bb.text_start && a.text_end === bb.text_end;
        }
        if ((a.prefix || bb.prefix) && a.prefix !== bb.prefix) return false;
        if ((a.suffix || bb.suffix) && a.suffix !== bb.suffix) return false;
        return true;
      }
      return !qa && !qb;
    }
    case "html-region": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "html-region" }>;
      return (
        Math.abs(a.x - bb.x) <= 6 &&
        Math.abs(a.y - bb.y) <= 6 &&
        Math.abs(a.w - bb.w) <= 6 &&
        Math.abs(a.h - bb.h) <= 6
      );
    }
    case "html-dom": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "html-dom" }>;
      if (a.target_kind !== bb.target_kind) return false;
      if (a.target_kind === "element") {
        if (a.css_selector && bb.css_selector) return a.css_selector === bb.css_selector;
        return (a.quote?.trim() ?? "") === (bb.quote?.trim() ?? "");
      }
      if ((a.quote?.trim() ?? "") !== (bb.quote?.trim() ?? "")) return false;
      if (a.text_start !== undefined && bb.text_start !== undefined && a.text_end !== undefined && bb.text_end !== undefined) {
        return a.text_start === bb.text_start && a.text_end === bb.text_end;
      }
      if ((a.prefix || bb.prefix) && a.prefix !== bb.prefix) return false;
      if ((a.suffix || bb.suffix) && a.suffix !== bb.suffix) return false;
      return true;
    }
    case "image-region": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "image-region" }>;
      return (
        Math.abs(a.x - bb.x) <= 0.015 &&
        Math.abs(a.y - bb.y) <= 0.015 &&
        Math.abs(a.w - bb.w) <= 0.015 &&
        Math.abs(a.h - bb.h) <= 0.015
      );
    }
    case "media-timestamp": {
      const bb = b as Extract<AttachmentAnnotationAnchor, { kind: "media-timestamp" }>;
      return Math.abs(a.time_sec - bb.time_sec) < 0.5;
    }
  }
}

function elementForNode(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
  return node.parentElement;
}

/** Capture a `lines` anchor from an active text selection inside a CodeLinesTable or DiffLinesTable. */
export function captureCodeLineAnchor(
  container: HTMLElement | null,
  selection: Selection | null,
): Extract<AttachmentAnnotationAnchor, { kind: "lines" }> | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (!startEl || !endEl || !container.contains(startEl) || !container.contains(endEl)) return null;

  const startRow = startEl.closest<HTMLElement>("tr[data-anchor-line]");
  const endRow = endEl.closest<HTMLElement>("tr[data-anchor-line]");
  if (!startRow || !endRow) return null;

  const a = Number.parseInt(startRow.dataset.anchorLine ?? "", 10);
  const b = Number.parseInt(endRow.dataset.anchorLine ?? "", 10);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < 1) return null;

  const quote = clampQuote(selection.toString());
  return {
    kind: "lines",
    start: Math.min(a, b),
    end: Math.max(a, b),
    ...(quote ? { quote } : {}),
  };
}

/** Capture a `csv-rows` anchor from an active text selection inside a CSV/TSV preview table. */
export function captureCsvRowAnchor(
  container: HTMLElement | null,
  selection: Selection | null,
): Extract<AttachmentAnnotationAnchor, { kind: "csv-rows" }> | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (!startEl || !endEl || !container.contains(startEl) || !container.contains(endEl)) return null;

  const startRow = startEl.closest<HTMLElement>("tr[data-anchor-row]");
  const endRow = endEl.closest<HTMLElement>("tr[data-anchor-row]");
  if (!startRow || !endRow) return null;

  const a = Number.parseInt(startRow.dataset.anchorRow ?? "", 10);
  const b = Number.parseInt(endRow.dataset.anchorRow ?? "", 10);
  if (!Number.isFinite(a) || !Number.isFinite(b) || a < 1 || b < 1) return null;

  const quote = clampQuote(selection.toString());
  return {
    kind: "csv-rows",
    start: Math.min(a, b),
    end: Math.max(a, b),
    ...(quote ? { quote } : {}),
  };
}

/** Capture a `md-section` anchor from an active text selection inside MarkdownArtifactView. */
export function captureMarkdownSectionAnchor(
  container: HTMLElement | null,
  selection: Selection | null,
  fallbackTitle: string,
): Extract<AttachmentAnnotationAnchor, { kind: "md-section" }> | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (!startEl || !endEl || !container.contains(startEl) || !container.contains(endEl)) return null;

  const mdRoot = startEl.closest<HTMLElement>('[data-anchor-md-root="true"]');
  if (!mdRoot || !mdRoot.contains(endEl)) return null;

  const quote = clampQuote(selection.toString());
  if (!quote) return null;

  // Walk headings in document order to find the last heading at or preceding the selection start.
  const headings = Array.from(mdRoot.querySelectorAll<HTMLElement>("[data-anchor-heading-id]"));
  let nearest: HTMLElement | null = startEl.closest<HTMLElement>("[data-anchor-heading-id]");
  if (!nearest) {
    for (const heading of headings) {
      const pos = heading.compareDocumentPosition(startEl);
      if (pos === 0 || (pos & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 || (pos & Node.DOCUMENT_POSITION_CONTAINED_BY) !== 0) {
        nearest = heading;
      } else {
        break;
      }
    }
  }

  const headingId = nearest?.dataset.anchorHeadingId || "document-top";
  const headingTitle = nearest?.dataset.anchorHeadingTitle || fallbackTitle;
  const ctx = captureTextSelectionContext(mdRoot, range);
  return {
    kind: "md-section",
    heading_id: headingId,
    heading_title: headingTitle,
    quote: ctx?.quote ?? quote,
    ...(ctx?.prefix ? { prefix: ctx.prefix } : {}),
    ...(ctx?.suffix ? { suffix: ctx.suffix } : {}),
    ...(ctx ? { text_start: ctx.text_start, text_end: ctx.text_end } : {}),
  };
}

/** Capture a `pdf-page` anchor from an active text selection inside PdfArtifactView's selectable TextLayer. */
export function capturePdfPageAnchor(
  container: HTMLElement | null,
  selection: Selection | null,
): Extract<AttachmentAnnotationAnchor, { kind: "pdf-page" }> | null {
  if (!container || !selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  const startEl = elementForNode(range.startContainer);
  const endEl = elementForNode(range.endContainer);
  if (!startEl || !endEl || !container.contains(startEl) || !container.contains(endEl)) return null;

  const startPage = startEl.closest<HTMLElement>("[data-pdf-page]");
  if (!startPage) return null;
  const page = Number.parseInt(startPage.dataset.pdfPage ?? "", 10);
  if (!Number.isFinite(page) || page < 1) return null;

  const quote = clampQuote(selection.toString());
  if (!quote) return null;
  const textLayer = startPage.querySelector<HTMLElement>(".artifact-pdf-text-layer") ?? startPage;
  const ctx = captureTextSelectionContext(textLayer, range);
  return {
    kind: "pdf-page",
    page,
    quote: ctx?.quote ?? quote,
    ...(ctx?.prefix ? { prefix: ctx.prefix } : {}),
    ...(ctx?.suffix ? { suffix: ctx.suffix } : {}),
    ...(ctx ? { text_start: ctx.text_start, text_end: ctx.text_end } : {}),
  };
}

export interface PersistentQuoteTarget {
  id: string;
  anchor: AttachmentAnnotationAnchor;
  quote: string;
  prefix?: string;
  suffix?: string;
  text_start?: number;
  text_end?: number;
  variant: "posted" | "draft" | "active-draft";
}

/**
 * Apply persistent clickable `<mark>` highlights for quoted passages inside a DOM subtree.
 *
 * Uses W3C context disambiguation (`prefix`/`suffix`/`text_start`/`text_end`) and per-text-node
 * reverse splitting so quotes crossing inline formatting tags or PDF `<span>` elements highlight
 * cleanly and unwrap losslessly before React reconciliation.
 */
export function applyPersistentTextHighlights(
  root: HTMLElement | null,
  targets: readonly PersistentQuoteTarget[],
  onClickTarget: (anchor: AttachmentAnnotationAnchor, rect: DOMRect) => void,
): () => void {
  if (!root || targets.length === 0 || typeof document === "undefined") {
    return () => {};
  }

  const mapped = targets
    .filter(target => target.quote.trim().length >= 1)
    .map(target => {
      const selector: TextAnchorSelector = {
        quote: target.quote.trim(),
        ...(target.prefix ? { prefix: target.prefix } : {}),
        ...(target.suffix ? { suffix: target.suffix } : {}),
        ...(target.text_start !== undefined ? { text_start: target.text_start } : {}),
        ...(target.text_end !== undefined ? { text_end: target.text_end } : {}),
      };
      return {
        id: target.id,
        selector,
        payload: target,
        priority: target.variant === "active-draft" ? 2 : target.variant === "draft" ? 1 : 0,
      };
    });

  return applyMultiNodeTextHighlights(root, mapped, (item) => {
    const target = item.payload;
    const mark = document.createElement("mark");
    mark.className = `artifact-doc-highlight artifact-doc-highlight--${target.variant}`;
    mark.dataset.artifactDocHighlight = target.variant;
    mark.dataset.artifactHighlightId = target.id;
    mark.dataset.testid = `artifact-doc-highlight-${target.variant}`;
    if (target.variant !== "active-draft") {
      mark.setAttribute("role", "button");
      mark.setAttribute("tabindex", "0");
      mark.addEventListener("click", (ev) => {
        ev.stopPropagation();
        onClickTarget(target.anchor, mark.getBoundingClientRect());
      });
      mark.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          onClickTarget(target.anchor, mark.getBoundingClientRect());
        }
      });
    }
    return mark;
  });
}

/** Scroll to and briefly flash an element inside the Artifact Panel. */
export function flashAnchorElements(elements: HTMLElement[]): void {
  if (elements.length === 0) return;
  elements[0]?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  for (const el of elements) {
    el.classList.remove("artifact-anchor--flash");
    // Force reflow so consecutive jumps to the same anchor replay the flash.
    void el.offsetWidth;
    el.classList.add("artifact-anchor--flash");
  }
  window.setTimeout(() => {
    for (const el of elements) {
      el.classList.remove("artifact-anchor--flash");
    }
  }, 1900);
}
