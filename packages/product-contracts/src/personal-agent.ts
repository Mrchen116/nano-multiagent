/** Server-authenticated personal identity; never accepted from model arguments. */
export interface PersonalAgentIdentity {
  bindingId: string;
  ownerId: string;
  conversationId: string;
  epoch: number;
}
export type { PersonalAgentBinding, PersonalAgentPolicy, PersonalAgentState } from './im-personal-http.js';
export interface PersonalDelegation {
  agent_id: string; authorized_by: string; display_name: string; label: string;
}
/** Host-only transport. The tool bridge must not expose review issuance as tools. */
export type PersonalAgentMethod =
  | 'pa.agent.creation'
  | 'pa.incidents.pending' | 'pa.incident.read' | 'pa.input.context' | 'pa.incident.receipt' | 'pa.runtime.status' | 'pa.state' | 'pa.source.admit'
  | 'pa.observations.read' | 'pa.observations.ack'
  | 'pa.authorization' | 'pa.sources' | 'pa.action.prepare' | 'pa.action.review-result'
  | 'pa.action.commit' | 'pa.action.complete' | 'pa.incident.report';
