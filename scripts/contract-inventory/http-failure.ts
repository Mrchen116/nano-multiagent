import ts from 'typescript';
import type { SourceFinding } from './source.js';

type Report = (node: ts.Node, boundary: string, role: SourceFinding['role'], operation: string, symbol: string) => void;

/** Verify the typed payload at every explicit Fastify error send, including seldom-exercised routes. */
export function httpFailureChecks(program: ts.Program, checker: ts.TypeChecker) {
  const source = program.getSourceFiles().find(file => file.fileName.endsWith('/product-contracts/src/im-http-error.ts'));
  const alias = source?.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'ImHttpErrorEnvelope');
  const envelope = alias && checker.getTypeAtLocation(alias);

  function errorStatus(value: ts.Expression): boolean {
    if (ts.isConditionalExpression(value)) return errorStatus(value.whenTrue) && errorStatus(value.whenFalse);
    return ts.isNumericLiteral(value) && Number(value.text) >= 400 && Number(value.text) < 600;
  }

  return (node: ts.Node, report: Report) => {
    if (!envelope || !ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) ||
        node.expression.name.text !== 'send' || !node.arguments[0] ||
        !node.getSourceFile().fileName.includes('/apps/im-server/src/')) return;
    let chain = node.expression.expression;
    while (ts.isCallExpression(chain) && ts.isPropertyAccessExpression(chain.expression)) {
      const name = chain.expression.name.text;
      if (name === 'type' && chain.arguments[0] && ts.isStringLiteral(chain.arguments[0]) && chain.arguments[0].text.startsWith('text/html')) return;
      if (['code','status'].includes(name) && chain.arguments[0] && errorStatus(chain.arguments[0])) {
        const payload = checker.getTypeAtLocation(node.arguments[0]);
        if (!checker.isTypeAssignableTo(payload, envelope) || payload.getProperties().some(p => !envelope.getProperty(p.name)))
          report(node, 'http-error-envelope', 'provider', 'HTTP rejection does not match imHttpError', name);
        return;
      }
      chain = chain.expression.expression;
    }
  };
}
