import type { DesktopHistoryEntry } from "@nano/product-contracts/desktop-http";
import type { TimelineItem } from "./chat-types";

export type ReadingItem = TimelineItem | {type:"text"; message:DesktopHistoryEntry};

/** Merge retained text without changing authoritative page order or separating a boundary from its message. */
export function readingTimeline(online: TimelineItem[], retained: DesktopHistoryEntry[] | undefined, root: string | null): ReadingItem[] {
  if (!retained?.length) return online;
  const ids = new Set(online.flatMap(item => item.type === "message" ? [item.message.id] : []));
  const local = retained.filter(row => row.root_id === root && !ids.has(row.id));
  if (!local.length) return online;
  const rows: ReadingItem[] = [];
  let next = 0;
  let start = 0;
  for (const [index,item] of online.entries()) {
    if (item.type !== "message") continue;
    while (next < local.length && local[next].created_at < item.message.created_at) {
      rows.push({type:"text", message:local[next++]});
    }
    rows.push(...online.slice(start,index+1));
    start = index+1;
  }
  rows.push(...online.slice(start));
  for (; next < local.length; next++) rows.push({type:"text", message:local[next]});
  return rows;
}
