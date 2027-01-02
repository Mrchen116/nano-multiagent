import { renameWithRetry } from './platform-io.js';
import { sameCanonicalPath } from '@nano/cli-runtime';
import {definitionsForRole, normalizeLegacyScheduleTools, validateCapabilities} from '@nano/product-contracts/capabilities';
import { readFile, mkdir, realpath, lstat, rm } from 'node:fs/promises';
import { basename, dirname, join, resolve, relative, isAbsolute, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { atomicPrivate } from './lifecycle.js';
import { ModelSetupError, type ModelConfiguration } from './model-types.js';
import { homedir } from 'node:os';
import { load, dump } from 'js-yaml';
import { defaultReasoning, effectiveDshProvider, resolveModelReasoning, supportedReasoningLevels } from './providers.js';
import { readApproval } from './approval.js';
import { resolveEffectiveGuardrailReviewer, resolveGuardrailStatus } from './guardrail-service.js';
import type {
  AgentConfiguration,
  AgentWorkerPolicy,
  CanonicalAgentConfiguration,
  AgentWorkspaceWitness,
  CustomAcpWorkerRuntime,
  CustomAcpWorkerUpsertInput,
  GuardrailStatus,
  MainAgentRuntime,
  ResolvedAcpWorkerLaunchConfig,
  WorkerRuntime,
  WorkerRuntimeCatalogItem,
} from '@nano/product-contracts';
import {canonicalAgentConfiguration, agentConfigurationFingerprint} from '@nano/product-contracts/configuration';
import {isAbsoluteWorkspacePath, workspacePathPlatformForRuntime} from '@nano/product-contracts/workspace-path';
import {normalizeKnowledge} from '@nano/product-contracts/knowledge';
import {
  compareWorkerRuntimes,
  compatibleWorkerRuntimes,
  inheritedWorkerRuntime,
  isCustomAcpWorkerRuntime,
  normalizeCustomAcpWorkerUpsert,
  normalizeNodeWorkerRuntimes,
  normalizeRuntimeDefaultModes,
} from '@nano/product-contracts/worker-runtimes';

export interface StoredAcpWorkerConfig {
  id: CustomAcpWorkerRuntime;
  display_name: string;
  command: string;
  args: string[];
  mode?: string;
  env_keys?: string[];
  /** Optional operator-edited fallback env values in config.yaml; node secrets file takes precedence. */
  env?: Record<string, string>;
}

export interface AcpWorkerSecretsFile {
  version: 1;
  workers: Record<string, Record<string, string>>;
}

/** Return the node-local secrets file path storing custom ACP worker environment values. */
export function acpWorkerSecretsPath(ownerRoot: string): string {
  return join(ownerRoot, 'acp-worker-secrets.json');
}

function assertSafeSecretsOwnerRoot(ownerRoot: string): void {
  if (!process.env.VITEST) return;
  const realDefaultRoot = resolve(join(homedir(), '.nanoassistant'));
  if (resolve(ownerRoot) === realDefaultRoot) {
    throw new Error(
      `Refusing to write acp-worker-secrets.json into real user home (${ownerRoot}) during Vitest; isolate gateway.environment.NANO_OWNER_CONFIG_ROOT`,
    );
  }
}

/** Read custom ACP worker secret environment values from disk; degrades to empty when missing. */
export async function readAcpWorkerSecrets(ownerRoot: string): Promise<AcpWorkerSecretsFile> {
  try {
    const raw = await readFile(acpWorkerSecretsPath(ownerRoot), 'utf8');
    const parsed = JSON.parse(raw) as Partial<AcpWorkerSecretsFile>;
    if (parsed && parsed.version === 1 && parsed.workers && typeof parsed.workers === 'object') {
      const workers: Record<string, Record<string, string>> = {};
      for (const [runtimeId, rawEnv] of Object.entries(parsed.workers)) {
        if (!isCustomAcpWorkerRuntime(runtimeId) || !rawEnv || typeof rawEnv !== 'object') continue;
        const cleanEnv: Record<string, string> = {};
        for (const [key, value] of Object.entries(rawEnv)) {
          if (typeof value === 'string') cleanEnv[key] = value;
        }
        if (Object.keys(cleanEnv).length > 0) workers[runtimeId] = cleanEnv;
      }
      return { version: 1, workers };
    }
  } catch {
    // Missing or unreadable secrets file degrades cleanly to empty map.
  }
  return { version: 1, workers: {} };
}

/** Atomically write custom ACP worker secret environment values with owner-only 0600 permissions. */
export async function writeAcpWorkerSecrets(ownerRoot: string, secrets: AcpWorkerSecretsFile): Promise<void> {
  assertSafeSecretsOwnerRoot(ownerRoot);
  await atomicPrivate(acpWorkerSecretsPath(ownerRoot), JSON.stringify(secrets, null, 2) + '\n');
}

/** Compute a deterministic SHA-256 fingerprint for a resolved ACP worker launch configuration. */
export { acpWorkerConfigFingerprint } from '@nano/cli-runtime';

export interface LocalAgent extends Record<string, unknown> {
  agent_id: string; workspace_root: string; work_mode?: 'single_thread' | 'global';
  main_runtime?: MainAgentRuntime;
  runtime_mode?: string | null;
  execution_mode?: 'native'|'super';
  approval_mode?: 'cc' | 'codex' | null;
  worker_policy?: AgentWorkerPolicy | null;
  default_model?: string; features?: Record<string, boolean>;
  collaboration_scope?: string; reasoning_effort?: string; heartbeat?: Record<string, unknown>;
}
export interface NodeConfigurationFile {
  node: { node_id: string; node_name?: string; user_id: string; workspace_base?: string };
  im_service: { lan_im_id?: string; url: string; token: string;username?:string;password?:string;refresh_token?:string };
  agents: LocalAgent[];
  gateway?: {worker_runtime?:WorkerRuntime;worker_runtimes?:WorkerRuntime[];runtime_default_modes?:Partial<Record<WorkerRuntime,string|null>>;acp_workers?:StoredAcpWorkerConfig[];autostart?:boolean;environment?:Record<string,string>;startup_timeout_seconds?:number;shutdown_grace_seconds?:number;poll_interval_seconds?:number};
  display?: { runtime_footer?: { enabled?: boolean }; platforms?: { feishu?: { runtime_footer?: { enabled?: boolean } }; wechat?: { runtime_footer?: { enabled?: boolean } } } };
  channels?: { name: string; enabled?: boolean; settings: Record<string, string> }[];
  llm: ModelConfiguration;
}

function configuredOwnerRoot(value: NodeConfigurationFile): string {
  return value.gateway?.environment?.NANO_OWNER_CONFIG_ROOT ?? process.env.NANO_OWNER_CONFIG_ROOT ?? join(homedir(), '.nanoassistant');
}

/** Owns the existing node file; IM stores operations and mirrors its non-secret projection. */
export class NodeConfiguration {
  /** Called after model metadata is durably committed, before new reads are admitted. */
  onModelsChanged?: (revision: string) => void;
  private readonly policies = new Map<string, AgentConfiguration['approval']>();
  get ownerRoot() { return configuredOwnerRoot(this.value); }
  private persistence: Promise<unknown> = Promise.resolve();
  private readonly preparedWorkspaces = new Map<string, {path:string; created?:AgentWorkspaceWitness; freshDefault:boolean}>();
  private serialize<T>(action: () => Promise<T>): Promise<T> {
    const task = this.persistence.then(action);
    this.persistence = task.catch(()=>{});
    return task;
  }
  private constructor(readonly path: string, readonly value: NodeConfigurationFile, private agentBase: string) {}
  private static async fromValue(path: string, value: NodeConfigurationFile) {
    // Canonicalize only the trusted root. Document access must still reject links below it.
    const root = await canonicalPath(configuredOwnerRoot(value));
    return new NodeConfiguration(path, value, join(root, 'agents'));
  }
  static async read(path: string, deletions: ReadonlyMap<string,boolean> = new Map()) {
    const value=load(await readFile(path,'utf8')) as NodeConfigurationFile;
    if (!value.llm || typeof value.llm !== 'object') {
      value.llm = { default_model: '', providers: [] };
    } else {
      if (typeof value.llm.default_model !== 'string') value.llm.default_model = '';
      if (!Array.isArray(value.llm.providers)) value.llm.providers = [];
    }
    if (!Array.isArray(value.agents)) value.agents = [];
    const config = await NodeConfiguration.fromValue(path, value);
    const allowedCustom = config.allowedCustomRuntimeIds(value);
    normalizeNodeWorkerRuntimes(value.gateway?.worker_runtimes, value.gateway?.worker_runtime, allowedCustom);
    value.agents=value.agents.filter(agent=>deletions.get(agent.agent_id)!==true);
    for (const agent of value.agents) {
      if (agent.skills_selection_mode !== 'explicit_denylist') {
        throw new Error(`Unmigrated skills_selection_mode (${String(agent.skills_selection_mode)}) for agent ${agent.agent_id} in ${path}; run refactor-881 one-time migration`);
      }
      agent.workspace_root=resolve(agent.workspace_root??config.defaultWorkspace(agent.agent_id));
      if (!deletions.has(agent.agent_id)) {
        await mkdir(agent.workspace_root,{recursive:true});
        await mkdir(config.agentSkillsDir(agent.agent_id),{recursive:true});
      }
      agent.knowledge=normalizeKnowledge(agent.knowledge, agent.features);
      if (Array.isArray(agent.tool_allowlist)) {
        agent.tool_allowlist = normalizeLegacyScheduleTools(
          agent.tool_allowlist.filter((item): item is string => typeof item === 'string'),
        );
      }
      // Strip retired feature keys without synthesizing dreaming:true into canonical config;
      // runtime() defaults dreaming to true so fingerprints remain symmetric with IM mirrors.
      agent.features=canonicalAgentConfiguration(agent).features;
    }
    return config;
  }
  /** Ensure workspace and agent skills directories exist after rolling back an unpurged orphan fence. */
  async ensureAgentDirectories(agentId: string): Promise<void> {
    const entry = this.value.agents.find((item) => item.agent_id === agentId);
    if (!entry) return;
    const workspaceRoot = resolve(entry.workspace_root ?? this.defaultWorkspace(agentId));
    entry.workspace_root = workspaceRoot;
    await mkdir(workspaceRoot, { recursive: true });
    await mkdir(this.agentSkillsDir(agentId), { recursive: true });
  }
  /** Return normalized custom ACP worker definitions stored in config.yaml, sorted deterministically. */
  configuredAcpWorkers(candidate: NodeConfigurationFile = this.value): StoredAcpWorkerConfig[] {
    const raw = candidate.gateway?.acp_workers;
    if (!Array.isArray(raw)) return [];
    const seen = new Set<string>();
    const out: StoredAcpWorkerConfig[] = [];
    for (const entry of raw) {
      if (!entry || typeof entry !== 'object') continue;
      const id = typeof entry.id === 'string' ? entry.id.trim() : '';
      if (!isCustomAcpWorkerRuntime(id)) {
        throw Object.assign(new Error(`Invalid custom ACP worker runtime id: ${String(entry.id)}`), { error_code: 'invalid_acp_worker' });
      }
      if (seen.has(id)) {
        throw Object.assign(new Error(`Duplicate custom ACP worker runtime id: ${id}`), { error_code: 'invalid_acp_worker' });
      }
      const displayName = typeof entry.display_name === 'string' ? entry.display_name.trim() : '';
      const command = typeof entry.command === 'string' ? entry.command.trim() : '';
      if (!displayName || !command) {
        throw Object.assign(new Error(`Custom ACP worker ${id} requires display_name and command`), { error_code: 'invalid_acp_worker' });
      }
      const args = Array.isArray(entry.args) ? entry.args.filter((item): item is string => typeof item === 'string') : [];
      const mode = typeof entry.mode === 'string' && entry.mode.trim() ? entry.mode.trim() : undefined;
      const envKeys = Array.isArray(entry.env_keys)
        ? [...new Set(entry.env_keys.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).map(item => item.trim()))].sort()
        : undefined;
      const env = entry.env && typeof entry.env === 'object' && !Array.isArray(entry.env)
        ? Object.fromEntries(Object.entries(entry.env).filter((pair): pair is [string, string] => typeof pair[0] === 'string' && typeof pair[1] === 'string'))
        : undefined;
      seen.add(id);
      out.push({
        id,
        display_name: displayName,
        command,
        args,
        ...(mode ? { mode } : {}),
        ...(envKeys && envKeys.length > 0 ? { env_keys: envKeys } : {}),
        ...(env && Object.keys(env).length > 0 ? { env } : {}),
      });
    }
    out.sort((left, right) => compareWorkerRuntimes(left.id, right.id));
    return out;
  }
  /** Return the set of configured custom ACP runtime IDs for this node. */
  allowedCustomRuntimeIds(candidate: NodeConfigurationFile = this.value): ReadonlySet<CustomAcpWorkerRuntime> {
    return new Set(this.configuredAcpWorkers(candidate).map(item => item.id));
  }
  /** Resolve launch configurations for all configured custom ACP workers by merging config.yaml and acp-worker-secrets.json. */
  async resolveAcpWorkerLaunchConfigs(candidate: NodeConfigurationFile = this.value): Promise<ResolvedAcpWorkerLaunchConfig[]> {
    const stored = this.configuredAcpWorkers(candidate);
    if (stored.length === 0) return [];
    const secrets = await readAcpWorkerSecrets(this.ownerRoot);
    return stored.map(item => {
      const secretEnv = secrets.workers[item.id] ?? {};
      const mergedEnv: Record<string, string> = {
        ...(item.env ?? {}),
        ...secretEnv,
      };
      return {
        id: item.id,
        display_name: item.display_name,
        command: item.command,
        args: [...item.args],
        ...(item.mode ? { mode: item.mode } : {}),
        env: mergedEnv,
      };
    });
  }
  /** Return normalized enabled worker runtimes for this node (backward-compatible with single worker_runtime). */
  enabledWorkerRuntimes(candidate: NodeConfigurationFile = this.value): WorkerRuntime[] {
    return normalizeNodeWorkerRuntimes(
      candidate.gateway?.worker_runtimes,
      candidate.gateway?.worker_runtime,
      this.allowedCustomRuntimeIds(candidate),
    );
  }
  /** Validate node-scoped runtime and approval settings even when the node has zero Agents. */
  validateNodeSettings(candidate: NodeConfigurationFile = this.value): void {
    const allowedCustom = this.allowedCustomRuntimeIds(candidate);
    normalizeNodeWorkerRuntimes(candidate.gateway?.worker_runtimes, candidate.gateway?.worker_runtime, allowedCustom);
    if (candidate.llm.tool_approval_model) {
      const reviewer = candidate.llm.providers.find(provider =>
        provider.models.some(model => model.name === candidate.llm.tool_approval_model),
      );
      if (!reviewer) {
        throw new Error(`llm.tool_approval_model is not registered: ${candidate.llm.tool_approval_model}`);
      }
    }
  }

  /** Persist validated node-level gateway and approval configuration atomically. */
  persistNodeSettings(next: NodeConfigurationFile): Promise<void> {
    return this.serialize(async () => {
      this.validateNodeSettings(next);
      const preview = await NodeConfiguration.fromValue(this.path, next);
      for (const agent of next.agents) preview.runtime(agent);
      await this.writeFile(next);
      this.agentBase = preview.agentBase;
      Object.assign(this.value, next);
    });
  }

  /** Resolve both the advertised template and new Agent workspaces on this node. */
  defaultWorkspace(agentId: string): string {
    return resolve(this.value.node.workspace_base ?? join(this.ownerRoot, 'workspaces'), agentId);
  }
  /** Resolve the dedicated Agent Home within this connection. */
  agentHome(agentId: string): string {
    return resolve(this.agentBase, agentId);
  }
  /** Resolve the Agent-private skills root (`<nodeDataRoot>/agents/<agentId>/skills`). */
  agentSkillsDir(agentId: string): string {
    return resolve(this.agentHome(agentId), 'skills');
  }
  /** Resolve the node-managed shared ecosystem tools directory (`<nodeDataRoot>/tools`). */
  sharedToolsRoot(): string {
    return resolve(this.ownerRoot, 'tools');
  }
  /** Resolve the node-managed read-only builtin skills root (`<nodeDataRoot>/builtin-skills`). */
  builtinSkillsRoot(): string {
    return resolve(this.ownerRoot, 'builtin-skills');
  }
  current(agentId: string): CanonicalAgentConfiguration | undefined {
    const agent = this.value.agents.find(agent => agent.agent_id === agentId);
    if (!agent) return undefined;
    if (agent.skills_selection_mode !== 'explicit_denylist') {
      throw new Error(`Unmigrated skills_selection_mode (${String(agent.skills_selection_mode)}) for agent ${agent.agent_id}; run refactor-881 one-time migration`);
    }
    return canonicalAgentConfiguration({ ...agent, display_name: agent.title ?? agent.display_name ?? agent.agent_id,
      skills: agent.skills ?? [], skills_selection_mode: 'explicit_denylist', heartbeat_json: agent.heartbeat ? JSON.stringify(agent.heartbeat) : null });
  }
  /** Return the cached node-level approval policy inherited before Agent overrides.
   * Args:
   *   _workspace: Unused legacy parameter kept for caller compatibility.
   * Returns:
   *   A copy of the inherited approval configuration.
   */
  inheritedApproval(_workspace?: string) {
    const key = this.ownerRoot;
    if (!this.policies.has(key)) this.policies.set(key, readApproval(this.ownerRoot));
    return { ...this.policies.get(key)! };
  }
  /** Authoritative node-level independent AI safety review (LLM Gate) status. */
  guardrailStatus(): GuardrailStatus {
    return resolveGuardrailStatus(this.value.llm);
  }

  /** Effective `{ provider, model }` route for node-level LLM Gate reviews, or null when zero APIs exist. */
  effectiveGuardrailReviewer(): { provider: string; model: string } | null {
    return resolveEffectiveGuardrailReviewer(this.value.llm);
  }

  private sharedSkillRoots(personal = false, workMode: 'global' | 'single_thread' = 'global'): NonNullable<AgentConfiguration['skillRoots']> {
    const builtinRoot = this.builtinSkillsRoot();
    return [
      { path: join(homedir(), '.agents', 'skills'), source: 'global', audience: 'shared' },
      ...['.claude', '.codex'].map(dir => ({ path: join(homedir(), dir, 'skills'), source: 'compat' as const, audience: 'shared' as const })),
      { path: join(builtinRoot, 'root'), source: 'builtin', audience: 'root_only' },
      { path: join(builtinRoot, 'shared'), source: 'builtin', audience: 'shared' },
      { path: join(builtinRoot, 'computer'), source: 'builtin', audience: 'computer_use' },
      ...(workMode === 'single_thread' ? [{ path: join(builtinRoot, 'single-thread'), source: 'builtin' as const, audience: 'shared' as const }] : []),
      ...(personal ? [{ path: join(builtinRoot, 'personal'), source: 'builtin' as const, audience: 'root_only' as const }] : []),
    ];
  }
  /** Return configured node-level default permission mode overrides keyed by runtime. */
  runtimeDefaultModes(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(this.value.gateway?.runtime_default_modes ?? {})) {
      if (typeof v === 'string' && v.trim()) out[k] = v.trim();
    }
    return out;
  }
  private resolveDshApproval(
    workspace: string,
    runtimeMode: string | null | undefined,
    legacyApprovalMode: 'cc' | 'codex' | null,
  ) {
    const approval = this.inheritedApproval(workspace);
    const applyMode = (mode: string) => {
      if (mode === 'ask') {
        approval.enabled = false;
        approval.localFullAuto = false;
        return approval;
      }
      if (mode === 'smart') {
        approval.enabled = true;
        approval.rules = 'codex';
        approval.localFullAuto = false;
        return approval;
      }
      if (mode === 'full-auto') {
        approval.enabled = true;
        approval.rules = 'codex';
        approval.localFullAuto = true;
        return approval;
      }
      return undefined;
    };
    if (runtimeMode) {
      const applied = applyMode(runtimeMode);
      if (applied) return applied;
    }
    if (legacyApprovalMode === 'cc') {
      approval.rules = 'cc';
      approval.localFullAuto = false;
      return approval;
    }
    const nodeDefault = this.value.gateway?.runtime_default_modes?.dsh;
    if (typeof nodeDefault === 'string' && nodeDefault) {
      const applied = applyMode(nodeDefault);
      if (applied) return applied;
    }
    if (legacyApprovalMode !== null) {
      approval.rules = legacyApprovalMode;
      approval.localFullAuto = false;
    }
    return approval;
  }
  runtime(agent: LocalAgent | CanonicalAgentConfiguration): AgentConfiguration {
    const canonical = canonicalAgentConfiguration(agent);
    const mainRuntime: MainAgentRuntime = canonical.main_runtime ?? 'dsh';
    const workspace = agent.workspace_root!;
    const agentHome = this.agentHome(agent.agent_id);
    const agentSkillsDir = this.agentSkillsDir(agent.agent_id);
    const sharedToolsRoot = this.sharedToolsRoot();
    const resolvedWorkMode: 'global' | 'single_thread' = (agent.work_mode as AgentConfiguration['mode']) === 'global' ? 'global' : 'single_thread';
    const enabledRuntimes = compatibleWorkerRuntimes(this.enabledWorkerRuntimes(), mainRuntime);
    const effectiveDefaultRuntime = canonical.worker_policy?.default_runtime ?? inheritedWorkerRuntime(enabledRuntimes, mainRuntime);

    if (mainRuntime !== 'dsh') {
      const cliEffort = agent.reasoning_effort?.trim() || undefined;
      const customAcpMeta = isCustomAcpWorkerRuntime(mainRuntime)
        ? this.configuredAcpWorkers().find(item => item.id === mainRuntime)
        : undefined;
      return {
        agentId: agent.agent_id,
        agentHome,
        sharedToolsRoot,
        mainRuntime,
        runtimeMode: canonical.runtime_mode ?? null,
        ...(customAcpMeta ? { mainRuntimeDisplayName: customAcpMeta.display_name } : {}),
        workerRuntime: effectiveDefaultRuntime,
        workerRuntimes: enabledRuntimes,
        executionMode: canonical.execution_mode, workerPolicy: canonical.worker_policy,
        displayName: String(('title' in agent ? agent.title : undefined) ?? agent.display_name ?? agent.agent_id),
        workspace: agent.workspace_root!,
        mode: resolvedWorkMode,
        executionNode: this.value.node.node_id ? { id: this.value.node.node_id, name: this.value.node.node_name } : undefined,
        ...(canonical.personal_agent ? { personal: canonical.personal_agent } : {}),
        revision: agentConfigurationFingerprint({ ...agent, display_name: 'title' in agent ? agent.title : agent.display_name }),
        provider: mainRuntime,
        model: agent.default_model?.trim() || '',
        ...(cliEffort ? { reasoningEffort: cliEffort } : {}),
        modelFallbacks: [],
        features: { dreaming: true, ...canonical.features },
        collaborationScope: canonical.collaboration_scope,
        workflow: { sizeGuideline: String(this.value.agents.find(item => item.agent_id === agent.agent_id)?.workflow_size_guideline ?? 'medium') },
        approval: { ...this.inheritedApproval(workspace), enabled: false },
        guardrailEnabled: this.guardrailStatus().enabled,
        knowledge: { ...normalizeKnowledge(this.value.agents.find(item => item.agent_id === agent.agent_id)?.knowledge, this.value.agents.find(item => item.agent_id === agent.agent_id)?.features ?? agent.features), globalSkillRoot: join(homedir(), '.agents', 'skills') },
        toolAllowlist: agent.tool_allowlist === undefined ? undefined : canonical.tool_allowlist,
        extensions: { global: join(this.ownerRoot, 'plugins', 'plugins.json'), agent: join(agentHome, 'plugins', 'plugins.json') },
        skillSelection: { mode: 'explicit_denylist', names: canonical.skills ?? [] },
        skillRoots: [
          { path: join(agent.workspace_root!, '.agents', 'skills'), source: 'project', audience: 'shared' },
          { path: agentSkillsDir, source: 'agent', audience: 'shared' },
          ...['.claude', '.codex'].map(dir => ({ path: join(agent.workspace_root!, dir, 'skills'), source: 'compat' as const, audience: 'shared' as const })),
          ...this.sharedSkillRoots(Boolean(canonical.personal_agent), resolvedWorkMode),
        ],
      };
    }

    const model = agent.default_model || this.value.llm.default_model;
    const provider = this.value.llm.providers.find(provider => provider.models.some(candidate => candidate.name === model));
    if (!provider) throw new Error(`No configured provider for ${model}`);
    const selected = provider.models.find(candidate => candidate.name === model)!;
    const resolvedReasoning = resolveModelReasoning(selected, provider);
    const effort = agent.reasoning_effort || (resolvedReasoning?.kind === 'selectable' ? resolvedReasoning.default : undefined);
    if (agent.reasoning_effort && resolvedReasoning?.kind === 'fixed') {
      throw new Error(`Model ${model} uses fixed reasoning and does not accept reasoning_effort`);
    }
    if (effort && resolvedReasoning?.kind === 'selectable') {
      const normalized = effort === 'none' ? 'off' : effort;
      const accepts = resolvedReasoning.levels.includes(effort) || resolvedReasoning.levels.includes(normalized);
      if (!accepts) throw new Error(`Unsupported reasoning effort for ${model}`);
    }
    const approval = this.resolveDshApproval(workspace, canonical.runtime_mode, canonical.approval_mode);
    if (this.value.llm.tool_approval_model) {
      const reviewer = this.value.llm.providers.find(provider => provider.models.some(model => model.name === this.value.llm.tool_approval_model));
      if (!reviewer) throw new Error(`llm.tool_approval_model is not registered: ${this.value.llm.tool_approval_model}`);
      approval.reviewer = { provider: effectiveDshProvider(reviewer), model: reviewer.models.find(model => model.name === this.value.llm.tool_approval_model)!.id ?? this.value.llm.tool_approval_model };
    }
    // A missing mode here is a pre-existing local record, not a new Agent: keep
    // reading it as single_thread so an upgrade cannot silently convert it.
    return { agentId: agent.agent_id, agentHome, sharedToolsRoot, mainRuntime: 'dsh', runtimeMode: canonical.runtime_mode ?? null, workerRuntime: effectiveDefaultRuntime, workerRuntimes: enabledRuntimes, executionMode: canonical.execution_mode, workerPolicy: canonical.worker_policy, displayName: String(('title' in agent ? agent.title : undefined) ?? agent.display_name ?? agent.agent_id), workspace: agent.workspace_root!, mode: resolvedWorkMode,
      executionNode: this.value.node.node_id ? { id: this.value.node.node_id, name: this.value.node.node_name } : undefined,
      ...(canonical.personal_agent ? {personal: canonical.personal_agent} : {}),
      revision: agentConfigurationFingerprint({ ...agent, display_name: 'title' in agent ? agent.title : agent.display_name }), provider: effectiveDshProvider(provider), model: selected.id ?? model,
      ...(effort ? { reasoningEffort: effort === 'none' ? 'off' : effort } : {}),
      modelFallbacks: (canonical.model_fallbacks ?? []).map(model => {
        const provider = this.value.llm.providers.find(provider => provider.models.some(candidate => candidate.name === model));
        if (!provider) throw new Error(`No configured provider for fallback ${model}`);
        const selected = provider.models.find(candidate => candidate.name === model)!;
        const effort = defaultReasoning(selected, provider);
        return { provider: effectiveDshProvider(provider), model: selected.id ?? model, ...(effort ? { reasoningEffort: effort === 'none' ? 'off' : effort } : {}) };
      }),
      features: {dreaming:true,...canonical.features}, collaborationScope: canonical.collaboration_scope,
      workflow: {sizeGuideline: String(this.value.agents.find(item=>item.agent_id===agent.agent_id)?.workflow_size_guideline ?? 'medium')},
      approval, guardrailEnabled: true, knowledge: { ...normalizeKnowledge(this.value.agents.find(item => item.agent_id === agent.agent_id)?.knowledge, this.value.agents.find(item => item.agent_id === agent.agent_id)?.features ?? agent.features), globalSkillRoot: join(homedir(), '.agents', 'skills') },
      toolAllowlist: agent.tool_allowlist === undefined ? undefined : canonical.tool_allowlist,
      extensions: { global: join(this.ownerRoot, 'plugins', 'plugins.json'), agent: join(agentHome, 'plugins', 'plugins.json') },
      skillSelection: { mode: 'explicit_denylist', names: canonical.skills ?? [] },
      skillRoots: [
        { path: join(agent.workspace_root!, '.agents', 'skills'), source: 'project', audience: 'shared' },
        { path: agentSkillsDir, source: 'agent', audience: 'shared' },
        ...['.claude', '.codex'].map(dir => ({ path: join(agent.workspace_root!, dir, 'skills'), source: 'compat' as const, audience: 'shared' as const })),
        ...this.sharedSkillRoots(Boolean(canonical.personal_agent), resolvedWorkMode),
      ],
    };
  }
  async resolve(
    candidate: CanonicalAgentConfiguration,
    creating: boolean,
    workerCatalog?: readonly WorkerRuntimeCatalogItem[],
    options?: { confirmExistingWorkspace?: boolean },
  ): Promise<CanonicalAgentConfiguration> {
    if (!candidate.agent_id || !/^[a-zA-Z0-9_.-]+$/.test(candidate.agent_id)) throw new Error('Invalid Agent identity');
    if (!['single_thread', 'global'].includes(candidate.work_mode)) throw new Error('Invalid work mode');
    if (candidate.work_mode === 'single_thread' && candidate.worker_policy !== null) {
      throw Object.assign(new Error('SingleThread agents do not support worker_policy'), { error_code: 'invalid_agent_config' });
    }
    const mainRuntime = candidate.main_runtime ?? 'dsh';
    if (candidate.runtime_mode !== null && candidate.runtime_mode !== undefined) {
      const requestedMode = candidate.runtime_mode;
      if (mainRuntime === 'dsh') {
        if (!['ask', 'smart', 'full-auto'].includes(requestedMode)) {
          throw Object.assign(
            new Error(`Invalid DSH runtime_mode "${requestedMode}"; expected ask, smart, or full-auto`),
            { error_code: 'invalid_runtime_mode' },
          );
        }
      } else {
        const catalogEntry = workerCatalog?.find(item => item.runtime === mainRuntime);
        const supportedModes = catalogEntry?.available_modes?.length
          ? catalogEntry.available_modes.map(m => m.id)
          : mainRuntime === 'claude'
            ? ['default', 'acceptEdits', 'auto', 'bypassPermissions']
            : mainRuntime === 'codex'
              ? ['read-only', 'on-request', 'auto-review', 'workspace-full-auto', 'danger-full-access']
              : undefined;
        if (supportedModes && !supportedModes.includes(requestedMode)) {
          throw Object.assign(
            new Error(`Unsupported runtime_mode "${requestedMode}" for ${mainRuntime}; supported: ${supportedModes.join(', ')}`),
            { error_code: 'unsupported_runtime_mode' },
          );
        }
      }
    }
    const enabledRuntimes = new Set(compatibleWorkerRuntimes(this.enabledWorkerRuntimes(), mainRuntime));
    if (candidate.execution_mode !== 'native' && candidate.worker_policy !== null) {
      if (mainRuntime !== 'dsh' && candidate.worker_policy.allowed_runtimes.includes('dsh')) {
        throw Object.assign(
          new Error('External CLI main agents cannot allow dsh background workers'),
          { error_code: 'unsupported_for_main_runtime' },
        );
      }
      const disallowed = candidate.worker_policy.allowed_runtimes.filter(rt => !enabledRuntimes.has(rt));
      if (disallowed.length > 0) {
        throw Object.assign(
          new Error(`Worker runtime(s) not enabled on this node: ${disallowed.join(', ')}`),
          { error_code: 'invalid_agent_config' },
        );
      }
      const dshModelsByName = new Map(
        this.value.llm.providers.flatMap(provider => provider.models.map(model => [model.name, { provider, model }] as const)),
      );
      const catalogByRuntime = new Map((workerCatalog ?? []).map(item => [item.runtime, item]));
      for (const [runtime, modelPolicy] of Object.entries(candidate.worker_policy.runtime_models ?? {}) as [WorkerRuntime, NonNullable<AgentWorkerPolicy['runtime_models']>[WorkerRuntime]][]) {
        if (!modelPolicy) continue;
        if (runtime === 'dsh') {
          if (modelPolicy.default_model && !dshModelsByName.has(modelPolicy.default_model)) {
            throw Object.assign(new Error(`DSH worker default_model is not registered: ${modelPolicy.default_model}`), { error_code: 'invalid_agent_config' });
          }
          for (const modelId of modelPolicy.allowed_models ?? []) {
            if (!dshModelsByName.has(modelId)) {
              throw Object.assign(new Error(`DSH worker allowed model is not registered: ${modelId}`), { error_code: 'invalid_agent_config' });
            }
          }
          if (modelPolicy.reasoning_effort) {
            const targetDshName = modelPolicy.default_model || candidate.default_model || this.value.llm.default_model;
            const targetModel = dshModelsByName.get(targetDshName);
            const supported = targetModel ? supportedReasoningLevels(targetModel.model, targetModel.provider) : undefined;
            if (supported && !supported.includes(modelPolicy.reasoning_effort)) {
              throw Object.assign(
                new Error(`Unsupported reasoning effort "${modelPolicy.reasoning_effort}" for DSH model ${targetDshName}`),
                { error_code: 'invalid_agent_config' },
              );
            }
          }
        } else if (modelPolicy.reasoning_effort) {
          const entry = catalogByRuntime.get(runtime);
          if (entry && (entry.model_probe_status === 'ready' || entry.model_probe_status === 'cached')) {
            const targetModelId = modelPolicy.default_model || entry.default_model;
            const matched = targetModelId ? entry.models.find(m => m.id === targetModelId) : undefined;
            if (matched?.reasoning_efforts && matched.reasoning_efforts.length > 0 && !matched.reasoning_efforts.includes(modelPolicy.reasoning_effort)) {
              throw Object.assign(
                new Error(`Unsupported reasoning effort "${modelPolicy.reasoning_effort}" for ${runtime} model ${targetModelId}`),
                { error_code: 'invalid_agent_config' },
              );
            }
          }
        }
        if (modelPolicy.allowed_models && modelPolicy.allowed_models.length > 0 && !modelPolicy.default_model) {
          const runtimeDefault = runtime === 'dsh'
            ? (candidate.default_model || this.value.llm.default_model)
            : (catalogByRuntime.get(runtime)?.default_model ?? null);
          if (!runtimeDefault || !modelPolicy.allowed_models.includes(runtimeDefault)) {
            throw Object.assign(
              new Error(`Worker ${runtime} restricts allowed_models without including its default model; specify an explicit default_model inside allowed_models`),
              { error_code: 'invalid_agent_config' },
            );
          }
        }
      }
    }
    if (candidate.runtime_mode !== null && candidate.runtime_mode !== undefined) {
      const requestedMode = candidate.runtime_mode;
      if (mainRuntime === 'dsh') {
        if (!['ask', 'smart', 'full-auto'].includes(requestedMode)) {
          throw Object.assign(
            new Error(`Invalid DSH runtime_mode "${requestedMode}"; expected ask, smart, or full-auto`),
            { error_code: 'invalid_runtime_mode' },
          );
        }
      } else {
        const catalogEntry = workerCatalog?.find(item => item.runtime === mainRuntime);
        const supportedModes = catalogEntry?.available_modes?.length
          ? catalogEntry.available_modes.map(m => m.id)
          : mainRuntime === 'claude'
            ? ['default', 'acceptEdits', 'auto', 'bypassPermissions']
            : mainRuntime === 'codex'
              ? ['read-only', 'on-request', 'auto-review', 'workspace-full-auto', 'danger-full-access']
              : undefined;
        if (supportedModes && !supportedModes.includes(requestedMode)) {
          throw Object.assign(
            new Error(`Unsupported runtime_mode "${requestedMode}" for ${mainRuntime}; supported: ${supportedModes.join(', ')}`),
            { error_code: 'unsupported_runtime_mode' },
          );
        }
      }
    }
    if (mainRuntime !== 'dsh') {
      if ((candidate.model_fallbacks?.length ?? 0) > 0) {
        throw Object.assign(new Error('External CLI main runtimes do not support model_fallbacks'), { error_code: 'unsupported_for_main_runtime' });
      }
      if (candidate.approval_mode !== null && candidate.approval_mode !== undefined) {
        throw Object.assign(new Error('External CLI main runtimes do not support Crewden approval_mode'), { error_code: 'unsupported_for_main_runtime' });
      }
      if (candidate.features?.plugin_management === true) {
        throw Object.assign(new Error('External CLI main runtimes do not support plugin_management'), { error_code: 'unsupported_for_main_runtime' });
      }
      if (candidate.execution_mode !== 'native' && candidate.worker_policy?.allowed_runtimes.includes('dsh')) {
        throw Object.assign(new Error('External CLI main runtimes cannot allow dsh workers in worker_policy'), { error_code: 'unsupported_for_main_runtime' });
      }
      if (isCustomAcpWorkerRuntime(mainRuntime) && !this.configuredAcpWorkers().some(item => item.id === mainRuntime)) {
        throw Object.assign(
          new Error(`Custom ACP main runtime "${mainRuntime}" is not configured on this node`),
          { error_code: 'cli_runtime_unready' },
        );
      }
      const catalogEntry = workerCatalog?.find(item => item.runtime === mainRuntime);
      if (catalogEntry?.ready_for_main !== true) {
        throw Object.assign(
          new Error(`Main runtime "${mainRuntime}" is not ready on this node (${catalogEntry?.unready_reason ?? 'unavailable'})`),
          { error_code: 'cli_runtime_unready' },
        );
      }
      if (candidate.work_mode === 'global' && candidate.execution_mode !== 'native' && !enabledRuntimes.size) {
        throw Object.assign(new Error('Enable a compatible background engine on this node before using Super, or select Native.'), {
          error_code: 'invalid_agent_config',
        });
      }
      if (catalogEntry && (catalogEntry.model_probe_status === 'ready' || catalogEntry.model_probe_status === 'cached')) {
        const selectedModel = candidate.default_model?.trim();
        if (selectedModel && !catalogEntry.models.some(m => m.id === selectedModel)) {
          throw Object.assign(
            new Error(`Model "${selectedModel}" is not in the available model list for ${mainRuntime}`),
            { error_code: 'invalid_agent_config' },
          );
        }
        if (candidate.reasoning_effort) {
          const targetId = selectedModel || catalogEntry.default_model;
          const matched = targetId ? catalogEntry.models.find(m => m.id === targetId) : undefined;
          if (matched?.reasoning_efforts && matched.reasoning_efforts.length > 0 && !matched.reasoning_efforts.includes(candidate.reasoning_effort)) {
            throw Object.assign(
              new Error(`Unsupported reasoning effort "${candidate.reasoning_effort}" for ${mainRuntime} model ${targetId}`),
              { error_code: 'invalid_agent_config' },
            );
          }
        }
      }
    }
    const previous = this.current(candidate.agent_id);
    if (!creating && !previous) throw new Error('Agent does not exist on this node');
    if (previous && JSON.stringify(previous.personal_agent ?? null) !== JSON.stringify(candidate.personal_agent ?? null)) throw new Error('Personal binding is immutable');
    if (candidate.personal_agent && (candidate.personal_agent.ownerId !== this.value.node.user_id || candidate.work_mode !== 'global')) throw new Error('Personal Agent must belong to this node owner and use global mode');
    if (previous && previous.work_mode !== candidate.work_mode) throw new Error('Work mode is immutable');
    const explicitWorkspace = candidate.workspace_root?.trim() || undefined;
    if (explicitWorkspace && !isAbsoluteWorkspacePath(explicitWorkspace, workspacePathPlatformForRuntime(process.platform))) {
      throw Object.assign(
        new Error(`Workspace path must be an absolute path on this node: ${explicitWorkspace}`),
        { error_code: 'workspace_path_invalid' },
      );
    }
    const workspace = explicitWorkspace || previous?.workspace_root || this.defaultWorkspace(candidate.agent_id);
    if (previous?.work_mode === 'global' && !sameCanonicalPath(resolve(workspace), resolve(previous.workspace_root!))) throw new Error('Global Agent workspace is immutable');
    const legacy = this.runtime({...candidate, workspace_root:workspace}).knowledge?.memoryMode === 'legacy';
    const candidateMode = candidate.work_mode === 'global' ? 'global' : 'single_thread';
    const invalid = validateCapabilities(candidate, {features: definitionsForRole(Boolean(candidate.personal_agent), undefined, candidateMode, mainRuntime).filter(feature => feature.key !== 'dreaming' || !legacy)});
    if (invalid.length) throw Object.assign(new Error('Invalid capability dependencies'), {error_code: 'invalid_capability_dependencies', blocks: invalid});
    const hasExplicitWorkspace = Boolean(explicitWorkspace);
    const resolved = { ...candidate, workspace_root: resolve(workspace) };
    this.runtime(resolved);
    // Runtime preparation mounts this directory before the configuration is committed.
    await this.serialize(async()=>{
      const path = resolved.workspace_root;
      if (creating && hasExplicitWorkspace && options?.confirmExistingWorkspace !== undefined) {
        const existingStat = await lstat(path).catch((err: NodeJS.ErrnoException) =>
          err.code === 'ENOENT' ? null : Promise.reject(err),
        );
        if (existingStat) {
          const existingReal = await realpath(path);
          if (!(await lstat(existingReal)).isDirectory()) {
            throw Object.assign(new Error('Workspace target exists but is not a directory.'), {
              error_code: 'workspace_target_not_directory',
            });
          }
          if (options.confirmExistingWorkspace !== true) {
            throw Object.assign(new Error('Workspace target requires confirmation.'), {
              error_code: 'workspace_confirmation_required',
            });
          }
        }
      }
      await mkdir(dirname(path),{recursive:true});
      const created = await mkdir(path).then(()=>true,error=>{
        if (error.code!=='EEXIST') throw error;
        return false;
      });
      const canonical = await realpath(path);
      if (!(await lstat(canonical)).isDirectory()) throw new Error('Workspace must be a directory');
      const identity = created && creating ? await workspaceIdentity(canonical) : undefined;
      this.preparedWorkspaces.set(candidate.agent_id,{path:canonical,created:identity, freshDefault:created && creating && !candidate.workspace_root});
    });
    return resolved;
  }
  persist(candidate: CanonicalAgentConfiguration): Promise<void> {
    return this.serialize(async()=>{ this.runtime(candidate); await this.write(candidate); });
  }
  /** Whether this preparation allocated the requested default directory for the first time. */
  isFreshDefaultWorkspace(agentId: string): boolean {
    return this.preparedWorkspaces.get(agentId)?.freshDefault === true;
  }
  releaseWorkspace(agentId: string): void { this.preparedWorkspaces.delete(agentId); }

  /** Resolve the Agent Home directory that owns this Agent's ROLE.md (independent of shared workspaces). */
  roleHome(agentId: string): Promise<string | null> {
    return this.serialize(async () => {
      const agent = this.value.agents.find(item => item.agent_id === agentId);
      if (!agent || normalizeKnowledge(agent.knowledge).memoryMode === 'legacy') return null;
      return this.agentHome(agentId);
    });
  }

  /** Backward-compatible alias for `roleHome(agentId)`. */
  roleWorkspace(agentId: string): Promise<string | null> {
    return this.roleHome(agentId);
  }

  /** Resolve the Agent Home for an initial role during Agent creation (independent of shared workspaces).
   *
   * Args:
   *   candidate: Resolved creation configuration awaiting persistence.
   * Returns:
   *   Canonical Agent Home directory, or null when role editing is unavailable (legacy memory mode).
   */
  creationRoleHome(candidate: CanonicalAgentConfiguration): Promise<string | null> {
    return this.serialize(async () => {
      if (this.runtime(candidate).knowledge?.memoryMode === 'legacy' || !candidate.workspace_root) return null;
      return this.agentHome(candidate.agent_id);
    });
  }

  /** Backward-compatible alias for `creationRoleHome(candidate)`. */
  creationRoleWorkspace(candidate: CanonicalAgentConfiguration): Promise<string | null> {
    return this.creationRoleHome(candidate);
  }

  /** Offer removal only for directories this node created specifically for this Agent. */
  deletionWorkspace(agentId: string, pending: CanonicalAgentConfiguration[]): Promise<AgentWorkspaceWitness | undefined> {
    return this.serialize(()=>this.exclusiveWorkspace(agentId,pending));
  }

  private async exclusiveWorkspace(agentId:string,pending:CanonicalAgentConfiguration[]):Promise<AgentWorkspaceWitness|undefined> {
    const agent = this.value.agents.find(item=>item.agent_id===agentId);
    const created = agent?.workspace_deletion_identity as AgentWorkspaceWitness | undefined;
    const realWorkspace = agent ? await realpath(agent.workspace_root).catch(()=>undefined) : undefined;
    if (!created || !agent || !created.witness || !realWorkspace || !sameCanonicalPath(realWorkspace, created.path)) return;
    const current = await workspaceIdentity(created.path);
    if (current?.witness!==created.witness) return;
    const other = [...this.value.agents,...pending].filter(item=>item.agent_id!==agentId).map(item=>item.workspace_root);
    other.push(
      ...this.sharedSkillRoots(true, 'single_thread').map(root=>root.path),
      join(this.ownerRoot,'agents'),
      join(this.ownerRoot,'builtin-skills'),
      join(this.ownerRoot,'tools'),
      join(this.ownerRoot,'skills'),
      join(this.ownerRoot,'plugins'),
      join(this.ownerRoot,'plugins.json'),
      this.path,
    );
    for (const [id,value] of this.preparedWorkspaces) if (id!==agentId) other.push(value.path);
    for (const path of other) if (path && overlaps(created.path,await realpath(path).catch(()=>resolve(path)))) return;
    return current;
  }

  /** Detach the verified workspace and dedicated Agent Home while holding configuration ownership, then reclaim outside the queue. */
  async removeAgent(agentId:string,operationId:string,workspace:AgentWorkspaceWitness|undefined,pending:()=>CanonicalAgentConfiguration[]):Promise<void> {
    const stash = workspace && join(dirname(workspace.path),`.nano-delete-${operationId}`);
    const homePath = this.agentHome(agentId);
    const homeStash = join(dirname(homePath), `.nano-delete-home-${operationId}`);
    await this.serialize(async()=>{
      if (workspace && stash) {
        const detached = await workspaceIdentity(stash);
        if (detached?.witness!==workspace.witness && await lstat(stash).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;}))
          throw new Error('Unexpected workspace cleanup directory');
        if (!detached && this.value.agents.some(item=>item.agent_id===agentId)) {
          await renameWithRetry(workspace.path, stash, async () => {
            const current = await this.exclusiveWorkspace(agentId, pending());
            if (current?.path !== workspace.path || current.witness !== workspace.witness)
              throw new Error('Workspace is no longer exclusive');
          });
          if ((await workspaceIdentity(stash))?.witness !== workspace.witness)
            throw new Error('Unexpected workspace cleanup directory');
        }
      }
      // Stash Agent Home before writing config.yaml and even on crash-retry when the config entry is already gone.
      const hasHome = await lstat(homePath).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
      const hasHomeStash = await lstat(homeStash).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
      let renamedHome = false;
      if (hasHome && !hasHomeStash) {
        await renameWithRetry(homePath, homeStash);
        renamedHome = true;
      }
      const agents = this.value.agents.filter(item=>item.agent_id!==agentId);
      const channels = this.value.channels?.filter(channel=>channel.name!==`feishu:${agentId}` && channel.name!==`wechat:${agentId}`);
      if (agents.length===this.value.agents.length && channels?.length===this.value.channels?.length) return;
      try {
        await this.writeFile({...this.value,agents,channels});
        this.value.agents=agents;
        this.value.channels=channels;
      } catch (error) {
        if (renamedHome) await renameWithRetry(homeStash, homePath).catch(() => {});
        throw error;
      }
    });
    if (stash && workspace) {
      const entry = await lstat(stash).catch(error => { if (error.code === 'ENOENT') return; throw error; });
      if (entry) {
        if ((await workspaceIdentity(stash))?.witness !== workspace.witness) throw new Error('Unexpected workspace cleanup directory');
        await rm(stash, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
      }
    }
    await rm(homeStash, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
  }

  /** Stash and recursively remove an isolated directory (such as a retired PA partition home) with Windows NTFS retry. */
  async removeDirectorySafely(dirPath: string, operationId: string, label = 'dir'): Promise<void> {
    const stash = join(dirname(dirPath), `.nano-delete-${label}-${operationId}`);
    const exists = (target: string) =>
      lstat(target).then(
        () => true,
        (error) => {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
          throw error;
        },
      );
    if ((await exists(dirPath)) && !(await exists(stash))) {
      await renameWithRetry(dirPath, stash);
    }
    if (await exists(stash)) {
      await rm(stash, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    }
  }

  /** A persistent version also fences key-only edits and survives node restarts. */
  get modelRevision(): string {
    if (this.value.llm.revision) return this.value.llm.revision;
    const { tool_approval_model: _ignored, ...rest } = this.value.llm;
    return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
  }
  /** Reject removals still referenced by saved Agent or approval configuration. */
  assertModelUpdate(llm: ModelConfiguration, revision: string): void {
    if (revision !== this.modelRevision) throw new ModelSetupError('conflict', 'Model services changed in another page. Review the latest configuration before saving.');
    const names = new Set(llm.providers.flatMap(provider => provider.models.map(model => model.name)));
    const dependencies = this.value.agents.filter(agent => {
      const current = this.current(agent.agent_id)!;
      const dshPolicy = current.execution_mode === 'native' ? undefined : current.worker_policy?.runtime_models?.dsh;
      const dshPolicyModels = [
        ...(dshPolicy?.default_model ? [dshPolicy.default_model] : []),
        ...(dshPolicy?.allowed_models ?? []),
      ];
      if ((current.main_runtime ?? 'dsh') !== 'dsh') {
        return dshPolicyModels.some(name => !names.has(name));
      }
      return [agent.default_model || this.value.llm.default_model, ...(current.model_fallbacks ?? []), ...dshPolicyModels].some(name => !names.has(name));
    }).map(agent => ({agent_id: agent.agent_id, display_name: String(agent.title ?? agent.display_name ?? agent.agent_id)}));
    if (dependencies.length) throw new ModelSetupError('in_use', `Change the model choices of these assistants first: ${dependencies.map(item => item.display_name).join(', ')}`, dependencies);
    const effortUsers = this.value.agents.filter(agent => {
      if (!agent.reasoning_effort || (agent.main_runtime ?? 'dsh') !== 'dsh') return false;
      const name = agent.default_model || this.value.llm.default_model;
      const provider = llm.providers.find(p => p.models.some(m => m.name === name));
      const model = provider?.models.find(m => m.name === name);
      const previous = this.value.llm.providers.flatMap(p => p.models).find(m => m.name === name);
      if (!model || previous === model) return false;
      const levels = supportedReasoningLevels(model, provider);
      if (!levels) return Boolean(previous?.reasoning_efforts);
      const effort = agent.reasoning_effort === 'none' ? 'off' : agent.reasoning_effort;
      return !levels.includes(effort) && !levels.includes(agent.reasoning_effort);
    });
    if (effortUsers.length) {
      throw new ModelSetupError('reasoning_effort_in_use', 'Change the reasoning effort of these assistants before removing this level.',
        effortUsers.map(agent => ({agent_id: agent.agent_id, display_name: String(agent.title ?? agent.display_name ?? agent.agent_id)})));
    }
    if (this.value.llm.tool_approval_model && !names.has(this.value.llm.tool_approval_model)) {
      throw new ModelSetupError('in_use', 'This model is used as the node safety review model. Change the safety review model before removing it.');
    }
  }
  /** Commit a verified model edit in the same queue as Agent writes.
   *
   * Args:
   *   llm: Candidate nonsecret configuration.
   *   revision: Version at which the user's draft was opened.
   *   effect: Runtime apply/rollback owned by ModelSetup, after the final reference check.
   */
  persistModels(llm: ModelConfiguration, revision = this.modelRevision, effect?: {apply(): Promise<void>; rollback(): Promise<void>}): Promise<void> {
    const task = this.persistence.then(async () => {
      this.assertModelUpdate(llm, revision);
      // Preserve authoritative tool_approval_model from the serialized queue when still registered;
      // clear it automatically when removing the very last LLM API on the computer.
      const nextRevision = randomUUID();
      const next: ModelConfiguration = { ...llm, revision: nextRevision };
      const nextModelNames = new Set(llm.providers.flatMap(provider => provider.models.map(model => model.name)));
      if (this.value.llm.tool_approval_model && nextModelNames.has(this.value.llm.tool_approval_model)) {
        next.tool_approval_model = this.value.llm.tool_approval_model;
      } else {
        delete next.tool_approval_model;
      }
      try {
        await effect?.apply();
        await this.writeFile({ ...this.value, llm: next });
        this.value.llm = next;
        this.onModelsChanged?.(nextRevision);
      } catch (error) {
        await effect?.rollback();
        throw error;
      }
    });
    this.persistence = task.catch(() => {});
    return task;
  }
  /** Validate and atomically persist online node runtime settings (worker_runtimes, tool_approval_model, and/or runtime_default_modes) on the shared write queue. */
  persistRuntimeSettings(
    patch: {
      worker_runtimes?: readonly WorkerRuntime[];
      tool_approval_model?: string | null;
      runtime_default_modes?: Record<string, string | null>;
    },
    workerCatalog?: readonly WorkerRuntimeCatalogItem[],
  ): Promise<{
    workerRuntimes: WorkerRuntime[];
    workerRuntimesChanged: boolean;
    newlyEnabledRuntimes: WorkerRuntime[];
    approvalModel: string | null;
    approvalModelChanged: boolean;
    approvalReviewer: { provider: string; model: string } | null;
    runtimeDefaultModes: Record<string, string>;
    runtimeDefaultModesChanged: boolean;
    changedDefaultModeRuntimes: WorkerRuntime[];
  }> {
    const task = this.persistence.then(async () => {
      const prevRuntimes = this.enabledWorkerRuntimes();
      let nextRuntimes = prevRuntimes;
      if (patch.worker_runtimes !== undefined) {
        try {
          nextRuntimes = normalizeNodeWorkerRuntimes(patch.worker_runtimes, undefined, this.allowedCustomRuntimeIds());
        } catch (error) {
          throw Object.assign(
            new Error(error instanceof Error ? error.message : 'Invalid worker_runtimes'),
            { error_code: 'invalid_worker_runtimes' },
          );
        }
      }

      const prevApproval = this.value.llm.tool_approval_model ?? null;
      let nextApproval = prevApproval;
      if (patch.tool_approval_model !== undefined) {
        const trimmed = patch.tool_approval_model === null ? null : patch.tool_approval_model.trim() || null;
        if (trimmed !== null) {
          const exists = this.value.llm.providers.some(provider =>
            provider.models.some(model => model.name === trimmed),
          );
          if (!exists) {
            throw Object.assign(
              new Error(`llm.tool_approval_model is not registered: ${trimmed}`),
              { error_code: 'unregistered_approval_model' },
            );
          }
        }
        nextApproval = trimmed;
      }

      const prevDefaultModes: Record<string, string> = this.runtimeDefaultModes();
      const nextDefaultModes: Record<string, string> = { ...prevDefaultModes };
      const changedDefaultModeRuntimes: WorkerRuntime[] = [];
      let nextAcpWorkers = this.value.gateway?.acp_workers ? this.value.gateway.acp_workers.map(w => ({ ...w })) : undefined;
      if (patch.runtime_default_modes !== undefined) {
        let normalizedPatch: Partial<Record<WorkerRuntime, string | null>>;
        try {
          normalizedPatch = normalizeRuntimeDefaultModes(patch.runtime_default_modes);
        } catch (error) {
          throw Object.assign(
            new Error(error instanceof Error ? error.message : 'Invalid runtime_default_modes'),
            { error_code: 'invalid_runtime_mode' },
          );
        }
        for (const [rt, mode] of Object.entries(normalizedPatch) as [WorkerRuntime, string | null][]) {
          if (mode !== null) {
            if (rt === 'dsh') {
              if (!['ask', 'smart', 'full-auto'].includes(mode)) {
                throw Object.assign(
                  new Error(`Invalid DSH default mode "${mode}"`),
                  { error_code: 'invalid_runtime_mode' },
                );
              }
            } else {
              const entry = workerCatalog?.find(item => item.runtime === rt);
              const supported = entry?.available_modes?.length
                ? entry.available_modes.map(m => m.id)
                : rt === 'claude'
                  ? ['default', 'acceptEdits', 'auto', 'bypassPermissions']
                  : rt === 'codex'
                    ? ['read-only', 'on-request', 'auto-review', 'workspace-full-auto', 'danger-full-access']
                    : undefined;
              if (supported && !supported.includes(mode)) {
                throw Object.assign(
                  new Error(`Unsupported default mode "${mode}" for ${rt}`),
                  { error_code: 'unsupported_runtime_mode' },
                );
              }
            }
          }
          const prevVal = prevDefaultModes[rt] ?? null;
          if (mode === null) {
            delete nextDefaultModes[rt];
          } else {
            nextDefaultModes[rt] = mode;
          }
          if (prevVal !== (nextDefaultModes[rt] ?? null)) {
            changedDefaultModeRuntimes.push(rt);
          }
          if (isCustomAcpWorkerRuntime(rt) && nextAcpWorkers) {
            const matched = nextAcpWorkers.find(item => item.id === rt);
            if (matched) {
              if (mode) matched.mode = mode;
              else delete matched.mode;
            }
          }
        }
      }

      const prevSet = new Set(prevRuntimes);
      const workerRuntimesChanged =
        nextRuntimes.length !== prevRuntimes.length ||
        nextRuntimes.some((rt, idx) => rt !== prevRuntimes[idx]);
      const newlyEnabledRuntimes = nextRuntimes.filter(rt => !prevSet.has(rt));
      const approvalModelChanged = nextApproval !== prevApproval;
      const runtimeDefaultModesChanged = changedDefaultModeRuntimes.length > 0;

      const nextLlm: ModelConfiguration = { ...this.value.llm };
      if (nextApproval) nextLlm.tool_approval_model = nextApproval;
      else delete nextLlm.tool_approval_model;

      const nextGateway = {
        ...(this.value.gateway ?? {}),
        worker_runtimes: nextRuntimes,
        worker_runtime: nextRuntimes[0],
        ...(Object.keys(nextDefaultModes).length > 0 ? { runtime_default_modes: nextDefaultModes } : {}),
        ...(nextAcpWorkers ? { acp_workers: nextAcpWorkers } : {}),
      };
      if (Object.keys(nextDefaultModes).length === 0) {
        delete (nextGateway as Record<string, unknown>).runtime_default_modes;
      }

      const nextValue: NodeConfigurationFile = {
        ...this.value,
        llm: nextLlm,
        gateway: nextGateway,
      };
      this.validateNodeSettings(nextValue);

      if (workerRuntimesChanged || approvalModelChanged || runtimeDefaultModesChanged) {
        await this.writeFile(nextValue);
        this.value.llm = nextLlm;
        this.value.gateway = nextGateway;
      }

      let approvalReviewer: { provider: string; model: string } | null = null;
      if (nextApproval) {
        const provider = this.value.llm.providers.find(p => p.models.some(m => m.name === nextApproval));
        const matched = provider?.models.find(m => m.name === nextApproval);
        if (provider && matched) {
          approvalReviewer = { provider: effectiveDshProvider(provider), model: matched.id ?? matched.name };
        }
      }

      return {
        workerRuntimes: nextRuntimes,
        workerRuntimesChanged,
        newlyEnabledRuntimes,
        approvalModel: nextApproval,
        approvalModelChanged,
        approvalReviewer,
        runtimeDefaultModes: nextDefaultModes,
        runtimeDefaultModesChanged,
        changedDefaultModeRuntimes,
      };
    });
    this.persistence = task.then(() => {}, () => {});
    return task;
  }

  /** Validate and atomically create or update one custom ACP worker along with its 0600 secrets file. */
  upsertAcpWorker(
    runtimeId: string,
    input: CustomAcpWorkerUpsertInput,
  ): Promise<{
    runtimeId: CustomAcpWorkerRuntime;
    workerRuntimes: WorkerRuntime[];
    workerRuntimesChanged: boolean;
    launchConfig: ResolvedAcpWorkerLaunchConfig;
  }> {
    const task = this.persistence.then(async () => {
      let normalized: ReturnType<typeof normalizeCustomAcpWorkerUpsert>;
      try {
        normalized = normalizeCustomAcpWorkerUpsert(runtimeId, input);
      } catch (error) {
        throw Object.assign(
          new Error(error instanceof Error ? error.message : 'Invalid custom ACP worker configuration'),
          { error_code: 'invalid_acp_worker' },
        );
      }
      const id = normalized.runtimeId;
      const body = normalized.input;
      const existingWorkers = this.configuredAcpWorkers();
      const existing = existingWorkers.find(item => item.id === id);
      const isCreate = !existing;
      const prevRuntimes = this.enabledWorkerRuntimes();

      const prevSecrets = await readAcpWorkerSecrets(this.ownerRoot);
      const nextSecrets: AcpWorkerSecretsFile = {
        version: 1,
        workers: { ...prevSecrets.workers },
      };
      const workerSecrets: Record<string, string> = { ...(prevSecrets.workers[id] ?? {}) };
      const remainingYamlEnv: Record<string, string> = { ...(existing?.env ?? {}) };

      for (const update of body.env_updates ?? []) {
        if (update.value === null) {
          delete workerSecrets[update.key];
          delete remainingYamlEnv[update.key];
        } else {
          workerSecrets[update.key] = update.value;
          delete remainingYamlEnv[update.key];
        }
      }
      if (Object.keys(workerSecrets).length > 0) {
        nextSecrets.workers[id] = workerSecrets;
      } else {
        delete nextSecrets.workers[id];
      }

      const mergedEnv: Record<string, string> = {
        ...remainingYamlEnv,
        ...workerSecrets,
      };
      const envKeys = Object.keys(mergedEnv).sort();
      const storedEntry: StoredAcpWorkerConfig = {
        id,
        display_name: body.display_name,
        command: body.command,
        args: [...body.args],
        ...(body.mode ? { mode: body.mode } : {}),
        ...(envKeys.length > 0 ? { env_keys: envKeys } : {}),
        ...(Object.keys(remainingYamlEnv).length > 0 ? { env: remainingYamlEnv } : {}),
      };

      const nextAcpWorkers = existingWorkers
        .filter(item => item.id !== id)
        .concat(storedEntry)
        .sort((left, right) => compareWorkerRuntimes(left.id, right.id));
      const allowedCustom = new Set(nextAcpWorkers.map(item => item.id));

      let desiredRuntimes: WorkerRuntime[] = [...prevRuntimes];
      const shouldEnable = body.enable !== undefined ? body.enable : isCreate ? true : prevRuntimes.includes(id);
      if (shouldEnable && !desiredRuntimes.includes(id)) {
        desiredRuntimes.push(id);
      } else if (!shouldEnable && desiredRuntimes.includes(id)) {
        desiredRuntimes = desiredRuntimes.filter(rt => rt !== id);
      }
      let nextRuntimes: WorkerRuntime[];
      try {
        nextRuntimes = normalizeNodeWorkerRuntimes(desiredRuntimes, undefined, allowedCustom);
      } catch (error) {
        throw Object.assign(
          new Error(error instanceof Error ? error.message : 'At least one worker runtime must remain enabled'),
          { error_code: 'invalid_worker_runtimes' },
        );
      }

      const workerRuntimesChanged =
        nextRuntimes.length !== prevRuntimes.length ||
        nextRuntimes.some((rt, idx) => rt !== prevRuntimes[idx]);

      const nextDefaultModes: Record<string, string> = {
        ...this.runtimeDefaultModes(),
      };
      if (body.mode) {
        nextDefaultModes[id] = body.mode;
      } else {
        delete nextDefaultModes[id];
      }
      const nextGateway = {
        ...(this.value.gateway ?? {}),
        acp_workers: nextAcpWorkers,
        worker_runtimes: nextRuntimes,
        worker_runtime: nextRuntimes[0],
        ...(Object.keys(nextDefaultModes).length > 0
          ? { runtime_default_modes: nextDefaultModes }
          : { runtime_default_modes: undefined }),
      };
      if (Object.keys(nextDefaultModes).length === 0) {
        delete nextGateway.runtime_default_modes;
      }
      const nextValue: NodeConfigurationFile = {
        ...this.value,
        gateway: nextGateway,
      };
      this.validateNodeSettings(nextValue);

      const secretsChanged = JSON.stringify(prevSecrets.workers) !== JSON.stringify(nextSecrets.workers);
      if (secretsChanged) {
        await writeAcpWorkerSecrets(this.ownerRoot, nextSecrets);
      }
      try {
        await this.writeFile(nextValue);
      } catch (error) {
        if (secretsChanged) {
          await writeAcpWorkerSecrets(this.ownerRoot, prevSecrets).catch(() => {});
        }
        throw error;
      }
      this.value.gateway = nextGateway;

      return {
        runtimeId: id,
        workerRuntimes: nextRuntimes,
        workerRuntimesChanged,
        launchConfig: {
          id,
          display_name: storedEntry.display_name,
          command: storedEntry.command,
          args: [...storedEntry.args],
          ...(storedEntry.mode ? { mode: storedEntry.mode } : {}),
          env: mergedEnv,
        },
      };
    });
    this.persistence = task.then(() => {}, () => {});
    return task;
  }

  /** Atomically delete one custom ACP worker and its secret entries while guarding non-empty worker_runtimes. */
  deleteAcpWorker(runtimeId: string): Promise<{
    runtimeId: CustomAcpWorkerRuntime;
    workerRuntimes: WorkerRuntime[];
    workerRuntimesChanged: boolean;
  }> {
    const task = this.persistence.then(async () => {
      const trimmed = typeof runtimeId === 'string' ? runtimeId.trim() : '';
      if (!isCustomAcpWorkerRuntime(trimmed)) {
        throw Object.assign(new Error(`Invalid custom ACP worker runtime id: ${runtimeId}`), {
          error_code: 'invalid_acp_worker',
        });
      }
      const existingWorkers = this.configuredAcpWorkers();
      if (!existingWorkers.some(item => item.id === trimmed)) {
        throw Object.assign(new Error(`Custom ACP worker not found: ${trimmed}`), {
          error_code: 'acp_worker_not_found',
        });
      }
      const referencingMainAgents = this.value.agents
        .filter(agent => (agent.main_runtime ?? 'dsh') === trimmed)
        .map(agent => String(('display_name' in agent && agent.display_name) || ('title' in agent && agent.title) || agent.agent_id));
      if (referencingMainAgents.length > 0) {
        throw Object.assign(
          new Error(
            `Cannot delete custom ACP engine "${trimmed}" because it is used as main_runtime by: ${referencingMainAgents.join(', ')}. Switch those assistants to another main runtime first.`,
          ),
          { error_code: 'acp_worker_in_use_by_main_agent' },
        );
      }
      const prevRuntimes = this.enabledWorkerRuntimes();
      const remainingRuntimes = prevRuntimes.filter(rt => rt !== trimmed);
      if (remainingRuntimes.length === 0) {
        throw Object.assign(
          new Error('Cannot delete the only enabled worker runtime on this node; enable another runtime first.'),
          { error_code: 'cannot_delete_last_enabled_runtime' },
        );
      }
      const nextAcpWorkers = existingWorkers.filter(item => item.id !== trimmed);
      const allowedCustom = new Set(nextAcpWorkers.map(item => item.id));
      const nextRuntimes = normalizeNodeWorkerRuntimes(remainingRuntimes, undefined, allowedCustom);
      const workerRuntimesChanged =
        nextRuntimes.length !== prevRuntimes.length ||
        nextRuntimes.some((rt, idx) => rt !== prevRuntimes[idx]);

      const nextGateway: NonNullable<NodeConfigurationFile['gateway']> = {
        ...(this.value.gateway ?? {}),
        worker_runtimes: nextRuntimes,
        worker_runtime: nextRuntimes[0],
      };
      if (nextAcpWorkers.length > 0) {
        nextGateway.acp_workers = nextAcpWorkers;
      } else {
        delete nextGateway.acp_workers;
      }
      const nextValue: NodeConfigurationFile = {
        ...this.value,
        gateway: nextGateway,
      };
      this.validateNodeSettings(nextValue);

      await this.writeFile(nextValue);
      this.value.gateway = nextGateway;

      const prevSecrets = await readAcpWorkerSecrets(this.ownerRoot);
      if (Object.prototype.hasOwnProperty.call(prevSecrets.workers, trimmed)) {
        const nextSecrets: AcpWorkerSecretsFile = {
          version: 1,
          workers: { ...prevSecrets.workers },
        };
        delete nextSecrets.workers[trimmed];
        await writeAcpWorkerSecrets(this.ownerRoot, nextSecrets);
      }

      return {
        runtimeId: trimmed,
        workerRuntimes: nextRuntimes,
        workerRuntimesChanged,
      };
    });
    this.persistence = task.then(() => {}, () => {});
    return task;
  }
  async setWorkflowGuideline(agentId: string, guideline: string): Promise<AgentConfiguration> {
    if (!['unrestricted', 'small', 'medium', 'large'].includes(guideline)) throw new Error('Invalid Workflow size guideline');
    const task = this.persistence.then(async () => {
      const agent = this.value.agents.find(item => item.agent_id === agentId);
      if (!agent) throw new Error('Unknown Agent');
      await this.write(this.current(agentId)!, {workflow_size_guideline: guideline});
    });
    this.persistence = task.catch(() => {}); await task;
    return this.runtime(this.value.agents.find(item => item.agent_id === agentId)!);
  }
  /** Persist file-owned `knowledge` settings onto an existing local Agent on the shared write queue. */
  async setAgentKnowledge(agentId: string, customKnowledge: unknown): Promise<AgentConfiguration | null> {
    let found = false;
    const task = this.persistence.then(async () => {
      const agent = this.value.agents.find(item => item.agent_id === agentId);
      if (!agent) return;
      found = true;
      const normalized = normalizeKnowledge(customKnowledge, agent.features);
      await this.write(this.current(agentId)!, { knowledge: normalized });
    });
    this.persistence = task.catch(() => {});
    await task;
    if (!found) return null;
    const updated = this.value.agents.find(item => item.agent_id === agentId);
    return updated ? this.runtime(updated) : null;
  }
  private async write(candidate: CanonicalAgentConfiguration, local: Record<string, unknown> = {}): Promise<void> {
    const previous = this.value.agents.find(agent => agent.agent_id === candidate.agent_id);
    const agent: LocalAgent = { ...previous, ...candidate, ...local, work_mode: candidate.work_mode as LocalAgent['work_mode'],
      skills: candidate.skills ?? [], skills_selection_mode: 'explicit_denylist',
      workspace_root: candidate.workspace_root!, title: candidate.display_name, default_model: candidate.default_model ?? undefined,
      reasoning_effort: candidate.reasoning_effort ?? undefined,
      runtime_mode: candidate.runtime_mode ?? undefined,
      worker_policy: candidate.worker_policy ?? undefined,
      heartbeat: candidate.heartbeat_json ? JSON.parse(candidate.heartbeat_json) as Record<string, unknown> : undefined };
    delete agent.heartbeat_json;
    if (candidate.worker_policy === null) delete agent.worker_policy;
    if (candidate.runtime_mode === null) delete agent.runtime_mode;
    else delete agent.approval_mode;
    const created = this.preparedWorkspaces.get(agent.agent_id)?.created;
    if (created) agent.workspace_deletion_identity=created;
    else if (previous?.workspace_root!==agent.workspace_root) delete agent.workspace_deletion_identity;
    const agents = this.value.agents.filter(item => item.agent_id !== candidate.agent_id).concat(agent);
    await mkdir(agent.workspace_root, { recursive: true });
    await mkdir(this.agentSkillsDir(agent.agent_id), { recursive: true });
    await this.writeFile({ ...this.value, agents });
    this.value.agents = agents;
  }
  private async writeFile(value: NodeConfigurationFile): Promise<void> {
    await atomicPrivate(this.path, dump(value, { noRefs: true }));
  }
}


async function workspaceIdentity(path:string):Promise<AgentWorkspaceWitness|undefined> {
  const entry=await lstat(path,{bigint:true}).catch(error=>{if(error.code==='ENOENT')return undefined;throw error;});
  const real = entry?.isDirectory() ? await realpath(path).catch(()=>undefined) : undefined;
  if (!entry?.isDirectory() || !real || !sameCanonicalPath(real, path)) return;
  return {path,witness:`${entry.dev}:${entry.ino}:${entry.birthtimeNs}`};
}

function overlaps(a:string,b:string):boolean {
  const contains = (root:string,path:string) => {
    const difference=relative(root,path);
    return difference==='' || !isAbsolute(difference) && difference!=='..' && !difference.startsWith(`..${sep}`);
  };
  return contains(a,b)||contains(b,a);
}

async function canonicalPath(target: string): Promise<string> {
  let current = resolve(target);
  const tail: string[] = [];
  for (;;) {
    try {
      const real = await realpath(current);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(target);
      tail.push(basename(current));
      current = parent;
    }
  }
}
