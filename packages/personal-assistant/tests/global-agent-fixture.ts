import { testAgentPorts, type AgentFixtureOptions } from './agent-test-ports.js';
import type { AgentConfiguration, SessionBinding } from '@nano/product-contracts';
import { GlobalAgent } from '../src/global-agent.js';
import { InboxStore } from '../src/inbox.js';
import { NodeStore } from '../src/store.js';

type Options = ConstructorParameters<typeof GlobalAgent>[0];

export function createGlobalAgent(options: AgentFixtureOptions<Options>) {
  return new GlobalAgent(testAgentPorts(options));
}

export function agentStores() {
  return { store: new NodeStore(':memory:', 'owner'), inbox: new InboxStore(':memory:') };
}

/** The default binding is agent a's Global root session. */
export function agentSessionStores(session: SessionBinding = {
  agentId: 'a', sessionId: 'main', conversationId: 'global:a', ownerId: 'owner', cwd: '/tmp', revision: '1',
}) {
  const { store, inbox } = agentStores();
  return { store, inbox, binding: store.bind(session) };
}

export function testAgent(mode: NonNullable<AgentConfiguration['mode']>): AgentConfiguration {
  return { agentId: 'a', workspace: '/tmp', revision: '1', provider: 'p', model: 'm', mode };
}
