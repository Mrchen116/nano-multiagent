import { credentialTarget, submission, sealSecret } from '../../node-secrets';
import { channelSecretAad } from "@nano/product-contracts/node-secrets";
import { randomUuid } from "../../../random-uuid";
import { channelHttp, controlHttp, settingsSections, type CreateAgentChannelInput, type UpdateAgentChannelInput, type WireAgentConfig, type ConfigurationDisplay,
  type AgentPlugins, type CronJobSummary, type SkillsUsageResponse, type DesktopPermissions, type PendingConfigOperation, type GuardrailStatus } from "@nano/product-contracts/im-control-http";
export type { CreateAgentChannelInput, UpdateAgentChannelInput, ConfigurationDisplay, AgentPlugins, CronJobSummary, SkillsUsageResponse, DesktopPermissions, PendingConfigOperation, GuardrailStatus } from "@nano/product-contracts/im-control-http";
import type { AgentHealthSummary } from "@nano/product-contracts";
import type { AgentProfileSummary } from "@nano/product-contracts/configuration";
import type { CapabilityBlock } from "@nano/product-contracts/capabilities";
import type {
  AgentWorkerPolicy,
  MainAgentRuntime,
  RuntimeModeRiskTier,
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
  MainAgentRuntime,
  RuntimeModeRiskTier,
  WorkerModelOption,
  WorkerModelProbeStatus,
  WorkerRuntime,
  WorkerRuntimeCatalogItem,
  WorkerRuntimeModelPolicy,
};

function normalizeItemsEnvelope<T>(payload: { items: T[] } | T[]): T[] {
  return Array.isArray(payload) ? payload : payload.items;
}

type ProfileFields = Pick<AgentProfileSummary, "agent_id" | "owner_id" | "display_name" | "description" |
  "profile_version" | "default_model" | "workspace_root" | "workspace_is_default">;
interface AgentRow extends ProfileFields {
  avatar_variant?: number;
  main_runtime?: MainAgentRuntime;
  runtime_mode?: string | null;
  effective_runtime_mode?: string | null;
  effective_runtime_mode_label?: string | null;
  effective_runtime_mode_risk?: RuntimeModeRiskTier | null;
  mode_apply_timing?: "immediate" | "next_turn";
  node_id?: string | null;
  node_name?: string | null;
  node_status?: string | null;
  health?: AgentHealthSummary | null;
  lifecycle_disabled?: boolean;
  lifecycle_stopping?: boolean;
  runtime_unavailable?: boolean;
  updated_at?: string | null;
}

export interface AgentSummary extends AgentRow {}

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

export interface AgentConfig extends AgentRow {
  signature?: string;
  signature_source?: "manual" | "auto" | "legacy";
  signature_status?: "pending" | "ready" | "failed" | "empty";
  // feat-379-M3: per-agent feature flags (key → bool); absent in old IM responses → treat as {}
  features?: Record<string, boolean>;
  // feat-379-M3: user custom instructions appended as pa.user_custom segment
  // feat-394 M9-E: heartbeat carries only cadence; enable lives in features["heartbeat"].
  heartbeat?: HeartbeatConfig;
  // feat-394 M9-E: cron field removed — no per-agent cron config; enable in features["cron_scheduling"].
  skills: string[];
  skills_selection_mode?: "explicit_denylist";
  tool_allowlist: string[];
  collaboration_scope: "team" | "project" | "owner_only";
  model_fallbacks: string[];
  reasoning_effort: string | null;
  approval_mode?: "cc" | "codex" | null;
  work_mode?: "single_thread" | "global";
  execution_mode?: "native" | "super";
  worker_policy?: AgentWorkerPolicy | null;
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
  inherited_approval_rules?: "cc" | "codex" | "dsh" | null;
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
  guardrail?: GuardrailStatus | null;
  default_workspace_template?: string | null;
  // feat-379-M3: feature toggle list; absent from older Gateway versions → treat as []
  features?: AgentFeature[];
  worker_runtimes?: WorkerRuntimeCatalogItem[];
  main_runtimes?: WorkerRuntimeCatalogItem[];
  desktop_permissions?: DesktopPermissions | null;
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

export type RuntimeVerification = NonNullable<Parameters<typeof controlHttp.configure.request>[0]["body"]["runtime_verification"]>;

export function verifyRuntime(nodeId: string, body: Parameters<typeof controlHttp.verifyRuntime.request>[0]["body"]) {
  return requestJson(controlHttp.verifyRuntime.request({params: {node_id: nodeId}, body}), AbortSignal.timeout(50_000));
}

export function restartRuntime(agentId: string) {
  return requestJson(controlHttp.restart.request({params: {agent_id: agentId}, body: {}}), AbortSignal.timeout(50_000));
}

export interface NodeAgentCreateRequest {
  runtime_verification?: RuntimeVerification;
  signature_mode?: "manual" | "auto";
  avatar_variant?: number;
  agent_id: string;
  owner_id: string;
  display_name: string;
  description: string;
  initial_role?: string;
  // Per-agent feature flags for new agents
  features?: Record<string, boolean>;
  skills: string[];
  skills_selection_mode?: "explicit_denylist";
  tool_allowlist: string[];
  collaboration_scope: "team" | "project" | "owner_only";
  main_runtime?: MainAgentRuntime;
  runtime_mode?: string | null;
  default_model: string | null;
  model_fallbacks?: string[];
  reasoning_effort: string | null;
  approval_mode?: "cc" | "codex" | null;
  work_mode?: "single_thread" | "global";
  execution_mode?: "native" | "super";
  worker_policy?: AgentWorkerPolicy | null;
  workspace_root: string | null;
  confirm_existing_workspace?: boolean;
}

export interface CreateAgentRequest extends NodeAgentCreateRequest {
  node_id?: string | null;
}

export interface UpdateAgentConfigRequest {
  runtime_verification?: RuntimeVerification;
  signature_mode?: "manual" | "auto";
  profile_version: number;
  display_name: string;
  description: string;
  // feat-379-M3: per-agent feature flags; omitted → server keeps existing
  features?: Record<string, boolean>;
  // feat-394 M9-E: heartbeat carries only cadence; enable in features["heartbeat"].
  heartbeat?: HeartbeatConfig;
  // feat-394 M9-E: cron removed from update request; enable in features["cron_scheduling"].
  skills: string[];
  skills_selection_mode?: "explicit_denylist";
  tool_allowlist: string[];
  collaboration_scope: "team" | "project" | "owner_only";
  confirm_scope_widen?: boolean;
  main_runtime?: MainAgentRuntime;
  runtime_mode?: string | null;
  default_model: string | null;
  model_fallbacks?: string[];
  reasoning_effort: string | null;
  approval_mode?: "cc" | "codex" | null;
  work_mode?: "single_thread" | "global";
  execution_mode?: "native" | "super";
  worker_policy?: AgentWorkerPolicy | null;
}

export interface AgentDetailState {
  config: AgentConfig;
  capabilities: AgentCapabilities;
  owningNode: AgentDetailNodeView | null;
  display: SettingsRead<ConfigurationDisplay>;
  ready: boolean;
  liveCapabilities: boolean;
  liveModelsReady: boolean;
  pendingOperation: PendingConfigOperation | null;
}

/** A successful observation is readable after disconnect, but never authorizes writes. */
export interface SettingsRead<T> {
  source: "current" | "last_known" | "unavailable";
  captured_at: string | null;
  data: T | null;
  error: { code: string; message: string } | null;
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
  credential_revision?: number;
  channel_id: string;
  provider: string;
  enabled: boolean;
  config: CreateAgentChannelInput["config"] & Record<string, unknown>;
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

interface ModelOptionWire {
  display_name?: string;
  provider_display_name?: string;
  name: string;
  provider?: string;
  reasoning?: unknown;
}

interface AgentCapabilitiesWire {
  inherited_approval_rules?: "cc" | "codex" | "dsh" | null;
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
  desktop_permissions?: DesktopPermissions | null;
}

interface NodeCapabilitiesWire {
  inherited_approval_rules?: "cc" | "codex" | "dsh" | null;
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
    ...(Array.isArray(raw.worker_runtimes) ? { worker_runtimes: raw.worker_runtimes } : {}),
    ...("main_runtimes" in raw && Array.isArray(raw.main_runtimes) ? { main_runtimes: raw.main_runtimes } : {}),
    ...("guardrail" in raw && raw.guardrail !== undefined ? { guardrail: raw.guardrail as GuardrailStatus | null } : {}),
    ...("desktop_permissions" in raw && raw.desktop_permissions ? { desktop_permissions: raw.desktop_permissions } : {}),
  };
}

export interface NodeCreateState {
  capabilities: NodeCapabilities;
}

export class AgentConfigRequestError extends Error {
  status: number;
  detail: string;
  code: string | null;
  agentId: string | null;
  blocks: CapabilityBlock[];
  operationId: string | null;
  changedKeys: string[];
  reason: "applying" | "waiting_idle" | null;
  startedAt: string | null;

  constructor(input: {
    status: number;
    detail: string;
    method: string;
    path: string;
    code?: string | null;
    agentId?: string | null;
    blocks?: CapabilityBlock[];
    operationId?: string | null;
    changedKeys?: string[];
    reason?: "applying" | "waiting_idle" | null;
    startedAt?: string | null;
  }) {
    super(`${input.method} ${input.path} failed: ${input.status} (${input.detail})`);
    this.name = "AgentConfigRequestError";
    this.status = input.status;
    this.detail = input.detail;
    this.code = input.code ?? null;
    this.agentId = input.agentId ?? null;
    this.blocks = input.blocks ?? [];
    this.operationId = input.operationId ?? null;
    this.changedKeys = input.changedKeys ?? [];
    this.reason = input.reason ?? null;
    this.startedAt = input.startedAt ?? null;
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

async function requestJson<T>(request: {path: string; init: RequestInit; decode(input: unknown): T}, signal?: AbortSignal): Promise<T> {
  const {path, init} = request;
  const response = await authFetch(path, signal ? {...init,signal} : init);
  if (!response.ok) {
    const method = init?.method ?? "GET";
    const { detail, code, agentId, blocks, operationId, changedKeys, reason, startedAt } = await readHttpError(response);
    throw new AgentConfigRequestError({
      status: response.status,
      detail,
      method,
      path,
      code,
      agentId,
      blocks,
      operationId,
      changedKeys,
      reason,
      startedAt,
    });
  }
  return request.decode(response.status === 204 ? undefined : await response.json());
}

export async function listAgentSummaries(signal?: AbortSignal) {
  const payload = await requestJson(controlHttp.agents.request({}), signal);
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
export function normalizeAgentConfigResponse(config: WireAgentConfig): AgentConfig {
  // Parse heartbeat_json → heartbeat cadence when present and not already set.
  // feat-394 M9-E: only extract cadence fields; enabled is not stored in heartbeat_json.
  let heartbeat: HeartbeatConfig | undefined = config.heartbeat;
  if (heartbeat === undefined && typeof config.heartbeat_json === "string" && config.heartbeat_json.trim()) {
    try {
      const parsed = controlHttp.config.response.shape.heartbeat.unwrap().safeParse(JSON.parse(config.heartbeat_json));
      heartbeat = parsed.success && Object.keys(parsed.data).length ? parsed.data : undefined;
    } catch {
      // malformed JSON: leave as undefined
    }
  }

  return {
    ...config,
    main_runtime: config.main_runtime ?? "dsh",
    avatar_variant: config.avatar_variant ?? undefined,
    skills: config.skills?.filter(name => name !== 'skill-creator') ?? [],
    features: Object.fromEntries(Object.entries(config.features ?? {}).filter(([key]) => !['memory_curation', 'skill_creation'].includes(key))),
    work_mode: config.work_mode === "global" ? "global" : "single_thread",
    skills_selection_mode: "explicit_denylist",
    heartbeat,
    approval_mode: config.approval_mode === "cc" || config.approval_mode === "codex" ? config.approval_mode : null,
    runtime_mode: typeof config.runtime_mode === "string" && config.runtime_mode.trim() ? config.runtime_mode.trim() : null,
    effective_runtime_mode: typeof config.effective_runtime_mode === "string" ? config.effective_runtime_mode : null,
    effective_runtime_mode_label: typeof config.effective_runtime_mode_label === "string" ? config.effective_runtime_mode_label : null,
    effective_runtime_mode_risk: config.effective_runtime_mode_risk ?? null,
    ...(config.mode_apply_timing ? { mode_apply_timing: config.mode_apply_timing } : {}),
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
  const raw = await requestJson(controlHttp.config.request(agentId,source));
  return normalizeAgentConfigResponse(raw);
}

export function getAgentCapabilities(agentId: string) {
  return requestJson(controlHttp.agentCatalog.request({params:{agent_id:agentId}}));
}

export async function listNodes(onCatalog: (state: NodeCreateState) => void, signal: AbortSignal) {
  const nodes = await requestJson(controlHttp.creationNodes.request(), signal);
  return nodes.map(({creation_capabilities, ...node}) => {
    if (creation_capabilities && !signal.aborted) onCatalog({capabilities: toCapabilitySnapshot(creation_capabilities, node)});
    return node;
  });
}

export function getNodeCapabilities(nodeId: string) {
  return requestJson(controlHttp.nodeCatalog.request({params:{node_id:nodeId}}));
}

/** Force zero-token worker model catalog refresh on a connected node via IM. */
export function refreshNodeWorkers(nodeId:string) {
  return requestJson(controlHttp.refreshWorkers.request({params:{node_id:nodeId},body:{}}));
}

/** Ensure the bundled or system macOS desktop control component is running on an online node. */
export function ensureNodeDesktopControl(nodeId: string, repair = true) {
  return requestJson(controlHttp.ensureDesktopControl.request({ params: { node_id: nodeId }, body: { repair } }));
}

/** Hot-update node-level runtime policy through the connected Node. */
export function updateNodeRuntimeSettings(
  nodeId:string, payload:Parameters<typeof controlHttp.updateRuntimeSettings.request>[0]['body'],
) {
  return requestJson(controlHttp.updateRuntimeSettings.request({params:{node_id:nodeId},body:payload}));
}

/** Run a read-only dry-run probe for a local custom ACP worker on a connected Node. */
export async function probeNodeAcpWorker(
  nodeId: string,
  payload: Parameters<typeof controlHttp.probeAcpWorker.request>[0]['body'],
  signal?: AbortSignal,
) {
  if (payload.env_updates?.some(item=>item.value!==null)) {
    const target=await credentialTarget(nodeId,'acp');
    if (target) {
      const {env_updates,...rest}=payload;
      const input={...rest};
      const sealed=submission(target,'acp-probe',input,{env_updates:JSON.stringify(env_updates)});
      return requestJson(controlHttp.sealedProbeAcpWorker.request({
        params:{node_id:nodeId},body:{input,submission:sealed},
      }), signal);
    }
  }
  return requestJson(
    controlHttp.probeAcpWorker.request({ params: { node_id: nodeId }, body: payload }),
    signal,
  );
}

/** Create or update one local custom ACP worker runtime on a connected Node. */
export async function upsertNodeAcpWorker(
  nodeId: string,
  runtimeId: Parameters<typeof controlHttp.upsertAcpWorker.request>[0]['params']['runtime_id'],
  payload: Parameters<typeof controlHttp.upsertAcpWorker.request>[0]['body'],
) {
  if (payload.env_updates?.some(item=>item.value!==null)) {
    const target=await credentialTarget(nodeId,'acp');
    if (target) {
      const {env_updates,...rest}=payload;
      const input={...rest, runtime_id:runtimeId};
      const sealed=submission(target,'acp-upsert',input,{env_updates:JSON.stringify(env_updates)});
      return requestJson(controlHttp.sealedUpsertAcpWorker.request({
        params:{node_id:nodeId, runtime_id:runtimeId},body:{input,submission:sealed},
      }));
    }
  }
  return requestJson(controlHttp.upsertAcpWorker.request({ params: { node_id: nodeId, runtime_id: runtimeId }, body: payload }));
}

/** Delete one local custom ACP worker runtime from a connected Node. */
export function deleteNodeAcpWorker(
  nodeId: string,
  runtimeId: Parameters<typeof controlHttp.deleteAcpWorker.request>[0]['params']['runtime_id'],
) {
  return requestJson(controlHttp.deleteAcpWorker.request({ params: { node_id: nodeId, runtime_id: runtimeId } }));
}

export async function createNodeAgent(nodeId: string, next: NodeAgentCreateRequest) {
  const raw = await requestJson(controlHttp.create.request({params:{node_id:nodeId},body:next}));
  return normalizeAgentConfigResponse(raw);
}

/** Read committed settings and independently confirmed live capabilities.
 * Args:
 *   signal: Cancels reads superseded by a connection change.
 */
export async function getAgentDetailState(
  agentId: string,
  signal?: AbortSignal,
  view: boolean | "saved" | "models" = false,
  refresh = false,
): Promise<AgentDetailState> {
  const result = await requestJson(controlHttp.settings.request(agentId, view, refresh), signal);
  const config = normalizeAgentConfigResponse(result.config);
  const display = result.display.data;
  const liveModels = result.live_models ?? null;
  // Display labels may survive a disconnect; they are deliberately not a live catalogue.
  const capabilities = result.live_capabilities
    ? toCapabilitySnapshot(result.live_capabilities, null)
    : toCapabilitySnapshot({
        node_id: result.node.node_id ?? "",
        node_name: config.node_name ?? undefined,
        model_options: liveModels?.models ?? display?.models ?? [],
        inherited_approval_rules: display?.inherited_approval_rules ?? null,
        platform_default_model: liveModels
          ? liveModels.platform_default_model
          : (display?.derived_current ? display.models.find(model => model.source === "inherited")?.name : null),
        ...(liveModels?.tool_approval_model !== undefined ? { tool_approval_model: liveModels.tool_approval_model } : {}),
        ...(liveModels?.worker_runtimes ? { worker_runtimes: liveModels.worker_runtimes } : {}),
        ...(liveModels?.main_runtimes ? { main_runtimes: liveModels.main_runtimes } : {}),
        ...((liveModels?.guardrail ?? display?.guardrail) !== undefined
          ? { guardrail: liveModels?.guardrail ?? display?.guardrail ?? null }
          : {}),
        tools: display?.tools ?? config.tool_allowlist.map(name => ({name, description: ""})),
        skills: display?.skills.map(skill => ({...skill,description:skill.description ?? ""})) ?? config.skills.map(name => ({name, description: ""})),
        features: display?.features.map(feature => ({...feature, label_i18n:feature.label_i18n ?? "", help_i18n:feature.help_i18n ?? "", default_on: feature.enabled ?? false, available: false, requires: {features: [], tools: [], skills: []}})) ??
          Object.entries(config.features ?? {}).map(([key, enabled]) => ({key, label_i18n: `agents.features.${key}.label`, help_i18n: `agents.features.${key}.help`, default_on: enabled, available: false, requires: {features: [], tools: [], skills: []}})),
      }, null);
  capabilities.node_status = result.node.state;
  return {
    config: {...config, node_id: result.node.node_id, node_status: result.node.state},
    capabilities, owningNode: null,
    display: result.display, ready: result.ready,
    liveCapabilities: result.live_capabilities !== null,
    liveModelsReady: result.live_capabilities !== null || liveModels !== null,
    pendingOperation: result.pending_operation,
  };
}

/** Read one finite settings section without confusing an unavailable result with an empty list. */
export function getAgentSettingsSection(agentId: string, section: "plugins", signal?: AbortSignal): Promise<SettingsRead<AgentPlugins>>;
export function getAgentSettingsSection(agentId: string, section: "cron", signal?: AbortSignal): Promise<SettingsRead<CronJobSummary[]>>;
export function getAgentSettingsSection(agentId: string, section: "usage", signal?: AbortSignal): Promise<SettingsRead<SkillsUsageResponse>>;
export function getAgentSettingsSection(agentId: string, section: keyof typeof settingsSections, signal?: AbortSignal) {
  switch (section) {
    case "cron": return requestJson(settingsSections.cron.request(agentId),signal);
    case "plugins": return requestJson(settingsSections.plugins.request(agentId),signal);
    case "usage": return requestJson(settingsSections.usage.request(agentId),signal);
  }
}

export function getNodeApprovalRules(nodeId: string, workspaceRoot: string) {
  return requestJson(controlHttp.nodeApproval.request(nodeId,workspaceRoot));
}

export async function getNodeCreateState(nodeId: string): Promise<NodeCreateState> {
  const capabilities = await getNodeCapabilities(nodeId);
  return { capabilities: toCapabilitySnapshot(capabilities, null) };
}

export async function updateAgentConfig(agentId: string, next: UpdateAgentConfigRequest): Promise<AgentConfig> {
  const raw = await requestJson(controlHttp.configure.request({params:{agent_id:agentId},body:{
      profile_version: next.profile_version,
      runtime_verification: next.runtime_verification,
      display_name: next.display_name,
      description: next.description,
      ...(next.signature_mode ? { signature_mode: next.signature_mode } : {}),
      ...(next.features !== undefined ? { features: next.features } : {}),
      // feat-394 M9-E: pass heartbeat cadence when present; enable is in features.
      ...(next.heartbeat !== undefined ? { heartbeat: next.heartbeat } : {}),
      // feat-394 M9-E: cron has no config object; enable is in features["cron_scheduling"].
      skills: next.skills,
      skills_selection_mode: "explicit_denylist",
      tool_allowlist: next.tool_allowlist,
      collaboration_scope: next.collaboration_scope,
      ...(next.confirm_scope_widen ? { confirm_scope_widen: true } : {}),
      ...(next.main_runtime !== undefined ? { main_runtime: next.main_runtime } : {}),
      ...(next.runtime_mode !== undefined ? { runtime_mode: next.runtime_mode } : {}),
      default_model: next.default_model,
      model_fallbacks: next.model_fallbacks ?? [],
      reasoning_effort: next.reasoning_effort,
      ...(next.work_mode !== "single_thread" && next.execution_mode ? { execution_mode: next.execution_mode } : {}),
      ...(next.worker_policy !== undefined ? {worker_policy:next.worker_policy} : {}),
  }}));
  return normalizeAgentConfigResponse(raw);
}

export async function listAgentChannels(agentId: string, signal?: AbortSignal): Promise<AgentChannelResource[]> {
  return requestJson(channelHttp.list.request({params:{agent_id:agentId}}),signal);
}
async function sealedFeishu(nodeId:string,agentId:string,next:CreateAgentChannelInput|UpdateAgentChannelInput,
  editing?:{channelId:string;revision?:number}) {
  if (next.credentials.mode === "keep") return;
  const target = await credentialTarget(nodeId,"channel");
  if (!target) return;
  if (!("app_id" in next.config) || (editing && editing.revision === undefined)) throw new Error("请刷新通道配置后重试。");
  const channel_id = editing?.channelId ?? randomUuid();
  const credential_revision = (editing?.revision ?? 0)+1;
  const config = {app_id:next.config.app_id.trim()};
  const aad = channelSecretAad(target.owner_id,{
    channel_id,credential_revision,agent_id:agentId,node_id:target.node_id,credential_key_id:target.key_id,config,provider:"feishu",
  });
  const envelope = sealSecret(target.public_key,"channel",{app_secret:next.credentials.app_secret},aad);
  return {config,credentials:{mode:"sealed" as const,key_id:target.key_id,channel_id,credential_revision,envelope}};
}

export async function createAgentChannel(agentId: string, next: CreateAgentChannelInput,nodeId:string): Promise<AgentChannel> {
  const params = {agent_id:agentId};
  const sealed = await sealedFeishu(nodeId,agentId,next);
  if (sealed) return requestJson(channelHttp.sealedCreate.request({params,body:{...sealed,provider:"feishu",enabled:next.enabled}}));
  return requestJson(channelHttp.create.request({params,body:next}));
}
export async function updateAgentChannel(agentId: string, channelId: string, next: UpdateAgentChannelInput,nodeId:string,revision?:number): Promise<AgentChannel> {
  const params = {agent_id:agentId,channel_id:channelId};
  const sealed = await sealedFeishu(nodeId,agentId,next,{channelId,revision});
  if (sealed) return requestJson(channelHttp.sealedEdit.request({params,body:{...sealed,channel_revision:next.channel_revision,enabled:next.enabled}}));
  return requestJson(channelHttp.edit.request({params,body:next}));
}
export function reconnectAgentChannel(agentId: string, channelId: string): Promise<AgentChannel> {
  return requestJson(channelHttp.reconnect.request({params:{agent_id:agentId,channel_id:channelId},body:{}}));
}
export function deleteAgentChannel(agentId: string, channelId: string, channelRevision:number): Promise<AgentChannelRemoval> {
  return requestJson(channelHttp.remove.request(agentId,channelId,channelRevision));
}
export function retryAgentChannelRemoval(agentId:string,channelId:string): Promise<AgentChannelRemoval> {
  return requestJson(channelHttp.retryRemoval.request({params:{agent_id:agentId,channel_id:channelId},body:{}}));
}

export {
  setupWeChatChannel,
  type WeChatChannelSetupInput,
  type WeChatChannelSetupResponse,
  type WeChatSetupState,
} from "./wechat-channel-setup-api";

interface PromptPreviewOptions {
  features: Record<string, boolean>;
  tool_ids?: string[];
  work_mode?: "single_thread" | "global";
  execution_mode?: "native" | "super";
  skill_ids?: string[];
  skills_selection_mode?: AgentConfig["skills_selection_mode"];
}

function promptPreviewBody(options: PromptPreviewOptions) {
  return {
    ...options,
    scenario: "direct" as const,
    tool_ids: options.tool_ids ?? [],
    skill_ids: options.skill_ids ?? [],
    skills_selection_mode: options.skills_selection_mode ?? "explicit_denylist",
  };
}

/** Preview the existing Agent's direct-message prompt with its selected capabilities. */
export async function promptPreview(agentId: string, body: PromptPreviewOptions, signal?: AbortSignal): Promise<string> {
  const result = await requestJson(controlHttp.agentPreview.request({params:{agent_id:agentId},body:promptPreviewBody(body)}), signal);
  return result.prompt;
}

/** Ask the selected node to preview a new Agent with the creation draft's workspace. */
export async function nodePromptPreview(nodeId: string, body: PromptPreviewOptions & {
  agent_id_hint?: string;
  workspace_mode?: "default" | "custom";
  workspace_root?: string | null;
}): Promise<string> {
  const result = await requestJson(controlHttp.nodePreview.request({params:{node_id:nodeId},body:promptPreviewBody(body)}));
  return result.prompt;
}

// ---------------------------------------------------------------------------
// feat-394-M3 WARNING-3: cron job list + delete APIs
// (spec Scenario: 配置页查看并手动删除任务)
// ---------------------------------------------------------------------------

export function listAgentCronJobs(agentId: string) {
  return requestJson(controlHttp.cron.request({params:{agent_id:agentId}}));
}

export async function deleteAgentCronJob(agentId: string, jobId: string): Promise<void> {
  await requestJson(controlHttp.deleteJob.request({params:{agent_id:agentId,job_id:jobId}}));
}

export interface AgentRoleDocument {
  content: string;
  version: string | null;
}

/** Read the Agent's current workspace role without initializing its file. */
export function getAgentRole(agentId: string, signal?: AbortSignal): Promise<AgentRoleDocument> {
  return requestJson(controlHttp.role.request({params:{agent_id:agentId}}),signal);
}

/** Save only ROLE.md using the version the manager reviewed. */
export function saveAgentRole(agentId: string, document: AgentRoleDocument): Promise<AgentRoleDocument> {
  return requestJson(controlHttp.saveRole.request({params:{agent_id:agentId},body:document}));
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
  return requestJson(controlHttp.heartbeat.request({params:{agent_id:agentId}}),signal);
}

export type SkillUsageItem = SkillsUsageResponse["skills"][number];
export function getAgentSkillsUsage(agentId: string) {
  return requestJson(controlHttp.skillUsage.request({params:{agent_id:agentId}}));
}

export type PluginText = string | Record<string, string>;
export type AgentPlugin = AgentPlugins["entries"][number];
export type PluginCommand = {action: 'set_bundle'; target: string; enabled: boolean} | {action: 'remove_bundle'; target: string};
export function listAgentPlugins(agentId: string): Promise<AgentPlugins> {
  return requestJson(controlHttp.plugins.request({params:{agent_id:agentId}}));
}
export function manageAgentPlugin(agentId: string, command: PluginCommand): Promise<AgentPlugins> {
  return requestJson(controlHttp.managePlugins.request({params:{agent_id:agentId},body:command}));
}

export function getAgentCapabilityUsage(agentId: string) {
  return requestJson(controlHttp.capabilityUsage.request({params:{agent_id:agentId}}));
}
