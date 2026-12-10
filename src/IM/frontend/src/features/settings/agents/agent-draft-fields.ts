import { sanitizeStaticToolAllowlist } from "@nano/product-contracts/capabilities";
import type { AgentWorkerPolicy, CapabilitySnapshot, MainAgentRuntime, NodeAgentCreateRequest } from "./im-agent-config-api";

const DSH_ONLY_TOOLS = new Set([
  "notes",
  "history",
  "new_context",
  "get_context_remaining",
  "workflow",
  "plugin_manager",
  "cordis_inspect_list",
  "cordis_inspect_query",
]);

type EditableFields = Pick<NodeAgentCreateRequest,
  "display_name" | "description" | "features" | "skills" | "tool_allowlist" | "work_mode" | "main_runtime" | "default_model" | "model_fallbacks" | "approval_mode" | "worker_policy"
>;

/** Strip `'dsh'` from a worker policy when an Agent runs on an external CLI main runtime. */
export function stripDshFromWorkerPolicy(
  policy: AgentWorkerPolicy | null | undefined,
  targetRuntime: MainAgentRuntime,
): AgentWorkerPolicy | null {
  if (!policy) return null;
  if (targetRuntime === "dsh") return policy;
  const allowed = policy.allowed_runtimes.filter((rt) => rt !== "dsh");
  if (allowed.length === 0) return null;
  const defaultRuntime =
    policy.default_runtime === "dsh"
      ? (allowed.includes(targetRuntime) ? targetRuntime : allowed[0]!)
      : policy.default_runtime;
  const runtimeModels = policy.runtime_models
    ? Object.fromEntries(Object.entries(policy.runtime_models).filter(([rt]) => rt !== "dsh"))
    : undefined;
  return {
    allowed_runtimes: allowed,
    default_runtime: defaultRuntime,
    ...(runtimeModels && Object.keys(runtimeModels).length > 0 ? { runtime_models: runtimeModels } : {}),
  };
}

/** Return the clean field patch to apply when changing `main_runtime` in Create or Edit forms. */
export function patchForMainRuntimeChange<T extends Pick<EditableFields, "features" | "tool_allowlist" | "worker_policy" | "approval_mode" | "model_fallbacks">>(
  draft: T,
  nextRuntime: MainAgentRuntime,
): Partial<NodeAgentCreateRequest> {
  if (nextRuntime === "dsh") {
    return {
      main_runtime: "dsh",
      default_model: null,
      reasoning_effort: null,
    };
  }
  const nextFeatures = { ...(draft.features ?? {}) };
  delete nextFeatures.plugin_management;
  const nextTools = (draft.tool_allowlist ?? []).filter((name) => !DSH_ONLY_TOOLS.has(name));
  return {
    main_runtime: nextRuntime,
    default_model: null,
    model_fallbacks: [],
    reasoning_effort: null,
    approval_mode: null,
    features: nextFeatures,
    tool_allowlist: nextTools,
    worker_policy: stripDshFromWorkerPolicy(draft.worker_policy, nextRuntime),
  };
}

/** Normalize the fields edited in both the initial form and the saved configuration. */
export function normalizedAgentFields(draft: EditableFields, capabilities?: CapabilitySnapshot, personal = false) {
  const mainRuntime: MainAgentRuntime = draft.main_runtime ?? "dsh";
  const defaultModel = draft.default_model?.trim() || null;
  const workspaceTools = (capabilities?.tools ?? []).filter(tool => tool.source_group === "workspace").map(tool => tool.name);
  const rawTools = sanitizeStaticToolAllowlist(draft.tool_allowlist, draft.work_mode, personal ? "personal" : "root", workspaceTools);
  const features = { ...(draft.features ?? {}) };
  if (mainRuntime !== "dsh") {
    delete features.plugin_management;
  }
  return {
    display_name: draft.display_name.trim(),
    description: draft.description.trim(),
    ...(draft.main_runtime !== undefined ? { main_runtime: draft.main_runtime } : {}),
    features,
    skills: [...new Set(draft.skills.map(name => name.trim()).filter(Boolean))],
    tool_allowlist: mainRuntime === "dsh" ? rawTools : rawTools.filter((name) => !DSH_ONLY_TOOLS.has(name)),
    default_model: defaultModel,
    model_fallbacks: mainRuntime === "dsh" ? fallbacksAfterPrimaryChange(draft.model_fallbacks ?? [], defaultModel) : [],
    ...(draft.approval_mode !== undefined ? { approval_mode: mainRuntime === "dsh" ? draft.approval_mode : null } : {}),
    ...(draft.worker_policy !== undefined ? { worker_policy: draft.work_mode === "single_thread" ? null : stripDshFromWorkerPolicy(draft.worker_policy, mainRuntime) } : {}),
  };
}

export function fallbacksAfterPrimaryChange(fallbacks: string[], primary: string | null): string[] {
  if (!primary) return fallbacks;
  return fallbacks.filter((modelId) => modelId !== primary);
}
