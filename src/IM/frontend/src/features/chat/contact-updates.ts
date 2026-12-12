import type { ContactDelta } from "@nano/product-contracts/im-chat-http";
import type { QueryClient } from "@tanstack/react-query";
import type { Contact } from "./contacts-api";
import type { Conversation } from "./chat-types";
import { useAuthStore } from "../auth/auth-store";

type Profile = { user_id: string; display_name?: string; avatar_version?: string | null };

function update(items: Contact[], change: ContactDelta | Profile, key: unknown) {
  if ("user_id" in change) {
    // Profile notices can also come from a shared conversation. They do not grant directory access.
    return items.map(c => c.user_id === change.user_id ? {...c, ...change}
      : c.owner_user_id === change.user_id && change.display_name !== undefined
        ? {...c, owner_display_name: change.display_name} : c);
  }
  const rows = new Map(items.map(row => [row.user_id, row]));
  for (const id of change.removed_user_ids) rows.delete(id);
  for (const row of change.upserts) {
    if (key === "agents" && row.kind !== "agent" || key === "humans" && row.kind !== "human") continue;
    rows.set(row.user_id, row);
  }
  return [...rows.values()].sort((a, b) => a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0);
}

/** Apply permission changes synchronously and coalesce only the reads that cannot be patched. */
export function contactUpdates(client: QueryClient) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let previews = false;
  const cancel = () => { clearTimeout(timer); previews = false; };
  function apply(change?: ContactDelta | Profile) {
    const owner = useAuthStore.getState().user?.id;
    if (!owner) return;
    const contacts = ["contacts", owner];
    const people = ["people-directory", owner];
    for (const q of client.getQueryCache().findAll({queryKey:contacts})) {
      const items = q.state.data;
      // A partial first page must never become the whole directory. Obsolete
      // fetches cannot overwrite an event received after their snapshot.
      if (!change || q.queryKey[2] === "search" || !Array.isArray(items)) {
        q.reset();
        continue;
      }
      if (q.state.fetchStatus !== "idle") void q.cancel({silent:true});
      client.setQueryData(q.queryKey, update(items, change, q.queryKey[2]));
    }
    for (const q of client.getQueryCache().findAll({queryKey:people})) q.reset();

    // Already formatted previews carry no IDs. Hide invalidated names before re-reading.
    const list = ["chat", "conversations"];
    const chats = client.getQueryData<Conversation[]>(list);
    if (chats?.some(c => c.last_message_preview?.includes("@"))) {
      previews = true;
      void client.cancelQueries({queryKey:list, exact:true});
      client.setQueryData(list, chats.map(c => c.last_message_preview?.includes("@") ? {...c,last_message_preview:null} : c));
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (useAuthStore.getState().user?.id !== owner) return;
      for (const key of [contacts, people]) {
        void client.refetchQueries({queryKey:key, type:"active", predicate:q => q.state.data === undefined});
      }
      if (previews) void client.invalidateQueries({queryKey:list, exact:true});
      previews = false;
    }, 250);
  }
  return {apply, cancel};
}
