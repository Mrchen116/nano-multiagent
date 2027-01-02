import {PaOperations} from './pa-operations.js';
import {observeCredentialTraffic} from "./node-secrets.js";
import { Usage, registerUsage, type UsageOptions } from './usage.js';
import { UsageFacts } from './usage-facts.js';
import {eventRequests} from '@nano/product-contracts/event-sources';
import {chatRequest, USER_STREAM_CLOSE_CODES} from '@nano/product-contracts/im-chat-http';
import {controlHttp} from '@nano/product-contracts/im-control-http';
import {settingsHttp} from '@nano/product-contracts/im-settings-http';
import {workReads} from '@nano/product-contracts/im-work-http';
import { imHttpMaxParamLength, imHttpRoutes, imHttpRequestBody, validateImQuery, type ImHttpRouteTemplate } from '@nano/product-contracts/im-http-routes';
import {trajectoryHttp} from '@nano/product-contracts/im-trajectory-http';
import { mediaHttp } from '@nano/product-contracts/im-media-http';
import { serviceHttp } from '@nano/product-contracts/im-service-http';
import { checkErrorResponse, jsonRouteOptions } from './json-response.js';
import { agentPage as agentPageBootstrap, publicInstall, publicMedia, renderBootstrap } from '@nano/product-contracts/im-bootstrap';
import { classifyOriginSecurity } from '@nano/product-contracts';
import { identityHttp } from '@nano/product-contracts/im-identity-http';
import { registerIntelligentUIResources } from './intelligent-ui-resources.js';
import { buildHtmlPreviewCsp } from './html-preview-bridge.js';
import {registerWorkSyncRoutes,authenticateWorkSync} from './work-sync.js';
import {registerMessageAttemptRoutes} from './message-attempts.js';
import { createWindowsPrivate } from './windows-private.js';
import Fastify from "fastify";
import websocket from "@fastify/websocket";
import { randomBytes, randomUUID } from "node:crypto";
import { isIP } from "node:net";
import { closeSync, existsSync, createReadStream, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve, dirname, join, extname, posix, win32 } from "node:path";
import { PersonalAgents, registerPersonalAgentRoutes } from "./personal-agent.js";
import { ThreadTitleJobs } from "./thread-titles.js";
import { registerOnboardingRoutes } from "./onboarding.js";
import { defaultReleaseDirectory, hasLocalReleaseManifest, installMaterials, registerInstallRoutes, resolveInstallOriginAndOpts } from "./install.js";
import { OfficialReleaseRegistry, type OfficialReleaseRegistryOptions } from "./official-release.js";
import { registerDesktopDownloads } from "./desktop-downloads.js";
import { inspectPublicMedia, registerPublicMedia } from "./public-media.js";
import { registerNodeUpdateRoutes } from './node-updates.js';
import { resolveAuthConfig, type AuthServerConfig } from "./auth-config.js";
import { syncMessageFts } from "./lexical-search.js";
import { createMailer, type Mailer } from "./mailer.js";
import { createArcticOAuthClient, type OAuthClient } from "./oauth.js";
import { openDatabase } from "./db.js";
import { browserSessionCookieName, createIdentity, ownerAccount } from "./identity.js";
import { registerIdentityRoutes } from "./identity-routes.js";
import { closeUserStream, Gateway, registerSockets } from "./gateway.js";
import { registerTrajectorySockets } from './trajectory.js';
import { Messaging, registerMessagingRoutes } from "./messaging.js";
import { registerConversationActions } from "./conversation-actions.js";
import { registerWorkRoutes } from "./work.js";
import { registerAudioTranscriptions } from "./audio-transcriptions.js";
import { registerMediaRoutes } from "./media.js";
import { registerUserAvatarRoutes } from "./user-avatars.js";
import { registerControlRoutes } from "./control-routes.js";
import { ChannelService, registerChannelRoutes } from "./channels.js";
import { EventDeliveryLoop } from "./event-delivery.js";
import { EventSourceService, registerEventSourceRoutes } from "./event-sources.js";
import { EventSourceProposals, registerEventSourceProposalRoutes } from "./event-source-proposals.js";
import { EventSourceServiceCards } from "./event-source-service-cards.js";
import { CredentialRequestsService, registerCredentialRequestRoutes } from "./credential-requests.js";
import { fail, one, all, query, type Row, type ImContext } from "./context.js";
export interface ServerOptions {
  usage?: UsageOptions;
  dbPath?: string;
  publicUrl?: string;
  jwtSecret?: string;
  uploadDir?: string;
  frontendDistDir?: string;
  previousFrontendDistDir?: string;
  frontendDevBaseUrl?: string;
  trajectoryDistDir?: string;
  nodeReleaseDir?: string;
  downloadDir?: string;
  publicMediaDir?: string;
  iosDownloadUrl?: string;
  allowPrivateHttp?: boolean;
  releaseBaseUrl?: string;
  authConfig?: Partial<AuthServerConfig>;
  mailer?: Mailer | null;
  oauthClient?: OAuthClient;
  officialReleaseFallback?: boolean;
  officialReleaseOptions?: OfficialReleaseRegistryOptions;
  soloMode?: boolean;
  soloAllowLan?: boolean;
  soloBootstrapSecret?: string;
}
/** Verify that a resolved static asset path stays strictly inside `rootDir` across POSIX and Windows path separators.
 *
 * Args:
 *   filePath: Resolved candidate asset path.
 *   rootDir: Resolved static asset root directory.
 *   platform: Target OS platform (defaults to `process.platform`).
 * Returns:
 *   True iff `filePath` is a strict descendant file under `rootDir`.
 */
export function isStaticAssetWithinDir(
  filePath: string,
  rootDir: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (platform === "win32") {
    const normFile = win32.resolve(filePath).toLowerCase();
    const normRoot = win32.resolve(rootDir).toLowerCase();
    const prefix = normRoot.endsWith("\\") ? normRoot : `${normRoot}\\`;
    return normFile.startsWith(prefix);
  }
  const normFile = posix.resolve(filePath);
  const normRoot = posix.resolve(rootDir);
  const prefix = normRoot === "/" ? "/" : `${normRoot}/`;
  return normFile.startsWith(prefix);
}

export function isRfc1918Ipv4(hostname: string): boolean {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return false;
  const parts = hostname.split(".");
  if (parts.length !== 4) return false;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d*)$/.test(part)) return false;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return false;
    nums.push(n);
  }
  return (
    nums[0] === 10 ||
    (nums[0] === 172 && nums[1]! >= 16 && nums[1]! <= 31) ||
    (nums[0] === 192 && nums[1] === 168)
  );
}
/** Derive the default local `IM_PUBLIC_URL` from `listenHost` so literal IPv4/IPv6 loopback binds avoid Windows dual-stack `localhost` ambiguity. */
export function defaultLoopbackPublicUrl(listenHost: string, port: number): string {
  if (listenHost === "127.0.0.1") return `http://127.0.0.1:${port}`;
  if (listenHost === "::1" || listenHost === "[::1]") return `http://[::1]:${port}`;
  return `http://localhost:${port}`;
}

function isRegularFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/** Build the exact browser Origin allowlist, pairing same-port loopback aliases when local HTTP is used. */
export function allowedBrowserOrigins(
  publicUrl: string,
  extraOrigins = process.env.IM_BROWSER_ORIGINS ?? "",
): string[] {
  const parsed = new URL(publicUrl);
  const origins = new Set<string>([parsed.origin]);
  if (classifyOriginSecurity(parsed.origin).kind === "loopback_http") {
    const portSuffix = parsed.port ? `:${parsed.port}` : "";
    origins.add(`http://localhost${portSuffix}`);
    origins.add(`http://127.0.0.1${portSuffix}`);
    origins.add(`http://[::1]${portSuffix}`);
  }
  for (const item of extraOrigins
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)) {
    origins.add(item);
  }
  return [...origins];
}
/** Minimal HTTP/upgrade request shape inspected for strict same-Host IP Origin matching. */
export interface BrowserOriginRequest {
  headers: {
    host?: string | string[];
    "x-forwarded-proto"?: string | string[];
  };
  raw?: {
    socket?: {
      encrypted?: boolean;
      remoteAddress?: string;
    };
  };
}

function isIpLiteralHostname(hostname: string): boolean {
  const bare = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  return isIP(bare) !== 0;
}

function requestOriginForHost(request: BrowserOriginRequest): string | null {
  const rawHost = request.headers.host;
  if (
    typeof rawHost !== "string" ||
    !rawHost ||
    rawHost !== rawHost.trim() ||
    /[\x00-\x1f\x7f@/\\?#\s]/.test(rawHost)
  ) {
    return null;
  }
  const peer = request.raw?.socket?.remoteAddress;
  const trustedProxy = process.env.IM_TRUSTED_PROXY;
  const forwardedProto = request.headers["x-forwarded-proto"];
  const forwardedScheme =
    trustedProxy && peer === trustedProxy && typeof forwardedProto === "string"
      ? forwardedProto.split(",", 1)[0]?.trim().toLowerCase()
      : undefined;
  // Derive scheme strictly from TLS socket state or IM_TRUSTED_PROXY-validated X-Forwarded-Proto
  // so enabling Fastify trustProxy in the future cannot bypass this origin boundary.
  const scheme = Boolean(request.raw?.socket?.encrypted) || forwardedScheme === "https" ? "https:" : "http:";
  let parsedHost: URL;
  try {
    parsedHost = new URL(`${scheme}//${rawHost}`);
  } catch {
    return null;
  }
  if (
    parsedHost.username ||
    parsedHost.password ||
    parsedHost.pathname !== "/" ||
    parsedHost.search ||
    parsedHost.hash
  ) {
    return null;
  }
  return parsedHost.origin;
}

function isSameOriginIpRequest(ctx: ImContext, origin: string, request: BrowserOriginRequest): boolean {
  if (process.env.IM_PUBLIC_MODE === "1" || origin !== origin.trim()) return false;
  let publicOrigin: URL;
  let candidate: URL;
  try {
    publicOrigin = new URL(ctx.publicUrl);
    candidate = new URL(origin);
  } catch {
    return false;
  }
  // Only relax for HTTP local/LAN deployments; never weaken an explicit HTTPS publicUrl.
  if (publicOrigin.protocol !== "http:") return false;
  if (
    candidate.origin !== origin ||
    (candidate.protocol !== "http:" && candidate.protocol !== "https:") ||
    candidate.username ||
    candidate.password
  ) {
    return false;
  }
  // Restrict same-Host fallback to IP literals to block DNS rebinding attacks.
  if (!isIpLiteralHostname(candidate.hostname)) return false;
  const hostOrigin = requestOriginForHost(request);
  return hostOrigin !== null && candidate.origin === hostOrigin;
}

/** Evaluate dynamic browser Origin trust, combining static origins, exact Solo policy, and same-Host IP WS access. */
export function isTrustedBrowserOrigin(
  ctx: ImContext,
  origin: string | undefined,
  request?: BrowserOriginRequest,
): boolean {
  if (typeof origin !== "string" || !origin.trim()) return false;
  if (allowedBrowserOrigins(ctx.publicUrl).includes(origin)) return true;
  if (!ctx.soloMode) {
    return request ? isSameOriginIpRequest(ctx, origin, request) : false;
  }
  const policyRow = one(ctx.db, "SELECT allowed_origins_json FROM solo_team_hosting WHERE singleton=1");
  if (typeof policyRow?.allowed_origins_json === "string") {
    try {
      const synced = JSON.parse(policyRow.allowed_origins_json);
      if (Array.isArray(synced) && synced.some((item) => typeof item === "string" && item === origin)) {
        return true;
      }
    } catch {
      // Ignore malformed stored JSON and fail closed.
    }
  }
  const lanAllowed = Boolean(ctx.soloAllowLan || process.env.IM_SOLO_ALLOW_LAN === "1");
  if (!lanAllowed) return false;
  let candidate: URL;
  try {
    candidate = new URL(origin);
  } catch {
    return false;
  }
  if (candidate.origin !== origin || candidate.protocol !== "http:" || candidate.username || candidate.password) {
    return false;
  }
  if (!isRfc1918Ipv4(candidate.hostname)) return false;
  const activePort = ctx.activeListenerPort?.() ?? (new URL(ctx.publicUrl).port || "80");
  return (candidate.port || "80") === activePort;
}
/** Resolve the JWT signing secret, persisting an auto-generated secret beside file-backed SQLite databases. */
export function resolveSecret(dbPath?: string): string {
  const secret = process.env.IM_JWT_SECRET?.trim();
  if (process.env.IM_PUBLIC_MODE === "1") {
    if (!secret || secret.length < 32) {
      throw Error("public mode requires IM_JWT_SECRET with at least 32 characters");
    }
    return secret;
  }
  if (secret) return secret;
  if (!dbPath || dbPath === ":memory:") {
    return randomBytes(32).toString("base64url");
  }
  const dir = dirname(resolve(dbPath));
  const secretPath = join(dir, ".im_jwt_secret");
  try {
    mkdirSync(dir, { recursive: true });
  } catch (err: any) {
    throw Error(`unable to create IM data directory ${dir}: ${err?.message ?? String(err)}`);
  }
  try {
    if (process.platform === "win32") {
      if (!existsSync(secretPath)) createWindowsPrivate(secretPath, "secret");
    } else {
      const generated = randomBytes(32).toString("base64url");
      const fd = openSync(secretPath, "wx", 0o600);
      try {
        writeFileSync(fd, generated + "\n", "utf8");
      } finally {
        closeSync(fd);
      }
      return generated;
    }
  } catch (err: any) {
    if (err?.code !== "EEXIST") {
      throw Error(`unable to persist IM JWT secret at ${secretPath}: ${err?.message ?? String(err)}`);
    }
  }
  let existing: string;
  try {
    existing = readFileSync(secretPath, "utf8").trim();
  } catch (err: any) {
    throw Error(`unable to read persisted IM JWT secret at ${secretPath}: ${err?.message ?? String(err)}`);
  }
  if (existing.length < 32) {
    throw Error(`persisted IM JWT secret at ${secretPath} is empty or shorter than 32 characters`);
  }
  return existing;
}
/** Build the standalone center. No Agent runtime or Python process is loaded. */
export async function createServer(options: ServerOptions = {}) {
  const publicUrl = options.publicUrl ?? process.env.IM_PUBLIC_URL;
  let parsed: URL;
  try {
    parsed = new URL(publicUrl!);
  } catch {
    throw Error("IM_PUBLIC_URL is required and must be an HTTP(S) absolute URL");
  }
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  )
    throw Error("invalid IM_PUBLIC_URL");
  if (
    process.env.IM_PUBLIC_MODE === "1" &&
    process.env.WEB_CONCURRENCY &&
    process.env.WEB_CONCURRENCY !== "1"
  )
    throw Error("public mode supports exactly one IM worker");
  const soloMode = options.soloMode ?? (process.env.IM_SOLO_MODE === "1");
  const soloAllowLan = options.soloAllowLan ?? (process.env.IM_SOLO_ALLOW_LAN === "1");
  const soloBootstrapSecret = (options.soloBootstrapSecret ?? process.env.IM_SOLO_BOOTSTRAP_SECRET ?? "").trim();
  if (soloMode) {
    if (process.env.IM_PUBLIC_MODE === "1") {
      throw Error("IM_SOLO_MODE cannot be combined with IM_PUBLIC_MODE=1");
    }
    if (classifyOriginSecurity(parsed.origin).kind !== "loopback_http") {
      throw Error("IM_SOLO_MODE requires a loopback HTTP IM_PUBLIC_URL");
    }
    if (!/^[0-9a-fA-F]{64,}$/.test(soloBootstrapSecret)) {
      throw Error("IM_SOLO_MODE requires IM_SOLO_BOOTSTRAP_SECRET with at least 64 hex characters");
    }
  }
  const rawDbPath = options.dbPath ?? process.env.IM_DB_PATH ?? "data/im_service.sqlite3",
    dbPath = rawDbPath === ":memory:" ? ":memory:" : resolve(rawDbPath),
    uploadDir = resolve(
      options.uploadDir ??
        process.env.IM_UPLOAD_DIR ??
        (dbPath === ":memory:" ? "data/uploads" : join(dirname(dbPath), "uploads")),
    ),
    secret = options.jwtSecret ?? resolveSecret(dbPath);
  const authConfig = resolveAuthConfig(
    process.env,
    soloMode ? { ...options.authConfig, registrationMode: "closed" } : options.authConfig,
  );
  mkdirSync(uploadDir, { recursive: true });
  const db = openDatabase(dbPath, { soloMode, registrationMode: soloMode ? "closed" : options.authConfig?.registrationMode });
  const app = Fastify({
    logger: false,
    routerOptions: { maxParamLength: imHttpMaxParamLength },
    bodyLimit: 2 * 1024 * 1024,
    // Media routes stream up to 25 MiB with a 60s body timeout; keep Fastify above that window.
    requestTimeout: 65000,
    // A received request may wait through multiple bounded node RPCs. Destroying
    // its socket early turns a recoverable configuration receipt into a proxy 502.
    connectionTimeout: 0,
    // Stay strictly above cloudflared's 90s default origin keep-alive pool so the
    // reverse proxy closes idle loopback sockets first and never hits RST/502 on POST.
    keepAliveTimeout: 95000,
    trustProxy: false,
  });
  // Node requires headersTimeout > keepAliveTimeout to avoid cutting off reused connections.
  app.server.headersTimeout = 100000;
  const allowPrivateHttp = options.allowPrivateHttp ?? (process.env.IM_ALLOW_PRIVATE_HTTP === "1");
  const releaseBaseUrl = options.releaseBaseUrl ?? process.env.IM_RELEASE_BASE_URL?.trim();
  const explicitLocalRelease = Boolean(
    options.nodeReleaseDir ||
      process.env.IM_NODE_RELEASE_DIR?.trim() ||
      releaseBaseUrl,
  );
  const officialFallbackEnabled =
    options.officialReleaseFallback ??
    (!explicitLocalRelease &&
      process.env.IM_OFFICIAL_RELEASE_FALLBACK !== "0" &&
      !process.env.VITEST);
  const officialReleases = officialFallbackEnabled
    ? new OfficialReleaseRegistry(options.officialReleaseOptions)
    : undefined;
  officialReleases?.warmUp();
  const mailer = options.mailer !== undefined ? options.mailer : createMailer(authConfig);
  const oauthClient = options.oauthClient ?? createArcticOAuthClient(publicUrl!, authConfig);
  const ctx = {
    db,
    dbPath,
    uploadDir,
    publicUrl: publicUrl!,
    jwtSecret: secret,
    authConfig,
    mailer,
    oauthClient,
    allowPrivateHttp,
    releaseBaseUrl,
    officialReleases,
    soloMode,
    soloAllowLan,
    soloBootstrapSecret: soloMode ? soloBootstrapSecret : undefined,
    activeListenerPort: () => {
      const addr = app.server?.address();
      if (addr && typeof addr === "object" && addr.port) return String(addr.port);
      return parsed.port || (parsed.protocol === "https:" ? "443" : "80");
    },
    identity: createIdentity(
      db,
      secret,
      messages => { ctx.messaging.publishMessages(messages, {deferDelivery:true}); },
      { soloMode, queueTaskNotice: message => ctx.messaging.queueTaskNotice(message) },
    ),
  } as ImContext;
  const usageOptions: UsageOptions = options.usage ?? {
    receiverUrl: process.env.IM_USAGE_RECEIVER_URL, channel: process.env.IM_USAGE_CHANNEL,
    token: process.env.IM_USAGE_TOKEN, acceptToken: process.env.IM_USAGE_ACCEPT_TOKEN,
    allowPrivateHttp: process.env.IM_USAGE_ALLOW_PRIVATE_HTTP === '1',
  };
  const usageDbPath = dbPath === ':memory:' ? ':memory:' : `${dbPath}.usage.sqlite`;
  const usageSourcePath = dbPath === ':memory:' ? undefined : dbPath;
  ctx.usage = new Usage({...usageOptions,mode:soloMode?'personal':'team'}, usageDbPath, owner => ownerAccount(db,owner)?.membership_status === 'active',
    () => {
      const id=ctx.identity.soloOwnerId();
      if(!id)return;
      const user=db.prepare('SELECT owner_id FROM users WHERE id=? AND membership_status=\'active\'').get(id);
      return user?String(user.owner_id):undefined;
    },usageSourcePath);
  ctx.usageFacts = new UsageFacts(ctx);
  registerUsage(app, ctx, ctx.usage);
  app.addHook('onClose', async () => { await ctx.usage?.close(); });
  ctx.messaging = new Messaging(ctx);
  ctx.gateway = new Gateway(ctx);
  ctx.messaging.delivery.start();
  ctx.personal = new PersonalAgents(ctx);
  new PaOperations(ctx.personal).recoverInterrupted();
  ctx.threadTitles = new ThreadTitleJobs(ctx);
  app.decorate("im", ctx);
  // Preserve the shutdown reason before the WebSocket plugin closes its clients.
  app.addHook("preClose", async () => {
    ctx.gateway.shutdown();
  });
  const wsProtocol = parsed.protocol === "https:" ? "wss" : "ws";
  // CSP Level 3 host-source rejects bracketed IPv6 literals (e.g. [::1]); 'self' covers same-origin IPv6 WS.
  const addCspConnectHost = (hosts: Set<string>, protocol: "ws" | "wss", host: string) => { if (!host.startsWith("[")) hosts.add(`${protocol}://${host}`); };
  const connectHosts = new Set<string>(); addCspConnectHost(connectHosts, wsProtocol, parsed.host);
  if (classifyOriginSecurity(parsed.origin).kind === "loopback_http") {
    const portSuffix = parsed.port ? `:${parsed.port}` : "";
    connectHosts.add(`ws://localhost${portSuffix}`); connectHosts.add(`ws://127.0.0.1${portSuffix}`);
  }
  const publicIdentity = new Set<string>([
    identityHttp.lanIdentity.route.url,
    identityHttp.config.route.url,
    identityHttp.invitePreview.route.url,
    identityHttp.sendEmailCode.route.url,
    identityHttp.setup.route.url,
    identityHttp.pairRedeem.route.url,
    identityHttp.register.route.url,
    identityHttp.login.route.url,
    identityHttp.confirmPasswordReset.route.url,
    identityHttp.inspectResetLink.route.url,
    identityHttp.confirmResetLink.route.url,
    identityHttp.oauthExchange.route.url,
    identityHttp.refresh.route.url,
    identityHttp.logout.route.url,
    identityHttp.me.route.url,
    "/im/v1/public/install",
  ]);
  const isPublicAuthPath = (path: string) =>
    publicIdentity.has(path) || /^\/im\/v1\/auth\/oauth\/(google|github)\/(start|callback)$/.test(path);
  app.addHook("preHandler", async (req, reply) => {
    if (req.method === "OPTIONS") return reply.code(204).send();
    const path = req.url.split("?")[0]!;
    if (
      req.is404 &&
      (path === identityHttp.soloBootstrap.route.url || path === identityHttp.soloAccessPolicy.route.url)
    ) {
      return;
    }
    if (
      path.startsWith("/im/v1/") &&
      !isPublicAuthPath(path) &&
      path !== '/im/v1/node-update/report' &&
      !path.startsWith("/im/v1/device-binding/")
    ) {
      const cfg = req.routeOptions.config as { workSync?: boolean; selfManagedAuth?: boolean };
      if (!cfg.selfManagedAuth) cfg.workSync === true ? authenticateWorkSync(ctx, req) : ctx.messaging.principal(req);
    }
    const template = req.routeOptions.url;
    if (template && Object.hasOwn(imHttpRoutes, template)) {
      validateImQuery(req.method, template, req.query as Record<string,unknown>);
      const mode = imHttpRequestBody(req.method, template as ImHttpRouteTemplate);
      const media = req.headers['content-type']?.split(';',1)[0]?.trim().toLowerCase();
      if (mode === 'json') {
        if (media !== 'application/json') return reply.code(415).send({detail:'application/json body required'});
        if (req.body === undefined) return reply.code(400).send({detail:'JSON body required'});
      }
      if (mode === 'none' && req.body !== undefined) return reply.code(400).send({detail:'operation accepts no body'});
    }
  });
  app.addHook("onSend", async (req, reply, payload) => {
    checkErrorResponse(req,reply,payload);
    const reqPath = req.url.split('?')[0]!;
    const viewerAsset = reqPath.startsWith('/trajectory/');
    const artifactSandbox = reqPath === '/artifact-sandbox.html';
    const htmlPreview = req.routeOptions.url === mediaHttp.htmlPreview.url;
    const videoStream = req.routeOptions.url === mediaHttp.videoStream.url;
    reply
      .header("X-Frame-Options", viewerAsset || htmlPreview || artifactSandbox ? "SAMEORIGIN" : "DENY")
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", htmlPreview || videoStream || artifactSandbox ? "no-referrer" : "strict-origin-when-cross-origin");
    if (parsed.protocol === "https:") reply.header("Strict-Transport-Security", "max-age=86400");
    if (isTrustedBrowserOrigin(ctx, req.headers.origin))
      reply
        .header("Access-Control-Allow-Origin", req.headers.origin!)
        .header("Access-Control-Allow-Credentials", "true")
        .header(
          "Access-Control-Allow-Headers",
          "Authorization,Content-Type,Idempotency-Key,X-IM-Session,Range,If-Range",
        )
        .header("Access-Control-Expose-Headers", "Accept-Ranges,Content-Range,Content-Length")
        .header("Access-Control-Allow-Methods", "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS");
    const path = req.url.split("?")[0]!;
    if (viewerAsset) reply.header('Access-Control-Allow-Origin', '*').removeHeader('Access-Control-Allow-Credentials');
    if (path.startsWith("/im/v1/auth/") || path.startsWith("/im/v1/usage/")) reply.header("Cache-Control", "no-store");
    if (htmlPreview || videoStream) reply.header("Cache-Control", "private, no-store");
    if (artifactSandbox) {
      reply
        .header("Cache-Control", "no-store")
        .header("Content-Security-Policy", buildHtmlPreviewCsp());
    }
    if (videoStream && !reply.getHeader("content-security-policy")) {
      reply.header("Content-Security-Policy", "default-src 'none'; sandbox");
    }
    if (String(reply.getHeader("content-type")).startsWith("text/html") && !reply.getHeader("content-security-policy")) {
      const dynamicConnectHosts = new Set<string>(connectHosts);
      if (ctx.soloMode) {
        const policyRow = one(db, "SELECT allowed_origins_json FROM solo_team_hosting WHERE singleton=1");
        if (typeof policyRow?.allowed_origins_json === "string") {
          try {
            const synced = JSON.parse(policyRow.allowed_origins_json);
            if (Array.isArray(synced)) {
              for (const item of synced) {
                if (typeof item === "string") {
                  try {
                    const u = new URL(item);
                    addCspConnectHost(dynamicConnectHosts, u.protocol === "https:" ? "wss" : "ws", u.host);
                  } catch { /* ignore */ }
                }
              }
            }
          } catch { /* ignore */ }
        }
        if (typeof req.headers.host === "string" && isTrustedBrowserOrigin(ctx, `http://${req.headers.host}`)) {
          addCspConnectHost(dynamicConnectHosts, "ws", req.headers.host);
        }
      }
      reply.header(
        "Content-Security-Policy",
        `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob:; frame-src 'self' blob:; connect-src 'self' ${[...dynamicConnectHosts].join(" ")}; object-src 'none'; base-uri 'self'; frame-ancestors ${viewerAsset ? "'self'" : "'none'"}; form-action 'self'`,
      );
    }
    if (
      reply.statusCode < 400 &&
      req.method !== "OPTIONS" &&
      path.startsWith("/im/v1/") &&
      !isPublicAuthPath(path) &&
      path !== '/im/v1/node-update/report' &&
      !path.startsWith("/im/v1/device-binding/")
    ) {
      const cfg = req.routeOptions.config as { workSync?: boolean; selfManagedAuth?: boolean };
      if (!cfg.selfManagedAuth) cfg.workSync === true ? authenticateWorkSync(ctx, req) : ctx.messaging.principal(req);
    }
    return payload;
  });
  observeCredentialTraffic(app);
  app.setErrorHandler((error, req, reply) => {
    const e = error as any;
    const status = e.statusCode ?? 500;
    if (status >= 500) {
      const safePath = req.url.split("?")[0] ?? req.url;
      process.stderr.write(
        `[im-server] ${req.method} ${safePath} -> ${status}: ${e?.stack ?? e?.message ?? String(error)}\n`,
      );
    }
    if (e.retry_after) reply.header("Retry-After", String(e.retry_after));
    if (status === 401) reply.header("WWW-Authenticate", "Bearer");
    reply.code(status).send({
      detail: e.detail ?? (status < 500 ? e.message : "internal server error"),
      ...(e.retry_after ? { retry_after: e.retry_after } : {}),
    });
  });
  // Compression is negotiated only for the dedicated history sockets. Device
  // ACKs and user events keep their existing transport and CPU cost.
  app.addHook('onRequest', async request => {
    if (request.headers.upgrade?.toLowerCase() === 'websocket'
      && request.routeOptions.url !== '/im/ws/agent-trajectory'
      && request.routeOptions.url !== '/im/ws/node-trajectory') {
      delete request.raw.headers['sec-websocket-extensions'];
    }
  });
  await app.register(websocket, { options: {
    maxPayload: 2 * 1024 * 1024,
    perMessageDeflate: {
      serverNoContextTakeover: true, clientNoContextTakeover: true,
      threshold: 1024, concurrencyLimit: 4, zlibDeflateOptions: { level: 3 },
    },
  } });
  const releaseDirectory = options.nodeReleaseDir ?? process.env.IM_NODE_RELEASE_DIR ?? defaultReleaseDirectory;
  const iosDownloadUrl = options.iosDownloadUrl ?? process.env.IM_IOS_DOWNLOAD_URL;
  const downloadDir = options.downloadDir ?? process.env.IM_DOWNLOAD_DIR?.trim();
  const publicMediaDir = options.publicMediaDir ?? process.env.IM_PUBLIC_MEDIA_DIR?.trim();
  if (downloadDir || usageOptions.acceptToken) registerDesktopDownloads(app, downloadDir, (version, platform) => ctx.usage?.download(version, platform), !!usageOptions.acceptToken);
  registerPublicMedia(app, publicMediaDir);
  registerInstallRoutes(app, ctx, releaseDirectory, iosDownloadUrl);
  registerNodeUpdateRoutes(app, ctx, releaseDirectory);
  registerOnboardingRoutes(app, ctx, releaseDirectory, iosDownloadUrl);
  registerIdentityRoutes(app, ctx);
  registerMessagingRoutes(app, ctx);
  registerMessageAttemptRoutes(app,ctx);
  registerWorkSyncRoutes(app,ctx);
  registerConversationActions(app, ctx);
  registerControlRoutes(app, ctx);
  registerPersonalAgentRoutes(app, ctx);
  registerWorkRoutes(app, ctx);
  await registerIntelligentUIResources(app, ctx);
  registerAudioTranscriptions(app, ctx);
  await registerMediaRoutes(app, ctx);
  await registerUserAvatarRoutes(app, ctx);
  registerSockets(app, ctx);
  registerTrajectorySockets(app, ctx);
  app.route({ ...jsonRouteOptions(serviceHttp.gateway), handler: (req) => {
    const p = ctx.gateway.authenticate(
      (req.headers.authorization ?? "").replace(/^Bearer\s+/i, ""),
    );
    if (!p) fail(401, "gateway credential required");
    return {
      owner_id: p.owner_id,
      node_id: p.node_id,
      node_epoch: p.node_epoch,
      agents: all(
        db,
        "SELECT agent_id FROM agent_profiles WHERE node_id=? AND owner_id=? AND is_stale=0",
        p.node_id,
        p.owner_id,
      ).map((a) => a.agent_id),
    };
  } });
  const channels = new ChannelService(db, ctx);
  ctx.gateway.channelInitialize = (node) => {
    if (!one(db, "SELECT 1 FROM node_credential_keys WHERE node_id=?", node)) return;
    const init = channels.initialize(node);
    ctx.gateway.send(
      node,
      init.manifest
        ? {
            type: "channel.reconcile",
            payload: { ...init.manifest, request_id: randomUUID() },
          }
        : {
            type: "channels.bootstrap.request",
            payload: {
              request_id: randomUUID(),
              node_id: node,
              owner_id: one(db, "SELECT owner_id FROM nodes WHERE node_id=?", node)?.owner_id,
            },
          },
    );
  };
  ctx.gateway.channelHandler = (type, p) => {
    if (type === "channels.bootstrap") {
      const result = channels.bootstrap(p.node_id, p.items);
      return {
        type: "channels.bootstrap.result",
        payload: {
          request_id: p.request_id,
          outcome: result.state,
          manifest: { ...result.manifest, request_id: randomUUID() },
        },
      };
    }
    if (type === "channel.status") {
      const result = channels.recordStatus(p);
      if (result.outcome === "accepted")
        ctx.gateway.broadcast([result.owner_id], {
          op: "event",
          event_type: "agent.channel.status_changed",
          data: { agent_id: result.agent_id, channel_id: result.channel_id },
        });
      return {
        type: "channel.status.result",
        payload: { request_id: p.request_id, outcome: result.outcome },
      };
    }
    if (type === "channel.runtime_metadata")
      return {
        type: "channel.runtime_metadata.result",
        payload: {
          request_id: p.request_id,
          outcome: channels.recordProviderMetadata(p),
        },
      };
    if (type === "channel.reconcile.result") {
      const result = channels.recordReconcile(p);
      return {
        type: "channels.reconcile.result.ack",
        payload: {
          request_id: p.request_id,
          manifest_revision: p.manifest_revision,
          ...result,
        },
      };
    }
    fail(400, "unsupported channel message");
  };
  const eventDeliveries = new EventDeliveryLoop(ctx);
  const eventSources = ctx.eventSources = new EventSourceService(ctx, eventDeliveries);
  const eventSourceProposals = new EventSourceProposals(ctx, eventSources);
  const eventSourceServiceCards = new EventSourceServiceCards(ctx);
  const credentialRequests = new CredentialRequestsService(ctx);
  ctx.credentialRequests = credentialRequests;
  registerCredentialRequestRoutes(app, ctx, credentialRequests);
  registerEventSourceRoutes(app, ctx, eventSources);
  registerEventSourceProposalRoutes(app, ctx, eventSourceProposals);
  ctx.gateway.eventSourceInitialize = (nodeId) => {
    eventSources.initializeNode(nodeId);
  };
  ctx.gateway.eventSourceHandler = (conn, type, p) => {
    if (type === "event_source.reconcile.result") {
      const result = eventSources.recordReconcile(conn.node_id, eventRequests[type].parse(p));
      return {
        type: "event_source.reconcile.result.ack",
        payload: { request_id: p.request_id, ...result },
      };
    }
    if (type === "event_source.status") {
      const result = eventSources.recordStatus(conn.node_id, eventRequests[type].parse(p));
      return {
        type: "event_source.status.result",
        payload: { request_id: p.request_id, ...result },
      };
    }
    if (type === "event.delivery.ack") {
      const result = eventDeliveries.handleAck(conn.node_id, eventRequests[type].parse(p));
      return {
        type: "event.delivery.ack.result",
        payload: { request_id: p.request_id, ...result },
      };
    }
    if (type === "event.recent_report") {
      const result = eventSources.recordRecent(conn.node_id, eventRequests[type].parse(p));
      return {
        type: "event.recent_report.result",
        payload: { request_id: p.request_id, ...result },
      };
    }
    if (type === "event_source.proposal.create") {
      const result = eventSourceProposals.create(conn, eventRequests[type].parse(p));
      return {
        type: "event_source.proposal.create.result",
        payload: { request_id: p.request_id, ...result },
      };
    }
    if (type === "event_source.service_card.upsert") {
      const result = eventSourceServiceCards.upsert(conn, eventRequests[type].parse(p));
      return {
        type: "event_source.service_card.upsert.result",
        payload: { request_id: p.request_id, ...result },
      };
    }
    fail(400, "unsupported event source message");
  };
  eventDeliveries.start();

  app.route({ ...jsonRouteOptions(serviceHttp.health), handler: () => ({status:"ok"}) });
  app.route({ ...jsonRouteOptions(serviceHttp.healthz), handler: () => ({status:"ok"}) });
  app.options("/*", (_req, reply) => reply.code(204).send());
  const dist = resolve(
      options.frontendDistDir ?? process.env.IM_FRONTEND_DIST_DIR ?? "src/IM/frontend/dist",
    ),
    dev =
      options.frontendDevBaseUrl ?? process.env.IM_FRONTEND_DEV_BASE_URL ?? "http://127.0.0.1:4173";
  const previousDist = options.previousFrontendDistDir ?? process.env.IM_PREVIOUS_FRONTEND_DIST_DIR;
  const immutableAsset = /^\/assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:m?js|css|woff2?|ttf|svg|png|webp|jpe?g)$/;
  const mime: Row = {
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".css": "text/css",
    ".html": "text/html",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".vtt": "text/vtt",
    ".json": "application/json",
    ".webmanifest": "application/manifest+json",
    ".woff2": "font/woff2",
  };
  const trajectoryDist = resolve(options.trajectoryDistDir ?? process.env.IM_TRAJECTORY_DIST_DIR ?? 'packages/dsh-trajectory-viewer/dist');
  let trajectoryRevision: string | undefined;
  try { trajectoryRevision = JSON.parse(readFileSync(join(trajectoryDist, 'manifest.json'), 'utf8')).rev; } catch { /* viewer may not be installed */ }
  app.get(trajectoryHttp.assets.route.url, (req, reply) => {
    const relative = (req.params as { '*': string })['*'] || 'index.html';
    const file = resolve(trajectoryDist, relative);
    if (!isStaticAssetWithinDir(file, trajectoryDist) || !isRegularFile(file) || !extname(file)) return reply.code(404).send({ detail: 'viewer asset not found' });
    // Published DSH client bundles carry their package revision in the URL.
    // The viewer shell and our own unversioned modules must always revalidate.
    const rev = query(req, trajectoryHttp.assets.route).rev;
    if (relative.startsWith('plugins/@deepseek-ai/') && typeof rev === 'string') {
      if (rev !== trajectoryRevision) return reply.code(404).send({detail: 'viewer version unavailable'});
      reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (/^chunk-[A-Z0-9]+\.js$/.test(relative)) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    else reply.header('Cache-Control', 'no-cache');
    return reply.type(mime[extname(file)] ?? 'application/octet-stream').send(createReadStream(file));
  });
  app.setNotFoundHandler(async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (req.method !== "GET" || path.startsWith("/im/"))
      return reply.code(404).send({ detail: "not found" });
    // An open tab may request a lazy chunk after the entrypoint has been replaced.
    const currentFile = resolve(dist, "." + path);
    const root = previousDist && immutableAsset.test(path) && !isRegularFile(currentFile) ? resolve(previousDist) : dist;
    const file = resolve(root, "." + path);
    if (isStaticAssetWithinDir(file, root) && isRegularFile(file) && extname(file)) {
      // The HTML entrypoint must not retain a bundle with obsolete config semantics.
      if (extname(file) === ".html") reply.header("Cache-Control", "no-store");
      else if (/^\/assets\/[^/]+-[A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(path))
        reply.header("Cache-Control", "public, max-age=31536000, immutable");
      return reply
        .type(mime[extname(file)] ?? "application/octet-stream")
        .send(createReadStream(file));
    }
    if (
      path === "/" || path === "/about" ||
      /^\/(blog|chat|image-viewer|tasks|people|settings|bind\/confirm|setup|login|register|join|forgot-password|reset-password|auth\/oauth\/complete|membership|onboarding|me|pair)(\/|$)/.test(path)
    ) {
      const index = join(dist, "index.html");
      if (existsSync(index)) {
        if (path === "/" && ctx.identity.isSetupRequired()) {
          return reply.header("Cache-Control", "no-store").redirect("/setup", 302);
        }
        reply.header('Cache-Control','private, no-store').header('Vary','Cookie');
        const { origin: installOrigin, options: installOpts } = resolveInstallOriginAndOpts(ctx, {
          trackDownloads: !!usageOptions.acceptToken,
        });
        if ((path === "/" || path === "/about") && ctx.officialReleases && !hasLocalReleaseManifest(releaseDirectory, installOpts)) {
          await ctx.officialReleases.waitInitial(1_500);
        }
        const publicInstallScript = renderBootstrap(publicInstall, installMaterials(installOrigin, releaseDirectory, iosDownloadUrl, installOpts));
        const publicMediaScript = renderBootstrap(publicMedia, await inspectPublicMedia(publicMediaDir));
        const sharedScripts = `${publicInstallScript}${publicMediaScript}`;
        const agentPage = /^\/settings\/agents\/([^/]+)$/.exec(path);
        const directoryEntry = path === '/' || path === '/chat' || path.startsWith('/chat/')
          || path === '/settings/agents' || path === '/settings/agents/new';
        const cookiePrefix = `${browserSessionCookieName(publicUrl!)}=`;
        const cookie = req.headers.cookie?.split(';').map(value=>value.trim()).find(value=>value.startsWith(cookiePrefix))?.slice(cookiePrefix.length);
        if ((agentPage || directoryEntry) && cookie) {
          try {
            const session = ctx.identity.browserSession(cookie);
            const data: Row = {};
            const auth = {authorization:`Bearer ${session.access_token}`};
            async function loadRead<T>(op:{path:string;decode(value:unknown):T}):Promise<T | undefined> {
              const response = await app.inject({url:op.path,headers:auth});
              if (response.statusCode !== 200) return;
              const value = op.decode(response.json());
              data[op.path] = value;
              return value;
            }
            if (directoryEntry) {
              await loadRead(controlHttp.creationNodes.request());
            } else if (agentPage) {
              const agentId = decodeURIComponent(agentPage[1]!);
              const search = new URL(req.url, publicUrl).searchParams;
              const work = workReads.view(agentId,{view:'summary',catalog:'separate'});
              const messageId = search.get('message_id');
              const focus = messageId ? workReads.focus(agentId,messageId,true) : undefined;
              // Only authorized, saved reads belong in HTML; node inspection stays asynchronous.
              await Promise.all([
                loadRead(chatRequest('listContacts',{query:{q:'',kind:'agent'}})),
                loadRead(controlHttp.settings.request(agentId,true)),
                loadRead(settingsHttp.lifecycle.request({params:{agent_id:agentId}})),
                ...(search.get('view') === 'work' ? [loadRead(work), ...(focus ? [loadRead(focus)] : [])] : []),
              ]);
              const selected = search.get('execution') || (focus && data[focus.path]?.focus?.turn?.session_id) || data[work.path]?.main_session_id;
              if (search.get('work_view') === 'trajectory' && typeof selected === 'string' && data[work.path]) {
                const op = trajectoryHttp.prepare.request({params:{agent_id:agentId},body:{session_id:selected}});
                const response = await app.inject({method:trajectoryHttp.prepare.route.method,url:op.path,payload:op.init.body as string,
                  headers:{...auth,'content-type':'application/json'}});
                if (response.statusCode === 200) data[`${op.path}?session_id=${encodeURIComponent(selected)}`] = op.decode(response.json());
              }
            }
            ctx.identity.browserSession(cookie);
            const bootstrap = renderBootstrap(agentPageBootstrap, { session, data });
            return reply.type('text/html').send(readFileSync(index,'utf8').replace('<div id="root">',`${sharedScripts}${bootstrap}<div id="root">`));
          } catch { /* Invalidated browser sessions use the normal login flow. */ }
        }
        return reply.type('text/html').send(readFileSync(index,'utf8').replace('<div id="root">',`${sharedScripts}<div id="root">`));
      }
      return reply.redirect(dev.replace(/\/$/, "") + req.url);
    }
    return reply.code(404).send({ detail: "not found" });
  });
  const watchdog = setInterval(
    () => {
      const cutoff = new Date(
        Date.now() - Number(process.env.IM_RELAY_WATCHDOG_TIMEOUT_SECONDS ?? 120) * 1000,
      ).toISOString();
      for (const m of all(
        db,
        "SELECT m.id,m.conversation_id,m.permission_request_json FROM messages m WHERE m.delivery_status='running' AND COALESCE((SELECT created_at FROM conversation_events e WHERE e.message_id=m.id ORDER BY created_at DESC LIMIT 1),m.created_at)<?",
        cutoff,
      )) {
        const detail = `relay idle for ${process.env.IM_RELAY_WATCHDOG_TIMEOUT_SECONDS ?? 120}s with no new event`;
        let nextPermissionsJson: string | null = m.permission_request_json ?? null;
        if (typeof m.permission_request_json === "string") {
          try {
            const parsedPermissions = JSON.parse(m.permission_request_json);
            if (Array.isArray(parsedPermissions)) {
              nextPermissionsJson = JSON.stringify(
                parsedPermissions.map((permission: Row) =>
                  permission && ["pending", "submitted"].includes(permission.status)
                    ? { ...permission, status: "invalidated", reason: "relay_watchdog_timeout" }
                    : permission,
                ),
              );
            }
          } catch {
            // Preserve malformed legacy JSON untouched while still failing the stalled reply.
          }
        }
        db.prepare(
          "UPDATE messages SET delivery_status='failed',awaiting_permission_at=NULL,permission_request_json=?,content=CASE WHEN content='' THEN ? ELSE content||char(10)||char(10)||? END WHERE id=?",
        ).run(nextPermissionsJson, detail, detail, m.id);
        syncMessageFts(db, m.id);
        ctx.messaging.event(
          m.conversation_id,
          m.id,
          "relay.failed",
          {
            progress_state: "failed",
            semantic: "relay_watchdog_timeout",
            detail,
            reason: "stalled",
          },
          "failed",
        );
      }
      ctx.messaging.workerPermissions.expire();
      eventSourceProposals.expire();
      credentialRequests.expire();
      channels.pruneAppliedRemovals();
      ctx.threadTitles?.sweepDueRetries();
    },
    Number(process.env.IM_RELAY_WATCHDOG_INTERVAL_SECONDS ?? 30) * 1000,
  );
  watchdog.unref();
  const guard = setInterval(() => {
    ctx.updates?.sweep();
    ctx.gateway.trajectory.check();
    for (const c of ctx.gateway.nodes.values()) {
      if (Date.now() - c.lastSeen > 90000) {
        ctx.gateway.disconnect(c, "heartbeat_timeout");
        c.socket.close(1012, "heartbeat_timeout");
      }
    }
    const nowMs = Date.now();
    for (const b of ctx.gateway.browsers) {
      if (!ctx.gateway.browserValid(b)) {
        closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.policyViolation);
        continue;
      }
      const idleMs = nowMs - b.lastSeen;
      if (idleMs > 90_000) {
        ctx.gateway.browsers.delete(b);
        if (typeof b.socket.terminate === "function") b.socket.terminate();
        else closeUserStream(b.socket, USER_STREAM_CLOSE_CODES.goingAway);
      } else if (idleMs > 45_000 && typeof b.socket.ping === "function") {
        try {
          b.socket.ping();
        } catch {
          // Ignore sockets already transitioning to closed.
        }
      }
    }
  }, 5000);
  guard.unref();
  app.addHook("onClose", async () => {
    clearInterval(guard);
    clearInterval(watchdog);
    officialReleases?.close();
    eventDeliveries.stop();
    db.close();
  });
  await app.ready();
  return Object.assign(app, { im: ctx });
}
