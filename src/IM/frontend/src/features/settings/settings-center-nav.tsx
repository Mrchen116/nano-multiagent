import { NavLink } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { UserMenuIcon } from "../../app/shell/user-menu-icons";
import { isDesktopClient } from "../../desktop/desktop-context";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { getCurrentLanguage, useTranslation } from "../../i18n";
import { isTeamAdmin, useAuthStore } from "../auth/auth-store";
import { useUsageConsent } from "../usage/usage-consent";
import { createNodesQuery } from "./agents/agent-create-queries";
import "./settings-center.css";

const SETTINGS_CENTER_EXACT_PATHS = new Set([
  "/settings/account",
  "/settings/general",
  "/settings/nodes",
  "/settings/models",
  "/settings/remote-access",
  "/settings/company",
  "/settings/policies",
  "/settings/usage",
]);

/** Return true when `pathname` belongs to the unified Settings Center (excluding top-level Agents routes). */
export function isSettingsCenterPath(pathname: string): boolean {
  const normalized = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  return SETTINGS_CENTER_EXACT_PATHS.has(normalized);
}

/** Grouped secondary navigation for the unified Settings Center (`>= 1024px` left sidebar, `768–1023px` top bar). */
export function SettingsCenterNav() {
  const { t } = useTranslation();
  const zh = getCurrentLanguage().startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const user = useAuthStore((s) => s.user);
  const hasAccessToken = useAuthStore((s) => Boolean(s.accessToken));
  const desktopMode = isDesktopClient();
  const { isSoloOwnerSession, isSoloPersonalOnly } = useSoloWorkspaceState();

  const activeMember = user?.membership_status === "active";
  const showTeamGroup = Boolean(activeMember && !isSoloPersonalOnly && isTeamAdmin(user));
  const usageConsent = useUsageConsent(showTeamGroup);
  const showUsageSummary = Boolean(showTeamGroup && usageConsent.query.data?.summary_available === true);

  const nodesQuery = useQuery({
    ...createNodesQuery,
    enabled: Boolean(user && hasAccessToken),
  });
  const ownedNodes = (nodesQuery.data ?? []).filter((n) =>
    user?.owned_node_ids?.includes(n.node_id),
  );
  const onlineCount = ownedNodes.filter((n) => n.status === "online").length;

  const linkClass = ({ isActive }: { isActive: boolean }) =>
    `im-settings-nav-item${isActive ? " is-active" : ""}`;

  return (
    <nav
      className="im-settings-center-nav"
      aria-label={t("settings.center.ariaLabel")}
      data-testid="settings-center-nav"
    >
      <h2 className="im-settings-center-title">{t("settings.center.title")}</h2>

      <div className="im-settings-nav-group" role="group" aria-label={t("settings.center.personalGroup")}>
        <span className="im-settings-nav-group-label">{t("settings.center.personalGroup")}</span>
        <NavLink to="/settings/account" className={linkClass} data-testid="settings-nav-account">
          <UserMenuIcon kind="account" />
          <span>{t("settings.center.account")}</span>
        </NavLink>
        <NavLink to="/settings/general" className={linkClass} data-testid="settings-nav-general">
          <UserMenuIcon kind="language" />
          <span>{desktopMode ? t("settings.center.generalDesktop") : t("settings.center.generalWeb")}</span>
        </NavLink>
        <NavLink to="/settings/nodes" end className={linkClass} data-testid="settings-nav-nodes">
          <UserMenuIcon kind="nodes" />
          <span>{t("settings.center.nodes")}</span>
          {!nodesQuery.isPending && !nodesQuery.isError && (
            <span
              className={`im-settings-nav-pill ${onlineCount > 0 ? "online" : "muted"}`}
              data-testid="settings-nav-nodes-pill"
            >
              {onlineCount > 0
                ? `${onlineCount} ${t("common.online")}`
                : text("未连接", "Offline")}
            </span>
          )}
        </NavLink>
        <NavLink to="/settings/models" className={linkClass} data-testid="settings-nav-models">
          <UserMenuIcon kind="models" />
          <span>{t("settings.center.models")}</span>
        </NavLink>
        {isSoloOwnerSession && (
          <NavLink to="/settings/remote-access" className={linkClass} data-testid="settings-nav-remote">
            <UserMenuIcon kind="share" />
            <span>{t("settings.center.remoteAccess")}</span>
          </NavLink>
        )}
      </div>

      {showTeamGroup && (
        <div
          className="im-settings-nav-group"
          role="group"
          aria-label={t("settings.center.teamGroup")}
          data-testid="settings-nav-team-group"
        >
          <span className="im-settings-nav-group-label">{t("settings.center.teamGroup")}</span>
          <NavLink to="/settings/company" className={linkClass} data-testid="settings-nav-company">
            <UserMenuIcon kind="members" />
            <span>{t("settings.center.company")}</span>
          </NavLink>
          <NavLink to="/settings/policies" className={linkClass} data-testid="settings-nav-policies">
            <UserMenuIcon kind="policies" />
            <span>{t("settings.center.storage")}</span>
          </NavLink>
          {showUsageSummary && (
            <NavLink to="/settings/usage" className={linkClass} data-testid="settings-nav-usage">
              <UserMenuIcon kind="activity" />
              <span>{t("settings.center.usage")}</span>
            </NavLink>
          )}
        </div>
      )}
    </nav>
  );
}
