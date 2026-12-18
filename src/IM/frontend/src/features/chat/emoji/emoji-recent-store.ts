import { useSyncExternalStore } from "react";
import { desktopScopedKey } from "../../../desktop/desktop-context";

export interface RecentEmojiEntry {
  kind: "inline" | "sticker";
  id: string;
}

const MAX_RECENT_INLINE = 8;
const MAX_RECENT_STICKER = 6;
const EMPTY_ENTRIES: readonly RecentEmojiEntry[] = [];

const listeners = new Set<() => void>();
const cache = new Map<string, { raw: string | null; parsed: readonly RecentEmojiEntry[] }>();

function storageKey(userId: string | null | undefined): string {
  return desktopScopedKey(`im-default-emoji-recent:${userId || "anon"}`);
}

function readRaw(key: string): string | null {
  if (typeof window === "undefined" || typeof window.localStorage?.getItem !== "function") {
    return null;
  }
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function parseEntries(raw: string | null): readonly RecentEmojiEntry[] {
  if (!raw) return EMPTY_ENTRIES;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return EMPTY_ENTRIES;
    const valid: RecentEmojiEntry[] = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        (item.kind === "inline" || item.kind === "sticker") &&
        typeof item.id === "string" &&
        item.id.length > 0
      ) {
        valid.push({ kind: item.kind, id: item.id });
      }
    }
    return valid;
  } catch {
    return EMPTY_ENTRIES;
  }
}

function getSnapshot(userId: string | null | undefined): readonly RecentEmojiEntry[] {
  const key = storageKey(userId);
  const raw = readRaw(key);
  const existing = cache.get(key);
  if (existing && existing.raw === raw) return existing.parsed;
  const parsed = parseEntries(raw);
  cache.set(key, { raw, parsed });
  return parsed;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Record an inline emoji or sticker selection at the head of the user's recent list. */
export function recordRecentEmoji(
  userId: string | null | undefined,
  entry: RecentEmojiEntry,
): void {
  const key = storageKey(userId);
  const current = getSnapshot(userId);
  const filtered = current.filter((item) => !(item.kind === entry.kind && item.id === entry.id));
  const nextAll = [entry, ...filtered];
  let inlineCount = 0;
  let stickerCount = 0;
  const bounded: RecentEmojiEntry[] = [];
  for (const item of nextAll) {
    if (item.kind === "inline") {
      if (inlineCount >= MAX_RECENT_INLINE) continue;
      inlineCount += 1;
      bounded.push(item);
    } else {
      if (stickerCount >= MAX_RECENT_STICKER) continue;
      stickerCount += 1;
      bounded.push(item);
    }
  }
  const raw = JSON.stringify(bounded);
  cache.set(key, { raw, parsed: bounded });
  if (typeof window !== "undefined" && typeof window.localStorage?.setItem === "function") {
    try {
      window.localStorage.setItem(key, raw);
    } catch {
      // Ignore storage quota or private-mode errors.
    }
  }
  for (const listener of listeners) listener();
}

/** Subscribe to account-scoped recent emoji & sticker selections. */
export function useRecentEmojis(userId: string | null | undefined): readonly RecentEmojiEntry[] {
  return useSyncExternalStore(
    subscribe,
    () => getSnapshot(userId),
    () => EMPTY_ENTRIES,
  );
}
