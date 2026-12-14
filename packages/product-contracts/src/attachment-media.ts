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
  ['.webm', 'video/webm'],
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

/** Infer the type used by native IM uploads when no specific type was supplied. */
export function nativeAttachmentMimeType(extension: string): string {
  const suffix = extension.toLowerCase();
  if (suffix === '.svg') return 'image/svg+xml';
  if (suffix === '.patch' || suffix === '.diff') return 'text/plain';
  return commonTypes.get(suffix) ?? 'application/octet-stream';
}
