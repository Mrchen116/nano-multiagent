export type ImHttpMethod = 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
export type ImHttpRequestBody = 'none' | 'json' | 'binary';

/** Shared maximum length for a decoded named route parameter, measured in UTF-16 code units. */
export const imHttpMaxParamLength = 512;

export type ImHttpRequestBodies<Method extends ImHttpMethod> = {
  readonly [M in Method]: M extends 'GET' | 'HEAD' | 'OPTIONS' ? 'none' : ImHttpRequestBody;
};

function route<Method extends ImHttpMethod, const Bodies extends ImHttpRequestBodies<Method>>(requestBodies: ImHttpRequestBodies<Method> & Bodies) {
  const methods: readonly Method[] = Object.keys(requestBodies) as Method[];
  return { methods, requestBodies };
}

const get = { GET: 'none', HEAD: 'none' } as const;
const read = route(get);

interface ImRouteIdentity {
  methods: readonly ImHttpMethod[];
  requestBodies: Partial<ImHttpRequestBodies<ImHttpMethod>>;
  requires?: 'downloads' | 'release' | 'solo';
  websocket?: true;
}

const routes = {
  '/im/v1/usage/consent': route({ ...get, PATCH: 'json' }),
  '/im/v1/usage/activity': route({ POST: 'json' }),
  '/im/v1/usage/ingest': route({ POST: 'json' }),
  '/im/v1/usage/summary': read,
  '/*': route({ OPTIONS: 'none' }),
  '/downloads': { ...read, requires: 'downloads' },
  '/downloads/*': { ...read, requires: 'downloads' },
  '/health': read,
  '/healthz': read,
  '/im/v1/agents': read,
  '/im/v1/agents/:agent_id/capabilities': read,
  '/im/v1/agents/:agent_id/capability-usage': read,
  '/im/v1/agents/:agent_id/channel-removals/:channel_id/actions/retry': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/channels': route({ ...get, POST: 'json' }),
  '/im/v1/agents/:agent_id/channels/:channel_id': route({ PATCH: 'json', DELETE: 'none' }),
  '/im/v1/agents/:agent_id/channels/:channel_id/actions/reconnect': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/channels/sealed': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/channels/:channel_id/sealed': route({ PATCH: 'json' }),
  '/im/v1/agents/:agent_id/channels/wechat/setup/sealed': route({ ...get, POST: 'json' }),
  '/im/v1/agents/:agent_id/channels/wechat/setup': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/config': route({ ...get, PATCH: 'json' }),
  '/im/v1/agents/:agent_id/cron/jobs': read,
  '/im/v1/agents/:agent_id/cron/jobs/:job_id': route({ DELETE: 'none' }),
  '/im/v1/agents/:agent_id/deletion': route({ ...get, POST: 'json', DELETE: 'none' }),
  '/im/v1/agents/:agent_id/deletion/retry': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/event-sources': route({ ...get, POST: 'json' }),
  '/im/v1/agents/:agent_id/event-sources/:source_id': route({ PUT: 'json', DELETE: 'none' }),
  '/im/v1/agents/:agent_id/event-sources/:source_id/rotate-token': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/event-sources/:source_id/retry': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/event-sources/:source_id/recent': read,
  '/im/v1/agents/:agent_id/event-sources/sealed-v2': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/event-sources/:source_id/sealed-v2': route({ PUT: 'json' }),
  '/im/v1/agents/:agent_id/event-sources/:source_id/oauth/gmail/start-sealed': route({ POST: 'json' }),
  '/im/v1/event-source-proposals/:proposal_id/confirm-sealed': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/event-sources/:source_id/oauth/gmail/start': route({ POST: 'json' }),
  '/im/v1/event-source-proposals/:proposal_id/confirm': route({ POST: 'json' }),
  '/im/v1/event-source-proposals/:proposal_id/cancel': route({ POST: 'json' }),
  '/im/v1/credential-requests/:request_id/submit': route({ POST: 'json' }),
  '/im/v1/credential-requests/:request_id/cancel': route({ POST: 'json' }),
  '/hooks/events/:source_id': route({ POST: 'json' }),
  '/oauth/gmail/callback': read,
  '/im/v1/agents/:agent_id/heartbeat-md': read,
  '/im/v1/agents/:agent_id/lifecycle': route({ ...get, PUT: 'json' }),
  '/im/v1/agents/:agent_id/lifecycle/retry': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/plugins': route({ ...get, POST: 'json' }),
  '/im/v1/agents/:agent_id/prompt-preview': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/role': route({ ...get, PUT: 'json' }),
  '/im/v1/agents/:agent_id/settings': read,
  '/im/v1/agents/:agent_id/settings/sections/:section': read,
  '/im/v1/agents/:agent_id/skills/usage': read,
  '/im/v1/agents/:agent_id/trajectory/authorize': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/trajectory/authorize-attachment': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/trajectory/prepare': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/work': read,
  '/im/v1/agents/:agent_id/work/activity': read,
  '/im/v1/agents/:agent_id/work/delegation': read,
  '/im/v1/agents/:agent_id/work/focus': read,
  '/im/v1/agents/:agent_id/work/stop': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/work/cancel': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/work/permissions/:request_id': route({ POST: 'json' }),
  '/im/v1/agents/:agent_id/work/sessions': read,
  '/im/v1/agents/:agent_id/work/sessions/:session_id': read,
  '/im/v1/agents/:agent_id/work/sessions/:session_id/controls': read,
  '/im/v1/agents/:agent_id/work/sessions/:session_id/turns': read,
  '/im/v1/agents/:agent_id/work/sessions/:session_id/turns/:turn_id': read,
  '/im/v1/agents/:agent_id/work/sessions/:session_id/turns/:turn_id/items': read,
  '/im/v1/agents/:agent_id/work/sessions/:session_id/turns/:turn_id/items/:item_id': read,
  '/im/v1/agents/:agent_id/workspace/authorize': route({ POST: 'json' }),
  '/im/v1/attachments/capacity': read,
  '/im/v1/audio/transcriptions': route({ POST: 'binary' }),
  '/im/v1/auth/config': read,
  '/im/v1/auth/invite-preview': read,
  '/im/v1/team/settings': route({ ...get, PUT: 'json' }),
  '/im/v1/team/redeem-invite': route({ POST: 'json' }),
  '/im/v1/auth/email-code/send': route({ POST: 'json' }),
  '/im/v1/auth/login': route({ POST: 'json' }),
  '/im/v1/auth/logout': route({ POST: 'json' }),
  '/im/v1/auth/me': read,
  '/im/v1/auth/oauth/:provider/callback': read,
  '/im/v1/auth/oauth/:provider/start': read,
  '/im/v1/auth/oauth/exchange': route({ POST: 'json' }),
  '/im/v1/auth/pair-redeem': route({ POST: 'json' }),
  '/im/v1/auth/password-reset/confirm': route({ POST: 'json' }),
  '/im/v1/auth/password-reset/link/confirm': route({ POST: 'json' }),
  '/im/v1/auth/password-reset/link/inspect': route({ POST: 'json' }),
  '/im/v1/auth/refresh': route({ POST: 'json' }),
  '/im/v1/auth/register': route({ POST: 'json' }),
  '/im/v1/auth/setup': route({ POST: 'json' }),
  '/im/v1/lan/identity': read,
  '/im/v1/auth/solo-access-policy': { ...route({ PUT: 'json' }), requires: 'solo' },
  '/im/v1/auth/solo-bootstrap': { ...route({ POST: 'json' }), requires: 'solo' },
  '/im/v1/auth/ws-ticket': route({ POST: 'json' }),
  '/im/v1/bind': route({ POST: 'json' }),
  '/im/v1/team/invite-publications/:proposal_ref/claim': route({ POST: 'json' }),
  '/im/v1/company/protected-invites': read,
  '/im/v1/company/protected-invites/:invite_id/claim': route({ POST: 'json' }),
  '/im/v1/company/protected-invites/:invite_id/revoke': route({ POST: 'json' }),
  '/im/v1/company/invites': route({ ...get, POST: 'json' }),
  '/im/v1/company/invites/:invite_id/revoke': route({ POST: 'json' }),
  '/im/v1/company/join': route({ POST: 'json' }),
  '/im/v1/company/members': read,
  '/im/v1/company/members/:user_id/:action': route({ POST: 'json' }),
  '/im/v1/company/members/:user_id/password-reset-link': route({ POST: 'json' }),
  '/im/v1/people': read,
  '/im/v1/people/:user_id': read,
  '/im/v1/contacts': read,
  '/im/v1/contacts/:user_id': read,
  '/im/v1/conversations': route({ ...get, POST: 'json' }),
  '/im/v1/conversations/:conversation_id': route({ ...get, PATCH: 'json', DELETE: 'none' }),
  '/im/v1/conversations/:conversation_id/attachments': route({ ...get, POST: 'binary' }),
  '/im/v1/conversations/:conversation_id/attachments/:resource_id': read,
  '/im/v1/conversations/:conversation_id/attachments/:resource_id/html-preview-url': read,
  '/im/v1/conversations/:conversation_id/attachments/:resource_id/html-preview': read,
  '/im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream-url': read,
  '/im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream': read,
  '/im/v1/conversations/:conversation_id/commands': read,
  '/im/v1/conversations/:conversation_id/external-agent-messages/:shadow_message_id': route({ PUT: 'json' }),
  '/im/v1/conversations/:conversation_id/external-incoming': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/fork': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/hide': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/images': route({ ...get, POST: 'binary' }),
  '/im/v1/conversations/:conversation_id/images/:image_id': read,
  '/im/v1/conversations/:conversation_id/interaction-background/discard': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/join': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/message-attempts/:key': read,
  '/im/v1/conversations/:conversation_id/messages': route({ ...get, POST: 'json' }),
  '/im/v1/conversations/:conversation_id/messages/:message_id': read,
  '/im/v1/conversations/:conversation_id/messages/:message_id/attachment-annotations': read,
  '/im/v1/conversations/:conversation_id/messages/:message_id/context': read,
  '/im/v1/conversations/:conversation_id/messages/:message_id/interaction-state': route({ ...get, PUT: 'json' }),
  '/im/v1/conversations/:conversation_id/messages/:message_id/retry-processing': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/participants': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/participants/:user_id': route({ DELETE: 'none' }),
  '/im/v1/conversations/:conversation_id/permissions/:request_id': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/read': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/read-history/reconcile': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/task-activity': read,
  '/im/v1/conversations/:conversation_id/unread-threads': read,
  '/im/v1/conversations/:conversation_id/threads/:root_id': read,
  '/im/v1/conversations/:conversation_id/threads/:root_id/follow': route({ POST: 'json' }),
  '/im/v1/conversations/:conversation_id/threads/:root_id/title': route({ PATCH: 'json' }),
  '/im/v1/conversations/distill-prompt': route({ POST: 'json' }),
  '/im/v1/conversations/external/find-or-create': route({ POST: 'json' }),
  '/im/v1/device-binding/accept': route({ POST: 'json' }),
  '/im/v1/device-binding/accept-pairing': route({ POST: 'json' }),
  '/im/v1/device-binding/cancel': route({ POST: 'json' }),
  '/im/v1/device-binding/commit': route({ POST: 'json' }),
  '/im/v1/device-binding/decline': route({ POST: 'json' }),
  '/im/v1/device-binding/inspect': route({ POST: 'json' }),
  '/im/v1/device-binding/prepare': route({ POST: 'json' }),
  '/im/v1/device-binding/prove': route({ POST: 'json' }),
  '/im/v1/device-binding/recover': route({ POST: 'json' }),
  '/im/v1/device-binding/recover-device': route({ POST: 'json' }),
  '/im/v1/device-binding/start': route({ POST: 'json' }),
  '/im/v1/gateway/identity': read,
  '/im/v1/gateway/work-sync/journals/:journal_id': read,
  '/im/v1/gateway/work-sync/journals/:journal_id/events': route({ POST: 'json' }),
  '/im/v1/gateway/work-sync/journals/:journal_id/events/:seq/parts/:part': route({ PUT: 'json' }),
  '/im/v1/image-delivery/target': route({ POST: 'json' }),
  '/im/v1/intelligent-ui/api/image-search': read,
  '/im/v1/intelligent-ui/api/street-route': read,
  '/im/v1/intelligent-ui/api/wiki': read,
  '/im/v1/me': route({ ...get, PATCH: 'json' }),
  '/im/v1/me/avatar': route({ PUT: 'binary', DELETE: 'none' }),
  '/im/v1/me/email/confirm': route({ POST: 'json' }),
  '/im/v1/me/email/send-code': route({ POST: 'json' }),
  '/im/v1/me/oauth/:provider': route({ DELETE: 'none' }),
  '/im/v1/me/oauth/:provider/start': route({ POST: 'json' }),
  '/im/v1/me/password': route({ POST: 'json' }),
  '/im/v1/me/security': read,
  '/im/v1/me/timezone': route({ PATCH: 'json' }),
  '/im/v1/message-receipts': route({ POST: 'json' }),
  '/im/v1/messages/previews': route({ POST: 'json' }),
  '/im/v1/messages/search': read,
  '/im/v1/node-update/report': route({ POST: 'json' }),
  '/im/v1/nodes': read,
  '/im/v1/nodes/:node_id/agents': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/approval': read,
  '/im/v1/nodes/:node_id/browser': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/desktop-control/ensure': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/capabilities': read,
  '/im/v1/nodes/:node_id/config': route({ PATCH: 'json' }),
  '/im/v1/nodes/:node_id/prompt-preview': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/acp-workers/probe': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/acp-workers/:runtime_id': route({ PUT: 'json', DELETE: 'none' }),
  '/im/v1/nodes/:node_id/workers/refresh': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/runtime-verification': route({POST:'json'}),
  '/im/v1/agents/:agent_id/restart': route({POST:'json'}),
  '/im/v1/nodes/:node_id/runtime-settings': route({PATCH:'json'}),
  '/im/v1/nodes/:node_id/credential-target': read,
  '/im/v1/nodes/:node_id/setup/sealed': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/browser/sealed': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/acp-workers/probe/sealed': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/acp-workers/:runtime_id/sealed': route({ PUT: 'json' }),
  '/im/v1/nodes/:node_id/setup': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/update': route({ POST: 'json' }),
  '/im/v1/nodes/:node_id/update/cancel': route({ POST: 'json' }),
  '/im/v1/onboarding': read,
  '/im/v1/pa/operations/:operation_ref': read,
  '/im/v1/pa/operations/:operation_ref/desktop/claim': route({ POST: 'json' }),
  '/im/v1/pa/operations/:operation_ref/desktop/finish': route({ POST: 'json' }),
  '/im/v1/pa/operations/:operation_ref/decision': route({ POST: 'json' }),
  '/im/v1/personal-agent': route({ ...get, POST: 'json', PATCH: 'json' }),
  '/im/v1/personal-agent/blocked-contacts': read,
  '/im/v1/personal-agent/blocked-contacts/:actorId': route({ DELETE: 'none' }),
  '/im/v1/personal-agent/incidents': read,
  '/im/v1/personal-agent/incidents/:id': route({ POST: 'json' }),
  '/im/v1/personal-agent/policy': route({ PATCH: 'json' }),
  '/im/v1/personal-agent/sources': read,
  '/im/v1/policies': route({ ...get, PATCH: 'json' }),
  '/im/v1/public/install': read,
  '/im/v1/solo/devices': read,
  '/im/v1/solo/devices/:device_id/revoke': route({ POST: 'json' }),
  '/im/v1/solo/pairings': route({ POST: 'json' }),
  '/im/v1/solo/team-hosting': route({ ...get, PUT: 'json' }),
  '/im/v1/sync': read,
  '/im/v1/task-graphs': route({ ...get, POST: 'json' }),
  '/im/v1/task-graphs/:graph_id': route({ ...get, DELETE: 'json' }),
  '/im/v1/task-graphs/:graph_id/apply': route({ POST: 'json' }),
  '/im/v1/task-graphs/:graph_id/runtime': read,
  '/im/v1/task-graphs/focus': read,
  '/im/v1/task-graphs/nodes': read,
  '/im/v1/uploads': route({ POST: 'binary' }),
  '/im/v1/users/:user_id/avatar': read,
  '/im/ws/agent-trajectory': { ...read, websocket: true },
  '/im/ws/gateway': { ...read, websocket: true },
  '/im/ws/node-trajectory': { ...read, websocket: true },
  '/im/ws/user': { ...read, websocket: true },
  '/install.sh': read,
  '/install/candidates/:id/:manifest': { ...read, requires: 'release' },
  '/install/manifest.desktop-darwin-arm64.json': read,
  '/install/manifest.desktop-win32-x64.json': read,
  '/install/manifest.headless-darwin-arm64.json': read,
  '/install/manifest.headless-darwin-x64.json': read,
  '/install/manifest.headless-linux-arm64.json': read,
  '/install/manifest.headless-linux-x64.json': read,
  '/install/manifest.json': read,
  '/install/manifest.win32-x64.json': read,
  '/install/nano-node.tgz': read,
  '/media': read,
  '/media/*': read,
  '/trajectory/*': read,
} as const satisfies Record<string, ImRouteIdentity>;

/** Every mounted method, including methods on conditional routes, must declare its request encoding. */
export const imHttpRoutes = routes satisfies {
  [Path in keyof typeof routes]: { requestBodies: ImHttpRequestBodies<(typeof routes)[Path]['methods'][number]> };
};

export type ImHttpRouteTemplate = keyof typeof imHttpRoutes;

/** Return the declared request encoding for a method on its registered path template. */
export function imHttpRequestBody(method: string, template: ImHttpRouteTemplate): ImHttpRequestBody {
  const bodies: Partial<Record<string, ImHttpRequestBody>> = imHttpRoutes[template].requestBodies;
  const body = bodies[method.toUpperCase()];
  if (!body) throw new TypeError(`Undeclared IM method: ${method} ${template}`);
  return body;
}

interface RouteNode {
  literals: Map<string, RouteNode>;
  param?: RouteNode;
  wildcard?: ImHttpRouteTemplate;
  template?: ImHttpRouteTemplate;
}

const newNode = (): RouteNode => ({ literals: new Map() });
const roots = new Map<string, RouteNode>();

for (const template of Object.keys(imHttpRoutes) as ImHttpRouteTemplate[]) {
  for (const method of imHttpRoutes[template].methods) {
    let node = roots.get(method) ?? newNode();
    roots.set(method, node);
    for (const segment of template.slice(1).split('/')) {
      if (segment === '*') {
        node.wildcard = template;
        break;
      }
      if (segment.startsWith(':')) {
        node = node.param ??= newNode();
      } else {
        const child = node.literals.get(segment) ?? newNode();
        node.literals.set(segment, child);
        node = child;
      }
    }
    if (!template.endsWith('/*')) node.template = template;
  }
}

function matchNode(node: RouteNode, segments: string[], index: number): ImHttpRouteTemplate | undefined {
  if (index === segments.length) return node.template;
  const segment = segments[index];
  const literal = node.literals.get(segment);
  const exact = literal && matchNode(literal, segments, index + 1);
  if (exact) return exact;
  const param = node.param && segment.length <= imHttpMaxParamLength && matchNode(node.param, segments, index + 1);
  return param || node.wildcard;
}

/** Resolve an IM pathname against the declared listener routes for this HTTP method.
 *
 * Args:
 *   method: HTTP method of the request.
 *   pathname: Encoded path as sent to the listener. Any query and fragment are ignored.
 *
 * Returns:
 *   The matched template, including conditional routes, or undefined for an unknown or malformed path.
 */
export function matchImHttpRoute(method: string, pathname: string): ImHttpRouteTemplate | undefined {
  const root = roots.get(method.toUpperCase());
  if (!root || !pathname.startsWith('/')) return undefined;
  const segments = pathname.split(/[?#]/, 1)[0].slice(1).split('/');
  try {
    // Split before decoding so an encoded slash stays in its original parameter.
    return matchNode(root, segments.map(decodeURIComponent), 0);
  } catch (error) {
    if (error instanceof URIError) return undefined;
    throw error;
  }
}

export {getImQueryFields, imHttpQueries, readImQuery, validateHttpQuery, validateImQuery} from './im-http-query.js';
export type {HttpQueryFields, ImQueryArgs, ImQueryValue} from './im-http-query.js';
