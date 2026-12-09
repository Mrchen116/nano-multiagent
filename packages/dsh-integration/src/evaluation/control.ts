import { once } from 'node:events';
import { createConnection, createServer, type Socket } from 'node:net';
import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm';
import { RpcPeer } from '../rpc.js';

export interface EvaluationControl { socket: Socket; peer: RpcPeer }

/**
 * Root infrastructure tools that remain fixed in production (`fixedTools`) but are
 * disallowed inside offline evaluation sandboxes.
 */
export const SANDBOX_HIDDEN_INFRA_TOOLS = ['external_credential', 'dynamic_mcp'] as const;

export function closeEvaluationControl({ peer, socket }: EvaluationControl) {
  try { peer.close(); } finally { socket.destroy(); }
}

/** Each evaluation plugin owns its listener and the streams behind its RPC peers. */
export function listenForEvaluationControl(ctx: Context, path: string, bind: (peer: RpcPeer) => void) {
  const connections = new Map<Socket, RpcPeer>();
  const server = createServer(socket => {
    const peer = RpcPeer.open('evaluation', socket, socket);
    connections.set(socket, peer);
    socket.once('close', () => connections.delete(socket));
    bind(peer);
  });
  server.listen(path);
  ctx.effect(() => () => new Promise<void>(done => {
    server.close(() => done());
    for (const [socket, peer] of connections) {
      closeEvaluationControl({ peer, socket });
    }
  }));
}

/** Wait only while the child's socket path has yet to appear. */
export async function connectEvaluationControl(path: string, timeoutMs: number): Promise<EvaluationControl> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const socket = createConnection(path);
    try {
      await once(socket, 'connect');
      return { socket, peer: RpcPeer.open('evaluation', socket, socket) };
    } catch (error) {
      socket.destroy();
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || Date.now() >= deadline) throw error;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }
}

/** Bound an assembled evaluation request using the current sandbox output limit. */
export function capEvaluationOutput(request: LlmCallConfig, config: { limits: { maxOutputTokens: number } }): LlmCallConfig {
  return { ...request, maxTokens: Math.min(request.maxTokens ?? config.limits.maxOutputTokens, config.limits.maxOutputTokens) };
}

/**
 * Hide sandbox-disallowed host infrastructure tools from model-visible `tools[]`
 * and `tool:*` prompt sections inside an isolated evaluation runtime.
 *
 * Uses DSH's composable `agent.ctx.tools.restrict({ deny })` so restrictions
 * intersect cleanly with `ToolSelection.refresh()` without altering production
 * `fixedTools`. Because DSH `tools.restrict()` only permits global or ancestor-scope
 * (e.g. `PresetScope`) restrictable tools, callers MUST only pass inherited tool
 * names such as `external_credential` and `dynamic_mcp` — never own-scope tools
 * registered directly on `agent.ctx` (e.g. `propose_event_source`, `download_attachment`).
 *
 * Args:
 *   ctx: Isolated evaluation Cordis context.
 *   toolNames: Inherited/PresetScope tool names to remove from model visibility.
 *   options: Optional agent predicate (e.g. skip internal `dreaming-*` sessions).
 */
export function hideEvaluationSandboxTools(
  ctx: Context,
  toolNames: readonly string[] = SANDBOX_HIDDEN_INFRA_TOOLS,
  options?: { shouldHide?: (agent: Agent) => boolean },
): void {
  const hiddenSet = new Set(toolNames);
  if (!hiddenSet.size) return;

  const restrictAgent = (agent: Agent | undefined) => {
    if (!agent || !agent.ctx?.tools) return;
    if (options?.shouldHide && !options.shouldHide(agent)) return;
    const visible = new Set(agent.ctx.tools.schemas(agent).map(tool => tool.name));
    const deny = [...hiddenSet].filter(name => visible.has(name));
    if (!deny.length) return;
    agent.ctx.tools.restrict({ deny });
  };

  ctx.on('agent/created', ({ agent }) => {
    restrictAgent(agent);
  });

  // Also cover any agents already mounted before this helper was registered.
  const existingAgents = typeof ctx.get === 'function'
    ? (ctx.get('agents') as { values?: () => Iterable<Agent> } | undefined)?.values?.()
    : undefined;
  if (existingAgents) {
    for (const agent of existingAgents) restrictAgent(agent);
  }

  ctx.on('system-prompt/assemble', async (_assembly, context, next) => {
    const assembly = await next();
    const agent = (context.agent ?? context.scope) as Agent | undefined;
    if (agent && options?.shouldHide && !options.shouldHide(agent)) return assembly;
    const keep = <T extends { name: string }>(section: T) =>
      !section.name.startsWith('tool:') || !hiddenSet.has(section.name.slice('tool:'.length));
    return {
      ...assembly,
      sections: assembly.sections.filter(keep),
      contexts: assembly.contexts.filter(keep),
    };
  }, { prepend: true });
}
