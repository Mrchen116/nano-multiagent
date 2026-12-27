import { useState } from "react";
import { Avatar } from "../chat/components/avatar";
import { Link, Navigate, useNavigate } from "react-router-dom";

import { UserMenuIcon } from "../../app/shell/user-menu-icons";
import { isDesktopClient, isDesktopSoloAvailable } from "../../desktop/desktop-context";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import { useIsMobile } from "../../hooks/use-is-mobile";
import { getCurrentLanguage, setLanguage, useTranslation, type Locale } from "../../i18n";
import { isTeamAdmin, useAuthStore } from "../auth/auth-store";
import { useUsageConsent } from "../usage/usage-consent";
import { useQuery } from "@tanstack/react-query";
import { isComputerOnline } from "../settings/nodes/node-display";
import { listNodes } from "../settings/im-settings-api";

const PAGE_BG = "bg-[oklch(0.95_0.005_240)]";
const CARD_BG = "bg-white";
const CARD_BORDER = "border-y border-[oklch(0.91_0.005_240)]";
const GROUP_TITLE = "px-[18px] pt-[14px] pb-[6px] text-[12px] font-semibold text-[oklch(0.50_0.01_240)]";
const ROW_BASE =
  "flex w-full items-center gap-[14px] px-[18px] py-[14px] min-h-[60px] text-left bg-transparent hover:bg-[oklch(0.96_0.005_240)] transition-colors";
const ROW_DIVIDER = "border-t border-[oklch(0.93_0.005_240)]";
const ICON_BASE = "flex w-[28px] h-[28px] shrink-0 items-center justify-center";
const LABEL = "flex-1 min-w-0 m-0 text-[15px] font-medium text-[oklch(0.14_0.01_240)]";
const SUBTITLE = "m-0 mt-[3px] text-[13px] text-[var(--im-text-muted)]";
const LABEL_DANGER = "flex-1 min-w-0 m-0 text-[15px] font-medium text-red-600 text-[oklch(0.50_0.15_25)]";
const CHEVRON = "shrink-0 text-[18px] font-light text-[oklch(0.70_0.01_240)]";

export function MePage() {
  const isMobile = useIsMobile();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const lang = getCurrentLanguage();
  const desktopMode = isDesktopClient();
  const { isSoloHostDesktop, isSoloOwnerSession, isSoloPersonalOnly } = useSoloWorkspaceState();
  const soloAvailable = isDesktopSoloAvailable();
  const [switchDialogOpen, setSwitchDialogOpen] = useState(false);

  const showTeamGroup = Boolean(
    !isSoloPersonalOnly && isTeamAdmin(user) && user?.membership_status === "active",
  );
  const usageConsent = useUsageConsent(isMobile && showTeamGroup);
  const showUsageSummary = Boolean(
    showTeamGroup && usageConsent.query.data?.summary_available === true,
  );

  const nodesQuery = useQuery({
    queryKey: ["settings", "nodes"],
    queryFn: ({ signal }) => listNodes(signal),
    enabled: isMobile,
    staleTime: 30_000,
  });
  const ownedNodes = (nodesQuery.data ?? []).filter((n) =>
    user?.owned_node_ids?.includes(n.node_id),
  );
  const onlineCount = ownedNodes.filter(isComputerOnline).length;

  // Desktop viewports have persistent primary navigation and UserMenu; never trap desktop users in the mobile hub.
  if (!isMobile) {
    return <Navigate to="/settings/account" replace />;
  }

  const handleSignOut = () => {
    navigate("/login", { replace: true, state: { signOut: true } });
  };

  const handleLanguageChange = (next: Locale) => {
    setLanguage(next);
  };

  const nodesSubtitle = nodesQuery.isError
    ? t("settings.nodes.loadFailed")
    : ownedNodes.length > 0
      ? t("computers.summary", {
          count: ownedNodes.length,
          total: ownedNodes.length,
          online: onlineCount,
        })
      : t("me.sections.nodesSubtitle");

  return (
    <section className={`im-me-page ${PAGE_BG} flex-1 overflow-y-auto pb-6`} data-testid="me-page">
      <header className="sr-only">
        <h1>{t("me.title")}</h1>
      </header>

      <Link
        to="/settings/account"
        className={`${CARD_BG} flex w-full items-center gap-4 px-[18px] pt-[26px] pb-[24px] border-b border-[oklch(0.91_0.005_240)]`}
        data-testid="me-identity-card"
      >
        <span data-testid="me-identity-avatar">
          <Avatar id={user?.id ?? ""} size={62} />
        </span>
        <div className="flex-1 min-w-0">
          <p className="m-0 text-[20px] font-extrabold tracking-tight text-[oklch(0.14_0.01_240)] truncate">
            {user?.display_name || user?.username || ""}
          </p>
          {isSoloOwnerSession ? (
            <p
              className="mt-[4px] text-[13px] text-[oklch(0.55_0.01_240)] truncate"
              data-testid="me-identity-username"
            >
              {user?.team?.name || (lang === "zh" ? "本机团队" : "Local crew")}
            </p>
          ) : user?.username ? (
            <p
              className="mt-[4px] text-[13px] text-[oklch(0.55_0.01_240)] truncate"
              data-testid="me-identity-username"
            >
              @{user.username}
            </p>
          ) : null}
        </div>
        <span className={CHEVRON} aria-hidden="true" data-testid="me-identity-chevron">›</span>
      </Link>

      {/* Personal & device group */}
      <p className={GROUP_TITLE}>{t("settings.center.personalGroup")}</p>
      <div className={`${CARD_BG} ${CARD_BORDER} rounded-none`} data-testid="me-group-personal">
        <div data-testid="me-card-account">
          <Link to="/settings/account" className={ROW_BASE} data-testid="me-row-account">
            <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="account" /></span>
            <div className="flex-1 min-w-0">
              <p className={LABEL}>{t("me.sections.account")}</p>
              <p data-testid="me-row-subtitle" className={SUBTITLE}>{t("me.sections.accountSubtitle")}</p>
            </div>
            <span className={CHEVRON} aria-hidden="true" data-testid="me-row-chevron">›</span>
          </Link>
        </div>
        <div className={ROW_DIVIDER} data-testid="me-card-general">
          <Link to="/settings/general" className={ROW_BASE} data-testid="me-row-general">
            <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="settings" /></span>
            <div className="flex-1 min-w-0">
              <p className={LABEL}>
                {desktopMode ? t("settings.center.generalDesktop") : t("settings.center.generalWeb")}
              </p>
              <p className={SUBTITLE}>{t("me.sections.generalSubtitle")}</p>
            </div>
            <span className={CHEVRON} aria-hidden="true">›</span>
          </Link>
        </div>
        <div className={ROW_DIVIDER} data-testid="me-card-nodes">
          <Link to="/settings/nodes" className={ROW_BASE} data-testid="me-row-nodes">
            <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="nodes" /></span>
            <div className="flex-1 min-w-0">
              <p className={LABEL}>{t("me.sections.nodes")}</p>
              <p data-testid="me-row-subtitle" className={SUBTITLE}>{nodesSubtitle}</p>
            </div>
            <span className={CHEVRON} aria-hidden="true" data-testid="me-row-chevron">›</span>
          </Link>
        </div>
        <div className={ROW_DIVIDER} data-testid="me-card-models">
          <Link to="/settings/models" className={ROW_BASE} data-testid="me-row-models">
            <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="models" /></span>
            <div className="flex-1 min-w-0">
              <p className={LABEL}>{t("me.sections.models")}</p>
              <p className={SUBTITLE}>{t("me.sections.modelsSubtitle")}</p>
            </div>
            <span className={CHEVRON} aria-hidden="true">›</span>
          </Link>
        </div>
        {isSoloOwnerSession && (
          <div className={ROW_DIVIDER} data-testid="me-card-remote-access">
            <Link to="/settings/remote-access" className={ROW_BASE} data-testid="me-row-remote-access">
              <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="share" /></span>
              <div className="flex-1 min-w-0">
                <p className={LABEL}>{t("settings.center.remoteAccess")}</p>
                <p className={SUBTITLE}>
                  {lang === "zh"
                    ? "手机扫码免密连接、添加节点或发邀请链接"
                    : "Connect a phone or node, or share a team invite link"}
                </p>
              </div>
              <span className={CHEVRON} aria-hidden="true">›</span>
            </Link>
          </div>
        )}
      </div>

      {/* Team management group (admins only) */}
      {showTeamGroup && (
        <>
          <p className={GROUP_TITLE}>{t("settings.center.teamGroup")}</p>
          <div className={`${CARD_BG} ${CARD_BORDER} rounded-none`} data-testid="me-group-team">
            <div data-testid="me-card-company">
              <Link to="/settings/company" className={ROW_BASE} data-testid="me-row-company">
                <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="members" /></span>
                <div className="flex-1 min-w-0">
                  <p className={LABEL}>{t("company.title")}</p>
                  <p className={SUBTITLE}>{t("me.sections.companySubtitle")}</p>
                </div>
                <span className={CHEVRON} aria-hidden="true">›</span>
              </Link>
            </div>
            <div className={ROW_DIVIDER} data-testid="me-card-policies">
              <Link to="/settings/policies" className={ROW_BASE} data-testid="me-row-policies">
                <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="policies" /></span>
                <div className="flex-1 min-w-0">
                  <p className={LABEL}>{t("me.sections.policies")}</p>
                  <p className={SUBTITLE}>{t("me.sections.policiesSubtitle")}</p>
                </div>
                <span className={CHEVRON} aria-hidden="true">›</span>
              </Link>
            </div>
            {showUsageSummary && (
              <div className={ROW_DIVIDER} data-testid="me-card-usage">
                <Link to="/settings/usage" className={ROW_BASE} data-testid="me-row-usage">
                  <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="activity" /></span>
                  <div className="flex-1 min-w-0">
                    <p className={LABEL}>{t("settings.center.usage")}</p>
                    <p className={SUBTITLE}>{t("me.sections.usageSubtitle")}</p>
                  </div>
                  <span className={CHEVRON} aria-hidden="true">›</span>
                </Link>
              </div>
            )}
          </div>
        </>
      )}

      {/* Quick language switch retained directly on mobile /me so browser users need only 1 tap */}
      <div className={`${CARD_BG} ${CARD_BORDER} mt-[12px] rounded-none`} data-testid="me-card-language">
        <div className="flex items-center gap-[14px] px-[18px] py-[14px] min-h-[60px]" data-testid="me-row-language">
          <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="language" /></span>
          <p className={LABEL}>{t("me.sections.language")}</p>
          <div
            className="inline-flex items-center gap-1 rounded-full bg-[oklch(0.94_0.005_240)] p-[3px]"
            role="group"
            aria-label={t("me.sections.language")}
          >
            <button
              type="button"
              aria-pressed={lang === "en"}
              onClick={() => handleLanguageChange("en")}
              className={`px-[13px] py-[5px] rounded-full text-[12.5px] font-bold transition-all ${
                lang === "en"
                  ? "bg-white text-[oklch(0.14_0.01_240)] shadow-sm"
                  : "bg-transparent text-[oklch(0.55_0.01_240)]"
              }`}
            >
              EN
            </button>
            <button
              type="button"
              aria-pressed={lang === "zh"}
              onClick={() => handleLanguageChange("zh")}
              className={`px-[13px] py-[5px] rounded-full text-[12.5px] font-bold transition-all ${
                lang === "zh"
                  ? "bg-white text-[oklch(0.14_0.01_240)] shadow-sm"
                  : "bg-transparent text-[oklch(0.55_0.01_240)]"
              }`}
            >
              中
            </button>
          </div>
        </div>
      </div>

      {!desktopMode && (
        <div className={`${CARD_BG} ${CARD_BORDER} mt-[8px]`}>
          <Link to="/about#download" className={ROW_BASE}>
            <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="download" /></span>
            <div className="flex-1 min-w-0">
              <p className={LABEL}>{t("shell.userMenu.downloadApps")}</p>
              <p className={SUBTITLE}>{t("me.sections.downloadAppsSubtitle")}</p>
            </div>
            <span className={CHEVRON} aria-hidden="true">›</span>
          </Link>
        </div>
      )}

      {desktopMode && (
        <div className={`${CARD_BG} ${CARD_BORDER} mt-[8px] rounded-none`} data-testid="me-card-workspace-switch">
          <button
            type="button"
            onClick={() => setSwitchDialogOpen(true)}
            className={ROW_BASE}
            data-testid="me-row-workspace-switch"
          >
            <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="switch" /></span>
            <p className={LABEL}>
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
            </p>
            <span className={CHEVRON} aria-hidden="true">›</span>
          </button>
        </div>
      )}

      {!isSoloHostDesktop && (
        <div className={`${CARD_BG} ${CARD_BORDER} mt-[8px] rounded-none`} data-testid="me-card-signout">
          <button
            type="button"
            onClick={handleSignOut}
            className={`${ROW_BASE} text-red-600`}
            data-testid="me-row-signout"
          >
            <span className={ICON_BASE} aria-hidden="true"><UserMenuIcon kind="logout" /></span>
            <p className={LABEL_DANGER}>{t("me.sections.signOut")}</p>
            <span className={CHEVRON} aria-hidden="true">›</span>
          </button>
        </div>
      )}

      <DesktopWorkspaceSwitchDialog
        open={switchDialogOpen}
        onClose={() => setSwitchDialogOpen(false)}
      />
    </section>
  );
}
