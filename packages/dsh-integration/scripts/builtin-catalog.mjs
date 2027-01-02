import { Context } from '@deepseek-ai/cordis';
import LlmRuntime from '@deepseek-ai/dsh-llm';
import { DeepSeekAdapter, resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek';
import * as PiAi from '@deepseek-ai/dsh-llm-pi-ai';

function supported({provider, nativeAuth, baseURLEnv}) {
  if (provider === 'openai-codex') return true; // Separate device login.
  if (provider === 'deepseek' || provider === 'github-copilot') return false;
  return !!nativeAuth?.env.length && !baseURLEnv?.length;
}

function modelEntry(model, info) {
  const levels = info.reasoning?.efforts.map(effort => effort.id);
  return {
    id: model.id, name: model.name,
    contextWindow: model.contextWindow ?? info.context.contextWindow,
    maxTokens: model.maxTokens ?? info.defaultMaxTokens,
    inputModalities: info.inputModalities,
    ...levels?.some(level => level !== 'off') && {
      reasoning: {default: info.reasoning.defaultEffort, levels},
    },
  };
}

/** Read only bundled catalogs, without a credentials service, home, or network discovery. */
export async function builtinCatalog() {
  const ctx = new Context();
  const llm = await ctx.plugin(LlmRuntime).await();
  try {
    const discovery = await ctx.plugin(PiAi, {providers: {}}).await();
    const entries = ctx.llm.listConfigurableProviders().filter(supported);
    await discovery.dispose();
    // Only registered adapters can resolve the effective default for a model.
    const providers = Object.fromEntries(entries.map(entry => [entry.provider, {}]));
    const routes = await ctx.plugin(PiAi, {providers}).await();
    try {
      const catalog = [];
      for (const {provider, displayName} of entries) {
        const installed = await ctx.llm.discoverModels('llm-pi-ai', {provider});
        const models = await Promise.all(installed.map(async model =>
          modelEntry(model, await ctx.llm.resolveModelInfo(provider, model.id))));
        catalog.push({provider, display_name: displayName, models});
      }
      const options = resolveAdapterOptions({});
      const adapter = new DeepSeekAdapter({options: () => options});
      const provider = 'deepseek-official';
      // Dynamic listings can include models absent from the package. Ask the
      // adapter for its route default without adding a synthetic candidate.
      const unlisted = await adapter.resolveModel(provider, 'unlisted-catalog-probe');
      catalog.push({
        provider, display_name: 'DeepSeek',
        unlistedReasoning: modelEntry(unlisted, unlisted).reasoning,
        models: await Promise.all(options.models.map(async model =>
          modelEntry(model, await adapter.resolveModel(provider, model.id)))),
      });
      return catalog.sort((a,b) => a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0);
    } finally { await routes.dispose(); }
  } finally { await llm.dispose(); }
}
