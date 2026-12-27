import type { Context } from '@deepseek-ai/cordis';
import type { Client } from '@modelcontextprotocol/client';
import { mergeCliEnvironment } from '@nano/cli-runtime';
import type { RpcPeer } from '../rpc.js';

export interface EvaluationAppServer {
  command: string;
  args: string[];
  env?: Record<string, string>;
  cwd?: string;
}

interface AppPolicy {
  clientName: string;
  transport(spec: EvaluationAppServer): { stderr: 'pipe' | 'ignore'; cwd?: string };
  description(name: string): string;
  failure(name: string): string;
  renderContent(blocks: unknown[]): string;
  mounted?(tools: string[]): void;
}

function parameters(schema: unknown): Record<string, unknown> {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return { type: 'object', properties: {} };
  const copy = { ...(schema as Record<string, unknown>) };
  delete copy.$schema;
  if (!copy.type) copy.type = 'object';
  return copy;
}

/** One plugin owns the live app and serializes replacements requested by any of its peers. */
export function evaluationApps(ctx: Context, policy: AppPolicy) {
  const names = new Set<string>();
  const disposers: Array<() => void> = [];
  const lifetime = new AbortController();
  let client: Client | undefined;
  let pending: Promise<unknown> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }
  async function unmount() {
    for (const dispose of disposers.splice(0).reverse()) {
      try { dispose(); } catch { /* Continue releasing the remaining tools. */ }
    }
    names.clear();
    await client?.close().catch(() => {});
    client = undefined;
    return { ok: true };
  }
  async function mount(spec: EvaluationAppServer) {
    await unmount();
    const [{ Client }, { StdioClientTransport }] = await Promise.all([
      import('@modelcontextprotocol/client'), import('@modelcontextprotocol/client/stdio'),
    ]);
    const signal = lifetime.signal;
    signal.throwIfAborted();
    const mounted = client = new Client({ name: policy.clientName, version: '1.0.0' });
    // The SDK starts close() on handshake failure. Unmount must await that same child exit.
    const close = mounted.close.bind(mounted);
    let closing: Promise<void> | undefined;
    mounted.close = () => closing ??= close();
    try {
      const mergedEnv = mergeCliEnvironment(process.env, spec.env);
      const stringEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(mergedEnv)) {
        if (typeof v === 'string') stringEnv[k] = v;
      }
      const transport = new StdioClientTransport({
        command: spec.command, args: spec.args, env: stringEnv,
        ...policy.transport(spec),
      });
      await mounted.connect(transport, { signal });
      const listed = await mounted.listTools(undefined, { signal });
      signal.throwIfAborted();
      for (const tool of listed.tools) {
        names.add(tool.name);
        disposers.push(ctx.tools.register({
          name: tool.name, description: tool.description ?? policy.description(tool.name),
          parameters: parameters(tool.inputSchema),
          output: {
            schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false },
            render: (_args, out) => [{ type: 'text', text: (out as { text: string }).text }],
          },
          timeoutMs: 120_000,
          execute: async (args, exec) => {
            const result = await mounted.callTool({ name: tool.name, arguments: (args ?? {}) as Record<string, unknown> }, { signal: exec.signal });
            const text = policy.renderContent(Array.isArray(result.content) ? result.content : []);
            if (result.isError) throw new Error(text || policy.failure(tool.name));
            return { text };
          },
        }));
      }
      const tools = [...names];
      policy.mounted?.(tools);
      return { tools };
    } catch (error) {
      await unmount();
      throw error;
    }
  }

  ctx.effect(() => () => {
    lifetime.abort();
    return enqueue(unmount);
  });
  return {
    names,
    bind(peer: RpcPeer) {
      peer.handle('mountApps', value => enqueue(() => mount(value as EvaluationAppServer)));
      peer.handle('unmountApps', () => enqueue(unmount));
    },
  };
}
