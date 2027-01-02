import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";

import { getDesktopNetworkProxy, type DesktopNetworkProxySnapshot } from "../../../desktop/desktop-api";
import { DesktopClientUpdateCard } from "../../../desktop/desktop-client-update-card";
import { isDesktopClient } from "../../../desktop/desktop-context";
import { openDesktopNetworkProxyDialog } from "../../../desktop/desktop-network-proxy-dialog";
import { useIsMobile } from "../../../hooks/use-is-mobile";
import { getCurrentLanguage, useTranslation } from "../../../i18n";
import { DesktopNotificationPreferencesCard } from "../account/desktop-notification-preferences";
import { DesktopSidebarPreferencesCard } from "../account/desktop-sidebar-preferences";
import { DisplayPreferencesCard } from "../account/display-preferences-card";
import "../settings-surfaces.css";
import "../settings-center.css";

function formatProxyRouteText(snapshot: DesktopNetworkProxySnapshot | undefined, zh: boolean): string {
  if (!snapshot) {
    return zh ? "跟随系统代理" : "Follow system proxy";
  }
  if (snapshot.auth_required) {
    return zh
      ? `代理需要认证（${snapshot.auth_required.proxy_url}）`
      : `Proxy authentication required (${snapshot.auth_required.proxy_url})`;
  }
  if (snapshot.effective.route === "system_proxy") {
    return zh
      ? `跟随系统代理（${snapshot.effective.display_url || "已启用"}）`
      : `System proxy (${snapshot.effective.display_url || "active"})`;
  }
  if (snapshot.effective.route === "manual_proxy") {
    return zh
      ? `手动代理（${snapshot.effective.display_url || snapshot.manual.url || "已启用"}）`
      : `Manual proxy (${snapshot.effective.display_url || snapshot.manual.url || "active"})`;
  }
  if (snapshot.mode === "system") {
    return zh ? "跟随系统代理（当前直连）" : "Follow system proxy (direct)";
  }
  return zh ? "直接连接" : "Direct connection";
}

/** Read-only summary of the machine-wide Desktop network proxy with a secondary trigger to open the unified modal. */
export function DesktopProxySummaryRow({
  testId = "desktop-proxy-summary-row",
  variant = "card",
}: {
  testId?: string;
  variant?: "row" | "card";
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const desktop = isDesktopClient();
  const proxyQuery = useQuery({
    queryKey: ["desktop", "network-proxy"],
    queryFn: () => getDesktopNetworkProxy(),
    enabled: desktop,
    staleTime: 10_000,
    retry: false,
  });

  if (!desktop) return null;

  const routeText = proxyQuery.isPending
    ? zh
      ? "正在读取当前路线…"
      : "Checking active route…"
    : proxyQuery.isError
      ? zh
        ? "暂无法读取当前路线"
        : "Unable to read active route"
      : formatProxyRouteText(proxyQuery.data, zh);

  if (variant === "row") {
    return (
      <div className="settings-row" data-testid={testId}>
        <div>
          <h3>{zh ? "当前路线" : "Active route"}</h3>
          <p data-testid={`${testId}-route`}>{routeText}</p>
        </div>
        <button
          type="button"
          className="im-btn im-btn-muted"
          data-testid={`${testId}-configure`}
          onClick={() => openDesktopNetworkProxyDialog()}
        >
          {zh ? "配置网络代理" : "Configure network proxy"}
        </button>
      </div>
    );
  }

  return (
    <div className="im-proxy-summary-route" data-testid={testId}>
      <div className="im-proxy-summary-route-info">
        <span className="im-proxy-summary-route-label">
          {zh ? "当前生效路线" : "Active route"}
        </span>
        <span className="im-proxy-summary-route-detail" data-testid={`${testId}-route`}>
          {routeText}
        </span>
      </div>
      <button
        type="button"
        className="im-btn im-btn-muted"
        data-testid={`${testId}-configure`}
        onClick={() => openDesktopNetworkProxyDialog()}
      >
        {zh ? "配置网络代理" : "Configure network proxy"}
      </button>
    </div>
  );
}

/** Unified General & Desktop (or General & Display on Web) preferences page. */
export function GeneralSettingsPage() {
  const { t } = useTranslation();
  const isMobile = useIsMobile();
  const desktopMode = isDesktopClient();
  const zh = getCurrentLanguage().startsWith("zh");

  return (
    <section className="settings-surface" data-testid="general-settings-page">
      <div className="settings-frame">
        {isMobile && (
          <Link className="settings-back" data-testid="general-page-back" to="/me">
            ‹ {t("me.title")}
          </Link>
        )}
        <header className="settings-heading">
          <h1>
            {desktopMode
              ? t("settings.general.desktopTitle")
              : t("settings.general.webTitle")}
          </h1>
          {desktopMode && <p>{t("settings.general.desktopSubtitle")}</p>}
        </header>

        <DisplayPreferencesCard hideHeader={!desktopMode} />

        {desktopMode && <DesktopNotificationPreferencesCard />}

        {desktopMode && (
          <section
            className="settings-card settings-section"
            data-testid="general-network-proxy-card"
          >
            <header>
              <h2>{zh ? "网络代理" : "Network proxy"}</h2>
              <p>
                {zh
                  ? "管理桌面端与本机节点的出站代理。"
                  : "Manage outbound proxy routing for Crewden Desktop and local nodes."}
              </p>
            </header>
            <div className="settings-section-content">
              <DesktopProxySummaryRow testId="general-proxy-summary" variant="row" />
            </div>
          </section>
        )}

        {desktopMode && <DesktopClientUpdateCard />}
        {desktopMode && <DesktopSidebarPreferencesCard />}
      </div>
    </section>
  );
}
