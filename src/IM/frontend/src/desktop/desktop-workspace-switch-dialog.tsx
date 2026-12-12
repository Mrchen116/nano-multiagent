import { useCallback, useEffect, useState } from "react";
import { Ellipsis, Plus, X } from "lucide-react";
import { createPortal } from "react-dom";
import { useTranslation } from "../i18n";
import {
  applyDesktopWorkspaceSwitchContext,
  getDesktopWorkspaces,
  manageDesktopWorkspaces,
  switchDesktopServer,
  switchDesktopToSolo,
  type DesktopWorkspaceItem,
} from "./desktop-api";
import {
  classifyDesktopImOrigin,
  getDesktopImOrigin,
  getDesktopLastRemoteImOrigin,
  isDesktopClient,
  isDesktopSoloAvailable,
  isDesktopSoloMode,
} from "./desktop-context";
import { joinDesktopInvite, parseTeamInviteInput, type TeamInviteTarget } from "./team-invite";
import "./desktop.css";

export interface DesktopWorkspaceSwitchDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Modal dialog for managing and 1-click switching across `本机团队` and multiple Crews on Crewden Desktop. */
export function DesktopWorkspaceSwitchDialog({
  open,
  onClose,
}: DesktopWorkspaceSwitchDialogProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);

  const soloMode = isDesktopSoloMode();
  const soloAvailable = isDesktopSoloAvailable();
  const currentOrigin = getDesktopImOrigin() ?? "";
  const rememberedRemote = getDesktopLastRemoteImOrigin();

  const [items, setItems] = useState<DesktopWorkspaceItem[]>([]);
  const [loadedList, setLoadedList] = useState(false);
  const [showAddForm, setShowAddForm] = useState(false);
  const [draft, setDraft] = useState(() =>
    soloMode ? rememberedRemote ?? "" : currentOrigin,
  );
  const [options, setOptions] = useState<{ key: string; confirmRemove?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWorkspaces = useCallback(async () => {
    try {
      const snap = await getDesktopWorkspaces();
      setItems(snap.items);
      setLoadedList(true);
      const hasRemotes = snap.items.some((w) => w.mode === "remote");
      if (!hasRemotes) {
        setShowAddForm(true);
      }
    } catch {
      setItems([]);
      setLoadedList(false);
      setShowAddForm(true);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setDraft(soloMode ? rememberedRemote ?? "" : currentOrigin);
    setError(null);
    setBusy(false);
    setOptions(null);
    setShowAddForm(false);
    void loadWorkspaces();
  }, [open, soloMode, rememberedRemote, currentOrigin, loadWorkspaces]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || busy) return;
      if (options) setOptions(null);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose, options]);

  if (!open || !isDesktopClient()) return null;

  let draftInvite: TeamInviteTarget | null = null;
  try { draftInvite = parseTeamInviteInput(draft, currentOrigin); } catch { /* A plain service origin remains supported. */ }
  const draftSecurity = classifyDesktopImOrigin(draftInvite?.origin ?? draft);
  const inviteTeam = draftInvite && items.find(item => item.im_origin === draftInvite.origin)?.team_name;
  const hasSavedRemotes = items.some((w) => w.mode === "remote");
  const addFormExpanded = showAddForm || !loadedList || !hasSavedRemotes;

  async function handleSwitchToOrigin(targetOrigin: string) {
    setBusy(true);
    setError(null);
    try {
      const updated = await switchDesktopServer(targetOrigin);
      applyDesktopWorkspaceSwitchContext(updated);
      onClose();
      window.location.assign("/");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("无法连接该团队地址", "Could not connect to team address"),
      );
      setBusy(false);
    }
  }

  async function confirmInvite(invite: TeamInviteTarget) {
    setBusy(true);
    setError(null);
    try { await joinDesktopInvite(invite.origin, invite.code); onClose(); }
    catch (err) {
      setError(err instanceof Error ? err.message : text("无法加入该团队", "Could not join this team"));
      setBusy(false);
    }
  }

  async function handleConnectRemote() {
    if (draftInvite) return confirmInvite(draftInvite);
    const raw = draft.trim();
    if (/^[A-Za-z0-9_-]{1,64}$/.test(raw) || /[/?#]/.test(raw.replace(/^https?:\/\/[^/?#]+\/?$/i, ""))) {
      setError(text("邀请链接无法识别，请粘贴完整的团队邀请链接", "This invitation is not recognized. Paste the complete team invitation link."));
      return;
    }
    const trimmed = draft.trim().replace(/\/+$/, "");
    if (!trimmed) {
      setError(text("请输入团队地址", "Enter a team address"));
      return;
    }
    const check = classifyDesktopImOrigin(trimmed);
    if (check.kind === "rejected_public_http") {
      setError(
        text(
          "团队地址需使用 https:// 加密连接（仅局域网内网地址支持 http://）",
          "Team addresses require https:// (http:// is allowed only on a private local network)",
        ),
      );
      return;
    }
    if (check.kind === "invalid" || !check.normalizedOrigin) {
      setError(
        text(
          "请输入完整的团队地址，例如 https://im.crewden.work",
          "Enter a complete team address, such as https://im.crewden.work",
        ),
      );
      return;
    }
    await handleSwitchToOrigin(check.normalizedOrigin);
  }

  async function handleSwitchToSolo() {
    setBusy(true);
    setError(null);
    try {
      const updated = await switchDesktopToSolo();
      applyDesktopWorkspaceSwitchContext(updated);
      onClose();
      window.location.assign("/");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("无法切换到本机团队", "Could not switch to local crew"),
      );
      setBusy(false);
    }
  }

  async function handleToggleKeepAlive(item: DesktopWorkspaceItem) {
    setBusy(true);
    setError(null);
    try {
      const next = await manageDesktopWorkspaces({
        action: "update",
        storage_key: item.storage_key,
        keep_alive_in_background: !item.keep_alive_in_background,
      });
      setItems(next.items);
      window.dispatchEvent(new CustomEvent("crewden:workspaces-updated"));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("更新后台在线设置失败", "Could not update background node setting"),
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmRemove(storageKey: string) {
    setBusy(true);
    setError(null);
    try {
      const next = await manageDesktopWorkspaces({
        action: "remove",
        storage_key: storageKey,
      });
      setItems(next.items);
      setOptions(null);
      if (!next.items.some((w) => w.mode === "remote")) {
        setShowAddForm(true);
      }
      window.dispatchEvent(new CustomEvent("crewden:workspaces-updated"));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("移除团队失败", "Could not remove crew"),
      );
    } finally {
      setBusy(false);
    }
  }

  function renderNodeStatusBadge(item: DesktopWorkspaceItem) {
    if (!item.node_managed) return null;
    return (
      <span className={item.node_online ? "desktop-chip online" : "desktop-chip muted"}>
        <span className={item.node_online ? "desktop-status-dot online" : "desktop-status-dot"} />
        {item.node_online ? text("节点在线", "Node online") : text("节点未启动", "Node stopped")}
      </span>
    );
  }

  return createPortal(
    <div
      className="desktop-bind-overlay"
      style={{ zIndex: 1000 }}
      data-testid="desktop-workspace-switch-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onClose();
        }
      }}
    >
      <div
        className="desktop-bind-card desktop-workspace-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="desktop-workspace-switch-title"
      >
        <div className="desktop-workspace-heading">
          <h2 id="desktop-workspace-switch-title">
            {soloMode && !hasSavedRemotes ? text("加入团队", "Join a team") : text("切换团队", "Switch crew")}
          </h2>
          <button type="button" className="desktop-workspace-icon" disabled={busy}
            aria-label={text("关闭", "Close")} onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {items.length > 0 ? (
          <div
            className="desktop-workspace-list"
            data-testid="desktop-workspace-list"
          >
            {items.map((item) => {
              const isSoloItem = item.mode === "solo";
              const name = item.team_name || (isSoloItem ? text("本机团队", "Local crew") : new URL(item.im_origin).host);
              const account = item.account_display_name || (item.account_username ? `@${item.account_username}` : null);
              const expanded = options?.key === item.storage_key;
              const canRemove = !isSoloItem && !item.is_active;

              return (
                <div
                  key={item.storage_key}
                  className={`desktop-workspace-item${item.is_active ? " is-active" : ""}`}
                  data-testid={
                    isSoloItem
                      ? "desktop-switch-solo-card"
                      : `desktop-workspace-item-${item.storage_key}`
                  }
                >
                  <div className="desktop-workspace-item-main">
                    <div className="desktop-workspace-item-info">
                      <div className="desktop-workspace-title-row">
                        <strong><bdi>{name}</bdi></strong>
                        {renderNodeStatusBadge(item)}
                      </div>
                      <div className="desktop-workspace-sub">
                        {isSoloItem
                          ? [text("由本机托管", "Hosted on this computer"), item.account_display_name].filter(Boolean).join(" · ")
                          : item.has_session ? account || text("已登录", "Signed in") : text("未登录", "Signed out")}
                      </div>
                    </div>

                    {item.is_active ? (
                      <span className="desktop-workspace-current">{text("当前团队", "Current crew")}</span>
                    ) : (
                      <button
                        type="button"
                        className="desktop-btn primary compact"
                        data-testid={
                          isSoloItem
                            ? "desktop-confirm-switch-solo"
                            : `desktop-switch-workspace-${item.storage_key}`
                        }
                        disabled={busy}
                        onClick={() =>
                          isSoloItem
                            ? void handleSwitchToSolo()
                            : void handleSwitchToOrigin(item.im_origin)
                        }
                      >
                        {text("切换", "Switch")}
                      </button>
                    )}
                    {(!isSoloItem || item.node_managed) && (
                      <button
                        type="button"
                        className="desktop-workspace-icon"
                        aria-label={text(`${name}的更多选项`, `More options for ${name}`)}
                        aria-expanded={expanded}
                        disabled={busy}
                        onClick={() => setOptions(expanded ? null : { key: item.storage_key })}
                      >
                        <Ellipsis size={19} aria-hidden="true" />
                      </button>
                    )}
                  </div>

                  {expanded && (
                    <div className="desktop-workspace-details">
                      {!isSoloItem && (
                        <div className="desktop-workspace-address">
                          {text("团队地址", "Crew address")} <bdi>{item.im_origin}</bdi>
                        </div>
                      )}
                      {item.node_managed && (
                        <label className="desktop-workspace-keepalive">
                          <input
                            type="checkbox"
                            checked={item.keep_alive_in_background}
                            disabled={busy}
                            data-testid={`desktop-workspace-keepalive-${item.storage_key}`}
                            onChange={() => void handleToggleKeepAlive(item)}
                          />
                          {text("后台保持节点在线", "Keep node online in background")}
                        </label>
                      )}
                      {canRemove && (options.confirmRemove ? (
                        <div className="desktop-workspace-remove-confirm"
                          data-testid={`desktop-workspace-remove-confirm-${item.storage_key}`}>
                          <strong>{text(`从这台电脑移除「${name}」？`, `Remove “${name}” from this computer?`)}</strong>
                          <p>{item.node_managed && text("这台电脑会停止为该团队运行助手。", "Assistants for this crew will stop running here. ")}
                            {text("下次在这台电脑上使用该团队需重新登录。你不会退出团队，团队数据也会保留。",
                              "You’ll need to sign in again on this computer. You’ll still be a member and the crew’s data will be kept.")}
                          </p>
                          <div className="desktop-action-row">
                            <button type="button" className="desktop-btn compact" disabled={busy}
                              onClick={() => setOptions({ key: item.storage_key })}>
                              {text("取消", "Cancel")}
                            </button>
                            <button type="button" className="desktop-btn compact desktop-workspace-remove-confirm-button"
                              disabled={busy} data-testid={`desktop-workspace-confirm-remove-${item.storage_key}`}
                              onClick={() => void handleConfirmRemove(item.storage_key)}>
                              {text("确认移除", "Remove")}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button type="button" className="desktop-workspace-remove" disabled={busy}
                          data-testid={`desktop-workspace-remove-${item.storage_key}`}
                          onClick={() => setOptions({ key: item.storage_key, confirmRemove: true })}>
                          {text("从这台电脑移除", "Remove from this computer")}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          !soloMode &&
          soloAvailable && (
            <div
              className="desktop-server-callout"
              style={{ marginBottom: 14 }}
              data-testid="desktop-switch-solo-card"
            >
              <strong>{text("本机团队", "Local crew")}</strong>
              <p
                style={{
                  margin: "0 0 10px",
                  fontSize: 12.5,
                  lineHeight: 1.55,
                  color: "var(--im-text-muted)",
                }}
              >
                {text(
                  "无需团队账号，直接在本机节点上和你的个人助手协作。",
                  "Work with your personal assistant directly on your local node.",
                )}
              </p>
              <button
                type="button"
                className="desktop-btn primary compact"
                data-testid="desktop-confirm-switch-solo"
                disabled={busy}
                onClick={() => void handleSwitchToSolo()}
              >
                {busy
                  ? text("正在切换…", "Switching…")
                  : text("切换", "Switch")}
              </button>
            </div>
          )
        )}

        {hasSavedRemotes && !addFormExpanded ? (
          <button
            type="button"
            className="desktop-workspace-add"
            data-testid="desktop-toggle-add-team"
            disabled={busy}
            onClick={() => {
              setOptions(null);
              setShowAddForm(true);
              if (!soloMode && draft === currentOrigin) {
                setDraft("");
              }
            }}
          >
            <Plus size={17} aria-hidden="true" />
            {text("加入新团队", "Join new team")}
          </button>
        ) : (
          <div className="desktop-workspace-add-box">
            <div className="local-field" style={{ marginBottom: 8 }}>
              <label htmlFor="desktop-workspace-remote-url">
                {hasSavedRemotes
                  ? text("加入新团队", "Join new team")
                  : soloMode
                    ? text("团队地址或邀请链接", "Team address or invitation link")
                    : text("切换到其他团队", "Switch to another team")}
              </label>
              <input
                id="desktop-workspace-remote-url"
                className="desktop-text-input"
                value={draft}
                placeholder="https://im.your-team.com/register?invite=…"
                disabled={busy}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleConnectRemote();
                  }
                }}
                onChange={(e) => {
                  setDraft(e.target.value);
                  setError(null);
                }}
              />
            </div>

            {draftInvite?.crossOrigin && (
              <p className="desktop-invite-destination" role="status" data-testid="desktop-invite-target-confirmation">
                {text("即将前往 ", "Continue to ")}
                <strong><bdi>{inviteTeam ? inviteTeam + " · " : ""}{new URL(draftInvite.origin).host}</bdi></strong>
                {text("。当前团队的登录信息不会随链接发送。", ". Your current sign-in details stay with this crew.")}
              </p>
            )}
            {draftSecurity.kind === "private_http" && !error && (
              <p
                className="desktop-private-http-hint"
                data-testid="desktop-workspace-private-http-hint"
              >
                {text(
                  "内网 HTTP 未加密传输，仅建议在可信局域网环境连接。",
                  "Unencrypted private LAN HTTP — use only on a trusted local network.",
                )}
              </p>
            )}
          </div>
        )}

        {error && (
          <p className="node-form-error" role="alert" style={{ margin: "10px 0 0" }}>
            {error}
          </p>
        )}

        {addFormExpanded && (
          <div className="desktop-action-row desktop-modal-sticky-footer" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="desktop-btn" disabled={busy} onClick={onClose}>
              {text("取消", "Cancel")}
            </button>
            <button
              type="button"
              className="desktop-btn primary"
              data-testid="desktop-confirm-connect-remote"
              disabled={busy}
              onClick={() => void handleConnectRemote()}
            >
              {busy
                ? text("正在连接…", "Connecting…")
                : draftInvite
                  ? text("继续加入", "Continue to join")
                  : soloMode
                    ? text("前往登录", "Continue to sign in")
                    : text("切换并继续", "Switch & continue")}
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
