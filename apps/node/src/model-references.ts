import {createHash} from 'node:crypto';
import type {AgentConfiguration} from '@nano/product-contracts';
import type {LocalAgent, NodeConfiguration} from './configuration.js';
import {ModelSetupError, type ModelConfiguration, type ModelDefinition, type ModelProvider} from './model-types.js';
import {DEEPSEEK_OFFICIAL, effectiveDshProvider, resolveModelReasoning, supportedReasoningLevels} from './providers.js';

type Usage = {agent_id:string; display_name:string; role:string};
export interface ModelEdit {
  usage_revision?:string;
  replacements?:{from:string;to:string}[];
}

/** Project active references only. The digest also fences ordering and reasoning choices not displayed in the UI. */
export function modelUsage(config: NodeConfiguration) {
  const usages = new Map<string,Usage[]>();
  const add = (name:string, role:string, agent?:LocalAgent) => {
    if (!name) return;
    const list = usages.get(name) ?? [];
    list.push({role,agent_id:agent?.agent_id ?? '',display_name:String(agent?.title ?? agent?.display_name ?? agent?.agent_id ?? '')});
    usages.set(name,list);
  };
  const {llm,agents} = config.value;
  add(llm.default_model,'system:default');
  const review = config.guardrailStatus();
  if (review.model) add(review.model,review.source === 'explicit' ? 'system:approval' : 'system:auto_approval');
  const choices = agents.map(agent => {
    const current = config.current(agent.agent_id)!;
    if (current.main_runtime === 'dsh') {
      add(current.default_model || llm.default_model,current.default_model ? 'main' : 'inherited',agent);
      for (const name of current.model_fallbacks ?? []) add(name,'fallback',agent);
    }
    const workers = current.execution_mode === 'native' ? undefined : current.worker_policy?.runtime_models?.dsh;
    if (workers?.default_model) add(workers.default_model,'worker_default',agent);
    for (const name of workers?.allowed_models ?? []) add(name,'worker_allowed',agent);
    return [agent.agent_id,current.main_runtime,current.default_model,current.model_fallbacks,current.reasoning_effort,workers];
  });
  const revision = createHash('sha256').update(JSON.stringify([[...usages],choices])).digest('hex');
  return {usages,revision};
}

function invalid(message:string):never { throw new ModelSetupError('invalid',message); }
function registered(llm:ModelConfiguration) {
  return new Map(llm.providers.flatMap(provider=>provider.models.map(model=>[model.name,{model,provider}] as const)));
}

function checkEffort(model:ModelDefinition, provider:ModelProvider, effort:string | null | undefined) {
  if (!effort) return;
  const reasoning = resolveModelReasoning(model, provider);
  if (!reasoning || reasoning.kind === 'fixed' || !reasoning.levels.some(level=>(level === 'none' ? 'off' : level) === (effort === 'none' ? 'off' : effort))) {
    invalid('The new model does not support a saved reasoning effort. Choose a compatible model.');
  }
}

/** Validate and project the entire edit against one authoritative node snapshot. */
export function projectModelEdit(config:NodeConfiguration, candidate:ModelConfiguration, edit:ModelEdit) {
  const {usages,revision} = modelUsage(config);
  if ((edit.usage_revision !== undefined || edit.replacements?.length) && edit.usage_revision !== revision)
    throw new ModelSetupError('conflict','Model usage changed. Review the latest choices before saving.');
  const original = config.value.llm;
  const before = registered(original), after = registered(candidate);
  const replacements = new Map<string,string>();
  for (const {from,to} of edit.replacements ?? []) {
    if (!before.has(from) || after.has(from) || !before.has(to) || !after.has(to) || replacements.has(from))
      invalid('Each removed model must have one distinct, retained target.');
    replacements.set(from,to);
  }
  const replace = (name:string) => replacements.get(name) ?? name;
  const dependencies = new Map<string,{agent_id:string;display_name:string}>();
  for (const [name,uses] of usages) {
    const targetEntry = after.get(replace(name));
    const target = targetEntry?.model;
    if (!target) {
      for (const {agent_id,display_name} of uses) if (agent_id) dependencies.set(agent_id,{agent_id,display_name});
      continue;
    }
    const oldEntry = before.get(name);
    const old = oldEntry?.model;
    const isOfficialReplyLimit = effectiveDshProvider(targetEntry.provider) === DEEPSEEK_OFFICIAL;
    if (old && uses.some(u=>u.agent_id || u.role === 'system:approval') &&
      ((target.input && old.input?.some(input=>!target.input!.includes(input))) ||
       (target.context_window && old.context_window && target.context_window < old.context_window) ||
       (!isOfficialReplyLimit && target.max_tokens && old.max_tokens && target.max_tokens < old.max_tokens))) {
      invalid('The new model has lower input or token limits. Choose a compatible model.');
    }
  }
  if (dependencies.size) throw new ModelSetupError('in_use','Change the model choices of these assistants first: '+[...dependencies.values()].map(dep=>dep.display_name).join(', '),[...dependencies.values()]);
  const effortUsers = config.value.agents.filter(agent => {
    const current = config.current(agent.agent_id)!;
    if (!current.reasoning_effort || (current.main_runtime ?? 'dsh') !== 'dsh') return false;
    const oldName = agent.default_model || original.default_model;
    if (replacements.has(oldName)) return false;
    const afterEntry = after.get(oldName);
    const beforeEntry = before.get(oldName);
    if (!afterEntry || beforeEntry?.model === afterEntry.model) return false;
    const levels = supportedReasoningLevels(afterEntry.model, afterEntry.provider);
    if (!levels) return Boolean(beforeEntry && supportedReasoningLevels(beforeEntry.model, beforeEntry.provider)?.length);
    const effort = current.reasoning_effort === 'none' ? 'off' : current.reasoning_effort;
    return !levels.includes(effort) && !levels.includes(current.reasoning_effort);
  });
  if (effortUsers.length) {
    throw new ModelSetupError('reasoning_effort_in_use', 'Change the reasoning effort of these assistants before removing this level.',
      effortUsers.map(agent => ({agent_id: agent.agent_id, display_name: String(agent.title ?? agent.display_name ?? agent.agent_id)})));
  }
  const llm = {...candidate,default_model:replacements.get(original.default_model) ?? candidate.default_model};
  if (original.tool_approval_model) {
    llm.tool_approval_model = replace(original.tool_approval_model);
    if (!after.has(llm.tool_approval_model)) throw new ModelSetupError('in_use','This model is used as the node safety review model. Choose a replacement before removing it.');
  } else delete llm.tool_approval_model;
  const agents = config.value.agents.map(agent=>{
    const current = config.current(agent.agent_id)!;
    const next = {...agent};
    if (current.main_runtime === 'dsh') {
      const oldMain = agent.default_model || original.default_model;
      if (agent.default_model) next.default_model = replace(agent.default_model);
      const main = next.default_model || llm.default_model;
      const fallbacks = current.model_fallbacks?.map(replace) ?? [];
      if (fallbacks.length) next.model_fallbacks = fallbacks;
      if (new Set([main,...fallbacks]).size !== fallbacks.length + 1) invalid('Primary and fallback models must be different.');
      const mainEntry = after.get(main)!;
      if (replacements.has(oldMain)) checkEffort(mainEntry.model, mainEntry.provider, current.reasoning_effort);
    }
    const workers = current.execution_mode === 'native' ? undefined : agent.worker_policy?.runtime_models?.dsh;
    if (workers) {
      const dsh = {...workers};
      if (workers.default_model) dsh.default_model = replace(workers.default_model);
      if (workers.allowed_models) dsh.allowed_models = [...new Set(workers.allowed_models.map(replace))];
      const worker = dsh.default_model || next.default_model || llm.default_model;
      if (dsh.allowed_models?.length && !dsh.allowed_models.includes(worker)) invalid('The worker default must be in its allowed models.');
      const workerEntry = after.get(worker);
      if (workerEntry) checkEffort(workerEntry.model, workerEntry.provider, dsh.reasoning_effort);
      next.worker_policy = {...agent.worker_policy!,runtime_models:{...agent.worker_policy!.runtime_models,dsh}};
    }
    return next;
  });
  return {llm,agents};
}

/** Only model-owned fields cross the hot-update boundary. */
export function modelRoute({agentId,revision,provider,model,reasoningEffort,modelFallbacks,workerPolicy,approval}:AgentConfiguration) {
  return {agentId,revision,provider,model,reasoningEffort,modelFallbacks,workerPolicy,reviewer:approval?.reviewer};
}
export type ModelRoute = ReturnType<typeof modelRoute>;
