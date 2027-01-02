import { fetchImHttp } from '@nano/product-contracts/im-http-wire';
/** Send a Node request to IM with the current gateway credential.
 *
 * Args:
 *   baseUrl: Configured HTTP or WebSocket IM URL.
 *   token: Current registered gateway token, or its configured fallback.
 *   path: IM route and query string.
 *   options: Caller request, including JSON or binary content headers.
 * Returns:
 *   The decoded successful IM response.
 */
export type ImRequestOptions = RequestInit & { timeoutMs?: number };

export async function requestIm(baseUrl: string, token: string, path: string, options?: ImRequestOptions): Promise<unknown> {
  const url = new URL(path, baseUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol;
  const headers = new Headers(options?.headers);
  headers.set('Authorization', `Bearer ${token}`);
  const timeoutMs = options?.timeoutMs ?? 10000;
  const { timeoutMs: _timeoutMs, ...init } = options ?? {};
  const response = await fetchImHttp(url, { ...init, signal: AbortSignal.any([AbortSignal.timeout(timeoutMs), ...(init.signal ? [init.signal] : [])]), headers });
  const contentType = (response.headers.get('content-type') ?? '').trim().toLowerCase();
  const explicitNonJson = Boolean(contentType) && !contentType.includes('application/json') && !contentType.includes('+json');
  if (!response.ok) {
    let error: { detail?: unknown; message?: unknown } | undefined;
    if (explicitNonJson) {
      await response.body?.cancel().catch(() => {});
    } else {
      error = (await response.json().catch(() => undefined)) as { detail?: unknown; message?: unknown } | undefined;
    }
    const detail = error?.detail ?? error?.message;
    throw new Error(`IM request failed (${response.status})${typeof detail === 'string' ? `: ${detail}` : ''}`);
  }
  if (explicitNonJson) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`IM request returned non-JSON response (${response.status})`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`IM request returned invalid JSON (${response.status})`);
  }
}
