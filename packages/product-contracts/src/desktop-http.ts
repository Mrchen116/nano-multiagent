import { readHistoryText as historyEntry } from './read-history.js';
import {validateHttpQuery, type HttpQueryFields} from './im-http-query.js';
import { nodeUpdateHttp } from './im-node-update-http.js';
import {z} from 'zod';
import {desktopUpdaterSnapshot} from './desktop-local.js';
import {
  desktopBootPayload, desktopDisplayZoomPercent, desktopNotificationPopupMode, desktopSoloStartupStates, desktopWorkspaceModes, localAdminCommands,
  type DesktopCloneSoloAgentInput, type DesktopImportSoloModelsInput, type DesktopImportSoloModelsResponse,
  type DesktopNotificationPopupMode,
  type DesktopSoloBridgeAgentSummary, type DesktopSoloBridgeAssets, type DesktopSoloBridgeModelService,
} from './desktop-local-wire.js';
export type {
  DesktopCloneSoloAgentInput, DesktopImportSoloModelsInput, DesktopImportSoloModelsResponse,
  DesktopNotificationPopupMode,
  DesktopSoloBridgeAgentSummary, DesktopSoloBridgeAssets, DesktopSoloBridgeModelService,
};
import {controlHttp} from './im-control-http.js';
import {trajectoryHttp} from './im-trajectory-http.js';
import type { DesktopBrowserActionInput, DesktopLocalConfigInput, DesktopUpdaterDismissInput, DesktopUpdaterPreferencesInput } from './desktop-local.js';
import type { CustomAcpWorkerProbeInput, CustomAcpWorkerRuntime, CustomAcpWorkerUpsertInput } from './worker-runtimes.js';
import { usageHttp } from './im-usage-http.js';
import { imHttpRequestBody, imHttpRoutes, type ImHttpRouteTemplate } from './im-http-routes.js';
import { identityHttp, type LoginInput, type OAuthProviderName, type PairRedeemInput, type RegisterInput, type SetupInput } from './im-identity-http.js';

type Method = 'GET' | 'POST' | 'PUT' | 'ANY';
type BodyMode = 'none' | 'json' | 'optional-json' | 'proxy';

function route<const M extends Method, const P extends string, const B extends BodyMode>(method: M, path: P extends `/desktop/v1/${string}` ? never : P, body: B) {
  return { method, path, body } as const;
}

function jsonRoute<const M extends Method, const P extends `/desktop/v1/${string}`, const B extends BodyMode, S extends z.ZodType>(
  method: M, path: P, body: B, response: S,
) {
  return {method, path, body, response} as const;
}
function rawRoute<const M extends Method, const P extends `/desktop/v1/${string}`, const B extends BodyMode>(
  method: M, path: P, body: B,
) {
  return {method, path, body, raw: true} as const;
}
const ok = z.object({ok: z.literal(true)});
const oauthFlowReply = ok.extend({flow_id: z.string().min(1)});
const usagePreference = z.object({
  available:z.boolean(), receiver:z.string(), decision:z.enum(['undecided','accepted','declined']), suspended:z.boolean(),
});
const networkProxyMode = z.enum(['system', 'manual', 'direct']);
const networkProxyProtocol = z.enum(['http', 'https', 'socks5']);
const networkProxyRoute = z.enum(['direct', 'system_proxy', 'manual_proxy']);
const networkProxyEffectiveSummary = z.object({
  mode: networkProxyMode,
  route: networkProxyRoute,
  display_url: z.string().nullable(),
});
const networkProxyAuthRequiredSummary = z.object({
  source: z.enum(['system', 'manual']),
  proxy_url: z.string(),
  realm: z.string().nullable(),
});
export const desktopNetworkProxySnapshot = z.object({
  revision: z.number().int(),
  mode: networkProxyMode,
  manual: z.object({
    url: z.string(),
    username: z.string().optional(),
    has_password: z.boolean(),
    no_proxy: z.string(),
  }),
  system_observed: z.object({
    enabled: z.boolean(),
    http_url: z.string().nullable(),
    https_url: z.string().nullable(),
    socks_url: z.string().nullable(),
    bypass_list: z.string(),
    pac_detected: z.boolean(),
    active_origin: z.string().nullable(),
    saved_username: z.string().optional(),
    has_saved_password: z.boolean(),
  }),
  effective: z.object({
    route: networkProxyRoute,
    display_url: z.string().nullable(),
    protocol: networkProxyProtocol.nullable(),
  }),
  auth_required: z.object({
    source: z.enum(['system', 'manual']),
    proxy_url: z.string(),
    realm: z.string().nullable(),
    detected_at_ms: z.number().int(),
  }).nullable(),
});
export type DesktopNetworkProxyMode = z.output<typeof networkProxyMode>;
export type DesktopNetworkProxyProtocol = z.output<typeof networkProxyProtocol>;
export type DesktopNetworkProxyEffectiveSummary = z.output<typeof networkProxyEffectiveSummary>;
export type DesktopNetworkProxyAuthRequiredSummary = z.output<typeof networkProxyAuthRequiredSummary>;
export type DesktopNetworkProxySnapshot = z.output<typeof desktopNetworkProxySnapshot>;
export interface DesktopNetworkProxyUpdateInput {
  expected_revision?: number;
  mode: DesktopNetworkProxyMode;
  manual?: {
    url: string;
    no_proxy: string;
    username?: string;
    password?: string;
    clear_password?: boolean;
  };
  system_auth?: {
    proxy_url: string;
    username?: string;
    password?: string;
    clear_password?: boolean;
  };
}
export const desktopSoloStartupPhases = z.enum([
  'preparing_runtime',
  'launching_im',
  'waiting_im_ready',
  'connecting_node',
]);
export type DesktopSoloStartupPhase = z.output<typeof desktopSoloStartupPhases>;
const localNodeError = z.object({
  code: z.string(),
  message: z.string(),
  config_path: z.string().optional(),
});
export type DesktopLocalNodeError = z.output<typeof localNodeError>;
const context = z.object({
  im_origin: z.string(), context_epoch: z.number().int(), platform: desktopBootPayload.shape.platform,
  seed_ready: z.boolean(), seed_error: z.string().nullable(), seed_error_guidance: z.string().nullable(),
  host_log_path: z.string(), host_log_tail: z.string().nullable().optional(),
  solo_log_path: z.string().optional(), solo_log_tail: z.string().nullable().optional(),
  pending_server_switch: desktopBootPayload.shape.pendingServerSwitch.unwrap(),
  deep_link_error: z.string().nullable(),
  workspace_mode: desktopWorkspaceModes, storage_key: z.string(), solo_available: z.boolean(),
  solo_startup_state: desktopSoloStartupStates, solo_startup_error: z.string().nullable(),
  solo_startup_phase: desktopSoloStartupPhases.nullable().optional(),
  solo_startup_elapsed_ms: z.number().int().nullable().optional(),
  solo_startup_timeout_secs: z.number().int().optional(),
  last_remote_im_origin: z.string().nullable(),
  network_proxy_effective: networkProxyEffectiveSummary.optional(),
  network_proxy_auth_required: networkProxyAuthRequiredSummary.nullable().optional(),
  local_node_error: localNodeError.nullable().optional(),
  display_zoom_percent: desktopDisplayZoomPercent.optional(),
  notification_popup_mode: desktopNotificationPopupMode.optional(),
});
const desktopDisplayPreferencesReply = z.object({
  zoom_percent: desktopDisplayZoomPercent,
  locale: z.enum(['zh', 'en']).optional(),
});
export type DesktopDisplayZoomAction = 'zoom_in' | 'zoom_out' | 'zoom_reset';
export type DesktopDisplayPreferencesInput = {
  zoom_percent?: number;
  action?: DesktopDisplayZoomAction;
  locale?: 'zh' | 'en';
};
export type DesktopDisplayPreferencesReply = z.output<typeof desktopDisplayPreferencesReply>;
const desktopNotificationPreferencesReply = z.object({
  popup_mode: desktopNotificationPopupMode,
  popups_paused: z.boolean(),
});
export type DesktopNotificationPreferencesInput = {
  popup_mode: DesktopNotificationPopupMode;
};
export type DesktopNotificationPreferencesReply = z.output<typeof desktopNotificationPreferencesReply>;
const soloNetworkStatus = z.object({
  lan_enabled: z.boolean(),
  lan_origins: z.array(z.string()),
  primary_lan_origin: z.string().nullable(),
  tailscale_installed: z.boolean(),
  tailscale_running: z.boolean(),
  tailscale_enabled: z.boolean(),
  tailscale_dns_name: z.string().nullable(),
  tailscale_origin: z.string().nullable(),
  tailscale_error: z.string().nullable(),
  active_share_origin: z.string().nullable(),
});
export type DesktopSoloNetworkStatus = z.output<typeof soloNetworkStatus>;
export type DesktopSoloNetworkUpdateInput = {lan_enabled?: boolean; tailscale_enabled?: boolean};
const workspaceItem = z.object({
  storage_key: z.string(),
  mode: desktopWorkspaceModes,
  im_origin: z.string(),
  label: z.string(),
  team_name: z.string(),
  keep_alive_in_background: z.boolean(),
  is_active: z.boolean(),
  has_session: z.boolean(),
  account_display_name: z.string().nullable(),
  account_username: z.string().nullable(),
  node_managed: z.boolean(),
  node_online: z.boolean(),
  node_state: z.enum(["stopped", "not_ready", "disconnected", "online", "unknown"]).optional(),
  solo_running: z.boolean(),
  last_used_at: z.number().int(),
});
export const desktopWorkspacesSnapshot = z.object({
  active_storage_key: z.string(),
  items: z.array(workspaceItem),
  notice: z.string().nullable().optional(),
});
export type DesktopWorkspaceItem = z.output<typeof workspaceItem>;
export type DesktopWorkspacesSnapshot = z.output<typeof desktopWorkspacesSnapshot>;
export type DesktopManageWorkspaceInput =
  | {action: 'update'; storage_key: string; keep_alive_in_background?: boolean}
  | {action: 'remove'; storage_key: string; force?: boolean};
const cloneSoloAgentResult = z.object({
  ok: z.literal(true),
  agent_id: z.string(),
  display_name: z.string(),
  collaboration_scope: z.enum(['team', 'project', 'owner_only']),
  workspace_root: z.string().nullable(),
  imported_providers: z.array(z.string()),
  imported_models: z.array(z.string()),
  memory_copied: z.boolean(),
  heartbeat_synced: z.boolean(),
});
export type DesktopCloneSoloAgentResponse = z.output<typeof cloneSoloAgentResult>;
const soloDockerExportResult = z.object({
  ok: z.literal(true),
  archive_path: z.string(),
  file_name: z.string(),
  size_bytes: z.number().int(),
  admin_username: z.string(),
  public_url: z.string(),
  security_notice: z.string().nullable().optional(),
});
export type DesktopSoloDockerExportInput = {admin_username: string; admin_password: string; public_url: string};
export type DesktopSoloDockerExportResponse = z.output<typeof soloDockerExportResult>;
export type DesktopSoloDockerExportRevealInput = {file_name: string};
const workspaceFileMeta = z.object({
  ok: z.literal(true),
  file_name: z.string(),
  relative_path: z.string(),
  resolved_path: z.string(),
  is_directory: z.boolean(),
  byte_size: z.number().int(),
  mtime_ms: z.number().int(),
  mime_type: z.string(),
  blocked_external_open: z.boolean(),
  html_preview_url: z.string().optional(),
});
export type DesktopWorkspaceFileMetaResponse = z.output<typeof workspaceFileMeta>;
export const desktopPickDirectoryReply = z.discriminatedUnion('cancelled', [
  z.object({ ok: z.literal(true), cancelled: z.literal(false), path: z.string().min(1) }),
  z.object({ ok: z.literal(true), cancelled: z.literal(true), path: z.null() }),
]);
export type DesktopPickDirectoryReply = z.output<typeof desktopPickDirectoryReply>;
const attention = ok.extend({route: z.string(), navigate_to: z.string().nullable()});
const inspect = localAdminCommands.inspect.output.omit({scheduled_at_login: true});
const connect = localAdminCommands.connect.output.extend({ownership: z.literal('managed_online')});
const trajectory = z.discriminatedUnion('mode', [
  z.object({mode:z.literal('remote')}), z.object({mode:z.literal('local'), ticket:z.string().min(1)}),
]);
const localWorkPrepare = z.discriminatedUnion('mode', [
  z.object({mode:z.literal('remote')}),
  z.object({mode:z.literal('local'), ticket:z.string().min(1), node_id:z.string().min(1)}),
]);

const historyRole = z.enum(['member','visitor','observer']);
const historyTopic = z.object({root_id:z.string(), preview:z.string(), created_at:z.string()});
const historyConversation = z.object({
  conversation_id:z.string(), title:z.string(), role:historyRole, revision:z.number().int(), suspended:z.boolean(),
  message_ids:z.array(z.string()), topics:z.array(historyTopic),
});
const historyResult = z.object({generation:z.string(), bytes:z.number().int()});

export const desktopHistorySocketRequest = z.discriminatedUnion('action', [
  z.object({seq:z.number().int(),action:z.literal('state')}),
  z.object({seq:z.number().int(),action:z.literal('read'),generation:z.string(),conversation_id:z.string(),root_id:z.string().nullable()}),
]);
export const desktopHistorySocketReply = z.object({seq:z.number().int(),status:z.number().int(),result:z.unknown()});
export type DesktopHistoryEntry = z.output<typeof historyEntry>;
export type DesktopHistoryConversation = z.output<typeof historyConversation>;
type HistoryRole = z.output<typeof historyRole>;
export type DesktopHistoryWrite = {generation:string} & (
  | {action:'read'; conversation_id:string; title:string; role:HistoryRole; revision:number; messages:DesktopHistoryEntry[]}
  | {action:'touch'; conversation_id:string; message_ids:string[]}
  | {action:'reconcile'; conversation_id:string; role:HistoryRole; revision:number; dissolved:boolean; queried_ids:string[]; messages:DesktopHistoryEntry[]}
  | {action:'suspend'; conversation_id:string}
  | {action:'forget'; conversation_id:string; message_id?:string}
  | {action:'clear'|'forget_origin'}
);

// Preserve the response stream so the preview can cancel at its own byte limit.
const previewBytes = z.custom<Response>(value => {
  if (!(value instanceof Response) || value.status !== 200 ||
      value.headers.get('content-type') !== 'application/octet-stream') return false;
  const size = value.headers.get('x-crewden-file-size');
  return size !== null && /^\d+$/.test(size) && Number.isSafeInteger(Number(size));
});

const savedAttachment = z.object({
  download_id: z.string().min(1), file_name: z.string().min(1), path: z.string().min(1),
  can_open: z.boolean(), remembered: z.boolean().optional(),
});

export const desktopImageViewerSourceKind = z.enum(['chat', 'thread']);
export const desktopImageViewerItem = z.object({
  url: z.string().min(1),
  file_name: z.string().min(1),
  message_id: z.string().min(1),
});
export const desktopImageViewerOpenReply = z.object({
  ok: z.literal(true),
  viewer_id: z.string().min(1),
});
export const desktopImageViewerStateReply = z.object({
  ok: z.literal(true),
  viewer_id: z.string().min(1),
  context_epoch: z.number().int(),
  conversation_id: z.string().min(1),
  source_kind: desktopImageViewerSourceKind,
  thread_root_message_id: z.string().nullable(),
  items: z.array(desktopImageViewerItem),
  initial_index: z.number().int().nonnegative(),
});
export type DesktopImageViewerSourceKind = z.output<typeof desktopImageViewerSourceKind>;
export type DesktopImageViewerItem = z.output<typeof desktopImageViewerItem>;
export type DesktopImageViewerState = z.output<typeof desktopImageViewerStateReply>;

export const desktopSidebarLinkOpenMode = z.enum(['sidebar', 'external']);
export const desktopSidebarSearchEngine = z.enum(['google', 'bing', 'duckduckgo', 'baidu']);
export const desktopSidebarPreferences = z.object({
  link_open_mode: desktopSidebarLinkOpenMode,
  search_engine: desktopSidebarSearchEngine,
});
export const desktopSidebarPersistedTab = z.object({
  tab_id: z.string().min(1),
  url: z.string().min(1),
  title: z.string(),
  favicon_url: z.string().nullable(),
  updated_at: z.number().int(),
});
export const desktopSidebarConversationTabs = z.object({
  conversation_id: z.string().min(1),
  tabs: z.array(desktopSidebarPersistedTab),
});
export const desktopSidebarRecentEntry = z.object({
  url: z.string().min(1),
  title: z.string(),
  host: z.string(),
  favicon_url: z.string().nullable(),
  last_visited_at: z.number().int(),
});
export const desktopSidebarAudioItem = z.object({
  tab_id: z.string().min(1),
  conversation_id: z.string().min(1),
  is_playing: z.boolean(),
  is_muted: z.boolean(),
});
const sidebarBootstrap = z.object({
  context_epoch: z.number().int(),
  preferences: desktopSidebarPreferences,
  conversations: z.array(desktopSidebarConversationTabs),
  recent_urls: z.array(desktopSidebarRecentEntry),
  active_audio: z.array(desktopSidebarAudioItem),
});
const sidebarPreferencesReply = z.object({
  ok: z.literal(true),
  preferences: desktopSidebarPreferences,
});
const sidebarTicketReply = z.object({
  ticket: z.string().min(1),
});
const sidebarBrowserOpenReply = z.object({
  ok: z.literal(true),
  evicted_tab_ids: z.array(z.string()),
});
const sidebarBrowserActionReply = z.object({
  ok: z.literal(true),
  zoom_percent: z.number().int().optional(),
  muted: z.boolean().optional(),
});
const sidebarBrowserSnapshotReply = z.object({
  ok: z.literal(true),
  snapshot_seq: z.number().int(),
  timed_out: z.boolean(),
});
const sidebarTerminalCreateReply = z.object({
  session_id: z.string().min(1),
  ticket: z.string().min(1),
  cwd: z.string(),
  cwd_label: z.string(),
  shell_name: z.string(),
  reattached: z.boolean().optional(),
});
const sidebarTerminalStatusReply = z.object({
  running: z.boolean(),
  exit_code: z.number().int().nullable(),
  has_active_child: z.boolean(),
  active_process_name: z.string().nullable(),
});

export type DesktopSidebarLinkOpenMode = z.output<typeof desktopSidebarLinkOpenMode>;
export type DesktopSidebarSearchEngine = z.output<typeof desktopSidebarSearchEngine>;
export type DesktopSidebarPreferences = z.output<typeof desktopSidebarPreferences>;
export type DesktopSidebarPersistedTab = z.output<typeof desktopSidebarPersistedTab>;
export type DesktopSidebarConversationTabs = z.output<typeof desktopSidebarConversationTabs>;
export type DesktopSidebarRecentEntry = z.output<typeof desktopSidebarRecentEntry>;
export type DesktopSidebarAudioItem = z.output<typeof desktopSidebarAudioItem>;
export type DesktopSidebarBounds = { x: number; y: number; width: number; height: number };
export type DesktopSidebarBrowserActionKind =
  | 'navigate'
  | 'back'
  | 'forward'
  | 'reload'
  | 'stop'
  | 'show'
  | 'hide'
  | 'close'
  | 'set_muted'
  | 'set_zoom'
  | 'find_start'
  | 'find_next'
  | 'find_prev'
  | 'find_stop'
  | 'open_external_scheme';

export type DesktopHttpTimeout = 'probe' | 'logout' | 'usage' | 'lan' | 'fast_api' | 'sync' | 'bootstrap' | 'control_mutation';

function authRoute<const P extends string, const B extends 'json' | 'optional-json'>(
  method: 'POST', path: P, body: B, timeout: DesktopHttpTimeout,
) {
  return {method, path, body, timeout} as const;
}

/** Loopback host operations, including the authentication overrides, transparent proxies and static fallback. */
export const desktopHttp = {
  bootstrap: route('GET', '/desktop/bootstrap', 'none'),
  internalStatus: route('GET', '/desktop/internal/status', 'none'),
  internalReload: route('POST', '/desktop/internal/reload-assets', 'none'),
  internalDeepLink: route('POST', '/desktop/internal/deep-link', 'json'),
  internalAttention: route('POST', '/desktop/internal/window-attention', 'json'),
  internalShutdown: route('POST', '/desktop/internal/shutdown', 'none'),
  context: jsonRoute('GET', '/desktop/v1/context', 'none', context),
  displayUpdatePrefs: jsonRoute('PUT', '/desktop/v1/display/preferences', 'json', desktopDisplayPreferencesReply),
  notificationUpdatePrefs: jsonRoute('PUT', '/desktop/v1/notifications/preferences', 'json', desktopNotificationPreferencesReply),
  networkProxy: jsonRoute('GET', '/desktop/v1/network-proxy', 'none', desktopNetworkProxySnapshot),
  updateNetworkProxy: jsonRoute('PUT', '/desktop/v1/network-proxy', 'json', desktopNetworkProxySnapshot),
  usagePreference: jsonRoute('GET', '/desktop/v1/usage/preference', 'none', usagePreference),
  setUsagePreference: jsonRoute('POST', '/desktop/v1/usage/preference', 'json', usagePreference),
  usageEvent: jsonRoute('POST', '/desktop/v1/usage/event', 'json', z.object({ok:z.boolean()})),
  readHistorySocket: route('GET', '/desktop/ws/read-history', 'none'),
  readHistoryState: jsonRoute('GET', '/desktop/v1/read-history/state', 'none',
    historyResult.extend({usage_known:z.boolean().optional(), user_id:z.string(), im_origin:z.string(), conversations:z.array(historyConversation)})),
  readHistoryRead: jsonRoute('POST', '/desktop/v1/read-history/read', 'json',
    z.object({generation:z.string(), messages:z.array(historyEntry), topics:z.array(historyTopic)})),
  readHistoryWrite: jsonRoute('POST', '/desktop/v1/read-history/write', 'json', historyResult),
  attention: jsonRoute('POST', '/desktop/v1/attention', 'json', attention),
  updater: jsonRoute('GET', '/desktop/v1/updater', 'none', desktopUpdaterSnapshot),
  updaterCheck: jsonRoute('POST', '/desktop/v1/updater/check', 'optional-json', desktopUpdaterSnapshot),
  updaterPreferences: jsonRoute('PUT', '/desktop/v1/updater/preferences', 'json', desktopUpdaterSnapshot),
  updaterApply: jsonRoute('POST', '/desktop/v1/updater/apply', 'json', desktopUpdaterSnapshot),
  updaterCancel: jsonRoute('POST', '/desktop/v1/updater/cancel', 'json', desktopUpdaterSnapshot),
  updaterOpenInstaller: jsonRoute('POST', '/desktop/v1/updater/open-installer', 'json', desktopUpdaterSnapshot),
  updaterDismiss: jsonRoute('POST', '/desktop/v1/updater/dismiss', 'json', desktopUpdaterSnapshot),
  switchServer: jsonRoute('PUT', '/desktop/v1/server', 'json', context),
  workspaces: jsonRoute('GET', '/desktop/v1/workspaces', 'none', desktopWorkspacesSnapshot),
  manageWorkspaces: jsonRoute('POST', '/desktop/v1/workspaces/manage', 'json', desktopWorkspacesSnapshot),
  dismissPendingServer: jsonRoute('POST', '/desktop/v1/server/pending/dismiss', 'none', ok),
  seedRetry: jsonRoute('POST', '/desktop/v1/seed/retry', 'none', context),
  soloRetry: jsonRoute('POST', '/desktop/v1/solo/retry', 'none', context),
  lanStatus: jsonRoute('GET', '/desktop/v1/lan/status', 'none', z.object({
    role: z.enum(['owner', 'member', 'none']), version: z.number().int(),
    previous_origin: z.string().nullable(), current_origin: z.string().nullable(),
    pending: z.boolean(), error: z.string().nullable(), node_running: z.boolean(),
  })),
  lanNotice: jsonRoute('POST', '/desktop/v1/lan/notice', 'json', z.object({text: z.string()})),
  lanAcknowledge: jsonRoute('POST', '/desktop/v1/lan/acknowledge', 'json', ok),
  lanRetry: jsonRoute('POST', '/desktop/v1/lan/retry', 'json', ok),
  lanVerify: jsonRoute('POST', '/desktop/v1/lan/verify', 'json', z.object({ticket: z.string()})),
  lanCommit: jsonRoute('POST', '/desktop/v1/lan/commit', 'json', ok.extend({context_epoch: z.number().int(), node_error: z.string().optional()})),
  soloNetwork: jsonRoute('GET', '/desktop/v1/solo/network', 'none', soloNetworkStatus),
  updateSoloNetwork: jsonRoute('PUT', '/desktop/v1/solo/network', 'json', soloNetworkStatus),
  soloDockerExport: jsonRoute('POST', '/desktop/v1/solo/docker-export', 'json', soloDockerExportResult),
  soloDockerExportReveal: jsonRoute('POST', '/desktop/v1/solo/docker-export/reveal', 'json', ok),
  openExternal: jsonRoute('POST', '/desktop/v1/open-external', 'json', ok),
  openDesktopPermissions: jsonRoute('POST', '/desktop/v1/system/open-desktop-permissions', 'json', ok),
  openMail: jsonRoute('POST', '/desktop/v1/open-mail', 'json', ok),
  attachmentSave: jsonRoute('POST', '/desktop/v1/attachment/save', 'json', savedAttachment),
  attachmentStatus: jsonRoute('POST', '/desktop/v1/attachment/status', 'json', z.object({
    items: z.array(z.object({
      source: z.string(), file: savedAttachment.optional(), received: z.int().nonnegative().optional(), total: z.int().nonnegative().optional(),
    })),
  })),
  // The response is the bounded original byte stream, not a JSON envelope.
  attachmentPreview: {
    method: 'POST', path: '/desktop/v1/attachment/preview', body: 'json', responseType: 'bytes', response: previewBytes,
  } as const,
  attachmentCancel: jsonRoute('POST', '/desktop/v1/attachment/cancel', 'json', ok),
  attachmentAction: jsonRoute('POST', '/desktop/v1/attachment/action', 'json', ok),
  imageViewerOpen: jsonRoute('POST', '/desktop/v1/image-viewer/open', 'json', desktopImageViewerOpenReply),
  imageViewerState: jsonRoute('GET', '/desktop/v1/image-viewer/state', 'none', desktopImageViewerStateReply),
  imageViewerInvalidate: jsonRoute('POST', '/desktop/v1/image-viewer/invalidate', 'json', ok),
  localInspect: jsonRoute('GET', '/desktop/v1/local-node/inspect', 'none', inspect),
  localSoloAssets: jsonRoute('GET', '/desktop/v1/local-node/solo-assets', 'none', localAdminCommands['inspect-solo-assets'].output),
  localImportSoloModels: jsonRoute('POST', '/desktop/v1/local-node/import-solo-models', 'optional-json', localAdminCommands['import-solo-models'].output),
  localCloneSoloAgent: jsonRoute('POST', '/desktop/v1/local-node/clone-solo-agent', 'json', cloneSoloAgentResult),
  localProbeWorkers: jsonRoute('POST', '/desktop/v1/local-node/probe-workers', 'json', localAdminCommands['probe-workers'].output),
  localRefreshWorkers: jsonRoute('POST', '/desktop/v1/local-node/refresh-workers', 'optional-json', localAdminCommands['refresh-workers'].output),
  localProbeAcpWorker: jsonRoute('POST', '/desktop/v1/local-node/acp-workers/probe', 'json', localAdminCommands['acp-worker-probe'].output),
  localUpsertAcpWorker: jsonRoute('POST', '/desktop/v1/local-node/acp-workers/upsert', 'json', localAdminCommands['acp-worker-upsert'].output),
  localDeleteAcpWorker: jsonRoute('POST', '/desktop/v1/local-node/acp-workers/delete', 'json', localAdminCommands['acp-worker-delete'].output),
  localBrowser: jsonRoute('POST', '/desktop/v1/local-node/browser', 'json', localAdminCommands.browser.output),
  localConnect: jsonRoute('POST', '/desktop/v1/local-node/connect', 'json', connect),
  localLifecycle: jsonRoute('POST', '/desktop/v1/local-node/lifecycle', 'json', inspect),
  localConfig: jsonRoute('PUT', '/desktop/v1/local-node/config', 'json', inspect.extend({restarted: z.boolean()})),
  workspaceOpen: jsonRoute('POST', '/desktop/v1/workspace/open', 'json', localAdminCommands['resolve-workspace'].output),
  workspacePickDirectory: jsonRoute('POST', '/desktop/v1/workspace/pick-directory', 'json', desktopPickDirectoryReply),
  workspaceFileMeta: jsonRoute('POST', '/desktop/v1/workspace/file-meta', 'json', workspaceFileMeta),
  workspaceFileRead: rawRoute('POST', '/desktop/v1/workspace/file-read', 'json'),
  workspaceHtmlPreview: rawRoute('GET', '/desktop/v1/workspace/html-preview', 'none'),
  trajectoryPrepare: jsonRoute('POST', '/desktop/v1/trajectory/prepare', 'json', trajectory),
  trajectorySocket: route('GET', '/desktop/ws/trajectory', 'none'),
  workPrepare: jsonRoute('POST', '/desktop/v1/work/prepare', 'json', localWorkPrepare),
  workSocket: route('GET', '/desktop/ws/work', 'none'),
  sidebarBootstrap: jsonRoute('GET', '/desktop/v1/sidebar/state', 'none', sidebarBootstrap),
  sidebarUpdatePrefs: jsonRoute('PUT', '/desktop/v1/sidebar/preferences', 'json', sidebarPreferencesReply),
  sidebarEventsPrepare: jsonRoute('POST', '/desktop/v1/sidebar/events/prepare', 'json', sidebarTicketReply),
  sidebarEventsSocket: route('GET', '/desktop/ws/sidebar-events', 'none'),
  sidebarBrowserOpen: jsonRoute('POST', '/desktop/v1/sidebar/browser/open', 'json', sidebarBrowserOpenReply),
  sidebarBrowserAction: jsonRoute('POST', '/desktop/v1/sidebar/browser/action', 'json', sidebarBrowserActionReply),
  sidebarBrowserSnapshot: jsonRoute('POST', '/desktop/v1/sidebar/browser/snapshot', 'json', sidebarBrowserSnapshotReply),
  sidebarBrowserSnapshotBytes: rawRoute('GET', '/desktop/v1/sidebar/browser/snapshot', 'none'),
  sidebarBrowserDownloadAction: jsonRoute('POST', '/desktop/v1/sidebar/browser/download/action', 'json', ok),
  sidebarRecentDelete: jsonRoute('POST', '/desktop/v1/sidebar/recent/delete', 'json', ok),
  sidebarConversationClose: jsonRoute('POST', '/desktop/v1/sidebar/conversation/close', 'json', ok),
  sidebarTerminalCreate: jsonRoute('POST', '/desktop/v1/sidebar/terminal/create', 'json', sidebarTerminalCreateReply),
  sidebarTerminalSocket: route('GET', '/desktop/ws/terminal', 'none'),
  sidebarTerminalStatus: jsonRoute('GET', '/desktop/v1/sidebar/terminal/status', 'none', sidebarTerminalStatusReply),
  sidebarTerminalClose: jsonRoute('POST', '/desktop/v1/sidebar/terminal/close', 'json', ok),
  authOAuthStart: jsonRoute('POST', '/desktop/v1/auth/oauth/start', 'json', oauthFlowReply),
  authOAuthLink: jsonRoute('POST', '/desktop/v1/auth/oauth/link', 'json', oauthFlowReply),
  authOAuthCancel: jsonRoute('POST', '/desktop/v1/auth/oauth/cancel', 'json', ok),
  authLogin: authRoute(identityHttp.login.route.method, identityHttp.login.route.url, 'json', 'bootstrap'),
  authRegister: authRoute(identityHttp.register.route.method, identityHttp.register.route.url, 'json', 'bootstrap'),
  authSetup: authRoute(identityHttp.setup.route.method, identityHttp.setup.route.url, 'json', 'bootstrap'),
  authPairRedeem: authRoute(identityHttp.pairRedeem.route.method, identityHttp.pairRedeem.route.url, 'json', 'bootstrap'),
  authOAuthExchange: authRoute(identityHttp.oauthExchange.route.method, identityHttp.oauthExchange.route.url, 'json', 'bootstrap'),
  authRefresh: authRoute(identityHttp.refresh.route.method, identityHttp.refresh.route.url, 'optional-json', 'fast_api'),
  authLogout: authRoute(identityHttp.logout.route.method, identityHttp.logout.route.url, 'optional-json', 'logout'),
  imWebSocketProxy: route('GET', '/im/ws/*path', 'none'),
  imHttpProxy: route('ANY', '/im/*path', 'proxy'),
  staticFallback: route('GET', '<fallback>', 'none'),
} as const;

/** All local query consumers; wildcard proxies forward the IM request unchanged. */
export const desktopQueries = {
  bootstrap: {required:['nonce'], optional:['next','_cb']},
  localInspect: {required:[], optional:['log_query','include_logs','include_browser','probe_chrome','include_workers']},
  imageViewerState: {required:['viewer'], optional:[]},
  workspaceHtmlPreview: {required:['preview_token'], optional:['bridge_nonce','bridge_parent_origin']},
  trajectorySocket: {required:['ticket','agent_id','session_id'], optional:[]},
  workSocket: {required:['ticket','agent_id'], optional:[]},
  sidebarEventsSocket: {required:['ticket'], optional:[]},
  sidebarBrowserSnapshotBytes: {required:['tab_id','v'], optional:[]},
  sidebarTerminalSocket: {required:['ticket','session_id'], optional:[]},
  sidebarTerminalStatus: {required:['session_id','context_epoch'], optional:[]},
} as const satisfies Partial<Record<keyof typeof desktopHttp, HttpQueryFields>>;

type QueryOperation = keyof typeof desktopQueries;
type LocalQuery<K extends QueryOperation> = Record<(typeof desktopQueries)[K]['required'][number], string>
  & Partial<Record<(typeof desktopQueries)[K]['optional'][number], string>>;

export function desktopQueryPath<K extends QueryOperation>(operation: K, fields: LocalQuery<NoInfer<K>>): string {
  const path = desktopHttp[operation].path;
  const query = new URLSearchParams();
  for (const [key,value] of Object.entries<string | undefined>(fields)) if (value !== undefined) query.set(key,value);
  validateHttpQuery(desktopQueries[operation], query, path);
  return query.size ? path + '?' + query : path;
}

function upstream<P extends ImHttpRouteTemplate, M extends (typeof imHttpRoutes)[NoInfer<P>]['methods'][number]>(
  path: P, method: M, timeout: NoInfer<P> extends '/im/ws/user' ? 'socket' : DesktopHttpTimeout,
) {
  return {path, method, body: imHttpRequestBody(method, path), timeout};
}

/** Fixed upstream operations issued by the Desktop host independently of WebView forwarding. */
export const desktopUpstreamHttp = {
  usageIngest: upstream(usageHttp.ingest.route.url, usageHttp.ingest.route.method, 'usage'),
  health: upstream('/health', 'GET', 'probe'),
  soloBootstrap: upstream(identityHttp.soloBootstrap.route.url, identityHttp.soloBootstrap.route.method, 'sync'),
  lanIdentity: upstream(identityHttp.lanIdentity.route.url, identityHttp.lanIdentity.route.method, 'lan'),
  soloAccessPolicy: upstream(identityHttp.soloAccessPolicy.route.url, identityHttp.soloAccessPolicy.route.method, 'fast_api'),
  startOAuthLink: upstream(identityHttp.startOAuthLink.route.url, identityHttp.startOAuthLink.route.method, 'fast_api'),
  imMe: upstream(identityHttp.me.route.url, identityHttp.me.route.method, 'fast_api'),
  teamMembers: upstream(identityHttp.members.route.url, identityHttp.members.route.method, 'fast_api'),
  workspaceAuthorize: upstream(trajectoryHttp.workspace.route.url, trajectoryHttp.workspace.route.method, 'fast_api'),
  trajectoryAuthorize: upstream(trajectoryHttp.authorize.route.url, trajectoryHttp.authorize.route.method, 'fast_api'),
  attachmentAuthorize: upstream(trajectoryHttp.attachment.route.url, trajectoryHttp.attachment.route.method, 'fast_api'),
  sync: upstream('/im/v1/sync', 'GET', 'sync'),
  receipts: upstream('/im/v1/message-receipts', 'POST', 'fast_api'),
  conversations: upstream('/im/v1/conversations', 'GET', 'sync'),
  wsTicket: upstream('/im/v1/auth/ws-ticket', 'POST', 'fast_api'),
  userSocket: upstream('/im/ws/user', 'GET', 'socket'),
  nodes: upstream('/im/v1/nodes', 'GET', 'sync'),
  createNodeAgent: upstream(controlHttp.create.route.url, controlHttp.create.route.method, 'control_mutation'),
  // Optional post-clone heartbeat sync must not delay a successful import for another creation budget.
  configureAgent: upstream(controlHttp.configure.route.url, controlHttp.configure.route.method, 'bootstrap'),
  nodeUpdate: upstream(nodeUpdateHttp.begin.route.url, nodeUpdateHttp.begin.route.method, 'bootstrap'),
  cancelNodeUpdate: upstream(nodeUpdateHttp.cancel.route.url, nodeUpdateHttp.cancel.route.method, 'bootstrap'),
  windowsManifest: upstream('/install/manifest.desktop-win32-x64.json', 'GET', 'bootstrap'),
  macManifest: upstream('/install/manifest.desktop-darwin-arm64.json', 'GET', 'bootstrap'),
} as const;

type EmptyAction = Record<string, never>;
type Attention = {current_route?: string; has_unsaved_form?: boolean; window_visible?: boolean; loaded_ui_sha?: string};
interface Bodies {
  displayUpdatePrefs: DesktopDisplayPreferencesInput;
  notificationUpdatePrefs: DesktopNotificationPreferencesInput;
  setUsagePreference: {enabled:boolean;receiver:string;context_epoch:number};
  updateNetworkProxy: DesktopNetworkProxyUpdateInput;
  usageEvent: {kind:'entered'|'active'|'model_ready'|'assistant_ready'|'feedback_helpful'|'feedback_problem';context_epoch:number};
  internalDeepLink: {url?: string | null; route?: string};
  internalAttention: Attention;
  attention: Attention;
  readHistoryRead: {generation:string; conversation_id:string; root_id:string|null};
  readHistoryWrite: DesktopHistoryWrite;
  updaterCheck: {manual?: boolean};
  updaterPreferences: DesktopUpdaterPreferencesInput;
  updaterApply: EmptyAction;
  updaterCancel: EmptyAction;
  updaterOpenInstaller: EmptyAction;
  updaterDismiss: DesktopUpdaterDismissInput;
  switchServer: {mode: 'solo'} | {mode?: 'remote'; im_origin: string};
  lanNotice: {version: number};
  lanAcknowledge: {version: number};
  lanRetry: EmptyAction;
  lanVerify: {storage_key: string; origin: string};
  lanCommit: {storage_key: string; ticket: string; force?: boolean};
  manageWorkspaces: DesktopManageWorkspaceInput;
  updateSoloNetwork: DesktopSoloNetworkUpdateInput;
  soloDockerExport: DesktopSoloDockerExportInput;
  soloDockerExportReveal: DesktopSoloDockerExportRevealInput;
  openExternal: {url: string};
  openDesktopPermissions: {target: 'accessibility' | 'screen_recording' | 'privacy'; ensure_running?: boolean};
  openMail: {context_epoch: number; url: string};
  attachmentSave: {context_epoch: number; request_id: string; path: string; file_name: string};
  attachmentStatus: {context_epoch: number; paths: string[]};
  attachmentPreview: {context_epoch: number; path: string; download_id: string; kind: 'text' | 'pdf' | 'html' | 'excel'};
  attachmentCancel: {context_epoch: number; request_id: string};
  attachmentAction: {context_epoch: number; download_id: string; action: 'open' | 'reveal'};
  imageViewerOpen: {
    context_epoch: number;
    conversation_id: string;
    source_kind: DesktopImageViewerSourceKind;
    thread_root_message_id?: string | null;
    items: DesktopImageViewerItem[];
    initial_index: number;
  };
  imageViewerInvalidate: {context_epoch: number; conversation_id: string};
  localImportSoloModels: DesktopImportSoloModelsInput;
  localCloneSoloAgent: DesktopCloneSoloAgentInput;
  localRefreshWorkers: EmptyAction;
  localProbeAcpWorker: CustomAcpWorkerProbeInput;
  localUpsertAcpWorker: CustomAcpWorkerUpsertInput & {runtime_id: CustomAcpWorkerRuntime};
  localDeleteAcpWorker: {runtime_id: CustomAcpWorkerRuntime};
  localProbeWorkers: {extra_path?: string; path?: string};
  localBrowser: DesktopBrowserActionInput;
  localConnect: {confirm_transfer?: boolean; node_name?: string};
  localLifecycle: {action: 'start' | 'stop' | 'restart' | 'autostart'; enabled?: boolean};
  localConfig: DesktopLocalConfigInput;
  workspaceOpen: {agent_id: string; path: string; action: 'open' | 'reveal'};
  workspacePickDirectory: {context_epoch: number; initial_path?: string | null; title?: string | null};
  workspaceFileMeta: {agent_id: string; path: string};
  workspaceFileRead: {agent_id: string; path: string; max_bytes?: number};
  trajectoryPrepare: {agent_id: string; session_id: string};
  workPrepare: {agent_id: string};
  sidebarUpdatePrefs: {link_open_mode?: DesktopSidebarLinkOpenMode; search_engine?: DesktopSidebarSearchEngine};
  sidebarEventsPrepare: {context_epoch: number};
  sidebarBrowserOpen: {context_epoch: number; tab_id: string; conversation_id: string; url: string; bounds: DesktopSidebarBounds; force_navigate?: boolean};
  sidebarBrowserAction: {context_epoch: number; tab_id: string; action: DesktopSidebarBrowserActionKind; url?: string; muted?: boolean; zoom_percent?: number; query?: string};
  sidebarBrowserSnapshot: {context_epoch: number; tab_id: string; hide_after: boolean};
  sidebarBrowserDownloadAction: {context_epoch: number; download_id: string; action: 'reveal' | 'cancel' | 'retry'};
  sidebarRecentDelete: {context_epoch: number; url: string};
  sidebarConversationClose: {context_epoch: number; conversation_id: string; reason: 'revoked' | 'closed'};
  sidebarTerminalCreate: {context_epoch: number; tab_id: string; conversation_id: string; agent_id?: string; cols: number; rows: number; force_new?: boolean};
  sidebarTerminalClose: {context_epoch: number; session_id: string};
  authOAuthStart: {context_epoch: number; provider: OAuthProviderName; return_to?: string; invite_code?: string; locale?: string};
  authOAuthLink: {context_epoch: number; provider: OAuthProviderName; return_to?: string};
  authOAuthCancel: {flow_id?: string};
  authLogin: LoginInput;
  authRegister: RegisterInput;
  authSetup: SetupInput;
  authPairRedeem: PairRedeemInput;
  authOAuthExchange: {code: string; client: 'desktop'};
  authRefresh: EmptyAction;
  authLogout: EmptyAction;
}

type Operations = typeof desktopHttp;
export type DesktopHttpOperation = keyof Operations;
type FixedOperation = Exclude<DesktopHttpOperation, 'staticFallback' | 'imWebSocketProxy' | 'imHttpProxy'>;
type JsonOperation = {[K in FixedOperation]: Operations[K]['body'] extends 'json' | 'optional-json' ? K : never}[FixedOperation];
type BodyArgs<K extends FixedOperation> = K extends JsonOperation
  ? Operations[K]['body'] extends 'optional-json' ? [body?: Bodies[K]] : [body: Bodies[K]]
  : [];

type DecodedOperation = {[K in FixedOperation]: Operations[K] extends {response:z.ZodType} ? K : never}[FixedOperation];
export type DesktopJsonOperation = {[K in DecodedOperation]: Operations[K] extends {responseType:'bytes'} ? never : K}[DecodedOperation];
export type DesktopReply<K extends DesktopJsonOperation> = z.output<Operations[K]['response']>;
type RequestParts<K extends FixedOperation> = {path: Operations[K]['path']; init: RequestInit};

/** Build the loopback request using its declared method and operation-specific JSON input. */
export function desktopRequest<K extends DecodedOperation>(operation: K, ...args: BodyArgs<NoInfer<K>>): RequestParts<K> & {response:Operations[K]['response']};
export function desktopRequest<K extends FixedOperation>(operation: K, ...args: BodyArgs<NoInfer<K>>): RequestParts<K>;
export function desktopRequest<K extends FixedOperation>(operation: K, ...args: BodyArgs<NoInfer<K>>) {
  const route = desktopHttp[operation];
  const {path, method} = route;
  const body = args[0];
  const init: RequestInit = body === undefined ? {method} : {
    method, headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  };
  return 'response' in route ? {path, init, response:route.response} : {path, init};
}
