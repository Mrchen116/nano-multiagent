import type { DesktopHistoryEntry } from "@nano/product-contracts/desktop-http";
import type { ReadingItem } from "../reading-timeline";
import type { Message } from "../chat-types";

/** Maximum interval between consecutive messages from the same sender to collapse repeated headers/avatars. */
export const MESSAGE_GROUP_WINDOW_MS = 5 * 60 * 1000;

function isSameLocalDay(aMs: number, bMs: number): boolean {
  const da = new Date(aMs);
  const db = new Date(bMs);
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

export type GroupableMessage =
  | { kind: "live"; message: Message }
  | { kind: "history"; message: DesktopHistoryEntry };

/**
 * Determine whether `curr` continues the immediately preceding sender burst (Slack / Raft style).
 *
 * Consecutive non-system messages from the same sender (matching principal + delegation/PA context)
 * on the same local day within `MESSAGE_GROUP_WINDOW_MS` and without an intervening time divider
 * collapse their repeated avatar and sender header in both Thread and Main Chat timelines.
 */
export function shouldGroupWithPreviousMessage(
  prev: GroupableMessage | null | undefined,
  curr: GroupableMessage,
  hasTimeDivider: boolean,
): boolean {
  if (!prev || hasTimeDivider) return false;
  if (prev.kind !== curr.kind) return false;

  const prevMs = Date.parse(prev.message.created_at ?? "");
  const currMs = Date.parse(curr.message.created_at ?? "");
  if (!Number.isFinite(prevMs) || !Number.isFinite(currMs)) return false;
  const delta = currMs - prevMs;
  if (delta < 0 || delta > MESSAGE_GROUP_WINDOW_MS) return false;
  if (!isSameLocalDay(prevMs, currMs)) return false;

  if (prev.kind === "history" && curr.kind === "history") {
    if ((prev.message.sender_type as string | undefined) === "system" || (curr.message.sender_type as string | undefined) === "system") {
      return false;
    }
    if (prev.message.sender_type !== curr.message.sender_type) return false;
    if (prev.message.author !== curr.message.author) return false;
    if (prev.message.sender_user_id && curr.message.sender_user_id) {
      return prev.message.sender_user_id === curr.message.sender_user_id;
    }
    return true;
  }

  const a = prev.message as Message;
  const b = curr.message as Message;
  if (a.sender_type === "system" || b.sender_type === "system") return false;
  if (a.system_notice || b.system_notice) return false;
  if (a.sender.type !== b.sender.type) return false;
  if (a.sender.id !== b.sender.id) return false;
  if (a.sender_user_id !== b.sender_user_id) return false;
  // External shadow senders (e.g. Feishu group members) share the owner's shadow user_id
  // while carrying distinct avatar_id / display_name identities — never merge them.
  if ((a.sender.avatar_id ?? null) !== (b.sender.avatar_id ?? null)) return false;
  if ((a.sender.display_name ?? null) !== (b.sender.display_name ?? null)) return false;
  if ((a.pa_agent_id ?? null) !== (b.pa_agent_id ?? null)) return false;
  if ((a.delegation?.agent_id ?? null) !== (b.delegation?.agent_id ?? null)) return false;
  return true;
}

/** Keep retained desktop text and live messages in distinct sender groups. */
export function groupReadingRow(previous: ReadingItem | undefined, row: Exclude<ReadingItem, {type:"agent_config_changed"}>, divider: boolean) {
  if (!previous || previous.type === "agent_config_changed") return false;
  return shouldGroupWithPreviousMessage(
    previous.type === "text" ? {kind:"history", message:previous.message} : {kind:"live", message:previous.message},
    row.type === "text" ? {kind:"history", message:row.message} : {kind:"live", message:row.message},
    divider,
  );
}
