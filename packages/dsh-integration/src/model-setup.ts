import { pickDefaultReasoningLevel } from '@nano/product-contracts';
import type { ModelRoute } from './model-policy.js';
import { withStandaloneRetry } from './standalone-model-retry.js';
import type { Context } from '@deepseek-ai/cordis';
import { AuthorizationDeclinedError } from '@deepseek-ai/dsh-authorization';
import { credentialKey, credentialRef, type CredentialRecord } from '@deepseek-ai/dsh-credentials';
import type {} from '@deepseek-ai/dsh-settings';
import { type PiAiProviderProfile } from '@deepseek-ai/dsh-llm-pi-ai';
import { BlockAssembler, ReasoningEffortId, type LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm';
import { RpcError, type RpcDiagnosticData, type RpcPeer } from './rpc.js';

import { BUILTIN_MODEL_CATALOG, type BuiltinModelCatalogModel } from '@nano/product-contracts/builtin-model-catalog';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { markSyncedDeepSeek, officialDeepSeek, piAiProfiles } from './provider-profiles.js';

type Profiles = Record<string, PiAiProviderProfile & {
  legacyDeepSeek?: boolean;
  effortOverrides?: Record<string, Record<string,string>>;
}>;
type SavedCredential = {record?: CredentialRecord | null; legacyRecord?: CredentialRecord | null};
const deepSeekRef = credentialRef('DEEPSEEK_API_KEY');
const piKey = (provider: string) => credentialKey('llm-pi-ai', provider);
const bundledDeepSeek = BUILTIN_MODEL_CATALOG.find(item => item.provider === officialDeepSeek)!;

interface Candidate { id: string; providers: Profiles; provider: string; model?: string; models?: string[]; reasoning_efforts?: Record<string,string>; login?: boolean; api_key?: string }
interface DiscoverInput { base_url: string; protocol: 'openai-completions' | 'anthropic-messages' | 'openai-responses' | 'google-generative-ai'; api_key?: string }
interface Transaction { abort: AbortController; previous: Profiles; candidate: Candidate; tested: boolean; keyWritten: boolean; saved?: SavedCredential }

export interface ResolvedModelReasoning {
  id: string;
  reasoning?: { default?: string; levels: string[] };
}

/** Classify upstream verification or discovery errors into redacted, closed-set diagnostics. */
export function classifyModelError(
  error: unknown,
  context: { protocol?: string; baseURL?: string; model?: string; operation: 'test' | 'discover' },
): RpcDiagnosticData {
  const rec = error && typeof error === 'object' ? (error as Record<string, unknown>) : undefined;
  const code = typeof rec?.code === 'string' ? rec.code : '';
  const rawMessage = typeof rec?.message === 'string'
    ? rec.message
    : error instanceof Error
      ? error.message
      : '';
  let httpStatus: number | undefined;
  if (typeof rec?.status === 'number' && Number.isInteger(rec.status) && rec.status >= 100 && rec.status <= 599) {
    httpStatus = rec.status;
  } else {
    const statusMatch = /^([45]\d\d)\b/.exec(rawMessage.trim())
      ?? /\banswered\s+([45]\d\d)\b/i.exec(rawMessage)
      ?? /\bstatus(?:\s+code)?[:\s]+([45]\d\d)\b/i.exec(rawMessage);
    if (statusMatch) {
      const parsed = Number(statusMatch[1]);
      if (Number.isInteger(parsed) && parsed >= 100 && parsed <= 599) httpStatus = parsed;
    }
  }
  const withMeta = (diagnostic_code: string): RpcDiagnosticData => ({
    diagnostic_code,
    ...(httpStatus !== undefined ? { http_status: httpStatus } : {}),
    ...(context.model ? { failed_model: context.model } : {}),
  });

  if (context.operation === 'discover' && code === 'DISCOVERY_UNSUPPORTED') {
    return withMeta('discovery_unsupported');
  }

  if (httpStatus === 403) return withMeta('access_denied');

  const isAnthropicTrailingV1 = context.protocol === 'anthropic-messages'
    && typeof context.baseURL === 'string'
    && /\/v1\/?$/i.test(context.baseURL.trim());
  const nonJsonHtml = /did not answer with json|<html\b|<!doctype\b|\bnginx\b|basic realm/i.test(rawMessage);
  if (isAnthropicTrailingV1 && (httpStatus === 404 || httpStatus === 405 || nonJsonHtml)) {
    return withMeta('anthropic_base_url_v1');
  }

  const isModelNotFound = (httpStatus === 400 || httpStatus === 404 || code === 'INVALID_REQUEST' || code === 'PI_AI_ERROR')
    && (/\bmodel_not_found\b|\bunknown model\b|\bunsupported model\b|\binvalid model\b|\bmodel\b[^.\n]{0,80}\b(?:not found|does not exist|not available|not supported|not allowed|unavailable)\b|\b(?:not found|does not exist)\b[^.\n]{0,80}\bmodel\b/i.test(rawMessage));
  if (isModelNotFound) {
    return withMeta('model_not_found');
  }

  if (code === 'AUTH' || code === 'MISSING_CREDENTIAL' || code === 'INVALID_CREDENTIAL' || httpStatus === 401) {
    return withMeta('auth_failed');
  }

  if (httpStatus === 404 || httpStatus === 405 || (context.operation === 'discover' && /did not answer with json/i.test(rawMessage))) {
    return withMeta('endpoint_not_found');
  }

  if (code === 'QUOTA' || code === 'ACCOUNT_QUOTA' || code === 'RATE_LIMIT' || httpStatus === 429) {
    return withMeta('quota_or_rate_limited');
  }

  if (code === 'INVALID_REQUEST' || httpStatus === 400 || httpStatus === 422) {
    return withMeta('invalid_request');
  }

  if (code === 'SERVER' || (httpStatus !== undefined && httpStatus >= 500)) {
    return withMeta('upstream_server_error');
  }

  if (code === 'TIMEOUT' || /\btime(?:d)?\s*out\b|\btimeout\b/i.test(rawMessage)) {
    return withMeta('verification_timeout');
  }

  if (code === 'TRANSPORT' || /could not reach|\bECONNREFUSED\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bEHOSTUNREACH\b|\bENETUNREACH\b|\bECONNRESET\b|\bCERT_|TLS|SSL|fetch failed/i.test(rawMessage)) {
    return withMeta('network_unreachable');
  }

  if (code === 'EMPTY_RESPONSE' || rawMessage === 'Model did not return text') {
    return withMeta('empty_response');
  }

  return withMeta('connection_failed');
}

function reasoningOf(info: LlmResolvedModelInfo) {
  const efforts = info?.reasoning?.efforts;
  if (!efforts?.some(effort => effort.id !== 'off')) return undefined;
  const levels = efforts.map(effort => String(effort.id));
  const defaultEffort = info.reasoning?.defaultEffort ? String(info.reasoning.defaultEffort) : undefined;
  return {
    ...(defaultEffort && levels.includes(defaultEffort) ? { default: defaultEffort } : {}),
    levels,
  };
}

/** Resolve DSH-reported reasoning metadata for one configured provider/model pair. */
export async function resolveModelReasoningInfo(
  ctx: Context,
  provider: string,
  modelId: string,
): Promise<{ default?: string; levels: string[] } | undefined> {
  if (typeof ctx.llm?.resolveModelInfo !== 'function') return undefined;
  try {
    const info = await ctx.llm.resolveModelInfo(provider, modelId);
    return reasoningOf(info);
  } catch {
    return undefined;
  }
}

/** Expose native model configuration/authentication through the existing stdio seam. */
export class NativeModelSetup {
  private providers: Profiles = {};
  private configured = false;
  /** Current explicit provider metadata for a temporary native inspection. */
  get inspectionProviders(): Profiles | undefined {return this.configured ? structuredClone(this.providers) : undefined;}
  private transaction?: Transaction;
  constructor(private readonly ctx: Context, private readonly peer: Pick<RpcPeer, 'handle' | 'notify'>,
    private readonly onChanged?: (providers: Profiles) => Promise<void> | void,
    private readonly onCommitted?: (provider: string, refreshDefault: (route: ModelRoute) => void) => Promise<void>) {
    const probes = new Map<string,AbortController>();
    peer.handle('model.setup.cancelVerify', value => {
      probes.get((value as {operationId:string}).operationId)?.abort();
      return {};
    });
    peer.handle('model.setup.verify', async value => {
      const {operationId,provider,model,reasoningEffort,deadlineAt} = value as {
        operationId:string;provider:string;model:string;reasoningEffort?:string;deadlineAt:number;
      };
      const controller = new AbortController();
      const remaining = deadlineAt - Date.now();
      if (remaining <= 0) return {code:'verification_timeout'};
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(remaining)]);
      probes.set(operationId,controller);
      try {
        // Use the live provider credentials, without a session, route mutation, tools or fallback.
        const assembly = new BlockAssembler();
        await withStandaloneRetry({purpose:'model-verification', timeoutMs:remaining, singleAttempt:true}, async () => {
          for await (const chunk of this.ctx.llm.stream({
            provider,model,signal,maxTokens:128,
            reasoningEffort:this.nativeEffort(provider,model,reasoningEffort),
            messages:[{role:'user',content:[{type:'text',text:'Reply with the single word READY.'}]}],
          })) assembly.push(chunk);
        });
        if (assembly.finish.kind === 'error') throw assembly.finish.failure;
        if (assembly.finish.kind === 'aborted') return {code:'connection_failed'};
        return assembly.blocks().some(b => b.type === 'text' && b.text.trim()) ? {} : {code:'empty_response'};
      } catch (error) {
        return {code:signal.aborted ? 'verification_timeout' : classifyModelError(error,{model,operation:'test'}).diagnostic_code};
      } finally { probes.delete(operationId); }
    });
    ctx.on('llm/models-updated', provider => {
      // Only invalidate here. Node waits for commit or rollback before it
      // reads, so a concurrent login cannot swallow the sole change event.
      if (provider === officialDeepSeek && this.providers[provider]) this.catalogChanged();
    });
    peer.handle('model.setup.catalog', value => this.catalog((value as {provider?: string}).provider));
    peer.handle('model.setup.discover', value => this.discoverEndpoint(value as DiscoverInput));
    peer.handle('model.setup.snapshot', () => this.snapshot());
    peer.handle('model.setup.sync', value => this.sync(value as Awaited<ReturnType<NativeModelSetup['snapshot']>>));
    peer.handle('model.setup.credential', async value => {
      const saved = await this.credential((value as {provider: string}).provider);
      return saved.record && saved.record.kind !== 'api-key' ? {preserve: true} : saved;
    });
    peer.handle('model.setup.restore', async value => {
      const snapshot = value as SavedCredential & {provider: string; providers: Profiles; preserve?: boolean};
      if (!snapshot.preserve) await this.writeCredential(snapshot.provider, snapshot);
      await this.apply(snapshot.providers);
      this.transaction = undefined;
      if (snapshot.provider === officialDeepSeek && this.providers[officialDeepSeek]) this.catalogChanged();
      return {};
    });
    peer.handle('model.setup.stage', value => this.stage(value as Candidate));
    peer.handle('model.setup.test', value => this.test(value as Candidate));
    peer.handle('model.setup.finish', value => this.finish((value as { commit: boolean }).commit));
    peer.handle('model.setup.cancel', () => { this.transaction?.abort.abort(); return {}; });
    ctx.effect(() => () => { this.transaction?.abort.abort(); });
  }
  /** A staged or testing provider transaction must finish before an update. */
  get busy(): boolean { return !!this.transaction; }
  /** Only a confirmed former official route owns the legacy record and stored session alias. */
  get legacyDeepSeek(): boolean { return this.providers[officialDeepSeek]?.legacyDeepSeek === true; }

  /** Return only user-declared restrictions. An empty map means fixed reasoning. */
  effortMap(provider: string, model: string) {
    return this.providers[provider]?.effortOverrides?.[model];
  }

  /** Read a retained conversation budget without replacing the native provider's model directory. */
  replyLimit(provider: string, model: string): number | undefined {
    return provider === officialDeepSeek
      ? this.providers[provider]?.models?.find(entry => entry.id === model)?.maxTokens
      : undefined;
  }

  /** Convert product choices at the DSH boundary, keeping saved references and commands unchanged. */
  nativeEffort(provider: string, model: string, effort?: string) {
    if (!effort) return undefined;
    const map = this.effortMap(provider, model);
    if (map && !Object.hasOwn(map, effort)) throw new Error('Unsupported reasoning effort for this model');
    return ReasoningEffortId(map?.[effort] ?? effort);
  }

  private async credential(provider: string): Promise<SavedCredential> {
    const store = this.ctx.credentials;
    if (provider !== officialDeepSeek) return {record: await store.readRecord(piKey(provider)) ?? null};
    const resolved = await store.resolve(deepSeekRef);
    // An inherited key is never a managed file value, even during rollback or PA sync.
    return {
      record: resolved?.source === 'file' ? {kind: 'api-key', key: resolved.value} : null,
      ...(this.legacyDeepSeek && {legacyRecord: await store.readRecord(piKey('deepseek')) ?? null}),
    };
  }

  private async writeCredential(provider: string, saved: SavedCredential): Promise<void> {
    const store = this.ctx.credentials;
    if (provider === officialDeepSeek) {
      if (saved.record?.kind === 'api-key' && saved.record.key) await store.set(deepSeekRef, saved.record.key);
      else await store.unset(deepSeekRef);
      if (saved.legacyRecord === undefined) return;
      return this.writeCredential('deepseek', {record: saved.legacyRecord});
    }
    const key = piKey(provider);
    if (saved.record) await store.modifyRecord(key, async () => saved.record!);
    else await store.deleteRecord(key);
  }

  /** Node YAML is authoritative on every cold initialization, including an empty map. */
  async apply(providers: Profiles): Promise<void> {
    const piAi = piAiProfiles(providers);
    if (providers[officialDeepSeek]?.legacyDeepSeek && !piAi.deepseek) {
      const ref = await this.ctx.credentials.resolve(deepSeekRef);
      if (ref?.source !== 'file') {
        const old = await this.ctx.credentials.readRecord(piKey('deepseek'));
        if (old?.kind === 'api-key' && old.key) await this.ctx.credentials.set(deepSeekRef, old.key);
      }
    }
    await this.ctx.settings.mutate('llm-pi-ai', [{ op: 'set', path: ['providers'], value: piAi }]);
    this.providers = structuredClone(providers);
    this.configured = true;
    await this.onChanged?.(piAi);
  }

  /** Export only approved model routes and their credentials to a trusted sibling host. */
  async snapshot() {
    const records: Record<string, CredentialRecord | null> = {};
    let legacyDeepSeekRecord: CredentialRecord | null | undefined;
    for (const provider of Object.keys(this.providers)) {
      const saved = await this.credential(provider);
      records[provider] = saved.record ?? null;
      if (provider === officialDeepSeek) legacyDeepSeekRecord = saved.legacyRecord;
    }
    return {providers: structuredClone(this.providers), records,
      ...(legacyDeepSeekRecord !== undefined && {legacyDeepSeekRecord})};
  }

  /** Apply a host-issued provider snapshot; no Agent configuration or plugin code crosses. */
  async sync(snapshot: {providers: Profiles; records: Record<string, CredentialRecord | null>; legacyDeepSeekRecord?: CredentialRecord | null}) {
    // A cold PA receives sync before initialize. Its old managed slots cannot
    // be inferred from this.providers, and a manually configured ref is not ours.
    const home = process.env.DSH_HOME!;
    const marker = join(home, '.nano-deepseek-sync');
    const prior = await readFile(marker, 'utf8').catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    const official = snapshot.providers[officialDeepSeek];
    const legacy = official?.legacyDeepSeek && !Object.hasOwn(snapshot.providers, 'deepseek');
    if (official) {
      const record = snapshot.records[officialDeepSeek] ?? null;
      const old = snapshot.legacyDeepSeekRecord;
      await markSyncedDeepSeek(home, !!legacy);
      await this.writeCredential(officialDeepSeek, {record, ...(legacy && {legacyRecord: old === undefined ? record : old})});
    } else if (prior || this.providers[officialDeepSeek]) {
      await this.writeCredential(officialDeepSeek, {record:null});
    }
    if (!legacy && !Object.hasOwn(snapshot.providers, 'deepseek') && (prior === 'legacy' || this.legacyDeepSeek)) {
      await this.writeCredential('deepseek', {record:null});
    }
    if (prior && !official) await rm(marker, {force:true});
    for (const provider of new Set([...Object.keys(this.providers), ...Object.keys(snapshot.providers)])) {
      if (provider === officialDeepSeek || (legacy && provider === 'deepseek')) continue;
      await this.writeCredential(provider, {record:snapshot.records[provider] ?? null});
    }
    const previous = this.providers;
    await this.apply(snapshot.providers);
    for (const provider of Object.keys(previous)) {
      if (JSON.stringify(previous[provider]) === JSON.stringify(this.providers[provider])) continue;
      await this.committed(provider, previous);
    }
    return {};
  }

  private async deepSeekModels(): Promise<readonly BuiltinModelCatalogModel[]> {
    const models = await this.ctx.llm.listModels(officialDeepSeek);
    // An authenticated empty listing can mean that every model requires
    // a newer client. DSH owns the fallback for an unavailable listing.
    if (!models.length && !await this.ctx.credentials.resolve(deepSeekRef)) return bundledDeepSeek.models;
    return Promise.all(models.map(async model => {
      const info = await this.ctx.llm.resolveModelInfo(officialDeepSeek, model.id);
      return {id: model.id, name: model.name, contextWindow: info.context?.contextWindow, maxTokens: info.defaultMaxTokens,
        inputModalities: info.inputModalities?.filter((m): m is 'text'|'image' => m === 'text' || m === 'image'),
        reasoning: reasoningOf(info)};
    }));
  }

  private async discoverEndpoint(input: DiscoverInput) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('timeout')), 20_000);
    try {
      const discovered = await this.ctx.llm.discoverModels(
        'llm-pi-ai',
        {
          baseURL: input.base_url,
          api: input.protocol,
          ...(input.api_key ? { apiKey: input.api_key } : {}),
        },
        controller.signal,
      );
      return {
        models: discovered.map(model => {
          const inputModalities = model.inputModalities?.filter((m): m is 'text' | 'image' => m === 'text' || m === 'image');
          return {
            id: model.id,
            ...(model.name ? { name: model.name } : {}),
            ...(typeof model.contextWindow === 'number' && Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0 ? { context_window: model.contextWindow } : {}),
            ...(typeof model.maxTokens === 'number' && Number.isSafeInteger(model.maxTokens) && model.maxTokens > 0 ? { max_tokens: model.maxTokens } : {}),
            ...(inputModalities && inputModalities.length > 0 ? { input: inputModalities } : {}),
          };
        }),
      };
    } catch (error) {
      const diagnostic = controller.signal.aborted
        ? { diagnostic_code: 'verification_timeout' }
        : classifyModelError(error, { protocol: input.protocol, baseURL: input.base_url, operation: 'discover' });
      throw new RpcError(-32000, 'Model discovery failed', diagnostic);
    } finally {
      clearTimeout(timer);
    }
  }
  private catalogChanged() {
    this.peer.notify('model.setup.catalogChanged', {provider: officialDeepSeek});
  }

  private async catalog(provider?: string) {
    const catalog = provider ? BUILTIN_MODEL_CATALOG.filter(entry => entry.provider === provider) : BUILTIN_MODEL_CATALOG;
    if ((provider && provider !== officialDeepSeek) || !this.providers[officialDeepSeek]) return catalog;
    const models = await this.deepSeekModels();
    return catalog.map(item => item.provider === officialDeepSeek ? {...item, models} : item);
  }

  private async stage(candidate: Candidate) {
    if (this.transaction) throw new Error('A model setup operation is already running');
    const saved = await this.credential(candidate.provider);
    if (saved.record && saved.record.kind !== 'api-key' && candidate.api_key) throw new Error('Cannot replace subscription authorization');
    const removed = !candidate.providers[candidate.provider] && saved.record?.kind === 'api-key';
    this.transaction = {abort: new AbortController(), previous: structuredClone(this.providers), candidate, tested: true,
      keyWritten: !!candidate.api_key || removed, saved};
    const record = candidate.api_key ? {kind: 'api-key' as const, key: candidate.api_key} : null;
    delete candidate.api_key;
    if (record || removed) {
      await this.writeCredential(candidate.provider, {record, ...(saved.legacyRecord !== undefined && {legacyRecord: record})});
    }
    await this.apply(candidate.providers);
    return {};
  }
  private notice(candidate: Candidate, state: 'waiting' | 'testing', data: { message?: string; code?: string; url?: string; model?: string } = {}) {
    this.peer.notify('model.setup.notice', { id: candidate.id, state, ...data });
  }
  private async test(candidate: Candidate): Promise<{ cancelled?: boolean; resolved_models?: ResolvedModelReasoning[]; deepseek_models?: readonly BuiltinModelCatalogModel[] }> {
    if (this.transaction) throw new Error('A model setup operation is already running');
    // The first-run path adds routes; editing one used by an Agent belongs to configuration management.
    if (Object.hasOwn(this.providers, candidate.provider)) throw new Error('This provider is already configured');
    const transaction: Transaction = { abort: new AbortController(), previous: structuredClone(this.providers), candidate, tested: false, keyWritten: false };
    this.transaction = transaction;
    const providerProfile = candidate.providers[candidate.provider] as { api?: string; baseURL?: string } | undefined;
    let currentModel: string | undefined;
    try {
      if (candidate.login) {
        if (candidate.provider !== 'openai-codex') throw new Error('Unsupported subscription provider');
        const known = BUILTIN_MODEL_CATALOG.find(item => item.provider === candidate.provider)!.models;
        if (!known.some(model => model.id === candidate.model)) throw new Error('Choose an installed Codex model');
        const result = await this.ctx.authorization.begin({
          key: piKey(candidate.provider), method: 'oauth', signal: transaction.abort.signal,
          interaction: {
            notify: notice => this.notice(candidate, 'waiting', notice),
            prompt: async prompt => {
              // Device authorization works from a hosted IM and opens no callback listener on the node.
              if (prompt.kind === 'select' && prompt.options.some(option => option.id === 'device_code')) return 'device_code';
              throw new AuthorizationDeclinedError('This setup supports device-code authorization');
            },
          },
        });
        if (result.status === 'cancelled') transaction.abort.abort();
      } else {
        if (candidate.provider === officialDeepSeek) {
          if (candidate.api_key) {
            transaction.saved = await this.credential(candidate.provider);
            await this.writeCredential(candidate.provider, {record:{kind:'api-key', key:candidate.api_key}});
          }
        } else if (candidate.api_key) await this.ctx.credentials.modifyRecord(piKey(candidate.provider), async current => {
          if (current) throw new Error('A credential already exists for this new route');
          return { kind: 'api-key', key: candidate.api_key };
        });
        transaction.keyWritten = Boolean(candidate.api_key);
      }
      // Do not keep the supplied key in the operation record beyond the local write.
      delete candidate.api_key;
      transaction.abort.signal.throwIfAborted();
      await this.apply(candidate.providers);
      const models = candidate.models ?? [candidate.model!];
      for (const model of models) {
        currentModel = model;
        const effort = candidate.reasoning_efforts?.[model];
        this.notice(candidate, 'testing', candidate.login ? {} : { model });
        const assembly = new BlockAssembler();
        await withStandaloneRetry({ timeoutMs: 45_000, purpose: 'model-verification', singleAttempt: !!candidate.models || !!candidate.login }, async () => {
          for await (const chunk of this.ctx.llm.stream({
            provider: candidate.provider, model, maxTokens: 128,
            reasoningEffort:this.nativeEffort(candidate.provider,model,effort),
            messages: [{ role: 'user', content: [{ type: 'text', text: 'Reply with the single word READY.' }] }],
            signal: transaction.abort.signal,
          })) assembly.push(chunk);
        });
        if (assembly.finish.kind === 'error') throw assembly.finish.failure;
        if (assembly.finish.kind === 'aborted') throw new Error('Model verification aborted');
        if (!assembly.blocks().some(block => block.type === 'text' && block.text.trim())) {
          throw { code: 'EMPTY_RESPONSE', message: 'Model did not return text' };
        }
      }
      transaction.abort.signal.throwIfAborted();
      const reasoningTargets = candidate.login
        ? BUILTIN_MODEL_CATALOG.find(item => item.provider === candidate.provider)!.models.map(m => m.id)
        : models;
      const resolvedModels: ResolvedModelReasoning[] = [];
      for (const model of reasoningTargets) {
        const reasoning = await resolveModelReasoningInfo(this.ctx, candidate.provider, model);
        if (reasoning) resolvedModels.push({ id: model, reasoning });
      }
      transaction.tested = true;
      return {
        ...(resolvedModels.length && {resolved_models: resolvedModels}),
        ...(candidate.provider === officialDeepSeek && {deepseek_models: await this.deepSeekModels()}),
      };
    } catch (error) {
      delete candidate.api_key;
      const cancelled = transaction.abort.signal.aborted;
      await this.finish(false);
      if (cancelled) return { cancelled: true };
      const diagnostic = classifyModelError(error, {
        protocol: providerProfile?.api,
        baseURL: providerProfile?.baseURL,
        model: currentModel,
        operation: 'test',
      });
      // Provider exceptions can include request headers or body. Never serialize raw text into product RPC.
      throw new RpcError(-32000, 'Model connection verification failed', diagnostic);
    }
  }
  private async committed(provider: string, previous: Profiles) {
    const profile = this.providers[provider];
    if (!profile || !this.onCommitted) return;
    // Node blocks edits that invalidate an explicit Agent choice. A removed
    // service default can therefore be recalculated without editing the Agent.
    const choices = (source: Profiles, id: string) => source[provider]?.effortOverrides?.[id] ??
      source[provider]?.models?.find(model => model.id === id)?.reasoningEfforts;
    await this.onCommitted(provider, route => {
      if (route.provider !== provider || !route.reasoningEffort) return;
      const prevChoices = choices(previous, route.model);
      const current = choices(this.providers, route.model);
      if (!current && !prevChoices) return;
      // Never silently replace a saved effort when the model's choice map did not change
      // or when the effort was already unsupported before this provider edit.
      if (JSON.stringify(prevChoices) === JSON.stringify(current)) return;
      if (prevChoices && !Object.keys(prevChoices).includes(route.reasoningEffort)) return;
      const levels = Object.keys(current ?? {});
      if (levels.includes(route.reasoningEffort)) return;
      if (levels.length) route.reasoningEffort = pickDefaultReasoningLevel(levels);
      else delete route.reasoningEffort;
    });
  }
  private async finish(commit: boolean): Promise<void> {
    const transaction = this.transaction;
    if (!transaction) return;
    if (commit && !transaction.tested) throw new Error('Model verification has not completed');
    try {
      if (!commit) {
        if (transaction.keyWritten) await this.writeCredential(transaction.candidate.provider, transaction.saved ?? {});
        await this.apply(transaction.previous);
      }
    } finally { this.transaction = undefined; }
    // Never retire a valid selection for a staged or rolled-back service.
    if (commit) await this.committed(transaction.candidate.provider, transaction.previous);
    // Verification used a separate, disposable runtime. Start following the
    // committed credential in the ordinary runtime before the first chat.
    if (transaction.candidate.provider === officialDeepSeek && this.providers[officialDeepSeek] &&
        (transaction.keyWritten || !transaction.previous[officialDeepSeek])) this.catalogChanged();
  }
}
