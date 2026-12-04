import type { DesktopHistoryWrite, DesktopReply } from "@nano/product-contracts/desktop-http";
import { chatRequest } from "@nano/product-contracts/im-chat-http";
import { desktopHistoryApi } from "../../desktop/desktop-api";
import { authFetch } from "../auth/auth-fetch";
import { useAuthStore } from "../auth/auth-store";
import { readHttpError } from "../auth/http-error";
import type { UserStreamEvent } from "../../realtime/user-stream";

type Directory = DesktopReply<"readHistoryState">;
type WithoutGeneration<T> = T extends unknown ? Omit<T, "generation"> : never;
type Change = WithoutGeneration<DesktopHistoryWrite>;

/** One mounted desktop account. Remote checks never hold up local reads or queued erasure. */
export class DesktopHistorySession {
  private state: Directory | null = null;
  private subscribers = new Set<() => void>();
  private localQueue: Promise<unknown> = Promise.resolve();
  private recovery?: Promise<void>;
  private repeatRecovery = false;
  private foreground?: string;
  private live = true;
  private incompatible = false;
  private changes = 0;
  private hidden = new Map<string, number>();
  private cacheGeneration = 0;

  constructor(readonly userId: string, readonly origin: string) {}

  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.subscribers.add(listener);
    return () => { this.subscribers.delete(listener); };
  };
  visitGeneration = () => this.cacheGeneration;
  private current() { return this.live && useAuthStore.getState().user?.id === this.userId; }
  private publish(state: Directory | null) {
    this.state = state;
    for (const listener of this.subscribers) listener();
  }
  private enqueue<T>(fn: () => Promise<T>) {
    const result = this.localQueue.then(fn);
    this.localQueue = result.catch(() => {});
    return result;
  }
  private async refresh() {
    if (!this.current()) return;
    const directory = await desktopHistoryApi.state();
    if (this.current() && directory.user_id === this.userId && directory.im_origin === this.origin) {
      this.publish(directory);
    }
  }
  start() {
    this.live = true;
    void this.enqueue(() => this.refresh()).catch(() => {});
  }
  stop() { this.live = false; this.changes++; this.publish(null); }
  select(id?: string) { this.foreground = id; }
  visible(id: string) {
    return !this.hidden.has("*") && !this.hidden.has(id) &&
      this.state?.conversations.find(c => c.conversation_id === id && !c.suspended);
  }

  async read(id: string, root: string | null) {
    const generation = this.state?.generation;
    if (!generation || !this.visible(id) || !this.current()) return null;
    const result = await desktopHistoryApi.read(generation, id, root);
    return this.current() && this.visible(id) && result.generation === this.state?.generation ? result : null;
  }

  // Serializing only the local operations lets an invalidation fence a remote response
  // that started before it, even when the user is offline or the service is slow.
  private write(change: Change, generation?: string) {
    return this.enqueue(async () => {
      if (!this.current()) return;
      if (!this.state) await this.refresh();
      const active = this.state?.generation;
      if (!active || (generation !== undefined && generation !== active)) return;
      await desktopHistoryApi.write({...change, generation:active});
      await this.refresh();
    });
  }

  async invalidate(change: Extract<Change, {action:"forget" | "suspend"}> | {action:"clear" | "forget_origin"}) {
    const id = "conversation_id" in change ? change.conversation_id : "*";
    const mark = ++this.changes;
    if (id === "*") this.cacheGeneration++;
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
    const op = chatRequest("reconcileReadHistory", {params:{conversation_id:id}, body:{message_ids:ids}});
    const res = await authFetch(op.path, op.init);
    if (res.ok) return op.decode(await res.json());
    if (!this.current()) return null;
    const error = await readHttpError(res);
    if (res.status === 404 && !error.code && error.detail === "not found") {
      this.incompatible = true;
      await this.invalidate({action:"forget_origin"});
    } else if (res.status === 403 || error.code === "read_history_conversation_unavailable") {
      await this.invalidate({action:"forget",conversation_id:id});
    }
    return null;
  }

  async seen(id: string, title: string, ids: string[], visit: number) {
    if (!this.current() || !this.state || this.incompatible || visit !== this.cacheGeneration ||
        !useAuthStore.getState().accessToken || this.hidden.has("*") || this.hidden.has(id)) return;
    const before = this.state;
    const mark = this.changes;
    const previous = before.conversations.find(c => c.conversation_id === id);
    if (previous?.suspended) return;
    const result = await this.verify(id, ids);
    if (!result || !this.current() || mark !== this.changes || this.state?.generation !== before.generation) return;
    if (result.dissolved_at || (previous && (previous.revision !== result.execution_cleanup_revision ||
        (previous.role === "member" && result.access !== "member")))) {
      await this.invalidate({action:"forget",conversation_id:id});
      return;
    }
    const messages = result.items.flatMap(item => item.message ? [item.message] : []);
    if (messages.length) await this.write({action:"read",conversation_id:id,title,role:result.access,
      revision:result.execution_cleanup_revision,messages}, before.generation);
  }

  private async reconcile(id: string) {
    const directory = this.state;
    const item = directory?.conversations.find(c => c.conversation_id === id);
    if (!directory || !item || !this.current() || !useAuthStore.getState().accessToken) return;
    const mark = this.changes;
    const result = await this.verify(id,item.message_ids);
    if (!result || !this.current() || this.changes !== mark || this.state?.generation !== directory.generation) return;
    await this.write({action:"reconcile",conversation_id:id,role:result.access,revision:result.execution_cleanup_revision,
      dissolved:Boolean(result.dissolved_at),queried_ids:item.message_ids,
      messages:result.items.flatMap(row => row.message ? [row.message] : [])}, directory.generation);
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
        for (const chat of ordered) await this.reconcile(chat.conversation_id);
      } while (this.repeatRecovery);
    })().finally(() => { this.recovery = undefined; });
    return this.recovery;
  }

  async event(event: UserStreamEvent) {
    const id = event.payload.conversation_id;
    if (typeof id !== "string") return;
    if (event.eventType === "message.discarded" && typeof event.payload.message_id === "string") {
      await this.invalidate({action:"forget",conversation_id:id,message_id:event.payload.message_id});
    } else if (event.eventType === "conversation.deleted" || event.eventType === "conversation.execution_cleanup") {
      await this.invalidate({action:"forget",conversation_id:id});
    } else if (event.eventType === "conversation.membership_changed") {
      await this.invalidate({action:"suspend",conversation_id:id});
      await this.reconcile(id);
    }
  }
}
