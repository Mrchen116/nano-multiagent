import { readRequest } from './worker-read-tool.js';
import type { WorkerRuntime } from '@nano/product-contracts';

export const MAX_HISTORY_ENTRIES = 400;
export const MAX_STORED_ENTRY_CHARS = 16_000;
export const SUMMARY_ACTIVITY_LIMIT = 5;
export const SUMMARY_ACTIVITY_CHARS = 120;
export const SUMMARY_PREVIEW_CHARS = 600;
export const LIST_DEFAULT_LIMIT = 10;
export const READ_MAX_LIMIT = 30;
export const READ_MESSAGES_DEFAULT_LIMIT = 10;
export const READ_ACTIVITY_DEFAULT_LIMIT = 12;
export const READ_MESSAGES_BUDGET_CHARS = 12_000;
export const READ_ACTIVITY_BUDGET_CHARS = 10_000;
export const READ_MESSAGES_ITEM_CAP = 2_400;
export const READ_ACTIVITY_ITEM_CAP = 1_200;
export const READ_SLICE_CHARS = 4_000;

export interface WorkerUsageSnapshot {
  turnCount: number;
  totalTokens?: number;
  tokensPartial?: boolean;
  model?: string;
}

export interface WorkerHistoryEntry {
  seq: number;
  redacted?: boolean;
  storageTruncated?: boolean;
  dedupeKey: string;
  time: number;
  kind: 'message' | 'tool' | 'system';
  role?: 'parent' | 'worker';
  via?: 'report';
  toolName?: string;
  callId?: string;
  status?: 'running' | 'ok' | 'error';
  summary?: string;
  text: string;
  durationMs?: number;
  reasonCode?: string;
}

export interface WorkerHistoryRecord {
  rootId: string;
  nextSeq: number;
  truncatedBefore?: number;
  entries: WorkerHistoryEntry[];
}

export interface TraceItem {
  item_id: string;
  seq: number;
  redacted?: boolean;
  storageTruncated?: boolean;
  time?: string;
  kind: 'message' | 'tool' | 'system';
  role?: 'parent' | 'worker';
  via?: 'report';
  tool_name?: string;
  status?: 'running' | 'ok' | 'error';
  summary?: string;
  text: string;
  duration_ms?: number;
  reason_code?: string;
  is_error?: boolean;
}

/** Runtime-neutral snapshots supplied only by the owning root's adapter. */
export interface InspectionWorker {
  workerId: string;
  rootId: string;
  label: string;
  runtime: WorkerRuntime;
  runtimeDisplayName?: string;
  state: 'starting' | 'running' | 'completed' | 'failed' | 'interrupted';
  requestedModel?: string;
  requestedReasoningEffort?: string;
  resolvedModel?: string;
  resolvedReasoningEffort?: string;
  createdAt?: number;
  updatedAt?: number;
  turnCount?: number;
  totalTokens?: number;
  tokensPartial?: boolean;
  latestReport?: string;
  latestError?: string;
  delegatedThreadTarget?: string;
  delegatedThreadShortTarget?: string;
  delegatedProgressSummary?: string;
  delegatedProgressUpdatedAt?: number;
}

export interface WorkerReadSource {
  listRecords(rootId: string): Promise<InspectionWorker[]>;
  getRecord(rootId: string, workerId: string): Promise<InspectionWorker | undefined>;
  getCliHistory(workerId: string): Promise<WorkerHistoryRecord | undefined>;
  redactTextForWorker?(workerId: string, text: string): string;
}

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;
const AUTH_HEADER_RE = /\b(Authorization\s*[:=]\s*(?:Bearer|Basic)\s+)([^\s'",;}{]+)/gi;
const BEARER_STANDALONE_RE = /\b(Bearer\s+)([A-Za-z0-9._~+/=-]{16,})/g;
const PROVIDER_TOKEN_RE =
  /\b(?:sk-ant-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|glpat-[A-Za-z0-9_-]{20,})\b/g;
const KV_SECRET_RE =
  /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|auth[_-]?token|secret[_-]?key|private[_-]?key|password|passwd|secret|token)\b(?:\\?["'])?\s*[:=]\s*(?:\\?["'])?)([^\s'",;}{`\\]{8,})/gi;
const URL_USERINFO_RE = /(https?:\/\/[^/\s:@]+:)([^/\s@]+)(@)/gi;
const URL_SENSITIVE_PARAM_RE =
  /([?&](?:api[_-]?key|access[_-]?token|token|secret|signature|sig|auth|key)=)([^&\s'"#]+)/gi;

/** Redact common credentials, tokens, private keys, and sensitive URL parameters. */
export function redactSecrets(input: string): { text: string; redacted: boolean } {
  if (!input) return { text: '', redacted: false };
  let redacted = false;
  const replace = (source: string, pattern: RegExp, replacement: string | ((...args: string[]) => string)): string =>
    source.replace(pattern, (...args) => {
      redacted = true;
      return typeof replacement === 'function'
        ? replacement(...(args as string[]))
        : replacement.replace(/\$(\d)/g, (_, index) => String(args[Number(index)] ?? ''));
    });

  let text = input;
  text = replace(text, PEM_PRIVATE_KEY_RE, '[REDACTED PRIVATE KEY]');
  text = replace(text, AUTH_HEADER_RE, '$1[REDACTED]');
  text = replace(text, BEARER_STANDALONE_RE, '$1[REDACTED]');
  text = replace(text, PROVIDER_TOKEN_RE, '[REDACTED]');
  text = replace(text, URL_USERINFO_RE, '$1[REDACTED]$3');
  text = replace(text, URL_SENSITIVE_PARAM_RE, '$1[REDACTED]');
  text = text.replace(KV_SECRET_RE, (match, prefix: string, value: string) => {
    if (value === '[REDACTED]' || value.startsWith('[REDACTED')) return match;
    redacted = true;
    return `${prefix}[REDACTED]`;
  });
  return { text, redacted };
}

/** Format a compact, uniform usage trailer shared by DSH and external CLI terminal wakes. */
export function formatWorkerUsage(usage: WorkerUsageSnapshot): string {
  const parts: string[] = [];
  if (usage.model) {
    parts.push(`model=${usage.model}`);
  }
  parts.push(`turns=${usage.turnCount}`);
  if (usage.totalTokens !== undefined) {
    parts.push(`tokens=${usage.totalTokens}${usage.tokensPartial ? ', partial' : ''}`);
  } else if (usage.tokensPartial) {
    parts.push('tokens=unavailable');
  }
  return `[Worker usage: ${parts.join(', ')}]`;
}

export function workerIsoTime(ms: number | undefined): string | undefined {
  return typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : undefined;
}

function stripImagesDeep(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/data:image\/[^\s,]+,[^\s\]\"']+/gi, '[image omitted]');
  }
  if (Array.isArray(value)) return value.map(stripImagesDeep);
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.type === 'image') {
      const name = typeof record.name === 'string' && record.name ? `: ${record.name}` : '';
      return `[image omitted${name}]`;
    }
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [
        key,
        key === 'data' && typeof record.mimeType === 'string' && record.mimeType.startsWith('image/')
          ? '[image omitted]'
          : stripImagesDeep(item),
      ]),
    );
  }
  return value;
}

/** Convert an arbitrary tool payload into bounded, image-free text for storage or projection. */
export function sanitizeWorkerValue(value: unknown, maxChars = MAX_STORED_ENTRY_CHARS): string {
  if (value === undefined || value === null) return '';
  const cleaned = stripImagesDeep(value);
  let text: string;
  if (typeof cleaned === 'string') {
    text = cleaned;
  } else {
    try {
      text = JSON.stringify(cleaned);
    } catch {
      text = String(cleaned);
    }
  }
  return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
}

/** Keep shell wrappers from consuming the entire preview of the operation. */
export function inspectionSummary(args: unknown, fallback?: string): string | undefined {
  const command = (args as { command?: unknown } | undefined)?.command;
  if (typeof command !== 'string') return fallback;
  const match = /^(?:"[^"]+"|'[^']+'|\S+)\s+(?:-\S+\s+)*(?:-command|-lc|-c|\/c)\s+(.+)$/is.exec(command);
  return match?.[1] ? singleLine(redactSecrets(match[1]).text) : fallback;
}

function singleLine(text: string, maxChars = SUMMARY_ACTIVITY_CHARS): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  return compact.length > maxChars ? `${compact.slice(0, maxChars - 1)}…` : compact;
}

function previewText(
  raw: string,
  maxChars = SUMMARY_PREVIEW_CHARS,
): { text: string; truncated: boolean; totalChars: number; redacted: boolean } {
  const { text: safe, redacted } = redactSecrets(raw.trim());
  const totalChars = safe.length;
  if (totalChars <= maxChars) return { text: safe, truncated: false, totalChars, redacted };
  return { text: `${safe.slice(0, maxChars)}…`, truncated: true, totalChars, redacted };
}

function encodeCursor(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function decodeCursor<T>(cursor: string): T {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as T;
  } catch {
    throw new Error('Invalid pagination cursor');
  }
}

function projectCliHistory(record: WorkerHistoryRecord | undefined): {
  items: TraceItem[];
  historyTruncated: boolean;
} {
  if (!record) return { items: [], historyTruncated: false };
  const items: TraceItem[] = record.entries.map((entry) => ({
    item_id: `cli:${entry.seq}`,
    seq: entry.seq,
    ...(entry.storageTruncated ? { storageTruncated: true } : {}),
    ...(entry.redacted ? { redacted: true } : {}),
    time: workerIsoTime(entry.time),
    kind: entry.kind,
    ...(entry.role ? { role: entry.role } : {}),
    ...(entry.via ? { via: entry.via } : {}),
    ...(entry.toolName ? { tool_name: entry.toolName } : {}),
    ...(entry.status ? { status: entry.status } : {}),
    ...(entry.summary ? { summary: entry.summary } : {}),
    text: entry.text,
    ...(entry.durationMs !== undefined ? { duration_ms: entry.durationMs } : {}),
    ...(entry.reasonCode ? { reason_code: entry.reasonCode } : {}),
    ...(entry.kind === 'system' &&
    (entry.status === 'error' ||
      Boolean(entry.reasonCode) ||
      /\b(error|failed|interrupted|denied|declined|aborted)\b/i.test(entry.text))
      ? { is_error: true }
      : {}),
  }));
  return { items, historyTruncated: Boolean(record.truncatedBefore && record.truncatedBefore > 0) };
}

/** Read-only cross-runtime inspector enforcing ownership, budgets, pagination, and redaction. */
export class WorkerInspection<Root extends { id: string }> {
  constructor(
    protected readonly workers: WorkerReadSource,
    private readonly assertRoot: (root: Root | undefined) => Root,
  ) {}

  /** Interpret the same public argument contract on DSH and MCP, including direct calls. */
  async execute(root: Root | undefined, args: unknown) {
    const input = readRequest.parse(args);
    if (input.action === 'list') return this.list(root, input);
    if (input.action === 'summary') return this.summary(root, input.worker_id);
    return this.read(root, {
      workerId: input.worker_id,
      itemId: input.item_id,
      textOffset: input.text_offset,
      view: input.view,
      cursor: input.cursor,
      limit: input.limit,
    });
  }

  private async loadOwned(root: Root, workerId: string): Promise<InspectionWorker> {
    const id = workerId.trim();
    if (!id) throw new Error('worker_id is required');
    const row = await this.workers.getRecord(root.id, id);
    if (!row || row.rootId !== root.id) {
      throw new Error('Worker not found or does not belong to this Global session');
    }
    return row;
  }

  protected async loadTrace(
    root: Root,
    row: InspectionWorker,
  ): Promise<{
    items: TraceItem[];
    usage?: WorkerUsageSnapshot;
    updatedAt?: number;
    historyTruncated: boolean;
  }> {
    const record = await this.workers.getCliHistory(row.workerId);
    if (record && record.rootId !== root.id) throw new Error('Worker history not found');
    return projectCliHistory(record);
  }

  /** List all first-level workers owned by this Global / PA root across all runtimes. */
  async list(
    root: Root | undefined,
    args: { status?: 'all' | 'active' | 'terminal'; cursor?: string; limit?: number } = {},
  ) {
    const owner = this.assertRoot(root);
    const status = args.status ?? 'all';
    const limit = Math.min(Math.max(args.limit ?? LIST_DEFAULT_LIMIT, 1), READ_MAX_LIMIT);
    const all = await this.workers.listRecords(owner.id);

    const matchesStatus = (state: InspectionWorker['state']) => {
      if (status === 'active') return state === 'starting' || state === 'running';
      if (status === 'terminal') return state === 'completed' || state === 'failed' || state === 'interrupted';
      return true;
    };

    const sorted = all
      .filter((row) => row.rootId === owner.id && matchesStatus(row.state))
      .sort((a, b) => {
        const uDiff = (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
        if (uDiff !== 0) return uDiff;
        const cDiff = (b.createdAt ?? 0) - (a.createdAt ?? 0);
        if (cDiff !== 0) return cDiff;
        return a.workerId.localeCompare(b.workerId);
      });

    let startIndex = 0;
    if (args.cursor) {
      const parsed = decodeCursor<{ updatedAt: number; createdAt: number; workerId: string }>(args.cursor);
      if (
        typeof parsed?.updatedAt !== 'number' ||
        typeof parsed?.createdAt !== 'number' ||
        typeof parsed?.workerId !== 'string'
      ) {
        throw new Error('Invalid list cursor');
      }
      startIndex = sorted.findIndex((row) => {
        const u = row.updatedAt ?? 0;
        const c = row.createdAt ?? 0;
        if (u !== parsed.updatedAt) return u < parsed.updatedAt;
        if (c !== parsed.createdAt) return c < parsed.createdAt;
        return row.workerId.localeCompare(parsed.workerId) > 0;
      });
      if (startIndex === -1) startIndex = sorted.length;
    }

    const slice = sorted.slice(startIndex, startIndex + limit);
    const hasMore = startIndex + limit < sorted.length;
    const last = slice.at(-1);

    const workers = slice.map((row) => ({
      worker_id: row.workerId,
      label: redactSecrets(row.label).text,
      runtime: row.runtime as WorkerRuntime,
      ...(row.runtimeDisplayName ? { runtime_display_name: row.runtimeDisplayName } : {}),
      ...(row.resolvedModel ?? row.requestedModel ? { model: row.resolvedModel ?? row.requestedModel } : {}),
      ...(row.resolvedReasoningEffort ?? row.requestedReasoningEffort
        ? { reasoning_effort: row.resolvedReasoningEffort ?? row.requestedReasoningEffort }
        : {}),
      state: row.state,
      turn_count: row.turnCount ?? 0,
      ...(row.totalTokens !== undefined ? { total_tokens: row.totalTokens } : {}),
      ...(row.tokensPartial ? { tokens_partial: true } : {}),
      ...(workerIsoTime(row.createdAt) ? { created_at: workerIsoTime(row.createdAt) } : {}),
      ...(workerIsoTime(row.updatedAt) ? { updated_at: workerIsoTime(row.updatedAt) } : {}),
      ...(row.delegatedThreadTarget
        ? {
            delegated_thread: {
              target: row.delegatedThreadShortTarget ?? row.delegatedThreadTarget,
              ...(row.delegatedProgressSummary ? { progress_summary: row.delegatedProgressSummary } : {}),
              ...(workerIsoTime(row.delegatedProgressUpdatedAt)
                ? { progress_updated_at: workerIsoTime(row.delegatedProgressUpdatedAt) }
                : {}),
            },
          }
        : {}),
    }));

    return {
      workers,
      ...(hasMore && last
        ? {
            next_cursor: encodeCursor({
              updatedAt: last.updatedAt ?? 0,
              createdAt: last.createdAt ?? 0,
              workerId: last.workerId,
            }),
          }
        : {}),
    };
  }

  /** Return a compact <= ~2 KB status overview without waking or interrupting the worker. */
  async summary(root: Root | undefined, workerId: string) {
    const owner = this.assertRoot(root);
    const row = await this.loadOwned(owner, workerId);
    const trace = await this.loadTrace(owner, row);

    const turnCount = trace.usage ? Math.max(trace.usage.turnCount, row.turnCount ?? 0) : (row.turnCount ?? 0);
    const totalTokens = trace.usage?.totalTokens ?? row.totalTokens;
    const tokensPartial = trace.usage ? trace.usage.tokensPartial : row.tokensPartial;
    const updatedAt = Math.max(row.updatedAt ?? 0, trace.updatedAt ?? 0) || undefined;

    const activityItems = trace.items.filter(
      (item) => item.kind === 'tool' || (item.kind === 'system' && item.is_error),
    );
    const redactWorker = (text: string) =>
      this.workers.redactTextForWorker ? this.workers.redactTextForWorker(row.workerId, text) : text;
    const recentActivity = activityItems.slice(-SUMMARY_ACTIVITY_LIMIT).map((item) => {
      const rawSummary = item.kind === 'tool' ? (item.summary || item.tool_name || 'tool') : item.text;
      const safe = redactSecrets(redactWorker(rawSummary)).text;
      return {
        ...(item.time ? { time: item.time } : {}),
        tool_name: item.kind === 'tool' ? (item.tool_name ?? 'tool') : 'system',
        status: item.kind === 'tool' ? (item.status ?? 'ok') : 'error',
        summary: singleLine(safe, SUMMARY_ACTIVITY_CHARS),
      };
    });

    const latestReportItem =
      trace.items.findLast((item) => item.kind === 'message' && item.role === 'worker' && item.via === 'report') ??
      trace.items.findLast((item) => item.kind === 'message' && item.role === 'worker');
    const latestErrorItem =
      trace.items.findLast((item) => item.kind === 'system' && item.is_error) ??
      trace.items.findLast((item) => item.kind === 'tool' && item.status === 'error');

    const reportText = latestReportItem?.text || row.latestReport;
    const reportFromItem = Boolean(latestReportItem?.text);
    const errorItemCandidate =
      row.state === 'failed' || row.state === 'interrupted'
        ? latestErrorItem
        : latestErrorItem?.kind === 'tool'
          ? undefined
          : latestErrorItem;
    const errorText = errorItemCandidate?.text || row.latestError;
    const errorFromItem = Boolean(errorItemCandidate?.text);

    const reportPreview = reportText ? previewText(redactWorker(reportText), SUMMARY_PREVIEW_CHARS) : undefined;
    const errorPreview = errorText ? previewText(redactWorker(errorText), SUMMARY_PREVIEW_CHARS) : undefined;

    return {
      worker_id: row.workerId,
      label: redactSecrets(row.label).text,
      runtime: row.runtime as WorkerRuntime,
      ...(row.runtimeDisplayName ? { runtime_display_name: row.runtimeDisplayName } : {}),
      ...(row.resolvedModel ?? row.requestedModel ? { model: row.resolvedModel ?? row.requestedModel } : {}),
      ...(row.resolvedReasoningEffort ?? row.requestedReasoningEffort
        ? { reasoning_effort: row.resolvedReasoningEffort ?? row.requestedReasoningEffort }
        : {}),
      state: row.state,
      turn_count: turnCount,
      ...(totalTokens !== undefined ? { total_tokens: totalTokens } : {}),
      ...(tokensPartial ? { tokens_partial: true } : {}),
      ...(workerIsoTime(row.createdAt) ? { created_at: workerIsoTime(row.createdAt) } : {}),
      ...(workerIsoTime(updatedAt) ? { updated_at: workerIsoTime(updatedAt) } : {}),
      ...(row.delegatedThreadTarget
        ? {
            delegated_thread: {
              target: row.delegatedThreadShortTarget ?? row.delegatedThreadTarget,
              ...(row.delegatedProgressSummary ? { progress_summary: row.delegatedProgressSummary } : {}),
              ...(workerIsoTime(row.delegatedProgressUpdatedAt)
                ? { progress_updated_at: workerIsoTime(row.delegatedProgressUpdatedAt) }
                : {}),
            },
          }
        : {}),
      recent_activity: recentActivity,
      ...(trace.historyTruncated ? { history_truncated: true } : {}),
      ...(reportPreview
        ? {
            latest_report: reportPreview.text,
            ...(reportFromItem && reportPreview.truncated
              ? {
                  latest_report_truncated: true,
                  latest_report_total_chars: reportPreview.totalChars,
                  latest_report_item_id: latestReportItem!.item_id,
                }
              : {}),
          }
        : {}),
      ...(errorPreview
        ? {
            latest_error: errorPreview.text,
            ...(errorFromItem && errorPreview.truncated
              ? {
                  latest_error_truncated: true,
                  latest_error_total_chars: errorPreview.totalChars,
                  latest_error_item_id: errorItemCandidate!.item_id,
                }
              : {}),
          }
        : {}),
    };
  }

  /** Read bounded messages/activity pages or continue one truncated item by item_id + text_offset. */
  async read(
    root: Root | undefined,
    args: {
      workerId: string;
      view?: 'messages' | 'activity';
      itemId?: string;
      textOffset?: number;
      cursor?: string;
      limit?: number;
    },
  ) {
    const owner = this.assertRoot(root);
    const row = await this.loadOwned(owner, args.workerId);
    const trace = await this.loadTrace(owner, row);
    const redactAll = (rawText: string): { text: string; redacted: boolean } => {
      const workerSafe = this.workers.redactTextForWorker
        ? this.workers.redactTextForWorker(row.workerId, rawText)
        : rawText;
      const result = redactSecrets(workerSafe);
      return { text: result.text, redacted: result.redacted || workerSafe !== rawText };
    };

    if (args.itemId !== undefined) {
      if (args.cursor !== undefined || args.limit !== undefined) {
        throw new Error('item_id cannot be combined with cursor or limit');
      }
      const target = trace.items.find((item) => item.item_id === args.itemId);
      if (!target) {
        throw new Error(`Item ${args.itemId} was not found in worker history`);
      }
      const offset = args.textOffset ?? 0;
      if (!Number.isInteger(offset) || offset < 0) {
        throw new Error('text_offset must be a non-negative integer');
      }
      const { text: safe, redacted } = redactAll(target.text);
      const totalChars = safe.length;
      const slice = safe.slice(offset, offset + READ_SLICE_CHARS);
      const nextOffset = offset + slice.length < totalChars ? offset + slice.length : undefined;

      return {
        worker_id: row.workerId,
        item_id: target.item_id,
        kind: target.kind,
        ...(target.role ? { role: target.role } : {}),
        ...(target.via ? { via: target.via } : {}),
        ...(target.tool_name ? { tool_name: target.tool_name } : {}),
        ...(target.status ? { status: target.status } : {}),
        ...(target.time ? { time: target.time } : {}),
        text: slice,
        text_offset: offset,
        ...(target.storageTruncated ? { storage_truncated: true } : {}),
        ...(nextOffset !== undefined ? { next_text_offset: nextOffset } : {}),
        total_chars: totalChars,
        ...(redacted || target.redacted ? { redacted: true } : {}),
      };
    }

    if (args.textOffset !== undefined) {
      throw new Error('text_offset requires item_id');
    }

    const view = args.view ?? 'messages';
    const limit = Math.min(
      Math.max(
        args.limit ?? (view === 'activity' ? READ_ACTIVITY_DEFAULT_LIMIT : READ_MESSAGES_DEFAULT_LIMIT),
        1,
      ),
      READ_MAX_LIMIT,
    );
    const budget = view === 'activity' ? READ_ACTIVITY_BUDGET_CHARS : READ_MESSAGES_BUDGET_CHARS;
    const itemCap = view === 'activity' ? READ_ACTIVITY_ITEM_CAP : READ_MESSAGES_ITEM_CAP;

    let beforeSeq = Number.POSITIVE_INFINITY;
    if (args.cursor) {
      const parsed = decodeCursor<{ before_seq: number; view: string }>(args.cursor);
      if (typeof parsed?.before_seq !== 'number' || parsed?.view !== view) {
        throw new Error('Invalid cursor for this view');
      }
      beforeSeq = parsed.before_seq;
    }

    const eligible = trace.items.filter(
      (item) =>
        item.seq < beforeSeq &&
        (view === 'activity' || item.kind === 'message' || item.kind === 'system'),
    );

    const selectedReversed: Record<string, unknown>[] = [];
    let usedChars = 0;
    let oldestSelectedSeq: number | undefined;

    for (let i = eligible.length - 1; i >= 0 && selectedReversed.length < limit; i--) {
      const raw = eligible[i]!;
      const { text: safeText, redacted: textRedacted } = redactAll(raw.text);
      const safeSummary = raw.summary ? redactAll(raw.summary) : undefined;
      const redacted = raw.redacted || textRedacted || Boolean(safeSummary?.redacted);
      const totalChars = safeText.length;
      const truncated = totalChars > itemCap;
      const shownText = truncated ? safeText.slice(0, itemCap) : safeText;
      const itemCost = shownText.length + (safeSummary?.text.length ?? 0) + 120;

      if (selectedReversed.length > 0 && usedChars + itemCost > budget) break;
      usedChars += itemCost;
      oldestSelectedSeq = raw.seq;

      selectedReversed.push({
        item_id: raw.item_id,
        seq: raw.seq,
        ...(raw.time ? { time: raw.time } : {}),
        kind: raw.kind,
        ...(raw.role ? { role: raw.role } : {}),
        ...(raw.via ? { via: raw.via } : {}),
        ...(raw.tool_name ? { tool_name: raw.tool_name } : {}),
        ...(raw.status ? { status: raw.status } : {}),
        ...(safeSummary ? { summary: singleLine(safeSummary.text, SUMMARY_ACTIVITY_CHARS) } : {}),
        text: shownText,
        ...(raw.storageTruncated ? { storage_truncated: true } : {}),
        ...(raw.duration_ms !== undefined ? { duration_ms: raw.duration_ms } : {}),
        ...(raw.reason_code ? { reason_code: raw.reason_code } : {}),
        ...(truncated ? { truncated: true, next_text_offset: itemCap, total_chars: totalChars } : {}),
        ...(redacted ? { redacted: true } : {}),
      });
    }

    const items = selectedReversed.reverse();
    const hasOlder = oldestSelectedSeq !== undefined && eligible.some((item) => item.seq < oldestSelectedSeq!);

    return {
      worker_id: row.workerId,
      label: redactSecrets(row.label).text,
      runtime: row.runtime as WorkerRuntime,
      ...(row.runtimeDisplayName ? { runtime_display_name: row.runtimeDisplayName } : {}),
      ...(row.resolvedModel ?? row.requestedModel ? { model: row.resolvedModel ?? row.requestedModel } : {}),
      ...(row.resolvedReasoningEffort ?? row.requestedReasoningEffort
        ? { reasoning_effort: row.resolvedReasoningEffort ?? row.requestedReasoningEffort }
        : {}),
      state: row.state,
      view,
      items,
      ...(hasOlder && oldestSelectedSeq !== undefined
        ? { next_cursor: encodeCursor({ before_seq: oldestSelectedSeq, view }) }
        : {}),
      ...(trace.historyTruncated ? { history_truncated: true } : {}),
    };
  }
}
