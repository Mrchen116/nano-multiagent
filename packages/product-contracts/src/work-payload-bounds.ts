import type { WorkJournalEvent } from './work-events.js';

/** Shared storage & wire bounds for Edge-First Work projection (Node authoritative + IM Tier 2 skeleton). */
export const WORK_STORAGE_BOUNDS = {
  fieldMaxBytes: 32 * 1024,
  eventMaxBytes: 64 * 1024,
  inlineImageMaxBytes: 2 * 1024,
  skeletonItemMaxBytes: 4 * 1024,
  skeletonPreviewChars: 320,
  skeletonLabelChars: 120,
  nodeMaxTurnsPerAgent: 500,
  nodeMaxBytesPerAgent: 25 * 1024 * 1024,
  nodeJournalRetainMs: 3 * 24 * 60 * 60 * 1000,
  nodeRuntimeEventsTail: 200,
  imSkeletonMainTurns: 20,
  imSkeletonChildTurns: 5,
  imSkeletonMaxTurnsPerAgent: 30,
  imWorkEventsWindowMs: 3 * 24 * 60 * 60 * 1000,
  imWorkSyncReceiptsKeep: 200,
} as const;

const encoder = new TextEncoder();

export const utf8Bytes = (value: string): number => encoder.encode(value).byteLength;

/** Truncate a string to at most maxBytes UTF-8 bytes without splitting codepoints or surrogate pairs. */
export function truncateUtf8Bytes(
  value: string,
  maxBytes: number,
): { text: string; truncated: boolean; originalBytes: number } {
  const originalBytes = utf8Bytes(value);
  if (originalBytes <= maxBytes) {
    return { text: value, truncated: false, originalBytes };
  }
  if (maxBytes <= 0) {
    return { text: '', truncated: true, originalBytes };
  }
  let used = 0;
  let end = 0;
  for (let i = 0; i < value.length; ) {
    const cp = value.codePointAt(i)!;
    const charLen = cp > 0xffff ? 2 : 1;
    const byteLen = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
    if (used + byteLen > maxBytes) break;
    used += byteLen;
    end = i + charLen;
    i = end;
  }
  return { text: value.slice(0, end), truncated: true, originalBytes };
}

const DATA_IMAGE_RE = /data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)/gi;
const RAW_BASE64_RE = /^[A-Za-z0-9+/=\r\n]+$/;

function stripBase64DataUrlsInString(value: string, maxInlineBytes: number): { value: string; stripped: boolean } {
  if (!value.includes('data:image/') && !value.includes('data:IMAGE/')) {
    return { value, stripped: false };
  }
  let stripped = false;
  const replaced = value.replace(DATA_IMAGE_RE, (full, mime: string, b64: string) => {
    const rawLen = b64.replace(/\s+/g, '').length;
    const approxBytes = Math.floor((rawLen * 3) / 4);
    if (approxBytes <= maxInlineBytes) return full;
    stripped = true;
    return `[omitted ${mime} base64 image (~${approxBytes} bytes)]`;
  });
  return { value: replaced, stripped };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

interface BoundResult {
  value: unknown;
  truncated: boolean;
  strippedImage: boolean;
  maxOriginalBytes: number;
}

const PROTECTED_STRING_KEYS = new Set([
  'event_id', 'root_agent_id', 'session_id', 'turn_id', 'observed_at', 'type',
  'call_id', 'tool_call_id', 'tool_name', 'name', 'status', 'reason_code', 'reason', 'approval',
  'scope', 'parent_session_id', 'child_session_id', 'parent_tool_call_id', 'child_turn_id',
  'child_agent_id', 'workflow_run_id', 'runtime', 'runtime_display_name', 'retired_reason',
  'supersedes_session_id', 'maintenance_kind', 'maintenance_stage', 'origin', 'model', 'model_id',
  'started_at', 'finished_at', 'stop_reason', 'model_request_state', 'request_id',
  'message_id', 'role', 'source_kind', 'source_session_id', 'source_worker_id', 'target', 'submission_id',
  'review_id', 'run_id', 'command', 'worker_id', 'agent_id', 'delegation_kind', 'native_view', 'title',
]);

function boundValue(
  value: unknown,
  fieldMaxBytes: number,
  inlineImageMaxBytes: number,
  depth: number,
  keyName?: string,
): BoundResult {
  if (typeof value === 'string') {
    if (keyName && PROTECTED_STRING_KEYS.has(keyName) && utf8Bytes(value) <= fieldMaxBytes) {
      return { value, truncated: false, strippedImage: false, maxOriginalBytes: 0 };
    }
    const img = stripBase64DataUrlsInString(value, inlineImageMaxBytes);
    const current = img.value;
    if (
      keyName &&
      (keyName === 'data' || keyName === 'image_base64' || keyName === 'b64_json') &&
      current.length > inlineImageMaxBytes * 1.3 &&
      RAW_BASE64_RE.test(current.slice(0, 256))
    ) {
      const approxBytes = Math.floor((current.length * 3) / 4);
      return {
        value: `[omitted base64 binary (~${approxBytes} bytes)]`,
        truncated: true,
        strippedImage: true,
        maxOriginalBytes: approxBytes,
      };
    }
    const trunc = truncateUtf8Bytes(current, fieldMaxBytes);
    return {
      value: trunc.text,
      truncated: trunc.truncated,
      strippedImage: img.stripped,
      maxOriginalBytes: trunc.truncated ? trunc.originalBytes : 0,
    };
  }
  if (Array.isArray(value)) {
    if (depth > 8) {
      return { value: `[omitted nested array (${value.length} items)]`, truncated: true, strippedImage: false, maxOriginalBytes: 0 };
    }
    let truncated = false;
    let strippedImage = false;
    let maxOriginalBytes = 0;
    const out = value.map(item => {
      const r = boundValue(item, fieldMaxBytes, inlineImageMaxBytes, depth + 1);
      if (r.truncated) truncated = true;
      if (r.strippedImage) strippedImage = true;
      if (r.maxOriginalBytes > maxOriginalBytes) maxOriginalBytes = r.maxOriginalBytes;
      return r.value;
    });
    return { value: out, truncated, strippedImage, maxOriginalBytes };
  }
  if (isObject(value)) {
    // Strip structured base64 image blocks (e.g. Anthropic / OpenAI / MCP image content parts).
    const rawData =
      typeof value.data === 'string'
        ? value.data
        : isObject(value.source) && typeof value.source.data === 'string'
          ? value.source.data
          : undefined;
    const isImageBlock =
      value.type === 'image' ||
      value.type === 'image_url' ||
      (isObject(value.source) && value.source.type === 'base64');
    if (isImageBlock && rawData && rawData.length > inlineImageMaxBytes * 1.3) {
      const mime =
        (typeof value.mimeType === 'string' && value.mimeType) ||
        (typeof value.media_type === 'string' && value.media_type) ||
        (isObject(value.source) && typeof value.source.media_type === 'string' && value.source.media_type) ||
        'image/unknown';
      const approxBytes = Math.floor((rawData.length * 3) / 4);
      return {
        value: { type: 'image', omitted: 'image_data', mime, bytes: approxBytes },
        truncated: true,
        strippedImage: true,
        maxOriginalBytes: approxBytes,
      };
    }
    if (depth > 8) {
      return { value: { omitted: 'nested_object' }, truncated: true, strippedImage: false, maxOriginalBytes: 0 };
    }
    let truncated = false;
    let strippedImage = false;
    let maxOriginalBytes = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const r = boundValue(v, fieldMaxBytes, inlineImageMaxBytes, depth + 1, k);
      out[k] = r.value;
      if (r.truncated) truncated = true;
      if (r.strippedImage) strippedImage = true;
      if (r.maxOriginalBytes > maxOriginalBytes) maxOriginalBytes = r.maxOriginalBytes;
    }
    return { value: out, truncated, strippedImage, maxOriginalBytes };
  }
  return { value, truncated: false, strippedImage: false, maxOriginalBytes: 0 };
}

/** Structural events whose exact schema fields must never be stripped into skeletons. */
export const STRUCTURAL_WORK_EVENT_TYPES = new Set([
  'session_registered',
  'session_linked',
  'worker_state',
  'retry_summary',
  'turn_started',
  'turn_start',
  'turn_end',
  'run_completed',
  'run_failed',
  'run_cancelled',
  'model_selected',
  'permission_request',
  'permission_resolved',
  'message_sent',
  'inbox_read_committed',
  'inbox_wake_admitted',
  'tool_result_committed',
  'turn_input_committed',
  'run_heartbeat',
  'control_result',
  'cron_trigger',
  'cron_delivery',
  'self_evolution_review',
  'recording_degraded',
  'model_fallback',
  'work_redacted',
]);

/** Item kinds exempted from IM skeleton body stripping (small structured control/status records). */
export const EXEMPT_SKELETON_ITEM_KINDS = new Set([
  'permission',
  'control_result',
  'retry_summary',
  'cron_trigger',
  'cron_delivery',
  'recording_degraded',
  'model_fallback',
]);

/**
 * Bound a Work event before persisting to Node storage: strips inline base64 images (>2 KiB),
 * truncates large text fields to 32 KiB (UTF-8 safe), and caps total serialized event size to 64 KiB.
 */
export function boundWorkEventForStorage<T extends { type: string; payload: object }>(
  event: T,
  limits: {
    fieldMaxBytes?: number;
    eventMaxBytes?: number;
    inlineImageMaxBytes?: number;
  } = {},
): T {
  const fieldMaxBytes = limits.fieldMaxBytes ?? WORK_STORAGE_BOUNDS.fieldMaxBytes;
  const eventMaxBytes = limits.eventMaxBytes ?? WORK_STORAGE_BOUNDS.eventMaxBytes;
  const inlineImageMaxBytes = limits.inlineImageMaxBytes ?? WORK_STORAGE_BOUNDS.inlineImageMaxBytes;

  if (event.type === 'work_redacted') return event;

  const first = boundValue(event.payload, fieldMaxBytes, inlineImageMaxBytes, 0);
  let payload = first.value as Record<string, unknown>;
  let truncated = first.truncated;
  let maxOriginalBytes = first.maxOriginalBytes;

  if (truncated) {
    payload = { ...payload, truncated: true, ...(maxOriginalBytes > 0 ? { original_bytes: maxOriginalBytes } : {}) };
  }
  if (first.strippedImage) {
    payload = { ...payload, images_omitted: true };
  }

  let candidate: T = { ...event, payload };
  // Enforce total event ceiling by progressively tightening non-protected fields if needed.
  for (const tighter of [8 * 1024, 2 * 1024, 512]) {
    if (utf8Bytes(JSON.stringify(candidate)) <= eventMaxBytes) break;
    const tightened = boundValue(payload, Math.min(tighter, fieldMaxBytes), inlineImageMaxBytes, 0);
    payload = tightened.value as Record<string, unknown>;
    truncated = true;
    payload = { ...payload, truncated: true, ...(maxOriginalBytes > 0 ? { original_bytes: maxOriginalBytes } : {}) };
    candidate = { ...event, payload };
  }
  // Final safety valve for gigantic wide arrays/maps (keep required decodeWorkEvent fields intact).
  if (utf8Bytes(JSON.stringify(candidate)) > eventMaxBytes) {
    const slim: Record<string, unknown> = { truncated: true, ...(maxOriginalBytes > 0 ? { original_bytes: maxOriginalBytes } : {}) };
    for (const [k, v] of Object.entries(payload)) {
      if (PROTECTED_STRING_KEYS.has(k) || typeof v === 'number' || typeof v === 'boolean' || v === null) {
        slim[k] = v;
      } else if (k === 'usage' || k === 'trigger' || k === 'related_session_ids' || k === 'reason' || k === 'outcome') {
        slim[k] = v;
      } else if (k === 'permission_request' && isObject(v)) {
        slim[k] = boundValue(v, 512, inlineImageMaxBytes, 0).value;
      } else if (k === 'presentation' && isObject(v)) {
        slim[k] = boundValue(v, 512, inlineImageMaxBytes, 0).value;
      } else if (k === 'options' && Array.isArray(v)) {
        slim[k] = v.slice(0, 16).map(opt => (isObject(opt) ? boundValue(opt, 256, inlineImageMaxBytes, 0).value : opt));
      }
    }
    candidate = { ...event, payload: slim };
  }
  return candidate;
}

const previewString = (
  value: unknown,
  maxChars: number,
  maxBytes: number = Math.ceil(maxChars * 1.5),
): { text: string; stripped: boolean } => {
  if (typeof value !== 'string') return { text: '', stripped: false };
  let text = value;
  let stripped = false;
  if (text.length > maxChars) {
    let end = maxChars;
    // Never split a UTF-16 surrogate pair (e.g. emoji) at the slice boundary.
    if (end > 0) {
      const code = text.charCodeAt(end - 1);
      if (code >= 0xd800 && code <= 0xdbff) end -= 1;
    }
    text = text.slice(0, end);
    stripped = true;
  }
  const bounded = truncateUtf8Bytes(text, maxBytes);
  if (bounded.truncated) {
    text = bounded.text;
    stripped = true;
  }
  return { text, stripped };
};

const OPERATION_INPUT_KEYS = [
  'action', 'control', 'worker_id', 'agent', 'agent_id', 'target', 'to', 'label',
  'command', 'CommandLine', 'path', 'file_path', 'Path', 'query', 'toolSummary', 'description',
] as const;

const OPERATION_DETAIL_KEYS = [
  'child_session_id', 'delegation_kind', 'native_view', 'status', 'target', 'target_name',
  'conversation_title', 'chat_title', 'recipient_name', 'success', 'messageId', 'message_id',
  'output_file', 'session_id',
] as const;

function pickSkeletonInput(raw: unknown): { value: Record<string, unknown>; stripped: boolean } {
  if (!isObject(raw)) {
    if (raw === undefined || raw === null || raw === '') return { value: {}, stripped: false };
    return { value: {}, stripped: true };
  }
  const out: Record<string, unknown> = {};
  let stripped = false;
  for (const [k, v] of Object.entries(raw)) {
    if ((OPERATION_INPUT_KEYS as readonly string[]).includes(k)) {
      if (typeof v === 'string') {
        const p = previewString(v, WORK_STORAGE_BOUNDS.skeletonLabelChars);
        out[k] = p.text;
        if (p.stripped) stripped = true;
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        out[k] = v;
      } else {
        stripped = true;
      }
    } else {
      stripped = true;
    }
  }
  return { value: out, stripped };
}

function pickSkeletonDetail(raw: unknown): { value: Record<string, unknown> | undefined; stripped: boolean } {
  if (!isObject(raw)) {
    return { value: undefined, stripped: raw !== undefined && raw !== null };
  }
  const out: Record<string, unknown> = {};
  let stripped = false;
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'native_view' && isObject(v)) {
      out.native_view = {};
      if (Object.keys(v).length > 0) stripped = true;
    } else if ((OPERATION_DETAIL_KEYS as readonly string[]).includes(k)) {
      if (typeof v === 'string') {
        const p = previewString(v, WORK_STORAGE_BOUNDS.skeletonLabelChars);
        out[k] = p.text;
        if (p.stripped) stripped = true;
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        out[k] = v;
      } else {
        stripped = true;
      }
    } else if (k === 'error') {
      if (typeof v === 'string') {
        const p = previewString(v, WORK_STORAGE_BOUNDS.skeletonPreviewChars);
        out.error = p.text;
        if (p.stripped) stripped = true;
      } else if (isObject(v)) {
        const msg = typeof v.message === 'string' ? previewString(v.message, WORK_STORAGE_BOUNDS.skeletonPreviewChars) : undefined;
        out.error = { ...(typeof v.code === 'string' ? { code: v.code } : {}), ...(msg ? { message: msg.text } : {}) };
        stripped = true;
      } else if (typeof v === 'boolean') {
        out.error = v;
      }
    } else if (k === 'agent' && isObject(v) && typeof v.agent_id === 'string') {
      out.agent = { agent_id: v.agent_id };
      if (Object.keys(v).length > 1) stripped = true;
    } else if (k === 'urls' && isObject(v) && typeof v.settings === 'string') {
      out.urls = { settings: v.settings };
      if (Object.keys(v).length > 1) stripped = true;
    } else {
      stripped = true;
    }
  }
  return { value: Object.keys(out).length > 0 ? out : undefined, stripped };
}

/**
 * Slim a Work item payload for IM Tier 2 offline skeleton storage (<= 4 KiB).
 * Exempts structured control/permission/retry/cron kinds and preserves all operationEvidence fields.
 */
export function skeletonizeWorkItemPayload(
  kind: string,
  payload: Record<string, unknown>,
  maxBytes: number = WORK_STORAGE_BOUNDS.skeletonItemMaxBytes,
): { payload: Record<string, unknown>; stripped: boolean } {
  if (EXEMPT_SKELETON_ITEM_KINDS.has(kind)) {
    return { payload, stripped: false };
  }
  const serializedSize = utf8Bytes(JSON.stringify(payload));
  const alreadyStripped = payload.detail_stripped === true;

  if (kind === 'tool') {
    const out: Record<string, unknown> = {};
    let stripped = alreadyStripped;
    for (const k of ['id', 'call_id', 'tool_call_id', 'name', 'tool_name', 'status', 'duration_ms', 'approval', 'reason', 'reason_code', 'is_error', 'related_session_ids', 'emoji', 'truncated', 'original_bytes']) {
      if (payload[k] !== undefined) out[k] = payload[k];
    }
    if (typeof payload.label === 'string') {
      const p = previewString(payload.label, WORK_STORAGE_BOUNDS.skeletonLabelChars);
      out.label = p.text;
      if (p.stripped) stripped = true;
    }
    if (isObject(payload.presentation)) {
      const pres: Record<string, unknown> = {};
      for (const pk of ['summary', 'label', 'emoji'] as const) {
        if (typeof payload.presentation[pk] === 'string') {
          const p = previewString(payload.presentation[pk], WORK_STORAGE_BOUNDS.skeletonLabelChars);
          pres[pk] = p.text;
          if (p.stripped) stripped = true;
        }
      }
      if (payload.presentation.detail !== undefined) {
        const det = pickSkeletonDetail(payload.presentation.detail);
        if (det.value) pres.detail = det.value;
        if (det.stripped) stripped = true;
      }
      if (Object.keys(pres).length > 0) out.presentation = pres;
    }
    const rawInput = payload.input !== undefined ? payload.input : payload.arguments;
    if (rawInput !== undefined) {
      const inp = pickSkeletonInput(rawInput);
      out.input = inp.value;
      if (inp.stripped) stripped = true;
    }
    if (payload.output !== undefined) {
      if (typeof payload.output === 'string') {
        const p = previewString(payload.output, WORK_STORAGE_BOUNDS.skeletonPreviewChars);
        out.output = p.text;
        if (p.stripped) stripped = true;
      } else {
        const p = previewString(JSON.stringify(payload.output), WORK_STORAGE_BOUNDS.skeletonPreviewChars);
        out.output = p.text;
        stripped = true;
      }
    }
    if (typeof payload.summary === 'string') {
      const p = previewString(payload.summary, WORK_STORAGE_BOUNDS.skeletonPreviewChars);
      out.summary = p.text;
      if (p.stripped) stripped = true;
    }
    if (payload.detail !== undefined) {
      const det = pickSkeletonDetail(payload.detail);
      if (det.value) out.detail = det.value;
      if (det.stripped) stripped = true;
    }
    if (payload.error !== undefined) {
      const errText = typeof payload.error === 'string' ? payload.error : JSON.stringify(payload.error);
      const p = previewString(errText, WORK_STORAGE_BOUNDS.skeletonPreviewChars);
      out.error = p.text;
      if (p.stripped) stripped = true;
    }
    if (Array.isArray(payload.work_facts) && payload.work_facts.length > 0) {
      const compactFacts: Record<string, unknown>[] = [];
      for (const rawFact of payload.work_facts.slice(0, 8)) {
        if (!isObject(rawFact)) continue;
        const fact: Record<string, unknown> = {};
        for (const fk of ['type', 'call_id', 'tool_call_id', 'message_id', 'conversation_id', 'target', 'status', 'reason', 'source_session_id'] as const) {
          if (rawFact[fk] !== undefined) fact[fk] = rawFact[fk];
        }
        if (typeof rawFact.text === 'string') {
          const p = previewString(rawFact.text, WORK_STORAGE_BOUNDS.skeletonPreviewChars);
          fact.text = p.text;
          if (p.stripped) stripped = true;
        }
        if (Object.keys(fact).length > 0) compactFacts.push(fact);
      }
      if (payload.work_facts.length > 8) stripped = true;
      if (compactFacts.length > 0) out.work_facts = compactFacts;
    }
    if (stripped) out.detail_stripped = true;
    if (utf8Bytes(JSON.stringify(out)) <= maxBytes) {
      return { payload: out, stripped };
    }
    // Tight fallback if custom metadata pushed over 4 KiB.
    if (typeof out.output === 'string') out.output = out.output.slice(0, 120);
    out.detail_stripped = true;
    return { payload: out, stripped: true };
  }

  // message / reasoning / thinking / injection / draft / misc
  if (serializedSize <= maxBytes && !alreadyStripped) {
    // Still strip large >320-char reasoning_content / text / content so IM stays within Tier 2 budget.
    const textLen = typeof payload.text === 'string' ? payload.text.length : 0;
    const reasonLen = typeof payload.reasoning_content === 'string' ? payload.reasoning_content.length : 0;
    const contentLen = typeof payload.content === 'string' ? payload.content.length : 0;
    if (
      textLen <= WORK_STORAGE_BOUNDS.skeletonPreviewChars &&
      reasonLen <= WORK_STORAGE_BOUNDS.skeletonPreviewChars &&
      contentLen <= WORK_STORAGE_BOUNDS.skeletonPreviewChars &&
      serializedSize <= 1024
    ) {
      return { payload, stripped: false };
    }
  }

  const out: Record<string, unknown> = {};
  let stripped = alreadyStripped;
  for (const k of ['role', 'message_id', 'source_kind', 'source_session_id', 'source_worker_id', 'native_turn', 'status', 'target', 'call_id', 'truncated', 'original_bytes']) {
    if (payload[k] !== undefined) out[k] = payload[k];
  }
  for (const tk of ['text', 'content', 'delta', 'reasoning_content', 'summary'] as const) {
    if (typeof payload[tk] === 'string') {
      const p = previewString(payload[tk], WORK_STORAGE_BOUNDS.skeletonPreviewChars);
      out[tk] = p.text;
      if (p.stripped) stripped = true;
    }
  }
  if (Array.isArray(payload.background_returns)) {
    out.background_returns = [];
    if (payload.background_returns.length > 0) stripped = true;
  }
  if (stripped || serializedSize > maxBytes) {
    out.detail_stripped = true;
    stripped = true;
  }
  return { payload: out, stripped };
}

/**
 * Slim a WorkJournalEvent for wire upload when IM advertises `work_edge_relay: 1`.
 * Preserves all structural/index events verbatim and attaches `content_sha256` for idempotent retry matching.
 */
export function skeletonizeWorkEventForSync(
  event: WorkJournalEvent,
  contentSha256: string,
): WorkJournalEvent {
  if (STRUCTURAL_WORK_EVENT_TYPES.has(event.type)) {
    return { ...event, content_sha256: contentSha256 };
  }
  const kind =
    event.type === 'tool_start' || event.type === 'tool_end'
      ? 'tool'
      : event.type === 'message' || event.type === 'message_delta' || event.type === 'text_delta'
        ? 'message'
        : event.type;
  const slimmed = skeletonizeWorkItemPayload(kind, event.payload);
  // Restore any top-level WorkToolFields / WorkCommonFields needed by decodeWorkEvent.
  const payload: Record<string, unknown> = { ...slimmed.payload };
  if (event.payload.run_id !== undefined) payload.run_id = event.payload.run_id;
  if (event.type === 'tool_start' || event.type === 'tool_end') {
    if (event.payload.arguments !== undefined && payload.input !== undefined) {
      payload.arguments = payload.input;
    }
    if (event.payload.result !== undefined && payload.output === undefined) {
      const r = typeof event.payload.result === 'string'
        ? previewString(event.payload.result, WORK_STORAGE_BOUNDS.skeletonPreviewChars)
        : previewString(JSON.stringify(event.payload.result), WORK_STORAGE_BOUNDS.skeletonPreviewChars);
      payload.result = r.text;
      if (r.stripped) payload.detail_stripped = true;
    }
  }
  return {
    ...event,
    payload,
    content_sha256: contentSha256,
    skeleton: true,
  };
}
