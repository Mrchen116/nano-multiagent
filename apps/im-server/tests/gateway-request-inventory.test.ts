import ts from 'typescript';
import {readFileSync,globSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expect,it} from 'vitest';
import {z} from 'zod';
import {checkNodeChatOperation,checkGatewayReply} from '@nano/product-contracts/im-chat-http';
import {compareGatewayRequests,recordGatewayRequest} from '../../../scripts/contract-inventory/gateway-requests.js';
import type {SourceFinding} from '../../../scripts/contract-inventory/source.js';

function observe(path:string,code:string): SourceFinding[] {
  const rows:SourceFinding[]=[];
  const source=ts.createSourceFile(path,code,ts.ScriptTarget.Latest,true);
  function visit(node:ts.Node) {
    if (ts.isStringLiteralLike(node)) recordGatewayRequest(node,(n,boundary,role,operation,symbol)=>
      rows.push({file:path,line:source.getLineAndCharacterOfPosition(n.getStart()).line+1,boundary,role,operation,symbol}));
    ts.forEachChild(node,visit);
  }
  visit(source);
  return rows;
}

it('rejects missing gateway dispatch, missing mandatory sender fields, and undeclared PA operations in real source discovery',()=>{
  const root=fileURLToPath(new URL('../../../',import.meta.url));
  const rows=['apps/node','apps/im-server','packages/personal-assistant','packages/channels']
    .flatMap(dir=>globSync(dir+'/src/**/*.ts',{cwd:root})).flatMap(file=>observe(resolve(root,file),readFileSync(resolve(root,file),'utf8')));
  expect(compareGatewayRequests(rows)).toEqual([]);
  // Remove the production selector but keep the lifecycle check containing the same operation name.
  const gateway = resolve(root, 'apps/im-server/src/gateway.ts');
  const code = readFileSync(gateway, 'utf8');
  const source = ts.createSourceFile(gateway, code, ts.ScriptTarget.Latest, true);
  const selector = ts.forEachChild(source, function find(node: ts.Node): ts.IfStatement | undefined {
    if (ts.isIfStatement(node) && ts.isBinaryExpression(node.expression) &&
        ts.isStringLiteral(node.expression.right) && node.expression.right.text === 'agent.config.boundary') return node;
    return ts.forEachChild(node, find);
  });
  expect(selector).toBeDefined();
  const withoutDispatch = code.slice(0, selector!.getStart()) + code.slice(selector!.end);
  const mutated = [...rows.filter(row => row.file !== gateway), ...observe(gateway, withoutDispatch)];
  expect(compareGatewayRequests(mutated)).toEqual(['gateway: missing IM dispatcher for agent.config.boundary']);

  expect(compareGatewayRequests(rows.filter(r=>!(r.role==='provider' && r.operation==='channel.status')))).toContain('gateway: missing IM dispatcher for channel.status');
  const extra=observe(resolve(root,'packages/personal-assistant/src/personal-assistant.ts'),
    "this.request(config,'pa.action.commmit',{}); this.request(config,'pa.action.commit',{proposal_ref:'p'});");
  expect(compareGatewayRequests([...rows,...extra])).toEqual([expect.stringContaining('pa.action.commit lacks verdict_ref'),expect.stringContaining('undeclared Node → IM operation pa.action.commmit')]);
});

it('checks an assembled frame and the operation-specific receipt',()=>{
  expect(()=>checkNodeChatOperation('pa.action.commit',{node_id:'n',agent_id:'a',proposal_ref:'p'})).toThrow(z.ZodError);
  expect(()=>checkNodeChatOperation('pa.action.update',{node_id:'n'})).toThrow('unsupported_message_type');
  expect(()=>checkNodeChatOperation('task_graph.command',{node_id:'n',agent_id:'a',action:'create',args:{conversation_id:'c',request_key:'k'}})).toThrow();
  expect(()=>checkGatewayReply('task.execution.frozen_schedules',{type:'ack',payload:{message_type:'task.execution.frozen_schedules',schedule_ids:[1]}},{})).toThrow();
  expect(()=>checkGatewayReply('pa.action.update',{type:'pa.action.update.result',payload:{ok:true,result:{}}},{})).toThrow();
});
