import { desktopHttp, desktopUpstreamHttp } from '../../packages/product-contracts/src/desktop-http.js';
import type { SourceFinding } from './source.js';

export function rustQueryTypeName(operation:string) {
  return operation[0].toUpperCase() + operation.slice(1) + 'Query';
}

const clientBindings = new Map(Object.entries({...desktopHttp, ...desktopUpstreamHttp}).map(([name, binding]) => [
  name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase(), binding,
]));

/** Discover concrete generated operations at their Rust call sites after comments, strings and tests have been masked. */
export function desktopRustCalls(syntax: string) {
  const rows: Array<{index: number; boundary: string; operation: string; symbol: string}> = [];
  for (const hit of syntax.matchAll(/\bdesktop_http::([A-Z][A-Z_0-9]*)\b/g)) {
    const after = syntax.slice(hit.index + hit[0].length);
    const before = syntax.slice(0, hit.index);
    if (!/^\s*\.\s*(?:(?:request|with_id)\s*\(|path\b)/.test(after)
        && !/forward_im_auth_establish\(\s*state,\s*headers,\s*$/.test(before)) continue;
    const op = clientBindings.get(hit[1]);
    if (!op) throw Error('Unrecognized Rust HTTP binding: ' + hit[0]);
    const boundary = op.path.startsWith('/desktop/') ? 'desktop-http' : op.path.startsWith('/im/ws/') ? 'websocket' : 'im-http';
    rows.push({index:hit.index, boundary, operation:op.method + ' ' + op.path, symbol:hit[0]});
  }
  return rows;
}

/** Compare real Axum mount sites with the loopback contract, including both proxies and the static fallback. */
export function compareDesktopHttpRoutes(findings: readonly SourceFinding[]) {
  const expected = new Set(Object.values(desktopHttp).map(route => route.method + ' ' + route.path));
  const seen = new Set<string>();
  const unexpectedInHost: string[] = [];
  for (const row of findings) {
    if (row.role === 'consumer' && row.file.startsWith('apps/desktop/src/')
        && ['desktop-http', 'im-http'].includes(row.boundary) && /^[A-Z]+ \/(?:desktop|im|install)\//.test(row.operation)
        && !row.symbol.startsWith('desktop_http::')) {
      unexpectedInHost.push(`${row.file}:${row.line} unbound Rust request ${row.operation}`);
    }
    if (row.boundary !== 'desktop-http' || row.role !== 'provider') continue;
    if (!expected.has(row.operation) || seen.has(row.operation) || row.file !== 'apps/desktop/src/generated_desktop_http.rs') {
      unexpectedInHost.push(`${row.file}:${row.line} ${row.operation}`);
    }
    seen.add(row.operation);
  }
  return { missingFromHost: [...expected].filter(key => !seen.has(key)).sort(), unexpectedInHost: unexpectedInHost.sort() };
}
