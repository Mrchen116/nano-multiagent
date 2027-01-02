import type { FastifyReply, FastifyRequest } from 'fastify';
import { open, realpath, stat as fsStat, type FileHandle } from 'node:fs/promises';
import { join, sep } from 'node:path';

export interface ByteRange {
  start: number;
  end: number;
}

export interface StaticRangeOptions {
  contentType: string;
  cacheControl: string;
  missingDetail: string;
}

/** Parse a single HTTP byte range header against a known file size.
 *
 * Args:
 *   header: Raw HTTP `Range` request header value.
 *   size: Total byte length of the target file.
 *
 * Returns:
 *   Inclusive `{ start, end }` byte offsets, or `undefined` if unsatisfiable or multi-range.
 */
export function parseByteRange(header: string, size: number): ByteRange | undefined {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match || (!match[1] && !match[2]) || !size) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || start < 0 || start > end || start >= size) return undefined;
  return { start, end };
}

/** Resolve a file strictly inside `directory` without following symlinks outside the root.
 *
 * Args:
 *   directory: Root directory configured by the server administrator.
 *   segments: Validated path segments relative to `directory`.
 *
 * Returns:
 *   Canonical file path when it resolves strictly under `realpath(directory)`, otherwise `null`.
 */
export async function resolveSafeFile(directory: string, segments: readonly string[]): Promise<string | null> {
  if (segments.length === 0 || segments.some(s => !s || s === '.' || s === '..' || s.includes('/') || s.includes('\\'))) {
    return null;
  }
  try {
    const root = await realpath(directory);
    const candidate = join(root, ...segments);
    const rootPrefix = root.endsWith(sep) ? root : root + sep;
    const isWin32 = process.platform === 'win32';
    const within = isWin32
      ? candidate.toLowerCase().startsWith(rootPrefix.toLowerCase())
      : candidate.startsWith(rootPrefix);
    if (!within) return null;
    // Reject any symlink indirection, including symlinks that point back inside root.
    // On Windows, compare canonical paths case-insensitively so on-disk casing differences do not 404.
    const real = await realpath(candidate);
    if (isWin32 ? real.toLowerCase() !== candidate.toLowerCase() : real !== candidate) return null;
    return real;
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

/** Check whether a safe path exists and is a regular file under `directory`. */
export async function isSafeRegularFile(directory: string, segments: readonly string[]): Promise<boolean> {
  const resolved = await resolveSafeFile(directory, segments);
  if (!resolved) return false;
  try {
    return (await fsStat(resolved)).isFile();
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}

/** Open a safe path inside `directory` for read-only streaming. */
export async function openSafeFile(directory: string, segments: readonly string[]): Promise<FileHandle | null> {
  const resolved = await resolveSafeFile(directory, segments);
  if (!resolved) return null;
  try {
    return await open(resolved, 'r');
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')) return null;
    throw error;
  }
}

/** Stream an already-opened file handle with full HTTP `HEAD`, `ETag`/`If-Range`, `206`, and `416` support. */
export async function sendStaticRangeFile(
  req: FastifyRequest,
  reply: FastifyReply,
  file: FileHandle,
  options: StaticRangeOptions,
) {
  let streaming = false;
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile()) return reply.code(404).send({ detail: options.missingDetail });
    const size = Number(stat.size);
    // File replacement updates mtimeNs/ino and must invalidate conditional If-Range requests.
    const etag = '"' + [stat.dev, stat.ino, stat.size, stat.mtimeNs].join('-') + '"';
    const modified = new Date(Number(stat.mtimeMs)).toUTCString();
    reply.header('Accept-Ranges', 'bytes').header('ETag', etag).header('Last-Modified', modified);
    const rangeHeader = req.headers.range;
    const ifRange = req.headers['if-range'];
    let range: ByteRange | undefined;
    if (rangeHeader && (!ifRange || ifRange === etag || ifRange === modified)) {
      range = parseByteRange(rangeHeader, size);
      if (!range) return reply.code(416).header('Content-Range', 'bytes */' + size).send();
      reply.code(206).header('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
    }
    reply
      .type(options.contentType)
      .header('Content-Length', range ? range.end - range.start + 1 : size)
      .header('Cache-Control', options.cacheControl);
    if (req.method === 'HEAD') return reply.send();
    const stream = file.createReadStream(range);
    streaming = true;
    return reply.send(stream);
  } finally {
    if (!streaming) await file.close();
  }
}
