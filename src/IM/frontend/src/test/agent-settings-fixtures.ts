import type {
  AgentConfig, AgentDetailNodeView, AgentDetailState, AgentSummary, CapabilitySnapshot, NodeSummary,
} from "../features/settings/agents/im-agent-config-api";
import type { NodeSettingsProfile } from "../features/settings/im-settings-api";

const recordedAt = "2026-03-13T10:00:00Z";

export function agentNode(fields: Partial<NodeSummary> = {}): NodeSummary {
  const { alias, ...values } = fields;
  return {
    node_id: "node-1",
    owner_id: "owner-1",
    node_name: "MacBook",
    ...("alias" in fields ? { alias } : {}),
    status: "online",
    last_heartbeat_at: recordedAt,
    agent_count: 0,
    version: "1.0.0",
    ...values,
  };
}

export function settingsNode(fields: Partial<NodeSettingsProfile> = {}): NodeSettingsProfile {
  return {
    ...agentNode(),
    relay_enabled: true,
    reporting_enabled: true,
    alias: null,
    last_error: null,
    ...fields,
  };
}

/** A confirmed node capability read. Callers opt in to any advertised features or models. */
export function nodeCapabilities(fields: Partial<CapabilitySnapshot> = {}): CapabilitySnapshot {
  return {
    node_id: "node-1",
    node_name: "MacBook",
    node_status: "online",
    capabilities_updated_at: recordedAt,
    skills: [],
    tools: [],
    model_options: [],
    platform_default_model: null,
    ...fields,
  };
}

export function agentSummary(fields: Partial<AgentSummary> = {}): AgentSummary {
  return {
    agent_id: "agent-core-1",
    display_name: "Core Planner",
    owner_id: "owner-1",
    description: "",
    profile_version: 1,
    default_model: null,
    workspace_root: "",
    workspace_is_default: false,
    ...fields,
  };
}

// Older settings reads predate required model_fallbacks and reasoning_effort.
type SavedAgentConfig = Omit<AgentConfig, "model_fallbacks" | "reasoning_effort"> & { bound_nodes?: string[] };

export function savedAgentConfig(fields: Partial<SavedAgentConfig> = {}) {
  const { features, updated_at = recordedAt, ...values } = fields;
  return {
    agent_id: "agent-core-1",
    owner_id: "owner-1",
    display_name: "Core Planner",
    description: "",
    ...("features" in fields ? { features } : {}),
    skills: [] as string[],
    tool_allowlist: [] as string[],
    collaboration_scope: "team" as const,
    default_model: null,
    workspace_root: "/tmp",
    workspace_is_default: false,
    profile_version: 1,
    node_id: "node-1",
    node_name: "MacBook",
    node_status: "online",
    ...values,
    updated_at,
  };
}

export function confirmedSettingsRead(owningNode: AgentDetailNodeView | null = null) {
  return {
    ready: true,
    liveCapabilities: true,
    liveModelsReady: true,
    pendingOperation: null,
    display: { source: "current", captured_at: null, data: null, error: null },
    owningNode,
  } satisfies Pick<AgentDetailState, "ready" | "liveCapabilities" | "liveModelsReady" | "pendingOperation" | "display" | "owningNode">;
}
