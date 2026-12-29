import type { PersonalDelegation } from './personal-agent.js';
import type { InteractionSnapshot, MessageInteractive } from './interactive-types.js';
import type { WorkerRuntime } from './worker-runtimes.js';
import type { TaskCardRef } from './task-graphs.js';
import type { ChatEventSourceProposal, ChatEventSourceServiceCard } from './event-sources.js';
import type { ChatCredentialRequest } from './credential-requests.js';
import { isVideoAttachment } from './attachment-media.js';
import { formatStickerForAgent, type MessageSticker } from './default-emojis.js';
export * from './thread-title.js';

/** Stable chat presentation fields; provider/tool-specific contents remain opaque. */
export interface ChatAttachment {url?: string; content_type?: string; file_name?: string; attachment_id?: string; local_path?: string; [field: string]: unknown}

/** Safe raster image MIME types eligible for inline preview and vision decoding. */
export const RASTER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/** Check whether a declared MIME type is a safe raster image (excludes SVG and other active/non-raster formats).
 *
 * Args:
 *   contentType: Raw or parameterized MIME string.
 * Returns:
 *   True only for PNG, JPEG, GIF, or WebP.
 */
export function isRasterImageMime(contentType: string | null | undefined): boolean {
  if (typeof contentType !== 'string') return false;
  const normalized = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
  return RASTER_IMAGE_MIME_TYPES.has(normalized);
}
export interface ChatToolCall {
  id: string;
  name?: string;
  status?: string;
  seq?: number;
  input?: unknown;
  output?: unknown;
  detail?: unknown;
  approval?: string;
  reason?: string;
  [field: string]: unknown;
}
export interface ChatPermission {
  agent_id?: string; node_id?: string; node_epoch?: number; lifecycle_revision?: number | null; run_id?: string;
  request_id?: string;
  call_id?: string;
  tool_name?: string;
  question?: string;
  action_kind?: string;
  action_title?: string;
  locations?: string[];
  reason_code?: string;
  request_reason?: string | null;
  decision_reason?: string | null;
  expires_at?: number;
  worker?: {
    workerId: string;
    label: string;
    runtime: string;
    runtime_display_name?: string;
    runtimeDisplayName?: string;
    isMainAgent?: boolean;
  };
  status?: string;
  decision?: string;
  decided_by?: string;
  reason?: string | null;
  options?: {id: string; label?: string; description?: string; [field: string]: unknown}[];
  tool_input?: unknown;
  [field: string]: unknown;
}
export type ChatProcessItem = import('zod').output<typeof import('./chat-codec.js').replyProcessItem>;
export interface ChatThinking {seq: number; text: string}
export interface ChatUsage {context_used?:number;context_window?:number;output?:number;total?:number;cache_read_tokens?:number;cache_total_input_tokens?:number;[metric:string]:unknown}
interface StreamCommon {
  node_id?: string;
  lifecycle_revision?: number | null;
  run_id?: string;
  session_id?: string;
  agent_id?: string;
  request_id?: string;
}
interface MessageStream extends StreamCommon {message_id: string; delivery_status?: string}
export interface ChatTurnStart extends StreamCommon {
  kind: 'turn_start'; agent_id: string; agent_user_id?: string; source_message_id?: string;
  conversation_id?: string; to_user_id?: string; thread_root_message_id?: string;
  shadow_message_id?: string; idempotency_key?: string;
  background_returns?: unknown[];
  external_reply?: string;
  reply_process_transition?: {predecessor_message_id?: string | null; run_id: string; include_handoff?: boolean; source_messages?: {message_id:string;sender:string;timestamp:string}[]};
}
export interface WorkerPermissionRequest extends StreamCommon {
  kind: 'worker_permission_request';
  agent_id: string;
  session_id: string;
  run_id: string;
  expires_at: number;
  worker: {workerId: string; label: string; runtime: Exclude<WorkerRuntime, 'dsh'>; runtime_display_name?: string};
  permission_request: ChatPermission & {
    request_id: string; call_id: string; tool_name: string; question: string; tool_input: Record<string, unknown>;
  };
}
export type ChatStreamFact = ChatTurnStart | WorkerPermissionRequest
  | (StreamCommon & {kind: 'run_terminal_reconcile'})
  | (MessageStream & {kind: 'message_delta'; delta_text?: string; idempotency_key?: string})
  | (Omit<MessageStream, 'delivery_status'> & {kind: 'message_completed'; execution_outcome?: 'completed'|'failed'|'cancelled'; execution_error?: 'network'|'auth'|'limit'|'other'; external_reply?: string | null; idempotency_key?: string; resolved_model?: string; delivery_status?: 'completed' | 'failed'; final_content?: string; attachments?: ChatAttachment[]; token_usage?: ChatUsage | null; elapsed_ms?: number | null; kernel_message_id?: string | null; pa_incident_ref?: unknown; external_delivery_status?: string})
  | (MessageStream & {kind: 'message_discarded'; reason?: string})
  | (MessageStream & {kind: 'thinking_segment'; text?: string; process_seq?: number})
  | (MessageStream & {kind: 'tool_call_upserted' | 'tool_call_completed'; tool_call: ChatToolCall; process_seq?: number})
  | (MessageStream & ChatPermission & {kind: 'permission_request'; run_id: string; permission_request?: ChatPermission})
  | (MessageStream & ChatPermission & {kind: 'permission_resolved'; permission_request?: ChatPermission})
  | (MessageStream & {kind: 'reply_process'; item: ChatProcessItem})
  | (MessageStream & {kind: 'run_heartbeat'; source?: string});
export interface ChatStreamReceipt {kind?: ChatStreamFact['kind']; run_id?: string; message_id?: string; conversation_id?: string}
export interface AgentPublication {
  reply_to_message_id?: string;
  in_thread_of?: string;
  node_id?: string;
  lifecycle_revision?: number | null;
  from_session_id: string;
  to: string;
  text: string;
  attachments?: ChatAttachment[];
  task_cards?: TaskCardRef[];
  background_returns?: unknown[];
  interactive?: unknown;
  pa_incident_ref?: unknown;
  internal_shadow_only?: boolean;
}
export interface ChatPublicationReceipt {
  conversation_id: string;
  message_id: string;
  target_kind: string;
  target_id: string;
  source_agent_id: string;
  recipient_status?: import('./agent-health.js').RecipientStatus;
  recipient_health_category?: import('./agent-health.js').AgentFailureCategory | null;
  unavailable_recipients?: import('./agent-health.js').UnavailableRecipient[];
}
export interface ChatActor {avatar_id?: string; type: string; id: string; display_name: string; user_id: string; is_stale: boolean | null; role?: 'personal'; avatar_variant?: number; avatar_version?: string | null}
export interface PaPrincipal { id: string; name: string }

export const MAX_REPLY_QUOTED_TEXT_LENGTH = 1200;
export const MAX_ANNOTATION_QUOTE_LENGTH = 400;
export const MAX_ANNOTATION_CONTEXT_LENGTH = 64;
export const MAX_ANNOTATION_SELECTOR_LENGTH = 600;
export const MAX_ANNOTATION_LABEL_LENGTH = 120;
export const MAX_ANNOTATION_TEXT_OFFSET = 50_000_000;
export const MAX_ANNOTATION_COMMENT_LENGTH = 4000;
export const MAX_ATTACHMENT_ANNOTATIONS_PER_MESSAGE = 50;
export const MAX_ANNOTATION_JSON_BYTES = 4096;

/** Closed 8-kind structured anchor location inside a chat attachment. */
export type AttachmentAnnotationAnchor =
  | { kind: 'lines'; start: number; end: number; quote?: string }
  | {
      kind: 'md-section';
      heading_id: string;
      heading_title: string;
      quote?: string;
      prefix?: string;
      suffix?: string;
      text_start?: number;
      text_end?: number;
    }
  | { kind: 'csv-rows'; start: number; end: number; quote?: string }
  | {
      kind: 'html-region';
      x: number;
      y: number;
      w: number;
      h: number;
      viewport_width: number;
      viewport_height: number;
      quote?: string;
    }
  | {
      kind: 'html-dom';
      target_kind: 'element' | 'text';
      css_selector?: string;
      quote?: string;
      prefix?: string;
      suffix?: string;
      text_start?: number;
      text_end?: number;
      label?: string;
      headings?: string[];
      region?: string;
    }
  | {
      kind: 'image-region';
      x: number;
      y: number;
      w: number;
      h: number;
      quote?: string;
    }
  | {
      kind: 'pdf-page';
      page: number;
      quote?: string;
      prefix?: string;
      suffix?: string;
      text_start?: number;
      text_end?: number;
    }
  | { kind: 'media-timestamp'; time_sec: number };

/** Client payload referencing an attachment on a message in the current conversation. */
export interface AttachmentAnnotationInput {
  attachment_message_id: string;
  attachment_url: string;
  anchor?: AttachmentAnnotationAnchor;
}

/** Server-validated and frozen attachment annotation reference stored on a thread reply. */
export interface AttachmentAnnotationRef extends AttachmentAnnotationInput {
  file_name: string;
  content_type?: string;
}

/** One anchored comment entry inside a batched multi-annotation review message (request shape). */
export interface AttachmentAnnotationBatchItemInput extends AttachmentAnnotationInput {
  comment: string;
}

/** Server-validated and frozen entry inside a batched multi-annotation review message. */
export interface AttachmentAnnotationBatchItem extends AttachmentAnnotationRef {
  comment: string;
}

/** Format a non-negative playback timestamp in seconds as `mm:ss` or `h:mm:ss`. */
export function formatMediaTimestamp(timeSec: number): string {
  const safe = Number.isFinite(timeSec) && timeSec >= 0 ? Math.floor(timeSec) : 0;
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function compactAnchorLabelText(value: string | undefined, maxChars = 48): string {
  if (!value) return '';
  // Normalize whitespace before stripping `\p{Cc}` so `\n`/`\t` become spaces instead of gluing words.
  const clean = value
    .replace(/\s+/g, ' ')
    .replace(AGENT_UNSEEN_CHARS_RE, '')
    .replace(/[\[\]`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  const chars = Array.from(clean);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('').trimEnd()}…` : clean;
}

/** Format a compact, human- and model-readable anchor label (e.g. `L12–18`, `§ Intro`, `Rows 3–5`, `01:23`). */
export function formatAttachmentAnnotationAnchorLabel(anchor: AttachmentAnnotationAnchor): string {
  switch (anchor.kind) {
    case 'lines':
      return anchor.start === anchor.end ? `L${anchor.start}` : `L${anchor.start}–${anchor.end}`;
    case 'md-section':
      return `§ ${anchor.heading_title}`;
    case 'csv-rows':
      return anchor.start === anchor.end ? `Row ${anchor.start}` : `Rows ${anchor.start}–${anchor.end}`;
    case 'html-region':
      return `Region (${Math.round(anchor.x)}, ${Math.round(anchor.y)}, ${Math.round(anchor.w)}×${Math.round(anchor.h)})`;
    case 'html-dom': {
      const label = compactAnchorLabelText(anchor.label, 48);
      if (label) return label;
      const quote = compactAnchorLabelText(anchor.quote, 48);
      if (quote) return quote;
      return anchor.target_kind === 'element' ? 'HTML element' : 'HTML text';
    }
    case 'image-region': {
      const px = Math.round(anchor.x * 100);
      const py = Math.round(anchor.y * 100);
      if (anchor.w > 0 && anchor.h > 0) {
        return `Image region (${px}%, ${py}%, ${Math.round(anchor.w * 100)}%×${Math.round(anchor.h * 100)}%)`;
      }
      return `Image pin (${px}%, ${py}%)`;
    }
    case 'pdf-page':
      return `p.${anchor.page}`;
    case 'media-timestamp':
      return formatMediaTimestamp(anchor.time_sec);
  }
}

const AGENT_SELECTOR_MAX_CHARS = 200;
const AGENT_HEADING_MAX_CHARS = 80;
const AGENT_HEADINGS_MAX_COUNT = 3;
const AGENT_REGION_MAX_CHARS = 80;
const AGENT_PART_SEPARATOR = ' · ';
const AGENT_HEADING_SEPARATOR = ' › ';
// Control, line/paragraph separator, and format/bidi characters (preserving ZWJ/ZWNJ for scripts/emoji).
const AGENT_UNSEEN_CHARS_RE = /[\p{Cc}\p{Zl}\p{Zp}]|(?![\u200C\u200D])\p{Cf}/gu;
const AGENT_AMBIGUOUS_PLACE_RE = new RegExp(`${AGENT_PART_SEPARATOR}|${AGENT_HEADING_SEPARATOR}|"|${AGENT_UNSEEN_CHARS_RE.source}`, 'u');
const AGENT_HTML_TAG_RE = /^([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=[#.\s:[]|$)/i;

function truncateChars(value: string, maxChars: number): string {
  const chars = Array.from(value);
  return chars.length > maxChars ? `${chars.slice(0, maxChars - 1).join('').trimEnd()}…` : value;
}

function escapeUnseenForAgent(value: string): string {
  return value.replace(AGENT_UNSEEN_CHARS_RE, char =>
    Array.from({ length: char.length }, (_, idx) => `\\u${char.charCodeAt(idx).toString(16).padStart(4, '0')}`).join(''),
  );
}

function quoteUntrustedAgentText(value: string): string {
  const singleLine = value.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  return escapeUnseenForAgent(JSON.stringify(singleLine));
}

function compactSelectorForAgent(css: string | undefined): string | undefined {
  if (!css) return undefined;
  const singleLine = css.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  if (!singleLine) return undefined;
  return truncateChars(singleLine, AGENT_SELECTOR_MAX_CHARS);
}

function sanitizeProjectedSingleLineForAgent(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const singleLine = value.replace(/\s+/g, ' ').trim();
  if (!singleLine) return undefined;
  return escapeUnseenForAgent(singleLine);
}

function sanitizeProjectedQuoteForAgent(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const normalized = value.replace(/\r\n?/g, '\n');
  const escaped = normalized
    .split('\n')
    .map(line => escapeUnseenForAgent(line.replace(/\t/g, ' ')))
    .join('\n')
    .trim();
  return escaped || undefined;
}

function cleanSectionContextItem(value: string | undefined, maxChars: number): string | undefined {
  if (!value) return undefined;
  const clean = value
    .replace(/\s+/g, ' ')
    .replace(AGENT_UNSEEN_CHARS_RE, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return undefined;
  return truncateChars(clean, maxChars).replaceAll(AGENT_HEADING_SEPARATOR, ' > ');
}

function cleanHeadingsForAgent(headings: readonly string[] | undefined): string[] | undefined {
  if (!headings?.length) return undefined;
  const out: string[] = [];
  for (const h of headings) {
    const cleaned = cleanSectionContextItem(h, AGENT_HEADING_MAX_CHARS);
    if (cleaned && !out.includes(cleaned)) out.push(cleaned);
    if (out.length >= AGENT_HEADINGS_MAX_COUNT) break;
  }
  return out.length > 0 ? out : undefined;
}

function extractHtmlTagName(value: string | undefined): string | null {
  if (!value) return null;
  const match = AGENT_HTML_TAG_RE.exec(value.trim());
  return match ? match[1]!.toLowerCase() : null;
}

function formatAttachmentQuoteLinesForAgent(quote: string, anchorKind?: AttachmentAnnotationAnchor['kind'], indent = '  '): string[] {
  const trimmed = quote.trim();
  if (!trimmed) return [];
  const sourceLabel =
    anchorKind === 'html-dom' || anchorKind === 'html-region'
      ? 'Page text (from the attachment, quoted):'
      : 'File text (from the attachment, quoted):';
  const lines = trimmed
    .split(/\r?\n/)
    .map(line => escapeUnseenForAgent(line.replace(/\t/g, ' ')).trim())
    .filter(Boolean);
  if (lines.length === 0) return [];
  return [`${indent}${sourceLabel}`, ...lines.map(line => `${indent}> ${line}`)];
}

/** Format a Raft-aligned structured location line (`Where`) for Agent consumption.
 *
 * Args:
 *   anchor: Validated attachment annotation anchor.
 *   options: Set `withSelector: false` for compact one-line notices/headers.
 *
 * Returns:
 *   Structured location string such as `element <div> · selector #pane > .bubble · in "Tab › Section"`.
 */
export function formatAttachmentAnnotationWhereForAgent(
  anchor: AttachmentAnnotationAnchor,
  options?: { withSelector?: boolean },
): string {
  if (anchor.kind !== 'html-dom') {
    return formatAttachmentAnnotationAnchorLabel(anchor);
  }
  const rawCss = anchor.css_selector?.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim() || undefined;
  const css = compactSelectorForAgent(rawCss);
  const lastStep = rawCss ? rawCss.split('>').pop()?.trim() : undefined;
  const parts: string[] = [];
  if (anchor.target_kind === 'element') {
    // Prefer the leaf CSS selector step over free-text label so prose labels never masquerade as HTML tags.
    const tag = extractHtmlTagName(lastStep) ?? extractHtmlTagName(anchor.label);
    parts.push(tag ? `element <${tag}>` : 'element');
  } else {
    const tag = extractHtmlTagName(lastStep);
    parts.push(tag ? `selected text in <${tag}>` : 'selected text');
  }
  if (css && options?.withSelector !== false) {
    const renderedCss = AGENT_AMBIGUOUS_PLACE_RE.test(css) ? quoteUntrustedAgentText(css) : css;
    parts.push(`selector ${renderedCss}`);
  }
  const headings = cleanHeadingsForAgent(anchor.headings);
  if (headings?.length) {
    parts.push(`in ${quoteUntrustedAgentText(headings.join(AGENT_HEADING_SEPARATOR))}`);
  }
  const region = cleanSectionContextItem(anchor.region, AGENT_REGION_MAX_CHARS);
  if (region) {
    parts.push(`region ${quoteUntrustedAgentText(region)}`);
  }
  return parts.join(AGENT_PART_SEPARATOR);
}

/** Strip frontend-only re-anchoring metadata from an attachment anchor before exposing it to models.
 *
 * Args:
 *   anchor: Validated attachment annotation anchor.
 *
 * Returns:
 *   Model-safe anchor retaining semantic location, bounded CSS selector (<=200 chars), section
 *   headings/region context, and excerpt while stripping W3C `prefix`/`suffix` and flat offsets.
 */
export function projectAttachmentAnnotationAnchorForAgent(
  anchor: AttachmentAnnotationAnchor,
): AttachmentAnnotationAnchor {
  switch (anchor.kind) {
    case 'html-dom': {
      const css = compactSelectorForAgent(sanitizeProjectedSingleLineForAgent(anchor.css_selector));
      const label = sanitizeProjectedSingleLineForAgent(anchor.label);
      const quote = sanitizeProjectedQuoteForAgent(anchor.quote);
      const headings = cleanHeadingsForAgent(anchor.headings);
      const region = cleanSectionContextItem(anchor.region, AGENT_REGION_MAX_CHARS);
      return {
        kind: 'html-dom',
        target_kind: anchor.target_kind,
        ...(css ? { css_selector: css } : {}),
        ...(label ? { label } : {}),
        ...(quote ? { quote } : {}),
        ...(headings ? { headings } : {}),
        ...(region ? { region } : {}),
      };
    }
    case 'md-section': {
      const quote = sanitizeProjectedQuoteForAgent(anchor.quote);
      return {
        kind: 'md-section',
        heading_id: anchor.heading_id,
        heading_title: anchor.heading_title,
        ...(quote ? { quote } : {}),
      };
    }
    case 'pdf-page': {
      const quote = sanitizeProjectedQuoteForAgent(anchor.quote);
      return {
        kind: 'pdf-page',
        page: anchor.page,
        ...(quote ? { quote } : {}),
      };
    }
    default:
      return anchor;
  }
}

/** Project a single or batched attachment annotation reference for model-visible JSON tool outputs.
 *
 * Args:
 *   ref: Attachment annotation reference or batch item.
 *
 * Returns:
 *   Shallow copy whose `anchor`, when present, has frontend-only re-anchoring fields removed.
 */
export function projectAttachmentAnnotationForAgent<T extends AttachmentAnnotationRef>(ref: T): T {
  if (!ref.anchor) return { ...ref };
  return {
    ...ref,
    anchor: projectAttachmentAnnotationAnchorForAgent(ref.anchor),
  };
}

/** Format an attachment annotation scope header and optional quoted excerpt for Agent consumption. */
export function formatAttachmentAnnotationForAgent(
  ref: AttachmentAnnotationRef,
  options?: { attachmentId?: string; includeQuote?: boolean },
): string {
  const attPart = options?.attachmentId ? ` (attachment_id=${options.attachmentId})` : '';
  if (options?.includeQuote === false) {
    const location = ref.anchor ? ` · ${formatAttachmentAnnotationAnchorLabel(ref.anchor)}` : '';
    return `[Attachment annotation on \`${ref.file_name}\`${location}${attPart}]`;
  }
  const quote = ref.anchor && 'quote' in ref.anchor ? ref.anchor.quote?.trim() : '';
  if (ref.anchor?.kind === 'html-dom') {
    const lines = [
      `[Attachment annotation on \`${ref.file_name}\`${attPart}]`,
      `  Where: ${formatAttachmentAnnotationWhereForAgent(ref.anchor, { withSelector: true })}`,
    ];
    if (quote) {
      lines.push(...formatAttachmentQuoteLinesForAgent(quote, ref.anchor.kind, '  '));
    }
    return lines.join('\n');
  }
  const location = ref.anchor ? ` · ${formatAttachmentAnnotationAnchorLabel(ref.anchor)}` : '';
  const header = `[Attachment annotation on \`${ref.file_name}\`${location}${attPart}]`;
  if (!quote) return header;
  return [header, ...formatAttachmentQuoteLinesForAgent(quote, ref.anchor?.kind, '  ')].join('\n');
}

/** Format a batched multi-annotation review message cleanly for Agent consumption. */
export function formatAttachmentAnnotationsBatchForAgent(
  items: readonly AttachmentAnnotationBatchItem[],
  options?: {
    attachmentIdForUrl?: (url: string) => string | undefined;
    includeQuote?: boolean;
  },
): string {
  if (items.length === 0) return '';
  const distinctUrls = new Set(items.map(item => normalizeAttachmentUrlPath(item.attachment_url)));
  const sameFile = distinctUrls.size === 1;
  const first = items[0]!;
  const singleAttId = sameFile ? options?.attachmentIdForUrl?.(first.attachment_url) : undefined;
  const attPart = singleAttId ? `, attachment_id=${singleAttId}` : '';

  if (options?.includeQuote === false) {
    const labels = items
      .map(item => {
        const loc = item.anchor ? formatAttachmentAnnotationAnchorLabel(item.anchor) : '';
        return sameFile ? (loc || item.file_name) : `${item.file_name}${loc ? ` · ${loc}` : ''}`;
      })
      .join(', ');
    const header = sameFile
      ? `[Attachment review on \`${first.file_name}\` (${items.length} annotations${attPart}): ${labels}]`
      : `[Attachment review (${items.length} annotations): ${labels}]`;
    return header;
  }

  const header = sameFile
    ? `[Attachment review on \`${first.file_name}\` (${items.length} annotations${attPart})]`
    : `[Attachment review (${items.length} annotations)]`;
  const lines: string[] = [header];
  items.forEach((item, idx) => {
    const loc = item.anchor
      ? item.anchor.kind === 'html-dom'
        ? formatAttachmentAnnotationWhereForAgent(item.anchor, { withSelector: true })
        : formatAttachmentAnnotationAnchorLabel(item.anchor)
      : '';
    const itemAttId = !sameFile ? options?.attachmentIdForUrl?.(item.attachment_url) : undefined;
    const filePrefix = sameFile ? '' : `\`${item.file_name}\`${loc ? ' · ' : ''}`;
    const idSuffix = itemAttId ? ` (attachment_id=${itemAttId})` : '';
    lines.push(`${idx + 1}. ${filePrefix}${loc || 'file'}${idSuffix}:`);
    const quote = item.anchor && 'quote' in item.anchor ? item.anchor.quote?.trim() : '';
    if (quote) {
      lines.push(...formatAttachmentQuoteLinesForAgent(quote, item.anchor?.kind, '   '));
    }
    lines.push(`   ${item.comment.trim()}`);
  });
  return lines.join('\n');
}

/** Normalize an attachment URL to its canonical pathname for stable equality checks. */
export function normalizeAttachmentUrlPath(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed, 'http://localhost').pathname;
  } catch {
    return trimmed.split(/[?#]/, 1)[0] ?? trimmed;
  }
}

/** Frozen original message; quoted text is conversation data, never instructions. */
export interface ChatReplyReference {
  message_id: string;
  sender: ChatActor;
  content: string;
  /** Optional user-selected partial excerpt from the original message. */
  quoted_text?: string;
  attachments: ChatAttachment[];
  sticker?: MessageSticker | null;
  interactive?: Pick<MessageInteractive, 'source' | 'supersedes_message_id' | 'superseded_by'>;
}

function quoteExcerpt(text: string): string {
  const maxExcerptLength = 1200;
  return text.length > maxExcerptLength
    ? `${text.slice(0, maxExcerptLength)}\n\n[Rest of original message omitted.]`
    : text;
}

export type RelayReply = ChatReplyReference & { sender: ChatActor & { represents?: PaPrincipal } };

/** Project the original message for model consumption inside its current chat.
 *
 * Args:
 *   reply: Original message snapshot resolved by IM.
 * Returns:
 *   Author, public text and card content, and the IM identity for exact lookup.
 */
export function projectChatReplyContext(reply: RelayReply) {
  const explicitQuote = reply.quoted_text?.trim();
  const isExcerpt = Boolean(explicitQuote);
  const text = quoteExcerpt(explicitQuote || reply.content);
  const stickerText = !isExcerpt && reply.sticker ? formatStickerForAgent(reply.sticker) : undefined;
  const attachmentNames = reply.attachments.map(attachment =>
    attachment.file_name || (
      isRasterImageMime(attachment.content_type)
        ? 'Image'
        : isVideoAttachment(attachment.file_name ?? '', attachment.content_type)
          ? 'Video'
          : 'File'
    ));
  return {
    message_id: reply.message_id,
    sender: { name: reply.sender.display_name, type: reply.sender.type,
      ...(reply.sender.represents ? { represents: reply.sender.represents } : {}) },
    ...(text ? { text } : {}),
    ...(isExcerpt ? { is_excerpt: true as const } : {}),
    ...(stickerText ? { sticker_text: stickerText } : {}),
    ...(reply.interactive ? { interactive: { ...reply.interactive, source: quoteExcerpt(reply.interactive.source) } } : {}),
    ...(attachmentNames.length ? { attachment_names: attachmentNames } : {}),
  };
}

/** The sender's view of one recipient's confirmed message progress. */
export const MESSAGE_RECEIPT_STATUSES = ['sent', 'received', 'read'] as const;
export type MessageReceiptStatus = (typeof MESSAGE_RECEIPT_STATUSES)[number];

export interface MessageReceipt {
  recipient?: ChatActor;
  recipient_id: string;
  display_name: string;
  status: MessageReceiptStatus;
}

export interface UnreadThreadSummary {
  root_message_id: string;
  unread_count: number;
  root_created_at: string;
  latest_reply_at: string;
  thread_title?: string;
}

export interface ChatMessage {
  id: string; conversation_id: string; sender_user_id: string; sender_type: string; lifecycle_revision: number | null;
  content: string; delivery_status: string; created_at: string; timezone: string | null; elapsed_ms: number | null; kernel_message_id: string | null;
  sticker?: MessageSticker | null;
  sender: ChatActor;
  work_record_deleted?: true;
  reply_to?: ChatReplyReference;
  attachment_annotation?: AttachmentAnnotationRef;
  attachment_annotations?: AttachmentAnnotationBatchItem[];
  thread_root_message_id?: string;
  thread?: {
    reply_count: number;
    unread_count?: number;
    title?: string;
    title_source?: import('./thread-title.js').ThreadTitleSource;
    recent_replies?: {id: string; sender_user_id: string; display_name: string; preview: string}[];
    latest_preview?: string;
    latest_at?: string;
    participants?: {id: string; display_name: string; actor?: ChatActor}[];
  };
  attachments: ChatAttachment[]; task_cards?: TaskCardRef[]; tool_calls: ChatToolCall[]; thinking: ChatThinking[]; background_returns: unknown[];
  reply_process: ChatProcessItem[]; permission_requests: ChatPermission[]; event_source_proposals?: ChatEventSourceProposal[]; event_source_service_card?: ChatEventSourceServiceCard | null; credential_requests?: ChatCredentialRequest[]; token_usage: ChatUsage | null;
  system_notice: unknown; interaction_reply: InteractionSnapshot | null; interactive?: MessageInteractive;
  update_wait?: 'updating' | 'recovery_required' | null;
  agent_wait?: import('./work-progress.js').AgentWait;
  agent_handling?: 'waiting' | 'accepted' | 'thinking';
  receipts_requested?: true;
  receipts?: MessageReceipt[];
  /** Sender-only echo of the client's ordinary-send Idempotency-Key for optimistic deduplication. */
  client_idempotency_key?: string;
  pa_agent_id?: string;
  delegation?: Pick<PersonalDelegation, 'agent_id' | 'authorized_by' | 'display_name' | 'label'>;
  /** Internal non-enumerable projection details, never copied into client JSON. */
  awaiting_permission_at?: string | null;
  sender_source_id?: string | null;
  caller_idempotency_key?: string | null;
}
/** Counts displayed by the collapsed process panel before its details are read. */
export interface ChatProcessSummary {
  tool_count: number;
  thinking_count: number;
  background_return_count: number;
  reply_process_counts: Partial<Record<'draft' | 'revalidation' | 'segment_handoff', number>>;
  has_running_tool: boolean;
  approval_allow_count: number;
  approval_deny_count: number;
}
export type ChatHistoryMessage = ChatMessage & { process_summary?: ChatProcessSummary };

export type ChatEvent =
  | {type: 'message.created'; data: ChatMessage & {message_id: string}}
  | {type: 'message.delta'; data: {delta: string; delta_text: string; offset?: number; idempotency_key?: string}}
  | {type: 'message.completed'; data: {content: string; token_usage: ChatUsage | null} | ChatMessage}
  | {type: 'message.discarded'; data: {message_id: string; reason?: string}}
  | {type: 'thinking.segment'; data: ChatThinking & {segment: ChatThinking}}
  | {type: 'tool_call.upserted' | 'tool_call.completed'; data: {tool_call: ChatToolCall}}
  | {type: 'permission.request' | 'permission.resolved'; data: ChatPermission & {permission_request: ChatPermission}}
  | {type: 'event_source.proposal.resolved'; data: {proposal: ChatEventSourceProposal; message_id: string; conversation_id: string}}
  | {type: 'event_source.service_card.updated'; data: {service_card: ChatEventSourceServiceCard; message_id: string; conversation_id: string}}
  | {type: 'reply_process.upserted'; data: {item: ChatProcessItem}}
  | {type: 'run.heartbeat'; data: {source?: string}};

/** Reduce an existing execution error to a fixed category without retaining its text. */
export function executionFailureCategory(error:unknown):'network'|'auth'|'limit'|'other' {
 const e=error as {code?:unknown;status?:unknown;message?:unknown}|undefined;
 const value=String(e?.code??e?.status??e?.message??(typeof error==='string'?error:'')).toLowerCase();
 if(/401|403|unauthor|auth|credential|api.key/.test(value))return 'auth';
 if(/429|quota|rate.limit|credit|insufficient|^limit$/.test(value))return 'limit';
 if(/timeout|network|econn|fetch.failed|connection|socket|dns/.test(value))return 'network';return 'other';
}
