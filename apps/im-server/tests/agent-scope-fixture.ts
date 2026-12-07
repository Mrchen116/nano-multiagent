import type { DatabaseSync } from 'node:sqlite';
import { vi } from 'vitest';
import type { Gateway } from '../src/gateway.js';

// Unhandled requests intentionally receive null from these test nodes.
type ScopeNodeGateway = { request(...args: Parameters<Gateway['request']>): Promise<unknown> };

/** The two project cases run the same configured task-capable node and create the same Agent through HTTP. */
export function setupProjectAgentNode(gateway: ScopeNodeGateway) {
  const taskTools = ['send_message', 'task_graph', 'schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history'];
  const taskFeatures = { task_graph: true, cron_scheduling: true, dreaming: false, plugin_management: false, intelligent_ui: false };

  vi.spyOn(gateway, 'request').mockImplementation(async (_node, method, payload: any) => {
    if (method === 'node.capabilities.resolve' || method === 'agent.capabilities.resolve') {
      return {
        capabilities: {
          models: [{ name: 'gpt-5.4', provider: 'openai' }],
          tools: taskTools.map(name => ({ name, default_on: true })),
          skills: [{ name: 'nano-ongoing-work', default_on: true }],
          features: [],
          commands: [],
        },
      };
    }
    if (method === 'agent.create' || method === 'agent.config.apply') {
      return {
        status: 'applied',
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
        agent: { ...payload.agent, workspace_root: payload.agent.workspace_root ?? `/ws/${payload.agent.agent_id}`, workspace_is_default: true },
      };
    }
    return null;
  });
  const familyHealth = {
    agent_id: 'family-health',
    display_name: '家庭健康助手',
    work_mode: 'global',
    collaboration_scope: 'project',
    skills: [],
    skills_selection_mode: 'explicit_denylist',
    tool_allowlist: taskTools,
    features: taskFeatures,
  };
  return { taskTools, taskFeatures, familyHealth };
}

export function seedFamilyHealthMain(db: DatabaseSync, now: string) {
  db.prepare(
    `INSERT INTO agent_work_sessions(session_id,root_agent_id,node_id,scope,parent_session_id,payload)
     VALUES('root-family-health','family-health','node-alice','global_main',NULL,?)`,
  ).run(JSON.stringify({ runtime: 'dsh', status: 'idle', title: 'Main', updated_at: now }));
}

/** The PA creation fixture handles node capabilities and create only. */
export function setupPersonalAgentNode(gateway: ScopeNodeGateway) {
  vi.spyOn(gateway, 'request').mockImplementation(async (_node, method, payload: any) => {
    if (method === 'node.capabilities.resolve') return { capabilities: { tools: [{ name: 'send_message', default_on: true }] } };
    if (method === 'agent.create') {
      return {
        status: 'applied',
        operation_id: payload.operation_id,
        candidate_fingerprint: payload.candidate_fingerprint,
        agent: { ...payload.agent, workspace_root: `/ws/${payload.agent.agent_id}`, workspace_is_default: true },
      };
    }
    return null;
  });
}
