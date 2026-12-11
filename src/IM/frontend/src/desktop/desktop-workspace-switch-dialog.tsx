import { useCallback, useEffect, useState } from "react";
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
import "./desktop.css";

export interface DesktopWorkspaceSwitchDialogProps {
  open: boolean;
  onClose: () => void;
}

/** Modal dialog for managing and 1-click switching across `个人空间` and multiple Team workspaces on Crewden Desktop. */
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
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmRemoveKey, setConfirmRemoveKey] = useState<string | null>(null);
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
    setRenamingKey(null);
    setConfirmRemoveKey(null);
    setShowAddForm(false);
    void loadWorkspaces();
  }, [open, soloMode, rememberedRemote, currentOrigin, loadWorkspaces]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, busy, onClose]);

  if (!open || !isDesktopClient()) return null;

  const draftSecurity = classifyDesktopImOrigin(draft);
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

  async function handleConnectRemote() {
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
          : text("无法切换到个人空间", "Could not switch to personal space"),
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

  async function handleSaveRename(storageKey: string) {
    setBusy(true);
    setError(null);
    try {
      const next = await manageDesktopWorkspaces({
        action: "update",
        storage_key: storageKey,
        label: renameDraft.trim(),
      });
      setItems(next.items);
      setRenamingKey(null);
      window.dispatchEvent(new CustomEvent("crewden:workspaces-updated"));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("重命名空间失败", "Could not rename workspace"),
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
      setConfirmRemoveKey(null);
      if (!next.items.some((w) => w.mode === "remote")) {
        setShowAddForm(true);
      }
      window.dispatchEvent(new CustomEvent("crewden:workspaces-updated"));
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("移除团队空间失败", "Could not remove team workspace"),
      );
    } finally {
      setBusy(false);
    }
  }

  function renderNodeStatusBadge(item: DesktopWorkspaceItem) {
    const online =
      item.node_online || (item.mode === "solo" && item.solo_running);
    if (online) {
      return (
        <span className="desktop-chip online">
          <span className="desktop-status-dot online" />
          {text("节点在线", "Node online")}
        </span>
      );
    }
    if (item.node_managed) {
      return (
        <span className="desktop-chip muted">
          <span className="desktop-status-dot" />
          {text("节点未启动", "Node stopped")}
        </span>
      );
    }
    return (
      <span className="desktop-chip muted">
        {text("未连接节点", "Node not connected")}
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
        <h2 id="desktop-workspace-switch-title" style={{ marginTop: 0 }}>
          {soloMode && !hasSavedRemotes
            ? text("加入团队", "Join a team")
            : text("切换空间", "Switch workspace")}
        </h2>
        <p
          style={{
            fontSize: 13.5,
            lineHeight: 1.6,
            color: "var(--im-text-muted)",
            margin: "6px 0 14px",
          }}
        >
          {text(
            "个人空间与多个团队空间的登录状态、聊天记录和本机节点相互独立保留，随时一键切换。",
            "Sign-ins, chat history, and local nodes stay isolated across your personal space and team workspaces.",
          )}
        </p>

        {items.length > 0 ? (
          <div
            className="desktop-workspace-list"
            data-testid="desktop-workspace-list"
          >
            {items.map((item) => {
              const isSoloItem = item.mode === "solo";
              const isRenaming = renamingKey === item.storage_key;
              const isConfirmingRemove = confirmRemoveKey === item.storage_key;
              const accountLabel = isSoloItem
                ? item.account_display_name || text("本机空间", "Local space")
                : item.has_session
                  ? item.account_display_name ||
                    (item.account_username
                      ? `@${item.account_username}`
                      : text("已登录", "Signed in"))
                  : null;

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
                      {isRenaming ? (
                        <div className="desktop-workspace-rename-row">
                          <input
                            className="desktop-text-input"
                            aria-label={text("空间名称", "Workspace name")}
                            value={renameDraft}
                            maxLength={80}
                            disabled={busy}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void handleSaveRename(item.storage_key);
                              } else if (e.key === "Escape") {
                                setRenamingKey(null);
                              }
                            }}
                            onChange={(e) => setRenameDraft(e.target.value)}
                          />
                          <button
                            type="button"
                            className="desktop-btn primary compact"
                            disabled={busy}
                            onClick={() => void handleSaveRename(item.storage_key)}
                          >
                            {text("保存", "Save")}
                          </button>
                          <button
                            type="button"
                            className="desktop-btn compact"
                            disabled={busy}
                            onClick={() => setRenamingKey(null)}
                          >
                            {text("取消", "Cancel")}
                          </button>
                        </div>
                      ) : (
                        <div className="desktop-workspace-title-row">
                          <strong>{item.label}</strong>
                          {item.is_active && (
                            <span className="desktop-chip">
                              {text("当前空间", "Current")}
                            </span>
                          )}
                          {renderNodeStatusBadge(item)}
                          {accountLabel ? (
                            <span className="desktop-chip muted">
                              {accountLabel}
                            </span>
                          ) : (
                            <span className="desktop-chip warn">
                              {text("未登录", "Signed out")}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="desktop-workspace-sub">
                        {isSoloItem
                          ? text(
                              "个人对话与私人助手仅保存在本机",
                              "Personal chats and assistants stay local",
                            )
                          : item.im_origin}
                      </div>
                    </div>

                    {!item.is_active && (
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
                        {isSoloItem
                          ? text("回到个人空间", "Back to personal space")
                          : text("切换", "Switch")}
                      </button>
                    )}
                  </div>

                  <div className="desktop-workspace-item-footer">
                    <label className="desktop-workspace-keepalive">
                      <input
                        type="checkbox"
                        checked={item.keep_alive_in_background}
                        disabled={busy}
                        data-testid={`desktop-workspace-keepalive-${item.storage_key}`}
                        onChange={() => void handleToggleKeepAlive(item)}
                      />
                      <span>
                        {text("后台保持节点在线", "Keep node online in background")}
                      </span>
                    </label>

                    <div className="desktop-workspace-meta-actions">
                      {!isRenaming && (
                        <button
                          type="button"
                          className="desktop-btn subtle compact"
                          disabled={busy}
                          data-testid={`desktop-workspace-rename-${item.storage_key}`}
                          onClick={() => {
                            setRenamingKey(item.storage_key);
                            setRenameDraft(item.label);
                            setConfirmRemoveKey(null);
                          }}
                        >
                          {text("重命名", "Rename")}
                        </button>
                      )}
                      {!isSoloItem && !item.is_active && (
                        <button
                          type="button"
                          className="desktop-btn subtle compact"
                          style={{ color: "var(--im-danger, #c53030)" }}
                          disabled={busy}
                          data-testid={`desktop-workspace-remove-${item.storage_key}`}
                          onClick={() => {
                            setConfirmRemoveKey(
                              isConfirmingRemove ? null : item.storage_key,
                            );
                            setRenamingKey(null);
                          }}
                        >
                          {text("移除", "Remove")}
                        </button>
                      )}
                    </div>
                  </div>

                  {isConfirmingRemove && (
                    <div
                      className="desktop-workspace-remove-confirm"
                      data-testid={`desktop-workspace-remove-confirm-${item.storage_key}`}
                    >
                      <p>
                        {text(
                          "仅从本机列表移除并断开本机节点，不影响团队服务器上的数据。",
                          "Removes this workspace from your local list and disconnects the local node without affecting data on the team server.",
                        )}
                      </p>
                      <div className="desktop-action-row" style={{ gap: 6 }}>
                        <button
                          type="button"
                          className="desktop-btn compact"
                          disabled={busy}
                          onClick={() => setConfirmRemoveKey(null)}
                        >
                          {text("取消", "Cancel")}
                        </button>
                        <button
                          type="button"
                          className="desktop-btn primary compact"
                          style={{
                            background: "var(--im-danger, #c53030)",
                            borderColor: "var(--im-danger, #c53030)",
                          }}
                          disabled={busy}
                          data-testid={`desktop-workspace-confirm-remove-${item.storage_key}`}
                          onClick={() =>
                            void handleConfirmRemove(item.storage_key)
                          }
                        >
                          {text("确认移除", "Remove")}
                        </button>
                      </div>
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
              <strong>{text("个人空间", "Personal space")}</strong>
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
                  : text("回到个人空间", "Back to personal space")}
              </button>
            </div>
          )
        )}

        {hasSavedRemotes && !addFormExpanded ? (
          <div style={{ marginTop: 12 }}>
            <button
              type="button"
              className="desktop-btn compact"
              data-testid="desktop-toggle-add-team"
              disabled={busy}
              onClick={() => {
                setShowAddForm(true);
                if (!soloMode && draft === currentOrigin) {
                  setDraft("");
                }
              }}
            >
              {text("+ 加入新团队", "+ Join new team")}
            </button>
          </div>
        ) : (
          <div className="desktop-workspace-add-box">
            <div className="local-field" style={{ marginBottom: 8 }}>
              <label htmlFor="desktop-workspace-remote-url">
                {hasSavedRemotes
                  ? text("加入新团队", "Join new team")
                  : soloMode
                    ? text("团队地址", "Team address")
                    : text("切换到其他团队", "Switch to another team")}
              </label>
              <input
                id="desktop-workspace-remote-url"
                className="desktop-text-input"
                value={draft}
                placeholder="https://im.your-team.com"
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

        <div
          className="desktop-action-row desktop-modal-sticky-footer"
          style={{ justifyContent: "flex-end" }}
        >
          <button
            type="button"
            className="desktop-btn"
            disabled={busy}
            onClick={onClose}
          >
            {text("取消", "Cancel")}
          </button>
          {addFormExpanded && (
            <button
              type="button"
              className="desktop-btn primary"
              data-testid="desktop-confirm-connect-remote"
              disabled={busy}
              onClick={() => void handleConnectRemote()}
            >
              {busy
                ? text("正在连接…", "Connecting…")
                : soloMode
                  ? text("前往登录", "Continue to sign in")
                  : text("切换并继续", "Switch & continue")}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
