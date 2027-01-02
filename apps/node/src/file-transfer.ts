import { mediaHttp, setMediaDownloadAgent } from '@nano/product-contracts/im-media-http';
import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createWriteStream } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { once } from 'node:events';
import { basename, extname, isAbsolute, join, resolve, win32 } from 'node:path';
import { protectWindowsPrivateFile } from '@nano/cli-runtime';
import { isRasterImageMime, nativeAttachmentMimeType, type ChatAttachment } from '@nano/product-contracts';
import type { ImRequestOptions } from './im-http.js';
import { renameWithRetry } from './platform-io.js';

const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const TRANSFER_TIMEOUT_MS = 60_000;
const NATIVE_ATTACHMENT_URL_RE = /^\/im\/v1\/conversations\/([^/]+)\/(images|attachments)\/([\w-]+)$/;

interface UploadInput {
  agentId: string;
  conversationId: string;
  operationId: string;
  index: number;
  path: string;
  lifecycleRevision: number;
  signal: AbortSignal;
}

type ImRequest = (path: string, options?: ImRequestOptions) => Promise<unknown>;

function screenshotMimeType(name: string): string {
  if (/\.jpe?g$/i.test(name)) return 'image/jpeg';
  if (/\.webp$/i.test(name)) return 'image/webp';
  return 'image/png';
}

const WINDOWS_RESERVED_STEM_RE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const WINDOWS_DEVICE_PREFIX_RE = /^[\\/]{2}\.[\\/]/;
const WINDOWS_VERBATIM_PREFIX_RE = /^[\\/]{2}\?[\\/]/;
const WINDOWS_VERBATIM_DRIVE_RE = /^[\\/]{2}\?[\\/][a-zA-Z]:[\\/]/;
const WINDOWS_VERBATIM_UNC_RE = /^[\\/]{2}\?[\\/]UNC[\\/][^\\/]+[\\/]+([^\\/]+)/i;
const WINDOWS_UNC_SHARE_RE = /^[\\/]{2}[^\\/.?][^\\/]*[\\/]+([^\\/]+)/;

function checkWindowsCandidatePath(candidate: string): void {
  if (WINDOWS_DEVICE_PREFIX_RE.test(candidate)) {
    throw new Error('Windows device or named pipe paths are not allowed for local media');
  }
  const segments = candidate.split(/[\\/]+/).filter(Boolean);
  if (WINDOWS_VERBATIM_PREFIX_RE.test(candidate)) {
    // Reject dot-segment traversal inside verbatim prefixes (e.g. \\?\C:\..\pipe\x or \\?\UNC\host\share\..\pipe\x)
    // because Windows Node open() can resolve them into live named pipes or GLOBALROOT devices.
    if (segments.some(seg => seg === '.' || seg === '..')) {
      throw new Error('Windows device or named pipe paths are not allowed for local media');
    }
    const uncMatch = WINDOWS_VERBATIM_UNC_RE.exec(candidate);
    if (uncMatch) {
      const share = uncMatch[1]!.toLowerCase();
      if (share === 'pipe' || share === 'mailslot') {
        throw new Error('Windows device or named pipe paths are not allowed for local media');
      }
    } else if (!WINDOWS_VERBATIM_DRIVE_RE.test(candidate)) {
      throw new Error('Windows device or named pipe paths are not allowed for local media');
    }
  } else {
    const uncMatch = WINDOWS_UNC_SHARE_RE.exec(candidate);
    if (uncMatch) {
      const share = uncMatch[1]!.toLowerCase();
      if (share === 'pipe' || share === 'mailslot' || segments.some(seg => seg === '.' || seg === '..')) {
        throw new Error('Windows device or named pipe paths are not allowed for local media');
      }
    }
  }
  const leaf = segments.at(-1);
  if (leaf) {
    const stem = leaf.split('.')[0]?.replace(/[: ]+$/, '') ?? '';
    if (WINDOWS_RESERVED_STEM_RE.test(stem)) {
      throw new Error('Windows reserved device paths are not allowed for local media');
    }
  }
}

/** Reject Windows device, pipe, mailslot, and reserved DOS paths before calling open().
 *
 * On Windows Node.js, `O_NONBLOCK` is unavailable so opening a named pipe or reserved device
 * can block the libuv threadpool indefinitely before `fstat()` runs.
 *
 * Args:
 *   filePath: Candidate local file path.
 *   platform: Target platform (defaults to `process.platform`).
 */
export function assertSafeLocalMediaPath(
  filePath: string,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== 'win32') return;
  const trimmed = filePath.trim();
  checkWindowsCandidatePath(trimmed);
  const normalized = win32.normalize(trimmed);
  if (normalized !== trimmed) {
    checkWindowsCandidatePath(normalized);
  }
}

function sanitizeDownloadFilename(rawName: string): string {
  const leaf = basename(rawName.replace(/\\/g, '/').trim())
    .replace(/[\x00-\x1F\x7F<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!leaf) return 'attachment';
  const ext = extname(leaf).slice(0, 16).replace(/[. ]+$/, '');
  const rawStem = leaf.slice(0, leaf.length - ext.length).slice(0, 80).replace(/[. ]+$/, '') || 'attachment';
  const firstSegment = rawStem.split('.')[0] ?? rawStem;
  const stem = WINDOWS_RESERVED_STEM_RE.test(firstSegment) ? `_${rawStem}` : rawStem;
  return `${stem}${ext}`;
}

function filenameFromDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  const star = /filename\*=UTF-8''([^;\s]+)/i.exec(header);
  if (star?.[1]) {
    try { return decodeURIComponent(star[1]); } catch { /* Ignore malformed RFC 5987 encoding. */ }
  }
  const plain = /filename="([^"]+)"/i.exec(header);
  return plain?.[1] || undefined;
}

/** Upload one local file as an idempotent conversation-scoped IM attachment.
 *
 * Args:
 *   im: Authenticated node request helper for the IM media service.
 *   input: Publication identity, authorized absolute path, and upload ordinal.
 * Returns:
 *   The conversation-scoped attachment descriptor returned by IM.
 */
export function uploadAttachment(im: ImRequest, input: UploadInput): Promise<ChatAttachment> {
  return uploadLocalMedia(im, input, 'file', async () => {
    const name = basename(input.path);
    const mime = nativeAttachmentMimeType(extname(name));
    const limit = isRasterImageMime(mime) ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
    const bytes = await readLocalMedia(input.path, limit, 'file');
    return { name, mime, bytes };
  });
}

/** Recover an existing screenshot receipt before reading or uploading its original file.
 *
 * Args:
 *   im: Authenticated node request to the IM media service.
 *   input: Trusted publication identity, authorized local path, and upload ordinal.
 * Returns:
 *   The conversation-scoped attachment returned by IM.
 */
export function uploadScreenshot(im: ImRequest, input: UploadInput): Promise<ChatAttachment> {
  return uploadLocalMedia(im, input, 'screenshot', async () => {
    const bytes = await readLocalMedia(input.path, MAX_IMAGE_BYTES, 'screenshot');
    const name = basename(input.path);
    return { name, mime: screenshotMimeType(name), bytes };
  });
}

async function readLocalMedia(path: string, maxBytes: number, kind: 'file' | 'screenshot') {
  assertSafeLocalMediaPath(path);
  const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || !stat.size || stat.size > maxBytes) {
      if (kind === 'screenshot') throw new Error('Use a non-empty regular image file up to 10 MiB');
      throw new Error(`Use a non-empty regular file up to ${Math.round(maxBytes / (1024 * 1024))} MiB`);
    }
    const bytes = new Uint8Array(stat.size + 1);
    const { bytesRead } = await file.read(bytes);
    if (bytesRead !== stat.size) throw new Error(`The ${kind} changed while reading it`);
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

async function uploadLocalMedia(
  im: ImRequest,
  input: UploadInput,
  kind: 'file' | 'screenshot',
  read: () => Promise<{ name: string; mime: string; bytes: Uint8Array<ArrayBuffer> }>,
) {
  const screenshot = kind === 'screenshot';
  if (!isAbsolute(input.path)) {
    throw new Error(screenshot ? 'Use an absolute local image path' : 'Use an absolute local file path');
  }
  const params = { conversation_id: input.conversationId };
  const receiptOperation = screenshot ? mediaHttp.imageReceipt : mediaHttp.fileReceipt;
  const uploadOperation = screenshot ? mediaHttp.uploadImage : mediaHttp.uploadFile;
  const source = {agent_id:input.agentId, lifecycle_revision:input.lifecycleRevision};
  const key = screenshot ? `${input.operationId}:${input.index}` : `${input.operationId}:file:${input.index}`;
  const recover = async () => {
    const request = receiptOperation.request({params, query:{...source, upload_key:key}});
    return request.decode(await im(request.path, { ...request.init, signal:input.signal })).attachment ?? undefined;
  };
  const existing = await recover();
  if (existing) return existing;

  const { name, mime, bytes } = await read();
  const query = {...source, file_name:name, ...(screenshot ? {screenshot:'1'} : {file:'1'})};
  try {
    const request = uploadOperation.request({ params, query, body:bytes, contentType:mime, idempotencyKey:key });
    return request.decode(await im(request.path, { ...request.init, signal:input.signal, timeoutMs:TRANSFER_TIMEOUT_MS }));
  } catch (error) {
    if (input.signal.aborted) throw error;
    const receipt = await recover().catch(() => undefined);
    if (receipt) return receipt;
    throw error;
  }
}

const MIME_EXTENSION_MAP: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
  'text/tab-separated-values': '.tsv',
  'text/yaml': '.yaml',
  'application/yaml': '.yaml',
  'application/xml': '.xml',
  'text/xml': '.xml',
  'text/html': '.html',
  'application/zip': '.zip',
  'application/gzip': '.gz',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'video/mp4': '.mp4',
  'video/x-m4v': '.m4v',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
  'video/ogg': '.ogv',
  'video/3gpp': '.3gp',
  'video/x-matroska': '.mkv',
  'video/x-msvideo': '.avi',
};

function appendFallbackExtension(name: string, contentType: string): string {
  if (extname(name)) return name;
  const fallback = MIME_EXTENSION_MAP[contentType];
  return fallback ? `${name}${fallback}` : name;
}

export type ExternalAttachmentResolution =
  | { source: 'staged'; data: Buffer; mediaType: string; fileName?: string }
  | { source: 'mirrored'; canonicalUrl: string; mediaType: string; fileName?: string }
  | { data: Buffer; mediaType: string; fileName?: string };

async function openAuthorizedMediaResponse(
  config: {
    baseUrl: string;
    token: () => string;
    authorize?: () => Promise<AbortSignal>;
  },
  targetUrl: string,
  agentId: string,
  callerSignal?: AbortSignal,
  originError = 'Attachment must come from the authenticated IM media service',
): Promise<{ target: URL; response: Response }> {
  const base = new URL(config.baseUrl);
  base.protocol = base.protocol === 'wss:' ? 'https:' : base.protocol === 'ws:' ? 'http:' : base.protocol;
  const target = new URL(targetUrl, base);
  if (target.origin !== base.origin || !NATIVE_ATTACHMENT_URL_RE.test(target.pathname)) {
    throw new Error(originError);
  }
  setMediaDownloadAgent(target, agentId);
  const generation = await config.authorize?.();
  const signal = AbortSignal.any([
    AbortSignal.timeout(TRANSFER_TIMEOUT_MS),
    ...(callerSignal ? [callerSignal] : []),
    ...(generation ? [generation] : []),
  ]);
  const response = await fetchImHttp(target, {
    signal,
    ...(generation ? { redirect: 'error' } : {}),
    headers: { Authorization: `Bearer ${config.token()}` },
  });
  return { target, response };
}

/** Fetch an authorized native IM or external-channel image as a base64 payload for multimodal model input.
 *
 * Args:
 *   config: Authenticated IM base URL, token provider, optional LAN guard, and external staging resolver.
 *   input: Canonical IM or `external:` image URL, owning Agent ID, and optional cancellation signal.
 * Returns:
 *   Base64-encoded image bytes read from local pre-mirror staging or streamed from IM Server.
 */
export async function fetchAuthorizedImageBase64(config: {
  baseUrl: string;
  token: () => string;
  authorize?: () => Promise<AbortSignal>;
  resolveExternalAttachment?: (url: string, agentId: string) => ExternalAttachmentResolution;
}, input: {
  url: string;
  agentId: string;
  signal?: AbortSignal;
}): Promise<string> {
  let targetUrl = input.url;
  if (targetUrl.startsWith('external:')) {
    if (!config.resolveExternalAttachment) {
      throw new Error('Image must come from the authenticated IM media service');
    }
    const resolved = config.resolveExternalAttachment(targetUrl, input.agentId);
    if (!('source' in resolved) || resolved.source === 'staged') {
      if (resolved.data.byteLength > MAX_IMAGE_BYTES) {
        throw new Error('Image exceeds maximum downloadable size (10 MiB)');
      }
      return resolved.data.toString('base64');
    }
    targetUrl = resolved.canonicalUrl;
  }

  const { response } = await openAuthorizedMediaResponse(
    config,
    targetUrl,
    input.agentId,
    input.signal,
    'Image must come from the authenticated IM media service',
  );
  if (!response.ok || !response.body) {
    throw new Error(`Image download failed: ${response.status}`);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      size += bytes.length;
      if (size > MAX_IMAGE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('Image exceeds maximum downloadable size (10 MiB)');
      }
      chunks.push(bytes);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString('base64');
}

/** Stream-download one authorized native IM or external-channel attachment into the Agent's managed download folder.
 *
 * Args:
 *   config: Authenticated IM base URL, token provider, node home fallback, and external staging resolver.
 *   input: Short attachment reference, resolved canonical IM or `external:` URL, and Agent workspace context.
 * Returns:
 *   Saved local path and verified transfer metadata.
 */
export async function downloadAttachment(config: {
  baseUrl: string;
  token: () => string;
  authorize?: () => Promise<AbortSignal>;
  nodeHome: string;
  resolveExternalAttachment?: (url: string, agentId: string) => ExternalAttachmentResolution;
}, input: {
  agentId: string;
  attachmentId: string;
  url: string;
  fileName?: string;
  workspace?: string;
  signal: AbortSignal;
}): Promise<{
  attachment_id: string;
  local_path: string;
  file_name: string;
  content_type: string;
  byte_size: number;
  sha256: string;
}> {
  async function downloadDestination(rawName: string, contentType: string) {
    const safeName = appendFallbackExtension(sanitizeDownloadFilename(rawName), contentType);
    const safeId = input.attachmentId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) throw new Error('Invalid attachment_id');

    const destDir = resolve(input.workspace ? join(input.workspace, '.nano-downloads') : join(config.nodeHome, 'downloads', input.agentId));
    await mkdir(destDir, { recursive: true });
    const destination = resolve(destDir, `${safeId}-${safeName}`);
    if (!destination.startsWith(`${destDir}/`) && !destination.startsWith(`${destDir}\\`)) {
      throw new Error('Attachment download path escapes managed download directory');
    }
    return { safeName, safeId, destDir, destination };
  }

  let targetUrl = input.url;
  let fallbackFileName = input.fileName;

  if (targetUrl.startsWith('external:')) {
    if (!config.resolveExternalAttachment) {
      throw new Error('Only native Crewden IM attachments can be downloaded with download_attachment');
    }
    const resolved = config.resolveExternalAttachment(targetUrl, input.agentId);
    if ('source' in resolved && resolved.source === 'mirrored') {
      targetUrl = resolved.canonicalUrl;
      fallbackFileName = input.fileName ?? resolved.fileName;
    } else {
      if (resolved.data.byteLength > MAX_FILE_BYTES) {
        throw new Error('Attachment exceeds maximum downloadable size (25 MiB)');
      }
      const contentType = (resolved.mediaType || 'application/octet-stream').split(';')[0]!.trim().toLowerCase() || 'application/octet-stream';
      const rawName = resolved.fileName ?? input.fileName ?? 'attachment';
      const { safeName, safeId, destDir, destination } = await downloadDestination(rawName, contentType);
      const sha256 = createHash('sha256').update(resolved.data).digest('hex');
      const temporary = join(destDir, `.${safeId}-${randomUUID()}.tmp`);
      const handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      let writeHandle: typeof handle | undefined = handle;
      let committed = false;
      try {
        if (process.platform === 'win32') {
          await handle.close();
          writeHandle = undefined;
          await protectWindowsPrivateFile(temporary);
          writeHandle = await open(temporary, 'r+');
        }
        await writeHandle.writeFile(resolved.data);
        await writeHandle.close();
        writeHandle = undefined;
        await renameWithRetry(temporary, destination);
        committed = true;
        return {
          attachment_id: input.attachmentId,
          local_path: destination,
          file_name: safeName,
          content_type: contentType,
          byte_size: resolved.data.byteLength,
          sha256,
        };
      } finally {
        if (!committed) {
          await writeHandle?.close().catch(() => {});
          await rm(temporary, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
        }
      }
    }
  }

  if (!NATIVE_ATTACHMENT_URL_RE.test(targetUrl)) {
    throw new Error('Only native Crewden IM attachments can be downloaded with download_attachment');
  }
  const { target, response } = await openAuthorizedMediaResponse(config, targetUrl, input.agentId, input.signal);
  if (!response.ok || !response.body) {
    const error = await response.json().catch(() => undefined) as { detail?: unknown; message?: unknown } | undefined;
    const detail = error?.detail ?? error?.message;
    throw new Error(`Attachment download failed (${response.status})${typeof detail === 'string' ? `: ${detail}` : ''}`);
  }

  const contentType = (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase() || 'application/octet-stream';
  const rawName = filenameFromDisposition(response.headers.get('content-disposition')) ?? fallbackFileName ?? basename(target.pathname);
  const { safeName, safeId, destDir, destination } = await downloadDestination(rawName, contentType);
  const temporary = join(destDir, `.${safeId}-${randomUUID()}.tmp`);
  if (process.platform === 'win32') {
    try {
      const created = await open(temporary, 'wx', 0o600);
      await created.close();
      await protectWindowsPrivateFile(temporary);
    } catch (error) {
      await rm(temporary, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
      throw error;
    }
  }
  const output = process.platform === 'win32'
    ? createWriteStream(temporary, { flags: 'r+' })
    : createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
  // Attach a persistent error handler immediately so async disk failures never crash Node.
  let writeError: Error | null = null;
  let rejectWrite!: (error: Error) => void;
  const writeFailed = new Promise<never>((_resolve, reject) => { rejectWrite = reject; });
  writeFailed.catch(() => {});
  output.on('error', (error: Error) => {
    if (!writeError) {
      writeError = error;
      rejectWrite(error);
    }
  });
  const closedPromise = new Promise<void>((resolveClose) => {
    if (output.closed) resolveClose();
    else output.once('close', () => resolveClose());
  });
  const hash = createHash('sha256');
  let size = 0;
  let committed = false;
  try {
    const reader = response.body.getReader();
    try {
      while (true) {
        if (writeError) throw writeError;
        const { done, value } = await Promise.race([reader.read(), writeFailed]);
        if (done) break;
        if (writeError) throw writeError;
        const bytes = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
        size += bytes.length;
        if (size > MAX_FILE_BYTES) {
          await reader.cancel().catch(() => {});
          throw new Error('Attachment exceeds maximum downloadable size (25 MiB)');
        }
        hash.update(bytes);
        if (!output.write(bytes)) {
          await Promise.race([once(output, 'drain'), writeFailed]);
        }
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      throw error;
    } finally {
      reader.releaseLock();
    }
    if (writeError) throw writeError;
    const finished = once(output, 'finish');
    output.end();
    await Promise.race([finished, writeFailed]);
    // Wait for the OS file descriptor to close before renaming (required on Windows).
    await closedPromise;
    if (writeError) throw writeError;
    await renameWithRetry(temporary, destination);
    committed = true;
    return {
      attachment_id: input.attachmentId,
      local_path: destination,
      file_name: safeName,
      content_type: contentType,
      byte_size: size,
      sha256: hash.digest('hex'),
    };
  } finally {
    if (!committed) {
      if (!output.closed) {
        output.destroy();
      }
      await closedPromise;
      await rm(temporary, { force: true, maxRetries: 4, retryDelay: 25 }).catch(() => {});
    }
  }
}

/** Fetch an authorized IM attachment's raw bytes over HTTP (`<= 25 MiB`, 60s timeout) for verified external delivery.
 *
 * Args:
 *   config: Authenticated IM base URL, token provider, and LAN authorization callback.
 *   input: Canonical `/im/v1/conversations/<cid>/(images|attachments)/<rid>` URL and owning Agent ID.
 * Returns:
 *   Raw bytes, normalized media type, and optional filename from `Content-Disposition`.
 */
export async function fetchAuthorizedAttachmentBytes(
  config: {
    baseUrl: string;
    token: () => string;
    authorize?: () => Promise<AbortSignal>;
  },
  input: { url: string; agentId: string; signal?: AbortSignal },
): Promise<{ data: Buffer; mediaType: string; fileName?: string }> {
  if (!NATIVE_ATTACHMENT_URL_RE.test(input.url)) {
    throw new Error('Attachment URL must be a canonical Crewden IM conversation resource');
  }
  const { target, response } = await openAuthorizedMediaResponse(config, input.url, input.agentId, input.signal);
  if (!response.ok || !response.body) {
    const error = await response.json().catch(() => undefined) as { detail?: unknown; message?: unknown } | undefined;
    const detail = error?.detail ?? error?.message;
    throw new Error(`Attachment fetch failed (${response.status})${typeof detail === 'string' ? `: ${detail}` : ''}`);
  }
  const contentType = (response.headers.get('content-type') ?? 'application/octet-stream').split(';')[0]!.trim().toLowerCase() || 'application/octet-stream';
  const fileName = filenameFromDisposition(response.headers.get('content-disposition')) ?? basename(target.pathname);
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const reader = response.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_FILE_BYTES) {
        await reader.cancel().catch(() => {});
        throw new Error('Attachment exceeds maximum transferable size (25 MiB)');
      }
      chunks.push(buf);
    }
  } finally {
    reader.releaseLock();
  }
  return {
    data: Buffer.concat(chunks, totalBytes),
    mediaType: contentType,
    ...(fileName ? { fileName } : {}),
  };
}
