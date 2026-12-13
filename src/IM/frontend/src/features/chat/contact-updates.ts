import type { ContactDelta } from "@nano/product-contracts/im-chat-http";
import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { Contact, listPeople } from "./contacts-api";
import type { Conversation } from "./chat-types";
import { useAuthStore } from "../auth/auth-store";

const profileQueries = [
  ["chat","conversations"], ["chat","conversation-detail"], ["chat","messages"], ["chat","thread"],
  ["company","members"], ["task-graphs"], ["personal-agent"],
] as const;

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
  let account: string | undefined;
  const pending = new Set<readonly string[]>();
  const cancel = () => { clearTimeout(timer); previews = false; pending.clear(); };
  function apply(change?: ContactDelta | Profile) {
    const owner = useAuthStore.getState().user?.id;
    if (!owner) return;
    if (owner !== account) { cancel(); account = owner; }
    const contacts = ["contacts", owner];
    const people = ["people-directory", owner];
    // Profiles have a narrower self-preview policy than contacts. Never rebuild them from deltas.
    const profiles = ["person-profile", owner];
    for (const q of client.getQueryCache().findAll({queryKey:profiles})) q.reset();
    for (const q of client.getQueryCache().findAll({queryKey:contacts})) {
      const items = q.state.data;
      // A partial first page must never become the whole directory. Obsolete
      // fetches cannot overwrite an event received after their snapshot.
      if (!change || q.queryKey[2] === "search" || !Array.isArray(items)) {
        q.reset();
        continue;
      }
      if (q.state.fetchStatus !== "idle") void q.cancel({revert:true});
      client.setQueryData(q.queryKey, update(items, change, q.queryKey[2]));
    }
    for (const q of client.getQueryCache().findAll({queryKey:people})) {
      if (!change || !q.state.data) {
        q.reset();
        continue;
      }
      // Keep the loaded page count and scroll position. Re-read the same range
      // for ordering/search after immediately dropping revoked people and agents.
      if (q.state.fetchStatus !== "idle") void q.cancel({revert:true});
      if ("removed_user_ids" in change && change.removed_user_ids.length) {
        const removed = new Set(change.removed_user_ids);
        client.setQueryData<InfiniteData<Awaited<ReturnType<typeof listPeople>>>>(q.queryKey, data => data && ({
          ...data,
          pages: data.pages.map(page => ({...page, items: page.items
            .filter(row => !removed.has(row.person.user_id))
            .map(row => ({...row, agents: row.agents.filter(agent => !removed.has(agent.user_id))}))})),
        }));
      }
    }

    // Already formatted previews carry no IDs. Hide invalidated names before re-reading.
    const list = ["chat", "conversations"];
    const chats = client.getQueryData<Conversation[]>(list);
    if (chats?.some(c => c.last_message_preview?.includes("@"))) {
      previews = true;
      void client.cancelQueries({queryKey:list, exact:true});
      client.setQueryData(list, chats.map(c => c.last_message_preview?.includes("@") ? {...c,last_message_preview:null} : c));
    }
    if (change && "user_id" in change) {
      for (const key of profileQueries) {
        pending.add(key);
        void client.invalidateQueries({queryKey:key, refetchType:"none"});
      }
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (useAuthStore.getState().user?.id !== owner) return;
      void client.refetchQueries({queryKey:contacts, type:"active", predicate:q => q.state.data === undefined});
      void client.invalidateQueries({queryKey:people});
      void client.invalidateQueries({queryKey:profiles});
      if (previews) pending.add(profileQueries[0]);
      for (const key of pending) void client.invalidateQueries({queryKey:key});
      pending.clear();
      previews = false;
    }, 250);
  }
  return {apply, cancel};
}
