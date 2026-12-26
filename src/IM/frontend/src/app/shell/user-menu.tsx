import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "react-router-dom";

import { getCurrentLanguage, useTranslation } from "../../i18n";
import { isDesktopClient, isDesktopSoloAvailable } from "../../desktop/desktop-context";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import { setDesktopUserMenuOpen } from "../../desktop/use-desktop-updater";
import { isTeamAdmin, useAuthStore } from "../../features/auth/auth-store";
import { Avatar } from "../../features/chat/components/avatar";
import { createNodesQuery } from "../../features/settings/agents/agent-create-queries";
import { isSettingsCenterPath } from "../../features/settings/settings-center-nav";
import { UserMenuIcon } from "./user-menu-icons";

/** Slim avatar popover beside desktop navigation: Nodes, Settings, Team (admins), Switch team (Desktop), and Sign out. */
export function UserMenu() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const hasAccessToken = useAuthStore((s) => Boolean(s.accessToken));
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [switchDialogOpen, setSwitchDialogOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const lang = getCurrentLanguage();
  const desktopMode = isDesktopClient();
  const { isSoloHostDesktop, isSoloPersonalOnly } = useSoloWorkspaceState();
  const soloAvailable = isDesktopSoloAvailable();
  const inSettingsCenter = isSettingsCenterPath(pathname);

  const nodesQuery = useQuery({
    ...createNodesQuery,
    enabled: Boolean(user && hasAccessToken && open),
  });
  const ownedNodes = (nodesQuery.data ?? []).filter((n) =>
    user?.owned_node_ids?.includes(n.node_id),
  );
  const onlineNodeCount = ownedNodes.filter((n) => n.status === "online").length;

  useEffect(() => {
    setDesktopUserMenuOpen(open);
    return () => setDesktopUserMenuOpen(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!user) return null;
  const name = user.display_name || user.username;
  const avatar = <Avatar id={user.id} size={36} />;
  const close = () => setOpen(false);
  const showTeamManagement = Boolean(
    !isSoloPersonalOnly && user.membership_status === "active" && isTeamAdmin(user),
  );

  return (
    <div ref={containerRef} className="im-user-menu">
      <button
        ref={triggerRef}
        type="button"
        aria-label={name}
        title={name}
        aria-haspopup="menu"
        aria-expanded={open}
        data-settings-active={inSettingsCenter ? "true" : undefined}
        onClick={() => setOpen((previous) => !previous)}
        className={`im-user-menu-trigger${inSettingsCenter ? " is-settings-active" : ""}`}
      >
        <span className="im-user-menu-trigger-avatar-wrap">{avatar}</span>
      </button>
      {open && (
        <div role="menu" aria-label={name} className="im-user-menu-popover">
          <div className="im-user-menu-identity" role="none">
            {avatar}
            <div>
              <strong>{name}</strong>
              <span>{user.team?.name || `@${user.username}`}</span>
            </div>
          </div>
          <Link
            role="menuitem"
            to="/settings/nodes"
            onClick={close}
            className="im-user-menu-item"
            data-testid="user-menu-nodes"
          >
            <UserMenuIcon kind="nodes" />
            <span>{t("shell.userMenu.nodes")}</span>
            {!nodesQuery.isPending && !nodesQuery.isError && onlineNodeCount > 0 && (
              <small data-testid="user-menu-nodes-online">
                {`${onlineNodeCount} ${t("common.online")}`}
              </small>
            )}
            <span aria-hidden>›</span>
          </Link>
          <Link
            role="menuitem"
            to="/settings/account"
            onClick={close}
            className="im-user-menu-item"
            data-testid="user-menu-settings"
          >
            <UserMenuIcon kind="settings" />
            <span>{t("shell.userMenu.settings")}</span>
            <span aria-hidden>›</span>
          </Link>
          {showTeamManagement && (
            <Link
              role="menuitem"
              to="/settings/company"
              onClick={close}
              className="im-user-menu-item"
              data-testid="user-menu-team-management"
            >
              <UserMenuIcon kind="members" />
              <span>{t("shell.userMenu.teamManagement")}</span>
              <span aria-hidden>›</span>
            </Link>
          )}
          {desktopMode && (
            <button
              role="menuitem"
              type="button"
              data-testid={
                isSoloHostDesktop ? "user-menu-connect-team" : "user-menu-switch-workspace"
              }
              onClick={() => {
                close();
                setSwitchDialogOpen(true);
              }}
              className="im-user-menu-item"
            >
              <UserMenuIcon kind="switch" />
              <span>
                {isSoloHostDesktop
                  ? lang === "zh"
                    ? "加入团队"
                    : "Join a team"
                  : soloAvailable
                    ? lang === "zh"
                      ? "切换团队"
                      : "Switch crew"
                    : lang === "zh"
                      ? "切换团队"
                      : "Switch team"}
              </span>
              <span aria-hidden>›</span>
            </button>
          )}
          {!desktopMode && (
            <Link
              role="menuitem"
              to="/about#download"
              onClick={close}
              className="im-user-menu-item"
            >
              <UserMenuIcon kind="download" />
              <span>{t("shell.userMenu.downloadApps")}</span>
              <span aria-hidden>›</span>
            </Link>
          )}
          {!isSoloHostDesktop && (
            <div className="im-user-menu-section" role="none">
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  // Let dirty forms confirm navigation before LoginPage clears the session.
                  navigate("/login", { replace: true, state: { signOut: true } });
                }}
                className="im-user-menu-item im-user-menu-signout"
              >
                <UserMenuIcon kind="logout" />
                <span>{t("shell.userMenu.signOut")}</span>
              </button>
            </div>
          )}
        </div>
      )}
      <DesktopWorkspaceSwitchDialog
        open={switchDialogOpen}
        onClose={() => setSwitchDialogOpen(false)}
      />
    </div>
  );
}
