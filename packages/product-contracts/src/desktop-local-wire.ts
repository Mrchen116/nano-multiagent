import {viewerRequest, viewerFragment} from './window-bridge.js';
import { z } from 'zod';
import { guardrailStatusSchema } from './guardrail.js';
import { identityUser } from './im-identity-http.js';
import {
  customAcpWorkerProbeInputSchema,
  customAcpWorkerProbeResultSchema,
  customAcpWorkerRuntimeSchema,
  customAcpWorkerUpsertInputSchema,
  workerRuntimeCatalogItemSchema,
  workerRuntimeSchema,
} from './worker-runtimes.js';

const str = z.string(), bool = z.boolean(), int = z.number().int();
const strings = z.array(str);
const proxyInspect = z.object({
  enabled: bool,
  url: str,
  no_proxy: str,
  username: str.optional(),
  has_password: bool.optional(),
});
const proxyInput = z.object({
  enabled: bool,
  url: str,
  no_proxy: str,
  username: str.optional(),
  password: str.optional(),
  clear_password: bool.optional(),
});
const worker = workerRuntimeCatalogItemSchema.omit({enabled:true}).partial({
  model_probe_status:true, default_model:true, models:true, checked_at:true,
}).extend({
  restart_required:bool.optional(),
});
const runtimes = z.array(workerRuntimeSchema);
const catalog = z.array(workerRuntimeCatalogItemSchema);
const acpWorkerUpsert = customAcpWorkerUpsertInputSchema.extend({runtime_id: customAcpWorkerRuntimeSchema});
const acpWorkerDelete = z.object({runtime_id: customAcpWorkerRuntimeSchema});
const ownership = z.enum(['unbound','takeover_available','managed_online','managed_stopped','foreign_owner']);
const browserState = z.enum(['unsupported','not_paired','paired','verified','reconnect']);
const browserProfile = z.object({profile:str, extension_installed:bool});
const browser = z.object({
  supported:bool, state:browserState, chrome_installed:bool, chrome_running:bool, chrome_version_ok:bool,
  paired_profile:str.optional(), selected_profile:str, extension_installed:bool, profiles:z.array(browserProfile),
  last_checked_at:str.optional(),
});
const browserInput = z.discriminatedUnion('action', [
  z.object({action:z.literal('status'), profile:str.optional()}),
  z.object({action:z.literal('open-guide'), profile:str.optional(), target:z.enum(['auto','store','token']).optional()}),
  z.object({action:z.literal('pair'), profile:str.optional(), token:str}),
  z.object({action:z.literal('disconnect')}),
]);
const browserResult = z.object({browser, opened:z.enum(['store','token']).optional()});
const environment = z.array(z.object({key:str, value:str}));
const stateConflict = z.object({
  code: str,
  message: str,
  config_path: str.optional(),
});
const diagnostics = z.object({
  pid:int, quarantined:int.nonnegative(),
  relay:z.enum(['retrying','recovering','rejected','upgrade_required']).optional(),
  work:z.enum(['retrying','waiting','paused']).optional(),
  inspections:z.array(z.object({
    operation:z.enum(['catalog','preview','validation']),
    reason:z.enum(['timeout','busy']), agent_id:str.optional(),
  })),
});
export type HostDiagnostics = z.output<typeof diagnostics>;
const inspect = z.object({
  ownership, node_name:str, node_id:str.optional(), owner_id:str.optional(), desktop_managed:bool.optional(),
  desktop_proxy_generation:str.optional(),
  running:bool.optional(), ready:bool.optional(), connected:bool.optional(), pid:int.optional(), runtime_pid:int.optional(),
  active_tasks:int.optional(), version:str.optional(), autostart:bool.optional(), scheduled_at_login:bool.optional(),
  state_conflict:stateConflict.optional(), diagnostics:diagnostics.optional(),
  worker_runtime:workerRuntimeSchema.optional(), worker_runtimes:runtimes.optional(), workers:z.array(worker).optional(), browser:browser.optional(),
  proxy:proxyInspect.optional(), tool_approval_model:str.nullable().optional(),
  guardrail:guardrailStatusSchema.nullish(),
  registered_models:z.array(z.object({name:str,display_name:str})).optional(), environment:environment.optional(),
  agents:z.array(z.object({agent_id:str,display_name:str,workspace_root:str})).optional(), logs:strings.optional(),
});
const config = z.object({
  worker_runtime:workerRuntimeSchema.optional(),
  worker_runtimes:runtimes.optional(),
  proxy:proxyInput.optional(),
  tool_approval_model:str.nullish(),
  environment:environment.optional(),
  confirm_restart:bool.optional(),
}).refine(
  (value) =>
    value.worker_runtime !== undefined ||
    value.worker_runtimes !== undefined ||
    value.proxy !== undefined ||
    value.tool_approval_model !== undefined ||
    value.environment !== undefined,
  { message: 'At least one configurable local-node field is required' },
);
const empty = z.object({});
const ok = z.literal(true);
const strMap = z.object({}).catchall(str);
const lifecycleAction = z.enum(['start','stop','restart','autostart-on','autostart-off']);
const activeMetadata = z.object({version:str.optional(), sha256:str.nullable().optional(), version_root:str.optional(), ui_root:str.optional()});
const workspaceStrategy = z.enum(['reuse_source','new_isolated']);
const memoryStrategy = z.enum(['empty','copy_snapshot']);
const cloneCollaborationScope = z.enum(['team','project','owner_only']);
const soloBridgeModelService = z.object({
  provider_name:str, display_name:str, native:bool, protocol:str, base_url:str,
  auth_kind:z.enum(['api_key','oauth','local_keyless','none']), credential_ready:bool,
  models:z.array(z.object({name:str, id:str, display_name:str})),
  already_on_team_node:bool, matched_team_provider_name:str.nullable(),
});
const soloBridgeAgentSummary = z.object({
  agent_id:str, display_name:str, description:str, avatar_variant:int.nullable(),
  work_mode:z.enum(['single_thread','global']), default_model:str.nullable(),
  workspace_root:str, workspace_is_default:bool, default_workspace_strategy:workspaceStrategy,
  has_memory_files:bool, has_heartbeat:bool, role_chars:int, role_within_limit:bool,
  required_providers:strings, required_worker_runtimes:runtimes,
});
const soloBridgeTeamNodeStatus = z.object({
  ownership, node_id:str.nullable(), node_name:str, running:bool, connected:bool,
});
const soloAssetsOutput = z.object({
  solo_initialized:bool, solo_default_model:str.nullable(),
  team_node_status:soloBridgeTeamNodeStatus,
  model_services:z.array(soloBridgeModelService),
  agents:z.array(soloBridgeAgentSummary),
});
const importSoloModelsInput = z.object({providers:strings.optional()});
const importSoloModelsOutput = z.object({
  ok, imported_providers:strings, imported_models:strings,
  provider_name_map:strMap, model_name_map:strMap, hot_reloaded:bool, default_model:str,
});
const prepareSoloAgentCloneInput = z.object({
  source_agent_id:str, display_name:str.optional(),
  collaboration_scope:cloneCollaborationScope,
  workspace_strategy:workspaceStrategy,
  memory_strategy:memoryStrategy,
  auto_import_required_models:bool.optional(),
});
const prepareSoloAgentCloneOutput = z.object({
  ok, team_node_id:str, target_agent_id:str, display_name:str,
  collaboration_scope:cloneCollaborationScope,
  workspace_root:str.nullable(),
  imported_providers:strings, imported_models:strings,
  memory_copied:bool,
  create_payload:z.json(),
  update_base_payload:z.json().nullable(),
  custom_knowledge:z.json().nullable(),
});
const command = <const A extends readonly string[], I extends z.ZodType, O extends z.ZodType>(argv: A, input: I, output: O) => ({argv, input, output});

/** The words passed after local-admin, JSON stdin, and successful data for each command. */
export const localAdminCommands = {
  inspect: command(['inspect'], empty, inspect),
  supervise: command(['inspect','supervision'], empty, inspect),
  'probe-workers': command(['probe-workers'], z.object({path:str.nullable().optional()}), z.object({workers:z.array(worker)})),
  'refresh-workers': command(['refresh-workers'], empty, z.object({workers:z.array(worker), worker_runtimes:catalog, delegated_to_daemon:bool})),
  'acp-worker-probe': command(['acp-worker-probe'], customAcpWorkerProbeInputSchema,
    z.object({probe:customAcpWorkerProbeResultSchema, delegated_to_daemon:bool})),
  'acp-worker-upsert': command(['acp-worker-upsert'], acpWorkerUpsert,
    z.object({workers:z.array(worker), worker_runtimes:catalog, catalog_item:workerRuntimeCatalogItemSchema, delegated_to_daemon:bool})),
  'acp-worker-delete': command(['acp-worker-delete'], acpWorkerDelete,
    z.object({workers:z.array(worker), worker_runtimes:catalog, delegated_to_daemon:bool})),
  browser: command(['browser'], browserInput, browserResult),
  connect: command(['connect'], z.object({access_token:str, confirm_transfer:bool.optional(), active_metadata:activeMetadata.optional()}),
    z.object({ok, node_id:str, node_name:str, ready:bool, autostart:bool, pid:int.optional()})),
  lifecycle: command(['lifecycle'], z.object({action:lifecycleAction, preserve_user_stopped:bool.optional()}),
    z.object({ok, autostart:bool, running:bool, active_tasks:int})),
  config: command(['config'], config, z.object({ok, restarted:bool, running:bool})),
  'resolve-workspace': command(['resolve-workspace'], z.object({agent_id:str, target_path:str, mode:z.enum(['open','reveal','read'])}),
    z.object({ok, resolved_path:str, is_directory:bool, workspace_root:str.optional()})),
  'inspect-solo-assets': command(['inspect-solo-assets'], empty, soloAssetsOutput),
  'import-solo-models': command(['import-solo-models'], importSoloModelsInput, importSoloModelsOutput),
  'prepare-solo-agent-clone': command(['prepare-solo-agent-clone'], prepareSoloAgentCloneInput, prepareSoloAgentCloneOutput),
  'finalize-solo-agent-clone': command(['finalize-solo-agent-clone'], z.object({target_agent_id:str, custom_knowledge:z.json().nullable().optional()}), z.object({ok})),
  'cleanup-solo-agent-clone': command(['cleanup-solo-agent-clone'], z.object({target_agent_id:str}), z.object({ok})),
} as const;

export type LocalAdminCommand = keyof typeof localAdminCommands;
export type LocalAdminInput<K extends LocalAdminCommand> = z.output<(typeof localAdminCommands)[K]['input']>;
export type LocalAdminOutput<K extends LocalAdminCommand> = z.output<(typeof localAdminCommands)[K]['output']>;
export const localAdminFailure = z.object({
  ok:z.literal(false), status:int.min(400).max(599), error_code:str, message:str,
  node_name:str.optional(), active_tasks:int.optional(),
}).passthrough();
export const localAdminSuccess = z.object({ok, status:z.literal(200), data:z.json()});

export function findLocalAdminCommand(words: readonly string[]): LocalAdminCommand | undefined {
  for (const key of Object.keys(localAdminCommands) as LocalAdminCommand[]) {
    const {argv} = localAdminCommands[key];
    if (argv.length === words.length && argv.every((word, i) => word === words[i])) return key;
  }
  return undefined;
}

export type DesktopProxySettings = z.output<typeof proxyInspect>;
export type DesktopProxyConfigInput = z.output<typeof proxyInput>;
export type DesktopLocalOwnership = z.output<typeof ownership>;
export type DesktopWorkerProbeItem = z.output<typeof worker>;
export type DesktopBrowserPairingState = z.output<typeof browserState>;
export type DesktopBrowserProfileItem = z.output<typeof browserProfile>;
export type DesktopBrowserStatus = z.output<typeof browser>;
export type DesktopBrowserActionInput = z.output<typeof browserInput>;
export type DesktopBrowserActionResponse = z.output<typeof browserResult>;
export type DesktopLocalStateConflict = z.output<typeof stateConflict>;
export type DesktopLocalInspectResponse = z.output<typeof inspect>;
export type DesktopLocalConfigInput = z.output<typeof config>;
export type DesktopSoloBridgeModelService = z.output<typeof soloBridgeModelService>;
export type DesktopSoloBridgeAgentSummary = z.output<typeof soloBridgeAgentSummary>;
export type DesktopSoloBridgeAssets = z.output<typeof soloAssetsOutput>;
export type DesktopImportSoloModelsInput = z.output<typeof importSoloModelsInput>;
export type DesktopImportSoloModelsResponse = z.output<typeof importSoloModelsOutput>;
export type DesktopCloneSoloAgentInput = z.output<typeof prepareSoloAgentCloneInput>;
export type DesktopPrepareSoloAgentCloneResponse = z.output<typeof prepareSoloAgentCloneOutput>;

export const desktopWorkspaceModes = z.enum(['solo','remote']);
export const desktopSoloStartupStates = z.enum(['ready','starting','failed']);
export type DesktopWorkspaceMode = z.output<typeof desktopWorkspaceModes>;
export type DesktopSoloStartupState = z.output<typeof desktopSoloStartupStates>;

export const desktopDisplayZoomPercent = int.min(80).max(150);
export const desktopShellCapabilities = z.object({
  imageViewer: bool.optional(),
  directoryPicker: bool.optional(),
  externalOAuth: bool.optional(),
});
export type DesktopShellCapabilities = z.output<typeof desktopShellCapabilities>;
export const desktopBootGlobal = '__CREWDEN_DESKTOP__';
export const desktopBootPayload = z.object({
  bundleSha:str.nullable().optional(), appVersion:str.nullable().optional(), imOrigin:str.min(1), contextEpoch:int, platform:z.enum(['darwin-arm64','win32-x64']),
  shellProtocol:int.min(1).optional(),
  capabilities:desktopShellCapabilities.optional(),
  seedReady:bool.optional(), seedError:str.nullable().optional(), hostLogPath:str.optional(),
  pendingServerSwitch:z.object({
    target_origin:str,
    is_cleartext_http:bool,
    pairing_code:str.nullable().optional(),
    pairing_kind:z.enum(['client','node']).nullable().optional(),
  }).nullable().optional(), deepLinkError:str.nullable().optional(),
  readHistory:bool.optional(), readHistorySocket:bool.optional(), hasStoredSession:bool.optional(), cachedUser:identityUser.nullable().optional(),
  workspaceMode:desktopWorkspaceModes.optional(), storageKey:str.optional(), soloAvailable:bool.optional(),
  soloStartupState:desktopSoloStartupStates.optional(), soloStartupError:str.nullable().optional(),
  lastRemoteImOrigin:str.nullable().optional(),
  displayZoomPercent:desktopDisplayZoomPercent.optional(),
});
export type DesktopBootPayload = z.output<typeof desktopBootPayload>;

const id = str.optional(), observerId = str.min(1);
const localRequest = <const M extends string, S extends z.ZodRawShape>(method:M, fields:S) => z.object({method:z.literal(method), id, ...fields});
export const desktopBridgeRequests = {
  ping:localRequest('local.ping', {}),
  inspect:localRequest('local.inspect', {
    ownerId:str.min(1),
    logQuery:str.optional(),
    includeLogs:bool.optional(),
    includeBrowser:bool.optional(),
    probeChrome:bool.optional(),
    includeWorkers:bool.optional(),
  }),
  holdLanMove:localRequest('local.lan.hold', {ownerId:str.min(1)}),
  refreshWorkers:localRequest('local.workers.refresh', {ownerId:str}),
  updateRuntimeSettings:localRequest('local.runtime_settings.update', {
    ownerId:str, worker_runtimes:runtimes.optional(), tool_approval_model:str.nullish(), environment:environment.optional(),
  }),
  probeAcpWorker:localRequest('local.acp_workers.probe', {ownerId:str, ...customAcpWorkerProbeInputSchema.shape}),
  upsertAcpWorker:localRequest('local.acp_workers.upsert', {ownerId:str, ...acpWorkerUpsert.shape}),
  deleteAcpWorker:localRequest('local.acp_workers.delete', {ownerId:str, runtime_id:customAcpWorkerRuntimeSchema}),
  prepare:localRequest('local.trajectory.prepare', {observerId, agentId:str.min(1), sessionId:str.min(1), ownerId:str.min(1), nodeEpoch:int.optional()}),
  attachmentSources:localRequest('local.trajectory.attachment_sources', {observerId, params:z.json()}),
  request:localRequest('local.trajectory.request', {observerId, hostAttachmentAuthorized:bool.optional(), request:viewerRequest}),
  close:localRequest('local.trajectory.close', {observerId}),
  workCheck:localRequest('local.work.check', {agentId:str.min(1), ownerId:str.min(1)}),
  workPrepare:localRequest('local.work.prepare', {observerId, agentId:str.min(1), ownerId:str.min(1)}),
  workRequest:localRequest('local.work.request', {
    observerId, requestId:str.min(1), action:z.enum(['turns','item']),
    sessionId:str.optional(), turnId:str.optional(), itemId:str.optional(),
    beforeTurn:str.optional(), beforeSeq:int.optional(), limit:int.optional(),
  }),
  workClose:localRequest('local.work.close', {observerId}),
};
export const nodeAdminBridgeRequests = {
  diagnostics:localRequest('local.diagnostics', {ownerId:str.min(1), nodeId:str.min(1), pid:int}),
  workerSnapshot:localRequest('local.workers.snapshot', {ownerId:str}),
  importModels:localRequest('local.models.import', {ownerId:str, providers:z.array(z.json()), credentials:z.json()}),
  syncAgentKnowledge:localRequest('local.agents.sync_knowledge', {ownerId:str, target_agent_id:str, custom_knowledge:z.json()}),
};
export const localBridgeRequests = {...desktopBridgeRequests, ...nodeAdminBridgeRequests};
const {ping, ...otherRequests} = localBridgeRequests;
export const localBridgeRequest = z.discriminatedUnion('method', [ping, ...Object.values(otherRequests)]);
export type LocalBridgeRequest = z.output<typeof localBridgeRequest>;
export const localPing = z.object({
  node_id:str, owner_id:str, node_epoch:int.nullable(), ready:bool, connected:bool, pid:int, active_tasks:int,
});
export const localPingReply = z.object({id, ok, result:localPing});
export const desktopBridgeReplies = {
  ping:localPingReply,
  inspect:z.object({id, ok, result:inspect}),
  refreshWorkers:z.object({id, ok, result:z.object({worker_runtimes:catalog, workers:z.array(worker).optional()})}),
  updateRuntimeSettings:z.object({id, ok, result:z.object({worker_runtimes:catalog, tool_approval_model:str.nullable(), guardrail:guardrailStatusSchema.nullish()})}),
  probeAcpWorker:z.object({id, ok, result:z.object({probe:customAcpWorkerProbeResultSchema})}),
  upsertAcpWorker:z.object({id, ok, result:z.object({worker_runtimes:catalog, catalog_item:workerRuntimeCatalogItemSchema, workers:z.array(worker).optional()})}),
  deleteAcpWorker:z.object({id, ok, result:z.object({worker_runtimes:catalog, workers:z.array(worker).optional()})}),
  closed:z.object({id,ok}), failure:z.object({id,ok:z.literal(false),code:str,message:str}),
  sources:z.object({id,ok,sources:z.array(z.json())}),
  ready:z.object({type:z.literal('ready'),observerId,version:str,initialCatalog:z.json().optional()}),
  failed:z.object({type:z.literal('failed'),observerId,message:str}),
  result:z.object({type:z.literal('result'),observerId,requestId:str,value:z.json()}),
  error:z.object({type:z.literal('error'),observerId,requestId:str,code:str,message:str}),
  transportError:z.object({type:z.literal('bridge_error'),message:str}),
  fragment:viewerFragment,
  workCheck:z.object({
    id, type:z.literal('work_check'), ok,
    result:z.object({available:bool, node_id:str, main_session_id:str.nullable().optional()}),
  }),
  workReady:z.object({type:z.literal('work_ready'), observerId, snapshot:z.json()}),
  workEvent:z.object({type:z.literal('work_event'), observerId, event:z.json()}),
  workResult:z.object({type:z.literal('work_result'), observerId, requestId:str, value:z.json()}),
  workError:z.object({type:z.literal('work_error'), observerId, requestId:str.optional(), code:str, message:str}),
};

export const localBridgeReplies = {
  ...desktopBridgeReplies,
  diagnostics:z.object({id, ok, result:diagnostics}),
  workerSnapshot:z.object({id, ok, result:z.object({worker_runtimes:catalog})}),
  importModels:z.object({id, ok, result:z.object({
    imported_providers:strings, imported_models:strings, provider_name_map:strMap, model_name_map:strMap, default_model:str,
  })}),
  syncAgentKnowledge:z.object({id, ok, result:z.object({synced:bool})}),
};

/** Validate the envelope before handing an opaque SDK JSON result to the trajectory fragment encoder. */
export function localBridgeReply<K extends keyof typeof localBridgeReplies>(kind: K, value: unknown) {
  return localBridgeReplies[kind].parse(value);
}
