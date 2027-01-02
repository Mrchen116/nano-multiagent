import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';
import type { PendingContextItem } from './event-ledger.js';

export const INBOX_MEDIA_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const INBOX_MEDIA_MAX_BYTES = 256 * 1024 * 1024;

export interface StagedInboxMedia {
  localPath: string;
  mediaType: string;
  byteSize: number;
  sha256: string;
  name?: string;
}

function extensionForMediaType(mediaType: string, fallbackName?: string): string {
  if (fallbackName) {
    const ext = extname(fallbackName);
    if (ext && /^\.[a-z0-9]{1,8}$/i.test(ext)) return ext.toLowerCase();
  }
  switch (mediaType.toLowerCase()) {
    case 'image/png':
      return '.png';
    case 'image/jpeg':
      return '.jpg';
    case 'image/webp':
      return '.webp';
    case 'image/gif':
      return '.gif';
    default:
      return '.bin';
  }
}

/**
 * Manage `<agentHome>/downloads/inbox/` inbound media staging with bounded LRU cleanup
 * (7-day TTL and 256 MiB per-agent cap), never removing files referenced by the active turn
 * or pending context buffer.
 */
export class InboxMediaStaging {
  readonly inboxDir: string;

  constructor(
    agentHome: string,
    private readonly ttlMs = INBOX_MEDIA_TTL_MS,
    private readonly maxBytes = INBOX_MEDIA_MAX_BYTES,
  ) {
    this.inboxDir = resolve(agentHome, 'downloads', 'inbox');
  }

  /** Save a base64-encoded image or binary attachment under `<agentHome>/downloads/inbox/`. */
  stageBase64(dataBase64: string, mediaType: string, name?: string): StagedInboxMedia {
    mkdirSync(this.inboxDir, { recursive: true });
    const raw = Buffer.from(dataBase64, 'base64');
    const sha256 = createHash('sha256').update(raw).digest('hex');
    const ext = extensionForMediaType(mediaType, name);
    const filename = `${Date.now()}-${sha256.slice(0, 12)}-${randomUUID().slice(0, 6)}${ext}`;
    const localPath = join(this.inboxDir, filename);
    writeFileSync(localPath, raw);
    return {
      localPath,
      mediaType,
      byteSize: raw.byteLength,
      sha256,
      ...(name ? { name } : {}),
    };
  }

  /**
   * Run bounded TTL + LRU cleanup over `<agentHome>/downloads/inbox/`, strictly skipping
   * paths present in `protectedPaths`.
   *
   * Args:
   *   protectedPaths: Absolute paths referenced by the active turn or PendingContextBuffer.
   *   nowMs: Current epoch timestamp in milliseconds.
   * Returns:
   *   Count of removed files and reclaimed bytes.
   */
  cleanup(protectedPaths: ReadonlySet<string> = new Set(), nowMs = Date.now()): { removed: number; freedBytes: number } {
    if (!existsSync(this.inboxDir)) return { removed: 0, freedBytes: 0 };
    const normalizeKey = (p: string) => (process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p));
    const normalizedProtected = new Set([...protectedPaths].map(normalizeKey));
    const entries: Array<{ path: string; size: number; mtimeMs: number; protected: boolean }> = [];
    for (const name of readdirSync(this.inboxDir)) {
      const full = resolve(this.inboxDir, name);
      try {
        const st = statSync(full);
        if (!st.isFile()) continue;
        entries.push({
          path: full,
          size: st.size,
          mtimeMs: st.mtimeMs,
          protected: normalizedProtected.has(normalizeKey(full)),
        });
      } catch {
        // Ignore vanished entries.
      }
    }

    let removed = 0;
    let freedBytes = 0;
    const survivors: typeof entries = [];

    // 1. TTL eviction (skip protected)
    for (const entry of entries) {
      if (!entry.protected && nowMs - entry.mtimeMs > this.ttlMs) {
        try {
          rmSync(entry.path, { force: true });
          removed++;
          freedBytes += entry.size;
          continue;
        } catch {
          // Keep if unlink failed.
        }
      }
      survivors.push(entry);
    }

    // 2. LRU cap eviction (oldest first, skip protected)
    let totalBytes = survivors.reduce((sum, item) => sum + item.size, 0);
    if (totalBytes > this.maxBytes) {
      survivors.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const entry of survivors) {
        if (totalBytes <= this.maxBytes) break;
        if (entry.protected) continue;
        try {
          rmSync(entry.path, { force: true });
          totalBytes -= entry.size;
          removed++;
          freedBytes += entry.size;
        } catch {
          // Ignore.
        }
      }
    }
    return { removed, freedBytes };
  }
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export interface RuntimeContextBuildInput {
  generatedAtIso: string;
  inputSource: string;
  interactive: boolean;
  isExternalEvent: boolean;
  pendingItems: readonly PendingContextItem[];
  stagedMedia?: readonly StagedInboxMedia[];
  handoffSnapshot?: { fromRuntime: string; toRuntime: string; scope: string; content: string } | null;
  memoryNotice?: string | null;
  extraNotes?: readonly string[];
}

/**
 * Render the structured `<nano-runtime-context>` envelope injected at turn boundaries for
 * external CLI main agents.
 *
 * Args:
 *   input: Current turn authority, buffered passive context, staged attachments, and optional handoff.
 * Returns:
 *   XML-framed context block string (empty string when nothing extra needs injection beyond authority).
 */
export function buildRuntimeContextXml(input: RuntimeContextBuildInput): string {
  const sections: string[] = [];
  sections.push(
    `  <turn_authority interactive="${input.interactive ? 'true' : 'false'}" external_event="${input.isExternalEvent ? 'true' : 'false'}" />`,
  );

  if (input.pendingItems.length > 0) {
    const lines = input.pendingItems.map(item => {
      const convAttr = item.conversationId ? ` conversation="${item.conversationId}"` : '';
      const summary = typeof item.payload.text === 'string'
        ? item.payload.text
        : JSON.stringify(item.payload);
      return `    <item id="${item.inputId}" kind="${item.kind}"${convAttr}>${summary}</item>`;
    });
    sections.push(`  <pending_context count="${input.pendingItems.length}">\n${lines.join('\n')}\n  </pending_context>`);
  }

  if (input.stagedMedia && input.stagedMedia.length > 0) {
    const lines = input.stagedMedia.map(
      m => `    <attachment media_type="${m.mediaType}" bytes="${m.byteSize}" local_path="${m.localPath}"${m.name ? ` name="${m.name}"` : ''} />`,
    );
    sections.push(`  <staged_media>\n${lines.join('\n')}\n  </staged_media>`);
  }

  if (input.memoryNotice) {
    sections.push(`  <memory_update>${input.memoryNotice}</memory_update>`);
  }

  if (input.handoffSnapshot) {
    sections.push(
      `  <handoff_snapshot from="${escapeAttribute(input.handoffSnapshot.fromRuntime)}" to="${escapeAttribute(input.handoffSnapshot.toRuntime)}" scope="${escapeAttribute(input.handoffSnapshot.scope)}">\n${input.handoffSnapshot.content}\n  </handoff_snapshot>`,
    );
  }

  if (input.extraNotes?.length) {
    for (const note of input.extraNotes) {
      sections.push(`  <notice>${note}</notice>`);
    }
  }

  return `<nano-runtime-context generated_at="${input.generatedAtIso}" input_source="${input.inputSource}">\n${sections.join('\n')}\n</nano-runtime-context>`;
}
