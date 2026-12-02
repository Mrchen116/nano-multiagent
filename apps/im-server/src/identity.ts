import type { ImHttpErrorDetail } from "@nano/product-contracts/im-http-error";
import { identityHttp, identityUser, type AuthUser } from '@nano/product-contracts/im-identity-http';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import type { ChatMessage } from '@nano/product-contracts';
import { captureTaskContextAccess, revokeLostTaskContextAccess } from './task-context-access.js';
import {
  createHash,
  createHmac,
  timingSafeEqual,
  randomBytes,
  randomInt,
  createPublicKey,
  generateKeyPairSync,
  diffieHellman,
  hkdfSync,
  createCipheriv,
} from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { FastifyRequest } from "fastify";
import { Worker } from "node:worker_threads";
import { createRequire } from "node:module";

type Row = Record<string, any>;

/** Scope a mirrored sender's display identity without exposing its provider identifier. */
export function externalAvatarId(actorId: string): string {
  return 'external:' + createHash('sha256').update(actorId).digest('hex');
}
/** Keep browser sessions separate when isolated IMs share a hostname on different ports. */
export function browserSessionCookieName(publicUrl: string): string {
  const port = new URL(publicUrl).port;
  return port ? `im_refresh_${port}` : "im_refresh";
}
export type User = Row & {
  id: string;
  owner_id: string;
  membership_status: string;
  is_company_admin: boolean;
  owned_node_ids: string[];
};
export type RuntimeIdentity = {
  owner_id: string;
  node_id: string;
  node_epoch: number;
};
export class IdentityError extends Error {
  constructor(
    public statusCode: number,
    public detail: ImHttpErrorDetail,
    public retry_after?: number,
  ) {
    super(typeof detail === "string" ? detail : JSON.stringify(detail));
  }
}
/** Return whether the account may use any product data plane. */
export function accountEnabled(user: Row | undefined): boolean {
  return !!user && (!!user.personal_space_enabled || user.membership_status === "active");
}
/** Choose the scope for a new resource without publishing personal history. */
export function defaultSpace(user: Row): string {
  return user.personal_space_enabled ? `personal:${user.owner_id}` : "company:default";
}
/** Space eligibility adds to, rather than replaces, object permissions. */
export function canAccessSpace(user: Row | undefined, space: string): boolean {
  return !!user && (space === "company:default" ? user.membership_status === "active"
    : !!user.personal_space_enabled && space === `personal:${user.owner_id}`);
}
/** Resolve the human manager; runtime users never confer account eligibility. */
export function ownerAccount(db: DatabaseSync, owner: string): Row | undefined {
  return db.prepare("SELECT * FROM users WHERE owner_id=? AND username NOT LIKE 'agent:%' AND username NOT LIKE 'shadow:%' AND username!='system' LIMIT 1").get(owner) as Row | undefined;
}
/** A runtime actor stays inside its fixed scope, including after owner approval. */
export function agentAvailable(db: DatabaseSync, profile: Row | undefined): boolean {
  return !!profile && !profile.is_stale && canAccessSpace(ownerAccount(db, profile.owner_id), profile.space_id);
}
/** Return whether an Agent ID is bound as a Personal Assistant. */
export function isPersonalAgent(db: DatabaseSync, agentId: string): boolean {
  return !!db.prepare("SELECT 1 FROM personal_agent_bindings WHERE agent_id=?").get(agentId);
}
/** Public contactability never grants access to personal configuration or Work. */
export function canContactPersonalAgent(db: DatabaseSync, viewer: Row | undefined, profile: Row | undefined): boolean {
  return !!viewer && !!profile && (profile.collaboration_scope ?? 'team') === 'team'
    && viewer.membership_status === 'active' && ownerAccount(db,profile.owner_id)?.membership_status === 'active'
    && !!db.prepare("SELECT 1 FROM personal_agent_bindings WHERE agent_id=? AND status='active'").get(profile.agent_id)
    && agentAvailable(db,profile);
}
/** Allow a PA owner to retain read-only Network observation of historical PA-colleague directs even when PA is private. */
export function canOwnerObservePersonalAgentDirect(db: DatabaseSync, profile: Row | undefined): boolean {
  return !!profile && ownerAccount(db, profile.owner_id)?.membership_status === 'active'
    && !!db.prepare("SELECT 1 FROM personal_agent_bindings WHERE agent_id=? AND status='active'").get(profile.agent_id)
    && agentAvailable(db, profile);
}
/** Check whether a user or runtime actor currently shares at least one active native private group with an Agent.
 *
 * Args:
 *   db: Center business database.
 *   userId: Human or runtime user ID (`users.id`).
 *   agentId: Target Agent ID (`agent_profiles.agent_id`).
 * Returns:
 *   True when both identities participate in at least one non-dissolved native IM private group.
 */
export function sharesActivePrivateGroupWithAgent(db: DatabaseSync, userId: string, agentId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM conversation_participants p_viewer
    JOIN conversations c ON c.id=p_viewer.conversation_id
    JOIN conversation_participants p_agent ON p_agent.conversation_id=c.id
    JOIN users u_agent ON u_agent.id=p_agent.user_id
    WHERE p_viewer.user_id=? AND u_agent.username='agent:'||?
      AND c.type='group' AND c.visibility='private' AND c.external_source IS NULL AND c.dissolved_at IS NULL
    LIMIT 1`).get(userId, agentId);
}
/** Evaluate whether an active team colleague may discover and contact an Agent or PA in company-wide `team` collaboration.
 *
 * Args:
 *   db: Center business database.
 *   viewer: Human or runtime account requesting team-level contactability.
 *   profile: Target Agent profile row.
 * Returns:
 *   True when both viewer and Agent owner are active company members, the Agent is available
 *   and set to `team`, and (if a PA) its personal binding is active.
 */
export function canTeamContactAgent(db: DatabaseSync, viewer: Row | undefined, profile: Row | undefined): boolean {
  if (!viewer || !profile || (profile.collaboration_scope ?? 'team') !== 'team') return false;
  const viewerAccount = viewer.username?.startsWith('agent:') ? ownerAccount(db, viewer.owner_id) : viewer;
  if (viewerAccount?.membership_status !== 'active' || ownerAccount(db, profile.owner_id)?.membership_status !== 'active') return false;
  if (!agentAvailable(db, profile)) return false;
  const binding = db.prepare("SELECT status FROM personal_agent_bindings WHERE agent_id=?").get(profile.agent_id) as { status?: string } | undefined;
  return !binding || binding.status === 'active';
}
/** Evaluate whether a colleague may discover, direct-message, and collaborate with an Agent (`team` or shared-group `project`).
 *
 * Args:
 *   db: Center business database.
 *   viewer: Human or runtime account requesting collaboration access.
 *   profile: Target Agent profile row.
 * Returns:
 *   True when both viewer and Agent owner are active company members, the Agent is available,
 *   and either the Agent is `team` (including an active `team` PA) or a non-PA `project` Agent
 *   sharing at least one active native private group with `viewer`.
 */
export function canCollaborateWithAgent(db: DatabaseSync, viewer: Row | undefined, profile: Row | undefined): boolean {
  if (!viewer || !profile) return false;
  const viewerAccount = viewer.username?.startsWith('agent:') ? ownerAccount(db, viewer.owner_id) : viewer;
  if (viewerAccount?.membership_status !== 'active' || ownerAccount(db, profile.owner_id)?.membership_status !== 'active') return false;
  if (!agentAvailable(db, profile)) return false;
  const scope = profile.collaboration_scope ?? 'team';
  const binding = db.prepare("SELECT status FROM personal_agent_bindings WHERE agent_id=?").get(profile.agent_id) as { status?: string } | undefined;
  if (binding) return binding.status === 'active' && scope === 'team';
  if (scope === 'team') return true;
  if (scope === 'project') return sharesActivePrivateGroupWithAgent(db, viewer.id, profile.agent_id);
  return false;
}
/** Check whether an Agent owned by an active team member is eligible to participate in `company:default` conversations. */
export function canAgentUseCompanySpace(db: DatabaseSync, profile: Row | undefined): boolean {
  if (!profile || !agentAvailable(db, profile)) return false;
  const owner = ownerAccount(db, profile.owner_id);
  if (owner?.membership_status !== 'active') return false;
  const scope = profile.collaboration_scope ?? 'team';
  if (scope === 'team') return canTeamContactAgent(db, owner, profile);
  if (scope === 'project') return !isPersonalAgent(db, profile.agent_id);
  return false;
}
/** Evaluate whether a human user may view a global Agent's Work timeline and native trajectory.
 *
 * Args:
 *   db: Center business database.
 *   viewer: Authenticated human user row.
 *   profile: Target global Agent profile row.
 * Returns:
 *   True for the Agent's own manager in an accessible space, or for eligible colleagues
 *   when the target is a non-PA global Agent in `team` or shared-private-group `project` scope.
 */
export function canViewAgentWork(db: DatabaseSync, viewer: Row | undefined, profile: Row | undefined): boolean {
  if (!viewer || viewer.username?.startsWith('agent:') || !profile || profile.is_stale || !agentAvailable(db, profile)) return false;
  const personal = db.prepare("SELECT owner_user_id FROM personal_agent_bindings WHERE agent_id=?").get(profile.agent_id) as { owner_user_id: string } | undefined;
  if (personal) return personal.owner_user_id === viewer.id && canAccessSpace(viewer, profile.space_id);
  if (viewer.owner_id === profile.owner_id) return canAccessSpace(viewer, profile.space_id);
  return canCollaborateWithAgent(db, viewer, profile);
}
/** Check a conversation actor against both its fixed space and current eligibility. */
export function canActorAccess(db: DatabaseSync, userId: string, space: string): boolean {
  const user = db.prepare("SELECT * FROM users WHERE id=?").get(userId) as Row | undefined;
  return currentActorCanAccess(db,user,space);
}

/** Check a user row just read from this database against the target space. */
export function currentActorCanAccess(db: DatabaseSync, user: Row | undefined, space: string): boolean {
  if (!user) return false;
  if (user.username.startsWith("agent:")) {
    const profile = db.prepare("SELECT * FROM agent_profiles WHERE agent_id=?").get(user.username.slice(6)) as Row | undefined;
    if (!profile || !agentAvailable(db, profile)) return false;
    const owner = ownerAccount(db, profile.owner_id);
    return profile.space_id === space
      || (space === "company:default" && canAgentUseCompanySpace(db, profile))
      || (space === `personal:${profile.owner_id}` && !!owner?.personal_space_enabled);
  }
  return canAccessSpace(user, space);
}
/** Company administration never follows merely from personal account access. */
export function requireCompanyAdmin(user: Row): void {
  if (user.membership_status !== "active" || !user.is_company_admin)
    throw new IdentityError(403, "company administrator required");
}
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = (size = 32) => randomBytes(size).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);
const bcryptModule = createRequire(import.meta.url).resolve("bcryptjs");
const equal = (a: string, b: string) =>
  Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** Preserve the identity proof and snapshot encoding, including escaped DEL.
 *
 * Args:
 *   value: JSON data used by device proofs and identity snapshots.
 * Returns:
 *   Sorted, ASCII-escaped JSON with the historical U+007F escape.
 */
export function serializeIdentityJson(value: unknown): string {
  return sortedJsonAscii(value).replace(/\u007f/g, '\\u007f');
}
export function bearer(request: Pick<FastifyRequest, "headers">): string {
  const match = /^Bearer\s+(.+)$/i.exec(request.headers.authorization ?? "");
  if (!match?.[1]?.trim()) throw new IdentityError(401, "missing or invalid authorization header");
  return match[1].trim();
}
const publicKey = (encoded: string) => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new IdentityError(409, "invalid device key");
  const raw = Buffer.from(encoded, "base64");
  if (raw.length !== 32) throw new IdentityError(409, "invalid device key");
  return createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b656e032100", "hex"), raw]),
    format: "der",
    type: "spki",
  });
};

/** Own persisted identity, session rotation and device proof state. */
export class Identity {
  readonly refreshTtl = 30 * 24 * 60 * 60;
  private passwordWorkers = 0;
  private readonly requestScopes = new WeakMap<object, Set<string>>();
  private readonly principalRequests = new WeakMap<object, object>();
  constructor(
    readonly db: DatabaseSync,
    private jwtSecret: string,
    private readonly publishWithdrawals?: (messages: ChatMessage[]) => void,
  ) {
    if (!jwtSecret) throw new Error("jwt_secret must be non-empty");
  }
  get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }
  all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...params) as Row[];
  }
  run(sql: string, ...params: SQLInputValue[]) {
    return this.db.prepare(sql).run(...params);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  user(id: string): User | undefined {
    const row = this.get("SELECT * FROM users WHERE id=?", id);
    if (!row) return undefined;
    const owned = this.all(
      "SELECT node_id FROM nodes WHERE owner_id=? ORDER BY rowid",
      row.owner_id,
    ).map((n) => n.node_id);
    return {
      ...row,
      id: row.id,
      owner_id: row.owner_id,
      membership_status: row.membership_status,
      personal_space_enabled: Boolean(row.personal_space_enabled),
      account_status: accountEnabled(row) ? "active" : row.membership_status,
      is_company_admin: Boolean(row.is_company_admin),
      owned_node_ids: owned,
      default_entry_node_id: owned.includes(row.default_entry_node_id)
        ? row.default_entry_node_id
        : (owned[0] ?? null),
      avatar_version: row.avatar_version ?? null,
    };
  }
  publicUser(user: User): AuthUser {
    // The schema projects the public fields from the database row before it crosses the boundary.
    return identityUser.parse(user);
  }
  private async passwordWork<T>(
    operation: "hash" | "compare",
    password: string,
    hash?: string,
  ): Promise<T> {
    if (this.passwordWorkers >= 2) throw new IdentityError(429, "temporarily rate limited", 1);
    this.passwordWorkers++;
    try {
      return await new Promise<T>((resolve, reject) => {
        // Keep password CPU work outside the server event loop, with no unbounded queue.
        const worker = new Worker(
          `const {parentPort,workerData}=require('node:worker_threads'); const bcrypt=require(workerData.module); try { parentPort.postMessage({value:workerData.operation==='hash'?bcrypt.hashSync(workerData.password,12):bcrypt.compareSync(workerData.password,workerData.hash)}); } catch(error) { parentPort.postMessage({error:String(error)}); }`,
          {
            eval: true,
            workerData: { module: bcryptModule, operation, password, hash },
          },
        );
        worker.once("message", (result) =>
          result.error ? reject(new Error(result.error)) : resolve(result.value),
        );
        worker.once("error", reject);
        worker.once("exit", (code) => {
          if (code !== 0) reject(new Error("password worker failed"));
        });
      });
    } finally {
      this.passwordWorkers--;
    }
  }
  async register(username: string, password: string, displayName: string, locale = "en") {
    username = username.trim();
    displayName = displayName.trim();
    if (!username) throw new IdentityError(422, "username must be non-empty");
    if (username === "system" || username.startsWith("agent:") || username.startsWith("shadow:"))
      throw new IdentityError(422, "username uses a reserved runtime identity");
    if (!displayName) throw new IdentityError(422, "display_name must be non-empty");
    if ([...password].length < 8)
      throw new IdentityError(422, "password must be at least 8 characters");
    if (Buffer.byteLength(password) > 72)
      throw new IdentityError(422, "password must be at most 72 UTF-8 bytes");
    const hash = await this.passwordWork<string>("hash", password);
    const id =
      "u_" +
      Array.from({ length: 6 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[randomInt(36)]).join(
        "",
      );
    try {
      this.run(
        "INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,personal_space_enabled,membership_status) VALUES(?,?,?,?,?,?,?,1,'none')",
        id,
        username,
        displayName,
        id,
        hash,
        locale.trim() || "en",
        new Date().toISOString(),
      );
    } catch (error) {
      if (String(error).includes("users.username"))
        throw new IdentityError(409, "username already exists");
      throw error;
    }
    return this.issuePair(this.user(id)!);
  }
  async login(username: string, password: string, userAgent = "") {
    const snapshot = this.get("SELECT * FROM users WHERE username=?", username.trim());
    const verified = await this.passwordWork<boolean>(
      "compare",
      password,
      snapshot?.password_hash || "$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxaT4eLQiYxL6vO9eCzH8K9vAWe",
    );
    const fresh = snapshot ? this.user(snapshot.id) : undefined;
    if (
      Buffer.byteLength(password) > 72 ||
      !verified ||
      !fresh ||
      fresh.password_hash !== snapshot?.password_hash ||
      fresh.auth_epoch !== snapshot?.auth_epoch
    )
      throw new IdentityError(401, "invalid credentials");
    return this.transaction(() => {
      const pair = this.issuePair(fresh);
      this.run(
        "INSERT INTO auth_login_events(user_id,logged_in_at,user_agent) VALUES(?,?,?)",
        fresh.id, now(), userAgent.slice(0, 512),
      );
      this.run(
        "DELETE FROM auth_login_events WHERE user_id=? AND id NOT IN (SELECT id FROM auth_login_events WHERE user_id=? ORDER BY id DESC LIMIT 10)",
        fresh.id, fresh.id,
      );
      return pair;
    });
  }
  private sign(payload: Row) {
    const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
    return `${header}.${body}.${createHmac("sha256", this.jwtSecret).update(`${header}.${body}`).digest("base64url")}`;
  }
  validSession(sid: string): Row | undefined {
    return this.get(
      "SELECT s.* FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.session_id=? AND s.revoked=0 AND s.expires_at>? AND s.epoch=u.auth_epoch AND u.password_hash IS NOT NULL",
      sid,
      now(),
    );
  }
  decode(token: string, type: "access" | "refresh", browserUpgrade = false): Row {
    let payload: Row;
    try {
      const [header, body, signature, extra] = token.split(".");
      if (
        !header ||
        !body ||
        !signature ||
        extra !== undefined ||
        JSON.parse(Buffer.from(header, "base64url").toString()).alg !== "HS256" ||
        !equal(
          signature,
          createHmac("sha256", this.jwtSecret).update(`${header}.${body}`).digest("base64url"),
        )
      )
        throw Error();
      payload = JSON.parse(Buffer.from(body, "base64url").toString());
      if (
        typeof payload.exp !== "number" ||
        payload.exp <= now() ||
        (payload.nbf !== undefined && payload.nbf > now()) ||
        (payload.iat !== undefined && payload.iat > now()) ||
        payload.type !== type ||
        typeof payload.jti !== "string" ||
        typeof payload.sid !== "string" ||
        typeof payload.sub !== "string" ||
        !Number.isInteger(payload.epoch)
      )
        throw Error();
    } catch {
      throw new IdentityError(401, "invalid or expired token");
    }
    const session = this.validSession(payload.sid);
    if (
      !session ||
      session.user_id !== payload.sub ||
      session.epoch !== payload.epoch ||
      (type === "refresh" && ((!browserUpgrade && session.browser_session) || !equal(session.refresh_hash, digest(payload.jti))))
    )
      throw new IdentityError(401, "session revoked or expired");
    return payload;
  }
  accessSession(token: string) {
    return this.decode(token, "access");
  }
  authenticateRequest(request: Pick<FastifyRequest, "headers">, requireActive = true): User {
    const user = this.user(this.accessSession(bearer(request)).sub)!;
    if (requireActive && !accountEnabled(user))
      throw new IdentityError(403, {
        code: "company_membership_required",
        membership_status: user.membership_status,
      });
    for (const space of this.requestScopes.get(request) ?? [])
      if (!canAccessSpace(user, space)) throw new IdentityError(404, "resource not accessible");
    this.principalRequests.set(user, request);
    return user;
  }
  /** Remember accessed scopes so the response gate also covers revocation during awaits. */
  requireSpace(user: Row, space: string): void {
    const fresh = this.user(user.id);
    if (!canAccessSpace(fresh, space)) throw new IdentityError(404, "resource not accessible");
    const request = this.principalRequests.get(user);
    if (request) {
      const scopes = this.requestScopes.get(request) ?? new Set<string>();
      scopes.add(space);
      this.requestScopes.set(request, scopes);
    }
  }
  private issuePair(user: User, sid?: string, oldJti?: string) {
    const exp = now() + this.refreshTtl,
      jti = randomBytes(24).toString("hex");
    if (sid) {
      if (
        this.run(
          "UPDATE auth_sessions SET refresh_hash=?,expires_at=? WHERE session_id=? AND refresh_hash=? AND revoked=0 AND expires_at>? AND epoch=(SELECT auth_epoch FROM users WHERE id=auth_sessions.user_id)",
          digest(jti),
          exp,
          sid,
          digest(oldJti!),
          now(),
        ).changes !== 1
      )
        throw new IdentityError(401, "refresh token already used");
    } else {
      sid = secret(24);
      this.run(
        "DELETE FROM auth_sessions WHERE session_id IN (SELECT session_id FROM auth_sessions WHERE expires_at<=? LIMIT 100)",
        now(),
      );
      this.run(
        "INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at) VALUES(?,?,?,?,?)",
        sid,
        user.id,
        user.auth_epoch,
        digest(jti),
        exp,
      );
    }
    const common = { sub: user.id, sid, epoch: user.auth_epoch, iat: now() };
    return {
      access_token: this.issueAccess(user, sid),
      refresh_token: this.sign({ ...common, type: "refresh", exp, jti }),
      user: this.publicUser(user),
    };
  }
  private issueAccess(user: User, sid: string): string {
    return this.sign({
      sub: user.id, sid, epoch: user.auth_epoch, iat: now(),
      type: "access", exp: now() + 900, jti: randomBytes(16).toString("hex"),
    });
  }
  private browserCredential(token: string): { sid: string; jti: string; user: User } {
    const parts = token.split(".");
    let sid: string, jti: string;
    if (parts.length === 3) {
      // Upgrade must be repeatable if its Set-Cookie response never arrives.
      const payload = this.decode(token, "refresh", true);
      sid = payload.sid;
      jti = payload.jti;
    } else {
      if (parts.length !== 2 || !parts[0] || !parts[1])
        throw new IdentityError(401, "invalid browser session");
      [sid, jti] = parts as [string, string];
      const session = this.validSession(sid);
      if (!session?.browser_session || !equal(session.refresh_hash, digest(jti)))
        throw new IdentityError(401, "session revoked or expired");
    }
    return { sid, jti, user: this.user(this.validSession(sid)!.user_id)! };
  }
  /**
   * Restore a browser session without consuming its Cookie credential.
   *
   * Args:
   *   token: Stable Cookie or a currently valid legacy refresh JWT.
   */
  refreshBrowser(token: string) {
    const { sid, jti, user } = this.browserCredential(token);
    this.run("UPDATE auth_sessions SET browser_session=1,expires_at=? WHERE session_id=?", now() + this.refreshTtl, sid);
    return {
      access_token: this.issueAccess(user, sid),
      refresh_token: `${sid}.${jti}`,
      user: this.publicUser(user),
    };
  }
  /**
   * Revoke the browser session identified by its current Cookie.
   *
   * Args:
   *   token: Stable Cookie or a currently valid legacy refresh JWT.
   */
  logoutBrowser(token: string): string {
    return this.revokeSession(this.browserCredential(token).sid);
  }
  refresh(token: string) {
    const p = this.decode(token, "refresh");
    return this.issuePair(this.user(p.sub)!, p.sid, p.jti);
  }
  /** Verify an HTML navigation without consuming the shared browser refresh token. */
  browserSession(token: string) {
    const { sid, user } = this.browserCredential(token);
    return {access_token:this.issueAccess(user, sid), user:this.publicUser(user)};
  }
  logout(token: string): string {
    const p = this.decode(token, "refresh");
    return this.revokeSession(p.sid);
  }
  private revokeSession(sid: string): string {
    this.transaction(() => {
      this.run("UPDATE auth_sessions SET revoked=1 WHERE session_id=?", sid);
      this.run("DELETE FROM auth_ws_tickets WHERE session_id=?", sid);
    });
    return sid;
  }
  issueTicket(sid: string): string {
    const ticket = secret();
    this.run("DELETE FROM auth_ws_tickets WHERE expires_at<=?", now());
    if (
      this.run(
        "INSERT INTO auth_ws_tickets(ticket_hash,session_id,expires_at) SELECT ?,s.session_id,? FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.session_id=? AND s.revoked=0 AND s.epoch=u.auth_epoch AND s.expires_at>? AND (u.personal_space_enabled=1 OR u.membership_status='active')",
        digest(ticket),
        now() + 30,
        sid,
        now(),
      ).changes !== 1
    )
      throw new IdentityError(401, "inactive session");
    return ticket;
  }
  consumeTicket(ticket: string): Row | undefined {
    const row = this.get(
      "DELETE FROM auth_ws_tickets WHERE ticket_hash=? AND expires_at>? RETURNING session_id",
      digest(ticket),
      now(),
    );
    return row ? this.validSession(row.session_id) : undefined;
  }
  rateLimit(key: string, limit: number, window: number, consume = true) {
    const bucket = digest(key),
      time = now();
    this.run(
      "DELETE FROM auth_rate_limits WHERE bucket IN (SELECT bucket FROM auth_rate_limits WHERE expires_at<=? LIMIT 100)",
      time,
    );
    const row = this.get("SELECT count,expires_at FROM auth_rate_limits WHERE bucket=?", bucket);
    if (row && row.count >= limit && row.expires_at > time)
      throw new IdentityError(429, "temporarily rate limited", row.expires_at - time);
    if (consume)
      this.run(
        "INSERT INTO auth_rate_limits(bucket,count,expires_at) VALUES(?,1,?) ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN expires_at<=? THEN 1 ELSE count+1 END, expires_at=CASE WHEN expires_at<=? THEN excluded.expires_at ELSE expires_at END",
        bucket,
        time + window,
        time,
        time,
      );
  }
  clearLimit(key: string) {
    this.run("DELETE FROM auth_rate_limits WHERE bucket=?", digest(key));
  }
  initializeCompany(adminId: string, activeIds: string[] = []) {
    this.transaction(() => {
      const members = [...new Set([adminId, ...activeIds])].sort(),
        encoded = serializeIdentityJson(members);
      const existing = this.get("SELECT * FROM company_initialization WHERE singleton=1");
      if (existing) {
        if (existing.admin_id !== adminId || existing.active_ids !== encoded)
          throw new IdentityError(409, "company already initialized with a different member list");
        return;
      }
      for (const id of members)
        if (!this.user(id)?.password_hash)
          throw new IdentityError(409, "initial members must be existing human accounts");
      for (const id of members) {
        this.run(
          "UPDATE users SET membership_status='active',is_company_admin=? WHERE id=?",
          Number(id === adminId),
          id,
        );
        this.run(
          "INSERT INTO company_member_events(actor_id,user_id,action) VALUES('local_operator',?,'initialize')",
          id,
        );
      }
      this.run("INSERT INTO company_initialization VALUES(1,?,?)", adminId, encoded);
    });
  }
  transition(actorId: string, userId: string, rawAction: string): User {
    let withdrawals: ChatMessage[] = [];
    const result = this.transaction(() => {
      const actor = this.user(actorId),
        target = this.user(userId);
      if (!actor?.is_company_admin || actor.membership_status !== "active")
        throw new IdentityError(403, "company administrator required");
      if (!target?.password_hash || target.membership_status === "none") throw new IdentityError(404, "member not found");
      const operation = identityHttp.changeMember.params.safeParse({user_id:userId, action:rawAction});
      if (!operation.success) throw new IdentityError(404, "unknown membership operation");
      const { action } = operation.data;
      const before=captureTaskContextAccess(this.db);
      let next: string;
      if (action === "approve") {
        if (target.membership_status === "suspended")
          throw new IdentityError(409, "suspended member cannot be approved");
        next = "active";
        this.run("UPDATE users SET membership_status='active' WHERE id=?", userId);
      } else if (action === "suspend") {
        if (target.membership_status === "pending")
          throw new IdentityError(409, "only active members can be suspended");
        if (
          target.membership_status === "active" &&
          target.is_company_admin &&
          this.get(
            "SELECT count(*) AS n FROM users WHERE membership_status='active' AND is_company_admin=1",
          )!.n <= 1
        )
          throw new IdentityError(409, "cannot suspend the last active administrator");
        next = "suspended";
        if (target.membership_status !== next) {
          this.run(
            "UPDATE users SET membership_status='suspended',auth_epoch=auth_epoch+1 WHERE id=?",
            userId,
          );
          if (!target.personal_space_enabled) this.run(
            "UPDATE node_binding_state SET node_epoch=node_epoch+1,runtime_token_hash=NULL WHERE owner_id=?",
            userId,
          );
        }
        this.run("UPDATE auth_sessions SET revoked=1 WHERE user_id=?", userId);
        this.run(
          "DELETE FROM auth_ws_tickets WHERE session_id IN (SELECT session_id FROM auth_sessions WHERE user_id=?)",
          userId,
        );
      } else {
        action satisfies never;
        throw new IdentityError(404, "unknown membership operation");
      }
      if (target.membership_status !== next)
        this.run(
          "INSERT INTO company_member_events(actor_id,user_id,action) VALUES(?,?,?)",
          actorId,
          userId,
          action,
        );
      withdrawals = revokeLostTaskContextAccess(this.db,before,actorId);
      return this.user(userId)!;
    });
    if (withdrawals.length) this.publishWithdrawals?.(withdrawals);
    return result;
  }
  enrollDevice(nodeId: string, publicText: string, keyId: string) {
    publicKey(publicText);
    if (
      keyId !==
      "sha256:" + createHash("sha256").update(Buffer.from(publicText, "base64")).digest("hex")
    )
      throw new IdentityError(409, "key_id does not match the public key");
    this.transaction(() => {
      const node = this.get("SELECT owner_id FROM nodes WHERE node_id=?", nodeId);
      if (!node) throw new IdentityError(404, "node not found");
      const existing = this.get(
        "SELECT public_key FROM node_credential_keys WHERE node_id=?",
        nodeId,
      );
      if (existing && existing.public_key !== publicText)
        throw new IdentityError(
          409,
          "registered device key differs; key replacement is not supported",
        );
      this.run(
        "INSERT OR IGNORE INTO node_credential_keys VALUES (?,?,?,'X25519-HKDF-SHA256-AES-256-GCM',?,datetime('now'))",
        nodeId,
        node.owner_id || "",
        keyId,
        publicText,
      );
      this.run(
        "INSERT OR IGNORE INTO node_binding_state(node_id,node_epoch,owner_id) VALUES (?,0,?)",
        nodeId,
        node.owner_id || "",
      );
    });
  }
  authenticateRuntime(token: string): RuntimeIdentity | null {
    const row = this.get(
      "SELECT s.* FROM node_binding_state s JOIN nodes n ON n.node_id=s.node_id AND n.owner_id=s.owner_id JOIN users u ON u.owner_id=s.owner_id AND (u.personal_space_enabled=1 OR u.membership_status='active') WHERE s.runtime_token_hash=?",
      digest(token),
    );
    return row
      ? {
          owner_id: row.owner_id,
          node_id: row.node_id,
          node_epoch: row.node_epoch,
        }
      : null;
  }
  private operation(id: string, token: string): Row {
    const op = this.get("SELECT * FROM node_binding_operations WHERE operation_id=?", id);
    if (!op || op.expires_at <= Date.now() / 1000 || !equal(op.operation_token_hash, digest(token)))
      throw new IdentityError(409, "binding operation invalid or expired");
    return op;
  }
  private active(id: string): User {
    const user = this.user(id);
    if (!accountEnabled(user))
      throw new IdentityError(409, "receiving account must be active");
    return user!;
  }
  private transferableAgents(nodeId: string): Row[] {
    return this.all(`SELECT * FROM agent_profiles WHERE node_id=? AND NOT EXISTS (
      SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_profiles.agent_id AND d.state='deleted') ORDER BY rowid`, nodeId);
  }
  private snapshot(nodeId: string): Row {
    return Object.fromEntries(
      [
        "agent_profiles",
        "channel_manifest_heads",
        "agent_channels",
        "agent_channel_removals",
        "agent_config_operations",
        "personal_agent_bindings",
      ].map((table) => [
        table,
        table==='agent_profiles' ? this.transferableAgents(nodeId) : this.all(`SELECT * FROM ${table} WHERE node_id=?${table==='agent_channel_removals'
          ? " AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_channel_removals.agent_id AND d.state='deleted')" : ''} ORDER BY rowid`, nodeId),
      ]),
    );
  }
  deviceStart(input: {
    node_id: string;
    node_name: string;
    public_key: string;
    key_id: string;
  }): Row {
    return this.transaction(() => {
      this.run("DELETE FROM node_binding_operations WHERE expires_at<?", Date.now() / 1000);
      const node = this.get("SELECT owner_id FROM nodes WHERE node_id=?", input.node_id),
        key = this.get("SELECT * FROM node_credential_keys WHERE node_id=?", input.node_id);
      if (node && !key) throw new IdentityError(409, "device requires offline local enrollment");
      const keyText = key?.public_key ?? input.public_key,
        keyId = key?.key_id ?? input.key_id;
      if (
        keyId !==
        "sha256:" + createHash("sha256").update(Buffer.from(keyText, "base64")).digest("hex")
      )
        throw new IdentityError(409, "invalid device key");
      const epoch =
        this.get("SELECT node_epoch FROM node_binding_state WHERE node_id=?", input.node_id)
          ?.node_epoch ?? 0;
      const op = secret(),
        token = secret(),
        browser = secret(),
        challenge = secret(),
        expires = Date.now() / 1000 + 900;
      const aad = {
        purpose: "device-binding",
        node_id: input.node_id,
        operation_id: op,
        epoch,
        expires_at: expires,
      };
      const ephemeral = generateKeyPairSync("x25519"),
        salt = randomBytes(16),
        nonce = randomBytes(12);
      const shared = diffieHellman({
        privateKey: ephemeral.privateKey,
        publicKey: publicKey(keyText),
      });
      const derived = hkdfSync(
        "sha256",
        shared,
        salt,
        Buffer.from("nano-multiagent/device-binding-v1"),
        32,
      );
      const cipher = createCipheriv("aes-256-gcm", Buffer.from(derived), nonce);
      cipher.setAAD(Buffer.from(serializeIdentityJson(aad)));
      const ciphertext = Buffer.concat([
        cipher.update(challenge),
        cipher.final(),
        cipher.getAuthTag(),
      ]);
      this.run(
        "INSERT INTO node_binding_operations VALUES(?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL)",
        op,
        input.node_id,
        input.node_name,
        node?.owner_id || "",
        epoch,
        keyId,
        keyText,
        digest(challenge),
        digest(token),
        digest(browser),
        expires,
        "awaiting_proof",
      );
      return {
        operation_id: op,
        operation_token: token,
        browser_token: browser,
        challenge: {
          aad,
          ephemeral_public_key: ephemeral.publicKey
            .export({ format: "der", type: "spki" })
            .subarray(-32)
            .toString("base64"),
          salt: salt.toString("base64"),
          nonce: nonce.toString("base64"),
          ciphertext: ciphertext.toString("base64"),
        },
      };
    });
  }
  deviceProve(id: string, token: string, challenge: string) {
    const op = this.operation(id, token);
    if (op.state === "cancelled") throw new IdentityError(409, "binding operation cancelled");
    if (!equal(op.challenge_hash, digest(challenge)))
      throw new IdentityError(409, "device proof invalid");
    if (op.state === "awaiting_proof")
      this.run(
        "UPDATE node_binding_operations SET state='awaiting_account' WHERE operation_id=?",
        id,
      );
    return { state: "awaiting_account" };
  }
  deviceBrowser(action: "inspect" | "accept" | "decline", browser: string, userId: string) {
    return this.transaction(() => {
      const user = this.active(userId),
        op = this.get(
          "SELECT * FROM node_binding_operations WHERE browser_token_hash=?",
          digest(browser),
        );
      if (!op || op.expires_at <= Date.now() / 1000)
        throw new IdentityError(409, "binding operation invalid or expired");
      if (op.target_user_id && op.target_user_id !== userId)
        throw new IdentityError(409, "receiving account already fixed");
      if (action === "decline") {
        if (op.state === "committed") throw new IdentityError(409, "binding cannot be cancelled");
        this.run(
          "UPDATE node_binding_operations SET state='cancelled' WHERE operation_id=?",
          op.operation_id,
        );
        return { state: "cancelled" };
      }
      if (!["awaiting_account", "awaiting_local_confirmation", "committed"].includes(op.state))
        throw new IdentityError(409, "binding operation invalid or expired");
      if (action === "accept" && op.state === "awaiting_account") {
        this.checkTransferRecipient(op.node_id, user);
        this.run(
          "UPDATE node_binding_operations SET target_user_id=?,target_owner=?,state='awaiting_local_confirmation' WHERE operation_id=?",
          userId,
          user.owner_id,
          op.operation_id,
        );
        op.state = "awaiting_local_confirmation";
      }
      return {
        node_id: op.node_id,
        node_name: op.node_name,
        is_transfer: !!op.expected_owner && op.expected_owner !== user.owner_id,
        history_transferred: !!op.expected_owner && op.expected_owner !== user.owner_id,
        agents: this.transferableAgents(op.node_id).map(r=>r.agent_id),
        state: op.state,
      };
    });
  }
  deviceCancel(id: string, token: string) {
    const op = this.operation(id, token);
    if (op.state === "committed") throw new IdentityError(409, "binding already committed");
    this.run("UPDATE node_binding_operations SET state='cancelled' WHERE operation_id=?", id);
    return { state: "cancelled" };
  }
  private checkTransferRecipient(node: string, user: User): void {
    if(this.get("SELECT 1 FROM pa_node_residencies WHERE node_id=? AND owner_id!=?",node,user.owner_id))
      throw new IdentityError(409,"A computer containing personal assistant data cannot be transferred to another owner");
    const profiles = this.transferableAgents(node);
    if (profiles.some(p => p.space_id === "company:default") && user.membership_status !== "active")
      throw new IdentityError(409, "company agents require an active company recipient");
  }
  devicePrepare(id: string, token: string): Row {
    return this.transaction(() => {
      const op = this.operation(id, token);
      if (["awaiting_proof", "cancelled"].includes(op.state))
        throw new IdentityError(409, "device proof required");
      if (op.state !== "awaiting_local_confirmation") return { state: op.state };
      const user = this.active(op.target_user_id),
        snapshot = this.snapshot(op.node_id),
        encoded = serializeIdentityJson(snapshot);
      this.run(
        "UPDATE node_binding_operations SET snapshot_json=? WHERE operation_id=?",
        encoded,
        id,
      );
      return {
        state: op.state,
        target_user_id: user.id,
        target_owner: user.owner_id,
        target_name: user.display_name,
        snapshot,
        confirmation: {
          operation_id: id,
          target_user_id: user.id,
          epoch: op.expected_epoch,
          snapshot_hash: digest(encoded),
        },
      };
    });
  }
  deviceCommit(id: string, token: string, proof: string, envelopes: Row) {
    let withdrawals: ChatMessage[] = [];
    const result = this.transaction(() => {
      const op = this.operation(id, token);
      if (op.state === "committed") return { state: "committed" };
      if (op.state !== "awaiting_local_confirmation" || !op.snapshot_json)
        throw new IdentityError(409, "local confirmation required");
      const user = this.active(op.target_user_id);
      this.checkTransferRecipient(op.node_id, user);
      const expected = createHmac("sha256", Buffer.from(op.challenge_hash, "hex"))
        .update(
          serializeIdentityJson({
            operation_id: id,
            target_user_id: user.id,
            epoch: op.expected_epoch,
            snapshot_hash: digest(op.snapshot_json),
          }),
        )
        .digest("hex");
      if (!equal(expected, proof)) throw new IdentityError(409, "local confirmation invalid");
      const node = this.get("SELECT owner_id FROM nodes WHERE node_id=?", op.node_id),
        state = this.get("SELECT node_epoch FROM node_binding_state WHERE node_id=?", op.node_id);
      if (
        (node?.owner_id || "") !== op.expected_owner ||
        (state?.node_epoch ?? 0) !== op.expected_epoch
      )
        throw new IdentityError(409, "node ownership changed");
      if (op.expected_owner!==user.owner_id && this.get("SELECT 1 FROM agent_deletions WHERE node_id=? AND state!='deleted'",op.node_id))
        throw new IdentityError(409, "Agent deletion still pending");
      const snapshot = this.snapshot(op.node_id);
      if (serializeIdentityJson(snapshot) !== op.snapshot_json)
        throw new IdentityError(409, "node configuration changed; prepare again");
      if (
        snapshot.agent_config_operations.some((r: Row) =>
          ["pending", "gateway_applied"].includes(r.status),
        )
      )
        throw new IdentityError(409, "node configuration operation still pending");
      if (
        serializeIdentityJson(Object.keys(envelopes).sort()) !==
        serializeIdentityJson(snapshot.agent_channels.map((r: Row) => r.channel_id).sort())
      )
        throw new IdentityError(409, "complete channel ciphertext set required");
      const before=captureTaskContextAccess(this.db,{agentIds:snapshot.agent_profiles.map((profile:Row)=>profile.agent_id)});
      for (const channel of snapshot.agent_channels) {
        const envelope = envelopes[channel.channel_id];
        if (
          !envelope ||
          typeof envelope !== "object" ||
          !["ciphertext", "nonce", "salt", "ephemeral_public_key"].every((k) => k in envelope)
        )
          throw new IdentityError(409, "invalid channel envelope");
        this.run(
          "UPDATE agent_channels SET credential_envelope_json=?,credential_revision=credential_revision+1,channel_revision=channel_revision+1 WHERE channel_id=?",
          serializeIdentityJson(envelope),
          channel.channel_id,
        );
      }
      if (op.expected_owner!==user.owner_id) this.run(`DELETE FROM agent_channel_removals WHERE node_id=?
        AND agent_id IN (SELECT agent_id FROM agent_deletions WHERE state='deleted')`,op.node_id);
      this.run(
        "INSERT INTO nodes(node_id,node_name,owner_id,status) VALUES(?,?,?,'offline') ON CONFLICT(node_id) DO UPDATE SET owner_id=excluded.owner_id,status='offline'",
        op.node_id,
        op.node_name,
        user.owner_id,
      );
      for (const table of [
        "agent_profiles",
        "channel_manifest_heads",
        "agent_channels",
        "agent_channel_removals",
        "node_credential_keys",
      ])
        this.run(`UPDATE ${table} SET owner_id=? WHERE node_id=?${table==='agent_profiles'
          ? " AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_profiles.agent_id AND d.state='deleted')" : ''}`, user.owner_id, op.node_id);
      if (snapshot.agent_profiles.some((profile: Row) => profile.space_id.startsWith("personal:")))
        this.run("UPDATE users SET personal_space_enabled=1 WHERE id=?", user.id);
      this.run("UPDATE agent_profiles SET space_id=? WHERE node_id=? AND space_id LIKE 'personal:%' AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_profiles.agent_id AND d.state='deleted')", `personal:${user.owner_id}`, op.node_id);
      this.run("UPDATE users SET owner_id=? WHERE username IN (SELECT 'agent:'||agent_id FROM agent_profiles WHERE node_id=? AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_profiles.agent_id AND d.state='deleted'))", user.owner_id, op.node_id);
      this.run(
        "UPDATE channel_manifest_heads SET manifest_revision=manifest_revision+1 WHERE node_id=?",
        op.node_id,
      );
      this.run(
        "INSERT OR IGNORE INTO node_credential_keys VALUES(?,?,?,'X25519-HKDF-SHA256-AES-256-GCM',?,datetime('now'))",
        op.node_id,
        user.owner_id,
        op.key_id,
        op.public_key,
      );
      const runtime = secret(48);
      this.run(
        "INSERT INTO node_binding_state VALUES(?,?,?,?) ON CONFLICT(node_id) DO UPDATE SET node_epoch=excluded.node_epoch,runtime_token_hash=excluded.runtime_token_hash,owner_id=excluded.owner_id",
        op.node_id,
        op.expected_epoch + 1,
        digest(runtime),
        user.owner_id,
      );
      this.rotatePersonalEpoch(op.node_id,user.owner_id,op.expected_epoch+1);
      this.rotateDeletionEpoch(op.node_id,user.owner_id,op.expected_epoch);
      this.run(
        "UPDATE node_binding_operations SET state='cancelled' WHERE node_id=? AND operation_id!=? AND state!='committed'",
        op.node_id,
        id,
      );
      this.run(
        "UPDATE node_binding_operations SET state='committed',runtime_token=? WHERE operation_id=?",
        runtime,
        id,
      );
      this.run(
        "UPDATE users SET default_entry_node_id=NULL WHERE default_entry_node_id=? AND owner_id!=?",
        op.node_id,
        user.owner_id,
      );
      this.run(
        "UPDATE users SET default_entry_node_id=COALESCE(default_entry_node_id,?) WHERE id=?",
        op.node_id,
        user.id,
      );
      withdrawals = revokeLostTaskContextAccess(this.db,before,user.id);
      return { state: "committed" };
    });
    if (withdrawals.length) this.publishWithdrawals?.(withdrawals);
    return result;
  }
  /** Rotate personal authority with device credentials; never carry an old permit forward. */
  private rotatePersonalEpoch(node: string, owner: string, epoch: number) {
    this.run('UPDATE personal_agent_bindings SET node_epoch=? WHERE node_id=? AND owner_id=?',epoch,node,owner);
    this.run("UPDATE pa_operations SET state='invalidated',verdict_ref=NULL WHERE binding_id IN (SELECT binding_id FROM personal_agent_bindings WHERE node_id=?) AND state IN ('prepared','allowed')",node);
    this.run("UPDATE agent_config_operations SET status='rejected',error_code='node_epoch_changed',updated_at=datetime('now') WHERE node_id=? AND agent_id IN (SELECT agent_id FROM personal_agent_bindings WHERE node_id=?) AND status IN ('pending','gateway_applied')",node,node);
  }
  deviceRecover(id: string, token: string): Row {
    const op = this.operation(id, token);
    if (op.state !== "committed") throw new IdentityError(409, "binding not committed");
    const identity = this.authenticateRuntime(op.runtime_token);
    if (!identity) throw new IdentityError(409, "binding runtime revoked");
    return {
      ...identity,
      runtime_token: op.runtime_token,
      snapshot: this.snapshot(identity.node_id),
    };
  }
  private rotateDeletionEpoch(node: string, owner: string, previous: number): void {
    this.run("UPDATE agent_deletions SET node_epoch=? WHERE node_id=? AND owner_id=? AND node_epoch=? AND state!='deleted'",
      previous+1,node,owner,previous);
  }
  deviceRecoverDevice(id: string, token: string) {
    return this.transaction(() => {
      const op = this.operation(id, token);
      if (op.state !== "awaiting_account")
        throw new IdentityError(409, "fresh device proof required");
      const row = this.get(
        "SELECT s.*,u.id AS user_id FROM node_binding_state s JOIN users u ON u.owner_id=s.owner_id AND (u.personal_space_enabled=1 OR u.membership_status='active') WHERE s.node_id=?",
        op.node_id,
      );
      if (!row || row.owner_id !== op.expected_owner || row.node_epoch !== op.expected_epoch)
        throw new IdentityError(409, "current device owner unavailable");
      const runtime = secret(48);
      this.run(
        "UPDATE node_binding_state SET node_epoch=node_epoch+1,runtime_token_hash=? WHERE node_id=?",
        digest(runtime),
        op.node_id,
      );
      this.rotatePersonalEpoch(op.node_id,row.owner_id,row.node_epoch+1);
      this.rotateDeletionEpoch(op.node_id,row.owner_id,row.node_epoch);
      this.run(
        "UPDATE node_binding_operations SET state='committed',target_user_id=?,target_owner=?,runtime_token=? WHERE operation_id=?",
        row.user_id,
        row.owner_id,
        runtime,
        id,
      );
      return { state: "committed" };
    });
  }
}
/** Create identity authority without coupling it to a live transport.
 *
 * Args:
 *   db: Authority database shared by the server.
 *   jwtSecret: Signing key for identity sessions.
 *   publishWithdrawals: Optional post-commit publisher for newly created minimal
 *     Task originals only; never called for rolled-back changes or historical facts.
 * Returns:
 *   The identity authority service.
 */
export const createIdentity = (db: DatabaseSync, jwtSecret: string, publishWithdrawals?: (messages: ChatMessage[]) => void) => new Identity(db, jwtSecret, publishWithdrawals);
