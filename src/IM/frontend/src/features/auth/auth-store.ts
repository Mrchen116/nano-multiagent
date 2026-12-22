import { getDesktopBootContext, getDesktopStorageKey, updateDesktopBootContext } from "../../desktop/desktop-context";
import { isLanStorageKey } from "../../desktop/lan-address";
import { create } from "zustand";
import type { AuthUser, BrowserSession } from '@nano/product-contracts/im-identity-http';
import { forgetAllOriginChatListCaches, forgetChatListCache } from "../chat/chat-list-cache";
import { clearCachedProfile, peekCachedProfileUserId, saveCachedProfile } from "./cached-profile";

const COMPOSER_DRAFT_STORAGE_PREFIX = "crewden:composer-drafts::";
const ANNOTATION_DRAFT_STORAGE_PREFIX = "crewden:annotation-drafts:v2::";
const LEGACY_ANNOTATION_DRAFT_KEY = "crewden:annotation-drafts:v1";

/** Clear persisted composer and annotation draft keys directly to avoid coupling auth-store to chat modules. */
function clearPersistedComposerDraftKeys(userId?: string): void {
  if (typeof window === "undefined") return;
  const desktopPrefix = getDesktopStorageKey();
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      const toRemove: string[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (!key) continue;
        if (key === LEGACY_ANNOTATION_DRAFT_KEY) {
          toRemove.push(key);
          continue;
        }
        if (key.startsWith(COMPOSER_DRAFT_STORAGE_PREFIX)) {
          // A failed login in another workspace shares this Desktop origin.
          const scopedOwnerKey = key.slice(COMPOSER_DRAFT_STORAGE_PREFIX.length).split("::")[0];
          if (desktopPrefix && isLanStorageKey(scopedOwnerKey) &&
              !key.startsWith(`${COMPOSER_DRAFT_STORAGE_PREFIX}${desktopPrefix}::`)) continue;
          if (!userId || key.endsWith(`::${userId}`)) {
            toRemove.push(key);
          }
          continue;
        }
        const scopedAnnPrefix = desktopPrefix ? `${desktopPrefix}::${ANNOTATION_DRAFT_STORAGE_PREFIX}` : ANNOTATION_DRAFT_STORAGE_PREFIX;
        if (key.startsWith(scopedAnnPrefix) && (!userId || key.endsWith(`::${userId}`))) {
          toRemove.push(key);
        }
      }
      toRemove.forEach((key) => storage.removeItem(key));
    } catch {
      // Ignore storage access errors in restricted browser sandboxes.
    }
  }
}

export type { AuthUser, BrowserSession } from '@nano/product-contracts/im-identity-http';

export type AuthSessionMode = "unknown" | "offline_cached" | "online" | "signed_out";

export const AUTH_STORAGE_KEY = "im_auth_v1";

function discardLegacyStoredAuth(): void {
  try {
    if (typeof window !== "undefined") window.localStorage.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Restricted browser storage cannot hold legacy credentials either.
  }
}

discardLegacyStoredAuth();

/** Only active members may enter the team data plane. */
export function accountEnabled(user: AuthUser | null | undefined): boolean {
  return !!user && user.membership_status === "active";
}

/** Check whether an active member can manage the team. */
export function isTeamAdmin(user: AuthUser | null | undefined): boolean {
  return accountEnabled(user) && (user?.team_role === "owner" || user?.team_role === "admin");
}

interface AuthClearOptions {
  preservePersistence?: boolean;
}

interface AuthState {
  accessToken: string | null;
  user: AuthUser | null;
  hydrated: boolean;
  hydrationError: boolean;
  sessionMode: AuthSessionMode;
  preservingWorkspace?: boolean;
  offlineRecovering: boolean;
  offlineRetryAt: number | null;
  revision: number;
  verifiedAt: number | null;
  isAuthenticated(): boolean;
  setSession(session: BrowserSession, serverVerified?: boolean): void;
  setTokens(tokens: { access_token: string }): void;
  replaceUser(user: AuthUser): boolean;
  clear(options?: AuthClearOptions): void;
  hydrate(): Promise<void>;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  accessToken: null,
  user: null,
  hydrated: false,
  hydrationError: false,
  sessionMode: "unknown",
  offlineRecovering: false,
  offlineRetryAt: null,
  revision: 0,
  verifiedAt: null,
  isAuthenticated() { return Boolean(get().accessToken && get().user); },
  setSession(session, serverVerified = false) {
    // The host only returns this identifier after binding the active workspace.
    if (session.lan_im_id && getDesktopBootContext()?.workspaceMode === "remote") {
      updateDesktopBootContext({storageKey: `lan://${session.lan_im_id}`});
    }
    if (accountEnabled(session.user)) {
      saveCachedProfile(session.user);
    } else {
      clearCachedProfile();
      void forgetChatListCache(session.user.id);
    }
    set({
      accessToken: session.access_token,
      user: session.user,
      hydrated: true,
      hydrationError: false,
      sessionMode: "online",
      preservingWorkspace: false,
      offlineRecovering: false,
      offlineRetryAt: null,
      revision: get().revision + 1,
      verifiedAt: serverVerified ? Date.now() : null,
    });
  },
  setTokens(tokens) {
    if (get().user) {
      set({
        accessToken: tokens.access_token,
        sessionMode: "online",
        offlineRecovering: false,
        offlineRetryAt: null,
      });
    }
  },
  replaceUser(user) {
    if (get().user?.id !== user.id || !get().accessToken) return false;
    if (accountEnabled(user)) {
      saveCachedProfile(user);
    } else {
      clearCachedProfile();
      void forgetChatListCache(user.id);
    }
    set({ user });
    return true;
  },
  clear(options) {
    discardLegacyStoredAuth();
    if (!options?.preservePersistence) {
      const previousUserId = get().user?.id ?? peekCachedProfileUserId();
      clearCachedProfile();
      if (previousUserId) {
        void forgetChatListCache(previousUserId);
        clearPersistedComposerDraftKeys(previousUserId);
      } else {
        void forgetAllOriginChatListCaches();
        clearPersistedComposerDraftKeys();
      }
    }
    set({
      accessToken: null,
      user: null,
      hydrated: true,
      hydrationError: false,
      sessionMode: "signed_out",
      preservingWorkspace: options?.preservePersistence,
      offlineRecovering: false,
      offlineRetryAt: null,
      revision: get().revision + 1,
      verifiedAt: null,
    });
  },
  async hydrate() {
    // Old script-readable credentials are deliberately discarded, never exchanged.
    discardLegacyStoredAuth();
    if (get().sessionMode === "offline_cached") {
      const { retryOfflineSessionNow } = await import("./auth-session");
      retryOfflineSessionNow();
      return;
    }
    const revision = get().revision;
    if (!get().hydrated && get().hydrationError) {
      set({ hydrationError: false });
    }
    try {
      const { restoreSession } = await import("./auth-session");
      await restoreSession();
      if (get().revision === revision && !get().hydrated && !get().hydrationError) {
        set({ hydrationError: true });
      }
    } catch {
      if (get().revision === revision && !get().hydrated) {
        set({ hydrationError: true });
      }
    }
  }
}));
