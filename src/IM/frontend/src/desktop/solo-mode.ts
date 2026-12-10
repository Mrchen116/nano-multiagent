import { create } from "zustand";
import { useAuthStore } from "../features/auth/auth-store";
import { isDesktopSoloMode } from "./desktop-context";

export const AUTH_CONFIG_QUERY_KEY = ["auth", "config"] as const;

interface SoloHostingOverrideState {
  ownerId: string | null;
  teamHostingEnabled: boolean | null;
  setTeamHostingEnabled(ownerId: string | null, enabled: boolean): void;
}

export const useSoloHostingStore = create<SoloHostingOverrideState>((set) => ({
  ownerId: null,
  teamHostingEnabled: null,
  setTeamHostingEnabled(ownerId, enabled) {
    set({ ownerId, teamHostingEnabled: enabled });
  },
}));

/** Derive orthogonal Solo workspace role predicates without requiring a QueryClientProvider in isolated leaf components. */
export function useSoloWorkspaceState() {
  const user = useAuthStore((s) => s.user);
  const overrideOwnerId = useSoloHostingStore((s) => s.ownerId);
  const overrideEnabled = useSoloHostingStore((s) => s.teamHostingEnabled);
  const hostDesktop = isDesktopSoloMode();

  // Only the unique passwordless Solo Owner (on host Desktop or paired phone) sees host multi-device & team-invite controls.
  const isSoloOwnerSession = Boolean(user?.is_solo_owner || hostDesktop);
  const activeOverride =
    overrideOwnerId && user?.id === overrideOwnerId ? overrideEnabled : null;
  const teamHostingEnabled = Boolean(
    activeOverride ?? user?.membership_status === "active",
  );
  // Pure single-person Solo UI pruning applies only to the Solo Owner before team hosting is enabled.
  const isSoloPersonalOnly = isSoloOwnerSession && !teamHostingEnabled;

  return {
    isSoloInstance: isSoloOwnerSession,
    isSoloHostDesktop: hostDesktop,
    isSoloOwnerSession,
    teamHostingEnabled,
    isSoloPersonalOnly,
  };
}
