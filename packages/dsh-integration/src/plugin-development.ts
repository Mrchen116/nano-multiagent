import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-cordis-host-runner';
import { defineTool, ToolContextUnavailableError } from '@deepseek-ai/dsh-tools';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';

const require = createRequire(import.meta.url);
const topics = {
  tool: { packages: ['@deepseek-ai/dsh-tools'], supported: 'Register new workspace tools using the public defineTool DSL or its supported raw schema subset, output schema/render and execute. Do not shadow existing tools or bypass their permissions.' },
  prompt: { packages: ['@deepseek-ai/dsh-system-prompt'], supported: 'Contribute uniquely named section/context entries. Do not use complete, shadow host sections, suppress runtime context or change identity/approval/delivery rules.' },
  service: { packages: ['@deepseek-ai/cordis', '@deepseek-ai/cordis-plugin-loader', '@deepseek-ai/dsh-cordis-host-runner'], supported: 'Provide plugin-private services inside a shared group with isolate. Own resources through ctx.effect cleanup. Each Agent preset mounts its own instance; installation state belongs to that Agent Home, even when Agents share a workspace. When cordis_inspect_list and cordis_inspect_query are enabled, use them to inspect available plugin schemas and package metadata read-only.' },
  events: { packages: ['@deepseek-ai/cordis', '@deepseek-ai/dsh-tools', '@deepseek-ai/dsh-scope'], supported: 'Passively observe scope-filtered tools/result, filtering your own tool names. Do not mutate frozen results or dispatch more tools from the observer. tools/change and system-prompt/change are unfiltered, not private workspace events. File watchers must target explicit workspace data and close on disposal.' },
  compaction: { packages: ['@deepseek-ai/dsh-compaction', '@deepseek-ai/dsh-compaction-basic'], supported: 'Use an isolated compaction provider. Prefer BasicCompactionEngine configuration or its public summarize hook; preserve native transactions, cancellation and tool pairing. Keep native defaults for ordinary work and report which compaction paths were actually observed.' },
} as const;

export type PluginApiTopic = keyof typeof topics;
export const pluginApiTopics = Object.keys(topics) as PluginApiTopic[];

interface Manifest {
  version: string;
  exports: Record<string, string | { types?: string }>;
}

function installedPackage(name: string) {
  const manifestPath = require.resolve(`${name}/package.json`);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as Manifest;
  const packageDir = dirname(manifestPath);
  const types = Object.entries(manifest.exports).flatMap(([entry, target]) => {
    if (typeof target === 'string' || !target.types) return [];
    const path = resolve(packageDir, target.types);
    if (!existsSync(path)) throw new Error(`Declared public types are missing: ${name}${entry} (${path})`);
    return [{ import: entry === '.' ? name : name + entry.slice(1), path }];
  });
  const readme = resolve(packageDir, 'README.md');
  return { name, version: manifest.version, packageDir, ...(existsSync(readme) ? { readme } : {}), types };
}

/** Locate current public package documentation for a supported plugin topic.
 *
 * Args:
 *   workspace: Trusted workspace selected by the node configuration.
 *   topic: Supported authoring topic, never an arbitrary package or file path.
 *
 * Returns:
 *   Installed versions and public documentation paths without runtime configuration values.
 */
export function describePluginApi(workspace: string, topic?: PluginApiTopic) {
  if (!topic || !Object.hasOwn(topics, topic)) throw new Error(`describe_api requires topic: ${pluginApiTopics.join(', ')}`);
  const runtime = JSON.parse(readFileSync(require.resolve('@deepseek-ai/dsh/package.json'), 'utf8')) as Manifest;
  return { workspace, runtimeVersion: runtime.version, topic, supported: topics[topic].supported,
    boundary: 'Public declarations may include host APIs outside Crewden support. Use nano-plugin-development when available. Workspace scope is not an OS sandbox for untrusted JavaScript.',
    packages: topics[topic].packages.map(installedPackage) };
}

/** Preserve independent list and query permissions over DSH's shared read-only registry.
 *
 * Args:
 *   ctx: Host providing the native inspection registry and tools.
 */
export function registerCordisInspection(ctx: Context): void {
  const output = {schema: {type: 'json' as const}, render: (_args: unknown, value: unknown) =>
    [{type: 'text' as const, text: JSON.stringify(value, null, 2)}]};
  ctx.tools.register({
    name: 'cordis_inspect_list', host: 'independent',
    description: 'List the available read-only Cordis providers, methods and input schemas for plugin development.',
    parameters: {type: 'object', properties: {}, additionalProperties: false},
    output: {schema: {type: 'object'}, render: output.render}, isConcurrencySafe: () => true,
    execute: async () => ({providers: ctx.cordisInspect.list()}),
  });
  ctx.tools.register(defineTool({
    name: 'cordis_inspect_query', host: 'independent',
    description: 'Read one method advertised by cordis_inspect_list. Client queries require a connected page.',
    parameters: {
      platform: {type: 'string', required: true, enum: ['host', 'client']},
      provider: {type: 'string', required: true},
      method: {type: 'string', required: true},
      input: {type: 'json'},
    },
    output, isConcurrencySafe: () => true,
    async execute({platform, provider, method, input}, exec) {
      if (!exec.agent) throw new ToolContextUnavailableError('Cordis inspection requires an Agent');
      const data = await ctx.cordisInspect.query(platform, provider, method, input, exec.agent, exec.signal);
      return {platform, provider, method, data};
    },
  }));
}
