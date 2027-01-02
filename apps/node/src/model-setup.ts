import {registeredDshModelDescriptors} from './worker-models.js';
import {modelUsage, type ModelRoute} from './model-references.js';
import { rejectSecretEcho } from './node-secrets.js';
import type { NotificationListener } from '@nano/product-contracts/runtime-rpc';
import type { NodeParams } from '@nano/product-contracts/node-rpc';
import type { WorkerRuntimeCatalogItem } from '@nano/product-contracts';
import { BUILTIN_MODEL_CATALOG, BUILTIN_MODEL_CATALOG_VERSION, type BuiltinModelCatalogEntry as CatalogEntry } from '@nano/product-contracts/builtin-model-catalog';
import { RpcError } from '@nano/dsh-integration/client';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { dirname } from 'node:path';
import type { NodeConfiguration } from './configuration.js';
import {
  DEEPSEEK_OFFICIAL, defaultReasoning, effectiveDshProvider, isLegacyNativeProbe,
  isOfficialDeepSeekEndpoint, projectReasoningEfforts, providerProfiles, resolveModelReasoning,
  type RuntimeModelReasoningFallback,
} from './providers.js';
import { diagnosticToSetupError, probeModels, type ProbeResult } from './model-probe.js';
import {
  GEMINI_REASONING_EFFORT_LEVELS,
  ModelSetupError,
  REASONING_EFFORT_LEVELS,
  type ModelConfiguration,
  type ModelDefinition,
  type ModelProtocol,
  type ModelProvider,
  type ReasoningEffortLevel,
  type ReasoningEffortsMap,
} from './model-types.js';

interface Runtime {
  holdModelRoutes?(operationId:string):Promise<() => Promise<void>>;
  request(method: string, params: unknown): Promise<unknown>;
  onNotification(listener: NotificationListener): () => void;
}
interface PublicError {
  code: string;
  message: string;
  http_status?: number;
  failed_model?: string;
  dependencies?: { agent_id: string; display_name: string }[];
}
interface Operation { id: string; changed_agents?:string[]; phase?: 'verified'|'unverified'|'applying'; unverified?:boolean; state: 'waiting' | 'testing' | 'succeeded' | 'failed' | 'cancelled'; code?: string; url?: string; message?: string; error?: PublicError }
export interface DiscoveredModel { id: string; name?: string; context_window?: number; max_tokens?: number; input?: ('text' | 'image')[] }
export type SetupRequest = NodeParams<'node.setup.request'>;
interface CredentialRecord { kind: string; key?: string }
interface Credential { record?: CredentialRecord | null; legacyRecord?: CredentialRecord | null; preserve?: boolean }
interface Rollback extends Credential { routes?:ModelRoute[]; provider: string; providers: Record<string, unknown> }

const SUPPORTED_PROTOCOLS = new Set<ModelProtocol>([
  'openai-completions',
  'anthropic-messages',
  'openai-responses',
  'google-generative-ai',
]);
const ALLOWED_LEVELS = new Set<string>(REASONING_EFFORT_LEVELS);
const GEMINI_LEVELS = new Set<string>(GEMINI_REASONING_EFFORT_LEVELS);

const publicError = (error: unknown): PublicError => error instanceof ModelSetupError
  ? {
      code: error.code,
      message: error.message,
      ...(error.http_status !== undefined ? { http_status: error.http_status } : {}),
      ...(error.failed_model ? { failed_model: error.failed_model } : {}),
      ...(error.dependencies ? { dependencies: error.dependencies } : {}),
    }
  : { code: 'connection_failed', message: 'Connection could not be verified. Check the service, models and credentials, then retry.' };
const invalid = (message: string): never => { throw new ModelSetupError('invalid', message); };

function parseHttpBaseUrl(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { invalid('Enter a valid API base URL'); }
  if (!['http:', 'https:'].includes(url!.protocol) || url!.username || url!.password || url!.search || url!.hash) {
    invalid('Use an HTTP or HTTPS base URL without embedded credentials');
  }
  return url!;
}

function validateAndNormalizeReasoningEfforts(
  raw: Record<string, string | null | undefined>,
  protocol: ModelProtocol | undefined,
): ReasoningEffortsMap {
  const entries: [ReasoningEffortLevel, string | null][] = [];
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (!ALLOWED_LEVELS.has(key)) invalid(`Unsupported reasoning level: ${key}`);
    const level = key as ReasoningEffortLevel;
    if (protocol === 'google-generative-ai') {
      if (!GEMINI_LEVELS.has(level) || value !== level) {
        invalid('Gemini API supports only minimal, low, medium, and high reasoning levels with fixed level values');
      }
    }
    if (value === null) {
      if (level !== 'off') invalid(`Reasoning level "${level}" requires a non-empty API value`);
      entries.push([level, null]);
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed) invalid(`Reasoning level "${level}" requires a non-empty API value`);
      entries.push([level, trimmed]);
    } else {
      invalid(`Reasoning level "${level}" requires a non-empty API value`);
    }
  }
  if (!entries.some(([level]) => level !== 'off')) {
    invalid('Add at least one reasoning level besides off, or turn reasoning levels off');
  }
  const normalized: ReasoningEffortsMap = {};
  for (const level of REASONING_EFFORT_LEVELS) {
    const match = entries.find(([key]) => key === level);
    if (match) normalized[level] = match[1];
  }
  return normalized;
}

function sameReasoningEfforts(a: ReasoningEffortsMap | undefined, b: ReasoningEffortsMap | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function serviceProtocol(provider: ModelProvider) {
  return provider.protocol ?? (!provider.native ? (provider.name === 'anthropic' ? 'anthropic-messages' : 'openai-completions') : undefined);
}

const bundledOfficial = BUILTIN_MODEL_CATALOG.find(entry => entry.provider === DEEPSEEK_OFFICIAL)!;

function officialCapabilities(model: ModelDefinition, native?: CatalogEntry['models'][number]) {
  const mismatch = (model.context_window !== undefined && model.context_window !== native?.contextWindow)
    || (model.input !== undefined && !isDeepStrictEqual(model.input, native?.inputModalities));
  return {
    context_window: native?.contextWindow,
    // Older clients read an effective maximum. New clients edit the saved limit independently.
    max_tokens: model.max_tokens ? Math.min(model.max_tokens, native?.maxTokens ?? model.max_tokens) : native?.maxTokens,
    reply_limit: model.max_tokens ?? null,
    input: native?.inputModalities ? [...native.inputModalities] : undefined,
    ...(native && mismatch && {legacy_capabilities: true}),
  };
}

function verificationTargets(provider: ModelProvider, previous: ModelProvider | undefined, keyChanged: boolean) {
  if (!previous || keyChanged || provider.base_url !== previous.base_url || provider.protocol !== serviceProtocol(previous)) {
    return provider.models;
  }
  // Match within this service by upstream ID. Labels, order and removals do not change a model request.
  const existing = new Map(previous.models.map(model => [model.id ?? model.name, model]));
  const official = effectiveDshProvider(provider) === DEEPSEEK_OFFICIAL;
  return provider.models.filter(model => {
    const old = existing.get(model.id ?? model.name);
    return !old || old.name !== model.name || old.context_window !== model.context_window || (!official && old.max_tokens !== model.max_tokens)
      || !isDeepStrictEqual(old.input, model.input)
      || !isDeepStrictEqual(isLegacyNativeProbe(old, previous) ? undefined : projectReasoningEfforts(old),
        projectReasoningEfforts(model));
  });
}

/** Node-owned edits hold secrets in memory and expose only a safe product snapshot. */
export class ModelSetup {
  // IM can miss a terminal receipt if a later edit starts before the next poll.
  // A clean registration re-seeds the mirror when the node process restarts.
  private readonly migratedAgents = new Set<string>();
  private operation?: Operation;
  private privateLoginId?: string;
  private activeAction?: SetupRequest['action'];
  private pending?: Promise<void>;
  private abort?: AbortController;
  private deepSeekCatalog?: { revision: string; models?: CatalogEntry['models'] };
  private rollback?: Rollback;
  private committing = false;
  private restored?: () => void;
  private confirmation?: () => void;
  private verified?: {id:string; revision:string; models:string[]; expires:number};
  /** Consume the matching setup check once during the same onboarding flow. */
  consumeVerification(id:string, model:string, effort?:string): boolean {
    const checked = this.verified;
    if (!checked || checked.id !== id || checked.revision !== this.configuration.modelRevision ||
        checked.expires <= Date.now() || !checked.models.includes(model)) return false;
    // Setup probes use the registered model's default effort. An explicit override needs its own reply.
    const provider = this.configuration.value.llm.providers.find(p => p.models.some(m => m.name === model));
    const selected = provider?.models.find(m => m.name === model);
    if (!selected) return false;
    const expected = defaultReasoning(selected, provider);
    if (effort !== (expected === 'none' ? 'off' : expected)) return false;
    this.verified = undefined;
    return true;
  }
  private readonly unsubscribe: () => void;
  constructor(
    private readonly configuration: NodeConfiguration,
    private readonly runtime: Runtime,
    private readonly probe: (
      candidate: { provider: string; providers: Record<string, unknown>; models: string[]; reasoning_efforts?: Record<string,string>; api_key?: string },
      signal: AbortSignal,
    ) => Promise<ProbeResult | void> = probeModels,
    private readonly mainRuntimes?: {
      snapshot(): Promise<WorkerRuntimeCatalogItem[]>;
      cachedSnapshot?(): Promise<WorkerRuntimeCatalogItem[] | undefined>;
      refresh(): Promise<WorkerRuntimeCatalogItem[]>;
    },
    private readonly getCachedModelReasoning?: () => Record<string, RuntimeModelReasoningFallback> | undefined,
  ) {
    this.unsubscribe = runtime.onNotification((method, value) => {
      if (method === 'model.setup.catalogChanged' && value.provider === DEEPSEEK_OFFICIAL) {
        // Re-read the committed credential, never a staged draft or a PA's private view.
        void Promise.resolve(this.pending).then(() => this.refreshCatalog()).catch(() => {});
        return;
      }
      if (method !== 'model.setup.notice') return;
      if (value.id === this.operation?.id && this.pending) this.operation = { ...value };
    });
  }
  /** An in-flight credential/provider change must finish before a process update. */
  get busy(): boolean { return !!this.pending || !!this.rollback || this.committing; }
  /** Whether the next ordinary launch must restore an interrupted provider change. */
  get needsRecovery(): boolean { return !!this.rollback; }

  /** Refresh authenticated choices from an already running partition, without delaying status reads. */
  async refreshCatalog(): Promise<void> {
    if (!this.configuration.value.llm.providers.some(p => effectiveDshProvider(p) === DEEPSEEK_OFFICIAL)) return;
    // A newer read or a changed credential replaces this snapshot. An
    // unrelated edit can carry the same outstanding read across revisions.
    const snapshot = { revision: this.configuration.modelRevision, models: this.currentDeepSeekModels() };
    this.deepSeekCatalog = snapshot;
    const catalog = await this.runtime.request('model.setup.catalog', {provider: DEEPSEEK_OFFICIAL}) as CatalogEntry[];
    const models = catalog.find(entry => entry.provider === DEEPSEEK_OFFICIAL)?.models;
    if (models) snapshot.models = models;
  }

  private currentDeepSeekModels() {
    return this.deepSeekCatalog?.revision === this.configuration.modelRevision ? this.deepSeekCatalog.models : undefined;
  }

  /** Inspect or mutate one computer; optimistic revisions fence drafts from other pages. */
  async handle(input: SetupRequest, protectedRequest = false) {
    // The verifier already discovers the selected official models with the
    // candidate key. Label edits and other providers must not wait for that list.
    const lookup = input.action === 'login' ? input.provider
      : (input.action === 'save' || input.action === 'verify_save') && !input.provider
        && input.source !== 'custom' && input.source !== DEEPSEEK_OFFICIAL ? input.source : undefined;
    let catalog = BUILTIN_MODEL_CATALOG;
    let catalogError = false;
    if (lookup) {
      const revision = this.configuration.modelRevision;
      try {
        const fresh = await this.runtime.request('model.setup.catalog', {provider:lookup}) as CatalogEntry[];
        const entry = fresh.find(item => item.provider === lookup);
        if (entry && this.configuration.modelRevision === revision) {
          catalog = catalog.map(item => item.provider === lookup ? entry : item);
        }
      } catch {
        catalogError = true;
      }
    }
    let error: PublicError | undefined;
    let discoveredModels: DiscoveredModel[] | undefined;
    let mainRuntimesSnapshot: WorkerRuntimeCatalogItem[] | undefined;
    try {
      if (input.action === 'refresh_cli') {
        mainRuntimesSnapshot = await this.mainRuntimes?.refresh();
      } else if (input.action === 'confirm_save') {
        if (!this.confirmation || this.operation?.id !== input.operation_id ||
            (this.operation.phase === 'unverified' && input.allow_unverified !== true)) {
          throw new ModelSetupError('conflict', 'The verification is no longer valid. Verify again.');
        }
        this.operation.phase = 'applying';
        this.confirmation();
        this.confirmation = undefined;
      } else if (input.action === 'cancel') {
        if (!this.committing && (!input.operation_id || input.operation_id === this.operation?.id)) {
          this.abort?.abort();
          if (this.pending && this.activeAction === 'login') await this.runtime.request('model.setup.cancel', {}).catch(() => {});
        }
      } else if (input.action === 'discover') {
        if (this.pending || this.rollback) throw new ModelSetupError('busy', 'Another model change is running. Wait for it to finish.');
        discoveredModels = await this.discover(input);
      } else if (['save', 'verify_save', 'remove', 'login'].includes(input.action)) {
        if (this.pending || this.rollback) throw new ModelSetupError('busy', 'Another model change is running. Wait for it to finish.');
        this.start(input, catalog, protectedRequest);
      } else if (input.action !== 'status') invalid('Unsupported model setup action');
    } catch (caught) { error = publicError(caught); }
    if (mainRuntimesSnapshot === undefined && this.mainRuntimes) {
      mainRuntimesSnapshot = await (
        this.mainRuntimes.cachedSnapshot
          ? this.mainRuntimes.cachedSnapshot()
          : this.mainRuntimes.snapshot()
      ).catch(() => undefined);
    }
    const llm = this.configuration.value.llm;
    const usage = modelUsage(this.configuration);
    const cachedReasoning = this.getCachedModelReasoning?.();
    const deepSeekModels = this.currentDeepSeekModels();
    return {
      usage_revision: usage.revision,
      revision: this.configuration.modelRevision,
      supports_reply_limit: true as const,
      services: llm.providers.map(provider => ({
        provider: provider.name,
        display_name: provider.display_name ?? provider.name,
        native: Boolean(provider.native),
        source: provider.native ? effectiveDshProvider(provider) : 'custom',
        protocol: serviceProtocol(provider),
        base_url: provider.base_url,
        credential_stored: Boolean(provider.credential_stored || provider.api_key),
        models: provider.models.map(model => {
          const projectedEfforts = !provider.native ? projectReasoningEfforts(model) : undefined;
          const id = model.id ?? model.name;
          const route = effectiveDshProvider(provider);
          const official = route === DEEPSEEK_OFFICIAL;
          const facts = official ? (deepSeekModels ?? bundledOfficial.models).find(item => item.id === id) : undefined;
          const fallback = facts?.reasoning ?? cachedReasoning?.[`${route}\u0000${id}`];
          return {
            name: model.name, id, display_name: model.display_name,
            usage: usage.usages.get(model.name) ?? [],
            ...(official ? officialCapabilities(model, facts)
              : {context_window: model.context_window, max_tokens: model.max_tokens, input: model.input}),
            reasoning: official && deepSeekModels && !facts ? undefined : resolveModelReasoning(model, provider, fallback),
            ...(isLegacyNativeProbe(model, provider) && {legacy_reasoning: true}),
            ...(projectedEfforts ? { reasoning_efforts: projectedEfforts } : {}),
          };
        }),
      })),
      models: llm.providers.flatMap(provider => provider.models.map(model => ({ provider: provider.name, model: model.name, display_name: model.display_name ?? model.id ?? model.name }))),
      catalog: catalog.map(entry => ({
        provider: entry.provider, display_name: entry.display_name,
        models: (entry.provider === DEEPSEEK_OFFICIAL && deepSeekModels ? deepSeekModels : entry.models).map(model => ({
          ...model,
          inputModalities: model.inputModalities ? [...model.inputModalities] : undefined,
          reasoning: resolveModelReasoning({ name: model.id }, undefined, entry.provider === DEEPSEEK_OFFICIAL ? model.reasoning : cachedReasoning?.[`${entry.provider}\u0000${model.id}`] ?? model.reasoning),
        })),
      })),
      ...(mainRuntimesSnapshot ? { main_runtimes: mainRuntimesSnapshot } : {}),
      ...(discoveredModels !== undefined ? { discovered_models: discoveredModels } : {}),
      ...(catalogError ? { catalog_error: 'The service catalog is unavailable. Retry or use a custom API.' } : {}),
      default_model: llm.default_model,
      guardrail: this.configuration.guardrailStatus(),
      workspace_base: dirname(this.configuration.defaultWorkspace('placeholder')),
      ...this.operationView(protectedRequest),
      ...(error ? { error } : {}),
    };
  }
  // Every setup response can include the active operation, including legacy status polls.
  private operationView(protectedRequest:boolean) {
    const operation=this.operation;
    if (!operation) return {};
    if (this.privateLoginId===operation.id && operation.state==='waiting') {
      return {protected_login:true,operation:protectedRequest ? {...operation} : {id:operation.id,state:operation.state}};
    }
    const changed_agents = this.configuration.value.agents
      .filter(agent => this.migratedAgents.has(agent.agent_id)).map(agent => agent.agent_id);
    return {operation:{...operation, ...(changed_agents.length && {changed_agents})}};
  }
  private async discover(input: Extract<SetupRequest, { action: 'discover' }>): Promise<DiscoveredModel[]> {
    const base = input.base_url?.trim();
    if (!base) invalid('Enter an API base URL');
    const targetUrl = parseHttpBaseUrl(base!);
    if (!SUPPORTED_PROTOCOLS.has(input.protocol)) invalid('Choose an API protocol');
    let key = input.api_key?.trim() || undefined;
    if (!key && input.provider) {
      const existing = this.configuration.value.llm.providers.find(item => item.name === input.provider);
      // Only reuse a stored credential when the discovery target stays on the exact same origin.
      if (existing?.base_url) {
        let existingUrl: URL | undefined;
        try { existingUrl = new URL(existing.base_url); } catch { existingUrl = undefined; }
        if (existingUrl && existingUrl.origin === targetUrl.origin) {
          const credential = await this.requestRuntime('model.setup.credential', { provider: effectiveDshProvider(existing) }) as Credential;
          const storedKey = credential.record?.key && credential.record.key !== 'nano-local-proxy' ? credential.record.key : undefined;
          key = existing.api_key || storedKey || undefined;
        }
      }
    }
    try {
      const response = await this.requestRuntime('model.setup.discover', {
        base_url: base,
        protocol: input.protocol,
        ...(key ? { api_key: key } : {}),
      }) as { models?: DiscoveredModel[] };
      return rejectSecretEcho(response?.models ?? [], [key]);
    } catch (error) {
      if (error instanceof ModelSetupError) throw error;
      if (error instanceof RpcError && error.data) throw diagnosticToSetupError(error.data);
      throw new ModelSetupError('connection_failed', 'Could not fetch models from this service. Check the URL, protocol and API key, or add models manually.');
    }
  }
  private start(input: SetupRequest, catalog: readonly CatalogEntry[], protectedRequest:boolean) {
    if (input.revision !== this.configuration.modelRevision) throw new ModelSetupError('conflict', 'Model services changed in another page. Review the latest configuration before saving.');
    const current = this.configuration.value.llm;
    const previous = current.providers.find(provider => provider.name === input.provider);
    if (input.provider && !previous && input.action !== 'login') invalid('This model service no longer exists');
    let provider: ModelProvider;
    if (input.action === 'remove') {
      if (!previous) invalid('Choose a model service to remove');
      provider = previous!;
    } else if (input.action === 'login') {
      if (input.provider !== 'openai-codex' || previous) invalid('Choose an unconfigured subscription service');
      const codexCatalog = catalog.find(item => item.provider === 'openai-codex');
      const selected = codexCatalog?.models.find(model => model.id === input.model);
      if (!codexCatalog || !selected) throw new ModelSetupError('invalid', 'Choose an available ChatGPT model');
      const orderedModels = [selected, ...codexCatalog.models.filter(model => model.id !== selected.id)];
      provider = {
        name: 'openai-codex',
        display_name: 'ChatGPT',
        native: true,
        models: orderedModels.map(entry => ({
          name: `openai-codex/${entry.id}`,
          id: entry.id,
          ...(entry.name ? { display_name: entry.name } : {}),
        })),
      };
    } else {
      if (previous?.name === 'openai-codex') invalid('Subscription services use the login flow');
      const source = previous ? (previous.native ? effectiveDshProvider(previous) : 'custom') : input.source ?? 'custom';
      if (!previous && source !== 'custom') {
        if (source === 'deepseek' || source === 'openai-codex' || !catalog.some(item => item.provider === source)) invalid('Choose an installed API service');
        if (current.providers.some(item => item.name === source || effectiveDshProvider(item) === source)) invalid('This service is already configured. Edit its connection or add a custom service.');
      }
      const name = previous?.name ?? (source === 'custom' ? `nano-${randomUUID()}` : source);
      let base = input.base_url?.trim();
      if (source === 'custom' && !base) invalid('Enter an API base URL');
      if (base) parseHttpBaseUrl(base);
      if (source === DEEPSEEK_OFFICIAL) {
        if (!isOfficialDeepSeekEndpoint(base)) invalid('Use a custom API for a non-official DeepSeek endpoint');
        base = previous?.base_url;
      } else if (source === 'deepseek' && isOfficialDeepSeekEndpoint(base)) {
        invalid('Keep the proxy address or add a separate official DeepSeek service');
      }
      if ((source === 'custom' || input.protocol) && !SUPPORTED_PROTOCOLS.has(input.protocol as ModelProtocol)) invalid('Choose an API protocol');
      const effectiveProtocol = input.protocol ?? previous?.protocol;
      if (!input.models?.length) invalid('Add at least one model');
      const reserved = new Set(current.providers.flatMap(p => p.models.map(m => m.name)));
      const claimed = new Set<string>();
      const ids = new Set<string>();
      const models: ModelDefinition[] = input.models!.map(model => {
        const id = model.id?.trim();
        if (!id || id.length > 200 || ids.has(id)) invalid('Model IDs must be nonempty and unique within this service');
        ids.add(id);
        for (const count of [model.context_window, model.max_tokens, model.reply_limit ?? undefined]) if (count !== undefined && (!Number.isSafeInteger(count) || count <= 0)) invalid('Token limits must be positive whole numbers');
        if (model.input && (!model.input.length || model.input.some(value => !['text', 'image'].includes(value)))) invalid('Choose text or image model input');
        const old = previous?.models.find(item => model.original_name !== undefined
          ? item.name === model.original_name : (item.id ?? item.name) === id);
        if (model.original_name !== undefined && (!old || !input.usage_revision)) invalid('Check this model against the current service.');
        if (old && claimed.has(old.name)) invalid('The same model cannot be edited twice.');
        const preferred = name + '/' + id;
        const identity = old?.name ?? (reserved.has(preferred) ? name + '/' + randomUUID() : preferred);
        claimed.add(identity);
        const nextModel: ModelDefinition = {
          ...old,
          name: identity,
          id,
          display_name: model.display_name?.trim() || undefined,
        };
        if (old && (old.id ?? old.name) !== id) delete nextModel.observed_reasoning;
        if ((old && isLegacyNativeProbe(old, previous)) || isLegacyNativeProbe(nextModel, previous)) delete nextModel.reasoning;
        if (source === DEEPSEEK_OFFICIAL) {
          const facts = this.currentDeepSeekModels()?.find(item => item.id === id) ?? bundledOfficial.models.find(item => item.id === id);
          // Older forms echo prefilled values. Omission keeps stored limits;
          // echoing the native values must not create a manual override.
          if ((model.context_window !== undefined && model.context_window !== old?.context_window && model.context_window !== facts?.contextWindow)
              || (model.max_tokens !== undefined && model.max_tokens !== old?.max_tokens && model.max_tokens !== facts?.maxTokens)
              || (model.input !== undefined && !isDeepStrictEqual(model.input, old?.input) && !isDeepStrictEqual(model.input, facts?.inputModalities))) {
            invalid('DeepSeek official model capabilities are read-only. Refresh this service or use a custom API.');
          }
          if (model.reply_limit === null) delete nextModel.max_tokens;
          else if (model.reply_limit !== undefined) nextModel.max_tokens = model.reply_limit;
        } else {
          if (model.reply_limit !== undefined) invalid('Reply limits are only supported for official DeepSeek models');
          nextModel.context_window = model.context_window;
          nextModel.max_tokens = model.max_tokens;
          nextModel.input = model.input;
        }
        if (source === 'custom') {
          if (model.reasoning_efforts === null) {
            delete nextModel.reasoning_efforts;
            if (old?.reasoning !== 'fixed') delete nextModel.reasoning;
          } else if (model.reasoning_efforts !== undefined) {
            const normalized = validateAndNormalizeReasoningEfforts(model.reasoning_efforts, effectiveProtocol);
            const oldProjected = old ? projectReasoningEfforts(old) : undefined;
            if (old && !old.reasoning_efforts && old.reasoning && sameReasoningEfforts(normalized, oldProjected)) {
              // Unchanged hand-written legacy reasoning stays intact (preserving default/extra fields).
              delete nextModel.reasoning_efforts;
              nextModel.reasoning = old.reasoning;
            } else {
              nextModel.reasoning_efforts = normalized;
              if (typeof old?.reasoning === 'object' && old.reasoning.default && normalized[old.reasoning.default as ReasoningEffortLevel] !== undefined) {
                nextModel.reasoning = { default: old.reasoning.default };
              } else if (old?.reasoning !== 'fixed') {
                delete nextModel.reasoning;
              }
            }
          }
        }
        return nextModel;
      });
      provider = { ...previous, name, display_name: input.display_name?.trim() || source, native: source !== 'custom', protocol: effectiveProtocol, base_url: base || undefined, models };
      if (input.api_key?.trim() || previous?.api_key) { delete provider.api_key; provider.credential_stored = true; }
    }
    const providers = current.providers.filter(item => item.name !== provider.name);
    if (input.action !== 'remove') providers.splice(previous ? current.providers.indexOf(previous) : providers.length, 0, provider);
    const names = new Set(providers.flatMap(item => item.models.map(model => model.name)));
    const next = { ...current, providers, default_model: names.has(current.default_model) ? current.default_model : providers[0]?.models[0]?.name ?? '' };
    if (names.size !== providers.flatMap(item => item.models).length) invalid('Model names must be unique.');
    this.configuration.assertModelUpdate(next, input.revision!,input);
    const operation: Operation = { id: input.action === 'verify_save' ? input.operation_id : randomUUID(), state: input.action === 'login' ? 'waiting' : 'testing' };
    this.privateLoginId = protectedRequest && input.action === 'login' ? operation.id : undefined;
    this.operation = operation;
    this.activeAction = input.action;
    this.verified = undefined;
    this.abort = new AbortController();
    this.pending = this.run(input, provider, previous, next, operation, this.abort.signal).finally(() => { this.pending = undefined; this.activeAction = undefined; this.abort = undefined; this.committing = false; });
  }
  private applyResolvedNativeReasoning(provider: ModelProvider, resolvedModels?: ProbeResult['resolved_models']) {
    // The native adapter owns these observations. Persisting them as
    // reasoning would turn them into explicit restrictions on the next boot.
    if (!provider.native || effectiveDshProvider(provider) === DEEPSEEK_OFFICIAL) return;
    const byId = new Map((resolvedModels ?? []).map(item => [item.id, item.reasoning]));
    for (const model of provider.models) {
      if (model.extra_request_body || model.reasoning_efforts || model.reasoning) continue;
      const id = model.id ?? model.name;
      if (!byId.has(id)) continue;
      const observed = byId.get(id);
      if (observed?.levels.length) {
        model.observed_reasoning = {
          version: BUILTIN_MODEL_CATALOG_VERSION,
          ...(observed.default ? {default: observed.default} : {}),
          levels: [...observed.levels],
        };
      } else {
        delete model.observed_reasoning;
      }
    }
  }
  private async awaitConfirmation(operation:Operation, signal:AbortSignal):Promise<void> {
    signal.throwIfAborted();
    let cancel!: () => void;
    const ready = new Promise<void>((resolve,reject) => {
      this.confirmation = resolve;
      cancel = () => reject(signal.reason);
    });
    operation.phase = operation.unverified ? 'unverified' : 'verified';
    signal.addEventListener('abort', cancel, {once:true});
    const timer = setTimeout(() => this.abort?.abort(), 90_000);
    try { await ready; }
    finally {
      clearTimeout(timer);
      this.confirmation = undefined;
      signal.removeEventListener('abort',cancel);
    }
  }
  /** Translate local runtime unavailability into verifier_unavailable instead of connection_failed. */
  private async requestRuntime(method: string, params: unknown): Promise<unknown> {
    try {
      return await this.runtime.request(method, params);
    } catch (error) {
      if (error instanceof ModelSetupError) throw error;
      if (error instanceof RpcError && error.data) throw diagnosticToSetupError(error.data);
      const message = error instanceof Error ? error.message : String(error);
      if (/DSH runtime|RPC connection|RPC input|RPC output|runtime is unavailable|runtime is recycling|runtime exited|Agent is disabled/i.test(message)) {
        throw new ModelSetupError(
          'verifier_unavailable',
          'The local runtime stopped or is unavailable. Retry or check the runtime on this computer.',
        );
      }
      throw error;
    }
  }
  private async run(input: SetupRequest, provider: ModelProvider, previous: ModelProvider | undefined, next: ModelConfiguration, operation: Operation, signal: AbortSignal) {
    let release: (() => Promise<void>) | undefined;
    let changedAgents: string[] = [];
    let loginTested = false;
    let tested: string[] = [];
    let verifiedModels: CatalogEntry['models'] | undefined;
    let resetCatalog = false;
    const efforts = (models: ModelDefinition[]) => Object.fromEntries(models.flatMap(model => {
      const effort = defaultReasoning(model, provider);
      return effort ? [[model.id ?? model.name, effort === 'none' ? 'off' : effort]] : [];
    }));
    try {
      const profiles = providerProfiles(next).providers;
      const route = effectiveDshProvider(provider);
      if (input.action === 'login') {
        const result = await this.requestRuntime('model.setup.test', { id: operation.id, providers: profiles, provider: route, model: input.model, reasoning_efforts: efforts(provider.models), login: true }) as { cancelled?: boolean; resolved_models?: ProbeResult['resolved_models'] };
        if (result.cancelled) { this.operation = { id: operation.id, state: 'cancelled' }; return; }
        loginTested = true;
        tested = provider.models.filter(m => m.id === input.model).map(m => m.name);
        this.applyResolvedNativeReasoning(provider, result.resolved_models);
        await this.configuration.persistModels(next, input.revision, { apply: async () => { signal.throwIfAborted(); this.committing = true; }, rollback: async () => { await this.runtime.request('model.setup.finish', { commit: false }); } });
      } else {
        // Brand-new custom services have a fresh random ID and no stored credential to inspect before probing.
        const needsExistingCredential = Boolean(previous || provider.native || input.action === 'remove');
        const credential: Credential = needsExistingCredential
          ? await this.requestRuntime('model.setup.credential', { provider: route }) as Credential
          : { record: null };
        const allowLocalPlaceholder = !provider.native;
        const stored = credential.record?.key ?? credential.legacyRecord?.key;
        const storedKey = previous && stored !== 'nano-local-proxy' ? stored : undefined;
        const saving = input.action === 'save' || input.action === 'verify_save';
        if (saving && previous && !input.api_key?.trim() && (previous.api_key || storedKey || previous.credential_stored) &&
            (previous.base_url ? new URL(previous.base_url).origin : '') !== (provider.base_url ? new URL(provider.base_url).origin : '')) {
          invalid('Enter an API key for the new address. The previous key cannot be sent to a different origin.');
        }
        const previousKey = route === DEEPSEEK_OFFICIAL ? storedKey || previous?.api_key : previous?.api_key || storedKey;
        const realKey = input.api_key?.trim() || previousKey;
        const key = realKey || (allowLocalPlaceholder ? 'nano-local-proxy' : undefined);
        // Editing labels or models must not overwrite a distinct pre-upgrade record with the file ref.
        const writeKey = saving && (route !== DEEPSEEK_OFFICIAL || !credential.record || input.api_key?.trim());
        resetCatalog = route === DEEPSEEK_OFFICIAL && (!saving || realKey !== previousKey);
        if (saving) {
          if (route === DEEPSEEK_OFFICIAL && !previous && !key) invalid('Enter a DeepSeek API key');
          if (realKey || !provider.native) provider.credential_stored = Boolean(realKey);
          // stage writes the same key as the probe. A running child cannot inherit a newly named env var.
          if (key) delete (profiles[route] as Record<string, unknown>).apiKeyEnv;
          if (credential.preserve) invalid('This service uses subscription authorization');
          const targets = verificationTargets(provider, previous, realKey !== previousKey);
          if (targets.length) {
            const profile = { ...profiles[route] as Record<string, unknown> };
            delete profile.apiKeyEnv;
            const probeResult = await this.probe({
              provider: route,
              providers: { [route]: profile },
              models: targets.map(model => model.id ?? model.name),
              reasoning_efforts: efforts(targets),
              api_key: key,
            }, signal).catch(error => {
              if (previous || input.action !== 'verify_save' || !(error instanceof ModelSetupError) ||
                  !['verification_timeout','verifier_prepare_timeout'].includes(error.code)) throw error;
              operation.unverified = true;
              operation.error = publicError(error);
            });
            tested = targets.map(model => model.name);
            if (route === DEEPSEEK_OFFICIAL && probeResult?.deepseek_models) {
              verifiedModels = rejectSecretEcho(probeResult.deepseek_models, [key]);
            }
            if (probeResult?.resolved_models) {
              this.applyResolvedNativeReasoning({ ...provider, models: targets }, probeResult.resolved_models);
            }
          }
          if (input.action === 'verify_save' && tested.length) await this.awaitConfirmation(operation,signal);
        }
        // The verifier already compares effective credentials, connection and model capabilities.
        // Appending an independent model must not reserve unrelated running sessions.
        const retained = new Set(provider.models.map(m=>m.name));
        const touchesExisting = !saving || previous?.models.some(m=>!retained.has(m.name) || tested.includes(m.name));
        signal.throwIfAborted();
        await this.configuration.persistModels(next, input.revision, {
          apply: async (routes, prior) => {
            signal.throwIfAborted();
            this.committing = true;
            // Detach reads which could see a staged key, including on rollback.
            if (resetCatalog && this.deepSeekCatalog) this.deepSeekCatalog = { ...this.deepSeekCatalog };
            if (touchesExisting || routes.length) release = await this.runtime.holdModelRoutes?.(operation.id);
            this.rollback = { provider: route, providers: providerProfiles(this.configuration.value.llm).providers, ...credential };
            await this.requestRuntime('model.setup.stage', { id: operation.id, provider: route, providers: profiles, ...(writeKey && key ? { api_key: key } : {}) });
            if (touchesExisting || routes.length) {
              this.rollback.routes = prior;
              await this.requestRuntime('model.setup.routes',{routes,registeredDshModels:registeredDshModelDescriptors({...this.configuration.value,llm:next})});
              changedAgents = routes.filter((item,i)=>item.revision !== prior[i]!.revision).map(item=>item.agentId);
            }
          },
          rollback: async () => {
            try { await this.recover(); } catch {
              // Keep the shared write queue occupied until onReady restores the old key.
              await new Promise<void>((resolve, reject) => {
                this.restored = resolve;
                signal.addEventListener('abort', () => reject(new Error('Node stopped during recovery')), { once: true });
              });
            }
          },
        }, input);
        this.rollback = undefined;
      }
      // A cancelled or rolled-back draft must never publish its key's private model list.
      if (!resetCatalog && this.deepSeekCatalog && this.deepSeekCatalog.revision === input.revision) {
        // A same-key verifier may only have the bundled fallback. Keep the
        // ordinary runtime's last successful listing, even when it was empty.
        this.deepSeekCatalog.revision = this.configuration.modelRevision;
        this.deepSeekCatalog.models ??= verifiedModels;
      } else {
        this.deepSeekCatalog = verifiedModels ? { revision: this.configuration.modelRevision, models: verifiedModels } : undefined;
      }
      // Commit is already durable; finish only drops the subprocess's in-memory rollback record.
      await this.runtime.request('model.setup.finish', { commit: true }).catch(() => {});
      if (!operation.unverified && (input.action === 'verify_save' || input.action === 'login')) {
        this.verified = {id:operation.id, revision:this.configuration.modelRevision, expires:Date.now()+120_000,
          models:tested};
      }
      for (const agentId of changedAgents) this.migratedAgents.add(agentId);
      this.operation = { id: operation.id, state: 'succeeded', ...(operation.unverified && {unverified:true}) };
    } catch (error) {
      if (loginTested) await this.runtime.request('model.setup.finish', { commit: false }).catch(() => {});
      this.operation = signal.aborted ? { id: operation.id, state: 'cancelled' } : { id: operation.id, state: 'failed', error: publicError(error), message: publicError(error).message };
    } finally { delete input.api_key; await release?.(); }
  }
  /** Restore an interrupted live apply before restarted Agent sessions may resume. */
  async recover(): Promise<void> {
    if (!this.rollback) return;
    const {routes,...snapshot} = this.rollback;
    await this.runtime.request('model.setup.restore', snapshot);
    if (routes) await this.runtime.request('model.setup.routes',{routes,restoring:true,registeredDshModels:registeredDshModelDescriptors(this.configuration.value)});
    this.rollback = undefined;
    this.restored?.();
    this.restored = undefined;
  }
  /** Cancel and drain the operation before shutting down the live runtime. */
  async stop(): Promise<void> {
    this.abort?.abort();
    if (this.pending) {
      if (this.activeAction === 'login') await this.runtime.request('model.setup.cancel', {}).catch(() => {});
      await this.pending;
    }
    this.unsubscribe();
  }
}
