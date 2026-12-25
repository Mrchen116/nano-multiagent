import type {
  AttachmentAnnotationAnchor,
  AttachmentAnnotationBatchItem,
  AttachmentAnnotationRef,
} from '@nano/product-contracts';

function anchorQuote(anchor: AttachmentAnnotationAnchor | undefined): string {
  if (!anchor) return '';
  if ('quote' in anchor && typeof anchor.quote === 'string') {
    const clean = anchor.quote.replace(/\s+/g, ' ').trim();
    if (clean) return clean;
  }
  if (anchor.kind === 'html-dom' && typeof anchor.label === 'string') {
    return anchor.label.replace(/\s+/g, ' ').trim();
  }
  return '';
}

function clampCodePoints(text: string, maxChars: number): string {
  const chars = Array.from(text);
  if (chars.length <= maxChars) return text;
  return `${chars.slice(0, Math.max(1, maxChars - 1)).join('').trimEnd()}…`;
}

function parseAnnotationPayload(
  input:
    | string
    | AttachmentAnnotationRef
    | readonly AttachmentAnnotationBatchItem[]
    | null
    | undefined,
): AttachmentAnnotationRef | readonly AttachmentAnnotationBatchItem[] | null {
  if (!input) return null;
  if (typeof input === 'string') {
    try {
      const parsed = JSON.parse(input) as unknown;
      if (parsed && typeof parsed === 'object') {
        return parsed as AttachmentAnnotationRef | readonly AttachmentAnnotationBatchItem[];
      }
    } catch {
      return null;
    }
    return null;
  }
  return input;
}

/** Extract searchable plain text from a single or batched attachment annotation payload.
 *
 * Args:
 *   input: Raw `attachment_annotation_json` column string or parsed annotation object/array.
 *
 * Returns:
 *   Human-readable text combining file names, anchor quotes, and batch comments for FTS5,
 *   literal fallback matching, and search hit snippet extraction.
 */
export function extractAnnotationSearchText(
  input:
    | string
    | AttachmentAnnotationRef
    | readonly AttachmentAnnotationBatchItem[]
    | null
    | undefined,
): string {
  const parsed = parseAnnotationPayload(input);
  if (!parsed) return '';
  if (Array.isArray(parsed)) {
    const segments: string[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object') continue;
      const item = entry as AttachmentAnnotationBatchItem;
      const fileName = typeof item.file_name === 'string' ? item.file_name.trim() : '';
      const quote = anchorQuote(item.anchor);
      const comment = typeof item.comment === 'string' ? item.comment.replace(/\s+/g, ' ').trim() : '';
      const head = fileName ? `re: ${fileName}` : '';
      const body = [quote ? `"${quote}"` : '', comment].filter(Boolean).join(' ');
      const combined = [head, body].filter(Boolean).join(': ');
      if (combined) segments.push(combined);
    }
    return segments.join(' · ');
  }
  const single = parsed as AttachmentAnnotationRef;
  const fileName = typeof single.file_name === 'string' ? single.file_name.trim() : '';
  const quote = anchorQuote(single.anchor);
  return [fileName ? `re: ${fileName}` : '', quote ? `"${quote}"` : ''].filter(Boolean).join(': ');
}

/** Build a compact, permission-safe summary for an empty-body batched annotation message.
 *
 * Args:
 *   input: Raw `attachment_annotation_json` column string or parsed batch items array.
 *   maxChars: Maximum Unicode code-point length of the returned summary.
 *
 * Returns:
 *   Compact readable summary including file name, item count, and leading comment text,
 *   or empty string when the payload is not a non-empty batch annotation array.
 */
export function summarizeBatchAnnotations(
  input: string | readonly AttachmentAnnotationBatchItem[] | null | undefined,
  maxChars = 240,
): string {
  const parsed = parseAnnotationPayload(input);
  if (!Array.isArray(parsed) || parsed.length === 0) return '';
  const files: string[] = [];
  const comments: string[] = [];
  for (const entry of parsed) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as AttachmentAnnotationBatchItem;
    const fileName = typeof item.file_name === 'string' ? item.file_name.trim() : '';
    if (fileName && !files.includes(fileName)) files.push(fileName);
    const comment = typeof item.comment === 'string' ? item.comment.replace(/\s+/g, ' ').trim() : '';
    if (comment) comments.push(comment);
  }
  if (files.length === 0 && comments.length === 0) return '';
  const primaryFile = files[0] ?? 'attachment';
  const extraFiles = files.length > 1 ? ` +${files.length - 1}` : '';
  const countBadge = parsed.length > 1 ? ` (${parsed.length})` : '';
  const prefix = `re: ${primaryFile}${extraFiles}${countBadge}`;
  const joinedComments = comments.join(' · ');
  const raw = joinedComments ? `${prefix}: ${joinedComments}` : prefix;
  return clampCodePoints(raw, maxChars);
}
