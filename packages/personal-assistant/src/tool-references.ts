import {taskNoticeFields} from './system-notice.js';
import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isRasterImageMime, projectAttachmentAnnotationAnchorForAgent, projectInlineEmojisForAgent, type AttachmentAnnotationAnchor } from '@nano/product-contracts';

type ObjectValue = Record<string, unknown>;

function stripVisualActorFields(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const mapped = value.map(item => {
      const next = stripVisualActorFields(item);
      if (next !== item) changed = true;
      return next;
    });
    return changed ? mapped : value;
  }
  const record = value as ObjectValue;
  let changed = false;
  const out: ObjectValue = {};
  for (const [key, child] of Object.entries(record)) {
    if (key === 'avatar_version') {
      changed = true;
      continue;
    }
    const nextChild = stripVisualActorFields(child);
    if (nextChild !== child) changed = true;
    out[key] = nextChild;
  }
  return changed ? out : value;
}

/** Hard upper bound for every atomic identifier an Agent must pass into tool arguments. */
export const MAX_AGENT_ID_LENGTH = 8;

const PROJECTED_RESULT_METHODS = new Set([
  'inbox', 'conversations', 'read_messages', 'search_messages', 'threads',
  'send_message', 'send_user_message', 'send_message.context', 'send_user_message.context',
  'download_attachment', 'task_graph', 'crewden', 'personal_sources', 'propose_event_source',
  'credential.handoff.create', 'credential.handoff.clear_fence', 'credential.resume.check',
  'thread_delegation.bind', 'thread_delegation.undelegate', 'worker.thread.read', 'worker.thread.reply',
]);
const NATIVE_ATTACHMENT_URL_RE = /^\/im\/v1\/conversations\/([^/]+)\/(images|attachments)\/([\w-]+)$/;

/** Split a unified conversation or thread target (`<chat>` or `<chat>:<root>`) without breaking prefixed targets. */
export function splitThreadTarget(raw: string): { base: string; root?: string } {
  if (!raw || raw.startsWith('external:') || raw.startsWith('user:') || raw.startsWith('agent:')) return { base: raw };
  const prefix = raw.startsWith('conversation:') ? 'conversation:' : '';
  const body = raw.slice(prefix.length);
  if (body.startsWith('external:')) return { base: raw };
  const index = body.indexOf(':');
  if (index <= 0) return { base: raw };
  const root = body.slice(index + 1);
  return { base: prefix + body.slice(0, index), root: root || undefined };
}

/** Combine a base conversation target and optional thread root message ID into one unified target. */
export function joinThreadTarget(base: string, root?: string): string {
  return root ? `${base}:${root}` : base;
}

/** Store durable <= 8-char model references without replacing the product's access checks.
 *
 * Args:
 *   db: Owner-bound Node database; mappings share its backup and lifetime.
 */
export class ToolReferences {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS tool_references (
      reference TEXT PRIMARY KEY, agent_id TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL,
      UNIQUE(agent_id,kind,value)
    )`);
  }

  private reference(agent: string, kind: string, value: string, prefix: string, preferred?: string): string {
    const existing = this.db.prepare('SELECT reference FROM tool_references WHERE agent_id=? AND kind=? AND value=?').get(agent, kind, value) as { reference: string } | undefined;
    if (existing) return existing.reference;
    const randomLen = Math.max(1, Math.floor((MAX_AGENT_ID_LENGTH - prefix.length) / 2));
    let candidate = preferred;
    while (true) {
      const reference = candidate ?? (prefix + randomBytes(randomLen).toString('hex').slice(0, MAX_AGENT_ID_LENGTH - prefix.length));
      candidate = undefined;
      const inserted = this.db.prepare('INSERT OR IGNORE INTO tool_references VALUES(?,?,?,?)').run(reference, agent, kind, value);
      if (inserted.changes) return reference;
      const raced = this.db.prepare('SELECT reference FROM tool_references WHERE agent_id=? AND kind=? AND value=?').get(agent, kind, value) as { reference: string } | undefined;
      if (raced) return raced.reference;
    }
  }

  private resolve(agent: string, kind: string, reference: string): string {
    const row = this.db.prepare('SELECT value FROM tool_references WHERE reference=? AND agent_id=? AND kind=?').get(reference, agent, kind) as { value: string } | undefined;
    if (!row) throw new Error('Unknown tool reference or reference outside this Agent/tool scope');
    return row.value;
  }

  private resolveOptional(agent: string, kind: string, reference: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM tool_references WHERE reference=? AND agent_id=? AND kind=?').get(reference, agent, kind) as { value: string } | undefined;
    return row?.value;
  }

  /** Compact any conversation ID longer than 8 chars (and all external IDs) to <= 8 chars. */
  conversationRef(agent: string, value: string): string {
    const clean = value.replace(/^conversation:/, '');
    if (clean.startsWith('external:')) return this.reference(agent, 'conversation', clean, 'f_');
    if (clean.length > MAX_AGENT_ID_LENGTH) return this.reference(agent, 'conversation', clean, 'c_');
    return clean;
  }

  /** Compact any message ID longer than 8 chars to an 8-char hex reference, preferring its hex prefix. */
  messageRef(agent: string, value: string): string {
    if (!value || value.length <= MAX_AGENT_ID_LENGTH) return value;
    const preferred = /^[0-9a-f]{8}/i.test(value) ? value.slice(0, MAX_AGENT_ID_LENGTH).toLowerCase() : undefined;
    return this.reference(agent, 'message', value, '', preferred);
  }

  /** Compact any user ID longer than 8 chars to an 8-char `u_xxxxxx` reference. */
  userRef(agent: string, value: string): string {
    if (!value || value.length <= MAX_AGENT_ID_LENGTH) return value;
    return this.reference(agent, 'user', value, 'u_');
  }

  /** Compact any external sender source_id longer than 8 chars to an 8-char `s_xxxxxx` reference. */
  senderSourceRef(agent: string, value: string): string {
    if (!value || value.length <= MAX_AGENT_ID_LENGTH) return value;
    return this.reference(agent, 'sender_source', value, 's_');
  }

  /** Compact any screenshot operation_id longer than 8 chars to an 8-char `r_xxxxxx` reference. */
  operationRef(agent: string, value: string): string {
    if (!value || value.length <= MAX_AGENT_ID_LENGTH) return value;
    return this.reference(agent, 'operation', value, 'r_');
  }

  /** Compact any PA incident_ref longer than 8 chars to an 8-char `i_xxxxxx` reference. */
  incidentRef(agent: string, value: string): string {
    if (!value || value.length <= MAX_AGENT_ID_LENGTH) return value;
    return this.reference(agent, 'incident', value, 'i_');
  }

  /** Compact a native IM or authenticated node-local external attachment URL to an 8-char `a_xxxxxx` reference.
   *
   * Args:
   *   agent: Trusted product Agent identity.
   *   url: Canonical native IM media URL or authenticated `external:<agentId>:...` attachment key.
   * Returns:
   *   Stable `<= 8`-char reference for eligible URLs, or undefined otherwise.
   */
  attachmentRef(agent: string, url: string): string | undefined {
    const isExternalInbound = url.startsWith(`external:${agent}:`) && !url.startsWith('external:out:');
    if (!NATIVE_ATTACHMENT_URL_RE.test(url) && !isExternalInbound) return undefined;
    return this.reference(agent, 'attachment', url, 'a_');
  }

  /** Resolve a short `a_xxxxxx` attachment reference back to its canonical native IM URL. */
  resolveAttachmentUrl(agent: string, ref: string): string {
    return this.resolve(agent, 'attachment', ref);
  }

  /** Split a canonical target that may be an external conversation ID joined with a thread root ID. */
  splitResolvedTarget(agent: string, value: string): { base: string; root?: string } {
    if (value.startsWith('external:') || value.startsWith('conversation:external:')) {
      const prefix = value.startsWith('conversation:') ? 'conversation:' : '';
      const body = value.slice(prefix.length);
      const lastColon = body.lastIndexOf(':');
      if (lastColon > 'external:'.length) {
        const candidateBase = body.slice(0, lastColon);
        const candidateRoot = body.slice(lastColon + 1);
        const knownConv = this.db.prepare("SELECT 1 FROM tool_references WHERE agent_id=? AND kind='conversation' AND value=?").get(agent, candidateBase);
        const looksLikeMessageId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(candidateRoot)
          || /^[0-9a-f]{32}$/i.test(candidateRoot)
          || !!this.db.prepare("SELECT 1 FROM tool_references WHERE agent_id=? AND kind='message' AND value=?").get(agent, candidateRoot);
        if (knownConv || looksLikeMessageId) {
          return { base: prefix + candidateBase, root: candidateRoot };
        }
      }
    }
    return splitThreadTarget(value);
  }

  /** Project a conversation or unified thread target (`<chat>` or `<chat>:<root>`) to <= 8-char atomic parts. */
  targetRef(agent: string, value: unknown, hint?: { base?: unknown; root?: unknown }): unknown {
    if (typeof value !== 'string') return value;
    const hintBase = typeof hint?.base === 'string' && hint.base ? hint.base : undefined;
    const hintRoot = typeof hint?.root === 'string' && hint.root ? hint.root : undefined;
    if (hintBase && value.startsWith(`${hintBase}:`)) {
      const root = value.slice(hintBase.length + 1);
      return root ? joinThreadTarget(this.conversationRef(agent, hintBase), this.messageRef(agent, root)) : this.conversationRef(agent, hintBase);
    }
    if (hintRoot && value.endsWith(`:${hintRoot}`)) {
      const base = value.slice(0, -(hintRoot.length + 1));
      if (base) return joinThreadTarget(this.conversationRef(agent, base), this.messageRef(agent, hintRoot));
    }
    const { base, root } = this.splitResolvedTarget(agent, value);
    const shortBase = this.conversationRef(agent, base);
    return root ? joinThreadTarget(shortBase, this.messageRef(agent, root)) : shortBase;
  }

  /** Resolve a short message ID reference back to its canonical IM message ID when mapped. */
  resolveMessageId(agent: string, value: string): string {
    return this.resolveOptional(agent, 'message', value) ?? value;
  }

  /** Resolve a short user ID reference back to its canonical IM user ID when mapped. */
  resolveUserId(agent: string, value: string): string {
    return this.resolveOptional(agent, 'user', value) ?? value;
  }

  private resolveUserRefInput(agent: string, value: string): string {
    const clean = value.startsWith('user:') ? value.slice(5) : value;
    return this.resolveUserId(agent, clean);
  }

  private resolveTaskActorInput(agent: string, actor: unknown): unknown {
    if (!actor || typeof actor !== 'object' || Array.isArray(actor)) return actor;
    const obj = actor as ObjectValue;
    if (obj.type === 'user' && typeof obj.id === 'string') {
      return { ...obj, id: this.resolveUserRefInput(agent, obj.id) };
    }
    return actor;
  }

  private resolveTaskWaitInput(agent: string, wait: unknown): unknown {
    if (!wait || typeof wait !== 'object' || Array.isArray(wait)) return wait;
    const obj = wait as ObjectValue;
    let next: ObjectValue | undefined;
    if (typeof obj.asked_user_id === 'string') {
      next = { ...obj, asked_user_id: this.resolveUserRefInput(agent, obj.asked_user_id) };
    }
    if (Array.isArray(obj.source_message_ids)) {
      const resolved = obj.source_message_ids.map(item =>
        typeof item === 'string' ? this.resolveMessageId(agent, item) : item);
      next = { ...(next ?? obj), source_message_ids: resolved };
    }
    return next ?? wait;
  }

  /** Compact any `> 8`-char `<mention type="user" target_id="..."/>` or `<mention ...>...</mention>` IDs in incoming message text. */
  projectMentions(agent: string, text: string): string {
    return text.replace(/<mention(\s+type="user"\s+target_id=")([^"]+)("(?:\s*\/?>))/g,
      (_full, prefix: string, targetId: string, suffix: string) => `<mention${prefix}${this.userRef(agent, targetId)}${suffix}`);
  }

  /** Resolve short `<mention type="user" target_id="..."/>` or `<mention ...>...</mention>` references in outgoing message text. */
  resolveMentions(agent: string, text: string): string {
    return text.replace(/<mention(\s+type="user"\s+target_id=")([^"]+)("(?:\s*\/?>))/g,
      (full, prefix: string, targetId: string, suffix: string) => {
        const resolved = this.resolveOptional(agent, 'user', targetId);
        return resolved ? `<mention${prefix}${resolved}${suffix}` : full;
      });
  }

  /** Resolve a short conversation or thread target while continuing to accept saved full routing IDs.
   *
   * Args:
   *   agent: Trusted product Agent identity, not a model-supplied scope.
   *   target: Tool target (`c_xxx`, `c_xxx:root`, `f_xxx`, `current`, `current:root`, etc.).
   * Returns:
   *   Canonical routing target; ordinary short IM IDs pass through.
   * Raises:
   *   Error: A compact external reference is unknown or belongs to another Agent.
   */
  resolveTarget(agent: string, target: string): string {
    const { base, root } = splitThreadTarget(target);
    const prefix = base.startsWith('conversation:') ? 'conversation:' : base.startsWith('user:') ? 'user:' : '';
    const value = base.slice(prefix.length);
    let resolvedBase: string;
    if (value.startsWith('f_') || value.startsWith('c_f_')) {
      resolvedBase = this.resolve(agent, 'conversation', value);
    } else if (prefix === 'user:') {
      resolvedBase = this.resolveOptional(agent, 'user', value) ?? value;
    } else {
      resolvedBase = this.resolveOptional(agent, 'conversation', value)
        ?? this.resolveOptional(agent, 'user', value)
        ?? value;
    }
    const resolvedRoot = root ? this.resolveMessageId(agent, root) : undefined;
    return joinThreadTarget(prefix + resolvedBase, resolvedRoot);
  }

  // Crewden operations carry structured domain arguments and nested results. Keep free text and request keys intact.
  private crewdenReferences(agent: string, value: unknown, project: boolean, key = ''): unknown {
    if (Array.isArray(value)) return value.map(item => this.crewdenReferences(agent, item, project, key));
    if (value && typeof value === 'object') {
      const row = value as ObjectValue;
      const invite = key === 'invites' || key === 'invite';
      return Object.fromEntries(Object.entries(row).map(([name, item]) => {
        let field = name;
        if (key === 'next_cursors') field = 'cursor';
        else if (name === 'id' && key === 'conversation') field = 'conversation_id';
        else if (name === 'created_source_id') field = 'source_id';
        else if (invite && name === 'id') field = 'invite_id';
        else if (invite && name === 'created_by') field = 'user_id';
        else if (name === 'id' && (row.type === 'user' || (!row.type && (key === 'members' || row.id === row.user_id)))) field = 'user_id';
        else if (name === 'actor_id' && key === 'resume_request') field = 'user_id';
        else if (name === 'assignee_id' && row.assignee_type === 'user') field = 'user_id';
        return [name, this.crewdenReferences(agent, item, project, field)];
      }));
    }
    if (typeof value !== 'string') return value;
    switch (key) {
      case 'session_id': case 'device_id': case 'invite_id': case 'owner_id':
      case 'channel_id': case 'source_id': case 'proposal_id': case 'operation_id':
        if (project) return value.length > MAX_AGENT_ID_LENGTH ? this.reference(agent, 'crewden:' + key, value, 'k_') : value;
        return value.startsWith('k_') ? this.resolve(agent, 'crewden:' + key, value) : value;
      case 'operation_ref':
        if (project) return value.length > MAX_AGENT_ID_LENGTH ? this.reference(agent, 'crewden', value, 'o_') : value;
        return value.startsWith('o_') ? this.resolve(agent, 'crewden', value) : value;
      case 'conversation_id': case 'result_conversation_id':
        return project ? this.conversationRef(agent, value) : this.resolveTarget(agent, value);
      case 'asked_user_id': case 'proposed_for_user_id': case 'authorized_by':
      case 'user_id': case 'owner_user_id': case 'removed_user_id': case 'creator_id': case 'participant_ids':
        return project ? this.userRef(agent, value) : this.resolveUserId(agent, value);
      case 'cursor': case 'next_cursor':
        return project ? this.reference(agent, 'cursor:crewden', value, 'p_') : this.resolve(agent, 'cursor:crewden', value);
      case 'notice_message_id': case 'root_message_id': case 'thread_root_id':
      case 'message_id': case 'source_message_id': case 'root_id': case 'fork_message_id': case 'in_thread_of': case 'source_message_ids':
        return project ? this.messageRef(agent, value) : this.resolveMessageId(agent, value);
      default: return value;
    }
  }

  /** Decode routing and ID fields without changing user content or native DSH IDs.
   *
   * Args:
   *   agent: Trusted product Agent identity.
   *   method: Product method; cursor references are isolated by method.
   *   args: Model arguments, retained without mutation.
   * Returns:
   *   Arguments for the existing authoritative handler and its access checks.
   * Raises:
   *   Error: A compact reference is unknown or outside this scope.
   */
  arguments(agent: string, method: string, args: ObjectValue): ObjectValue {
    if (method !== 'agent_creation' && method !== 'agent_management' && method !== 'node_management' && !PROJECTED_RESULT_METHODS.has(method)) return args;
    if (method === 'crewden') return this.crewdenReferences(agent, args, false) as ObjectValue;
    const next: ObjectValue = { ...args };
    if (typeof args.target === 'string') next.target = this.resolveTarget(agent, args.target);
    if (typeof args.thread_target === 'string') next.thread_target = this.resolveTarget(agent, args.thread_target);
    if (typeof args.conversation_id === 'string') next.conversation_id = this.resolveTarget(agent, args.conversation_id);
    if (typeof args.target_conversation_id === 'string') next.target_conversation_id = this.resolveTarget(agent, args.target_conversation_id);
    if (typeof args.cursor === 'string' && args.cursor.startsWith('p_')) next.cursor = this.resolve(agent, `cursor:${method}`, args.cursor);
    for (const field of ['message_id', 'reply_to_message_id', 'around_message_id', 'before_message_id', 'thread_root_message_id', 'source_message_id', 'original_message_id']) {
      if (typeof args[field] === 'string') next[field] = this.resolveMessageId(agent, args[field] as string);
    }
    if (typeof args.participant_id === 'string') next.participant_id = this.resolveUserId(agent, args.participant_id);
    if (Array.isArray(args.participant_ids)) {
      next.participant_ids = args.participant_ids.map(item =>
        typeof item === 'string' && !item.startsWith('agent:') ? this.resolveUserId(agent, item) : item);
    }
    if (typeof args.sender_source_id === 'string' && args.sender_source_id.startsWith('s_')) {
      next.sender_source_id = this.resolve(agent, 'sender_source', args.sender_source_id);
    }
    if (typeof args.receipt_of === 'string' && args.receipt_of.startsWith('r_')) {
      next.receipt_of = this.resolve(agent, 'operation', args.receipt_of);
    }
    if (typeof args.incident_ref === 'string' && args.incident_ref.startsWith('i_')) {
      next.incident_ref = this.resolve(agent, 'incident', args.incident_ref);
    }
    if (method === 'download_attachment' && typeof args.attachment_id === 'string') {
      next.attachment_url = this.resolveAttachmentUrl(agent, args.attachment_id);
    }
    if (method === 'worker.thread.read' && typeof args.download_attachment_id === 'string') {
      next.attachment_url = this.resolveAttachmentUrl(agent, args.download_attachment_id);
    }
    if ((method === 'send_message' || method === 'send_user_message' || method === 'worker.thread.reply') && typeof args.text === 'string') {
      next.text = this.resolveMentions(agent, args.text);
    }
    if (args.interactive && typeof args.interactive === 'object' && !Array.isArray(args.interactive)) {
      const interactive = args.interactive as ObjectValue;
      if (typeof interactive.supersedes_message_id === 'string') {
        next.interactive = { ...interactive, supersedes_message_id: this.resolveMessageId(agent, interactive.supersedes_message_id) };
      }
    }
    if (method === 'task_graph') {
      if (typeof args.proposed_for_user_id === 'string') {
        next.proposed_for_user_id = this.resolveUserRefInput(agent, args.proposed_for_user_id);
      }
      if (args.assignee !== undefined) {
        next.assignee = this.resolveTaskActorInput(agent, args.assignee);
      }
      if (args.assignee_type === 'user' && typeof args.assignee_id === 'string') {
        next.assignee_id = this.resolveUserRefInput(agent, args.assignee_id);
      }
      if (args.wait !== undefined) {
        next.wait = this.resolveTaskWaitInput(agent, args.wait);
      }
      if (Array.isArray(args.operations)) {
        next.operations = args.operations.map(item => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
          const entry: ObjectValue = { ...(item as ObjectValue) };
          if (typeof entry.proposed_for_user_id === 'string') {
            entry.proposed_for_user_id = this.resolveUserRefInput(agent, entry.proposed_for_user_id);
          }
          if (entry.assignee !== undefined) {
            entry.assignee = this.resolveTaskActorInput(agent, entry.assignee);
          }
          if (entry.assignee_type === 'user' && typeof entry.assignee_id === 'string') {
            entry.assignee_id = this.resolveUserRefInput(agent, entry.assignee_id);
          }
          if (entry.wait !== undefined) {
            entry.wait = this.resolveTaskWaitInput(agent, entry.wait);
          }
          if (entry.patch && typeof entry.patch === 'object' && !Array.isArray(entry.patch)) {
            const patch: ObjectValue = { ...(entry.patch as ObjectValue) };
            if (typeof patch.proposed_for_user_id === 'string') {
              patch.proposed_for_user_id = this.resolveUserRefInput(agent, patch.proposed_for_user_id);
            }
            if (patch.assignee !== undefined) {
              patch.assignee = this.resolveTaskActorInput(agent, patch.assignee);
            }
            if (patch.wait !== undefined) {
              patch.wait = this.resolveTaskWaitInput(agent, patch.wait);
            }
            entry.patch = patch;
          }
          return entry;
        });
      }
    }
    return next;
  }

  private projectTaskActor(agent: string, actor: unknown): unknown {
    if (!actor || typeof actor !== 'object' || Array.isArray(actor)) return actor;
    const out: ObjectValue = { ...(actor as ObjectValue) };
    if (out.type === 'user' && typeof out.id === 'string') out.id = this.userRef(agent, out.id);
    if (typeof out.user_id === 'string') out.user_id = this.userRef(agent, out.user_id);
    if (typeof out.authorized_by === 'string') out.authorized_by = this.userRef(agent, out.authorized_by);
    return out;
  }

  private projectTaskGraphObject(agent: string, raw: ObjectValue, cursor: (object: ObjectValue) => ObjectValue): ObjectValue {
    const out: ObjectValue = { ...raw };
    if (typeof out.conversation_id === 'string') out.conversation_id = this.conversationRef(agent, out.conversation_id);
    if (typeof out.thread_root_id === 'string') out.thread_root_id = this.messageRef(agent, out.thread_root_id);
    if (typeof out.last_chat_id === 'string') out.last_chat_id = this.conversationRef(agent, out.last_chat_id);
    if (typeof out.proposed_for_user_id === 'string') out.proposed_for_user_id = this.userRef(agent, out.proposed_for_user_id);
    if (out.conversation && typeof out.conversation === 'object' && !Array.isArray(out.conversation)) {
      const conv: ObjectValue = { ...(out.conversation as ObjectValue) };
      if (typeof conv.id === 'string') conv.id = this.conversationRef(agent, conv.id);
      out.conversation = conv;
    }
    const convRef = typeof out.conversation_id === 'string'
      ? out.conversation_id
      : (out.conversation && typeof out.conversation === 'object' && !Array.isArray(out.conversation) && typeof (out.conversation as ObjectValue).id === 'string'
        ? (out.conversation as ObjectValue).id as string
        : undefined);
    if (convRef) {
      const rootRef = typeof out.thread_root_id === 'string' && out.thread_root_id ? out.thread_root_id : undefined;
      out.delivery_target = joinThreadTarget(convRef, rootRef);
    }
    for (const actorField of ['created_by', 'updated_by_actor', 'assignee', 'wait_asked_user'] as const) {
      if (out[actorField] !== undefined) out[actorField] = this.projectTaskActor(agent, out[actorField]);
    }
    if (out.wait && typeof out.wait === 'object' && !Array.isArray(out.wait)) {
      const w: ObjectValue = { ...(out.wait as ObjectValue) };
      if (typeof w.asked_user_id === 'string') w.asked_user_id = this.userRef(agent, w.asked_user_id);
      if (Array.isArray(w.source_message_ids)) {
        w.source_message_ids = w.source_message_ids.map(item =>
          typeof item === 'string' ? this.messageRef(agent, item) : item);
      }
      out.wait = w;
    }
    if (out.resume_request && typeof out.resume_request === 'object' && !Array.isArray(out.resume_request)) {
      const rr: ObjectValue = { ...(out.resume_request as ObjectValue) };
      if (typeof rr.actor_id === 'string') rr.actor_id = this.userRef(agent, rr.actor_id);
      out.resume_request = rr;
    }
    delete out.doing_wake;
    if (out.provenance && typeof out.provenance === 'object' && !Array.isArray(out.provenance)) {
      const prov: ObjectValue = { ...(out.provenance as ObjectValue) };
      if (typeof prov.source_message_id === 'string') prov.source_message_id = this.messageRef(agent, prov.source_message_id);
      if (typeof prov.source_chat_id === 'string') prov.source_chat_id = this.conversationRef(agent, prov.source_chat_id);
      if (typeof prov.initiator_id === 'string') {
        prov.initiator_id = prov.channel ? this.senderSourceRef(agent, prov.initiator_id) : this.userRef(agent, prov.initiator_id);
      }
      out.provenance = prov;
    }
    if (out.feedback && typeof out.feedback === 'object' && !Array.isArray(out.feedback)) {
      const fb: ObjectValue = { ...(out.feedback as ObjectValue) };
      if (typeof fb.conversation_id === 'string') fb.conversation_id = this.conversationRef(agent, fb.conversation_id);
      if (typeof fb.thread_root_id === 'string') fb.thread_root_id = this.messageRef(agent, fb.thread_root_id);
      if (typeof fb.conversation_id === 'string') {
        fb.delivery_target = joinThreadTarget(fb.conversation_id, typeof fb.thread_root_id === 'string' && fb.thread_root_id ? fb.thread_root_id : undefined);
      }
      if (Array.isArray(fb.tasks)) {
        fb.tasks = fb.tasks.map(t => (t && typeof t === 'object' && !Array.isArray(t) ? this.projectTaskGraphObject(agent, t as ObjectValue, cursor) : t));
      }
      out.feedback = fb;
    }
    for (const singleNode of ['root', 'scope'] as const) {
      if (out[singleNode] && typeof out[singleNode] === 'object' && !Array.isArray(out[singleNode])) {
        out[singleNode] = this.projectTaskGraphObject(agent, out[singleNode] as ObjectValue, cursor);
      }
    }
    for (const nodeList of ['nodes', 'items', 'breadcrumbs', 'children'] as const) {
      if (Array.isArray(out[nodeList])) {
        out[nodeList] = (out[nodeList] as unknown[]).map(n =>
          (n && typeof n === 'object' && !Array.isArray(n) ? this.projectTaskGraphObject(agent, n as ObjectValue, cursor) : n));
      }
    }
    for (const section of ['needs_you', 'stashed', 'active', 'goals', 'completed'] as const) {
      if (Array.isArray(out[section])) {
        out[section] = (out[section] as unknown[]).map(n => (n && typeof n === 'object' && !Array.isArray(n) ? this.projectTaskGraphObject(agent, n as ObjectValue, cursor) : n));
      } else if (out[section] && typeof out[section] === 'object') {
        out[section] = this.projectTaskGraphObject(agent, out[section] as ObjectValue, cursor);
      }
    }
    return cursor(out);
  }

  /** Return the same addressable user reference in live messages, quotes and history. */
  principalRef(agent: string, principal: unknown) {
    if (!principal || typeof principal !== 'object' || !('id' in principal) || typeof principal.id !== 'string') return;
    return { ...principal, id: this.userRef(agent, principal.id) };
  }

  private projectSender(agent: string, sender: unknown): unknown {
    if (!sender || typeof sender !== 'object' || Array.isArray(sender)) return sender;
    const obj = { ...sender as ObjectValue };
    if (typeof obj.id === 'string') obj.id = this.userRef(agent, obj.id);
    if (obj.represents) obj.represents = this.principalRef(agent, obj.represents);
    if (typeof obj.source_id === 'string') obj.source_id = this.senderSourceRef(agent, obj.source_id);
    return obj;
  }

  private projectReplyTo(agent: string, replyTo: unknown): unknown {
    if (!replyTo || typeof replyTo !== 'object' || Array.isArray(replyTo)) return replyTo;
    const obj = { ...replyTo as ObjectValue };
    if (typeof obj.message_id === 'string') obj.message_id = this.messageRef(agent, obj.message_id);
    if (obj.sender) obj.sender = this.projectSender(agent, obj.sender);
    return obj;
  }

  /** Project verified system provenance consistently across chat, Inbox and history. */
  projectMessageRecord(agent: string, raw: ObjectValue): ObjectValue {
    const out: ObjectValue = { ...raw };
    if (out.sender_type === 'system' || out.type === 'system') {
      delete out.sender;
      delete out.sender_user_id;
      delete out.sender_type;
      out.type = 'system';
      const notice = out.system_notice as ObjectValue | undefined;
      if (notice?.kind === 'task_graph') {
        Object.assign(out,taskNoticeFields(notice));
        delete out.system_notice;
        delete out.content;
      }
      if (out.actor) out.actor=this.projectTaskActor(agent,out.actor);
      if (typeof out.conversation_id === 'string') out.conversation_id=this.conversationRef(agent,out.conversation_id);
      for (const key of ['assignee','proposed_for']) {
        const change=(out.changes as ObjectValue | undefined)?.[key] as ObjectValue | undefined;
        if (change) out.changes={...out.changes as ObjectValue,[key]:{
          from:this.projectTaskActor(agent,change.from), to:this.projectTaskActor(agent,change.to),
        }};
      }
    }
    if (typeof out.message_id === 'string') out.message_id = this.messageRef(agent, out.message_id);
    if (typeof out.id === 'string') out.id = this.messageRef(agent, out.id);
    if (out.sender) out.sender = this.projectSender(agent, out.sender);
    if (out.reply_to) out.reply_to = this.projectReplyTo(agent, out.reply_to);
    if (out.attachment_annotation && typeof out.attachment_annotation === 'object' && !Array.isArray(out.attachment_annotation)) {
      const ann = { ...(out.attachment_annotation as ObjectValue) };
      if (typeof ann.attachment_message_id === 'string') {
        ann.attachment_message_id = this.messageRef(agent, ann.attachment_message_id);
      }
      if (typeof ann.attachment_url === 'string') {
        const ref = this.attachmentRef(agent, ann.attachment_url);
        if (ref) ann.attachment_id = ref;
      }
      if (ann.anchor && typeof ann.anchor === 'object' && !Array.isArray(ann.anchor) && typeof (ann.anchor as ObjectValue).kind === 'string') {
        ann.anchor = projectAttachmentAnnotationAnchorForAgent(ann.anchor as AttachmentAnnotationAnchor);
      }
      out.attachment_annotation = ann;
    }
    if (Array.isArray(out.attachment_annotations)) {
      out.attachment_annotations = out.attachment_annotations.map(rawItem => {
        if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) return rawItem;
        const ann = { ...(rawItem as ObjectValue) };
        if (typeof ann.attachment_message_id === 'string') {
          ann.attachment_message_id = this.messageRef(agent, ann.attachment_message_id);
        }
        if (typeof ann.attachment_url === 'string') {
          const ref = this.attachmentRef(agent, ann.attachment_url);
          if (ref) ann.attachment_id = ref;
        }
        if (ann.anchor && typeof ann.anchor === 'object' && !Array.isArray(ann.anchor) && typeof (ann.anchor as ObjectValue).kind === 'string') {
          ann.anchor = projectAttachmentAnnotationAnchorForAgent(ann.anchor as AttachmentAnnotationAnchor);
        }
        return ann;
      });
    }
    if (Array.isArray(out.content)) {
      const textChunks: string[] = [];
      out.content = out.content.map(part => {
        if (!part || typeof part !== 'object' || Array.isArray(part)) return part;
        const entry = { ...part as ObjectValue };
        if (typeof entry.text === 'string') {
          const projectedText = this.projectMentions(agent, entry.text);
          entry.text = projectedText;
          textChunks.push(projectedText);
        }
        if (typeof entry.url === 'string') {
          const ref = this.attachmentRef(agent, entry.url);
          if (ref) {
            entry.attachment_id = ref;
            if (entry.url.startsWith('external:') && !isRasterImageMime(typeof entry.content_type === 'string' ? entry.content_type : undefined)) {
              delete entry.url;
            }
          }
        }
        return entry;
      });
      const senderKind = (out.sender as ObjectValue | undefined)?.kind ?? (out.sender as ObjectValue | undefined)?.type ?? out.sender_type;
      if (senderKind === 'user' && !out.pa_agent_id && !out.emojis && textChunks.length) {
        const inlineEmojis = projectInlineEmojisForAgent(textChunks.join('\n'));
        if (inlineEmojis.length) out.emojis = inlineEmojis;
      }
    } else if (typeof out.content === 'string') {
      const projectedText = this.projectMentions(agent, out.content);
      out.content = projectedText;
      const senderKind = (out.sender as ObjectValue | undefined)?.kind ?? (out.sender as ObjectValue | undefined)?.type ?? out.sender_type;
      if (senderKind === 'user' && !out.pa_agent_id && !out.emojis) {
        const inlineEmojis = projectInlineEmojisForAgent(projectedText);
        if (inlineEmojis.length) out.emojis = inlineEmojis;
      }
    }
    if (Array.isArray(out.attachments)) {
      out.attachments = out.attachments.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const entry = { ...item as ObjectValue };
        if (typeof entry.url === 'string') {
          const ref = this.attachmentRef(agent, entry.url);
          if (ref) {
            entry.attachment_id = ref;
            if (entry.url.startsWith('external:') && !isRasterImageMime(typeof entry.content_type === 'string' ? entry.content_type : undefined)) {
              delete entry.url;
            }
          }
        }
        return entry;
      });
    }
    if (out.source && typeof out.source === 'object' && !Array.isArray(out.source)) {
      const src = { ...out.source as ObjectValue };
      const rawConvId = typeof src.conversation_id === 'string' ? src.conversation_id : undefined;
      if ('target' in src) src.target = this.targetRef(agent, src.target, { base: rawConvId });
      if ('reply_target' in src) src.reply_target = this.targetRef(agent, src.reply_target, { base: rawConvId });
      if (rawConvId !== undefined) src.conversation_id = this.conversationRef(agent, rawConvId);
      out.source = src;
    }
    if (out.thread && typeof out.thread === 'object' && !Array.isArray(out.thread)) {
      const thread = { ...out.thread as ObjectValue };
      const rawRoot = typeof thread.root_message_id === 'string' ? thread.root_message_id : undefined;
      if ('target' in thread) thread.target = this.targetRef(agent, thread.target, { root: rawRoot });
      if (rawRoot !== undefined) thread.root_message_id = this.messageRef(agent, rawRoot);
      if (Array.isArray(thread.earlier_replies)) {
        thread.earlier_replies = thread.earlier_replies.map(item =>
          item && typeof item === 'object' ? { ...item as ObjectValue, ...(typeof (item as ObjectValue).id === 'string' ? { id: this.messageRef(agent, (item as ObjectValue).id as string) } : {}) } : item);
      }
      out.thread = thread;
    }
    if (out.system_notice && typeof out.system_notice === 'object' && !Array.isArray(out.system_notice)) {
      const notice = { ...out.system_notice as ObjectValue };
      if (typeof notice.source_message_id === 'string') notice.source_message_id = this.messageRef(agent, notice.source_message_id);
      out.system_notice = notice;
    }
    return out;
  }

  /** Project a PA security incident or personal event payload so every agent-facing ID is <= 8 chars. */
  projectIncidentPayload(agent: string, item: ObjectValue): ObjectValue {
    const out: ObjectValue = { ...item };
    if (typeof out.incident_ref === 'string') out.incident_ref = this.incidentRef(agent, out.incident_ref);
    if (typeof out.incident_id === 'string') out.incident_id = this.incidentRef(agent, out.incident_id);
    if (typeof out.owner_target === 'string') out.owner_target = this.targetRef(agent, out.owner_target);
    if (typeof out.peer_target === 'string') out.peer_target = this.targetRef(agent, out.peer_target);
    if (typeof out.target_conversation_target === 'string') out.target_conversation_target = this.targetRef(agent, out.target_conversation_target);
    if (typeof out.fallback_owner_target === 'string') out.fallback_owner_target = this.targetRef(agent, out.fallback_owner_target);
    if (typeof out.conversation_id === 'string') out.conversation_id = this.conversationRef(agent, out.conversation_id);
    if (typeof out.source_message_id === 'string') out.source_message_id = this.messageRef(agent, out.source_message_id);
    if (typeof out.original_message_id === 'string') out.original_message_id = this.messageRef(agent, out.original_message_id);
    if (typeof out.owner_notice_message_id === 'string') out.owner_notice_message_id = this.messageRef(agent, out.owner_notice_message_id);
    if (typeof out.peer_notice_message_id === 'string') out.peer_notice_message_id = this.messageRef(agent, out.peer_notice_message_id);
    if (typeof out.actor_id === 'string') out.actor_id = this.userRef(agent, out.actor_id);
    if (out.conversation && typeof out.conversation === 'object' && !Array.isArray(out.conversation)) {
      const conv = { ...out.conversation as ObjectValue };
      if (typeof conv.id === 'string') conv.id = this.conversationRef(agent, conv.id);
      out.conversation = conv;
    }
    return out;
  }

  private projectThreadContext(agent: string, value: unknown): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const ctx = { ...value as ObjectValue };
    const rawRoot = typeof ctx.root_message_id === 'string' ? ctx.root_message_id : undefined;
    if ('target' in ctx) ctx.target = this.targetRef(agent, ctx.target, { root: rawRoot });
    if (rawRoot !== undefined) ctx.root_message_id = this.messageRef(agent, rawRoot);
    if (ctx.root_represents) ctx.root_represents = this.principalRef(agent, ctx.root_represents);
    if (typeof ctx.root_excerpt === 'string') ctx.root_excerpt = this.projectMentions(agent, ctx.root_excerpt);
    if (Array.isArray(ctx.earlier_replies)) {
      ctx.earlier_replies = ctx.earlier_replies.map(item => {
        if (!item || typeof item !== 'object') return item;
        const entry = { ...item as ObjectValue };
        if (typeof entry.id === 'string') entry.id = this.messageRef(agent, entry.id);
        if (entry.represents) entry.represents = this.principalRef(agent, entry.represents);
        if (typeof entry.excerpt === 'string') entry.excerpt = this.projectMentions(agent, entry.excerpt);
        return entry;
      });
    }
    return ctx;
  }

  /** Present compact <= 8-char references without changing canonical delivery or query records.
   *
   * Args:
   *   agent: Trusted product Agent identity.
   *   method: Product method whose known response fields are projected.
   *   value: Canonical result; user content and unknown methods pass through.
   * Returns:
   *   Model-visible result with stable <= 8-char references and duplicate send targets removed.
   * Side Effects:
   *   Persists new mappings before returning them to the model.
   */
  result(agent: string, method: string, value: unknown, action?: string): unknown {
    if (!PROJECTED_RESULT_METHODS.has(method)) return value;
    return stripVisualActorFields(this.projectResult(agent, method, value, action));
  }

  private projectResult(agent: string, method: string, value: unknown, action?: string): unknown {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    if (method === 'crewden') return this.crewdenReferences(agent, value, true);
    const body = { ...value } as ObjectValue;
    const cursor = (object: ObjectValue): ObjectValue => ({ ...object,
      ...(typeof object.next_cursor === 'string' ? { next_cursor: this.reference(agent, `cursor:${method}`, object.next_cursor, 'p_') } : {}),
    });
    const projectParticipant = (item: unknown): unknown => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
      const obj = { ...item as ObjectValue };
      if (typeof obj.id === 'string') obj.id = this.userRef(agent, obj.id);
      if (typeof obj.user_id === 'string') {
        const shortId = this.userRef(agent, obj.user_id);
        obj.user_id = shortId;
        if (typeof obj.mention === 'string') obj.mention = `<mention type="user" target_id="${shortId}"/>`;
      }
      return obj;
    };
    const conversation = (object: ObjectValue): ObjectValue => {
      const rawParent = typeof object.parent_target === 'string' ? object.parent_target : undefined;
      const out: ObjectValue = {
        ...object,
        ...('target' in object ? { target: this.targetRef(agent, object.target, { base: rawParent }) } : {}),
        ...('parent_target' in object ? { parent_target: this.targetRef(agent, object.parent_target) } : {}),
        ...('id' in object ? { id: this.targetRef(agent, object.id, { base: rawParent }) } : {}),
      };
      if (Array.isArray(out.members)) out.members = out.members.map(projectParticipant);
      if (Array.isArray(out.participants)) out.participants = out.participants.map(projectParticipant);
      return out;
    };
    if (method === 'inbox') {
      const rawRootHint = body.thread_context && typeof body.thread_context === 'object' && !Array.isArray(body.thread_context)
        ? (body.thread_context as ObjectValue).root_message_id : undefined;
      const rawParentHint = typeof body.parent_target === 'string' ? body.parent_target : undefined;
      if (Array.isArray(body.sources)) body.sources = body.sources.map(source => conversation(source as ObjectValue));
      if (Array.isArray(body.delegated_threads)) {
        body.delegated_threads = (body.delegated_threads as ObjectValue[]).map(item => ({
          ...item,
          ...('target' in item ? { target: this.targetRef(agent, item.target) } : {}),
        }));
      }
      if (Array.isArray(body.messages)) body.messages = (body.messages as ObjectValue[]).map(msg => this.projectMessageRecord(agent, msg));
      if (body.thread_context) body.thread_context = this.projectThreadContext(agent, body.thread_context);
      if (Array.isArray(body.review_failures)) {
        body.review_failures = (body.review_failures as ObjectValue[]).map(item => ({
          ...item,
          ...(typeof item.message_id === 'string' ? { message_id: this.messageRef(agent, item.message_id) } : {}),
          ...(typeof item.conversation_id === 'string' ? { conversation_id: this.conversationRef(agent, item.conversation_id) } : {}),
        }));
      }
      if (Array.isArray(body.security_incidents)) {
        body.security_incidents = (body.security_incidents as ObjectValue[]).map(item => this.projectIncidentPayload(agent, item));
      }
      if (typeof body.incident_ref === 'string') body.incident_ref = this.incidentRef(agent, body.incident_ref);
      if (typeof body.incident_id === 'string') body.incident_id = this.incidentRef(agent, body.incident_id);
      if (typeof body.message_id === 'string') body.message_id = this.messageRef(agent, body.message_id);
      if ('target' in body) body.target = this.targetRef(agent, body.target, { base: rawParentHint, root: rawRootHint });
      if ('parent_target' in body) body.parent_target = this.targetRef(agent, body.parent_target);
      return cursor(body);
    }
    if (method === 'threads') {
      if (Array.isArray(body.threads)) {
        body.threads = (body.threads as ObjectValue[]).map(item => {
          const rawParent = typeof item.parent_target === 'string' ? item.parent_target : undefined;
          const rawRoot = typeof item.root_message_id === 'string' ? item.root_message_id : undefined;
          return {
            ...item,
            ...('target' in item ? { target: this.targetRef(agent, item.target, { base: rawParent, root: rawRoot }) } : {}),
            ...('parent_target' in item ? { parent_target: this.targetRef(agent, item.parent_target) } : {}),
            ...(item.root_represents ? {root_represents:this.principalRef(agent,item.root_represents)} : {}),
            ...(rawRoot !== undefined ? { root_message_id: this.messageRef(agent, rawRoot) } : {}),
          };
        });
      }
      const result = cursor(conversation(body));
      if (action === 'list') {
        delete result.has_more;
        if (!result.next_cursor) delete result.next_cursor;
      }
      return result;
    }
    if (method === 'worker.thread.read' && 'attachment_id' in body && 'local_path' in body) {
      return body;
    }
    if (method === 'conversations' || method === 'read_messages' || method === 'search_messages' || method === 'worker.thread.read') {
      if (Array.isArray(body.conversations)) body.conversations = body.conversations.map(item => conversation(item as ObjectValue));
      if (body.conversation && typeof body.conversation === 'object' && !Array.isArray(body.conversation)) {
        const nested = conversation(body.conversation as ObjectValue);
        if (typeof nested.creator_id === 'string') nested.creator_id = this.userRef(agent, nested.creator_id);
        if (typeof nested.owner_id === 'string') nested.owner_id = this.userRef(agent, nested.owner_id);
        if (Array.isArray(nested.participant_ids)) {
          nested.participant_ids = nested.participant_ids.map(item => typeof item === 'string' ? this.userRef(agent, item) : item);
        }
        body.conversation = nested;
      }
      const result = cursor(conversation(body));
      if (result.id === result.target) delete result.id;
      const isMessagesMethod = method === 'read_messages' || method === 'search_messages' || method === 'worker.thread.read' || ['read', 'search'].includes(action ?? '');
      if (isMessagesMethod || action === 'list') {
        delete result.has_more;
        if (!result.next_cursor) delete result.next_cursor;
      }
      if (result.thread_root && typeof result.thread_root === 'object' && !Array.isArray(result.thread_root)) {
        result.thread_root = this.projectMessageRecord(agent, result.thread_root as ObjectValue);
      }
      if (isMessagesMethod && Array.isArray(result.messages)) {
        const messages: ObjectValue[] = [];
        for (const raw of result.messages as ObjectValue[]) {
          const projected = this.projectMessageRecord(agent, raw);
          if (typeof projected.part_key !== 'string') { messages.push(projected); continue; }
          const index = Number(projected.part_key) + 1;
          const total = Number(projected.total_parts);
          const previous = messages.at(-1);
          const partial = previous?.partial as { first_part?: number; last_part?: number; total_parts?: number } | undefined;
          if (previous && previous.message_id === projected.message_id && partial?.last_part === index - 1 && partial.total_parts === total && JSON.stringify(previous.source) === JSON.stringify(projected.source)) {
            previous.content = [...previous.content as unknown[], ...projected.content as unknown[]];
            partial.last_part = index;
            if (partial.first_part === 1 && partial.last_part === total) delete previous.partial;
            continue;
          }
          const { part_key: _part, total_parts: _total, complete_message: complete, ...message } = projected;
          const isKnown = Number.isInteger(index) && Number.isInteger(total) && total >= index;
          messages.push({ ...message,
            ...(isKnown && !(index === 1 && total === 1) ? { partial: { first_part: index, last_part: index, total_parts: total } }
              : !isKnown && !complete ? { partial: { status: 'unknown' } } : {}) });
        }
        result.messages = messages;
      }
      return result;
    }
    if (method === 'personal_sources') {
      if (Array.isArray(body.items)) {
        body.items = (body.items as ObjectValue[]).map(item => {
          const out: ObjectValue = {
            ...item,
            ...(typeof item.id === 'string' ? { id: this.conversationRef(agent, item.id) } : {}),
            ...(typeof item.creator_id === 'string' ? { creator_id: this.userRef(agent, item.creator_id) } : {}),
            ...(typeof item.owner_id === 'string' ? { owner_id: this.userRef(agent, item.owner_id) } : {}),
          };
          if (Array.isArray(out.participants)) out.participants = out.participants.map(projectParticipant);
          if (Array.isArray(out.participant_ids)) out.participant_ids = out.participant_ids.map(pid => typeof pid === 'string' ? this.userRef(agent, pid) : pid);
          return out;
        });
      }
      if (body.policy && typeof body.policy === 'object' && !Array.isArray(body.policy)) {
        const policy = { ...body.policy as ObjectValue };
        if (Array.isArray(policy.excluded_conversation_ids)) {
          policy.excluded_conversation_ids = policy.excluded_conversation_ids.map(id =>
            typeof id === 'string' ? this.conversationRef(agent, id) : id);
        }
        body.policy = policy;
      }
      return body;
    }
    if (method === 'task_graph') {
      if (body.result && typeof body.result === 'object' && !Array.isArray(body.result)) {
        return { ...body, result: this.projectTaskGraphObject(agent, body.result as ObjectValue, cursor) };
      }
      return this.projectTaskGraphObject(agent, body, cursor);
    }
    if (method === 'thread_delegation.bind' || method === 'thread_delegation.undelegate' || method === 'worker.thread.reply') {
      if ('thread_target' in body && typeof body.thread_target === 'string') body.thread_target = this.targetRef(agent, body.thread_target);
      if ('target' in body) body.target = this.targetRef(agent, body.target);
      if ('conversation_id' in body && typeof body.conversation_id === 'string') body.conversation_id = this.conversationRef(agent, body.conversation_id);
      if (typeof body.message_id === 'string') body.message_id = this.messageRef(agent, body.message_id);
      if (typeof body.operation_id === 'string') body.operation_id = this.operationRef(agent, body.operation_id);
      return body;
    }
    if (method === 'send_message' || method === 'send_user_message') {
      // Direct sends expose conversation_id as well as a reusable target for follow-up reads.
      if ('conversation_id' in body) body.conversation_id = this.conversationRef(agent, String(body.conversation_id));
      if (body.status === 'sent' && typeof body.conversation_id === 'string' &&
          typeof body.target === 'string' && /^(user|agent):[^:]+$/.test(body.target)) {
        body.target = body.conversation_id;
      } else if ('target' in body) {
        body.target = this.targetRef(agent, body.target);
        if (typeof body.target === 'string' && splitThreadTarget(body.target.replace(/^conversation:/, '')).base === body.conversation_id) delete body.conversation_id;
      }
      if (typeof body.message_id === 'string') body.message_id = this.messageRef(agent, body.message_id);
      if (typeof body.operation_id === 'string') body.operation_id = this.operationRef(agent, body.operation_id);
      if (Array.isArray(body.inbox_targets)) body.inbox_targets = body.inbox_targets.map(target => this.targetRef(agent, target));
      return body;
    }
    return value;
  }
}
