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

// Only count methods on this builder, before build(). A request timeout or an
// unrelated timeout in a nested argument cannot bound the client's other calls.
function boundedBuilder(chain: string) {
  let depth = 0;
  for (const token of chain.matchAll(/[();]|\.\s*(\w+)\s*(?=\()/g)) {
    if (token[0] === '(') depth++;
    else if (token[0] === ')') depth--;
    else if (!depth) {
      if (token[1] === 'timeout' || token[1] === 'read_timeout') return true;
      if (token[1] === 'build' || token[0] === ';') break;
    }
    if (depth < 0) break;
  }
  return false;
}

/** Check direct client construction and long-client access in masked production Rust. */
export function desktopTimeoutErrors(file: string, syntax: string) {
  const errors: Array<{index: number; message: string}> = [];
  const clients = new Map([['Client', 'Client'], ['ClientBuilder', 'ClientBuilder']]);
  for (const alias of syntax.matchAll(/\buse\s+reqwest\s*::\s*(?:\{[^;]*?)?(Client(?:Builder)?)\s+as\s+(\w+)/g)) {
    clients.set(alias[2], alias[1]);
  }
  for (const hit of syntax.matchAll(/\b(\w+)\s*::\s*(builder|new|default)\s*\(\s*\)/g)) {
    const kind = clients.get(hit[1]);
    if (!kind) continue;
    const builder = kind === 'ClientBuilder' || hit[2] === 'builder';
    if (!builder || !boundedBuilder(syntax.slice(hit.index + hit[0].length))) {
      errors.push({index:hit.index, message:'set .timeout() or .read_timeout() on the reqwest builder before build()'});
    }
  }
  for (const hit of syntax.matchAll(/\breqwest\s*::\s*get\s*\(/g)) {
    errors.push({index:hit.index, message:'use a client with a timeout instead of reqwest::get'});
  }
  for (const hit of syntax.matchAll(/\bim_proxy_request\s*\(/g)) {
    if (/\bfn\s+$/.test(syntax.slice(0, hit.index))) continue;
    if (!/^\s*&\s*\w+\s*\.\s*im_proxy_client\s*\(/.test(syntax.slice(hit.index + hit[0].length))) {
      errors.push({index:hit.index, message:'pass im_proxy_client to im_proxy_request to preserve transfer deadlines'});
    }
  }
  const owner = file === 'apps/desktop/src/host_server/im_proxy.rs' ? 'handle_im_http_proxy'
    : file === 'apps/desktop/src/system_actions.rs' ? 'transfer' : undefined;
  for (const hit of syntax.matchAll(/\bim_proxy_client\b/g)) {
    const before = syntax.slice(0, hit.index);
    if (/\bfn\s+$/.test(before)) continue;
    const caller = [...before.matchAll(/\bfn\s+(\w+)\b/g)].at(-1)?.[1];
    if (!owner || caller !== owner || !/\bim_proxy_request\s*\(\s*&\s*\w+\s*\.\s*$/.test(before)) {
      errors.push({index:hit.index, message:'im_proxy_client restricted to proxy and transfer im_proxy_request calls; use im_api_client'});
    }
  }
  return errors;
}

/** Compare real Axum mount sites with the loopback contract, including both proxies and the static fallback. */
export function compareDesktopHttpRoutes(findings: readonly SourceFinding[]) {
  const expected = new Set(Object.values(desktopHttp).map(route => route.method + ' ' + route.path));
  const seen = new Set<string>();
  const unexpectedInHost: string[] = [];
  for (const row of findings) {
    if (row.boundary === 'desktop-timeout-error') unexpectedInHost.push(`${row.file}:${row.line} ${row.operation}`);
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
