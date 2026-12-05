import { createServer, createConnection, type Socket } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
import type { ComputerContent } from '../computer/backend.js';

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

/** Bind this activation's stdio tools to host callbacks through a private local socket. */
export async function workerReportBridge(
  report: (id: string, message: string) => Promise<void>,
  computer?: ComputerCall,
  plugins?: WorkerPluginBridge,
) {
  const dir = await mkdtemp(join(tmpdir(), 'nano-w-'));
  const path = join(dir, 'report.sock');
  const key = computer ? randomUUID() : undefined;
  const toolsKey = plugins ? randomUUID() : undefined;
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
      server.listen(path, resolve);
    });
  } catch (error) {
    await rm(dir, {recursive: true, force: true});
    throw error;
  }
  const command = process.execPath;
  const script = fileURLToPath(import.meta.url);
  return {
    mcp: {command, args: [script, '--mcp', path], env: {}},
    computer: key ? {command, args: [script, '--computer-mcp', path], env: {NANO_WORKER_MCP_KEY: key}} : undefined,
    tools: toolsKey ? {command, args: [script, '--tools-mcp', path], env: {NANO_WORKER_TOOLS_KEY: toolsKey}} : undefined,
    close: async () => {
      server.close();
      for (const socket of connections) socket.destroy();
      await rm(dir, {recursive: true, force: true});
    },
  };
}

async function serveStdio(path: string, mode: 'parent' | 'computer' | 'tools') {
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
        output(id, {result: {
          protocolVersion: params.protocolVersion, capabilities: {tools: {}},
          serverInfo: {name: mode === 'computer' ? 'nano-computer' : mode === 'tools' ? 'nano-tools' : 'nano-parent', version: '1'},
        }});
      } else if (method === 'tools/list') {
        if (mode === 'tools') {
          sendIpc(id, {op: 'list_tools', key: process.env.NANO_WORKER_TOOLS_KEY}, reply => {
            output(id, {result: {tools: Array.isArray(reply.tools) ? reply.tools : []}});
          });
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

if (process.argv[1] === fileURLToPath(import.meta.url) && ['--mcp', '--computer-mcp', '--tools-mcp'].includes(process.argv[2]!)) {
  const mode = process.argv[2] === '--computer-mcp' ? 'computer' : process.argv[2] === '--tools-mcp' ? 'tools' : 'parent';
  await serveStdio(process.argv[3]!, mode);
}
