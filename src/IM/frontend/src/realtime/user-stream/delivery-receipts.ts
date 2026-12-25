import { chatRelayHttp } from '@nano/product-contracts/im-chat-http';
import { authFetch } from "../../features/auth/auth-fetch";
import { useAuthStore } from "../../features/auth/auth-store";

type DeliveryQueue = { viewer: string; pending: Set<string> };
let delivery: DeliveryQueue | undefined;

async function flushDelivery(queue: DeliveryQueue) {
  const unsubscribe = useAuthStore.subscribe(state => {
    if (delivery === queue && state.user?.id !== queue.viewer) delivery = undefined;
  });
  let delay = 1000;
  try {
    while (delivery === queue && queue.pending.size) {
      const ids = [...queue.pending].slice(0, 100);
      const op = chatRelayHttp.receipts.request({body:{message_ids:ids}});
      const started = Date.now();
      const response = await authFetch(op.path,op.init).then(async res => {
        if (res.ok) op.decode(await res.json());
        return res;
      }).catch(() => undefined);
      if (response && (response.ok || (response.status >= 400 && response.status < 500 && ![401, 408, 429].includes(response.status)))) {
        // The first confirmation goes out immediately. Keep its IDs in the queue
        // for a short burst so fast loopback responses do not split every frame.
        const remaining = 100 - (Date.now() - started);
        if (response.ok && remaining > 0 && ids.length < 100 && document.visibilityState === "visible") {
          await new Promise(resolve => setTimeout(resolve, remaining));
        }
        for (const id of ids) queue.pending.delete(id);
        delay = 1000;
      } else if (delivery === queue) {
        await new Promise(resolve => setTimeout(resolve, delay));
        delay = Math.min(delay * 2, 30_000);
      }
    }
  } finally {
    unsubscribe();
    if (delivery === queue) delivery = undefined;
  }
}

function enqueueDeliveryIds(viewer: string, ids: string[]) {
  if (!ids.length) return;
  if (delivery?.viewer === viewer) {
    for (const id of ids) delivery.pending.add(id);
  } else {
    delivery = { viewer, pending: new Set(ids) };
    void flushDelivery(delivery);
  }
}

/** Confirm actual receipt after an authenticated client has decoded message content. */
export function confirmMessageDelivery(messages: { id?: unknown; sender_user_id?: unknown; receipts_requested?: unknown }[]) {
  const viewer = useAuthStore.getState().user?.id;
  if (!viewer) return;
  const ids = messages.flatMap(message => message.receipts_requested === true && message.sender_user_id !== viewer
    && typeof message.id === "string" && message.id.length > 0 && !message.id.includes(":relay:") ? [message.id] : []);
  enqueueDeliveryIds(viewer, ids);
}

/** Confirm delivery for message IDs explicitly reported as pending by /im/v1/sync. */
export function confirmMessageDeliveryIds(ids: readonly string[] | undefined) {
  const viewer = useAuthStore.getState().user?.id;
  if (!viewer || !ids?.length) return;
  const valid = ids.filter((id): id is string => typeof id === "string" && id.length > 0 && !id.includes(":relay:"));
  enqueueDeliveryIds(viewer, valid);
}
