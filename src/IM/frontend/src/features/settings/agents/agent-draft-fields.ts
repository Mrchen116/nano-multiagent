import { sanitizeStaticToolAllowlist } from "@nano/product-contracts/capabilities";
import type { CapabilitySnapshot, NodeAgentCreateRequest } from "./im-agent-config-api";

type EditableFields = Pick<NodeAgentCreateRequest,
  "display_name" | "description" | "features" | "skills" | "tool_allowlist" | "work_mode" | "default_model" | "model_fallbacks"
>;

/** Normalize the fields edited in both the initial form and the saved configuration. */
export function normalizedAgentFields(draft: EditableFields, capabilities?: CapabilitySnapshot, personal = false) {
  const defaultModel = draft.default_model?.trim() || null;
  const workspaceTools = (capabilities?.tools ?? []).filter(tool => tool.source_group === "workspace").map(tool => tool.name);
  return {
    display_name: draft.display_name.trim(),
    description: draft.description.trim(),
    features: draft.features ?? {},
    skills: [...new Set(draft.skills.map(name => name.trim()).filter(Boolean))],
    tool_allowlist: sanitizeStaticToolAllowlist(draft.tool_allowlist, draft.work_mode, personal ? "personal" : "root", workspaceTools),
    default_model: defaultModel,
    model_fallbacks: fallbacksAfterPrimaryChange(draft.model_fallbacks ?? [], defaultModel),
  };
}

export function fallbacksAfterPrimaryChange(fallbacks: string[], primary: string | null): string[] {
  if (!primary) return fallbacks;
  return fallbacks.filter((modelId) => modelId !== primary);
}
