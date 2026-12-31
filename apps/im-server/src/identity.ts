import {secretEnvelopeSchema} from '@nano/product-contracts/node-secrets';
import type { ImHttpErrorDetail } from "@nano/product-contracts/im-http-error";
import {
  identityHttp,
  identityUser,
  type AccountSecurity,
  type AuthUser,
  type CreateSoloPairingInput,
  type InviteCodeItem,
  type ProtectedInvite,
  type OAuthClient,
  type OAuthProviderName,
  type PairRedeemInput,
  type RegistrationMode,
  type SoloAccessPolicyInput,
  type SoloDeviceItem,
  type SoloPairingResponse,
  type SoloTeamHostingState,
  type UpdateSoloTeamHostingInput,
} from '@nano/product-contracts/im-identity-http';
import type { OAuthProfile } from './oauth.js';
import { sortedJsonAscii } from '@nano/product-contracts/serialization';
import { classifyOriginSecurity, type ChatMessage } from '@nano/product-contracts';
import { captureTaskContextAccess, revokeLostTaskContextAccess } from './task-context-access.js';
import QRCode from 'qrcode';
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
import { userInfo } from "node:os";

type Row = Record<string, any>;

const LEGACY_SOLO_PLACEHOLDER_NAMES = new Set(["本机用户", "Local User", "我", "Me"]);
const GENERIC_OS_ACCOUNT_NAMES = new Set([
  "root",
  "daemon",
  "nobody",
  "guest",
  "system",
  "administrator",
  "system administrator",
  "defaultaccount",
  "wdagutilityaccount",
]);

function detectFallbackOsDisplayName(locale: string): string {
  try {
    const raw = (userInfo().username ?? "").trim();
    if (raw && !GENERIC_OS_ACCOUNT_NAMES.has(raw.toLowerCase())) {
      return raw.slice(0, 80);
    }
  } catch {
    // Container or restricted sandbox without /etc/passwd entry; fall back cleanly.
  }
  return locale.toLowerCase().startsWith("zh") ? "我" : "Me";
}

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
  return !!user && user.membership_status === "active";
}
/** Choose the scope for a new resource without publishing personal history. */
export const TEAM_SPACE = "company:default";
export function defaultSpace(_user?: Row): string {
  return TEAM_SPACE;
}
/** Space eligibility adds to, rather than replaces, object permissions. */
export function canAccessSpace(user: Row | undefined, space: string): boolean {
  return accountEnabled(user) && space === TEAM_SPACE;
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
const sharedPrivateGroup = `FROM conversation_participants p_viewer
    JOIN conversations c ON c.id=p_viewer.conversation_id
    JOIN conversation_participants p_agent ON p_agent.conversation_id=c.id
    JOIN users u_agent ON u_agent.id=p_agent.user_id
    WHERE c.type='group' AND c.visibility='private' AND c.external_source IS NULL AND c.dissolved_at IS NULL`;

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
  return !!db.prepare(`SELECT 1 ${sharedPrivateGroup} AND p_viewer.user_id=? AND u_agent.username='agent:'||? LIMIT 1`).get(userId, agentId);
}

/** Group online readers with identical project relationships before projecting contacts.
 *
 * Args:
 *   db: Center database.
 *   agentUsers: IM user IDs of the affected project Agents.
 *   readers: Connected viewer IDs.
 * Returns:
 *   The shared project identities per viewer, used only to group equivalent lookups.
 */
export function sharedProjectsByReader(db: DatabaseSync, agentUsers: string[], readers: string[]) {
  const result = new Map<string,string[]>();
  if (agentUsers.length) {
    const rows = db.prepare(`SELECT DISTINCT p_viewer.user_id, u_agent.id ${sharedPrivateGroup}
      AND u_agent.id IN (SELECT value FROM json_each(?))
      AND p_viewer.user_id IN (SELECT value FROM json_each(?)) ORDER BY u_agent.id`)
      .all(JSON.stringify(agentUsers), JSON.stringify(readers)) as {user_id:string;id:string}[];
    for (const {user_id,id} of rows) {
      const existing = result.get(user_id);
      if (existing) existing.push(id);
      else result.set(user_id,[id]);
    }
  }
  return result;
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
  return allowsAgentCollaboration(scope, binding?.status,
    scope === 'project' && !binding && sharesActivePrivateGroupWithAgent(db, viewer.id, profile.agent_id));
}

/** Decide non-owner visibility after checking resource and account eligibility. */
export function allowsAgentCollaboration(scope: string, bindingStatus: string | undefined | null, sharedProject: boolean): boolean {
  if (bindingStatus != null) return bindingStatus === 'active' && scope === 'team';
  return scope === 'team' || (scope === 'project' && sharedProject);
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
    return space === TEAM_SPACE;
  }
  return canAccessSpace(user, space);
}
/** Return whether the username belongs to a reserved runtime identity. */
export function isReservedUsername(username: string): boolean {
  const trimmed = username.trim();
  return trimmed === "system" || trimmed.startsWith("agent:") || trimmed.startsWith("shadow:");
}
/** SQL predicate identifying human accounts (password or OAuth), excluding runtime identities. */
export function humanUserSql(alias = "u"): string {
  return `(${alias}.username NOT LIKE 'agent:%' AND ${alias}.username NOT LIKE 'shadow:%' AND ${alias}.username!='system' AND ((${alias}.password_hash IS NOT NULL AND ${alias}.password_hash!='') OR EXISTS (SELECT 1 FROM user_oauth_accounts _oa WHERE _oa.user_id=${alias}.id)))`;
}
const SOLO_PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Return whether Solo team hosting is active (invites currently enabled or additional active team members present). */
export function isSoloTeamHostingActive(db: DatabaseSync): boolean {
  const hosting = db.prepare("SELECT invite_enabled FROM solo_team_hosting WHERE singleton=1").get() as Row | undefined;
  if (hosting && Number(hosting.invite_enabled) === 1) return true;
  const countRow = db
    .prepare(`SELECT count(*) AS n FROM users u WHERE ${humanUserSql("u")} AND u.membership_status='active'`)
    .get() as Row | undefined;
  return Number(countRow?.n ?? 0) > 1;
}

/** Return whether Solo invites are currently enabled for new registrations. */
export function isSoloInviteEnabled(db: DatabaseSync): boolean {
  const hosting = db.prepare("SELECT invite_enabled FROM solo_team_hosting WHERE singleton=1").get() as Row | undefined;
  return Boolean(hosting && Number(hosting.invite_enabled) === 1);
}

/** Return whether the server is in personal-only Solo mode (before team hosting is active). */
export function isSoloPersonalOnly(ctx: { soloMode?: boolean; db: DatabaseSync }): boolean {
  return Boolean(ctx.soloMode) && !isSoloTeamHostingActive(ctx.db)
    && !ctx.db.prepare("SELECT 1 FROM team_settings WHERE singleton=1 AND public_application_enabled=1").get()
    && !ctx.db.prepare(`SELECT 1 FROM users u WHERE ${humanUserSql('u')} AND membership_status='pending'`).get();
}

/** Read the currently synced Solo external share origin, if any. */
export function soloShareOrigin(db: DatabaseSync): string | null {
  const row = db.prepare("SELECT share_origin FROM solo_team_hosting WHERE singleton=1").get() as Row | undefined;
  const raw = typeof row?.share_origin === "string" ? row.share_origin.trim() : "";
  return raw || null;
}

/** Validate and normalize an exact Solo origin (HTTPS or private/loopback HTTP; never wildcards or public cleartext HTTP). */
export function normalizeSoloOrigin(raw: string, errorCode = "invalid_share_origin"): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.includes("*") || /['"\\\s`$]/.test(trimmed)) {
    throw new IdentityError(422, { code: errorCode, message: "origin must be an exact URL without wildcards" });
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new IdentityError(422, { code: errorCode, message: "invalid origin URL" });
  }
  if (
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    throw new IdentityError(422, {
      code: errorCode,
      message: "origin must not contain path, query, fragment, or credentials",
    });
  }
  const sec = classifyOriginSecurity(parsed.origin);
  if (sec.kind !== "https" && sec.kind !== "private_http" && sec.kind !== "loopback_http") {
    throw new IdentityError(422, {
      code: errorCode,
      message: "public cleartext HTTP origin is not allowed",
    });
  }
  return sec.normalizedOrigin!;
}

/** Normalize user-entered pairing codes (`CRWD-XXXX-XXXX-XXXX`) before SHA-256 lookup. */
export function normalizePairingCode(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[\s-]+/g, "");
  const core = cleaned.startsWith("CRWD") ? cleaned.slice(4) : cleaned;
  if (/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{12}$/.test(core)) {
    return `CRWD-${core.slice(0, 4)}-${core.slice(4, 8)}-${core.slice(8, 12)}`;
  }
  return raw.trim().toUpperCase();
}

function parseEpochSeconds(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.floor(value);
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

function summarizeDeviceUserAgent(ua: string, isDesktopNode: boolean): string {
  const text = ua.trim();
  if (/iPhone/i.test(text)) return "iPhone";
  if (/iPad/i.test(text)) return "iPad";
  if (/Android/i.test(text)) return "Android";
  if (/Macintosh|Mac OS X/i.test(text)) return isDesktopNode ? "Mac Desktop" : "Mac Browser";
  if (/Windows/i.test(text)) return isDesktopNode ? "Windows Desktop" : "Windows Browser";
  if (/Linux/i.test(text)) return isDesktopNode ? "Linux Desktop" : "Linux Browser";
  return isDesktopNode ? "Paired Desktop" : "Paired Device";
}
/** Return whether a database user row represents a sign-in-capable human account. */
export function isHumanAccount<T extends Row>(db: DatabaseSync, user: T | undefined): user is T {
  if (!user || isReservedUsername(String(user.username ?? ""))) return false;
  if (typeof user.password_hash === "string" && user.password_hash.length > 0) return true;
  return Boolean(db.prepare("SELECT 1 FROM user_oauth_accounts WHERE user_id=? LIMIT 1").get(user.id));
}
/** Normalize and validate an email address (RFC max length 254). */
export function normalizeEmail(raw: string): string {
  const email = raw.trim().toLowerCase();
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new IdentityError(422, { code: "invalid_email", message: "invalid email address" });
  }
  return email;
}
function sanitizeUsernameBase(hint: string | null | undefined): string {
  const cleaned = (hint ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^[_-]+|[_-]+$/g, "")
    .slice(0, 48);
  if (!cleaned || isReservedUsername(cleaned)) return "user";
  return cleaned;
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
    private readonly options: {
      soloMode?: boolean;
      openJoinMaxMembersCeiling?: number | null;
      queueTaskNotice?: (message:ChatMessage)=>void;
    } = {},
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
  soloOwnerId(): string | undefined {
    if (!this.options.soloMode) return undefined;
    const init = this.get("SELECT admin_id FROM company_initialization WHERE singleton=1");
    if (init?.admin_id) return String(init.admin_id);
    const first = this.get(
      `SELECT u.id FROM users u WHERE ${humanUserSql("u")} ORDER BY u.created_at ASC, u.rowid ASC LIMIT 1`,
    );
    return first ? String(first.id) : undefined;
  }
  user(id: string): User | undefined {
    const row = this.get("SELECT * FROM users WHERE id=?", id);
    if (!row) return undefined;
    const owned = this.all(
      "SELECT node_id FROM nodes WHERE owner_id=? AND revoked_at IS NULL ORDER BY rowid",
      row.owner_id,
    ).map((n) => n.node_id);
    return {
      ...row,
      id: row.id,
      owner_id: row.owner_id,
      membership_status: row.membership_status,
      team_role: this.teamRole(row),
      ...(accountEnabled(row) ? (() => {
        const team = this.teamSettings();
        return {
          team: {
            name: team.name,
            public_application_enabled: team.public_application_enabled,
            active_member_count: this.activeMemberCount(),
            invite_enabled: this.options.soloMode ? isSoloInviteEnabled(this.db) : Boolean(this.get("SELECT 1 FROM auth_invite_codes WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) AND (max_uses IS NULL OR use_count<max_uses)", now())),
            pending_request_count: row.is_company_admin ? this.pendingRequestCount() : 0,
          },
        };
      })() : {}),
      account_status: accountEnabled(row) ? "active" : row.membership_status,
      is_company_admin: Boolean(row.is_company_admin),
      owned_node_ids: owned,
      default_entry_node_id: owned.includes(row.default_entry_node_id)
        ? row.default_entry_node_id
        : (owned[0] ?? null),
      avatar_version: row.avatar_version ?? null,
      email: row.email ?? null,
      email_verified: Boolean(row.email && row.email_verified_at),
      has_password: Boolean(row.password_hash),
      ...(this.options.soloMode ? { is_solo_owner: row.id === this.soloOwnerId() } : {}),
    };
  }
  /** Return the active member's role in this service's sole team. */
  teamRole(user: Row): 'owner' | 'admin' | 'member' | null {
    if (!accountEnabled(user)) return null;
    return this.get('SELECT admin_id FROM company_initialization WHERE singleton=1')?.admin_id === user.id
      ? 'owner' : user.is_company_admin ? 'admin' : 'member';
  }
  /** Count current active human team members (excludes runtime/shadow/pending/suspended accounts). */
  activeMemberCount(): number {
    return Number(this.get(`SELECT count(*) n FROM users u WHERE ${humanUserSql('u')} AND membership_status='active'`)!.n);
  }
  /** Optional deployment-level cap on auto-admitted open-join members from options or env. */
  openJoinMaxMembersCeiling(): number | null {
    if (this.options.soloMode) return null;
    if (this.options.openJoinMaxMembersCeiling !== undefined) {
      const value = this.options.openJoinMaxMembersCeiling;
      return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null;
    }
    const raw = (process.env.IM_OPEN_JOIN_MAX_MEMBERS ?? '').trim();
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
  }
  /** Resolve the effective member count ceiling for automatic no-approval admission. */
  effectiveOpenJoinLimit(configured: number | null): number | null {
    const ceiling = this.openJoinMaxMembersCeiling();
    if (configured !== null && ceiling !== null) return Math.min(configured, ceiling);
    return configured ?? ceiling;
  }
  /** Count current human applications for administrator projections. */
  pendingRequestCount(): number {
    return Number(this.get(`SELECT count(*) n FROM users u WHERE ${humanUserSql('u')} AND membership_status='pending'`)!.n);
  }
  /** Read the team name, welcome copy and admission policy, naming upgraded teams on first use. */
  teamSettings(): {
    name: string;
    welcome_note: string | null;
    public_application_enabled: boolean;
    open_join_enabled: boolean;
    open_join_max_members: number | null;
    open_join_max_members_ceiling: number | null;
  } {
    const settings = this.get('SELECT * FROM team_settings WHERE singleton=1')!;
    let name = settings.name;
    if (!name) {
      const owner = this.get('SELECT u.display_name,u.locale FROM company_initialization c JOIN users u ON u.id=c.admin_id WHERE c.singleton=1');
      name = owner ? (String(owner.locale).startsWith('zh') ? `${owner.display_name}的团队` : `${owner.display_name}'s Crew`) : 'Crewden';
      if (owner) this.run('UPDATE team_settings SET name=?,updated_at=? WHERE singleton=1',name,new Date().toISOString());
    }
    const dbWelcomeNote = typeof settings.welcome_note === 'string' && settings.welcome_note.trim() ? settings.welcome_note.trim() : null;
    const envWelcomeNote = !this.options.soloMode && typeof process.env.IM_TEAM_WELCOME_NOTE === 'string' && process.env.IM_TEAM_WELCOME_NOTE.trim()
      ? [...process.env.IM_TEAM_WELCOME_NOTE.trim()].slice(0, 200).join('')
      : null;
    const welcomeNote = dbWelcomeNote ?? envWelcomeNote;
    const rawMax = settings.open_join_max_members;
    const configuredMax = typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax > 0 ? rawMax : null;
    const openJoinEnabled = !this.options.soloMode && Boolean(settings.open_join_enabled);
    return {
      name,
      welcome_note: welcomeNote,
      public_application_enabled: Boolean(settings.public_application_enabled) || openJoinEnabled,
      open_join_enabled: openJoinEnabled,
      open_join_max_members: this.options.soloMode ? null : configuredMax,
      open_join_max_members_ceiling: this.openJoinMaxMembersCeiling(),
    };
  }
  /** Compute the public unauthenticated admission state without leaking exact member counts. */
  publicAdmissionState(): { admission_mode: 'invite_only' | 'approval_required' | 'open_instant'; open_join_capacity_reached: boolean } {
    const team = this.teamSettings();
    if (!this.options.soloMode && team.open_join_enabled) {
      const limit = this.effectiveOpenJoinLimit(team.open_join_max_members);
      const full = limit !== null && this.activeMemberCount() >= limit;
      return {
        admission_mode: full ? 'approval_required' : 'open_instant',
        open_join_capacity_reached: full,
      };
    }
    if (team.public_application_enabled) {
      return { admission_mode: 'approval_required', open_join_capacity_reached: false };
    }
    return { admission_mode: 'invite_only', open_join_capacity_reached: false };
  }
  /** Compute a patch against the actual admission policy before authorizing a change. */
  previewTeamSettings(
    user: User,
    input: {
      name?: string;
      welcome_note?: string | null;
      public_application_enabled?: boolean;
      open_join_enabled?: boolean;
      open_join_max_members?: number | null;
    },
  ) {
    requireCompanyAdmin(user);
    const current = this.teamSettings();
    const rawSettings = this.get('SELECT welcome_note FROM team_settings WHERE singleton=1');
    const name = input.name?.trim() ?? current.name;
    if (!name || [...name].length > 128) throw new IdentityError(422,'invalid team name');
    let welcomeNote: string | null =
      typeof rawSettings?.welcome_note === 'string' && rawSettings.welcome_note.trim()
        ? rawSettings.welcome_note.trim()
        : null;
    if (input.welcome_note !== undefined) {
      const trimmed = (input.welcome_note ?? '').trim();
      if ([...trimmed].length > 200) throw new IdentityError(422, 'invalid team welcome note');
      welcomeNote = trimmed || null;
    }
    if (input.open_join_enabled === true && this.options.soloMode) {
      throw new IdentityError(422, 'open join is not available for local solo crews');
    }
    let openJoinEnabled = current.open_join_enabled;
    let publicApplicationEnabled = current.public_application_enabled;
    if (input.open_join_enabled !== undefined) {
      openJoinEnabled = input.open_join_enabled;
      if (openJoinEnabled) {
        publicApplicationEnabled = true;
      } else if (input.public_application_enabled !== undefined) {
        publicApplicationEnabled = input.public_application_enabled;
      }
    } else if (input.public_application_enabled !== undefined) {
      publicApplicationEnabled = input.public_application_enabled;
      if (!publicApplicationEnabled) openJoinEnabled = false;
    }
    let openJoinMaxMembers = current.open_join_max_members;
    if (input.open_join_max_members !== undefined) {
      if (input.open_join_max_members === null) {
        openJoinMaxMembers = null;
      } else {
        if (!Number.isInteger(input.open_join_max_members) || input.open_join_max_members < 1 || input.open_join_max_members > 100000) {
          throw new IdentityError(422, 'invalid open join member limit');
        }
        const ceiling = this.openJoinMaxMembersCeiling();
        if (ceiling !== null && input.open_join_max_members > ceiling) {
          throw new IdentityError(422, `open join member limit cannot exceed ${ceiling}`);
        }
        openJoinMaxMembers = input.open_join_max_members;
      }
    }
    return {name, welcomeNote, publicApplicationEnabled, openJoinEnabled, openJoinMaxMembers};
  }

  /** Persist only the administrator's requested patch to the current settings. */
  updateTeamSettings(user: User, input: Parameters<Identity['previewTeamSettings']>[1]) {
    const {name, welcomeNote, publicApplicationEnabled, openJoinEnabled, openJoinMaxMembers} = this.previewTeamSettings(user, input);
    this.run(
      'UPDATE team_settings SET name=?,welcome_note=?,public_application_enabled=?,open_join_enabled=?,open_join_max_members=?,updated_at=? WHERE singleton=1',
      name,
      welcomeNote,
      Number(publicApplicationEnabled),
      Number(openJoinEnabled),
      openJoinMaxMembers,
      new Date().toISOString(),
    );
    return this.teamSettings();
  }
  /** Validate the supported registration paths before sending mail or creating an account. */
  checkAdmission(inviteCode?: string | null): void {
    if (inviteCode?.trim()) this.checkInviteCode(inviteCode);
    else {
      const team = this.teamSettings();
      if (!team.public_application_enabled && !team.open_join_enabled) {
        throw new IdentityError(403,{code:'invite_required',message:'An invitation is required to join this team.'});
      }
    }
  }
  /** Determine the initial membership status for an uninvited registrant atomically inside a transaction. */
  private resolveUninvitedMembershipStatus(): 'active' | 'pending' {
    const team = this.teamSettings();
    if (!this.options.soloMode && team.open_join_enabled) {
      const limit = this.effectiveOpenJoinLimit(team.open_join_max_members);
      if (limit === null || this.activeMemberCount() < limit) {
        return 'active';
      }
    }
    return 'pending';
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
  private assertValidPassword(password: string) {
    if ([...password].length < 8)
      throw new IdentityError(422, "password must be at least 8 characters");
    if (Buffer.byteLength(password) > 72)
      throw new IdentityError(422, "password must be at most 72 UTF-8 bytes");
  }
  private codeHmac(purpose: string, email: string, code: string): string {
    return createHmac("sha256", this.jwtSecret).update(`${purpose}:${email}:${code}`).digest("hex");
  }
  private nextUserId(): string {
    for (let attempt = 0; attempt < 20; attempt++) {
      const id =
        "u_" +
        Array.from({ length: 6 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[randomInt(36)]).join(
          "",
        );
      if (!this.get("SELECT 1 FROM users WHERE id=?", id)) return id;
    }
    return "u_" + randomBytes(6).toString("hex");
  }
  private allocateUsername(hint: string | null | undefined): string {
    const base = sanitizeUsernameBase(hint);
    if (!this.get("SELECT 1 FROM users WHERE username=?", base)) return base;
    for (let attempt = 0; attempt < 30; attempt++) {
      const suffix = Array.from({ length: 4 }, () => "abcdefghijklmnopqrstuvwxyz0123456789"[randomInt(36)]).join("");
      const candidate = `${base.slice(0, 59)}_${suffix}`;
      if (!this.get("SELECT 1 FROM users WHERE username=?", candidate)) return candidate;
    }
    return `${base.slice(0, 50)}_${randomBytes(6).toString("hex")}`;
  }
  private revokeAllUserSessions(userId: string) {
    this.run("UPDATE users SET auth_epoch=auth_epoch+1 WHERE id=?", userId);
    this.run("UPDATE auth_sessions SET revoked=1 WHERE user_id=?", userId);
    this.run(
      "DELETE FROM auth_ws_tickets WHERE session_id IN (SELECT session_id FROM auth_sessions WHERE user_id=?)",
      userId,
    );
  }
  /** Validate without consuming a use and return the invitation creator's ID. */
  checkInviteCode(rawCode: string | undefined | null): string {
    const code = (rawCode ?? "").trim();
    if (!code) {
      throw new IdentityError(403, { code: "invite_required", message: "invite code required" });
    }
    const row = this.get("SELECT * FROM auth_invite_codes WHERE code=?", code);
    const current = now();
    if (
      !row ||
      row.revoked_at != null ||
      (row.expires_at != null && row.expires_at <= current) ||
      (row.max_uses != null && row.use_count >= row.max_uses)
    ) {
      throw new IdentityError(403, { code: "invite_invalid", message: "invite code is invalid or expired" });
    }
    return row.created_by;
  }
  private consumeInviteCode(rawCode: string | undefined | null): void {
    const code = (rawCode ?? "").trim();
    if (!code) {
      throw new IdentityError(403, { code: "invite_required", message: "invite code required" });
    }
    const current = now();
    const updated = this.run(
      "UPDATE auth_invite_codes SET use_count=use_count+1 WHERE code=? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) AND (max_uses IS NULL OR use_count<max_uses)",
      code,
      current,
    );
    if (updated.changes !== 1) {
      throw new IdentityError(403, { code: "invite_invalid", message: "invite code is invalid or expired" });
    }
  }
  /** Create and store a 6-digit verification/reset code, invalidating prior active codes for the same (purpose, email). */
  createEmailCode(input: {
    purpose: "register" | "password_reset" | "bind_email";
    email: string;
    userId?: string | null;
    ttlSeconds?: number;
  }): string {
    const email = normalizeEmail(input.email);
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const current = now();
    const expiresAt = current + (input.ttlSeconds ?? 15 * 60);
    const id = "ec_" + randomBytes(12).toString("hex");
    this.transaction(() => {
      this.run(
        "UPDATE auth_email_codes SET consumed_at=? WHERE purpose=? AND email=? AND consumed_at IS NULL",
        current,
        input.purpose,
        email,
      );
      this.run(
        "INSERT INTO auth_email_codes(id,purpose,email,user_id,code_hash,attempts,max_attempts,expires_at,created_at) VALUES(?,?,?,?,?,0,5,?,?)",
        id,
        input.purpose,
        email,
        input.userId ?? null,
        this.codeHmac(input.purpose, email, code),
        expiresAt,
        current,
      );
    });
    return code;
  }
  private verifyAndConsumeEmailCode(input: {
    purpose: "register" | "password_reset" | "bind_email";
    email: string;
    code: string;
    userId?: string | null;
  }): boolean {
    const email = normalizeEmail(input.email);
    const rawCode = input.code.trim();
    const current = now();
    const row = this.get(
      "SELECT * FROM auth_email_codes WHERE purpose=? AND email=? AND consumed_at IS NULL AND expires_at>? ORDER BY created_at DESC LIMIT 1",
      input.purpose,
      email,
      current,
    );
    if (!row || (input.userId != null && row.user_id !== input.userId)) {
      return false;
    }
    const expected = this.codeHmac(input.purpose, email, rawCode);
    if (!equal(row.code_hash, expected)) {
      const nextAttempts = Number(row.attempts) + 1;
      if (nextAttempts >= Number(row.max_attempts)) {
        this.run("UPDATE auth_email_codes SET attempts=?,consumed_at=? WHERE id=?", nextAttempts, current, row.id);
      } else {
        this.run("UPDATE auth_email_codes SET attempts=? WHERE id=?", nextAttempts, row.id);
      }
      // Return false instead of throwing inside an outer transaction so the attempt increment commits.
      return false;
    }
    this.run("UPDATE auth_email_codes SET consumed_at=? WHERE id=?", current, row.id);
    return true;
  }
  async register(username: string, password: string, displayName: string, locale = "en") {
    return this.registerAccount({ username, password, displayName, locale });
  }
  /** Register a human account under the instance's registration mode and optional email verification. */
  async registerAccount(input: {
    username?: string;
    email?: string;
    emailCode?: string;
    inviteCode?: string;
    password: string;
    displayName?: string;
    locale?: string;
    registrationMode?: RegistrationMode;
    emailVerificationRequired?: boolean;
  }) {
    this.checkAdmission(input.inviteCode);
    const emailRequired = Boolean(input.emailVerificationRequired);
    let email: string | null = null;
    if (emailRequired) {
      if (!input.email?.trim()) {
        throw new IdentityError(422, { code: "email_required", message: "email is required" });
      }
      email = normalizeEmail(input.email);
      if (!input.emailCode?.trim()) {
        throw new IdentityError(422, { code: "email_code_required", message: "verification code is required" });
      }
    } else if (input.email?.trim()) {
      email = normalizeEmail(input.email);
    }

    const explicitUsername = input.username?.trim() ?? "";
    if (!explicitUsername && !email) {
      throw new IdentityError(422, "username must be non-empty");
    }
    if (explicitUsername && isReservedUsername(explicitUsername)) {
      throw new IdentityError(422, "username uses a reserved runtime identity");
    }
    this.assertValidPassword(input.password);
    const hash = await this.passwordWork<string>("hash", input.password);
    const verifiedAt = emailRequired ? new Date().toISOString() : null;

    const outcome = this.transaction(() => {
      if (emailRequired && !this.verifyAndConsumeEmailCode({ purpose: "register", email: email!, code: input.emailCode! })) {
        return { ok: false as const };
      }
      if (email && this.get("SELECT 1 FROM users WHERE lower(email)=?", email)) {
        throw new IdentityError(409, { code: "email_already_exists", message: "email already exists" });
      }
      this.checkAdmission(input.inviteCode);
      const invited = Boolean(input.inviteCode?.trim());
      if (invited) this.consumeInviteCode(input.inviteCode);
      const initialMembershipStatus = invited ? 'active' : this.resolveUninvitedMembershipStatus();
      const finalUsername = explicitUsername || this.allocateUsername(email!.split("@")[0]);
      const finalDisplayName = (input.displayName ?? "").trim() || finalUsername;
      const id = this.nextUserId();
      try {
        this.run(
          "INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,membership_status,email,email_verified_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
          id,
          finalUsername,
          finalDisplayName,
          id,
          hash,
          (input.locale ?? "en").trim() || "en",
          new Date().toISOString(),
          initialMembershipStatus,
          email,
          verifiedAt,
        );
      } catch (error) {
        const msg = String(error);
        if (msg.includes("users.username")) throw new IdentityError(409, "username already exists");
        if (msg.includes("users_email_unique") || msg.includes("users.email"))
          throw new IdentityError(409, { code: "email_already_exists", message: "email already exists" });
        throw error;
      }
      if (invited) {
        this.run(
          "INSERT INTO company_member_events(actor_id,user_id,action) VALUES(?,?,'invite_join')",
          this.soloOwnerId() ?? id,
          id,
        );
      } else if (initialMembershipStatus === 'active') {
        this.run(
          "INSERT INTO company_member_events(actor_id,user_id,action) VALUES(?,?,'open_join')",
          id,
          id,
        );
      }
      return { ok: true as const, pair: this.issuePair(this.user(id)!) };
    });
    if (!outcome.ok) {
      throw new IdentityError(400, { code: "invalid_email_code", message: "verification code is invalid or expired" });
    }
    return outcome.pair;
  }
  /** Return whether the instance has no company initialization and no human accounts yet. */
  isSetupRequired(): boolean {
    if (this.options.soloMode) return false;
    if (this.get("SELECT 1 FROM company_initialization WHERE singleton=1")) return false;
    return !this.get(`SELECT 1 FROM users u WHERE ${humanUserSql("u")} LIMIT 1`);
  }
  /** Idempotently bootstrap or reuse the local personal account for a Desktop Solo IM instance. */
  async soloBootstrapAccount(input: { displayName?: string; locale?: string } = {}) {
    if (!this.options.soloMode) {
      throw new IdentityError(404, "not found");
    }
    const requestedName = (input.displayName ?? "").trim().slice(0, 128);
    const existing = this.get(
      `SELECT u.id FROM users u WHERE ${humanUserSql("u")} ORDER BY u.created_at ASC, u.rowid ASC LIMIT 1`,
    );
    if (existing) {
      return this.transaction(() => {
        const currentUser = this.user(existing.id)!;
        if (requestedName && LEGACY_SOLO_PLACEHOLDER_NAMES.has(currentUser.display_name)) {
          this.run("UPDATE users SET display_name = ? WHERE id = ?", requestedName, existing.id);
          return this.issuePair(this.user(existing.id)!);
        }
        return this.issuePair(currentUser);
      });
    }
    const hash = await this.passwordWork<string>("hash", secret(32));
    return this.transaction(() => {
      const concurrent = this.get(
        `SELECT u.id FROM users u WHERE ${humanUserSql("u")} ORDER BY u.created_at ASC, u.rowid ASC LIMIT 1`,
      );
      if (concurrent) {
        const currentUser = this.user(concurrent.id)!;
        if (requestedName && LEGACY_SOLO_PLACEHOLDER_NAMES.has(currentUser.display_name)) {
          this.run("UPDATE users SET display_name = ? WHERE id = ?", requestedName, concurrent.id);
          return this.issuePair(this.user(concurrent.id)!);
        }
        return this.issuePair(currentUser);
      }
      const locale = (input.locale ?? "").trim() || "zh-CN";
      const finalDisplayName = requestedName || detectFallbackOsDisplayName(locale);
      const finalUsername = this.allocateUsername("local");
      const id = this.nextUserId();
      this.run(
        "INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,membership_status,email,email_verified_at) VALUES(?,?,?,?,?,?,?,'pending',NULL,NULL)",
        id,
        finalUsername,
        finalDisplayName,
        id,
        hash,
        locale,
        new Date().toISOString(),
      );
      this.initializeCompanyInTransaction(id, []);
      this.teamSettings();
      return this.issuePair(this.user(id)!);
    });
  }
  /** Atomically create the first human account and initialize it as the company administrator. */
  async setupInitialAdmin(input: {
    teamName?: string;
    username: string;
    password: string;
    displayName?: string;
    locale?: string;
  }) {
    const finalUsername = input.username.trim();
    if (!finalUsername) {
      throw new IdentityError(422, "username must be non-empty");
    }
    if (isReservedUsername(finalUsername)) {
      throw new IdentityError(422, "username uses a reserved runtime identity");
    }
    this.assertValidPassword(input.password);
    if (!this.isSetupRequired()) {
      throw new IdentityError(409, {
        code: "setup_already_completed",
        message: "initial setup already completed",
      });
    }
    const hash = await this.passwordWork<string>("hash", input.password);
    return this.transaction(() => {
      if (!this.isSetupRequired()) {
        throw new IdentityError(409, {
          code: "setup_already_completed",
          message: "initial setup already completed",
        });
      }
      const finalDisplayName = (input.displayName ?? "").trim() || finalUsername;
      const id = this.nextUserId();
      try {
        this.run(
          "INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,membership_status,email,email_verified_at) VALUES(?,?,?,?,?,?,?,'pending',NULL,NULL)",
          id,
          finalUsername,
          finalDisplayName,
          id,
          hash,
          (input.locale ?? "en").trim() || "en",
          new Date().toISOString(),
        );
      } catch (error) {
        const msg = String(error);
        if (msg.includes("users.username")) throw new IdentityError(409, "username already exists");
        throw error;
      }
      this.initializeCompanyInTransaction(id, []);
      this.updateTeamSettings(this.user(id)!, {name: input.teamName?.trim() || this.teamSettings().name, public_application_enabled:false});
      return this.issuePair(this.user(id)!);
    });
  }
  async login(identifier: string, password: string, userAgent = "") {
    const trimmed = identifier.trim();
    const lowered = trimmed.toLowerCase();
    const snapshot = this.get(
      "SELECT * FROM users WHERE username=? OR (email IS NOT NULL AND lower(email)=?) ORDER BY CASE WHEN username=? THEN 0 ELSE 1 END LIMIT 1",
      trimmed,
      lowered,
      trimmed,
    );
    const verified = await this.passwordWork<boolean>(
      "compare",
      password,
      snapshot?.password_hash || "$2b$12$LQv3c1yqBWVHxkd0LHAkCOYz6TtxaT4eLQiYxL6vO9eCzH8K9vAWe",
    );
    const fresh = snapshot ? this.user(snapshot.id) : undefined;
    if (
      Buffer.byteLength(password) > 72 ||
      !snapshot?.password_hash ||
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
      `SELECT s.* FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.session_id=? AND s.revoked=0 AND s.expires_at>? AND s.epoch=u.auth_epoch AND ${humanUserSql("u")}`,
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
  private issuePair(
    user: User,
    meta?: { deviceLabel?: string | null; pairedViaCodeId?: string | null },
  ) {
    const current = now(),
      exp = current + this.refreshTtl,
      jti = randomBytes(24).toString("hex"),
      sid = secret(24);
    this.run(
      "DELETE FROM auth_sessions WHERE session_id IN (SELECT session_id FROM auth_sessions WHERE expires_at<=? LIMIT 100)",
      current,
    );
    this.run(
      "INSERT INTO auth_sessions(session_id,user_id,epoch,refresh_hash,expires_at,device_label,paired_via_code_id,created_at,last_seen_at) VALUES(?,?,?,?,?,?,?,?,?)",
      sid,
      user.id,
      user.auth_epoch,
      digest(jti),
      exp,
      meta?.deviceLabel ?? null,
      meta?.pairedViaCodeId ?? null,
      current,
      current,
    );
    const common = { sub: user.id, sid, epoch: user.auth_epoch, iat: current };
    return {
      access_token: this.issueAccess(user, sid),
      refresh_token: this.sign({ ...common, type: "refresh", exp, jti }),
      user: this.publicUser(user),
    };
  }
  /**
   * Extend a program client session in place without invalidating its refresh credential.
   *
   * Keeping the same `sid` and `jti` makes refresh retries idempotent after dropped responses,
   * timeouts, or process crashes, while logout, suspension, password changes, and device
   * revocation still immediately invalidate every issued refresh JWT for the session.
   */
  private extendProgramSession(user: User, sid: string, jti: string) {
    const current = now(),
      exp = current + this.refreshTtl;
    if (
      this.run(
        "UPDATE auth_sessions SET expires_at=?,last_seen_at=? WHERE session_id=? AND refresh_hash=? AND revoked=0 AND browser_session=0 AND expires_at>? AND epoch=(SELECT auth_epoch FROM users WHERE id=auth_sessions.user_id)",
        exp,
        current,
        sid,
        digest(jti),
        current,
      ).changes !== 1
    )
      throw new IdentityError(401, "session revoked or expired");
    const common = { sub: user.id, sid, epoch: user.auth_epoch, iat: current };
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
    const current = now();
    this.run(
      "UPDATE auth_sessions SET browser_session=1,expires_at=?,last_seen_at=? WHERE session_id=?",
      current + this.refreshTtl,
      current,
      sid,
    );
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
    return this.extendProgramSession(this.user(p.sub)!, p.sid, p.jti);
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
    const current = now();
    this.run("DELETE FROM auth_ws_tickets WHERE expires_at<=?", current);
    if (
      this.run(
        "INSERT INTO auth_ws_tickets(ticket_hash,session_id,expires_at) SELECT ?,s.session_id,? FROM auth_sessions s JOIN users u ON u.id=s.user_id WHERE s.session_id=? AND s.revoked=0 AND s.epoch=u.auth_epoch AND s.expires_at>? AND u.membership_status='active'",
        digest(ticket),
        current + 30,
        sid,
        current,
      ).changes !== 1
    )
      throw new IdentityError(401, "inactive session");
    this.run("UPDATE auth_sessions SET last_seen_at=? WHERE session_id=?", current, sid);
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
  private initializeCompanyInTransaction(adminId: string, activeIds: string[] = []) {
    const members = [...new Set([adminId, ...activeIds])].sort(),
      encoded = serializeIdentityJson(members);
    const existing = this.get("SELECT * FROM company_initialization WHERE singleton=1");
    if (existing) {
      if (existing.admin_id !== adminId || existing.active_ids !== encoded)
        throw new IdentityError(409, "company already initialized with a different member list");
      return;
    }
    for (const id of members)
      if (!isHumanAccount(this.db, this.user(id)))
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
  }
  initializeCompany(adminId: string, activeIds: string[] = []) {
    this.transaction(() => {
      this.initializeCompanyInTransaction(adminId, activeIds);
    });
  }
  transition(actorId: string, userId: string, rawAction: string): User {
    let withdrawals: ChatMessage[] = [];
    const result = this.transaction(() => {
      const actor = this.user(actorId),
        target = this.user(userId);
      if (!actor?.is_company_admin || actor.membership_status !== "active")
        throw new IdentityError(403, "company administrator required");
      if (!isHumanAccount(this.db, target)) throw new IdentityError(404, "member not found");
      const operation = identityHttp.changeMember.params.safeParse({user_id:userId, action:rawAction});
      if (!operation.success) throw new IdentityError(404, "unknown membership operation");
      const { action } = operation.data;
      const before=captureTaskContextAccess(this.db);
      let next: string;
      if (action === "approve") {
        if (!["pending", "active"].includes(target.membership_status))
          throw new IdentityError(409, "only pending members can be approved");
        next = "active";
        this.run("UPDATE users SET membership_status='active' WHERE id=?", userId);
      } else if (action === "reject") {
        if (target.membership_status !== 'pending') throw new IdentityError(409,'only pending members can be rejected');
        next = 'rejected';
        this.run("UPDATE users SET membership_status='rejected' WHERE id=?",userId);
      } else if (action === "suspend") {
        if (this.teamRole(target) === "owner") throw new IdentityError(409, "cannot suspend the team owner");
        if (!['active','suspended'].includes(target.membership_status))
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
          this.run(
            "UPDATE node_binding_state SET node_epoch=node_epoch+1,runtime_token_hash=NULL WHERE owner_id=?",
            target.owner_id,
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
      withdrawals = revokeLostTaskContextAccess(this.db,before,actorId,this.options.queueTaskNotice);
      return this.user(userId)!;
    });
    if (withdrawals.length) this.publishWithdrawals?.(withdrawals);
    return result;
  }
  /** Admit a waiting or rejected applicant using one atomic invite consumption. */
  redeemInvite(userId: string, code: string): User {
    return this.transaction(() => {
      const user=this.user(userId);
      if (!user || !['pending','rejected'].includes(user.membership_status)) throw new IdentityError(409,'only waiting applicants can redeem an invitation');
      this.consumeInviteCode(code);
      this.run("UPDATE users SET membership_status='active' WHERE id=?",userId);
      this.run("INSERT INTO company_member_events(actor_id,user_id,action) VALUES(?,?,'invite_join')",userId,userId);
      return this.user(userId)!;
    });
  }
  /** Find a human account that owns a verified email address, if any. */
  findUserByVerifiedEmail(rawEmail: string): User | undefined {
    const email = normalizeEmail(rawEmail);
    const row = this.get(
      `SELECT u.id FROM users u WHERE lower(u.email)=? AND u.email_verified_at IS NOT NULL AND ${humanUserSql("u")} LIMIT 1`,
      email,
    );
    return row ? this.user(row.id) : undefined;
  }
  /** Reset a user's password via 6-digit email verification code and revoke all existing sessions. */
  async confirmPasswordResetByEmail(rawEmail: string, code: string, newPassword: string): Promise<{ userId: string; email: string; locale: string }> {
    const email = normalizeEmail(rawEmail);
    this.assertValidPassword(newPassword);
    const hash = await this.passwordWork<string>("hash", newPassword);
    const outcome = this.transaction(() => {
      if (!this.verifyAndConsumeEmailCode({ purpose: "password_reset", email, code })) {
        return { ok: false as const };
      }
      const target = this.findUserByVerifiedEmail(email);
      if (!target) {
        return { ok: false as const };
      }
      this.run("UPDATE users SET password_hash=? WHERE id=?", hash, target.id);
      this.revokeAllUserSessions(target.id);
      return { ok: true as const, value: { userId: target.id, email, locale: target.locale } };
    });
    if (!outcome.ok) {
      throw new IdentityError(400, { code: "invalid_email_code", message: "verification code is invalid or expired" });
    }
    return outcome.value;
  }
  /** Create a 15-minute single-use password reset link for an eligible human account. */
  createPasswordResetLink(
    targetUserId: string,
    createdBy: string,
    publicUrl: string,
    options: { requireCompanyMember: boolean },
  ): { reset_url: string; expires_at: string } {
    const target = this.user(targetUserId);
    if (!isHumanAccount(this.db, target)) {
      throw new IdentityError(404, "member not found");
    }
    if (options.requireCompanyMember) {
      if (target!.membership_status === 'rejected') {
        throw new IdentityError(404, "member not found");
      }
      if (target!.membership_status === "suspended") {
        throw new IdentityError(409, { code: "member_suspended", message: "cannot reset password for a suspended member" });
      }
    }
    const rawToken = secret(32);
    const current = now();
    const expiresAt = current + 15 * 60;
    this.run(
      "INSERT INTO auth_password_reset_links(token_hash,user_id,created_by,expires_at,created_at) VALUES(?,?,?,?,?)",
      digest(rawToken),
      target!.id,
      createdBy,
      expiresAt,
      current,
    );
    return {
      reset_url: `${publicUrl.replace(/\/$/, "")}/reset-password#token=${rawToken}`,
      expires_at: new Date(expiresAt * 1000).toISOString(),
    };
  }
  /** Create a 15-minute single-use password reset link by username or email (for host CLI ops). */
  createPasswordResetLinkByIdentifier(identifier: string, createdBy: string, publicUrl: string): { reset_url: string; expires_at: string; username: string } {
    const trimmed = identifier.trim();
    const row = this.get(
      `SELECT u.id,u.username FROM users u WHERE (u.username=? OR (u.email IS NOT NULL AND lower(u.email)=?)) AND ${humanUserSql("u")} LIMIT 1`,
      trimmed,
      trimmed.toLowerCase(),
    );
    if (!row) throw new IdentityError(404, "user not found");
    const link = this.createPasswordResetLink(row.id, createdBy, publicUrl, { requireCompanyMember: false });
    return { ...link, username: row.username };
  }
  /** Check whether a one-time password reset link token is currently valid. */
  inspectPasswordResetLink(rawToken: string): { valid: true; username: string; display_name: string; expires_at: string } {
    const row = this.get(
      `SELECT l.expires_at,u.username,u.display_name FROM auth_password_reset_links l JOIN users u ON u.id=l.user_id WHERE l.token_hash=? AND l.consumed_at IS NULL AND l.expires_at>? AND ${humanUserSql("u")}`,
      digest(rawToken.trim()),
      now(),
    );
    if (!row) {
      throw new IdentityError(410, { code: "reset_link_invalid", message: "reset link is invalid or expired" });
    }
    return {
      valid: true,
      username: row.username,
      display_name: row.display_name,
      expires_at: new Date(Number(row.expires_at) * 1000).toISOString(),
    };
  }
  /** Consume a one-time password reset link, set the new password, and revoke all existing sessions. */
  async confirmPasswordResetByLink(rawToken: string, newPassword: string): Promise<{ userId: string }> {
    this.assertValidPassword(newPassword);
    const hash = await this.passwordWork<string>("hash", newPassword);
    const tokenHash = digest(rawToken.trim());
    return this.transaction(() => {
      const current = now();
      const row = this.get(
        `SELECT l.user_id FROM auth_password_reset_links l JOIN users u ON u.id=l.user_id WHERE l.token_hash=? AND l.consumed_at IS NULL AND l.expires_at>? AND ${humanUserSql("u")}`,
        tokenHash,
        current,
      );
      if (!row) {
        throw new IdentityError(410, { code: "reset_link_invalid", message: "reset link is invalid or expired" });
      }
      const updated = this.run(
        "UPDATE auth_password_reset_links SET consumed_at=? WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?",
        current,
        tokenHash,
        current,
      );
      if (updated.changes !== 1) {
        throw new IdentityError(410, { code: "reset_link_invalid", message: "reset link is invalid or expired" });
      }
      this.run("UPDATE users SET password_hash=? WHERE id=?", hash, row.user_id);
      this.revokeAllUserSessions(row.user_id);
      return { userId: row.user_id };
    });
  }
  /** Change an existing password or set an initial password for an OAuth-only account, rotating sessions. */
  async changePassword(userId: string, currentPassword: string | undefined, newPassword: string) {
    this.assertValidPassword(newPassword);
    const snapshot = this.user(userId);
    if (!snapshot || !isHumanAccount(this.db, snapshot)) {
      throw new IdentityError(401, "invalid session");
    }
    if (snapshot.password_hash) {
      if (!currentPassword) {
        throw new IdentityError(400, { code: "current_password_required", message: "current password is required" });
      }
      const ok = Buffer.byteLength(currentPassword) <= 72
        && await this.passwordWork<boolean>("compare", currentPassword, snapshot.password_hash);
      if (!ok) {
        throw new IdentityError(400, { code: "invalid_current_password", message: "current password is incorrect" });
      }
    }
    const nextHash = await this.passwordWork<string>("hash", newPassword);
    return this.transaction(() => {
      const fresh = this.user(userId);
      if (!fresh || fresh.auth_epoch !== snapshot.auth_epoch) {
        throw new IdentityError(401, "session revoked or expired");
      }
      this.run("UPDATE users SET password_hash=? WHERE id=?", nextHash, userId);
      this.revokeAllUserSessions(userId);
      const updated = this.user(userId)!;
      return { pair: this.issuePair(updated), userId };
    });
  }
  /** Confirm binding or changing an authenticated user's verified email address. */
  confirmBindEmail(userId: string, rawEmail: string, code: string): void {
    const email = normalizeEmail(rawEmail);
    const ok = this.transaction(() => {
      if (!this.verifyAndConsumeEmailCode({ purpose: "bind_email", email, code, userId })) {
        return false;
      }
      const clash = this.get("SELECT id FROM users WHERE lower(email)=? AND id!=?", email, userId);
      if (clash) {
        throw new IdentityError(409, { code: "email_already_exists", message: "email already exists" });
      }
      this.run(
        "UPDATE users SET email=?,email_verified_at=? WHERE id=?",
        email,
        new Date().toISOString(),
        userId,
      );
      return true;
    });
    if (!ok) {
      throw new IdentityError(400, { code: "invalid_email_code", message: "verification code is invalid or expired" });
    }
  }
  /** Read an authenticated user's security summary including email, password status, and linked OAuth accounts. */
  getAccountSecurity(userId: string, availableOAuthProviders: OAuthProviderName[], emailEnabled: boolean): AccountSecurity {
    const u = this.user(userId);
    if (!u) throw new IdentityError(401, "invalid session");
    const linked = this.all(
      "SELECT provider,provider_email,created_at FROM user_oauth_accounts WHERE user_id=? ORDER BY created_at, provider",
      userId,
    ).map(row => ({
      provider: row.provider as OAuthProviderName,
      provider_email: row.provider_email ?? null,
      created_at: String(row.created_at),
    }));
    return {
      email: u.email ?? null,
      email_verified: Boolean(u.email && u.email_verified_at),
      has_password: Boolean(u.password_hash),
      oauth_providers: linked,
      available_oauth_providers: availableOAuthProviders,
      email_enabled: emailEnabled,
      desktop_oauth_supported: true,
    };
  }
  /** Persist a 10-minute single-use OAuth state record and return the raw state token. */
  createOAuthState(input: {
    provider: OAuthProviderName;
    intent: "login" | "link";
    clientType: OAuthClient;
    codeVerifier: string;
    userId?: string | null;
    returnTo?: string | null;
    inviteCode?: string | null;
    locale?: string;
    nonceHash?: string | null;
    desktopNonce?: string | null;
  }): string {
    const rawState = secret(24);
    const current = now();
    this.run("DELETE FROM auth_oauth_states WHERE expires_at<=?", current);
    this.run(
      "INSERT INTO auth_oauth_states(state_hash,provider,intent,client_type,code_verifier,user_id,return_to,invite_code,locale,nonce_hash,desktop_nonce,expires_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
      digest(rawState),
      input.provider,
      input.intent,
      input.clientType,
      input.codeVerifier,
      input.userId ?? null,
      input.returnTo ?? null,
      input.inviteCode?.trim() || null,
      (input.locale ?? "en").trim() || "en",
      input.nonceHash ?? null,
      input.desktopNonce ?? null,
      current + 10 * 60,
      current,
    );
    return rawState;
  }
  /** Atomically consume an OAuth state token, verifying provider and optional browser CSRF nonce. */
  consumeOAuthState(rawState: string, provider: OAuthProviderName, nonceCookieValue?: string): Row | undefined {
    const stateHash = digest(rawState);
    const current = now();
    return this.transaction(() => {
      const row = this.get(
        "SELECT * FROM auth_oauth_states WHERE state_hash=? AND provider=? AND consumed_at IS NULL AND expires_at>?",
        stateHash,
        provider,
        current,
      );
      if (!row) return undefined;
      if (row.client_type === "web") {
        if (!row.nonce_hash || !nonceCookieValue || !equal(row.nonce_hash, digest(nonceCookieValue))) {
          return undefined;
        }
      }
      const updated = this.run(
        "UPDATE auth_oauth_states SET consumed_at=? WHERE state_hash=? AND consumed_at IS NULL",
        current,
        stateHash,
      );
      return updated.changes === 1 ? row : undefined;
    });
  }
  /** Resolve an OAuth login/signup callback into a 30-second one-time session exchange code. */
  completeOAuthLogin(input: {
    profile: OAuthProfile;
    clientType: OAuthClient;
    returnTo: string;
    inviteCode?: string | null;
    locale: string;
    registrationMode: RegistrationMode;
  }): { ok: true; code: string } | { ok: false; errorCode: string } {
    const { profile } = input;
    return this.transaction(() => {
      const existingLink = this.get(
        "SELECT user_id FROM user_oauth_accounts WHERE provider=? AND provider_user_id=?",
        profile.provider,
        profile.providerUserId,
      );
      let userId: string | undefined = existingLink?.user_id;
      let isNewUser = false;

      if (!userId) {
        if (!profile.email || !profile.emailVerified) {
          return { ok: false as const, errorCode: "missing_verified_email" };
        }
        const normalizedEmail = normalizeEmail(profile.email);
        const existingEmailUser = this.get("SELECT * FROM users WHERE lower(email)=?", normalizedEmail);
        if (existingEmailUser) {
          if (!existingEmailUser.email_verified_at) {
            return { ok: false as const, errorCode: "email_unverified_conflict" };
          }
          const sameProviderBound = this.get(
            "SELECT id FROM user_oauth_accounts WHERE user_id=? AND provider=?",
            existingEmailUser.id,
            profile.provider,
          );
          if (sameProviderBound) {
            return { ok: false as const, errorCode: "oauth_already_linked" };
          }
          userId = existingEmailUser.id;
          this.run(
            "INSERT INTO user_oauth_accounts(id,user_id,provider,provider_user_id,provider_email,created_at) VALUES(?,?,?,?,?,?)",
            "oa_" + randomBytes(10).toString("hex"),
            userId!,
            profile.provider,
            profile.providerUserId,
            normalizedEmail,
            new Date().toISOString(),
          );
        } else {
          const invited = Boolean(input.inviteCode?.trim());
          try {
            this.checkAdmission(input.inviteCode);
            if (invited) this.consumeInviteCode(input.inviteCode);
          } catch (error) {
            if (!(error instanceof IdentityError)) throw error;
            return {ok:false as const,errorCode: invited ? 'invite_invalid' : 'invite_required'};
          }
          const initialMembershipStatus = invited ? 'active' : this.resolveUninvitedMembershipStatus();
          userId = this.nextUserId();
          const username = this.allocateUsername(profile.usernameHint ?? normalizedEmail.split("@")[0]);
          const displayName = (profile.displayName ?? "").trim().slice(0, 128) || username;
          const timestamp = new Date().toISOString();
          this.run(
            "INSERT INTO users(id,username,display_name,owner_id,password_hash,locale,created_at,membership_status,email,email_verified_at) VALUES(?,?,?,?,NULL,?,?,?,?,?)",
            userId,
            username,
            displayName,
            userId,
            input.locale.trim() || "en",
            timestamp,
            initialMembershipStatus,
            normalizedEmail,
            timestamp,
          );
          if (invited) {
            this.run(
              "INSERT INTO company_member_events(actor_id,user_id,action) VALUES(?,?,'invite_join')",
              this.soloOwnerId() ?? userId,
              userId,
            );
          } else if (initialMembershipStatus === 'active') {
            this.run(
              "INSERT INTO company_member_events(actor_id,user_id,action) VALUES(?,?,'open_join')",
              userId,
              userId,
            );
          }
          this.run(
            "INSERT INTO user_oauth_accounts(id,user_id,provider,provider_user_id,provider_email,created_at) VALUES(?,?,?,?,?,?)",
            "oa_" + randomBytes(10).toString("hex"),
            userId,
            profile.provider,
            profile.providerUserId,
            normalizedEmail,
            timestamp,
          );
          isNewUser = true;
        }
      }

      const rawCode = secret(24);
      const current = now();
      this.run("DELETE FROM auth_oauth_exchanges WHERE expires_at<=?", current);
      this.run(
        "INSERT INTO auth_oauth_exchanges(code_hash,user_id,client_type,is_new_user,return_to,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
        digest(rawCode),
        userId!,
        input.clientType,
        Number(isNewUser),
        input.returnTo,
        current + 30,
        current,
      );
      return { ok: true as const, code: rawCode };
    });
  }
  /** Link an OAuth provider identity to an already authenticated user account. */
  completeOAuthLink(userId: string, profile: OAuthProfile): { ok: true } | { ok: false; errorCode: string } {
    return this.transaction(() => {
      const u = this.user(userId);
      if (!u || !isHumanAccount(this.db, u)) {
        return { ok: false as const, errorCode: "oauth_state_invalid" };
      }
      const existingProvider = this.get(
        "SELECT user_id FROM user_oauth_accounts WHERE provider=? AND provider_user_id=?",
        profile.provider,
        profile.providerUserId,
      );
      if (existingProvider && existingProvider.user_id !== userId) {
        return { ok: false as const, errorCode: "oauth_already_linked" };
      }
      if (existingProvider && existingProvider.user_id === userId) {
        return { ok: true as const };
      }
      const alreadyHasProvider = this.get(
        "SELECT 1 FROM user_oauth_accounts WHERE user_id=? AND provider=?",
        userId,
        profile.provider,
      );
      if (alreadyHasProvider) {
        return { ok: false as const, errorCode: "oauth_already_linked" };
      }
      this.run(
        "INSERT INTO user_oauth_accounts(id,user_id,provider,provider_user_id,provider_email,created_at) VALUES(?,?,?,?,?,?)",
        "oa_" + randomBytes(10).toString("hex"),
        userId,
        profile.provider,
        profile.providerUserId,
        profile.email ? profile.email.trim().toLowerCase() : null,
        new Date().toISOString(),
      );
      return { ok: true as const };
    });
  }
  /** Atomically exchange a 30-second one-time OAuth code for a session bound to the matching client_type. */
  exchangeOAuthCode(rawCode: string, clientType: OAuthClient) {
    const codeHash = digest(rawCode.trim());
    const current = now();
    return this.transaction(() => {
      const row = this.get(
        "SELECT * FROM auth_oauth_exchanges WHERE code_hash=? AND consumed_at IS NULL AND expires_at>?",
        codeHash,
        current,
      );
      if (!row || row.client_type !== clientType) {
        throw new IdentityError(401, { code: "oauth_code_invalid", message: "oauth exchange code is invalid or expired" });
      }
      const updated = this.run(
        "UPDATE auth_oauth_exchanges SET consumed_at=? WHERE code_hash=? AND consumed_at IS NULL",
        current,
        codeHash,
      );
      if (updated.changes !== 1) {
        throw new IdentityError(401, { code: "oauth_code_invalid", message: "oauth exchange code is invalid or expired" });
      }
      const user = this.user(row.user_id);
      if (!user || !isHumanAccount(this.db, user)) {
        throw new IdentityError(401, "account unavailable");
      }
      const pair = this.issuePair(user);
      return {
        ...pair,
        is_new_user: Boolean(row.is_new_user),
        return_to: row.return_to ?? null,
      };
    });
  }
  /** Unlink a third-party OAuth provider while preventing removal of the last sign-in method. */
  unlinkOAuthAccount(userId: string, provider: OAuthProviderName): void {
    this.transaction(() => {
      const user = this.user(userId);
      if (!user) throw new IdentityError(401, "invalid session");
      const linked = this.all(
        "SELECT provider FROM user_oauth_accounts WHERE user_id=?",
        userId,
      ).map(r => r.provider as string);
      if (!linked.includes(provider)) {
        throw new IdentityError(404, "oauth provider not linked");
      }
      const remainingOAuth = linked.filter(p => p !== provider).length;
      if (!user.password_hash && remainingOAuth === 0) {
        throw new IdentityError(409, {
          code: "last_auth_method",
          message: "cannot unlink the last sign-in method; set a password or link another provider first",
        });
      }
      this.run("DELETE FROM user_oauth_accounts WHERE user_id=? AND provider=?", userId, provider);
    });
  }
  private formatInviteRow(row: Row, publicUrl: string): InviteCodeItem {
    const current = now();
    let status: InviteCodeItem["status"] = "active";
    if (row.revoked_at != null) status = "revoked";
    else if (row.expires_at != null && row.expires_at <= current) status = "expired";
    else if (row.max_uses != null && row.use_count >= row.max_uses) status = "exhausted";
    const teamName = this.teamSettings().name.trim();
    const teamSuffix = teamName ? `&team=${encodeURIComponent(teamName)}` : "";
    return {
      id: row.id,
      code: row.code,
      invite_url: `${publicUrl.replace(/\/$/, "")}/register?invite=${encodeURIComponent(row.code)}${teamSuffix}`,
      note: row.note ?? "",
      created_by: row.created_by,
      max_uses: row.max_uses ?? null,
      use_count: Number(row.use_count ?? 0),
      expires_at: row.expires_at != null ? new Date(Number(row.expires_at) * 1000).toISOString() : null,
      revoked_at: row.revoked_at != null ? new Date(Number(row.revoked_at) * 1000).toISOString() : null,
      created_at: new Date(Number(row.created_at) * 1000).toISOString(),
      status,
    };
  }
  private inviteMetadata(row: Row, actorId: string): ProtectedInvite {
    const {code, invite_url, ...metadata} = this.formatInviteRow(row, "");
    return {...metadata, can_claim: metadata.status === "active" && row.created_by === actorId && row.owner_user_id === actorId};
  }

  /** Metadata for PA-created invitations never includes a redeemable credential. */
  protectedInvites(actorId: string): ProtectedInvite[] {
    return this.all(`SELECT i.*, p.owner_user_id FROM auth_invite_codes i JOIN pa_protected_invites p
      ON p.invite_id=i.id ORDER BY i.created_at DESC, i.id DESC`).map(row => this.inviteMetadata(row, actorId));
  }

  private protectedInviteRow(id: string) {
    const row = this.get(`SELECT i.*, p.owner_user_id FROM auth_invite_codes i JOIN pa_protected_invites p
      ON p.invite_id=i.id WHERE i.id=?`, id);
    if (!row) throw new IdentityError(404, "protected invite not found");
    return row;
  }

  /** Mark the invitation as private in the same transaction that creates the code. */
  createProtectedInvite(actorId: string, input: Parameters<Identity["createInvite"]>[1], publicUrl: string) {
    return this.transaction(() => {
      const created = this.createInvite(actorId, input, publicUrl);
      this.run("INSERT INTO pa_protected_invites(invite_id,owner_user_id) VALUES (?,?)", created.id, actorId);
      return this.inviteMetadata(this.protectedInviteRow(created.id), actorId);
    });
  }

  /** Resolve a live invitation after the caller verifies the intended delivery recipient. */
  usableInvite(id: string, publicUrl: string) {
    const row = this.get("SELECT * FROM auth_invite_codes WHERE id=?", id);
    if (!row) throw new IdentityError(404, "invite not found");
    const invite = this.formatInviteRow(row, publicUrl);
    if (invite.status !== "active") throw new IdentityError(409, "invitation no longer active");
    return invite;
  }

  /** Only the original, still-active administrator can receive a live link. */
  claimProtectedInvite(actorId: string, id: string, publicUrl: string) {
    requireCompanyAdmin(this.user(actorId) ?? {});
    const row = this.protectedInviteRow(id);
    if (row.created_by !== actorId || row.owner_user_id !== actorId) throw new IdentityError(403, "invite owner required");
    return {invite_url: this.usableInvite(id, publicUrl).invite_url};
  }

  /** All current administrators can revoke, without receiving any credential. */
  revokeProtectedInvite(actorId: string, id: string): ProtectedInvite {
    requireCompanyAdmin(this.user(actorId) ?? {});
    this.protectedInviteRow(id);
    this.run("UPDATE auth_invite_codes SET revoked_at=? WHERE id=? AND revoked_at IS NULL", now(), id);
    return this.inviteMetadata(this.protectedInviteRow(id), actorId);
  }

  /** Legacy clients expect full credentials. Exclude all protected invitations here and on revoke. */
  listInvites(publicUrl: string): InviteCodeItem[] {
    return this.all("SELECT * FROM auth_invite_codes WHERE NOT EXISTS (SELECT 1 FROM pa_protected_invites WHERE invite_id=auth_invite_codes.id) ORDER BY created_at DESC, id DESC").map(row =>
      this.formatInviteRow(row, publicUrl),
    );
  }
  /** Create a new registration invite code with optional usage cap and expiration. */
  createInvite(
    actorId: string,
    input: { note?: string; maxUses?: number | null; expiresInHours?: number | null },
    publicUrl: string,
  ): InviteCodeItem {
    const id = "inv_" + randomBytes(8).toString("hex");
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const seg = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join("");
    const code = `${seg()}-${seg()}`;
    const current = now();
    const expiresAt = input.expiresInHours ? current + input.expiresInHours * 3600 : null;
    this.run(
      "INSERT INTO auth_invite_codes(id,code,note,created_by,max_uses,use_count,expires_at,created_at) VALUES(?,?,?,?,?,0,?,?)",
      id,
      code,
      (input.note ?? "").trim().slice(0, 128),
      actorId,
      input.maxUses ?? null,
      expiresAt,
      current,
    );
    return this.formatInviteRow(this.get("SELECT * FROM auth_invite_codes WHERE id=?", id)!, publicUrl);
  }
  /** Revoke a registration invite code immediately. */
  revokeInvite(inviteId: string, publicUrl: string): InviteCodeItem {
    const existing = this.get("SELECT * FROM auth_invite_codes WHERE id=? AND NOT EXISTS (SELECT 1 FROM pa_protected_invites WHERE invite_id=auth_invite_codes.id)", inviteId);
    if (!existing) throw new IdentityError(404, "invite code not found");
    if (existing.revoked_at == null) {
      this.run("UPDATE auth_invite_codes SET revoked_at=? WHERE id=?", now(), inviteId);
    }
    return this.formatInviteRow(this.get("SELECT * FROM auth_invite_codes WHERE id=?", inviteId)!, publicUrl);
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
      "SELECT s.* FROM node_binding_state s JOIN nodes n ON n.node_id=s.node_id AND n.owner_id=s.owner_id AND n.revoked_at IS NULL JOIN users u ON u.owner_id=s.owner_id AND u.membership_status='active' WHERE s.runtime_token_hash=?",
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
      const node = this.get("SELECT owner_id,revoked_at FROM nodes WHERE node_id=?", input.node_id),
        key = this.get("SELECT * FROM node_credential_keys WHERE node_id=?", input.node_id);
      if (node && node.revoked_at == null && !key) {
        throw new IdentityError(409, "device requires offline local enrollment");
      }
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
  private requireChannelReader(nodeId: string, dualReader: boolean) {
    if (!dualReader && this.get(
      "SELECT 1 FROM agent_channels WHERE node_id=? AND json_extract(credential_envelope_json,'$.version')=2", nodeId,
    )) throw new IdentityError(409, "请先更新这台电脑的客户端，以恢复已加密的通道配置。");
  }
  devicePrepare(id: string, token: string, dualReader = false): Row {
    return this.transaction(() => {
      const op = this.operation(id, token);
      this.requireChannelReader(op.node_id,dualReader);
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
  deviceCommit(id: string, token: string, proof: string, envelopes: Row, dualReader = false) {
    let withdrawals: ChatMessage[] = [];
    const result = this.transaction(() => {
      const op = this.operation(id, token);
      this.requireChannelReader(op.node_id,dualReader);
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
      if (op.expected_owner!==user.owner_id && this.get("SELECT 1 FROM agent_deletions WHERE node_id=? AND state!='deleted' AND (state!='failed' OR purged=1)",op.node_id))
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
          envelope.version !== JSON.parse(channel.credential_envelope_json).version ||
          (envelope.version === 2 && !secretEnvelopeSchema.safeParse(envelope).success) ||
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
      // Preserve the old owner's history before changing the Agents' current owner.
      if (op.expected_owner && op.expected_owner !== user.owner_id) {
        const oldOwner = ownerAccount(this.db,op.expected_owner);
        if (oldOwner) {
          const chats = this.all(`SELECT c.id,c.type FROM conversations c
            WHERE c.external_source IS NULL AND c.visibility='private'
            AND EXISTS(SELECT 1 FROM conversation_participants p JOIN users u ON u.id=p.user_id
              JOIN agent_profiles a ON u.username='agent:'||a.agent_id
              WHERE p.conversation_id=c.id AND a.node_id=? AND a.owner_id=?)
            AND NOT EXISTS(SELECT 1 FROM conversation_participants p JOIN users u ON u.id=p.user_id
              WHERE p.conversation_id=c.id AND u.id!=? AND NOT EXISTS(
                SELECT 1 FROM agent_profiles a WHERE u.username='agent:'||a.agent_id AND a.owner_id=?))`,
            op.node_id,op.expected_owner,oldOwner.id,op.expected_owner);
          for (const chat of chats) {
            this.run('INSERT OR IGNORE INTO conversation_historical_readers VALUES(?,?,?)',chat.id,oldOwner.id,new Date().toISOString());
            this.run(`DELETE FROM conversation_participants WHERE conversation_id=? AND user_id IN (
              SELECT u.id FROM users u JOIN agent_profiles a ON u.username='agent:'||a.agent_id WHERE a.node_id=? AND a.owner_id=?)`,chat.id,op.node_id,op.expected_owner);
            if (chat.type==='direct') this.run('UPDATE conversations SET direct_key=NULL WHERE id=?',chat.id);
          }
        }
      }
      const createdAtIso = new Date().toISOString();
      this.run(
        "INSERT INTO nodes(node_id,node_name,owner_id,status,relay_enabled,created_at,revoked_at) VALUES(?,?,?,'offline',1,?,NULL) ON CONFLICT(node_id) DO UPDATE SET node_name=excluded.node_name,owner_id=excluded.owner_id,status='offline',relay_enabled=1,created_at=COALESCE(nodes.created_at,excluded.created_at),revoked_at=NULL",
        op.node_id,
        op.node_name,
        user.owner_id,
        createdAtIso,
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
      this.run("UPDATE users SET owner_id=? WHERE username IN (SELECT 'agent:'||agent_id FROM agent_profiles WHERE node_id=? AND NOT EXISTS (SELECT 1 FROM agent_deletions d WHERE d.agent_id=agent_profiles.agent_id AND d.state='deleted'))", user.owner_id, op.node_id);
      this.run(
        "UPDATE channel_manifest_heads SET manifest_revision=manifest_revision+1 WHERE node_id=?",
        op.node_id,
      );
      this.run(
        "INSERT INTO node_credential_keys VALUES(?,?,?,'X25519-HKDF-SHA256-AES-256-GCM',?,datetime('now')) ON CONFLICT(node_id) DO UPDATE SET owner_id=excluded.owner_id,key_id=excluded.key_id,public_key=excluded.public_key,updated_at=excluded.updated_at",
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
      withdrawals = revokeLostTaskContextAccess(this.db,before,user.id,this.options.queueTaskNotice);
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
  deviceRecover(id: string, token: string, dualReader = false): Row {
    const op = this.operation(id, token);
    this.requireChannelReader(op.node_id,dualReader);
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
  deviceRecoverDevice(id: string, token: string, dualReader = false) {
    return this.transaction(() => {
      const op = this.operation(id, token);
      this.requireChannelReader(op.node_id,dualReader);
      if (op.state !== "awaiting_account")
        throw new IdentityError(409, "fresh device proof required");
      const node = this.get(
        "SELECT revoked_at FROM nodes WHERE node_id=?",
        op.node_id,
      );
      if (!node || node.revoked_at != null)
        throw new IdentityError(409, "binding runtime revoked");
      const registeredKey = this.get(
        "SELECT key_id,public_key FROM node_credential_keys WHERE node_id=?",
        op.node_id,
      );
      if (
        !registeredKey ||
        registeredKey.key_id !== op.key_id ||
        registeredKey.public_key !== op.public_key
      )
        throw new IdentityError(409, "binding runtime revoked");
      const row = this.get(
        "SELECT s.*,u.id AS user_id FROM node_binding_state s JOIN users u ON u.owner_id=s.owner_id AND u.membership_status='active' WHERE s.node_id=?",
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

  private assertSoloOwner(user: User): void {
    if (!this.options.soloMode) {
      throw new IdentityError(403, {
        code: "solo_mode_required",
        message: "this operation is only available in Solo mode",
      });
    }
    const ownerId = this.soloOwnerId();
    if (!ownerId || user.id !== ownerId) {
      throw new IdentityError(403, {
        code: "solo_owner_required",
        message: "only the Solo workspace owner may perform this operation",
      });
    }
  }

  /** Sync exact external allowed origins, active share_origin, and primary_host_node_id from the Desktop host. */
  updateSoloAccessPolicy(input: SoloAccessPolicyInput): { ok: true } {
    if (!this.options.soloMode) {
      throw new IdentityError(404, "not found");
    }
    const normalizedOrigins = [...new Set(input.allowed_origins.map((raw) => normalizeSoloOrigin(raw, "invalid_allowed_origin")))];
    const hasShareOrigin = input.share_origin !== undefined;
    const normalizedShareOrigin =
      input.share_origin == null ? null : normalizeSoloOrigin(input.share_origin, "invalid_share_origin");
    const hasPrimaryNode = input.primary_host_node_id !== undefined;
    const normalizedPrimaryNode =
      input.primary_host_node_id == null ? null : input.primary_host_node_id.trim() || null;

    this.transaction(() => {
      const current = now();
      const existing = this.get("SELECT * FROM solo_team_hosting WHERE singleton=1");
      const nextShareOrigin = hasShareOrigin ? normalizedShareOrigin : (existing?.share_origin ?? null);
      const nextPrimaryNode = hasPrimaryNode ? normalizedPrimaryNode : (existing?.primary_host_node_id ?? null);
      this.run(
        `INSERT INTO solo_team_hosting(singleton,invite_enabled,active_invite_id,primary_host_node_id,share_origin,allowed_origins_json,updated_at)
         VALUES(1,0,NULL,?,?,?,?)
         ON CONFLICT(singleton) DO UPDATE SET
           primary_host_node_id=excluded.primary_host_node_id,
           share_origin=excluded.share_origin,
           allowed_origins_json=excluded.allowed_origins_json,
           updated_at=excluded.updated_at`,
        nextPrimaryNode,
        nextShareOrigin,
        JSON.stringify(normalizedOrigins),
        current,
      );
    });
    return { ok: true };
  }

  /** Issue a 10-minute single-use 60-bit pairing code and SVG QR for a mobile client or secondary node. */
  async createSoloPairing(ownerUser: User, input: CreateSoloPairingInput): Promise<SoloPairingResponse> {
    this.assertSoloOwner(ownerUser);
    const shareOrigin = normalizeSoloOrigin(input.share_origin, "invalid_share_origin");
    const seg = () =>
      Array.from({ length: 4 }, () => SOLO_PAIRING_ALPHABET[randomInt(SOLO_PAIRING_ALPHABET.length)]!).join("");
    const code = `CRWD-${seg()}-${seg()}-${seg()}`;
    const pairingId = "pair_" + randomBytes(10).toString("hex");
    const current = now();
    const expiresAt = current + 600;
    const label = (input.label ?? "").trim().slice(0, 128);

    this.transaction(() => {
      this.run("DELETE FROM solo_pairing_codes WHERE expires_at<=? AND consumed_at IS NULL", current - 86400);
      this.run(
        "INSERT INTO solo_pairing_codes(id,code_hash,kind,owner_user_id,label,expires_at,created_at) VALUES(?,?,?,?,?,?,?)",
        pairingId,
        digest(code),
        input.kind,
        ownerUser.id,
        label,
        expiresAt,
        current,
      );
    });

    const isNode = input.kind === "node";
    const pairUrl = isNode ? `${shareOrigin}/pair?kind=node#code=${code}` : `${shareOrigin}/pair#code=${code}`;
    const iosDeepLink = isNode ? null : `crewden://pair?im=${encodeURIComponent(shareOrigin)}&code=${code}`;
    const desktopDeepLink = isNode
      ? `crewden-desktop://pair-node?im=${encodeURIComponent(shareOrigin)}&code=${code}`
      : null;
    const cliCommand = isNode
      ? `curl -fsSL '${shareOrigin}/install.sh' -o /tmp/crewden-node-install.sh && bash /tmp/crewden-node-install.sh --pairing-code ${code}`
      : null;
    const qrSvg = await QRCode.toString(pairUrl, { type: "svg", margin: 1 });

    return {
      pairing_id: pairingId,
      kind: input.kind,
      code,
      share_origin: shareOrigin,
      pair_url: pairUrl,
      ios_deep_link: iosDeepLink,
      desktop_deep_link: desktopDeepLink,
      cli_command: cliCommand,
      qr_svg: qrSvg,
      expires_at: expiresAt,
    };
  }

  /** Atomically consume a one-time pairing code and establish an authenticated Owner session. */
  redeemSoloPairing(input: PairRedeemInput, userAgent = "") {
    if (!this.options.soloMode) {
      throw new IdentityError(403, {
        code: "solo_mode_required",
        message: "pairing redemption is only available in Solo mode",
      });
    }
    const codeHash = digest(normalizePairingCode(input.code));
    return this.transaction(() => {
      const current = now();
      const row = this.get("SELECT * FROM solo_pairing_codes WHERE code_hash=?", codeHash);
      if (!row) {
        throw new IdentityError(401, { code: "pairing_code_invalid", message: "pairing code is invalid" });
      }
      if (row.consumed_at != null) {
        throw new IdentityError(409, {
          code: "pairing_code_consumed",
          message: "pairing code has already been used",
        });
      }
      if (Number(row.expires_at) <= current) {
        throw new IdentityError(410, {
          code: "pairing_code_expired",
          message: "pairing code has expired",
        });
      }
      const expectedKind = input.bind_desktop_node === true ? "node" : "client";
      if (row.kind !== expectedKind) {
        throw new IdentityError(409, {
          code: "pairing_code_kind_mismatch",
          message:
            expectedKind === "node"
              ? "expected a node pairing code"
              : "node pairing codes require bind_desktop_node or CLI node pairing",
        });
      }
      const owner = this.user(String(row.owner_user_id));
      if (!owner || !accountEnabled(owner)) {
        throw new IdentityError(401, "owner account unavailable");
      }
      const deviceLabel =
        (input.device_name ?? "").trim().slice(0, 128) ||
        String(row.label ?? "").trim() ||
        summarizeDeviceUserAgent(userAgent, row.kind === "node");
      const pair = this.issuePair(owner, {
        deviceLabel,
        pairedViaCodeId: String(row.id),
      });
      const sid = String(this.decode(pair.access_token, "access").sid);
      const updated = this.run(
        "UPDATE solo_pairing_codes SET consumed_at=?,consumed_session_id=? WHERE id=? AND consumed_at IS NULL AND expires_at>?",
        current,
        sid,
        row.id,
        current,
      );
      if (updated.changes !== 1) {
        throw new IdentityError(409, {
          code: "pairing_code_consumed",
          message: "pairing code has already been used",
        });
      }
      this.run(
        "INSERT INTO auth_login_events(user_id,logged_in_at,user_agent) VALUES(?,?,?)",
        owner.id,
        current,
        userAgent.slice(0, 512),
      );
      return {
        ...pair,
        kind: row.kind as "client" | "node",
      };
    });
  }

  /** Atomically consume a `node` pairing code to authorize an `awaiting_account` X25519 device binding operation. */
  deviceAcceptPairing(browserToken: string, pairingCode: string) {
    if (!this.options.soloMode) {
      throw new IdentityError(403, {
        code: "solo_mode_required",
        message: "node pairing codes are only available in Solo mode",
      });
    }
    const codeHash = digest(normalizePairingCode(pairingCode));
    return this.transaction(() => {
      const current = now();
      const op = this.get(
        "SELECT * FROM node_binding_operations WHERE browser_token_hash=?",
        digest(browserToken),
      );
      if (!op || op.expires_at <= Date.now() / 1000 || op.state !== "awaiting_account") {
        throw new IdentityError(409, "binding operation invalid or expired");
      }
      const codeRow = this.get("SELECT * FROM solo_pairing_codes WHERE code_hash=?", codeHash);
      if (!codeRow) {
        throw new IdentityError(401, { code: "pairing_code_invalid", message: "pairing code is invalid" });
      }
      if (codeRow.consumed_at != null) {
        throw new IdentityError(409, {
          code: "pairing_code_consumed",
          message: "pairing code has already been used",
        });
      }
      if (Number(codeRow.expires_at) <= current) {
        throw new IdentityError(410, {
          code: "pairing_code_expired",
          message: "pairing code has expired",
        });
      }
      if (codeRow.kind !== "node") {
        throw new IdentityError(409, {
          code: "pairing_code_kind_mismatch",
          message: "expected a node pairing code",
        });
      }
      const user = this.active(String(codeRow.owner_user_id));
      this.checkTransferRecipient(op.node_id, user);
      const consumed = this.run(
        "UPDATE solo_pairing_codes SET consumed_at=?,consumed_node_id=? WHERE id=? AND consumed_at IS NULL AND expires_at>?",
        current,
        op.node_id,
        codeRow.id,
        current,
      );
      if (consumed.changes !== 1) {
        throw new IdentityError(409, {
          code: "pairing_code_consumed",
          message: "pairing code has already been used",
        });
      }
      this.run(
        "UPDATE node_binding_operations SET target_user_id=?,target_owner=?,state='awaiting_local_confirmation' WHERE operation_id=?",
        user.id,
        user.owner_id,
        op.operation_id,
      );
      return {
        ok: true as const,
        target_user_id: user.id,
        target_owner: user.owner_id,
      };
    });
  }

  /** Identify the protected primary host node ID for this Solo workspace. */
  resolvePrimaryHostNodeId(ownerId: string): string | null {
    const synced = this.get("SELECT primary_host_node_id FROM solo_team_hosting WHERE singleton=1");
    const explicit = typeof synced?.primary_host_node_id === "string" ? synced.primary_host_node_id.trim() : "";
    if (explicit) return explicit;
    const fallback = this.get(
      `SELECT n.node_id FROM nodes n
       WHERE n.owner_id=? AND n.revoked_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM solo_pairing_codes p WHERE p.consumed_node_id=n.node_id)
       ORDER BY n.rowid ASC LIMIT 1`,
      ownerId,
    );
    return fallback?.node_id ? String(fallback.node_id) : null;
  }

  /** List non-revoked nodes and active paired client sessions for the Solo workspace owner. */
  listSoloDevices(ownerUser: User): { items: SoloDeviceItem[] } {
    this.assertSoloOwner(ownerUser);
    const primaryHostNodeId = this.resolvePrimaryHostNodeId(ownerUser.owner_id);
    const current = now();
    const nodes = this.all(
      "SELECT * FROM nodes WHERE owner_id=? AND revoked_at IS NULL ORDER BY rowid ASC",
      ownerUser.owner_id,
    );
    const hostItems: SoloDeviceItem[] = [];
    const pairedNodeItems: SoloDeviceItem[] = [];
    for (const n of nodes) {
      const isHost = primaryHostNodeId !== null && n.node_id === primaryHostNodeId;
      const item: SoloDeviceItem = {
        device_id: `node:${n.node_id}`,
        kind: isHost ? "host_node" : "paired_node",
        name: String(n.alias ?? "").trim() || String(n.node_name || n.node_id),
        status: n.status === "online" ? "online" : "offline",
        subtitle: n.version ? `${n.node_id} · ${n.version}` : String(n.node_id),
        created_at: parseEpochSeconds(n.created_at),
        last_seen_at: parseEpochSeconds(n.last_heartbeat_at),
        revocable: !isHost,
      };
      if (isHost) hostItems.push(item);
      else pairedNodeItems.push(item);
    }

    const sessions = this.all(
      `SELECT s.*, p.label AS code_label
       FROM auth_sessions s
       LEFT JOIN solo_pairing_codes p ON p.id=s.paired_via_code_id
       WHERE s.user_id=?
         AND s.paired_via_code_id IS NOT NULL
         AND s.revoked=0
         AND s.expires_at>?
         AND s.epoch=(SELECT auth_epoch FROM users WHERE id=s.user_id)
       ORDER BY COALESCE(s.created_at, 0) DESC, s.rowid DESC`,
      ownerUser.id,
      current,
    );
    const sessionItems: SoloDeviceItem[] = sessions.map((s) => {
      const createdAt = s.created_at != null ? Number(s.created_at) : null;
      const lastSeenAt = s.last_seen_at != null ? Number(s.last_seen_at) : createdAt;
      return {
        device_id: `client:${s.session_id}`,
        kind: "client_session",
        name: String(s.device_label ?? "").trim() || String(s.code_label ?? "").trim() || "Paired Device",
        status: "active",
        subtitle: s.browser_session ? "Web" : "App",
        created_at: createdAt,
        last_seen_at: lastSeenAt,
        revocable: true,
      };
    });

    return { items: [...hostItems, ...pairedNodeItems, ...sessionItems] };
  }

  /** Revoke a paired client session or external paired node while protecting the primary host node. */
  revokeSoloDevice(
    ownerUser: User,
    rawDeviceId: string,
  ): { device_id: string; revokedSessionId?: string; revokedNodeId?: string } {
    this.assertSoloOwner(ownerUser);
    const deviceId = rawDeviceId.trim();
    if (deviceId.startsWith("client:")) {
      const sessionId = deviceId.slice("client:".length);
      if (!sessionId) {
        throw new IdentityError(404, { code: "device_not_found", message: "client session not found" });
      }
      this.transaction(() => {
        const session = this.get(
          "SELECT session_id,paired_via_code_id FROM auth_sessions WHERE session_id=? AND user_id=?",
          sessionId,
          ownerUser.id,
        );
        if (!session) {
          throw new IdentityError(404, { code: "device_not_found", message: "client session not found" });
        }
        if (!session.paired_via_code_id) {
          throw new IdentityError(409, {
            code: "cannot_revoke_host_session",
            message: "primary host bootstrap session cannot be revoked",
          });
        }
        this.run("UPDATE auth_sessions SET revoked=1 WHERE session_id=?", sessionId);
        this.run("DELETE FROM auth_ws_tickets WHERE session_id=?", sessionId);
      });
      return { device_id: deviceId, revokedSessionId: sessionId };
    }

    if (deviceId.startsWith("node:")) {
      const nodeId = deviceId.slice("node:".length);
      if (!nodeId) {
        throw new IdentityError(404, { code: "device_not_found", message: "node not found" });
      }
      this.transaction(() => {
        const node = this.get(
          "SELECT * FROM nodes WHERE node_id=? AND owner_id=?",
          nodeId,
          ownerUser.owner_id,
        );
        if (!node) {
          throw new IdentityError(404, { code: "device_not_found", message: "node not found" });
        }
        const primaryHostNodeId = this.resolvePrimaryHostNodeId(ownerUser.owner_id);
        if (primaryHostNodeId !== null && nodeId === primaryHostNodeId) {
          throw new IdentityError(409, {
            code: "cannot_revoke_primary_host_node",
            message: "primary host node cannot be revoked",
          });
        }
        const current = now();
        this.run(
          "UPDATE nodes SET revoked_at=?,status='offline',relay_enabled=0 WHERE node_id=? AND owner_id=?",
          current,
          nodeId,
          ownerUser.owner_id,
        );
        this.run(
          "UPDATE node_binding_state SET runtime_token_hash=NULL,node_epoch=node_epoch+1 WHERE node_id=?",
          nodeId,
        );
        this.run("DELETE FROM node_credential_keys WHERE node_id=?", nodeId);
        const fallbackNode =
          primaryHostNodeId ??
          (this.get(
            "SELECT node_id FROM nodes WHERE owner_id=? AND revoked_at IS NULL ORDER BY rowid ASC LIMIT 1",
            ownerUser.owner_id,
          )?.node_id as string | undefined) ??
          null;
        this.run(
          "UPDATE users SET default_entry_node_id=? WHERE id=? AND default_entry_node_id=?",
          fallbackNode,
          ownerUser.id,
          nodeId,
        );
      });
      return { device_id: deviceId, revokedNodeId: nodeId };
    }

    throw new IdentityError(404, { code: "device_not_found", message: "unknown device_id" });
  }

  private projectSoloTeamHostingState(): SoloTeamHostingState {
    const hosting = this.get("SELECT * FROM solo_team_hosting WHERE singleton=1");
    const inviteEnabled = Boolean(hosting && Number(hosting.invite_enabled) === 1);
    const teamHostingEnabled = isSoloTeamHostingActive(this.db);
    const shareOrigin = typeof hosting?.share_origin === "string" && hosting.share_origin.trim()
      ? hosting.share_origin.trim().replace(/\/$/, "")
      : null;
    const current = now();
    const activeInvite =
      inviteEnabled && hosting?.active_invite_id
        ? this.get(
            "SELECT * FROM auth_invite_codes WHERE id=? AND NOT EXISTS (SELECT 1 FROM pa_protected_invites WHERE invite_id=auth_invite_codes.id) AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) AND (max_uses IS NULL OR use_count<max_uses)",
            hosting.active_invite_id,
            current,
          )
        : undefined;
    if (!activeInvite) {
      return {
        invite_enabled: inviteEnabled,
        team_hosting_enabled: teamHostingEnabled,
        invite_id: null,
        invite_code: null,
        invite_url: null,
        created_at: null,
      };
    }
    const code = String(activeInvite.code);
    const teamName = this.teamSettings().name.trim();
    const teamSuffix = teamName ? `&team=${encodeURIComponent(teamName)}` : "";
    return {
      invite_enabled: inviteEnabled,
      team_hosting_enabled: teamHostingEnabled,
      invite_id: String(activeInvite.id),
      invite_code: code,
      invite_url: shareOrigin ? `${shareOrigin}/register?invite=${encodeURIComponent(code)}${teamSuffix}` : null,
      created_at: Number(activeInvite.created_at),
    };
  }

  /** Read current Solo team-hosting invite state for the workspace owner. */
  getSoloTeamHosting(ownerUser: User): SoloTeamHostingState {
    this.assertSoloOwner(ownerUser);
    return this.projectSoloTeamHostingState();
  }

  /** Enable, rotate, or disable in-place Solo team-hosting invites while preserving owner agent isolation. */
  updateSoloTeamHosting(
    ownerUser: User,
    input: UpdateSoloTeamHostingInput,
    fallbackPublicUrl: string,
  ): SoloTeamHostingState {
    this.assertSoloOwner(ownerUser);
    return this.transaction(() => {
      const current = now();
      const hosting = this.get("SELECT * FROM solo_team_hosting WHERE singleton=1");
      const prevEnabled = Boolean(hosting && Number(hosting.invite_enabled) === 1);
      const nextEnabled =
        input.invite_enabled !== undefined
          ? input.invite_enabled
          : input.rotate_invite
            ? true
            : prevEnabled;

      if (nextEnabled) {
        const existingInvite =
          hosting?.active_invite_id
            ? this.get(
                "SELECT * FROM auth_invite_codes WHERE id=? AND NOT EXISTS (SELECT 1 FROM pa_protected_invites WHERE invite_id=auth_invite_codes.id) AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at>?) AND (max_uses IS NULL OR use_count<max_uses)",
                hosting.active_invite_id,
                current,
              )
            : undefined;
        let activeInviteId: string;
        if (input.rotate_invite || !existingInvite) {
          if (hosting?.active_invite_id) {
            this.run(
              "UPDATE auth_invite_codes SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
              current,
              hosting.active_invite_id,
            );
          }
          const created = this.createInvite(
            ownerUser.id,
            { note: "Solo team hosting" },
            (typeof hosting?.share_origin === "string" && hosting.share_origin.trim()) || fallbackPublicUrl,
          );
          activeInviteId = created.id;
        } else {
          activeInviteId = String(existingInvite.id);
        }

        this.run(
          `INSERT INTO solo_team_hosting(singleton,invite_enabled,active_invite_id,primary_host_node_id,share_origin,allowed_origins_json,updated_at)
           VALUES(1,1,?,NULL,NULL,'[]',?)
           ON CONFLICT(singleton) DO UPDATE SET
             invite_enabled=1,
             active_invite_id=excluded.active_invite_id,
             updated_at=excluded.updated_at`,
          activeInviteId,
          current,
        );
      } else {
        if (hosting?.active_invite_id) {
          this.run(
            "UPDATE auth_invite_codes SET revoked_at=? WHERE id=? AND revoked_at IS NULL",
            current,
            hosting.active_invite_id,
          );
        }
        this.run(
          `INSERT INTO solo_team_hosting(singleton,invite_enabled,active_invite_id,primary_host_node_id,share_origin,allowed_origins_json,updated_at)
           VALUES(1,0,NULL,NULL,NULL,'[]',?)
           ON CONFLICT(singleton) DO UPDATE SET
             invite_enabled=0,
             active_invite_id=NULL,
             updated_at=excluded.updated_at`,
          current,
        );
      }

      return this.projectSoloTeamHostingState();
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
export const createIdentity = (
  db: DatabaseSync,
  jwtSecret: string,
  publishWithdrawals?: (messages: ChatMessage[]) => void,
  options?: { soloMode?: boolean; queueTaskNotice?: (message:ChatMessage)=>void },
) => new Identity(db, jwtSecret, publishWithdrawals, options);
