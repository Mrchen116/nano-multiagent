import { Outlet, useLocation } from "react-router-dom";

import { useIsMobile } from "../../hooks/use-is-mobile";
import { isSettingsCenterPath, SettingsCenterNav } from "./settings-center-nav";

/**
 * Wrap unified Settings Center routes with grouped secondary navigation while leaving
 * top-level Agents routes (`/settings/agents*`, `/settings/nodes/:nodeId/agents/new`)
 * and mobile subpages full-width.
 */
export function SettingsPageShell() {
  const { pathname } = useLocation();
  const isMobile = useIsMobile();

  if (!isSettingsCenterPath(pathname)) {
    return <Outlet />;
  }

  return (
    <div
      className={isMobile ? "im-settings-center is-mobile" : "im-settings-center"}
      data-testid={isMobile ? "settings-center-mobile-shell" : "settings-center-shell"}
    >
      {!isMobile && <SettingsCenterNav key="settings-center-nav" />}
      <div key="settings-center-body" className="im-settings-center-body">
        <Outlet />
      </div>
    </div>
  );
}
