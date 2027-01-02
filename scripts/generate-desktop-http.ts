import {rustQueryTypeName} from './contract-inventory/desktop-http.js';
import {getImQueryFields} from '../packages/product-contracts/src/im-http-query.js';
import {desktopHttpError} from '../packages/product-contracts/src/im-http-error.js';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import {
  compareDesktopShellProtocol,
  compareDesktopShellProtocolBaseCompatibility,
  computeDesktopShellContractFingerprint,
  DESKTOP_SHELL_PROTOCOL_REL_PATH,
  loadDesktopShellProtocolSpec,
  resolveContractBaseRef,
} from './contract-inventory/desktop-shell-protocol.js';
import {desktopEventConstants, renderWKOperations} from './render-window-bridge.js';
import { renderDesktopLocal, validator } from './render-desktop-local.js';
import { desktopHttp, desktopQueries, desktopUpstreamHttp, type DesktopHttpOperation, type DesktopHttpTimeout } from '../packages/product-contracts/src/desktop-http.js';
import { controlHttp } from '../packages/product-contracts/src/im-control-http.js';
import { trajectoryHttp } from '../packages/product-contracts/src/im-trajectory-http.js';
import { nodeUpdateHttp } from '../packages/product-contracts/src/im-node-update-http.js';
import { identityHttp } from '../packages/product-contracts/src/im-identity-http.js';

const handlers = {
  bootstrap: 'handle_bootstrap', internalStatus: 'handle_internal_status', internalReload: 'handle_internal_reload',
  internalDeepLink: 'handle_internal_deep_link', internalAttention: 'handle_internal_attention', internalShutdown: 'handle_internal_shutdown',
  readHistorySocket: 'handle_history_socket', readHistoryState: 'handle_history_state', readHistoryRead: 'handle_history_read', readHistoryWrite: 'handle_history_write',
  usagePreference: 'usage::preference', setUsagePreference: 'usage::choose', usageEvent: 'usage::event',
  context: 'handle_get_context', displayUpdatePrefs: 'handle_put_display_preferences', notificationUpdatePrefs: 'handle_put_notification_preferences', networkProxy: 'network_proxy::get_network_proxy', updateNetworkProxy: 'network_proxy::put_network_proxy', attention: 'handle_v1_attention', updater: 'handle_get_updater',
  updaterCheck: 'handle_post_updater_check', updaterPreferences: 'handle_put_updater_preferences',
  updaterApply: 'handle_post_updater_apply', updaterCancel: 'handle_post_updater_cancel',
  updaterOpenInstaller: 'handle_post_updater_open_installer', updaterDismiss: 'handle_post_updater_dismiss',
  switchServer: 'handle_put_server', workspaces: 'handle_get_workspaces', manageWorkspaces: 'handle_post_workspaces_manage',
  dismissPendingServer: 'handle_dismiss_pending_server', seedRetry: 'handle_seed_retry', soloRetry: 'handle_solo_retry',
  lanStatus:'lan::status', lanNotice:'lan::notice', lanAcknowledge:'lan::acknowledge',
  lanRetry:'lan::retry', lanVerify:'lan::verify', lanCommit:'lan::commit',
  soloNetwork: 'handle_get_solo_network', updateSoloNetwork: 'handle_put_solo_network',
  soloDockerExport: 'handle_solo_docker_export', soloDockerExportReveal: 'handle_solo_docker_export_reveal',
  openExternal: 'handle_open_external', openDesktopPermissions: 'handle_open_desktop_permissions', localInspect: 'handle_local_inspect',
  openMail: 'system_actions::open_mail', attachmentSave: 'system_actions::save',
  attachmentStatus: 'system_actions::status', attachmentPreview: 'system_actions::preview',
  attachmentCancel: 'system_actions::cancel', attachmentAction: 'system_actions::act',
  imageViewerOpen: 'image_viewer::handle_image_viewer_open',
  imageViewerState: 'image_viewer::handle_image_viewer_state',
  imageViewerInvalidate: 'image_viewer::handle_image_viewer_invalidate',
  localSoloAssets: 'handle_local_solo_assets', localImportSoloModels: 'handle_local_import_solo_models', localCloneSoloAgent: 'handle_local_clone_solo_agent',
  localProbeWorkers: 'handle_local_probe_workers',
  localRefreshWorkers: 'handle_local_refresh_workers', localProbeAcpWorker: 'handle_local_probe_acp_worker', localUpsertAcpWorker: 'handle_local_upsert_acp_worker', localDeleteAcpWorker: 'handle_local_delete_acp_worker', localBrowser: 'handle_local_browser', localConnect: 'handle_local_connect', localLifecycle: 'handle_local_lifecycle',
  localConfig: 'handle_local_config', workspaceOpen: 'handle_workspace_open',
  workspacePickDirectory: 'directory_picker::handle_workspace_pick_directory',
  workspaceFileMeta: 'handle_workspace_file_meta', workspaceFileRead: 'handle_workspace_file_read',
  workspaceHtmlPreview: 'handle_workspace_html_preview', trajectoryPrepare: 'handle_local_trajectory_prepare',
  trajectorySocket: 'handle_local_trajectory_ws', workPrepare: 'handle_local_work_prepare', workSocket: 'handle_local_work_ws',
  sidebarBootstrap: 'handle_sidebar_bootstrap', sidebarUpdatePrefs: 'handle_sidebar_update_prefs',
  sidebarEventsPrepare: 'handle_sidebar_events_prepare', sidebarEventsSocket: 'handle_sidebar_events_ws',
  sidebarBrowserOpen: 'handle_sidebar_browser_open', sidebarBrowserAction: 'handle_sidebar_browser_action',
  sidebarBrowserSnapshot: 'handle_sidebar_browser_snapshot', sidebarBrowserSnapshotBytes: 'handle_sidebar_browser_snapshot_bytes',
  sidebarBrowserDownloadAction: 'handle_sidebar_browser_download_action', sidebarRecentDelete: 'handle_sidebar_recent_delete',
  sidebarConversationClose: 'handle_sidebar_conversation_close', sidebarTerminalCreate: 'handle_sidebar_terminal_create',
  sidebarTerminalSocket: 'handle_sidebar_terminal_ws', sidebarTerminalStatus: 'handle_sidebar_terminal_status',
  sidebarTerminalClose: 'handle_sidebar_terminal_close',
  authOAuthStart: 'oauth::handle_oauth_start', authOAuthLink: 'oauth::handle_oauth_link', authOAuthCancel: 'oauth::handle_oauth_cancel',
  authLogin: 'handle_im_auth_login', authRegister: 'handle_im_auth_register',
  authSetup: 'handle_im_auth_setup', authPairRedeem: 'handle_im_auth_pair_redeem', authOAuthExchange: 'handle_im_auth_oauth_exchange',
  authRefresh: 'handle_im_auth_refresh', authLogout: 'handle_im_auth_logout', imWebSocketProxy: 'handle_im_ws_proxy',
  imHttpProxy: 'handle_im_http_proxy', staticFallback: 'handle_static_or_spa',
} satisfies Record<DesktopHttpOperation, string>;

const operations = Object.keys(desktopHttp) as DesktopHttpOperation[];
const replySchemas = new Map<z.ZodType, string>();
const mounts = operations.map(op => {
  const route = desktopHttp[op];
  const {method, path} = route;
  let handler = `${method.toLowerCase()}(${handlers[op]})`;
  // The preview handler returns bounded bytes directly. JSON validation would consume them.
  if ('response' in route && !('responseType' in route && route.responseType === 'bytes')) {
    const name = replySchemas.get(route.response) ?? 'valid_' + op.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase() + '_reply';
    replySchemas.set(route.response, name);
    handler += `.layer(axum::middleware::map_response(|response: Response| checked_json_response(response, ${name})))`;
  }
  return path === '<fallback>' ? `        .fallback(${handler})` : `        .route("${path}", ${handler})`;
}).join('\n');

const rustName = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
const timeoutVariants = {
  probe: 'Probe', logout: 'Logout', usage: 'Usage', lan: 'Lan', fast_api: 'FastApi',
  sync: 'Sync', bootstrap: 'Bootstrap', control_mutation: 'ControlMutation', socket: 'ClientDefault',
} satisfies Record<DesktopHttpTimeout | 'socket', string>;
type Binding = {method: string; path: string; body: string; timeout?: keyof typeof timeoutVariants};
function endpoint({method, path, timeout}: Binding) {
  if (!timeout && !path.startsWith('/desktop/')) throw Error('Missing upstream timeout: ' + path);
  const variant = timeout ? timeoutVariants[timeout] : 'ClientDefault';
  return `Endpoint { method: Method::${method}, path: "${path}", timeout: TimeoutClass::${variant} }`;
}
const constant = (name: string, route: Binding, testOnly = false) =>
  `${testOnly ? '#[cfg(test)]\n#[allow(dead_code)]\n' : ''}pub(crate) const ${rustName(name)}: Endpoint<${route.body === 'json' || route.body === 'optional-json'}> = ${endpoint(route)};`;
const clients = [
  ...(['bootstrap','internalStatus','internalDeepLink','internalShutdown','seedRetry','soloRetry','switchServer','dismissPendingServer','context',
    'authLogin','authRegister','authSetup','authPairRedeem','authOAuthExchange','authRefresh','authLogout'] as const).map(op => constant(op, desktopHttp[op])),
  ...(['displayUpdatePrefs','notificationUpdatePrefs','usagePreference','setUsagePreference','usageEvent','networkProxy','updateNetworkProxy','soloNetwork','updateSoloNetwork','workspaces','manageWorkspaces','soloDockerExport','soloDockerExportReveal',
    'authOAuthStart','authOAuthLink','authOAuthCancel',
    'localSoloAssets','localImportSoloModels','localCloneSoloAgent','openDesktopPermissions','workspacePickDirectory','workspaceFileMeta','workspaceFileRead','workspaceHtmlPreview','workPrepare',
    'imageViewerOpen','imageViewerState','imageViewerInvalidate',
    'sidebarBootstrap','sidebarUpdatePrefs','sidebarEventsPrepare','sidebarBrowserOpen','sidebarBrowserAction','sidebarBrowserSnapshot','sidebarBrowserSnapshotBytes','sidebarBrowserDownloadAction','sidebarRecentDelete','sidebarConversationClose','sidebarTerminalCreate','sidebarTerminalStatus','sidebarTerminalClose'] as const).map(op => constant(op, desktopHttp[op], true)),
];
for (const [name, route] of Object.entries(desktopUpstreamHttp)) {
  if (name === 'nodeUpdate' || name === 'cancelNodeUpdate') {
    const start = name === 'nodeUpdate';
    const schema = start ? nodeUpdateHttp.begin.bodySchema : nodeUpdateHttp.cancel.bodySchema;
    const type = start ? 'BeginNodeUpdate' : 'CancelNodeUpdate';
    const fields = Object.entries(schema.shape).map(([key, field]) => {
      if (!(field instanceof z.ZodString)) throw Error('Unsupported node update request field: ' + key);
      return '    pub(crate) ' + key + ': String,';
    });
    clients.push('#[derive(serde::Serialize)]\npub(crate) struct ' + type + ' {\n' + fields.join('\n') + '\n}');
    clients.push(`pub(crate) const ${rustName(name)}: KeyedUpdate<${type}> = KeyedUpdate(${endpoint(route)}, std::marker::PhantomData);`);
  } else clients.push(constant(name, route));
}
const progress = nodeUpdateHttp.begin.response.pick({id:true,state:true,cancel_requested:true});
const updateStates = progress.shape.state.options;
const progressFields = Object.entries(progress.shape).map(([name, field]) => {
  let type: string;
  if (field instanceof z.ZodString) type = 'String';
  else if (field instanceof z.ZodBoolean) type = 'bool';
  else if (name === 'state' && field instanceof z.ZodEnum) type = 'UpdateState';
  else throw Error('Unsupported Desktop node update reply field: ' + name);
  const attribute = name === 'id' && type === 'String' ? '    #[serde(deserialize_with = "nonempty")]\n' : '';
  return attribute + `    pub(crate) ${name}: ${type},`;
}).join('\n');

interface Schema {
  type?: string | string[];
  enum?: string[];
  anyOf?: Schema[];
  minimum?: number;
  minLength?: number;
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
}

function authTypes(): string {
  const definitions: string[] = [];
  function rustType(name: string, s: Schema): string {
    if (s.anyOf?.length === 2 && s.anyOf.some(value => value.type === 'null')) {
      return `Option<${rustType(name,s.anyOf.find(value => value.type !== 'null')!)}>`;
    }
    if (s.type === 'integer') return s.minimum !== undefined && s.minimum >= 0 ? 'u64' : 'i64';

    if (s.enum) {
      const variants = s.enum.map(v => `    #[serde(rename = "${v}")]\n    ${v[0].toUpperCase() + v.slice(1)},`);
      definitions.push(`#[derive(Deserialize)]\npub(super) enum ${name} {\n${variants.join('\n')}\n}`);
      return name;
    }
    if (Array.isArray(s.type) && s.type.length === 2 && s.type.includes('null'))
      return `Option<${rustType(name, {...s, type: s.type.find(v => v !== 'null')})}>`;
    if (s.type === 'string') return 'String';
    if (s.type === 'boolean') return 'bool';
    if (s.type === 'array' && s.items) return `Vec<${rustType(name, s.items)}>`;
    if (s.type !== 'object' || !s.properties) throw Error('Unsupported Desktop auth schema at ' + name);
    const fields = Object.entries(s.properties).map(([key, p]) => {
      let ty = rustType(name + key.split('_').map(s => s[0].toUpperCase() + s.slice(1)).join(''), p);
      const required = s.required?.includes(key);
      const nullable = ty.startsWith('Option<');
      let attr = '';
      if (required && nullable) attr = '#[serde(deserialize_with = "required_nullable")]';
      if (!required && !nullable) { ty = `Option<${ty}>`; attr = '#[serde(default, deserialize_with = "optional_value")]'; }
      if (p.minLength !== undefined) {
        if (p.minLength !== 1 || !required || ty !== 'String') throw Error('Unsupported auth string constraint at ' + key);
        attr = '#[serde(deserialize_with = "nonempty")]';
      }
      return (attr ? '    ' + attr + '\n' : '') + `    pub(super) ${key}: ${ty},`;
    });
    definitions.push(`#[allow(dead_code)]\n#[derive(Deserialize)]\npub(super) struct ${name} {\n${fields.join('\n')}\n}`);
    return name;
  }
  rustType('ProgramSession', z.toJSONSchema(identityHttp.login.session.program) as Schema);
  return definitions.join('\n\n');
}

function rustQuery(name: string, fields: {required: readonly string[]; optional: readonly string[]}, serialize = false) {
  const members = [...fields.required.map(key => `    pub(crate) ${key}: String,`),
    ...fields.optional.map(key => `    pub(crate) ${key}: Option<String>,`)];
  const definition = `#[derive(Deserialize)]\n#[serde(deny_unknown_fields)]\npub(crate) struct ${name} {\n${members.join('\n')}\n}`;
  if (!serialize) return definition;
  const pairs = [...fields.required.map(key => `        pairs.append_pair("${key}", &self.${key});`),
    ...fields.optional.map(key => `        if let Some(value) = &self.${key} { pairs.append_pair("${key}", value); }`)];
  return definition + `\nimpl ${name} {\n    pub(crate) fn append_to(&self, target: &mut url::Url) {\n        let mut pairs = target.query_pairs_mut();\n${pairs.join('\n')}\n    }\n}`;
}

const localQueries = [
  ...Object.entries(desktopQueries).map(([name,fields]) => rustQuery(rustQueryTypeName(name),fields,name === 'bootstrap')),
  rustQuery('SettingsQuery', getImQueryFields(controlHttp.settings.route.method, controlHttp.settings.route.url)),
  rustQuery('UserSocketQuery', getImQueryFields('GET', desktopUpstreamHttp.userSocket.path), true),
].join('\n\n');

const output = `// Generated by scripts/generate-desktop-http.ts from @nano/product-contracts. DO NOT EDIT.
use super::*;

pub(super) fn routes() -> Router<Arc<HostSharedState>> {
    Router::new()
${mounts}
        .layer(axum::middleware::from_fn(|request: Request, next: axum::middleware::Next| async move {
            if request.uri().query().is_some_and(|q| !q.is_empty()) && matches!((request.method().as_str(), request.uri().path()),
                ${[...new Set(operations.filter(op => !(op in desktopQueries) && !['imWebSocketProxy','imHttpProxy','staticFallback'].includes(op)).map(op=>`(${JSON.stringify(desktopHttp[op].method)}, ${JSON.stringify(desktopHttp[op].path)})`))].join(' | ')}) {
                return json_error(StatusCode::BAD_REQUEST, "This operation accepts no query fields");
            }
            next.run(request).await
        }))
}

${localQueries}

#[cfg(test)]
pub(super) const OPERATIONS: &[(&str, &str)] = &[
${operations.map(op => `    ("${desktopHttp[op].method}", "${desktopHttp[op].path}"),`).join('\n')}
];

enum TimeoutClass {
    ClientDefault, Probe, Logout, Usage, Lan, FastApi, Sync, Bootstrap, ControlMutation,
}

pub(crate) struct Endpoint<const JSON: bool> {
    pub(crate) method: Method,
    pub(crate) path: &'static str,
    timeout: TimeoutClass,
}
impl<const JSON: bool> Endpoint<JSON> {
    fn build(&self, client: &reqwest::Client, origin: &str, path: &str) -> reqwest::RequestBuilder {
        let request = client.request(self.method.clone(), format!("{}{}", origin, path));
        let duration = match self.timeout {
            TimeoutClass::ClientDefault => return request,
            TimeoutClass::Probe => Duration::from_secs(2),
            TimeoutClass::Logout => Duration::from_secs(3),
            TimeoutClass::Usage => Duration::from_secs(4),
            TimeoutClass::Lan => Duration::from_secs(5),
            TimeoutClass::FastApi => Duration::from_secs(8),
            TimeoutClass::Sync => Duration::from_secs(10),
            TimeoutClass::Bootstrap => Duration::from_secs(15),
            TimeoutClass::ControlMutation => inspection_timeout(CREATE_CONFIG_ACKS),
        };
        request.timeout(duration)
    }
}
impl Endpoint<false> {
    pub(crate) fn request(&self, client: &reqwest::Client, origin: &str) -> reqwest::RequestBuilder {
        self.build(client, origin, self.path)
    }
}
impl Endpoint<true> {
    pub(crate) fn request(&self, client: &reqwest::Client, origin: &str, body: &impl serde::Serialize) -> reqwest::RequestBuilder {
        self.build(client, origin, self.path).json(body)
    }
    pub(super) fn encoded(&self, client: &reqwest::Client, origin: &str, body: bytes::Bytes) -> reqwest::RequestBuilder {
        self.build(client, origin, self.path).header("content-type", "application/json").body(body)
    }
    pub(crate) fn with_id(&self, client: &reqwest::Client, origin: &str, id: &str, body: &impl serde::Serialize) -> reqwest::RequestBuilder {
        let path = self.path.split('/').map(|s| if s.starts_with(':') { urlencoding_segment(id) } else { s.to_owned() }).collect::<Vec<_>>().join("/");
        self.build(client, origin, &path).json(body)
    }
}
pub(crate) struct KeyedUpdate<T>(Endpoint<true>, std::marker::PhantomData<T>);
impl<T: serde::Serialize> KeyedUpdate<T> {
    pub(crate) fn with_id(&self, client: &reqwest::Client, origin: &str, id: &str, body: &T) -> reqwest::RequestBuilder {
        self.0.with_id(client, origin, id, body)
    }
}

#[derive(Deserialize)]
pub(crate) struct UpdateProgress {
${progressFields}
}
#[derive(Deserialize)]
pub(crate) enum UpdateState {
${updateStates.map(state => '    #[serde(rename = "' + state + '")]\n    '+ state.split('_').map(word=>word[0].toUpperCase()+word.slice(1)).join('') + ',').join('\n')}
}
impl UpdateState {
    pub(crate) fn as_str(&self) -> &'static str {
        match self {
${updateStates.map(state => '            Self::'+ state.split('_').map(word=>word[0].toUpperCase()+word.slice(1)).join('') + ' => "' + state + '",').join('\n')}
        }
    }
}

${clients.join('\n')}

${'pub(super) ' + validator('valid_http_error', desktopHttpError)}

${[...replySchemas].map(([schema,name]) => 'pub(super) ' + validator(name,schema)).join('\n\n')}

${desktopEventConstants()}

${['authorize','workspace','attachment'].map(k=>'pub(super) '+validator('valid_trajectory_'+k,trajectoryHttp[k as 'authorize'|'workspace'|'attachment'].response)).join('\n\n')}

fn required_nullable<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(d: D) -> Result<Option<T>, D::Error> {
    Option::deserialize(d)
}
fn optional_value<'de, T: Deserialize<'de>, D: serde::Deserializer<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}
fn nonempty<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let value = String::deserialize(d)?;
    if value.is_empty() { return Err(serde::de::Error::custom("empty session token")); }
    Ok(value)
}

${authTypes()}
`;
const normalizeEol = (text: string): string => text.replace(/\r\n/g, '\n');
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const checkOnly = process.argv.includes('--check');
const ackShellProtocol = process.argv.includes('--ack-shell-protocol');
if (checkOnly && ackShellProtocol) {
  throw new Error('Cannot combine --check with --ack-shell-protocol');
}
const generatedLocal = renderDesktopLocal();
const shellSpec = loadDesktopShellProtocolSpec(repoRoot);
const candidateSpec = ackShellProtocol
  ? { ...shellSpec, contract_fingerprint: computeDesktopShellContractFingerprint(repoRoot).fingerprint }
  : shellSpec;
const baseRefResolution = resolveContractBaseRef(repoRoot, process.argv, process.env, {
  defaultToOriginDevelop: ackShellProtocol,
});
const shellProtocolErrors = [
  ...compareDesktopShellProtocol(repoRoot, {
    specOverride: candidateSpec,
    generatedLocalSource: generatedLocal,
  }),
  ...(baseRefResolution.error ? [baseRefResolution.error] : []),
  ...(baseRefResolution.baseRef
    ? await compareDesktopShellProtocolBaseCompatibility(repoRoot, baseRefResolution.baseRef, {
        specOverride: candidateSpec,
      })
    : []),
];
if (shellProtocolErrors.length > 0) {
  throw new Error(shellProtocolErrors.join('\n'));
}
if (ackShellProtocol) {
  writeFileSync(
    new URL('../' + DESKTOP_SHELL_PROTOCOL_REL_PATH, import.meta.url),
    JSON.stringify(candidateSpec, null, 2) + '\n',
  );
}
for (const [filename, rawGenerated] of [['apps/desktop/src/generated_desktop_http.rs',output],['apps/desktop/src/generated_desktop_local.rs',generatedLocal],
  ['src/IM/ios/NanoIM/Features/Chat/GeneratedWKBridge.swift', renderWKOperations()]]) {
  const generated = normalizeEol(rawGenerated);
  const file = new URL('../' + filename, import.meta.url);
  if (checkOnly) {
    if (normalizeEol(readFileSync(file, 'utf8')) !== generated) throw new Error(`Stale ${filename}: pnpm exec tsx scripts/generate-desktop-http.ts`);
  } else writeFileSync(file, generated);
}
