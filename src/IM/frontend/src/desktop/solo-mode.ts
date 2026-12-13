import { useAuthStore } from "../features/auth/auth-store";
import { useAuthConfig } from "../features/auth/use-auth-config";
import { isDesktopSoloMode } from "./desktop-context";

export const AUTH_CONFIG_QUERY_KEY = ["auth", "config"] as const;

/** Project the shared team state into host controls and single-member navigation. */
export function useSoloWorkspaceState() {
  const user = useAuthStore((s) => s.user);
  const hostDesktop = isDesktopSoloMode();
  const online = useAuthStore(s => s.sessionMode === "online");
  const { config } = useAuthConfig(!hostDesktop && online);
  const isSoloInstance = hostDesktop || config?.solo_mode === true;
  const isSoloOwnerSession = isSoloInstance && user?.team_role === "owner";
  const team = user?.team;
  const isSoloPersonalOnly = Boolean(isSoloInstance && team && team.active_member_count === 1
    && !team.invite_enabled && !team.public_application_enabled && team.pending_request_count === 0);

  return {
    isSoloInstance,
    isSoloHostDesktop: hostDesktop,
    isSoloOwnerSession,
    teamHostingEnabled: Boolean(team && (team.invite_enabled || team.active_member_count > 1)),
    isSoloPersonalOnly,
  };
}
