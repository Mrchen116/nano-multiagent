import type { Context, Fiber } from '@deepseek-ai/cordis';
import { Service } from '@deepseek-ai/cordis';
import {
  CredentialProvider,
  type CredentialInfo,
  type CredentialKey,
  type CredentialRecord,
  type CredentialRecordEntry,
  type CredentialRecordInfo,
  type CredentialRef,
  type ResolvedCredential,
} from '@deepseek-ai/dsh-credentials';
import * as McpClient from '@deepseek-ai/dsh-mcp-client';
import { probeServer, SERVER_NAME_PATTERN } from '@deepseek-ai/dsh-mcp-client';
import { scopeOf } from '@deepseek-ai/dsh-scope';
import {
  defineDomain,
  domainTable,
  type Domain,
  type DomainSpec,
  type DomainTableSpec,
} from '@deepseek-ai/dsh-storage-domain';
import {
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
  type CredentialMountSpec,
  type CredentialTargetBinding,
} from '@nano/product-contracts';
import { z } from 'zod';
import type { SecretRedactionRegistry } from '../credentials/redaction.js';
import {
  assertTargetBindingAndMountSpec,
  formatTargetDisplay,
  rewriteMcpTemplateString,
  type McpTemplateBinding,
} from '../credentials/target-binding.js';

declare module '@deepseek-ai/cordis' {
  interface Context {
    nanoDynamicMcp: DynamicMcpService;
  }
}

const persistedMountSchema = z.object({
  agent_id: z.string().min(1),
  server_name: z.string().min(1),
  mount_spec: credentialMountSpecSchema,
  target_binding: credentialTargetBindingSchema.optional(),
  target_display: z.string(),
  consumer_id: z.string().optional(),
  credential_slot: z.string().optional(),
  mounted_at: z.string(),
});

type PersistedMountRecord = z.infer<typeof persistedMountSchema>;

interface DynamicMcpDomainSpec extends DomainSpec {
  tables: {
    mounts: DomainTableSpec<string, PersistedMountRecord>;
  };
}

const dynamicMcpDomain: DynamicMcpDomainSpec = defineDomain({
  name: 'nano_dynamic_mcp',
  version: 1,
  layout: 'per-record',
  tables: {
    mounts: domainTable(persistedMountSchema),
  },
});

type McpMountSpec = Extract<CredentialMountSpec, { kind: 'mcp_http' | 'mcp_stdio' }>;

interface LiveMountEntry {
  agentId: string;
  serverName: string;
  mountSpec: McpMountSpec;
  targetDisplay: string;
  consumerId?: string;
  slotId?: string;
  mcpFiber: Fiber;
  credFiber: Fiber;
  tools: string[];
}

export interface DynamicMcpStatusView {
  server_name: string;
  transport: 'streamable-http' | 'stdio';
  target_display: string;
  consumer_id?: string;
  credential_slot?: string;
  status: 'connected' | 'disconnected' | 'reconnecting';
  tools: string[];
}

class ScopedSlotCredentialProvider extends CredentialProvider {
  private readonly resolveFn: (ref: string) => Promise<string | undefined>;
  private readonly redaction: SecretRedactionRegistry;

  constructor(
    ctx: Context,
    options: {
      resolve: (ref: string) => Promise<string | undefined>;
      redaction: SecretRedactionRegistry;
    },
  ) {
    super(ctx);
    this.resolveFn = options.resolve;
    this.redaction = options.redaction;
  }

  async resolve(ref: CredentialRef): Promise<ResolvedCredential | undefined> {
    const val = await this.resolveFn(String(ref));
    if (val === undefined || val === '') return undefined;
    this.redaction.registerValues([val]);
    return { value: val, source: 'nano-slot' };
  }

  async describe(_ref: CredentialRef): Promise<CredentialInfo> {
    return { configured: false, writable: false };
  }

  async set(_ref: CredentialRef, _value: string): Promise<void> {
    throw new Error('Scoped MCP credential adapter is read-only.');
  }

  async unset(_ref: CredentialRef): Promise<void> {
    throw new Error('Scoped MCP credential adapter is read-only.');
  }

  async readRecord(_key: CredentialKey): Promise<CredentialRecord | undefined> {
    return undefined;
  }

  async describeRecord(_key: CredentialKey): Promise<CredentialRecordInfo> {
    return { configured: false, writable: false };
  }

  async listRecords(): Promise<readonly CredentialRecordEntry[]> {
    return [];
  }

  async modifyRecord(
    _key: CredentialKey,
    _mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>,
  ): Promise<CredentialRecord | undefined> {
    throw new Error('Scoped MCP credential adapter is read-only.');
  }

  async deleteRecord(_key: CredentialKey): Promise<void> {
    throw new Error('Scoped MCP credential adapter is read-only.');
  }
}

function mountKey(agentId: string, serverName: string): string {
  return Buffer.from(JSON.stringify([agentId, serverName])).toString('base64url');
}

function buildDshMcpConfig(
  spec: McpMountSpec,
  defaultCwd: string,
): { config: McpClient.Config; refToFieldKey: Map<string, McpTemplateBinding> } {
  if (!SERVER_NAME_PATTERN.test(spec.server_name)) {
    throw new Error(`Invalid MCP server_name "${spec.server_name}": must match ${SERVER_NAME_PATTERN}.`);
  }
  const refToFieldKey = new Map<string, McpTemplateBinding>();
  if (spec.kind === 'mcp_http') {
    const url = rewriteMcpTemplateString(spec.url_template, refToFieldKey, true);
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(spec.headers_template ?? {})) {
      headers[k] = rewriteMcpTemplateString(v, refToFieldKey, false);
    }
    return {
      refToFieldKey,
      config: {
        transport: 'streamable-http',
        serverName: spec.server_name,
        url,
        headers,
        toolCallTimeoutMs: 30_000,
        startupTimeoutMs: 15_000,
        closeTimeoutMs: 5_000,
        expandTemplates: true,
        failOnStartupError: true,
      },
    };
  }

  const args = (spec.args_template ?? []).map(a => rewriteMcpTemplateString(a, refToFieldKey));
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.env_template ?? {})) {
    env[k] = rewriteMcpTemplateString(v, refToFieldKey);
  }
  return {
    refToFieldKey,
    config: {
      transport: 'stdio',
      serverName: spec.server_name,
      command: spec.command,
      args,
      env,
      cwd: spec.cwd || defaultCwd,
      toolCallTimeoutMs: 30_000,
      startupTimeoutMs: 15_000,
      closeTimeoutMs: 5_000,
      expandTemplates: true,
      failOnStartupError: true,
    },
  };
}

/**
 * Per-agent dynamic MCP mount manager operating strictly on `PresetScope` (`preset.ctx`).
 *
 * Key invariants:
 * 1. Every dynamic `McpClient` fiber mounts on the agent's `PresetScope` (`preset.ctx`) inside an
 *    isolated `credentials` sub-context so tools land in `restrictableNames` (avoiding `tools.restrict`
 *    crashes) and never write to global `.credentials.yaml` `refs:`.
 * 2. Non-secret mount declarations persist in `nano_dynamic_mcp` storageDomain so restarts and `/new`
 *    silently reconnect already-authorized MCP servers without re-prompting.
 * 3. `probeWithValues` runs zero-disk verification with an ephemeral in-memory `credentials` adapter
 *    and redacts any error diagnostics through `SecretRedactionRegistry`.
 */
export interface DynamicMcpHostBridge {
  listMounts(agentId: string): Promise<PersistedMountRecord[]>;
  saveMount(record: PersistedMountRecord): Promise<void>;
  removeMount(agentId: string, serverName: string): Promise<void>;
}

export class DynamicMcpService extends Service {
  static inject = ['storageDomain', 'tools'];

  private readonly domain: Promise<Domain<DynamicMcpDomainSpec>>;
  private readonly presets = new Map<string, { ctx: Context; defaultCwd: string }>();
  private readonly live = new Map<string, LiveMountEntry>();
  private readonly redaction: SecretRedactionRegistry;
  private readonly resolveSlotValues: (
    agentId: string,
    consumerId: string,
    slotId: string,
  ) => Promise<Readonly<Record<string, string>> | undefined>;
  private readonly onToolsChanged: (agentId: string) => void;
  private hostBridge?: DynamicMcpHostBridge;

  constructor(
    ctx: Context,
    options: {
      redaction: SecretRedactionRegistry;
      resolveSlotValues: (
        agentId: string,
        consumerId: string,
        slotId: string,
      ) => Promise<Readonly<Record<string, string>> | undefined>;
      onToolsChanged?: (agentId: string) => void;
      hostBridge?: DynamicMcpHostBridge;
    },
  ) {
    super(ctx, 'nanoDynamicMcp');
    this.hostBridge = options.hostBridge;
    this.redaction = options.redaction;
    this.resolveSlotValues = options.resolveSlotValues;
    this.onToolsChanged = options.onToolsChanged ?? (() => {});
    this.domain = ctx.storageDomain.open(dynamicMcpDomain);
    ctx.effect(() => async () => {
      await this.disposeAllLive();
      await (await this.domain).close();
    });
  }

  private async disposeAllLive(): Promise<void> {
    const entries = [...this.live.values()];
    this.live.clear();
    for (const entry of entries) {
      await entry.mcpFiber.dispose().catch(() => {});
      await entry.credFiber.dispose().catch(() => {});
    }
  }

  /**
   * Bind an agent's live `PresetScope` (`preset.ctx`) and silently reconnect persisted mounts.
   *
   * Args:
   *   agentId: Product Agent ID.
   *   presetCtx: Per-agent preset Cordis context (`PresetScope.ctx`).
   *   defaultCwd: Default working directory for stdio MCP mounts.
   */
  /** Attach the node-authoritative `HostDynamicMcpProxy` persistence bridge once initialized under Nano Node. */
  setHostBridge(bridge: DynamicMcpHostBridge): void {
    this.hostBridge = bridge;
  }

  async attachPreset(agentId: string, presetCtx: Context, defaultCwd: string): Promise<void> {
    this.presets.set(agentId, { ctx: presetCtx, defaultCwd });
    presetCtx.effect(() => () => {
      if (this.presets.get(agentId)?.ctx === presetCtx) {
        this.presets.delete(agentId);
      }
      for (const [k, entry] of [...this.live.entries()]) {
        if (entry.agentId === agentId) this.live.delete(k);
      }
    });

    const table = (await this.domain).table('mounts');
    const byServer = new Map<string, PersistedMountRecord>();
    for (const [, rec] of table.entries()) {
      if (rec.agent_id === agentId) byServer.set(rec.server_name, rec);
    }
    if (this.hostBridge) {
      const hostRecords = await this.hostBridge.listMounts(agentId).catch(() => []);
      for (const rec of hostRecords) {
        if (rec.agent_id === agentId) byServer.set(rec.server_name, rec);
      }
    }
    const records = [...byServer.values()];

    for (const rec of records) {
      if (rec.mount_spec.kind !== 'mcp_http' && rec.mount_spec.kind !== 'mcp_stdio') continue;
      if (rec.consumer_id && rec.credential_slot) {
        const vals = await this.resolveSlotValues(agentId, rec.consumer_id, rec.credential_slot).catch(() => undefined);
        if (!vals) {
          // Credential slot was cleared/deleted — drop stale mount declaration.
          await table.delete(mountKey(agentId, rec.server_name)).catch(() => {});
          continue;
        }
      }
      await this.startLiveMount(agentId, rec.mount_spec, {
        targetDisplay: rec.target_display,
        consumerId: rec.consumer_id,
        slotId: rec.credential_slot,
      }).catch(error => {
        this.ctx.logger.warn(
          `dynamic-mcp: silent reconnect skipped for ${agentId}/${rec.server_name}: ${this.redaction.redactText(String(error))}`,
        );
      });
    }
  }

  /**
   * Perform a zero-disk `probeServer` verification using ephemeral in-memory credential values.
   *
   * Never writes to `.credentials.yaml` or `nano_dynamic_mcp`. All returned diagnostics are
   * scrubbed through `SecretRedactionRegistry`.
   *
   * Args:
   *   mountSpec: Non-secret MCP mount specification (`mcp_http` or `mcp_stdio`).
   *   targetBinding: Confirmed immutable target binding to verify against.
   *   values: Ephemeral plaintext field values from the user card submission.
   *   options: Timeout, cwd, and abort signal.
   * Returns:
   *   Structured probe result with advertised tool names or scrubbed error message.
   */
  async probeWithValues(
    mountSpec: McpMountSpec,
    targetBinding: CredentialTargetBinding,
    values: Readonly<Record<string, string>>,
    options: { cwd?: string; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<{ ok: true; toolNames: string[] } | { ok: false; message: string }> {
    this.redaction.registerValues(Object.values(values));
    assertTargetBindingAndMountSpec(targetBinding, mountSpec);
    const { config, refToFieldKey } = buildDshMcpConfig(mountSpec, options.cwd || process.cwd());

    const probeCtx = this.ctx.isolate('credentials');
    const credFiber = probeCtx.plugin(ScopedSlotCredentialProvider, {
      redaction: this.redaction,
      resolve: async (ref: string) => {
        const binding = refToFieldKey.get(ref);
        if (!binding) return undefined;
        const raw = values[binding.fieldKey];
        if (raw === undefined) return undefined;
        return binding.urlEncode ? encodeURIComponent(raw) : raw;
      },
    });
    try {
      await credFiber.await();
      const result = await probeServer(probeCtx, config, {
        timeoutMs: options.timeoutMs ?? 15_000,
        signal: options.signal,
      });
      if (!result.ok) {
        return {
          ok: false,
          message: this.redaction.redactText(result.message || `MCP probe failed at stage "${result.stage}".`),
        };
      }
      return { ok: true, toolNames: result.toolNames };
    } catch (error) {
      return {
        ok: false,
        message: this.redaction.redactText(error instanceof Error ? error.message : String(error)),
      };
    } finally {
      await credFiber.dispose().catch(() => {});
    }
  }

  private async startLiveMount(
    agentId: string,
    spec: McpMountSpec,
    meta: { targetDisplay: string; consumerId?: string; slotId?: string },
  ): Promise<string[]> {
    const preset = this.presets.get(agentId);
    if (!preset) {
      throw new Error(`Dynamic MCP preset scope is not attached for agent "${agentId}".`);
    }
    const key = mountKey(agentId, spec.server_name);
    const existing = this.live.get(key);
    if (existing) {
      this.live.delete(key);
      await existing.mcpFiber.dispose().catch(() => {});
      await existing.credFiber.dispose().catch(() => {});
    }

    const { config, refToFieldKey } = buildDshMcpConfig(spec, preset.defaultCwd);
    const isolated = preset.ctx.isolate('credentials');
    const credFiber = isolated.plugin(ScopedSlotCredentialProvider, {
      redaction: this.redaction,
      resolve: async (ref: string) => {
        const binding = refToFieldKey.get(ref);
        if (!binding || !meta.consumerId || !meta.slotId) return undefined;
        const vals = await this.resolveSlotValues(agentId, meta.consumerId, meta.slotId);
        const raw = vals?.[binding.fieldKey];
        if (raw === undefined) return undefined;
        return binding.urlEncode ? encodeURIComponent(raw) : raw;
      },
    });
    await credFiber.await();

    const mcpFiber = isolated.plugin(McpClient, config);
    try {
      await mcpFiber.await();
    } catch (error) {
      await mcpFiber.dispose().catch(() => {});
      await credFiber.dispose().catch(() => {});
      throw new Error(this.redaction.redactText(error instanceof Error ? error.message : String(error)));
    }

    const prefix = `mcp__${spec.server_name}__`;
    const tools = this.ctx.tools
      .schemas(scopeOf(preset.ctx))
      .map(t => t.name)
      .filter(name => name.startsWith(prefix))
      .sort();

    this.live.set(key, {
      agentId,
      serverName: spec.server_name,
      mountSpec: spec,
      targetDisplay: meta.targetDisplay,
      consumerId: meta.consumerId,
      slotId: meta.slotId,
      mcpFiber,
      credFiber,
      tools,
    });
    this.onToolsChanged(agentId);
    return tools;
  }

  /**
   * Mount (or hot-replace) a dynamic MCP server on `agentId`'s `PresetScope` and persist
   * its non-secret declaration for silent reconnect across restarts and `/new`.
   *
   * Args:
   *   agentId: Product Agent ID.
   *   input: Non-secret mount specification and optional credential slot binding.
   * Returns:
   *   Mounted server name and discovered `mcp__<serverName>__*` tool names.
   */
  async mount(
    agentId: string,
    input: {
      mountSpec: McpMountSpec;
      targetBinding?: CredentialTargetBinding;
      targetDisplay?: string;
      consumerId?: string;
      slotId?: string;
    },
  ): Promise<{ server_name: string; tools: string[] }> {
    if (input.targetBinding) {
      assertTargetBindingAndMountSpec(input.targetBinding, input.mountSpec);
    }
    const targetDisplay = input.targetDisplay
      || (input.targetBinding
        ? formatTargetDisplay(input.targetBinding, input.mountSpec)
        : input.mountSpec.kind === 'mcp_http'
          ? `MCP (${input.mountSpec.server_name}) · ${input.mountSpec.url_template.split('?')[0]}`
          : `MCP stdio (${input.mountSpec.server_name}) · ${input.mountSpec.command}`);

    const tools = await this.startLiveMount(agentId, input.mountSpec, {
      targetDisplay,
      consumerId: input.consumerId,
      slotId: input.slotId,
    });

    const table = (await this.domain).table('mounts');
    const persisted: PersistedMountRecord = {
      agent_id: agentId,
      server_name: input.mountSpec.server_name,
      mount_spec: input.mountSpec,
      ...(input.targetBinding ? { target_binding: input.targetBinding } : {}),
      target_display: targetDisplay,
      ...(input.consumerId ? { consumer_id: input.consumerId } : {}),
      ...(input.slotId ? { credential_slot: input.slotId } : {}),
      mounted_at: new Date().toISOString(),
    };
    await table.put(mountKey(agentId, input.mountSpec.server_name), persisted);
    if (this.hostBridge) {
      await this.hostBridge.saveMount(persisted).catch(() => {});
    }
    return { server_name: input.mountSpec.server_name, tools };
  }

  /**
   * Unmount a dynamic MCP server from `agentId`'s `PresetScope` and remove its persisted entry.
   *
   * Args:
   *   agentId: Product Agent ID.
   *   serverName: Mounted server namespace.
   * Returns:
   *   Whether a live or persisted mount was removed.
   */
  async unmount(agentId: string, serverName: string): Promise<boolean> {
    const key = mountKey(agentId, serverName);
    let removed = false;
    const existing = this.live.get(key);
    if (existing) {
      this.live.delete(key);
      await existing.mcpFiber.dispose().catch(() => {});
      await existing.credFiber.dispose().catch(() => {});
      removed = true;
    }
    const table = (await this.domain).table('mounts');
    if (table.get(key)) {
      await table.delete(key);
      removed = true;
    }
    if (this.hostBridge) {
      await this.hostBridge.removeMount(agentId, serverName).catch(() => {});
      removed = true;
    }
    if (removed) this.onToolsChanged(agentId);
    return removed;
  }

  /**
   * Unmount every dynamic MCP server for `agentId` bound to `(consumerId, slotId)`.
   *
   * Args:
   *   agentId: Product Agent ID.
   *   consumerId: Credential consumer ID being cleared.
   *   slotId: Credential slot ID being cleared.
   * Returns:
   *   Names of unmounted servers.
   */
  async unmountForSlot(agentId: string, consumerId: string, slotId: string): Promise<string[]> {
    const names = new Set<string>();
    for (const entry of this.live.values()) {
      if (entry.agentId === agentId && entry.consumerId === consumerId && entry.slotId === slotId) {
        names.add(entry.serverName);
      }
    }
    const table = (await this.domain).table('mounts');
    for (const [, rec] of table.entries()) {
      if (rec.agent_id === agentId && rec.consumer_id === consumerId && rec.credential_slot === slotId) {
        names.add(rec.server_name);
      }
    }
    const unmounted: string[] = [];
    for (const name of names) {
      if (await this.unmount(agentId, name)) unmounted.push(name);
    }
    return unmounted.sort();
  }

  /**
   * Return all live `mcp__<serverName>__*` tool names dynamically mounted for `agentId`.
   *
   * Used by `ToolSelection` to include dynamic MCP tools for the root Agent while explicitly
   * excluding them from subagents, DSH workers, and external CLI workers.
   */
  toolNamesForAgent(agentId: string): string[] {
    const out: string[] = [];
    for (const entry of this.live.values()) {
      if (entry.agentId !== agentId) continue;
      const preset = this.presets.get(agentId);
      if (preset) {
        const prefix = `mcp__${entry.serverName}__`;
        for (const t of this.ctx.tools.schemas(scopeOf(preset.ctx))) {
          if (t.name.startsWith(prefix)) out.push(t.name);
        }
      } else {
        out.push(...entry.tools);
      }
    }
    return [...new Set(out)].sort();
  }

  /** List live and persisted dynamic MCP servers for `agentId` without exposing any secret values. */
  async list(agentId: string): Promise<DynamicMcpStatusView[]> {
    const result = new Map<string, DynamicMcpStatusView>();
    const table = (await this.domain).table('mounts');
    for (const [, rec] of table.entries()) {
      if (rec.agent_id !== agentId) continue;
      if (rec.mount_spec.kind !== 'mcp_http' && rec.mount_spec.kind !== 'mcp_stdio') continue;
      result.set(rec.server_name, {
        server_name: rec.server_name,
        transport: rec.mount_spec.kind === 'mcp_http' ? 'streamable-http' : 'stdio',
        target_display: rec.target_display,
        ...(rec.consumer_id ? { consumer_id: rec.consumer_id } : {}),
        ...(rec.credential_slot ? { credential_slot: rec.credential_slot } : {}),
        status: 'disconnected',
        tools: [],
      });
    }
    for (const entry of this.live.values()) {
      if (entry.agentId !== agentId) continue;
      const statusHandle = McpClient.connectionStatusOf(entry.mcpFiber);
      const state = statusHandle?.current().state;
      const status: DynamicMcpStatusView['status'] = state === 'connected'
        ? 'connected'
        : state === 'reconnecting' || state === 'connecting'
          ? 'reconnecting'
          : 'disconnected';
      const preset = this.presets.get(agentId);
      const prefix = `mcp__${entry.serverName}__`;
      const tools = preset
        ? this.ctx.tools.schemas(scopeOf(preset.ctx)).map(t => t.name).filter(n => n.startsWith(prefix)).sort()
        : entry.tools;
      result.set(entry.serverName, {
        server_name: entry.serverName,
        transport: entry.mountSpec.kind === 'mcp_http' ? 'streamable-http' : 'stdio',
        target_display: entry.targetDisplay,
        ...(entry.consumerId ? { consumer_id: entry.consumerId } : {}),
        ...(entry.slotId ? { credential_slot: entry.slotId } : {}),
        status,
        tools,
      });
    }
    return [...result.values()].sort((a, b) => a.server_name.localeCompare(b.server_name));
  }

  /** Purge all live fibers and persisted dynamic MCP records for a permanently deleted `agentId`. */
  async purgeAgent(agentId: string): Promise<void> {
    for (const [k, entry] of [...this.live.entries()]) {
      if (entry.agentId !== agentId) continue;
      this.live.delete(k);
      await entry.mcpFiber.dispose().catch(() => {});
      await entry.credFiber.dispose().catch(() => {});
    }
    const table = (await this.domain).table('mounts');
    const keys: string[] = [];
    for (const [key, rec] of table.entries()) {
      if (rec.agent_id === agentId) keys.push(key);
    }
    for (const key of keys) {
      await table.delete(key);
    }
    this.onToolsChanged(agentId);
  }
}
