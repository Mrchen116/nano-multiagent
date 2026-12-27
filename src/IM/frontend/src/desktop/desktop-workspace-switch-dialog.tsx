import { LanEntry } from "./desktop-lan";
import { useCallback, useEffect, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Ellipsis, Laptop, Plus, Trash2, UserPlus, X } from "lucide-react";
import { createPortal } from "react-dom";
import { colorForAgentSeed, foregroundForAvatar } from "../features/chat/components/avatar";
import { isImeComposing } from "../features/chat/ime-guard";
import { openSoloTeamInviteDialog } from "../features/team-invite/solo-team-invite-store";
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
  OFFICIAL_IM_ORIGIN,
  classifyDesktopImOrigin,
  getDesktopImOrigin,
  getDesktopLastRemoteImOrigin,
  isDesktopClient,
  isDesktopSoloAvailable,
  isDesktopSoloMode,
} from "./desktop-context";
import { useSoloWorkspaceState } from "./solo-mode";
import { joinDesktopInvite, parseTeamInviteInput, type TeamInviteTarget } from "./team-invite";
import "./desktop.css";

export interface DesktopWorkspaceSwitchDialogProps {
  open: boolean;
  onClose: () => void;
  /** `"switch"` keeps the workspace list + Solo invite entry visible even without saved remotes. */
  initialMode?: "switch" | "join";
}

function selectOfficialOrigin({ currentTarget }: { currentTarget: HTMLInputElement }) {
  if (currentTarget.value === OFFICIAL_IM_ORIGIN) currentTarget.select();
}

/** Modal dialog for managing and 1-click switching across `本机团队` and multiple Crews on Crewden Desktop. */
export function DesktopWorkspaceSwitchDialog({
  open,
  onClose,
  initialMode = "join",
}: DesktopWorkspaceSwitchDialogProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);

  const soloMode = isDesktopSoloMode();
  const soloAvailable = isDesktopSoloAvailable();
  const { isSoloOwnerSession, isSoloPersonalOnly } = useSoloWorkspaceState();
  const showSoloInviteOption = isSoloOwnerSession;
  const currentOrigin = getDesktopImOrigin() ?? "";
  const initialOrigin = soloMode ? getDesktopLastRemoteImOrigin() ?? OFFICIAL_IM_ORIGIN : currentOrigin;

  const [items, setItems] = useState<DesktopWorkspaceItem[]>([]);
  const [showAddForm, setShowAddForm] = useState(false);
  const [draft, setDraft] = useState(initialOrigin);
  const [options, setOptions] = useState<{ key: string; confirmRemove?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadWorkspaces = useCallback(async () => {
    try {
      const snap = await getDesktopWorkspaces();
      setItems(snap.items);
      const hasRemotes = snap.items.some((w) => w.mode === "remote");
      if (!hasRemotes && !(initialMode === "switch" && showSoloInviteOption)) {
        setShowAddForm(true);
      }
    } catch {
      setItems([]);
      if (!(initialMode === "switch" && showSoloInviteOption)) {
        setShowAddForm(true);
      }
    }
  }, [initialMode, showSoloInviteOption]);

  useEffect(() => {
    if (!open) return;
    setDraft(initialOrigin);
    setError(null);
    setBusy(false);
    setOptions(null);
    setShowAddForm(false);
    void loadWorkspaces();
  }, [open, initialOrigin, loadWorkspaces]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return;
      if (event.key !== "Escape" || busy) return;
      setError(null);
      if (options?.confirmRemove) setOptions({ key: options.key });
      else if (options) setOptions(null);
      else if (showAddForm && (items.some(item => item.mode === "remote") || (initialMode === "switch" && showSoloInviteOption))) setShowAddForm(false);
      else onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose, options, showAddForm, items]);

  if (!open || !isDesktopClient()) return null;

  let draftInvite: TeamInviteTarget | null = null;
  try { draftInvite = parseTeamInviteInput(draft, currentOrigin); } catch { /* A plain service origin remains supported. */ }
  const draftSecurity = classifyDesktopImOrigin(draftInvite?.origin ?? draft);
  const inviteTeam = draftInvite && items.find(item => item.im_origin === draftInvite.origin)?.team_name;
  const hasSavedRemotes = items.some((w) => w.mode === "remote");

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
    try { await joinDesktopInvite(invite.origin, invite.code, invite.agentId); onClose(); }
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
          `请输入完整的团队地址，例如 ${OFFICIAL_IM_ORIGIN}`,
          `Enter a complete team address, such as ${OFFICIAL_IM_ORIGIN}`,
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

  const selected = items.find(item => item.storage_key === options?.key);
  const removing = selected && !selected.is_active && selected.mode === "remote" && options?.confirmRemove;
  const adding = showAddForm && !selected;
  const canReturnFromAdd = hasSavedRemotes || (initialMode === "switch" && showSoloInviteOption);
  const showBack = selected || (adding && canReturnFromAdd);
  const title = removing
    ? text("从这台电脑移除团队？", "Remove crew from this computer?")
    : selected ? text("团队选项", "Crew options")
    : adding ? text("加入团队", "Join a team") : text("切换团队", "Switch crew");

  function renderTeam(item: DesktopWorkspaceItem) {
    const local = item.mode === "solo";
    const name = workspaceName(item);
    const color = colorForAgentSeed(name);
    const account = item.account_display_name || (item.account_username ? `@${item.account_username}` : null);
    const subtitle = local
      ? [text("由本机托管", "Hosted on this computer"), item.account_display_name].filter(Boolean).join(" · ")
      : item.has_session ? account || text("已登录", "Signed in") : text("未登录", "Signed out");
    return (
      <div className="desktop-workspace-identity">
        <span aria-hidden="true" className="desktop-workspace-mark"
          style={local ? undefined : { background: color, color: foregroundForAvatar(color) }}>
          {local ? <Laptop size={21} /> : Array.from(name).slice(0, 2).join("")}
        </span>
        <div className="desktop-workspace-name">
          <strong><bdi>{name}</bdi></strong>
          <div className="desktop-workspace-sub">
            <bdi>{subtitle}</bdi>
            {item.node_managed && <span>
              <i className={item.node_online ? "desktop-status-dot online" : "desktop-status-dot"} />
              {item.node_online ? text("节点在线", "Node online") : text("节点未启动", "Node stopped")}
            </span>}
          </div>
        </div>
      </div>
    );
  }

  function workspaceName(item: DesktopWorkspaceItem) {
    return item.team_name || (item.mode === "solo" ? text("本机团队", "Local crew") : new URL(item.im_origin).host);
  }

  function back() {
    setError(null);
    if (selected) setOptions(null);
    else setShowAddForm(false);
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
          {showBack && !removing && (
            <button type="button" className="desktop-workspace-icon" disabled={busy}
              aria-label={text("返回", "Back")} onClick={back}>
              <ArrowLeft size={18} aria-hidden="true" />
            </button>
          )}
          <h2 id="desktop-workspace-switch-title">{title}</h2>
          <button type="button" className="desktop-workspace-icon" disabled={busy}
            aria-label={text("关闭", "Close")} onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {selected && (
          <div className="desktop-workspace-details">
            {renderTeam(selected)}
            {removing ? (
              <div className="desktop-workspace-remove-confirm"
                data-testid={`desktop-workspace-remove-confirm-${selected.storage_key}`}>
                <p>
                  {text("你不会退出团队，聊天记录和团队数据都会保留。", "You’ll remain a member. Chats and crew data will be kept. ")}
                  {selected.node_managed && text("这台电脑会停止为该团队运行助手。", "Assistants for this crew will stop running here. ")}
                  {text("下次在这台电脑上使用该团队时，需要重新登录。", "You’ll need to sign in again on this computer.")}
                </p>
                <div className="desktop-action-row">
                  <button type="button" className="desktop-btn" disabled={busy} autoFocus
                    onClick={() => { setOptions({ key: selected.storage_key }); setError(null); }}>
                    {text("取消", "Cancel")}
                  </button>
                  <button type="button" className="desktop-btn desktop-workspace-remove-confirm-button"
                    disabled={busy} data-testid={`desktop-workspace-confirm-remove-${selected.storage_key}`}
                    onClick={() => void handleConfirmRemove(selected.storage_key)}>
                    {text("确认移除", "Remove")}
                  </button>
                </div>
              </div>
            ) : (
              <>
                {selected.mode === "remote" && (
                  <div className="desktop-workspace-address">
                    {text("团队地址", "Crew address")} <bdi>{selected.im_origin}</bdi>
                  </div>
                )}
                {selected.node_managed && (
                  <label className="desktop-workspace-keepalive">
                    {text("后台保持节点在线", "Keep node online in background")}
                    <input type="checkbox" checked={selected.keep_alive_in_background} disabled={busy}
                      data-testid={`desktop-workspace-keepalive-${selected.storage_key}`}
                      onChange={() => void handleToggleKeepAlive(selected)} />
                  </label>
                )}
                {selected.mode === "remote" && !selected.is_active && (
                  <button type="button" className="desktop-workspace-remove" disabled={busy}
                    data-testid={`desktop-workspace-remove-${selected.storage_key}`}
                    onClick={() => setOptions({ key: selected.storage_key, confirmRemove: true })}>
                    <Trash2 size={16} aria-hidden="true" />
                    {text("从这台电脑移除", "Remove from this computer")}
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {!selected && !adding && <LanEntry mode="workspace" onOpen={onClose} />}
        {!selected && (!adding || !hasSavedRemotes) && items.length > 0 && (
          <div className="desktop-workspace-list" data-testid="desktop-workspace-list">
            {items.map(item => {
              const local = item.mode === "solo";
              const name = workspaceName(item);
              return (
                <div key={item.storage_key} className={`desktop-workspace-item${item.is_active ? " is-active" : ""}`}
                  data-testid={local ? "desktop-switch-solo-card" : `desktop-workspace-item-${item.storage_key}`}>
                  {renderTeam(item)}
                  {item.is_active ? (
                    <span className="desktop-workspace-current">
                      <Check size={16} strokeWidth={2.4} aria-hidden="true" />
                      {text("当前团队", "Current crew")}
                    </span>
                  ) : (
                    <button type="button" className="desktop-workspace-switch" disabled={busy}
                      aria-description={name}
                      data-testid={local ? "desktop-confirm-switch-solo" : `desktop-switch-workspace-${item.storage_key}`}
                      onClick={() => local ? void handleSwitchToSolo() : void handleSwitchToOrigin(item.im_origin)}>
                      {text("切换", "Switch")}
                    </button>
                  )}
                  {(!local || item.node_managed) && (
                    <button type="button" className="desktop-workspace-icon" disabled={busy}
                      aria-label={text(`${name}的更多选项`, `More options for ${name}`)}
                      onClick={() => setOptions({ key: item.storage_key })}>
                      <Ellipsis size={19} aria-hidden="true" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {!selected && !adding && showSoloInviteOption && (
          <button
            type="button"
            className="desktop-workspace-add"
            data-testid="desktop-workspace-invite-teammates"
            disabled={busy}
            onClick={() => {
              onClose();
              openSoloTeamInviteDialog();
            }}
          >
            <UserPlus size={19} aria-hidden="true" />
            {isSoloPersonalOnly
              ? text("邀请同事，开启小团队", "Invite teammates")
              : text("邀请同事加入当前团队", "Invite teammates")}
          </button>
        )}

        {!selected && (hasSavedRemotes || (initialMode === "switch" && showSoloInviteOption)) && !adding && (
          <button type="button" className="desktop-workspace-add" data-testid="desktop-toggle-add-team"
            disabled={busy} onClick={() => {
              setError(null);
              setShowAddForm(true);
              if (!soloMode && draft === currentOrigin) setDraft("");
            }}>
            <Plus size={19} aria-hidden="true" />
            {hasSavedRemotes ? text("加入新团队", "Join new team") : text("加入其他团队", "Join another team")}
          </button>
        )}

        {adding && (
          <div className="desktop-workspace-add-box">
            {items.length === 0 && !soloMode && soloAvailable && (
              <div className="desktop-workspace-item" data-testid="desktop-switch-solo-card">
                <strong>{text("本机团队", "Local crew")}</strong>
                <button type="button" className="desktop-workspace-switch" data-testid="desktop-confirm-switch-solo"
                  disabled={busy} onClick={() => void handleSwitchToSolo()}>{text("切换", "Switch")}</button>
              </div>
            )}
            <div className="local-field" style={{ marginBottom: 8 }}>
              <label htmlFor="desktop-workspace-remote-url">
                {text("团队地址或邀请链接", "Team address or invitation link")}
              </label>
              <input
                id="desktop-workspace-remote-url"
                autoFocus
                onFocus={selectOfficialOrigin}
                onClick={selectOfficialOrigin}
                className="desktop-text-input"
                value={draft}
                placeholder={text("粘贴邀请链接或输入团队地址", "Paste an invite link or enter a crew address")}
                disabled={busy}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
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

        {adding && (
          <div className="desktop-action-row desktop-modal-sticky-footer" style={{ justifyContent: "flex-end" }}>
            <button type="button" className="desktop-btn" disabled={busy} onClick={canReturnFromAdd ? back : onClose}>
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
