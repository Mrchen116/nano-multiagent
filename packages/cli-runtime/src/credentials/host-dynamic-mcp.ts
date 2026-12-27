import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import {
  credentialMountSpecSchema,
  credentialTargetBindingSchema,
  type CredentialMountSpec,
  type CredentialTargetBinding,
} from '@nano/product-contracts';
import { mergeCliEnvironment } from '../drivers/cli-environment.js';
import { terminateRuntimeTree } from '../drivers/process-tree.js';
import { atomicWrite } from '../knowledge/atomic-write.js';
import type { HostCredentialVault } from './host-credential-vault.js';
import type { SecretRedactionCore } from './redaction-core.js';
import { assertTargetBindingAndMountSpec, formatTargetDisplay } from './target-binding.js';

export type McpMountSpec = Extract<CredentialMountSpec, { kind: 'mcp_http' | 'mcp_stdio' }>;

const SERVER_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const CREDENTIAL_TEMPLATE_RE = /\$\{credential:([a-zA-Z0-9_.-]+)\}/g;

export interface PersistedDynamicMcpMount {
  agent_id: string;
  server_name: string;
  mount_spec: McpMountSpec;
  target_binding?: CredentialTargetBinding;
  target_display: string;
  consumer_id?: string;
  credential_slot?: string;
  mounted_at: string;
}

export interface HostDynamicMcpTool {
  qualifiedName: string;
  serverName: string;
  originalName: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface HostDynamicMcpStatusItem {
  server_name: string;
  transport: 'streamable-http' | 'stdio';
  target_display: string;
  consumer_id?: string;
  credential_slot?: string;
  status: 'connected' | 'disconnected' | 'reconnecting';
  tools: string[];
}

interface LiveConnection {
  agentId: string;
  serverName: string;
  mount: PersistedDynamicMcpMount;
  client: Client;
  transport: StreamableHTTPClientTransport | StdioClientTransport;
  tools: HostDynamicMcpTool[];
}

// Keys that `@modelcontextprotocol/client`'s `StdioClientTransport` injects in UPPERCASE via
// `getDefaultEnvironment()` on Windows. Canonicalizing these keys to UPPERCASE prevents
// duplicate `PATH`/`Path` entries where the unmodified default shadows our `env_template`.
const MCP_WINDOWS_DEFAULT_ENV_KEYS = new Set([
  'APPDATA',
  'HOMEDRIVE',
  'HOMEPATH',
  'LOCALAPPDATA',
  'PATH',
  'PROCESSOR_ARCHITECTURE',
  'PROGRAMDATA',
  'PROGRAMFILES',
  'PROGRAMFILES(X86)',
  'PROGRAMW6432',
  'SYSTEMDRIVE',
  'SYSTEMROOT',
  'TEMP',
  'USERNAME',
  'USERPROFILE',
  'COMSPEC',
  'PATHEXT',
  'WINDIR',
]);

export interface HostDynamicMcpProxyOptions {
  vault: HostCredentialVault;
  redaction?: SecretRedactionCore;
  /** Resolve `<agentHome>` for a given `agentId`. */
  resolveAgentHome: (agentId: string) => string;
  /** Optional default cwd for stdio MCP servers per agent. */
  resolveDefaultCwd?: (agentId: string) => string;
  /** Optional legacy DSH partition homes for idempotent `nano_dynamic_mcp` import. */
  legacyDshHomes?: () => readonly string[];
  /** Callback fired whenever an agent's mounted MCP tool list changes. */
  onToolsChanged?: (agentId: string) => void;
}

function expandSecretTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
  urlEncode: boolean,
): string {
  return template.replace(CREDENTIAL_TEMPLATE_RE, (_match, fieldKey: string) => {
    const raw = values[fieldKey];
    if (raw === undefined) {
      throw new Error(`Missing credential field "${fieldKey}" referenced in MCP mount template.`);
    }
    return urlEncode ? encodeURIComponent(raw) : raw;
  });
}

/**
 * Merge ambient environment and expanded MCP `env_template` entries using OS-appropriate
 * case sensitivity so Windows never receives duplicate `Path`/`PATH` keys.
 *
 * Args:
 *   baseEnv: Ambient process environment.
 *   envTemplate: Optional template map from the dynamic MCP mount spec.
 *   values: Resolved credential field values.
 *   platform: Target OS platform.
 * Returns:
 *   String-valued environment dictionary ready for `StdioClientTransport`.
 */
export function buildDynamicMcpStdioEnv(
  baseEnv: NodeJS.ProcessEnv,
  envTemplate: Readonly<Record<string, string>> | undefined,
  values: Readonly<Record<string, string>>,
  platform: NodeJS.Platform = process.platform,
): Record<string, string> {
  const overrides: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(envTemplate ?? {})) {
    overrides[k] = expandSecretTemplate(v, values, false);
  }
  const normalizedBase = platform === 'win32' ? mergeCliEnvironment({}, baseEnv, 'win32') : { ...baseEnv };
  const merged = mergeCliEnvironment(normalizedBase, overrides, platform);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(merged)) {
    if (typeof v !== 'string') continue;
    const canonicalKey = platform === 'win32' && MCP_WINDOWS_DEFAULT_ENV_KEYS.has(k.toUpperCase())
      ? k.toUpperCase()
      : k;
    env[canonicalKey] = v;
  }
  return env;
}

/**
 * Close a dynamic MCP client and, on Windows, terminate the stdio process tree FIRST while the
 * root `cmd.exe`/shim PID is still alive so `taskkill /T` can reap grandchild `node.exe` workers.
 *
 * Args:
 *   client: MCP client instance to close.
 *   transport: Underlying HTTP or stdio transport.
 *   options: Optional platform and tree-terminator overrides for deterministic tests.
 */
export async function closeMcpClientAndTree(
  client: Pick<Client, 'close'>,
  transport: StreamableHTTPClientTransport | StdioClientTransport | { pid?: number | null },
  options: {
    platform?: NodeJS.Platform;
    terminateTree?: (pid: number) => Promise<void>;
  } = {},
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const terminate = options.terminateTree ?? terminateRuntimeTree;
  const pid = transport instanceof StdioClientTransport
    ? transport.pid
    : (typeof (transport as { pid?: unknown }).pid === 'number' ? (transport as { pid: number }).pid : null);
  if (platform === 'win32' && typeof pid === 'number' && pid > 0) {
    await terminate(pid).catch(() => {});
  }
  await client.close().catch(() => {});
}

function mountKey(agentId: string, serverName: string): string {
  return `${agentId}\0${serverName}`;
}

function assertValidServerName(serverName: string): void {
  if (!SERVER_NAME_RE.test(serverName)) {
    throw new Error(`Invalid MCP server_name "${serverName}": must match ${SERVER_NAME_RE}.`);
  }
}

/**
 * Zero-DSH node-authoritative dynamic MCP proxy powered directly by `@modelcontextprotocol/client`.
 *
 * Persists only non-secret mount metadata under `<agentHome>/dynamic-mcp-mounts.json` (never secrets),
 * resolves secrets on-demand from `HostCredentialVault`, scrubs every response and error via
 * `SecretRedactionCore`, and supports idempotent import from legacy DSH `nano_dynamic_mcp` domains.
 */
export class HostDynamicMcpProxy {
  private readonly redaction: SecretRedactionCore;
  private readonly live = new Map<string, LiveConnection>();
  private readonly importedAgents = new Set<string>();

  constructor(private readonly options: HostDynamicMcpProxyOptions) {
    this.redaction = options.redaction ?? options.vault.redaction;
  }

  private mountsFilePath(agentId: string): string {
    return join(this.options.resolveAgentHome(agentId), 'dynamic-mcp-mounts.json');
  }

  private readPersistedMounts(agentId: string): PersistedDynamicMcpMount[] {
    this.importLegacyMountsForAgent(agentId);
    const path = this.mountsFilePath(agentId);
    if (!existsSync(path)) return [];
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { mounts?: unknown[] };
      if (!Array.isArray(parsed.mounts)) return [];
      const out: PersistedDynamicMcpMount[] = [];
      for (const item of parsed.mounts) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const spec = credentialMountSpecSchema.safeParse(rec.mount_spec);
        if (!spec.success || (spec.data.kind !== 'mcp_http' && spec.data.kind !== 'mcp_stdio')) continue;
        const binding = rec.target_binding !== undefined ? credentialTargetBindingSchema.safeParse(rec.target_binding) : undefined;
        out.push({
          agent_id: agentId,
          server_name: String(rec.server_name ?? spec.data.server_name),
          mount_spec: spec.data,
          ...(binding?.success ? { target_binding: binding.data } : {}),
          target_display:
            typeof rec.target_display === 'string'
              ? rec.target_display
              : binding?.success
                ? formatTargetDisplay(binding.data, spec.data)
                : spec.data.kind === 'mcp_http'
                  ? spec.data.url_template
                  : spec.data.command,
          ...(typeof rec.consumer_id === 'string' ? { consumer_id: rec.consumer_id } : {}),
          ...(typeof rec.credential_slot === 'string' ? { credential_slot: rec.credential_slot } : {}),
          mounted_at: typeof rec.mounted_at === 'string' ? rec.mounted_at : new Date().toISOString(),
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private async writePersistedMounts(agentId: string, mounts: readonly PersistedDynamicMcpMount[]): Promise<void> {
    await atomicWrite(this.mountsFilePath(agentId), JSON.stringify({ version: 1, mounts }, null, 2) + '\n');
  }

  private writePersistedMountsSync(agentId: string, mounts: readonly PersistedDynamicMcpMount[]): void {
    const filePath = this.mountsFilePath(agentId);
    mkdirSync(dirname(filePath), { recursive: true });
    const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ version: 1, mounts }, null, 2) + '\n', 'utf8');
      for (let attempt = 0; ; attempt++) {
        try {
          renameSync(tmp, filePath);
          break;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code ?? '';
          if (process.platform !== 'win32' || attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) {
            throw error;
          }
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * 2 ** attempt);
        }
      }
    } finally {
      try { rmSync(tmp, { force: true }); } catch { /* Best-effort temp cleanup. */ }
    }
  }

  /**
   * Idempotently import legacy DSH `nano_dynamic_mcp` per-record JSON files for `agentId`
   * without touching or deleting the original DSH domain files.
   */
  importLegacyMountsForAgent(agentId: string, extraHomes: readonly string[] = []): number {
    if (this.importedAgents.has(agentId) && extraHomes.length === 0) return 0;
    this.importedAgents.add(agentId);

    const homes = new Set<string>([...(this.options.legacyDshHomes?.() ?? []), ...extraHomes]);
    const candidateDirs: string[] = [];
    for (const root of homes) {
      if (!root || !existsSync(root)) continue;
      for (const rel of [join('storage', 'nano_dynamic_mcp', 'mounts'), join('nano_dynamic_mcp', 'mounts')]) {
        const direct = join(root, rel);
        if (existsSync(direct)) candidateDirs.push(direct);
      }
      const paRoot = join(root, 'pa');
      if (existsSync(paRoot)) {
        try {
          for (const entry of readdirSync(paRoot, { withFileTypes: true })) {
            if (!entry.isDirectory()) continue;
            for (const rel of [join('storage', 'nano_dynamic_mcp', 'mounts'), join('nano_dynamic_mcp', 'mounts')]) {
              const p = join(paRoot, entry.name, rel);
              if (existsSync(p)) candidateDirs.push(p);
            }
          }
        } catch {
          // Ignore.
        }
      }
    }
    if (candidateDirs.length === 0) return 0;

    const existingPath = this.mountsFilePath(agentId);
    let existing: PersistedDynamicMcpMount[] = [];
    if (existsSync(existingPath)) {
      try {
        const parsed = JSON.parse(readFileSync(existingPath, 'utf8')) as { mounts?: PersistedDynamicMcpMount[] };
        if (Array.isArray(parsed.mounts)) existing = parsed.mounts;
      } catch {
        existing = [];
      }
    }
    const existingNames = new Set(existing.map(m => m.server_name));
    let imported = 0;

    for (const dir of candidateDirs) {
      let files: string[];
      try {
        files = readdirSync(dir).filter(f => f.endsWith('.json'));
      } catch {
        continue;
      }
      for (const file of files) {
        try {
          const raw = JSON.parse(readFileSync(join(dir, file), 'utf8')) as Record<string, unknown>;
          const rec = (raw.data && typeof raw.data === 'object' ? raw.data : raw) as Record<string, unknown>;
          if (rec.agent_id !== agentId) continue;
          const spec = credentialMountSpecSchema.safeParse(rec.mount_spec);
          if (!spec.success || (spec.data.kind !== 'mcp_http' && spec.data.kind !== 'mcp_stdio')) continue;
          const serverName = String(rec.server_name ?? spec.data.server_name);
          if (existingNames.has(serverName)) continue;
          const binding = rec.target_binding !== undefined ? credentialTargetBindingSchema.safeParse(rec.target_binding) : undefined;
          existing.push({
            agent_id: agentId,
            server_name: serverName,
            mount_spec: spec.data,
            ...(binding?.success ? { target_binding: binding.data } : {}),
            target_display:
            typeof rec.target_display === 'string'
              ? rec.target_display
              : binding?.success
                ? formatTargetDisplay(binding.data, spec.data)
                : spec.data.kind === 'mcp_http'
                  ? spec.data.url_template
                  : spec.data.command,
            ...(typeof rec.consumer_id === 'string' ? { consumer_id: rec.consumer_id } : {}),
            ...(typeof rec.credential_slot === 'string' ? { credential_slot: rec.credential_slot } : {}),
            mounted_at: typeof rec.mounted_at === 'string' ? rec.mounted_at : new Date().toISOString(),
          });
          existingNames.add(serverName);
          imported++;
        } catch {
          // Ignore malformed legacy files.
        }
      }
    }
    if (imported > 0) {
      this.writePersistedMountsSync(agentId, existing);
    }
    return imported;
  }

  private async openClient(
    spec: McpMountSpec,
    values: Readonly<Record<string, string>>,
    defaultCwd: string,
  ): Promise<{ client: Client; transport: StreamableHTTPClientTransport | StdioClientTransport; tools: HostDynamicMcpTool[] }> {
    assertValidServerName(spec.server_name);
    this.redaction.registerValues(Object.values(values));

    const client = new Client({ name: 'nano-host-mcp-proxy', version: '1.0.0' });
    let transport: StreamableHTTPClientTransport | StdioClientTransport;

    if (spec.kind === 'mcp_http') {
      const urlStr = expandSecretTemplate(spec.url_template, values, true);
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(spec.headers_template ?? {})) {
        headers[k] = expandSecretTemplate(v, values, false);
      }
      transport = new StreamableHTTPClientTransport(new URL(urlStr), {
        requestInit: { headers },
      });
    } else {
      const args = (spec.args_template ?? []).map(a => expandSecretTemplate(a, values, false));
      const env = buildDynamicMcpStdioEnv(process.env, spec.env_template, values);
      transport = new StdioClientTransport({
        command: spec.command,
        args,
        env,
        cwd: spec.cwd || defaultCwd,
        stderr: 'pipe',
      });
    }

    try {
      await client.connect(transport);
      const listed = await client.listTools();
      const tools: HostDynamicMcpTool[] = (listed.tools ?? []).map(t => ({
        qualifiedName: `mcp__${spec.server_name}__${t.name}`,
        serverName: spec.server_name,
        originalName: t.name,
        description: t.description ?? '',
        inputSchema: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
      }));
      return { client, transport, tools };
    } catch (error) {
      await closeMcpClientAndTree(client, transport);
      throw new Error(this.redaction.redactText(error instanceof Error ? error.message : String(error)));
    }
  }

  /** Zero-disk verification probe of an MCP server with ephemeral values. */
  async probeWithValues(
    mountSpec: McpMountSpec,
    targetBinding: CredentialTargetBinding,
    values: Readonly<Record<string, string>>,
    defaultCwd = process.cwd(),
  ): Promise<{ ok: true; toolNames: string[] } | { ok: false; message: string }> {
    try {
      assertTargetBindingAndMountSpec(targetBinding, mountSpec);
      const { client, transport, tools } = await this.openClient(mountSpec, values, defaultCwd);
      await closeMcpClientAndTree(client, transport);
      return { ok: true, toolNames: tools.map(t => t.qualifiedName) };
    } catch (error) {
      return {
        ok: false,
        message: this.redaction.redactText(error instanceof Error ? error.message : String(error)),
      };
    }
  }

  /** Mount (or remount) a dynamic MCP server and persist its non-secret declaration. */
  async mount(params: {
    agentId: string;
    mountSpec: McpMountSpec;
    targetBinding?: CredentialTargetBinding;
    targetDisplay?: string;
    consumerId?: string;
    slotId?: string;
  }): Promise<{ server_name: string; tools: string[] }> {
    const { agentId, mountSpec, targetBinding, consumerId, slotId } = params;
    assertValidServerName(mountSpec.server_name);
    if (targetBinding) assertTargetBindingAndMountSpec(targetBinding, mountSpec);

    let values: Readonly<Record<string, string>> = {};
    if (consumerId && slotId) {
      const slot = this.options.vault.resolveSlot(agentId, consumerId, slotId);
      if (!slot) {
        throw new Error(`Credential slot "${consumerId}/${slotId}" is not configured.`);
      }
      values = slot.values;
    }

    const key = mountKey(agentId, mountSpec.server_name);
    const prev = this.live.get(key);
    if (prev) {
      this.live.delete(key);
      await closeMcpClientAndTree(prev.client, prev.transport);
    }

    const defaultCwd = this.options.resolveDefaultCwd?.(agentId) ?? process.cwd();
    const { client, transport, tools } = await this.openClient(mountSpec, values, defaultCwd);

    const record: PersistedDynamicMcpMount = {
      agent_id: agentId,
      server_name: mountSpec.server_name,
      mount_spec: mountSpec,
      ...(targetBinding ? { target_binding: targetBinding } : {}),
      target_display:
        params.targetDisplay ||
        (targetBinding
          ? formatTargetDisplay(targetBinding, mountSpec)
          : mountSpec.kind === 'mcp_http'
            ? mountSpec.url_template
            : mountSpec.command),
      ...(consumerId ? { consumer_id: consumerId } : {}),
      ...(slotId ? { credential_slot: slotId } : {}),
      mounted_at: new Date().toISOString(),
    };

    const persisted = this.readPersistedMounts(agentId).filter(m => m.server_name !== mountSpec.server_name);
    persisted.push(record);
    await this.writePersistedMounts(agentId, persisted);

    this.live.set(key, { agentId, serverName: mountSpec.server_name, mount: record, client, transport, tools });
    this.options.onToolsChanged?.(agentId);
    return { server_name: mountSpec.server_name, tools: tools.map(t => t.qualifiedName) };
  }

  /** Reconnect all persisted dynamic MCP mounts for `agentId` lazily when needed. */
  async ensureConnected(agentId: string): Promise<void> {
    const mounts = this.readPersistedMounts(agentId);
    for (const mount of mounts) {
      const key = mountKey(agentId, mount.server_name);
      if (this.live.has(key)) continue;
      let values: Readonly<Record<string, string>> = {};
      if (mount.consumer_id && mount.credential_slot) {
        const slot = this.options.vault.resolveSlot(agentId, mount.consumer_id, mount.credential_slot);
        if (!slot) continue;
        values = slot.values;
      }
      try {
        const defaultCwd = this.options.resolveDefaultCwd?.(agentId) ?? process.cwd();
        const { client, transport, tools } = await this.openClient(mount.mount_spec, values, defaultCwd);
        this.live.set(key, { agentId, serverName: mount.server_name, mount, client, transport, tools });
      } catch {
        // Leave disconnected; reported cleanly in status().
      }
    }
  }

  /** Unmount one server by name and remove its persisted declaration. */
  async unmount(agentId: string, serverName: string): Promise<{ unmounted: boolean }> {
    const key = mountKey(agentId, serverName);
    const liveEntry = this.live.get(key);
    if (liveEntry) {
      this.live.delete(key);
      await closeMcpClientAndTree(liveEntry.client, liveEntry.transport);
    }
    const existing = this.readPersistedMounts(agentId);
    const next = existing.filter(m => m.server_name !== serverName);
    const changed = next.length !== existing.length;
    if (changed) {
      await this.writePersistedMounts(agentId, next);
    }
    if (liveEntry || changed) {
      this.options.onToolsChanged?.(agentId);
    }
    return { unmounted: Boolean(liveEntry || changed) };
  }

  /** Unmount all servers bound to a cleared credential slot. */
  async unmountForSlot(agentId: string, consumerId: string, slotId: string): Promise<void> {
    const existing = this.readPersistedMounts(agentId);
    for (const mount of existing) {
      if (mount.consumer_id === consumerId && mount.credential_slot === slotId) {
        await this.unmount(agentId, mount.server_name);
      }
    }
  }

  /** List all persisted non-secret mount declarations for `agentId` (used by DSH thin bridge on restore/switch). */
  listPersistedMounts(agentId: string): PersistedDynamicMcpMount[] {
    return this.readPersistedMounts(agentId);
  }

  /** Persist a non-secret mount declaration into the node-authoritative store (used by DSH thin bridge). */
  async savePersistedMount(record: PersistedDynamicMcpMount): Promise<void> {
    const existing = this.readPersistedMounts(record.agent_id).filter(m => m.server_name !== record.server_name);
    existing.push(record);
    await this.writePersistedMounts(record.agent_id, existing);
  }

  /** Remove a persisted mount declaration from the node-authoritative store (used by DSH thin bridge). */
  async removePersistedMount(agentId: string, serverName: string): Promise<boolean> {
    const existing = this.readPersistedMounts(agentId);
    const next = existing.filter(m => m.server_name !== serverName);
    if (next.length === existing.length) return false;
    await this.writePersistedMounts(agentId, next);
    return true;
  }

  /** Return status of all mounted MCP servers for `agentId`. */
  status(agentId: string): HostDynamicMcpStatusItem[] {
    const persisted = this.readPersistedMounts(agentId);
    return persisted.map(m => {
      const live = this.live.get(mountKey(agentId, m.server_name));
      return {
        server_name: m.server_name,
        transport: m.mount_spec.kind === 'mcp_http' ? 'streamable-http' : 'stdio',
        target_display: m.target_display,
        ...(m.consumer_id ? { consumer_id: m.consumer_id } : {}),
        ...(m.credential_slot ? { credential_slot: m.credential_slot } : {}),
        status: live ? 'connected' : 'disconnected',
        tools: live ? live.tools.map(t => t.qualifiedName) : [],
      };
    });
  }

  /** List all currently live dynamic MCP tools for `agentId`. */
  listTools(agentId: string): HostDynamicMcpTool[] {
    const out: HostDynamicMcpTool[] = [];
    for (const entry of this.live.values()) {
      if (entry.agentId === agentId) out.push(...entry.tools);
    }
    return out;
  }

  /** Describe a single dynamic tool by qualified (`mcp__server__tool`) or server+tool name. */
  describeTool(agentId: string, toolName: string): HostDynamicMcpTool | undefined {
    for (const tool of this.listTools(agentId)) {
      if (tool.qualifiedName === toolName || tool.originalName === toolName) return tool;
    }
    return undefined;
  }

  /** Invoke a proxied dynamic MCP tool and redact all returned text/JSON through `SecretRedactionCore`. */
  async callTool(
    agentId: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<{ isError?: boolean; content: Array<{ type: 'text'; text: string } | Record<string, unknown>> }> {
    await this.ensureConnected(agentId);
    let targetEntry: LiveConnection | undefined;
    let targetTool: HostDynamicMcpTool | undefined;
    for (const entry of this.live.values()) {
      if (entry.agentId !== agentId) continue;
      const found = entry.tools.find(t => t.qualifiedName === toolName || t.originalName === toolName);
      if (found) {
        targetEntry = entry;
        targetTool = found;
        break;
      }
    }
    if (!targetEntry || !targetTool) {
      throw new Error(`Dynamic MCP tool "${toolName}" is not currently mounted for agent "${agentId}".`);
    }
    try {
      const result = await targetEntry.client.callTool({
        name: targetTool.originalName,
        arguments: args,
      });
      const scrubbed = this.redaction.redactJson(result);
      const val = scrubbed.value as { isError?: boolean; content?: Array<Record<string, unknown>> };
      const content = Array.isArray(val.content) && val.content.length > 0
        ? val.content
        : [{ type: 'text' as const, text: JSON.stringify(val) }];
      return {
        ...(val.isError ? { isError: true } : {}),
        content,
      };
    } catch (error) {
      const msg = this.redaction.redactText(error instanceof Error ? error.message : String(error));
      return {
        isError: true,
        content: [{ type: 'text', text: msg }],
      };
    }
  }

  /** Close all live connections for one deleted Agent or on shutdown. */
  async closeAgent(agentId: string): Promise<void> {
    for (const [key, entry] of [...this.live.entries()]) {
      if (entry.agentId === agentId) {
        this.live.delete(key);
        await closeMcpClientAndTree(entry.client, entry.transport);
      }
    }
  }

  async closeAll(): Promise<void> {
    const entries = [...this.live.values()];
    this.live.clear();
    await Promise.allSettled(entries.map(e => closeMcpClientAndTree(e.client, e.transport)));
  }
}
