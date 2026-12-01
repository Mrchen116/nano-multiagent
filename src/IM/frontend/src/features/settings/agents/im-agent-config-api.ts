import type { CapabilityBlock } from "@nano/product-contracts/capabilities";
import type {
  AgentWorkerPolicy,
  WorkerModelOption,
  WorkerModelProbeStatus,
  WorkerRuntime,
  WorkerRuntimeCatalogItem,
  WorkerRuntimeModelPolicy,
} from "@nano/product-contracts/worker-runtimes";
import { authFetch } from "../../auth/auth-fetch";
import { readHttpError } from "../../auth/http-error";

export type {
  AgentWorkerPolicy,
  WorkerModelOption,
  WorkerModelProbeStatus,
  WorkerRuntime,
  WorkerRuntimeCatalogItem,
  WorkerRuntimeModelPolicy,
};

function normalizeItemsEnvelope<T>(payload: { items: T[] } | T[]): T[] {
  return Array.isArray(payload) ? payload : payload.items;
}

export interface AgentSummary {
  avatar_variant?: number;
  agent_id: string;
  owner_id: string;
  display_name: string;
  description: string;
  profile_version: number;
  default_model: string | null;
  workspace_root: string | null;
  workspace_is_default: boolean | null;
  node_id?: string | null;
  node_name?: string | null;
  node_status?: string | null;
  updated_at?: string | null;
}

// feat-394 M9-E decision 5: heartbeat cadence config — enable lives in features["heartbeat"].
export interface HeartbeatConfig {
  every?: string;
  active_hours?: {
    start?: string;
    end?: string;
    timezone?: string;
  };
}

// feat-394 M9-E: CronConfig removed — cron has no per-agent config; enable lives in features["cron_scheduling"].

export interface AgentConfig {
  avatar_variant?: number;
  agent_id: string;
  owner_id: string;
  display_name: string;
  description: string;
  // feat-379-M3: per-agent feature flags (key → bool); absent in old IM responses → treat as {}
  features?: Record<string, boolean>;
  // feat-379-M3: user custom instructions appended as pa.user_custom segment
  // feat-394 M9-E: heartbeat carries only cadence; enable lives in features["heartbeat"].
  heartbeat?: HeartbeatConfig;
  // feat-394 M9-E: cron field removed — no per-agent cron config; enable in features["cron_scheduling"].
  skills: string[];
  skills_selection_mode?: "default_discovery" | "explicit_allowlist" | "explicit_denylist";
  tool_allowlist: string[];
  collaboration_scope: "team" | "project" | "owner_only";
  default_model: string | null;
  model_fallbacks: string[];
  reasoning_effort: string | null;
  approval_mode?: "cc" | "codex" | null;
  work_mode?: "single_thread" | "global";
  worker_policy?: AgentWorkerPolicy | null;
  workspace_root: string | null;
  workspace_is_default: boolean | null;
  profile_version: number;
  node_id?: string | null;
  node_name?: string | null;
  node_status?: string | null;
  updated_at?: string | null;
}

export interface AgentAllowlistOption {
  name: string;
  description: string;
  // feat-394 M9 R5/R6: default_on=true → rendered as selected when tool_allowlist is empty.
  default_on?: boolean;
  enabled?: boolean | null;
  // feat-430: SKILL.md path (skills only) so the slash picker distinguishes
  // same-named skills at different paths. Absent/null for tools and older Gateways.
  location?: string | null;
  source_group?: "workspace" | "global" | "compatibility" | null;
  plugin_bundle?: string | null;
  plugin_title?: PluginText | null;
}

export interface AgentCommandOption {
  name: string;
  description: string;
}

// bugfix-429 R5: a selectable model with its registered provider/format, so the
// agent-config dropdown can label each option (e.g. "codex_oauth:gpt-5.5 · openai_compat").
export type ModelReasoningDescriptor =
  | {
      kind: "selectable";
      default: string;
      levels: string[];
    }
  | {
      kind: "fixed";
    };

export interface ModelOption {
  display_name?: string;
  provider_display_name?: string;
  name: string;
  provider: string;
  reasoning?: ModelReasoningDescriptor;
}

// feat-379-M3: feature toggle descriptor from FEATURE_REGISTRY (decision 7).
// Projection served by GET /im/v1/agents/{id}/capabilities.features.
// Dependencies describe required resources independently of the current selection.
export interface AgentFeature {
  key: string;
  roles?: ("root" | "personal")[];
  modes?: ("global" | "single_thread")[];
  label_i18n: string;
  help_i18n: string;
  default_on: boolean;
  available: boolean;
  missing_tools?: string[];
  requires: { features: string[]; tools: string[]; skills: string[] };
}

export interface CapabilitySnapshot {
  inherited_approval_rules?: "nano" | "codex" | "dsh" | null;
  fixed_tools?: string[];
  node_id: string;
  node_name: string;
  node_status: string;
  capabilities_updated_at?: string | null;
  skills: AgentAllowlistOption[];
  tools: AgentAllowlistOption[];
  model_options: ModelOption[];
  platform_default_model: string | null;
  tool_approval_model?: string | null;
  default_workspace_template?: string | null;
  // feat-379-M3: feature toggle list; absent from older Gateway versions → treat as []
  features?: AgentFeature[];
  worker_runtimes?: WorkerRuntimeCatalogItem[];
}

export interface NodeCapabilities extends CapabilitySnapshot {}

export interface AgentCapabilities extends CapabilitySnapshot {}

export interface NodeSummary {
  node_id: string;
  owner_id: string;
  node_name: string;
  status: string;
  last_heartbeat_at: string;
  agent_count: number;
  version: string;
  relay_enabled?: boolean;
  reporting_enabled?: boolean;
  alias?: string | null;
  last_error?: string | null;
}

export interface AgentDetailNodeView {
  node_id: string;
  node_name: string;
  status: string;
  last_heartbeat_at: string;
  agent_count: number;
  version: string;
}

export interface NodeAgentCreateRequest {
  avatar_variant?: number;
  agent_id: string;
  owner_id: string;
  display_name: string;
  description: string;
  initial_role?: string;
  // Per-agent feature flags for new agents
  features?: Record<string, boolean>;
  skills: string[];
  skills_selection_mode?: "default_discovery" | "explicit_allowlist" | "explicit_denylist";
  tool_allowlist: string[];
  collaboration_scope: "team" | "project" | "owner_only";
  default_model: string | null;
  model_fallbacks?: string[];
  reasoning_effort: string | null;
  approval_mode?: "cc" | "codex" | null;
  work_mode?: "single_thread" | "global";
  worker_policy?: AgentWorkerPolicy | null;
  workspace_root: string | null;
  confirm_existing_workspace?: boolean;
}

export interface CreateAgentRequest extends NodeAgentCreateRequest {
  node_id?: string | null;
}

export interface UpdateAgentConfigRequest {
  profile_version: number;
  display_name: string;
  description: string;
  // feat-379-M3: per-agent feature flags; omitted → server keeps existing
  features?: Record<string, boolean>;
  // feat-394 M9-E: heartbeat carries only cadence; enable in features["heartbeat"].
  heartbeat?: HeartbeatConfig;
  // feat-394 M9-E: cron removed from update request; enable in features["cron_scheduling"].
  skills: string[];
  skills_selection_mode?: "default_discovery" | "explicit_allowlist" | "explicit_denylist";
  tool_allowlist: string[];
  collaboration_scope: "team" | "project" | "owner_only";
  confirm_scope_widen?: boolean;
  default_model: string | null;
  model_fallbacks?: string[];
  reasoning_effort: string | null;
  approval_mode?: "cc" | "codex" | null;
  work_mode?: "single_thread" | "global";
  worker_policy?: AgentWorkerPolicy | null;
}

export interface AgentDetailState {
  config: AgentConfig;
  capabilities: AgentCapabilities;
  owningNode: AgentDetailNodeView | null;
  display: SettingsRead<ConfigurationDisplay>;
  ready: boolean;
  liveCapabilities: boolean;
  pendingOperation: { operation_id: string; status: string } | null;
}

/** A successful observation is readable after disconnect, but never authorizes writes. */
export interface SettingsRead<T> {
  source: "current" | "last_known" | "unavailable";
  captured_at: string | null;
  data: T | null;
  error: { code: string; message: string } | null;
}

export interface ConfigurationDisplay {
  inherited_approval_rules?: "nano" | "codex" | "dsh" | null;
  profile_version: number;
  derived_current: boolean;
  models: (Omit<ModelOption, "reasoning"> & {source: "explicit" | "inherited"})[];
  reasoning: {value: string | null; source: "explicit" | "inherited"} | null;
  features: {key: string; label_i18n: string; help_i18n: string; enabled: boolean | null; source: string}[];
  tools: AgentAllowlistOption[];
  skills: (Omit<AgentAllowlistOption, "enabled"> & {enabled: boolean | null})[];
  skills_selection_mode: AgentConfig["skills_selection_mode"];
  approval_mode: string | null;
  worker_policy?: AgentWorkerPolicy | null;
  revoked_runtimes?: WorkerRuntime[];
}

export interface ChannelDiagnosticCheck {
  check_id: string;
  state: "satisfied" | "missing" | "unknown";
  required: {
    accepted_scope_sets: string[][];
    recommended_scopes: string[];
  };
  effect: string;
  remediation: string;
}

export interface ChannelObservedState {
  observed_revision: number;
  connection_state: string;
  diagnostics_state?: string | null;
  status_code?: string | null;
  status_message?: string | null;
  status_updated_at: string;
  status_stale?: boolean;
  checks?: ChannelDiagnosticCheck[];
}

export interface AgentChannel {
  channel_id: string;
  provider: string;
  enabled: boolean;
  config: Record<string, unknown>;
  secret_configured: boolean;
  channel_revision: number;
  sync_state: string;
  apply_error: { code: string; message: string } | null;
  observed: ChannelObservedState | null;
  updated_at: string;
}

export interface AgentChannelRemoval {
  resource_type: "removal";
  channel_id: string;
  provider: string;
  display_config: Record<string, unknown>;
  deletion_manifest_revision: number;
  apply_state: "pending" | "failed";
  apply_error: { code: string; message: string } | null;
  created_at: string;
}

export type AgentChannelResource = AgentChannel | AgentChannelRemoval;

export function isAgentChannelRemoval(
  resource: AgentChannelResource,
): resource is AgentChannelRemoval {
  return "resource_type" in resource && resource.resource_type === "removal";
}

export interface ChannelCredentialsInput {
  mode: "keep" | "replace";
  [credential: string]: string | undefined;
}

export interface CreateAgentChannelInput {
  provider: string;
  enabled: boolean;
  config: Record<string, unknown>;
  credentials: ChannelCredentialsInput;
}

export interface UpdateAgentChannelInput {
  channel_revision: number;
  enabled: boolean;
  config: Record<string, unknown>;
  credentials: ChannelCredentialsInput;
}

interface ModelOptionWire {
  display_name?: string;
  provider_display_name?: string;
  name: string;
  provider?: string;
  reasoning?: unknown;
}

interface AgentCapabilitiesWire {
  inherited_approval_rules?: "nano" | "codex" | "dsh" | null;
  fixed_tools?: string[];
  agent_id?: string;
  node_id: string;
  workspace_root?: string;
  node_name?: string;
  node_status?: string;
  capabilities_updated_at?: string | null;
  models?: Array<string | ModelOptionWire>;
  model_options?: Array<string | ModelOptionWire>;
  skills: Array<string | AgentAllowlistOption>;
  tools: Array<string | AgentAllowlistOption>;
  commands?: AgentCommandOption[];
  platform_default_model?: string | null;
  tool_approval_model?: string | null;
  // feat-379-M3: feature toggle projection from FEATURE_REGISTRY
  features?: AgentFeature[];
  worker_runtimes?: WorkerRuntimeCatalogItem[];
}

interface NodeCapabilitiesWire {
  inherited_approval_rules?: "nano" | "codex" | "dsh" | null;
  fixed_tools?: string[];
  node_id: string;
  node_name?: string;
  node_status?: string;
  capabilities_updated_at?: string | null;
  models?: Array<string | ModelOptionWire>;
  model_options?: Array<string | ModelOptionWire>;
  skills: Array<string | AgentAllowlistOption>;
  tools: Array<string | AgentAllowlistOption>;
  platform_default_model?: string | null;
  tool_approval_model?: string | null;
  default_workspace_template?: string | null;
  // feat-379-M7 (ISSUE-1): node capabilities now carry FEATURE_REGISTRY projection
  // so the agent-create page can render feature toggles without a per-agent context.
  features?: AgentFeature[];
  worker_runtimes?: WorkerRuntimeCatalogItem[];
}

export function normalizeAllowlistOptions(values: Array<string | AgentAllowlistOption> | undefined): AgentAllowlistOption[] {
  return (values ?? []).flatMap((value) => {
    if (typeof value === "string") {
      const name = value.trim();
      return name ? [{ name, description: "" }] : [];
    }
    if (value && typeof value.name === "string" && value.name.trim()) {
      // feat-394 M9 R5/R6: preserve default_on if the backend provides it.
      // feat-430: preserve location (skill SKILL.md path) for the slash picker.
      return [{
        name: value.name.trim(),
        description: value.description ?? "",
        default_on: value.default_on,
        ...(typeof value.enabled === "boolean" || value.enabled === null ? {enabled: value.enabled} : {}),
        location: value.location ?? null,
        source_group: value.source_group ?? null,
        ...(value.plugin_bundle ? {plugin_bundle: value.plugin_bundle} : {}),
        ...(value.plugin_title ? {plugin_title: value.plugin_title} : {}),
      }];
    }
    return [];
  });
}

function normalizeReasoningDescriptor(value: unknown): ModelReasoningDescriptor | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  if (raw.kind === "fixed") return { kind: "fixed" };
  if (raw.kind !== "selectable" || typeof raw.default !== "string" || !Array.isArray(raw.levels)) {
    return undefined;
  }

  const levels = Array.from(
    new Set(raw.levels.flatMap((level) => (typeof level === "string" && level.trim() ? [level.trim()] : []))),
  );
  const defaultLevel = raw.default.trim();
  if (!defaultLevel || !levels.includes(defaultLevel)) return undefined;
  return { kind: "selectable", default: defaultLevel, levels };
}

export function normalizeModelOptions(raw: {
  models?: Array<string | ModelOptionWire>;
  model_options?: Array<string | ModelOptionWire>;
}): ModelOption[] {
  // bugfix-429 R5: keep each model's provider. Tolerate bare strings (older
  // Gateway) by emitting an empty provider so the dropdown degrades to name-only.
  const seen = new Set<string>();
  const options: ModelOption[] = [];
  for (const value of raw.model_options ?? raw.models ?? []) {
    const name = (typeof value === "string" ? value : value?.name ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const provider = typeof value === "string" ? "" : value?.provider ?? "";
    const reasoning = typeof value === "string" ? undefined : normalizeReasoningDescriptor(value?.reasoning);
    const labels = typeof value === "string" ? {} : {
      ...(value.display_name ? { display_name: value.display_name } : {}),
      ...(value.provider_display_name ? { provider_display_name: value.provider_display_name } : {}),
    };
    options.push({ name, provider, ...labels, ...(reasoning ? { reasoning } : {}) });
  }
  return options;
}

function normalizeNodeStatus(node: NodeSummary | null, rawStatus?: string): string {
  return node?.status ?? rawStatus ?? "unknown";
}

function normalizeNodeName(node: NodeSummary | null, nodeId: string, rawName?: string): string {
  return node?.node_name ?? rawName ?? nodeId;
}

function normalizeCapabilitiesUpdatedAt(node: NodeSummary | null, rawUpdatedAt?: string | null): string | null {
  return rawUpdatedAt ?? node?.last_heartbeat_at ?? null;
}

function toCapabilitySnapshot(
  raw: AgentCapabilitiesWire | NodeCapabilitiesWire,
  node: NodeSummary | null
): CapabilitySnapshot {
  return {
    node_id: raw.node_id,
    node_name: normalizeNodeName(node, raw.node_id, raw.node_name),
    node_status: normalizeNodeStatus(node, raw.node_status),
    capabilities_updated_at: normalizeCapabilitiesUpdatedAt(node, raw.capabilities_updated_at),
    skills: normalizeAllowlistOptions(raw.skills).filter(skill => skill.name !== 'skill-creator'),
    tools: normalizeAllowlistOptions(raw.tools).filter(tool => tool.name !== 'memory'),
    model_options: normalizeModelOptions(raw),
    inherited_approval_rules: raw.inherited_approval_rules ?? null,
    platform_default_model: raw.platform_default_model ?? null,
    tool_approval_model: raw.tool_approval_model ?? null,
    default_workspace_template:
      "default_workspace_template" in raw ? raw.default_workspace_template ?? null : null,
    features: "features" in raw && Array.isArray(raw.features) ? raw.features.filter(feature => !['memory_curation', 'skill_creation'].includes(feature.key)) : [],
    fixed_tools: raw.fixed_tools ?? [],
    worker_runtimes: Array.isArray(raw.worker_runtimes) ? raw.worker_runtimes : [],
  };
}

function toAllowlistOptions(values: string[]): AgentAllowlistOption[] {
  return values.map((name) => ({ name, description: "" }));
}

function enrichCapabilitySnapshot(
  raw: { node_id: string; skills: string[]; tools: string[]; models: Array<string | ModelOptionWire> },
  node: NodeSummary | null
): CapabilitySnapshot {
  return {
    node_id: raw.node_id,
    node_name: node?.node_name ?? raw.node_id,
    node_status: node?.status ?? "unknown",
    capabilities_updated_at: node?.last_heartbeat_at ?? null,
    skills: toAllowlistOptions(raw.skills ?? []),
    tools: toAllowlistOptions(raw.tools ?? []),
    model_options: normalizeModelOptions(raw),
    platform_default_model: null,
  };
}

export interface NodeCreateState {
  capabilities: NodeCapabilities;
}

function getApiBaseUrl() {
  return (import.meta.env.VITE_IM_API_BASE_URL ?? "").replace(/\/$/, "");
}

function withBase(path: string) {
  return `${getApiBaseUrl()}${path}`;
}

export class AgentConfigRequestError extends Error {
  status: number;
  detail: string;
  code: string | null;
  agentId: string | null;
  blocks: CapabilityBlock[];

  constructor(input: {
    status: number;
    detail: string;
    method: string;
    path: string;
    code?: string | null;
    agentId?: string | null;
    blocks?: CapabilityBlock[];
  }) {
    super(`${input.method} ${input.path} failed: ${input.status} (${input.detail})`);
    this.name = "AgentConfigRequestError";
    this.status = input.status;
    this.detail = input.detail;
    this.code = input.code ?? null;
    this.agentId = input.agentId ?? null;
    this.blocks = input.blocks ?? [];
  }
}

export function isConfigApplyPendingError(error: unknown): boolean {
  if (error instanceof AgentConfigRequestError) {
    return error.status === 503 && (error.code === "config_apply_pending" || error.detail.includes("config_apply_pending"));
  }
  return error instanceof Error && error.message.includes("config_apply_pending");
}

export function getAgentConfigRequestStatus(error: unknown): number | null {
  if (error instanceof AgentConfigRequestError) return error.status;
  if (!(error instanceof Error)) return null;
  const match = error.message.match(/failed:\s*(\d{3})\b/);
  return match ? Number(match[1]) : null;
}

export function getAgentConfigRequestDetail(error: unknown): string {
  if (error instanceof AgentConfigRequestError) return error.detail;
  return error instanceof Error ? error.message.split(" failed: ").at(-1) ?? error.message : "request failed";
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await authFetch(withBase(path), init);
  if (!response.ok) {
    const method = init?.method ?? "GET";
    const { detail, code, agentId, blocks } = await readHttpError(response);
    throw new AgentConfigRequestError({
      status: response.status,
      detail,
      method,
      path,
      code,
      agentId,
      blocks,
    });
  }
  return (await response.json()) as T;
}

export async function listAgentSummaries() {
  const payload = await requestJson<{ items: AgentSummary[] } | AgentSummary[]>("/im/v1/agents");
  return normalizeItemsEnvelope(payload);
}

/**
 * Normalize a raw backend AgentConfig response: parse heartbeat_json raw JSON string
 * back into a structured HeartbeatConfig object (cadence only) so HeartbeatCard reads
 * correct cadence.
 *
 * feat-394 M9-E: heartbeat enable lives in features["heartbeat"]; heartbeat_json only
 * carries cadence fields (every / active_hours). cron has no config object.
 *
 * Exported for unit testing only — prefer calling getAgentConfig / updateAgentConfig.
 */
/** Response shape that includes the backend's raw heartbeat_json string field. */
type AgentConfigRaw = Omit<AgentConfig, "skills_selection_mode"> & {
  heartbeat_json?: string | null;
  skills_selection_mode?: "default_discovery" | "explicit_allowlist" | "explicit_denylist" | null;
};

export function normalizeAgentConfigResponse(raw: Record<string, unknown>): AgentConfig {
  // Two-step cast: Record<string,unknown> → unknown → target type avoids the TS2352
  // error that a direct overlap-insufficient cast would produce (minor Issue 3 fix).
  const config = raw as unknown as AgentConfigRaw;

  // Parse heartbeat_json → heartbeat cadence when present and not already set.
  // feat-394 M9-E: only extract cadence fields; enabled is not stored in heartbeat_json.
  let heartbeat: HeartbeatConfig | undefined = config.heartbeat;
  if (heartbeat === undefined && typeof config.heartbeat_json === "string" && config.heartbeat_json.trim()) {
    try {
      const parsed = JSON.parse(config.heartbeat_json) as Record<string, unknown>;
      // Only keep cadence fields — drop any legacy "enabled" field that may be in stored JSON.
      const { every, active_hours } = parsed;
      const cadence: HeartbeatConfig = {};
      if (typeof every === "string") cadence.every = every;
      if (active_hours && typeof active_hours === "object") {
        cadence.active_hours = active_hours as HeartbeatConfig["active_hours"];
      }
      heartbeat = Object.keys(cadence).length > 0 ? cadence : undefined;
    } catch {
      // malformed JSON: leave as undefined
    }
  }

  return {
    ...config,
    skills: config.skills?.filter(name => name !== 'skill-creator') ?? [],
    features: Object.fromEntries(Object.entries(config.features ?? {}).filter(([key]) => !['memory_curation', 'skill_creation'].includes(key))),
    work_mode: config.work_mode === "global" ? "global" : "single_thread",
    skills_selection_mode:
      config.skills_selection_mode === "explicit_denylist"
        ? "explicit_denylist"
        : config.skills_selection_mode === "explicit_allowlist"
        ? "explicit_allowlist"
        : config.skills_selection_mode === "default_discovery"
          ? "default_discovery"
          : (config.skills?.length ?? 0) > 0
            ? "explicit_allowlist"
            : "default_discovery",
    heartbeat,
    approval_mode: config.approval_mode === "cc" || config.approval_mode === "codex" ? config.approval_mode : null,
    worker_policy: config.worker_policy ?? null,
    model_fallbacks: Array.isArray(config.model_fallbacks)
      ? config.model_fallbacks.filter((item): item is string => typeof item === "string" && Boolean(item.trim()))
      : [],
    reasoning_effort:
      typeof config.reasoning_effort === "string" && config.reasoning_effort.trim()
        ? config.reasoning_effort.trim()
        : null,
  };
}

/**
 * Fetch one agent's config.
 *
 * ``source`` selects the data origin (feat-430 fix-r2):
 * - ``"mirror"`` (default) — the IM-stored profile row. Gateway-seeded agents register
 *   only their id, so the mirror's ``skills`` whitelist is empty until edited via IM.
 * - ``"live"`` — overlays the owning Gateway's live snapshot, which carries the agent's
 *   actual runtime ``skills`` whitelist. The slash picker needs this so it shows the
 *   agent's真实已启用 skills (config ∩ capabilities), not an empty-whitelist→all fallback.
 */
export async function getAgentConfig(
  agentId: string,
  source: "mirror" | "live" = "mirror",
): Promise<AgentConfig> {
  const raw = await requestJson<Record<string, unknown>>(
    `/im/v1/agents/${agentId}/config?source=${source}`,
  );
  return normalizeAgentConfigResponse(raw);
}

export async function getAgentCapabilities(agentId: string) {
  return requestJson<AgentCapabilitiesWire>(`/im/v1/agents/${agentId}/capabilities`);
}

export async function listNodes(onCatalog: (state: NodeCreateState) => void, signal: AbortSignal) {
  const nodes = await requestJson<(NodeSummary & {creation_capabilities?: NodeCapabilitiesWire})[]>(
    "/im/v1/nodes?include=creation_capabilities", {signal},
  );
  return nodes.map(({creation_capabilities, ...node}) => {
    if (creation_capabilities && !signal.aborted) onCatalog({capabilities: toCapabilitySnapshot(creation_capabilities, node)});
    return node;
  });
}

export async function getNodeCapabilities(nodeId: string) {
  return requestJson<NodeCapabilitiesWire>(`/im/v1/nodes/${nodeId}/capabilities`);
}

/** Force zero-token worker model catalog refresh on a connected node via IM. */
export async function refreshNodeWorkers(nodeId: string) {
  return requestJson<{ node_id: string; worker_runtimes: WorkerRuntimeCatalogItem[] }>(
    `/im/v1/nodes/${encodeURIComponent(nodeId)}/workers/refresh`,
    { method: "POST" },
  );
}

/** Hot-update node-level allowed worker runtimes and/or tool approval model without restarting the node. */
export async function updateNodeRuntimeSettings(
  nodeId: string,
  payload: {
    worker_runtimes?: WorkerRuntimeCatalogItem["runtime"][];
    tool_approval_model?: string | null;
  },
) {
  return requestJson<{
    node_id: string;
    worker_runtimes: WorkerRuntimeCatalogItem[];
    tool_approval_model: string | null;
  }>(`/im/v1/nodes/${encodeURIComponent(nodeId)}/runtime-settings`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export async function createNodeAgent(nodeId: string, next: NodeAgentCreateRequest) {
  const raw = await requestJson<Record<string, unknown>>(`/im/v1/nodes/${nodeId}/agents`, {
    method: "POST",
    body: JSON.stringify(next),
  });
  return normalizeAgentConfigResponse(raw);
}

/** Read committed settings and independently confirmed live capabilities.
 * Args:
 *   signal: Cancels reads superseded by a connection change.
 */
export async function getAgentDetailState(agentId: string, signal?: AbortSignal, savedOnly = false): Promise<AgentDetailState> {
  const result = await requestJson<{
    config: Record<string, unknown>;
    node: {node_id: string; state: string};
    display: SettingsRead<ConfigurationDisplay>;
    live_capabilities: AgentCapabilitiesWire | null;
    pending_operation: AgentDetailState["pendingOperation"];
    ready: boolean;
  }>(`/im/v1/agents/${encodeURIComponent(agentId)}/settings${savedOnly ? '?view=saved' : ''}`, {signal});
  const config = normalizeAgentConfigResponse(result.config);
  const display = result.display.data;
  // Display labels may survive a disconnect; they are deliberately not a live catalogue.
  const capabilities = result.live_capabilities
    ? toCapabilitySnapshot(result.live_capabilities, null)
    : toCapabilitySnapshot({
        node_id: result.node.node_id,
        node_name: config.node_name ?? undefined,
        model_options: display?.models ?? [],
        inherited_approval_rules: display?.inherited_approval_rules ?? null,
        platform_default_model: display?.derived_current ? display.models.find(model => model.source === "inherited")?.name : null,
        tools: display?.tools ?? config.tool_allowlist.map(name => ({name, description: ""})),
        skills: display?.skills ?? config.skills.map(name => ({name, description: ""})),
        features: display?.features.map(feature => ({...feature, default_on: feature.enabled ?? false, available: false, requires: {features: [], tools: [], skills: []}})) ??
          Object.entries(config.features ?? {}).map(([key, enabled]) => ({key, label_i18n: `agents.features.${key}.label`, help_i18n: `agents.features.${key}.help`, default_on: enabled, available: false, requires: {features: [], tools: [], skills: []}})),
      }, null);
  capabilities.node_status = result.node.state;
  return {
    config: {...config, node_id: result.node.node_id, node_status: result.node.state},
    capabilities, owningNode: null,
    display: result.display, ready: result.ready,
    liveCapabilities: result.live_capabilities !== null,
    pendingOperation: result.pending_operation,
  };
}

/** Read one finite settings section without confusing an unavailable result with an empty list. */
export function getAgentSettingsSection<T>(agentId: string, section: "plugins" | "cron" | "usage", signal?: AbortSignal): Promise<SettingsRead<T>> {
  return requestJson(`/im/v1/agents/${encodeURIComponent(agentId)}/settings/sections/${section}`, {signal});
}

/** Confirm workspace policy without creating a directory or resolving a model catalog. */
export function getNodeApprovalRules(nodeId: string, workspaceRoot: string) {
  return requestJson<{inherited_approval_rules: CapabilitySnapshot["inherited_approval_rules"]}>(
    `/im/v1/nodes/${encodeURIComponent(nodeId)}/approval?${new URLSearchParams({workspace_root: workspaceRoot})}`,
  );
}

export async function getNodeCreateState(nodeId: string): Promise<NodeCreateState> {
  const capabilities = await getNodeCapabilities(nodeId);
  return { capabilities: toCapabilitySnapshot(capabilities, null) };
}

export async function updateAgentConfig(agentId: string, next: UpdateAgentConfigRequest): Promise<AgentConfig> {
  const raw = await requestJson<Record<string, unknown>>(`/im/v1/agents/${agentId}/config`, {
    method: "PATCH",
    body: JSON.stringify({
      profile_version: next.profile_version,
      display_name: next.display_name,
      description: next.description,
      ...(next.features !== undefined ? { features: next.features } : {}),
      // feat-394 M9-E: pass heartbeat cadence when present; enable is in features.
      ...(next.heartbeat !== undefined ? { heartbeat: next.heartbeat } : {}),
      // feat-394 M9-E: cron has no config object; enable is in features["cron_scheduling"].
      skills: next.skills,
      skills_selection_mode:
        next.skills_selection_mode ??
        (next.skills.length > 0 ? "explicit_allowlist" : "default_discovery"),
      tool_allowlist: next.tool_allowlist,
      collaboration_scope: next.collaboration_scope,
      ...(next.confirm_scope_widen ? { confirm_scope_widen: true } : {}),
      default_model: next.default_model,
      model_fallbacks: next.model_fallbacks ?? [],
      reasoning_effort: next.reasoning_effort,
      ...(next.approval_mode !== undefined ? { approval_mode: next.approval_mode } : {}),
      ...(next.worker_policy !== undefined ? { worker_policy: next.worker_policy } : {}),
    }),
  });
  return normalizeAgentConfigResponse(raw);
}

export async function listAgentChannels(agentId: string, signal?: AbortSignal): Promise<AgentChannelResource[]> {
  return requestJson<AgentChannelResource[]>(`/im/v1/agents/${encodeURIComponent(agentId)}/channels`, {signal});
}

export async function createAgentChannel(
  agentId: string,
  next: CreateAgentChannelInput,
): Promise<AgentChannel> {
  return requestJson<AgentChannel>(`/im/v1/agents/${encodeURIComponent(agentId)}/channels`, {
    method: "POST",
    body: JSON.stringify(next),
  });
}

export async function updateAgentChannel(
  agentId: string,
  channelId: string,
  next: UpdateAgentChannelInput,
): Promise<AgentChannel> {
  return requestJson<AgentChannel>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/channels/${encodeURIComponent(channelId)}`,
    { method: "PATCH", body: JSON.stringify(next) },
  );
}

export async function reconnectAgentChannel(
  agentId: string,
  channelId: string,
): Promise<AgentChannel> {
  return requestJson<AgentChannel>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/channels/${encodeURIComponent(channelId)}/actions/reconnect`,
    { method: "POST" },
  );
}

export async function deleteAgentChannel(
  agentId: string,
  channelId: string,
  channelRevision: number,
): Promise<AgentChannelRemoval> {
  return requestJson<AgentChannelRemoval>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/channels/${encodeURIComponent(channelId)}?channel_revision=${channelRevision}`,
    { method: "DELETE" },
  );
}

export async function retryAgentChannelRemoval(
  agentId: string,
  channelId: string,
): Promise<AgentChannelRemoval> {
  return requestJson<AgentChannelRemoval>(
    `/im/v1/agents/${encodeURIComponent(agentId)}/channel-removals/${encodeURIComponent(channelId)}/actions/retry`,
    { method: "POST" },
  );
}

export {
  setupWeChatChannel,
  type WeChatChannelSetupInput,
  type WeChatChannelSetupResponse,
  type WeChatSetupState,
} from "./wechat-channel-setup-api";

// feat-379-M3: preview assembled system prompt for an agent with given feature flags and custom text.
// Calls POST /im/v1/agents/{id}/prompt-preview (IM proxies to Gateway → agent core assembler).
// scenario is fixed to "direct" — group/heartbeat runtime segments are excluded from previews.
// feat-379-M6 (ISSUE-3): tool_ids must be forwarded so the assembler's has_tool() gate works.
// Without tool_ids, features like memory_curation that require a tool are never active.
export async function promptPreview(
  agentId: string,
  body: {
    features: Record<string, boolean>;
    tool_ids?: string[];
    work_mode?: "single_thread" | "global";
    skill_ids?: string[];
    skills_selection_mode?: "default_discovery" | "explicit_allowlist" | "explicit_denylist";
  },
  signal?: AbortSignal,
): Promise<string> {
  const result = await requestJson<{ prompt: string }>(`/im/v1/agents/${agentId}/prompt-preview`, {
    signal,
    method: "POST",
    body: JSON.stringify({
      ...body,
      scenario: "direct",
      tool_ids: body.tool_ids ?? [],
      skill_ids: body.skill_ids ?? [],
      skills_selection_mode: body.skills_selection_mode ?? "explicit_allowlist",
    }),
  });
  return result.prompt;
}

// feat-379-M9 (決策 11): node-level prompt-preview — used by agent-create page before
// the agent exists.  No agent_id needed; Gateway uses its default kernel to assemble.
// feat-383-M1: skill_ids and agent_id_hint added so kernel can resolve real skills and workspace.
export async function nodePromptPreview(
  nodeId: string,
  body: {
    features: Record<string, boolean>;
    tool_ids?: string[];
    work_mode?: "single_thread" | "global";
    skill_ids?: string[];
    skills_selection_mode?: "default_discovery" | "explicit_allowlist" | "explicit_denylist";
    agent_id_hint?: string;
    workspace_mode?: "default" | "custom";
    workspace_root?: string | null;
  }
): Promise<string> {
  const result = await requestJson<{ prompt: string }>(`/im/v1/nodes/${nodeId}/prompt-preview`, {
    method: "POST",
    body: JSON.stringify({
      ...body,
      scenario: "direct",
      tool_ids: body.tool_ids ?? [],
      skill_ids: body.skill_ids ?? [],
      skills_selection_mode: body.skills_selection_mode ?? "explicit_allowlist",
    }),
  });
  return result.prompt;
}

// ---------------------------------------------------------------------------
// feat-394-M3 WARNING-3: cron job list + delete APIs
// (spec Scenario: 配置页查看并手动删除任务)
// ---------------------------------------------------------------------------

export interface CronJobSummary {
  id: string;
  name: string;
  schedule: Record<string, unknown>;
  instruction: string;
  enabled: boolean;
  delete_after_run: boolean;
}

export async function listAgentCronJobs(agentId: string): Promise<CronJobSummary[]> {
  return requestJson<CronJobSummary[]>(`/im/v1/agents/${agentId}/cron/jobs`);
}

export async function deleteAgentCronJob(agentId: string, jobId: string): Promise<void> {
  const res = await authFetch(`/im/v1/agents/${agentId}/cron/jobs/${jobId}`, { method: "DELETE" });
  if (!res.ok && res.status !== 204) {
    throw new Error(`delete cron job failed: ${res.status}`);
  }
}

export interface AgentRoleDocument {
  content: string;
  version: string | null;
}

/** Read the Agent's current workspace role without initializing its file. */
export function getAgentRole(agentId: string, signal?: AbortSignal): Promise<AgentRoleDocument> {
  return requestJson<AgentRoleDocument>(`/im/v1/agents/${encodeURIComponent(agentId)}/role`, {signal});
}

/** Save only ROLE.md using the version the manager reviewed. */
export function saveAgentRole(agentId: string, document: AgentRoleDocument): Promise<AgentRoleDocument> {
  return requestJson<AgentRoleDocument>(`/im/v1/agents/${encodeURIComponent(agentId)}/role`, {
    method: "PUT",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(document),
  });
}

// ---------------------------------------------------------------------------
// feat-394-M13 (决策 G): HEARTBEAT.md read-only preview via WS RPC.
// Data comes from the gateway node — IM never reads workspace files directly.
// ---------------------------------------------------------------------------

export interface HeartbeatMdResponse {
  /** Raw HEARTBEAT.md content from the gateway workspace, empty when absent. */
  content: string;
  /** False when the gateway node is offline or timed out. */
  node_online: boolean;
}

/** Fetch the raw HEARTBEAT.md content for an agent via the WS RPC path. */
export async function getAgentHeartbeatMd(agentId: string, signal?: AbortSignal): Promise<HeartbeatMdResponse> {
  return requestJson<HeartbeatMdResponse>(`/im/v1/agents/${agentId}/heartbeat-md`, {signal});
}

export interface SkillUsageSessionRef {
  session_id?: string | null;
  tool_call_id?: string | null;
  timestamp?: string | null;
}

export interface SkillUsageItem {
  skill_id: string;
  name: string;
  source: string;
  state: string;
  use_count: number;
  statistics_since: string | null;
  last_used_at?: string | null;
  created_at?: string | null;
  archived_at?: string | null;
  archive_error?: string | null;
  session_refs: SkillUsageSessionRef[];
  recent_call_keys: string[];
  trend_buckets: number[];
}

export interface SkillUsageHealth {
  created_auto_total: number;
  active_auto_total: number;
  used_auto_total: number;
}

export interface SkillsUsageResponse {
  agent_id: string;
  node_id: string | null;
  node_online: boolean;
  statistics_since: string | null;
  period_start: string;
  period_end: string;
  skills: SkillUsageItem[];
  heatmap_data: number[];
  health: SkillUsageHealth;
}

export async function getAgentSkillsUsage(agentId: string): Promise<SkillsUsageResponse> {
  return requestJson<SkillsUsageResponse>(`/im/v1/agents/${agentId}/skills/usage`);
}

export type PluginText = string | Record<string, string>;
export interface AgentPlugin {
  name: string;
  display_name: PluginText;
  description: PluginText;
  version?: string;
  enabled: boolean;
  state: 'enabled' | 'disabled' | 'failed';
  rows: {id: string; name: PluginText}[];
  removable: boolean;
  diagnostics: string[];
}
export interface AgentPlugins {
  workspace: string;
  entries: AgentPlugin[];
  pending?: {action: string; target: string; enabled?: boolean; phase: 'waiting' | 'applying'};
  error?: string;
  diagnostics?: string[];
}
export type PluginCommand = {action: 'set_bundle'; target: string; enabled: boolean} | {action: 'remove_bundle'; target: string};
export function listAgentPlugins(agentId: string): Promise<AgentPlugins> {
  return requestJson(`/im/v1/agents/${encodeURIComponent(agentId)}/plugins`);
}
export function manageAgentPlugin(agentId: string, command: PluginCommand): Promise<AgentPlugins> {
  return requestJson(`/im/v1/agents/${encodeURIComponent(agentId)}/plugins`, {method: 'POST', body: JSON.stringify(command)});
}

export function getAgentCapabilityUsage(agentId: string): Promise<{ checked_at: string; active_tasks: number; active_schedules: number; busy: { kind: "feature" | "tool" | "skill"; name: string }[] }> {
  return requestJson(`/im/v1/agents/${encodeURIComponent(agentId)}/capability-usage`);
}
