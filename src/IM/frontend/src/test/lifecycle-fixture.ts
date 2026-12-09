import type {AgentLifecycleSnapshot} from '@nano/product-contracts/agent-lifecycle';

/** A complete same-version lifecycle response; each test selects the state it presents. */
export function lifecycleFixture(agent_id:string, state: Partial<AgentLifecycleSnapshot> = {}): AgentLifecycleSnapshot {
  return {agent_id,desired:'enabled',observed:'enabled',revision:1,applied_revision:1,disabled_through_revision:0,
    actor_user_id:null,request_id:null,requested_at:'2026-10-23T00:00:00Z',process_instance_id:null,
    confirmed_at:null,error_code:null,error_detail:null,...state};
}
