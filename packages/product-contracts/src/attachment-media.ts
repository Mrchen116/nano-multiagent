/** File types inferred by both native IM transfers and external channel attachments. */
const commonTypes = new Map<string, string>([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.pdf', 'application/pdf'],
  ['.txt', 'text/plain'],
  ['.log', 'text/plain'],
  ['.md', 'text/markdown'],
  ['.markdown', 'text/markdown'],
  ['.json', 'application/json'],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
  ['.yaml', 'text/yaml'],
  ['.yml', 'text/yaml'],
  ['.xml', 'application/xml'],
  ['.html', 'text/html'],
  ['.htm', 'text/html'],
  ['.zip', 'application/zip'],
  ['.gz', 'application/gzip'],
  ['.tgz', 'application/gzip'],
  ['.tar', 'application/x-tar'],
  ['.py', 'text/plain'],
  ['.ts', 'text/plain'],
  ['.tsx', 'text/plain'],
  ['.js', 'text/javascript'],
  ['.mjs', 'text/javascript'],
  ['.sh', 'text/plain'],
  ['.sql', 'text/plain'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
  ['.mp3', 'audio/mpeg'],
  ['.wav', 'audio/wav'],
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
  ['.ogv', 'video/ogg'],
  ['.3gp', 'video/3gpp'],
  ['.mkv', 'video/x-matroska'],
  ['.avi', 'video/x-msvideo'],
]);

/** Look up a shared media type using a filename extension, including its leading dot. */
export function commonAttachmentMimeType(extension: string): string | undefined {
  return commonTypes.get(extension.toLowerCase());
}

/** Extensions never rendered inline as HTML attachments (stay download-only). */
export const DENIED_HTML_PREVIEW_EXTENSIONS = new Set(['svg', 'svgz', 'xhtml', 'mhtml']);

/** MIME types never rendered inline as HTML attachments (stay download-only). */
export const DENIED_HTML_PREVIEW_MIMES = new Set(['image/svg+xml', 'application/xhtml+xml']);

/** Return true when a non-image attachment is an HTML document eligible for sandboxed preview. */
export function isHtmlAttachment(fileName: string, contentType?: string | null): boolean {
  const mime = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const base = fileName.split('/').pop()?.split('\\').pop() ?? fileName;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
  if (DENIED_HTML_PREVIEW_EXTENSIONS.has(ext) || DENIED_HTML_PREVIEW_MIMES.has(mime)) return false;
  return mime === 'text/html' || ext === 'html' || ext === 'htm';
}

/** Canonical MIME types allowed for inline protected video streaming. */
export const PLAYABLE_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/ogg',
  'video/3gpp',
]);

/** Extensions allowed for inline protected video streaming (excludes .mkv/.avi download-only containers). */
export const PLAYABLE_VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mov', 'webm', 'ogv', '3gp']);

const DENIED_VIDEO_EXTENSIONS = new Set(['html', 'htm', 'svg', 'svgz', 'xhtml', 'mhtml']);
const DENIED_VIDEO_MIMES = new Set(['text/html', 'image/svg+xml', 'application/xhtml+xml']);

const VIDEO_EXT_TO_PLAYABLE_MIME: Readonly<Record<string, string>> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  ogv: 'video/ogg',
  '3gp': 'video/3gpp',
};

const VIDEO_MIME_ALIAS: Readonly<Record<string, string>> = {
  'video/mp4': 'video/mp4',
  'video/x-m4v': 'video/mp4',
  'video/quicktime': 'video/quicktime',
  'video/webm': 'video/webm',
  'video/ogg': 'video/ogg',
  'video/3gpp': 'video/3gpp',
};

function normalizedAttachmentExtension(fileName: string): string {
  const base = fileName.split('/').pop()?.split('\\').pop() ?? fileName;
  const dot = base.lastIndexOf('.');
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : '';
}

/** Resolve a canonical safe `video/*` MIME type when an attachment is eligible for inline playback.
 *
 * Args:
 *   fileName: Original attachment filename (used for extension checks and fallback).
 *   contentType: Optional MIME type header/metadata (may include parameters such as `; codecs=...`).
 *
 * Returns:
 *   Canonical whitelisted `video/*` MIME string when eligible for playback, or `null` otherwise.
 */
export function resolvePlayableVideoMime(fileName: string, contentType?: string | null): string | null {
  const mime = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  const ext = normalizedAttachmentExtension(fileName);
  if (DENIED_VIDEO_EXTENSIONS.has(ext) || DENIED_VIDEO_MIMES.has(mime)) return null;
  if (mime && mime !== 'application/octet-stream') {
    return Object.hasOwn(VIDEO_MIME_ALIAS, mime) ? VIDEO_MIME_ALIAS[mime]! : null;
  }
  return Object.hasOwn(VIDEO_EXT_TO_PLAYABLE_MIME, ext) ? VIDEO_EXT_TO_PLAYABLE_MIME[ext]! : null;
}

/** Return true when an attachment is a supported playable video across Web, Desktop, and iOS. */
export function isVideoAttachment(fileName: string, contentType?: string | null): boolean {
  return resolvePlayableVideoMime(fileName, contentType) !== null;
}

/** Maximum number of attachments permitted on a single chat message. */
export const MAX_MESSAGE_ATTACHMENTS = 5;

/** Maximum byte size permitted for a raster image attachment upload (10 MiB). */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** Maximum byte size permitted for a non-image file attachment upload (25 MiB). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Maximum concurrent attachment uploads permitted per owner across server and clients. */
export const MAX_CONCURRENT_ATTACHMENT_UPLOADS = 2;

/** Safe raster image MIME types eligible for inline preview and vision decoding. */
export const RASTER_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

const UPLOAD_MIME_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i;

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

/** Infer the type used by native IM uploads when no specific type was supplied. */
export function nativeAttachmentMimeType(extension: string): string {
  const suffix = extension.toLowerCase();
  if (suffix === '.svg') return 'image/svg+xml';
  if (suffix === '.patch' || suffix === '.diff') return 'text/plain';
  return commonTypes.get(suffix) ?? 'application/octet-stream';
}

/** Normalize an uploaded attachment's MIME type with extension fallback matching IM server rules.
 *
 * Args:
 *   fileName: Original attachment filename used when the declared MIME type is absent or generic.
 *   mimeType: Optional declared MIME type header or File.type value.
 * Returns:
 *   Normalized lowercase MIME type string.
 */
export function normalizeUploadedAttachmentMime(fileName: string, mimeType?: string | null): string {
  const declared = (mimeType ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
  const validDeclared = declared && UPLOAD_MIME_TYPE_RE.test(declared) ? declared : '';
  if (validDeclared && validDeclared !== 'application/octet-stream') return validDeclared;
  const ext = normalizedAttachmentExtension(fileName);
  return nativeAttachmentMimeType(ext ? `.${ext}` : '');
}

/** Resolve the authoritative upload byte limit for an attachment based on its normalized MIME type.
 *
 * Args:
 *   fileName: Attachment filename used for extension fallback when `mimeType` is missing or generic.
 *   mimeType: Optional declared MIME type (may include parameters such as `; charset=...`).
 * Returns:
 *   `MAX_IMAGE_BYTES` (10 MiB) for raster images, otherwise `MAX_FILE_BYTES` (25 MiB).
 */
export function resolveAttachmentUploadByteLimit(fileName: string, mimeType?: string | null): number {
  const normalized = normalizeUploadedAttachmentMime(fileName, mimeType);
  return RASTER_IMAGE_MIME_TYPES.has(normalized) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
}
