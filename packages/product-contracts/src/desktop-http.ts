import {trajectoryHttp} from './im-trajectory-http.js';
import type { DesktopBrowserActionInput, DesktopLocalConfigInput, DesktopUpdaterDismissInput, DesktopUpdaterPreferencesInput } from './desktop-local.js';
import { imHttpRequestBody, imHttpRoutes, type ImHttpRouteTemplate } from './im-http-routes.js';
import { identityHttp, type LoginInput, type RegisterInput } from './im-identity-http.js';

type Method = 'GET' | 'POST' | 'PUT' | 'ANY';
type BodyMode = 'none' | 'json' | 'optional-json' | 'proxy';

function route<const M extends Method, const P extends string, const B extends BodyMode>(method: M, path: P, body: B) {
  return { method, path, body } as const;
}

/** Loopback host operations, including the authentication overrides, transparent proxies and static fallback. */
export const desktopHttp = {
  bootstrap: route('GET', '/desktop/bootstrap', 'none'),
  internalStatus: route('GET', '/desktop/internal/status', 'none'),
  internalReload: route('POST', '/desktop/internal/reload-assets', 'none'),
  internalDeepLink: route('POST', '/desktop/internal/deep-link', 'json'),
  internalAttention: route('POST', '/desktop/internal/window-attention', 'json'),
  internalShutdown: route('POST', '/desktop/internal/shutdown', 'none'),
  context: route('GET', '/desktop/v1/context', 'none'),
  attention: route('POST', '/desktop/v1/attention', 'json'),
  updater: route('GET', '/desktop/v1/updater', 'none'),
  updaterCheck: route('POST', '/desktop/v1/updater/check', 'optional-json'),
  updaterPreferences: route('PUT', '/desktop/v1/updater/preferences', 'json'),
  updaterApply: route('POST', '/desktop/v1/updater/apply', 'json'),
  updaterCancel: route('POST', '/desktop/v1/updater/cancel', 'json'),
  updaterOpenInstaller: route('POST', '/desktop/v1/updater/open-installer', 'json'),
  updaterDismiss: route('POST', '/desktop/v1/updater/dismiss', 'json'),
  switchServer: route('PUT', '/desktop/v1/server', 'json'),
  dismissPendingServer: route('POST', '/desktop/v1/server/pending/dismiss', 'none'),
  seedRetry: route('POST', '/desktop/v1/seed/retry', 'none'),
  openExternal: route('POST', '/desktop/v1/open-external', 'json'),
  localInspect: route('GET', '/desktop/v1/local-node/inspect', 'none'),
  localProbeWorkers: route('POST', '/desktop/v1/local-node/probe-workers', 'json'),
  localBrowser: route('POST', '/desktop/v1/local-node/browser', 'json'),
  localConnect: route('POST', '/desktop/v1/local-node/connect', 'json'),
  localLifecycle: route('POST', '/desktop/v1/local-node/lifecycle', 'json'),
  localConfig: route('PUT', '/desktop/v1/local-node/config', 'json'),
  workspaceOpen: route('POST', '/desktop/v1/workspace/open', 'json'),
  trajectoryPrepare: route('POST', '/desktop/v1/trajectory/prepare', 'json'),
  trajectorySocket: route('GET', '/desktop/ws/trajectory', 'none'),
  authLogin: route(identityHttp.login.route.method, identityHttp.login.route.url, 'json'),
  authRegister: route(identityHttp.register.route.method, identityHttp.register.route.url, 'json'),
  authRefresh: route(identityHttp.refresh.route.method, identityHttp.refresh.route.url, 'optional-json'),
  authLogout: route(identityHttp.logout.route.method, identityHttp.logout.route.url, 'optional-json'),
  imWebSocketProxy: route('GET', '/im/ws/*path', 'none'),
  imHttpProxy: route('ANY', '/im/*path', 'proxy'),
  staticFallback: route('GET', '<fallback>', 'none'),
} as const;

function upstream<P extends ImHttpRouteTemplate, M extends (typeof imHttpRoutes)[NoInfer<P>]['methods'][number]>(path: P, method: M) {
  return {path, method, body: imHttpRequestBody(method, path)};
}

/** Fixed upstream operations issued by the Desktop host independently of WebView forwarding. */
export const desktopUpstreamHttp = {
  imMe: upstream(identityHttp.me.route.url, identityHttp.me.route.method),
  workspaceAuthorize: upstream(trajectoryHttp.workspace.route.url, trajectoryHttp.workspace.route.method),
  trajectoryAuthorize: upstream(trajectoryHttp.authorize.route.url, trajectoryHttp.authorize.route.method),
  attachmentAuthorize: upstream(trajectoryHttp.attachment.route.url, trajectoryHttp.attachment.route.method),
  sync: upstream('/im/v1/sync', 'GET'),
  conversations: upstream('/im/v1/conversations', 'GET'),
  wsTicket: upstream('/im/v1/auth/ws-ticket', 'POST'),
  userSocket: upstream('/im/ws/user', 'GET'),
  nodes: upstream('/im/v1/nodes', 'GET'),
  nodeUpdate: upstream('/im/v1/nodes/:node_id/update', 'POST'),
  cancelNodeUpdate: upstream('/im/v1/nodes/:node_id/update/cancel', 'POST'),
  windowsManifest: upstream('/install/manifest.desktop-win32-x64.json', 'GET'),
  macManifest: upstream('/install/manifest.desktop-darwin-arm64.json', 'GET'),
} as const;

type EmptyAction = Record<string, never>;
type Attention = {current_route?: string; has_unsaved_form?: boolean; window_visible?: boolean; loaded_ui_sha?: string};
interface Bodies {
  internalDeepLink: {url?: string | null; route?: string};
  internalAttention: Attention;
  attention: Attention;
  updaterCheck: {manual?: boolean};
  updaterPreferences: DesktopUpdaterPreferencesInput;
  updaterApply: EmptyAction;
  updaterCancel: EmptyAction;
  updaterOpenInstaller: EmptyAction;
  updaterDismiss: DesktopUpdaterDismissInput;
  switchServer: {im_origin: string};
  openExternal: {url: string};
  localProbeWorkers: {extra_path?: string; path?: string};
  localBrowser: DesktopBrowserActionInput;
  localConnect: {confirm_transfer?: boolean; node_name?: string};
  localLifecycle: {action: 'start' | 'stop' | 'restart' | 'autostart'; enabled?: boolean};
  localConfig: DesktopLocalConfigInput;
  workspaceOpen: {agent_id: string; path: string; action: 'open' | 'reveal'};
  trajectoryPrepare: {agent_id: string; session_id: string};
  authLogin: LoginInput;
  authRegister: RegisterInput;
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

/** Build the loopback request using its declared method and operation-specific JSON input. */
export function desktopRequest<K extends FixedOperation>(operation: K, ...args: BodyArgs<NoInfer<K>>): {path: Operations[K]['path']; init: RequestInit} {
  const {path, method} = desktopHttp[operation];
  const body = args[0];
  const init: RequestInit = body === undefined ? {method} : {
    method, headers: {'content-type': 'application/json'}, body: JSON.stringify(body),
  };
  return {path, init};
}
