import { basename, extname } from 'node:path';

const WINDOWS_RESERVED_BASENAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** Sanitize an untrusted external attachment filename for safe persistence across POSIX and Windows.
 *
 * Args:
 *   rawName: Raw filename supplied by an external platform (Feishu, WeChat, etc.).
 *   fallback: Safe fallback filename used when `rawName` is empty or invalid.
 * Returns:
 *   Path-safe, length-bounded filename without illegal control characters or Windows reserved stems.
 */
export function sanitizeExternalFileName(rawName: string | undefined, fallback: string): string {
  const cleaned = basename((rawName ?? '').replace(/\\/g, '/').trim())
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/, '')
    .trim();
  if (!cleaned) return fallback;
  const parsedExt = extname(cleaned);
  // Strip trailing dots/spaces AFTER slicing so truncation can never re-introduce illegal Windows endings.
  const slicedExt = parsedExt.slice(0, 16).replace(/[. ]+$/, '');
  const ext = slicedExt === '.' ? '' : slicedExt;
  const rawStem = cleaned.slice(0, cleaned.length - parsedExt.length).slice(0, 80).replace(/[. ]+$/, '');
  let stem = rawStem || 'attachment';
  // Win32 matches reserved device names against the prefix before the FIRST dot (ignoring spaces before the dot).
  const firstSegment = (stem.split('.')[0] ?? '').trim();
  if (WINDOWS_RESERVED_BASENAME_RE.test(firstSegment)) {
    stem = `_${stem}`;
  }
  const combined = `${stem}${ext}`.replace(/[. ]+$/, '');
  return combined || fallback;
}
