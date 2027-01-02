import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Context } from '@deepseek-ai/cordis';
import { assembleContextFor, type Agent, type ModelSelection } from '@deepseek-ai/dsh-agent';
import { ReasoningEffortId } from '@deepseek-ai/dsh-llm';
import type { PromptAssembly } from '@deepseek-ai/dsh-system-prompt';

const diagnosticAssembly = new AsyncLocalStorage<boolean>();

export function isDiagnosticPromptAssembly(): boolean {
  return diagnosticAssembly.getStore() === true;
}

function selectionFor(agent: Agent): Readonly<ModelSelection> | undefined {
  const current = agent.model.current();
  if (current) return current;
  const header = agent.session.requestHeader()?.config;
  const provider = header?.provider ?? agent.options.provider;
  const model = header?.model ?? agent.options.model;
  if (!provider || !model) return undefined;
  const effort = header?.reasoningEffort ?? agent.options.reasoningEffort;
  return { provider, model, ...(effort ? { reasoningEffort: ReasoningEffortId(effort) } : {}) };
}

/**
 * Project the same scoped tool declarations as a native model step.
 */
export async function assembleAgentPrompt(ctx: Context, agent: Agent, signal = new AbortController().signal): Promise<PromptAssembly> {
  return diagnosticAssembly.run(true, () => ctx.systemPrompt.assemble({
    ...assembleContextFor(agent, signal),
    modelSelection: selectionFor(agent),
    toolStep: ToolStep.capture(ctx.tools, agent),
  }));
}
