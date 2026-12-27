import {definitionsForRole, featureClosure, fixedTools} from '@nano/product-contracts/capabilities';
import type { AgentConfiguration, WorkerRuntimeCatalogItem } from "@nano/product-contracts";
import type { DesktopPermissions } from "@nano/product-contracts/node-rpc";
import { resolveModelReasoning, type RuntimeModelReasoningFallback } from "./providers.js";
import type { NodeConfigurationFile } from "./configuration.js";
import { resolveGuardrailStatus } from "./guardrail-service.js";

function isDefaultOnBuiltinSkill(name: string, agent?: AgentConfiguration): boolean {
  if (name === 'nano-role-agreement') return agent?.knowledge?.memoryMode !== 'legacy';
  if (name === 'nano-ecosystem' || name === 'nano-proactive-care' || name === 'nano-event-source-development') return !agent || agent.mode === 'global';
  if (name === 'nano-agent-creation' || name === 'nano-agent-management' || name === 'nano-node-management') return !!agent?.personal;
  if (name === 'nano-computer-use') return false;
  return true;
}

function projectSkillSourceGroup(source?: string): string | undefined {
  if (source === 'project' || source === 'workspace' || source === 'agent') return 'workspace';
  if (source === 'compat') return 'compatibility';
  if (source === 'global' || source === 'builtin') return 'global';
  return source;
}

interface Catalog {
  workflows?: { name: string; description: string }[];
  model_reasoning?: Record<string, RuntimeModelReasoningFallback>;
  tools: {
    name: string;
    description: string;
    source_group?: "workspace";
    enabled?: boolean;
    plugin_bundle?: string;
    plugin_title?: string | Record<string, string>;
  }[];
  skills: {
    name: string;
    description: string;
    path?: string;
    source?: string;
  }[];
}
/** Pure in-memory node model & reasoning catalog projection without launching any inspection worker.
 *
 * Args:
 *   node: Current trusted node configuration file.
 *   workerRuntimesCatalog: Optional external CLI / worker runtime catalog snapshot.
 *   modelReasoningFallback: Optional cached runtime reasoning descriptors keyed by `provider\0modelId`.
 * Returns:
 *   Model catalog payload safe for settings UIs and `node.models.catalog`.
 */
export function projectModelCatalog(
  node: NodeConfigurationFile,
  workerRuntimesCatalog?: readonly WorkerRuntimeCatalogItem[],
  modelReasoningFallback?: Record<string, RuntimeModelReasoningFallback>,
) {
  return {
    platform_default_model: node.llm.default_model,
    tool_approval_model: node.llm.tool_approval_model ?? null,
    guardrail: resolveGuardrailStatus(node.llm),
    ...(workerRuntimesCatalog ? { worker_runtimes: [...workerRuntimesCatalog] } : {}),
    models: node.llm.providers.flatMap((provider) =>
      provider.models.map((model) => {
        const fallback = modelReasoningFallback?.[`${provider.name}\u0000${model.id ?? model.name}`];
        const reasoning = resolveModelReasoning(model, fallback);
        return {
          name: model.name,
          provider: provider.name,
          display_name: model.display_name ?? model.id ?? model.name,
          provider_display_name: provider.display_name ?? provider.name,
          ...(reasoning?.kind === "selectable"
            ? { reasoning: { kind: "selectable" as const, default: reasoning.default, levels: reasoning.levels } }
            : reasoning?.kind === "fixed"
              ? { reasoning: { kind: "fixed" as const } }
              : {}),
        };
      }),
    ),
  };
}

/** Existing IM capability payload, populated from native names and node-owned models. */
export function projectCapabilities(
  catalog: Catalog,
  node: NodeConfigurationFile,
  agent?: AgentConfiguration,
  workerRuntimesCatalog?: readonly WorkerRuntimeCatalogItem[],
  desktopPermissions?: DesktopPermissions | null,
) {
  const workflowEnabled =
    catalog.tools.some((tool) => tool.name === "workflow") &&
    (!agent ||
      agent.toolAllowlist === undefined ||
      agent.toolAllowlist.includes("workflow"));
  const resolvedEntry = agent
    ? (() => {
        const provider = node.llm.providers.find(p => p.name === agent.provider);
        const found = provider?.models.find(m => (m.id ?? m.name) === agent.model);
        return provider && found ? { provider, model: found } : undefined;
      })()
    : (() => {
        for (const provider of node.llm.providers) {
          const found = provider.models.find(m => m.name === node.llm.default_model);
          if (found) return { provider, model: found };
        }
        return undefined;
      })();
  const reasoningFor = (providerName: string, entry: NodeConfigurationFile["llm"]["providers"][number]["models"][number]) => {
    const fallback = catalog.model_reasoning?.[`${providerName}\u0000${entry.id ?? entry.name}`];
    return resolveModelReasoning(entry, fallback);
  };
  const activeReasoning = resolvedEntry ? reasoningFor(resolvedEntry.provider.name, resolvedEntry.model) : undefined;
  const levels = activeReasoning?.kind === "selectable" ? activeReasoning.levels : [];
  const modelCatalog = projectModelCatalog(node, workerRuntimesCatalog, catalog.model_reasoning);
  return {
    relay: true,
    send_message: true,
    config_sync: true,
    channel_bootstrap: true,
    ...modelCatalog,
    ...(desktopPermissions ? { desktop_permissions: desktopPermissions } : {}),
    tools: catalog.tools.filter(tool => tool.name !== 'memory').map((tool) => ({
      name: tool.name,
      description: tool.description,
      default_on: tool.source_group !== "workspace" && !["computer_use", "send_message", "run_code", "subagent_fork", "exit_plan_mode", "create_goal", "get_goal", "update_goal"].includes(tool.name),
      ...(tool.source_group === "workspace"
        ? {
            source_group: tool.source_group,
            enabled: tool.enabled,
            ...(tool.plugin_bundle ? { plugin_bundle: tool.plugin_bundle } : {}),
            ...(tool.plugin_title !== undefined ? { plugin_title: tool.plugin_title } : {}),
          }
        : {}),
    })),
    skills: catalog.skills
      .filter(skill =>
        skill.name !== 'skill-creator'
        && (!['nano-ecosystem', 'nano-proactive-care', 'nano-event-source-development'].includes(skill.name) || !agent || agent.mode === 'global')
        && !(skill.name === 'conversation-skill-distiller' && (!agent || agent.mode === 'global')),
      )
      .map((skill) => ({
        name: skill.name,
        description: skill.description,
        location: skill.path,
        source_group: projectSkillSourceGroup(skill.source),
        default_on: skill.source === "global" || skill.source === "agent" || (skill.source === "builtin" && isDefaultOnBuiltinSkill(skill.name, agent)),
      })),
    fixed_tools: fixedTools(agent?.mode, agent?.personal ? 'personal' : 'root', catalog.tools.some(tool => tool.name === 'new_context'), agent?.mainRuntime ?? 'dsh'),
    memory_mode: agent?.knowledge?.memoryMode ?? 'document',
    features: (() => {
      const roleFeatures = definitionsForRole(
        Boolean(agent?.personal),
        undefined,
        agent ? (agent.mode === 'global' ? 'global' : 'single_thread') : 'global',
        agent?.mainRuntime ?? 'dsh',
      );
      return roleFeatures.filter(feature => feature.key !== 'dreaming' || agent?.knowledge?.memoryMode !== 'legacy').map((feature) => {
        const closure = featureClosure(Object.fromEntries(roleFeatures.map(item => [item.key, item.key === feature.key])), roleFeatures);
        const available = roleFeatures.filter(item => closure[item.key]).every(item =>
          item.requires.tools.every(name => catalog.tools.some(tool => tool.name === name)) && item.requires.skills.every(name => catalog.skills.some(skill => skill.name === name)));
        return {
          ...feature,
          label_i18n: `feature.${feature.key}.label`,
          help_i18n: `feature.${feature.key}.help`,
          available,
        };
      });
    })(),
    commands: [
      { name: "new", description: "Start a new conversation context" },
      { name: "stop", description: "Stop the active response" },
      {
        name: "compact",
        description: "Compact earlier context with optional focus",
      },
      ...(levels.length
        ? [
            {
              name: "effort",
              description: `Reasoning effort: ${[...levels, ...(workflowEnabled && levels.includes("xhigh") ? ["ultracode"] : [])].join(", ")}`,
            },
          ]
        : []),
      ...(workflowEnabled
        ? [
            {
              name: "workflows",
              description: "Inspect and control background workflows",
            },
            {name: "config", description: "Set workflowSizeGuideline: unrestricted, small, medium, large"},
            ...(catalog.workflows ?? []),
          ]
        : []),
    ],
  };
}
