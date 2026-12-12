import { createContext, useContext, useMemo, type ReactNode } from "react";
import type { Contact } from "../contacts-api";

const Directory = createContext<ReadonlyMap<string, string>>(new Map());

/** Index only this viewer's existing directory. Displaying a name grants no membership. */
export function MentionDirectory({ viewer, contacts, children }: {
  viewer: { id: string; display_name: string } | null;
  contacts?: readonly Pick<Contact, "user_id" | "display_name">[];
  children: ReactNode;
}) {
  const names = useMemo(() => {
    const map = new Map<string, string>();
    if (viewer) {
      for (const contact of contacts ?? []) map.set(contact.user_id, contact.display_name);
      map.set(viewer.id, viewer.display_name);
    }
    return map;
  }, [contacts, viewer]);
  return <Directory.Provider value={names}>{children}</Directory.Provider>;
}

/** Return a read-only fallback for display, never a picker or notification audience. */
export function useMentionDirectory() {
  return useContext(Directory);
}
