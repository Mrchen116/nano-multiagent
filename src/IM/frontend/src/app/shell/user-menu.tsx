import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";

import { getCurrentLanguage, setLanguage, useTranslation, type Locale } from "../../i18n";
import { isDesktopClient, isDesktopSoloAvailable } from "../../desktop/desktop-context";
import { openDesktopNetworkProxyDialog } from "../../desktop/desktop-network-proxy-dialog";
import { useSoloWorkspaceState } from "../../desktop/solo-mode";
import { DesktopCompactUpdateBox } from "../../desktop/desktop-update-pill";
import { DesktopWorkspaceSwitchDialog } from "../../desktop/desktop-workspace-switch-dialog";
import {
  setDesktopUserMenuOpen,
  useDesktopUpdater,
} from "../../desktop/use-desktop-updater";
import { isTeamAdmin, useAuthStore } from "../../features/auth/auth-store";
import { createNodesQuery } from "../../features/settings/agents/agent-create-queries";
import { Avatar } from "../../features/chat/components/avatar";
import { UserMenuIcon } from "./user-menu-icons";

/** Keep account and workspace preferences in one place beside desktop navigation. */
export function UserMenu() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const hasAccessToken = useAuthStore((s) => Boolean(s.accessToken));
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [switchDialogOpen, setSwitchDialogOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const lang = getCurrentLanguage();
  const desktopMode = isDesktopClient();
  const { isSoloHostDesktop, isSoloOwnerSession, isSoloPersonalOnly } = useSoloWorkspaceState();
  const soloAvailable = isDesktopSoloAvailable();
  const desktopUpdater = useDesktopUpdater();
  const nodesQuery = useQuery({ ...createNodesQuery, enabled: Boolean(user && hasAccessToken) });
  const ownedNodes = (nodesQuery.data ?? []).filter((n) => user?.owned_node_ids?.includes(n.node_id));
  const onlineCount = ownedNodes.filter((n) => n.status === "online").length;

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
      if (event.key === 'Escape') { setOpen(false); triggerRef.current?.focus(); }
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
  const handleLanguage = (next: Locale) => { setLanguage(next); setOpen(false); triggerRef.current?.focus(); };
  const close = () => setOpen(false);

  const hasUpdateDot = Boolean(
    desktopMode &&
      desktopUpdater.snapshot &&
      (desktopUpdater.snapshot.phase === "ready_to_switch" ||
        desktopUpdater.snapshot.mode === "installer" ||
        desktopUpdater.snapshot.phase === "waiting_for_tasks" ||
        desktopUpdater.remoteRecoveryRequired),
  );

  return <div ref={containerRef} className="im-user-menu">
    <button ref={triggerRef} type="button" aria-label={name} title={name} aria-haspopup="menu" aria-expanded={open}
      onClick={() => { setLanguageOpen(false); setOpen(previous => !previous); }} className="im-user-menu-trigger">
      <span className="im-user-menu-trigger-avatar-wrap">
        {avatar}
        {hasUpdateDot && <span className="im-user-menu-update-dot" data-testid="user-menu-update-dot" aria-hidden="true" />}
      </span>
    </button>
    {open && <div role="menu" aria-label={name} className="im-user-menu-popover">
      <div className="im-user-menu-identity" role="none">
        {avatar}
        <div><strong>{name}</strong><span>{user.team?.name || `@${user.username}`}</span></div>
      </div>
      {desktopMode && <DesktopCompactUpdateBox updater={desktopUpdater} testId="user-menu-update-box" />}
      <Link role="menuitem" to="/settings/account" onClick={close} className="im-user-menu-item">
        <UserMenuIcon kind="account" /><span>{t('shell.userMenu.account')}</span><span aria-hidden>›</span>
      </Link>
      <div className="im-user-menu-section" role="group" aria-label={t('shell.userMenu.nodes')}>
        <Link role="menuitem" to="/settings/nodes" onClick={close} className="im-user-menu-item">
          <UserMenuIcon kind="nodes" /><span>{t('shell.userMenu.nodes')}</span>
          {!nodesQuery.isPending && !nodesQuery.isError && <small>{onlineCount} {t('common.online')}</small>}
        </Link>
        <Link role="menuitem" to="/settings/models" onClick={close} className="im-user-menu-item">
          <UserMenuIcon kind="models" /><span>{t('shell.userMenu.models')}</span><span aria-hidden>›</span>
        </Link>
        {desktopMode && <button role="menuitem" type="button" data-testid="user-menu-network-proxy" onClick={() => { close(); openDesktopNetworkProxyDialog(); }} className="im-user-menu-item">
          <UserMenuIcon kind="network" /><span>{t('shell.userMenu.networkProxy')}</span><span aria-hidden>›</span>
        </button>}
        {isSoloOwnerSession && <Link role="menuitem" to="/settings/remote-access" data-testid="user-menu-remote-access" onClick={close} className="im-user-menu-item">
          <UserMenuIcon kind="share" /><span>{lang === 'zh' ? '多设备与团队邀请' : 'Multi-device & team invite'}</span><span aria-hidden>›</span>
        </Link>}
        {!isDesktopClient() && <Link role="menuitem" to="/about#download" onClick={close} className="im-user-menu-item">
          <UserMenuIcon kind="download" /><span>{t('shell.userMenu.downloadApps')}</span><span aria-hidden>›</span>
        </Link>}
      </div>
      {!isSoloPersonalOnly && user.membership_status === 'active' && <div className="im-user-menu-section" role="group" aria-label={t('shell.userMenu.policies')}>
        <Link role="menuitem" to="/settings/policies" onClick={close} className="im-user-menu-item">
          <UserMenuIcon kind="policies" /><span>{t('shell.userMenu.policies')}</span><span aria-hidden>›</span>
        </Link>
        {isTeamAdmin(user) && <Link role="menuitem" to="/settings/company" onClick={close} className="im-user-menu-item">
          <UserMenuIcon kind="members" /><span>{t('company.title')}</span><span aria-hidden>›</span>
        </Link>}
      </div>}
      <div className="im-user-menu-language">
        <button type="button" role="menuitem" className="im-user-menu-item" aria-expanded={languageOpen} aria-controls="account-languages" onClick={() => setLanguageOpen(previous => !previous)}>
          <UserMenuIcon kind="language" /><span>{t('shell.userMenu.language')}</span>
          <small>{lang === 'zh' ? '简体中文' : 'English'}</small><span aria-hidden>{languageOpen ? '⌄' : '›'}</span>
        </button>
        {languageOpen && <div id="account-languages" role="group" aria-label={t('shell.userMenu.language')} className="im-user-menu-lang-options">
          <button type="button" role="menuitemradio" aria-checked={lang === 'en'} onClick={() => handleLanguage('en')}>English<span aria-hidden>{lang === 'en' ? '✓' : ''}</span></button>
          <button type="button" role="menuitemradio" aria-checked={lang === 'zh'} onClick={() => handleLanguage('zh')}>简体中文<span aria-hidden>{lang === 'zh' ? '✓' : ''}</span></button>
        </div>}
      </div>
      {desktopMode && (
        <button
          role="menuitem"
          type="button"
          data-testid={isSoloHostDesktop ? "user-menu-connect-team" : "user-menu-switch-workspace"}
          onClick={() => {
            close();
            setSwitchDialogOpen(true);
          }}
          className="im-user-menu-item"
        >
          <UserMenuIcon kind="switch" />
          <span>
            {isSoloHostDesktop
              ? (lang === 'zh' ? '加入团队' : 'Join a team')
              : soloAvailable
                ? (lang === 'zh' ? '切换团队' : 'Switch crew')
                : (lang === 'zh' ? '切换团队' : 'Switch team')}
          </span>
          <span aria-hidden>›</span>
        </button>
      )}
      {!isSoloHostDesktop && (
        <button role="menuitem" type="button" onClick={() => {
          // Let dirty forms confirm navigation before LoginPage clears the session.
          navigate('/login', { replace: true, state: { signOut: true } });
        }} className="im-user-menu-item im-user-menu-signout"><UserMenuIcon kind="logout" /><span>{t('shell.userMenu.signOut')}</span></button>
      )}
    </div>}
    <DesktopWorkspaceSwitchDialog open={switchDialogOpen} onClose={() => setSwitchDialogOpen(false)} />
  </div>;
}
