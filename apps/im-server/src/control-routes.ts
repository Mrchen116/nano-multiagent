import {deleteOwnedJob,writePlugin} from './pa-settings-operations.js';
import {readPolicies,updatePolicies} from './account-settings.js';
import {signatureView} from './agent-signatures.js';
import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { controlHttp,  settingsSections } from '@nano/product-contracts/im-control-http';
import { jsonRouteOptions } from './json-response.js';
import {allowlistOptions, modelOptions, featureOptions, cachedNodeCreationCapabilities, readNodeCreationCapabilities, createAgent} from './agent-creation.js';
import type {FastifyInstance, FastifyRequest} from 'fastify';
import {all, one, fail, body, query, now, type ImContext, type Row} from './context.js';
import {bearer, canAccessSpace, isPersonalAgent, ownerAccount} from './identity.js';
import {registerAgentDeletionRoutes} from './agent-deletion.js';
import {lifecycle, registerAgentLifecycleRoutes} from './agent-lifecycle.js';
import {projectAgentHealthForViewer, readAgentHealth} from './agent-health.js';
import {
  lifecycleDisabledSql,
  lifecycleStoppingSql,
  nodeStatusSql,
  paRuntimeUnavailableSql,
  readAgentStatusSignals,
  settingsNodeNamePatch,
  settingsNodeState,
} from './agent-status.js';
import {activeTaskCount, registerTaskGraphRoutes} from './task-graphs.js';
import {registerChannelRoutes} from './channels.js';
import {configurationDisplay, readSettingsSnapshot, writeSettingsSnapshot, settingsConnection, settingsBindingCurrent, settingsReadCurrent,
  settingsSectionDisplay, requireSettingsNodeOnline, type SettingsSection, type SettingsRead} from './agent-settings.js';
import {profileResponse, fromProfile, optionalText, stringList, normalizeMainRuntimeTransition, convergeAgentProfileFromNode, describePendingOperation, resolveEffectiveRuntimeModeMeta} from './control.js';
import {captureContactChanges} from './contact-changes.js';
import {captureDynamicGroupTitles} from './conversation-name.js';
import {publishCollaborationScopeTransitionEffects} from './collaboration.js';
import {configurationOperations} from './configuration-assembly.js';
import {activeConfigOperation, readAgentProfile, type AgentProfileRecord} from './configuration-records.js';
import {parseConfigurationInput, controlRouteId, configurationSource, type ConfigurationCandidate} from './configuration-input.js';
import {gatewayRequest} from './node-rpc-request.js';
import {ensureNodeDesktopControl, refreshNodeWorkers, configureOwnedNode, verifyOwnedRuntime, restartOwnedRuntime} from './node-control-helpers.js';
import {registerNodeRuntimeControlRoutes} from './control-acp-worker-routes.js';
import type {NodeCommand, NodeInput, NodeCapabilities} from '@nano/product-contracts/node-rpc';
import {inspectionTimeouts, isAbsoluteWorkspacePath} from '@nano/product-contracts';
import {isRecord} from './node-rpc-values.js';
import {catalogReads, type CatalogRead, type CatalogScope} from './catalog-reads.js';
function requireProfile(ctx: ImContext, agent: string, owner: string): AgentProfileRecord {
  const p = readAgentProfile(ctx.db, agent, owner);
  if (!p || !canAccessSpace(ownerAccount(ctx.db, owner), p.space_id)) fail(404, "agent_id not found");
  return p;
}
function requireNode(ctx: ImContext, node: string, owner: string) {
  const n = one(
    ctx.db,
    "SELECT * FROM nodes WHERE node_id=? AND owner_id=? AND revoked_at IS NULL",
    node,
    owner,
  );
  if (!n) fail(404, "node_id not found");
  return n;
}
function nodeResponse(n: Row) {
  const { created_at: _createdAt, revoked_at: _revokedAt, ...rest } = n;
  return {
    ...rest,
    owner_id: n.owner_id ?? "",
    relay_enabled: !!n.relay_enabled,
    reporting_enabled: !!n.reporting_enabled,
  };
}
function agentCapabilities(profile: Row, capabilities: NodeCapabilities | undefined): Row {
  if (!capabilities || !(['models','skills','tools'] as const).every(key => Array.isArray(capabilities[key])))
    fail(502, 'Agent capabilities are unavailable');
  const workMode = profile.work_mode === 'global' ? 'global' : 'single_thread';
  return {agent_id:profile.agent_id,node_id:profile.node_id,workspace_root:profile.workspace_root,
    models:modelOptions(capabilities.models),skills:allowlistOptions(capabilities.skills),tools:allowlistOptions(capabilities.tools),
    inherited_approval_rules:capabilities.inherited_approval_rules ?? null,
    commands:capabilities.commands ?? [],features:featureOptions(capabilities.features, workMode),fixed_tools:stringList(capabilities.fixed_tools),platform_default_model:capabilities.platform_default_model ?? null,
    ...(capabilities.tool_approval_model !== undefined ? {tool_approval_model:capabilities.tool_approval_model} : {}),
    ...(capabilities.guardrail !== undefined ? {guardrail:capabilities.guardrail} : {}),
    ...(capabilities.desktop_permissions ? {desktop_permissions:capabilities.desktop_permissions} : {}),
    ...(Array.isArray(capabilities.worker_runtimes) ? {worker_runtimes:capabilities.worker_runtimes} : {}),
    ...(Array.isArray(capabilities.main_runtimes) ? {main_runtimes:capabilities.main_runtimes} : {})};
}
function projectLiveModels(source: Row | undefined): import('@nano/product-contracts/im-control-http').WireLiveModels | null {
  if (!source || !Array.isArray(source.models)) return null;
  return {
    platform_default_model: typeof source.platform_default_model === 'string' ? source.platform_default_model : null,
    ...(source.tool_approval_model !== undefined ? { tool_approval_model: source.tool_approval_model } : {}),
    ...(source.guardrail !== undefined ? { guardrail: source.guardrail } : {}),
    models: modelOptions(source.models) as import('@nano/product-contracts/im-control-http').WireLiveModels['models'],
    ...(Array.isArray(source.worker_runtimes) ? { worker_runtimes: source.worker_runtimes } : {}),
    ...(Array.isArray(source.main_runtimes) ? { main_runtimes: source.main_runtimes } : {}),
  };
}
function settingsError(code: string) {
  return {code,message:code === 'offline' ? 'The Agent computer is offline.' : code === 'timeout' ? 'The computer did not respond in time.' : 'Settings could not be confirmed. Refresh to try again.'};
}
function previewInput(b: Row): NodeInput<'node.prompt.preview.request'> {
  const skillIds = Array.isArray(b.skill_ids) ? b.skill_ids : [];
  if (b.skills_selection_mode != null && b.skills_selection_mode !== 'explicit_denylist') {
    fail(422, 'invalid skills_selection_mode');
  }
  if (skillIds.length > 0 && b.skills_selection_mode !== 'explicit_denylist') {
    fail(422, 'invalid skills_selection_mode');
  }
  return {
    features: b.features ?? {},
    tool_ids: b.tool_ids ?? [],
    main_runtime:b.main_runtime,
    execution_mode:b.execution_mode,
    scenario: b.scenario ?? "direct",
    skill_ids: skillIds,
    skills_selection_mode: "explicit_denylist",
  };
}
function previewResponse(r: {prompt?: string; section_count?: number} = {}): Row {
  return {
    prompt: typeof r.prompt === "string" ? r.prompt : "",
    section_count: Number.isInteger(r.section_count) ? r.section_count : 0,
  };
}
function requiredWorkspace(p: Row) {
  if (!p.workspace_root) fail(409, "workspace_root is pending gateway registration");
  return p.workspace_root;
}
export function registerControlRoutes(app: FastifyInstance, ctx: ImContext) {
  registerAgentLifecycleRoutes(app,ctx);
  registerAgentDeletionRoutes(app,ctx);
  app.addHook('onRequest', async (req, reply) => {
    if (/^\/im\/v1\/agents\/[^/]+\/(settings|config|capabilities|plugins|heartbeat-md|role|cron\/jobs|skills\/usage|channels)(?:[/?]|$)/.test(req.url))
      reply.header('Cache-Control','private, no-store');
  });
  const ops = configurationOperations(ctx);
  const catalogs = catalogReads(ctx);
  const recoveries = new Set<string>();
  const recoverSettings = (profile: Row) => {
    if (recoveries.has(profile.agent_id)) return;
    recoveries.add(profile.agent_id);
    void ops.serialized(profile.agent_id, () => ops.recover(profile.agent_id,profile.owner_id))
      .catch(() => undefined).finally(() => recoveries.delete(profile.agent_id));
  };
  const catalogScope = (profile: Row): CatalogScope => {
    const connection = settingsConnection(ctx,profile);
    if (!connection) fail(503,'target_node_id is not connected');
    return {owner_id:profile.owner_id,node_id:profile.node_id,agent_id:profile.agent_id,node_epoch:connection.node_epoch,
      connection,workspace_root:profile.workspace_root,profile_version:profile.profile_version};
  };
  const readAgentCatalog = (profile: Row) => catalogs.read(catalogScope(profile),async (signal,requestId) => {
    const response = await ctx.gateway.request(profile.node_id,'agent.capabilities.resolve',
      {request_id:requestId,agent_id:profile.agent_id,workspace_root:requiredWorkspace(profile)},signal);
    if (!response?.capabilities) fail(502,'Agent capabilities are unavailable');
    return response.capabilities;
  });
  const user = (req: FastifyRequest) => {
    const u = ctx.identity.authenticateRequest(req);
    const id = isRecord(req.params) && typeof req.params.agent_id === 'string' ? req.params.agent_id : undefined;
    if (id) {
      const profile = one(ctx.db, "SELECT space_id FROM agent_profiles WHERE agent_id=?", id);
      if (profile) ctx.identity.requireSpace(u, profile.space_id);
    }
    return u;
  };
  const rpc = async <K extends NodeCommand>(node: string, action: K, payload: NodeInput<NoInfer<K>>) => {
    const response = await gatewayRequest(ctx, node, action, payload);
    if (!response) fail(503, "target_node_id is not connected");
    return response;
  };
  app.route({...jsonRouteOptions(controlHttp.nodes),handler:async (req, reply) => {
    const owner = (await user(req)).owner_id;
    const nodes: Row[] = all(ctx.db, "SELECT * FROM nodes WHERE owner_id=? AND revoked_at IS NULL ORDER BY node_id", owner)
      .map(node => ({...nodeResponse(node), ...(ctx.updates ? {update: ctx.updates.view(node)} : {})}));
    if (query(req, controlHttp.nodes.route).include === "creation_capabilities") {
      reply.header("Cache-Control", "private, no-store");
      const target = nodes.find(node => node.status !== "offline");
      if (target?.status === "online") {
        const cached = cachedNodeCreationCapabilities(ctx, target.node_id, owner);
        if (cached) target.creation_capabilities = cached;
      }
      controlHttp.creationNodes.response.parse(nodes);
    }
    return nodes;
  }});
  app.route({...jsonRouteOptions(settingsHttp.nodeConfig), handler: async (req) => {
    const u = await user(req),
      p = {node_id:controlRouteId(req, 'node_id')},
      input = body(req);
    return nodeResponse(configureOwnedNode(ctx, u.owner_id, p.node_id, input));
  }});
  app.route({ ...jsonRouteOptions(controlHttp.refreshWorkers), handler: async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const u = await user(req);
    const nodeId = controlRouteId(req, "node_id");
    return refreshNodeWorkers(ctx, u.owner_id, nodeId);
  }});
  app.route({ ...jsonRouteOptions(controlHttp.ensureDesktopControl), handler: async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const u = await user(req);
    return ensureNodeDesktopControl(ctx, u.owner_id, controlRouteId(req, "node_id"), req.body);
  }});
  app.route({ ...jsonRouteOptions(controlHttp.verifyRuntime), handler: async req => {
    const u = await user(req);
    const nodeId = controlRouteId(req, 'node_id');
    return verifyOwnedRuntime(ctx, u.owner_id, nodeId, req.body);
  }});
  app.route({ ...jsonRouteOptions(controlHttp.restart), handler: async req => {
    const u = await user(req);
    const id = controlRouteId(req, 'agent_id');
    const profile = requireProfile(ctx, id, u.owner_id);
    return restartOwnedRuntime(ctx, profile, req.body);
  }});
  registerNodeRuntimeControlRoutes(app, ctx, user);
  app.route({...jsonRouteOptions(controlHttp.nodeApproval), handler: async (req) => {
    const u = await user(req), id = controlRouteId(req, 'node_id');
    requireNode(ctx, id, u.owner_id);
    const workspace = optionalText(query(req, controlHttp.nodeApproval.route).workspace_root);
    if (!workspace) fail(422, "workspace_root is required");
    if (!isAbsoluteWorkspacePath(workspace, 'any')) fail(422, { code: 'workspace_path_invalid', message: 'Workspace path must be an absolute path on the target node.' });
    const result = await rpc(id, "node.approval.resolve", {workspace_root: workspace});
    if (result.error_code) fail(422, { code: result.error_code, message: result.message ?? result.error_code });
    return {inherited_approval_rules: result.inherited_approval_rules ?? null};
  }});
  app.route({...jsonRouteOptions(controlHttp.nodeCatalog), handler: async (req) => {
    const u = await user(req),
      id = controlRouteId(req, 'node_id');
    requireNode(ctx, id, u.owner_id);
    const result=await readNodeCreationCapabilities(ctx,id,u.owner_id);
    const current=user(req);
    requireNode(ctx,id,current.owner_id);
    if(current.owner_id!==u.owner_id)fail(503,'Catalog read superseded');
    return result;
  }});
  app.route({...jsonRouteOptions(controlHttp.nodePreview), handler: async (req) => {
    const u = await user(req),
      id = controlRouteId(req, 'node_id');
    requireNode(ctx, id, u.owner_id);
    const b = body(req);
    const workspaceRoot = optionalText(b.workspace_root);
    if (workspaceRoot && !isAbsoluteWorkspacePath(workspaceRoot, 'any')) fail(422, { code: 'workspace_path_invalid', message: 'Workspace path must be an absolute path on the target node.' });
    const r = await rpc(id, "node.prompt.preview.request", {
      ...previewInput(b),
      work_mode: b.work_mode ?? "global",
      workspace_mode: b.workspace_mode ?? "default",
      agent_id_hint: b.agent_id_hint ?? null,
      workspace_root: workspaceRoot,
    });
    if (r.error || r.error_code) {
      const code = r.error?.code ?? r.error_code!;
      fail(
        ["workspace_confirmation_required", "workspace_already_assigned", "agent_id_already_exists"].includes(code) ? 409 : 422,
        { code, message: r.error?.detail ?? r.message ?? code },
      );
    }
    return previewResponse(r.preview);
  }});
  app.route({...jsonRouteOptions(controlHttp.create), handler: async (req, reply) => {
    const u = await user(req),
      id = controlRouteId(req, 'node_id'),
      b = parseConfigurationInput(req.body, true);
    requireNode(ctx, id, u.owner_id);
    const result = await createAgent(ctx,u.owner_id,id,b);
    return reply.code(201).send(result && {...result,...signatureView(ctx.db,result)});
  }});
  app.route({...jsonRouteOptions(controlHttp.agents), handler: async (req) => {
    const u = await user(req);
    const rows = all(
      ctx.db,
      `SELECT p.*,${nodeStatusSql('n')} AS node_status,u.id AS user_id,
        ${lifecycleDisabledSql('l')} AS lifecycle_disabled,
        ${lifecycleStoppingSql('l')} AS lifecycle_stopping,
        ${paRuntimeUnavailableSql('pb', 'prs')} AS runtime_unavailable
      FROM agent_profiles p
      LEFT JOIN nodes n ON n.node_id=p.node_id
      LEFT JOIN users u ON u.username='agent:'||p.agent_id
      LEFT JOIN agent_lifecycle l ON l.agent_id=p.agent_id
      LEFT JOIN personal_agent_bindings pb ON pb.agent_id=p.agent_id
      LEFT JOIN pa_runtime_status prs ON prs.binding_id=pb.binding_id AND prs.node_epoch=pb.node_epoch
      WHERE p.is_stale=0 AND p.node_id IS NOT NULL AND p.owner_id=? AND (n.owner_id=? OR n.node_id IS NULL)
      ORDER BY p.created_at,p.rowid`,
      u.owner_id,
      u.owner_id,
    ).filter(p => canAccessSpace(u, p.space_id));
    // Hydrate cold/invalidated online node runtime catalogs once per node so inheriting agents never degrade to null.
    const coldNodeIds = new Set<string>();
    for (const p of rows) {
      if (!p.node_id) continue;
      const nodeId = String(p.node_id);
      const conn = ctx.gateway.nodes.get(nodeId);
      if (conn && !catalogs.peekWorkerRuntimes(nodeId, conn)) coldNodeIds.add(nodeId);
    }
    if (coldNodeIds.size > 0) {
      await Promise.allSettled([...coldNodeIds].map(async (nodeId) => {
        const conn = ctx.gateway.nodes.get(nodeId);
        if (!conn) return;
        await catalogs.readModels(nodeId, conn, async () => {
          const response = await ctx.gateway.request(nodeId, 'node.models.catalog', {});
          const projected = projectLiveModels(response);
          if (!projected) throw new Error('Node model catalog is unavailable');
          return projected;
        });
      }));
    }
    return rows.map((p) => {
      const mainRuntime = (p.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;
      const conn = p.node_id ? ctx.gateway.nodes.get(String(p.node_id)) : undefined;
      const rtList = conn && p.node_id ? catalogs.peekWorkerRuntimes(String(p.node_id), conn) : undefined;
      const rtItem = rtList?.find(item => item.runtime === mainRuntime);
      const effectiveMode = resolveEffectiveRuntimeModeMeta(mainRuntime, p.runtime_mode, p.approval_mode, rtItem);
      return {
      ...Object.fromEntries(
        [
          "agent_id",
          "owner_id",
          "space_id",
          "node_id",
          "display_name",
          "avatar_variant",
          "description",
          "collaboration_scope",
          "profile_version",
          "default_model",
          "workspace_root",
          "updated_at",
          "user_id",
          "node_status",
        ].map((k) => [k, p[k] ?? null]),
      ),
      main_runtime: mainRuntime,
      runtime_mode: optionalText(p.runtime_mode),
      ...effectiveMode,
      workspace_is_default: p.workspace_is_default == null ? null : !!p.workspace_is_default,
      health: projectAgentHealthForViewer(readAgentHealth(ctx.db, String(p.agent_id)), true),
      lifecycle_disabled: !!p.lifecycle_disabled,
      lifecycle_stopping: !!p.lifecycle_stopping,
      ...(p.runtime_unavailable ? { runtime_unavailable: true } : {}),
    };});
  }});
  const settingsProfile = (req: FastifyRequest) => {
    const identity = user(req);
    return requireProfile(ctx, controlRouteId(req, 'agent_id'), identity.owner_id);
  };
  const activeOperation = (profile: Row) => {
    const row = one(
      ctx.db,
      "SELECT operation_id,status,candidate_json,previous_candidate_json,created_at,gateway_result_json FROM agent_config_operations WHERE agent_id=? AND owner_id=? AND status IN ('pending','gateway_applied') ORDER BY rowid DESC LIMIT 1",
      profile.agent_id,
      profile.owner_id,
    );
    return row ? describePendingOperation(row as any) : null;
  };
  const readNodeModels = async (profile: Row, connection: Row) => {
    try {
      return await catalogs.readModels(profile.node_id, connection, async () => {
        const response = await ctx.gateway.request(profile.node_id, 'node.models.catalog', {});
        const projected = projectLiveModels(response);
        if (!projected) fail(502, 'Node model catalog is unavailable');
        return projected;
      });
    } catch {
      return null;
    }
  };
  app.route({...jsonRouteOptions(controlHttp.settings), handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    let profile = settingsProfile(req);
    const connection = settingsConnection(ctx, profile);
    let error: SettingsRead['error'] = connection ? null : settingsError('offline');
    const pendingOperation = activeOperation(profile);
    if (connection && pendingOperation) recoverSettings(profile);
    const parsedQuery = query(req, controlHttp.settings.route);
    const view = parsedQuery.view;
    if (parsedQuery.refresh === '1' && profile.node_id) {
      catalogs.invalidateAgentScope(profile.node_id, profile.agent_id, profile.workspace_root);
    }
    let live: Row | null = null;
    let liveModels: import('@nano/product-contracts/im-control-http').WireLiveModels | null =
      connection && profile.node_id ? catalogs.peekModels(profile.node_id, connection) ?? null : null;
    let display = readSettingsSnapshot(ctx,profile,'configuration');
    // A saved read never waits for any node RPC; a models read hits only the
    // pure-memory node.models.catalog RPC so model switching never waits for inspection.
    if (view === 'models') {
      if (connection) {
        const before = profile;
        const models = await readNodeModels(profile, connection);
        profile = settingsProfile(req);
        if (models && settingsReadCurrent(ctx, before, profile, connection)) {
          liveModels = models;
        } else if (!settingsReadCurrent(ctx, before, profile, connection)) {
          liveModels = null;
        }
      }
    } else if (connection && view !== 'saved') {
      const cachedDuringPending =
        pendingOperation && parsedQuery.refresh !== '1'
          ? catalogs.peek(catalogScope(profile))
          : undefined;
      if (pendingOperation && parsedQuery.refresh !== '1' && (cachedDuringPending || pendingOperation.reason !== 'waiting_idle')) {
        // Return cached live capabilities immediately while pending, and never block recovering
        // unconfirmed operations behind an extra node catalog RPC.
        if (cachedDuringPending) {
          live = agentCapabilities(profile, cachedDuringPending.capabilities);
          liveModels = projectLiveModels(live) ?? liveModels;
        }
      } else {
        const before = profile;
        let catalog: CatalogRead | undefined;
        try {
          catalog = await readAgentCatalog(profile);
          live = agentCapabilities(profile,catalog.capabilities);
        } catch (failure) { error = settingsError((failure as Row).statusCode === 504 ? 'timeout' : 'read_failed'); }
        // Permission loss never falls back; config writes and invalidation can proceed while we wait.
        // Keep live capabilities readable while a config operation is pending so clients never wipe the catalog.
        profile = settingsProfile(req);
        const stillCurrent = settingsReadCurrent(ctx,before,profile,connection);
        const recoveredDuringRead = Boolean(pendingOperation && !activeOperation(profile) && profile.profile_version > before.profile_version && settingsConnection(ctx, profile) === connection);
        if ((!stillCurrent && !recoveredDuringRead) || (catalog && !catalog.current() && !recoveredDuringRead)) {
          live = null; error = settingsError('read_failed');
        }
        const latestPendingAfterRead = activeOperation(profile);
        if (live && catalog) {
          liveModels = projectLiveModels(live);
          if (liveModels && profile.node_id) catalogs.recordModels(profile.node_id, connection, liveModels);
          if (!latestPendingAfterRead) {
            const capturedAt = catalog.captured_at, data = configurationDisplay(profile,live);
            writeSettingsSnapshot(ctx,profile,'configuration',data,capturedAt);
            display = {source:'current',captured_at:capturedAt,data,error:null};
          }
        } else {
          display = readSettingsSnapshot(ctx,profile,'configuration');
          if (settingsReadCurrent(ctx, before, profile, connection)) {
            liveModels = await readNodeModels(profile, connection) ?? liveModels;
          } else {
            liveModels = null;
          }
        }
      }
    }
    if (error) display.error = error;
    const latestPending = activeOperation(profile);
    const signals = readAgentStatusSignals(ctx.db, String(profile.agent_id));
    const health = projectAgentHealthForViewer(readAgentHealth(ctx.db, String(profile.agent_id)), true);
    const nodeState = settingsNodeState(ctx.db, profile, !!settingsConnection(ctx, profile));
    const nodeNamePatch = settingsNodeNamePatch(ctx.db, profile);
    const liveRuntimeItem = (() => {
      const rt = (profile.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;
      const list = (live?.main_runtimes ?? live?.worker_runtimes ?? liveModels?.main_runtimes ?? liveModels?.worker_runtimes) as import('@nano/product-contracts').WorkerRuntimeCatalogItem[] | undefined;
      return list?.find(item => item.runtime === rt);
    })();
    return {
      config: {
        ...profileResponse(profile, true, liveRuntimeItem), ...signatureView(ctx.db, profile), ...nodeNamePatch, health,
        lifecycle_disabled: signals.lifecycle_disabled,
        lifecycle_stopping: signals.lifecycle_stopping,
        ...(signals.runtime_unavailable ? { runtime_unavailable: true } : {}),
      },
      node: { node_id: profile.node_id, state: nodeState },
      display, live_capabilities: live ? { ...live, ...nodeNamePatch } : live,
      live_models: liveModels, pending_operation: latestPending, ready: !!live && !latestPending,
    };
  }});
  app.route({...settingsSections.plugins.route, handler: async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    let profile = settingsProfile(req);
    const section = controlRouteId(req, 'section') as Exclude<SettingsSection,'configuration'>;
    if (!['plugins','cron','usage'].includes(section)) fail(404, 'Settings section not found');
    const connection = settingsConnection(ctx, profile);
    const checked = (result: SettingsRead) => { settingsSections[section].response.parse(result); return result; };
    if (!connection) return checked({...readSettingsSnapshot(ctx,profile,section),error:settingsError('offline')});
    const before = profile;
    let data: Row | Row[] | null = null, error: SettingsRead['error'] = null;
    try {
      const response = section === 'plugins'
        ? await ctx.gateway.request(profile.node_id ?? '', 'node.plugins.request', {agent_id:profile.agent_id,action:'list_bundles'})
        : await ctx.gateway.request(profile.node_id ?? '', section === 'cron' ? 'node.cron.jobs.request' : 'node.skills.usage.request', {agent_id:profile.agent_id,workspace_root:requiredWorkspace(profile)});
      if (response?.error) fail(502, 'Settings read failed');
      const projection = settingsSectionDisplay(section,profile,response);
      settingsSections[section].response.shape.data.parse(projection);
      data = projection;
    } catch (failure) { error = settingsError((failure as Row).statusCode === 504 ? 'timeout' : 'read_failed'); }
    profile = settingsProfile(req);
    if (!settingsReadCurrent(ctx,before,profile,connection)) { data = null; error = settingsError('read_failed'); }
    if (data !== null) {
      const capturedAt = now(); writeSettingsSnapshot(ctx,profile,section,data,capturedAt);
      return checked({source:'current',captured_at:capturedAt,data,error:null});
    }
    return checked({...readSettingsSnapshot(ctx,profile,section),error});
  }});
  app.route({...jsonRouteOptions(controlHttp.config), handler: async (req) => {
    const id = controlRouteId(req, 'agent_id'),
      source = configurationSource(req);
    const peekCatalogForProfile = (p: AgentProfileRecord) => {
      const rt = (p.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;
      const conn = p.node_id ? ctx.gateway.nodes.get(p.node_id) : undefined;
      return conn && p.node_id ? catalogs.peekWorkerRuntimes(p.node_id, conn)?.find(item => item.runtime === rt) : undefined;
    };
    const runtime = ctx.gateway.authenticate(bearer(req));
    if (runtime) {
      if (source !== "mirror") fail(401, "human identity required");
      const p = requireProfile(ctx, id, runtime.owner_id);
      if (p.node_id !== runtime.node_id) fail(404, "agent_id not found");
      return profileResponse(p, true, peekCatalogForProfile(p));
    }
    const u = await user(req);
    if (source !== "live" && source !== "mirror") fail(422, "source must be live or mirror");
    return ops.serialized(id, async () => {
      await ops.recover(id, u.owner_id);
      let p = requireProfile(ctx, id, u.owner_id);
      if (source === "live" && p.node_id) {
        const response = await gatewayRequest(ctx, p.node_id, "agent.config.get", { agent_id: id });
        const live = response?.agent ?? response;
        if (live && (!live.agent_id || live.agent_id === id)) {
          const publishContacts = captureContactChanges(ctx, { agentIds: [id] });
          const publishDynamicTitles = captureDynamicGroupTitles(ctx, { agentIds: [id] });
          const converged = convergeAgentProfileFromNode(ctx.db, p, live as Record<string, unknown>, {
            queueTaskNotice: message => ctx.messaging?.queueTaskNotice(message),
          });
          if (converged.changed) {
            p = converged.profile;
            publishContacts();
            if (converged.scopeEffects) {
              publishCollaborationScopeTransitionEffects(
                ctx,
                id,
                `live:${p.profile_version}`,
                converged.scopeEffects,
              );
            }
            publishDynamicTitles();
          }
          return {...profileResponse(p, false, peekCatalogForProfile(p)),...signatureView(ctx.db,p),...settingsNodeNamePatch(ctx.db,p)};
        }
      }
      return {...profileResponse(p, source === "mirror", peekCatalogForProfile(p)),...signatureView(ctx.db,p),...settingsNodeNamePatch(ctx.db,p)};
    });
  }});
  app.route({...jsonRouteOptions(controlHttp.configure), handler: async (req) => {
    const u = await user(req),
      id = controlRouteId(req, 'agent_id'),
      b = parseConfigurationInput(req.body);
    const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const candidateFor = (p: AgentProfileRecord): ConfigurationCandidate => {
      if (b.signature_mode && (isPersonalAgent(ctx.db,id) || (b.signature_mode==='auto' && p.work_mode!=='global'))) fail(422,'invalid signature mode');
      const previous = fromProfile(p);
      const prevRuntime = previous.main_runtime ?? 'dsh';
      const targetRuntime = b.main_runtime ?? prevRuntime;
      const c: ConfigurationCandidate = {
        ...previous,
        main_runtime: targetRuntime,
        work_mode: b.work_mode ?? previous.work_mode,
        display_name: b.display_name,
        description: b.description ?? p.description ?? "",
        signature_mode:b.signature_mode,
        skills: b.skills ?? previous.skills,
        skills_selection_mode: b.skills_selection_mode ?? previous.skills_selection_mode,
        tool_allowlist: b.tool_allowlist ?? previous.tool_allowlist,
        collaboration_scope: b.collaboration_scope ?? previous.collaboration_scope,
        default_model: b.default_model ?? null,
        model_fallbacks: b.model_fallbacks ?? [],
        features: b.features ?? previous.features,
      };
      if ("approval_mode" in b) c.approval_mode = b.approval_mode;
      if ("runtime_mode" in b) c.runtime_mode = b.runtime_mode;
      if (b.execution_mode) {
        if (previous.work_mode !== 'global') fail(422, 'invalid execution_mode');
        c.execution_mode = b.execution_mode;
      }
      if ("worker_policy" in b) {
        if (c.work_mode === "single_thread" && b.worker_policy != null) fail(422, "invalid worker_policy");
        c.worker_policy = b.worker_policy;
      }
      for (const k of ["reasoning_effort", "heartbeat_json"] as const)
        if (k in b && (k === "reasoning_effort" || b[k] !== null)) c[k] = b[k];
      if (b.heartbeat != null && !("heartbeat_json" in b))
        c.heartbeat_json = JSON.stringify(b.heartbeat);
      const rawFeatures = rawBody.features && typeof rawBody.features === 'object' ? (rawBody.features as Record<string, unknown>) : undefined;
      const isDshToCli = prevRuntime === 'dsh' && targetRuntime !== 'dsh';
      const inheritedFallbacks =
        isDshToCli && JSON.stringify(rawBody.model_fallbacks ?? []) === JSON.stringify(previous.model_fallbacks ?? []);
      const inheritedApproval = isDshToCli && rawBody.approval_mode === (previous.approval_mode ?? null);
      const inheritedPluginMgmt = isDshToCli && rawFeatures?.plugin_management === (previous.features?.plugin_management === true);
      return normalizeMainRuntimeTransition(c, {
        personal:isPersonalAgent(ctx.db,id),
        previousRuntime: prevRuntime, previousExecutionMode: previous.execution_mode,
        explicitFallbacks: Array.isArray(rawBody.model_fallbacks) && rawBody.model_fallbacks.length > 0 && !inheritedFallbacks,
        explicitApprovalMode: 'approval_mode' in rawBody && rawBody.approval_mode != null && !inheritedApproval,
        explicitPluginManagement: rawFeatures?.plugin_management === true && !inheritedPluginMgmt,
      });
    };
    return ops.serialized(id, async () => {
      const recovered = await ops.recoverEdit(id, u.owner_id, b.profile_version, candidateFor);
      if (recovered) return {...recovered,...signatureView(ctx.db,recovered),...settingsNodeNamePatch(ctx.db,recovered)};
      const p = requireProfile(ctx, id, u.owner_id);
      if (!p.node_id)
        fail(422, {
          code: "agent_not_bound",
          message: "The Agent is not bound to a Gateway node.",
        });
      if (b.work_mode != null && b.work_mode !== p.work_mode) fail(409, "work_mode is immutable");
      if (isPersonalAgent(ctx.db, id) && b.collaboration_scope === "project") {
        fail(422, {
          code: "invalid_collaboration_scope",
          message: "Personal Assistant supports only team or owner_only collaboration scopes.",
        });
      }
      if (b.profile_version !== p.profile_version) fail(409, "profile_version conflict");
      const currentScope = p.collaboration_scope ?? "team";
      const targetScope = b.collaboration_scope ?? currentScope;
      if (currentScope === "owner_only" && targetScope !== "owner_only" && b.confirm_scope_widen !== true) {
        fail(409, {
          code: "scope_widen_confirmation_required",
          message: "Confirm widening collaboration scope from Private before saving.",
        });
      }
      requireSettingsNodeOnline(ctx, p);
      const candidate = candidateFor(p);
      if (candidate.runtime_mode) {
        const conn = settingsConnection(ctx, p);
        const rtList = conn ? catalogs.peekWorkerRuntimes(p.node_id, conn) : undefined;
        const rtEntry = rtList?.find(item => item.runtime === (candidate.main_runtime ?? 'dsh'));
        const probedReady = rtEntry && (rtEntry.model_probe_status === 'ready' || rtEntry.model_probe_status === 'cached');
        if (rtEntry && Array.isArray(rtEntry.available_modes) && (rtEntry.available_modes.length > 0 || probedReady)) {
          const supported = rtEntry.available_modes.map(m => m.id);
          if (!supported.includes(candidate.runtime_mode)) {
            fail(422, {
              code: 'unsupported_runtime_mode',
              supported_modes: supported,
              message: `Unsupported runtime_mode "${candidate.runtime_mode}" for ${candidate.main_runtime ?? 'dsh'}.`,
            });
          }
        }
      }
      const updated=await ops.update(p, {...candidate,runtime_verification:b.runtime_verification}, u.owner_id);
      if (candidate.features?.computer_use === true) catalogs.invalidateNode(p.node_id);
      return {...updated,...signatureView(ctx.db,updated),...settingsNodeNamePatch(ctx.db,updated)};
    });
  }});
  for (const operation of [controlHttp.plugins, controlHttp.managePlugins]) app.route({...jsonRouteOptions(operation), handler: async req => {
    const method = operation.route.method;
    const u = await user(req), p = requireProfile(ctx, controlRouteId(req, 'agent_id'), u.owner_id);
    const b = method === 'GET' ? {action: 'list_bundles'} : body(req);
    if (method === 'POST') return writePlugin(ctx,p,b);
    const result = await rpc(p.node_id ?? '', 'node.plugins.request', {...b,agent_id: p.agent_id,action:b.action});
    if (result.error) fail(409, result.error);
    return result.plugins;
  }});
  app.route({...jsonRouteOptions(controlHttp.agentCatalog), handler: async (req) => {
    const u = await user(req),
      agentId = controlRouteId(req, 'agent_id');
    const timedOut = () => Object.assign(new Error('Catalog response timeout'), { statusCode: 504 });
    let deadline: number | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      const p = requireProfile(ctx, agentId, u.owner_id);
      const connection = settingsConnection(ctx, p);
      if (!connection) fail(503, 'target_node_id is not connected');
      deadline ??= Date.now() + inspectionTimeouts(connection.managedWindows === true).rpcMs;
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timedOut();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const pending = readAgentCatalog(p);
        // Match readNodeCapabilitiesRaw: a mid-flight node.capabilities.changed
        // invalidation (such as startup worker warm) retries once within the
        // original caller deadline when the same live node connection remains bound.
        const result = attempt === 0
          ? await pending
          : await Promise.race([
              pending,
              new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(timedOut()), remaining);
              }),
            ]);
        const after = settingsProfile(req);
        if (!settingsReadCurrent(ctx, p, after, connection) || !result.current()) {
          fail(503, 'Catalog read superseded');
        }
        const r = result.capabilities;
        return {
          agent_id: p.agent_id,
          node_id: p.node_id,
          ...settingsNodeNamePatch(ctx.db, p),
          workspace_root: p.workspace_root,
          models: modelOptions(r.models),
          skills: allowlistOptions(r.skills),
          tools: allowlistOptions(r.tools),
          commands: r.commands ?? [],
          features: featureOptions(r.features, p.work_mode === 'global' ? 'global' : 'single_thread'),
          fixed_tools: stringList(r.fixed_tools),
          inherited_approval_rules: r.inherited_approval_rules ?? null,
          platform_default_model: r.platform_default_model ?? null,
          ...(r.desktop_permissions ? { desktop_permissions: r.desktop_permissions } : {}),
        };
      } catch (error) {
        const msg = String((error as { detail?: unknown; message?: string })?.detail ?? (error as { message?: string })?.message ?? '');
        const superseded = /Catalog (?:read superseded|request cancelled)/.test(msg);
        if (attempt === 0 && superseded && settingsConnection(ctx, p) === connection) {
          continue;
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
    fail(503, 'Catalog read superseded');
  }});
  app.route({...jsonRouteOptions(controlHttp.capabilityUsage), handler: async req => {
    const u = await user(req), p = requireProfile(ctx, controlRouteId(req, 'agent_id'), u.owner_id);
    let response: Row | null;
    try { response = await gatewayRequest(ctx,p.node_id ?? '','agent.capability-usage.request',{agent_id:p.agent_id}); }
    catch { response = null; }
    const usage = response?.usage;
    if (!usage || !Number.isInteger(usage.active_schedules) || !Array.isArray(usage.busy)) {
      fail(503,{code:'capability_usage_unavailable',message:'Cannot confirm capability usage right now'});
    }
    return {checked_at:usage.checked_at,active_schedules:usage.active_schedules,busy:usage.busy,active_tasks:activeTaskCount(ctx.db,p.agent_id)};
  }});
  app.route({...jsonRouteOptions(controlHttp.agentPreview), handler: async (req) => {
    const u = await user(req),
      p = requireProfile(ctx, controlRouteId(req, 'agent_id'), u.owner_id);
    const b = body(req),
      features = JSON.parse(p.features_json);
    const r = await rpc(p.node_id ?? '', "agent.prompt.preview.request", {
      ...previewInput(b),
      agent_id: p.agent_id,
      workspace_root: requiredWorkspace(p),
      work_mode: p.work_mode === 'global' ? 'global' : 'single_thread',
      heartbeat_enabled: b.heartbeat_enabled ?? !!features.heartbeat,
      cron_enabled: b.cron_enabled ?? !!features.cron_scheduling,
    });
    return previewResponse(r.preview);
  }});
  for (const operation of [controlHttp.role, controlHttp.saveRole]) app.route({...jsonRouteOptions(operation), handler: async req => {
    const profile = settingsProfile(req);
    const connection = settingsConnection(ctx, profile);
    const node = profile.node_id;
    const unavailable = {code: 'role_unavailable', message: 'The current role agreement could not be confirmed.'};
    const tooLong = {code: 'role_too_long', message: 'The role agreement must fit within 2,000 characters.'};
    if (!node || !connection || ctx.updates?.gate(node)) fail(503, unavailable);
    const command: NodeInput<'node.agent.role.request'> = {agent_id: profile.agent_id};
    if (req.method === 'PUT') {
      const parsed = controlHttp.saveRole.response.strict().safeParse(req.body);
      if (!parsed.success) fail(422, 'A role agreement and its file version are required.');
      if (parsed.data.content.length > 2000) fail(422, tooLong);
      command.update = parsed.data;
    }
    const result = await gatewayRequest(ctx, node, 'node.agent.role.request', command);
    if (!result || !settingsBindingCurrent(ctx, profile, settingsProfile(req), connection)) fail(503, unavailable);
    if ('error' in result) {
      if (result.error === 'role_conflict') fail(409, {code: result.error, message: 'The role agreement changed. Reload it before saving.'});
      if (result.error === 'role_too_long') fail(422, tooLong);
      fail(503, unavailable);
    }
    return {content: result.role.content, version: result.role.version};
  }});
  app.route({...jsonRouteOptions(controlHttp.heartbeat), handler: async (req) => {
    const u = await user(req),
      p = requireProfile(ctx, controlRouteId(req, 'agent_id'), u.owner_id);
    if (!p.node_id) return { content: "", node_online: false };
    const r = await gatewayRequest(ctx, p.node_id, "node.heartbeat.md.request", {
      agent_id: p.agent_id,
      workspace_root: requiredWorkspace(p),
    });
    return { content: r?.content ?? "", node_online: !!r };
  }});
  app.route({...jsonRouteOptions(controlHttp.cron), handler: async (req) => {
    const u = await user(req),
      p = requireProfile(ctx, controlRouteId(req, 'agent_id'), u.owner_id);
    if (!settingsConnection(ctx,p)) fail(503, {code:'agent_node_offline',message:'The Agent computer is offline.'});
    const r = await ctx.gateway.request(p.node_id ?? '', "node.cron.jobs.request", {
      agent_id: p.agent_id,
      workspace_root: requiredWorkspace(p),
    });
    if (!Array.isArray(r?.jobs)) fail(502, "Cron result is unavailable");
    return r.jobs;
  }});
  app.route({...jsonRouteOptions(controlHttp.deleteJob), handler: async (req, reply) => {
    const u = await user(req),
      p = requireProfile(ctx, controlRouteId(req, 'agent_id'), u.owner_id);
    await deleteOwnedJob(ctx,p,u,controlRouteId(req,'job_id'));
    return reply.code(204).send();
  }});
  app.route({...jsonRouteOptions(controlHttp.skillUsage), handler: async (req) => {
    const u = await user(req),
      p = requireProfile(ctx, controlRouteId(req, 'agent_id'), u.owner_id),
      { usage: r } = await rpc(p.node_id ?? '', "node.skills.usage.request", {
        agent_id: p.agent_id,
        workspace_root: requiredWorkspace(p),
      });
    return settingsSectionDisplay('usage', p, {usage:r});
  }});
  app.route({...jsonRouteOptions(settingsHttp.policies), handler: async req => readPolicies(ctx, await user(req))});
  app.route({...jsonRouteOptions(settingsHttp.updatePolicies), handler: async req => updatePolicies(ctx, await user(req), req.body)});
  registerTaskGraphRoutes(app, ctx);
  registerChannelRoutes(app, ctx);
}
