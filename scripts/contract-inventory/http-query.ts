import ts from 'typescript';
import {rustQueryTypeName} from './desktop-http.js';
import {desktopHttp, desktopQueries} from '../../packages/product-contracts/src/desktop-http.js';
import {getImQueryFields, matchImHttpRoute, validateHttpQuery} from '../../packages/product-contracts/src/im-http-routes.js';
import type {SourceFinding} from './source.js';

type Emit = (node:ts.Node, boundary:string, role:SourceFinding['role'], operation:string, symbol:string) => void;

/** Find reads of the incoming query outside the operation-bound readers. */
export function recordRawHttpQuery(node: ts.Node, checker: ts.TypeChecker, add: Emit) {
  if (!node.getSourceFile().fileName.includes('/apps/im-server/src/')) return;
  const access = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) ? node : undefined;
  const binding = ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent) ? node : undefined;
  if (!access && !binding) return;
  const key = access ? (ts.isPropertyAccessExpression(access) ? access.name.text
    : ts.isStringLiteralLike(access.argumentExpression) ? access.argumentExpression.text : undefined)
    : (binding!.propertyName ?? binding!.name).getText();
  if (key !== 'query' && key !== 'searchParams') return;
  const file = node.getSourceFile().fileName;
  const allowed = ts.findAncestor(node, parent => ts.isCallExpression(parent) && (
    (file.endsWith('/src/context.ts') && parent.expression.getText() === 'readImQuery') ||
    (file.endsWith('/src/server.ts') && parent.expression.getText() === 'validateImQuery') ||
    (key === 'searchParams' && (parent.expression.getText() === 'readImQuery' ||
      file.endsWith('/src/server.ts') && parent.expression.getText() === 'app.setNotFoundHandler'))
  ));
  if (allowed) return;
  const receiver = access ? access.expression : ts.isVariableDeclaration(binding!.parent.parent) ? binding!.parent.parent.initializer : undefined;
  const type = receiver ? checker.getTypeAtLocation(receiver) : checker.getTypeAtLocation(binding!.parent);
  const member = checker.getPropertyOfType(type, key);
  const httpRequest = member?.declarations?.some(d => /\/fastify\/types\/request\.d\.ts$/.test(d.getSourceFile().fileName));
  if (key === 'query' && !httpRequest && !checker.typeToString(type).includes('FastifyRequest')) return;
  if (key === 'searchParams') {
    // Outgoing third-party OAuth construction writes query fields to the Google URL.
    if (ts.isPropertyAccessExpression(node.parent) && ['set','append'].includes(node.parent.name.text)) return;
    if (checker.typeToString(type) !== 'URL') return;
  }
  add(node, 'http-query-error','provider', 'Read the incoming query through its operation', key);
}

/** Check a script's effective literal query including required keys when the script omits the entire query string. */
export function scriptQueryError(method: string, argument: string): string | undefined {
  const target = argument.match(/\/(?:im\/(?:v1|ws)|desktop\/(?:bootstrap|v1|ws|internal))[^\s"'`)]*/)?.[0];
  if (!target || argument.startsWith('<dynamic:') || !/^(?:GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(method)) return;
  const value = target.replace(/\$\{[^}]+\}|\$\w+|\{[^}]+\}/g,'id');
  const url = new URL(value,'http://localhost');
  const route = matchImHttpRoute(method, url.pathname);
  const local = Object.entries(desktopHttp).find(([,op]) => op.path === url.pathname && op.method === method);
  const fields = route ? getImQueryFields(method, route) : local
    ? desktopQueries[local[0] as keyof typeof desktopQueries] ?? {required:[],optional:[]} : undefined;
  if (!fields) return;
  try { validateHttpQuery(fields,url.searchParams,method + ' ' + url.pathname); }
  catch (error) { return (error as Error).message; }
}

/** The same TypeScript, Swift, Rust and shipped-script observations feed the CI inventory. */
export function compareHttpQuerySources(findings: readonly SourceFinding[]) {
  const errors = findings.filter(f => f.boundary === 'http-query-error').map(f => `${f.file}:${f.line} ${f.operation}`);
  const expected = new Map(Object.keys(desktopQueries).map(name => {
    const {method,path} = desktopHttp[name as keyof typeof desktopQueries];
    return [method+' '+path, rustQueryTypeName(name)];
  }));
  const extracted = new Map(findings.filter(f => f.boundary === 'desktop-query-extractor').map(f => [f.operation,f.symbol]));
  for (const mount of findings.filter(f => f.role === 'provider' && f.boundary === 'desktop-http')) {
    if (expected.get(mount.operation) !== extracted.get(mount.symbol)) {
      errors.push(`${mount.file}:${mount.line} ${mount.operation} handler ${mount.symbol} uses the wrong query declaration`);
    }
  }
  return errors.sort();
}
