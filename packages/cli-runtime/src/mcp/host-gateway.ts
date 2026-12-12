import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { ProductCallMethod } from '@nano/product-contracts/runtime-rpc';
import type { CredentialMountSpec, CredentialTargetBinding } from '@nano/product-contracts';
import type { ComputerContent } from '../computer/backend.js';
import type { ComputerSurface, NodeSurfaceLockCoordinator } from '../computer/surface-lock.js';
import type { HostCredentialVault } from '../credentials/host-credential-vault.js';
import type { HostDynamicMcpProxy, McpMountSpec } from '../credentials/host-dynamic-mcp.js';
import type { SecretRedactionCore } from '../credentials/redaction-core.js';
import type { WorkerMcpLaunch } from '../drivers/worker-permissions.js';
import {
  HostToolSecurityGate,
  type ActiveTurnContext,
  type HostApprovalDecision,
  type HostApprovalRequest,
} from './security-gate.js';

export interface HostMcpToolSchema {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface HostScheduleBridge {
  create(agentId: string, sessionId: string, args: Record<string, unknown>): Promise<unknown>;
  list(agentId: string, sessionId: string, args: Record<string, unknown>): Promise<unknown>;
  view(agentId: string, sessionId: string, args: Record<string, unknown>): Promise<unknown>;
  edit(agentId: string, sessionId: string, args: Record<string, unknown>): Promise<unknown>;
}

export interface HostWorkerBridge {
  delegate(args: Record<string, unknown>, callId: string, signal: AbortSignal): Promise<unknown>;
  read(args: Record<string, unknown>): Promise<unknown>;
}

export interface HostComputerExecutor {
  execute(
    args: { surface: ComputerSurface; action: string; input?: Record<string, unknown>; request_ref?: string },
    signal: AbortSignal,
  ): Promise<ComputerContent[]>;
}

export interface HostMcpGatewayOptions {
  agentId: string;
  sessionId: string;
  mode: 'global' | 'single_thread';
  personal: boolean;
  agentHome: string;
  workspace: string;
  getActiveTurn: () => ActiveTurnContext | undefined;
  isToolAllowed: (toolName: string) => boolean;
  requestHumanApproval: (req: HostApprovalRequest, signal: AbortSignal) => Promise<HostApprovalDecision>;
  onProductCall: (
    method: ProductCallMethod,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ) => Promise<unknown>;
  onToolTrace?: (event: {
    phase: 'start' | 'end';
    callId: string;
    tool: string;
    args?: Record<string, unknown>;
    content?: unknown;
    isError?: boolean;
  }) => void;
  computer?: HostComputerExecutor;
  surfaceLock?: NodeSurfaceLockCoordinator;
  workers?: HostWorkerBridge;
  scheduler?: HostScheduleBridge;
  credentials?: HostCredentialVault;
  dynamicMcp?: HostDynamicMcpProxy;
  onMemoryMaintenance?: (action: string, signal: AbortSignal) => Promise<unknown>;
  redaction: SecretRedactionCore;
}

const CORE_HOST_TOOL_SCHEMAS: readonly HostMcpToolSchema[] = [
  {
    name: 'inbox',
    description: 'Check unread chat sources (`action="check"`) or read unread messages in one chat (`action="read"`, `target`).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['check', 'read'] },
        target: { type: 'string' },
        cursor: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'conversations',
    description: 'List, inspect, create, or join conversations accessible to this agent.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'info', 'create', 'join'] },
        scope: { type: 'string' },
        target: { type: 'string' },
        query: { type: 'string' },
        title: { type: 'string' },
        visibility: { type: 'string' },
        participant_ids: { type: 'array', items: { type: 'string' } },
        cursor: { type: 'string' },
        limit: { type: 'integer' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'read_messages',
    description: 'Read message history from a target conversation or thread.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        before: { type: 'string' },
        after: { type: 'string' },
        message_id: { type: 'string' },
        around_message_id: { type: 'string' },
        participant_id: { type: 'string' },
        sender_source_id: { type: 'string' },
        cursor: { type: 'string' },
        limit: { type: 'integer' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'search_messages',
    description: 'Search accessible messages across conversations.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        query: { type: 'string' },
        alternates: { type: 'array', items: { type: 'string' } },
        keywords: { type: 'array', items: { type: 'string' } },
        before: { type: 'string' },
        after: { type: 'string' },
        participant_id: { type: 'string' },
        sender_source_id: { type: 'string' },
        sort: { type: 'string' },
        cursor: { type: 'string' },
        limit: { type: 'integer' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'threads',
    description: 'List, follow, or unfollow conversation threads.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'follow', 'unfollow'] },
        target: { type: 'string' },
        reason: { type: 'string' },
        cursor: { type: 'string' },
        limit: { type: 'integer' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'download_attachment',
    description: 'Download a chat attachment by `attachment_id` to a local file path.',
    inputSchema: {
      type: 'object',
      properties: {
        attachment_id: { type: 'string' },
        attachment_url: { type: 'string' },
      },
      required: ['attachment_id'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_message',
    description: 'Send a message to a target conversation/thread as this agent. Respect `held_for_revalidation` responses.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        text: { type: 'string' },
        reply_to_message_id: { type: 'string' },
        incident_ref: { type: 'string' },
        local_images: { type: 'array', items: { type: 'string' } },
        local_files: { type: 'array', items: { type: 'string' } },
        attachments: { type: 'array', items: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
        receipt_of: { type: 'string' },
        interactive: { type: 'object', additionalProperties: true },
        task_cards: { type: 'array', items: { type: 'object', additionalProperties: true } },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    name: 'send_user_message',
    description: 'PA-only: send an outbound message on behalf of the owner.',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'string' },
        text: { type: 'string' },
        reply_to_message_id: { type: 'string' },
        local_images: { type: 'array', items: { type: 'string' } },
        local_files: { type: 'array', items: { type: 'string' } },
        attachments: { type: 'array', items: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } },
        interactive: { type: 'object', additionalProperties: true },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    name: 'events',
    description: 'List, read, acknowledge, or inspect configured external event sources.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'ack', 'sources'] },
        event_id: { type: 'string' },
        event_ids: { type: 'array', items: { type: 'string' } },
        source_id: { type: 'string' },
        status: { type: 'string' },
        cursor: { type: 'string' },
        limit: { type: 'integer' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'propose_event_source',
    description: 'Propose creating, updating, disabling, or deleting an external event source (requires owner confirmation card).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create', 'update', 'disable', 'delete'] },
        request_key: { type: 'string' },
        source_message_id: { type: 'string' },
        target_source_id: { type: 'string' },
        draft: { type: 'object', additionalProperties: true },
      },
      required: ['action', 'request_key', 'source_message_id', 'draft'],
      additionalProperties: false,
    },
  },
  {
    name: 'task_graph',
    description: 'Create, inspect, or update structured task graphs and nodes.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        target: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: true,
    },
  },
  {
    name: 'schedule_create',
    description: 'Create a host-managed scheduled task delivered to this main session using RFC 5545 DTSTART + RRULE.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          description: 'Task name (max 80 chars, action + object, omit timing/ids).',
        },
        prompt: {
          type: 'string',
          description: 'Instruction delivered to this main session at each occurrence.',
        },
        rrule: {
          type: 'string',
          description:
            'One DTSTART line (Z for UTC or TZID=<IANA zone>), a newline, and one RRULE line. '
            + 'One-time: "DTSTART;TZID=Asia/Shanghai:20260901T090000\\nRRULE:FREQ=DAILY;COUNT=1". '
            + 'Daily: "DTSTART;TZID=Asia/Shanghai:20260901T090000\\nRRULE:FREQ=DAILY;BYHOUR=9;BYMINUTE=0".',
        },
      },
      required: ['title', 'prompt', 'rrule'],
      additionalProperties: true,
    },
  },
  {
    name: 'schedule_list',
    description: 'List scheduled tasks bound to this main session. Active tasks come first.',
    inputSchema: {
      type: 'object',
      properties: {
        active: { type: 'boolean', description: 'true for active only; false for paused/ended only; omit for all.' },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        offset: { type: 'integer', minimum: 0 },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'schedule_view',
    description: 'View one scheduled task bound to this main session by id.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  {
    name: 'schedule_edit',
    description: 'Update, pause (active=false), resume (active=true), trigger, or delete one scheduled task by id.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        action: { type: 'string', enum: ['update', 'delete', 'pause', 'resume', 'trigger'] },
        title: { type: 'string' },
        prompt: { type: 'string' },
        rrule: { type: 'string' },
        active: { type: 'boolean' },
        expectedUpdatedAt: { type: 'string' },
      },
      required: ['id', 'action'],
      additionalProperties: true,
    },
  },
  {
    name: 'memory_maintenance',
    description: 'Inspect or manually trigger sandboxed memory consolidation (Dreaming) for this agent.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['run', 'status'] },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'delegate_worker',
    description: 'Delegate long-running, parallel, or thread-scoped background work to a managed first-level worker (NEVER use native subagents).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['start', 'send', 'stop'] },
        worker_id: { type: 'string' },
        label: { type: 'string' },
        runtime: {
          type: 'string',
          description: 'Target external runtime: codex, claude, antigravity, or a node-configured custom ACP runtime id (acp:<slug>).',
        },
        model: { type: 'string' },
        reasoning_effort: { type: 'string' },
        prompt: { type: 'string' },
        cwd: { type: 'string' },
        thread_target: { type: 'string' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'read_worker',
    description: 'Inspect the status, progress reports, and output of a delegated first-level worker.',
    inputSchema: {
      type: 'object',
      properties: {
        worker_id: { type: 'string' },
        include_details: { type: 'boolean' },
      },
      additionalProperties: true,
    },
  },
  {
    name: 'personal_sources',
    description: 'PA-only: list, include, or exclude monitored personal conversation sources.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'include', 'exclude'] },
        conversation_id: { type: 'string' },
        source_message_id: { type: 'string' },
        expected_revision: { type: 'integer' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_creation',
    description: 'PA-only: inspect creation options (`options`), create a new agent (`create`), or check status (`status`).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['options', 'create', 'status'] },
        node_id: { type: 'string' },
        request_key: { type: 'string' },
        source_message_id: { type: 'string' },
        configuration: { type: 'object', additionalProperties: true },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'agent_management',
    description: 'PA-only: list, inspect, update configuration (including `main_runtime` & model), or read/update ROLE.md of owner agents.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'update', 'get_role', 'update_role'] },
        agent_id: { type: 'string' },
        source_message_id: { type: 'string' },
        expected_profile_version: { type: 'integer' },
        changes: { type: 'object', additionalProperties: true },
        expected_role_version: { type: ['string', 'null'] },
        content: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
  },
  {
    name: 'external_credential',
    description: 'List configured slots (`list`), request a protected owner credential card (`request`), run a bound CLI command (`run_cli`), or clear a slot (`clear`).',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'request', 'run_cli', 'clear'] },
        consumer_id: { type: 'string' },
        credential_slot: { type: 'string' },
        delivery_mode: { type: 'string' },
        target_display: { type: 'string' },
        target_binding: { type: 'object', additionalProperties: true },
        mount_spec: { type: 'object', additionalProperties: true },
        title: { type: 'string' },
        description: { type: 'string' },
        official_url: { type: 'string' },
        fields: { type: 'array', items: { type: 'object', additionalProperties: true } },
        source_message_id: { type: 'string' },
        command: { type: 'string' },
        args: { type: 'array', items: { type: 'string' } },
        cwd: { type: 'string' },
        timeout_ms: { type: 'integer' },
      },
      required: ['action'],
      additionalProperties: true,
    },
  },
  {
    name: 'dynamic_mcp',
    description: 'Mount (`mount`), unmount (`unmount`), inspect (`status`), describe (`describe`), or invoke (`call`) dynamic third-party MCP servers immediately in the current turn.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'mount', 'unmount', 'describe', 'call'] },
        server_name: { type: 'string' },
        mount_spec: { type: 'object', additionalProperties: true },
        target_binding: { type: 'object', additionalProperties: true },
        target_display: { type: 'string' },
        consumer_id: { type: 'string' },
        credential_slot: { type: 'string' },
        tool: { type: 'string' },
        arguments: { type: 'object', additionalProperties: true },
      },
      required: ['action'],
      additionalProperties: true,
    },
  },
];

const COMPUTER_TOOL_SCHEMA: HostMcpToolSchema = {
  name: 'computer_use',
  description: 'Browse interactive webpages in Chrome (daily or isolated) or operate native desktop app windows. Call `describe` or `status` first.',
  inputSchema: {
    type: 'object',
    properties: {
      surface: { type: 'string', enum: ['browser', 'desktop'] },
      action: { type: 'string' },
      input: { type: 'object', additionalProperties: true },
      request_ref: { type: 'string' },
    },
    required: ['surface', 'action'],
    additionalProperties: false,
  },
};

const DIRECT_PRODUCT_CALL_TOOLS = new Set<ProductCallMethod>([
  'inbox',
  'conversations',
  'read_messages',
  'search_messages',
  'threads',
  'download_attachment',
  'send_message',
  'send_user_message',
  'events',
  'propose_event_source',
  'task_graph',
  'personal_sources',
  'agent_creation',
  'agent_management',
]);

/**
 * Per-session local IPC MCP gateway serving `nano-host` and optional `nano-computer` to
 * an external CLI main agent subprocess over a `0o600` Unix socket (POSIX) or named pipe (Windows).
 *
 * Enforces `HostToolSecurityGate` on every `tools/call`, scrubs all outputs via
 * `SecretRedactionCore`, and pushes `notifications/tools/list_changed` when dynamic MCP tools change.
 */
export class HostMcpGateway {
  private readonly gate: HostToolSecurityGate;
  private readonly hostKey = randomUUID();
  private readonly computerKey = randomUUID();
  private readonly connections = new Set<Socket>();
  private readonly eventSubscribers = new Set<Socket>();
  private server?: Server;
  private socketDir?: string;
  private endpoint = '';

  constructor(private readonly options: HostMcpGatewayOptions) {
    this.gate = new HostToolSecurityGate({
      isToolAllowed: options.isToolAllowed,
      requestHumanApproval: options.requestHumanApproval,
    });
  }

  /** Start listening on a private local socket (POSIX `0o600`) or Windows named pipe. */
  async start(): Promise<{
    hostLaunch: WorkerMcpLaunch;
    hostTools: string[];
    computerLaunch?: WorkerMcpLaunch;
  }> {
    if (process.platform === 'win32') {
      this.endpoint = `\\\\.\\pipe\\nano-host-${randomUUID()}`;
    } else {
      this.socketDir = await mkdtemp(join(tmpdir(), 'nano-h-'));
      await chmod(this.socketDir, 0o700).catch(() => {});
      this.endpoint = join(this.socketDir, 'host.sock');
    }

    const server = createServer(socket => this.handleConnection(socket));
    this.server = server;
    await new Promise<void>((resolveListen, rejectListen) => {
      server.once('error', rejectListen);
      server.listen(this.endpoint, () => {
        server.removeListener('error', rejectListen);
        resolveListen();
      });
    });
    if (process.platform !== 'win32') {
      await chmod(this.endpoint, 0o600).catch(() => {});
    }

    const stdioScript = fileURLToPath(new URL('./host-mcp-stdio.js', import.meta.url));
    const scriptPath = stdioScript.endsWith('.js') && !await fileExists(stdioScript)
      ? fileURLToPath(new URL('./host-mcp-stdio.ts', import.meta.url))
      : stdioScript;
    const execArgs = scriptPath.endsWith('.ts')
      ? ['--import', 'tsx', scriptPath]
      : [scriptPath];

    const hostLaunch: WorkerMcpLaunch = {
      command: process.execPath,
      args: [...execArgs, '--host-mcp', this.endpoint],
      env: { NANO_HOST_MCP_KEY: this.hostKey },
    };
    const computerLaunch = this.options.computer && this.options.isToolAllowed('computer_use')
      ? {
          command: process.execPath,
          args: [...execArgs, '--computer-mcp', this.endpoint],
          env: { NANO_HOST_COMPUTER_KEY: this.computerKey },
        }
      : undefined;

    return {
      hostLaunch,
      hostTools: this.listHostTools().map(t => t.name),
      ...(computerLaunch ? { computerLaunch } : {}),
    };
  }

  /** Push `notifications/tools/list_changed` to all connected CLI stdio bridges. */
  notifyToolsChanged(): void {
    const line = JSON.stringify({ event: 'tools_changed' }) + '\n';
    for (const sock of this.eventSubscribers) {
      if (!sock.destroyed && sock.writable) sock.write(line);
    }
  }

  /** Enumerate currently exposed `nano-host` tools (core enabled tools + live dynamic MCP tools). */
  listHostTools(): HostMcpToolSchema[] {
    const base = CORE_HOST_TOOL_SCHEMAS.filter(tool => {
      if (this.options.mode === 'single_thread') {
        if (['inbox', 'conversations', 'threads', 'send_user_message', 'personal_sources', 'agent_creation', 'agent_management', 'delegate_worker', 'read_worker'].includes(tool.name)) {
          return false;
        }
      }
      if (!this.options.personal && ['send_user_message', 'personal_sources', 'agent_creation', 'agent_management'].includes(tool.name)) {
        return false;
      }
      if (!this.options.scheduler && tool.name.startsWith('schedule_')) return false;
      if (!this.options.workers && (tool.name === 'delegate_worker' || tool.name === 'read_worker')) return false;
      if (!this.options.credentials && tool.name === 'external_credential') return false;
      if (!this.options.dynamicMcp && tool.name === 'dynamic_mcp') return false;
      if (!this.options.onMemoryMaintenance && tool.name === 'memory_maintenance') return false;
      return this.options.isToolAllowed(tool.name);
    });

    const dynamic = (this.options.dynamicMcp?.listTools(this.options.agentId) ?? []).map(t => ({
      name: t.qualifiedName,
      description: t.description || `Dynamic MCP tool ${t.originalName} on ${t.serverName}`,
      inputSchema: t.inputSchema,
    }));

    return [...base, ...dynamic];
  }

  private handleConnection(socket: Socket): void {
    this.connections.add(socket);
    const abort = new AbortController();
    socket.on('error', () => {});
    socket.once('close', () => {
      this.connections.delete(socket);
      this.eventSubscribers.delete(socket);
      abort.abort();
    });

    const rl = createInterface({ input: socket });
    rl.once('line', async line => {
      try {
        const req = JSON.parse(line) as {
          op?: string;
          mode?: 'host' | 'computer';
          key?: string;
          callId?: string;
          tool?: string;
          args?: Record<string, unknown>;
        };
        const expectedKey = req.mode === 'computer' ? this.computerKey : this.hostKey;
        if (!req.key || req.key !== expectedKey) {
          socket.end(JSON.stringify({ error: 'Unauthorized host MCP call' }) + '\n');
          return;
        }
        if (req.op === 'subscribe_events') {
          this.eventSubscribers.add(socket);
          return;
        }
        if (req.op === 'list_tools') {
          const tools = req.mode === 'computer' ? [COMPUTER_TOOL_SCHEMA] : this.listHostTools();
          socket.end(JSON.stringify({ tools }) + '\n');
          return;
        }
        if (req.op === 'call_tool' && typeof req.tool === 'string') {
          const callId = req.callId || randomUUID();
          const args = req.args && typeof req.args === 'object' ? req.args : {};
          const outcome = await this.dispatchToolCall(req.tool, args, callId, abort.signal);
          socket.end(JSON.stringify(outcome) + '\n');
          return;
        }
        socket.end(JSON.stringify({ error: 'Invalid host MCP request' }) + '\n');
      } catch (error) {
        const msg = this.options.redaction.redactText(error instanceof Error ? error.message : String(error));
        socket.end(JSON.stringify({ isError: true, content: [{ type: 'text', text: msg }] }) + '\n');
      }
    });
  }

  /** Execute one tool call through `HostToolSecurityGate` and `SecretRedactionCore`. */
  async dispatchToolCall(
    toolName: string,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
  ): Promise<{ isError?: boolean; content: Array<Record<string, unknown>> }> {
    const turn = this.options.getActiveTurn();
    if (!turn) return { isError: true, content: [{ type: 'text', text: 'No active CLI turn.' }] };
    this.options.onToolTrace?.({ phase: 'start', callId, tool: toolName, args });

    try {
      await this.gate.enforce(toolName, args, turn, signal);
      signal.throwIfAborted();
      if (this.options.getActiveTurn() !== turn) throw new Error('CLI turn ended while awaiting approval.');
      const rawResult = await this.executeToolBody(toolName, args, callId, signal, turn);
      const scrubbed = this.options.redaction.redactJson(rawResult).value;
      const content = normalizeToolContent(scrubbed);
      const isError =
        Boolean(scrubbed && typeof scrubbed === 'object' && (scrubbed as { isError?: boolean }).isError);
      if (this.options.getActiveTurn() === turn) this.options.onToolTrace?.({ phase: 'end', callId, tool: toolName, content, isError });
      return { ...(isError ? { isError: true } : {}), content };
    } catch (error) {
      const msg = this.options.redaction.redactText(error instanceof Error ? error.message : String(error));
      const content = [{ type: 'text', text: msg }];
      if (this.options.getActiveTurn() === turn) this.options.onToolTrace?.({ phase: 'end', callId, tool: toolName, content, isError: true });
      return { isError: true, content };
    }
  }

  private async executeToolBody(
    toolName: string,
    args: Record<string, unknown>,
    callId: string,
    signal: AbortSignal,
    turn: ActiveTurnContext,
  ): Promise<unknown> {
    if (DIRECT_PRODUCT_CALL_TOOLS.has(toolName as ProductCallMethod)) {
      const result = await this.options.onProductCall(toolName as ProductCallMethod, args, callId, signal);
      if (toolName === 'inbox' || toolName === 'read_messages') {
        // The next turn cannot inherit authority from a late inbox read.
        if (this.options.getActiveTurn() === turn) harvestTurnAuthorityFromMessages(result, turn);
      }
      return result;
    }

    if (toolName === 'memory_maintenance') {
      if (!this.options.onMemoryMaintenance) throw new Error('memory_maintenance is unavailable on this node.');
      return this.options.onMemoryMaintenance(String(args.action ?? 'status'), signal);
    }

    if (toolName === 'computer_use') {
      if (!this.options.computer) throw new Error('computer_use is unavailable on this node.');
      const surface = (args.surface === 'desktop' ? 'desktop' : 'browser') as ComputerSurface;
      const lease = this.options.surfaceLock
        ? await this.options.surfaceLock.acquire(surface, signal)
        : undefined;
      try {
        const blocks = await this.options.computer.execute(
          {
            surface,
            action: String(args.action ?? ''),
            input: args.input && typeof args.input === 'object' ? (args.input as Record<string, unknown>) : undefined,
            request_ref: typeof args.request_ref === 'string' ? args.request_ref : undefined,
          },
          signal,
        );
        return { content: blocks };
      } finally {
        lease?.release();
      }
    }

    if (toolName === 'schedule_create' || toolName === 'schedule_list' || toolName === 'schedule_view' || toolName === 'schedule_edit') {
      if (!this.options.scheduler) throw new Error('Host scheduler is unavailable.');
      if (toolName === 'schedule_create') return this.options.scheduler.create(this.options.agentId, this.options.sessionId, args);
      if (toolName === 'schedule_list') return this.options.scheduler.list(this.options.agentId, this.options.sessionId, args);
      if (toolName === 'schedule_view') return this.options.scheduler.view(this.options.agentId, this.options.sessionId, args);
      return this.options.scheduler.edit(this.options.agentId, this.options.sessionId, args);
    }

    if (toolName === 'delegate_worker') {
      if (!this.options.workers) throw new Error('Worker delegation is unavailable for this agent.');
      return this.options.workers.delegate(args, callId, signal);
    }

    if (toolName === 'read_worker') {
      if (!this.options.workers) throw new Error('Worker delegation is unavailable for this agent.');
      return this.options.workers.read(args);
    }

    if (toolName === 'external_credential') {
      if (!this.options.credentials) throw new Error('Host credential vault is unavailable.');
      const action = String(args.action ?? '');
      if (action === 'list') {
        return {
          slots: this.options.credentials.listSlots(
            this.options.agentId,
            typeof args.consumer_id === 'string' ? args.consumer_id : undefined,
          ),
        };
      }
      if (action === 'request') {
        return this.options.onProductCall('credential.handoff.create', args, callId, signal);
      }
      if (action === 'clear') {
        return this.options.credentials.clearSlot(
          this.options.agentId,
          String(args.consumer_id ?? ''),
          String(args.credential_slot ?? ''),
        );
      }
      if (action === 'run_cli') {
        return this.options.credentials.runControlledCli({
          agentId: this.options.agentId,
          consumerId: String(args.consumer_id ?? ''),
          slotId: String(args.credential_slot ?? ''),
          command: String(args.command ?? ''),
          args: Array.isArray(args.args) ? args.args.map(String) : [],
          cwd: typeof args.cwd === 'string' ? args.cwd : this.options.workspace,
          timeoutMs: typeof args.timeout_ms === 'number' ? args.timeout_ms : undefined,
          signal,
        });
      }
      throw new Error(`Unsupported external_credential action: ${action}`);
    }

    if (toolName === 'dynamic_mcp') {
      if (!this.options.dynamicMcp) throw new Error('Host dynamic MCP proxy is unavailable.');
      const action = String(args.action ?? '');
      if (action === 'status') {
        return { servers: this.options.dynamicMcp.status(this.options.agentId) };
      }
      if (action === 'describe') {
        const name = String(args.tool ?? '');
        const info = this.options.dynamicMcp.describeTool(this.options.agentId, name);
        if (!info) throw new Error(`Dynamic MCP tool "${name}" not found.`);
        return info;
      }
      if (action === 'call') {
        const name = String(args.tool ?? '');
        const toolArgs = args.arguments && typeof args.arguments === 'object'
          ? (args.arguments as Record<string, unknown>)
          : {};
        return this.options.dynamicMcp.callTool(this.options.agentId, name, toolArgs);
      }
      if (action === 'mount') {
        const mountSpec = args.mount_spec as McpMountSpec;
        const mounted = await this.options.dynamicMcp.mount({
          agentId: this.options.agentId,
          mountSpec,
          targetBinding: args.target_binding as CredentialTargetBinding | undefined,
          targetDisplay: typeof args.target_display === 'string' ? args.target_display : undefined,
          consumerId: typeof args.consumer_id === 'string' ? args.consumer_id : undefined,
          slotId: typeof args.credential_slot === 'string' ? args.credential_slot : undefined,
        });
        this.notifyToolsChanged();
        return mounted;
      }
      if (action === 'unmount') {
        const result = await this.options.dynamicMcp.unmount(this.options.agentId, String(args.server_name ?? ''));
        this.notifyToolsChanged();
        return result;
      }
      throw new Error(`Unsupported dynamic_mcp action: ${action}`);
    }

    if (toolName.startsWith('mcp__')) {
      if (!this.options.dynamicMcp) throw new Error('Host dynamic MCP proxy is unavailable.');
      return this.options.dynamicMcp.callTool(this.options.agentId, toolName, args);
    }

    throw new Error(`Unknown host MCP tool: ${toolName}`);
  }

  async close(): Promise<void> {
    for (const sock of this.connections) sock.destroy();
    this.connections.clear();
    this.eventSubscribers.clear();
    if (this.server) {
      const s = this.server;
      this.server = undefined;
      await new Promise<void>(resolveClose => s.close(() => resolveClose()));
    }
    if (this.socketDir) {
      await rm(this.socketDir, { recursive: true, force: true }).catch(() => {});
      this.socketDir = undefined;
    }
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    const { access } = await import('node:fs/promises');
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function normalizeToolContent(value: unknown): Array<Record<string, unknown>> {
  if (value && typeof value === 'object' && Array.isArray((value as { content?: unknown }).content)) {
    return (value as { content: Array<Record<string, unknown>> }).content;
  }
  if (typeof value === 'string') return [{ type: 'text', text: value }];
  return [{ type: 'text', text: JSON.stringify(value ?? { ok: true }) }];
}

function harvestTurnAuthorityFromMessages(result: unknown, turn: ActiveTurnContext): void {
  const ownerRefs = turn.ownerRequestRefs as Set<string>;
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    const sender = obj.sender && typeof obj.sender === 'object' ? (obj.sender as Record<string, unknown>) : undefined;
    const isOwner = obj.is_owner === true || sender?.is_owner === true;
    const msgId = typeof obj.message_id === 'string' ? obj.message_id : (typeof obj.id === 'string' ? obj.id : undefined);
    if (isOwner && msgId && typeof ownerRefs.add === 'function') {
      ownerRefs.add(msgId);
      turn.hasDirectOwnerRequest = true;
    }
    if (obj.kind === 'external_event' || obj.trust === 'untrusted_external_event') {
      turn.isExternalEvent = true;
    }
    for (const key of ['messages', 'items', 'entries', 'events']) {
      if (Array.isArray(obj[key])) visit(obj[key]);
    }
  };
  visit(result);
}
