import { once } from 'node:events';
import { createConnection, createServer, type Socket } from 'node:net';
import type { Context } from '@deepseek-ai/cordis';
import type { LlmCallConfig } from '@deepseek-ai/dsh-llm';
import { RpcPeer } from '../rpc.js';

export interface EvaluationControl { socket: Socket; peer: RpcPeer }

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
