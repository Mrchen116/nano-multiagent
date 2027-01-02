import type { ImHttpMethod, ImHttpRouteTemplate, imHttpRoutes } from './im-http-routes.js';

/** Wire field names. A route without an entry accepts an empty query. */
export interface HttpQueryFields {
  required: readonly string[];
  optional: readonly string[];
  open?: boolean;
  missingStatus?: number;
}

function fields<const R extends readonly string[], const O extends readonly string[]>(required: R, optional: O) {
  return {required, optional};
}

const noQuery = fields([], []);
const agent = fields([], ['agent_id']);
const receipt = fields(['agent_id', 'upload_key'], ['lifecycle_revision']);
const download = fields([], ['agent_id', 'filename', 'view']);
const media = fields(['file_name'], ['agent_id', 'lifecycle_revision', 'external_incoming', 'screenshot', 'file']);
const actorFilter = ['assignee_type', 'assignee_id', 'conversation_id', 'query', 'limit', 'cursor'] as const;
const work = '/im/v1/agents/:agent_id/work';
const conversation = '/im/v1/conversations/:conversation_id';
const graph = '/im/v1/task-graphs';
type Operations = { [P in ImHttpRouteTemplate]: `${(typeof imHttpRoutes)[P]['methods'][number]} ${P}` }[ImHttpRouteTemplate];

export const imHttpQueries = {
  'GET /im/v1/usage/summary': fields([], ['days','channel','version','platform']),
  'GET /im/v1/auth/invite-preview': fields(['code'], ['agent']),
  'GET /im/v1/company/members': fields([], ['cursor', 'status']),
  'GET /im/v1/people': fields([], ['q', 'cursor']),
  'GET /im/v1/contacts': fields([], ['q', 'kind', 'cursor']),
  'GET /im/v1/messages/search': fields(['q'], ['kind', 'limit', 'cursor']),
  'GET /im/v1/conversations': fields([], ['scope','agent_id']),
  [`GET ${conversation}`]: agent,
  [`GET ${conversation}/messages`]: fields([], ['limit','before_message_id','view','agent_id']),
  [`POST ${conversation}/messages`]: agent,
  [`GET ${conversation}/commands`]: agent,
  [`GET ${conversation}/messages/:message_id/attachment-annotations`]: fields(['attachment_url'], []),
  [`GET ${conversation}/messages/:message_id/context`]: fields(['direction'], []),
  [`GET ${conversation}/messages/:message_id`]: agent,
  [`GET ${conversation}/threads/:root_id`]: fields([], ['agent_id','limit','before','from_cursor']),
  [`GET ${conversation}/unread-threads`]: agent,
  [`POST ${conversation}/external-incoming`]: agent,
  [`GET ${conversation}/images`]: receipt,
  [`GET ${conversation}/attachments`]: receipt,
  [`POST ${conversation}/images`]: media,
  [`POST ${conversation}/attachments`]: media,
  [`GET ${conversation}/images/:image_id`]: download,
  [`GET ${conversation}/attachments/:resource_id`]: download,
  [`GET ${conversation}/attachments/:resource_id/html-preview-url`]: noQuery,
  [`GET ${conversation}/attachments/:resource_id/html-preview`]: { ...fields(['preview_token'], ['bridge_nonce', 'bridge_parent_origin']), missingStatus: 401 },
  [`GET ${conversation}/attachments/:resource_id/video-stream-url`]: noQuery,
  [`GET ${conversation}/attachments/:resource_id/video-stream`]: { ...fields(['media_token'], []), missingStatus: 401 },
  'POST /im/v1/uploads': fields(['file_name', 'conversation_id'], media.optional),
  'GET /im/v1/users/:user_id/avatar': fields([], ['v']),
  'GET /im/v1/sync': fields([], ['view']),
  'GET /im/v1/nodes': fields([], ['include']),
  'GET /im/v1/nodes/:node_id/approval': {...fields(['workspace_root'], []), missingStatus:422},
  'GET /im/v1/nodes/:node_id/capabilities': fields([], ['refresh']),
  'GET /im/v1/agents/:agent_id/capabilities': fields([], ['refresh']),
  'GET /im/v1/agents/:agent_id/config': fields([], ['source']),
  'GET /im/v1/agents/:agent_id/settings': fields([], ['view','refresh']),
  'DELETE /im/v1/agents/:agent_id/channels/:channel_id': fields(['channel_revision'], []),
  [`GET ${work}`]: fields([], ['view','timeline','catalog','before_seq','before_turn','message_id','limit']),
  [`GET ${work}/activity`]: fields([], ['after_session','limit']),
  [`GET ${work}/delegation`]: fields([], ['window','limit','after_session','until']),
  [`GET ${work}/focus`]: fields(['message_id'], ['catalog']),
  [`GET ${work}/sessions`]: fields([], ['after_session','parent_session_id','tool_call_id','child_agent_id','historical','limit']),
  [`GET ${work}/sessions/:session_id/turns`]: fields([], ['before_turn','view','catalog','limit']),
  [`GET ${work}/sessions/:session_id/controls`]: fields([], ['after_seq','limit']),
  [`GET ${work}/sessions/:session_id/turns/:turn_id/items`]: fields([], ['after_seq','after_revision','view','catalog','limit']),
  [`GET ${graph}`]: fields([], [...actorFilter,'statuses']),
  [`GET ${graph}/focus`]: fields([], [...actorFilter,'scope','section']),
  [`GET ${graph}/nodes`]: fields([], ['refs']),
  [`GET ${graph}/:graph_id`]: fields([], ['scope_id','view']),
  [`GET ${graph}/:graph_id/runtime`]: fields(['node_id'], []),
  'GET /im/v1/intelligent-ui/api/wiki': fields(['title'], []),
  'GET /im/v1/intelligent-ui/api/image-search': fields(['q'], []),
  'GET /im/v1/intelligent-ui/api/street-route': fields(['coords'], []),
  'GET /im/ws/user': fields(['ticket'], []),
  'GET /im/ws/agent-trajectory': fields(['ticket','agent_id','session_id'], []),
  'GET /im/ws/node-trajectory': fields(['ticket'], []),
  'GET /im/v1/agents/:agent_id/event-sources/:source_id/recent': fields([], ['limit']),
  // Google may append its own consent metadata. The IM callback consumes these OAuth fields.
  'GET /oauth/gmail/callback': {...fields([], ['code','state','error']), open:true},
  'GET /im/v1/auth/oauth/:provider/start': fields([], ['client','return_to','invite_code','locale','desktop_nonce']),
  'GET /im/v1/auth/oauth/:provider/callback': {...fields([], ['code','state','error','error_description']), open:true},
  // The embedded viewer and static download/media recipients own their document/asset query strings.
  'GET /trajectory/*': {...fields([], ['rev']), open:true},
  'GET /downloads': {...noQuery, open:true},
  'GET /downloads/*': {...noQuery, open:true},
  'GET /media': {...noQuery, open:true},
  'GET /media/*': {...noQuery, open:true},
} as const satisfies Partial<Record<Operations,HttpQueryFields>>;

export function getImQueryFields(method: string, template: string): HttpQueryFields {
  const identity = (method === 'HEAD' ? 'GET' : method) + ' ' + template;
  return (imHttpQueries as Record<string,HttpQueryFields>)[identity] ?? noQuery;
}

type Rule<M extends string, P extends string> = `${M} ${P}` extends keyof typeof imHttpQueries
  ? (typeof imHttpQueries)[`${M} ${P}` & keyof typeof imHttpQueries] : typeof noQuery;
type RequiredName<M extends string, P extends string> = Rule<M,P>['required'][number];
type OptionalName<M extends string, P extends string> = Rule<M,P>['optional'][number];
type QueryObject<M extends string, P extends string, V> = Record<RequiredName<M,P>,V> & Partial<Record<OptionalName<M,P>,V>>;
export type ImQueryValue<M extends string, P extends string> = QueryObject<M,P,string>;
export type ImQueryArgs<M extends string, P extends string> = [RequiredName<M,P>] extends [never]
  ? [OptionalName<M,P>] extends [never] ? {query?: never} : {query?: QueryObject<M,P,string|number>}
  : {query: QueryObject<M,P,string|number>};

class InvalidHttpQuery extends TypeError {
  constructor(message: string, readonly statusCode = 400) { super(message); }
}

/** Names and cardinality are shared by callers and listeners. Domain handlers validate values and authorization. */
export function validateHttpQuery(fields: HttpQueryFields, query: URLSearchParams | Record<string,unknown>, operation: string) {
  const seen = new Set<string>();
  const entries = query instanceof URLSearchParams ? query.entries() : Object.entries(query);
  for (const [key,value] of entries) {
    if (!fields.required.includes(key) && !fields.optional.includes(key)) {
      if (fields.open) continue;
      throw new InvalidHttpQuery(`${operation}: unknown query parameter ${key}`);
    }
    if (seen.has(key) || typeof value !== 'string') throw new InvalidHttpQuery(`${operation}: expected one value for ${key}`);
    seen.add(key);
  }
  for (const key of fields.required) {
    if (!seen.has(key)) throw new InvalidHttpQuery(`${operation}: missing query parameter ${key}`,fields.missingStatus);
  }
}

export function validateImQuery(method: string, template: string, query: URLSearchParams | Record<string,unknown>) {
  validateHttpQuery(getImQueryFields(method,template), query, method+' '+template);
}

/** Return the checked query with the keys owned by this operation. */
export function readImQuery<M extends ImHttpMethod, P extends ImHttpRouteTemplate>(
  operation: {method:M;url:P}, raw: unknown,
): ImQueryValue<M,P> {
  const query = raw ?? {};
  if (typeof query !== 'object') throw new InvalidHttpQuery('Invalid query for '+operation.method+' '+operation.url);
  const values = query instanceof URLSearchParams ? query : query as Record<string,unknown>;
  validateImQuery(operation.method, operation.url, values);
  return (values instanceof URLSearchParams ? Object.fromEntries(values) : values) as ImQueryValue<M,P>;
}

export function encodeImQuery(method:string, template:string, query:object | undefined) {
  if (query instanceof URLSearchParams) throw new TypeError('Expected named query fields for '+method+' '+template);
  const params = new URLSearchParams();
  for (const [key,value] of Object.entries(query ?? {})) {
    if (value === undefined) continue;
    if (typeof value !== 'string' && typeof value !== 'number') throw new TypeError('Invalid query field '+key+' for '+method+' '+template);
    params.set(key, String(value));
  }
  validateImQuery(method,template,params);
  return params;
}
