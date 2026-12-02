import type { RuntimeClient } from '../../lib/client.js';

/** Register explicit empty product hosts for fixtures that have no Task data. */
export function registerNoopTaskHosts(client: RuntimeClient): void {
  client.rpc.handle('product.task_context.prepare', () => ({ messages: [], revoked: [] }));
  client.rpc.handle('product.task_context.commit', () => ({confirmed:[]}));
  client.rpc.handle('product.task_execution.snapshot', () => ({ kind: 'quiescent', tasks: [] }));
}
