import type { DesktopHistoryWrite, DesktopReply } from "@nano/product-contracts/desktop-http";
import { chatRequest } from "@nano/product-contracts/im-chat-http";
import { DesktopHistoryReader } from "../../desktop/desktop-history-reader";
import { desktopHistoryApi } from "../../desktop/desktop-api";
import { authFetch } from "../auth/auth-fetch";
import { useAuthStore } from "../auth/auth-store";
import { readHttpError } from "../auth/http-error";
import type { UserStreamEvent } from "../../realtime/user-stream";

type Directory = DesktopReply<"readHistoryState">;
type WithoutGeneration<T> = T extends unknown ? Omit<T, "generation"> : never;
type Change = WithoutGeneration<DesktopHistoryWrite>;
type VisibleReader = {
  id: string;
  retry(): Promise<void>;
  retire(messageId?: string): void;
};

declare global {
  interface Window { __crewdenPendingHistoryWrites?: number }
}

/** Normal desktop quit keeps the WebView alive for visible text already being verified or stored. */
async function pendingWrite<T>(operation: () => Promise<T>): Promise<T> {
  window.__crewdenPendingHistoryWrites = (window.__crewdenPendingHistoryWrites ?? 0) + 1;
  try { return await operation(); }
  finally { window.__crewdenPendingHistoryWrites = (window.__crewdenPendingHistoryWrites ?? 1) - 1; }
}

/** One mounted desktop account. Remote checks never hold up local reads or queued erasure. */
export class DesktopHistorySession {
  private state: Directory | null = null;
  private subscribers = new Set<() => void>();
  private visibleReader?: VisibleReader;
  private localQueue: Promise<unknown> = Promise.resolve();
  private recovery?: Promise<void>;
  private repeatRecovery = false;
  private foreground?: string;
  private live = true;
  private incompatible = false;
  private changes = 0;
  private hidden = new Map<string, number>();
  private cacheGeneration = 0;
  private lastRetiredVisit = new Map<string,number>();
  // Tracks verified/reconciled message fingerprints per conversation for this session.
  // A null fingerprint means reconciled from the server without an observed DOM fingerprint yet.
  private admitted = new Map<string, Map<string, string | null>>();

  private readonly reader: DesktopHistoryReader | typeof desktopHistoryApi;
  constructor(readonly userId: string, readonly origin: string, nativeReader = false) {
    this.reader = nativeReader ? new DesktopHistoryReader() : desktopHistoryApi;
  }

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.subscribers.add(listener);
    return () => { this.subscribers.delete(listener); };
  };
  /** Include visible text that has not reached the directory in recovery and invalidation. */
  watchVisibleText(reader: VisibleReader) {
    this.visibleReader = reader;
    return () => { if (this.visibleReader === reader) this.visibleReader = undefined; };
  }
  visitGeneration = (id: string) => Math.max(this.cacheGeneration,this.lastRetiredVisit.get(id) ?? 0);
  private current() { return this.live && useAuthStore.getState().user?.id === this.userId; }
  private pruneAdmitted(state: Directory | null) {
    if (!state) {
      this.admitted.clear();
      return;
    }
    const retainedByConversation = new Map<string, Set<string>>();
    for (const conv of state.conversations) {
      if (!conv.suspended) retainedByConversation.set(conv.conversation_id, new Set(conv.message_ids));
    }
    for (const [conversationId, entries] of this.admitted) {
      const retained = retainedByConversation.get(conversationId);
      if (!retained) {
        this.admitted.delete(conversationId);
        continue;
      }
      for (const messageId of entries.keys()) {
        if (!retained.has(messageId)) entries.delete(messageId);
      }
      if (!entries.size) this.admitted.delete(conversationId);
    }
  }
  private publish(state: Directory | null) {
    this.state = state;
    this.pruneAdmitted(state);
    for (const listener of this.subscribers) listener();
  }
  private enqueue<T>(fn: () => Promise<T>) {
    const result = this.localQueue.then(fn);
    this.localQueue = result.catch(() => {});
    return result;
  }
  private async refresh(onlyIfChanged = false) {
    if (!this.current()) return;
    const directory = await this.reader.state();
    if (this.current() && directory.user_id === this.userId && directory.im_origin === this.origin) {
      // The host may evict an equally sized file when rewriting a last-read index.
      // Compare the retained directory itself before skipping a render.
      if (!onlyIfChanged || JSON.stringify(directory) !== JSON.stringify(this.state)) this.publish(directory);
    }
  }
  start() {
    this.live = true;
    void this.enqueue(() => this.refresh()).catch(() => {});
  }
  stop() {
    this.live = false;
    this.changes++;
    this.admitted.clear();
    if (this.reader instanceof DesktopHistoryReader) this.reader.close();
    this.publish(null);
  }
  select(id?: string) { this.foreground = id; this.lastRetiredVisit.clear(); }
  visible(id: string) {
    return !this.hidden.has("*") && !this.hidden.has(id) &&
      this.state?.conversations.find(c => c.conversation_id === id && !c.suspended);
  }

  async read(id: string, root: string | null) {
    const generation = this.state?.generation;
    if (!generation || !this.visible(id) || !this.current()) return null;
    const result = await this.reader.read(generation, id, root);
    const scope = this.visible(id);
    if (!this.current() || !scope || result.generation !== this.state?.generation) return null;
    const retained = new Set(scope.message_ids);
    return {...result,messages:result.messages.filter(row => retained.has(row.id)),topics:scope.topics};
  }

  // Serializing only the local operations lets an invalidation fence a remote response
  // that started before it, even when the user is offline or the service is slow.
  private write(change: Change, generation?: string) {
    return pendingWrite(() => this.enqueue(async () => {
      if (!this.current()) return;
      if (!this.state) await this.refresh();
      const active = this.state?.generation;
      if (!active || (generation !== undefined && generation !== active)) return;
      let reply: DesktopReply<"readHistoryWrite"> | undefined;
      let failed = false;
      try {
        reply = await desktopHistoryApi.write({...change,generation:active});
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        const current = this.state;
        // Touch on the already most-recent conversation cannot alter the directory summary
        // unless generation or allocated size changed (or near the 32 MB eviction boundary).
        const skipRefresh =
          !failed &&
          reply !== undefined &&
          change.action === "touch" &&
          current !== null &&
          reply.generation === active &&
          reply.bytes === current.bytes &&
          current.conversations[0]?.conversation_id === change.conversation_id &&
          reply.bytes < 31_000_000;
        if (!skipRefresh) {
          await this.refresh(change.action === "touch" || change.action === "reconcile");
        }
      }
    }));
  }

  async invalidate(change: Extract<Change, {action:"forget" | "suspend"}> | {action:"clear" | "forget_origin"}) {
    const id = "conversation_id" in change ? change.conversation_id : "*";
    const mark = ++this.changes;
    if (id === "*") {
      this.cacheGeneration = mark;
      this.admitted.clear();
    } else if (change.action === "forget" && change.message_id) {
      this.admitted.get(id)?.delete(change.message_id);
    } else {
      this.admitted.delete(id);
      if (change.action === "forget" && !change.message_id && id === this.foreground) this.lastRetiredVisit.set(id,mark);
    }
    if (id === "*" || this.visibleReader?.id === id) {
      this.visibleReader?.retire(change.action === "forget" ? change.message_id : undefined);
    }
    this.hidden.set(id, mark);
    if (this.state) this.publish({...this.state});
    try {
      await this.write(change);
      if (this.hidden.get(id) === mark) this.hidden.delete(id);
    } finally {
      if (this.state) this.publish({...this.state});
    }
  }

  async touch(id: string, ids: string[]) {
    if (this.visible(id) && ids.length) await this.write({action:"touch",conversation_id:id,message_ids:ids}, this.state?.generation);
  }

  private async verify(id: string, ids: string[]) {
    const mark = this.changes;
    const generation = this.state?.generation;
    const op = chatRequest("reconcileReadHistory", {params:{conversation_id:id}, body:{message_ids:ids}});
    const headers = new Headers(op.init.headers);
    headers.set("x-crewden-history-author", "1");
    const res = await authFetch(op.path, {...op.init, headers, signal:AbortSignal.timeout(8000)});
    if (res.ok) return op.decode(await res.json());
    const error = await readHttpError(res);
    if (!this.current() || this.changes !== mark || this.state?.generation !== generation) return null;
    if (res.status >= 500 || res.status === 408 || res.status === 429) throw new Error("History verification temporarily unavailable");
    if (res.status === 404 && !error.code && error.detail === "not found") {
      this.incompatible = true;
      await this.invalidate({action:"forget_origin"});
    } else if (res.status === 403 || error.code === "read_history_conversation_unavailable") {
      await this.invalidate({action:"forget",conversation_id:id});
    }
    return null;
  }

  seen(id: string, title: string, ids: string[], visit: number, fingerprints?: ReadonlyMap<string, string>) {
    return pendingWrite(() => this.saveVisible(id,title,ids,visit,fingerprints));
  }

  private async saveVisible(id: string, title: string, ids: string[], visit: number, fingerprints?: ReadonlyMap<string, string>) {
    if (!this.current() || !this.state || this.incompatible || visit !== this.visitGeneration(id) ||
        !useAuthStore.getState().accessToken || this.hidden.has("*") || this.hidden.has(id)) return;
    const before = this.state;
    const mark = this.changes;
    const previous = before.conversations.find(c => c.conversation_id === id);
    if (previous?.suspended) return;
    const retained = previous && previous.title === title ? new Set(previous.message_ids) : null;
    const known = this.admitted.get(id);
    const pendingIds: string[] = [];
    for (const msgId of ids) {
      if (retained?.has(msgId) && known?.has(msgId)) {
        const savedFp = known.get(msgId);
        const currentFp = fingerprints?.get(msgId);
        if (savedFp === null) {
          if (currentFp !== undefined) known.set(msgId, currentFp);
          continue;
        }
        if (currentFp === undefined || currentFp === savedFp) continue;
      }
      pendingIds.push(msgId);
    }
    if (!pendingIds.length) {
      if (before.conversations[0]?.conversation_id !== id) {
        await this.touch(id, ids);
      }
      return;
    }
    const result = await this.verify(id, pendingIds);
    if (!this.current()) return;
    // Invalidation can rotate the whole directory for another chat. Discard the response,
    // but let recovery recheck entries the viewport has not retired.
    if (mark !== this.changes) {
      // Recovery may already be waiting on us while the host still applies the invalidation.
      let queued;
      do {
        queued = this.changes;
        await this.localQueue;
      } while (this.changes !== queued);
      return "retry" as const;
    }
    if (!result || this.state?.generation !== before.generation) return;
    if (result.is_hidden || result.dissolved_at || (previous && (previous.revision !== result.execution_cleanup_revision ||
        (previous.role === "member" && result.access !== "member")))) {
      await this.invalidate({action:"forget",conversation_id:id});
      return;
    }
    const messages = result.items.flatMap(item => item.message ? [item.message] : []);
    if (messages.length) {
      await this.write({action:"read",conversation_id:id,title,role:result.access,
        revision:result.execution_cleanup_revision,messages}, before.generation);
      if (this.current() && mark === this.changes) {
        const updated = this.state?.conversations.find(c => c.conversation_id === id && !c.suspended);
        const retainedAfter = updated ? new Set(updated.message_ids) : null;
        if (retainedAfter?.size) {
          let map = this.admitted.get(id);
          if (!map) {
            map = new Map();
            this.admitted.set(id, map);
          }
          for (const msg of messages) {
            if (retainedAfter.has(msg.id)) map.set(msg.id, fingerprints?.get(msg.id) ?? "");
          }
          if (!map.size) this.admitted.delete(id);
        }
      }
    }
  }

  private async reconcile(id: string) {
    const directory = this.state;
    const item = directory?.conversations.find(c => c.conversation_id === id);
    if (!directory || !item || !this.current() || !useAuthStore.getState().accessToken) return;
    const mark = this.changes;
    const result = await this.verify(id,item.message_ids);
    if (!result || !this.current() || this.changes !== mark || this.state?.generation !== directory.generation) return;
    if (result.is_hidden || result.dissolved_at || item.revision !== result.execution_cleanup_revision || (item.role === "member" && result.access !== "member")) {
      await this.invalidate({action:"forget",conversation_id:id});
      return;
    }
    await this.write({action:"reconcile",conversation_id:id,role:result.access,revision:result.execution_cleanup_revision,
      dissolved:Boolean(result.dissolved_at),queried_ids:item.message_ids,
      messages:result.items.flatMap(row => row.message ? [row.message] : [])}, directory.generation);
    if (this.current() && mark === this.changes) {
      let map = this.admitted.get(id);
      if (!map) {
        map = new Map();
        this.admitted.set(id, map);
      }
      for (const row of result.items) {
        if (row.message) {
          if (!map.has(row.message.id)) map.set(row.message.id, null);
        } else {
          map.delete(row.id);
        }
      }
      if (!map.size) this.admitted.delete(id);
    }
  }

  recover() {
    if (this.recovery) { this.repeatRecovery = true; return this.recovery; }
    this.recovery = (async () => {
      do {
        this.repeatRecovery = false;
        await this.localQueue;
        if (!this.current() || !useAuthStore.getState().accessToken) return;
        this.incompatible = false;
        const ordered = [...(this.state?.conversations ?? [])].sort((a,b) =>
          Number(b.conversation_id === this.foreground) - Number(a.conversation_id === this.foreground));
        await this.visibleReader?.retry().catch(() => {});
        // A timeout in one conversation must not postpone access checks for the others.
        for (const chat of ordered) await this.reconcile(chat.conversation_id).catch(() => {});
      } while (this.repeatRecovery);
    })().finally(() => { this.recovery = undefined; });
    return this.recovery;
  }

  async event(event: UserStreamEvent) {
    const id = event.payload.conversation_id;
    if (typeof id !== "string") return;
    if (event.eventType === "message.discarded" && typeof event.payload.message_id === "string") {
      await this.invalidate({action:"forget",conversation_id:id,message_id:event.payload.message_id});
    } else if (
      event.eventType === "conversation.hidden" ||
      event.eventType === "conversation.deleted" ||
      event.eventType === "conversation.execution_cleanup"
    ) {
      await this.invalidate({action:"forget",conversation_id:id});
    } else if (event.eventType === "conversation.membership_changed") {
      await this.invalidate({action:"suspend",conversation_id:id});
      await this.reconcile(id);
    }
  }
}
