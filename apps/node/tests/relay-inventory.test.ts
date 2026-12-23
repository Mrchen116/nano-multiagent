import { expect, it } from 'vitest';
import ts from 'typescript';
import { recordGatewayRequest } from '../../../scripts/contract-inventory/gateway-requests.js';

it('tracks formatted Node relay calls without counting another transport as a sender', () => {
  const source = ts.createSourceFile('/repo/apps/node/src/workers.ts', `
    void relay
      .request('node.capabilities.changed', { node_id: 'n' })
      .catch(reportError);
    this.relay /* control */
      .request('task.execution.frozen_schedules', { node_id: 'n', agent_id: 'a' });
    runtime.request('node.capabilities.changed', {});
    otherRelay.request('task.execution.frozen_schedules', {});
  `, ts.ScriptTarget.Latest, true);
  const requests: string[] = [];
  function visit(node: ts.Node) {
    if (ts.isStringLiteralLike(node)) {
      recordGatewayRequest(node, (_, boundary, role, name) => {
        if (boundary === 'gateway-request' && role === 'consumer') requests.push(name);
      });
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  expect(requests).toEqual(['node.capabilities.changed', 'task.execution.frozen_schedules']);
});
