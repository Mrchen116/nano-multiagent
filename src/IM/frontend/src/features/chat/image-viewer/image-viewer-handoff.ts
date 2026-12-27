import type { ChatImageSourceKind, ChatImageStreamItem } from "./stream-images";
import type { ImageViewState } from "./zoom-math";

const CHANNEL_NAME = "crewden:chat-image-viewer:v1";
const SNAPSHOT_TTL_MS = 5 * 60 * 1000;

export interface WebImageViewerSnapshot {
  viewerId: string;
  userId: string;
  conversationId: string;
  sourceKind: ChatImageSourceKind;
  threadRootMessageId: string | null;
  items: ChatImageStreamItem[];
  initialIndex: number;
  viewState?: ImageViewState;
  createdAt: number;
}

type ChannelMessage =
  | { type: "request-snapshot"; viewerId: string }
  | { type: "snapshot-response"; snapshot: WebImageViewerSnapshot }
  | { type: "conversation-invalidated"; conversationId: string };

const snapshots = new Map<string, WebImageViewerSnapshot>();
const invalidationListeners = new Set<(conversationId: string) => void>();
let sharedChannel: BroadcastChannel | null = null;

function pruneExpired(): void {
  const now = Date.now();
  for (const [id, entry] of snapshots.entries()) {
    if (now - entry.createdAt > SNAPSHOT_TTL_MS) {
      snapshots.delete(id);
    }
  }
}

function ensureChannel(): BroadcastChannel | null {
  if (typeof BroadcastChannel !== "function") return null;
  if (sharedChannel) return sharedChannel;
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.addEventListener("message", (event: MessageEvent<ChannelMessage>) => {
      const msg = event.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "request-snapshot" && typeof msg.viewerId === "string") {
        pruneExpired();
        const found = snapshots.get(msg.viewerId);
        if (found) {
          try {
            ch.postMessage({ type: "snapshot-response", snapshot: found } satisfies ChannelMessage);
          } catch {
            // Ignore closed channel errors.
          }
        }
      } else if (msg.type === "conversation-invalidated" && typeof msg.conversationId === "string") {
        purgeConversationSnapshots(msg.conversationId);
        for (const listener of invalidationListeners) {
          listener(msg.conversationId);
        }
      }
    });
    sharedChannel = ch;
    return ch;
  } catch {
    return null;
  }
}

function purgeConversationSnapshots(conversationId: string): void {
  for (const [id, entry] of snapshots.entries()) {
    if (entry.conversationId === conversationId) {
      snapshots.delete(id);
    }
  }
}

/** Generate a short random identifier for a standalone Web viewer handoff. */
export function createWebViewerId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "").slice(0, 16);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

/** Register an in-memory snapshot in the opener tab that outlives Lightbox unmount. */
export function registerWebImageViewerSnapshot(
  input: Omit<WebImageViewerSnapshot, "createdAt">,
): void {
  pruneExpired();
  ensureChannel();
  snapshots.set(input.viewerId, {
    ...input,
    createdAt: Date.now(),
  });
}

/** Request a handoff snapshot from the opener tab over `BroadcastChannel` with a short timeout. */
export function requestWebImageViewerSnapshot(
  viewerId: string,
  expectedUserId: string,
  timeoutMs = 600,
): Promise<WebImageViewerSnapshot | null> {
  pruneExpired();
  const local = snapshots.get(viewerId);
  if (local && local.userId === expectedUserId) {
    return Promise.resolve(local);
  }
  const ch = ensureChannel();
  if (!ch) return Promise.resolve(null);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (snap: WebImageViewerSnapshot | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      ch.removeEventListener("message", onMessage);
      resolve(snap);
    };
    const onMessage = (event: MessageEvent<ChannelMessage>) => {
      const msg = event.data;
      if (
        msg &&
        msg.type === "snapshot-response" &&
        msg.snapshot.viewerId === viewerId &&
        msg.snapshot.userId === expectedUserId
      ) {
        finish(msg.snapshot);
      }
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    ch.addEventListener("message", onMessage);
    try {
      ch.postMessage({ type: "request-snapshot", viewerId } satisfies ChannelMessage);
    } catch {
      finish(null);
    }
  });
}

/** Broadcast conversation revocation across same-origin Web tabs and purge local snapshots. */
export function broadcastImageViewerConversationInvalidated(conversationId: string): void {
  purgeConversationSnapshots(conversationId);
  const ch = ensureChannel();
  if (!ch) return;
  try {
    ch.postMessage({
      type: "conversation-invalidated",
      conversationId,
    } satisfies ChannelMessage);
  } catch {
    // Ignore closed channel errors.
  }
}

/** Subscribe to cross-tab conversation invalidation events. */
export function subscribeImageViewerInvalidation(
  listener: (conversationId: string) => void,
): () => void {
  ensureChannel();
  invalidationListeners.add(listener);
  return () => {
    invalidationListeners.delete(listener);
  };
}

/** Clear all module-level handoff snapshots (called on logout or account switch). */
export function clearAllWebImageViewerSnapshots(): void {
  snapshots.clear();
}

/** Build the same-origin `/image-viewer` URL carrying authenticated reconstruction parameters (never tokens). */
export function buildStandaloneImageViewerUrl(params: {
  viewerId: string;
  conversationId: string;
  sourceKind: ChatImageSourceKind;
  threadRootMessageId?: string | null;
  messageId: string;
  imagePath: string;
}): string {
  const query = new URLSearchParams();
  query.set("viewer", params.viewerId);
  query.set("cid", params.conversationId);
  query.set("source", params.sourceKind);
  if (params.sourceKind === "thread" && params.threadRootMessageId) {
    query.set("root", params.threadRootMessageId);
  }
  query.set("mid", params.messageId);
  query.set("img", params.imagePath);
  return `/image-viewer?${query.toString()}`;
}
