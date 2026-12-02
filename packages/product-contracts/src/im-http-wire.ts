import { imHttpRequestBody, matchImHttpRoute, validateImQuery } from './im-http-routes.js';

/** Send an IM request after checking the actual method, destination and body encoding.
 *
 * Args:
 *   url: Network target used by fetch, including any deployment prefix and query.
 *   init: Final transport options after the caller has applied its credentials.
 *   operationPath: API-relative path when a reverse proxy adds a deployment prefix.
 *
 * Returns:
 *   The original HTTP response, including non-success statuses.
 */
export async function fetchImHttp(url: string | URL, init: RequestInit = {}, operationPath?: string): Promise<Response> {
  const target = new URL(url, 'http://im.invalid');
  const pathname = target.pathname;
  const path = operationPath === undefined ? pathname : new URL(operationPath, 'http://im.invalid').pathname;
  if (!pathname.endsWith(path)) throw new TypeError('IM request path differs from its network target');
  const method = (init.method ?? 'GET').toUpperCase();
  const template = matchImHttpRoute(method, path);
  if (!template) throw new TypeError(`Undeclared IM route: ${method} ${path}`);
  validateImQuery(method, template, target.searchParams);
  const mode = imHttpRequestBody(method, template);
  const operation = `${method} ${template}`;
  const mediaType = new Headers(init.headers).get('content-type')?.split(';', 1)[0]?.trim().toLowerCase();
  const hasBody = init.body != null;
  if (mode === 'none' && hasBody) throw new TypeError(`${operation} expects no body`);
  if (mode === 'binary' && !hasBody) throw new TypeError(`${operation} requires a binary body`);
  if (mode === 'json' || (mode === 'optional-json' && (hasBody || mediaType))) {
    if (typeof init.body !== 'string' || !init.body.length) throw new TypeError(`${operation} requires a JSON body`);
    if (mediaType !== 'application/json') throw new TypeError(`${operation} requires application/json`);
    try { JSON.parse(init.body); }
    catch { throw new TypeError(`${operation} requires valid JSON`); }
  }
  return fetch(url, init);
}
