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

/** Infer the type used by native IM uploads when no specific type was supplied. */
export function nativeAttachmentMimeType(extension: string): string {
  const suffix = extension.toLowerCase();
  if (suffix === '.svg') return 'image/svg+xml';
  if (suffix === '.patch' || suffix === '.diff') return 'text/plain';
  return commonTypes.get(suffix) ?? 'application/octet-stream';
}
