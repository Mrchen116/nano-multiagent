import type { Context } from '@deepseek-ai/cordis';
import type { Agent } from '@deepseek-ai/dsh-agent';
import type { ToolDefinition } from '@deepseek-ai/dsh-tools';
import {
  chatCredentialFieldDescriptorSchema,
  credentialDeliveryModeSchema,
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
} from '@nano/product-contracts';
import { z } from 'zod';
import { isHumanSource } from '../input-source.js';
import type { AgentConfiguration } from '../index.js';
import { globalWorkRole, isOrdinaryChild } from '../child-role.js';
import { runControlledCli } from './cli-runner.js';

function isRootAgent(agent: Agent | undefined, config: AgentConfiguration | undefined): boolean {
  if (!agent || !config) return false;
  if (agent.session.header.origin === 'subagent') return false;
  if (isOrdinaryChild(agent) || globalWorkRole(agent, config)) return false;
  return true;
}

function findLatestHumanMessageId(agent: Agent): string | undefined {
  const events = agent.session.snapshotEvents();
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.type !== 'user/message') continue;
    const source = ev.data.source as { kind?: string; messageId?: unknown } | undefined;
    if (source && isHumanSource(source as never) && typeof source.messageId === 'string' && source.messageId.trim()) {
      return source.messageId.trim();
    }
  }
  return undefined;
}

function findActiveCredentialResume(
  agent: Agent,
): import('@nano/product-contracts/runtime-rpc').CredentialResumeContext | undefined {
  const events = agent.session.snapshotEvents();
  const turnStart = events.findLast(ev => ev.type === 'turn/start')?.seq ?? -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i]!;
    if (ev.seq <= turnStart) break;
    if (ev.type !== 'user/message') continue;
    const source = ev.data.source as {
      kind?: string;
      channel?: unknown;
      credentialResume?: import('@nano/product-contracts/runtime-rpc').CredentialResumeContext;
    } | undefined;
    if (!source) continue;
    if (isHumanSource(source as never)) return undefined;
    if (source.kind === 'nano-system' && source.channel === 'credential-handoff' && source.credentialResume) {
      return source.credentialResume;
    }
  }
  return undefined;
}

export const externalCredentialSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('status'),
    consumer_id: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal('request'),
    consumer_id: z.string().min(1),
    credential_slot: z.string().min(1),
    delivery_mode: credentialDeliveryModeSchema,
    target_binding: credentialTargetBindingSchema,
    mount_spec: credentialMountSpecSchema.optional(),
    target_display: z.string().min(1).optional(),
    title: z.string().min(1),
    description: z.string().min(1),
    official_url: z.string().url().refine(url => /^https?:\/\//i.test(url), 'official_url must use http:// or https://').optional(),
    fields: z.array(chatCredentialFieldDescriptorSchema).min(1).max(8),
    source_message_id: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal('clear'),
    consumer_id: z.string().min(1),
    credential_slot: z.string().min(1),
  }),
  z.object({
    action: z.literal('run_cli'),
    consumer_id: z.string().min(1),
    credential_slot: z.string().min(1),
    command: z.string().min(1),
    args: z.array(z.string()).default([]),
    cwd: z.string().min(1).optional(),
    timeout_ms: z.number().int().min(1000).max(120000).optional(),
  }),
]);

export const dynamicMcpSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('list'),
  }),
  z.object({
    action: z.literal('mount'),
    server_name: z.string().min(1).max(48).regex(/^[a-zA-Z0-9_-]+$/),
    transport: z.enum(['streamable-http', 'stdio']),
    url_template: z.string().min(1).optional(),
    headers_template: z.record(z.string(), z.string()).optional(),
    command: z.string().min(1).optional(),
    args_template: z.array(z.string()).optional(),
    env_template: z.record(z.string(), z.string()).optional(),
    cwd: z.string().min(1).optional(),
    consumer_id: z.string().min(1).optional(),
    credential_slot: z.string().min(1).optional(),
    target_display: z.string().min(1).optional(),
  }),
  z.object({
    action: z.literal('unmount'),
    server_name: z.string().min(1).max(48),
  }),
]);

const externalCredentialJsonSchema: Record<string, unknown> = {
  type: 'object',
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['status', 'request', 'clear', 'run_cli'] },
    consumer_id: { type: 'string', description: 'Unique external service/consumer identifier, e.g. "amap-mcp" or "ctrip-wendao".' },
    credential_slot: { type: 'string', description: 'Credential slot identifier within this consumer, e.g. "api_key".' },
    delivery_mode: { type: 'string', enum: ['mcp', 'cli', 'ssh'], description: 'Must match target_binding.kind ("mcp" -> mcp_http|mcp_stdio, "cli" -> cli, "ssh" -> ssh).' },
    target_binding: {
      description: 'Immutable target binding confirmed by the owner on the protected card.',
      oneOf: [
        {
          type: 'object',
          required: ['kind', 'origin', 'path_prefix'],
          properties: {
            kind: { const: 'mcp_http' },
            origin: { type: 'string', description: 'Exact HTTPS/HTTP origin, e.g. "https://mcp.amap.com".' },
            path_prefix: { type: 'string', description: 'Allowed URL path prefix, e.g. "/mcp".' },
          },
        },
        {
          type: 'object',
          required: ['kind', 'command'],
          properties: {
            kind: { const: 'mcp_stdio' },
            command: { type: 'string', description: 'MCP stdio executable.' },
            args_prefix: { type: 'array', items: { type: 'string' } },
          },
        },
        {
          type: 'object',
          required: ['kind', 'command', 'delivery'],
          properties: {
            kind: { const: 'cli' },
            command: { type: 'string', description: 'Fixed CLI executable (bare shells/env prohibited; interpreters like node/python3 require a concrete script path as args_prefix[0]).' },
            args_prefix: { type: 'array', items: { type: 'string' } },
            delivery: { type: 'string', enum: ['env', 'file'] },
            env_names: { type: 'array', items: { type: 'string' }, description: 'Required when delivery="env"; env variable names injected into the child process.' },
            file_arg_flag: { type: 'string', description: 'Optional flag name when delivery="file".' },
          },
        },
        {
          type: 'object',
          required: ['kind', 'host'],
          properties: {
            kind: { const: 'ssh' },
            host: { type: 'string' },
            port: { type: 'integer', minimum: 1, maximum: 65535 },
            username: { type: 'string' },
          },
        },
      ],
    },
    mount_spec: {
      description: 'Non-secret auto-mount template (for delivery_mode="mcp") or CLI validation patterns. Reference card fields using ${slot:<field_key>}.',
      oneOf: [
        {
          type: 'object',
          required: ['kind', 'server_name', 'url_template'],
          properties: {
            kind: { const: 'mcp_http' },
            server_name: { type: 'string', description: 'Short namespace [a-zA-Z0-9_-]{1,48}, e.g. "amap".' },
            url_template: { type: 'string', description: 'HTTP MCP URL using ${slot:<field_key>}, e.g. "https://mcp.amap.com/mcp?key=${slot:api_key}".' },
            headers_template: { type: 'object', additionalProperties: { type: 'string' }, description: 'Optional HTTP headers using ${slot:<field_key>}.' },
          },
        },
        {
          type: 'object',
          required: ['kind', 'server_name', 'command'],
          properties: {
            kind: { const: 'mcp_stdio' },
            server_name: { type: 'string', description: 'Short namespace [a-zA-Z0-9_-]{1,48}.' },
            command: { type: 'string' },
            args_template: { type: 'array', items: { type: 'string' } },
            env_template: { type: 'object', additionalProperties: { type: 'string' } },
            cwd: { type: 'string' },
          },
        },
        {
          type: 'object',
          required: ['kind'],
          properties: {
            kind: { const: 'cli' },
            validation_patterns: { type: 'object', additionalProperties: { type: 'string' } },
          },
        },
      ],
    },
    target_display: { type: 'string', description: 'Human-readable target endpoint or command shown on the protected card.' },
    title: { type: 'string', description: 'Card title shown to the owner.' },
    description: { type: 'string', description: 'Plain-language explanation of what this credential unlocks.' },
    official_url: { type: 'string', description: 'Optional official http:// or https:// URL where the owner obtains the credential.' },
    fields: {
      type: 'array',
      items: {
        type: 'object',
        required: ['key', 'label', 'secret'],
        properties: {
          key: { type: 'string' },
          label: { type: 'string' },
          placeholder: { type: 'string' },
          secret: { type: 'boolean' },
          required: { type: 'boolean' },
        },
      },
    },
    source_message_id: { type: 'string', description: 'Optional source message ID or reference.' },
    command: { type: 'string', description: 'For run_cli: executable matching target_binding.command.' },
    args: { type: 'array', items: { type: 'string' }, description: 'For run_cli: arguments starting with target_binding.args_prefix.' },
    cwd: { type: 'string', description: 'For run_cli: optional working directory.' },
    timeout_ms: { type: 'integer', minimum: 1000, maximum: 120000 },
  },
};

const dynamicMcpJsonSchema: Record<string, unknown> = {
  type: 'object',
  required: ['action'],
  properties: {
    action: { type: 'string', enum: ['list', 'mount', 'unmount'] },
    server_name: { type: 'string', description: 'Short server namespace [a-zA-Z0-9_-]{1,48}, e.g. "amap" or "didi".' },
    transport: { type: 'string', enum: ['streamable-http', 'stdio'] },
    url_template: { type: 'string', description: 'HTTP MCP endpoint URL, optionally referencing ${slot:<key>}.' },
    headers_template: { type: 'object', additionalProperties: { type: 'string' } },
    command: { type: 'string', description: 'Stdio MCP server executable.' },
    args_template: { type: 'array', items: { type: 'string' } },
    env_template: { type: 'object', additionalProperties: { type: 'string' } },
    cwd: { type: 'string' },
    consumer_id: { type: 'string', description: 'Optional credential consumer_id if this MCP requires a protected credential.' },
    credential_slot: { type: 'string', description: 'Optional credential_slot paired with consumer_id.' },
    target_display: { type: 'string' },
  },
};

/**
 * Register the two root-only infrastructure tools (`external_credential` and `dynamic_mcp`)
 * on an agent's `PresetScope` (`preset.ctx`).
 *
 * Mounting on `PresetScope` ensures they live in `restrictableNames` so `ToolSelection.refresh()`
 * can cleanly expose them to root sessions (PA, ordinary global, ordinary single_thread) while
 * hiding them from every subagent and worker.
 *
 * Args:
 *   ctx: Per-agent preset Cordis context (`PresetScope.ctx`).
 *   configOf: Resolver mapping a live `Agent` to its `AgentConfiguration`.
 */
export function registerCredentialAndMcpTools(
  ctx: Context,
  configOf: (agent: Agent) => AgentConfiguration | undefined,
): void {
  const externalCredentialTool: ToolDefinition = {
    name: 'external_credential',
    description:
      'Manage host-protected external credentials without ever placing secrets into chat history or model context. '
      + 'Actions: "status" (list non-secret slot status), "request" (send an end-to-end encrypted protected card to the owner\'s 1:1 DM), '
      + '"clear" (revoke a slot and unmount dependent MCP servers), and "run_cli" (run a single user-bound CLI command with isolated env/temp-file credential delivery and exact output redaction). '
      + 'NEVER ask the user to paste API keys, tokens, or secrets in plain chat messages.',
    parameters: externalCredentialJsonSchema,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
    },
    execute: async (rawArgs, exec) => {
      const config = exec.agent && configOf(exec.agent);
      if (!isRootAgent(exec.agent, config)) {
        throw new Error('external_credential is restricted to the root Agent session.');
      }
      const parsed = externalCredentialSchema.parse(rawArgs);
      const creds = ctx.get('nanoCredentials');
      if (!creds) {
        throw new Error('Credential handoff service is not available in this runtime.');
      }
      const agentId = config!.agentId;

      if (parsed.action === 'status') {
        const slots = await creds.listSlots(agentId, parsed.consumer_id);
        return { slots };
      }

      if (parsed.action === 'request') {
        if (parsed.delivery_mode === 'ssh' || parsed.target_binding.kind === 'ssh') {
          return {
            status: 'unsupported_in_v1',
            message: 'SSH credential handoff is contract-reserved and not yet enabled in v1.',
          };
        }
        const sourceMessageId = parsed.source_message_id ?? findLatestHumanMessageId(exec.agent!);
        const created = await creds.requestHandoff(
          agentId,
          {
            consumer_id: parsed.consumer_id,
            credential_slot: parsed.credential_slot,
            delivery_mode: parsed.delivery_mode,
            target_binding: parsed.target_binding,
            mount_spec: parsed.mount_spec,
            target_display: parsed.target_display,
            title: parsed.title,
            description: parsed.description,
            official_url: parsed.official_url,
            fields: parsed.fields,
            source_message_id: sourceMessageId,
          },
          exec,
        );
        if (typeof created.request_id !== 'string' || !created.request_id || typeof created.conversation_id !== 'string' || !created.conversation_id) {
          throw new Error('Gateway returned an incomplete credential handoff response.');
        }
        return {
          status: 'pending_user_input',
          request_id: created.request_id,
          conversation_id: created.conversation_id,
          ...(typeof created.conversation_url === 'string' && created.conversation_url
            ? { conversation_url: created.conversation_url }
            : {}),
          guidance:
            '受保护凭据卡片已发送到主人私聊。请告知用户核对卡片目标后填写并提交，然后结束本轮等待系统自动唤醒续办；严禁要求用户在聊天中发送明文凭据或自行轮询重试。',
        };
      }

      if (parsed.action === 'clear') {
        return await creds.clearSlot(agentId, parsed.consumer_id, parsed.credential_slot, exec);
      }

      // action === 'run_cli'
      const resumeTurn = findActiveCredentialResume(exec.agent!);
      if (resumeTurn && resumeTurn.status === 'authorized' && resumeTurn.targetConversationId) {
        const liveCheck = await creds.checkResumeAuthorization(
          agentId,
          {
            consumer_id: parsed.consumer_id,
            target_conversation_id: resumeTurn.targetConversationId,
            ...(resumeTurn.originalMessageId ? { original_message_id: resumeTurn.originalMessageId } : {}),
          },
          exec,
        );
        if (!liveCheck.authorized) {
          return {
            status: 'resume_authorization_revoked',
            reason: liveCheck.reason ?? 'conversation_or_authorization_revoked',
            guidance:
              '原会话或授权状态已撤销/变更，不得继续执行原请求或向原会话发送结果。',
          };
        }
      }
      const slot = await creds.resolveSlot(agentId, parsed.consumer_id, parsed.credential_slot);
      if (!slot) {
        return {
          status: 'credential_required',
          consumer_id: parsed.consumer_id,
          credential_slot: parsed.credential_slot,
          guidance:
            '该凭据槽尚未配置或已撤销。请先调用 external_credential(action="request", delivery_mode="cli", ...) 向主人发送受保护凭据卡片。',
        };
      }
      if (slot.deliveryMode === 'ssh' || slot.targetBinding.kind === 'ssh') {
        return {
          status: 'unsupported_in_v1',
          message: 'SSH credential execution is contract-reserved and not enabled in v1.',
        };
      }
      if (slot.deliveryMode !== 'cli' || slot.targetBinding.kind !== 'cli') {
        throw new Error(
          `Credential slot (${parsed.consumer_id}, ${parsed.credential_slot}) is bound for "${slot.deliveryMode}", not "cli".`,
        );
      }

      return await runControlledCli(ctx, {
        agentId,
        consumerId: parsed.consumer_id,
        slotId: parsed.credential_slot,
        targetBinding: slot.targetBinding,
        values: slot.values,
        command: parsed.command,
        args: parsed.args,
        cwd: parsed.cwd,
        timeoutMs: parsed.timeout_ms,
        exec,
        redaction: creds.redaction,
        activeTempDirs: creds.activeTempDirs,
      });
    },
  };

  const dynamicMcpTool: ToolDefinition = {
    name: 'dynamic_mcp',
    description:
      'Dynamically mount, list, or unmount official MCP servers (Streamable HTTP or stdio) for the current root Agent. '
      + 'Mounted tools appear immediately as native `mcp__<server_name>__*` tools and persist across restarts without storing plaintext credentials in model context.',
    parameters: dynamicMcpJsonSchema,
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, result) => [{ type: 'text', text: JSON.stringify(result) }],
    },
    execute: async (rawArgs, exec) => {
      const config = exec.agent && configOf(exec.agent);
      if (!isRootAgent(exec.agent, config)) {
        throw new Error('dynamic_mcp is restricted to the root Agent session.');
      }
      const parsed = dynamicMcpSchema.parse(rawArgs);
      const mcp = ctx.get('nanoDynamicMcp');
      const creds = ctx.get('nanoCredentials');
      if (!mcp || !creds) {
        throw new Error('Dynamic MCP or credential handoff service is not available in this runtime.');
      }
      const agentId = config!.agentId;

      if (parsed.action === 'list') {
        return { servers: await mcp.list(agentId) };
      }

      if (parsed.action === 'unmount') {
        const removed = await mcp.unmount(agentId, parsed.server_name);
        return { status: removed ? 'unmounted' : 'not_found', server_name: parsed.server_name };
      }

      // action === 'mount'
      const mountSpec = parsed.transport === 'streamable-http'
        ? (() => {
            if (!parsed.url_template) throw new Error('url_template is required for streamable-http MCP mount.');
            return {
              kind: 'mcp_http' as const,
              server_name: parsed.server_name,
              url_template: parsed.url_template,
              ...(parsed.headers_template ? { headers_template: parsed.headers_template } : {}),
            };
          })()
        : (() => {
            if (!parsed.command) throw new Error('command is required for stdio MCP mount.');
            return {
              kind: 'mcp_stdio' as const,
              server_name: parsed.server_name,
              command: parsed.command,
              ...(parsed.args_template ? { args_template: parsed.args_template } : {}),
              ...(parsed.env_template ? { env_template: parsed.env_template } : {}),
              ...(parsed.cwd ? { cwd: parsed.cwd } : {}),
            };
          })();

      let targetBinding: import('@nano/product-contracts').CredentialTargetBinding | undefined;
      if (parsed.consumer_id && parsed.credential_slot) {
        const slot = await creds.resolveSlot(agentId, parsed.consumer_id, parsed.credential_slot);
        if (!slot) {
          return {
            status: 'credential_required',
            consumer_id: parsed.consumer_id,
            credential_slot: parsed.credential_slot,
            guidance:
              '该 MCP 所需凭据尚未配置。请调用 external_credential(action="request", delivery_mode="mcp", mount_spec=...) 向主人发送受保护凭据卡片，验通后宿主将自动挂载该 MCP。',
          };
        }
        if (slot.deliveryMode !== 'mcp') {
          throw new Error(
            `Credential slot (${parsed.consumer_id}, ${parsed.credential_slot}) is bound for "${slot.deliveryMode}", not "mcp".`,
          );
        }
        targetBinding = slot.targetBinding;
      }

      const mounted = await mcp.mount(agentId, {
        mountSpec,
        targetBinding,
        targetDisplay: parsed.target_display,
        consumerId: parsed.consumer_id,
        slotId: parsed.credential_slot,
      });
      return {
        status: 'mounted',
        server_name: mounted.server_name,
        tools: mounted.tools,
      };
    },
  };

  ctx.tools.register(externalCredentialTool);
  ctx.tools.register(dynamicMcpTool);
}
