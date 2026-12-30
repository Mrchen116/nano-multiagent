import { broadcastContactDirectoryChange, captureContactChanges } from './contact-changes.js';
import { chatRelayHttp } from '@nano/product-contracts/im-chat-http';
import { serviceHttp } from '@nano/product-contracts/im-service-http';
import { settingsHttp } from '@nano/product-contracts/im-settings-http';
import { deviceHttp } from '@nano/product-contracts/im-device-http';
import { jsonRouteOptions } from './json-response.js';
import {
  browserSessionHeader,
  identityHttp,
  oauthClients,
  oauthProviders,
  type IdentityBodySchema,
  type OAuthClient,
  type OAuthProviderName,
} from '@nano/product-contracts/im-identity-http';
import { generateCodeVerifier } from 'arctic';
import { randomUUID, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { publicAuthCapabilities } from './auth-config.js';
import type { ImContext } from "./context.js";
import { body, limitAdmissionBySource, limitRecovery, params, query, rateLimitSource as source } from "./context.js";
import { broadcastUserProfileUpdated } from "./human-avatar-projection.js";
import { captureDynamicGroupTitles } from "./conversation-name.js";
import {
  IdentityError,
  bearer,
  browserSessionCookieName,
  digest,
  humanUserSql,
  isSoloInviteEnabled,
  isSoloPersonalOnly,
  isSoloTeamHostingActive,
  normalizeEmail,
  requireCompanyAdmin,
  soloShareOrigin,
  type User,
} from "./identity.js";
import { renderEmailCodeMessage, renderPasswordChangedNotice } from './mailer.js';
import {
  buildDesktopOAuthCallbackUrl,
  buildDesktopOAuthLinkUrl,
  isValidDesktopNonce,
  oauthNonceCookieName,
  sanitizeReturnTo,
  validateDesktopNonce,
} from './oauth.js';
import { isRfc1918Ipv4, isTrustedBrowserOrigin } from './server.js';

type Row = Record<string, any>;
function string(input: Row, key: string, minimum = 0, maximum = Infinity): string {
  const value = input[key];
  if (typeof value !== "string" || [...value].length < minimum || [...value].length > maximum)
    throw new IdentityError(422, `${key} has invalid length or type`);
  return value;
}
function readCookie(request: FastifyRequest, name: string): string | undefined {
  const prefix = `${name}=`;
  return request.headers.cookie
    ?.split(";")
    .map((v) => v.trim())
    .find((v) => v.startsWith(prefix))
    ?.slice(prefix.length);
}
function parseProvider(raw: unknown): OAuthProviderName {
  const parsed = oauthProviders.safeParse(raw);
  if (!parsed.success) throw new IdentityError(404, "unknown oauth provider");
  return parsed.data;
}
const browser = (request: FastifyRequest) =>
  request.headers[browserSessionHeader.name.toLowerCase()] === browserSessionHeader.value;

/** Format an authenticated human user's `/im/v1/me` account payload. */
export function formatAccountProfile(user: User) {
  return Object.fromEntries(
    [
      "id",
      "username",
      "display_name",
      ...(user.signature ? ["signature"] : []),
      "owner_id",
      "owned_node_ids",
      "default_entry_node_id",
      "locale",
      "created_at",
      "avatar_version",
      "email",
      "email_verified",
      "has_password",
    ]
      .map((key) => [key, key === "avatar_version" || key === "email" ? (user[key] ?? null) : user[key]])
      .concat([["user_id", user.id]]),
  );
}

/** Register identity routes with the existing JSON and browser Cookie transports. */
export function registerIdentityRoutes(app: FastifyInstance, ctx: ImContext) {
  const identity = ctx.identity;
  const isHttps = new URL(ctx.publicUrl).protocol === "https:";
  const sessionCookieName = browserSessionCookieName(ctx.publicUrl);
  const nonceCookieName = oauthNonceCookieName(ctx.publicUrl);
  const shouldUseSecureCookie = (request: FastifyRequest): boolean => {
    if (isHttps) return true;
    const origin = request.headers.origin;
    return typeof origin === "string" && origin.startsWith("https://") && isTrustedBrowserOrigin(ctx, origin);
  };
  const cookie = (request: FastifyRequest, value: string, age: number) =>
    `${sessionCookieName}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Strict${shouldUseSecureCookie(request) ? "; Secure" : ""}`;
  const nonceCookie = (request: FastifyRequest, value: string, age: number) =>
    `${nonceCookieName}=${value}; Max-Age=${age}; Path=/im/v1/auth/oauth; HttpOnly; SameSite=Lax${shouldUseSecureCookie(request) ? "; Secure" : ""}`;
  const effectivePublicOrigin = () => (ctx.soloMode ? soloShareOrigin(ctx.db) : null) ?? ctx.publicUrl;

  const isCanonicalRfc1918Host = (host: string): boolean => {
    const parts = host.split(':');
    if (parts.length > 2) return false;
    const [ip, portStr] = parts;
    if (!ip || !isRfc1918Ipv4(ip)) return false;
    if (portStr === undefined) return true;
    if (!/^[1-9]\d{0,4}$/.test(portStr)) return false;
    return Number(portStr) <= 65535;
  };

  // Return this database's persistent LAN IM ID when reached over an allowed RFC1918 HTTP Host.
  // Solo mode requires LAN sharing to be enabled and the exact origin published; standalone IM
  // requires non-public HTTP mode and a canonical RFC1918 IPv4 Host header.
  const lanIdentity = (request: FastifyRequest) => {
    const host = request.headers.host ?? '';
    if (!isCanonicalRfc1918Host(host)) return;
    if (ctx.soloMode) {
      if (!ctx.soloAllowLan) return;
      const allowed = ctx.db.prepare(`SELECT 1 FROM solo_team_hosting, json_each(allowed_origins_json)
        WHERE singleton=1 AND json_each.value=?`).get('http://' + host);
      if (!allowed) return;
    } else {
      if (process.env.IM_PUBLIC_MODE === "1" || isHttps) return;
      const forwardedProto = String(request.headers["x-forwarded-proto"] ?? "");
      if (forwardedProto.split(",").some((part) => part.trim().toLowerCase() === "https")) return;
      const forwarded = String(request.headers["forwarded"] ?? "");
      if (/(?:^|[;,\s])proto\s*=\s*"?https"?(?=$|[;,\s])/i.test(forwarded)) return;
    }
    const read = () => ctx.db.prepare('SELECT lan_im_id FROM solo_lan_identity WHERE singleton=1').get();
    return identityHttp.lanIdentity.response.parse(read() ?? identity.transaction(() => {
      ctx.db.prepare('INSERT OR IGNORE INTO solo_lan_identity VALUES(1,?)').run(randomUUID());
      return read();
    }));
  };
  app.route({
    ...identityHttp.lanIdentity.route,
    handler(request, reply) {
      reply.header('Cache-Control', 'no-store');
      return lanIdentity(request) ?? reply.code(404).send({detail:'LAN sharing unavailable'});
    },
  });

  const respond = (
    operation:
      | typeof identityHttp.login
      | typeof identityHttp.register
      | typeof identityHttp.setup
      | typeof identityHttp.refresh
      | typeof identityHttp.changePassword,
    pair: ReturnType<typeof identity.refresh>,
    request: FastifyRequest,
    reply: FastifyReply,
  ) => {
    reply.header("Cache-Control", "no-store");
    const binding =
      operation === identityHttp.login ||
      operation === identityHttp.register ||
      operation === identityHttp.setup ||
      operation === identityHttp.refresh
        ? lanIdentity(request)
        : undefined;
    if (!browser(request)) return operation.session.program.parse({...pair, ...binding});
    const session = pair.refresh_token.split(".").length === 3
      ? identity.refreshBrowser(pair.refresh_token)
      : pair;
    reply.header("Set-Cookie", cookie(request, session.refresh_token, identity.refreshTtl));
    return operation.session.browser.parse({ ...binding, access_token: session.access_token, user: session.user });
  };

  const decodeInput = <T>(schema: IdentityBodySchema<T>, value: unknown): T => {
    const result = schema.safeParse(value);
    if (!result.success)
      throw new IdentityError(422, `${String(result.error.issues[0]?.path[0] ?? 'body')} has invalid length or type`);
    return result.data;
  };

  const credential = (
    operation: typeof identityHttp.refresh | typeof identityHttp.logout,
    request: FastifyRequest,
  ): string | undefined => {
    const payload = body(request);
    if (browser(request)) {
      if (payload.refresh_token != null)
        throw new IdentityError(422, "browser session uses Cookie only");
      return readCookie(request, sessionCookieName);
    }
    return decodeInput(operation.programBody, payload).refresh_token;
  };

  const admin = (request: FastifyRequest): User => {
    const user = identity.authenticateRequest(request);
    requireCompanyAdmin(user);
    identity.requireSpace(user, "company:default");
    return user;
  };

  const authConfig = ctx.authConfig ?? {
    registrationMode: "open" as const,
    mailerProvider: "none" as const,
    oauth: {},
  };
  const oauthClient = ctx.oauthClient ?? {
    enabledProviders: () => [] as OAuthProviderName[],
    createAuthorizationUrl: () => { throw new Error("oauth not configured"); },
    exchangeProfile: async () => { throw new Error("oauth not configured"); },
  };
  const capabilities = () => {
    const base = publicAuthCapabilities(authConfig, Boolean(ctx.mailer));
    const team = identity.teamSettings();
    const admission = identity.publicAdmissionState();
    return {
      ...base,
      registration_mode: (team.public_application_enabled ? 'open' : 'invite') as 'open' | 'invite',
      team_name: team.name,
      team_welcome_note: team.welcome_note,
      public_application_enabled: team.public_application_enabled,
      admission_mode: admission.admission_mode,
      open_join_capacity_reached: admission.open_join_capacity_reached,
      oauth_providers: oauthClient.enabledProviders(),
      setup_required: identity.isSetupRequired(),
      solo_mode: Boolean(ctx.soloMode),
    };
  };
  const broadcastApplications = () => {
    const admins = identity.all("SELECT id FROM users WHERE membership_status='active' AND is_company_admin=1");
    ctx.gateway.broadcast(admins.map(user => user.id),{op:'event',event_type:'team.join_requests_changed',data:{pending_count:identity.pendingRequestCount()}});
  };

  const oauthErrorRedirect = (
    clientType: OAuthClient,
    intent: "login" | "link",
    provider: OAuthProviderName,
    errorCode: string,
    returnTo?: string | null,
    desktopNonce?: string | null,
  ) => {
    const base = ctx.publicUrl.replace(/\/$/, "");
    if (clientType === "desktop") {
      if (isValidDesktopNonce(desktopNonce)) {
        const origin = effectivePublicOrigin().replace(/\/$/, "");
        if (intent === "link") {
          return buildDesktopOAuthLinkUrl({
            origin,
            desktopNonce,
            provider,
            status: "error",
            error: errorCode,
          });
        }
        return buildDesktopOAuthCallbackUrl({
          origin,
          desktopNonce,
          error: errorCode,
          provider,
          returnTo: returnTo ?? undefined,
        });
      }
      const fragment = new URLSearchParams({
        error: "oauth_state_invalid",
        provider,
      });
      return `${base}/auth/oauth/complete#${fragment.toString()}`;
    }
    if (intent === "link") {
      if (clientType === "ios") {
        return `crewden://auth/link?error=${encodeURIComponent(errorCode)}&provider=${encodeURIComponent(provider)}`;
      }
      return `${base}/settings/account?oauth_error=${encodeURIComponent(errorCode)}&provider=${encodeURIComponent(provider)}`;
    }
    if (clientType === "ios") {
      return `crewden://auth/callback?error=${encodeURIComponent(errorCode)}&provider=${encodeURIComponent(provider)}`;
    }
    const fragment = new URLSearchParams({
      error: errorCode,
      provider,
      ...(returnTo ? { return_to: sanitizeReturnTo(returnTo, "/chat") } : {}),
    });
    return `${base}/auth/oauth/complete#${fragment.toString()}`;
  };

  const browserOriginProtected = (path: string) =>
    path === identityHttp.setup.route.url ||
    path === identityHttp.register.route.url ||
    path === identityHttp.login.route.url ||
    path === identityHttp.pairRedeem.route.url ||
    path === identityHttp.refresh.route.url ||
    path === identityHttp.logout.route.url ||
    path === identityHttp.oauthExchange.route.url ||
    path === identityHttp.changePassword.route.url ||
    /^\/im\/v1\/me\/oauth\/(google|github)\/start$/.test(path);

  app.addHook("preHandler", async (request) => {
    const path = request.url.split("?")[0]!;
    if (path === identityHttp.setup.route.url) {
      identity.rateLimit("setup:source:" + source(request), 10, 900);
    } else if (path === identityHttp.register.route.url) {
      identity.rateLimit("register:source:" + source(request), 5, 900);
      identity.rateLimit("register:service", 100, 3600);
    } else if (path === identityHttp.login.route.url) {
      limitAdmissionBySource(ctx, request, "login");
    } else if (path === identityHttp.pairRedeem.route.url) {
      identity.rateLimit("pair-redeem:source:" + source(request), 10, 300);
    } else if (path === identityHttp.sendEmailCode.route.url) {
      identity.rateLimit("email-code:source:" + source(request), 10, 900);
    } else if (path === identityHttp.confirmPasswordReset.route.url) {
      identity.rateLimit("reset-confirm:source:" + source(request), 20, 900);
    } else if (path === identityHttp.inspectResetLink.route.url) {
      identity.rateLimit("reset-link-inspect:source:" + source(request), 30, 300);
    } else if (path === identityHttp.confirmResetLink.route.url) {
      identity.rateLimit("reset-link-confirm:source:" + source(request), 20, 900);
    } else if (/^\/im\/v1\/auth\/oauth\/(google|github)\/start$/.test(path)) {
      identity.rateLimit("oauth-start:source:" + source(request), 30, 300);
    } else if (path === identityHttp.oauthExchange.route.url) {
      identity.rateLimit("oauth-exchange:source:" + source(request), 30, 300);
    } else if (path === identityHttp.sendBindEmailCode.route.url) {
      identity.rateLimit("bind-email:source:" + source(request), 10, 900);
    } else if (path.startsWith("/im/v1/device-binding/")) {
      identity.rateLimit("bind:source:" + source(request), 60, 60);
      if (path === deviceHttp["accept-pairing"].route.url) {
        identity.rateLimit("pair-accept:source:" + source(request), 10, 300);
      }
    }

    if (browser(request) && browserOriginProtected(path)) {
      if (!isTrustedBrowserOrigin(ctx, request.headers.origin)) {
        if (path === identityHttp.refresh.route.url) limitAdmissionBySource(ctx, request, "refresh");
        throw new IdentityError(403, "browser origin not allowed");
      }
    }
  });

  app.route({
    ...identityHttp.config.route,
    handler: async (_request, reply) => {
      reply.header("Cache-Control", "no-store");
      return identityHttp.config.response.parse(capabilities());
    },
  });

  if (ctx.soloMode && ctx.soloBootstrapSecret) {
    const expectedSecret = Buffer.from(ctx.soloBootstrapSecret, "utf8");
    const forbiddenProxyHeaders = [
      "x-forwarded-for",
      "x-forwarded-proto",
      "x-real-ip",
      "tailscale-user-login",
      "forwarded",
    ] as const;
    const assertSoloHostPrivilege = (request: FastifyRequest) => {
      if (browser(request)) {
        throw new IdentityError(403, {
          code: "solo_bootstrap_forbidden",
          message: "solo bootstrap does not issue browser cookies",
        });
      }
      const peer = request.raw.socket.remoteAddress ?? "";
      if (peer !== "127.0.0.1" && peer !== "::1" && peer !== "::ffff:127.0.0.1") {
        throw new IdentityError(403, {
          code: "solo_bootstrap_forbidden",
          message: "solo bootstrap requires a loopback peer",
        });
      }
      for (const headerName of forbiddenProxyHeaders) {
        if (request.headers[headerName] !== undefined) {
          throw new IdentityError(403, {
            code: "solo_bootstrap_forbidden",
            message: "reverse-proxied requests are forbidden on solo host endpoints",
          });
        }
      }
      const rawHeader = request.headers["x-crewden-solo-bootstrap"];
      const provided = typeof rawHeader === "string" ? rawHeader.trim() : "";
      const providedBuf = Buffer.from(provided, "utf8");
      if (providedBuf.length !== expectedSecret.length || !timingSafeEqual(providedBuf, expectedSecret)) {
        throw new IdentityError(403, {
          code: "solo_bootstrap_forbidden",
          message: "invalid solo bootstrap secret",
        });
      }
    };

    app.route({
      ...identityHttp.soloBootstrap.route,
      config: { selfManagedAuth: true },
      handler: async (request, reply) => {
        assertSoloHostPrivilege(request);
        const input = decodeInput(identityHttp.soloBootstrap.body, body(request));
        const pair = await identity.soloBootstrapAccount({
          displayName: input.display_name,
          locale: input.locale,
        });
        reply.header("Cache-Control", "no-store");
        return identityHttp.soloBootstrap.session.program.parse(pair);
      },
    });

    app.route({
      ...identityHttp.soloAccessPolicy.route,
      config: { selfManagedAuth: true },
      handler: async (request, reply) => {
        assertSoloHostPrivilege(request);
        const input = decodeInput(identityHttp.soloAccessPolicy.body, body(request));
        const result = identity.updateSoloAccessPolicy(input);
        reply.header("Cache-Control", "no-store");
        return identityHttp.soloAccessPolicy.response.parse(result);
      },
    });
  }

  app.route({
    ...identityHttp.pairRedeem.route,
    handler: async (request, reply) => {
      const payload = decodeInput(identityHttp.pairRedeem.body, body(request));
      const redeemed = identity.redeemSoloPairing(payload, String(request.headers["user-agent"] ?? ""));
      reply.header("Cache-Control", "no-store");
      if (!browser(request)) {
        return identityHttp.pairRedeem.session.program.parse({...redeemed,...lanIdentity(request)});
      }
      const session =
        redeemed.refresh_token.split(".").length === 3
          ? identity.refreshBrowser(redeemed.refresh_token)
          : redeemed;
      reply.header("Set-Cookie", cookie(request, session.refresh_token, identity.refreshTtl));
      return identityHttp.pairRedeem.session.browser.parse({
        access_token: session.access_token,
        user: session.user,
        kind: redeemed.kind,
        ...lanIdentity(request),
      });
    },
  });

  app.route({
    ...identityHttp.createSoloPairing.route,
    handler: async (request, reply) => {
      const user = identity.authenticateRequest(request);
      const payload = decodeInput(identityHttp.createSoloPairing.body, body(request));
      const created = await identity.createSoloPairing(user, payload);
      reply.header("Cache-Control", "no-store");
      return identityHttp.createSoloPairing.response.parse(created);
    },
  });

  app.route({
    ...identityHttp.soloDevices.route,
    handler: async (request, reply) => {
      const user = identity.authenticateRequest(request);
      reply.header("Cache-Control", "no-store");
      return identityHttp.soloDevices.response.parse(identity.listSoloDevices(user));
    },
  });

  app.route({
    ...identityHttp.revokeSoloDevice.route,
    handler: async (request, reply) => {
      const user = identity.authenticateRequest(request);
      const rawDeviceId = String(params(request).device_id ?? "");
      const revoked = identity.revokeSoloDevice(user, rawDeviceId);
      if (revoked.revokedSessionId) {
        await ctx.gateway.closeSession(revoked.revokedSessionId);
      }
      if (revoked.revokedNodeId) {
        ctx.gateway.revokeNode(revoked.revokedNodeId);
      }
      reply.header("Cache-Control", "no-store");
      return identityHttp.revokeSoloDevice.response.parse({
        revoked: true,
        device_id: revoked.device_id,
      });
    },
  });

  app.route({
    ...identityHttp.soloTeamHosting.route,
    handler: async (request, reply) => {
      const user = identity.authenticateRequest(request);
      reply.header("Cache-Control", "no-store");
      return identityHttp.soloTeamHosting.response.parse(identity.getSoloTeamHosting(user));
    },
  });

  app.route({
    ...identityHttp.updateSoloTeamHosting.route,
    handler: async (request, reply) => {
      const user = identity.authenticateRequest(request);
      const payload = decodeInput(identityHttp.updateSoloTeamHosting.body, body(request));
      const updated = identity.updateSoloTeamHosting(user, payload, ctx.publicUrl);
      broadcastContactDirectoryChange(ctx);
      reply.header("Cache-Control", "no-store");
      return identityHttp.updateSoloTeamHosting.response.parse(updated);
    },
  });

  app.route({
    ...identityHttp.sendEmailCode.route,
    handler: async (request) => {
      const caps = capabilities();
      if (!ctx.mailer || !caps.email_enabled) {
        throw new IdentityError(403, { code: "email_auth_disabled", message: "email delivery is not enabled on this instance" });
      }
      const payload = decodeInput(identityHttp.sendEmailCode.body, body(request));
      const email = normalizeEmail(payload.email);

      if (payload.purpose === "register") {
        identity.checkAdmission(payload.invite_code);
        if (identity.get("SELECT 1 FROM users WHERE lower(email)=?", email)) {
          throw new IdentityError(409, { code: "email_already_exists", message: "email already exists" });
        }
      }

      identity.rateLimit(`email-code:cooldown:${payload.purpose}:${email}`, 1, 60);
      identity.rateLimit(`email-code:hourly:${payload.purpose}:${email}`, 5, 3600);
      identity.rateLimit("email-code:service", 200, 3600);

      if (payload.purpose === "password_reset") {
        const target = identity.findUserByVerifiedEmail(email);
        if (!target) {
          // Neutral response to prevent account enumeration.
          return identityHttp.sendEmailCode.response.parse({ ok: true, cooldown_seconds: 60 });
        }
        const code = identity.createEmailCode({ purpose: "password_reset", email, userId: target.id });
        await ctx.mailer.send(
          renderEmailCodeMessage({
            purpose: "password_reset",
            to: email,
            code,
            locale: payload.locale || target.locale,
          }),
        );
        return identityHttp.sendEmailCode.response.parse({ ok: true, cooldown_seconds: 60 });
      }

      const code = identity.createEmailCode({ purpose: "register", email });
      await ctx.mailer.send(
        renderEmailCodeMessage({
          purpose: "register",
          to: email,
          code,
          locale: payload.locale,
        }),
      );
      return identityHttp.sendEmailCode.response.parse({ ok: true, cooldown_seconds: 60 });
    },
  });

  app.route({
    ...identityHttp.setup.route,
    handler: async (request, reply) => {
      const payload = decodeInput(identityHttp.setup.body, body(request));
      const pair = await identity.setupInitialAdmin({
        teamName: payload.team_name,
        username: payload.username,
        password: payload.password,
        displayName: payload.display_name,
        locale: payload.locale ?? "en",
      });
      reply.code(201);
      return respond(identityHttp.setup, pair, request, reply);
    },
  });

  app.route({
    ...identityHttp.register.route,
    handler: async (request, reply) => {
      const caps = capabilities();
      const payload = decodeInput(identityHttp.register.body, body(request));
      const pair = await identity.registerAccount({
        username: payload.username,
        email: payload.email,
        emailCode: payload.email_code,
        inviteCode: payload.invite_code,
        password: payload.password,
        displayName: payload.display_name,
        locale: payload.locale ?? "en",
        registrationMode: caps.registration_mode,
        emailVerificationRequired: caps.email_verification_required,
      });
      broadcastApplications();
      if (pair.user.membership_status === "active") {
        broadcastContactDirectoryChange(ctx);
      }
      reply.code(201);
      return respond(identityHttp.register, pair, request, reply);
    },
  });

  app.route({
    ...identityHttp.login.route,
    handler: async (request, reply) => {
      const parsed = decodeInput(identityHttp.login.body, body(request));
      const identifier = (parsed.identifier ?? parsed.username ?? "").trim();
      const accountName = identifier.toLowerCase();
      const failureKey = "login:failure:" + source(request) + ":" + accountName;
      identity.rateLimit(failureKey, 10, 900, false);
      identity.rateLimit("login:target:" + accountName, 1, 1);
      let pair;
      try {
        pair = await identity.login(identifier, parsed.password, request.headers["user-agent"] ?? "");
      } catch (error) {
        if (error instanceof IdentityError && error.statusCode === 401)
          identity.rateLimit(failureKey, 10, 900);
        throw error;
      }
      identity.clearLimit(failureKey);
      return respond(identityHttp.login, pair, request, reply);
    },
  });

  app.route({
    ...identityHttp.confirmPasswordReset.route,
    handler: async (request) => {
      const payload = decodeInput(identityHttp.confirmPasswordReset.body, body(request));
      const result = await identity.confirmPasswordResetByEmail(payload.email, payload.code, payload.new_password);
      await ctx.gateway.closeUser(result.userId);
      if (ctx.mailer) {
        // Security notification is best-effort and must not fail an already committed password reset.
        void ctx.mailer.send(renderPasswordChangedNotice({ to: result.email, locale: result.locale })).catch(() => {});
      }
      return identityHttp.confirmPasswordReset.response.parse({ ok: true });
    },
  });

  app.route({
    ...identityHttp.inspectResetLink.route,
    handler: async (request) => {
      const payload = decodeInput(identityHttp.inspectResetLink.body, body(request));
      return identityHttp.inspectResetLink.response.parse(identity.inspectPasswordResetLink(payload.token));
    },
  });

  app.route({
    ...identityHttp.confirmResetLink.route,
    handler: async (request) => {
      const payload = decodeInput(identityHttp.confirmResetLink.body, body(request));
      const result = await identity.confirmPasswordResetByLink(payload.token, payload.new_password);
      await ctx.gateway.closeUser(result.userId);
      return identityHttp.confirmResetLink.response.parse({ ok: true });
    },
  });

  app.route({
    ...identityHttp.oauthStart.route,
    handler: async (request, reply) => {
      const provider = parseProvider(params(request).provider);
      if (!oauthClient.enabledProviders().includes(provider)) {
        throw new IdentityError(404, { code: "oauth_provider_disabled", message: "oauth provider is not enabled" });
      }
      const q = query(request, identityHttp.oauthStart.route);
      let clientType: OAuthClient = "web";
      if (q.client !== undefined && q.client !== "") {
        const parsedClient = oauthClients.safeParse(q.client);
        if (!parsedClient.success) {
          throw new IdentityError(422, "invalid oauth client");
        }
        clientType = parsedClient.data;
      }
      const desktopNonce = clientType === "desktop" ? validateDesktopNonce(q.desktop_nonce) : null;
      const returnTo = sanitizeReturnTo(q.return_to, "/chat");
      const codeVerifier = generateCodeVerifier();
      let nonceHash: string | null = null;
      if (clientType === "web") {
        const rawNonce = randomBytes(24).toString("base64url");
        nonceHash = digest(rawNonce);
        reply.header("Set-Cookie", nonceCookie(request, rawNonce, 600));
      }
      const state = identity.createOAuthState({
        provider,
        intent: "login",
        clientType,
        codeVerifier,
        returnTo,
        inviteCode: q.invite_code,
        locale: q.locale ?? "en",
        nonceHash,
        desktopNonce,
      });
      reply.header("Cache-Control", "no-store");
      return reply.redirect(oauthClient.createAuthorizationUrl(provider, state, codeVerifier));
    },
  });

  app.route({
    ...identityHttp.oauthCallback.route,
    handler: async (request, reply) => {
      const provider = parseProvider(params(request).provider);
      const q = query(request, identityHttp.oauthCallback.route);
      const rawState = typeof q.state === "string" ? q.state : "";
      const rawError = typeof q.error === "string" ? q.error : "";
      const rawCode = typeof q.code === "string" ? q.code : "";
      const cookieNonce = readCookie(request, nonceCookieName);

      const stateRow = rawState ? identity.consumeOAuthState(rawState, provider, cookieNonce) : undefined;
      if (stateRow?.client_type === "web" || cookieNonce) {
        reply.header("Set-Cookie", nonceCookie(request, "", 0));
      }
      reply.header("Cache-Control", "no-store");

      if (!stateRow) {
        return reply.redirect(oauthErrorRedirect("web", "login", provider, "oauth_state_invalid"));
      }
      const clientType = stateRow.client_type as OAuthClient;
      const intent = stateRow.intent as "login" | "link";
      const desktopNonce = typeof stateRow.desktop_nonce === "string" ? stateRow.desktop_nonce : null;
      if (clientType === "desktop" && !isValidDesktopNonce(desktopNonce)) {
        return reply.redirect(oauthErrorRedirect("web", "login", provider, "oauth_state_invalid"));
      }
      const returnTo = sanitizeReturnTo(stateRow.return_to, intent === "link" ? "/settings/account" : "/chat");

      if (rawError) {
        const code = rawError === "access_denied" ? "oauth_cancelled" : "provider_error";
        return reply.redirect(oauthErrorRedirect(clientType, intent, provider, code, returnTo, desktopNonce));
      }
      if (!rawCode) {
        return reply.redirect(oauthErrorRedirect(clientType, intent, provider, "provider_error", returnTo, desktopNonce));
      }

      let profile;
      try {
        profile = await oauthClient.exchangeProfile(provider, rawCode, stateRow.code_verifier ?? "");
      } catch {
        return reply.redirect(oauthErrorRedirect(clientType, intent, provider, "provider_error", returnTo, desktopNonce));
      }

      if (intent === "link") {
        let outcome;
        try {
          outcome = identity.completeOAuthLink(stateRow.user_id, profile);
        } catch {
          return reply.redirect(oauthErrorRedirect(clientType, "link", provider, "provider_error", returnTo, desktopNonce));
        }
        if (!outcome.ok) {
          return reply.redirect(oauthErrorRedirect(clientType, "link", provider, outcome.errorCode, returnTo, desktopNonce));
        }
        const base = ctx.publicUrl.replace(/\/$/, "");
        if (clientType === "desktop") {
          return reply.redirect(buildDesktopOAuthLinkUrl({
            origin: effectivePublicOrigin().replace(/\/$/, ""),
            desktopNonce: desktopNonce!,
            provider,
            status: "linked",
          }));
        }
        if (clientType === "ios") {
          return reply.redirect(`crewden://auth/link?status=ok&provider=${encodeURIComponent(provider)}`);
        }
        return reply.redirect(`${base}/settings/account?oauth_linked=${encodeURIComponent(provider)}`);
      }

      let outcome;
      try {
        outcome = identity.completeOAuthLogin({
          profile,
          clientType,
          returnTo,
          inviteCode: stateRow.invite_code,
          locale: stateRow.locale ?? "en",
          registrationMode: capabilities().registration_mode,
        });
      } catch {
        return reply.redirect(oauthErrorRedirect(clientType, "login", provider, "provider_error", returnTo, desktopNonce));
      }
      if (!outcome.ok) {
        return reply.redirect(oauthErrorRedirect(clientType, "login", provider, outcome.errorCode, returnTo, desktopNonce));
      }
      broadcastApplications();
      broadcastContactDirectoryChange(ctx);
      if (clientType === "desktop") {
        return reply.redirect(buildDesktopOAuthCallbackUrl({
          origin: effectivePublicOrigin().replace(/\/$/, ""),
          desktopNonce: desktopNonce!,
          code: outcome.code,
        }));
      }
      if (clientType === "ios") {
        return reply.redirect(`crewden://auth/callback?code=${encodeURIComponent(outcome.code)}`);
      }
      return reply.redirect(
        `${ctx.publicUrl.replace(/\/$/, "")}/auth/oauth/complete#code=${encodeURIComponent(outcome.code)}`,
      );
    },
  });

  app.route({
    ...identityHttp.oauthExchange.route,
    handler: async (request, reply) => {
      const payload = decodeInput(identityHttp.oauthExchange.body, body(request));
      if (payload.client === "web" && !browser(request)) {
        throw new IdentityError(403, "web oauth exchange requires browser session mode");
      }
      if ((payload.client === "ios" || payload.client === "desktop") && browser(request)) {
        throw new IdentityError(403, `${payload.client} oauth exchange cannot use browser session mode`);
      }
      const exchanged = identity.exchangeOAuthCode(payload.code, payload.client);
      reply.header("Cache-Control", "no-store");
      if (payload.client === "web") {
        const session = exchanged.refresh_token.split(".").length === 3
          ? identity.refreshBrowser(exchanged.refresh_token)
          : exchanged;
        reply.header("Set-Cookie", cookie(request, session.refresh_token, identity.refreshTtl));
        return identityHttp.oauthExchange.session.browser.parse({
          ...lanIdentity(request),
          access_token: session.access_token,
          user: session.user,
          is_new_user: exchanged.is_new_user,
          return_to: exchanged.return_to,
        });
      }
      return identityHttp.oauthExchange.session.program.parse({...exchanged,...lanIdentity(request)});
    },
  });

  app.route({
    ...identityHttp.refresh.route,
    handler: async (request, reply) => {
      let token: string | undefined;
      try {
        token = credential(identityHttp.refresh, request);
        if (!token) throw new IdentityError(401, "missing refresh cookie");
        const key = "refresh:credential:" + token;
        // A denied attempt must not extend the session or spend another device's allowance.
        const admit = (userId: string, sid: string) => identity.transaction(() => {
          identity.rateLimit(key, 20, 60);
          identity.rateLimit("refresh:verified:session:" + sid, 20, 60);
          limitRecovery(ctx, request, "refresh", userId);
        });
        const pair = browser(request) ? identity.refreshBrowser(token, admit) : identity.refresh(token, admit);
        return respond(identityHttp.refresh, pair, request, reply);
      } catch (error) {
        if (error instanceof IdentityError && (error.statusCode === 401 || error.statusCode === 422)) {
          limitAdmissionBySource(ctx, request, "refresh");
          if (token) identity.rateLimit("refresh:credential:" + token, 20, 60);
        }
        throw error;
      }
    },
  });

  app.route({
    ...identityHttp.logout.route,
    handler: async (request, reply) => {
      const token = credential(identityHttp.logout, request);
      try {
        if (token)
          await ctx.gateway.closeSession(browser(request) ? identity.logoutBrowser(token) : identity.logout(token));
      } catch (error) {
        if (!(error instanceof IdentityError) || !browser(request)) throw error;
      }
      reply.header("Cache-Control", "no-store");
      if (browser(request)) reply.header("Set-Cookie", cookie(request, "", 0));
      return identityHttp.logout.response.parse({ ok: true });
    },
  });

  app.route({
    ...identityHttp.me.route,
    handler: async (request) =>
      identityHttp.me.response.parse(identity.authenticateRequest(request, false)),
  });

  app.route({
    ...identityHttp.security.route,
    handler: async (request) => {
      const user = identity.authenticateRequest(request);
      const caps = capabilities();
      return identityHttp.security.response.parse(
        identity.getAccountSecurity(user.id, caps.oauth_providers, caps.email_enabled),
      );
    },
  });

  app.route({
    ...identityHttp.changePassword.route,
    handler: async (request, reply) => {
      const user = identity.authenticateRequest(request);
      const payload = decodeInput(identityHttp.changePassword.body, body(request));
      const { pair } = await identity.changePassword(user.id, payload.current_password, payload.new_password);
      // Re-bind the request header to the newly issued access token so server.ts's onSend gate validates the new epoch.
      request.headers.authorization = `Bearer ${pair.access_token}`;
      await ctx.gateway.closeUser(user.id);
      return respond(identityHttp.changePassword, pair, request, reply);
    },
  });

  app.route({
    ...identityHttp.sendBindEmailCode.route,
    handler: async (request) => {
      const user = identity.authenticateRequest(request);
      const caps = capabilities();
      if (!ctx.mailer || !caps.email_enabled) {
        throw new IdentityError(403, { code: "email_auth_disabled", message: "email delivery is not enabled on this instance" });
      }
      const payload = decodeInput(identityHttp.sendBindEmailCode.body, body(request));
      const email = normalizeEmail(payload.email);
      const clash = identity.get("SELECT id FROM users WHERE lower(email)=? AND id!=?", email, user.id);
      if (clash) {
        throw new IdentityError(409, { code: "email_already_exists", message: "email already exists" });
      }
      identity.rateLimit(`bind-email:cooldown:${user.id}:${email}`, 1, 60);
      identity.rateLimit(`bind-email:hourly:${user.id}:${email}`, 5, 3600);
      const code = identity.createEmailCode({ purpose: "bind_email", email, userId: user.id });
      await ctx.mailer.send(
        renderEmailCodeMessage({
          purpose: "bind_email",
          to: email,
          code,
          locale: payload.locale || user.locale,
        }),
      );
      return identityHttp.sendBindEmailCode.response.parse({ ok: true, cooldown_seconds: 60 });
    },
  });

  app.route({
    ...identityHttp.confirmBindEmail.route,
    handler: async (request) => {
      const user = identity.authenticateRequest(request);
      const caps = capabilities();
      if (!caps.email_enabled) {
        throw new IdentityError(403, { code: "email_auth_disabled", message: "email delivery is not enabled on this instance" });
      }
      const payload = decodeInput(identityHttp.confirmBindEmail.body, body(request));
      identity.rateLimit(`email-confirm:${user.id}`, 10, 900);
      identity.confirmBindEmail(user.id, payload.email, payload.code);
      return identityHttp.confirmBindEmail.response.parse(
        identity.getAccountSecurity(user.id, caps.oauth_providers, caps.email_enabled),
      );
    },
  });

  app.route({
    ...identityHttp.startOAuthLink.route,
    handler: async (request, reply) => {
      const user = identity.authenticateRequest(request);
      const provider = parseProvider(params(request).provider);
      if (!oauthClient.enabledProviders().includes(provider)) {
        throw new IdentityError(404, { code: "oauth_provider_disabled", message: "oauth provider is not enabled" });
      }
      const payload = decodeInput(identityHttp.startOAuthLink.body, body(request));
      if (payload.client === "web" && !browser(request)) {
        throw new IdentityError(403, "web oauth link requires browser session mode");
      }
      if ((payload.client === "ios" || payload.client === "desktop") && browser(request)) {
        throw new IdentityError(403, `${payload.client} oauth link cannot use browser session mode`);
      }
      const desktopNonce = payload.client === "desktop" ? validateDesktopNonce(payload.desktop_nonce) : null;
      const codeVerifier = generateCodeVerifier();
      let nonceHash: string | null = null;
      if (payload.client === "web") {
        const rawNonce = randomBytes(24).toString("base64url");
        nonceHash = digest(rawNonce);
        reply.header("Set-Cookie", nonceCookie(request, rawNonce, 600));
      }
      const state = identity.createOAuthState({
        provider,
        intent: "link",
        clientType: payload.client,
        codeVerifier,
        userId: user.id,
        returnTo: sanitizeReturnTo(payload.return_to, "/settings/account"),
        locale: user.locale,
        nonceHash,
        desktopNonce,
      });
      return identityHttp.startOAuthLink.response.parse({
        authorize_url: oauthClient.createAuthorizationUrl(provider, state, codeVerifier),
      });
    },
  });

  app.route({
    ...identityHttp.unlinkOAuth.route,
    handler: async (request) => {
      const user = identity.authenticateRequest(request);
      const provider = parseProvider(params(request).provider);
      identity.unlinkOAuthAccount(user.id, provider);
      const caps = capabilities();
      return identityHttp.unlinkOAuth.response.parse(
        identity.getAccountSecurity(user.id, caps.oauth_providers, caps.email_enabled),
      );
    },
  });

  app.route({
    ...chatRelayHttp.wsTicket.route,
    handler: async (request) => {
      identity.authenticateRequest(request,true,"principal");
      const session = identity.accessSession(bearer(request));
      identity.rateLimit("ws-ticket:" + session.sid, 10, 60);
      // Peek the WS source rate limit (without consuming) so throttled browser/WebView clients
      // enter steady cooldown via HTTP 429 instead of seeing an opaque WS 1006 close.
      limitRecovery(ctx, request, "ws-ticket", session.sub);
      return chatRelayHttp.wsTicket.response.parse({ ticket: identity.issueTicket(session.sid), expires_in: 30 });
    },
  });

  app.route({
    ...jsonRouteOptions(settingsHttp.account),
    handler: async (request) => formatAccountProfile(identity.authenticateRequest(request)),
  });
  app.route({
    ...jsonRouteOptions(settingsHttp.timezone),
    handler: async (request) => {
      const user = identity.authenticateRequest(request);
      return { timezone: ctx.messaging.updateUserTimezone(user.id, body(request).timezone) };
    },
  });
  app.route({
    ...jsonRouteOptions(settingsHttp.updateAccount),
    handler: async (request) => {
      const user = identity.authenticateRequest(request);
      const input = settingsHttp.updateAccount.bodySchema.safeParse(body(request));
      if (!input.success)
        throw new IdentityError(422, String(input.error.issues[0]?.path[0] ?? 'profile') + ' has invalid length or type');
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
      const signature = payload.signature === undefined ? user.signature : payload.signature || null;
      const publishContacts = signature !== user.signature
        ? captureContactChanges(ctx, {memberId:user.id}) : undefined;
      const publishDynamicTitles = displayName !== user.display_name
        ? captureDynamicGroupTitles(ctx, { userId: user.id }) : undefined;
      identity.run(
        `UPDATE users SET display_name=?,default_entry_node_id=CASE WHEN ? THEN default_entry_node_id ELSE ? END,
          locale=?,signature=? WHERE id=?`,
        displayName, Number(payload.default_entry_node_id === undefined), defaultNode, locale, signature, user.id,
      );
      publishContacts?.();
      const updated = identity.user(user.id)!;
      if (displayName !== user.display_name) {
        broadcastUserProfileUpdated(ctx, updated);
        publishDynamicTitles?.();
      }
      return formatAccountProfile(updated);
    },
  });

  app.post(serviceHttp.bind.route.url, async (request) => {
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

  app.route({
    ...identityHttp.join.route,
    config: {selfManagedAuth:true},
    handler: (request) => {
      identity.authenticateRequest(request,false);
      throw new IdentityError(410,{code:'join_not_applicable',message:'Applications are submitted during registration.'});
    },
  });

  app.route({
    ...identityHttp.teamSettings.route,
    handler: request => {admin(request); return identityHttp.teamSettings.response.parse(identity.teamSettings());},
  });
  app.route({
    ...identityHttp.updateTeamSettings.route,
    handler: request => {
      const user=admin(request),input=decodeInput(identityHttp.updateTeamSettings.body,body(request));
      const settings=identity.updateTeamSettings(user,input);
      const members=identity.all("SELECT id FROM users WHERE membership_status='active'");
      ctx.gateway.broadcast(members.map(user=>user.id),{op:'event',event_type:'team.settings_changed',data:settings});
      return identityHttp.updateTeamSettings.response.parse(settings);
    },
  });
  app.route({
    ...identityHttp.invitePreview.route,
    handler: request => {
      identity.rateLimit('invite-preview:'+source(request),30,60);
      const input=decodeInput(identityHttp.invitePreview.query,query(request,identityHttp.invitePreview.route));
      const team_name = identity.teamSettings().name;
      let creatorId: string;
      try {
        creatorId = identity.checkInviteCode(input.code);
      } catch (error) {
        if (!(error instanceof IdentityError)) throw error;
        return identityHttp.invitePreview.response.parse({ valid: false, team_name });
      }
      const creator = identity.get("SELECT display_name FROM users WHERE id=?", creatorId);
      const requestedAgent = input.agent?.trim();
      let agent: { agent_id: string; display_name: string; signature?: string; avatar_variant?: number | null } | undefined;
      if (requestedAgent) {
        const candidate = identity.get(
          `SELECT p.agent_id, p.display_name, s.signature, p.avatar_variant, p.owner_id
           FROM agent_profiles p
           LEFT JOIN agent_signatures s ON s.agent_id = p.agent_id AND s.owner_id = p.owner_id
           LEFT JOIN agent_lifecycle l ON l.agent_id = p.agent_id
           LEFT JOIN personal_agent_bindings b ON b.agent_id = p.agent_id
           WHERE p.agent_id = ?
             AND p.is_stale = 0
             AND p.space_id = 'company:default'
             AND COALESCE(p.collaboration_scope, 'team') = 'team'
             AND COALESCE(l.desired, 'enabled') = 'enabled'
             AND b.agent_id IS NULL
             AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id = p.agent_id AND (d.state != 'failed' OR d.purged = 1))
           LIMIT 1`,
          requestedAgent,
        );
        if (candidate?.agent_id && candidate.owner_id) {
          const owner = identity.get(
            `SELECT membership_status FROM users
             WHERE owner_id = ?
               AND username NOT LIKE 'agent:%'
               AND username NOT LIKE 'shadow:%'
               AND username != 'system'
             ORDER BY rowid LIMIT 1`,
            candidate.owner_id,
          );
          if (owner?.membership_status === 'active') {
            const signature = typeof candidate.signature === 'string' && candidate.signature.trim()
              ? candidate.signature.trim()
              : undefined;
            agent = {
              agent_id: String(candidate.agent_id),
              display_name: String(candidate.display_name || candidate.agent_id),
              ...(signature ? { signature } : {}),
              avatar_variant: typeof candidate.avatar_variant === 'number' ? candidate.avatar_variant : null,
            };
          }
        }
      }
      return identityHttp.invitePreview.response.parse({
        valid: true,
        team_name,
        inviter_display_name: creator?.display_name?.trim() || undefined,
        ...(agent ? { agent } : {}),
      });
    },
  });
  app.route({
    ...identityHttp.redeemInvite.route,
    config: {selfManagedAuth:true},
    handler: request => {
      const user=identity.authenticateRequest(request,false);
      identity.rateLimit('redeem-invite:'+user.id,10,60);
      const input=decodeInput(identityHttp.redeemInvite.body,body(request));
      const publishContacts = captureContactChanges(ctx, {memberId: user.id});
      const updated=identity.redeemInvite(user.id,input.code);
      publishContacts();
      broadcastApplications();
      return identityHttp.redeemInvite.response.parse(updated);
    },
  });

  app.route({
    ...identityHttp.members.route,
    handler: async (request) => {
      admin(request);
      const options = identityHttp.members.query.safeParse(query(request, identityHttp.members.route));
      if (!options.success) throw new IdentityError(422, "invalid cursor");
      const cursor = options.data.cursor ?? "";
      const rows = identity.all(
        `SELECT u.id,u.username,u.display_name,u.membership_status,u.is_company_admin,u.avatar_version,(SELECT count(*) FROM nodes n WHERE n.owner_id=u.id AND n.revoked_at IS NULL) AS node_count,(SELECT count(*) FROM agent_profiles a WHERE a.owner_id=u.id AND a.space_id='company:default' AND a.is_stale=0) AS agent_count FROM users u WHERE ${humanUserSql("u")} AND (? IS NULL OR u.membership_status=?) AND u.id>? ORDER BY u.id LIMIT 51`,
        options.data.status ?? null, options.data.status ?? null, cursor,
      );
      return identityHttp.members.response.parse({
        members: rows.slice(0, 50).map((row) => ({
          ...row,
          is_company_admin: Boolean(row.is_company_admin),
          team_role: identity.teamRole(row),
          avatar_version: row.avatar_version ?? null,
        })),
        next_cursor: rows.length > 50 ? rows[49]!.id : null,
      });
    },
  });

  app.route({
    ...identityHttp.createMemberResetLink.route,
    handler: async (request) => {
      const actor = admin(request);
      const { user_id } = params(request);
      return identityHttp.createMemberResetLink.response.parse(
        identity.createPasswordResetLink(user_id, actor.id, effectivePublicOrigin(), { requireCompanyMember: true }),
      );
    },
  });

  app.route({
    ...identityHttp.changeMember.route,
    handler: async (request) => {
      const actor = admin(request), { user_id, action } = params(request);
      const publishContacts = captureContactChanges(ctx, {memberId: user_id});
      const user = identity.transition(actor.id, user_id, action);
      publishContacts();
      if (action === "suspend") {
        ctx.usage?.revoke(user.owner_id);
        await ctx.gateway.closeUser(user_id);
        await ctx.gateway.revokeOwner(user_id);
      }
      broadcastApplications();
      return identityHttp.changeMember.response.parse(user);
    },
  });

  app.route({
    ...identityHttp.invites.route,
    handler: async (request) => {
      admin(request);
      return identityHttp.invites.response.parse({ invites: identity.listInvites(effectivePublicOrigin()) });
    },
  });

  app.route({
    ...identityHttp.createInvite.route,
    handler: async (request, reply) => {
      const actor = admin(request);
      const payload = decodeInput(identityHttp.createInvite.body, body(request));
      reply.code(201);
      return identityHttp.createInvite.response.parse(
        identity.createInvite(
          actor.id,
          { note: payload.note, maxUses: payload.max_uses, expiresInHours: payload.expires_in_hours },
          effectivePublicOrigin(),
        ),
      );
    },
  });

  app.route({
    ...identityHttp.revokeInvite.route,
    handler: async (request) => {
      admin(request);
      const { invite_id } = params(request);
      return identityHttp.revokeInvite.response.parse(identity.revokeInvite(invite_id, effectivePublicOrigin()));
    },
  });

  app.route({
    ...jsonRouteOptions(deviceHttp.start),
    handler: async (request) => {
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
    },
  });
  for (const action of ["inspect", "accept", "decline"] as const)
    app.route({
      ...jsonRouteOptions(deviceHttp[action]),
      handler: async (request) =>
        identity.deviceBrowser(
          action,
          string(body(request), "browser_token", 0, 128),
          identity.authenticateRequest(request).id,
        ),
    });
  app.route({
    ...jsonRouteOptions(deviceHttp["accept-pairing"]),
    handler: async (request) => {
      const payload = body(request);
      return identity.deviceAcceptPairing(
        string(payload, "browser_token", 1, 128),
        string(payload, "pairing_code", 4, 128),
      );
    },
  });
  for (const action of [
    "prove",
    "prepare",
    "commit",
    "recover",
    "recover-device",
    "cancel",
  ] as const)
    app.route({
      ...jsonRouteOptions(deviceHttp[action]),
      handler: async (request) => {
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
      },
    });
}
