import { createConnection, type Socket } from 'node:net';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Keep zero runtime relative imports in this file: it is spawned directly by raw `node`
// as a stdio MCP server by Codex / Claude Code / Antigravity CLI subprocesses.

async function serveHostStdio(endpoint: string, mode: 'host' | 'computer'): Promise<void> {
  const connectionId = randomUUID();
  const authKey = mode === 'computer' ? process.env.NANO_HOST_COMPUTER_KEY ?? '' : process.env.NANO_HOST_MCP_KEY ?? '';
  const serverName = mode === 'computer' ? 'nano-computer' : 'nano-host';
  const inflight = new Map<string | number, Socket>();

  const writeOut = (frame: object) => {
    process.stdout.write(JSON.stringify(frame) + '\n');
  };
  const replyOut = (id: string | number, body: object) => {
    writeOut({ jsonrpc: '2.0', id, ...body });
  };

  // Subscribe to tool list change pushes on `nano-host` so dynamic MCP mounts push notifications immediately.
  let notifySocket: Socket | undefined;
  if (mode === 'host') {
    const connectSubscriber = () => {
      const sub = createConnection(endpoint);
      notifySocket = sub;
      sub.on('error', () => {});
      sub.once('connect', () => {
        sub.write(JSON.stringify({ op: 'subscribe_events', key: authKey }) + '\n');
      });
      createInterface({ input: sub }).on('line', line => {
        try {
          const ev = JSON.parse(line) as { event?: string };
          if (ev.event === 'tools_changed') {
            writeOut({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
          }
        } catch {
          // Ignore malformed event line.
        }
      });
    };
    connectSubscriber();
  }

  const sendIpc = (
    id: string | number,
    payload: Record<string, unknown>,
    onReply: (reply: Record<string, unknown>) => void,
  ) => {
    if (inflight.has(id)) return;
    const socket = createConnection(endpoint);
    inflight.set(id, socket);
    let answered = false;
    socket.on('error', () => {});
    socket.once('connect', () => {
      socket.write(JSON.stringify({ ...payload, key: authKey, mode }) + '\n');
    });
    createInterface({ input: socket }).once('line', reply => {
      answered = true;
      try {
        const parsed = JSON.parse(reply) as Record<string, unknown>;
        if (parsed.error) {
          replyOut(id, {
            result: {
              isError: true,
              content: [{ type: 'text', text: String(parsed.error) }],
            },
          });
          return;
        }
        onReply(parsed);
      } catch (error) {
        replyOut(id, {
          result: {
            isError: true,
            content: [{ type: 'text', text: String(error) }],
          },
        });
      } finally {
        socket.destroy();
      }
    });
    socket.once('close', () => {
      inflight.delete(id);
      if (!answered) {
        replyOut(id, { error: { code: -32603, message: 'Host MCP connection closed' } });
      }
    });
  };

  try {
    for await (const line of createInterface({ input: process.stdin })) {
      if (!line.trim()) continue;
      let request: { id?: string | number; method?: string; params?: Record<string, unknown> };
      try {
        request = JSON.parse(line) as { id?: string | number; method?: string; params?: Record<string, unknown> };
      } catch {
        continue;
      }
      const { id, method, params } = request;
      if (method === 'notifications/cancelled') {
        const reqId = params?.requestId as string | number | undefined;
        if (reqId !== undefined) inflight.get(reqId)?.destroy();
        continue;
      }
      if (typeof id !== 'string' && typeof id !== 'number') continue;

      if (method === 'initialize') {
        replyOut(id, {
          result: {
            protocolVersion: typeof params?.protocolVersion === 'string' ? params.protocolVersion : '2024-11-05',
            capabilities: { tools: { listChanged: mode === 'host' } },
            serverInfo: { name: serverName, version: '1.0.0' },
          },
        });
      } else if (method === 'ping') {
        replyOut(id, { result: {} });
      } else if (method === 'tools/list') {
        sendIpc(id, { op: 'list_tools' }, reply => {
          replyOut(id, { result: { tools: Array.isArray(reply.tools) ? reply.tools : [] } });
        });
      } else if (method === 'tools/call') {
        const toolName = typeof params?.name === 'string' ? params.name : '';
        if (!toolName) {
          replyOut(id, { error: { code: -32602, message: 'Missing tool name' } });
          continue;
        }
        sendIpc(
          id,
          {
            op: 'call_tool',
            callId: `${connectionId}:${id}`,
            tool: toolName,
            args: params?.arguments && typeof params.arguments === 'object' ? params.arguments : {},
          },
          reply => {
            replyOut(id, {
              result: {
                ...(reply.isError ? { isError: true } : {}),
                content: Array.isArray(reply.content) ? reply.content : [{ type: 'text', text: JSON.stringify(reply) }],
              },
            });
          },
        );
      } else {
        replyOut(id, { error: { code: -32601, message: `Unknown MCP method: ${String(method)}` } });
      }
    }
  } finally {
    notifySocket?.destroy();
    for (const sock of inflight.values()) sock.destroy();
  }
}

/** Check whether `argv1` targets this module, expanding Windows 8.3 short paths and junctions via `realpathSync.native`. */
export function isHostMcpDirectEntrypoint(
  argv1: string | undefined,
  metaUrl: string,
  platform: NodeJS.Platform = process.platform,
  resolveNativePath: (target: string) => string = target => (realpathSync.native ?? realpathSync)(target),
): boolean {
  if (!argv1) return false;
  const canonical = (target: string) => {
    const resolved = (() => {
      try {
        return resolveNativePath(target);
      } catch {
        try {
          return realpathSync(target);
        } catch {
          return resolve(target);
        }
      }
    })();
    if (platform === 'win32') {
      return resolved.replace(/^\\\\\?\\/, '').replaceAll('/', '\\').toLowerCase();
    }
    return resolved;
  };
  return canonical(argv1) === canonical(fileURLToPath(metaUrl));
}

if (
  isHostMcpDirectEntrypoint(process.argv[1], import.meta.url) &&
  (process.argv[2] === '--host-mcp' || process.argv[2] === '--computer-mcp') &&
  process.argv[3]
) {
  await serveHostStdio(process.argv[3], process.argv[2] === '--computer-mcp' ? 'computer' : 'host');
}
