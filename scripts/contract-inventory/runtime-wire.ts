import ts from 'typescript';
import {runtimeMethods, runtimeNotifications, runtimeControlMethods, evaluationControl, productCalls} from '../../packages/product-contracts/src/runtime-rpc.js';
import type {SourceFinding} from './source.js';

type Report = (node:ts.Node, boundary:string, role:SourceFinding['role'], operation:string, symbol:string) => void;

/** Read the actual event name in a consuming listener, independently of the sender's table. */
export function recordRuntimeListener(callback:ts.Expression | undefined, checker:ts.TypeChecker, report:Report) {
  if (!callback || (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))) return;
  const parameter = callback.parameters[0];
  if (!parameter || !ts.isIdentifier(parameter.name)) return;
  const parameterSymbol = checker.getSymbolAtLocation(parameter.name);
  const methodNames = new Set<ts.Symbol | undefined>(parameter.dotDotDotToken ? [] : [parameterSymbol]);
  function visit(node:ts.Node) {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isArrayBindingPattern(node.name)
        && checker.getSymbolAtLocation(node.initializer) === parameterSymbol) {
      const first = node.name.elements[0];
      if (first && ts.isBindingElement(first)) methodNames.add(checker.getSymbolAtLocation(first.name));
    }
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(node.operatorToken.kind)) {
      for (const [name, literal] of [[node.left,node.right],[node.right,node.left]]) {
        if (ts.isIdentifier(name) && methodNames.has(checker.getSymbolAtLocation(name)) && ts.isStringLiteralLike(literal)) {
          report(literal, 'runtime-notification', 'provider', literal.text, 'onNotification');
        }
      }
    }
    if (ts.isSwitchStatement(node) && ts.isIdentifier(node.expression) && methodNames.has(checker.getSymbolAtLocation(node.expression))) {
      for (const c of node.caseBlock.clauses) if (ts.isCaseClause(c) && ts.isStringLiteralLike(c.expression))
        report(c, 'runtime-notification', 'provider', c.expression.text, 'onNotification');
    }
    ts.forEachChild(node,visit);
  }
  visit(callback.body);
}

/** Only "for (const method of runtimeMethods)" registers the complete public table. */
export function publicRuntimeRegistration(arg:ts.Expression, checker:ts.TypeChecker): boolean {
  const decl=checker.getSymbolAtLocation(arg)?.valueDeclaration;
  if (!decl || !ts.isVariableDeclaration(decl)) return false;
  const loop=decl.parent.parent;
  if (!ts.isForOfStatement(loop) || !ts.isIdentifier(loop.expression)) return false;
  let symbol=checker.getSymbolAtLocation(loop.expression);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol=checker.getAliasedSymbol(symbol);
  return symbol?.name==='runtimeMethods' && /\/product-contracts\/(?:src|lib)\/runtime-rpc(?:\.d)?\.ts$/.test(symbol.valueDeclaration?.getSourceFile().fileName ?? '');
}

// These diagnostic methods are exercised exclusively by repository-owned real subprocess clients.
export const runtimeDiagnostics = new Map<string, readonly string[]>([
  ['packages/dsh-integration/tests/runtime-wire-contract.test.ts',['pa.authorization']],
  ['packages/dsh-integration/tests/workflow-lifecycle.test.ts',['workflow.read','workflow.control','workflow.catalog','session.status']],
  ['packages/dsh-integration/tests/personal-security.test.ts',['pa.evidence']],
  ['packages/dsh-integration/tests/cron.test.ts',['session.capabilities','schedule.enabled','schedule.evidence','configuration.features']],
  ['packages/dsh-integration/tests/memory-runtime.test.ts',['configuration.role']],
]);

const prefix = 'packages/dsh-integration/src/';
const evaluationDrivers = {
  'evaluation.ts':['history.append','initializeHistory','prepare','idle','audit'],
  'evaluation/halo.ts':['beginTurn','idle','readRole','readMemory','gitMemoryLog','consolidationIssues','exportDreamingState','mountApps','unmountApps'],
  'evaluation/dolphinbench.ts':['initRoot','advanceClock','rolloverWindow','beginTurn','idle','mountApps','unmountApps'],
} satisfies Record<string, (keyof typeof evaluationControl)[]>;

/** Only direct comparisons that dispatch by a ProductCall's method register a tool route. */
export function recordProductHandler(node: ts.Node, checker:ts.TypeChecker, report:Report) {
  if (!(ts.isIfStatement(node) || ts.isConditionalExpression(node))) return;
  function match(expr:ts.Expression) {
    if (!ts.isBinaryExpression(expr)) return;
    if (expr.operatorToken.kind===ts.SyntaxKind.BarBarToken) {match(expr.left);match(expr.right);return;}
    if (expr.operatorToken.kind!==ts.SyntaxKind.EqualsEqualsEqualsToken || !ts.isPropertyAccessExpression(expr.left)
        || expr.left.name.text!=='method' || !ts.isStringLiteralLike(expr.right)) return;
    const owner=checker.getSymbolAtLocation(expr.left.name)?.valueDeclaration;
    if (owner && ts.isInterfaceDeclaration(owner.parent) && owner.parent.name.text==='ProductCall')
      report(expr,'runtime-product-call','provider',expr.right.text,'ProductCall.method');
  }
  if (ts.isConditionalExpression(node)) match(node.condition);
  else if (!ts.isThrowStatement(node.thenStatement)) match(node.expression);
}

const requests = new Set<string>([...runtimeMethods,...Object.keys(runtimeControlMethods),...Object.keys(evaluationControl)]);
const tools = new Set(Object.keys(productCalls));
const notices = new Set(Object.keys(runtimeNotifications));

/** Reconcile the shipped wire call sites. Raw observation counts alone cannot detect drift. */
export function compareRuntimeWireSources(rows: readonly SourceFinding[]) {
  const errors:string[]=[];
  const relevant=rows.filter(r=>['runtime-rpc','runtime-notification','runtime-wire-error','runtime-product-call'].includes(r.boundary));
  for (const r of relevant) {
    if (r.boundary==='runtime-wire-error') errors.push(`${r.file}:${r.line} ${r.operation}`);
    else if (!r.operation.includes('<dynamic:') && !(r.boundary==='runtime-rpc'?requests:r.boundary==='runtime-product-call'?tools:notices).has(r.operation))
      errors.push(`${r.file}:${r.line} unknown ${r.boundary} ${r.operation}`);
  }
  for (const [boundary,names] of [['runtime-rpc',requests],['runtime-notification',notices],['runtime-product-call',tools]] as const) {
    for (const name of names) for (const role of ['consumer','provider'] as const) {
      if (!relevant.some(r=>r.boundary===boundary && r.role===role && r.operation===name))
        errors.push(`missing ${boundary} ${role} ${name}`);
    }
  }
  for (const [driver,operations] of Object.entries(evaluationDrivers)) {
    const plugin=driver==='evaluation.ts' ? 'evaluation/runtime.ts' : driver.replace('.ts','-runtime.ts');
    for (const method of operations) {
      const host=['mountApps','unmountApps'].includes(method) ? 'evaluation/mcp-apps.ts' : plugin;
      for (const [file,role] of [[driver,method==='history.append'?'provider':'consumer'],[host,method==='history.append'?'consumer':'provider']]) {
        if (!relevant.some(r=>r.boundary==='runtime-rpc' && r.file===prefix+file && r.role===role && r.operation===method))
          errors.push(`missing evaluation ${role} ${method} in ${file}`);
      }
    }
  }
  return errors.sort();
}
