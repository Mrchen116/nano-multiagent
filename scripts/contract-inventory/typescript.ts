import {httpFailureChecks} from './http-failure.js';
import {recordRawHttpQuery, scriptQueryError} from './http-query.js';
import {recordRelayWire} from './relay-wire.js';
import {recordRuntimeListener,publicRuntimeRegistration,runtimeDiagnostics,recordProductHandler} from './runtime-wire.js';
import {runtimeMethods} from '../../packages/product-contracts/src/runtime-rpc.js';
import {recordWindowsHostCall} from './windows-host.js';
import {recordWindowBridge} from './window-bridge.js';
import {desktopBootGlobal, localAdminArgv} from './desktop-local.js';
import { relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { publicProviders, workspaceExports } from './package-exports.js';
import { imHttpRequestBody, matchImHttpRoute } from '@nano/product-contracts/im-http-routes';
import type { SourceFinding } from './source.js';

type Call = ts.CallExpression | ts.NewExpression;
type Method = { fixed: string } | { options: number; fallback?: string } | { value: number; fallback?: string };
type Transport = {
  boundary: string;
  role: SourceFinding['role'];
  argument: number;
  method?: Method;
  directBody?: boolean;
  message?: boolean;
};

const boundaryIsRuntime = (value: string) => value === 'runtime-rpc' || value === 'runtime-notification';

function compact(node: ts.Node): string {
  return node.getText().replace(/\s+/g, ' ').slice(0, 110);
}

function dynamic(node?: ts.Node): string {
  return `<dynamic: ${node ? compact(node) : 'missing argument'}>`;
}

function member(expression: ts.Expression): string {
  if (ts.isIdentifier(expression)) return expression.text;
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text;
  if (ts.isElementAccessExpression(expression) && ts.isStringLiteralLike(expression.argumentExpression)) return expression.argumentExpression.text;
  return '';
}

function property(object: ts.ObjectLiteralExpression, key: string): ts.Expression | undefined {
  for (const field of object.properties) {
    if (field.name && member(field.name as ts.Expression) === key) {
      if (ts.isPropertyAssignment(field)) return field.initializer;
      if (ts.isShorthandPropertyAssignment(field)) return field.name;
    }
    if (ts.isPropertyAssignment(field) && ts.isStringLiteralLike(field.name) && field.name.text === key) return field.initializer;
  }
  return undefined;
}

function declarationOwner(decl: ts.Declaration | undefined): string {
  if (!decl) return '';
  const owner = ts.findAncestor(decl.parent, n => ts.isClassDeclaration(n) || ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n));
  return owner && 'name' in owner ? (owner.name as ts.Identifier | undefined)?.text ?? '' : '';
}

/** Discover transport calls in the supplied product sources and follow calls forwarding a transport parameter.
 *
 * Args:
 *   root: Checkout containing the files and their normal module resolution context.
 *   files: Managed checkout-relative files selected by the inventory entry point.
 * Returns:
 *   Source evidence. A candidate or dynamic expression still requires an owner and wire verification.
 */
export function discoverTypeScript(root: string, files: readonly string[]): SourceFinding[] {
  const diagnostics = files.includes('packages/dsh-integration/src/index.ts') ? [...runtimeDiagnostics.keys()] : [];
  const names = [...files,...diagnostics].filter(f => /\.[cm]?[jt]sx?$/i.test(f) && !/\.d\.[cm]?ts$/.test(f)).map(f => resolve(root, f));
  const entries = workspaceExports(root);
  const program = ts.createProgram([...names, ...entries.flatMap(entry => [entry.types,entry.runtime])], {
    allowJs: true, jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.Latest, types: [], noEmit: true,
  });
  const checker = program.getTypeChecker();
  const checkHttpFailure = httpFailureChecks(program,checker);
  const findings = new Map<string, SourceFinding>();
  const calls: Call[] = [];
  const references = new Map<ts.Symbol, Call[]>();
  const urlWrites = new Map<ts.Symbol, ts.BinaryExpression[]>();
  const queue: {call: Call; wire: Transport}[] = [];
  const wrappers = new Map<ts.Symbol, Set<string>>();

  function add(node: ts.Node, boundary: string, role: SourceFinding['role'], operation: string, symbol: string) {
    const source = node.getSourceFile();
    const file = relative(root, source.fileName).split(sep).join('/');
    const diagnostic = runtimeDiagnostics.get(file);
    if (diagnostic && !(['runtime-rpc','runtime-product-call'].includes(boundary) && role==='consumer' && diagnostic.includes(operation))) return;
    const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const item = {file, line, boundary, role, operation, symbol};
    findings.set(JSON.stringify(item), item);
  }

  // TypeScript resolves imports, export aliases, namespace members and lexical shadowing.
  function bound(expr: ts.Expression): ts.Symbol | undefined {
    const node = ts.isElementAccessExpression(expr) ? expr.argumentExpression : expr;
    let symbol = checker.getSymbolAtLocation(node);
    const seen = new Set<ts.Symbol>();
    while (symbol && !seen.has(symbol)) {
      seen.add(symbol);
      if (symbol.flags & ts.SymbolFlags.Alias) {
        symbol = checker.getAliasedSymbol(symbol);
        continue;
      }
      const decl = symbol.valueDeclaration;
      const alias = decl && (ts.isParameter(decl) || ts.isBindingElement(decl)
        || (ts.isVariableDeclaration(decl) && ts.isVariableDeclarationList(decl.parent) && Boolean(decl.parent.flags & ts.NodeFlags.Const)));
      if (alias && decl.initializer && (ts.isIdentifier(decl.initializer) || ts.isPropertyAccessExpression(decl.initializer))) {
        const next = checker.getSymbolAtLocation(decl.initializer);
        if (next) { symbol = next; continue; }
      }
      break;
    }
    return symbol;
  }

  function initializer(expr: ts.Expression): ts.Expression | undefined {
    if (!ts.isIdentifier(expr)) return undefined;
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    if (decl && ts.isVariableDeclaration(decl) && ts.isVariableDeclarationList(decl.parent) && (decl.parent.flags & ts.NodeFlags.Const)) return decl.initializer;
    return undefined;
  }

  // Normalize only path-preserving operations with a known meaning. Other transforms remain visible.
  function pathInput(expr: ts.Expression): ts.Expression {
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr)) return expr.expression;
    if (ts.isNewExpression(expr) && member(expr.expression) === 'URL' && expr.arguments?.[0]) return expr.arguments[0];
    if (ts.isCallExpression(expr) && expr.arguments[0]) {
      const helper = bound(expr.expression);
      if (helper?.getName() === 'withBase' && helper.valueDeclaration?.getSourceFile().fileName.endsWith('/features/auth/auth-api.ts')) return expr.arguments[0];
    }
    if (ts.isIdentifier(expr)) {
      const symbol = checker.getSymbolAtLocation(expr);
      const writes = symbol && urlWrites.get(symbol);
      if (writes?.length) {
        const preceding = writes.filter(w => w.pos < expr.pos);
        const last = preceding.at(-1);
        // A conditional or nested mutation cannot establish the actual URL used by this call.
        if (last) return ts.isExpressionStatement(last.parent) && ts.isBlock(last.parent.parent)
          && ts.findAncestor(expr, n => n === last.parent.parent) ? last.right : expr;
      }
    }
    return initializer(expr) ?? expr;
  }

  function path(expr: ts.Expression | undefined, seen = new Set<ts.Expression>()): string {
    if (!expr || seen.has(expr)) return dynamic(expr);
    seen = new Set(seen).add(expr);
    const input = pathInput(expr);
    if (input !== expr) return path(input, seen);
    if (ts.isStringLiteralLike(expr)) return expr.text;
    if (ts.isTemplateExpression(expr)) return expr.head.text + expr.templateSpans.map(span => path(span.expression, seen) + span.literal.text).join('');
    if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.PlusToken) return path(expr.left, seen) + path(expr.right, seen);
    if (ts.isConditionalExpression(expr)) {
      const yes = path(expr.whenTrue, seen);
      if (yes === path(expr.whenFalse, seen)) return yes;
    }
    return dynamic(expr);
  }

  // Find the parameter which supplies the complete target, including in a nested callback.
  function parameter(expr?: ts.Expression, seen = new Set<ts.Expression>()): ts.ParameterDeclaration | undefined {
    if (!expr || seen.has(expr)) return undefined;
    seen = new Set(seen).add(expr);
    const input = pathInput(expr);
    if (input !== expr) return parameter(input, seen);
    if (ts.isConditionalExpression(expr)) {
      const left = parameter(expr.whenTrue, seen);
      return left && left === parameter(expr.whenFalse, seen) ? left : undefined;
    }
    if (!ts.isIdentifier(expr)) return undefined;
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    return decl && ts.isParameter(decl) ? decl : undefined;
  }

  function routeVariants(expr: ts.Expression | undefined): string[] {
    const result = path(expr);
    if (!expr || !ts.isTemplateExpression(expr)) return [result];
    // An action union in the last segment dispatches distinct operations on one mounted path.
    const last = expr.templateSpans.at(-1)!;
    if (last.literal.text || !ts.isIdentifier(last.expression) || !result.endsWith(dynamic(last.expression))) return [result];
    const type = checker.getTypeAtLocation(last.expression);
    if (!type.isUnion() || !type.types.every(t => t.isStringLiteral())) return [result];
    const prefix = result.slice(0, -dynamic(last.expression).length);
    return type.types.map(t => prefix + (t as ts.StringLiteralType).value);
  }

  function methodValue(expr: ts.Expression | undefined, options: boolean, seen = new Set<ts.Expression>()): {text: string; source?: ts.Expression; options?: boolean; absent?: boolean} {
    if (!expr || (ts.isIdentifier(expr) && expr.text === 'undefined')) return {text: 'GET', absent:true};
    if (seen.has(expr)) return {text: dynamic(expr)};
    seen = new Set(seen).add(expr);
    const value = initializer(expr);
    if (value) return methodValue(value, options, seen);
    if (options && ts.isIdentifier(expr)) {
      const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
      // Node's requestIm strips timeoutMs and forwards the remaining Fetch options.
      if (decl && ts.isBindingElement(decl) && decl.dotDotDotToken && ts.isObjectBindingPattern(decl.parent)
          && decl.parent.elements.every(field => field === decl || (field.propertyName ?? field.name).getText() !== 'method')) {
        const binding = decl.parent.parent;
        if (ts.isVariableDeclaration(binding) && binding.initializer) return methodValue(binding.initializer, true, seen);
      }
    }
    if (options && ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
        && ts.isObjectLiteralExpression(expr.right) && !expr.right.properties.length) return methodValue(expr.left, true, seen);
    if (!options) return {text: ts.isStringLiteralLike(expr) ? expr.text.toUpperCase() : dynamic(expr), source: expr};
    if (ts.isObjectLiteralExpression(expr)) {
      for (const field of [...expr.properties].reverse()) {
        if (ts.isSpreadAssignment(field)) {
          const spread = methodValue(field.expression, true, seen);
          if (!spread.absent) return spread;
        }
        if (ts.isPropertyAssignment(field) && (field.name.getText() === 'method' || (ts.isStringLiteralLike(field.name) && field.name.text === 'method'))) return methodValue(field.initializer, false, seen);
        if (ts.isShorthandPropertyAssignment(field) && field.name.text === 'method') return methodValue(field.name, false, seen);
      }
      return {text: 'GET', absent:true};
    }
    if (ts.isConditionalExpression(expr)) {
      const a = methodValue(expr.whenTrue, true, seen), b = methodValue(expr.whenFalse, true, seen);
      if (a.text === b.text && a.absent === b.absent) return a;
    }
    return {text: dynamic(expr), source: expr, options: true};
  }

  function messageType(expr?: ts.Expression): string {
    if (!expr) return dynamic();
    const value = initializer(expr) ?? expr;
    if (ts.isObjectLiteralExpression(value)) {
      const tag = property(value, 'type') ?? property(value, 'method');
      return tag ? path(tag) : dynamic(expr);
    }
    return path(value);
  }

  function observe(call: Call, wire: Transport) {
    const args = call.arguments ?? [];
    const target = args[wire.argument];
    const declaredSocket = wire.boundary === 'websocket' && wire.role === 'provider' && target && checker.getTypeAtLocation(target);
    const routes = wire.message ? [messageType(target)]
      : declaredSocket && declaredSocket.isStringLiteral() ? [declaredSocket.value] : routeVariants(target);
    if (wire.boundary==='runtime-rpc' && wire.role==='consumer' && routes.includes('product.call') && args[wire.argument+1] && ts.isObjectLiteralExpression(args[wire.argument+1])) {
      const method=property(args[wire.argument+1] as ts.ObjectLiteralExpression,'method');
      if (method && ts.isStringLiteralLike(method)) add(call,'runtime-product-call','consumer',method.text,compact(call.expression));
    }
    if (boundaryIsRuntime(wire.boundary) && target) {
      if (wire.role === 'provider' && publicRuntimeRegistration(target, checker)) {
        for (const method of runtimeMethods) add(call,wire.boundary,'provider',method,compact(call.expression));
        return;
      }
      const decl=checker.getSymbolAtLocation(target)?.valueDeclaration;
      const loop=decl && ts.isVariableDeclaration(decl) && decl.parent.parent;
      if (loop && ts.isForOfStatement(loop) && ts.isArrayLiteralExpression(loop.expression) && loop.expression.elements.every(ts.isStringLiteralLike)) {
        routes.splice(0,routes.length,...loop.expression.elements.map(e=>(e as ts.StringLiteralLike).text));
      }
      const tail = ts.isTemplateExpression(target) ? target.templateSpans.at(-1)?.expression
        : ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.PlusToken ? target.right : undefined;
      if (tail && routes.length===1 && routes[0].endsWith(dynamic(tail))) {
        const t=checker.getTypeAtLocation(tail);
        if (t.isUnion() && t.types.every(v=>v.isStringLiteral()))
          routes.splice(0,1,...t.types.map(v=>routes[0].slice(0,-dynamic(tail).length)+(v as ts.StringLiteralType).value));
      }
    }
    const route = routes[0];
    let boundary = wire.boundary;
    let method: ReturnType<typeof methodValue> | undefined;
    if (wire.method) {
      const m = wire.method;
      if ('fixed' in m) method = {text: m.fixed};
      else {
        const input = args['options' in m ? m.options : m.value];
        const omitted = !input || (ts.isIdentifier(input) && input.text === 'undefined');
        method = omitted && m.fallback ? {text: m.fallback} : methodValue(input, 'options' in m);
      }
      if (/^\/im(?:\/|$)/.test(route) || route === '/health') boundary = 'im-http';
      else if (/^\/desktop(?:\/|$)/.test(route)) boundary = 'desktop-http';
      else if (/^https?:\/\/(?:localhost|127\.0\.0\.1)(?::[^/]*)?\/desktop\//.test(route)) boundary = 'desktop-http';
      else if (/^https?:\/\/[a-z0-9.-]+(?::\d+)?(?:\/|$)/i.test(route)) boundary = 'external-http';
    }
    if (method && wire.directBody && wire.method && 'options' in wire.method && wire.role === 'consumer') {
      const options = args[wire.method.options];
      const value = options && (initializer(options) ?? options);
      // Only diagnose omissions we can prove. An opaque spread or body expression is checked at send time.
      if (value && ts.isObjectLiteralExpression(value) &&
        value.properties.every(field => !ts.isSpreadAssignment(field) && field.name && !ts.isComputedPropertyName(field.name) && field.name.getText().replace(/['"]/g, '') !== 'body')) {
        for (const targetPath of routes) {
          const sample = targetPath.split('?')[0].replace(/<dynamic: encodeURIComponent\([^>]+\)>/g, 'param');
          if (!sample.startsWith('/im/') || sample.includes('<dynamic:')) continue;
          const template = matchImHttpRoute(method.text, sample);
          if (template && imHttpRequestBody(method.text, template) === 'json') {
            add(call, 'missing-json-body', 'consumer', method.text + ' ' + template, compact(call.expression));
          }
        }
      }
    }
    for (const variant of routes) {
      if (wire.role === 'consumer' && method && ['im-http','desktop-http'].includes(boundary) && !variant.includes('<dynamic:')) {
        const error = scriptQueryError(method.text,variant);
        if (error) add(call,'http-query-error','consumer',error,compact(call.expression));
      }
      add(call, boundary, wire.role, method ? `${method.text} ${variant}` : variant, compact(call.expression));
    }

    const param = target && parameter(target);
    if (!param || !ts.isFunctionLike(param.parent)) return;
    const fn = param.parent;
    const name = fn.name ?? ((ts.isVariableDeclaration(fn.parent) || ts.isPropertyAssignment(fn.parent)) ? fn.parent.name : undefined);
    const symbol = name && checker.getSymbolAtLocation(name);
    if (!symbol) return;
    const next: Transport = {...wire, argument: fn.parameters.indexOf(param), directBody: false};
    if (method) {
      const forwarded = method.source && parameter(method.source);
      if (forwarded?.parent === fn) {
        const index = fn.parameters.indexOf(forwarded);
        const fallback = forwarded.initializer ? methodValue(forwarded.initializer, Boolean(method.options)).text : undefined;
        next.method = method.options ? {options: index, fallback} : {value: index, fallback};
        // Only an unchanged options parameter lets the caller prove that the wrapper omitted the body.
        if (wire.directBody && wire.method && 'options' in wire.method && method.source === args[wire.method.options]) {
          next.directBody = true;
        }
      } else next.method = {fixed: method.text};
    }
    const key = JSON.stringify(next);
    let known = wrappers.get(symbol);
    if (!known) wrappers.set(symbol, known = new Set());
    if (known.has(key)) return;
    known.add(key);
    for (const caller of references.get(symbol) ?? []) queue.push({call: caller, wire: next});
  }

  function htmlScripts(node: ts.Expression, seen = new Set<ts.Node>()) {
    if (seen.has(node)) return;
    seen.add(node);
    const value = initializer(node);
    if (value) { htmlScripts(value, seen); return; }
    if (ts.isCallExpression(node)) {
      if (member(node.expression) === 'replace' && node.arguments[1]) htmlScripts(node.arguments[1], seen);
      return;
    }
    const segments: ts.Node[] = [];
    if (ts.isTemplateExpression(node)) {
      segments.push(node.head, ...node.templateSpans.map(s => s.literal));
      for (const span of node.templateSpans) htmlScripts(span.expression, seen);
    } else if (ts.isStringLiteralLike(node)) segments.push(node);
    for (const segment of segments) {
      const html = (segment as ts.StringLiteralLike).text;
      for (const tag of html.matchAll(/<script\b([^>]*)>/gi)) {
        if (!/\btype\s*=\s*["']application\/json["']/i.test(tag[1])) continue;
        const id = /\bid\s*=\s*["']([^"']+)["']/i.exec(tag[1]);
        add(segment, 'host-bridge', 'provider', id?.[1] ?? dynamic(segment), 'HTML script[type="application/json"]');
      }
    }
  }

  function embeddedMessages(node: ts.StringLiteralLike) {
    // Static JS enclosed in HTML literals is a separate JavaScript program (e.g. iframe srcDoc).
    for (const match of node.text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      const body = match[1];
      if (!body.includes('postMessage') && !body.includes('addEventListener')) continue;
      const source = ts.createSourceFile('embedded.js', body, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      function inspect(part: ts.Node) {
        if (ts.isCallExpression(part)) {
          const key = member(part.expression);
          if (key === 'postMessage' || (key === 'addEventListener' && part.arguments[0] && ts.isStringLiteralLike(part.arguments[0]) && part.arguments[0].text === 'message')) {
            const first = part.arguments[0];
            const tag = first && ts.isObjectLiteralExpression(first) ? property(first,'type') : first;
            const op = key === 'postMessage' && tag && ts.isStringLiteralLike(tag) ? tag.text : dynamic(part.arguments[key === 'postMessage' ? 0 : 1]);
            add(node,'host-bridge', key === 'postMessage' ? 'consumer' : 'provider',op,compact(part.expression));
          }
        }
        ts.forEachChild(part, inspect);
      }
      inspect(source);
    }
  }

  function visit(node: ts.Node) {
    recordProductHandler(node,checker,add);
    checkHttpFailure(node,add);
    recordRelayWire(node,add);
    recordWindowBridge(node,checker,add);
    recordRawHttpQuery(node,checker,add);
    recordWindowsHostCall(node,checker,add);
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)
      && node.moduleSpecifier.text.startsWith('@nano/')) {
      const dependency = node.moduleSpecifier.text;
      const names = ts.isImportDeclaration(node) ? node.importClause?.namedBindings : node.exportClause;
      if (names && (ts.isNamedImports(names) || ts.isNamedExports(names))) {
        for (const item of names.elements) {
          add(item,'package-export','consumer',dependency + '#' + (item.propertyName ?? item.name).text,item.name.text);
        }
      } else add(node,'package-export','consumer',dependency,dependency);
    }
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith('@nano/') && node.importClause?.name) {
      add(node,'package-export','consumer',node.moduleSpecifier.text + '#default',node.importClause.name.text);
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0]
        && ts.isStringLiteral(node.arguments[0]) && node.arguments[0].text.startsWith('@nano/')) {
      add(node,'package-export','consumer',node.arguments[0].text,'import()');
    }
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) calls.push(node);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
        && ts.isPropertyAccessExpression(node.left) && ['pathname','href'].includes(node.left.name.text)) {
      const symbol = checker.getSymbolAtLocation(node.left.expression);
      if (symbol) {
        const writes = urlWrites.get(symbol);
        if (writes) writes.push(node); else urlWrites.set(symbol,[node]);
      }
    }
    if (ts.isStringLiteralLike(node) && node.text.includes('<script')) embeddedMessages(node);
    if (ts.isCallExpression(node) && node.expression.getText() === 'handle'
        && node.getSourceFile().fileName.endsWith('/apps/node/src/local-admin-cli.ts') && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
      add(node,'desktop-local-cli','provider',localAdminArgv(node.arguments[0].text) ?? 'local-admin ' + node.arguments[0].text,'handle');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken
        && ['method','msg.method'].includes(node.left.getText())
        && node.getSourceFile().fileName.endsWith('/apps/node/src/local-bridge.ts')
        && ts.findAncestor(node, n => ts.isMethodDeclaration(n) && n.name.getText() === 'dispatchLine')) {
      const value = checker.getTypeAtLocation(node.right);
      if (value.isStringLiteral()) add(node,'desktop-local-ipc','provider',value.value,'LocalNodeBridge.dispatchLine');
    }
    if (ts.isElementAccessExpression(node) && node.expression.getText() === 'window' && node.argumentExpression) {
      const key = checker.getTypeAtLocation(node.argumentExpression);
      if (key.isStringLiteral() && key.value === desktopBootGlobal) {
        const assigned = ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
        add(node, 'host-bridge', assigned ? 'provider' : 'consumer', desktopBootGlobal, compact(node));
      }
    }
    if (ts.isPropertyAccessExpression(node)) {
      const key = node.name.text;
      const recv = node.expression.getText();
      const assigned = ts.isBinaryExpression(node.parent) && node.parent.left === node && node.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken;
      if (recv === 'window' && (/^__\w+__$/.test(key) || /^nano[A-Z]/.test(key))) {
        add(node, 'host-bridge', assigned ? 'provider' : 'consumer', key, compact(node));
      }
      if (key === 'onmessage' && assigned) {
        const ws = /socket/i.test(recv);
        add(node, ws ? 'websocket' : 'host-bridge', 'provider', dynamic(node.parent.right), compact(node));
      }
    }
    ts.forEachChild(node, visit);
  }
  for (const name of names) {
    const source = program.getSourceFile(name);
    if (source) visit(source);
  }

  for (const call of calls) {
    const expr = call.expression;
    const symbol = bound(expr);
    if (symbol) {
      const refs = references.get(symbol);
      if (refs) refs.push(call); else references.set(symbol, [call]);
    }
    const decl = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    const origin = decl?.getSourceFile().fileName ?? '';
    const name = symbol?.getName() ?? member(expr);
    const key = member(expr);
    const args = call.arguments ?? [];
    const browser = /\/lib\.(dom|webworker)\.d\.ts$/.test(origin);
    const builtin = (pkg: string) => origin.endsWith(`/@types/node/${pkg}.d.ts`) || origin.endsWith(`/@types/node/${pkg}/promises.d.ts`);
    const receiver = ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr) ? expr.expression : undefined;
    const enqueue = (boundary: string, role: SourceFinding['role'], argument = 0, message = false) => queue.push({call, wire:{boundary, role, argument, message}});
    if (ts.isNewExpression(call) && name === 'RpcPeer' && origin.endsWith('/dsh-integration/src/rpc.ts')
        && !call.getSourceFile().fileName.endsWith('/dsh-integration/src/rpc.ts')) {
      add(call,'runtime-wire-error','consumer','direct RpcPeer construction outside the declared protocol',compact(expr));
    }
    if (builtin('fs') && name === 'writeSync' && args[0]?.getText() === '1' && args[1]) {
      function scanPreload(node:ts.Node) {
        if (ts.isObjectLiteralExpression(node) && property(node,'jsonrpc')) {
          const method=property(node,'method');
          add(node,'runtime-notification','consumer',method && ts.isStringLiteralLike(method) ? method.text : dynamic(method),compact(expr));
        }
        ts.forEachChild(node,scanPreload);
      }
      scanPreload(args[1]);
    }
    if (key==='call' && declarationOwner(decl)==='ProductBridge' && args[0]) {
      const t=checker.getTypeAtLocation(args[0]);
      const types=t.isUnion()?t.types:[t];
      for (const item of types) add(call,'runtime-product-call','consumer',item.isStringLiteral()?item.value:dynamic(args[0]),compact(expr));
    }
    const callable=ts.isIdentifier(expr) && checker.getTypeAtLocation(expr).getCallSignatures()[0]?.declaration;
    if (callable && declarationOwner(callable)==='RuntimeRequest' && callable.getSourceFile().fileName.includes('/product-contracts/')) {
      enqueue('runtime-rpc','consumer');
    }
    if (browser && (ts.isNewExpression(call) && ['XMLHttpRequest','EventSource','WebTransport'].includes(name) ||
        name === 'sendBeacon' && declarationOwner(decl) === 'Navigator') ||
        (builtin('http') || builtin('https') || builtin('http2')) && ['get','request','connect'].includes(name)) {
      add(call,'raw-fetch','consumer',path(args[0]),compact(expr));
    }
    if (/\/im-bootstrap(?:\.d)?\.ts$/.test(origin) && (name === 'renderBootstrap' || name === 'readBootstrap')) {
      const contract = args[name === 'renderBootstrap' ? 0 : 1];
      const id = contract && checker.getTypeAtLocation(contract).getProperty('id');
      const type = id && checker.getTypeOfSymbolAtLocation(id, contract);
      add(call, 'host-bridge', name === 'renderBootstrap' ? 'provider' : 'consumer',
        type?.isStringLiteral() ? type.value : dynamic(contract), compact(expr));
    } else if (name === 'fetchImHttp' && /\/im-http-wire(?:\.d)?\.ts$/.test(origin)
      || (name === 'authFetch' || name === 'authFetchJson') && origin.endsWith('/features/auth/auth-fetch.ts')) {
      const destination = args[0] && path(args[0]);
      // Business calls must take their destination from the operation that owns its request and reply.
      if (destination?.startsWith('/im/v1/') && !call.getSourceFile().fileName.includes('/packages/product-contracts/')) {
        add(call,'unbound-im-request','consumer',destination,compact(expr));
      }
      queue.push({call, wire:{boundary:'im-http',role:'consumer',argument:0,method:{options:1},directBody:true}});
    } else if (name === 'fetch' && (browser || origin.includes('/@types/node/web-globals/fetch') || origin.includes('/undici-types/'))) {
      add(call, 'raw-fetch', 'consumer', path(args[0]), compact(expr));
      queue.push({call, wire:{boundary:'http', role:'consumer', argument:0, method:{options:1},directBody:true}});
    } else if (ts.isNewExpression(call) && ((name === 'WebSocket' && browser) || /\/@types\/ws\//.test(origin) && ['WebSocket','default'].includes(name))) {
      enqueue('websocket', 'consumer');
    } else if (ts.isNewExpression(call) && browser && ['BroadcastChannel', 'MessageChannel'].includes(name)) {
      add(call, 'host-bridge', 'both', args[0] ? path(args[0]) : name, compact(expr));
    } else if (key === 'postMessage' || (key === 'addEventListener' && args[0] && path(args[0]) === 'message')) {
      if (key === 'postMessage') enqueue('host-bridge', 'consumer', 0, true);
      else add(call, 'host-bridge', 'provider', dynamic(args[1]), compact(expr));
    } else if (key === 'send' && receiver) {
      if (browser && declarationOwner(decl) === 'WebSocket' || /\/@types\/ws\//.test(origin)) enqueue('websocket','consumer',0,true);
      if (args[0]) htmlScripts(args[0]);
    } else if (key === 'get' && args[1] && ts.isObjectLiteralExpression(args[1]) && property(args[1],'websocket')?.kind === ts.SyntaxKind.TrueKeyword) {
      enqueue('websocket','provider');
    } else if (builtin('net') && ['connect','createConnection','createServer'].includes(name)) {
      const local = /\/apps\/node\/src\/local-(?:admin(?:-bridge)?|bridge)\.ts$/.test(call.getSourceFile().fileName);
      enqueue(local ? 'desktop-local-ipc' : 'ipc', name === 'createServer' ? 'provider' : 'consumer');
    } else if (builtin('child_process') && ['spawn','exec','execFile','fork','spawnSync','execSync','execFileSync'].includes(name)) {
      enqueue('subprocess', 'consumer');
      if (args[0] && path(args[0]) === 'curl') {
        // argv is visible even when asset URLs come from the release manifest at runtime.
        const argv = args[1];
        const operands = argv && ts.isArrayLiteralExpression(argv) ? argv.elements : [];
        const targets = operands.filter(arg => !ts.isStringLiteralLike(arg) || /^https?:/.test(arg.text)).map(compact);
        add(call,'http','consumer',`<dynamic: curl argv ${targets.join(', ') || compact(argv ?? call)}>`,compact(expr));
      }
    } else if (builtin('http') || builtin('https')) {
      if (name === 'createServer') enqueue('http', 'provider');
      else if (['request','get'].includes(name)) enqueue('http','consumer');
    } else if ((key === 'on' || key === 'once') && args[0] && path(args[0]) === 'message' && receiver) {
      const ws = checker.typeToString(checker.getTypeAtLocation(receiver)).includes('WebSocket');
      if (ws) add(call, 'websocket', 'provider', dynamic(args[1]), compact(expr));
    } else if (builtin('readline') && name === 'createInterface') {
      const input = args[0] && ts.isObjectLiteralExpression(args[0]) ? property(args[0],'input') : undefined;
      const stream = input?.getText() ?? '';
      const boundary = /\b(?:stdin|stdout|stderr)\b/.test(stream) ? 'stdio' : stream === 'socket' ? 'ipc' : 'line-stream';
      add(call, boundary, 'consumer', dynamic(input ?? args[0]), compact(expr));
    } else if (/\/apps\/node\/src\/local-admin(?:-bridge)?\.ts$/.test(call.getSourceFile().fileName)
        && (key === 'write' && receiver && args[0] || key === 'sendBridgeRpcFrame' && !receiver && args[1])) {
      let obj: ts.Expression | undefined;
      if (key === 'sendBridgeRpcFrame') {
        obj = initializer(args[1]) ?? args[1];
      } else {
        const frame = ts.isBinaryExpression(args[0]) ? args[0].left : args[0];
        if (ts.isCallExpression(frame) && frame.expression.getText() === 'JSON.stringify') obj = frame.arguments[0];
      }
      if (obj) {
        const method = ts.isObjectLiteralExpression(obj) && property(obj, 'method');
        const type = method && checker.getTypeAtLocation(method);
        add(call,'desktop-local-ipc','consumer',type && type.isStringLiteral() ? type.value : messageType(obj),compact(expr));
      }
    } else if (key === 'write' && receiver && /^(?:process\.(?:stdout|stderr)|[\w.]+\.stdin)$/.test(receiver.getText())) {
      add(call, 'stdio', 'provider', dynamic(args[0]), compact(expr));
    } else if (['request','handle','notify','onNotification','requestNode'].includes(key)) {
      const owner = declarationOwner(decl);
      const sig = checker.getTypeAtLocation(expr).getCallSignatures()[0]?.declaration;
      const type = sig && (ts.isFunctionTypeNode(sig) && ts.isTypeAliasDeclaration(sig.parent) ? sig.parent.name.text : declarationOwner(sig));
      if (type === 'NodeRequest') enqueue('node-rpc', 'consumer', 1);
      else if (['RpcPeer','RuntimeSupervisor','RuntimePort','PartitionRuntime','RuntimePartitions'].includes(owner) || type === 'RuntimeRequest'
          || owner==='Runtime' && origin.endsWith('/apps/node/src/model-setup.ts')) {
        if (key === 'onNotification') recordRuntimeListener(args[0],checker,add);
        else enqueue(key==='notify' ? 'runtime-notification' : 'runtime-rpc', key === 'handle' ? 'provider' : 'consumer');
      } else if (['RelayPort','WebRelayConnection'].includes(owner)) enqueue('websocket','consumer');
    }
    if (key === 'parse' && receiver?.getText() === 'JSON' && args[0]) {
      function inspectText(node: ts.Node) {
        if (ts.isPropertyAccessExpression(node) && node.name.text === 'textContent') {
          const lookup = initializer(node.expression) ?? node.expression;
          if (ts.isCallExpression(lookup) && member(lookup.expression) === 'getElementById') add(lookup,'host-bridge','consumer',path(lookup.arguments[0]),compact(lookup.expression));
        }
        ts.forEachChild(node, inspectText);
      }
      inspectText(args[0]);
    }
  }
  for (let i = 0; i < queue.length; i++) observe(queue[i].call, queue[i].wire);
  return [...findings.values(), ...publicProviders(program,entries)];
}
