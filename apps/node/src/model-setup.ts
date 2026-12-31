import {registeredDshModelDescriptors} from './worker-models.js';
import {modelUsage, type ModelRoute} from './model-references.js';
import { rejectSecretEcho } from './node-secrets.js';
import type { NotificationListener } from '@nano/product-contracts/runtime-rpc';
import type { NodeParams } from '@nano/product-contracts/node-rpc';
import type { WorkerRuntimeCatalogItem } from '@nano/product-contracts';
import { BUILTIN_MODEL_CATALOG } from '@nano/product-contracts/builtin-model-catalog';
import { RpcError } from '@nano/dsh-integration/client';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { dirname } from 'node:path';
import type { NodeConfiguration } from './configuration.js';
import { defaultReasoning, projectReasoningEfforts, providerProfiles } from './providers.js';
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
interface CatalogEntry { provider: string; display_name?: string; models: { id: string; name?: string; contextWindow?: number; maxTokens?: number; inputModalities?: string[]; reasoning?: ModelDefinition['reasoning'] }[] }
export interface DiscoveredModel { id: string; name?: string; context_window?: number; max_tokens?: number; input?: ('text' | 'image')[] }
export type SetupRequest = NodeParams<'node.setup.request'>;
interface Credential { record?: { kind: string; key?: string } | null; preserve?: boolean }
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

function verificationTargets(provider: ModelProvider, previous: ModelProvider | undefined, keyChanged: boolean) {
  if (!previous || keyChanged || provider.base_url !== previous.base_url || provider.protocol !== serviceProtocol(previous)) {
    return provider.models;
  }
  // Match within this service by upstream ID. Labels, order and removals do not change a model request.
  const existing = new Map(previous.models.map(model => [model.id ?? model.name, model]));
  return provider.models.filter(model => {
    const old = existing.get(model.id ?? model.name);
    return !old || old.name !== model.name || old.context_window !== model.context_window || old.max_tokens !== model.max_tokens
      || !isDeepStrictEqual(old.input, model.input)
      || !isDeepStrictEqual(projectReasoningEfforts(old), projectReasoningEfforts(model));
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
  private catalog?: Promise<CatalogEntry[]>;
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
    const selected = this.configuration.value.llm.providers.flatMap(p => p.models).find(m => m.name === model);
    if (!selected) return false;
    const expected = defaultReasoning(selected);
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
  ) {
    this.unsubscribe = runtime.onNotification((method, value) => {
      if (method !== 'model.setup.notice') return;
      if (value.id === this.operation?.id && this.pending) this.operation = { ...value };
    });
  }
  /** An in-flight credential/provider change must finish before a process update. */
  get busy(): boolean { return !!this.pending || !!this.rollback || this.committing; }
  /** Whether the next ordinary launch must restore an interrupted provider change. */
  get needsRecovery(): boolean { return !!this.rollback; }
  /** Inspect or mutate one computer; optimistic revisions fence drafts from other pages. */
  async handle(input: SetupRequest, protectedRequest = false) {
    // Serve static zero-DSH catalog unless this action actually needs live DSH provider metadata.
    const staticCatalog = BUILTIN_MODEL_CATALOG as unknown as CatalogEntry[];
    const existingForCatalog = input.provider
      ? this.configuration.value.llm.providers.find(provider => provider.name === input.provider)
      : undefined;
    const needsLiveDshCatalog = input.action === 'login'
      || ((input.action === 'save' || input.action === 'verify_save')
        && (existingForCatalog ? Boolean(existingForCatalog.native) : Boolean(input.source && input.source !== 'custom')));
    let catalog: CatalogEntry[] = staticCatalog;
    let catalogError = false;
    if (needsLiveDshCatalog) {
      const pending = this.catalog ??= this.runtime.request('model.setup.catalog', {})
        .then(value => value as CatalogEntry[]);
      try {
        catalog = await pending;
      } catch {
        if (this.catalog === pending) this.catalog = undefined;
        catalogError = true;
        catalog = staticCatalog;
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
    return {
      usage_revision: usage.revision,
      revision: this.configuration.modelRevision,
      services: llm.providers.map(provider => ({
        provider: provider.name,
        display_name: provider.display_name ?? provider.name,
        native: Boolean(provider.native),
        source: provider.native ? provider.name : 'custom',
        protocol: serviceProtocol(provider),
        base_url: provider.base_url,
        credential_stored: Boolean(provider.credential_stored || provider.api_key),
        models: provider.models.map(model => {
          const projectedEfforts = !provider.native ? projectReasoningEfforts(model) : undefined;
          return {
            ...model,
            usage: usage.usages.get(model.name) ?? [],
            id: model.id ?? model.name,
            ...(projectedEfforts ? { reasoning_efforts: projectedEfforts } : {}),
          };
        }),
      })),
      models: llm.providers.flatMap(provider => provider.models.map(model => ({ provider: provider.name, model: model.name, display_name: model.display_name ?? model.id ?? model.name }))),
      catalog,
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
          const credential = await this.requestRuntime('model.setup.credential', { provider: existing.name }) as Credential;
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
  private start(input: SetupRequest, catalog: CatalogEntry[], protectedRequest:boolean) {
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
          // Installed models inherit their native descriptors. Supplementary entries carry their own.
          ...(entry.reasoning ? { context_window: entry.contextWindow, input: ['text', 'image'], reasoning: entry.reasoning } : {}),
        })),
      };
    } else {
      if (previous?.name === 'openai-codex') invalid('Subscription services use the login flow');
      const source = previous ? (previous.native ? previous.name : 'custom') : input.source ?? 'custom';
      if (source !== 'custom' && !catalog.some(item => item.provider === source && item.provider !== 'openai-codex')) invalid('Choose an installed API service');
      if (!previous && current.providers.some(item => item.name === source)) invalid('This service is already configured. Edit its connection or add a custom service.');
      const name = previous?.name ?? (source === 'custom' ? `nano-${randomUUID()}` : source);
      const base = input.base_url?.trim();
      if (source === 'custom' && !base) invalid('Enter an API base URL');
      if (base) parseHttpBaseUrl(base);
      if ((source === 'custom' || input.protocol) && !SUPPORTED_PROTOCOLS.has(input.protocol as ModelProtocol)) invalid('Choose an API protocol');
      const effectiveProtocol = input.protocol as ModelProtocol | undefined;
      if (!input.models?.length) invalid('Add at least one model');
      const reserved = new Set(current.providers.flatMap(p => p.models.map(m => m.name)));
      const claimed = new Set<string>();
      const ids = new Set<string>();
      const models: ModelDefinition[] = input.models!.map(model => {
        const id = model.id?.trim();
        if (!id || id.length > 200 || ids.has(id)) invalid('Model IDs must be nonempty and unique within this service');
        ids.add(id);
        for (const count of [model.context_window, model.max_tokens]) if (count !== undefined && (!Number.isSafeInteger(count) || count <= 0)) invalid('Token limits must be positive whole numbers');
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
          context_window: model.context_window,
          max_tokens: model.max_tokens,
          input: model.input,
        };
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
    if (!provider.native) return;
    const byId = new Map((resolvedModels ?? []).map(item => [item.id, item.reasoning]));
    for (const model of provider.models) {
      if (model.reasoning === 'fixed' || model.extra_request_body || model.reasoning_efforts) continue;
      const modelId = model.id ?? model.name;
      const resolved = byId.get(modelId);
      if (resolved?.levels.length) {
        model.reasoning = {
          ...(resolved.default ? { default: resolved.default } : {}),
          levels: [...resolved.levels],
        };
      } else if (provider.name !== 'openai-codex') {
        delete model.reasoning;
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
    const efforts = (models: ModelDefinition[]) => Object.fromEntries(models.flatMap(model => {
      const effort = defaultReasoning(model);
      return effort ? [[model.id ?? model.name, effort === 'none' ? 'off' : effort]] : [];
    }));
    try {
      const profiles = providerProfiles(next).providers;
      if (input.action === 'login') {
        const result = await this.requestRuntime('model.setup.test', { id: operation.id, providers: profiles, provider: provider.name, model: input.model, reasoning_efforts: efforts(provider.models), login: true }) as { cancelled?: boolean; resolved_models?: ProbeResult['resolved_models'] };
        if (result.cancelled) { this.operation = { id: operation.id, state: 'cancelled' }; return; }
        loginTested = true;
        tested = provider.models.filter(m => m.id === input.model).map(m => m.name);
        this.applyResolvedNativeReasoning(provider, result.resolved_models);
        await this.configuration.persistModels(next, input.revision, { apply: async () => { signal.throwIfAborted(); this.committing = true; }, rollback: async () => { await this.runtime.request('model.setup.finish', { commit: false }); } });
      } else {
        // Brand-new custom services have a fresh random ID and no stored credential to inspect before probing.
        const needsExistingCredential = Boolean(previous || provider.native || input.action === 'remove');
        const credential: Credential = needsExistingCredential
          ? await this.requestRuntime('model.setup.credential', { provider: provider.name }) as Credential
          : { record: null };
        const allowLocalPlaceholder = !provider.native;
        const storedKey = credential.record?.key && credential.record.key !== 'nano-local-proxy' ? credential.record.key : undefined;
        const saving = input.action === 'save' || input.action === 'verify_save';
        if (saving && previous && !input.api_key?.trim() && (previous.api_key || storedKey || previous.credential_stored) &&
            (previous.base_url ? new URL(previous.base_url).origin : '') !== (provider.base_url ? new URL(provider.base_url).origin : '')) {
          invalid('Enter an API key for the new address. The previous key cannot be sent to a different origin.');
        }
        const previousKey = previous?.api_key || storedKey;
        const realKey = input.api_key?.trim() || previousKey;
        const key = realKey || (allowLocalPlaceholder ? 'nano-local-proxy' : undefined);
        if (saving) {
          if (realKey || !provider.native) provider.credential_stored = Boolean(realKey);
          // stage writes the same key as the probe. A running child cannot inherit a newly named env var.
          if (key) delete (profiles[provider.name] as Record<string, unknown>).apiKeyEnv;
        }
        if (saving) {
          if (credential.preserve) invalid('This service uses subscription authorization');
          const targets = verificationTargets(provider, previous, realKey !== previousKey);
          if (targets.length) {
            const profile = { ...profiles[provider.name] as Record<string, unknown> };
            delete profile.apiKeyEnv;
            const probeResult = await this.probe({
              provider: provider.name,
              providers: { [provider.name]: profile },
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
            if (probeResult && 'resolved_models' in probeResult && probeResult.resolved_models) {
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
            if (touchesExisting || routes.length) release = await this.runtime.holdModelRoutes?.(operation.id);
            this.rollback = { provider: provider.name, providers: providerProfiles(this.configuration.value.llm).providers, ...credential };
            await this.requestRuntime('model.setup.stage', { id: operation.id, provider: provider.name, providers: profiles, ...(saving && key ? { api_key: key } : {}) });
            if (touchesExisting || routes.length) {
              this.rollback.routes = prior;
              await this.requestRuntime('model.setup.routes',{routes,registeredDshModels:registeredDshModelDescriptors({...this.configuration.value,llm:next})});
              changedAgents = routes.filter((route,i)=>route.revision !== prior[i]!.revision).map(route=>route.agentId);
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
