import type { ImHttpErrorDetail } from "@nano/product-contracts/im-http-error";
import { readImQuery, type ImHttpMethod, type ImHttpRouteTemplate } from '@nano/product-contracts/im-http-routes';
import { isIP } from "node:net";
import { randomInt } from "node:crypto";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import type { FastifyRequest } from "fastify";
import type { Identity } from "./identity.js";
import type { Gateway } from "./gateway.js";
import type { Messaging } from "./messaging.js";
import type { NodeUpdates } from './node-updates.js';
import type { AuthServerConfig } from './auth-config.js';
import type { Mailer } from './mailer.js';
import type { OAuthClient } from './oauth.js';
export type Row = Record<string, any>;
export interface ImContext {
  usage?: import('./usage.js').Usage;
  usageFacts?: import('./usage-facts.js').UsageFacts;
  db: DatabaseSync;
  dbPath: string;
  publicUrl: string;
  jwtSecret: string;
  uploadDir: string;
  authConfig: AuthServerConfig;
  mailer: Mailer | null;
  oauthClient: OAuthClient;
  identity: Identity;
  gateway: Gateway;
  messaging: Messaging;
  updates?: NodeUpdates;
  pendingWechat?: (owner: string, agent: string) => boolean;
  eventSources?: import('./event-sources.js').EventSourceService;
  personal?: import("./personal-agent.js").PersonalAgents;
  threadTitles?: import("./thread-titles.js").ThreadTitleJobs;
  credentialRequests?: import("./credential-requests.js").CredentialRequestsService;
  allowPrivateHttp?: boolean;
  releaseBaseUrl?: string;
  officialReleases?: import("./official-release.js").OfficialReleaseRegistry;
  soloMode?: boolean;
  soloAllowLan?: boolean;
  soloBootstrapSecret?: string;
  activeListenerPort?: () => string;
  /** Optional clock override injected exclusively by offline EvaluationChat harnesses. */
  now?: () => number;
}
export function fail(statusCode: number, detail: ImHttpErrorDetail): never {
  throw Object.assign(
    new Error(typeof detail === "string" ? detail : String(detail.message ?? detail.code)),
    { statusCode, detail },
  );
}
/** Only the configured direct proxy may supply a single Cloudflare client IP. */
export function rateLimitSource(request: FastifyRequest): string {
  const peer = request.raw.socket.remoteAddress ?? request.ip;
  const forwarded = request.headers["cf-connecting-ip"];
  return process.env.IM_TRUSTED_PROXY === peer && typeof forwarded === "string" && isIP(forwarded)
    ? forwarded
    : peer;
}

export const now = () => new Date().toISOString();
export const body = (request: FastifyRequest): Row => (request.body ?? {}) as Row;
export const params = (request: FastifyRequest): Row => request.params as Row;
/** Decode the actual URL query with the same operation used by the caller. */
export function query<M extends ImHttpMethod, P extends ImHttpRouteTemplate>(
  request: Pick<FastifyRequest, 'query'> & {method?: string; routeOptions?: {url?: string}},
  route: {method:M;url:P},
  ...alternatives: {method:M;url:P}[]
) {
  const template = request.routeOptions?.url;
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const binding = [route,...alternatives].find(op =>
    (!template || op.url === template) && (!method || op.method === method));
  if (!binding) throw new Error("Query contract does not match mounted route " + template);
  return readImQuery(binding, request.query);
}
/** Run synchronous work in a single SQLite snapshot.
 *
 * Args:
 *   db: Connection that owns the transaction.
 *   fn: Operations to commit together.
 *   mode: A read snapshot does not reserve the write lock.
 */
export function transaction<T>(db: DatabaseSync, fn: () => T, mode: "write" | "read" = "write"): T {
  db.exec(mode === "read" ? "BEGIN" : "BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
// Dynamic filters can produce many SQL strings. Keep the compiled statements
// bounded per connection; every get/all still reads the current database.
const statements = new WeakMap<DatabaseSync, Map<string, StatementSync>>();
function prepared(db: DatabaseSync, sql: string): StatementSync {
  let cache = statements.get(db);
  if (!cache) {
    cache = new Map();
    statements.set(db, cache);
  }
  const existing = cache.get(sql);
  if (existing) return existing;
  const stmt = db.prepare(sql);
  if (cache.size >= 256) cache.delete(cache.keys().next().value!);
  cache.set(sql, stmt);
  return stmt;
}
export function one(db: DatabaseSync, sql: string, ...args: any[]): Row | undefined {
  return prepared(db, sql).get(...args) as Row | undefined;
}
export function all(db: DatabaseSync, sql: string, ...args: any[]): Row[] {
  return prepared(db, sql).all(...args) as Row[];
}
/** Clear cached prepared statements for a connection after schema DDL changes. */
export function clearPrepared(db: DatabaseSync): void {
  statements.delete(db);
}

export const chatId = (prefix: string) =>
  prefix +
  Array.from({ length: Math.max(1, 8 - prefix.length) }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[randomInt(36)]).join("");
