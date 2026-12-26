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

  if (isMobile || !isSettingsCenterPath(pathname)) {
    return <Outlet />;
  }

  return (
    <div className="im-settings-center" data-testid="settings-center-shell">
      <SettingsCenterNav />
      <div className="im-settings-center-body">
        <Outlet />
      </div>
    </div>
  );
}
