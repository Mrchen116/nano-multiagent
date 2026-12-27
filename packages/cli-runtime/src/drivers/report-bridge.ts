import { createServer, createConnection, type Socket } from 'node:net';
import { realpathSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import type { ComputerContent } from '../computer/backend.js';

// Keep zero runtime relative imports in this file: it is spawned directly by raw `node` as a stdio MCP server
// (both compiled `lib/local-workers/report-bridge.js` and TypeScript `src/local-workers/report-bridge.ts` under vitest).
const threadReplyInputSchema: Record<string, unknown> = {
  type: 'object',
  properties: {
    text: {
      type: 'string',
      description: 'Message text. Optional with interactive UI or local attachments. To address a specific participant in a group, include <mention type="user" target_id="SHORT_USER_ID"/>.',
    },
    reply_to_message_id: {
      type: 'string',
      minLength: 1,
      description: 'Optional single-layer quote reply to one original message in this bound thread.',
    },
    interactive: {
      type: 'object',
      properties: {
        source: { type: 'string', maxLength: 65536 },
        supersedes_message_id: { type: 'string' },
        source_mode: { type: 'string', enum: ['patch'] },
      },
      required: ['source'],
      additionalProperties: false,
    },
    local_images: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: { type: 'string' },
      description: 'Absolute paths of PNG, JPEG, or WebP images (<= 10 MiB each) to attach to this thread reply.',
    },
    local_files: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: { type: 'string' },
      description: 'Absolute paths of local files (<= 25 MiB each) to upload and attach to this thread reply.',
    },
  },
  anyOf: [
    { required: ['text'] },
    { required: ['interactive'] },
    { required: ['local_images'] },
    { required: ['local_files'] },
  ],
  additionalProperties: false,
};

type ComputerCall = (args: unknown, signal: AbortSignal) => Promise<ComputerContent[]>;
export interface WorkerPluginToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}
export interface WorkerPluginBridge {
  listTools: () => Promise<WorkerPluginToolSchema[]>;
  callTool: (tool: string, args: unknown, signal: AbortSignal) => Promise<ComputerContent[]>;
}
export interface WorkerThreadBridge {
  callTool: (
    tool: 'thread_read' | 'thread_reply' | 'parent_report' | 'thread_handback',
    args: unknown,
    callId: string,
    signal: AbortSignal,
  ) => Promise<ComputerContent[]>;
}

const reportTool = {
  name: 'send_message',
  description:
    'Send a task question or material update to the Global Agent that assigned this work. Does not grant tool or sandbox permissions; invoke your native tool or permission request directly when an assigned action needs host approval.',
  inputSchema: {type: 'object', properties: {message: {type: 'string'}}, required: ['message'], additionalProperties: false},
};
const computerTool = {
  name: 'computer_use',
  description:
    'Browse interactive or signed-in webpages in Chrome (daily or isolated) and operate native desktop app windows. Call describe or status first for actions and inputs.',
  inputSchema: {
    type: 'object', properties: {
      surface: {enum: ['browser', 'desktop']}, action: {type: 'string'}, input: {type: 'object'},
    }, required: ['surface', 'action'], additionalProperties: false,
  },
};

/** Shared model-facing tool schemas for thread-delegated workers (DSH local tools and external CLI nano-thread MCP). */
export const THREAD_WORKER_TOOLS: readonly WorkerPluginToolSchema[] = [
  {
    name: 'thread_read',
    description:
      'Read messages from your bound delegated thread (host locks the target thread), or download an attachment belonging to this thread by passing download_attachment_id (a_xxxxxx from thread_read). Do not combine download_attachment_id with pagination filters.',
    inputSchema: {
      type: 'object',
      properties: {
        before: { type: 'string', description: 'Exclusive message timestamp upper bound.' },
        after: { type: 'string', description: 'Inclusive message timestamp lower bound.' },
        around_message_id: { type: 'string', description: 'Read a message and nearby history in this thread.' },
        message_id: { type: 'string', description: 'Read one exact message in this thread by short ID.' },
        cursor: { type: 'string', description: 'Pagination cursor (next_cursor) to continue reading.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Max messages per page (1-50).' },
        download_attachment_id: { type: 'string', minLength: 1, description: 'Short attachment_id (a_xxxxxx) from a message in this thread to download locally.' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'thread_reply',
    description:
      'Reply directly in your bound delegated thread as the same Agent identity (host locks destination thread_target). Supports plain text, OpenUI interactive cards (first read nano-interactive-ui; map any send_message example to thread_reply without target), local_images, local_files, and reply_to_message_id. Your assistant prose is private—always use thread_reply to speak to the user.',
    inputSchema: threadReplyInputSchema,
  },
  {
    name: 'parent_report',
    description:
      'Communicate structured updates to your parent Main Agent without interrupting the thread user. Use kind="progress" for a concise 1-line silent milestone when direction changes, a key decision is made, or work is blocked (does NOT wake the parent); use kind="needs_parent" when missing parent-held memory/cross-chat context; use kind="out_of_scope" to forward an unrelated user request verbatim; use kind="needs_decision" when an external party or parent must decide.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['progress', 'needs_parent', 'out_of_scope', 'needs_decision'] },
        message: { type: 'string', minLength: 1 },
      },
      required: ['kind', 'message'],
      additionalProperties: false,
    },
  },
  {
    name: 'thread_handback',
    description:
      'Return the thread to the parent when it should take over (status="done" or "waiting"). If the matter and participants’ intent still call for direct follow-up by you, end your turn and wait without polling. Both handback statuses immediately disable thread tools. Include a clear summary and worth_remembering ("none" if there is no durable information).',
    inputSchema: {
      type: 'object',
      properties: {
        status: { type: 'string', enum: ['done', 'waiting'], description: 'Defaults to "done".' },
        summary: { type: 'string', minLength: 1, description: 'Concise outcome summary for the parent Main Agent.' },
        worth_remembering: { type: 'string', minLength: 1, description: 'Durable user preferences or lessons for long-term memory, or "none" if nothing durable.' },
      },
      required: ['summary', 'worth_remembering'],
      additionalProperties: false,
    },
  },
];

const THREAD_TOOL_NAMES = new Set(THREAD_WORKER_TOOLS.map(tool => tool.name));

/**
 * Build the private IPC endpoint for a worker report bridge.
 *
 * Args:
 *   dir: Temporary socket directory on POSIX (unused on Windows).
 *   platform: Target OS platform.
 *   id: Unique pipe identifier for Windows Named Pipes.
 * Returns:
 *   Windows Named Pipe path on `win32`, or `report.sock` inside `dir` on POSIX.
 */
export function resolveWorkerReportEndpoint(
  dir: string | undefined,
  platform: NodeJS.Platform = process.platform,
  id: string = randomUUID(),
): string {
  if (platform === 'win32') {
    return `\\\\.\\pipe\\nano-worker-${id}`;
  }
  if (!dir) {
    throw new Error('POSIX worker report bridge requires a socket directory');
  }
  return join(dir, 'report.sock');
}

/** Bind this activation's stdio tools to host callbacks through a private local socket. */
export async function workerReportBridge(
  report: (id: string, message: string) => Promise<void>,
  computer?: ComputerCall,
  plugins?: WorkerPluginBridge,
  thread?: WorkerThreadBridge,
) {
  const isWindows = process.platform === 'win32';
  const dir = isWindows ? undefined : await mkdtemp(join(tmpdir(), 'nano-w-'));
  const path = resolveWorkerReportEndpoint(dir);
  const key = computer ? randomUUID() : undefined;
  const toolsKey = plugins ? randomUUID() : undefined;
  const threadKey = thread ? randomUUID() : undefined;
  const connections = new Set<Socket>();
  const server = createServer(socket => {
    connections.add(socket);
    const pending = new AbortController();
    socket.on('error', () => {});
    socket.once('close', () => { connections.delete(socket); pending.abort(); });
    const lines = createInterface({input: socket});
    lines.once('line', async line => {
      try {
        const request = JSON.parse(line);
        if (request.op === 'list_tools' && plugins && request.key === toolsKey) {
          const tools = await plugins.listTools();
          socket.end(JSON.stringify({tools}) + '\n');
          return;
        }
        if (request.op === 'call_tool' && plugins && request.key === toolsKey && typeof request.tool === 'string' && request.tool) {
          const content = await plugins.callTool(request.tool, request.args ?? {}, pending.signal);
          socket.end(JSON.stringify({content}) + '\n');
          return;
        }
        if (request.op === 'call_thread_tool' && thread && request.key === threadKey && typeof request.tool === 'string' && THREAD_TOOL_NAMES.has(request.tool)) {
          const callId = typeof request.id === 'string' && request.id ? request.id : randomUUID();
          const content = await thread.callTool(
            request.tool as 'thread_read' | 'thread_reply' | 'parent_report' | 'thread_handback',
            request.args ?? {},
            callId,
            pending.signal,
          );
          socket.end(JSON.stringify({content}) + '\n');
          return;
        }
        let content: ComputerContent[];
        if (request.tool === computerTool.name && computer && request.key === key) {
          const args = request.args;
          if (!args || typeof args !== 'object' || !['browser', 'desktop'].includes(args.surface) ||
              typeof args.action !== 'string' || !args.action ||
              Object.keys(args).some(name => !['surface', 'action', 'input'].includes(name)) ||
              ('input' in args && (!args.input || typeof args.input !== 'object' || Array.isArray(args.input))))
            throw new Error('Invalid arguments for the assigned computer tool');
          content = await computer(args, pending.signal);
        } else if (request.tool === reportTool.name && typeof request.id === 'string' &&
            typeof request.args?.message === 'string' && request.args.message.trim()) {
          await report(request.id, request.args.message);
          content = [{type: 'text', text: 'Delivered to your parent.'}];
        } else throw new Error('Worker tool or binding is unavailable');
        socket.end(JSON.stringify({content}) + '\n');
      } catch (error) {
        socket.end(JSON.stringify({error: String(error)}) + '\n');
      }
    });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
  } catch (error) {
    if (dir) await rm(dir, {recursive: true, force: true});
    throw error;
  }
  const command = process.execPath;
  const script = fileURLToPath(import.meta.url);
  return {
    mcp: {command, args: [script, '--mcp', path], env: {}},
    computer: key ? {command, args: [script, '--computer-mcp', path], env: {NANO_WORKER_MCP_KEY: key}} : undefined,
    tools: toolsKey ? {command, args: [script, '--tools-mcp', path], env: {NANO_WORKER_TOOLS_KEY: toolsKey}} : undefined,
    thread: threadKey ? {command, args: [script, '--thread-mcp', path], env: {NANO_WORKER_THREAD_KEY: threadKey}} : undefined,
    close: async () => {
      server.close();
      for (const socket of connections) socket.destroy();
      if (dir) await rm(dir, {recursive: true, force: true});
    },
  };
}

async function serveStdio(path: string, mode: 'parent' | 'computer' | 'tools' | 'thread') {
  const connection = randomUUID();
  const singleTool = mode === 'computer' ? computerTool : mode === 'parent' ? reportTool : undefined;
  const sockets = new Map<string | number, Socket>();
  const output = (id: string | number, body: object) =>
    process.stdout.write(JSON.stringify({jsonrpc: '2.0', id, ...body}) + '\n');
  const sendIpc = (id: string | number, payload: object, onReply: (reply: Record<string, unknown>) => void) => {
    if (sockets.has(id)) return;
    const socket = createConnection(path);
    sockets.set(id, socket);
    let answered = false;
    socket.on('error', () => {});
    socket.once('connect', () => socket.write(JSON.stringify(payload) + '\n'));
    createInterface({input: socket}).once('line', reply => {
      answered = true;
      try {
        const parsed = JSON.parse(reply) as Record<string, unknown>;
        if (parsed.error) throw new Error(String(parsed.error));
        onReply(parsed);
      } catch (error) {
        output(id, {result: {isError: true, content: [{type: 'text', text: String(error)}]}});
      } finally { socket.destroy(); }
    });
    socket.once('close', () => {
      sockets.delete(id);
      if (!answered) output(id, {error: {code: -32603, message: 'Worker tool connection closed'}});
    });
  };
  try {
    for await (const line of createInterface({input: process.stdin})) {
      let request;
      try { request = JSON.parse(line); } catch { continue; }
      const {id, method, params} = request;
      if (method === 'notifications/cancelled') sockets.get(params?.requestId)?.destroy();
      if (typeof id !== 'string' && typeof id !== 'number') continue;
      if (method === 'initialize') {
        const serverName = mode === 'computer'
          ? 'nano-computer'
          : mode === 'tools'
            ? 'nano-tools'
            : mode === 'thread'
              ? 'nano-thread'
              : 'nano-parent';
        output(id, {result: {
          protocolVersion: params.protocolVersion, capabilities: {tools: {}},
          serverInfo: {name: serverName, version: '1'},
        }});
      } else if (method === 'tools/list') {
        if (mode === 'tools') {
          sendIpc(id, {op: 'list_tools', key: process.env.NANO_WORKER_TOOLS_KEY}, reply => {
            output(id, {result: {tools: Array.isArray(reply.tools) ? reply.tools : []}});
          });
        } else if (mode === 'thread') {
          output(id, {result: {tools: THREAD_WORKER_TOOLS}});
        } else {
          output(id, {result: {tools: [singleTool]}});
        }
      } else if (method === 'tools/call') {
        if (mode === 'tools') {
          if (typeof params?.name !== 'string' || !params.name) {
            output(id, {error: {code: -32602, message: 'Missing tool name'}});
            continue;
          }
          sendIpc(id, {
            op: 'call_tool', id: connection + ':' + id, key: process.env.NANO_WORKER_TOOLS_KEY,
            tool: params.name, args: params.arguments ?? {},
          }, reply => {
            output(id, {result: {content: reply.content}});
          });
        } else if (mode === 'thread') {
          if (typeof params?.name !== 'string' || !THREAD_TOOL_NAMES.has(params.name)) {
            output(id, {error: {code: -32601, message: 'Unknown MCP tool'}});
            continue;
          }
          sendIpc(id, {
            op: 'call_thread_tool', id: connection + ':' + id, key: process.env.NANO_WORKER_THREAD_KEY,
            tool: params.name, args: params.arguments ?? {},
          }, reply => {
            output(id, {result: {content: reply.content}});
          });
        } else if (singleTool && params?.name === singleTool.name) {
          sendIpc(id, {
            id: connection + ':' + id, tool: singleTool.name, args: params.arguments,
            ...(mode === 'computer' ? {key: process.env.NANO_WORKER_MCP_KEY} : {}),
          }, reply => {
            output(id, {result: {content: reply.content}});
          });
        } else {
          output(id, {error: {code: -32601, message: 'Unknown MCP tool'}});
        }
      } else if (method === 'ping') output(id, {result: {}});
      else output(id, {error: {code: -32601, message: 'Unknown MCP method'}});
    }
  } finally {
    for (const socket of sockets.values()) socket.destroy();
  }
}

/** Check whether `argv1` targets this module, expanding Windows 8.3 short paths and junctions via `realpathSync.native`. */
export function isDirectEntrypoint(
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

if (isDirectEntrypoint(process.argv[1], import.meta.url) && ['--mcp', '--computer-mcp', '--tools-mcp', '--thread-mcp'].includes(process.argv[2]!)) {
  const mode = process.argv[2] === '--computer-mcp'
    ? 'computer'
    : process.argv[2] === '--tools-mcp'
      ? 'tools'
      : process.argv[2] === '--thread-mcp'
        ? 'thread'
        : 'parent';
  await serveStdio(process.argv[3]!, mode);
}
