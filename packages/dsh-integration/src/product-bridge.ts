import { Service, type Context } from '@deepseek-ai/cordis';
import type { ToolRunContext } from '@deepseek-ai/dsh-tools';
import type {ProductCallMethod} from '@nano/product-contracts/runtime-rpc';
import type { RpcPeer } from './rpc.js';
import type { SessionBinding } from './index.js';

declare module '@deepseek-ai/cordis' { interface Context { nanoProduct: ProductBridge } }

/** Adds only trusted execution identity to reverse product calls. */
export class ProductBridge extends Service {
  constructor(ctx: Context, private readonly options: { peer: RpcPeer; bindings: Map<string, SessionBinding> }) { super(ctx, 'nanoProduct'); }
  async call(method: ProductCallMethod, args: unknown, exec: Pick<ToolRunContext, 'agent' | 'signal' | 'callId'>): Promise<unknown> {
    if (!exec.agent) throw new Error('Product tools require a bound Agent');
    if (!args || typeof args!=='object' || Array.isArray(args)) throw new Error('Product tool arguments must be an object');
    let root = exec.agent;
    while (!this.options.bindings.has(root.id) && root.session.header.parentSession) {
      const parent = this.ctx.agents.get(root.session.header.parentSession);
      if (!parent) throw new Error('Missing product parent binding');
      root = parent;
    }
    const binding = this.options.bindings.get(root.id);
    if (!binding) throw new Error('Agent has no product identity');
    if (method === 'read_handoff' && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')) throw new Error('Only the bound root Agent can read earlier work');
    if (method === 'send_user_message' && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')) throw new Error('Only the bound root PA can represent its owner');
    if (method === 'crewden' && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')) throw new Error('Only the bound root PA can use Crewden operations');
    if (method === 'agent_creation' && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')) throw new Error('Only the bound root PA can create product Agents');
    if (method === 'agent_management' && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')) throw new Error('Only the bound root PA can manage product Agents');
    if (method === 'node_management' && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')) throw new Error('Only the bound root PA can manage computers/nodes');
    if (
      (method === 'credential.handoff.create' || method === 'credential.handoff.clear_fence' || method === 'credential.resume.check')
      && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')
    ) {
      throw new Error('Only the bound root Agent can manage external credentials');
    }
    if (
      (method === 'thread_delegation.bind' || method === 'thread_delegation.undelegate')
      && (exec.agent.id !== root.id || exec.agent.session.header.origin === 'subagent')
    ) {
      throw new Error('Only the bound root Agent can manage thread delegations');
    }
    exec.signal.throwIfAborted();
    const operationId = `${exec.agent.id}:${exec.callId}`;
    const cancel = () => this.options.peer.notify('product.cancel', { operationId });
    exec.signal.addEventListener('abort', cancel, { once: true });
    try {
      return await this.options.peer.request('product.call', { method, args: args as Record<string,unknown>, operationId, callId: exec.callId,
        sessionId: exec.agent.id, rootSessionId: root.id, agentId: binding.agentId, ownerId: binding.ownerId });
    } finally { exec.signal.removeEventListener('abort', cancel); }
  }
}
