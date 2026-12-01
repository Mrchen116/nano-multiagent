import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { deviceHttp } from '@nano/product-contracts/im-device-http';
import { jsonRouteOptions } from './json-response.js';
import { browserSessionHeader, identityHttp, type IdentityBodySchema } from '@nano/product-contracts/im-identity-http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { isIP } from "node:net";
import type { ImContext } from "./context.js";
import { body, params, query } from "./context.js";
import { broadcastUserProfileUpdated } from "./human-avatar-projection.js";
import { IdentityError, bearer, browserSessionCookieName, requireCompanyAdmin, type User } from "./identity.js";

type Row = Record<string, any>;
function string(input: Row, key: string, minimum = 0, maximum = Infinity): string {
  const value = input[key];
  if (typeof value !== "string" || [...value].length < minimum || [...value].length > maximum)
    throw new IdentityError(422, `${key} has invalid length or type`);
  return value;
}
const browser = (request: FastifyRequest) => request.headers[browserSessionHeader.name.toLowerCase()] === browserSessionHeader.value;
/** Format an authenticated human user's `/im/v1/me` account payload. */
export function formatAccountProfile(user: User) {
  return Object.fromEntries(
    [
      "id",
      "username",
      "display_name",
      "owner_id",
      "owned_node_ids",
      "default_entry_node_id",
      "locale",
      "created_at",
      "avatar_version",
    ]
      .map((key) => [key, key === "avatar_version" ? (user[key] ?? null) : user[key]])
      .concat([["user_id", user.id]]),
  );
}
/** Register identity routes with the existing JSON and browser Cookie transports. */
export function registerIdentityRoutes(app: FastifyInstance, ctx: ImContext) {
  const identity = ctx.identity;
  const cookiePrefix = `${browserSessionCookieName(ctx.publicUrl)}=`;
  const cookie = (value: string, age: number) =>
    `${cookiePrefix}${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Strict${new URL(ctx.publicUrl).protocol === "https:" ? "; Secure" : ""}`;
  const respond = (operation: typeof identityHttp.login | typeof identityHttp.register | typeof identityHttp.refresh,
    pair: ReturnType<typeof identity.refresh>, request: FastifyRequest, reply: FastifyReply) => {
    reply.header("Cache-Control", "no-store");
    if (!browser(request)) return operation.session.program.parse(pair);
    const session = pair.refresh_token.split(".").length === 3
      ? identity.refreshBrowser(pair.refresh_token)
      : pair;
    reply.header("Set-Cookie", cookie(session.refresh_token, identity.refreshTtl));
    return operation.session.browser.parse({ access_token: session.access_token, user: session.user });
  };
  const decodeInput = <T>(schema: IdentityBodySchema<T>, value: unknown): T => {
    const result = schema.safeParse(value);
    if (!result.success) throw new IdentityError(422, `${String(result.error.issues[0]?.path[0] ?? 'body')} has invalid length or type`);
    return result.data;
  };
  const credential = (operation: typeof identityHttp.refresh | typeof identityHttp.logout, request: FastifyRequest): string | undefined => {
    const payload = body(request);
    if (browser(request)) {
      if (payload.refresh_token != null)
        throw new IdentityError(422, "browser session uses Cookie only");
      return request.headers.cookie
        ?.split(";")
        .map((v) => v.trim())
        .find((v) => v.startsWith(cookiePrefix))
        ?.slice(cookiePrefix.length);
    }
    return decodeInput(operation.programBody, payload).refresh_token;
  };
  const admin = (request: FastifyRequest): User => {
    const user = identity.authenticateRequest(request);
    requireCompanyAdmin(user);
    identity.requireSpace(user, "company:default");
    return user;
  };
  const source = (request: FastifyRequest) => {
    const peer = request.raw.socket.remoteAddress ?? request.ip;
    const forwarded = request.headers["cf-connecting-ip"];
    return process.env.IM_TRUSTED_PROXY === peer && typeof forwarded === "string" && isIP(forwarded)
      ? forwarded
      : peer;
  };
  app.addHook("preHandler", async (request) => {
    const path = request.url.split("?")[0]!;
    if (path === identityHttp.register.route.url) {
      identity.rateLimit("register:source:" + source(request), 5, 900);
      identity.rateLimit("register:service", 100, 3600);
    } else if (path === identityHttp.login.route.url)
      identity.rateLimit("login:source:" + source(request), 30, 300);
    else if (path === identityHttp.refresh.route.url)
      identity.rateLimit("refresh:source:" + source(request), 60, 60);
    else if (path.startsWith("/im/v1/device-binding/"))
      identity.rateLimit("bind:source:" + source(request), 60, 60);
    if (
      browser(request) &&
      [
        identityHttp.register.route.url,
        identityHttp.login.route.url,
        identityHttp.refresh.route.url,
        identityHttp.logout.route.url,
      ].some(url => url === path)
    ) {
      const allowed = [
        new URL(ctx.publicUrl).origin,
        ...(process.env.IM_BROWSER_ORIGINS ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ];
      if (typeof request.headers.origin !== "string" || !allowed.includes(request.headers.origin))
        throw new IdentityError(403, "browser origin not allowed");
    }
  });
  app.route({ ...identityHttp.register.route, handler: async (request, reply) => {
    const payload = decodeInput(identityHttp.register.body, body(request));
    const pair = await identity.register(payload.username, payload.password, payload.display_name, payload.locale);
    reply.code(201);
    return respond(identityHttp.register, pair, request, reply);
  } });
  app.route({ ...identityHttp.login.route, handler: async (request, reply) => {
    const {username, password} = decodeInput(identityHttp.login.body, body(request));
    const accountName = username.trim().toLowerCase(),
      failureKey = "login:failure:" + source(request) + ":" + accountName;
    identity.rateLimit(failureKey, 10, 900, false);
    identity.rateLimit("login:target:" + accountName, 1, 1);
    let pair;
    try {
      pair = await identity.login(username, password, request.headers["user-agent"] ?? "");
    } catch (error) {
      if (error instanceof IdentityError && error.statusCode === 401)
        identity.rateLimit(failureKey, 10, 900);
      throw error;
    }
    identity.clearLimit(failureKey);
    return respond(identityHttp.login, pair, request, reply);
  } });
  app.route({ ...identityHttp.refresh.route, handler: async (request, reply) => {
    const token = credential(identityHttp.refresh, request);
    if (!token) throw new IdentityError(401, "missing refresh cookie");
    identity.rateLimit("refresh:credential:" + token, 20, 60);
    return respond(identityHttp.refresh, browser(request) ? identity.refreshBrowser(token) : identity.refresh(token), request, reply);
  } });
  app.route({ ...identityHttp.logout.route, handler: async (request, reply) => {
    const token = credential(identityHttp.logout, request);
    try {
      if (token) await ctx.gateway.closeSession(browser(request) ? identity.logoutBrowser(token) : identity.logout(token));
    } catch (error) {
      if (!(error instanceof IdentityError) || !browser(request)) throw error;
    }
    reply.header("Cache-Control", "no-store");
    if (browser(request)) reply.header("Set-Cookie", cookie("", 0));
    return identityHttp.logout.response.parse({ ok: true });
  } });
  app.route({ ...identityHttp.me.route, handler: async (request) =>
    identityHttp.me.response.parse(identity.authenticateRequest(request, false)) });
  app.post("/im/v1/auth/ws-ticket", async (request) => {
    identity.authenticateRequest(request);
    const session = identity.accessSession(bearer(request));
    identity.rateLimit("ws-ticket:" + session.sid, 10, 60);
    return { ticket: identity.issueTicket(session.sid), expires_in: 30 };
  });
  app.addHook("preHandler", async (request) => {
    const path = request.url.split("?")[0]!;
    if (path === identityHttp.register.route.url) {
      identity.rateLimit("register:source:" + source(request), 5, 900);
      identity.rateLimit("register:service", 100, 3600);
    } else if (path === identityHttp.login.route.url)
      identity.rateLimit("login:source:" + source(request), 30, 300);
    else if (path === identityHttp.refresh.route.url)
      identity.rateLimit("refresh:source:" + source(request), 60, 60);
    else if (path.startsWith("/im/v1/device-binding/"))
      identity.rateLimit("bind:source:" + source(request), 60, 60);
    if (
      browser(request) &&
      [
        identityHttp.register.route.url,
        identityHttp.login.route.url,
        identityHttp.refresh.route.url,
        identityHttp.logout.route.url,
      ].some(url => url === path)
    ) {
      const allowed = [
        new URL(ctx.publicUrl).origin,
        ...(process.env.IM_BROWSER_ORIGINS ?? "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      ];
      if (typeof request.headers.origin !== "string" || !allowed.includes(request.headers.origin))
        throw new IdentityError(403, "browser origin not allowed");
    }
  });
  app.route({ ...identityHttp.register.route, handler: async (request, reply) => {
    const payload = decodeInput(identityHttp.register.body, body(request));
    const pair = await identity.register(payload.username, payload.password, payload.display_name, payload.locale);
    reply.code(201);
    return respond(identityHttp.register, pair, request, reply);
  } });
  app.route({ ...identityHttp.login.route, handler: async (request, reply) => {
    const {username, password} = decodeInput(identityHttp.login.body, body(request));
    const accountName = username.trim().toLowerCase(),
      failureKey = "login:failure:" + source(request) + ":" + accountName;
    identity.rateLimit(failureKey, 10, 900, false);
    identity.rateLimit("login:target:" + accountName, 1, 1);
    let pair;
    try {
      pair = await identity.login(username, password, request.headers["user-agent"] ?? "");
    } catch (error) {
      if (error instanceof IdentityError && error.statusCode === 401)
        identity.rateLimit(failureKey, 10, 900);
      throw error;
    }
    identity.clearLimit(failureKey);
    return respond(identityHttp.login, pair, request, reply);
  } });
  app.route({ ...identityHttp.refresh.route, handler: async (request, reply) => {
    const token = credential(identityHttp.refresh, request);
    if (!token) throw new IdentityError(401, "missing refresh cookie");
    identity.rateLimit("refresh:credential:" + token, 20, 60);
    return respond(identityHttp.refresh, browser(request) ? identity.refreshBrowser(token) : identity.refresh(token), request, reply);
  } });
  app.route({ ...identityHttp.logout.route, handler: async (request, reply) => {
    const token = credential(identityHttp.logout, request);
    try {
      if (token) await ctx.gateway.closeSession(browser(request) ? identity.logoutBrowser(token) : identity.logout(token));
    } catch (error) {
      if (!(error instanceof IdentityError) || !browser(request)) throw error;
    }
    reply.header("Cache-Control", "no-store");
    if (browser(request)) reply.header("Set-Cookie", cookie("", 0));
    return identityHttp.logout.response.parse({ ok: true });
  } });
  app.route({ ...identityHttp.me.route, handler: async (request) =>
    identityHttp.me.response.parse(identity.authenticateRequest(request, false)) });
  app.route({ ...chatRelayHttp.wsTicket.route, handler: async (request) => {
    identity.authenticateRequest(request);
    const session = identity.accessSession(bearer(request));
    identity.rateLimit("ws-ticket:" + session.sid, 10, 60);
    return chatRelayHttp.wsTicket.response.parse({ ticket: identity.issueTicket(session.sid), expires_in: 30 });
  } });
  app.route({...jsonRouteOptions(settingsHttp.account), handler: async (request) => formatAccountProfile(identity.authenticateRequest(request))});
  app.route({...jsonRouteOptions(settingsHttp.timezone), handler: async request => {
    const user = identity.authenticateRequest(request);
    return { timezone: ctx.messaging.updateUserTimezone(user.id, body(request).timezone) };
  }});
  app.route({...jsonRouteOptions(settingsHttp.updateAccount), handler: async (request) => {
    const user = identity.authenticateRequest(request);
    const input = settingsHttp.updateAccount.bodySchema.safeParse(body(request));
    if (!input.success) throw new IdentityError(422, String(input.error.issues[0]?.path[0] ?? 'profile') + ' has invalid length or type');
    const payload = input.data, displayName = string(payload, "display_name", 1);
    if (!displayName.trim()) throw new IdentityError(400, "display_name must be non-empty");
    const defaultNode =
      payload.default_entry_node_id == null
        ? null
        : string(payload, "default_entry_node_id").trim() || null;
    if (defaultNode && !user.owned_node_ids.includes(defaultNode))
      throw new IdentityError(400, "default_entry_node_id not owned by user");
    const locale =
      payload.locale == null ? user.locale : string(payload, "locale", 0, 8).trim() || user.locale;
    identity.run(
      "UPDATE users SET display_name=?,default_entry_node_id=?,locale=? WHERE id=?",
      displayName,
      defaultNode,
      locale,
      user.id,
    );
    const updated = identity.user(user.id)!;
    if (displayName !== user.display_name) broadcastUserProfileUpdated(ctx, updated);
    return formatAccountProfile(updated);
  }});
  app.post("/im/v1/bind", async (request) => {
    identity.authenticateRequest(request);
    const payload = body(request);
    if (!["start", "confirm"].includes(payload.action))
      throw new IdentityError(422, "invalid bind action");
    if (payload.action === "start" && !payload.node_id)
      throw new IdentityError(400, "node_id is required for start");
    if (payload.action === "confirm" && !payload.bind_id && !payload.bind_token)
      throw new IdentityError(400, "bind_id or bind_token is required for confirm");
    throw new IdentityError(400, "device proof required; use local Gateway binding");
  });
  app.route({ ...identityHttp.join.route, handler: (request) => {
    const user = identity.authenticateRequest(request);
    if (user.membership_status === "suspended") throw new IdentityError(409, "company membership suspended");
    if (user.membership_status === "none") {
      identity.transaction(() => {
        identity.run("UPDATE users SET membership_status='pending' WHERE id=? AND membership_status='none'", user.id);
        identity.run("INSERT INTO company_member_events(actor_id,user_id,action) VALUES(?,?,'apply')", user.id, user.id);
      });
    }
    return identityHttp.join.response.parse(identity.user(user.id)!);
  } });
  app.route({ ...identityHttp.members.route, handler: async (request) => {
    admin(request);
    const options = identityHttp.members.query.safeParse(query(request));
    if (!options.success) throw new IdentityError(422, "invalid cursor");
    const cursor = options.data.cursor ?? "";
    const rows = identity.all(
      "SELECT u.id,u.username,u.display_name,u.membership_status,u.is_company_admin,u.avatar_version,(SELECT count(*) FROM nodes n WHERE n.owner_id=u.id AND (u.personal_space_enabled=0 OR EXISTS(SELECT 1 FROM agent_profiles p WHERE p.node_id=n.node_id AND p.space_id='company:default'))) AS node_count,(SELECT count(*) FROM agent_profiles a WHERE a.owner_id=u.id AND a.space_id='company:default' AND a.is_stale=0) AS agent_count FROM users u WHERE u.password_hash IS NOT NULL AND u.password_hash!='' AND u.membership_status!='none' AND u.id>? ORDER BY u.id LIMIT 51",
      cursor,
    );
    return identityHttp.members.response.parse({
      members: rows.slice(0, 50).map((row) => ({
        ...row,
        is_company_admin: Boolean(row.is_company_admin),
        avatar_version: row.avatar_version ?? null,
      })),
      next_cursor: rows.length > 50 ? rows[49]!.id : null,
    });
  } });
  app.route({ ...identityHttp.changeMember.route, handler: async (request) => {
    const actor = admin(request), {user_id, action} = params(request);
    const user = identity.transition(actor.id, user_id, action);
    if (action === "suspend") {
      await ctx.gateway.closeUser(user_id);
      if (!user.personal_space_enabled) await ctx.gateway.revokeOwner(user_id);
    }
    return identityHttp.changeMember.response.parse(user);
  } });
  app.route({...jsonRouteOptions(deviceHttp.start), handler: async (request) => {
    const payload = body(request);
    const result = identity.deviceStart({
      node_id: string(payload, "node_id", 1, 128),
      node_name: string(payload, "node_name", 1, 256),
      public_key: string(payload, "public_key", 0, 128),
      key_id: string(payload, "key_id", 0, 128),
    });
    return {
      ...result,
      bind_url: ctx.publicUrl.replace(/\/$/, "") + "/bind/confirm#token=" + result.browser_token,
    };
  } });
  for (const action of ["inspect", "accept", "decline"] as const)
    app.route({...jsonRouteOptions(deviceHttp[action]), handler: async (request) =>
      identity.deviceBrowser(
        action,
        string(body(request), "browser_token", 0, 128),
        identity.authenticateRequest(request).id,
      ),
    });
  for (const action of [
    "prove",
    "prepare",
    "commit",
    "recover",
    "recover-device",
    "cancel",
  ] as const)
    app.route({...jsonRouteOptions(deviceHttp[action]), handler: async (request) => {
      const payload = body(request),
        id = string(payload, "operation_id", 0, 128),
        token = string(payload, "operation_token", 0, 128);
      if (action === "prove")
        return identity.deviceProve(id, token, string(payload, "challenge", 0, 128));
      if (action === "prepare") return identity.devicePrepare(id, token);
      if (action === "recover") return identity.deviceRecover(id, token);
      if (action === "cancel") return identity.deviceCancel(id, token);
      const envelopes = payload.envelopes ?? {};
      if (typeof envelopes !== "object" || Array.isArray(envelopes))
        throw new IdentityError(422, "envelopes must be an object");
      const result =
        action === "commit"
          ? identity.deviceCommit(id, token, string(payload, "proof", 0, 128), envelopes)
          : identity.deviceRecoverDevice(id, token);
      await ctx.gateway.revokeNode(identity.deviceRecover(id, token).node_id);
      return result;
    } });
}
