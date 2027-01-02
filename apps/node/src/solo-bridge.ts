import { markSyncedDeepSeek } from '@nano/dsh-integration/client';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { dump, load } from 'js-yaml';
import {
  buildIsolatedGitEnv,
  privateGitConfigArgs,
  resolvePrivateGitBinary,
} from '@nano/cli-runtime';
import { isCollaborationScope, parseAgentConfigurationFields } from '@nano/product-contracts';
import {
  definitionsForRole,
  effectiveCapabilityFeatures,
  featureClosure,
  sanitizeStaticToolAllowlist,
  validateCapabilities,
  singleThreadCreationEnabled,
} from '@nano/product-contracts/capabilities';
import { canonicalAgentConfiguration } from '@nano/product-contracts/configuration';
import type {
  LocalAdminInput,
  LocalAdminOutput,
} from '@nano/product-contracts/desktop-local-wire';
import { normalizeKnowledge } from '@nano/product-contracts/knowledge';
import {
  isCustomAcpWorkerRuntime,
  isExternalCliMainRuntime,
  normalizeAgentWorkerPolicy,
  normalizeNodeWorkerRuntimes,
  type AgentWorkerPolicy,
  type CustomAcpWorkerRuntime,
  type WorkerRuntime,
} from '@nano/product-contracts/worker-runtimes';
import { NodeConfiguration } from './configuration.js';
import { atomicPrivate, gatewayState, processBirth } from './lifecycle.js';
import {
  desktopActiveFilePath,
  requestBridgeImportModels,
  requestBridgeSyncAgentKnowledge,
  upsertLocalNodeAcpWorker,
} from './local-admin.js';
import { applyTeamWorkerRuntimesViaBridge } from './local-admin-bridge.js';
import { connectionConfigPathForOrigin, LocalAdminHttpError } from './local-connection.js';
import type { ModelConfiguration, ModelDefinition, ModelProtocol, ModelProvider } from './model-types.js';
import { isPathWithinRoot } from './platform-io.js';
import { DEEPSEEK_OFFICIAL, effectiveDshProvider, isLegacyNativeProbe, providerProfiles } from './providers.js';
import type { RuntimePartitions } from './runtime-partitions.js';

export type DshCredentialRecord =
  | { kind: 'api-key'; key?: string; env?: Record<string, string> }
  | { kind: 'grant'; payload: unknown };

export interface SoloBridgeAdminOptions {
  origin: string;
  ownerId?: string;
  configPath?: string;
}

const LLM_CREDENTIAL_PREFIX = 'llm-pi-ai/';
const LOCAL_PROXY_PLACEHOLDER_KEY = 'nano-local-proxy';
const ROLE_LIMIT = 2000;
const ROLE_PLACEHOLDER =
  '# Role agreement pending\n\nActively ask the user to clarify your long-term responsibilities, goals and any relevant division of work. Keep asking at suitable interactions until the user confirms the wording.\n';
const MEMORY_INDEX_FILENAME = '_index.md';
const PROACTIVITY_SIGNALS_REL = 'knowledge/proactivity-signals.md';
const EXPERT_MEMORY_TOP_DIRS = ['entities', 'knowledge', 'projects', 'work-history'] as const;
const EXPERT_CATALOG_SECTIONS = [
  { dir: 'entities', title: 'Entities' },
  { dir: 'knowledge', title: 'Knowledge' },
  { dir: 'projects', title: 'Projects' },
] as const;
const DEFAULT_MEMORY_SEED_LINES = new Set([
  'Domain knowledge, environments, collaboration by audience, and verified work experience. No requester is implicitly the owner.',
  'Durable understanding of the owner, their relationships, preferences and workstreams.',
  '暂无已确认的主动性偏好。',
  '暂无已整理的长期记忆。',
  'No topics saved yet.',
]);

function resolveSoloConfigPath(teamConfigPath: string, explicitTeamConfig?: string): string {
  // A taken-over team's config can be on a different drive from the current Solo workspace.
  if (explicitTeamConfig && !(process.env.CREWDEN_DESKTOP_MANAGED === '1' && process.env.NANO_INSTALL_ROOT)) {
    const resolvedTeam = resolve(explicitTeamConfig);
    const parentConnections = dirname(dirname(resolvedTeam));
    if (basename(parentConnections) === 'connections') {
      return join(parentConnections, 'solo-local', 'config.yaml');
    }
  }
  const root = resolve(
    process.env.NANO_INSTALL_ROOT ??
      process.env.NANO_OWNER_CONFIG_ROOT ??
      (basename(dirname(dirname(teamConfigPath))) === 'connections'
        ? dirname(dirname(dirname(teamConfigPath)))
        : join(homedir(), '.nanoassistant')),
  );
  return resolve(join(root, 'connections', 'solo-local', 'config.yaml'));
}

function resolveEffectiveOwnerRoot(config: NodeConfiguration): string {
  const explicit =
    config.value.gateway?.environment?.NANO_OWNER_CONFIG_ROOT ?? process.env.NANO_OWNER_CONFIG_ROOT;
  if (explicit) return resolve(explicit);
  if (process.env.NANO_INSTALL_ROOT) return resolve(process.env.NANO_INSTALL_ROOT);
  return resolve(config.ownerRoot);
}

function resolveSoloAgentHome(soloConfig: NodeConfiguration, agentId: string): string {
  const primary = join(resolveEffectiveOwnerRoot(soloConfig), 'agents', agentId);
  if (existsSync(primary)) return primary;
  const connectionsDir = dirname(dirname(soloConfig.path));
  if (basename(connectionsDir) === 'connections') {
    const installRootFallback = join(dirname(connectionsDir), 'agents', agentId);
    if (existsSync(installRootFallback)) return installRootFallback;
  }
  return primary;
}

function dshHomeForConfig(configPath: string, nodeId: string): string {
  return join(dirname(configPath), '.dsh-runtime', nodeId);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseStoredCredentialRecord(raw: unknown): DshCredentialRecord | null {
  if (!isRecord(raw)) return null;
  if (raw.kind === 'api-key') {
    const key = typeof raw.key === 'string' && raw.key.length > 0 ? raw.key : undefined;
    const env = isRecord(raw.env)
      ? Object.fromEntries(
          Object.entries(raw.env).filter(
            (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0,
          ),
        )
      : undefined;
    if (!key && (!env || Object.keys(env).length === 0)) return null;
    return {
      kind: 'api-key',
      ...(key ? { key } : {}),
      ...(env && Object.keys(env).length > 0 ? { env } : {}),
    };
  }
  if (raw.kind === 'grant' && 'payload' in raw) {
    return { kind: 'grant', payload: raw.payload };
  }
  return null;
}

/** Read only configured model credentials, keyed by their DSH routes. */
export async function readDshCredentialsRecords(
  credentialsPath: string,
  providers?: readonly ModelProvider[],
): Promise<Record<string, DshCredentialRecord>> {
  let rawText = '';
  try {
    rawText = await readFile(credentialsPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  if (!rawText.trim()) return {};
  const parsed = load(rawText);
  if (!isRecord(parsed)) return {};
  const records = isRecord(parsed.records) ? parsed.records : {};
  const out: Record<string, DshCredentialRecord> = {};
  for (const [fullKey, entry] of Object.entries(records)) {
    if (!fullKey.startsWith(LLM_CREDENTIAL_PREFIX)) continue;
    const providerName = fullKey.slice(LLM_CREDENTIAL_PREFIX.length);
    if (!providerName || providerName === DEEPSEEK_OFFICIAL) continue;
    const record = parseStoredCredentialRecord(entry);
    if (record) out[providerName] = record;
  }
  const ref = isRecord(parsed.refs) ? parsed.refs.DEEPSEEK_API_KEY : undefined;
  if (typeof ref === 'string' && ref) out[DEEPSEEK_OFFICIAL] = { kind: 'api-key', key: ref };
  if (!providers) return out;

  const configured: Record<string, DshCredentialRecord> = {};
  for (const provider of providers) {
    const route = effectiveDshProvider(provider);
    const record = out[route] ?? out[provider.name];
    if (!record) continue;
    if (route === DEEPSEEK_OFFICIAL) {
      // A legacy API key can bridge an absent file ref. Environment references never follow it.
      if (record.kind === 'api-key' && record.key) configured[route] = { kind: 'api-key', key: record.key };
    } else {
      configured[route] = record;
    }
  }
  return configured;
}

/** Atomically merge bare-provider LLM credential records into a `0o600` DSH `.credentials.yaml` document. */
export async function mergeWriteDshCredentialsRecords(
  credentialsPath: string,
  updates: Readonly<Record<string, DshCredentialRecord | null | undefined>>,
  providers: readonly ModelProvider[] = [],
): Promise<void> {
  let existingDoc: Record<string, unknown> = {};
  try {
    const raw = await readFile(credentialsPath, 'utf8');
    const loaded = raw.trim() ? load(raw) : {};
    if (isRecord(loaded)) existingDoc = loaded;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const records: Record<string, unknown> = isRecord(existingDoc.records)
    ? { ...existingDoc.records }
    : {};
  const refs = isRecord(existingDoc.refs) ? { ...existingDoc.refs } : {};
  for (const [providerName, record] of Object.entries(updates)) {
    if (!record || !providerName || providerName.startsWith('__')) continue;
    if (providerName === DEEPSEEK_OFFICIAL) {
      if (record.kind !== 'api-key' || !record.key) continue;
      refs.DEEPSEEK_API_KEY = record.key;
      if (providers.some(p => p.name === 'deepseek' && effectiveDshProvider(p) === DEEPSEEK_OFFICIAL)) {
        records[`${LLM_CREDENTIAL_PREFIX}deepseek`] = { kind: 'api-key', key: record.key };
      }
    } else {
      records[`${LLM_CREDENTIAL_PREFIX}${providerName}`] = record;
    }
  }
  const nextDoc: Record<string, unknown> = {
    version: 1,
    ...(Object.keys(refs).length > 0 ? { refs } : {}),
    records,
  };
  await atomicPrivate(credentialsPath, dump(nextDoc, { noRefs: true }));
}

function normalizeBaseUrl(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  return trimmed.replace(/\/+$/, '');
}

function effectiveProviderProtocol(provider: Pick<ModelProvider, 'name' | 'native' | 'protocol'>): string {
  if (provider.protocol) return provider.protocol;
  if (!provider.native) {
    return provider.name === 'anthropic' ? 'anthropic-messages' : 'openai-completions';
  }
  return '';
}

function isLoopbackBaseUrl(raw: string | undefined): boolean {
  if (!raw?.trim()) return false;
  try {
    const parsed = new URL(raw.trim());
    return ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isSameCustomService(left: ModelProvider, right: ModelProvider): boolean {
  if (Boolean(left.native) || Boolean(right.native)) return false;
  return (
    normalizeBaseUrl(left.base_url) === normalizeBaseUrl(right.base_url) &&
    effectiveProviderProtocol(left) === effectiveProviderProtocol(right) &&
    (left.display_name ?? '').trim() === (right.display_name ?? '').trim()
  );
}

export function findMatchingTeamProvider(
  soloProvider: ModelProvider,
  teamProviders: readonly ModelProvider[],
): ModelProvider | undefined {
  if (soloProvider.native) {
    const route = effectiveDshProvider(soloProvider);
    return teamProviders.find(candidate => candidate.native && effectiveDshProvider(candidate) === route &&
      (route === DEEPSEEK_OFFICIAL || normalizeBaseUrl(candidate.base_url) === normalizeBaseUrl(soloProvider.base_url)));
  }
  return (
    teamProviders.find(candidate => !candidate.native && candidate.name === soloProvider.name &&
      normalizeBaseUrl(candidate.base_url) === normalizeBaseUrl(soloProvider.base_url)) ??
    teamProviders.find(candidate => !candidate.native && isSameCustomService(candidate, soloProvider))
  );
}

function modelIdForProvider(model: ModelDefinition, providerName: string): string {
  if (model.id?.trim()) return model.id.trim();
  const prefix = `${providerName}/`;
  return model.name.startsWith(prefix) ? model.name.slice(prefix.length) : model.name;
}

function classifyProviderAuth(
  provider: ModelProvider,
  record: DshCredentialRecord | undefined,
): { authKind: 'api_key' | 'oauth' | 'local_keyless' | 'none'; credentialReady: boolean } {
  const isNative = Boolean(provider.native);
  if (record?.kind === 'grant' || provider.name === 'openai-codex') {
    return { authKind: 'oauth', credentialReady: record?.kind === 'grant' };
  }
  const hasRealStoredKey =
    (record?.kind === 'api-key' && Boolean(record.key) && record.key !== LOCAL_PROXY_PLACEHOLDER_KEY) ||
    Boolean(provider.api_key && provider.api_key !== LOCAL_PROXY_PLACEHOLDER_KEY);
  if (hasRealStoredKey) {
    return { authKind: 'api_key', credentialReady: true };
  }
  const isLocalKeyless =
    !isNative &&
    ((record?.kind === 'api-key' && record.key === LOCAL_PROXY_PLACEHOLDER_KEY) ||
      isLoopbackBaseUrl(provider.base_url));
  if (isLocalKeyless) {
    return { authKind: 'local_keyless', credentialReady: true };
  }
  return { authKind: 'none', credentialReady: false };
}

export interface MergeImportedSoloModelsResult {
  nextLlm: ModelConfiguration;
  imported_providers: string[];
  imported_models: string[];
  provider_name_map: Record<string, string>;
  model_name_map: Record<string, string>;
  target_credentials: Record<string, DshCredentialRecord>;
}

/** Pure deterministic merger for Solo -> Team model providers, custom `nano-<uuid>` remapping, and local keyless credentials. */
export function mergeImportedSoloModels(input: {
  teamLlm: ModelConfiguration;
  soloProviders: readonly ModelProvider[];
  soloCredentials: Readonly<Record<string, DshCredentialRecord | null | undefined>>;
  soloDefaultModel?: string | null;
  hasExistingTeamCredential?: (providerName: string) => boolean;
}): MergeImportedSoloModelsResult {
  const nextProviders: ModelProvider[] = structuredClone(input.teamLlm.providers ?? []);
  const importedProviders: string[] = [];
  const importedModels: string[] = [];
  const providerNameMap: Record<string, string> = {};
  const modelNameMap: Record<string, string> = {};
  const targetCredentials: Record<string, DshCredentialRecord> = {};

  for (const soloProvider of input.soloProviders) {
    const isNative = Boolean(soloProvider.native);
    const route = effectiveDshProvider(soloProvider);
    const matched = findMatchingTeamProvider(soloProvider, nextProviders);
    // A Team proxy can already own the legacy name. Only the official route has an alternate name.
    const targetName = matched?.name ?? (nextProviders.some(item => item.name === soloProvider.name) ? route : soloProvider.name);
    if (!matched && nextProviders.some(item => item.name === targetName)) {
      throw new LocalAdminHttpError(409, 'model_service_conflict', `团队已有不同地址的同名模型服务：${targetName}`);
    }
    const targetRoute = matched ? effectiveDshProvider(matched) : route;
    providerNameMap[soloProvider.name] = targetName;

    const rawRecord =
      input.soloCredentials[route] ?? input.soloCredentials[soloProvider.name] ??
      (soloProvider.api_key ? { kind: 'api-key', key: soloProvider.api_key } : undefined);
    const isPlaceholderRecord = (rec: DshCredentialRecord | undefined) =>
      Boolean(rec && rec.kind === 'api-key' && rec.key === LOCAL_PROXY_PLACEHOLDER_KEY && !rec.env);
    const existingTeamHasCredential = Boolean(
      matched &&
        (input.hasExistingTeamCredential?.(targetRoute) ||
          (matched.api_key && matched.api_key !== LOCAL_PROXY_PLACEHOLDER_KEY)),
    );
    if (rawRecord && (!isPlaceholderRecord(rawRecord) || !existingTeamHasCredential)) {
      targetCredentials[targetRoute] = structuredClone(rawRecord);
    } else if (!rawRecord && !isNative && !existingTeamHasCredential) {
      targetCredentials[targetRoute] = { kind: 'api-key', key: LOCAL_PROXY_PLACEHOLDER_KEY };
    }

    let targetProvider = matched;
    if (!targetProvider) {
      targetProvider = {
        ...structuredClone(soloProvider),
        name: targetName,
        models: [],
      };
      delete targetProvider.api_key;
      nextProviders.push(targetProvider);
    }
    const writtenCred = targetCredentials[targetRoute];
    if (writtenCred) {
      if (isPlaceholderRecord(writtenCred)) {
        if (!matched) targetProvider.credential_stored = false;
      } else {
        targetProvider.credential_stored = true;
      }
      delete targetProvider.api_key;
    }

    if (!importedProviders.includes(targetName)) {
      importedProviders.push(targetName);
    }

    for (const sourceModel of soloProvider.models) {
      // After a route rename the old probe is indistinguishable from a Team restriction.
      const soloModel = structuredClone(sourceModel);
      if (isLegacyNativeProbe(soloModel, soloProvider)) delete soloModel.reasoning;
      const modelId = modelIdForProvider(soloModel, soloProvider.name);
      const desiredModelName =
        targetName === soloProvider.name ? soloModel.name : `${targetName}/${modelId}`;
      const existingModel = targetProvider.models.find(
        candidate =>
          candidate.name === desiredModelName ||
          ((!isNative || route === DEEPSEEK_OFFICIAL) && modelIdForProvider(candidate, targetName) === modelId),
      );
      let finalModelName = desiredModelName;
      if (existingModel) {
        finalModelName = existingModel.name;
        if (!existingModel.display_name && soloModel.display_name) {
          existingModel.display_name = soloModel.display_name;
        }
        if (existingModel.context_window === undefined && soloModel.context_window !== undefined) {
          existingModel.context_window = soloModel.context_window;
        }
        if (existingModel.max_tokens === undefined && soloModel.max_tokens !== undefined) {
          existingModel.max_tokens = soloModel.max_tokens;
        }
        if (!existingModel.input && soloModel.input) {
          existingModel.input = [...soloModel.input];
        }
        if (!existingModel.reasoning && soloModel.reasoning) {
          existingModel.reasoning = structuredClone(soloModel.reasoning);
        }
        if (!existingModel.reasoning_efforts && soloModel.reasoning_efforts) {
          existingModel.reasoning_efforts = structuredClone(soloModel.reasoning_efforts);
        }
      } else {
        targetProvider.models.push({
          ...soloModel,
          id: soloModel.id ?? modelId,
          name: desiredModelName,
        });
      }

      modelNameMap[soloModel.name] = finalModelName;
      const prefixedSoloName = `${soloProvider.name}/${modelId}`;
      if (!modelNameMap[prefixedSoloName]) {
        modelNameMap[prefixedSoloName] = finalModelName;
      }
      if (!importedModels.includes(finalModelName)) {
        importedModels.push(finalModelName);
      }
    }
  }

  const allModelNames = new Set(nextProviders.flatMap(provider => provider.models.map(model => model.name)));
  const currentDefault = input.teamLlm.default_model?.trim() ?? '';
  const currentDefaultProvider = currentDefault
    ? nextProviders.find(provider => provider.models.some(model => model.name === currentDefault))
    : undefined;
  const currentDefaultUsable = Boolean(
    currentDefault &&
      currentDefaultProvider &&
      (currentDefaultProvider.credential_stored ||
        currentDefaultProvider.api_key ||
        targetCredentials[effectiveDshProvider(currentDefaultProvider)] ||
        input.hasExistingTeamCredential?.(effectiveDshProvider(currentDefaultProvider))),
  );

  let nextDefaultModel = currentDefault;
  if (!currentDefaultUsable) {
    const remappedSoloDefault = input.soloDefaultModel
      ? (modelNameMap[input.soloDefaultModel] ?? input.soloDefaultModel)
      : '';
    if (remappedSoloDefault && allModelNames.has(remappedSoloDefault)) {
      nextDefaultModel = remappedSoloDefault;
    } else {
      nextDefaultModel = importedModels[0] ?? nextProviders[0]?.models[0]?.name ?? '';
    }
  }

  const nextLlm: ModelConfiguration = {
    ...input.teamLlm,
    default_model: nextDefaultModel,
    providers: nextProviders,
  };

  return {
    nextLlm,
    imported_providers: importedProviders,
    imported_models: importedModels,
    provider_name_map: providerNameMap,
    model_name_map: modelNameMap,
    target_credentials: targetCredentials,
  };
}

function buildCrossWorkspaceModelMap(
  soloProviders: readonly ModelProvider[],
  teamProviders: readonly ModelProvider[],
): Record<string, string> {
  const map: Record<string, string> = {};
  for (const soloProvider of soloProviders) {
    const matched = findMatchingTeamProvider(soloProvider, teamProviders);
    if (!matched) continue;
    for (const soloModel of soloProvider.models) {
      const modelId = modelIdForProvider(soloModel, soloProvider.name);
      const matchedModel = matched.models.find(
        tm =>
          tm.name === (soloProvider.native ? soloModel.name : `${matched.name}/${modelId}`) ||
          modelIdForProvider(tm, matched.name) === modelId,
      );
      if (matchedModel) {
        map[soloModel.name] = matchedModel.name;
        map[`${soloProvider.name}/${modelId}`] = matchedModel.name;
      }
    }
  }
  return map;
}

async function readVisibleRole(agentHome: string): Promise<string> {
  try {
    const raw = await readFile(join(agentHome, 'ROLE.md'), 'utf8');
    const trimmed = raw.trim();
    if (!trimmed || trimmed === ROLE_PLACEHOLDER.trim()) return '';
    return raw;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw error;
  }
}

function isNonSeedMemoryEntry(content: string): boolean {
  const withoutComments = content.replace(/<!--[\s\S]*?-->/g, '');
  const lines = withoutComments
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line.length > 0 && !/^#+\s/.test(line));
  if (lines.length === 0) return false;
  return lines.some(line => !DEFAULT_MEMORY_SEED_LINES.has(line));
}

async function collectImportableSecondaryMemoryFiles(memoryRoot: string): Promise<string[]> {
  const canonicalRoot = await realpath(memoryRoot).catch(() => null);
  if (!canonicalRoot) return [];
  const results: string[] = [];
  const walk = async (relDir: string) => {
    let entries;
    try {
      entries = await readdir(join(canonicalRoot, relDir), { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'USER.md' || entry.isSymbolicLink()) continue;
      const relPath = `${relDir}/${entry.name}`;
      if (relPath === PROACTIVITY_SIGNALS_REL) continue;
      const absPath = join(canonicalRoot, relPath);
      if (entry.isDirectory()) {
        const realDir = await realpath(absPath).catch(() => null);
        if (realDir === absPath && isPathWithinRoot(realDir, canonicalRoot)) {
          await walk(relPath);
        }
      } else if (entry.isFile() && relPath.endsWith('.md')) {
        const isReal = await realpath(absPath).then(
          real => real === absPath && isPathWithinRoot(real, canonicalRoot),
          () => false,
        );
        if (isReal) results.push(relPath);
      }
    }
  };
  for (const dir of EXPERT_MEMORY_TOP_DIRS) {
    await walk(dir);
  }
  return results.sort((a, b) => a.localeCompare(b));
}

/** Check `<agentHome>/memory/` for non-seed `MEMORY.md` or secondary `.md` pages (excluding `proactivity-signals.md`). */
export async function hasImportableMemoryFiles(memoryRoot: string): Promise<boolean> {
  const secondary = await collectImportableSecondaryMemoryFiles(memoryRoot);
  if (secondary.length > 0) return true;
  try {
    const stat = await lstat(join(memoryRoot, 'MEMORY.md'));
    if (!stat.isFile()) return false;
    const content = await readFile(join(memoryRoot, 'MEMORY.md'), 'utf8');
    return isNonSeedMemoryEntry(content);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function normalizeInlineText(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateText(text: string, limit: number): string {
  if (text.length <= limit) return text;
  return `${text.slice(0, Math.max(1, limit - 1)).trimEnd()}…`;
}

function parsePageCatalogMeta(content: string): { aliases: string[]; description: string } {
  const lines = content.replace(/\r\n?/g, '\n').split('\n');
  let bodyStart = 0;
  const rawAliases: string[] = [];
  let description = '';

  if (lines[0]?.trim() === '---') {
    const scanLimit = Math.min(lines.length, 31);
    let endLine = -1;
    for (let i = 1; i < scanLimit; i++) {
      if (lines[i]?.trim() === '---') {
        endLine = i;
        break;
      }
    }
    if (endLine > 0) {
      bodyStart = endLine + 1;
      let readingAliasesList = false;
      for (let i = 1; i < endLine; i++) {
        const rawLine = lines[i]!;
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (readingAliasesList && /^\s*-\s+/.test(rawLine)) {
          const item = unquote(rawLine.replace(/^\s*-\s+/, ''));
          if (item) rawAliases.push(item);
          continue;
        }
        readingAliasesList = false;
        const match = rawLine.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
        if (!match) continue;
        const key = match[1]!.toLowerCase();
        const rest = match[2]!.trim();
        if (key === 'description') {
          const val = unquote(rest);
          if (val) description = normalizeInlineText(val);
        } else if (key === 'aliases') {
          if (!rest) {
            readingAliasesList = true;
          } else if (rest.startsWith('[') && rest.endsWith(']')) {
            for (const part of rest.slice(1, -1).split(',')) {
              const item = unquote(part);
              if (item) rawAliases.push(item);
            }
          } else {
            const item = unquote(rest);
            if (item) rawAliases.push(item);
          }
        }
      }
    }
  }

  if (!description) {
    let firstParagraph = '';
    for (let i = bodyStart; i < lines.length; i++) {
      const trimmed = lines[i]!.trim();
      if (!trimmed || trimmed.startsWith('<!--') || trimmed === '---') continue;
      if (trimmed.startsWith('# ')) {
        description = normalizeInlineText(trimmed.slice(2));
        break;
      }
      if (!firstParagraph && !trimmed.startsWith('#')) {
        firstParagraph = normalizeInlineText(trimmed.replace(/^[-*+]\s+/, ''));
      }
    }
    if (!description) description = firstParagraph;
  }

  const seen = new Set<string>();
  const aliases: string[] = [];
  let totalLength = 0;
  for (const raw of rawAliases) {
    if (aliases.length >= 6) break;
    const cleaned = normalizeInlineText(raw).replace(/\|/g, '/').trim();
    if (!cleaned) continue;
    const item = truncateText(cleaned, 32);
    const lower = item.toLowerCase();
    if (seen.has(lower)) continue;
    const nextLength = totalLength + (aliases.length > 0 ? 2 : 0) + item.length;
    if (nextLength > 80) break;
    seen.add(lower);
    aliases.push(item);
    totalLength = nextLength;
  }

  return {
    aliases,
    description: description ? truncateText(description, 120) : '',
  };
}

/** Generate `_index.md` byte-for-byte identical to `@nano/dsh-integration` expert memory catalog. */
export async function buildExpertMemoryIndex(memoryRoot: string): Promise<string> {
  const secondary = (await collectImportableSecondaryMemoryFiles(memoryRoot)).filter(
    relPath => !relPath.startsWith('work-history/'),
  );
  const lines: string[] = [
    '<!-- Auto-generated by host from memory repository metadata. Do not edit manually. -->',
    '# Memory Index',
    '',
  ];
  if (!secondary.length) {
    lines.push('_No secondary memory pages yet._', '');
    return lines.join('\n');
  }
  const byGroup = new Map<string, string[]>();
  for (const section of EXPERT_CATALOG_SECTIONS) byGroup.set(section.dir, []);
  const completed: string[] = [];
  for (const relPath of secondary) {
    const content = await readFile(join(memoryRoot, relPath), 'utf8');
    const meta = parsePageCatalogMeta(content);
    const segments = [`- [${relPath}](${relPath})`];
    if (meta.aliases.length) segments.push(`aliases: ${meta.aliases.join(', ')}`);
    if (meta.description) segments.push(meta.description);
    const rendered = segments.join(' | ');
    if (relPath.startsWith('projects/completed/')) {
      completed.push(rendered);
    } else {
      const top = relPath.split('/')[0]!;
      byGroup.get(top)?.push(rendered);
    }
  }
  for (const section of EXPERT_CATALOG_SECTIONS) {
    const items = byGroup.get(section.dir) ?? [];
    if (!items.length) continue;
    lines.push(`## ${section.title}`, '', ...items, '');
  }
  if (completed.length) {
    lines.push('## Completed', '', ...completed, '');
  }
  return lines.join('\n');
}

function defaultExpertMemorySeed(workMode: 'global' | 'single_thread'): string {
  return workMode === 'global'
    ? '# Expert memory\n\nDomain knowledge, environments, collaboration by audience, and verified work experience. No requester is implicitly the owner.\n\n## 主动性与介入偏好\n\n暂无已确认的主动性偏好。\n\n## 当前项目焦点\n\n暂无已整理的长期记忆。\n'
    : '# Expert memory\n\nDomain knowledge, environments, collaboration by audience, and verified work experience. No requester is implicitly the owner.\n\n## 当前项目焦点\n\n暂无已整理的长期记忆。\n';
}

/** Copy a clean Markdown memory snapshot into a newly cloned Team Agent home.
 *
 * Args:
 *   sourceMemoryRoot: Source Solo Agent `memory/` directory.
 *   targetMemoryRoot: Target Team Agent `memory/` directory.
 *   workMode: Cloned Team Agent work mode (`global` or `single_thread`).
 *   options: Optional git executable override for deterministic tests on hosts with git installed.
 */
export async function copyCleanMemorySnapshot(
  sourceMemoryRoot: string,
  targetMemoryRoot: string,
  workMode: 'global' | 'single_thread',
  options: { gitBinary?: string } = {},
): Promise<void> {
  await mkdir(targetMemoryRoot, { recursive: true });
  const sourceEntryPath = join(sourceMemoryRoot, 'MEMORY.md');
  let entryContent: string;
  try {
    const stat = await lstat(sourceEntryPath);
    entryContent = stat.isFile()
      ? await readFile(sourceEntryPath, 'utf8')
      : defaultExpertMemorySeed(workMode);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    entryContent = defaultExpertMemorySeed(workMode);
  }
  await writeFile(join(targetMemoryRoot, 'MEMORY.md'), entryContent, 'utf8');

  const secondaryFiles = await collectImportableSecondaryMemoryFiles(sourceMemoryRoot);
  for (const relPath of secondaryFiles) {
    const srcFile = join(sourceMemoryRoot, relPath);
    const dstFile = join(targetMemoryRoot, relPath);
    await mkdir(dirname(dstFile), { recursive: true });
    await writeFile(dstFile, await readFile(srcFile, 'utf8'), 'utf8');
  }

  const indexContent = await buildExpertMemoryIndex(targetMemoryRoot);
  await writeFile(join(targetMemoryRoot, MEMORY_INDEX_FILENAME), indexContent, 'utf8');

  const resolvedGit = options.gitBinary
    ? { binary: options.gitBinary, source: 'env' as const }
    : resolvePrivateGitBinary();
  const cleanGitEnv = buildIsolatedGitEnv({
    execPathDir: resolvedGit.execPathDir,
    source: resolvedGit.source,
  });
  const cfgArgs = [...privateGitConfigArgs(), '-c', 'core.autocrlf=false'];
  try {
    execFileSync(resolvedGit.binary, [...cfgArgs, 'init', '--quiet', '--template='], { cwd: targetMemoryRoot, env: cleanGitEnv, stdio: 'pipe', windowsHide: true });
    execFileSync(resolvedGit.binary, [...cfgArgs, 'config', '--local', 'core.autocrlf', 'false'], { cwd: targetMemoryRoot, env: cleanGitEnv, stdio: 'pipe', windowsHide: true });
    execFileSync(resolvedGit.binary, [...cfgArgs, 'add', '-A'], { cwd: targetMemoryRoot, env: cleanGitEnv, stdio: 'pipe', windowsHide: true });
    execFileSync(
      resolvedGit.binary,
      [
        ...cfgArgs,
        '-c',
        'user.name=Crewden',
        '-c',
        'user.email=memory@crewden.local',
        'commit',
        '--no-verify',
        '--quiet',
        '-m',
        'Import memory snapshot',
      ],
      { cwd: targetMemoryRoot, env: cleanGitEnv, stdio: 'pipe', windowsHide: true },
    );
  } catch {
    // Development / non-bundled installations may not have git; MemoryDocuments degrades cleanly without .git.
    await rm(join(targetMemoryRoot, '.git'), { recursive: true, force: true }).catch(() => {});
  }
}

function collectAgentRequiredProviders(
  agent: Record<string, unknown>,
  soloLlm: ModelConfiguration,
): string[] {
  const modelRefs: string[] = [];
  if (!isExternalCliMainRuntime(agent.main_runtime)) {
    const defaultModel =
      (typeof agent.default_model === 'string' && agent.default_model.trim()) ||
      soloLlm.default_model?.trim() ||
      '';
    if (defaultModel) modelRefs.push(defaultModel);
    if (Array.isArray(agent.model_fallbacks)) {
      for (const fb of agent.model_fallbacks) {
        if (typeof fb === 'string' && fb.trim()) modelRefs.push(fb.trim());
      }
    }
  }
  const policy = normalizeAgentWorkerPolicy(agent.worker_policy);
  const dshPolicy = policy?.runtime_models?.dsh;
  if (dshPolicy?.default_model) modelRefs.push(dshPolicy.default_model);
  for (const allowed of dshPolicy?.allowed_models ?? []) {
    if (allowed) modelRefs.push(allowed);
  }

  const providers: string[] = [];
  for (const modelName of modelRefs) {
    const provider =
      soloLlm.providers.find(p => p.models.some(m => m.name === modelName)) ??
      soloLlm.providers.find(p => modelName.startsWith(`${p.name}/`));
    if (provider && !providers.includes(provider.name)) {
      providers.push(provider.name);
    }
  }
  return providers;
}

function collectRequiredCliWorkerRuntimes(agent: Record<string, unknown>): WorkerRuntime[] {
  const out: WorkerRuntime[] = [];
  if (isExternalCliMainRuntime(agent.main_runtime)) {
    out.push(agent.main_runtime);
  }
  const policy = normalizeAgentWorkerPolicy(agent.worker_policy);
  if (!policy) return out;
  for (const rt of policy.allowed_runtimes) {
    if (rt !== 'dsh' && !out.includes(rt)) {
      out.push(rt);
    }
  }
  return out;
}

function isAgentWorkspaceDefault(soloConfig: NodeConfiguration, agent: Record<string, unknown>): boolean {
  if (agent.workspace_deletion_identity) return true;
  const agentId = String(agent.agent_id ?? '');
  const ws = typeof agent.workspace_root === 'string' ? resolve(agent.workspace_root) : '';
  if (!ws || !agentId) return true;
  const candidates = new Set<string>([
    resolve(soloConfig.defaultWorkspace(agentId)),
    resolve(join(resolveEffectiveOwnerRoot(soloConfig), 'workspaces', agentId)),
  ]);
  const connectionsDir = dirname(dirname(soloConfig.path));
  if (basename(connectionsDir) === 'connections') {
    candidates.add(resolve(join(dirname(connectionsDir), 'workspaces', agentId)));
  }
  return candidates.has(ws);
}

async function inspectTeamConnectionStatus(opts: SoloBridgeAdminOptions): Promise<{
  teamConfigPath: string;
  teamConfig: NodeConfiguration | null;
  status: LocalAdminOutput<'inspect-solo-assets'>['team_node_status'];
}> {
  const teamConfigPath = connectionConfigPathForOrigin(opts.origin, opts.configPath);
  if (!existsSync(teamConfigPath)) {
    return {
      teamConfigPath,
      teamConfig: null,
      status: {
        ownership: 'unbound',
        node_id: null,
        node_name: hostname(),
        running: false,
        connected: false,
      },
    };
  }
  let teamConfig: NodeConfiguration;
  try {
    teamConfig = await NodeConfiguration.read(teamConfigPath);
  } catch {
    throw new LocalAdminHttpError(500, 'local_inspect_failed', 'Could not read this computer’s local status.');
  }
  const value = teamConfig.value;
  const nodeName = value.node.node_name ?? value.node.node_id ?? hostname();
  if (!value.node.user_id || !value.im_service.token) {
    return {
      teamConfigPath,
      teamConfig,
      status: {
        ownership: 'unbound',
        node_id: value.node.node_id ?? null,
        node_name: nodeName,
        running: false,
        connected: false,
      },
    };
  }
  if (!opts.ownerId || value.node.user_id !== opts.ownerId) {
    return {
      teamConfigPath,
      teamConfig: null,
      status: {
        ownership: 'foreign_owner',
        node_id: null,
        node_name: nodeName,
        running: false,
        connected: false,
      },
    };
  }
  const desktopManaged = existsSync(desktopActiveFilePath(teamConfigPath));
  const rawState = await gatewayState(teamConfigPath);
  const live = Boolean(rawState && (await processBirth(rawState.pid)) === rawState.process_start);
  const ownership = !desktopManaged ? 'takeover_available' : live ? 'managed_online' : 'managed_stopped';
  return {
    teamConfigPath,
    teamConfig,
    status: {
      ownership,
      node_id: value.node.node_id ?? null,
      node_name: nodeName,
      running: live,
      connected: live ? Boolean(rawState?.connected) : false,
    },
  };
}

/** Enumerate redacted Solo model services and ordinary agents for cross-workspace bridging. */
export async function inspectSoloAssets(
  opts: SoloBridgeAdminOptions,
): Promise<LocalAdminOutput<'inspect-solo-assets'>> {
  const { teamConfigPath, teamConfig, status: teamNodeStatus } = await inspectTeamConnectionStatus(opts);
  if (teamNodeStatus.ownership === 'foreign_owner') {
    return {
      solo_initialized: false,
      solo_default_model: null,
      team_node_status: teamNodeStatus,
      model_services: [],
      agents: [],
    };
  }

  const soloConfigPath = resolveSoloConfigPath(teamConfigPath, opts.configPath);
  if (!existsSync(soloConfigPath)) {
    return {
      solo_initialized: false,
      solo_default_model: null,
      team_node_status: teamNodeStatus,
      model_services: [],
      agents: [],
    };
  }

  let soloConfig: NodeConfiguration;
  try {
    soloConfig = await NodeConfiguration.read(soloConfigPath);
  } catch {
    return {
      solo_initialized: false,
      solo_default_model: null,
      team_node_status: teamNodeStatus,
      model_services: [],
      agents: [],
    };
  }

  const soloValue = soloConfig.value;
  const soloInitialized = Boolean(
    soloValue.node.user_id || soloValue.llm.providers.length > 0 || soloValue.agents.length > 0,
  );
  const soloCredentials = soloValue.node.node_id
    ? await readDshCredentialsRecords(
        join(dshHomeForConfig(soloConfigPath, soloValue.node.node_id), '.credentials.yaml'),
        soloValue.llm.providers,
      )
    : {};
  const teamProviders =
    teamConfig && teamNodeStatus.ownership !== 'unbound' ? teamConfig.value.llm.providers : [];

  const modelServices: LocalAdminOutput<'inspect-solo-assets'>['model_services'] =
    soloValue.llm.providers.map(provider => {
      const isNative = Boolean(provider.native);
      const { authKind, credentialReady } = classifyProviderAuth(provider, soloCredentials[effectiveDshProvider(provider)]);
      const matchedTeam = teamProviders.length
        ? findMatchingTeamProvider(provider, teamProviders)
        : undefined;
      const allModelsPresent = Boolean(
        matchedTeam &&
          provider.models.every(sm => {
            const id = modelIdForProvider(sm, provider.name);
            return matchedTeam.models.some(
              tm => tm.name === sm.name || modelIdForProvider(tm, matchedTeam.name) === id,
            );
          }),
      );
      return {
        provider_name: provider.name,
        display_name: provider.display_name ?? provider.name,
        native: isNative,
        protocol: effectiveProviderProtocol(provider),
        base_url: provider.base_url ?? '',
        auth_kind: authKind,
        credential_ready: credentialReady,
        models: provider.models.map(model => ({
          name: model.name,
          id: modelIdForProvider(model, provider.name),
          display_name: model.display_name ?? model.id ?? model.name,
        })),
        already_on_team_node: allModelsPresent,
        matched_team_provider_name: matchedTeam?.name ?? null,
      };
    });

  const agents: LocalAdminOutput<'inspect-solo-assets'>['agents'] = [];
  for (const agent of soloValue.agents) {
    if (agent.personal_agent != null || agent.personal != null) continue;
    const agentHome = resolveSoloAgentHome(soloConfig, agent.agent_id);
    const visibleRole = await readVisibleRole(agentHome);
    const roleChars = visibleRole.length;
    const heartbeatMd = await readFile(join(agentHome, 'HEARTBEAT.md'), 'utf8').catch(err => {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw err;
    });
    const hasHeartbeatObj = Boolean(
      isRecord(agent.heartbeat) && Object.keys(agent.heartbeat).length > 0,
    );
    const hasMemoryFiles = await hasImportableMemoryFiles(join(agentHome, 'memory'));
    const workspaceIsDefault = isAgentWorkspaceDefault(soloConfig, agent);
    const workMode = agent.work_mode === 'global' ? 'global' : 'single_thread';
    const avatarVariant =
      typeof agent.avatar_variant === 'number' && Number.isInteger(agent.avatar_variant)
        ? agent.avatar_variant
        : null;

    agents.push({
      agent_id: agent.agent_id,
      display_name: String(agent.title ?? agent.display_name ?? agent.agent_id),
      description: typeof agent.description === 'string' ? agent.description : '',
      avatar_variant: avatarVariant,
      work_mode: workMode,
      default_model:
        (typeof agent.default_model === 'string' && agent.default_model.trim()) ||
        (isExternalCliMainRuntime(agent.main_runtime)
          ? String(agent.main_runtime)
          : soloValue.llm.default_model?.trim()) ||
        null,
      workspace_root: agent.workspace_root,
      workspace_is_default: workspaceIsDefault,
      default_workspace_strategy: workspaceIsDefault ? 'new_isolated' : 'reuse_source',
      has_memory_files: hasMemoryFiles,
      has_heartbeat: hasHeartbeatObj || heartbeatMd.trim().length > 0,
      role_chars: roleChars,
      role_within_limit: roleChars <= ROLE_LIMIT,
      required_providers: collectAgentRequiredProviders(agent, soloValue.llm),
      required_worker_runtimes: collectRequiredCliWorkerRuntimes(agent),
    });
  }

  return {
    solo_initialized: soloInitialized,
    solo_default_model: soloValue.llm.default_model?.trim() || null,
    team_node_status: teamNodeStatus,
    model_services: modelServices,
    agents,
  };
}

async function syncDiskPersonalPartitionCredentials(
  teamDshHome: string,
  teamConfig: NodeConfiguration,
  records: Readonly<Record<string, DshCredentialRecord>>,
  providers: readonly ModelProvider[],
  skipActiveHomes?: ReadonlySet<string>,
): Promise<void> {
  const paRoot = join(teamDshHome, 'pa');
  const targetDirs = new Set<string>();
  try {
    for (const entry of await readdir(paRoot, { withFileTypes: true })) {
      if (entry.isDirectory()) targetDirs.add(resolve(join(paRoot, entry.name)));
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  for (const agent of teamConfig.value.agents) {
    const pa = agent.personal_agent as { bindingId?: string; epoch?: number } | undefined;
    if (pa?.bindingId && typeof pa.epoch === 'number') {
      const key = `personal:${pa.bindingId}:${pa.epoch}`;
      const dir = resolve(join(paRoot, Buffer.from(key).toString('base64url')));
      if (existsSync(dir)) targetDirs.add(dir);
    }
  }
  await Promise.all(
    [...targetDirs]
      .filter(dir => !skipActiveHomes?.has(dir))
      .map(async dir => {
        if (records[DEEPSEEK_OFFICIAL]) {
          await markSyncedDeepSeek(dir, providers.some(p => p.name === 'deepseek' && effectiveDshProvider(p) === DEEPSEEK_OFFICIAL));
        }
        await mergeWriteDshCredentialsRecords(join(dir, '.credentials.yaml'), records, providers);
      }),
  );
}

/** Import selected (or all credential-ready) Solo model services into the Team node via IPC queue or offline `0o600` disk merge. */
export async function importSoloModels(
  input: LocalAdminInput<'import-solo-models'>,
  opts: SoloBridgeAdminOptions,
): Promise<LocalAdminOutput<'import-solo-models'>> {
  const { teamConfigPath, teamConfig, status } = await inspectTeamConnectionStatus(opts);
  if (status.ownership === 'foreign_owner') {
    throw new LocalAdminHttpError(403, 'foreign_owner', '当前团队节点已绑定其他账号');
  }
  if (!teamConfig || status.ownership === 'unbound') {
    throw new LocalAdminHttpError(409, 'team_node_unbound', '请先在当前团队连接本机节点');
  }

  const soloConfigPath = resolveSoloConfigPath(teamConfigPath, opts.configPath);
  if (!existsSync(soloConfigPath)) {
    throw new LocalAdminHttpError(404, 'solo_not_initialized', '未找到本机团队模型配置');
  }
  const soloConfig = await NodeConfiguration.read(soloConfigPath);
  const soloCredentials = soloConfig.value.node.node_id
    ? await readDshCredentialsRecords(
        join(dshHomeForConfig(soloConfigPath, soloConfig.value.node.node_id), '.credentials.yaml'),
        soloConfig.value.llm.providers,
      )
    : {};

  const requestedNames = input.providers?.map(p => p.trim()).filter(Boolean) ?? [];
  let selectedProviders: ModelProvider[];
  if (requestedNames.length > 0) {
    selectedProviders = requestedNames.map(name => {
      const found = soloConfig.value.llm.providers.find(p => p.name === name);
      if (!found) {
        throw new LocalAdminHttpError(404, 'solo_provider_not_found', `未在本机团队找到模型服务：${name}`);
      }
      const { credentialReady } = classifyProviderAuth(found, soloCredentials[effectiveDshProvider(found)]);
      if (!credentialReady) {
        throw new LocalAdminHttpError(
          422,
          'solo_provider_missing_credential',
          `模型服务 ${found.display_name ?? found.name} 尚未配置有效凭据，无法导入`,
        );
      }
      return found;
    });
  } else {
    selectedProviders = soloConfig.value.llm.providers.filter(
      provider => classifyProviderAuth(provider, soloCredentials[effectiveDshProvider(provider)]).credentialReady,
    );
    if (selectedProviders.length === 0) {
      throw new LocalAdminHttpError(422, 'no_importable_models', '本机团队暂无可导入的模型服务');
    }
  }

  const selectedCredentialsPayload: Record<string, unknown> = {};
  for (const provider of selectedProviders) {
    const route = effectiveDshProvider(provider);
    const rec =
      soloCredentials[route] ??
      (provider.api_key ? { kind: 'api-key', key: provider.api_key } : undefined);
    if (rec) selectedCredentialsPayload[route] = rec;
  }
  if (soloConfig.value.llm.default_model) {
    selectedCredentialsPayload.__solo_default_model = soloConfig.value.llm.default_model;
  }

  const bridged = await requestBridgeImportModels(
    teamConfig.path,
    opts.ownerId!,
    selectedProviders,
    selectedCredentialsPayload,
  );
  if (bridged) {
    if (!bridged.ok) {
      throw new LocalAdminHttpError(bridged.status, bridged.code, bridged.message);
    }
    return {
      ok: true,
      ...bridged.result,
      hot_reloaded: true,
    };
  }

  const teamDshHome = dshHomeForConfig(teamConfig.path, teamConfig.value.node.node_id);
  const teamCredsPath = join(teamDshHome, '.credentials.yaml');
  const existingTeamCreds = await readDshCredentialsRecords(teamCredsPath, teamConfig.value.llm.providers);
  const merged = mergeImportedSoloModels({
    teamLlm: teamConfig.value.llm,
    soloProviders: selectedProviders,
    soloCredentials,
    soloDefaultModel: soloConfig.value.llm.default_model,
    hasExistingTeamCredential: name => Boolean(existingTeamCreds[name]),
  });

  const combinedCreds: Record<string, DshCredentialRecord> = {
    ...existingTeamCreds,
    ...merged.target_credentials,
  };
  // Importing unrelated services must preserve a distinct legacy file record.
  if (!merged.target_credentials[DEEPSEEK_OFFICIAL]) delete combinedCreds[DEEPSEEK_OFFICIAL];
  await mergeWriteDshCredentialsRecords(teamCredsPath, combinedCreds, merged.nextLlm.providers);
  await syncDiskPersonalPartitionCredentials(teamDshHome, teamConfig, combinedCreds, merged.nextLlm.providers);

  const nextLlm: ModelConfiguration = {
    ...merged.nextLlm,
    revision: randomUUID(),
  };
  await atomicPrivate(
    teamConfig.path,
    dump({ ...teamConfig.value, llm: nextLlm }, { noRefs: true }),
  );

  return {
    ok: true,
    imported_providers: merged.imported_providers,
    imported_models: merged.imported_models,
    provider_name_map: merged.provider_name_map,
    model_name_map: merged.model_name_map,
    hot_reloaded: false,
    default_model: nextLlm.default_model,
  };
}

/** Create a serialized online model-import handler bound to a running Team Node daemon's `NodeConfiguration` & `RuntimePartitions`. */
export function createDaemonModelImporter(deps: {
  configuration: NodeConfiguration;
  runtime: Pick<RuntimePartitions, 'partitions' | 'start'>;
  dshHome: string;
  isBusy: () => boolean;
}) {
  let queue: Promise<unknown> = Promise.resolve();

  return (input: { providers: unknown[]; credentials: unknown }) => {
    const task = queue.then(async () => {
      if (deps.isBusy()) {
        throw Object.assign(new Error('节点正在执行模型变更或更新，请稍后重试'), {
          error_code: 'node_busy',
        });
      }
      const soloProviders = input.providers.filter(isRecord) as unknown as ModelProvider[];
      const rawCreds = isRecord(input.credentials) ? input.credentials : {};
      const soloDefaultModel =
        typeof rawCreds.__solo_default_model === 'string' ? rawCreds.__solo_default_model : null;
      const soloCredentials: Record<string, DshCredentialRecord> = {};
      for (const [key, val] of Object.entries(rawCreds)) {
        if (key.startsWith('__')) continue;
        const parsed = parseStoredCredentialRecord(val);
        if (parsed) soloCredentials[key] = parsed;
      }

      const ordinary = deps.runtime.partitions.get('ordinary');
      if (ordinary && ordinary.state !== 'dormant' && !ordinary.runtime.available) {
        await deps.runtime.start();
      }
      const prevSnapshot = ordinary?.runtime.available
        ? ((await ordinary.runtime.request('model.setup.snapshot', {})) as {
            providers: Record<string, unknown>;
            records: Record<string, DshCredentialRecord | null>;
          })
        : { providers: providerProfiles(deps.configuration.value.llm).providers, records: {} };

      const diskCreds = await readDshCredentialsRecords(join(deps.dshHome, '.credentials.yaml'), deps.configuration.value.llm.providers);
      const existingRecords: Record<string, DshCredentialRecord | null> = { ...diskCreds, ...prevSnapshot.records };

      const merged = mergeImportedSoloModels({
        teamLlm: deps.configuration.value.llm,
        soloProviders,
        soloCredentials,
        soloDefaultModel,
        hasExistingTeamCredential: name => Boolean(existingRecords[name]),
      });

      const nextProfiles = structuredClone(providerProfiles(merged.nextLlm).providers) as Record<
        string,
        Record<string, unknown>
      >;
      const mergedRecords: Record<string, DshCredentialRecord | null> = { ...existingRecords };
      for (const [targetName, rec] of Object.entries(merged.target_credentials)) {
        mergedRecords[targetName] = rec;
      }
      for (const [providerName, rec] of Object.entries(mergedRecords)) {
        if (rec && nextProfiles[providerName]) {
          delete nextProfiles[providerName]!.apiKeyEnv;
        }
      }

      await deps.configuration.persistModels(merged.nextLlm, deps.configuration.modelRevision, {
        apply: async () => {
          // Native CLI runtimes own their model configuration and do not expose DSH model.setup RPCs.
          const activePartitions = [...deps.runtime.partitions.values()].filter(
            partition => partition.key !== 'cli-main' && partition.runtime.available,
          );
          const activeHomes = new Set<string>();
          await Promise.all(
            activePartitions.map(partition => {
              const pHome =
                partition.key === 'ordinary'
                  ? resolve(deps.dshHome)
                  : resolve(
                      join(deps.dshHome, 'pa', Buffer.from(partition.key).toString('base64url')),
                    );
              activeHomes.add(pHome);
              const replacement = merged.target_credentials[DEEPSEEK_OFFICIAL];
              return partition.runtime.request('model.setup.sync', {
                ...prevSnapshot,
                ...(replacement && nextProfiles[DEEPSEEK_OFFICIAL]?.legacyDeepSeek === true
                  ? { legacyDeepSeekRecord: replacement } : {}),
                providers: nextProfiles,
                records: mergedRecords,
              });
            }),
          );
          const nonNullRecords = Object.fromEntries(
            Object.entries(mergedRecords).filter(
              (entry): entry is [string, DshCredentialRecord] => entry[1] !== null,
            ),
          );
          if (!merged.target_credentials[DEEPSEEK_OFFICIAL]) delete nonNullRecords[DEEPSEEK_OFFICIAL];
          if (!activeHomes.has(resolve(deps.dshHome))) {
            await mergeWriteDshCredentialsRecords(
              join(deps.dshHome, '.credentials.yaml'),
              nonNullRecords,
              merged.nextLlm.providers,
            );
          }
          await syncDiskPersonalPartitionCredentials(
            deps.dshHome,
            deps.configuration,
            nonNullRecords,
            merged.nextLlm.providers,
            activeHomes,
          );
        },
        rollback: async () => {
          const activePartitions = [...deps.runtime.partitions.values()].filter(
            partition => partition.key !== 'cli-main' && partition.runtime.available,
          );
          await Promise.allSettled(
            activePartitions.map(partition =>
              partition.runtime.request('model.setup.sync', prevSnapshot),
            ),
          );
        },
      });

      return {
        imported_providers: merged.imported_providers,
        imported_models: merged.imported_models,
        provider_name_map: merged.provider_name_map,
        model_name_map: merged.model_name_map,
        default_model: deps.configuration.value.llm.default_model,
      };
    });
    queue = task.catch(() => {});
    return task;
  };
}

function allocateTargetAgentId(
  sourceAgentId: string,
  soloConfig: NodeConfiguration,
  teamConfig: NodeConfiguration,
): string {
  const slug =
    sourceAgentId
      .toLowerCase()
      .replace(/-team-[0-9a-f]{4}$/, '')
      .replace(/[^a-z0-9_.-]+/g, '-')
      .replace(/^[.-]+|[.-]+$/g, '')
      .slice(0, 40) || 'agent';
  const soloRoot = resolveEffectiveOwnerRoot(soloConfig);
  const teamRoot = resolveEffectiveOwnerRoot(teamConfig);

  for (let attempt = 0; attempt < 64; attempt++) {
    const suffix = randomBytes(2).toString('hex');
    const candidate = `${slug}-team-${suffix}`;
    const takenInTeam = teamConfig.value.agents.some(a => a.agent_id === candidate);
    const takenInSolo = soloConfig.value.agents.some(a => a.agent_id === candidate);
    const existsOnDisk =
      existsSync(join(teamRoot, 'agents', candidate)) ||
      existsSync(join(soloRoot, 'agents', candidate));
    if (!takenInTeam && !takenInSolo && !existsOnDisk) return candidate;
  }
  return `${slug}-team-${randomBytes(3).toString('hex').slice(0, 4)}`;
}

function validateHeartbeatSchedule(raw: unknown): Record<string, unknown> {
  if (!isRecord(raw)) throw new Error('Invalid heartbeat schedule');
  const out: Record<string, unknown> = {};
  if (typeof raw.every === 'string' && raw.every.trim()) out.every = raw.every.trim();
  if (isRecord(raw.active_hours)) {
    const ah: Record<string, string> = {};
    for (const k of ['start', 'end', 'timezone'] as const) {
      if (typeof raw.active_hours[k] === 'string' && raw.active_hours[k].trim()) {
        ah[k] = raw.active_hours[k].trim();
      }
    }
    if (Object.keys(ah).length > 0) out.active_hours = ah;
  }
  return out;
}

function remapWorkerPolicyModels(
  policy: AgentWorkerPolicy | null,
  modelMap: Readonly<Record<string, string>>,
): AgentWorkerPolicy | null {
  if (!policy) return null;
  const cloned = structuredClone(policy);
  const dshModels = cloned.runtime_models?.dsh;
  if (dshModels) {
    if (dshModels.default_model) {
      dshModels.default_model = modelMap[dshModels.default_model] ?? dshModels.default_model;
    }
    if (dshModels.allowed_models) {
      dshModels.allowed_models = dshModels.allowed_models.map(m => modelMap[m] ?? m);
    }
  }
  return cloned;
}

/** Pre-validate, auto-import models/worker runtimes, pre-seed clean Git memory, and build IM creation payloads for cloning an ordinary Solo agent. */
export async function prepareSoloAgentClone(
  input: LocalAdminInput<'prepare-solo-agent-clone'>,
  opts: SoloBridgeAdminOptions,
): Promise<LocalAdminOutput<'prepare-solo-agent-clone'>> {
  const { teamConfigPath, teamConfig: initialTeamConfig, status } = await inspectTeamConnectionStatus(opts);
  if (status.ownership === 'foreign_owner') {
    throw new LocalAdminHttpError(403, 'foreign_owner', '当前团队节点已绑定其他账号');
  }
  if (!initialTeamConfig || status.ownership === 'unbound' || !initialTeamConfig.value.node.node_id) {
    throw new LocalAdminHttpError(409, 'team_node_unbound', '请先在当前团队连接本机节点');
  }

  const soloConfigPath = resolveSoloConfigPath(teamConfigPath, opts.configPath);
  if (!existsSync(soloConfigPath)) {
    throw new LocalAdminHttpError(404, 'solo_not_initialized', '未找到本机团队配置');
  }
  const rawSoloYaml = load(await readFile(soloConfigPath, 'utf8')) as {
    agents?: Array<Record<string, unknown>>;
  } | null;
  const rawSourceAgent = rawSoloYaml?.agents?.find(a => a?.agent_id === input.source_agent_id);
  const soloConfig = await NodeConfiguration.read(soloConfigPath);
  const sourceAgent = soloConfig.value.agents.find(a => a.agent_id === input.source_agent_id);
  if (!sourceAgent) {
    throw new LocalAdminHttpError(404, 'solo_agent_not_found', '未在本机团队找到该数字员工');
  }
  if (sourceAgent.personal_agent != null || sourceAgent.personal != null) {
    throw new LocalAdminHttpError(
      403,
      'personal_agent_export_forbidden',
      '个人专属助手及其长期记忆仅限本机团队使用，不支持导出到团队',
    );
  }

  if (!singleThreadCreationEnabled && sourceAgent.work_mode !== 'global') {
    throw new LocalAdminHttpError(422, 'single_thread_creation_disabled', '暂时只能导入全局助手');
  }
  const soloAgentHome = resolveSoloAgentHome(soloConfig, sourceAgent.agent_id);
  const initialRole = await readVisibleRole(soloAgentHome);
  if (initialRole.length > ROLE_LIMIT) {
    throw new LocalAdminHttpError(
      422,
      'role_too_long',
      `该助手的职责说明（ROLE.md）为 ${initialRole.length} 字，超过团队创建上限 ${ROLE_LIMIT} 字，请先精简后再导入`,
    );
  }

  const requiredProviders = collectAgentRequiredProviders(sourceAgent, soloConfig.value.llm);
  let importedProviders: string[] = [];
  let importedModels: string[] = [];
  let explicitModelMap: Record<string, string> = {};
  if (input.auto_import_required_models !== false && requiredProviders.length > 0) {
    const imported = await importSoloModels({ providers: requiredProviders }, opts);
    importedProviders = imported.imported_providers;
    importedModels = imported.imported_models;
    explicitModelMap = imported.model_name_map;
  }

  let teamConfig = await NodeConfiguration.read(teamConfigPath);
  const fullModelMap = {
    ...buildCrossWorkspaceModelMap(soloConfig.value.llm.providers, teamConfig.value.llm.providers),
    ...explicitModelMap,
  };

  const requiredClis = collectRequiredCliWorkerRuntimes(sourceAgent);
  const missingCustomAcps = requiredClis.filter(
    (rt): rt is CustomAcpWorkerRuntime =>
      isCustomAcpWorkerRuntime(rt) && !teamConfig.allowedCustomRuntimeIds().has(rt),
  );
  if (missingCustomAcps.length > 0) {
    const soloAcpLaunches = await soloConfig.resolveAcpWorkerLaunchConfigs();
    for (const acpId of missingCustomAcps) {
      const launch = soloAcpLaunches.find(item => item.id === acpId);
      if (!launch) continue;
      await upsertLocalNodeAcpWorker({
        origin: opts.origin,
        ownerId: opts.ownerId!,
        runtimeId: acpId,
        ...(opts.configPath ? { configPath: opts.configPath } : {}),
        input: {
          display_name: launch.display_name,
          command: launch.command,
          args: launch.args,
          ...(launch.mode ? { mode: launch.mode } : {}),
          ...(launch.env && Object.keys(launch.env).length > 0
            ? { env_updates: Object.entries(launch.env).map(([key, value]) => ({ key, value })) }
            : {}),
        },
      });
    }
    teamConfig = await NodeConfiguration.read(teamConfigPath);
  }
  const enabledRuntimes = teamConfig.enabledWorkerRuntimes();
  const missingClis = requiredClis.filter(rt => !enabledRuntimes.includes(rt));
  if (missingClis.length > 0) {
    const unionRuntimes = normalizeNodeWorkerRuntimes(
      [...enabledRuntimes, ...missingClis],
      teamConfig.allowedCustomRuntimeIds(),
    );
    await applyTeamWorkerRuntimesViaBridge(teamConfig, opts.ownerId!, unionRuntimes);
  }

  const canonical = canonicalAgentConfiguration({
    ...sourceAgent,
    display_name: sourceAgent.title ?? sourceAgent.display_name ?? sourceAgent.agent_id,
    skills: sourceAgent.skills ?? [],
    skills_selection_mode: 'explicit_denylist',
  });
  const isExternalCli = canonical.main_runtime !== 'dsh';
  const workMode: 'global' | 'single_thread' =
    sourceAgent.work_mode === 'global' ? 'global' : 'single_thread';
  const rawDefaultModel = isExternalCli
    ? (typeof sourceAgent.default_model === 'string' ? sourceAgent.default_model.trim() : '')
    : ((typeof sourceAgent.default_model === 'string' && sourceAgent.default_model.trim()) ||
      soloConfig.value.llm.default_model?.trim() ||
      '');
  const remappedDefaultModel = isExternalCli
    ? (rawDefaultModel || null)
    : (rawDefaultModel
      ? (fullModelMap[rawDefaultModel] ?? rawDefaultModel)
      : (teamConfig.value.llm.default_model?.trim() || null));
  const remappedFallbacks = isExternalCli
    ? []
    : (canonical.model_fallbacks ?? []).map(m => fullModelMap[m] ?? m);
  const remappedWorkerPolicy =
    workMode === 'global' ? remapWorkerPolicyModels(canonical.worker_policy, fullModelMap) : null;

  const hasExplicitToolAllowlist = Array.isArray(rawSourceAgent?.tool_allowlist ?? sourceAgent.tool_allowlist);
  const toolAllowlist = hasExplicitToolAllowlist ? canonical.tool_allowlist : undefined;
  const rawFeaturesRecord = isRecord(rawSourceAgent?.features)
    ? Object.fromEntries(
        Object.entries(rawSourceAgent!.features).filter(
          (entry): entry is [string, boolean] => typeof entry[1] === 'boolean',
        ),
      )
    : canonical.features;
  const hasHeartbeatSchedule = Boolean(
    isRecord(sourceAgent.heartbeat) && Object.keys(sourceAgent.heartbeat).length > 0,
  );
  const roleDefs = definitionsForRole(false, undefined, workMode, canonical.main_runtime);
  const effectiveDraftFeatures = effectiveCapabilityFeatures(
    {
      main_runtime: canonical.main_runtime,
      features: rawFeaturesRecord,
      ...(toolAllowlist !== undefined ? { tool_allowlist: toolAllowlist } : {}),
      skills: canonical.skills ?? [],
      skills_selection_mode: 'explicit_denylist',
      work_mode: workMode,
    },
    roleDefs,
  );
  if (hasHeartbeatSchedule && rawFeaturesRecord.heartbeat === undefined) {
    if (toolAllowlist === undefined || toolAllowlist.includes('read')) {
      effectiveDraftFeatures.heartbeat = true;
    }
  }
  const resolvedFeatures = featureClosure(effectiveDraftFeatures, roleDefs);
  const capabilityBlocks = validateCapabilities(
    {
      main_runtime: canonical.main_runtime,
      features: resolvedFeatures,
      ...(toolAllowlist !== undefined ? { tool_allowlist: toolAllowlist } : {}),
      skills: canonical.skills ?? [],
      skills_selection_mode: 'explicit_denylist',
      work_mode: workMode,
    },
    { features: roleDefs },
  );
  const finalFeatures = capabilityBlocks.length === 0 ? resolvedFeatures : canonical.features;

  const targetAgentId = allocateTargetAgentId(sourceAgent.agent_id, soloConfig, teamConfig);
  const teamOwnerRoot = resolveEffectiveOwnerRoot(teamConfig);
  const targetAgentHome = join(teamOwnerRoot, 'agents', targetAgentId);

  const heartbeatMd = await readFile(join(soloAgentHome, 'HEARTBEAT.md'), 'utf8').catch(err => {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return '';
    throw err;
  });
  if (heartbeatMd.trim().length > 0) {
    await mkdir(targetAgentHome, { recursive: true });
    await writeFile(join(targetAgentHome, 'HEARTBEAT.md'), heartbeatMd, 'utf8');
  }

  let memoryCopied = false;
  const sourceMemoryRoot = join(soloAgentHome, 'memory');
  if (input.memory_strategy === 'copy_snapshot' && (await hasImportableMemoryFiles(sourceMemoryRoot))) {
    await copyCleanMemorySnapshot(sourceMemoryRoot, join(targetAgentHome, 'memory'), workMode);
    memoryCopied = true;
  }

  const displayName =
    input.display_name?.trim() ||
    String(sourceAgent.title ?? sourceAgent.display_name ?? sourceAgent.agent_id);
  const description = typeof sourceAgent.description === 'string' ? sourceAgent.description : '';
  const avatarVariant =
    typeof sourceAgent.avatar_variant === 'number' &&
    Number.isInteger(sourceAgent.avatar_variant) &&
    sourceAgent.avatar_variant >= 0 &&
    sourceAgent.avatar_variant <= 23
      ? sourceAgent.avatar_variant
      : null;
  const workspaceRoot =
    input.workspace_strategy === 'reuse_source' ? resolve(sourceAgent.workspace_root) : null;
  const confirmExistingWorkspace = input.workspace_strategy === 'reuse_source';

  const sharedWriteFields = {
    display_name: displayName,
    description,
    collaboration_scope: input.collaboration_scope,
    work_mode: workMode,
    main_runtime: canonical.main_runtime,
    default_model: remappedDefaultModel,
    model_fallbacks: remappedFallbacks,
    reasoning_effort: canonical.reasoning_effort ?? null,
    skills_selection_mode: 'explicit_denylist' as const,
    skills: canonical.skills ?? [],
    // IM treats an omitted list as empty. Materialize only dependencies of enabled features.
    tool_allowlist: toolAllowlist ?? sanitizeStaticToolAllowlist(
      roleDefs.filter(feature => finalFeatures[feature.key]).flatMap(feature => feature.requires.tools),
      workMode, 'root', [], canonical.main_runtime,
    ),
    execution_mode: canonical.execution_mode,
    worker_policy: remappedWorkerPolicy,
    features: finalFeatures,
    workspace_root: workspaceRoot,
    confirm_existing_workspace: confirmExistingWorkspace,
  };

  if (!isCollaborationScope(sharedWriteFields.collaboration_scope)) {
    throw new Error('Invalid collaboration_scope');
  }
  parseAgentConfigurationFields({
    ...sharedWriteFields,
    work_mode: sharedWriteFields.work_mode,
    features: sharedWriteFields.features,
  });

  const createPayload: Record<string, unknown> = {
    ...sharedWriteFields,
    agent_id: targetAgentId,
    avatar_variant: avatarVariant,
    ...(initialRole ? { initial_role: initialRole } : {}),
  };

  let updateBasePayload: Record<string, unknown> | null = null;
  if (hasHeartbeatSchedule) {
    updateBasePayload = {
      ...sharedWriteFields,
      heartbeat: validateHeartbeatSchedule(sourceAgent.heartbeat),
    };
  }

  const normalizedKnowledge = normalizeKnowledge(
    rawSourceAgent?.knowledge ?? sourceAgent.knowledge,
    rawFeaturesRecord,
  );
  const defaultKnowledge = normalizeKnowledge(undefined);
  const customKnowledge =
    JSON.stringify(normalizedKnowledge) !== JSON.stringify(defaultKnowledge)
      ? normalizedKnowledge
      : null;

  return {
    ok: true,
    team_node_id: teamConfig.value.node.node_id,
    target_agent_id: targetAgentId,
    display_name: displayName,
    collaboration_scope: input.collaboration_scope,
    workspace_root: workspaceRoot,
    imported_providers: importedProviders,
    imported_models: importedModels,
    memory_copied: memoryCopied,
    create_payload: createPayload as LocalAdminOutput<'prepare-solo-agent-clone'>['create_payload'],
    update_base_payload:
      updateBasePayload as LocalAdminOutput<'prepare-solo-agent-clone'>['update_base_payload'],
    custom_knowledge:
      customKnowledge as LocalAdminOutput<'prepare-solo-agent-clone'>['custom_knowledge'],
  };
}

/** Sync optional non-default file-owned `knowledge` settings onto the newly created Team agent via daemon IPC queue (or offline `config.yaml` fallback). */
export async function finalizeSoloAgentClone(
  input: LocalAdminInput<'finalize-solo-agent-clone'>,
  opts: SoloBridgeAdminOptions,
): Promise<LocalAdminOutput<'finalize-solo-agent-clone'>> {
  const { teamConfigPath, teamConfig, status } = await inspectTeamConnectionStatus(opts);
  if (status.ownership === 'foreign_owner') {
    throw new LocalAdminHttpError(403, 'foreign_owner', '当前团队节点已绑定其他账号');
  }
  if (!teamConfig || status.ownership === 'unbound') {
    throw new LocalAdminHttpError(409, 'team_node_unbound', '请先在当前团队连接本机节点');
  }
  if (input.custom_knowledge != null) {
    const normalized = normalizeKnowledge(input.custom_knowledge);
    const online = await requestBridgeSyncAgentKnowledge(
      teamConfigPath,
      teamConfig.value.node.user_id,
      input.target_agent_id,
      normalized,
    );
    if (online) {
      if (!online.ok) {
        throw new LocalAdminHttpError(online.status, online.code, online.message);
      }
      if (online.synced) {
        return { ok: true };
      }
    }
    const freshConfig = await NodeConfiguration.read(teamConfigPath);
    const target = freshConfig.value.agents.find(a => a.agent_id === input.target_agent_id);
    if (target) {
      target.knowledge = normalizeKnowledge(normalized, target.features);
      await atomicPrivate(freshConfig.path, dump(freshConfig.value, { noRefs: true }));
    }
  }
  return { ok: true };
}

/** Remove pre-seeded `<ownerRoot>/agents/<target_agent_id>/` when upstream Team IM agent creation fails. */
export async function cleanupSoloAgentClone(
  input: LocalAdminInput<'cleanup-solo-agent-clone'>,
  opts: SoloBridgeAdminOptions,
): Promise<LocalAdminOutput<'cleanup-solo-agent-clone'>> {
  const { teamConfig, status } = await inspectTeamConnectionStatus(opts);
  if (status.ownership === 'foreign_owner') {
    throw new LocalAdminHttpError(403, 'foreign_owner', '当前团队节点已绑定其他账号');
  }
  if (!teamConfig || status.ownership === 'unbound') {
    throw new LocalAdminHttpError(409, 'team_node_unbound', '请先在当前团队连接本机节点');
  }
  const targetId = input.target_agent_id.trim();
  if (
    !targetId ||
    !/^[a-zA-Z0-9_.-]+-team-[0-9a-f]{4}$/.test(targetId) ||
    targetId.includes('..')
  ) {
    throw new LocalAdminHttpError(400, 'invalid_target_agent_id', 'Invalid cloned target_agent_id');
  }
  if (teamConfig.value.agents.some(a => a.agent_id === targetId)) {
    return { ok: true };
  }
  const agentsRoot = resolve(resolveEffectiveOwnerRoot(teamConfig), 'agents');
  const targetHome = resolve(agentsRoot, targetId);
  if (!isPathWithinRoot(targetHome, agentsRoot) || targetHome === agentsRoot) {
    throw new LocalAdminHttpError(400, 'invalid_target_agent_id', 'Target path escapes agents root');
  }
  await rm(targetHome, { recursive: true, force: true });
  return { ok: true };
}
