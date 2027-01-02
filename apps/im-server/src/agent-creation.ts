import {compatibleWorkerRuntimes, inspectionTimeouts, selectMainRuntime, isMainAgentRuntime, type MainAgentRuntime} from '@nano/product-contracts';
import {singleThreadCreationEnabled, changeCapability, definitionsForRole, effectiveFeatures, featureDependencies} from '@nano/product-contracts/capabilities';
import {one, fail, type ImContext, type Row} from './context.js';
import {isSoloPersonalOnly} from './identity.js';
import {candidateFingerprint, normalizeMainRuntimeTransition, profileResponse, optionalText, stringList} from './control.js';
import {configurationOperations} from './configuration-assembly.js';
import {readAgentProfile, readConfigOperation} from './configuration-records.js';
import {storedConfigurationCandidate, type ConfigurationCandidate, type CreateConfigurationInput} from './configuration-input.js';
import {settingsConnection, requireSettingsNodeOnline} from './agent-settings.js';
import {catalogReads, type CatalogScope} from './catalog-reads.js';
import type {NodeCapabilities} from '@nano/product-contracts/node-rpc';
import {isRecord} from './node-rpc-values.js';

/** Enforce availability before accepting a new request, never when replaying it. */
export function requireCreationMode(mode: string | null | undefined) {
  if (!singleThreadCreationEnabled && mode === 'single_thread')
    fail(422, {code:'single_thread_creation_disabled',message:'New agents must use global mode.'});
}

/** Keep creation and catalog reads within the owning account's node directory. */
export function requireOwnedNode(ctx: ImContext, id: string, owner: string): Row {
  const node = one(ctx.db,'SELECT * FROM nodes WHERE node_id=? AND owner_id=? AND revoked_at IS NULL',id,owner);
  if (!node) fail(404,'node_id not found');
  return node;
}

function pluginTitle(value: unknown): string | Record<string, string> | null {
  const direct = optionalText(value);
  if (direct) return direct;
  if (!isRecord(value)) return null;
  const entries = Object.entries(value).flatMap(([key, item]) => {
    const text = optionalText(item);
    return text ? [[key, text] as const] : [];
  });
  return entries.length ? Object.fromEntries(entries) : null;
}

export function allowlistOptions(value: unknown): Row[] {
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const entry = typeof item === "string" ? { name: item } : item;
    if (!entry || !optionalText(entry.name)) return [];
    const bundle = optionalText(entry.plugin_bundle);
    const title = pluginTitle(entry.plugin_title);
    return [
      {
        name: entry.name.trim(),
        description: typeof entry.description === "string" ? entry.description.trim() : "",
        default_on: !!entry.default_on,
        ...(typeof entry.enabled === "boolean" ? {enabled: entry.enabled} : {}),
        location: optionalText(entry.location),
        source_group: ["workspace", "global", "compatibility"].includes(entry.source_group)
          ? entry.source_group
          : null,
        ...(bundle ? {plugin_bundle: bundle} : {}),
        ...(title ? {plugin_title: title} : {}),
      },
    ];
  });
}
export function modelOptions(value: unknown): Row[] {
  return (Array.isArray(value) ? value : []).flatMap((item) => {
    const entry = typeof item === "string" ? { name: item } : item;
    if (!entry || !optionalText(entry.name)) return [];
    const r = entry.reasoning;
    let reasoning: Row | null = null;
    if (r?.kind === "fixed") reasoning = { kind: "fixed" };
    else if (r?.kind === "selectable") {
      const levels = [...new Set(stringList(r.levels))];
      if (levels.length && levels.includes(r.default))
        reasoning = { kind: "selectable", levels, default: r.default };
    }
    return [
      {
        name: entry.name.trim(),
        provider: typeof entry.provider === "string" ? entry.provider : "",
        ...(optionalText(entry.display_name) ? {display_name: entry.display_name.trim()} : {}),
        ...(optionalText(entry.provider_display_name) ? {provider_display_name: entry.provider_display_name.trim()} : {}),
        reasoning,
      },
    ];
  });
}
export function featureOptions(value: unknown, workMode?: string): Row[] {
  return (Array.isArray(value) ? value : [])
    .filter((x) => x && typeof x.key === "string" && x.key)
    .filter((x) => !workMode || !Array.isArray(x.modes) || x.modes.includes(workMode))
    .map((x) => ({
      key: x.key,
      ...(Array.isArray(x.roles) ? { roles: stringList(x.roles) } : {}),
      ...(Array.isArray(x.modes) ? { modes: stringList(x.modes) } : {}),
      label_i18n: typeof x.label_i18n === "string" ? x.label_i18n : "",
      help_i18n: typeof x.help_i18n === "string" ? x.help_i18n : "",
      default_on: !!x.default_on,
      available: x.available !== false,
      requires: {features:stringList(x.requires?.features),tools:stringList(x.requires?.tools),skills:stringList(x.requires?.skills)},
    }));
}

/** Read the shared online catalog through `CatalogReads` so creation flows reuse warm entries.
 *
 * Args:
 *   ctx: IM service dependencies.
 *   id: Target computer selected from the owner directory.
 *   owner: Authenticated account owner.
 *   options: When `allowUnboundRequestFallback` is true, permits direct `gateway.request`
 *     for unit tests that stub `gateway.request` without opening a live WebSocket.
 * Returns:
 *   Raw node capabilities payload from `CatalogReads` or direct request.
 */
export async function readNodeCapabilitiesRaw(
  ctx: ImContext,
  id: string,
  owner: string,
  options?: { allowUnboundRequestFallback?: boolean; allowLegacyMockResponse?: boolean },
): Promise<NodeCapabilities> {
  const unwrapMock = (response: unknown): NodeCapabilities | null => {
    if (!isRecord(response)) return null;
    if (isRecord(response.capabilities)) return response.capabilities as unknown as NodeCapabilities;
    if ('skills' in response || 'tools' in response || 'models' in response || 'features' in response) {
      return response as unknown as NodeCapabilities;
    }
    if (options?.allowLegacyMockResponse && !('error_code' in response)) {
      return {} as NodeCapabilities;
    }
    return null;
  };
  requireOwnedNode(ctx, id, owner);
  let deadline: number | undefined;
  const timedOut = () => Object.assign(new Error('Catalog response timeout'), { statusCode: 504 });
  for (let attempt = 0; attempt < 2; attempt++) {
    const connection = settingsConnection(ctx, { owner_id: owner, node_id: id });
    if (!connection) {
      if (options?.allowUnboundRequestFallback) {
        const response = await ctx.gateway.request(id, 'node.capabilities.resolve', {});
        const unwrapped = unwrapMock(response);
        if (unwrapped) return unwrapped;
        fail(502, 'Node capabilities are unavailable');
      }
      fail(503, 'target_node_id is not connected');
    }
    const scope: CatalogScope = { owner_id: owner, node_id: id, node_epoch: connection.node_epoch, connection };
    let legacyFallback: NodeCapabilities | null = null;
    deadline ??= Date.now() + inspectionTimeouts(connection.managedWindows === true, true).rpcMs;
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw timedOut();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pending = catalogReads(ctx).read(scope, async (signal, requestId) => {
        const response = await ctx.gateway.request(id, 'node.capabilities.resolve', { request_id: requestId }, signal);
        if (isRecord(response?.capabilities)) return response.capabilities;
        if (options?.allowLegacyMockResponse) {
          legacyFallback = unwrapMock(response);
          if (legacyFallback) fail(502, 'Legacy mock capabilities response');
        }
        fail(502, 'Node capabilities are unavailable');
      });
      // The refresh already has its own deadline. After supersession, limit only
      // this caller's remaining wait; other readers still own the shared result.
      const result = attempt === 0 ? await pending : await Promise.race([
        pending,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(timedOut()), remaining); }),
      ]);
      requireOwnedNode(ctx, id, owner);
      if (!result.current() || settingsConnection(ctx, { owner_id: owner, node_id: id }) !== scope.connection) {
        fail(503, 'Catalog read superseded');
      }
      return result.capabilities;
    } catch (error) {
      if (legacyFallback) {
        catalogReads(ctx).invalidateNode(id);
        return legacyFallback;
      }
      const msg = String((error as { detail?: unknown; message?: string })?.detail ?? (error as { message?: string })?.message ?? '');
      const superseded = /Catalog (?:read superseded|request cancelled)/.test(msg);
      if (attempt === 0 && superseded && settingsConnection(ctx, { owner_id: owner, node_id: id })) {
        continue;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  fail(503, 'Catalog read superseded');
}

/** Read the shared online catalog without losing its binding fence.
 *
 * Args:
 *   ctx: IM service dependencies.
 *   id: Target computer selected from the owner directory.
 *   owner: Authenticated account owner.
 * Returns:
 *   Confirmed public models, Skills, tools, Features and inherited defaults.
 */
export async function readNodeCreationCapabilities(ctx: ImContext, id: string, owner: string): Promise<Row> {
  return creationCapabilitiesResponse(id, await readNodeCapabilitiesRaw(ctx, id, owner));
}

/** Include only an already confirmed, still-bound catalog in the owner’s initial page reads. */
export function cachedNodeCreationCapabilities(ctx: ImContext, id: string, owner: string): Row | undefined {
  const connection = settingsConnection(ctx, { owner_id: owner, node_id: id });
  if (!connection) return;
  const cached = catalogReads(ctx).peek({ owner_id: owner, node_id: id, node_epoch: connection.node_epoch, connection });
  return cached && creationCapabilitiesResponse(id, cached.capabilities);
}

function creationCapabilitiesResponse(id: string, r: NodeCapabilities): Row {
  return {
    node_id: id,
    models: modelOptions(r.models),
    skills: allowlistOptions(r.skills),
    tools: allowlistOptions(r.tools),
    features: featureOptions(r.features),
    fixed_tools: stringList(r.fixed_tools),
    inherited_approval_rules: r.inherited_approval_rules ?? null,
    platform_default_model: r.platform_default_model ?? null,
    tool_approval_model: r.tool_approval_model ?? null,
    ...(r.guardrail !== undefined ? { guardrail: r.guardrail } : {}),
    default_workspace_template: r.default_workspace_template ?? null,
    ...(Array.isArray(r.worker_runtimes) ? { worker_runtimes: r.worker_runtimes } : {}),
  };
}

/** Resolve the API and external engine directories supplied by the same target computer. */
export function nodeMainRuntime(catalog:NodeCapabilities, requested?:MainAgentRuntime, model?:string|null) {
  const runtimes = catalog.worker_runtimes?.flatMap(item =>
    isRecord(item) && isMainAgentRuntime(item.runtime)
      ? [{runtime:item.runtime, ready_for_main:item.ready_for_main === true}] : []);
  return selectMainRuntime(modelOptions(catalog.models).map(m=>m.name), catalog.platform_default_model, runtimes, requested, model);
}

/** Reject a fresh write before allocating a configuration operation or a PA binding. */
export function requireMainRuntime(catalog:NodeCapabilities, requested?:MainAgentRuntime, model?:string|null, superMode = false) {
  const choice=nodeMainRuntime(catalog,requested,model);
  if (!choice) fail(422,{code:'main_runtime_unavailable',
    message:'No matching main engine on this computer. Configure an API model or sign in to a local engine, then refresh.'});
  if (superMode && catalog.worker_runtimes) {
    const enabled = catalog.worker_runtimes.flatMap(item =>
      isRecord(item) && item.enabled === true && isMainAgentRuntime(item.runtime) ? [item.runtime] : []);
    if (!compatibleWorkerRuntimes(enabled, choice.main_runtime).length) {
      fail(422, {code:'invalid_worker_policy', message:'Enable a compatible background engine on this node before using Super, or select Native.'});
    }
  }
  return choice;
}

/** Submit or recover one creation through the existing configuration owner.
 *
 * Args:
 *   ctx: IM service dependencies.
 *   owner: Authenticated account owner.
 *   id: Target computer, independently authorized.
 *   b: Parsed public creation configuration.
 *   operationId: Optional host-reserved identity for a PA business request.
 *   beforeCreate: Recheck the producer after queueing and candidate preparation.
 * Returns:
 *   Committed Agent profile; unconfirmed operations retain their original receipt.
 */
export async function createAgent(ctx: ImContext, owner: string, id: string, b: CreateConfigurationInput, operationId?: string, beforeCreate?: () => void) {
  requireOwnedNode(ctx,id,owner);
  const ops = configurationOperations(ctx);
  return ops.serialized(b.agent_id,async()=>{
    const own = operationId ? readConfigOperation(ctx.db,operationId) : undefined;
    if (own) {
      if (own.owner_id !== owner || own.node_id !== id || own.agent_id !== b.agent_id || own.operation_kind !== 'create') fail(409,'creation_operation_conflict');
      if (own.status === 'committed') {
        const profile = readAgentProfile(ctx.db,b.agent_id,owner);
        if (!profile || profile.node_id !== id) fail(409,'created_agent_unavailable');
        return profileResponse(profile);
      }
      if (own.status === 'rejected') fail(409,{code:own.error_code ?? 'creation_rejected',message:own.error_message ?? 'Creation rejected'});
      return ops.recover(b.agent_id,owner);
    }
    const pending = one(ctx.db, `SELECT owner_id,node_id,operation_kind,candidate_json,candidate_fingerprint,operation_id
      FROM agent_config_operations WHERE agent_id=? AND status IN ('pending','gateway_applied') ORDER BY rowid DESC LIMIT 1`, b.agent_id);
    if (pending && (operationId && pending.operation_id !== operationId || pending.operation_kind !== 'create' || pending.owner_id !== owner || pending.node_id !== id))
      fail(409, "agent_id already exists");
    // operationId comes only from a previously accepted PA request, never from the HTTP body.
    if (!pending && !operationId) requireCreationMode(b.work_mode);
    const stored = pending && storedConfigurationCandidate(pending.candidate_json);
    const skills = b.skills ?? [];
    // A retry must compare with the accepted choice even if the computer has since changed.
    const choice = stored
      ? {main_runtime:b.main_runtime ?? stored.main_runtime ?? 'dsh', default_model:b.default_model ?? stored.default_model}
      : requireMainRuntime(await readNodeCapabilitiesRaw(ctx,id,owner), b.main_runtime, b.default_model, b.execution_mode === 'super');
    const mainRuntime = choice.main_runtime;
    if (!stored && b.runtime_mode != null) {
      const caps = await readNodeCapabilitiesRaw(ctx, id, owner);
      const runtimesList = (Array.isArray(caps.main_runtimes) ? caps.main_runtimes : caps.worker_runtimes) as import('@nano/product-contracts').WorkerRuntimeCatalogItem[] | undefined;
      const runtimeItem = runtimesList?.find(item => item.runtime === mainRuntime);
      const probedReady = runtimeItem && (runtimeItem.model_probe_status === 'ready' || runtimeItem.model_probe_status === 'cached');
      if (runtimeItem?.available_modes && (runtimeItem.available_modes.length > 0 || probedReady) && !runtimeItem.available_modes.some(m => m.id === b.runtime_mode)) {
        fail(422, {
          code: 'unsupported_runtime_mode',
          message: `Unsupported runtime_mode "${b.runtime_mode}" for ${mainRuntime}`,
          runtime: mainRuntime,
          requested_mode: b.runtime_mode,
          supported_modes: runtimeItem.available_modes.map(m => m.id),
        });
      }
    }
    let c: ConfigurationCandidate = {
      agent_id: b.agent_id,
      runtime_verification: b.runtime_verification,
      main_runtime: mainRuntime,
      runtime_mode: b.runtime_mode ?? null,
      owner_id: owner,
      display_name: b.display_name,
      ...(b.avatar_variant === undefined ? {} : {avatar_variant:b.avatar_variant}),
      description: b.description ?? "",
      signature_mode:b.signature_mode,
      features: b.features ?? {},
      ...(b.initial_role === undefined ? {} : {initial_role:b.initial_role}),
      skills,
      skills_selection_mode: b.skills_selection_mode ?? "explicit_denylist",
      tool_allowlist: b.tool_allowlist ?? [],
      collaboration_scope: isSoloPersonalOnly(ctx) ? 'owner_only' : (b.collaboration_scope ?? 'team'),
      default_model: choice.default_model ?? null,
      model_fallbacks: b.model_fallbacks ?? [],
      reasoning_effort: b.reasoning_effort ?? null,
      approval_mode: b.approval_mode ?? (stored?.approval_mode === "codex" ? "codex" : null),
      work_mode: b.work_mode ?? "global",
      ...((b.work_mode ?? 'global') === 'global' ? {execution_mode: b.execution_mode ?? (stored ? stored.execution_mode ?? 'super' : 'native')} : {}),
      worker_policy: b.worker_policy ?? null,
      workspace_root: b.workspace_root ?? null,
      heartbeat_json: null,
      confirm_existing_workspace: b.confirm_existing_workspace === true,
    };
    c = normalizeMainRuntimeTransition(c, {
      previousRuntime: mainRuntime,
      explicitFallbacks: Array.isArray(b.model_fallbacks) && b.model_fallbacks.length > 0,
      explicitApprovalMode: b.approval_mode != null,
      explicitPluginManagement: b.features?.plugin_management === true,
    });
    if (b.features === undefined) {
      const mode = c.work_mode === 'single_thread' ? 'single_thread' : 'global';
      const roleFeatures = definitionsForRole(false, featureDependencies, mode, mainRuntime);
      const desired = effectiveFeatures({}, roleFeatures);
      c.features = Object.fromEntries(roleFeatures.map(feature => [feature.key,false]));
      for (const feature of roleFeatures) if (desired[feature.key]) Object.assign(c, changeCapability(c,{kind:'feature',name:feature.key,enabled:true},{features:roleFeatures}).draft);
    }
    if (pending && stored) {
      if (candidateFingerprint(c) !== pending.candidate_fingerprint || c.signature_mode !== stored.signature_mode || c.description !== (stored.description ?? "") ||
          c.confirm_existing_workspace !== (stored.confirm_existing_workspace === true) || c.initial_role !== stored.initial_role || c.avatar_variant !== stored.avatar_variant) fail(409, "agent_id already exists");
      const recovered = await ops.recover(b.agent_id, owner);
      if (!recovered) fail(409, "agent_id already exists");
      return recovered;
    }
    if (operationId) requireSettingsNodeOnline(ctx,{owner_id:owner,node_id:id});
    beforeCreate?.();
    return ops.create(c, owner, id, operationId);
  });
}
