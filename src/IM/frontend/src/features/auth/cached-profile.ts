import { identityUser, type AuthUser } from "@nano/product-contracts/im-identity-http";
import { desktopScopedKey, getDesktopBootContext } from "../../desktop/desktop-context";
import { forgetAllOriginChatListCaches } from "../chat/chat-list-cache";

export const CACHED_PROFILE_STORAGE_KEY = "im_cached_profile_v1";

function isProfileEnabled(user: AuthUser | null | undefined): boolean {
  return !!user && (user.account_status === "active" || !!user.personal_space_enabled || user.membership_status === "active");
}

function storageKey(): string {
  return desktopScopedKey(CACHED_PROFILE_STORAGE_KEY);
}

function projectSafeUser(raw: unknown): AuthUser | null {
  const parsed = identityUser.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/** Persist a token-free, schema-projected user profile snapshot for offline shell boot. */
export function saveCachedProfile(user: AuthUser): void {
  const safeUser = projectSafeUser(user);
  if (!safeUser || !isProfileEnabled(safeUser)) {
    clearCachedProfile();
    return;
  }
  try {
    if (typeof window !== "undefined") {
      window.localStorage.setItem(storageKey(), JSON.stringify(safeUser));
    }
  } catch {
    // Restricted browser storage degrades cleanly to memory-only sessions.
  }
}

/** Remove the current origin's persisted non-sensitive profile snapshot. */
export function clearCachedProfile(): void {
  try {
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(storageKey());
    }
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

function readStoredProfile(): AuthUser | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(storageKey());
    if (!raw) return null;
    const parsed = projectSafeUser(JSON.parse(raw));
    if (!parsed || !isProfileEnabled(parsed)) {
      clearCachedProfile();
      return null;
    }
    return parsed;
  } catch {
    clearCachedProfile();
    return null;
  }
}

/** Read the user id stored in the current origin's cached profile without mutating storage. */
export function peekCachedProfileUserId(): string | null {
  try {
    if (typeof window === "undefined") return null;
    const raw = window.localStorage.getItem(storageKey());
    if (!raw) return null;
    const parsed = projectSafeUser(JSON.parse(raw));
    return parsed?.id ?? null;
  } catch {
    return null;
  }
}

/** Resolve the authoritative offline boot profile snapshot for Web or Crewden Desktop.
 *
 * When a newer Desktop host explicitly reports `hasStoredSession === false`, any leftover
 * WebView profile and origin chat snapshots are purged immediately so background daemon
 * session revocations cannot leave stale offline UI behind.
 */
export function readBootCachedProfile(): AuthUser | null {
  const boot = getDesktopBootContext();
  if (boot && boot.hasStoredSession === false) {
    clearCachedProfile();
    void forgetAllOriginChatListCaches();
    return null;
  }
  if (boot && boot.hasStoredSession === true && boot.cachedUser) {
    const safeBootUser = projectSafeUser(boot.cachedUser);
    if (safeBootUser && isProfileEnabled(safeBootUser)) {
      saveCachedProfile(safeBootUser);
      return safeBootUser;
    }
    clearCachedProfile();
    return null;
  }
  return readStoredProfile();
}
