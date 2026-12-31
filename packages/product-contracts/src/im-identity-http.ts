import {imRequestPath} from './im-json-operation.js';
import { z } from 'zod';
import type { imHttpRoutes } from './im-http-routes.js';

type RoutePath = keyof typeof imHttpRoutes;
function route<P extends RoutePath, M extends (typeof imHttpRoutes)[NoInfer<P>]['methods'][number]>(url: P, method: M) {
  return { method, url };
}

const membership = z.enum(['pending', 'active', 'rejected', 'suspended']);
export const registrationModes = z.enum(['open', 'invite', 'closed']);
export const oauthProviders = z.enum(['google', 'github']);
export const passwordResetModes = z.enum(['email', 'admin']);
export const oauthClients = z.enum(['web', 'ios', 'desktop']);
export type OAuthClient = z.output<typeof oauthClients>;

export const teamRole = z.enum(['owner', 'admin', 'member']).nullable();
export const authAdmissionModes = z.enum(['invite_only', 'approval_required', 'open_instant']);
export type AuthAdmissionMode = z.output<typeof authAdmissionModes>;
const teamProjectionBase = z.object({name: z.string(), public_application_enabled: z.boolean()});
export const teamSettings = teamProjectionBase.extend({
  welcome_note: z.string().nullable().optional(),
  open_join_enabled: z.boolean().optional(),
  open_join_max_members: z.number().int().min(1).nullable().optional(),
  open_join_max_members_ceiling: z.number().int().min(1).nullable().optional(),
});
export const teamProjection = teamProjectionBase.extend({active_member_count: z.number().int().nonnegative(), invite_enabled: z.boolean(), pending_request_count: z.number().int().nonnegative()});

const member = z.object({
  id: z.string(), username: z.string(), display_name: z.string(), avatar_version: z.string().nullable().optional(),
  membership_status: membership, team_role: teamRole, is_company_admin: z.boolean(),
  node_count: z.number().int().nonnegative(), agent_count: z.number().int().nonnegative(),
});

/** Project a database or wire value to the fields a signed-in client may see. */
export const identityUser = z.object({
  id: z.string(), username: z.string(), display_name: z.string(), owner_id: z.string(), locale: z.string(),
  timezone: z.string().nullable().optional(), default_entry_node_id: z.string().nullable(), owned_node_ids: z.array(z.string()),
  created_at: z.string(), membership_status: membership, team_role: teamRole, team: teamProjection.optional(),
  account_status: membership.optional(), is_company_admin: z.boolean(), avatar_version: z.string().nullable().optional(),
  email: z.string().nullable().optional(), email_verified: z.boolean().optional(), has_password: z.boolean().optional(),
  is_solo_owner: z.boolean().optional(),
});

const access = z.object({lan_im_id: z.string().uuid().optional(), access_token: z.string().min(1), user: identityUser});
const sessions = {
  browser: access.extend({refresh_token: z.never().optional()}),
  program: access.extend({refresh_token: z.string().min(1)}),
};
const oauthExchangeSessions = {
  browser: sessions.browser.extend({is_new_user: z.boolean(), return_to: z.string().nullable().optional()}),
  program: sessions.program.extend({is_new_user: z.boolean(), return_to: z.string().nullable().optional()}),
};
export const browserSessionHeader = {name: 'X-IM-Session', value: 'browser'} as const;
export type AuthUser = z.output<typeof identityUser>;
export type BrowserSession = z.output<typeof sessions.browser>;
export type CompanyMember = z.output<typeof member>;
export type RegistrationMode = z.output<typeof registrationModes>;
export type OAuthProviderName = z.output<typeof oauthProviders>;
export type PasswordResetMode = z.output<typeof passwordResetModes>;

function textField(min: number, max: number) {
  // The existing IM validation counts Unicode code points.
  return z.string().refine(value => { const size = [...value].length; return size >= min && size <= max; });
}

const loginBody = z.object({
  username: textField(1, 254).optional(),
  identifier: textField(1, 254).optional(),
  password: textField(1, 256),
}).refine(value => Boolean(value.username ?? value.identifier), { path: ['username'], message: 'username or identifier is required' });

const registerBody = z.object({
  username: textField(1, 64).optional(),
  email: textField(1, 254).optional(),
  email_code: textField(1, 32).optional(),
  invite_code: textField(1, 64).optional(),
  password: textField(1, 256),
  display_name: textField(0, 128).optional(),
  locale: textField(0, 8).optional(),
});

const setupBody = z.object({
  team_name: textField(1, 128).optional(),
  username: textField(1, 64),
  password: textField(1, 256),
  display_name: textField(0, 128).optional(),
  locale: textField(0, 8).optional(),
});

const soloBootstrapBody = z.object({
  display_name: textField(0, 128).optional(),
  locale: textField(0, 8).optional(),
});

const soloAccessPolicyBody = z.object({
  allowed_origins: z.array(textField(1, 512)).max(32),
  share_origin: textField(1, 512).nullable().optional(),
  primary_host_node_id: textField(1, 128).nullable().optional(),
});

export const soloPairingKinds = z.enum(['client', 'node']);
const createSoloPairingBody = z.object({
  kind: soloPairingKinds,
  share_origin: textField(1, 512),
  label: textField(0, 128).optional(),
});
export const soloPairingResponse = z.object({
  pairing_id: z.string(),
  kind: soloPairingKinds,
  code: z.string(),
  share_origin: z.string(),
  pair_url: z.string(),
  ios_deep_link: z.string().nullable(),
  desktop_deep_link: z.string().nullable(),
  cli_command: z.string().nullable(),
  qr_svg: z.string(),
  expires_at: z.number(),
});
export type SoloPairingResponse = z.output<typeof soloPairingResponse>;

const pairRedeemBody = z.object({
  code: textField(4, 128),
  device_name: textField(0, 128).optional(),
  bind_desktop_node: z.boolean().optional(),
});
const pairRedeemSessions = {
  browser: sessions.browser.extend({kind: soloPairingKinds.optional()}),
  program: sessions.program.extend({kind: soloPairingKinds.optional()}),
};

export const soloDeviceKinds = z.enum(['host_node', 'paired_node', 'client_session']);
export const soloDeviceItem = z.object({
  device_id: z.string(),
  kind: soloDeviceKinds,
  name: z.string(),
  status: z.enum(['online', 'offline', 'active']),
  subtitle: z.string(),
  created_at: z.number().nullable(),
  last_seen_at: z.number().nullable(),
  revocable: z.boolean(),
});
export type SoloDeviceItem = z.output<typeof soloDeviceItem>;
export const soloDevicesResponse = z.object({items: z.array(soloDeviceItem)});
export const revokeSoloDeviceResponse = z.object({revoked: z.literal(true), device_id: z.string()});

const updateSoloTeamHostingBody = z.object({
  invite_enabled: z.boolean().optional(),
  rotate_invite: z.boolean().optional(),
});
export const soloTeamHostingResponse = z.object({
  invite_enabled: z.boolean(),
  team_hosting_enabled: z.boolean(),
  invite_id: z.string().nullable(),
  invite_code: z.string().nullable(),
  invite_url: z.string().nullable(),
  created_at: z.number().nullable(),
});
export type SoloTeamHostingState = z.output<typeof soloTeamHostingResponse>;

const credential = z.object({refresh_token: z.string().min(1)});
const actions = z.enum(['approve','reject','suspend']);
const memberParams = z.object({user_id: z.string(), action: actions});
const memberQuery = z.object({status: membership.optional(), cursor:z.string().max(128).optional()});

export const authConfigResponse = z.object({
  registration_mode: registrationModes,
  email_enabled: z.boolean(),
  email_verification_required: z.boolean(),
  password_reset_mode: passwordResetModes,
  oauth_providers: z.array(oauthProviders),
  setup_required: z.boolean().default(false),
  solo_mode: z.boolean().optional(),
  team_name: z.string(),
  team_welcome_note: z.string().nullable().optional(),
  public_application_enabled: z.boolean(),
  admission_mode: authAdmissionModes.optional(),
  open_join_capacity_reached: z.boolean().optional(),
  node_secret_policy: z.enum(['compatible','sealed-only']).optional(),
  desktop_oauth_supported: z.boolean().optional(),
});
export type AuthConfig = z.output<typeof authConfigResponse>;

const sendEmailCodeBody = z.object({
  purpose: z.enum(['register', 'password_reset']),
  email: textField(1, 254),
  invite_code: textField(0, 64).optional(),
  locale: textField(0, 8).optional(),
});
const sendEmailCodeResponse = z.object({ ok: z.literal(true), cooldown_seconds: z.number().int().positive() });

const confirmPasswordResetBody = z.object({
  email: textField(1, 254),
  code: textField(1, 32),
  new_password: textField(1, 256),
});

const inspectResetLinkBody = z.object({ token: textField(1, 256) });
const inspectResetLinkResponse = z.object({
  valid: z.literal(true),
  username: z.string(),
  display_name: z.string(),
  expires_at: z.string(),
});

const confirmResetLinkBody = z.object({
  token: textField(1, 256),
  new_password: textField(1, 256),
});

const oauthExchangeBody = z.object({
  code: textField(1, 256),
  client: oauthClients,
});

export const linkedOAuthAccount = z.object({
  provider: oauthProviders,
  provider_email: z.string().nullable(),
  created_at: z.string(),
});

export const accountSecurityResponse = z.object({
  email: z.string().nullable(),
  email_verified: z.boolean(),
  has_password: z.boolean(),
  oauth_providers: z.array(linkedOAuthAccount),
  available_oauth_providers: z.array(oauthProviders),
  email_enabled: z.boolean(),
  desktop_oauth_supported: z.boolean().optional(),
});
export type AccountSecurity = z.output<typeof accountSecurityResponse>;

const changePasswordBody = z.object({
  current_password: textField(1, 256).optional(),
  new_password: textField(1, 256),
});

const sendBindEmailCodeBody = z.object({
  email: textField(1, 254),
  locale: textField(0, 8).optional(),
});

const confirmBindEmailBody = z.object({
  email: textField(1, 254),
  code: textField(1, 32),
});

const startOAuthLinkBody = z.object({
  client: oauthClients,
  return_to: textField(0, 512).optional(),
  desktop_nonce: textField(16, 128).optional(),
});
const startOAuthLinkResponse = z.object({ authorize_url: z.string().min(1) });

const memberResetLinkResponse = z.object({
  reset_url: z.string().min(1),
  expires_at: z.string(),
});

export const inviteCodeItem = z.object({
  id: z.string(),
  code: z.string(),
  invite_url: z.string(),
  note: z.string(),
  created_by: z.string(),
  max_uses: z.number().int().positive().nullable(),
  use_count: z.number().int().nonnegative(),
  expires_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  created_at: z.string(),
  status: z.enum(['active', 'exhausted', 'expired', 'revoked']),
});
export type InviteCodeItem = z.output<typeof inviteCodeItem>;

export const protectedInvite = inviteCodeItem.omit({code:true, invite_url:true}).extend({can_claim:z.boolean()}).strict();
export type ProtectedInvite = z.output<typeof protectedInvite>;

const createInviteBody = z.object({
  note: textField(0, 128).optional(),
  max_uses: z.number().int().positive().max(10000).nullable().optional(),
  expires_in_hours: z.number().int().positive().max(24 * 365).nullable().optional(),
});

export const invitePreviewAgent = z.object({
  agent_id: z.string(),
  display_name: z.string(),
  signature: z.string().nullable().optional(),
  avatar_variant: z.number().int().min(0).max(23).nullable().optional(),
});
export type InvitePreviewAgent = z.output<typeof invitePreviewAgent>;

/** Bind Fastify registrations, request inputs and successful response decoders to identity operations. */
export const identityHttp = {
  teamSettings: {route: route('/im/v1/team/settings','GET'), response: teamSettings},
  updateTeamSettings: {
    route: route('/im/v1/team/settings','PUT'),
    body: z.object({
      name: textField(1, 128).optional(),
      welcome_note: textField(0, 200).nullable().optional(),
      public_application_enabled: z.boolean().optional(),
      open_join_enabled: z.boolean().optional(),
      open_join_max_members: z.number().int().min(1).max(100000).nullable().optional(),
    }),
    response: teamSettings,
  },
  invitePreview: {
    route: route('/im/v1/auth/invite-preview','GET'),
    query: z.object({code:z.string().max(128),agent:z.string().max(128).optional()}),
    response: z.object({valid:z.boolean(),team_name:z.string(),inviter_display_name:z.string().optional(),agent:invitePreviewAgent.optional()}),
  },
  redeemInvite: {route: route('/im/v1/team/redeem-invite','POST'), body:z.object({code:textField(1,128)}), response:identityUser},
  config: {route: route('/im/v1/auth/config','GET'), response: authConfigResponse},
  sendEmailCode: {route: route('/im/v1/auth/email-code/send','POST'), body: sendEmailCodeBody, response: sendEmailCodeResponse},
  setup: {route: route('/im/v1/auth/setup','POST'), body: setupBody, session: sessions},
  soloBootstrap: {route: route('/im/v1/auth/solo-bootstrap','POST'), body: soloBootstrapBody, session: {program: sessions.program}},
  lanIdentity: {route: route('/im/v1/lan/identity','GET'), response: z.object({lan_im_id:z.string().uuid()})},
  soloAccessPolicy: {route: route('/im/v1/auth/solo-access-policy','PUT'), body: soloAccessPolicyBody, response: z.object({ok:z.literal(true)})},
  pairRedeem: {route: route('/im/v1/auth/pair-redeem','POST'), body: pairRedeemBody, session: pairRedeemSessions},
  createSoloPairing: {route: route('/im/v1/solo/pairings','POST'), body: createSoloPairingBody, response: soloPairingResponse},
  soloDevices: {route: route('/im/v1/solo/devices','GET'), response: soloDevicesResponse},
  revokeSoloDevice: {route: route('/im/v1/solo/devices/:device_id/revoke','POST'), response: revokeSoloDeviceResponse},
  soloTeamHosting: {route: route('/im/v1/solo/team-hosting','GET'), response: soloTeamHostingResponse},
  updateSoloTeamHosting: {route: route('/im/v1/solo/team-hosting','PUT'), body: updateSoloTeamHostingBody, response: soloTeamHostingResponse},
  register: {route: route('/im/v1/auth/register','POST'), body: registerBody, session: sessions},
  login: {route: route('/im/v1/auth/login','POST'), body: loginBody, session: sessions},
  confirmPasswordReset: {route: route('/im/v1/auth/password-reset/confirm','POST'), body: confirmPasswordResetBody, response: z.object({ok:z.literal(true)})},
  inspectResetLink: {route: route('/im/v1/auth/password-reset/link/inspect','POST'), body: inspectResetLinkBody, response: inspectResetLinkResponse},
  confirmResetLink: {route: route('/im/v1/auth/password-reset/link/confirm','POST'), body: confirmResetLinkBody, response: z.object({ok:z.literal(true)})},
  oauthStart: {route: route('/im/v1/auth/oauth/:provider/start','GET')},
  oauthCallback: {route: route('/im/v1/auth/oauth/:provider/callback','GET')},
  oauthExchange: {route: route('/im/v1/auth/oauth/exchange','POST'), body: oauthExchangeBody, session: oauthExchangeSessions},
  refresh: {route: route('/im/v1/auth/refresh','POST'), programBody: credential, session: sessions},
  logout: {route: route('/im/v1/auth/logout','POST'), programBody: credential, response: z.object({ok:z.literal(true)})},
  me: {route: route('/im/v1/auth/me','GET'), response: identityUser},
  security: {route: route('/im/v1/me/security','GET'), response: accountSecurityResponse},
  changePassword: {route: route('/im/v1/me/password','POST'), body: changePasswordBody, session: sessions},
  sendBindEmailCode: {route: route('/im/v1/me/email/send-code','POST'), body: sendBindEmailCodeBody, response: sendEmailCodeResponse},
  confirmBindEmail: {route: route('/im/v1/me/email/confirm','POST'), body: confirmBindEmailBody, response: accountSecurityResponse},
  startOAuthLink: {route: route('/im/v1/me/oauth/:provider/start','POST'), body: startOAuthLinkBody, response: startOAuthLinkResponse},
  unlinkOAuth: {route: route('/im/v1/me/oauth/:provider','DELETE'), response: accountSecurityResponse},
  join: {route: route('/im/v1/company/join','POST'), response: identityUser},
  members: {route: route('/im/v1/company/members','GET'), query: memberQuery, response: z.object({members:z.array(member),next_cursor:z.string().nullable()})},
  changeMember: {route: route('/im/v1/company/members/:user_id/:action','POST'), params: memberParams, response: identityUser},
  createMemberResetLink: {route: route('/im/v1/company/members/:user_id/password-reset-link','POST'), response: memberResetLinkResponse},
  claimPublishedInvite: {route: route('/im/v1/team/invite-publications/:proposal_ref/claim','POST'), response:z.strictObject({invite_url:z.string().min(1)})},
  protectedInvites: {route: route('/im/v1/company/protected-invites','GET'), response:z.object({invites:z.array(protectedInvite)})},
  claimProtectedInvite: {route: route('/im/v1/company/protected-invites/:invite_id/claim','POST'), response:z.strictObject({invite_url:z.string().min(1)})},
  revokeProtectedInvite: {route: route('/im/v1/company/protected-invites/:invite_id/revoke','POST'), response:protectedInvite},
  invites: {route: route('/im/v1/company/invites','GET'), response: z.object({invites:z.array(inviteCodeItem)})},
  createInvite: {route: route('/im/v1/company/invites','POST'), body: createInviteBody, response: inviteCodeItem},
  revokeInvite: {route: route('/im/v1/company/invites/:invite_id/revoke','POST'), response: inviteCodeItem},
};

export type IdentityBodySchema<T> = Pick<z.ZodType<T>, 'safeParse'>;
export type LoginInput = z.input<typeof loginBody>;
export type RegisterInput = z.input<typeof registerBody>;
export type SetupInput = z.input<typeof setupBody>;
export type SoloBootstrapInput = z.input<typeof soloBootstrapBody>;
export type SoloAccessPolicyInput = z.input<typeof soloAccessPolicyBody>;
export type PairRedeemInput = z.input<typeof pairRedeemBody>;
export type CreateSoloPairingInput = z.input<typeof createSoloPairingBody>;
export type UpdateSoloTeamHostingInput = z.input<typeof updateSoloTeamHostingBody>;
export type MemberAction = z.output<typeof actions>;

/** Keep the response type attached to its encoded request as it passes through the client transport. */
export interface IdentityRequest<T> {
  path: string;
  init: RequestInit;
  decode(value: unknown): T;
}

function request<T>(endpoint: {url: string; method: string}, response: z.ZodType<T>, options: {
  path?: string; body?: object; browser?: boolean; credentials?: RequestCredentials;
} = {}): IdentityRequest<T> {
  const init: RequestInit = {method: endpoint.method};
  if (options.body !== undefined) {
    init.headers = {'Content-Type':'application/json'};
    init.body = JSON.stringify(options.body);
  }
  if (options.credentials !== undefined) {
    init.credentials = options.credentials;
  }
  if (options.browser) {
    init.credentials = 'include';
    init.headers = {...init.headers,[browserSessionHeader.name]:browserSessionHeader.value};
  }
  return {path: options.path ?? endpoint.url, init, decode: value => response.parse(value)};
}

/** Encode the browser identity and team operations, retaining the decoder selected by each operation. */
export const identityRequests = {
  teamSettings() { const op=identityHttp.teamSettings; return request(op.route,op.response); },
  updateTeamSettings(input: z.input<typeof identityHttp.updateTeamSettings.body>) { const op=identityHttp.updateTeamSettings; return request(op.route,op.response,{body:op.body.parse(input)}); },
  invitePreview(code:string, agent?:string) {
    const op=identityHttp.invitePreview;
    const trimmedAgent = agent?.trim();
    return request(op.route,op.response,{path:imRequestPath(op.route.url,op.route.method,{query:{code,...(trimmedAgent ? {agent:trimmedAgent} : {})}})});
  },
  redeemInvite(code:string) { const op=identityHttp.redeemInvite; return request(op.route,op.response,{body:{code}}); },
  config() {
    const op = identityHttp.config;
    return request(op.route, op.response);
  },
  setup(body: SetupInput) {
    const op = identityHttp.setup;
    return request(op.route, op.session.browser, { body: op.body.parse(body), browser: true });
  },
  sendEmailCode(input: z.input<typeof sendEmailCodeBody>) {
    const op = identityHttp.sendEmailCode;
    return request(op.route, op.response, {body: input});
  },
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
    const bodyPayload: Record<string, unknown> = {};
    if (input.username !== undefined) bodyPayload.username = input.username;
    bodyPayload.password = input.password;
    if (input.display_name !== undefined) bodyPayload.display_name = input.display_name;
    bodyPayload.locale = input.locale ?? 'en';
    if (input.email !== undefined) bodyPayload.email = input.email;
    if (input.email_code !== undefined) bodyPayload.email_code = input.email_code;
    if (input.invite_code !== undefined) bodyPayload.invite_code = input.invite_code;
    return request(op.route, op.session.browser, {browser:true, body: bodyPayload});
  },
  confirmPasswordReset(input: z.input<typeof confirmPasswordResetBody>) {
    const op = identityHttp.confirmPasswordReset;
    return request(op.route, op.response, {body: input});
  },
  inspectResetLink(token: string) {
    const op = identityHttp.inspectResetLink;
    return request(op.route, op.response, {body: {token}});
  },
  confirmResetLink(token: string, newPassword: string) {
    const op = identityHttp.confirmResetLink;
    return request(op.route, op.response, {body: {token, new_password: newPassword}});
  },
  oauthExchange(code: string, client: 'web' | 'desktop' = 'web') {
    const op = identityHttp.oauthExchange;
    return request(op.route, op.session.browser, {
      ...(client === 'web' ? {browser: true} : {credentials: 'include'}),
      body: {code, client},
    });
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
  security() {
    const op = identityHttp.security;
    return request(op.route, op.response);
  },
  changePassword(input: z.input<typeof changePasswordBody>) {
    const op = identityHttp.changePassword;
    return request(op.route, op.session.browser, {browser:true, body: input});
  },
  sendBindEmailCode(input: z.input<typeof sendBindEmailCodeBody>) {
    const op = identityHttp.sendBindEmailCode;
    return request(op.route, op.response, {body: input});
  },
  confirmBindEmail(input: z.input<typeof confirmBindEmailBody>) {
    const op = identityHttp.confirmBindEmail;
    return request(op.route, op.response, {body: input});
  },
  startOAuthLink(provider: OAuthProviderName, returnTo?: string) {
    const op = identityHttp.startOAuthLink;
    const path = op.route.url.replace(':provider', encodeURIComponent(provider));
    return request(op.route, op.response, {path, browser:true, body: {client:'web', ...(returnTo ? {return_to: returnTo} : {})}});
  },
  unlinkOAuth(provider: OAuthProviderName) {
    const op = identityHttp.unlinkOAuth;
    const path = op.route.url.replace(':provider', encodeURIComponent(provider));
    return request(op.route, op.response, {path});
  },
  join() {
    const op = identityHttp.join;
    return request(op.route, op.response, {body:{}});
  },
  members(cursor: string, status?: z.output<typeof membership>) {
    const op = identityHttp.members;
    return request(op.route, op.response, {path:imRequestPath(op.route.url, op.route.method, {query:{cursor,status}})});
  },
  changeMember(userId: string, action: MemberAction) {
    const op = identityHttp.changeMember;
    const params = {user_id:userId, action} satisfies z.input<typeof op.params>;
    const path = op.route.url.replace(/:(user_id|action)/g, (_, key: keyof typeof params) => encodeURIComponent(params[key]));
    return request(op.route, op.response, {path, body:{}});
  },
  createMemberResetLink(userId: string) {
    const op = identityHttp.createMemberResetLink;
    const path = op.route.url.replace(':user_id', encodeURIComponent(userId));
    return request(op.route, op.response, {path, body:{}});
  },
  claimPublishedInvite(ref: string) {
    const op = identityHttp.claimPublishedInvite;
    return request(op.route, op.response, {path:op.route.url.replace(':proposal_ref',encodeURIComponent(ref)),body:{}});
  },
  protectedInvites() {
    const op = identityHttp.protectedInvites;
    return request(op.route, op.response);
  },
  claimProtectedInvite(id: string) {
    const op = identityHttp.claimProtectedInvite;
    return request(op.route, op.response, {path:op.route.url.replace(':invite_id',encodeURIComponent(id)), body:{}});
  },
  revokeProtectedInvite(id: string) {
    const op = identityHttp.revokeProtectedInvite;
    return request(op.route, op.response, {path:op.route.url.replace(':invite_id',encodeURIComponent(id)), body:{}});
  },
  invites() {
    const op = identityHttp.invites;
    return request(op.route, op.response);
  },
  createInvite(input: z.input<typeof createInviteBody>) {
    const op = identityHttp.createInvite;
    return request(op.route, op.response, {body: input});
  },
  revokeInvite(inviteId: string) {
    const op = identityHttp.revokeInvite;
    const path = op.route.url.replace(':invite_id', encodeURIComponent(inviteId));
    return request(op.route, op.response, {path, body:{}});
  },
  pairRedeem(input: PairRedeemInput) {
    const op = identityHttp.pairRedeem;
    return request(op.route, op.session.browser, {browser: true, body: op.body.parse(input)});
  },
  programPairRedeem(input: PairRedeemInput) {
    const op = identityHttp.pairRedeem;
    return request(op.route, op.session.program, {body: op.body.parse(input)});
  },
  createSoloPairing(input: CreateSoloPairingInput) {
    const op = identityHttp.createSoloPairing;
    return request(op.route, op.response, {body: op.body.parse(input)});
  },
  soloDevices() {
    const op = identityHttp.soloDevices;
    return request(op.route, op.response);
  },
  revokeSoloDevice(deviceId: string) {
    const op = identityHttp.revokeSoloDevice;
    const path = op.route.url.replace(':device_id', encodeURIComponent(deviceId));
    return request(op.route, op.response, {path, body: {}});
  },
  soloTeamHosting() {
    const op = identityHttp.soloTeamHosting;
    return request(op.route, op.response);
  },
  updateSoloTeamHosting(input: UpdateSoloTeamHostingInput) {
    const op = identityHttp.updateSoloTeamHosting;
    return request(op.route, op.response, {body: op.body.parse(input)});
  },
};
