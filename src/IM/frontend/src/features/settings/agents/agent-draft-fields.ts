import { selectMainRuntime } from "@nano/product-contracts/worker-runtimes";
import { filterToolsForMainRuntime, sanitizeStaticToolAllowlist } from "@nano/product-contracts/capabilities";
import type { CapabilitySnapshot, MainAgentRuntime, NodeAgentCreateRequest } from "./im-agent-config-api";

type EditableFields = Pick<NodeAgentCreateRequest,
  "display_name" | "description" | "features" | "skills" | "tool_allowlist" | "work_mode" | "main_runtime" | "runtime_mode" | "default_model" | "model_fallbacks" | "approval_mode" | "execution_mode" | "worker_policy"
>;

/** Return the clean field patch to apply when changing `main_runtime` in Create or Edit forms. */
export function patchForMainRuntimeChange<T extends Pick<EditableFields, "features" | "tool_allowlist" | "execution_mode" | "worker_policy" | "approval_mode" | "model_fallbacks">>(
  draft: T,
  nextRuntime: MainAgentRuntime,
  personal = false,
  capabilities?: CapabilitySnapshot,
): Partial<NodeAgentCreateRequest> {
  if (nextRuntime === "dsh") {
    return {
      main_runtime: "dsh",
      runtime_mode: null,
      default_model: selectMainRuntime(capabilities?.model_options.map(m => m.name) ?? [],
        capabilities?.platform_default_model, undefined, "dsh")?.default_model ?? null,
      reasoning_effort: null,
    };
  }
  const nextFeatures = { ...(draft.features ?? {}) };
  delete nextFeatures.plugin_management;
  const nextTools = filterToolsForMainRuntime(draft.tool_allowlist ?? [], nextRuntime, personal ? "personal" : "root");
  return {
    main_runtime: nextRuntime,
    runtime_mode: null,
    default_model: null,
    model_fallbacks: [],
    reasoning_effort: null,
    features: nextFeatures,
    tool_allowlist: nextTools,
    worker_policy: draft.worker_policy,
  };
}

/** Normalize the fields edited in both the initial form and the saved configuration. */
export function normalizedAgentFields(draft: EditableFields, capabilities?: CapabilitySnapshot, personal = false) {
  const mainRuntime: MainAgentRuntime = draft.main_runtime ?? "dsh";
  const defaultModel = draft.default_model?.trim() || null;
  const workspaceTools = (capabilities?.tools ?? []).filter(tool => tool.source_group === "workspace").map(tool => tool.name);
  const role = personal ? "personal" : "root";
  const cleanTools = sanitizeStaticToolAllowlist(draft.tool_allowlist, draft.work_mode, role, workspaceTools, mainRuntime);
  const features = { ...(draft.features ?? {}) };
  if (mainRuntime !== "dsh") {
    delete features.plugin_management;
  }
  return {
    display_name: draft.display_name.trim(),
    description: draft.description.trim(),
    ...(draft.main_runtime !== undefined ? { main_runtime: draft.main_runtime } : {}),
    ...(draft.runtime_mode !== undefined ? { runtime_mode: draft.runtime_mode ?? null } : {}),
    features,
    skills: [...new Set(draft.skills.map(name => name.trim()).filter(Boolean))],
    tool_allowlist: cleanTools,
    default_model: defaultModel,
    model_fallbacks: mainRuntime === "dsh" ? fallbacksAfterPrimaryChange(draft.model_fallbacks ?? [], defaultModel) : [],
    ...(draft.worker_policy !== undefined ? {
      worker_policy: draft.work_mode === "single_thread" ? null : draft.worker_policy,
    } : {}),
  };
}

export function fallbacksAfterPrimaryChange(fallbacks: string[], primary: string | null): string[] {
  if (!primary) return fallbacks;
  return fallbacks.filter((modelId) => modelId !== primary);
}
