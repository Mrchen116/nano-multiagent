import { useUsageActivity } from '../../features/usage/usage-consent';
import {desktopWindowEvents, desktopShellReady, desktopNavigation} from '@nano/product-contracts/window-bridge';
import { useNodeDirectoryEvents } from "../../features/settings/nodes/use-node-directory-events";
import { UserPlus } from "lucide-react";
import { PropsWithChildren, useEffect } from "react";
import { Link, NavLink, useLocation, useMatch, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { computeUnreadBadgeTotal } from "@nano/product-contracts/client-parity";

import { isDesktopClient } from "../../desktop/desktop-context";
import { CHAT_RAIL_CLICK_EVENT } from "../../features/chat/use-workspace-layout";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { DesktopNodeOnboardingBanner } from "../../desktop/desktop-node-onboarding-banner";
import {
  DesktopNarrowUpdateBanner,
  DesktopRailUpdatePill,
} from "../../desktop/desktop-update-pill";
import { DesktopRailWorkspacePill } from "../../desktop/desktop-rail-workspace-pill";
import { useDesktopAttentionReporter } from "../../desktop/use-desktop-unsaved-form";
import { useIsMobile } from "../../hooks/use-is-mobile";
import { useTranslation } from "../../i18n";
import { listConversations } from "../../features/chat/chat-api";
import { useAuthStore } from "../../features/auth/auth-store";
import { useLocalUnreadFeedback } from "../../features/notifications/local-unread-feedback";
import { AgentConfigToastHost } from "../../features/settings/agents/agent-config-toast-host";
import { SoloTeamInviteModalHost } from "../../features/team-invite/solo-team-invite-dialog";
import { openSoloTeamInviteDialog } from "../../features/team-invite/solo-team-invite-store";
import { AgentsNavIcon, ChatNavIcon, MeNavIcon, PeopleNavIcon, TasksNavIcon } from "./mobile-nav-icons";
import { NanoBrand } from "./nano-brand";
import "./app-shell.css";
import { UserMenu } from "./user-menu";

/**
 * Top-level app chrome: persistent desktop navigation with
 * Chat/Tasks/Agents destinations and an account menu; collapses to
 * a bottom 4-tab nav with product icons and unread feedback on mobile list pages.
 * Mobile conversations hide global navigation to give messages the full height.
 *
 * Children are rendered inside the content area; routing is the caller's concern.
 */
export function AppShell({ children }: PropsWithChildren) {
  useNodeDirectoryEvents();
  useUsageActivity();
  const isMobile = useIsMobile();
  const location = useLocation();
  const conversationMatch = useMatch("/chat/:conversationId");
  const isChatRoute = location.pathname === "/chat" || location.pathname.startsWith("/chat/");
  const isMobileConversation = isMobile && Boolean(conversationMatch);
  const { t, i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const { isSoloPersonalOnly: soloMode, isSoloOwnerSession } = useSoloWorkspaceState();
  const authedOnline = useAuthStore((s) => Boolean(s.user && s.accessToken));
  const navigate = useNavigate();
  useDesktopAttentionReporter();

  useEffect(() => {
    if (!isDesktopClient()) return;
    (window as Window & {[desktopShellReady]?:boolean})[desktopShellReady] = true;
    const onNavigate = (event: Event) => {
      const target = desktopNavigation.safeParse((event as CustomEvent<unknown>).detail);
      if (target.success && target.data.startsWith("/")) {
        navigate(target.data);
      }
    };
    window.addEventListener(desktopWindowEvents.navigate, onNavigate);
    return () => {
      (window as Window & {[desktopShellReady]?:boolean})[desktopShellReady] = false;
      window.removeEventListener(desktopWindowEvents.navigate, onNavigate);
    };
  }, [navigate]);

  const { data: conversations } = useQuery({
    queryKey: ["chat", "conversations"],
    queryFn: listConversations,
    enabled: authedOnline,
    staleTime: 10_000
  });
  const conversationsWithLocalUnread = useLocalUnreadFeedback(conversations ?? []);
  const totalUnread = computeUnreadBadgeTotal(conversationsWithLocalUnread);

  return (
    <div className={`im-shell${isMobileConversation ? " im-shell--conversation" : ""}`}>
      {!isMobile && (
        <header role="banner" className="im-shell-rail">
          <Link to="/chat" className="im-shell-brand-link" aria-label={t("shell.home")}><NanoBrand className="im-shell-brand" /></Link>
          <DesktopRailWorkspacePill />
          <nav aria-label="primary" className="im-shell-tabs">
            <NavLink
              to="/chat"
              end={false}
              onClick={(event) => {
                if (
                  !isMobile &&
                  isChatRoute &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.shiftKey &&
                  !event.altKey &&
                  event.button === 0
                ) {
                  event.preventDefault();
                  window.dispatchEvent(new CustomEvent(CHAT_RAIL_CLICK_EVENT));
                }
              }}
            >
              <span className="im-shell-rail-icon-wrap">
                <ChatNavIcon />
                {totalUnread > 0 && (
                  <span data-testid="shell-chat-unread" className="im-shell-unread-badge">
                    {totalUnread}
                  </span>
                )}
              </span>
              <span>{t("shell.tabs.chat")}</span>
            </NavLink>
            {!soloMode && <NavLink to="/people"><PeopleNavIcon /><span>{t("shell.tabs.people")}</span></NavLink>}
            <NavLink to="/tasks"><TasksNavIcon /><span>{t("shell.tabs.tasks")}</span></NavLink>
            <NavLink to="/settings/agents"><AgentsNavIcon /><span>{t("shell.tabs.agents")}</span></NavLink>
          </nav>
          <DesktopRailUpdatePill />
          {isSoloOwnerSession && soloMode && (
            <button
              type="button"
              className="im-shell-rail-invite"
              data-testid="shell-solo-invite-btn"
              onClick={() => openSoloTeamInviteDialog()}
              title={zh ? "邀请同事" : "Invite teammates"}
            >
              <UserPlus size={19} strokeWidth={1.8} aria-hidden="true" />
              <span>{zh ? "邀请" : "Invite"}</span>
            </button>
          )}
          <UserMenu />
        </header>
      )}
      <main className="im-shell-main">
        {isMobile && <DesktopNarrowUpdateBanner />}
        {children}
        <DesktopNodeOnboardingBanner />
        {authedOnline && <AgentConfigToastHost />}
        {authedOnline && <SoloTeamInviteModalHost />}
      </main>
      {isMobile && !isMobileConversation && (
        <nav aria-label="mobile" className="im-shell-bottombar">
          <NavLink to="/chat" className="im-shell-bottomtab">
            <span className="im-shell-bottomtab-icon-wrap">
              <span aria-hidden className="im-shell-bottomtab-icon">
                <ChatNavIcon />
              </span>
              {totalUnread > 0 && (
                <span data-testid="shell-chat-unread" className="im-shell-unread-badge">
                  {totalUnread}
                </span>
              )}
            </span>
            <span>{t("shell.tabs.chat")}</span>
          </NavLink>
          {!soloMode && (
            <NavLink to="/people" className="im-shell-bottomtab">
              <span className="im-shell-bottomtab-icon-wrap">
                <span aria-hidden className="im-shell-bottomtab-icon"><PeopleNavIcon /></span>
              </span>
              <span>{t("shell.tabs.people")}</span>
            </NavLink>
          )}
          <NavLink to="/tasks" className="im-shell-bottomtab">
            <span className="im-shell-bottomtab-icon-wrap">
              <span aria-hidden className="im-shell-bottomtab-icon"><TasksNavIcon /></span>
            </span>
            <span>{t("shell.tabs.tasks")}</span>
          </NavLink>
          <NavLink to="/settings/agents" className="im-shell-bottomtab">
            <span className="im-shell-bottomtab-icon-wrap">
              <span aria-hidden className="im-shell-bottomtab-icon">
                <AgentsNavIcon />
              </span>
            </span>
            <span>{t("shell.tabs.agents")}</span>
          </NavLink>
          <NavLink to="/me" className="im-shell-bottomtab">
            <span className="im-shell-bottomtab-icon-wrap">
              <span aria-hidden className="im-shell-bottomtab-icon">
                <MeNavIcon />
              </span>
            </span>
            <span>{t("shell.tabs.me")}</span>
          </NavLink>
        </nav>
      )}
    </div>
  );
}
