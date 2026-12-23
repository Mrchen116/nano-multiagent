import ts from 'typescript';
import {gatewayOperationNames} from '../../packages/product-contracts/src/im-chat-frames.js';
import {gatewayInputs} from '../../packages/product-contracts/src/im-gateway-inputs.js';
import {nodeCommands} from '../../packages/product-contracts/src/node-rpc.js';
import type {SourceFinding} from './source.js';
import {z} from 'zod';

type Emit = (node:ts.Node,boundary:string, role:SourceFinding['role'], operation:string,symbol:string) => void;

function dispatchCondition(node:ts.Node): boolean {
  const parent=node.parent;
  if (ts.isBinaryExpression(parent) && parent.right===node && parent.left.getText()==='type' &&
      parent.operatorToken.kind===ts.SyntaxKind.EqualsEqualsEqualsToken) {
    // Only the selecting branch counts. Authorization and write tracking also compare these names.
    return ts.isIfStatement(parent.parent) && parent.parent.expression===parent;
  }
  if (!ts.isArrayLiteralExpression(parent) || !ts.isPropertyAccessExpression(parent.parent)) return false;
  const call=parent.parent.parent;
  return ts.isCallExpression(call) && parent.parent.name.text==='includes' && call.arguments[0]?.getText()==='type' &&
    ts.isIfStatement(call.parent) && call.parent.expression===call;
}

function requiredFields(schema:z.ZodType): string[] {
  if (schema instanceof z.ZodObject) return Object.entries(schema.shape)
    .filter(([,field])=>!(field as z.ZodType).safeParse(undefined).success).map(([name])=>name);
  if (schema instanceof z.ZodUnion) {
    const alternatives=schema.options.map(field=>requiredFields(field as z.ZodType));
    return (alternatives[0]??[]).filter(key=>alternatives.every(fields=>fields.includes(key)));
  }
  return [];
}

/** Inspect the inbound branch, sending adapter and any mandatory keys provably absent at a static call site. */
export function recordGatewayRequest(node:ts.StringLiteralLike, add:Emit) {
  const file=node.getSourceFile().fileName, name=node.text, p=node.parent;
  const pa=file.endsWith('/apps/im-server/src/personal-agent.ts');
  const main=file.endsWith('/apps/im-server/src/gateway.ts');
  const delegated=file.endsWith('/apps/im-server/src/server.ts');
  if (pa && ts.isCaseClause(p) && p.expression===node && ts.isSwitchStatement(p.parent.parent) &&
      p.parent.parent.expression.getText()==='type') add(node,'gateway-request','provider',name,'PersonalAgents.handle');
  if ((delegated || main) && dispatchCondition(node)) {
    const owner=ts.findAncestor(node,n=>ts.isMethodDeclaration(n) || ts.isArrowFunction(n));
    if (main && owner && ts.isMethodDeclaration(owner) && owner.name.getText()==='handleFrame') {
      // Delegated channel/event operations must be present in the eventual business handler.
      if (!/^(?:channels?\.|event[._])/.test(name)) add(node,'gateway-request','provider',name,'Gateway.handleFrame');
    } else if (delegated && owner && ts.isArrowFunction(owner) && ts.isBinaryExpression(owner.parent) &&
        /\.(?:channelHandler|eventSourceHandler)$/.test(owner.parent.left.getText())) {
      add(node,'gateway-request','provider',name,owner.parent.left.getText());
    }
  }
  if (!/\/(?:apps\/node|packages\/(?:personal-assistant|channels))\/src\//.test(file)) return;
  let args:ts.Expression|undefined;
  if (ts.isCallExpression(p)) {
    const callee=p.expression.getText();
    const personal=(callee==='this.request' && file.endsWith('/personal-assistant.ts') || callee.endsWith('.personal.request')) && p.arguments[1]===node;
    // A formatted request chain can contain newlines or comments between relay and request.
    const receiver = ts.isPropertyAccessExpression(p.expression) && p.expression.name.text === 'request'
      ? p.expression.expression : undefined;
    const onRelay = receiver && (ts.isIdentifier(receiver) && receiver.text === 'relay' ||
      ts.isPropertyAccessExpression(receiver) && receiver.name.text === 'relay');
    const relay=(onRelay || callee==='this.enqueue' &&
        /\/(?:event-sources|managed-channels)\.ts$/.test(file)) && p.arguments[0]===node;
    if (!personal && !relay) return;
    args=p.arguments[personal?2:1];
    add(node,'gateway-request','consumer',name,callee);
    if (!Object.hasOwn(gatewayInputs,name) || args && (!ts.isObjectLiteralExpression(args) || args.properties.some(ts.isSpreadAssignment))) return;
    const keys=ts.isObjectLiteralExpression(args??node) ? new Set((args as ts.ObjectLiteralExpression).properties.map(f=>f.name?.getText().replace(/^['"]|['"]$/g,''))) : new Set();
    if (personal) keys.add('agent_id');  // The trusted PA binding supplies the identity.
    for (const field of requiredFields(gatewayInputs[name as keyof typeof gatewayInputs])) if (!keys.has(field))
      add(node,'gateway-request-error','consumer',name+' lacks '+field,callee);
  } else if (file.endsWith('/packages/channels/src/index.ts') && ts.isPropertyAssignment(p) && p.name.getText()==='type' &&
      ts.isObjectLiteralExpression(p.parent) && ts.isCallExpression(p.parent.parent) && p.parent.parent.expression.getText()==='this.enqueue') {
    add(node,'gateway-request','consumer',name,'WebRelayConnection.enqueue');
  }
}

export function compareGatewayRequests(rows:readonly SourceFinding[]): string[] {
  const observations=rows.filter(row=>row.boundary==='gateway-request');
  const errors=rows.filter(row=>row.boundary==='gateway-request-error').map(row=>row.file+':'+row.line+' '+row.operation);
  const rpcReceipts=new Set<string>(Object.values(nodeCommands).map(op=>op.responseType));
  for (const row of observations) if (!gatewayOperationNames.has(row.operation) && !rpcReceipts.has(row.operation))
    errors.push(row.file+':'+row.line+' undeclared Node → IM operation '+row.operation);
  // These supported IM operations have no production sender in the current tree.
  // The real socket regression exercises them without inventing a product caller.
  const providerOnly = new Set(['agent.work.append','agent.config.boundary','pa.state']);
  for (const name of gatewayOperationNames) {
    if (!observations.some(row=>row.role==='provider' && row.operation===name)) errors.push('gateway: missing IM dispatcher for '+name);
    if (!providerOnly.has(name) && !observations.some(row=>row.role==='consumer' && row.operation===name))
      errors.push('gateway: missing Node sender for '+name);
  }
  return errors.sort();
}
