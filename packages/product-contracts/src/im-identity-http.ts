import {imRequestPath} from './im-json-operation.js';
import { z } from 'zod';
import type { imHttpRoutes } from './im-http-routes.js';

type RoutePath = keyof typeof imHttpRoutes;
function route<P extends RoutePath, M extends (typeof imHttpRoutes)[NoInfer<P>]['methods'][number]>(url: P, method: M) {
  return { method, url };
}

const membership = z.enum(['none', 'pending', 'active', 'suspended']);
const member = z.object({
  id: z.string(), username: z.string(), display_name: z.string(), avatar_version: z.string().nullable().optional(),
  membership_status: membership.exclude(['none']), is_company_admin: z.boolean(),
  node_count: z.number().int().nonnegative(), agent_count: z.number().int().nonnegative(),
});

/** Project a database or wire value to the fields a signed-in client may see. */
export const identityUser = z.object({
  id: z.string(), username: z.string(), display_name: z.string(), owner_id: z.string(), locale: z.string(),
  timezone: z.string().nullable().optional(), default_entry_node_id: z.string().nullable(), owned_node_ids: z.array(z.string()),
  created_at: z.string(), membership_status: membership, personal_space_enabled: z.boolean().optional(),
  account_status: membership.optional(), is_company_admin: z.boolean(), avatar_version: z.string().nullable().optional(),
});

const access = z.object({access_token: z.string().min(1), user: identityUser});
const sessions = {
  browser: access.extend({refresh_token: z.never().optional()}),
  program: access.extend({refresh_token: z.string().min(1)}),
};
export const browserSessionHeader = {name: 'X-IM-Session', value: 'browser'} as const;
export type AuthUser = z.output<typeof identityUser>;
export type BrowserSession = z.output<typeof sessions.browser>;
export type CompanyMember = z.output<typeof member>;

function textField(min: number, max: number) {
  // The existing IM validation counts Unicode code points.
  return z.string().refine(value => { const size = [...value].length; return size >= min && size <= max; });
}
const loginBody = z.object({username: textField(1, 64), password: textField(1, 256)});
const registerBody = loginBody.extend({display_name: textField(1, 128), locale: textField(0, 8).optional()});
const credential = z.object({refresh_token: z.string().min(1)});
const actions = z.enum(['approve','suspend']);
const memberParams = z.object({user_id: z.string(), action: actions});
const memberQuery = z.object({cursor:z.string().max(128).optional()});

/** Bind Fastify registrations, request inputs and successful response decoders to identity operations. */
export const identityHttp = {
  register: {route: route('/im/v1/auth/register','POST'), body: registerBody, session: sessions},
  login: {route: route('/im/v1/auth/login','POST'), body: loginBody, session: sessions},
  refresh: {route: route('/im/v1/auth/refresh','POST'), programBody: credential, session: sessions},
  logout: {route: route('/im/v1/auth/logout','POST'), programBody: credential, response: z.object({ok:z.literal(true)})},
  me: {route: route('/im/v1/auth/me','GET'), response: identityUser},
  join: {route: route('/im/v1/company/join','POST'), response: identityUser},
  members: {route: route('/im/v1/company/members','GET'), query: memberQuery, response: z.object({members:z.array(member),next_cursor:z.string().nullable()})},
  changeMember: {route: route('/im/v1/company/members/:user_id/:action','POST'), params: memberParams, response: identityUser},
};

export type IdentityBodySchema<T> = Pick<z.ZodType<T>, 'safeParse'>;
export type LoginInput = z.input<typeof loginBody>;
export type RegisterInput = z.input<typeof registerBody>;
export type MemberAction = z.output<typeof actions>;

/** Keep the response type attached to its encoded request as it passes through the client transport. */
export interface IdentityRequest<T> {
  path: string;
  init: RequestInit;
  decode(value: unknown): T;
}

function request<T>(endpoint: {url: string; method: string}, response: z.ZodType<T>, options: {
  path?: string; body?: object; browser?: boolean;
} = {}): IdentityRequest<T> {
  const init: RequestInit = {method: endpoint.method};
  if (options.body !== undefined) {
    init.headers = {'Content-Type':'application/json'};
    init.body = JSON.stringify(options.body);
  }
  if (options.browser) {
    init.credentials = 'include';
    init.headers = {...init.headers,[browserSessionHeader.name]:browserSessionHeader.value};
  }
  return {path: options.path ?? endpoint.url, init, decode: value => response.parse(value)};
}

/** Encode the browser identity and team operations, retaining the decoder selected by each operation. */
export const identityRequests = {
  login(input: LoginInput) {
    const op = identityHttp.login;
    return request(op.route, op.session.browser, {browser:true, body:input});
  },
  programLogin(input: LoginInput) {
    const op = identityHttp.login;
    return request(op.route, op.session.program, {body:op.body.parse(input)});
  },
  register(input: RegisterInput) {
    const op = identityHttp.register;
    return request(op.route, op.session.browser, {browser:true, body:{username:input.username, password:input.password, display_name:input.display_name, locale:input.locale ?? 'en'}});
  },
  refresh() {
    const op = identityHttp.refresh;
    return request(op.route, op.session.browser, {browser:true, body:{}});
  },
  logout() {
    const op = identityHttp.logout;
    return request(op.route, op.response, {browser:true, body:{}});
  },
  me() {
    const op = identityHttp.me;
    return request(op.route, op.response);
  },
  join() {
    const op = identityHttp.join;
    return request(op.route, op.response, {body:{}});
  },
  members(cursor: string) {
    const op = identityHttp.members;
    return request(op.route, op.response, {path:imRequestPath(op.route.url, op.route.method, {query:{cursor}})});
  },
  changeMember(userId: string, action: MemberAction) {
    const op = identityHttp.changeMember;
    const params = {user_id:userId, action} satisfies z.input<typeof op.params>;
    const path = op.route.url.replace(/:(user_id|action)/g, (_, key: keyof typeof params) => encodeURIComponent(params[key]));
    return request(op.route, op.response, {path, body:{}});
  },
};
