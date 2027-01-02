import {taskRemovalScope} from './task-removal.js';
import { isOwnerInternalConversation } from './collaboration.js';
import {query} from './context.js';
import { taskHttp } from '@nano/product-contracts/im-task-http';
import { jsonRouteOptions } from './json-response.js';
import {
  MAX_PROPOSED_TASKS_PER_CONVERSATION,
  MAX_TASK_WAIT_MS,
  isTaskMode,
  isTaskStatus,
  isTaskWaitKind,
  type ChatMessage,
  type TaskExecutionChange,
  type TaskExecutionState,
  type TaskWaitInspection,
} from '@nano/product-contracts';
import { sortedJsonUtf8 } from '@nano/product-contracts/serialization';
import { lifecycle, requireLifecycle } from './agent-lifecycle.js';
import { definitionsForRole, effectiveFeatures } from '@nano/product-contracts/capabilities';
import { agentAvailable, canAccessSpace, canActorAccess, ownerAccount } from "./identity.js";
import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { FastifyInstance } from "fastify";
import type { ImContext } from "./context.js";
import type { Messaging } from "./messaging.js";
import { conversationAccess, qualifiedUser } from "./conversation-access.js";
import { conversationName, listConversationTitleMembers } from "./conversation-name.js";
import { taskContextEligible } from "./task-context-access.js";
import { taskNotices } from "./task-notifications.js";
import { attachHumanAvatars } from "./human-avatar-projection.js";
import { paPrincipal } from "./pa-principal.js";

type Obj = Record<string, any>;
export const EXPIRED_EVENT_CUE_CHANGE_NOTE = '等待窗口已过，自动收口';
/** Count an Agent's durable responsibility across all conversations. */
export function activeTaskCount(db: DatabaseSync, agentId: string): number {
  return Number(db.prepare("SELECT count(*) AS count FROM task_graphs g, json_each(g.document_json,'$.nodes') n WHERE json_extract(n.value,'$.assignee.type')='agent' AND json_extract(n.value,'$.assignee.id')=? AND json_extract(n.value,'$.status') IN ('doing','waiting')").get(agentId)!.count);
}

/** A pending configuration may withdraw Task behavior, its tool, or both. */
export function withdrawsTask(previous: Obj, candidate: Obj): boolean {
  const prevDefs = definitionsForRole(Boolean(previous.personal_agent), undefined, previous.work_mode === 'global' ? 'global' : 'single_thread');
  const nextDefs = definitionsForRole(Boolean(candidate.personal_agent), undefined, candidate.work_mode === 'global' ? 'global' : 'single_thread');
  return effectiveFeatures(previous.features, prevDefs, previous).task_graph
      && !effectiveFeatures(candidate.features, nextDefs, candidate).task_graph
    || (previous.tool_allowlist === undefined || previous.tool_allowlist.includes('task_graph'))
      && candidate.tool_allowlist !== undefined && !candidate.tool_allowlist.includes('task_graph');
}
export interface TaskGraphActor {
  /** Internal only. Never decoded from the command body. */
  approvedDeletion?: string;
  kind: "user" | "agent";
  id: string;
  node_id?: string;
  source_message_id?: string;
  lifecycle_revision?: number;
}
export class TaskGraphError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: Obj = {},
  ) {
    super(message);
  }
  asDict() {
    return { code: this.code, message: this.message, ...this.details };
  }
}
function fail(code: string, message: string): never {
  throw new TaskGraphError(code, message);
}
function text(value: any, field: string, limit = 128, empty = false): string {
  if (typeof value !== "string" || value.length > limit || (!empty && !value.trim()))
    fail(
      "invalid_arguments",
      `${field} must be a string of ${empty ? "at most" : "1–"}${limit} characters`,
    );
  return value;
}
function invalid(message: string): never {
  return fail("invalid_graph", message);
}
function forbidden(): never {
  return fail("not_found_or_forbidden", "Task graph or conversation is not accessible");
}
function newNode(
  id: string,
  container: string | null,
  title: string,
  actor: string,
  now: string,
  fields: Obj = {},
): Obj {
  return {
    id,
    container_id: container,
    title,
    description: "",
    mode: "none",
    status: "todo",
    result: "",
    derived_from_id: null,
    selected_candidate_id: null,
    selection_reason: "",
    links: [],
    order: 0,
    last_chat_id: null,
    ...fields,
    created_at: now,
    updated_at: now,
    updated_by: actor,
  };
}

function rootDefinition(args: Obj) {
  const title = text(args.title, "title", 240);
  const description = text(args.description ?? "", "description", 32000, true);
  const addsRootChild = Array.isArray(args.operations) &&
    args.operations.some((op: Obj | null) => op?.op === "add_task" && op.container_id === "n1");
  return {title, description, mode: args.mode ?? (addsRootChild ? "dag" : "none")};
}

// Both phases construct the root from the same command, using their own identity and timestamp.
function initialTaskGraph(
  args: Obj,
  root: ReturnType<typeof rootDefinition>,
  scope: {graph_id: string; owner_id?: string; conversation_id: string; thread_root_id?: string | null},
  identity: Obj,
  author: string,
  at: string,
): Obj {
  const node = newNode("n1", null, root.title, author, at, {
    description: root.description,
    status: args.status ?? "todo",
    result: text(args.result ?? "", "result", 32000, true),
    mode: root.mode,
    created_by: identity,
    updated_by_actor: identity,
    assignee: args.assignee == null ? null : actorRef(args.assignee),
    ...(args.proposed_for_user_id != null ? {proposed_for_user_id: args.proposed_for_user_id} : {}),
    ...(args.wait ? {wait: args.wait} : {}),
  });
  return {
    schema_version: 2,
    ...scope,
    thread_root_id: scope.thread_root_id ?? null,
    root_node_id: node.id,
    revision: 1,
    nodes: [node],
    dependencies: [],
    created_at: at,
    updated_at: at,
    updated_by: author,
  };
}

function acyclic(edges: Obj[]) {
  if (!edges.length) return;
  // An unfinished visit is marked null. Finished vertices no longer need an adjacency list.
  const outgoing = new Map<string, string[] | null>();
  for (const {from, to} of edges) {
    const targets = outgoing.get(from);
    if (targets) targets.push(to);
    else outgoing.set(from, [to]);
  }
  function reachesCycle(id: string): boolean {
    const targets = outgoing.get(id);
    if (!targets) return targets === null;
    outgoing.set(id, null);
    if (targets.some(reachesCycle)) return true;
    outgoing.delete(id);
    return false;
  }
  for (const id of outgoing.keys()) if (reachesCycle(id)) invalid("Relationships must not contain a cycle");
}
export function validateDocument(doc: Obj) {
  if (doc.schema_version !== 2) invalid("Unsupported task graph schema_version");
  if (doc.thread_root_id != null) text(doc.thread_root_id, "thread_root_id", 128);
  if (
    !Array.isArray(doc.nodes) ||
    doc.nodes.length < 1 ||
    doc.nodes.length > 500 ||
    !Array.isArray(doc.dependencies) ||
    doc.dependencies.length > 1000
  )
    invalid("A graph allows at most 500 nodes and 1000 dependencies");
  const nodes: Obj[] = doc.nodes,
    by = new Map(nodes.map((n) => [n.id, n]));
  const root = by.get(doc.root_node_id);
  if (by.size !== nodes.length || !root) invalid("Node IDs must be unique and include the root");
  if (root.container_id !== null || !isTaskMode(root.mode))
    invalid("The root must have no container and a valid mode");
  const derivations: Obj[] = [];
  for (const n of nodes) {
    text(n.title, "title", 240);
    actorRef(n.created_by);
    if (n.assignee !== null) actorRef(n.assignee);
    text(n.description, "description", 32000, n.status !== "proposed");
    text(n.result, "result", 32000, true);
    text(n.selection_reason, "selection_reason", 8000, true);
    if (!isTaskMode(n.mode) || !isTaskStatus(n.status))
      invalid("Unknown node mode or record status");
    if (n.proposed_for_user_id != null) {
      text(n.proposed_for_user_id, "proposed_for_user_id", 128);
    }
    if (n.status === 'waiting') {
      if (!n.wait || typeof n.wait !== 'object' || Array.isArray(n.wait)) invalid('Waiting requires a reason');
      const waitKeys = [
        'reason',
        'schedule_id',
        'owner_agent_id',
        'session_id',
        'next_check_at',
        'asked_user_id',
        'kind',
        'condition',
        'expires_at',
        'source_message_ids',
      ];
      if (Object.keys(n.wait).some(k => !waitKeys.includes(k))) fail('invalid_arguments', 'Unknown fields in wait');
      text(n.wait.reason, 'wait.reason', 8000);
      if (n.wait.schedule_id != null) text(n.wait.schedule_id, 'wait.schedule_id', 256);
      if (n.wait.asked_user_id != null) text(n.wait.asked_user_id, 'wait.asked_user_id', 128);
      if (n.wait.kind != null) {
        if (!isTaskWaitKind(n.wait.kind)) fail('invalid_arguments', 'wait.kind must be scheduled, human_reply, event_cue, or external_state');
      } else {
        delete n.wait.kind;
      }
      if (n.wait.condition != null) {
        if (typeof n.wait.condition !== 'string') fail('invalid_arguments', 'wait.condition must be a string');
        const cond = n.wait.condition.trim();
        if (!cond) {
          delete n.wait.condition;
        } else {
          if (cond.length > 300) fail('invalid_arguments', 'wait.condition must be at most 300 characters');
          n.wait.condition = cond;
        }
      } else {
        delete n.wait.condition;
      }
      if (n.wait.expires_at != null) {
        if (typeof n.wait.expires_at === 'string' && !n.wait.expires_at.trim()) {
          delete n.wait.expires_at;
        } else {
          const rawExpiry = text(n.wait.expires_at, 'wait.expires_at', 128);
          if (!Number.isFinite(Date.parse(rawExpiry))) fail('invalid_arguments', 'wait.expires_at must be a valid ISO 8601 timestamp');
          n.wait.expires_at = rawExpiry;
        }
      } else {
        delete n.wait.expires_at;
      }
      if (n.wait.source_message_ids != null) {
        if (!Array.isArray(n.wait.source_message_ids) || n.wait.source_message_ids.length > 10) {
          fail('invalid_arguments', 'wait.source_message_ids must be an array of at most 10 message IDs');
        }
        const deduped: string[] = [];
        const seen = new Set<string>();
        for (const item of n.wait.source_message_ids) {
          const msgId = text(item, 'wait.source_message_ids[]', 128);
          if (!seen.has(msgId)) {
            seen.add(msgId);
            deduped.push(msgId);
          }
        }
        if (deduped.length) n.wait.source_message_ids = deduped;
        else delete n.wait.source_message_ids;
      } else {
        delete n.wait.source_message_ids;
      }
    }
    if (!Number.isInteger(n.order)) invalid("order must be an integer");
    if (!Array.isArray(n.links) || n.links.length > 20)
      invalid("links must contain at most 20 URLs");
    for (const link of n.links) {
      text(link, "link", 2048);
      let allowed = /^\/im\/v1\/conversations\/.*\/(images|attachments)\//.test(link);
      try {
        const u = new URL(link);
        allowed = ["http:", "https:"].includes(u.protocol) && !!u.host;
      } catch {}
      if (!allowed) invalid("Links must be HTTP(S) URLs or protected IM attachment references");
    }
    if (n.id !== root.id) {
      let p = by.get(n.container_id);
      if (!p || p.mode === "none") invalid("Every non-root node must belong to a subdivided scope");
      for (let depth = 1; ; depth++) {
        if (depth >= 8)
          invalid("Containment must reach the root within eight levels without a cycle");
        if (p.id === root.id) break;
        p = by.get(p.container_id);
        if (!p) invalid("Containment must reach the root");
      }
    }
    if (n.derived_from_id !== null) {
      const source = by.get(n.derived_from_id),
        parent = by.get(n.container_id);
      if (!source || !parent || parent.mode !== "explore" || source.container_id !== parent.id)
        invalid("A direction source must belong to the same exploration scope");
      derivations.push({ from: source.id, to: n.id });
    }
    if (n.selected_candidate_id !== null) {
      const selected = by.get(n.selected_candidate_id);
      if (
        n.mode !== "explore" ||
        !selected ||
        selected.container_id !== n.id ||
        selected.status === "closed"
      )
        invalid("The selected direction must be a non-closed direct exploration candidate");
    }
  }
  for (const edge of doc.dependencies) {
    const start = by.get(edge.from),
      end = by.get(edge.to),
      parent = by.get(start?.container_id);
    if (!start || !end || !parent || parent.mode !== "dag" || end.container_id !== parent.id)
      invalid("Dependencies must join direct children of the same plan scope");
  }
  if (
    new Set(doc.dependencies.map((e: Obj) => `${e.from}\0${e.to}`)).size !== doc.dependencies.length
  )
    invalid("Dependencies must be unique");
  // DAG dependencies and exploration derivations cannot share vertices across their scopes.
  acyclic(derivations.length ? derivations.concat(doc.dependencies) : doc.dependencies);
}
// Older documents can lack the next ordinal. Deleted node numbers must never be reused.
function nextNodeNumber(nodes: Obj[], minimum = nodes.length): number {
  let last = minimum;
  for (const node of nodes) if (/^n\d+$/.test(node.id)) last = Math.max(last, Number(node.id.slice(1)));
  return last + 1;
}
const editable = ["title", "description", "mode", "status", "result", "links", "order", "wait", "proposed_for_user_id"];
export function applyOperations(
  document: Obj,
  operations: any,
  actor: string,
  now: string,
  note: string,
  identity: Obj,
) {
  if (!Array.isArray(operations) || operations.length < 1 || operations.length > 100)
    fail("invalid_arguments", "operations must contain 1–100 items");
  const doc = structuredClone(document),
    nodes = new Map<string, Obj>(doc.nodes.map((n: Obj) => [n.id, n])),
    refs: Obj = {},
    changed = new Set<string>();
  const allowed: Obj = {
    add_task: ["op", "client_ref", "container_id", "derived_from_id", "assignee", ...editable],
    update_task: ["op", "node_id", "patch"],
    approve_task: ["op", "node_id", "assignee"],
    set_assignee: ["op", "node_id", "assignee"],
    claim_task: ["op", "node_id"],
    add_dependency: ["op", "from", "to"],
    remove_dependency: ["op", "from", "to"],
    set_derivation: ["op", "node_id", "derived_from_id"],
    select_candidate: ["op", "scope_id", "node_id", "reason"],
  };
  function resolve(value: any, nullable = false): any {
    if (value == null && nullable) return null;
    const ref = text(value, "node reference"),
      id = ref.startsWith("@") ? refs[ref.slice(1)] : ref;
    if (!nodes.has(id)) invalid(`Unknown node or forward reference: ${ref}`);
    return id;
  }
  for (const [index, op] of operations.entries()) {
    try {
      if (!op || !allowed[op.op]) fail("invalid_arguments", "Unknown operation");
      if (Object.keys(op).some((k) => !allowed[op.op].includes(k)))
        fail("invalid_arguments", `Unknown fields for ${op.op}`);
      if (op.op === "add_task") {
        const ref = text(op.client_ref, "client_ref");
        if (refs[ref] || ref.startsWith("@"))
          invalid("client_ref must be unique within the batch and not start with @");
        const parent = resolve(op.container_id);
        const ordinal = doc.next_node_number ?? nextNodeNumber(doc.nodes, nodes.size);
        const id = `n${ordinal}`;
        doc.next_node_number = ordinal + 1;
        const fields = Object.fromEntries(editable.filter((k) => k in op).map((k) => [k, op[k]]));
        const n = newNode(id, parent, op.title, actor, now, {
          ...fields,
          created_by: identity,
          updated_by_actor: identity,
          assignee: op.assignee === undefined || op.assignee === null ? null : actorRef(op.assignee),
          derived_from_id: resolve(op.derived_from_id, true),
        });
        doc.nodes.push(n);
        nodes.set(id, n);
        refs[ref] = id;
        changed.add(id);
        changed.add(parent);
      } else if (op.op === "approve_task") {
        const id = resolve(op.node_id),
          n = nodes.get(id)!;
        if (n.status !== "proposed") invalid("Only a proposed task can be approved");
        if (op.assignee !== undefined)
          n.assignee = op.assignee === null ? null : actorRef(op.assignee);
        const parent = n.container_id ? nodes.get(n.container_id) : null;
        const blockedByDag =
          parent?.mode === "dag" &&
          doc.dependencies.some((e: Obj) => e.to === id && nodes.get(e.from)?.status !== "done");
        n.status = n.assignee?.type === "agent" && !blockedByDag ? "doing" : "todo";
        changed.add(id);
      } else if (op.op === "set_assignee" || op.op === "claim_task") {
        const id = resolve(op.node_id), n = nodes.get(id)!;
        if (op.op === "claim_task") {
          if (n.assignee && !sameActor(n.assignee, identity)) fail("already_assigned", "Task is already assigned; use explicit reassignment");
          if (n.status === "done" && !note.trim()) invalid("Reopening completed work requires a change_note");
          n.assignee = identity;
          n.status = "doing";
        } else n.assignee = op.assignee === null ? null : actorRef(op.assignee);
        changed.add(id);
      } else if (op.op === "update_task") {
        const id = resolve(op.node_id),
          n = nodes.get(id)!,
          p = op.patch;
        if (
          !p ||
          Array.isArray(p) ||
          typeof p !== "object" ||
          !Object.keys(p).length ||
          Object.keys(p).some((k) => !editable.includes(k))
        )
          fail("invalid_arguments", "patch must contain only editable node fields");
        if ("mode" in p && p.mode !== n.mode && doc.nodes.some((c: Obj) => c.container_id === id))
          invalid("A non-empty scope cannot change its internal mode");
        if (n.status === "done" && p.status === "doing" && !note.trim())
          invalid("Reopening completed work requires a change_note");
        Object.assign(n, p);
        changed.add(id);
      } else if (["add_dependency", "remove_dependency"].includes(op.op)) {
        const from = resolve(op.from),
          to = resolve(op.to);
        const i = doc.dependencies.findIndex((e: Obj) => e.from === from && e.to === to);
        if (op.op === "add_dependency" && i < 0) doc.dependencies.push({ from, to });
        else if (op.op === "remove_dependency") {
          if (i < 0) fail("relation_not_found", "That dependency does not exist");
          doc.dependencies.splice(i, 1);
        }
        changed.add(from);
        changed.add(to);
      } else if (op.op === "set_derivation") {
        const id = resolve(op.node_id),
          n = nodes.get(id)!;
        if (nodes.get(n.container_id)?.mode !== "explore")
          invalid("Derivation can only be changed inside an exploration scope");
        n.derived_from_id = resolve(op.derived_from_id, true);
        changed.add(id);
      } else {
        const id = resolve(op.scope_id),
          n = nodes.get(id)!;
        if (n.mode !== "explore") invalid("Selection can only be changed on an exploration scope");
        n.selected_candidate_id = resolve(op.node_id, true);
        n.selection_reason = text(op.reason ?? "", "reason", 8000, true);
        changed.add(id);
      }
    } catch (e) {
      if (e instanceof TaskGraphError) e.details.operation_index = index;
      throw e;
    }
  }
  for (const n of doc.nodes) {
    if (n.status !== "waiting") delete n.wait;
    if (n.proposed_for_user_id === null) delete n.proposed_for_user_id;
  }
  validateDocument(doc);
  for (const id of changed)
    Object.assign(nodes.get(id)!, {
      updated_at: now,
      updated_by: actor,
      updated_by_actor: identity,
      change_note: note,
    });
  Object.assign(doc, {
    revision: document.revision + 1,
    updated_at: now,
    updated_by: actor,
  });
  return { document: doc, refs, changed: [...changed].sort() };
}
function actorRef(value: any): Obj {
  if (!value || !["user", "agent"].includes(value.type) || typeof value.id !== "string" || !value.id || Object.keys(value).some(k => !["type", "id"].includes(k)))
    fail("invalid_arguments", "Actor must contain type and id");
  return { type: value.type, id: value.id };
}
function sameActor(a: Obj | null, b: Obj | null): boolean {
  return a?.type === b?.type && a?.id === b?.id;
}
function graphNode(doc: Obj | null, id: string): Obj | undefined {
  return doc?.nodes.find((node: Obj) => node.id === id);
}
function emptyCounts(): Obj {
  return {proposed:0,todo:0,doing:0,waiting:0,in_review:0,done:0,paused:0,backlog:0,closed:0,total:0};
}
function countStatus(counts: Obj, status: string) {
  counts[status] = (counts[status] ?? 0) + 1;
  counts.total++;
}
function directCounts(nodes: Obj[], id: string): Obj {
  const counts = emptyCounts();
  for (const n of nodes) if (n.container_id === id) countStatus(counts, n.status);
  return counts;
}
function compareTaskCards(a: Obj, b: Obj): number {
  return b.updated_at.localeCompare(a.updated_at)
    || b.graph_id.localeCompare(a.graph_id)
    || b.node_id.localeCompare(a.node_id);
}

function readCardCursor(value: unknown, identity: Obj, errorMessage: string): Obj | undefined {
  if (value == null) return;
  try {
    const saved = JSON.parse(Buffer.from(text(value, "cursor", 2048), "base64url").toString());
    if (sortedJsonUtf8(saved.identity) !== sortedJsonUtf8(identity)) throw Error();
    const after = saved.after;
    text(after.updated_at, "cursor time");
    text(after.graph_id, "cursor graph");
    text(after.node_id, "cursor node");
    return after;
  } catch {
    fail("invalid_arguments", errorMessage);
  }
}

// Existing cursors compare raw wire strings, even though cards are sorted with localeCompare.
function followsCursor(card: Obj, after: Obj) {
  return card.updated_at < after.updated_at ||
    (card.updated_at === after.updated_at && (card.graph_id < after.graph_id ||
      (card.graph_id === after.graph_id && card.node_id < after.node_id)));
}

function taskCardPage(cards: Obj[], limit: number, identity: Obj, after?: Obj) {
  const eligible = after ? cards.filter(card => followsCursor(card, after)) : cards;
  const items = eligible.slice(0, limit);
  const last = items.at(-1);
  const next = last && eligible.length > limit
    ? Buffer.from(JSON.stringify({
        identity,
        after: { updated_at: last.updated_at, graph_id: last.graph_id, node_id: last.node_id },
      })).toString("base64url")
    : null;
  return { items, next };
}

/** Graph metadata with the root or the requested card as its subject. */
function summary(d: Obj, card?: Obj, liveThreadRoot?: string | null, resolveIdentity?: (ref: Obj | null) => Obj | null): Obj {
  const root = graphNode(d, d.root_node_id)!;
  const subject = card ?? root;
  const threadRootId = liveThreadRoot !== undefined ? liveThreadRoot : (d.thread_root_id ?? null);
  const waitAskedUser = subject.wait?.asked_user_id && resolveIdentity
    ? resolveIdentity({ type: 'user', id: subject.wait.asked_user_id })
    : undefined;
  return {
    graph_id: d.graph_id,
    conversation_id: d.conversation_id,
    thread_root_id: threadRootId,
    root_node_id: d.root_node_id,
    revision: d.revision,
    created_at: d.created_at,
    updated_at: card ? card.updated_at : d.updated_at,
    updated_by: d.updated_by,
    title: subject.title,
    root_title: root.title,
    root_goal_summary: String(root.description ?? "").trim().slice(0, 400),
    mode: subject.mode,
    status: subject.status,
    ...(root.proposed_for_user_id ? {proposed_for_user_id: root.proposed_for_user_id} : {}),
    ...(root.wait ? {wait:root.wait} : {}),
    ...(waitAskedUser ? {wait_asked_user: waitAskedUser} : {}),
    created_by: root.created_by,
    assignee: root.assignee,
    direct_counts: directCounts(d.nodes, subject.id),
    relative_url: `/tasks/${d.graph_id}`,
  };
}
const fields: Obj = {
  list: ["query", "cursor", "limit", "assignee_type", "assignee_id", "statuses", "conversation_id"],
  focus: ["query", "limit", "cursor", "section", "scope", "assignee_type", "assignee_id", "conversation_id"],
  nodes: ["refs"],
  activity: ["conversation_id"],
  get: ["graph_id", "scope_id", "view"],
  create: ["conversation_id", "thread_root_id", "title", "description", "mode", "request_key", "assignee", "status", "result", "proposed_for_user_id", "wait", "operations"],
  apply: [
    "graph_id",
    "base_revision",
    "request_key",
    "operations",
    "change_note",
    "conversation_id",
  ],
  delete: ["graph_id", "node_id", "base_revision", "request_key", "conversation_id"],
};
interface TaskExecutionHooks {
  runtime?(agentId:string): Promise<TaskExecutionState>;
  inspect(input: {agent_id:string;conversation_id:string;graph_id:string;node_id:string;schedule_id:string;bound_session_id?:string}): Promise<TaskWaitInspection>;
  changed(change:TaskExecutionChange): void;
  now?(): number;
}
type CheckedWait = {node_id:string; wait:Obj; preserved?:boolean};

function eventCueExpiry(node: Obj, agentId: string): number | null {
  if (node.status !== 'waiting' || node.assignee?.type !== 'agent' || node.assignee.id !== agentId ||
      node.wait?.kind !== 'event_cue' || typeof node.wait.expires_at !== 'string') return null;
  const expiry = Date.parse(node.wait.expires_at);
  if (!Number.isFinite(expiry)) return null;
  const check = Date.parse(node.wait.next_check_at);
  return node.wait.schedule_id && Number.isFinite(check) ? Math.max(expiry, check) : expiry;
}

function matchesWaitSession(wait: Obj, proof: TaskWaitInspection): boolean {
  return !!wait.session_id && !!proof.session_id &&
    (proof.session_id === wait.session_id || proof.rebound_from_session_id === wait.session_id);
}

// Unknown evidence must not suppress the next sweep. Require the original
// session or an explicit migration attestation from the owning node.
function scheduleExpiry(wait: Obj, proof: TaskWaitInspection | undefined, nowMs: number): number {
  const retry = nowMs + 60_000;
  if (!proof || !proof.owner_agent_id || proof.owner_agent_id !== wait.owner_agent_id ||
      !matchesWaitSession(wait, proof) || proof.pending_occurrence_id) return retry;
  if (!proof.valid) {
    return proof.reason_code === 'missing' || proof.reason_code === 'inactive' || proof.reason_code === 'expired'
      ? nowMs : retry;
  }
  const next = Date.parse(proof.next_check_at ?? '');
  return next > nowMs ? next : retry;
}

/** Persist graph documents and replay receipts in the same synchronous transaction. */
export class TaskGraphService {
  constructor(private db: DatabaseSync, private messaging: Messaging,
    private personalRead?: {ownerUserId:string; agentUserId:string; sourceAllowed:(conversationId:string)=>boolean}, private execution?:TaskExecutionHooks) {}
  private nowMs(): number {
    return this.execution?.now?.() ?? Date.now();
  }
  private nowIso(): string {
    return new Date(this.nowMs()).toISOString();
  }
  private row(sql: string, ...args: any[]): Obj | undefined {
    return this.db.prepare(sql).get(...args) as Obj | undefined;
  }
  private rows(sql: string, ...args: any[]): Obj[] {
    return this.db.prepare(sql).all(...args) as Obj[];
  }
  private chat(id: string | null | undefined, user: string) {
    return id && (!this.personalRead || this.personalRead.sourceAllowed(id))
      ? conversationAccess(this.db,id,user) ?? (this.personalRead ? conversationAccess(this.db,id,this.personalRead.agentUserId) : undefined) : undefined;
  }
  private writable(id: string, user: string) {
    const c = this.chat(id, user);
    if (!c?.is_member) forbidden();
    if (c.dissolved_at) fail("conversation_dissolved", "This conversation is read-only after dissolution");
    if (!c.can_write) {
      if (c.write_blocked_reason === "agent_private") {
        fail("agent_private", "This assistant is currently private and unavailable for external messages.");
      }
      if (c.write_blocked_reason === "agent_project_restricted") {
        fail("agent_project_restricted", "This assistant is only available to members sharing an active private group with it.");
      }
      forbidden();
    }
    return c;
  }
  private identity(ref: Obj | null): Obj | null {
    if (!ref) return null;
    const u = this.row("SELECT id,display_name FROM users WHERE " + (ref.type === "agent" ? "username=?" : "id=?"), ref.type === "agent" ? `agent:${ref.id}` : ref.id);
    return {...ref, display_name:u?.display_name ?? ref.id, user_id:u?.id ?? null};
  }
  private canMention(conversationId: string, userId: string): boolean {
    const member = qualifiedUser(this.db,userId);
    if (!member || !conversationAccess(this.db,conversationId,userId)?.can_write) return false;
    return !member.username.startsWith('agent:') || taskContextEligible(this.db,member.username.slice(6),conversationId);
  }
  private assignee(ref: Obj | null, conversation: string) {
    if (!ref) return;
    const resolved = this.identity(ref)!;
    const user = resolved.user_id ? qualifiedUser(this.db, resolved.user_id) : undefined;
    if (user && (ref.type === "agent") !== user.username.startsWith("agent:"))
      fail("invalid_arguments", "Assignee actor type must match the resolved identity");
    if (!user || !conversationAccess(this.db, conversation, resolved.user_id)?.is_member)
      fail("assignee_not_member", "Assignee must be an active conversation member");
  }
  private canDelete(node: Obj, actor: Obj, user: string): boolean {
    return sameActor(node.created_by, actor) || (actor.type === "user" && !!this.row("SELECT is_company_admin FROM users WHERE id=?", user)?.is_company_admin);
  }
  private chatTitle(chat: Obj, user: string, cache?: Map<string, string>): string {
    const readerId = this.personalRead ? this.personalRead.agentUserId : user;
    const key = `${chat.id}\0${readerId}`;
    if (cache?.has(key)) return cache.get(key)!;
    const resolved = conversationName(chat, listConversationTitleMembers(this.db, String(chat.id)), readerId);
    cache?.set(key, resolved);
    return resolved;
  }
  private projection(doc: Obj, user: string, c = this.chat(doc.conversation_id, user), titleCache?: Map<string, string>): Obj {
    if (!c) forbidden();
    // Query mode does not revoke mutation rights; shared PA writes still use reviewed delivery.
    const canWrite = c.can_write || (!!this.personalRead && !!conversationAccess(this.db, doc.conversation_id, this.personalRead.agentUserId)?.can_write);
    return {id:c.id,title:this.chatTitle(c, user, titleCache),visibility:c.visibility,dissolved_at:c.dissolved_at,is_member:c.is_member,can_write:canWrite};
  }

  private conversationReader(user: string) {
    const cache = new Map<string, Obj | null>();
    const titleCache = new Map<string, string>();
    return (doc: Obj) => {
      const id = doc.conversation_id;
      if (!cache.has(id)) {
        const chat = this.chat(id, user);
        cache.set(id, chat ? this.projection(doc, user, chat, titleCache) : null);
      }
      return cache.get(id);
    };
  }

  private source(id: string, user: string, allowRepresentedPa = false) {
    const candidate = this.row(
      "SELECT m.*,c.external_source FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN conversation_participants p ON p.conversation_id=c.id AND p.user_id=? WHERE m.id=?",
      user,
      id,
    );
    if (!candidate) return null;
    if (candidate.sender_type === "user") return candidate;
    if (
      allowRepresentedPa &&
      candidate.sender_type === "agent" &&
      paPrincipal(this.db, String(candidate.conversation_id), String(candidate.id))
    ) {
      return candidate;
    }
    return null;
  }

  /** Return the sole eligible human peer ID when conversationId is a 1-on-1 direct chat with an Agent. */
  private directHumanPeerWithAgent(conversationId: string): string | null {
    const conv = this.row("SELECT type FROM conversations WHERE id=?", conversationId);
    if (conv?.type !== "direct") return null;
    const members = this.rows(
      "SELECT u.id, u.username FROM conversation_participants p JOIN users u ON u.id=p.user_id WHERE p.conversation_id=? AND u.username!='system'",
      conversationId,
    );
    if (members.length !== 2) return null;
    const human = members.find(m => !m.username.startsWith("agent:"));
    return human && members.some(m => m.username.startsWith("agent:")) && qualifiedUser(this.db, human.id) ? human.id : null;
  }
  private validateCommand(action:string,args:Obj):void {
    if (
      !fields[action] ||
      !args ||
      Array.isArray(args) ||
      Object.keys(args).some((k) => !fields[action].includes(k))
    )
      fail("invalid_arguments", "Unknown action or argument fields");
    if (Buffer.byteLength(JSON.stringify(args)) > 2 * 1024 * 1024)
      fail("invalid_arguments", "Request exceeds 2 MiB");
  }
  execute(actor: TaskGraphActor, action: string, args: Obj, waits:CheckedWait[] = []): Obj {
    this.validateCommand(action,args);
    return this.run(actor, action, args, waits);
  }
  private run(actor: TaskGraphActor, action: string, args: Obj, waits: CheckedWait[]): Obj {
    const write = ["create", "apply", "delete"].includes(action);
    if (write && this.personalRead) forbidden();
    if (!["user", "agent"].includes(actor.kind)) forbidden();
    const notices: ChatMessage[] = [];
    const hint = write ? this.changeHint(args.graph_id) : undefined;
    let result: Obj;
    this.db.exec(write ? "BEGIN IMMEDIATE" : "BEGIN");
    try {
      result = this.executeTransaction(actor, action, args, write, notices, undefined, undefined, waits);
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
    // Delivery is after COMMIT: a disconnected node cannot turn a saved mutation into failure.
    try { this.messaging.publishMessages(notices); } catch { /* Durable events and relay are replayed. */ }
    if (write) this.notifyChange(hint, result!.graph_id);
    return result!;
  }
  /** Read only the current assignee's execution state under the Task read ACL.
   *
   * Args:
   *   actor: Authenticated Task reader.
   *   args: Graph and node identity; assignee identity is resolved from storage.
   * Returns:
   *   Native execution observation without private session content.
   */
  async runtimeState(actor:TaskGraphActor,args:Obj):Promise<TaskExecutionState> {
    const node = this.run(actor, "runtime", {graph_id: args.graph_id, node_id: args.node_id}, []);
    if(node.assignee?.type!=='agent')return {state:'unknown'};
    try{return await this.execution?.runtime?.(node.assignee.id)??{state:'unknown'};}
    catch{return {state:'unknown'};}
  }
  /** Validate native waiting arrangements before the synchronous mutation transaction.
   *
   * Args:
   *   actor: Authenticated caller; evidence is resolved from the actual assignee node.
   *   action: Original task action, unchanged for idempotency.
   *   args: Original task arguments; no caller supplied validation evidence is accepted.
   * Returns:
   *   A confirmed task result; stale revisions and unavailable schedules leave the graph unchanged.
   */
  async executeChecked(actor:TaskGraphActor, action:string, args:Obj, forceRefreshNodeIds?:readonly string[]):Promise<Obj> {
    const result=this.execute(actor, action, args, await this.prepareWaits(actor,action,args,undefined,forceRefreshNodeIds));
    if(action==='get') await this.waitHealth(result);
    return result;
  }
  /** Prepare short-lived schedule evidence for an original, optionally PA-reviewed command. */
  async prepareWaits(actor:TaskGraphActor,action:string,args:Obj,personal?:{ownerUserId:string;sourceAllowed:(id:string)=>boolean},forceRefreshNodeIds?:readonly string[]):Promise<CheckedWait[]> {
    this.validateCommand(action,args);
    if (!['apply','create'].includes(action)) return [];
    // The transaction remains responsible for receipt identity and authorization checks.
    if (this.row('SELECT 1 FROM task_graph_mutation_receipts WHERE actor_key=? AND request_key=?',`${actor.kind}:${actor.id}`,args.request_key)) return [];
    let before: Obj | null = null;
    let next: Obj;
    const nowIso = this.nowIso();
    const identity = {type:actor.kind,id:actor.id};
    if (action === 'apply') {
      if (personal) this.readPersonal(actor,personal.ownerUserId,'get',{graph_id:args.graph_id,view:'all'},personal.sourceAllowed);
      else this.execute(actor,'get',{graph_id:args.graph_id,view:'all'});
      before=JSON.parse(this.row('SELECT document_json FROM task_graphs WHERE graph_id=?',args.graph_id)!.document_json);
      if (before!.revision!==args.base_revision) throw new TaskGraphError('version_conflict','Read the current graph before adjusting this change',{current_revision:before!.revision});
      next=applyOperations(before!,args.operations,actor.id,nowIso,text(args.change_note,'change_note',8000,true),identity).document;
    } else {
      const chat = text(args.conversation_id, 'conversation_id');
      const threadRoot = this.resolveCreateThreadRoot(chat, args.thread_root_id);
      const draft = initialTaskGraph(args, rootDefinition(args), {graph_id: 'tg_preview', conversation_id: chat, thread_root_id: threadRoot}, identity, actor.id, nowIso);
      next = args.operations !== undefined ? applyOperations(draft, args.operations, actor.id, nowIso, '', identity).document : (validateDocument(draft), draft);
    }
    const forced = new Set(forceRefreshNodeIds ?? []);
    const checked:CheckedWait[]=[];
    for (const n of next.nodes) {
      const old=graphNode(before, n.id);
      if (n.status!=='waiting' || (!forced.has(n.id) && old?.status==='waiting' && sortedJsonUtf8(old.wait)===sortedJsonUtf8(n.wait))) continue;
      if (n.wait?.expires_at != null && n.wait.expires_at !== old?.wait?.expires_at) {
        const expMs = Date.parse(n.wait.expires_at);
        if (!(expMs > this.nowMs())) fail('task_wait_expiry_invalid', 'wait.expires_at must be in the future');
        if (expMs > this.nowMs() + MAX_TASK_WAIT_MS) fail('task_wait_expiry_too_late', 'wait.expires_at must be within 180 days');
      }
      if (n.wait?.schedule_id == null) continue;
      if (
        !forced.has(n.id) &&
        old?.status === 'waiting' &&
        old.wait?.schedule_id &&
        n.wait.schedule_id === old.wait.schedule_id &&
        sameActor(old.assignee, n.assignee)
      ) {
        let refreshed: TaskWaitInspection | null = null;
        if (this.execution && n.assignee?.type === 'agent') {
          try {
            const probe = await this.execution.inspect({
              agent_id: n.assignee.id,
              conversation_id: next.conversation_id,
              graph_id: before?.graph_id ?? next.graph_id,
              node_id: n.id,
              schedule_id: n.wait.schedule_id, bound_session_id: old.wait.session_id,
            });
            const nextMs = probe.next_check_at ? Date.parse(probe.next_check_at) : Number.NaN;
            if (
              probe.valid &&
              probe.owner_agent_id === n.assignee.id &&
              probe.session_id &&
              probe.next_check_at &&
              nextMs > this.nowMs() &&
              nextMs <= this.nowMs() + MAX_TASK_WAIT_MS
            ) {
              refreshed = probe;
            }
          } catch {
            // Node offline or transient inspection error: preserve previously verified metadata.
          }
        }
        if (refreshed) {
          checked.push({
            node_id: n.id,
            wait: {
              ...n.wait,
              reason: n.wait.reason,
              schedule_id: n.wait.schedule_id,
              owner_agent_id: refreshed.owner_agent_id,
              session_id: refreshed.session_id,
              next_check_at: refreshed.next_check_at,
            },
          });
        } else {
          checked.push({
            node_id: n.id,
            wait: {
              ...n.wait,
              reason: n.wait.reason,
              schedule_id: old.wait.schedule_id,
              owner_agent_id: old.wait.owner_agent_id,
              session_id: old.wait.session_id,
              next_check_at: old.wait.next_check_at,
            },
            preserved: true,
          });
        }
        continue;
      }
      if (n.assignee?.type!=='agent')
        fail('task_wait_schedule_invalid','Scheduled waiting requires an Agent assignee');
      if (!this.execution) fail('task_wait_schedule_unavailable','Native schedule verification is unavailable');
      const boundSessionId =
        old?.status === 'waiting' &&
        old.wait?.schedule_id === n.wait.schedule_id &&
        sameActor(old.assignee, n.assignee) &&
        typeof old.wait?.session_id === 'string'
          ? old.wait.session_id
          : undefined;
      let proof:TaskWaitInspection;
      try {
        proof=await this.execution.inspect({
          agent_id:n.assignee.id,
          conversation_id:next.conversation_id,
          graph_id:before?.graph_id ?? next.graph_id,
          node_id:n.id,
          schedule_id:n.wait.schedule_id,
          ...(boundSessionId ? { bound_session_id: boundSessionId } : {}),
        });
      }
      catch { fail('task_wait_schedule_unavailable','Native schedule verification is unavailable'); }
      if (!proof!.valid || proof!.owner_agent_id!==n.assignee.id || !proof!.session_id || !proof!.next_check_at || !(Date.parse(proof!.next_check_at)>this.nowMs()))
        fail('task_wait_schedule_invalid','Waiting requires an active future schedule for this task owner');
      if (Date.parse(proof!.next_check_at!) > this.nowMs() + MAX_TASK_WAIT_MS)
        fail('task_wait_schedule_too_late','Task waiting schedule must be within 180 days');
      checked.push({node_id:n.id,wait:{...n.wait,reason:n.wait.reason,schedule_id:n.wait.schedule_id,owner_agent_id:proof!.owner_agent_id,session_id:proof!.session_id,next_check_at:proof!.next_check_at}});
    }
    return checked;
  }
  /** Read as the authenticated owner, filtering sources before projection and pagination.
   *
   * Args:
   *   actor: Gateway-authenticated current PA identity.
   *   ownerUserId: Owner resolved from the current personal binding.
   *   action: Read-only task action.
   *   args: Validated task query arguments.
   *   sourceAllowed: Current personal source policy, also applied to linked provenance.
   */
  readPersonal(actor:TaskGraphActor,ownerUserId:string,action:string,args:Obj,sourceAllowed:(id:string)=>boolean):Obj {
    if(!['get','list','activity','focus','nodes'].includes(action)) forbidden();
    return new TaskGraphService(this.db,this.messaging,{ownerUserId,agentUserId:this.messaging.agentUser(actor.id).id,sourceAllowed},this.execution).execute(actor,action,args);
  }
  /** Execute the original reviewed task command, preserving native validation and PA attribution.
   *
   * Args:
   *   actor: Authenticated PA whose binding is checked at commit.
   *   ownerUserId: Current binding owner; never supplied by the main model.
   *   action: Original native mutation action.
   *   args: Entire frozen native argument object.
   *   notices: Durable notices published after the caller's transaction commits.
   */
  executeDelegated(actor:TaskGraphActor,ownerUserId:string,action:string,args:Obj,notices:ChatMessage[],waits:CheckedWait[]=[],asOwner=false):Obj {
    const binding=this.row("SELECT b.* FROM personal_agent_bindings b JOIN node_binding_state n ON n.node_id=b.node_id WHERE b.agent_id=? AND b.node_id=? AND b.owner_user_id=? AND b.status='active' AND n.node_epoch=b.node_epoch AND n.owner_id=b.owner_id",actor.id,actor.node_id??null,ownerUserId);
    if(!binding||actor.kind!=='agent'||!['create','apply','delete'].includes(action))forbidden();
    this.validateCommand(action,args);
    const conversation=action==='create'?args.conversation_id:this.row('SELECT conversation_id FROM task_graphs WHERE graph_id=?',args.graph_id)?.conversation_id;
    const agentUser=this.row("SELECT id FROM users WHERE username=?",`agent:${actor.id}`)?.id;
    const accessUser=conversationAccess(this.db,conversation,ownerUserId)?.can_write?ownerUserId:agentUser;
    if(asOwner){
      if(action!=='delete'||!actor.approvedDeletion||!this.row(
        "SELECT 1 FROM pa_delegated_operations WHERE id=? AND binding_id=? AND operation='task.delete' AND status='running' AND source_id=?",
        actor.approvedDeletion,binding.binding_id,actor.source_message_id??null))forbidden();
      return this.executeTransaction({kind:'user',id:ownerUserId,source_message_id:actor.source_message_id},action,args,true,notices,undefined,undefined,waits);
    }
    return this.executeTransaction(actor,action,args,true,notices,ownerUserId,accessUser,waits);
  }
  private executeTransaction(
    actor: TaskGraphActor,
    action: string,
    args: Obj,
    write: boolean,
    notices: ChatMessage[],
    delegatedOwner?: string,
    delegatedAccessUser?: string,
    waits:CheckedWait[] = [],
  ): Obj {
    const p =
      actor.kind === "user"
        ? this.row(
            "SELECT * FROM users WHERE id=? AND membership_status='active' AND username NOT LIKE 'agent:%'",
            actor.id,
          )
        : this.row(
            "SELECT u.id,p.owner_id,p.display_name,p.space_id,p.work_mode,owner.membership_status FROM agent_profiles p JOIN users u ON u.username='agent:'||p.agent_id JOIN nodes n ON n.node_id=p.node_id AND n.owner_id=p.owner_id JOIN users owner ON owner.owner_id=p.owner_id AND owner.username NOT LIKE 'agent:%' WHERE p.agent_id=? AND p.node_id=? AND p.is_stale=0 AND owner.membership_status='active' AND n.status='online' AND (?=1 OR (EXISTS(SELECT 1 FROM json_each(p.tool_allowlist_json) WHERE value='task_graph') AND (?=0 OR COALESCE(json_extract(p.features_json,'$.task_graph'),1)=1)))",
            actor.id,
            actor.node_id ?? null, action==='execution_pause'?1:0, action==='execution'?1:0,
          );
    if (!p || (actor.kind === "agent" && !canAccessSpace(p, p.space_id))) forbidden();
    if(write&&actor.kind==='agent')requireLifecycle(this.db,actor.id,actor.lifecycle_revision);
    const user = this.personalRead?.ownerUserId ?? delegatedAccessUser ?? delegatedOwner ?? p.id,
      actorName = `${p.display_name} (${actor.id})`;
    const identity = {type:actor.kind,id:actor.id};
    if(['execution','execution_pause'].includes(action)) {
      if(actor.kind!=='agent') forbidden();
      if(action==='execution'&&p.work_mode!=='global' && !args.conversation_id) fail('conversation_required','SingleThread execution requires its bound conversation');
      if(action!=='execution_pause'&&lifecycle(this.db,actor.id).desired!=='enabled')return {items:[]};
      const result=this.list(user,identity,{assignee_type:'agent',assignee_id:actor.id,statuses:'doing,waiting'},true);
      result.items=result.items.filter((n:Obj)=>!this.row('SELECT 1 FROM task_lifecycle_freezes WHERE graph_id=? AND node_id=?',n.graph_id,n.node_id));
      const items=result.items.filter((n:Obj)=>(p.work_mode==='global'||n.conversation.id===args.conversation_id) && n.conversation.can_write);
      return {items};
    }
    if (action === "runtime") {
      // This internal read uses the same actor and conversation checks as get, without projecting siblings.
      const node = this.row(
        `SELECT json_extract(g.document_json,'$.conversation_id') AS conversation_id,
                json_extract(g.document_json,'$.schema_version') AS schema_version,
                json_extract(n.value,'$.assignee.type') AS type, json_extract(n.value,'$.assignee.id') AS id
         FROM task_graphs g, json_each(g.document_json,'$.nodes') n
         WHERE g.graph_id=? AND json_extract(n.value,'$.id')=?`, text(args.graph_id, "graph_id"), args.node_id ?? null);
      if (!node || !this.chat(node.conversation_id, user)) forbidden();
      if (node.schema_version !== 2) invalid("Unsupported task graph schema_version");
      return {assignee: node};
    }
    if (action === "list") return this.list(user, identity, args);
    if (action === "focus") return this.focus(user, identity, args);
    if (action === "nodes") return this.batchNodes(user, identity, args);
    if (action === "activity") return this.activity(user, identity, args);
    let key = "",
      hash = "";
    const actorKey = `${actor.kind}:${actor.id}`;
    if (write) {
      key = text(args.request_key, "request_key");
      hash = createHash("sha256")
        .update(
          sortedJsonUtf8({
            action,
            args: Object.fromEntries(Object.entries(args).filter(([k]) => action === "create" || k !== "conversation_id")),
          }),
        )
        .digest("hex");
      const cutoff = new Date(this.nowMs() - 7 * 86400000).toISOString();
      this.db
        .prepare(
          "DELETE FROM task_graph_mutation_receipts WHERE rowid IN (SELECT rowid FROM task_graph_mutation_receipts WHERE created_at<? AND json_type(result_json,'$.deleted_ids')='array' ORDER BY created_at LIMIT 100)",
        )
        .run(cutoff);
      const receipt = this.row(
        "SELECT * FROM task_graph_mutation_receipts WHERE actor_key=? AND request_key=? AND NOT(created_at<? AND json_type(result_json,'$.deleted_ids') IS 'array')",
        actorKey,
        key,
        cutoff,
      );
      if (receipt) {
        this.writable(receipt.conversation_id, user);
        if (receipt.operation_hash !== hash)
          fail("request_key_reused", "Use the original parameters with this request_key");
        return JSON.parse(receipt.result_json);
      }
    }
    let doc: Obj;
    if (action !== "create") {
      const row = this.row(
        "SELECT * FROM task_graphs WHERE graph_id=?",
        text(args.graph_id, "graph_id"),
      );
      if (!row) forbidden();
      doc = { ...JSON.parse(row.document_json), owner_id: row.owner_id };
      if (doc.schema_version !== 2) invalid("Unsupported task graph schema_version");
      if (!this.chat(doc.conversation_id, user)) forbidden();
      if (action === "get") return this.get(doc, args, user, identity);
      this.writable(doc.conversation_id, user);
    } else doc = {};
    const chat = args.conversation_id ?? null;
    if (chat !== null) this.writable(text(chat, "conversation_id"), user);
    if (action === "create" && !chat) fail("conversation_required", "Choose a writable conversation for the task");
    const before = action === "create" ? null : doc;
    const actorIsPersonalAgent =
      Boolean(delegatedOwner) ||
      (actor.kind === "agent" &&
        Boolean(
          this.row(
            "SELECT 1 FROM personal_agent_bindings WHERE agent_id=?",
            actor.id,
          ),
        ));
    const source = actor.source_message_id
      ? this.source(actor.source_message_id, user, actor.kind === "agent" && !actorIsPersonalAgent)
      : null;
    if (actor.source_message_id && !source) forbidden();
    const provenance = {
      agent_id: actor.kind === "agent" ? actor.id : null,
      source_message_id: actor.source_message_id ?? null,
      initiator_id: source ? source.sender_source_id || source.sender_user_id : null,
      channel: source?.external_source ?? null,
      source_chat_id: source?.conversation_id ?? null,
    };
    const persistNotices = () => {
      const noticeThreadRoot = this.liveThreadRoot(doc) ?? undefined;
      for (const notice of taskNotices(doc, before, p.display_name, ref => this.identity(ref), uid => this.canMention(doc.conversation_id, uid), { kind: actor.kind, id: actor.id }))
        notices.push(this.messaging.persistTaskNotice(doc.conversation_id, p.id, notice.content, {...notice.metadata,actor:{type:actor.kind,id:actor.id},
          ...(actor.kind==='user'&&doc.nodes.some((n:Obj)=>n.id===notice.metadata.node_id&&graphNode(before, n.id)?.status!==n.status&&(n.status==='paused'||n.status==='doing'&&n.resume_request?.revision===doc.revision))
            ?{human_control:{action:graphNode(doc, notice.metadata.node_id)!.status==='paused'?'pause':'resume',actor:{type:'user',id:actor.id},task_refs:notice.metadata.task_refs,revision:doc.revision,event_time:doc.updated_at}}:{}),
          ...(delegatedOwner?{authorized_by:delegatedOwner}:{})}, undefined, noticeThreadRoot));
    };
    const now = this.nowIso();
    let changed: string[] = [],
      result: Obj;
    if (action === "create") {
      const root = rootDefinition(args);
      if (!isTaskMode(root.mode))
        fail("invalid_arguments", "Root mode must be none, dag or explore");
      const threadRoot = this.resolveCreateThreadRoot(chat, args.thread_root_id);
      let graphId: string;
      do {
        graphId = `tg_${randomUUID().replaceAll("-", "").slice(0, 8)}`;
      } while (this.row("SELECT 1 FROM task_graphs WHERE graph_id=?", graphId));
      doc = initialTaskGraph(args, root, {graph_id: graphId, owner_id: p.owner_id, conversation_id: chat, thread_root_id: threadRoot}, identity, actorName, now);
      doc.nodes[0].last_chat_id = chat;
      if (args.operations !== undefined) {
        const applied = applyOperations(doc, args.operations, actorName, now, "", identity);
        doc = { ...applied.document, revision: 1 };
        for (const n of doc.nodes) n.last_chat_id = chat;
        changed = [...new Set(["n1", ...applied.changed])].sort();
        result = { ...summary(doc, undefined, threadRoot), client_refs: applied.refs };
      } else {
        for (const n of doc.nodes) if (n.status !== "waiting") delete n.wait;
        validateDocument(doc);
        changed = ["n1"];
        result = summary(doc, undefined, threadRoot);
      }
    } else {
      if (!Number.isInteger(args.base_revision) || args.base_revision < 1)
        fail("invalid_arguments", "base_revision must be a positive integer");
      if (args.base_revision !== doc.revision)
        throw new TaskGraphError(
          "version_conflict",
          "Read the current graph before adjusting this change",
          { current_revision: doc.revision },
        );
      if (action === "delete") {
        const id = args.node_id ?? doc.root_node_id,
          node = graphNode(doc, id);
        if (!node) fail("invalid_arguments", "node_id is not in this graph");
        if (!this.canDelete(node, identity, user)) forbidden();
        doc = structuredClone(doc);
        doc.next_node_number ??= nextNodeNumber(doc.nodes);
        const {ids:removed,own}=taskRemovalScope(doc,id,actor.id);
        if(actorIsPersonalAgent && !actor.approvedDeletion){
          const pa=this.messaging.ctx.personal;
          const binding=this.row("SELECT * FROM personal_agent_bindings WHERE agent_id=? AND status='active'",actor.id);
          if(!own || !binding || !pa?.pureOwnerPrivateDestination(binding,doc.conversation_id) ||
              !pa.sourceAllowed(binding,doc.conversation_id,'write'))forbidden();
        }else if(actorIsPersonalAgent && !this.row(
          "SELECT 1 FROM pa_delegated_operations d JOIN personal_agent_bindings b USING(binding_id) WHERE d.id=? AND b.agent_id=? AND d.operation='task.delete' AND d.status='running' AND d.source_id=? AND json_extract(d.args_json,'$.graph_id')=?",
          actor.approvedDeletion,actor.id,actor.source_message_id??null,args.graph_id))forbidden();
        doc.nodes = doc.nodes.filter((n: Obj) => !removed.has(n.id));
        doc.dependencies = doc.dependencies.filter(
          (e: Obj) => !removed.has(e.from) && !removed.has(e.to),
        );
        for (const n of doc.nodes) {
          if (removed.has(n.derived_from_id)) n.derived_from_id = null;
          if (removed.has(n.selected_candidate_id)) {
            n.selected_candidate_id = null;
            n.selection_reason = "";
          }
        }
        Object.assign(doc, {
          revision: doc.revision + 1,
          updated_at: now,
          updated_by: actorName,
        });
        if (doc.nodes.length) validateDocument(doc);
        result = {
          graph_id: doc.graph_id,
          revision: doc.revision,
          deleted_ids: [...removed].sort(),
          deleted: !doc.nodes.length,
          updated_by: actorName,
        };
        if (!doc.nodes.length)
          this.db.prepare("DELETE FROM task_graphs WHERE graph_id=?").run(doc.graph_id);
        else {
          this.save(doc);
          for (const removedId of removed)
            this.db
              .prepare("DELETE FROM task_node_chat_activity WHERE graph_id=? AND node_id=?")
              .run(doc.graph_id, removedId);
        }
        persistNotices();
        this.receipt(actorKey, key, hash, doc, result);
        return result;
      }
      const applied = applyOperations(
        doc,
        args.operations,
        actorName,
        now,
        text(args.change_note, "change_note", 8000, true),
        identity,
      );
      doc = applied.document;
      changed = applied.changed;
      for (const n of doc.nodes) if (changed.includes(n.id)) n.last_chat_id = chat;
      result = {
        ...summary(doc),
        client_refs: applied.refs,
        changed_ids: changed,
      };
    }
    if (Buffer.byteLength(JSON.stringify(doc)) > 2 * 1024 * 1024)
      invalid("Graph document exceeds 2 MiB");
    for (const n of doc.nodes) if (changed.includes(n.id)) {
      n.provenance = provenance;
      if(delegatedOwner)n.updated_by_actor={...identity,authorized_by:delegatedOwner};
    }
    const prevProposed = (before?.nodes ?? []).filter((x: Obj) => x.status === "proposed").length;
    const nextProposed = doc.nodes.filter((x: Obj) => x.status === "proposed").length;
    if (nextProposed > prevProposed) {
      const otherProposed = Number(
        this.row(
          "SELECT count(*) AS count FROM task_graphs g, json_each(g.document_json,'$.nodes') n WHERE g.conversation_id=? AND g.graph_id!=? AND json_extract(n.value,'$.status')='proposed'",
          doc.conversation_id,
          doc.graph_id,
        )?.count ?? 0,
      );
      if (otherProposed + nextProposed > MAX_PROPOSED_TASKS_PER_CONVERSATION)
        fail(
          "proposed_limit_exceeded",
          `At most ${MAX_PROPOSED_TASKS_PER_CONVERSATION} proposed tasks may remain open in one conversation`,
        );
    }
    for (const n of doc.nodes) {
      const old = graphNode(before, n.id);
      if (!old || !sameActor(old.assignee,n.assignee)) this.assignee(n.assignee, doc.conversation_id);
      const frozen=this.row('SELECT 1 FROM task_lifecycle_freezes WHERE graph_id=? AND node_id=?',doc.graph_id,n.id);
      if(n.assignee?.type==='agent'&&['doing','waiting'].includes(n.status)&&(!old||old.status!==n.status||!sameActor(old.assignee,n.assignee))) {
        if(lifecycle(this.db,n.assignee.id).desired!=='enabled')fail('agent_disabled','Enable this Agent before restoring work');
        if(frozen&&(actor.kind!=='user'||n.status!=='doing'))fail('task_requires_human_resume','Only a human can explicitly restore this frozen task');
      }
      if(frozen&&actor.kind==='user'&&n.status==='doing'&&old?.status!=='doing') {
        this.db.prepare('DELETE FROM task_lifecycle_freezes WHERE graph_id=? AND node_id=?').run(doc.graph_id,n.id);
        this.db.prepare('DELETE FROM task_lifecycle_schedules WHERE graph_id=? AND node_id=?').run(doc.graph_id,n.id);
      }
      // Only the authenticated human mutation records resume intent. Agent prose,
      // delegated writes and later metadata edits cannot manufacture this fact.
      if(actor.kind==='user'&&(old?.status==='paused'||frozen)&&n.status==='doing')n.resume_request={actor_id:actor.id,at:now,revision:doc.revision};
      else if(!['doing','waiting'].includes(n.status)||old&&!sameActor(old.assignee,n.assignee))delete n.resume_request;
      delete n.doing_wake;
    }
    for (const n of doc.nodes) if (n.status === 'proposed') {
      const old = graphNode(before, n.id);
      if (old?.status === 'proposed' && old.proposed_for_user_id === n.proposed_for_user_id) continue;
      if (n.proposed_for_user_id != null) {
        this.requireHumanMember(doc.conversation_id, n.proposed_for_user_id, 'proposed_for_user_id');
      } else if (actor.kind === 'agent') {
        const peer = this.directHumanPeerWithAgent(doc.conversation_id);
        if (peer) n.proposed_for_user_id = peer;
      }
    }
    for (const n of doc.nodes) if (n.status === 'waiting') {
      const old = graphNode(before, n.id);
      const hasForcedCheck = waits.some(item => item.node_id === n.id && !item.preserved);
      if (!hasForcedCheck && old?.status === 'waiting' && sortedJsonUtf8(old.wait) === sortedJsonUtf8(n.wait)) continue;
      if (n.wait.expires_at != null && n.wait.expires_at !== old?.wait?.expires_at) {
        const expMs = Date.parse(n.wait.expires_at);
        if (!(expMs > this.nowMs())) fail('task_wait_expiry_invalid', 'wait.expires_at must be in the future');
        if (expMs > this.nowMs() + MAX_TASK_WAIT_MS) fail('task_wait_expiry_too_late', 'wait.expires_at must be within 180 days');
      }
      if (n.wait.asked_user_id != null) {
        this.requireHumanMember(doc.conversation_id, n.wait.asked_user_id, 'asked_user_id');
      }
      if (n.wait.schedule_id != null) {
        const checked = waits.find(item=>item.node_id===n.id);
        const preservedUnchanged = Boolean(
          checked?.preserved &&
          old?.status === 'waiting' &&
          old.wait?.schedule_id === n.wait.schedule_id &&
          sameActor(old.assignee, n.assignee) &&
          checked.wait.schedule_id === n.wait.schedule_id &&
          checked.wait.owner_agent_id === n.assignee?.id,
        );
        if (!preservedUnchanged) {
          if (!checked || checked.wait.schedule_id!==n.wait.schedule_id || checked.wait.owner_agent_id!==n.assignee?.id || !(Date.parse(checked.wait.next_check_at)>this.nowMs()))
            fail('task_wait_schedule_invalid','Waiting requires a verified active schedule for the assignee');
          if (Date.parse(checked.wait.next_check_at) > this.nowMs() + MAX_TASK_WAIT_MS)
            fail('task_wait_schedule_too_late','Task waiting schedule must be within 180 days');
        }
        n.wait={...n.wait,...checked!.wait};
      } else {
        delete n.wait.schedule_id;
        delete n.wait.owner_agent_id;
        delete n.wait.session_id;
        delete n.wait.next_check_at;
      }
    }
    const liveRoot = this.liveThreadRoot(doc);
    result={...result,...summary(doc, undefined, liveRoot, ref => this.identity(ref))};
    if (action==='apply') {
      // Keep feedback tied to this committed revision, including on receipt replay.
      // A later read may fail or observe a different state or conversation access.
      const feedback=doc.nodes.filter((n:Obj)=>changed.includes(n.id)&&['waiting','in_review','done'].includes(n.status))
        .map((n:Obj)=>({node_id:n.id,title:n.title,status:n.status,...(n.wait?{wait:n.wait}:{}),result:n.result}));
      if(feedback.length)result.feedback={conversation_id:doc.conversation_id,...(liveRoot?{thread_root_id:liveRoot}:{}),tasks:feedback};
    }
    // Only a create or apply can add an active assignment. The transaction already owns its prior graph.
    const active = (node: Obj) => node.assignee?.type === 'agent' && ['doing','waiting'].includes(node.status);
    const existing = new Set((before?.nodes ?? []).filter(active).map((node: Obj) => `${node.id}:${node.assignee.id}`));
    for (const node of doc.nodes) {
      if (!active(node) || existing.has(`${node.id}:${node.assignee.id}`)) continue;
      const operation = this.row("SELECT candidate_json,previous_candidate_json FROM agent_config_operations WHERE agent_id=? AND status IN ('pending','gateway_applied')", node.assignee.id);
      if (operation && operation.previous_candidate_json && withdrawsTask(JSON.parse(operation.previous_candidate_json), JSON.parse(operation.candidate_json))) {
        fail('capability_in_use', 'Agent configuration is withdrawing Task capability; retry after configuration completes');
      }
    }
    this.save(doc);
    persistNotices();
    this.receipt(actorKey, key, hash, doc, result);
    if (chat)
      for (const id of changed)
        this.db
          .prepare(
            "INSERT INTO task_node_chat_activity VALUES(?,?,?,?) ON CONFLICT(graph_id,node_id,conversation_id) DO UPDATE SET updated_at=excluded.updated_at",
          )
          .run(doc.graph_id, id, chat, now);
    return result;
  }
  /** Read every owned doing/waiting node under the caller's current access policy. */
  executionSnapshot(actor:TaskGraphActor,conversationId?:string,personal?:{ownerUserId:string;sourceAllowed:(id:string)=>boolean}):Obj {
    if(personal) return new TaskGraphService(this.db,this.messaging,{...personal,agentUserId:this.messaging.agentUser(actor.id).id},this.execution).executionSnapshot(actor,conversationId);
    return this.executeTransaction(actor,'execution',{conversation_id:conversationId},false,[]);
  }
  /** Atomically pause the authenticated host's stop scope, replaying the original result. */
  pauseExecution(actor:TaskGraphActor,conversationId:string|undefined,requestKey:string,personal?:{ownerUserId:string;sourceAllowed:(id:string)=>boolean},credential?:{messageId:string;nodeId:string}|{workStopUserId:string}):Obj {
    if(personal) return new TaskGraphService(this.db,this.messaging,{...personal,agentUserId:this.messaging.agentUser(actor.id).id},this.execution).pauseExecution(actor,conversationId,requestKey,undefined,credential);
    const control=credential&&'messageId' in credential?credential:undefined;
    const workUser=credential&&'workStopUserId' in credential?credential.workStopUserId:undefined;
    text(requestKey,'request_key');
    const notices:ChatMessage[]=[]; let result:Obj;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const original=control?this.row("SELECT m.* FROM messages m WHERE m.id=? AND m.sender_type='user' AND NOT EXISTS(SELECT 1 FROM pa_delegated_messages d WHERE d.message_id=m.id)",control.messageId):undefined;
      const relay=control?this.row("SELECT 1 FROM relay_tasks WHERE message_id=? AND target_node_id=? AND json_extract(payload_json,'$.agent_id')=?",control.messageId,control.nodeId,actor.id):undefined;
      const externalShadow=control&&!relay&&original?this.row(
        `SELECT 1 FROM conversations c
         JOIN agent_profiles a ON a.agent_id=c.config_agent_id AND a.owner_id=c.owner_id
         WHERE c.id=? AND c.config_agent_id=? AND a.node_id=? AND c.external_source IN ('feishu','wechat')
           AND ?=c.owner_id AND coalesce(?,'')<>'' AND coalesce(?,'') LIKE 'shadow:%'`,
        original.conversation_id,actor.id,control.nodeId,original.sender_user_id,original.sender_source_id,original.caller_idempotency_key,
      ):undefined;
      const personalOwner=control&&!relay&&!externalShadow&&original?this.row(
        `SELECT 1 FROM personal_agent_bindings b
         WHERE b.agent_id=? AND b.node_id=? AND b.owner_user_id=?
           AND (b.conversation_id=? OR EXISTS(SELECT 1 FROM pa_source_events e WHERE e.binding_id=b.binding_id AND e.message_id=?))`,
        actor.id,control.nodeId,original.sender_user_id,original.conversation_id,original.id,
      ):undefined;
      if(control&&(!original||(!relay&&!externalShadow&&!personalOwner)||conversationId&&original.conversation_id!==conversationId))fail('invalid_human_control','Stop requires its original authenticated human input');
      if(original) {
        const self=this.row("SELECT id FROM users WHERE username='agent:'||?",actor.id);
        const text=original.content.trim(),mention=/^<mention type="user" target_id="([^"<>]+)"\s*\/>\s*/.exec(text);
        if((mention?.[1]===self?.id?text.slice(mention![0].length).trim():text)!=='/stop')fail('invalid_human_control','Input is not the exact host-targeted stop command');
      }
      const userId=original?.sender_user_id??workUser;
      const stopActor: {type:'user'|'agent';id:string}=userId?{type:'user',id:userId}:{type:'agent',id:actor.id};
      const items=this.executeTransaction(actor,'execution_pause',{conversation_id:conversationId},false,[]).items as Obj[];
      const previous=this.row('SELECT * FROM task_execution_stops WHERE agent_id=? AND request_key=?',actor.id,requestKey);
      if(previous) {
        if(previous.conversation_id!==(conversationId??'')) fail('request_key_reused','Stop scope changed');
        result=JSON.parse(previous.result_json);
      } else {
        const graphs=new Map<string,Obj[]>();
        for(const item of items) graphs.set(item.graph_id,[...(graphs.get(item.graph_id)??[]),item]);
        for(const [id,nodes] of graphs) {
          const row=this.row('SELECT * FROM task_graphs WHERE graph_id=?',id)!;
          const before=JSON.parse(row.document_json);
          const now=this.nowIso(),ids=new Set(nodes.map(n=>n.node_id));
          const next={...structuredClone(before),revision:before.revision+1,updated_at:now,updated_by:actor.id};
          for(const node of next.nodes)if(ids.has(node.id)) {
            this.pauseNode(node,stopActor,now);
          }
          this.save({...next,owner_id:row.owner_id});
          const stopActorLabel=this.identity(stopActor)?.display_name??stopActor.id;
          const stopThreadRoot=this.liveThreadRoot(next) ?? undefined;
          for(const notice of taskNotices(next,before,stopActorLabel,ref=>this.identity(ref),uid=>this.canMention(next.conversation_id,uid),{kind:stopActor.type,id:stopActor.id}))
            notices.push(this.messaging.persistTaskNotice(next.conversation_id,this.messaging.agentUser(actor.id).id,notice.content,{...notice.metadata,actor:stopActor,...(userId?{human_control:{
              action:'pause',actor:stopActor,task_refs:notice.metadata.task_refs,revision:next.revision,event_time:now,
              scope:{agent_id:actor.id,conversation_id:conversationId??null},
              ...(original?{original_user_message_id:original.id,original_user_message_time:original.created_at}:{source:'agent_work'}),
            }}:{})},actor.id,stopThreadRoot));
        }
        result={paused:items.length};
        this.db.prepare('INSERT INTO task_execution_stops VALUES(?,?,?,?)').run(actor.id,requestKey,conversationId??'',JSON.stringify(result));
      }
      this.db.exec('COMMIT');
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
    try {this.messaging.publishMessages(notices);this.execution?.changed({agent_ids:[actor.id],conversation_ids:conversationId?[conversationId]:[]});} catch { /* Reconnect reconciles durable state. */ }
    return result!;
  }
  /** Close a dissolved conversation's tasks inside its existing transaction.
   *
   * Args:
   *   conversationId: Conversation already authorized for dissolution by Messaging.
   *   userId: Authenticated human creator performing the dissolution.
   *   at: Timestamp shared with the enclosing dissolution transaction.
   *
   * Returns:
   *   Graph IDs to invalidate after the caller commits. This method neither opens
   *   a transaction nor generates task notices or publishes execution changes.
   */
  closeForConversationDissolution(conversationId:string,userId:string,at:string):string[] {
    const identity = {type:'user',id:userId};
    const actorName = `${this.identity(identity)!.display_name} (${userId})`;
    const graphIds:string[] = [];
    for (const row of this.rows('SELECT * FROM task_graphs WHERE conversation_id=?',conversationId)) {
      const doc = JSON.parse(row.document_json), changed = new Set<string>();
      for (const node of doc.nodes) if (!['done','closed'].includes(node.status)) {
        node.status='closed'; delete node.wait; delete node.resume_request; delete node.doing_wake;
        changed.add(node.id);
      }
      const closed = new Set(doc.nodes.filter((node:Obj)=>node.status==='closed').map((node:Obj)=>node.id));
      for (const node of doc.nodes) {
        if (node.selected_candidate_id && closed.has(node.selected_candidate_id)) {
          node.selected_candidate_id=null;
          changed.add(node.id);
        }
        if (changed.has(node.id)) Object.assign(node,{
          updated_at:at,updated_by:actorName,updated_by_actor:identity,
          change_note:'Conversation dissolved',
          provenance:{agent_id:null,source_message_id:null,initiator_id:null,channel:null,source_chat_id:null},
        });
      }
      this.save({...doc,owner_id:row.owner_id,revision:doc.revision+1,updated_at:at,updated_by:actorName});
      graphIds.push(doc.graph_id);
    }
    return graphIds;
  }
  private pauseNode(node:Obj,actor:Obj,at:string):void {
    node.status='paused';delete node.wait;delete node.resume_request;delete node.doing_wake;
    node.updated_at=at;node.updated_by=actor.id;node.updated_by_actor=actor;
  }
  /** Project an already committed Agent barrier across all old unfinished work.
   *
   * Args:
   *   agentId: Agent selected by the authenticated lifecycle owner.
   *   userId: Human control actor, never impersonated as an Agent.
   *   revision: Persistent disable generation; repeated projection is idempotent.
   *   publish: False during startup recovery before the transport is initialized.
   */
  freezeAgent(agentId:string,userId:string,revision:number,publish=true):void {
    const notices:ChatMessage[]=[];
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for(const row of this.rows("SELECT DISTINCT g.* FROM task_graphs g JOIN json_each(g.document_json,'$.nodes') n WHERE json_extract(n.value,'$.assignee.type')='agent' AND json_extract(n.value,'$.assignee.id')=? AND json_extract(n.value,'$.status') NOT IN ('done','closed')",agentId)) {
        const doc=JSON.parse(row.document_json),at=this.nowIso();let changed=false;
        for(const node of doc.nodes)if(node.assignee?.type==='agent'&&node.assignee.id===agentId&&!['done','closed'].includes(node.status)) {
          this.db.prepare('INSERT INTO task_lifecycle_freezes VALUES(?,?,?,?) ON CONFLICT(graph_id,node_id) DO UPDATE SET agent_id=excluded.agent_id,revision=excluded.revision').run(doc.graph_id,node.id,agentId,revision);
          if(node.wait?.schedule_id)this.db.prepare('INSERT OR IGNORE INTO task_lifecycle_schedules VALUES(?,?,?,?)').run(agentId,node.wait.schedule_id,doc.graph_id,node.id);
          if(['doing','waiting'].includes(node.status)) {this.pauseNode(node,{type:'user',id:userId},at);changed=true;}
        }
        if(changed) {
          const next={...doc,owner_id:row.owner_id,revision:doc.revision+1,updated_at:at,updated_by:userId};this.save(next);
          const freezeActorLabel=this.identity({type:'user',id:userId})?.display_name??userId;
          const freezeThreadRoot=this.liveThreadRoot(next) ?? undefined;
          for(const notice of taskNotices(next,JSON.parse(row.document_json),freezeActorLabel,ref=>this.identity(ref),uid=>this.canMention(doc.conversation_id,uid),{kind:'user',id:userId}))
            notices.push(this.messaging.persistTaskNotice(doc.conversation_id,userId,notice.content,{...notice.metadata,actor:{type:'user',id:userId}},undefined,freezeThreadRoot));
        }
      }
      this.db.exec('COMMIT');
    }catch(error){this.db.exec('ROLLBACK');throw error;}
    if(publish) {this.messaging.publishMessages(notices);this.execution?.changed({agent_ids:[agentId],conversation_ids:[]});}
  }
  /** Close expired event cues after checking any due fallback schedules without LLM wakeups.
   *
   * Args:
   *   actor: Authenticated Agent identity requesting expiry sweep.
   *   nowIso: Effective ISO timestamp (server clock in production; logical clock only in isolated E2E).
   *   restricted: Optional conversation ID or pure-owner-private policy limiting expiry mutations for PAs.
   *   reauthorize: Recheck the requesting connection and its PA scope at commit time.
   * Returns:
   *   Count and identifiers of expired waiting nodes closed in this pass.
   */
  async expireDueEventCues(
    actor: TaskGraphActor,
    nowIso: string,
    restricted?: string | { ownerUserId?: string; allowConversation: (conversationId: string) => boolean },
    reauthorize?: () => void,
  ): Promise<{ expired_count: number; expired_nodes: { graph_id: string; node_id: string }[]; next_expiry_at: string | null }> {
    if (actor.kind !== 'agent') forbidden();
    const nowMs = Date.parse(nowIso);
    if (!Number.isFinite(nowMs)) fail('invalid_arguments', 'now_iso must be a valid ISO timestamp');
    const agentUserId = this.messaging.agentUser(actor.id).id;
    const generation = lifecycle(this.db, actor.id);
    if (generation.desired !== 'enabled') return { expired_count: 0, expired_nodes: [], next_expiry_at: null };
    const expiredNodes: { graph_id: string; node_id: string }[] = [];
    let nextExpiryMs: number | null = null;
    const restrictedConversationId = typeof restricted === 'string' ? restricted : null;
    const candidates = (scheduledOnly = false) => this.rows(
      `SELECT DISTINCT g.* FROM task_graphs g JOIN json_each(g.document_json,'$.nodes') n
       WHERE json_extract(n.value,'$.assignee.type')='agent' AND json_extract(n.value,'$.assignee.id')=?
         AND json_extract(n.value,'$.status')='waiting' AND json_extract(n.value,'$.wait.kind')='event_cue'
         AND json_extract(n.value,'$.wait.expires_at') IS NOT NULL AND (? IS NULL OR g.conversation_id=?)
         AND (?=0 OR json_extract(n.value,'$.wait.schedule_id') IS NOT NULL)`,
      actor.id, restrictedConversationId, restrictedConversationId, Number(scheduledOnly),
    );
    const canWrite = (doc: Obj) => {
      if (typeof restricted === 'string' && doc.conversation_id !== restricted) return false;
      if (restricted && typeof restricted === 'object' && !restricted.allowConversation(doc.conversation_id)) return false;
      const access = conversationAccess(this.db, doc.conversation_id, agentUserId)
        ?? (restricted && typeof restricted === 'object' && restricted.ownerUserId
          ? conversationAccess(this.db, doc.conversation_id, restricted.ownerUserId)
          : undefined);
      return Boolean(access?.can_write && !access.dissolved_at);
    };
    type Target = { doc: Obj; node: Obj };
    const targets: Target[] = [];
    const deferred = new Map<string, number>();
    const expectedRevisions = new Map<string, number>();
    const key = (doc: Obj, node: Obj) => JSON.stringify([doc.graph_id, node.id]);
    for (const row of candidates(true)) {
      const doc = JSON.parse(row.document_json);
      if (!canWrite(doc)) continue;
      expectedRevisions.set(doc.graph_id, doc.revision);
      for (const node of doc.nodes) {
        const at = eventCueExpiry(node, actor.id);
        if (at !== null && at <= nowMs && node.wait.schedule_id) targets.push({ doc, node });
      }
    }
    const inspect = async ({ doc, node }: Target) => {
      try {
        const proof = await this.execution?.inspect({
          agent_id: actor.id, conversation_id: doc.conversation_id, graph_id: doc.graph_id,
          node_id: node.id, schedule_id: node.wait.schedule_id, bound_session_id: node.wait.session_id,
        });
        return scheduleExpiry(node.wait, node.wait.owner_agent_id === actor.id ? proof : undefined, nowMs);
      } catch { return nowMs + 60_000; }
    };
    // Never wait for an unrelated RPC between a terminal confirmation and its
    // write. The final pass handles local waits and computes the next wake.
    const commit = (target?: Target) => {
      const notices: ChatMessage[] = [];
      const touchedConversations = new Set<string>();
      this.db.exec('BEGIN IMMEDIATE');
      try {
        if (targets.length) reauthorize?.();
        requireLifecycle(this.db, actor.id, generation.revision);
        const rows = target
          ? this.rows('SELECT * FROM task_graphs WHERE graph_id=?', target.doc.graph_id)
          : candidates();
        for (const row of rows) {
          const before = JSON.parse(row.document_json);
          if (!canWrite(before) || (target && before.revision !== target.doc.revision)) continue;
          const doc = structuredClone(before);
          let changed = false;
          for (const node of doc.nodes) {
            if (target && node.id !== target.node.id) continue;
            let effectiveAt = eventCueExpiry(node, actor.id);
            if (effectiveAt === null) continue;
            if (!target && effectiveAt <= nowMs && node.wait.schedule_id) {
              effectiveAt = doc.revision === expectedRevisions.get(doc.graph_id)
                ? (deferred.get(key(doc, node)) ?? nowMs + 60_000)
                : nowMs + 60_000;
            }
            if (effectiveAt > nowMs) {
              if (nextExpiryMs === null || effectiveAt < nextExpiryMs) nextExpiryMs = effectiveAt;
              continue;
            }
            node.status = 'closed';
            delete node.wait;
            delete node.resume_request;
            delete node.doing_wake;
            node.updated_at = nowIso;
            node.updated_by = actor.id;
            node.updated_by_actor = { type: 'agent', id: actor.id };
            node.change_note = EXPIRED_EVENT_CUE_CHANGE_NOTE;
            expiredNodes.push({ graph_id: doc.graph_id, node_id: node.id });
            changed = true;
          }
          if (changed) {
            const next = { ...doc, owner_id: row.owner_id, revision: doc.revision + 1, updated_at: nowIso, updated_by: actor.id };
            this.save(next);
            if (target) {
              target.doc.revision = next.revision;
              expectedRevisions.set(doc.graph_id, next.revision);
            }
            touchedConversations.add(doc.conversation_id);
            const actorLabel = this.identity({ type: 'agent', id: actor.id })?.display_name ?? actor.id;
            const liveRoot = this.liveThreadRoot(next) ?? undefined;
            for (const notice of taskNotices(
              next,
              before,
              actorLabel,
              ref => this.identity(ref),
              uid => this.canMention(doc.conversation_id, uid),
              { kind: 'agent', id: actor.id },
            )) {
              notices.push(
                this.messaging.persistTaskNotice(
                  doc.conversation_id,
                  agentUserId,
                  notice.content,
                  { ...notice.metadata, actor: { type: 'agent', id: actor.id } },
                  actor.id,
                  liveRoot,
                ),
              );
            }
          }
        }
        this.db.exec('COMMIT');
      } catch (error) {
        this.db.exec('ROLLBACK');
        throw error;
      }
      if (notices.length) {
        try { this.messaging.publishMessages(notices); } catch { /* Durable events and relay are replayed. */ }
      }
      if (touchedConversations.size) {
        try {
          this.execution?.changed({ agent_ids: [actor.id], conversation_ids: [...touchedConversations] });
        } catch { /* Reconnect performs a fresh read. */ }
      }
    };
    // Probe in bounded batches. Only terminal results that waited on peers
    // need another read, since a schedule edit need not change graph revision.
    for (let i = 0; i < targets.length; i += 8) {
      const batch = targets.slice(i, i + 8);
      const times = await Promise.all(batch.map(inspect));
      for (const [index, target] of batch.entries()) {
        let at = times[index]!;
        if (at <= nowMs && batch.length > 1) at = await inspect(target);
        if (at <= nowMs) commit(target);
        else deferred.set(key(target.doc, target.node), at);
      }
    }
    commit();
    return {
      expired_count: expiredNodes.length,
      expired_nodes: expiredNodes,
      next_expiry_at: nextExpiryMs === null ? null : new Date(nextExpiryMs).toISOString(),
    };
  }
  /** Capture former assignees so reassignment invalidates both execution owners. */
  changeHint(graphId?:string):TaskExecutionChange {
    const row=graphId?this.row('SELECT document_json FROM task_graphs WHERE graph_id=?',graphId):undefined;
    if(!row)return {agent_ids:[],conversation_ids:[]};
    const doc=JSON.parse(row.document_json);
    return {agent_ids:[...new Set<string>(doc.nodes.filter((n:Obj)=>n.assignee?.type==='agent').map((n:Obj)=>n.assignee.id))],conversation_ids:[doc.conversation_id]};
  }
  /** Publish an invalidation only after the enclosing transaction has committed. */
  notifyChange(before:TaskExecutionChange|undefined,graphId?:string):void {
    const after=this.changeHint(graphId);
    try {this.execution?.changed({agent_ids:[...new Set([...(before?.agent_ids??[]),...after.agent_ids])],conversation_ids:[...new Set([...(before?.conversation_ids??[]),...after.conversation_ids])]});} catch { /* Reconnect performs a fresh read. */ }
  }
  private async waitHealth(result:Obj):Promise<void> {
    const nodes:Obj[]=result.nodes??[result.root,result.scope,...(result.children??[])].filter(Boolean);
    const checks=new Map<string,Promise<{health:Obj;liveNextCheckAt?:string}>>();
    for(const node of nodes) if(node.status==='waiting' && node.assignee?.type==='agent' && node.wait?.schedule_id) {
      let check=checks.get(node.id);
      if(!check) {
        check=(async()=>{
          try {
            if(!this.execution)throw Error();
            const proof=await this.execution.inspect({agent_id:node.assignee.id,conversation_id:result.conversation.id,graph_id:result.graph_id,node_id:node.id,schedule_id:node.wait.schedule_id,bound_session_id:node.wait.session_id});
            const valid=proof.valid&&proof.owner_agent_id===node.assignee.id&&matchesWaitSession(node.wait,proof);
            return {
              health:{state:valid?'valid':'invalid',checked_at:proof.checked_at,reason_code:proof.reason_code},
              ...(valid&&typeof proof.next_check_at==='string'&&proof.next_check_at?{liveNextCheckAt:proof.next_check_at}:{}),
            };
          } catch {return {health:{state:'unknown',checked_at:this.nowIso(),reason_code:'runtime_unavailable'}};}
        })(); checks.set(node.id,check);
      }
      const outcome=await check;
      node.wait_health=outcome.health;
      if(outcome.liveNextCheckAt) node.wait={...node.wait,next_check_at:outcome.liveNextCheckAt};
    }
  }
  private resolveCreateThreadRoot(conversationId: string, raw: unknown): string | null {
    if (raw === undefined || raw === null) return null;
    const rootId = text(raw, "thread_root_id", 128);
    const chat = this.row("SELECT external_source FROM conversations WHERE id=?", conversationId);
    if (chat?.external_source) fail("invalid_arguments", "thread_root_id is not available in external chats");
    const root = this.row(
      "SELECT thread_root_id, sender_type, delivery_status FROM messages WHERE id=? AND conversation_id=?",
      rootId,
      conversationId,
    );
    if (
      !root ||
      root.thread_root_id ||
      !["user", "agent"].includes(root.sender_type) ||
      !["completed", "sent", "pending"].includes(root.delivery_status)
    ) {
      fail("invalid_arguments", "thread_root_id must reference a top-level message in the task conversation");
    }
    return rootId;
  }
  private liveThreadRoot(doc: Obj): string | null {
    if (typeof doc.thread_root_id !== "string" || !doc.thread_root_id) return null;
    const chat = this.row("SELECT external_source FROM conversations WHERE id=?", doc.conversation_id);
    if (!chat || chat.external_source) return null;
    const root = this.row(
      "SELECT thread_root_id, sender_type, delivery_status FROM messages WHERE id=? AND conversation_id=?",
      doc.thread_root_id,
      doc.conversation_id,
    );
    if (
      !root ||
      root.thread_root_id ||
      !["user", "agent"].includes(root.sender_type) ||
      !["completed", "sent", "pending"].includes(root.delivery_status)
    ) {
      return null;
    }
    return doc.thread_root_id;
  }
  private requireHumanMember(conversation: string, id: string, field: string): void {
    const member = this.row(
      "SELECT u.id FROM conversation_participants p JOIN users u ON u.id=p.user_id WHERE p.conversation_id=? AND u.id=? AND u.username NOT LIKE 'agent:%' AND u.username!='system'", conversation, id,
    );
    if (!member || !qualifiedUser(this.db, member.id))
      fail('invalid_arguments', `${field} must be a human member of the task conversation`);
  }
  private save(doc: Obj) {
    const { owner_id, ...body } = doc;
    const space = this.row("SELECT space_id FROM conversations WHERE id=?", doc.conversation_id)!.space_id;
    this.db
      .prepare(
        "INSERT INTO task_graphs(graph_id,owner_id,root_title,revision,document_json,created_at,updated_at,updated_by,conversation_id,space_id) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(graph_id) DO UPDATE SET root_title=excluded.root_title,revision=excluded.revision,document_json=excluded.document_json,updated_at=excluded.updated_at,updated_by=excluded.updated_by",
      )
      .run(
        doc.graph_id,
        owner_id,
        graphNode(doc, doc.root_node_id)!.title,
        doc.revision,
        JSON.stringify(body),
        doc.created_at,
        doc.updated_at,
        doc.updated_by,
        doc.conversation_id,
        space,
      );
    for(const node of doc.nodes)if(node.assignee?.type==='agent'&&!['done','closed'].includes(node.status)) {
      const state=lifecycle(this.db,node.assignee.id);
      if(state.desired==='disabled')this.db.prepare('INSERT OR IGNORE INTO task_lifecycle_freezes VALUES(?,?,?,?)').run(doc.graph_id,node.id,node.assignee.id,state.revision);
    }
  }
  private receipt(actor: string, key: string, hash: string, doc: Obj, result: Obj) {
    this.db
      .prepare("INSERT INTO task_graph_mutation_receipts(actor_key,request_key,operation_hash,graph_id,result_json,created_at,conversation_id,space_id) VALUES(?,?,?,?,?,?,?,?)")
      .run(actor, key, hash, doc.graph_id, JSON.stringify(result), doc.updated_at, doc.conversation_id, this.row("SELECT space_id FROM conversations WHERE id=?", doc.conversation_id)!.space_id);
  }
  private accessibleSpaces(user: string, actor: Obj): string[] {
    const account = this.row("SELECT * FROM users WHERE id=?", user)!;
    if (actor.type === "agent" && !this.personalRead) {
      const profile = this.row("SELECT * FROM agent_profiles WHERE agent_id=?", actor.id);
      if (!profile || !agentAvailable(this.db, profile)) return [];
      const owner = ownerAccount(this.db, profile.owner_id);
      return canActorAccess(this.db,user,'company:default') ? ['company:default'] : [];
    }
    return canActorAccess(this.db,user,'company:default') ? ['company:default'] : [];
  }
  // A wait can point outside the graph's own chat. Return only links this PA can still follow.
  private visibleWait(wait:Obj|undefined,user:string){
    if(!this.personalRead||!wait?.source_message_ids?.length)return wait;
    const {source_message_ids,...other}=wait;
    const ids=source_message_ids.filter((id:string)=>{
      const row=this.row('SELECT conversation_id FROM messages WHERE id=?',id);
      return row&&this.chat(row.conversation_id,user);
    });
    return ids.length?{...other,source_message_ids:ids}:other;
  }
  private projectNodeCard(d: Obj, n: Obj, user: string, actor: Obj, conversation = this.projection(d, user)): Obj {
    const path: Obj[] = [];
    for (let p = graphNode(d, n.container_id); p; p = graphNode(d, p.container_id)) {
      path.unshift({ id: p.id, title: p.title, mode: p.mode });
    }
    const parent = n.container_id ? path.at(-1) : undefined;
    const blockedByDag =
      parent?.mode === "dag" &&
      d.dependencies.some((e: Obj) => e.to === n.id && graphNode(d, e.from)?.status !== "done");
    const liveRoot = this.liveThreadRoot(d);
    return {
      ...summary(d, n, liveRoot, ref => this.identity(ref)),
      node_id: n.id,
      scope_id: n.container_id,
      description: n.description,
      result: n.result,
      ...(n.proposed_for_user_id ? { proposed_for_user_id: n.proposed_for_user_id } : {}),
      wait: this.visibleWait(n.wait,user),
      ...(n.wait?.asked_user_id ? { wait_asked_user: this.identity({ type: 'user', id: n.wait.asked_user_id }) } : {}),
      resume_request: n.resume_request,
      blocked_by_dag: Boolean(blockedByDag),
      created_by: this.identity(n.created_by),
      assignee: this.identity(n.assignee),
      conversation,
      parent_path: path,
      can_edit: conversation.can_write,
      can_delete: conversation.can_write && this.canDelete(n, actor, user),
      can_claim: conversation.can_write && (!n.assignee || sameActor(n.assignee, actor)),
      relative_url: `/tasks/${d.graph_id}?scope=${n.container_id ?? d.root_node_id}&node=${n.id}`,
    };
  }
  private list(user: string, actor: Obj, args: Obj, all=false) {
    const spaces = this.accessibleSpaces(user, actor);
    if (!spaces.length) return {items:[],total:0,next_cursor:null};
    const query = text(args.query ?? "", "query", 240, true).trim(), limit = args.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) fail("invalid_arguments", "limit must be an integer from 1 to 50");
    const conversationId = args.conversation_id === undefined ? null : text(args.conversation_id, "conversation_id");
    const filtered = args.assignee_type !== undefined || args.assignee_id !== undefined;
    const assignee = filtered ? actorRef({type:args.assignee_type,id:args.assignee_id}) : null;
    const statuses = args.statuses === undefined ? null : [...new Set(text(args.statuses,"statuses",128).split(",").map(value=>value.trim()))].sort();
    if (statuses?.some(status=>!isTaskStatus(status))) fail("invalid_arguments","statuses must contain task status values separated by commas");
    const identity = {user,query,assignee,...(statuses ? {statuses} : {}),...(conversationId ? {conversationId} : {})};
    const after = readCardCursor(args.cursor, identity, "Invalid cursor for this query");
    // ACL is applied before json_each: summaries and counts never include inaccessible trees.
    const rows = this.rows(`SELECT g.document_json,n.value AS node_json FROM task_graphs g
      JOIN conversations c ON c.id=g.conversation_id JOIN json_each(g.document_json,'$.nodes') n
      WHERE c.space_id IN (${spaces.map(()=>"?").join(",")}) AND (EXISTS(SELECT 1 FROM conversation_participants p WHERE p.conversation_id=c.id AND p.user_id IN (?,?)) OR (c.type='group' AND c.visibility='public'))
      AND ${conversationId ? "g.conversation_id=?" : "1=1"}
      AND ${filtered ? "json_extract(n.value,'$.assignee.type')=? AND json_extract(n.value,'$.assignee.id')=?" : "json_extract(n.value,'$.id')=json_extract(g.document_json,'$.root_node_id')"}
      AND ${statuses ? "json_extract(n.value,'$.status') IN ("+statuses.map(()=>"?").join(",")+")" : "1=1"}
      AND INSTR(LOWER(json_extract(n.value,'$.title')),LOWER(?))>0`, ...spaces, user, this.personalRead?.agentUserId ?? user, ...(conversationId ? [conversationId] : []), ...(assignee ? [assignee.type,assignee.id] : []), ...(statuses ?? []), query);
    const items = rows.filter(r=>!!this.chat(JSON.parse(r.document_json).conversation_id,user)).map((r): Obj => {
      const d = JSON.parse(r.document_json), n = JSON.parse(r.node_json);
      return this.projectNodeCard(d, n, user, actor);
    }).sort(compareTaskCards);
    if (all) return { items, total: items.length, next_cursor: null };
    const page = taskCardPage(items, limit, identity, after);
    return { items: page.items, total: items.length, next_cursor: page.next };
  }
  private isConversationNodeForMe(
    d: Obj,
    n: Obj,
    root: Obj,
    nodesById: Map<string, Obj>,
    user: string,
    userActor: Obj,
    isOwnPrivateOrAgentDirect: boolean,
  ): boolean {
    if (isOwnPrivateOrAgentDirect) return true;
    const isMe = (ref: Obj | null | undefined) => sameActor(ref ?? null, userActor);
    const isGoalGraph = root.mode !== "none" || d.nodes.length > 1;
    if (n.id === root.id && isGoalGraph) {
      return (
        isMe(root.created_by) ||
        isMe(root.assignee) ||
        d.nodes.some((c: Obj) => isMe(c.assignee)) ||
        root.proposed_for_user_id === user ||
        root.wait?.asked_user_id === user
      );
    }
    const parent = n.container_id ? nodesById.get(n.container_id) : null;
    const parentIsMine = isMe(parent?.assignee ?? null);
    const createdByMe = isMe(n.created_by);
    const assignedToMe = isMe(n.assignee);
    const proposedToMe = n.proposed_for_user_id === user;
    switch (n.status) {
      case "proposed":
        return (
          proposedToMe ||
          (!n.proposed_for_user_id &&
            (assignedToMe || parentIsMine || isMe(root.created_by) || isMe(root.assignee)))
        );
      case "in_review":
        return assignedToMe || createdByMe || parentIsMine || isMe(root.assignee);
      case "waiting":
        return assignedToMe || n.wait?.asked_user_id === user || (!n.assignee && createdByMe);
      case "doing":
      case "todo":
        return assignedToMe || (!n.assignee && createdByMe);
      case "paused":
      case "backlog":
        return assignedToMe || proposedToMe || (!n.assignee && createdByMe);
      case "done":
      case "closed":
        return assignedToMe || proposedToMe || createdByMe;
      default:
        return assignedToMe || createdByMe;
    }
  }
  private activity(user: string, actor: Obj, args: Obj): Obj {
    const chat = text(args.conversation_id, "conversation_id");
    if (!this.chat(chat, user)) forbidden();
    const account = this.row("SELECT * FROM users WHERE id=?", user)!;
    const userActor = { type: "user", id: user };
    const ACTIVE_STATUSES = new Set(["proposed", "doing", "waiting", "in_review", "todo"]);
    const MAX_ITEMS = 500;
    const byKey = new Map<string, { item: Obj; isActive: boolean }>();
    const graphMetaCache = new Map<
      string,
      {
        conversation: Obj;
        isOwnPrivateOrAgentDirect: boolean;
        root: Obj;
        nodesById: Map<string, Obj>;
        isGoalGraph: boolean;
      }
    >();

    const maxIso = (a?: string | null, b?: string | null) => {
      if (!a) return b ?? "";
      if (!b) return a;
      return a >= b ? a : b;
    };

    const addNode = (d: Obj, spaceId: string, n: Obj, activityUpdatedAt?: string) => {
      const key = `${d.graph_id}:${n.id}`;
      const updatedAt = maxIso(n.updated_at ?? d.updated_at, activityUpdatedAt);
      const existing = byKey.get(key);
      if (existing) {
        if (updatedAt > existing.item.updated_at) existing.item.updated_at = updatedAt;
        return;
      }
      let meta = graphMetaCache.get(d.graph_id);
      if (!meta) {
        const conversation = this.projection(d, user);
        const isPersonalChat = isOwnerInternalConversation(this.db,d.conversation_id,account.owner_id);
        const isDirectAgentChatForUser =
          !isPersonalChat && this.directHumanPeerWithAgent(d.conversation_id) === user;
        const root = graphNode(d, d.root_node_id)!;
        const nodesById = new Map<string, Obj>(d.nodes.map((x: Obj) => [x.id, x]));
        meta = {
          conversation,
          isOwnPrivateOrAgentDirect: isPersonalChat || isDirectAgentChatForUser,
          root,
          nodesById,
          isGoalGraph: root.mode !== "none" || d.nodes.length > 1,
        };
        graphMetaCache.set(d.graph_id, meta);
      }
      const projected = this.projectNodeCard(d, n, user, actor, meta.conversation);
      const childCount = d.nodes.reduce(
        (count: number, candidate: Obj) => count + Number(candidate.container_id === n.id),
        0,
      );
      const item: Obj = {
        ...projected,
        graph_id: d.graph_id,
        node_id: n.id,
        scope_id: n.container_id ?? null,
        title: n.title,
        root_title: meta.root.title,
        status: n.status,
        updated_at: updatedAt,
        proposed_for_user_id: n.proposed_for_user_id ?? null,
        is_for_me: this.isConversationNodeForMe(
          d,
          n,
          meta.root,
          meta.nodesById,
          user,
          userActor,
          meta.isOwnPrivateOrAgentDirect,
        ),
        is_cross_chat: d.conversation_id !== chat,
        is_goal_graph: meta.isGoalGraph,
        child_count: childCount,
      };
      // Prevent root-level wait/proposed_for_user_id spread from summary(d, n) leaking onto child nodes.
      if (!n.wait) delete item.wait;
      byKey.set(key, { item, isActive: ACTIVE_STATUSES.has(n.status) });
    };

    for (const row of this.rows(
      "SELECT g.document_json,c.space_id FROM task_graphs g JOIN conversations c ON c.id=g.conversation_id WHERE g.conversation_id=?",
      chat,
    )) {
      const d = JSON.parse(row.document_json);
      if (!this.chat(d.conversation_id, user)) continue;
      for (const n of d.nodes as Obj[]) addNode(d, row.space_id, n);
    }

    for (const row of this.rows(
      "SELECT a.node_id,a.updated_at,g.document_json,c.space_id FROM task_node_chat_activity a JOIN task_graphs g ON g.graph_id=a.graph_id JOIN conversations c ON c.id=g.conversation_id WHERE a.conversation_id=? ORDER BY a.updated_at DESC",
      chat,
    )) {
      const d = JSON.parse(row.document_json);
      if (!this.chat(d.conversation_id, user)) continue;
      const n = graphNode(d, row.node_id);
      if (n) addNode(d, row.space_id, n, row.updated_at);
    }

    const compareEntry = (a: { item: Obj }, b: { item: Obj }) =>
      String(b.item.updated_at).localeCompare(String(a.item.updated_at)) ||
      String(b.item.graph_id).localeCompare(String(a.item.graph_id)) ||
      String(b.item.node_id).localeCompare(String(a.item.node_id));

    const activeEntries = [...byKey.values()].filter((e) => e.isActive).sort(compareEntry);
    const inactiveEntries = [...byKey.values()].filter((e) => !e.isActive).sort(compareEntry);
    const keptActive = activeEntries.slice(0, MAX_ITEMS);
    const keptInactive = inactiveEntries.slice(0, Math.max(0, MAX_ITEMS - keptActive.length));
    return { items: [...keptActive, ...keptInactive].map((e) => e.item) };
  }
  private focus(user: string, actor: Obj, args: Obj): Obj {
    const account = this.row("SELECT * FROM users WHERE id=?", user)!;
    const spaces = this.accessibleSpaces(user, actor);
    const empty = {
      needs_you: [],
      stashed: [],
      active: [],
      goals: [],
      completed: [],
      completed_count: 0,
      counts: { needs_you: 0, stashed: 0, active: 0, goals: 0, completed: 0 },
      next_cursors: { needs_you: null, stashed: null, active: null, goals: null, completed: null },
    };
    if (!spaces.length) return empty;
    const query = text(args.query ?? "", "query", 240, true).trim().toLowerCase();
    const limit = args.limit ?? 30;
    if (!Number.isInteger(limit) || limit < 1 || limit > 50)
      fail("invalid_arguments", "limit must be an integer from 1 to 50");
    const scope = text(args.scope ?? "mine", "scope", 32);
    if (!["mine", "assignee", "all"].includes(scope))
      fail("invalid_arguments", "scope must be mine, assignee or all");
    const targetAssignee =
      scope === "assignee" ? actorRef({ type: args.assignee_type, id: args.assignee_id }) : null;
    const conversationId =
      args.conversation_id === undefined ? null : text(args.conversation_id, "conversation_id");
    const sectionFilter =
      args.section === undefined ? null : text(args.section, "section", 32);
    if (sectionFilter && !["needs_you", "stashed", "active", "goals", "completed"].includes(sectionFilter))
      fail("invalid_arguments", "section must be needs_you, stashed, active, goals or completed");
    const cursorIdentity = { user, query, scope, targetAssignee, conversationId, section: sectionFilter };
    if (args.cursor != null && !sectionFilter) fail("invalid_arguments", "section is required when cursor is provided");
    const after = readCardCursor(args.cursor, cursorIdentity, "Invalid cursor for focus query");
    const userActor = { type: "user", id: user };
    const graphRows = this.db.prepare(
      `SELECT g.document_json, c.space_id FROM task_graphs g
       JOIN conversations c ON c.id=g.conversation_id
       WHERE c.space_id IN (${spaces.map(() => "?").join(",")})
       AND (EXISTS(SELECT 1 FROM conversation_participants p WHERE p.conversation_id=c.id AND p.user_id IN (?,?)) OR (c.type='group' AND c.visibility='public'))
       AND ${conversationId ? "g.conversation_id=?" : "1=1"}`).iterate(
      ...spaces,
      user,
      this.personalRead?.agentUserId ?? user,
      ...(conversationId ? [conversationId] : []),
    );
    const groups: Record<"needs_you" | "active" | "stashed" | "goals" | "completed", Obj[]> = {
      needs_you: [], stashed: [], active: [], goals: [], completed: [],
    };
    const counts: Record<string, number> = Object.fromEntries(Object.keys(groups).map(key => [key, 0]));
    const conversationFor = this.conversationReader(user);
    const ownChats = new Map<string, boolean>();
    // Count every match, retaining only the current page plus its lookahead per section.
    const consider = (section: keyof typeof groups, d: Obj, node: Obj, conversation: Obj) => {
      counts[section]++;
      if (section === "completed" && sectionFilter !== section) return;
      const card = { updated_at: node.updated_at, graph_id: d.graph_id, node_id: node.id, d, node, conversation };
      if (section === sectionFilter && after && !followsCursor(card, after)) return;
      const page = groups[section];
      if (page.length > limit && compareTaskCards(card, page[limit]) >= 0) return;
      const index = page.findIndex(item => compareTaskCards(card, item) < 0);
      page.splice(index < 0 ? page.length : index, 0, card);
      if (page.length > limit + 1) page.pop();
    };
    const matchesQuery = (n: Obj, root: Obj) =>
      !query ||
      String(n.title ?? "").toLowerCase().includes(query) ||
      String(n.description ?? "").toLowerCase().includes(query) ||
      String(root.title ?? "").toLowerCase().includes(query);

    for (const row of graphRows) {
      const d = JSON.parse(row.document_json as string);
      const conversation = conversationFor(d);
      if (!conversation) continue;
      if (scope === "mine" && !ownChats.has(d.conversation_id)) {
        ownChats.set(d.conversation_id, isOwnerInternalConversation(this.db, d.conversation_id, account.owner_id)
          || this.directHumanPeerWithAgent(d.conversation_id) === user);
      }
      const isOwnPrivateOrAgentDirect = ownChats.get(d.conversation_id);
      const root = graphNode(d, d.root_node_id)!;
      const isGoalGraph = root.mode !== "none" || d.nodes.length > 1;
      const nodesById = new Map<string, Obj>(d.nodes.map((x: Obj) => [x.id, x]));

      if (!["done", "closed"].includes(root.status) && isGoalGraph && matchesQuery(root, root)) {
        const goalInScope =
          scope === "all"
            ? true
            : scope === "assignee"
              ? sameActor(root.assignee, targetAssignee) || d.nodes.some((c: Obj) => sameActor(c.assignee, targetAssignee))
              : isOwnPrivateOrAgentDirect ||
                sameActor(root.created_by, userActor) ||
                sameActor(root.assignee, userActor) ||
                d.nodes.some((c: Obj) => sameActor(c.assignee, userActor));
        if (goalInScope) consider("goals", d, root, conversation);
      }

      const mine = scope === "mine";
      const isMe = (ref: Obj | null) => sameActor(ref, userActor);
      const sectionFor = (n: Obj): keyof typeof groups | undefined => {
        if (scope === "assignee" && !sameActor(n.assignee, targetAssignee)) return;
        const owned = !mine || isOwnPrivateOrAgentDirect || isMe(n.assignee);
        const proposedToMe = n.proposed_for_user_id === user;
        const createdByMe = isMe(n.created_by);
        if (n.status === "done" || n.status === "closed") {
          if (owned || proposedToMe || createdByMe) return "completed";
          return;
        }

        const parent = n.container_id ? nodesById.get(n.container_id) : null;
        const parentIsMine = isMe(parent?.assignee ?? null);
        if (n.status === "proposed") {
          if (!mine || isOwnPrivateOrAgentDirect || proposedToMe || (!n.proposed_for_user_id &&
              (isMe(n.assignee) || parentIsMine || isMe(root.created_by) || isMe(root.assignee)))) return "needs_you";
        }
        if (n.status === "in_review" &&
            (!mine || isOwnPrivateOrAgentDirect || createdByMe || parentIsMine || isMe(root.assignee))) return "needs_you";
        if (n.status === "waiting" && (mine ? n.wait?.asked_user_id === user : Boolean(n.wait?.asked_user_id))) return "needs_you";

        const myWork = owned || (!n.assignee && createdByMe);
        if (n.status === "backlog" || n.status === "paused") {
          if (myWork || proposedToMe) return "stashed";
          return;
        }
        if (myWork && ["doing", "waiting", "todo"].includes(n.status)) {
          const hasChildren = n.mode !== "none" && d.nodes.some((child: Obj) => child.container_id === n.id);
          if (!hasChildren) return "active";
        }
      };
      for (const node of d.nodes as Obj[]) {
        if (!matchesQuery(node, root)) continue;
        const section = sectionFor(node);
        if (section) consider(section, d, node, conversation);
      }
    }

    const pages: Record<string, Obj[]> = {};
    const nextCursors: Record<string, string | null> = {};
    for (const [section, cards] of Object.entries(groups)) {
      const page = taskCardPage(cards, limit, { ...cursorIdentity, section });
      pages[section] = page.items.map(({ d, node: root, conversation }) => {
        const projected = this.projectNodeCard(d, root, user, actor, conversation);
        if (section !== "goals") return projected;
        const directChildren = d.nodes
          .filter((c: Obj) => c.container_id === root.id)
          .sort((a: Obj, b: Obj) => a.order - b.order || a.id.localeCompare(b.id));
        const leafOrDirect = directChildren.length ? directChildren : [root];
        const doneStages = leafOrDirect.filter((c: Obj) => c.status === "done").length;
        const totalStages = leafOrDirect.filter((c: Obj) => c.status !== "closed").length || leafOrDirect.length;
        return {
          ...projected,
          relative_url: `/tasks/${d.graph_id}`,
          progress: { done: doneStages, total: totalStages },
          stage_nodes: directChildren.slice(0, 12).map((c: Obj) => ({
            id: c.id,
            title: c.title,
            status: c.status,
            mode: c.mode,
            child_count: d.nodes.filter((sub: Obj) => sub.container_id === c.id).length,
          })),
        };
      });
      nextCursors[section] = page.next;
    }
    return { ...pages, completed_count: counts.completed, counts, next_cursors: nextCursors };
  }
  private batchNodes(user: string, actor: Obj, args: Obj): Obj {
    const raw = text(args.refs ?? "", "refs", 4096, true).trim();
    if (!raw) return { items: [] };
    const pairs = raw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    if (pairs.length > 50) fail("invalid_arguments", "At most 50 node refs can be queried at once");
    const docs = new Map<string, Obj | null>();
    const items: Obj[] = [];
    const conversationFor = this.conversationReader(user);
    for (const pair of pairs) {
      const sep = pair.indexOf(":");
      if (sep <= 0 || sep === pair.length - 1) fail("invalid_arguments", "Each ref must be graph_id:node_id");
      const graphId = pair.slice(0, sep);
      const nodeId = pair.slice(sep + 1);
      if (!docs.has(graphId)) {
        const row = this.row("SELECT * FROM task_graphs WHERE graph_id=?", graphId);
        if (!row) {
          docs.set(graphId, null);
        } else {
          const parsed = { ...JSON.parse(row.document_json), owner_id: row.owner_id };
          docs.set(graphId, parsed);
        }
      }
      const d = docs.get(graphId);
      if (!d) continue;
      const n = graphNode(d, nodeId);
      if (!n) continue;
      const conversation = conversationFor(d);
      if (conversation) items.push(this.projectNodeCard(d, n, user, actor, conversation));
    }
    return { items };
  }
  private get(doc: Obj, args: Obj, user: string, actor: Obj) {
    const liveRoot = this.liveThreadRoot(doc);
    const { owner_id: _owner, ...projected } = doc;
    projected.thread_root_id = liveRoot;
    const titleCache = new Map<string, string>();
    projected.conversation = this.projection(doc, user, undefined, titleCache);
    const nodes = new Map<string, Obj>();
    projected.nodes = doc.nodes.map((n: Obj) => {
      const chat = this.chat(n.last_chat_id, user),
        provenance = n.provenance ?? {};
      const projectedNode = {
        ...n,
        ...(n.wait?{wait:this.visibleWait(n.wait,user)}:{}),
        ...(n.wait?.asked_user_id ? { wait_asked_user: this.identity({ type: 'user', id: n.wait.asked_user_id }) } : {}),
        created_by:this.identity(n.created_by),assignee:this.identity(n.assignee),
        updated_by_actor:this.identity(n.updated_by_actor ?? n.created_by),
        direct_counts:emptyCounts(),
        can_edit:projected.conversation.can_write,
        can_delete:projected.conversation.can_write && this.canDelete(n,actor,user),
        can_claim:projected.conversation.can_write && (!n.assignee || sameActor(n.assignee,actor)),
        provenance: this.chat(provenance.source_chat_id, user)
          ? provenance
          : {
              ...provenance,
              source_message_id: null,
              source_chat_id: null,
              initiator_id: null,
            },
        links: n.links.filter((link: string) => {
          const path = decodeURIComponent(new URL(link, "http://im.local").pathname),
            match = path.match(/^\/im\/v1\/conversations\/([^/]+)\/(images|attachments)\//);
          return !match || !!this.chat(match[1], user);
        }),
        last_chat_id: chat?.id ?? null,
        last_chat_title: chat ? this.chatTitle(chat, user, titleCache) : null,
      };
      nodes.set(n.id, projectedNode);
      return projectedNode;
    });
    for (const node of projected.nodes) {
      const parent = nodes.get(node.container_id);
      if (parent) countStatus(parent.direct_counts, node.status);
    }
    // A full read retains each occurrence of a legacy duplicate, with its own counts.
    if (nodes.size !== projected.nodes.length) for (const node of projected.nodes) {
      const last = nodes.get(node.id)!;
      if (node !== last) Object.assign(node.direct_counts, last.direct_counts);
    }
    if (!["scope", "all"].includes(args.view ?? "scope"))
      fail("invalid_arguments", "view must be scope or all");
    const scope = nodes.get(text(args.scope_id ?? doc.root_node_id, "scope_id"));
    if (!scope) fail("invalid_arguments", "scope_id is not a node in this graph");
    if (args.view === "all") {
      projected.relative_url = `/tasks/${doc.graph_id}`;
      return projected;
    }
    const uniqueNodes: Obj[] = nodes.size === projected.nodes.length ? projected.nodes : [...nodes.values()];
    const children = uniqueNodes.filter(node => node.container_id === scope.id)
      .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    const breadcrumbs = [];
    for (let n: Obj | undefined = scope; n; n = nodes.get(n.container_id)) breadcrumbs.unshift(n);
    return {
      ...summary(projected, undefined, liveRoot, ref => this.identity(ref)),
      schema_version: 2,
      conversation: projected.conversation,
      root: nodes.get(doc.root_node_id),
      scope,
      breadcrumbs,
      children: children.map((n) => ({
        ...n,
        child_count: uniqueNodes.reduce((count, child) => count + Number(child.container_id === n.id), 0),
      })),
      dependencies: doc.dependencies.filter((e: Obj) => children.some((n) => n.id === e.from)),
      derivations: children
        .filter((n) => n.derived_from_id)
        .map((n) => ({ from: n.derived_from_id, to: n.id })),
    };
  }
}
export function registerTaskGraphRoutes(app: FastifyInstance, ctx: ImContext) {
  const service = ctx.gateway.tasks ?? new TaskGraphService(ctx.db, ctx.messaging, undefined, ctx.now ? {
    now: ctx.now,
    inspect: async () => { throw new Error('Task wait validation unavailable'); },
    changed: () => {},
  } : undefined);
  for (const action of Object.keys(taskHttp) as (keyof typeof taskHttp)[]) {
    const operation = taskHttp[action];
    app.route({...jsonRouteOptions(operation),handler:async (req, reply) => {
      const principal = await ctx.identity.authenticateRequest(req);
      try {
        const args: Obj = { ...query(req, operation.route), ...(req.body as Obj), ...(req.params as Obj) };
        if (args.limit !== undefined) args.limit = Number(args.limit);
        if(action==="runtime")return await service.runtimeState({kind:"user",id:principal.id},args);
        return attachHumanAvatars(ctx.db, await service.executeChecked({ kind: "user", id: principal.id }, action!, args));
      } catch (e) {
        if (e instanceof TaskGraphError)
          return reply
            .code(e.code === "not_found_or_forbidden" ? 404 : ["agent_private", "agent_project_restricted"].includes(e.code) ? 403 : e.code === "version_conflict" ? 409 : 400)
            .send({ detail: e.asDict() });
        if ((e as Obj)?.code?.startsWith?.("ERR_SQLITE"))
          return reply.code(503).send({
            detail: {
              code: "source_unavailable",
              message: "Task storage is temporarily unavailable",
            },
          });
        throw e;
      }
    }});
  }
}
