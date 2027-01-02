/** Retain bounded settings display data without making snapshots writable authority. */
import {compatibleWorkerRuntimes, normalizeSkillDenylist, type WorkerRuntime} from '@nano/product-contracts';
import {effectiveCapabilityFeatures, effectiveSelectedTools, isComputerUseSkillActive, normalizeLegacyScheduleTools, type FeatureDependency} from '@nano/product-contracts/capabilities';
import {fail, one, type ImContext, type Row} from './context.js';
import {optionalText, requireDenylistMode, resolveEffectiveRuntimeModeMeta} from './control.js';
import type {Connection} from './gateway.js';

export type SettingsSection = 'configuration' | 'plugins' | 'cron' | 'usage';
/** Describe freshness independently of an empty, successfully read value. */
export interface SettingsRead<T = Row | Row[]> {
  source: 'current' | 'last_known' | 'unavailable';
  captured_at: string | null;
  data: T | null;
  error: {code: string; message: string} | null;
}
const pick = (value: Row, keys: string[]): Row => Object.fromEntries(keys.filter(key => key in value).map(key => [key, value[key]]));

// Presence of the new coverage fields distinguishes fresh statistics from legacy sample counts.
function currentUsage(value: Row): boolean {
  const since = (item: Row) => item?.statistics_since === null || typeof item?.statistics_since === 'string';
  return since(value) && typeof value.period_start === 'string' && typeof value.period_end === 'string'
    && Array.isArray(value.skills) && value.skills.every(since);
}

/** Return a live connection only when both persisted binding and open socket agree. */
export function settingsConnection(ctx: ImContext, profile: Row): Connection | undefined {
  const connection = ctx.gateway.nodes.get(profile.node_id);
  const node = one(ctx.db, 'SELECT owner_id FROM nodes WHERE node_id=?', profile.node_id);
  return connection && connection.owner_id === profile.owner_id && node?.owner_id === profile.owner_id
    && connection.socket.readyState === 1 && ctx.gateway.valid(connection) ? connection : undefined;
}

/** Reject a new settings mutation before it creates any durable intent.
 *
 * Raises:
 *   409: The current node is updating or has no valid open connection.
 * Notes:
 *   Recovery of already accepted operations must not call this gate.
 */
export function requireSettingsNodeOnline(ctx: ImContext, profile: Row): void {
  if (ctx.updates?.gate(profile.node_id)) fail(409, {code:'node_updating', message:'Computer is updating; try again when it reconnects'});
  if (!settingsConnection(ctx, profile)) fail(409, {code:'agent_node_offline', message:'The Agent computer is offline. Reconnect it before making changes.'});
}

/** Fence an awaited workspace file result against reconnection or rebinding. */
export function settingsBindingCurrent(ctx: ImContext, before: Row, after: Row, connection: Connection): boolean {
  return before.owner_id === after.owner_id && before.node_id === after.node_id
    && before.workspace_root === after.workspace_root && settingsConnection(ctx, after) === connection;
}

/** Also require the profile version for reads derived from editable configuration. */
export function settingsReadCurrent(ctx: ImContext, before: Row, after: Row, connection: Connection): boolean {
  return before.profile_version === after.profile_version && settingsBindingCurrent(ctx, before, after, connection);
}

/** Project configuration names and resolved selections, never the full optional catalog. */
export function configurationDisplay(profile: Row, capabilities: Row, derivedCurrent = true): Row {
  const configuredSkills: string[] = normalizeSkillDenylist(JSON.parse(profile.skills_json) ?? []);
  const configuredTools: string[] = normalizeLegacyScheduleTools(JSON.parse(profile.tool_allowlist_json) ?? []);
  const mode = requireDenylistMode(profile.skills_selection_mode, `agent_profiles(${profile.agent_id})`);
  const skills: Row[] = capabilities.skills ?? [];
  const tools: Row[] = capabilities.tools ?? [];
  const models: Row[] = capabilities.models ?? [];
  const workMode: 'global' | 'single_thread' = profile.work_mode === 'global' ? 'global' : 'single_thread';
  const mainRuntime = (profile.main_runtime ?? 'dsh') as import('@nano/product-contracts').MainAgentRuntime;
  const rawFeatures = (capabilities.features ?? []).filter((item: Row) =>
    (!Array.isArray(item?.modes) || item.modes.includes(workMode)) &&
    (mainRuntime === 'dsh' || item?.key !== 'plugin_management'));
  const features: Row = Object.fromEntries(Object.entries(JSON.parse(profile.features_json)).filter(([key]) =>
    !['memory_curation', 'skill_creation'].includes(key)
    && (key !== 'dreaming' || capabilities.memory_mode !== 'legacy')
    && (mainRuntime === 'dsh' || key !== 'plugin_management')
    && (workMode === 'global' || key !== 'proactive_planning')));
  const definitions: FeatureDependency[] = rawFeatures.map((item: Row) => ({
    key: String(item.key),
    ...(Array.isArray(item.roles) ? {roles: item.roles.filter((r: unknown): r is 'root' | 'personal' => r === 'root' || r === 'personal')} : {}),
    ...(Array.isArray(item.modes) ? {modes: item.modes.filter((m: unknown): m is 'global' | 'single_thread' => m === 'global' || m === 'single_thread')} : {}),
    default_on: !!item.default_on,
    requires: {
      features: Array.isArray(item.requires?.features) ? item.requires.features : [],
      tools: Array.isArray(item.requires?.tools) ? item.requires.tools : [],
      skills: Array.isArray(item.requires?.skills) ? item.requires.skills : [],
    },
  }));
  const draft = {features, tool_allowlist: configuredTools, skills: configuredSkills, skills_selection_mode: mode, work_mode: workMode, main_runtime: mainRuntime};
  const catalog = derivedCurrent ? {features: definitions, tools: tools.map(tool => String(tool.name)), skills: skills.map(skill => String(skill.name))} : undefined;
  const resolvedFeatures = derivedCurrent ? effectiveCapabilityFeatures(draft, definitions, catalog) : {};
  const resolvedTools = derivedCurrent ? effectiveSelectedTools(draft, catalog) : configuredTools;
  const rawWorkerPolicy = profile.worker_policy_json ? JSON.parse(profile.worker_policy_json) as { allowed_runtimes?: string[] } : null;
  const nodeWorkerRuntimes: Row[] = Array.isArray(capabilities.worker_runtimes) ? capabilities.worker_runtimes : [];
  const mainCliEntry = mainRuntime !== 'dsh'
    ? nodeWorkerRuntimes.find(item => item && item.runtime === mainRuntime)
    : undefined;
  const inheritedDefaultModel = mainRuntime === 'dsh'
    ? (derivedCurrent ? capabilities.platform_default_model : null)
    : (derivedCurrent ? (typeof mainCliEntry?.default_model === 'string' ? mainCliEntry.default_model : null) : null);
  const modelNames: string[] = mainRuntime === 'dsh'
    ? [...new Set([profile.default_model ?? inheritedDefaultModel, ...JSON.parse(profile.model_fallbacks_json)].filter(Boolean))] as string[]
    : [...new Set([profile.default_model ?? inheritedDefaultModel].filter(Boolean))] as string[];
  const mainModel = mainRuntime === 'dsh' ? models.find(model => model.name === modelNames[0]) : undefined;
  const cliModels: Row[] = Array.isArray(mainCliEntry?.models) ? mainCliEntry.models : [];
  const mainCliModel = mainRuntime !== 'dsh' ? cliModels.find(model => model?.id === modelNames[0]) : undefined;
  const level = profile.reasoning_effort ?? (
    mainRuntime === 'dsh'
      ? (derivedCurrent && mainModel?.reasoning?.kind === 'selectable' ? mainModel.reasoning.default : null)
      : (derivedCurrent && typeof mainCliModel?.default_reasoning_effort === 'string' ? mainCliModel.default_reasoning_effort : null)
  );
  const computerSkillActive = derivedCurrent ? isComputerUseSkillActive(draft, definitions, catalog) : false;
  const selectedSkills = [...new Set([...skills.map(skill => skill.name), ...configuredSkills])];
  const enabledNodeRuntimes = new Set<string>(compatibleWorkerRuntimes(
    nodeWorkerRuntimes.filter(item => item?.enabled === true).map(item => item.runtime as WorkerRuntime),
    mainRuntime,
  ));
  const revokedRuntimes =
    derivedCurrent && rawWorkerPolicy && Array.isArray(rawWorkerPolicy.allowed_runtimes) && nodeWorkerRuntimes.length > 0
      ? rawWorkerPolicy.allowed_runtimes.filter(rt => !enabledNodeRuntimes.has(rt))
      : [];
  const mainRtCatalogEntry = nodeWorkerRuntimes.find(item => item && item.runtime === mainRuntime);
  const runtimeModeMeta = resolveEffectiveRuntimeModeMeta(
    mainRuntime,
    optionalText(profile.runtime_mode),
    optionalText(profile.approval_mode),
    mainRtCatalogEntry,
  );
  return {
    profile_version: profile.profile_version,
    main_runtime: mainRuntime,
    runtime_mode: optionalText(profile.runtime_mode),
    effective_runtime_mode: runtimeModeMeta.effective_runtime_mode,
    effective_runtime_mode_label: runtimeModeMeta.effective_runtime_mode_label,
    effective_runtime_mode_risk: runtimeModeMeta.effective_runtime_mode_risk,
    derived_current: derivedCurrent,
    models: modelNames.map(name => ({name, ...pick(models.find(model => model.name === name) ?? {}, ['display_name','provider','provider_display_name']), source: name === modelNames[0] && !profile.default_model ? 'inherited' : 'explicit'})),
    reasoning: level == null ? null : {value:level,source:profile.reasoning_effort == null ? 'inherited' : 'explicit'},
    features: [...new Set([...rawFeatures.map((feature: Row) => feature.key), ...Object.keys(features)])].filter(key => !['memory_curation','skill_creation'].includes(String(key)) && (key !== 'dreaming' || capabilities.memory_mode !== 'legacy') && (workMode === 'global' || key !== 'proactive_planning')).map(key => {
      const feature = rawFeatures.find((item: Row) => item.key === key) ?? {};
      return {key,...pick(feature,['label_i18n','help_i18n']),enabled: key in features ? features[key] : derivedCurrent ? (resolvedFeatures[String(key)] ?? !!feature.default_on) : null,source:key in features?'explicit':'default'};
    }),
    tools: resolvedTools.map(name => ({name,description:tools.find(tool => tool.name === name)?.description ?? ''})),
    skills: selectedSkills
      .filter(name => name !== 'skill-creator' && (name !== 'nano-computer-use' || !derivedCurrent || computerSkillActive))
      .map(name => ({name,...pick(skills.find(skill => skill.name === name) ?? {}, ['description','source_group']),
        enabled: name === 'nano-computer-use'
          ? (derivedCurrent ? computerSkillActive : null)
          : configuredSkills.includes(name) ? false : derivedCurrent ? true : null,
        source:configuredSkills.includes(name) ? 'explicit' : 'discovered'})),
    skills_selection_mode:mode,
    approval_mode:profile.approval_mode ?? null,
    inherited_approval_rules:derivedCurrent ? capabilities.inherited_approval_rules ?? null : null,
    ...(capabilities.guardrail !== undefined ? { guardrail: capabilities.guardrail } : {}),
    ...(workMode === 'global' ? {execution_mode: profile.execution_mode ?? 'super'} : {}),
    worker_policy: rawWorkerPolicy,
    revoked_runtimes: revokedRuntimes,
  };
}

function isValidCronJobList(data: unknown): boolean {
  return Array.isArray(data) && data.every(
    item => item !== null && typeof item === 'object'
      && ['active', 'paused', 'ended'].includes(String((item as Row).status)),
  );
}

/** Read a snapshot only for the current owner, workspace and binding generation. */
export function readSettingsSnapshot(ctx: ImContext, profile: Row, section: SettingsSection): SettingsRead {
  const binding = one(ctx.db, 'SELECT owner_id,node_epoch FROM node_binding_state WHERE node_id=?', profile.node_id);
  const snapshot = one(ctx.db, 'SELECT * FROM agent_settings_snapshots WHERE agent_id=? AND section=?', profile.agent_id, section);
  if (!snapshot || !binding || binding.owner_id !== profile.owner_id || snapshot.owner_id !== profile.owner_id
    || snapshot.node_id !== profile.node_id || snapshot.node_epoch !== binding.node_epoch || snapshot.workspace_root !== profile.workspace_root)
    return {source:'unavailable',captured_at:null,data:null,error:null};
  let data = JSON.parse(snapshot.data_json);
  if (section === 'usage' && !currentUsage(data)) return {source:'unavailable',captured_at:null,data:null,error:null};
  if (section === 'cron' && !isValidCronJobList(data)) return {source:'unavailable',captured_at:null,data:null,error:null};
  if (section === 'configuration') {
    if (snapshot.profile_version !== profile.profile_version) {
      // Names remain useful; defaults/discovery from a different saved version are not current facts.
      data = configurationDisplay(profile, data, false);
    } else if (data?.skills_selection_mode !== 'explicit_denylist') {
      // Degrade unmigrated cached configuration snapshots safely instead of failing response validation.
      return {source:'unavailable',captured_at:null,data:null,error:null};
    }
  }
  return {source:'last_known',captured_at:snapshot.captured_at,data,error:null};
}

/** Persist one successful, already fenced projection for a settings section. */
export function writeSettingsSnapshot(ctx: ImContext, profile: Row, section: SettingsSection, data: Row | Row[], capturedAt: string): void {
  const binding = one(ctx.db, 'SELECT node_epoch FROM node_binding_state WHERE node_id=?', profile.node_id)!;
  ctx.db.prepare(`INSERT INTO agent_settings_snapshots(agent_id,section,owner_id,node_id,node_epoch,workspace_root,profile_version,captured_at,data_json)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(agent_id,section) DO UPDATE SET owner_id=excluded.owner_id,node_id=excluded.node_id,node_epoch=excluded.node_epoch,
    workspace_root=excluded.workspace_root,profile_version=excluded.profile_version,captured_at=excluded.captured_at,data_json=excluded.data_json`)
    .run(profile.agent_id,section,profile.owner_id,profile.node_id,binding.node_epoch,profile.workspace_root,profile.profile_version,capturedAt,JSON.stringify(data));
}

/** Remove arbitrary runtime diagnostics and retain only each section's public display fields. */
export function settingsSectionDisplay(section: Exclude<SettingsSection, 'configuration'>, profile: Row, response: Row): Row | Row[] {
  if (section === 'cron') {
    if (!Array.isArray(response.jobs)) fail(502, 'Cron result is unavailable');
    const projected = response.jobs.map((job: Row) => pick(job, ['id','name','instruction','schedule','status','enabled','delete_after_run']));
    if (!isValidCronJobList(projected)) fail(502, 'Cron result is unavailable');
    return projected;
  }
  if (section === 'plugins') {
    const plugins = response.plugins;
    if (!Array.isArray(plugins?.entries)) fail(502, 'Plugin result is unavailable');
    return {workspace:profile.workspace_root, entries:plugins.entries.map((entry: Row) => ({
      ...pick(entry,['name','display_name','version','description','enabled','state','removable']),
      rows:(entry.rows ?? []).map((row: Row) => pick(row,['id','name'])),diagnostics:[],
    })),diagnostics:[],...(plugins.pending ? {pending:pick(plugins.pending,['action','target','enabled','phase'])} : {})};
  }
  const usage = response.usage;
  if (!currentUsage(usage)) fail(502, 'Skill usage result is unavailable');
  return {agent_id:profile.agent_id,node_id:profile.node_id,node_online:true,
    ...pick(usage,['statistics_since','period_start','period_end']),
    skills:usage.skills.map((skill: Row) => ({...pick(skill,['skill_id','name','source','state','use_count','uses_since_last_B','created_at','last_used_at','archived_at','archive_error','trend_buckets','statistics_since']),
      recent_call_keys:(skill.session_refs ?? []).map((ref: Row) => `${ref.session_id}:${ref.tool_call_id}`),
      session_refs:(skill.session_refs ?? []).map((ref: Row) => pick(ref,['session_id','tool_call_id','timestamp','location']))})),
    heatmap_data:usage.heatmap_data ?? [],health:pick(usage.health ?? {},['created_auto_total','active_auto_total','used_auto_total'])};
}
