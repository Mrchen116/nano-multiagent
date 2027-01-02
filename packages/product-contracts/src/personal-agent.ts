/** Server-authenticated personal identity; never accepted from model arguments. */
export interface PersonalAgentIdentity {
  bindingId: string;
  ownerId: string;
  conversationId: string;
  epoch: number;
}
export type { PersonalAgentBinding, PersonalAgentPolicy, PersonalAgentState } from './im-personal-http.js';
export type { ProductSignalImpactedTask, ProductSignalView, ProductSignalsReadResult } from './im-gateway-results.js';
export interface PersonalDelegation {
  agent_id: string; authorized_by: string; display_name: string; label: string;
}
/** Host-only transport. The tool bridge must not expose review issuance as tools. */
export type PersonalAgentMethod = keyof typeof import('./im-gateway-inputs.js').personalGatewayInputs;
