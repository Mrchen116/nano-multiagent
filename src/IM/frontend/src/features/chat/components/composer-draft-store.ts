import { isVideoAttachment } from "@nano/product-contracts/im-media-http";
import { useCallback, useSyncExternalStore } from "react";
import { randomUuid } from "../../../random-uuid";
import { desktopScopedKey, getDesktopBootContext, getDesktopStorageKey } from "../../../desktop/desktop-context";
import { isLanStorageKey } from "../../../desktop/lan-address";
import type { Attachment } from "../chat-types";
import { serializeDraftEmojisToText, type DraftEmoji } from "../emoji/composer-emoji";
import { forgetSendAttempts } from "./send-attempt-store";

export interface ComposerCleanupHooks {
  onReset?: () => void;
  onForgetConversation?: (userId: string, conversationId: string) => void;
  onForgetUser?: (userId: string) => void;
}

const cleanupHooks = new Set<ComposerCleanupHooks>();

/** Register cleanup callbacks invoked when composer stores reset or revoke a conversation/account. */
export function registerComposerCleanupHooks(hooks: ComposerCleanupHooks): () => void {
  cleanupHooks.add(hooks);
  return () => {
    cleanupHooks.delete(hooks);
  };
}

export type ComposerDraftMention = {
  label: string;
  type: "agent" | "user";
  target_id: string;
  start?: number;
  end?: number;
};

export type ComposerDraftTaskLink = {
  label: string;
  title?: string;
  url: string;
  start: number;
  end: number;
};

export type ComposerDraftEmoji = DraftEmoji;

export type ComposerUpload = {
  id: string;
  file: File;
  status: "queued" | "uploading" | "ready" | "failed";
  attachment?: Attachment;
  code?: string;
  retryAt?: number;
};

export type ComposerArtifactQuote = {
  label: string;
  excerpt?: string;
  messageId?: string;
  sourceConversationId?: string;
  attachmentUrl?: string;
};

export type ComposerSnapshot = {
  revision?: string;
  replyTo?: import("../chat-types").ReplyReference;
  artifactQuote?: ComposerArtifactQuote;
  draft: string;
  draftMentions: ComposerDraftMention[];
  draftTaskLinks?: ComposerDraftTaskLink[];
  draftEmojis?: ComposerDraftEmoji[];
  pending: Attachment[];
  uploads?: ComposerUpload[];
  slashDismissed: boolean;
};

export const EMPTY_COMPOSER_SNAPSHOT: ComposerSnapshot = {
  draft: "",
  draftMentions: [],
  draftTaskLinks: [],
  draftEmojis: [],
  pending: [],
  uploads: [],
  slashDismissed: false
};

export function cloneComposerSnapshot(live: ComposerSnapshot): ComposerSnapshot {
  return {
    revision: live.revision,
    replyTo: live.replyTo,
    artifactQuote: live.artifactQuote ? { ...live.artifactQuote } : undefined,
    draft: live.draft,
    draftMentions: [...live.draftMentions],
    draftTaskLinks: [...(live.draftTaskLinks ?? [])],
    draftEmojis: [...(live.draftEmojis ?? [])],
    pending: [...live.pending],
    uploads: [...(live.uploads ?? [])],
    slashDismissed: live.slashDismissed
  };
}

const DESKTOP_DRAFT_STORAGE_PREFIX = "crewden:composer-drafts::";

const stores = new Map<string, Map<string, ComposerSnapshot>>();
const readingStores = new Map<string, Map<string, { anchorId: string; offset: number; latestId: string; latestAt: number }>>();
type DraftStore = Map<string, ComposerSnapshot>;
const sendingIds = new WeakMap<DraftStore, Set<string>>();
const revokedConversations = new WeakMap<Map<string, ComposerSnapshot>, Set<string>>();
const listeners = new WeakMap<Map<string, ComposerSnapshot>, Set<(conversationId: string) => void>>();
const storeVersions = new WeakMap<Map<string, ComposerSnapshot>, number>();
const owners = new WeakMap<Map<string, ComposerSnapshot>, string>();
const sessionStorageKeys = new WeakMap<Map<string, ComposerSnapshot>, string>();
const localStorageKeys = new WeakMap<Map<string, ComposerSnapshot>, string>();
const dirtyScopes = new WeakMap<DraftStore, Set<string>>();
const clearedPrefixes = new WeakMap<DraftStore, Set<string>>();
let storageSyncRegistered = false;

type PersistedComposerEntry = Omit<ComposerSnapshot, "uploads">;

function markScopeDirty(store: DraftStore, scopeKey: string): void {
  let set = dirtyScopes.get(store);
  if (!set) {
    set = new Set();
    dirtyScopes.set(store, set);
  }
  set.add(scopeKey);
}

function markPrefixCleared(store: DraftStore, prefix: string): void {
  let set = clearedPrefixes.get(store);
  if (!set) {
    set = new Set();
    clearedPrefixes.set(store, set);
  }
  set.add(prefix);
}

function hasPersistedContent(snap: ComposerSnapshot): boolean {
  return (
    snap.draft.length > 0 ||
    snap.draftMentions.length > 0 ||
    (snap.draftTaskLinks?.length ?? 0) > 0 ||
    (snap.draftEmojis?.length ?? 0) > 0 ||
    Boolean(snap.replyTo) ||
    Boolean(snap.artifactQuote) ||
    snap.pending.length > 0
  );
}

function toPersistedEntry(snap: ComposerSnapshot): PersistedComposerEntry {
  return {
    revision: snap.revision,
    replyTo: snap.replyTo,
    artifactQuote: snap.artifactQuote,
    draft: snap.draft,
    draftMentions: snap.draftMentions,
    draftTaskLinks: snap.draftTaskLinks ?? [],
    ...(snap.draftEmojis && snap.draftEmojis.length > 0 ? { draftEmojis: snap.draftEmojis } : {}),
    pending: snap.pending,
    slashDismissed: snap.slashDismissed,
  };
}

function snapshotEqualsPersisted(
  existing: ComposerSnapshot | undefined,
  incoming: PersistedComposerEntry | undefined,
): boolean {
  if (!existing && !incoming) return true;
  if (!existing || !incoming) return false;
  return (
    existing.draft === incoming.draft &&
    existing.slashDismissed === Boolean(incoming.slashDismissed) &&
    existing.replyTo?.message_id === incoming.replyTo?.message_id &&
    (existing.replyTo?.quoted_text ?? "") === (incoming.replyTo?.quoted_text ?? "") &&
    JSON.stringify(existing.artifactQuote ?? null) === JSON.stringify(incoming.artifactQuote ?? null) &&
    JSON.stringify(existing.draftMentions) === JSON.stringify(incoming.draftMentions ?? []) &&
    JSON.stringify(existing.draftTaskLinks ?? []) === JSON.stringify(incoming.draftTaskLinks ?? []) &&
    JSON.stringify(existing.draftEmojis ?? []) === JSON.stringify(incoming.draftEmojis ?? []) &&
    JSON.stringify(existing.pending) === JSON.stringify(incoming.pending ?? [])
  );
}

function readPersistedMap(storage: Storage, storageKey: string): Record<string, PersistedComposerEntry> {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, PersistedComposerEntry>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed;
  } catch {
    return {};
  }
}

function syncStoreFromExternalStorage(store: DraftStore, incomingRaw: string | null): void {
  let parsed: Record<string, PersistedComposerEntry> = {};
  if (incomingRaw) {
    try {
      const candidate = JSON.parse(incomingRaw) as Record<string, PersistedComposerEntry>;
      if (candidate && typeof candidate === "object" && !Array.isArray(candidate)) {
        parsed = candidate;
      }
    } catch {
      parsed = {};
    }
  }
  const allKeys = new Set<string>([...store.keys(), ...Object.keys(parsed)]);
  const changedKeys: string[] = [];
  for (const cid of allKeys) {
    const existing = store.get(cid);
    const entry = parsed[cid];
    const validEntry = entry && typeof entry.draft === "string" ? entry : undefined;
    const nextPending = validEntry && Array.isArray(validEntry.pending) ? validEntry.pending : [];
    const nextPendingUrls = new Set(nextPending.map((item) => item.url));
    const preservedUploads = existing?.uploads
      ? existing.uploads.filter(
          (u) => u.status !== "ready" || Boolean(u.attachment?.url && nextPendingUrls.has(u.attachment.url)),
        )
      : [];
    const uploadsChanged = Boolean(existing?.uploads && preservedUploads.length !== existing.uploads.length);
    if (snapshotEqualsPersisted(existing, validEntry) && !uploadsChanged) continue;
    if (validEntry) {
      store.set(cid, {
        revision: validEntry.revision,
        replyTo: validEntry.replyTo,
        artifactQuote: validEntry.artifactQuote,
        draft: validEntry.draft,
        draftMentions: Array.isArray(validEntry.draftMentions) ? validEntry.draftMentions : [],
        draftTaskLinks: Array.isArray(validEntry.draftTaskLinks) ? validEntry.draftTaskLinks : [],
        draftEmojis: Array.isArray(validEntry.draftEmojis) ? validEntry.draftEmojis : [],
        pending: nextPending,
        uploads: preservedUploads,
        slashDismissed: Boolean(validEntry.slashDismissed),
      });
      changedKeys.push(cid);
    } else if (preservedUploads.length > 0) {
      store.set(cid, {
        ...EMPTY_COMPOSER_SNAPSHOT,
        uploads: preservedUploads,
      });
      changedKeys.push(cid);
    } else if (store.delete(cid)) {
      changedKeys.push(cid);
    }
  }
  if (changedKeys.length > 0) {
    bumpStoreVersion(store);
    const storeListeners = listeners.get(store);
    if (storeListeners) {
      for (const cid of changedKeys) {
        storeListeners.forEach((listener) => listener(cid));
      }
    }
  }
}

function ensureWebStorageSyncListener(): void {
  if (storageSyncRegistered || typeof window === "undefined") return;
  storageSyncRegistered = true;
  window.addEventListener("storage", (event: StorageEvent) => {
    if (event.storageArea && event.storageArea !== window.localStorage) return;
    for (const store of stores.values()) {
      const localKey = localStorageKeys.get(store);
      if (!localKey) continue;
      if (event.key === null) {
        syncStoreFromExternalStorage(store, null);
      } else if (event.key === localKey) {
        syncStoreFromExternalStorage(store, event.newValue);
      }
    }
  });
}

function isLanDraftStorageKey(fullKey: string): boolean {
  if (!fullKey.startsWith(DESKTOP_DRAFT_STORAGE_PREFIX)) return false;
  return isLanStorageKey(fullKey.slice(DESKTOP_DRAFT_STORAGE_PREFIX.length).split("::")[0]);
}

function desktopSessionStorageKeyFor(rawOwner: string): string | null {
  const boot = getDesktopBootContext();
  if (!boot || typeof window === "undefined") return null;
  if (isLanStorageKey(boot.storageKey)) return `${DESKTOP_DRAFT_STORAGE_PREFIX}${boot.storageKey}::${rawOwner}`;
  return `${DESKTOP_DRAFT_STORAGE_PREFIX}${boot.imOrigin}::${boot.contextEpoch}::${rawOwner}`;
}

function webLocalStorageKeyFor(userId: string | null): string | null {
  if (!userId || getDesktopBootContext() || typeof window === "undefined") return null;
  return `${DESKTOP_DRAFT_STORAGE_PREFIX}${window.location.origin}::${userId}`;
}

function bumpStoreVersion(store: DraftStore): void {
  storeVersions.set(store, (storeVersions.get(store) ?? 0) + 1);
}

function pruneStaleDesktopDraftKeys(activeOrigin: string, activeEpoch: number): void {
  if (typeof window === "undefined") return;
  try {
    const validPrefix = `${DESKTOP_DRAFT_STORAGE_PREFIX}${activeOrigin}::${activeEpoch}::`;
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const k = window.sessionStorage.key(i);
      if (k && k.startsWith(DESKTOP_DRAFT_STORAGE_PREFIX) && !isLanDraftStorageKey(k) && !k.startsWith(validPrefix)) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // Ignore storage access errors in restricted sandboxes.
  }
}

/** Clear all persisted Desktop composer drafts from `sessionStorage` on sign-out or session revocation. */
export function clearDesktopComposerDraftStorage(userId?: string): void {
  if (typeof window === "undefined") return;
  try {
    const desktopKey = getDesktopStorageKey();
    const toRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const k = window.sessionStorage.key(i);
      if (!k || !k.startsWith(DESKTOP_DRAFT_STORAGE_PREFIX)) continue;
      if (desktopKey && isLanDraftStorageKey(k) &&
          !k.startsWith(`${DESKTOP_DRAFT_STORAGE_PREFIX}${desktopKey}::`)) continue;
      if (!userId || k.endsWith(`::${userId}`)) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => window.sessionStorage.removeItem(k));
  } catch {
    // Ignore storage access errors.
  }
}

/** Clear persisted Web browser composer drafts from `localStorage` on sign-out, account switch, or revocation. */
export function clearWebComposerDraftStorage(userId?: string): void {
  if (typeof window === "undefined") return;
  try {
    const toRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(DESKTOP_DRAFT_STORAGE_PREFIX)) continue;
      if (!userId || k.endsWith(`::${userId}`)) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => window.localStorage.removeItem(k));
  } catch {
    // Ignore storage access errors in restricted sandboxes.
  }
}

function hydrateStoreFromStorage(
  storage: Storage,
  storageKey: string,
  store: Map<string, ComposerSnapshot>,
): void {
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, PersistedComposerEntry>;
    if (!parsed || typeof parsed !== "object") return;
    for (const [cid, entry] of Object.entries(parsed)) {
      if (!entry || typeof entry.draft !== "string") continue;
      store.set(cid, {
        revision: entry.revision,
        replyTo: entry.replyTo,
        artifactQuote:
          entry.artifactQuote &&
          typeof entry.artifactQuote === "object" &&
          typeof entry.artifactQuote.label === "string"
            ? entry.artifactQuote
            : undefined,
        draft: entry.draft,
        draftMentions: Array.isArray(entry.draftMentions) ? entry.draftMentions : [],
        draftTaskLinks: Array.isArray(entry.draftTaskLinks) ? entry.draftTaskLinks : [],
        draftEmojis: Array.isArray(entry.draftEmojis) ? entry.draftEmojis : [],
        pending: Array.isArray(entry.pending) ? entry.pending : [],
        uploads: [],
        slashDismissed: Boolean(entry.slashDismissed),
      });
    }
  } catch {
    // Ignore malformed storage entries.
  }
}

function persistStoreToStorage(
  storage: Storage,
  storageKey: string,
  store: Map<string, ComposerSnapshot>,
  mergeIncremental = false,
): void {
  try {
    if (!mergeIncremental) {
      const serialized: Record<string, PersistedComposerEntry> = {};
      let count = 0;
      for (const [cid, snap] of store.entries()) {
        if (!hasPersistedContent(snap)) continue;
        serialized[cid] = toPersistedEntry(snap);
        count += 1;
      }
      if (count === 0) {
        storage.removeItem(storageKey);
      } else {
        storage.setItem(storageKey, JSON.stringify(serialized));
      }
      return;
    }

    const merged = readPersistedMap(storage, storageKey);
    const dirty = dirtyScopes.get(store);
    const prefixes = clearedPrefixes.get(store);
    const hasIncrementalOps = Boolean((dirty && dirty.size > 0) || (prefixes && prefixes.size > 0));

    if (hasIncrementalOps) {
      if (prefixes) {
        for (const prefix of prefixes) {
          for (const key of Object.keys(merged)) {
            if (key.startsWith(prefix)) delete merged[key];
          }
        }
        prefixes.clear();
      }
      if (dirty) {
        for (const cid of dirty) {
          const snap = store.get(cid);
          if (snap && hasPersistedContent(snap)) {
            merged[cid] = toPersistedEntry(snap);
          } else {
            delete merged[cid];
          }
        }
        dirty.clear();
      }
    } else {
      for (const [cid, snap] of store.entries()) {
        if (hasPersistedContent(snap)) {
          merged[cid] = toPersistedEntry(snap);
        }
      }
    }

    if (Object.keys(merged).length === 0) {
      storage.removeItem(storageKey);
    } else {
      storage.setItem(storageKey, JSON.stringify(merged));
    }
  } catch {
    // Ignore quota errors.
  }
}

/** Flush the current Desktop (`sessionStorage`) or Web (`localStorage`) draft store. */
export function persistDesktopComposerDrafts(store: Map<string, ComposerSnapshot>): void {
  if (typeof window === "undefined") return;
  const sessionKey = sessionStorageKeys.get(store);
  if (sessionKey) {
    persistStoreToStorage(window.sessionStorage, sessionKey, store, false);
  }
  const localKey = localStorageKeys.get(store);
  if (localKey) {
    persistStoreToStorage(window.localStorage, localKey, store, true);
  }
}

export function readingPositionStoreFor(
  userId: string | null,
): Map<string, { anchorId: string; offset: number; latestId: string; latestAt: number }> {
  const key = userId ?? "anon";
  let store = readingStores.get(key);
  if (!store) {
    store = new Map();
    readingStores.set(key, store);
  }
  return store;
}

export function composerStoreFor(userId: string | null): Map<string, ComposerSnapshot> {
  const rawOwner = userId ?? "anon";
  const boot = getDesktopBootContext();
  const key = boot ? `${desktopScopedKey(rawOwner)}::${boot.contextEpoch}` : desktopScopedKey(rawOwner);
  let store = stores.get(key);
  if (!store) {
    store = new Map();
    stores.set(key, store);
    owners.set(store, rawOwner);
    if (boot) {
      pruneStaleDesktopDraftKeys(boot.imOrigin, boot.contextEpoch);
      const storageKey = desktopSessionStorageKeyFor(rawOwner);
      if (storageKey) {
        sessionStorageKeys.set(store, storageKey);
        hydrateStoreFromStorage(window.sessionStorage, storageKey, store);
      }
    } else {
      const localKey = webLocalStorageKeyFor(userId);
      if (localKey) {
        localStorageKeys.set(store, localKey);
        hydrateStoreFromStorage(window.localStorage, localKey, store);
        ensureWebStorageSyncListener();
      }
    }
    storeVersions.set(store, 0);
  }
  return store;
}

export function writeComposerSnapshot(
  store: Map<string, ComposerSnapshot>,
  conversationId: string,
  snapshot: ComposerSnapshot,
  membershipId = conversationId
): void {
  const revoked = revokedConversations.get(store);
  if (revoked?.has(membershipId) || revoked?.has(conversationId)) return;
  store.set(conversationId, cloneComposerSnapshot(snapshot));
  markScopeDirty(store, conversationId);
  bumpStoreVersion(store);
  persistDesktopComposerDrafts(store);
  listeners.get(store)?.forEach((listener) => listener(conversationId));
}

/** Only edits to the message or its attachment cards change a main-chat send identity. */
export function editComposerDraft(store: DraftStore, id: string, patch: Partial<ComposerSnapshot>, membershipId = id): void {
  const current = store.get(id) ?? EMPTY_COMPOSER_SNAPSHOT;
  const next = { ...current, ...patch };
  const uploads = current.uploads ?? [];
  const changed = current.draft !== next.draft
    || current.replyTo?.message_id !== next.replyTo?.message_id
    || (current.replyTo?.quoted_text ?? "") !== (next.replyTo?.quoted_text ?? "")
    || JSON.stringify(current.artifactQuote ?? null) !== JSON.stringify(next.artifactQuote ?? null)
    || (patch.draftMentions && JSON.stringify(current.draftMentions) !== JSON.stringify(next.draftMentions))
    || (patch.draftTaskLinks && JSON.stringify(current.draftTaskLinks ?? []) !== JSON.stringify(next.draftTaskLinks ?? []))
    || (patch.draftEmojis && JSON.stringify(current.draftEmojis ?? []) !== JSON.stringify(next.draftEmojis ?? []))
    || (patch.pending && JSON.stringify(current.pending) !== JSON.stringify(next.pending))
    || (patch.uploads && (patch.uploads.length !== uploads.length || patch.uploads.some((item, i) => item.id !== uploads[i]?.id)));
  if (changed) next.revision = randomUuid();
  writeComposerSnapshot(store, id, next, membershipId);
}

export function subscribeComposerStore(
  store: Map<string, ComposerSnapshot>,
  listener: (conversationId: string) => void
): () => void {
  let set = listeners.get(store);
  if (!set) {
    set = new Set();
    listeners.set(store, set);
  }
  set.add(listener);
  return () => {
    set?.delete(listener);
  };
}

export function useComposerDraft(store: DraftStore, id: string, membershipId = id) {
  const subscribe = useCallback((notify: () => void) => subscribeComposerStore(store, changed => {
    if (changed === id || changed === membershipId) notify();
  }), [store, id, membershipId]);
  const readDraft = () => store.get(id) ?? EMPTY_COMPOSER_SNAPSHOT;
  const isSending = () => sendingIds.get(store)?.has(id) ?? false;
  function setSending(value: boolean) {
    const ids = sendingIds.get(store) ?? new Set<string>();
    if (value) ids.add(id);
    else ids.delete(id);
    sendingIds.set(store, ids);
    listeners.get(store)?.forEach(listener => listener(id));
  }
  const snapshot = useSyncExternalStore(subscribe, readDraft);
  const sending = useSyncExternalStore(subscribe, isSending);
  return { snapshot, readDraft, sending, isSending, setSending };
}

/**
 * Subscribe to main-conversation draft previews (`Map<conversationId, preview>`) for sidebar rows.
 * Excludes `thread/` scoped drafts, trims whitespace, and falls back to image/file labels for
 * attachment-only drafts.
 */
export function useComposerDraftPreviews(
  store: DraftStore,
  labels: { image: string; video?: string; file: string } = { image: "[图片]", video: "[视频]", file: "[文件]" },
): ReadonlyMap<string, string> {
  const subscribe = useCallback(
    (notify: () => void) => subscribeComposerStore(store, () => notify()),
    [store],
  );
  const version = useSyncExternalStore(subscribe, () => storeVersions.get(store) ?? 0);
  const map = new Map<string, string>();
  const videoLabel = labels.video ?? "[视频]";
  void version;
  for (const [key, snap] of store.entries()) {
    if (key.startsWith("thread/")) continue;
    const withEmojiTokens = serializeDraftEmojisToText(
      snap.draft,
      snap.draftEmojis ?? [],
      snap.draftTaskLinks ?? [],
    );
    const trimmed = withEmojiTokens.replace(/\u2003\u2060?/g, "").replace(/\u2060/g, "").trim();
    if (trimmed.length > 0) {
      map.set(key, trimmed.replace(/\s+/g, " "));
      continue;
    }
    const items: Array<{ name: string; contentType?: string | null }> = [
      ...snap.pending.map((att) => ({ name: att.file_name ?? att.url, contentType: att.content_type })),
      ...(snap.uploads ?? []).map((up) => ({ name: up.file.name, contentType: up.attachment?.content_type ?? up.file.type })),
    ];
    if (items.length > 0) {
      const hasImage = items.some((item) => item.contentType?.startsWith("image/"));
      const hasVideo = items.some((item) => isVideoAttachment(item.name, item.contentType));
      map.set(key, hasImage ? labels.image : hasVideo ? videoLabel : labels.file);
    }
  }
  return map;
}

/** 测试之间清掉会话草稿，避免固定 conversation id 把上一例的输入框带过来。 */
export function resetComposerStores(): void {
  stores.clear();
  readingStores.clear();
  clearDesktopComposerDraftStorage();
  clearWebComposerDraftStorage();
  cleanupHooks.forEach(hooks => hooks.onReset?.());
}

/**
 * Clear main and thread drafts for a read-only conversation (in memory and storage) without
 * marking the conversation as revoked, so regaining write permission allows editing again.
 */
export function clearComposerConversationDraft(
  store: Map<string, ComposerSnapshot>,
  conversationId: string,
): void {
  const threadPrefix = threadDraftKey(conversationId, "");
  const affectedKeys = new Set<string>();

  if (store.has(conversationId)) {
    store.delete(conversationId);
    affectedKeys.add(conversationId);
  }
  for (const key of [...store.keys()]) {
    if (key.startsWith(threadPrefix)) {
      store.delete(key);
      affectedKeys.add(key);
    }
  }

  let hasStoredKeys = false;
  if (typeof window !== "undefined") {
    const localKey = localStorageKeys.get(store);
    if (localKey) {
      const persisted = readPersistedMap(window.localStorage, localKey);
      if (conversationId in persisted) hasStoredKeys = true;
      for (const key of Object.keys(persisted)) {
        if (key.startsWith(threadPrefix)) hasStoredKeys = true;
      }
    }
    const sessionKey = sessionStorageKeys.get(store);
    if (sessionKey) {
      const persisted = readPersistedMap(window.sessionStorage, sessionKey);
      if (conversationId in persisted) hasStoredKeys = true;
      for (const key of Object.keys(persisted)) {
        if (key.startsWith(threadPrefix)) hasStoredKeys = true;
      }
    }
  }

  if (affectedKeys.size === 0 && !hasStoredKeys) return;

  markScopeDirty(store, conversationId);
  markPrefixCleared(store, threadPrefix);
  bumpStoreVersion(store);
  persistDesktopComposerDrafts(store);
  const storeListeners = listeners.get(store);
  if (storeListeners) {
    if (affectedKeys.size === 0) {
      storeListeners.forEach((listener) => listener(conversationId));
    } else {
      for (const key of affectedKeys) {
        storeListeners.forEach((listener) => listener(key));
      }
    }
  }
}

/** Reject late writes after this person loses the conversation. */
export function forgetComposerConversation(store: Map<string, ComposerSnapshot>, conversationId: string): void {
  const owner = owners.get(store);
  if (owner) {
    readingStores.get(owner)?.delete(conversationId);
    cleanupHooks.forEach(hooks => hooks.onForgetConversation?.(owner, conversationId));
    void forgetSendAttempts(owner,conversationId).catch(() => {});
  }
  const revoked = revokedConversations.get(store) ?? new Set<string>();
  revoked.add(conversationId);
  revokedConversations.set(store, revoked);
  store.delete(conversationId);
  const threadPrefix = threadDraftKey(conversationId, "");
  for (const key of store.keys()) if (key.startsWith(threadPrefix)) store.delete(key);
  markScopeDirty(store, conversationId);
  markPrefixCleared(store, threadPrefix);
  bumpStoreVersion(store);
  persistDesktopComposerDrafts(store);
  listeners.get(store)?.forEach(listener => listener(conversationId));
}

export function restoreComposerMembership(store: Map<string, ComposerSnapshot>, conversationIds: Iterable<string>): void {
  for (const id of conversationIds) revokedConversations.get(store)?.delete(id);
}

/** Remove server-backed and local drafts on sign-out without allowing late writes to resurrect them. */
export function forgetComposerUser(userId: string): void {
  cleanupHooks.forEach(hooks => hooks.onForgetUser?.(userId));
  void forgetSendAttempts(userId).catch(() => {});
  readingStores.delete(userId);
  clearDesktopComposerDraftStorage(userId);
  clearWebComposerDraftStorage(userId);
  const prefix = desktopScopedKey(userId);
  for (const [k, store] of [...stores.entries()]) {
    if (k === prefix || k.startsWith(`${prefix}::`)) {
      for (const id of store.keys()) forgetComposerConversation(store, id);
      stores.delete(k);
    }
  }
}

/** Topic drafts share the account store and membership lifetime with the parent chat. */
export function threadDraftKey(conversationId: string, rootId: string): string {
  return `thread/${encodeURIComponent(conversationId)}/${encodeURIComponent(rootId)}`;
}
