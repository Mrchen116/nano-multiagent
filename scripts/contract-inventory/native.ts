import {scriptQueryError} from './http-query.js';
import { domains } from './im-domains.js';
import {nativeWindowRows} from './window-bridge.js';
import {wkHandler} from '../../packages/product-contracts/src/window-bridge.js';
import {desktopBootGlobal, rustAdminCommands, rustBridgeMethods} from './desktop-local.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { desktopRustCalls, desktopTimeoutErrors } from './desktop-http.js';
import type { SourceFinding } from './source.js';

type RecordSite = (index: number, boundary: string, role: SourceFinding['role'], operation: string, symbol: string) => void;

const blank = (value: string) => value.replace(/[^\n]/g, ' ');
const dynamic = (expression: string) => '<dynamic: ' + (expression.trim().replace(/\s+/g, ' ') || 'unknown') + '>';
const literal = (value: string) => /^"([^"]*)"$/.exec(value)?.[1];

function languageSource(raw: string, isRust: boolean) {
  // Preserve offsets while separating calls from comments, quoted examples, and test-only Rust items.
  const tokens = /(?:br|r)(#*)"[^]*?"\1(?!#)|"""[^]*?"""|"(?:\\[^]|[^"\\])*"|'(?:\\.|[^'\n])'|\/\/[^\n]*|\/\*[^]*?\*\//g;
  let source = raw.replace(tokens, token => token.startsWith('/') ? blank(token) : token);
  let syntax = source.replace(tokens, blank);
  if (isRust) {
    for (const attr of syntax.matchAll(/#\s*\[\s*(?:cfg\(\s*test\s*\)|(?:tokio::)?test)\s*\]/g)) {
      const start = attr.index;
      if (source[start] !== '#') continue;
      let end = start + attr[0].length;
      while (end < syntax.length && syntax[end] !== '{' && syntax[end] !== ';') end++;
      if (syntax[end] === '{') {
        let depth = 1;
        while (++end < syntax.length && depth) {
          if (syntax[end] === '{') depth++;
          if (syntax[end] === '}') depth--;
        }
      } else end++;
      source = source.slice(0, start) + blank(source.slice(start, end)) + source.slice(end);
    }
    syntax = source.replace(tokens, blank);
  }
  return { source, syntax };
}

type Document = ReturnType<typeof languageSource>;

/** Read top-level arguments at a call, across lines and nested expressions. */
function argumentsAt({ source, syntax }: Document, open: number): string[] {
  const args: string[] = [];
  let depth = 0;
  let start = open + 1;
  for (let i = start; i < syntax.length; i++) {
    const c = syntax[i];
    if (depth === 0 && (c === ',' || c === ')')) {
      args.push(source.slice(start, i).trim());
      if (c === ')') break;
      start = i + 1;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) depth--;
  }
  return args;
}

function httpBoundary(path: string, fallback: string) {
  if (/^\/desktop(?:\/|$)/.test(path)) return 'desktop-http';
  if (/^\/(?:im|install)(?:\/|$)|^\/health$/.test(path)) return 'im-http';
  if (/^https?:\/\//i.test(path)) return 'external-http';
  return fallback;
}

function swiftPaths(arg: string, before: string): string[] {
  // Resolve the immediately preceding immutable selection, including the login/register mode.
  if (/^\w+$/.test(arg)) {
    const rhs = new RegExp('\\blet ' + arg + '\\s*=\\s*([^\\n]+)\\n[^\\n]*$').exec(before)?.[1];
    if (rhs) arg = rhs.trim();
  }
  const choices = /^[^"]+\?\s*"(\/[^"]+)"\s*:\s*"(\/[^"]+)"$/.exec(arg);
  if (choices) return choices.slice(1);
  if (!arg.startsWith('"/') || !arg.endsWith('"')) return [dynamic(arg)];
  const path = arg.slice(1, -1).replace(/\\\(((?:[^()]|\([^()]*\))*)\)/g, (_, expr: string) => {
    const choice = /\?\s*"([\w-]+)"\s*:\s*"([\w-]+)"$/.exec(expr);
    return choice ? '{' + choice[1] + '|' + choice[2] + '}' : '{param}';
  });
  if (/["\\]/.test(path)) return [dynamic(arg)];
  const [target] = path.split('?');
  const choice = /\{([\w-]+)\|([\w-]+)\}/.exec(target);
  return choice ? choice.slice(1).map(action => target.replace(choice[0], action)) : [target];
}

const nativeOperations = new Map(Object.entries(domains).flatMap(([domain, group]) =>
  Object.entries(group).map(([name, declaration]) => {
    const route = 'route' in declaration ? declaration.route : declaration;
    const symbol = domain + name.split(/[-_]/).map(part => part[0].toUpperCase() + part.slice(1)).join('');
    return [symbol, route] as const;
  })));

function discoverSwift(doc: Document, add: RecordSite) {
  const { syntax, source } = doc;
  for (const r of nativeWindowRows(syntax,true)) add(r.index,'window-protocol',r.role,r.operation,r.symbol);
  const clientScope = /\b(?:extension|actor)\s+(?:IMClient|Session)\b/.test(syntax);
  for (const call of syntax.matchAll(/\b(get|send|delete|request|makeRequest|authRequest|encodedRequest)\s*\(/g)) {
    const before = source.slice(0, call.index);
    const qualified = /\b(?:client|session)\s*\.\s*$/.test(before);
    if (!qualified && !(clientScope && /\btry\??\s+(?:await\s+)?$/.test(before))) continue;
    const args = argumentsAt(doc, call.index + call[0].length - 1);
    if (!args[0]) continue;
    const name = call[1];
    if (args[0].includes('?') && /\?[A-Za-z_]+=/u.test(args[0])) {
      add(call.index, 'http-query-error', 'consumer', 'Pass generated IMQuery fields separately from the path', name);
    }
    if (name === 'authRequest' || name === 'encodedRequest') {
      const route = nativeOperations.get(args[0].replace(/^\./, ''));
      if (route && !args.some(arg => /^query\s*:/.test(arg))) {
        const error = scriptQueryError(route.method, route.url);
        if (error) add(call.index, 'http-query-error', 'consumer', error, name);
      }
      add(call.index, 'im-http', 'consumer', route ? route.method + ' ' + route.url : dynamic(args[0]), name);
      continue;
    }
    const methodArg = args.find(arg => /^method\s*:/.test(arg))?.replace(/^method\s*:\s*/, '');
    const defaultMethod = name === 'send' ? 'POST' : name === 'delete' ? 'DELETE' : 'GET';
    const method = methodArg ? literal(methodArg) ?? dynamic(methodArg) : defaultMethod;
    for (const path of swiftPaths(args[0].replace(/^path\s*:\s*/, ''), before)) {
      if (!args[0].includes('?') && !args.some(arg => /^query\s*:/.test(arg))) {
        const error = scriptQueryError(method,path);
        if (error) add(call.index, 'http-query-error', 'consumer', error, name);
      }
      add(call.index, 'im-http', 'consumer', method + ' ' + path, name);
    }
  }
  for (const call of syntax.matchAll(/\.\s*(addScriptMessageHandler|evaluateJavaScript|webSocketTask|data)\s*\(/g)) {
    const name = call[1];
    const args = argumentsAt(doc, call.index + call[0].length - 1);
    if (name === 'addScriptMessageHandler') {
      const target = args.find(arg => arg.startsWith('name:'))?.slice(5).trim() ?? '';
      add(call.index, 'host-bridge', 'provider', target === 'WKBridgeOperation.handler' ? wkHandler : literal(target) ?? dynamic(target), name);
    } else if (name === 'evaluateJavaScript') {
      const entry = /^"window\.(\w+)/.exec(args[0])?.[1];
      add(call.index, 'host-bridge', 'consumer', entry ?? dynamic(args[0]), name);
    } else if (name === 'webSocketTask') {
      add(call.index, 'websocket', 'consumer', dynamic(args[0]), name);
    } else if (/^(?:for|from):/.test(args[0])) {
      add(call.index, 'native-http', 'consumer', dynamic(args[0]), 'data');
    }
  }
  for (const path of source.matchAll(/\.path\s*=\s*"(\/im\/ws\/[^"]+)"/g)) {
    add(path.index, 'websocket', 'consumer', path[1], 'URLComponents.path');
  }
}

function rustPath(arg: string, before: string): string {
  const variable = /^&?(\w+)$/.exec(arg)?.[1];
  if (variable) {
    // Only resolve a direct immutable binding followed by the statement making the request.
    const match = new RegExp('\\blet ' + variable + '\\s*=\\s*(format!\\([^;]*?\\))\\s*;[^;{}]*$').exec(before);
    if (match) arg = match[1];
  }
  const value = literal(arg) ?? /^format!\(\s*"([^"]+)"/.exec(arg)?.[1];
  if (value === undefined) return dynamic(arg);
  const target = /^(?:\{[^}]*\}|https?:\/\/(?:localhost|127\.0\.0\.1)(?::(?:\d+|\{[^}]*\}))?)(\/.*)$/.exec(value)?.[1] ?? value;
  return /^(?:\/|https?:\/\/)/.test(target) ? target.split('?')[0].replace(/\{[^}]*\}/g, '{param}') : dynamic(arg);
}

function discoverRust(doc: Document, add: RecordSite) {
  const { source, syntax } = doc;
  for (const r of nativeWindowRows(syntax,false)) add(r.index,'window-protocol',r.role,r.operation,r.symbol);
  for (const fn of syntax.matchAll(/\bfn\s+(\w+)\s*\(([^{}]*?)\)\s*(?:->[^{}]*?)?\{/g)) {
    const extractor = /\bQuery\s*<\s*desktop_http::(\w+)\s*>/.exec(fn[2]);
    if (extractor) add(fn.index, 'desktop-query-extractor', 'provider', fn[1], extractor[1]);
  }
  for (const query of syntax.matchAll(/\bQuery\s*(?:::\s*)?<\s*([\w:]+)/g)) {
    if (!query[1].startsWith('desktop_http::')) add(query.index,'http-query-error','provider','Use the generated Rust query for the mounted operation',query[1]);
  }
  for (const row of desktopRustCalls(syntax)) add(row.index, row.boundary, 'consumer', row.operation, row.symbol);
  for (const call of syntax.matchAll(/\.(route|fallback)\s*\(/g)) {
    const args = argumentsAt(doc, call.index + call[0].length - 1);
    const fallback = call[1] === 'fallback';
    const path = fallback ? '<fallback>' : literal(args[0]) ?? dynamic(args[0]);
    const handlers = fallback ? args[0] : args[1] ?? '';
    const methods = [...handlers.matchAll(/(?:^|\.)\s*(get|post|put|patch|delete|head|options|any)\s*\(\s*(?:[\w:]+::)?(\w+)?/g)];
    if (!methods.length) add(call.index, 'desktop-http', 'provider', dynamic(handlers) + ' ' + path, call[1]);
    for (const method of methods) add(call.index, 'desktop-http', 'provider', method[1].toUpperCase() + ' ' + path, method[2] ?? call[1]);
  }
  for (const call of syntax.matchAll(/\b(?:http_client|client)\s*\.\s*(get|post|put|patch|delete|request)\s*\(/g)) {
    const args = argumentsAt(doc, call.index + call[0].length - 1);
    const general = call[1] === 'request';
    const method = general ? /^Method::(\w+)$/.exec(args[0])?.[1] ?? dynamic(args[0]) : call[1].toUpperCase();
    const path = rustPath(args[general ? 1 : 0], source.slice(0, call.index));
    add(call.index, httpBoundary(path, 'native-http'), 'consumer', method + ' ' + path, call[1]);
  }
  for (const call of syntax.matchAll(/\b(run_local_admin_sync|invoke_local_admin|forward_im_auth_establish)\s*\(/g)) {
    if (/\bfn\s+$/.test(syntax.slice(0, call.index))) continue;
    const args = argumentsAt(doc, call.index + call[0].length - 1);
    const name = call[1];
    if (name === 'forward_im_auth_establish') {
      if (!/^desktop_http::[A-Z_]+$/.test(args[2]))
        add(call.index, 'im-http', 'consumer', 'POST ' + (literal(args[2]) ?? dynamic(args[2])), name);
    } else {
      const command = args[name === 'run_local_admin_sync' ? 3 : 1];
      const key = /^LocalAdminCommand::(\w+)$/.exec(command)?.[1];
      add(call.index, 'desktop-local-cli', 'consumer', (key && rustAdminCommands.get(key)) || 'local-admin ' + (literal(command) ?? dynamic(command)), name);
    }
  }
  // The semantic "supervise" call is currently sent to Node as two positional arguments.
  for (const builder of source.matchAll(/\b(\w+)(?:\.arg\([^);\n]*\))*\.arg\("local-admin"\);/g)) {
    const start = builder.index + builder[0].length;
    const body = source.slice(start).split(/^}/m, 1)[0];
    const args = new RegExp('\\b' + builder[1] + '\\.args\\(\\[([^\\]]+)\\]\\)', 'g');
    for (const call of body.matchAll(args)) {
      const positional = call[1].split(',').map(value => literal(value.trim()) ?? dynamic(value));
      add(start + call.index, 'desktop-local-cli', 'consumer', 'local-admin ' + positional.join(' '), 'Command::args');
    }
  }
  for (const ipc of syntax.matchAll(/UnixStream::connect\s*\(|named_pipe::ClientOptions::new\(\)\.open\s*\(/g)) {
    add(ipc.index, 'desktop-local-ipc', 'consumer', dynamic(argumentsAt(doc, ipc.index + ipc[0].length - 1)[0]), ipc[0].slice(0, -1));
  }
  for (const call of syntax.matchAll(/\b(write_local_bridge|call_local_bridge_rpc)\s*\(/g)) {
    const method = argumentsAt(doc,call.index + call[0].length - 1)[1];
    const key = /^LocalBridgeMethod::(\w+)$/.exec(method ?? '')?.[1];
    if (key) add(call.index, 'desktop-local-ipc', 'consumer', rustBridgeMethods.get(key) ?? key, call[1]);
  }
  for (const writer of source.matchAll(/"<script>window\.\{\}=\{\};[^"]*"\s*,\s*generated_desktop_local::DESKTOP_BOOT_GLOBAL/g))
    add(writer.index, 'host-bridge', 'provider', desktopBootGlobal, 'inject_desktop_boot_script');
  for (const frame of source.matchAll(/\\?"method\\?"\s*:\s*\\?"(local\.[\w.]+)\\?"/g)) {
    add(frame.index, 'desktop-local-ipc', 'consumer', frame[1], 'method');
  }
  for (const flag of source.matchAll(/"(--[\w-]+)"\s*=>/g)) {
    add(flag.index, 'desktop-cli', 'provider', flag[1], 'match');
  }
  for (const wire of source.matchAll(/window\.(__[A-Z_]+)\s*=|dispatchEvent\(new CustomEvent\(['"]([^'"]+)['"]|\.set_path\(\s*"(\/im\/ws\/[^"]+)"/g)) {
    if (wire[3]) add(wire.index, 'websocket', 'consumer', wire[3], 'set_path');
    else add(wire.index, 'host-bridge', 'provider', wire[1] ?? wire[2], wire[1] ? 'window' : 'dispatchEvent');
  }
  for (const call of syntax.matchAll(/\bconnect_async\s*\(/g)) {
    add(call.index, 'websocket', 'consumer', dynamic(argumentsAt(doc, call.index + call[0].length - 1)[0]), 'connect_async');
  }
  // The seed page is HTML with its own JavaScript calls embedded inside a Rust raw string.
  for (const call of source.matchAll(/\bfetch\(\s*"(\/desktop\/[^"]+)"\s*,\s*\{([^}]*)\}/g)) {
    add(call.index, 'desktop-http', 'consumer', (/method:\s*"(\w+)"/.exec(call[2])?.[1] ?? 'GET') + ' ' + call[1], 'fetch');
  }
}

function scriptTarget(arg: string) {
  const value = /^(?:f)?["']([^"']+)["']$/.exec(arg)?.[1] ?? arg;
  if (/^https?:\/\//.test(value)) return value.split('?')[0].replace(/\$\{?\w+\}?/g, '{param}');
  const local = /^(?:\$\{?\w+\}?|\{\w+\})?(\/(?:im|desktop|install)\/[^\s"']+|\/health)$/.exec(value);
  return local ? local[1].split('?')[0] : dynamic(arg);
}

function discoverScript(source: string, file: string, add: RecordSite) {
  const emit = (index: number, method: string, arg: string, symbol: string) => {
    const error = scriptQueryError(method,arg);
    if (error) add(index, 'http-query-error', 'consumer', error, symbol);
    const path = scriptTarget(arg);
    add(index, httpBoundary(path, 'script-http'), 'consumer', method + ' ' + path, symbol);
  };
  if (file.endsWith('.py')) {
    for (const call of source.matchAll(/\b(?:socket\.socket|asyncio\.open_unix_connection)\(/g))
      add(call.index, 'ipc', 'consumer', dynamic('Python socket'), call[0].slice(0,-1));
    for (const call of source.matchAll(/\b(httpx|requests|urllib\.request|opener)\.(get|post|put|patch|delete|urlopen|open)\(\s*([^,\n)]+)/g)) {
      if (source.slice(source.lastIndexOf('\n', call.index) + 1, call.index).trimStart().startsWith('#')) continue;
      emit(call.index, ['open', 'urlopen'].includes(call[2]) ? dynamic('Request.method') : call[2].toUpperCase(), call[3].trim(), call[1] + '.' + call[2]);
    }
    for (const call of source.matchAll(/subprocess\.run\(\s*\[\s*(?:curl_bin|['"]curl(?:\.exe)?['"])\s*,/g)) {
      emit(call.index, dynamic('curl arguments'), '', 'subprocess.run(curl)');
    }
    return;
  }
  if (file.endsWith('.ps1')) {
    for (const call of source.matchAll(/^[ \t]*(?:\$\w+\s*=\s*)?(Invoke-WebRequest|Invoke-RestMethod|Checked ['"]curl\.exe['"])\s+(@\([^)]*\)|[^\n]*)/gim)) {
      const args = call[2];
      const target = /['"](?:https?:\/\/|\$\w+\/)[^'"]+['"]/.exec(args)?.[0] ?? '';
      emit(call.index + call[0].indexOf(call[1]), (/-Method\s+(\w+)/i.exec(args)?.[1] ?? 'GET').toUpperCase(), target, call[1]);
    }
    return;
  }
  const wrappers = new Set([...source.matchAll(/^[ \t]*(\w+)\(\)\s*\{\s*curl\s/gm)].map(match => match[1]));
  const commands = new RegExp('(?:^|[;|&({]|\\b(?:if|then|until|do)\\s+)\\s*!?\\s*(' + ['curl', ...wrappers].join('|') + ')[ \\t]+((?:\\\\\\r?\\n|[^;\\n])*)', 'gm');
  for (const call of source.matchAll(commands)) {
    const args = call[2].replace(/\\\r?\n/g, ' ');
    const words = args.match(/"[^"]*"|'[^']*'|[^\s]+/g) ?? [];
    let target = words[0] ?? '';
    let method = 'GET';
    let explicitMethod: string | undefined;
    if (call[1] === 'curl') {
      target = '';
      for (let i = 0; i < words.length; i++) {
        const word = words[i];
        if (word === '-X' || word === '--request') explicitMethod = words[++i]?.replace(/["']/g, '').toUpperCase() ?? dynamic('method');
        else if (/^(?:-X|--request=).+/.test(word)) explicitMethod = word.replace(/^(?:-X|--request=)/, '').toUpperCase();
        else if (['--data', '--data-raw', '--data-binary', '--data-urlencode', '--json', '-d', '-F', '--form'].includes(word)) {
          if (method === 'GET') method = 'POST';
          i++;
        } else if (word === '-I' || word === '--head') method = 'HEAD';
        else if (['-o', '--output', '-H', '--header', '--proto', '--proto-redir', '--retry', '-u', '--user', '--max-time', '--max-redirs'].includes(word)) i++;
        else if (!word.startsWith('-') && !target) target = word;
      }
    }
    const index = call.index + call[0].indexOf(call[1]);
    if (source.slice(source.lastIndexOf('\n', index) + 1, index).trimStart().startsWith('#')) continue;
    emit(index, explicitMethod ?? method, target, call[1]);
  }
}

/** Find native and script source observations, preserving unresolved calls for later reconciliation. */
export function discoverNative(root: string, files: readonly string[]): SourceFinding[] {
  const rows: SourceFinding[] = [];
  for (const file of files) {
    if (!/\.(?:swift|rs|sh|bash|ps1|py)$/.test(file)) continue;
    if (/(?:^|\/)(?:docs|evals|tests?|UITests|fixtures|node_modules|vendor|target)(?:\/|$)|(?:^|\/)(?:tests?|\w+_tests)\.rs$/i.test(file)) continue;
    if (/(?:^|\/)(?:test_|e2e[_-]|verify_(?:pa|global_agent)_proactivity|smoke\.|window-size-smoke\.|installer-lifecycle\.ps1$)|_test\.py$/.test(file)) continue;
    const raw = readFileSync(resolve(root, file), 'utf8');
    const add: RecordSite = (index, boundary, role, operation, symbol) => {
      rows.push({ file, line: raw.slice(0, index).split('\n').length, boundary, role, operation, symbol });
    };
    if (file.endsWith('.rs')) {
      const doc = languageSource(raw, true);
      discoverRust(doc, add);
      if (file.startsWith('apps/desktop/src/')) {
        for (const error of desktopTimeoutErrors(file, doc.syntax)) {
          add(error.index, 'desktop-timeout-error', 'consumer', error.message, 'reqwest');
        }
      }
    } else if (file.endsWith('.swift')) discoverSwift(languageSource(raw, false), add);
    else discoverScript(raw, file, add);
  }
  return rows;
}
