import {recordGatewayRequest,compareGatewayRequests} from './gateway-requests.js';
import ts from 'typescript';
import {nodeNotices} from '../../packages/product-contracts/src/im-chat-frames.js';
import {nodeCommands} from '../../packages/product-contracts/src/node-rpc.js';
import {userEventNames} from '../../packages/product-contracts/src/im-user-events.js';
import type {SourceFinding} from './source.js';

type Emit = (node:ts.Node,boundary:string,role:SourceFinding['role'],name:string,symbol:string)=>void;

/** Locate concrete publications and dispatch branches outside the declaration package. */
export function recordRelayWire(node: ts.Node, add: Emit) {
  const file = node.getSourceFile().fileName;
  if (!ts.isStringLiteralLike(node)) return;
  recordGatewayRequest(node,add);
  const p = node.parent;
  const name = node.text;
  if (file.includes('/apps/im-server/src/')) {
    if (ts.isPropertyAssignment(p) && p.name.getText()==='event_type') {
      add(node,'user-event','consumer',name,'event_type');
    } else if (ts.isPropertyAssignment(p) && p.name.getText()==='type') {
      // A notice can be built inline or in either arm of a conditional before Gateway.send.
      for (let outer: ts.Node | undefined=p.parent; outer && !ts.isStatement(outer); outer=outer.parent) {
        if (ts.isCallExpression(outer) && /\.send$/.test(outer.expression.getText()) && outer.arguments.length === 2) {
          add(node,'node-notice','consumer',name,'send'); break;
        }
        if (ts.isCallExpression(outer) && outer.expression.getText().endsWith('.chatEvent')) {
          add(node,'user-event','consumer',name,'chatEvent'); break;
        }
      }
    } else if (ts.isCallExpression(p) && p.expression.getText().endsWith('.event') && p.arguments[2] === node) {
      add(node,'user-event','consumer',name,'conversation event');
    }
  }
  if (!file.includes('/apps/node/src/') && !file.includes('/packages/personal-assistant/src/')) return;
  const dispatch = (expr:ts.Expression) => /^(?:frame|message)\.type$/.test(expr.getText());
  if (ts.isBinaryExpression(p) && p.right===node && dispatch(p.left) && p.operatorToken.kind===ts.SyntaxKind.EqualsEqualsEqualsToken ||
      ts.isArrayLiteralExpression(p) && ts.isPropertyAccessExpression(p.parent) && p.parent.name.text==='includes' &&
      ts.isCallExpression(p.parent.parent) && p.parent.parent.arguments[0] && dispatch(p.parent.parent.arguments[0])) {
    add(node,'node-notice','provider',name,'frame.type');
  }
}

export function compareRelayWire(rows: readonly SourceFinding[]) {
  const errors: string[] = compareGatewayRequests(rows);
  const notices = rows.filter(row => row.boundary === 'node-notice');
  for (const name of [...Object.keys(nodeNotices), 'relay.message']) {
    for (const role of ['consumer','provider'] as const) {
      if (!notices.some(row=>row.role===role && row.operation===name)) errors.push(`gateway: missing ${role} for ${name}`);
    }
  }
  for (const row of notices) {
    if (row.role==='consumer' && row.operation!=='relay.message' && !Object.hasOwn(nodeCommands,row.operation) && !Object.hasOwn(nodeNotices,row.operation)) {
      errors.push(`${row.file}:${row.line} unknown IM → Node operation ${row.operation}`);
    }
  }
  for (const row of rows) if (row.boundary==='user-event' && !userEventNames.has(row.operation)) {
    errors.push(`${row.file}:${row.line} undeclared IM user event ${row.operation}`);
  }
  return errors.sort();
}
