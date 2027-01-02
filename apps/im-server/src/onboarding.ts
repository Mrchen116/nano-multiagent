import {configurationOperations} from './configuration-assembly.js';
import {activeConfigOperation,readAgentProfile} from './configuration-records.js';
import {convergeAgentProfileFromNode} from './control.js';
import { credentialTarget, requireLegacySecrets } from './node-secrets.js';
import { usageNodeMeta } from './usage-facts.js';
import { onboardingHttp } from '@nano/product-contracts/im-onboarding-http';
import { readonlyModelReasoning } from '@nano/product-contracts/node-rpc';
import { jsonRouteOptions } from './json-response.js';
import type { FastifyInstance } from 'fastify';
import { all, body, fail, one, params, type ImContext, type Row } from './context.js';
import { hasLocalReleaseManifest, installMaterials, resolveInstallOriginAndOpts } from './install.js';
import { catalogReads } from './catalog-reads.js';
import { readNodeCreationCapabilities } from './agent-creation.js';
import { settingsConnection } from './agent-settings.js';

const fields = (row: Row, names: string[]) => Object.fromEntries(names.filter(name => row[name] !== undefined).map(name => [name, row[name]]));
/** Keep setup credentials confined to the request; only public status crosses back. */
const REASONING_LEVELS = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);

function sanitizeReasoningEfforts(value: unknown): Record<string, string | null> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const clean: Record<string, string | null> = {};
  for (const [level, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!REASONING_LEVELS.has(level)) continue;
    if (raw === null) { clean[level] = null; continue; }
    if (typeof raw === 'string' && raw.trim()) clean[level] = raw;
  }
  return Object.keys(clean).length ? clean : undefined;
}

function setupStatus(value: Row) {
  const reasoning = (model: Row) => {
    if (!model.reasoning) return {};
    const parsed = readonlyModelReasoning.safeParse(model.reasoning);
    return parsed.success ? { reasoning: parsed.data } : {};
  };
  const error = (item: Row) => ({
    ...fields(item, ['code', 'message', 'http_status', 'failed_model']),
    ...(Array.isArray(item.dependencies) ? { dependencies: item.dependencies.map((dep: Row) => fields(dep, ['agent_id', 'display_name'])) } : {}),
  });
  return {
    ...fields(value,['usage_revision']),
    ...(value.protected_login ? {protected_login:true} : {}),
    ...(value.reply_envelope ? {reply_envelope:value.reply_envelope} : {}),
    ...(value.supports_reply_limit === true ? {supports_reply_limit:true} : {}),
    revision: value.revision ?? '', ...(value.catalog_error ? { catalog_error: value.catalog_error } : {}),
    services: (value.services ?? []).map((p: Row) => ({
      ...fields(p, ['provider', 'protocol', 'base_url']), display_name: p.display_name ?? p.provider,
      native: p.native ?? false, source: p.source ?? (p.native ? p.provider : 'custom'), credential_stored: p.credential_stored ?? false,
      models: (p.models ?? []).map((m: Row) => {
        const cleanEfforts = sanitizeReasoningEfforts(m.reasoning_efforts);
        return {
          ...fields(m, ['name', 'id', 'display_name', 'context_window', 'max_tokens', 'reply_limit', 'input']),
          ...(Array.isArray(m.usage) ? {usage:m.usage.map((usage:Row)=>fields(usage,['agent_id','display_name','role']))} : {}),
          ...(m.legacy_capabilities === true ? {legacy_capabilities: true} : {}),
          ...(m.legacy_reasoning === true ? {legacy_reasoning: true} : {}),
          ...reasoning(m),
          ...(cleanEfforts ? { reasoning_efforts: cleanEfforts } : {}),
        };
      }),
    })),
    models: (value.models ?? []).map((m: Row) => fields(m, ['provider', 'model', 'display_name'])),
    catalog: (value.catalog ?? []).map((p: Row) => ({
      provider: p.provider, display_name: p.display_name ?? p.provider,
      models: (p.models ?? []).map((m: Row) => ({
        ...fields(m, ['id', 'name', 'contextWindow', 'maxTokens', 'inputModalities']),
        ...reasoning(m),
      })),
    })),
    ...(Array.isArray(value.discovered_models) ? { discovered_models: value.discovered_models.map((m: Row) => fields(m, ['id', 'name', 'context_window', 'max_tokens', 'input'])) } : {}),
    default_model: value.default_model ?? '', workspace_base: value.workspace_base ?? '',
    ...(value.guardrail !== undefined ? { guardrail: value.guardrail } : {}),
    ...(Array.isArray(value.main_runtimes) ? { main_runtimes: value.main_runtimes } : {}),
    ...(value.operation ? { operation: { ...fields(value.operation, ['id', 'state', 'code', 'url', 'message', 'phase', 'unverified']), ...(value.operation.error ? { error: error(value.operation.error) } : {}) } } : {}),
    ...(value.error ? { error: error(value.error) } : {}),
  };
}

/** Bridge first-run setup to the currently owned node over its existing connection. */
export function registerOnboardingRoutes(app: FastifyInstance, ctx: ImContext, releaseDirectory: string, iosDownloadUrl?: string) {
  const catalogs = catalogReads(ctx);
  const ops = configurationOperations(ctx);
  const mirrored = new Map<string,string>();
  const usageSetups = new Map<string,{owner:string;generation:string;kind:'api'|'subscription'}>();
  app.route({ ...jsonRouteOptions(onboardingHttp.onboarding), handler: async req => {
    const user = ctx.identity.authenticateRequest(req);
    const { origin, options: activeOpts } = resolveInstallOriginAndOpts(ctx);
    if (ctx.officialReleases && !hasLocalReleaseManifest(releaseDirectory, activeOpts)) {
      await ctx.officialReleases.waitInitial(1_500);
    }
    return {
      nodes: all(ctx.db, 'SELECT node_id,node_name,alias,status FROM nodes WHERE owner_id=? AND revoked_at IS NULL ORDER BY rowid', user.owner_id),
      agents: all(ctx.db, 'SELECT agent_id,display_name,node_id,default_model,workspace_root,work_mode,main_runtime FROM agent_profiles WHERE owner_id=? AND is_stale=0 ORDER BY rowid', user.owner_id),
      install: installMaterials(origin, releaseDirectory, iosDownloadUrl, activeOpts),
    };
  } });
  app.route({...jsonRouteOptions(onboardingHttp.credentialTarget),handler: async(req,reply)=>{
    reply.header('Cache-Control','private, no-store');
    const user=ctx.identity.authenticateRequest(req);
    const result=await credentialTarget(ctx,params(req).node_id,user.owner_id);
    ctx.identity.authenticateRequest(req);
    return result;
  }});
  for (const op of [onboardingHttp.setup,onboardingHttp.sealedSetup]) app.route({ ...jsonRouteOptions(op), handler: async (req,reply) => {
    reply.header('Cache-Control','private, no-store');
    const user = ctx.identity.authenticateRequest(req), nodeId = params(req).node_id;
    const owned = () => {
      ctx.identity.authenticateRequest(req);
      if (!one(ctx.db, 'SELECT 1 FROM nodes WHERE node_id=? AND owner_id=? AND revoked_at IS NULL', nodeId, user.owner_id)) fail(404, 'node_id not found');
    };
    owned();
    const sealed = op===onboardingHttp.sealedSetup ? op.bodySchema.safeParse(body(req)) : undefined;
    if (sealed && !sealed.success) fail(422,'Invalid encrypted setup request');
    const input:Row = sealed?.data.input ?? body(req);
    if (!sealed && (input.api_key || input.action==='login')) requireLegacySecrets();
    if (!sealed && ('submission' in input || 'envelope' in input)) fail(422,'Unexpected credential fields');
    if (!['status', 'save', 'verify_save', 'confirm_save', 'remove', 'login', 'cancel', 'discover', 'refresh_cli'].includes(input.action)) fail(422, 'invalid setup action');
    const payload = fields(input, ['action', 'operation_id', 'revision', 'usage_revision', 'provider', 'source', 'display_name', 'protocol', 'base_url', 'model', 'api_key']);
    for (const value of Object.values(payload)) if (typeof value !== 'string') fail(422, 'setup values must be text');
    if (input.replacements !== undefined) {
      if (!Array.isArray(input.replacements) || input.replacements.some((item:Row)=>!item || typeof item.from !== 'string' || typeof item.to !== 'string'))
        fail(422,'Invalid model replacements');
      payload.replacements = input.replacements.map((item:Row)=>fields(item,['from','to']));
    }
    if (input.allow_unverified === true) payload.allow_unverified = true;
    if (['verify_save','confirm_save'].includes(input.action) && !payload.operation_id) fail(422,'missing operation id');
    if (input.models !== undefined) {
      if (!Array.isArray(input.models) || input.models.some((m: unknown) => !m || typeof m !== 'object' || Array.isArray(m))) fail(422, 'models must be an array');
      payload.models = input.models.map((model: Row) => {
        const item = fields(model, ['id', 'original_name', 'display_name', 'context_window', 'max_tokens', 'reply_limit', 'input', 'reasoning_efforts']);
        if (typeof item.id !== 'string' || (item.original_name !== undefined && typeof item.original_name !== 'string') || (item.display_name !== undefined && typeof item.display_name !== 'string')) fail(422, 'model IDs and names must be text');
        for (const key of ['context_window', 'max_tokens', 'reply_limit']) {
          if (key === 'reply_limit' && item[key] === null) continue;
          if (item[key] !== undefined && (!Number.isSafeInteger(item[key]) || item[key] <= 0)) fail(422, 'token limits must be positive integers');
        }
        if (item.input !== undefined && (!Array.isArray(item.input) || item.input.some((value: unknown) => !['text', 'image'].includes(String(value))))) fail(422, 'invalid model input');
        if (item.reasoning_efforts !== undefined && item.reasoning_efforts !== null) {
          if (typeof item.reasoning_efforts !== 'object' || Array.isArray(item.reasoning_efforts)) fail(422, 'invalid reasoning_efforts');
          const clean: Record<string, string | null> = {};
          for (const [level, value] of Object.entries(item.reasoning_efforts as Record<string, unknown>)) {
            if (!REASONING_LEVELS.has(level)) fail(422, 'invalid reasoning level');
            if (value === null) { clean[level] = null; continue; }
            if (typeof value !== 'string' || !value.trim()) fail(422, 'invalid reasoning value');
            clean[level] = value;
          }
          item.reasoning_efforts = clean;
        }
        return item;
      });
    }
    const connection = ctx.gateway.nodes.get(nodeId);
    if (['save','verify_save','confirm_save','remove','login'].includes(input.action)) catalogs.invalidateNode(nodeId);
    const usageBefore=ctx.usage?.factState(user.owner_id);
    const result = sealed
      ? await ctx.gateway.request(nodeId,'node.setup.sealed',sealed.data)
      : await ctx.gateway.request(nodeId, 'node.setup.request', {...payload, action:input.action});
    const usageState=ctx.usage?.factState(user.owner_id);
    const operation=result.operation;
    if(usageBefore?.enabled&&usageState?.enabled&&usageBefore.generation===usageState.generation&&['save','verify_save','login'].includes(input.action)&&operation?.id){
      if(usageSetups.size>=128)usageSetups.delete(usageSetups.keys().next().value!);
      usageSetups.set(operation.id,{owner:user.owner_id,generation:usageState.generation,kind:input.action==='login'?'subscription':'api'});
    }
    const observed=operation?.id?usageSetups.get(operation.id):undefined;
    if(operation&&observed&&observed.owner===user.owner_id&&observed.generation===usageState?.generation&&operation.state==='succeeded'){
      ctx.usage?.metric(user.owner_id,'model_ready',1,'model_ready',usageNodeMeta(ctx,nodeId));
      ctx.usage?.metric(user.owner_id,observed.kind,1,`setup:${operation.id}`,usageNodeMeta(ctx,nodeId));usageSetups.delete(operation.id);
    }
    const revision = result.revision;
    if (connection && ctx.gateway.nodes.get(nodeId) === connection && revision) {
      catalogs.observeModelRevision(connection, revision);
    }
    if (['save','verify_save','confirm_save','remove'].includes(input.action) && !result.error && !result.error_code) {
      if (!revision) catalogs.invalidateNode(nodeId);
      if (input.action === 'save' && (!result.operation || result.operation.state === 'succeeded')) {
        if(usageBefore?.enabled&&usageState?.enabled&&usageBefore.generation===usageState.generation){
          ctx.usage?.metric(user.owner_id, 'model_ready', 1, 'model_ready',usageNodeMeta(ctx,nodeId));
          if(!result.operation)ctx.usage?.metric(user.owner_id, 'api', 1, 'model_api',usageNodeMeta(ctx,nodeId));
        }
        setImmediate(() => {
          try {
            if (!ctx.db.isOpen) return;
            if (settingsConnection(ctx, { owner_id: user.owner_id, node_id: nodeId })) {
              void readNodeCreationCapabilities(ctx, nodeId, user.owner_id).catch(() => {});
            }
          } catch { /* Server may have closed during test teardown. */ }
        });
      }
    }
    owned();
    if (result.error_code) fail(503, 'Computer setup is unavailable. Reconnect your computer and retry.');
    // Model edits finish asynchronously. Reconcile on the first observation of this receipt,
    // using the same per-Agent queue and version checks as live settings reads.
    if (operation?.changed_agents?.length && mirrored.get(nodeId) !== result.revision) {
      const results = await Promise.allSettled(operation.changed_agents.map(id=>ops.serialized(id,async ()=>{
        const profile = readAgentProfile(ctx.db,id,user.owner_id);
        if (!profile || profile.node_id !== nodeId || activeConfigOperation(ctx.db,id,user.owner_id)) return false;
        const live = await ctx.gateway.request(nodeId,'agent.config.get',{agent_id:id});
        owned();
        if (ctx.gateway.nodes.get(nodeId) !== connection || live.agent?.agent_id !== id) return false;
        const {default_model,model_fallbacks,worker_policy} = live.agent;
        convergeAgentProfileFromNode(ctx.db,profile,{default_model,model_fallbacks,worker_policy});
        return true;
      })));
      owned();
      if (results.some(r=>r.status === 'rejected' || !r.value)) return {...setupStatus(result),mirror_pending:true};
      mirrored.set(nodeId,result.revision!);
    }
    return setupStatus(result);
  } });
  // Transiently bridge Daily Chrome pairing to the owned online node; never persist or log the extension token.
  for (const op of [onboardingHttp.browser,onboardingHttp.sealedBrowser]) app.route({ ...jsonRouteOptions(op), handler: async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const user = ctx.identity.authenticateRequest(req);
    const nodeId = params(req).node_id;
    const owned = () => {
      ctx.identity.authenticateRequest(req);
      if (!one(ctx.db, 'SELECT 1 FROM nodes WHERE node_id=? AND owner_id=? AND revoked_at IS NULL', nodeId, user.owner_id)) {
        fail(404, 'node_id not found');
      }
    };
    owned();
    const sealed = op===onboardingHttp.sealedBrowser ? op.bodySchema.safeParse(body(req)) : undefined;
    if (sealed && !sealed.success) fail(422,'Invalid encrypted pairing request');
    const input:Row = sealed?.data.input ?? body(req);
    if (!sealed && (input.action==='pair' || input.token)) requireLegacySecrets();
    if (!sealed && ('submission' in input || 'envelope' in input)) fail(422,'Unexpected credential fields');
    const action = input.action;
    if (!['status', 'open-guide', 'pair', 'disconnect'].includes(action)) {
      fail(400, { code: 'invalid_browser_action', message: 'Unsupported browser pairing action' });
    }
    const profile = input.profile;
    if (profile !== undefined && typeof profile !== 'string') {
      fail(400, { code: 'invalid_browser_profile', message: 'Browser profile must be text' });
    }
    if (!sealed && action==='pair' && (typeof input.token!=='string' || !input.token.trim()))
      fail(422, { code: 'invalid_browser_token', message: 'Paste the token shown by the official Playwright Extension' });
    if (action==='open-guide' && input.target!==undefined && !['auto','store','token'].includes(input.target))
      fail(400, { code: 'invalid_browser_action', message: 'Unsupported browser guide target' });
    const result = sealed
      ? await ctx.gateway.request(nodeId,'node.browser.sealed',sealed.data)
      : await ctx.gateway.request(nodeId,'node.browser.request',onboardingHttp.browser.bodySchema.parse(input));
    owned();
    if (result.error) {
      const code = result.error.code;
      const status = code === 'invalid_browser_profile' || code === 'invalid_browser_action' ? 400 : 422;
      fail(status, { code, message: result.error.message });
    }
    if (result.error_code || !result.browser) {
      fail(503, 'Browser pairing is unavailable on this computer. Ensure the node is online and updated.');
    }
    const rawBrowser = result.browser as Row;
    return {
      browser: {
        ...fields(rawBrowser, [
          'supported',
          'state',
          'chrome_installed',
          'chrome_running',
          'chrome_version_ok',
          'paired_profile',
          'selected_profile',
          'extension_installed',
          'last_checked_at',
        ]),
        profiles: Array.isArray(rawBrowser.profiles)
          ? rawBrowser.profiles.map((p: Row) => fields(p, ['profile', 'extension_installed']))
          : [],
      },
      ...(result.opened === 'store' || result.opened === 'token' ? { opened: result.opened } : {}),
    };
  } });
}
