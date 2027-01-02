import type { ComputerContent } from './backend.js';
import { terminateRuntimeTree } from '../drivers/process-tree.js';
import { isMcpClientClosed, isMcpTransportClosedError } from './mcp-lifecycle.js';

export { isMcpClientClosed, isMcpTransportClosedError };

export interface OpenMcpOptions {
  /** Invoked at most once when the underlying stdio transport closes or fails terminally. */
  onClose?: () => void;
}

export interface McpClient {
  tools: ReadonlySet<string>;
  call(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ComputerContent[]>;
  callWithStructured(
    name: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<{ content: ComputerContent[]; structured?: Record<string, unknown> }>;
  callStructured(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<Record<string, unknown>>;
  /** Return whether the underlying MCP transport has closed or terminated. */
  isClosed(): boolean;
  close(): Promise<void>;
}

async function terminateStdioTree(transport: { pid?: number | null }) {
  if (process.platform === 'win32' && typeof transport.pid === 'number' && transport.pid > 0) {
    await terminateRuntimeTree(transport.pid).catch(() => {});
  }
}

/** Connect one seat to a host-selected stdio server with a minimal child environment. */
export async function openMcp(
  command: string,
  args: string[],
  env?: Record<string, string>,
  cwd?: string,
  options?: OpenMcpOptions,
): Promise<McpClient> {
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/client'),
    import('@modelcontextprotocol/client/stdio'),
  ]);
  const client = new Client({ name: 'nano-computer', version: '1' });
  const transport = new StdioClientTransport({ command, args, env, cwd, stderr: 'pipe' });
  let stderrTail = '';
  let stderrAttached = false;
  let closed = false;
  let connected = false;
  let closeNotified = false;
  let closePromise: Promise<void> | undefined;

  const notifyClosed = () => {
    closed = true;
    if (!connected || closeNotified) return;
    closeNotified = true;
    try {
      options?.onClose?.();
    } catch {
      // Never allow observer errors to disrupt transport close handling.
    }
  };

  const prevTransportClose = transport.onclose;
  transport.onclose = () => {
    try {
      prevTransportClose?.();
    } finally {
      notifyClosed();
    }
  };
  const prevClientClose = client.onclose;
  client.onclose = () => {
    try {
      prevClientClose?.();
    } finally {
      notifyClosed();
    }
  };

  const attachStderr = () => {
    if (stderrAttached) return;
    const stream = transport.stderr;
    if (!stream) return;
    stderrAttached = true;
    stream.on('data', (chunk: Buffer | string) => {
      stderrTail = (stderrTail + String(chunk)).slice(-1024);
    });
  };
  let advertisedTools = new Set<string>();
  try {
    const connectPromise = client.connect(transport);
    attachStderr();
    await connectPromise;
    attachStderr();
    const listed = await client.listTools();
    advertisedTools = new Set((listed.tools ?? []).map((t) => t.name));
    connected = true;
    if (closed) notifyClosed();
  } catch (error) {
    closed = true;
    closeNotified = true;
    await terminateStdioTree(transport);
    await transport.close().catch(() => {});
    const detail = stderrTail.trim();
    if (detail) {
      const base = error instanceof Error ? error.message : String(error);
      throw new Error(`${base}: ${detail}`);
    }
    throw error;
  }
  async function request(name: string, input: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    try {
      const result = await client.callTool({ name, arguments: input }, { signal });
      if (result.isError) {
        const detail = result.content.find((block) => block.type === 'text');
        throw new Error(detail?.type === 'text' ? detail.text.slice(0, 600) : 'Computer backend refused the operation');
      }
      return result;
    } catch (error) {
      if (isMcpTransportClosedError(error)) {
        notifyClosed();
      }
      throw error;
    }
  }
  return {
    tools: advertisedTools as ReadonlySet<string>,
    isClosed: () => closed,
    async call(name: string, input: Record<string, unknown>, signal: AbortSignal): Promise<ComputerContent[]> {
      const result = await request(name, input, signal);
      const content: ComputerContent[] = [];
      for (const block of result.content) {
        if (block.type === 'text') content.push({ type: 'text', text: block.text });
        if (block.type === 'image') content.push({ type: 'image', data: block.data, mimeType: block.mimeType });
      }
      return content;
    },
    async callWithStructured(
      name: string,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<{ content: ComputerContent[]; structured?: Record<string, unknown> }> {
      const result = await request(name, input, signal);
      const content: ComputerContent[] = [];
      for (const block of result.content) {
        if (block.type === 'text') content.push({ type: 'text', text: block.text });
        if (block.type === 'image') content.push({ type: 'image', data: block.data, mimeType: block.mimeType });
      }
      const rawStructured = result.structuredContent;
      const structured =
        rawStructured && typeof rawStructured === 'object' && !Array.isArray(rawStructured)
          ? (rawStructured as Record<string, unknown>)
          : undefined;
      return { content, ...(structured ? { structured } : {}) };
    },
    async callStructured(
      name: string,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<Record<string, unknown>> {
      const value = (await request(name, input, signal)).structuredContent;
      if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Computer backend returned no structured state');
      return value as Record<string, unknown>;
    },
    close: async () => {
      closed = true;
      closeNotified = true;
      closePromise ??= (async () => {
        await terminateStdioTree(transport);
        await client.close().catch(() => {});
      })();
      await closePromise;
    },
  };
}
