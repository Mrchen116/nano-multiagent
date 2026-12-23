import { getDesktopBootContext } from "../../desktop/desktop-context";

/**
 * Per-conversation Slot 3 companion state ("Thread OR Conversation Tasks").
 *
 * Follows the unified desktop workspace scope rule:
 *   - Window chrome (list collapse & manually dragged pane widths) follows the window.
 *   - Conversation context (Thread, Conversation Tasks, Side Workspace tabs) follows each
 *     conversation independently — never leaking Tasks into another conversation and never
 *     losing an unclosed Thread when switching away and returning.
 */

export type ConversationCompanionState =
  | { kind: "none" }
  | { kind: "thread"; threadRootId: string }
  | { kind: "tasks" };

interface StoredCompanionEntry {
  kind: "thread" | "tasks";
  threadRootId?: string;
  updatedAt: number;
}

const STORAGE_PREFIX = "crewden:conversation-companion:v1:";
const MAX_STORED_CONVERSATIONS = 60;

function storageKey(userId: string): string {
  const desktopKey = getDesktopBootContext()?.storageKey ?? "";
  return desktopKey ? `${STORAGE_PREFIX}${userId}:${desktopKey}` : `${STORAGE_PREFIX}${userId}`;
}

export const NONE_COMPANION: ConversationCompanionState = { kind: "none" };

/** Read account- and desktop-workspace-isolated per-conversation companion states (Thread or Tasks). */
export function loadConversationCompanions(
  userId: string | null | undefined,
): Record<string, ConversationCompanionState> {
  if (!userId || typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(storageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, StoredCompanionEntry>;
    if (!parsed || typeof parsed !== "object") return {};
    const result: Record<string, ConversationCompanionState> = {};
    for (const [convId, entry] of Object.entries(parsed)) {
      if (!convId || !entry || typeof entry !== "object") continue;
      if (entry.kind === "tasks") {
        result[convId] = { kind: "tasks" };
      } else if (entry.kind === "thread" && typeof entry.threadRootId === "string" && entry.threadRootId.trim()) {
        result[convId] = { kind: "thread", threadRootId: entry.threadRootId };
      }
    }
    return result;
  } catch {
    return {};
  }
}

/** Persist account-isolated per-conversation companion states with true LRU cap. */
export function saveConversationCompanions(
  userId: string | null | undefined,
  map: Record<string, ConversationCompanionState>,
  touchedConversationId?: string,
): void {
  if (!userId || typeof window === "undefined") return;
  try {
    const now = Date.now();
    const existingRaw = window.localStorage.getItem(storageKey(userId));
    let existingEntries: Record<string, StoredCompanionEntry> = {};
    if (existingRaw) {
      try {
        const prev = JSON.parse(existingRaw) as Record<string, StoredCompanionEntry>;
        if (prev && typeof prev === "object") existingEntries = prev;
      } catch {
        existingEntries = {};
      }
    }

    const entries: Array<[string, StoredCompanionEntry]> = [];
    for (const [convId, state] of Object.entries(map)) {
      if (!convId || !state || state.kind === "none") continue;
      const prevEntry = existingEntries[convId];
      const changed =
        !prevEntry ||
        prevEntry.kind !== state.kind ||
        (state.kind === "thread" && prevEntry.threadRootId !== state.threadRootId);
      const updatedAt =
        convId === touchedConversationId || changed || typeof prevEntry?.updatedAt !== "number"
          ? now
          : prevEntry.updatedAt;
      if (state.kind === "tasks") {
        entries.push([convId, { kind: "tasks", updatedAt }]);
      } else if (state.kind === "thread" && state.threadRootId.trim()) {
        entries.push([convId, { kind: "thread", threadRootId: state.threadRootId, updatedAt }]);
      }
    }

    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    const trimmed = Object.fromEntries(entries.slice(0, MAX_STORED_CONVERSATIONS));
    window.localStorage.setItem(storageKey(userId), JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota/private-mode errors without interrupting UI interaction.
  }
}

export function getConversationCompanion(
  map: Record<string, ConversationCompanionState>,
  conversationId: string | null | undefined,
): ConversationCompanionState {
  if (!conversationId) return NONE_COMPANION;
  return map[conversationId] ?? NONE_COMPANION;
}

export function setConversationCompanion(
  map: Record<string, ConversationCompanionState>,
  conversationId: string,
  next: ConversationCompanionState,
): Record<string, ConversationCompanionState> {
  if (!conversationId) return map;
  const current = map[conversationId] ?? NONE_COMPANION;
  if (
    current.kind === next.kind &&
    (current.kind !== "thread" || (next.kind === "thread" && current.threadRootId === next.threadRootId))
  ) {
    return map;
  }
  const copy = { ...map };
  if (next.kind === "none") {
    delete copy[conversationId];
  } else {
    copy[conversationId] = next;
  }
  return copy;
}
