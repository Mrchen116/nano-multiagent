import { chatRelayHttp } from "@nano/product-contracts/im-chat-http";
import { authFetch } from "../../features/auth/auth-fetch";
import { useAuthStore } from "../../features/auth/auth-store";

type ReadQueue = { viewer: string; pending: Set<string> };

let readQueue: ReadQueue | undefined;
let confirmedViewer: string | null = null;
const confirmedReadIds = new Set<string>();

function syncConfirmedViewer(viewer: string | null) {
  if (confirmedViewer !== viewer) {
    confirmedViewer = viewer;
    confirmedReadIds.clear();
  }
}

async function flushReadReceipts(queue: ReadQueue) {
  const unsubscribe = useAuthStore.subscribe(state => {
    const activeViewer = state.user?.id ?? null;
    if (activeViewer !== queue.viewer) {
      syncConfirmedViewer(activeViewer);
      if (readQueue === queue) readQueue = undefined;
    }
  });
  let delay = 1000;
  try {
    while (readQueue === queue && queue.pending.size) {
      const ids = [...queue.pending].slice(0, 100);
      const op = chatRelayHttp.receipts.request({ body: { message_ids: [], read_message_ids: ids } });
      const started = Date.now();
      const response = await authFetch(op.path, op.init).then(async res => {
        if (res.ok) op.decode(await res.json());
        return res;
      }).catch(() => undefined);
      if (
        response &&
        (response.ok || (response.status >= 400 && response.status < 500 && ![401, 408, 429].includes(response.status)))
      ) {
        const remaining = 100 - (Date.now() - started);
        if (response.ok && remaining > 0 && ids.length < 100 && document.visibilityState === "visible") {
          await new Promise(resolve => setTimeout(resolve, remaining));
        }
        if (response.ok && confirmedViewer === queue.viewer) {
          for (const id of ids) confirmedReadIds.add(id);
        }
        for (const id of ids) queue.pending.delete(id);
        delay = 1000;
      } else if (readQueue === queue) {
        await new Promise(resolve => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 30_000);
      }
    }
  } finally {
    unsubscribe();
    if (readQueue === queue) readQueue = undefined;
  }
}

/**
 * Confirm per-message read receipts (`status=2`) for messages that were actually visible
 * inside a foreground, focused, unoccluded chat viewport.
 */
export function confirmMessageRead(
  messages: readonly { id?: unknown; sender_user_id?: unknown; receipts_requested?: unknown }[],
) {
  const viewer = useAuthStore.getState().user?.id ?? null;
  syncConfirmedViewer(viewer);
  if (!viewer) {
    readQueue = undefined;
    return;
  }
  const ids = messages.flatMap(message =>
    message.receipts_requested === true
    && message.sender_user_id !== viewer
    && typeof message.id === "string"
    && message.id.length > 0
    && !message.id.includes(":relay:")
    && !confirmedReadIds.has(message.id)
      ? [message.id]
      : [],
  );
  if (!ids.length) return;
  if (readQueue?.viewer === viewer) {
    for (const id of ids) readQueue.pending.add(id);
  } else {
    readQueue = { viewer, pending: new Set(ids) };
    void flushReadReceipts(readQueue);
  }
}

/** Reset queued and confirmed read receipt state between unit tests. */
export function resetConfirmedReadReceiptsForTests() {
  readQueue = undefined;
  confirmedViewer = null;
  confirmedReadIds.clear();
}
