import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ChevronRight, Globe, Laptop, X } from "lucide-react";
import { isImeComposing } from "../features/chat/ime-guard";
import { useTranslation } from "../i18n";
import {
  applyDesktopWorkspaceSwitchContext,
  getDesktopWorkspaces,
  switchDesktopServer,
  switchDesktopToSolo,
  type DesktopWorkspaceItem,
} from "./desktop-api";
import {
  OFFICIAL_IM_ORIGIN,
  classifyDesktopImOrigin,
  getDesktopImOrigin,
  isDesktopClient,
  isDesktopSoloAvailable,
  isDesktopSoloMode,
} from "./desktop-context";
import { DesktopWorkspaceSwitchDialog } from "./desktop-workspace-switch-dialog";
import { openDesktopNetworkProxyDialog } from "./desktop-network-proxy-dialog";
import { formatInviteInputDisplay, joinDesktopInvite, parseTeamInviteInput, type TeamInviteTarget } from "./team-invite";
import "./desktop.css";

/** Inline server-origin & multi-workspace switcher rendered inside Login/Register/Setup/Pair/Recovery cards on Crewden Desktop. */
export function DesktopServerBar({
  showProxyAction = false,
  teamName,
}: {
  showProxyAction?: boolean;
  teamName?: string;
} = {}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const currentOrigin = getDesktopImOrigin();
  const soloAvailable = isDesktopSoloAvailable() && !isDesktopSoloMode();
  const normalizedTeamName = teamName?.trim() || "";
  const [editing, setEditing] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [savedWorkspaces, setSavedWorkspaces] = useState<DesktopWorkspaceItem[]>([]);
  const [draft, setDraft] = useState(currentOrigin ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing || !isDesktopClient()) return;
    let cancelled = false;
    if (!normalizedTeamName) {
      window.setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 0);
    }
    void getDesktopWorkspaces()
      .then((snap) => {
        if (!cancelled) setSavedWorkspaces(snap.items);
      })
      .catch(() => {
        if (!cancelled) setSavedWorkspaces([]);
      });
    return () => {
      cancelled = true;
    };
  }, [editing, normalizedTeamName]);

  useEffect(() => {
    if (!editing || !normalizedTeamName) return;
    const onKey = (event: KeyboardEvent) => {
      if (isImeComposing(event) || dialogOpen) return;
      if (event.key === "Escape" && !saving) {
        setDraft("");
        setError(null);
        setEditing(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, normalizedTeamName, saving, dialogOpen]);

  if (!isDesktopClient() || !currentOrigin) return null;

  let draftInvite: TeamInviteTarget | null = null;
  if (/^https?:\/\//i.test(draft.trim())) {
    try {
      draftInvite = parseTeamInviteInput(draft, currentOrigin);
    } catch {
      draftInvite = null;
    }
  }
  const currentSecurity = classifyDesktopImOrigin(currentOrigin);
  const draftSecurity = classifyDesktopImOrigin(draftInvite?.origin ?? draft);
  const matchedSavedTeam = draftInvite
    ? savedWorkspaces.find((w) => w.im_origin === draftInvite.origin)?.team_name
    : undefined;
  const inviteDisplayName = matchedSavedTeam || draftInvite?.teamName;
  const otherSavedRemotes = savedWorkspaces.filter(
    (w) => w.mode === "remote" && !w.is_active,
  );

  async function switchToRemote(targetOrigin: string) {
    setSaving(true);
    setError(null);
    try {
      const updated = await switchDesktopServer(targetOrigin);
      applyDesktopWorkspaceSwitchContext(updated);
      window.location.assign("/login");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("无法切换服务地址", "Could not switch server address"),
      );
    } finally {
      setSaving(false);
    }
  }

  async function save() {
    const trimmed = draft.trim().replace(/\/+$/, "");
    if (!trimmed) {
      setError(
        text(
          "请输入有效的服务地址或粘贴团队邀请链接",
          "Enter a valid server URL or paste a crew invite link",
        ),
      );
      return;
    }
    if (draftInvite) {
      setSaving(true);
      setError(null);
      try {
        await joinDesktopInvite(draftInvite.origin, draftInvite.code, draftInvite.agentId);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : text("无法加入该邀请团队", "Could not join the invited crew"),
        );
        setSaving(false);
      }
      return;
    }
    const check = classifyDesktopImOrigin(trimmed);
    if (check.kind === "rejected_public_http") {
      setError(
        text(
          "官方与公网 IM 服务必须使用 https:// 加密连接（仅本机回环或局域网私有地址允许 http://）",
          "Official and public IM servers require https:// (http:// is allowed only for loopback or private LAN)",
        ),
      );
      return;
    }
    if (check.kind === "invalid" || !check.normalizedOrigin) {
      setError(
        text(
          "请输入不含子路径或查询参数的完整 http(s):// 服务根地址（例如 https://im.example.com），或粘贴完整团队邀请链接",
          "Enter a valid scheme://host[:port] server origin or paste a full crew invitation link",
        ),
      );
      return;
    }
    await switchToRemote(check.normalizedOrigin);
  }

  async function switchToSolo() {
    setSaving(true);
    setError(null);
    try {
      const updated = await switchDesktopToSolo();
      applyDesktopWorkspaceSwitchContext(updated);
      window.location.assign("/");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("无法切换到本机团队", "Could not switch to local crew"),
      );
    } finally {
      setSaving(false);
    }
  }

  if (editing && normalizedTeamName) {
    let currentHost = currentOrigin;
    try {
      currentHost = new URL(currentOrigin).host;
    } catch {
      currentHost = currentOrigin;
    }
    const modal = createPortal(
      <div
        className="desktop-space-modal-backdrop"
        onClick={(event) => {
          if (event.target === event.currentTarget && !saving) {
            setDraft("");
            setError(null);
            setEditing(false);
          }
        }}
      >
        <div
          className="desktop-space-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="desktop-space-modal-title"
          data-testid="desktop-server-editor"
        >
          <header className="desktop-space-modal-head">
            <h2 id="desktop-space-modal-title">{text("切换空间", "Switch crew")}</h2>
            <button
              type="button"
              className="desktop-space-modal-close"
              aria-label={text("关闭", "Close")}
              disabled={saving}
              onClick={() => {
                setDraft("");
                setError(null);
                setEditing(false);
              }}
            >
              <X size={16} />
            </button>
          </header>

          <div className="desktop-space-list">
            <div className="desktop-space-row is-current">
              <span className="desktop-space-icon is-current" aria-hidden="true">
                <Globe size={16} />
              </span>
              <span className="desktop-space-copy">
                <strong>{normalizedTeamName}</strong>
                <small>{currentHost}</small>
              </span>
              <span className="desktop-space-badge">{text("当前", "Current")}</span>
            </div>

            {soloAvailable && (
              <button
                type="button"
                className="desktop-space-row is-clickable"
                data-testid="desktop-switch-to-solo-btn"
                disabled={saving}
                onClick={() => void switchToSolo()}
              >
                <span className="desktop-space-icon" aria-hidden="true">
                  <Laptop size={16} />
                </span>
                <span className="desktop-space-copy">
                  <strong>{text("本机团队 · 私密独享", "Local crew · Private")}</strong>
                  <small>
                    {text(
                      "不连接公共服务器，消息与数据完全留在自己电脑；日后也可随时邀请信任的同事组建私密小团队",
                      "No shared server — messages and data stay strictly on your computer. Invite trusted teammates anytime.",
                    )}
                  </small>
                </span>
                <ChevronRight size={15} className="desktop-space-chevron" aria-hidden="true" />
              </button>
            )}

            {otherSavedRemotes.map((ws) => (
              <button
                key={ws.storage_key}
                type="button"
                className="desktop-space-row is-clickable"
                data-testid={`desktop-server-bar-quick-${ws.storage_key}`}
                disabled={saving}
                onClick={() => void switchToRemote(ws.im_origin)}
              >
                <span className="desktop-space-icon" aria-hidden="true">
                  <Globe size={16} />
                </span>
                <span className="desktop-space-copy">
                  <strong>{ws.team_name || new URL(ws.im_origin).hostname}</strong>
                  <small>{new URL(ws.im_origin).host}</small>
                </span>
                <ChevronRight size={15} className="desktop-space-chevron" aria-hidden="true" />
              </button>
            ))}
          </div>

          <div className="desktop-space-divider" />

          <div className="desktop-space-join-section">
            <label className="desktop-space-join-label" htmlFor="desktop-server-origin-input">
              {text("加入其他团队", "Join another crew")}
            </label>
            <div className="desktop-space-join-row">
              <input
                id="desktop-server-origin-input"
                ref={inputRef}
                className="desktop-text-input"
                value={draft}
                aria-label={text("IM 服务地址", "IM server address")}
                placeholder={text("粘贴邀请链接，或输入团队地址", "Paste invite link or server URL")}
                disabled={saving}
                onKeyDown={(e) => {
                  if (isImeComposing(e)) return;
                  if (e.key === "Enter" && draft.trim()) {
                    e.preventDefault();
                    void save();
                  }
                }}
                onChange={(e) => {
                  setDraft(formatInviteInputDisplay(e.target.value));
                  setError(null);
                }}
              />
              <button
                type="button"
                className="desktop-btn primary"
                disabled={saving || !draft.trim()}
                onClick={() => void save()}
              >
                {saving
                  ? text("切换中…", "Switching…")
                  : draftInvite
                    ? text("前往加入", "Join")
                    : text("前往", "Go")}
              </button>
            </div>

            {draftInvite && !error && (
              <div className="desktop-invite-detected" data-testid="desktop-server-bar-invite-preview">
                <strong>
                  {inviteDisplayName
                    ? text(`即将加入「${inviteDisplayName}」`, `Joining "${inviteDisplayName}"`)
                    : text(`即将前往 ${new URL(draftInvite.origin).host}`, `Going to ${new URL(draftInvite.origin).host}`)}
                </strong>
                <span>{new URL(draftInvite.origin).host}</span>
              </div>
            )}

            {draft.trim() && draftSecurity.kind === "private_http" && !error && (
              <p className="desktop-space-subtle-note" data-testid="desktop-private-http-hint">
                {text(
                  "该地址使用内网 HTTP 明文连接，仅建议在可信局域网内使用。",
                  "Private LAN HTTP (unencrypted) — use only on a trusted network.",
                )}
              </p>
            )}

            {error && (
              <p className="node-form-error" role="alert" style={{ margin: "6px 0 0" }}>
                {error}
              </p>
            )}
          </div>

          <footer className="desktop-space-modal-foot">
            <button
              type="button"
              className="desktop-space-foot-link"
              data-testid="desktop-server-bar-proxy-btn"
              disabled={saving}
              onClick={() => openDesktopNetworkProxyDialog()}
            >
              {text("网络代理设置", "Network proxy")}
            </button>
            {otherSavedRemotes.length > 0 && (
              <button
                type="button"
                className="desktop-space-foot-link"
                data-testid="desktop-open-workspaces-dialog-btn"
                disabled={saving}
                onClick={() => setDialogOpen(true)}
              >
                {text("管理全部空间…", "Manage crews…")}
              </button>
            )}
          </footer>
        </div>
      </div>,
      document.body,
    );

    return (
      <>
        <div className="desktop-server-bar" data-testid="desktop-server-bar">
          <div className="desktop-server-bar-info">
            <span style={{ color: "var(--im-text-muted)" }}>
              {text("当前空间：", "Crew: ")}
            </span>
            <strong className="desktop-server-bar-name" title={currentOrigin}>
              {normalizedTeamName}
            </strong>
          </div>
          <div className="desktop-action-row" style={{ gap: 4 }}>
            <button
              type="button"
              className="desktop-btn subtle compact"
              onClick={() => {
                setDraft("");
                setError(null);
                setEditing(true);
              }}
            >
              {text("切换空间", "Switch crew")}
            </button>
          </div>
        </div>
        {modal}
        <DesktopWorkspaceSwitchDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
        />
      </>
    );
  }

  if (editing) {
    return (
      <>
        <div className="desktop-server-callout" data-testid="desktop-server-editor">
          <div className="desktop-server-editor-head" style={{ gap: 6 }}>
            <div className="desktop-action-row" style={{ gap: 6 }}>
              <strong>
                {soloAvailable
                  ? text("服务地址", "Server")
                  : text("连接到的 IM 服务地址", "Target IM server address")}
              </strong>
              <button
                type="button"
                className="desktop-btn subtle compact"
                data-testid="desktop-server-bar-proxy-btn"
                disabled={saving}
                onClick={() => openDesktopNetworkProxyDialog()}
              >
                {text("网络代理", "Network proxy")}
              </button>
            </div>
            <div className="desktop-action-row" style={{ gap: 6 }}>
              {soloAvailable && (
                <button
                  type="button"
                  className="desktop-btn compact"
                  data-testid="desktop-switch-to-solo-btn"
                  disabled={saving}
                  onClick={() => void switchToSolo()}
                >
                  {text("回到本机团队", "Local crew")}
                </button>
              )}
              <button
                type="button"
                className="desktop-btn compact"
                disabled={saving}
                onClick={() => {
                  setDraft(currentOrigin);
                  setError(null);
                  setEditing(false);
                }}
              >
                {text("取消", "Cancel")}
              </button>
              <button
                type="button"
                className="desktop-btn primary compact"
                disabled={saving}
                onClick={() => void save()}
              >
                {saving
                  ? text("正在切换…", "Switching…")
                  : draftInvite
                    ? text("前往并加入", "Join crew")
                    : text("保存切换", "Save & switch")}
              </button>
            </div>
          </div>

          {otherSavedRemotes.length > 0 && (
            <div
              className="desktop-action-row"
              style={{ gap: 6, marginTop: 8 }}
              data-testid="desktop-server-bar-saved-list"
            >
              {otherSavedRemotes.map((ws) => (
                <button
                  key={ws.storage_key}
                  type="button"
                  className="desktop-btn compact"
                  data-testid={`desktop-server-bar-quick-${ws.storage_key}`}
                  disabled={saving}
                  onClick={() => void switchToRemote(ws.im_origin)}
                >
                  {ws.team_name || new URL(ws.im_origin).hostname}
                </button>
              ))}
              <button
                type="button"
                className="desktop-btn compact"
                data-testid="desktop-open-workspaces-dialog-btn"
                disabled={saving}
                onClick={() => setDialogOpen(true)}
              >
                {text("管理空间…", "Workspaces…")}
              </button>
            </div>
          )}

          <div className="local-field" style={{ margin: "8px 0 0" }}>
            <input
              id="desktop-server-origin-input"
              ref={inputRef}
              className="desktop-text-input"
              value={draft}
              aria-label={text("IM 服务地址", "IM server address")}
              placeholder={OFFICIAL_IM_ORIGIN}
              disabled={saving}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return;
                if (e.key === "Enter") {
                  e.preventDefault();
                  void save();
                } else if (e.key === "Escape" && !saving) {
                  setDraft(currentOrigin);
                  setError(null);
                  setEditing(false);
                }
              }}
              onChange={(e) => {
                setDraft(formatInviteInputDisplay(e.target.value));
                setError(null);
              }}
            />
          </div>

          {draftInvite && !error && (
            <div className="desktop-invite-detected" data-testid="desktop-server-bar-invite-preview">
              <strong>
                {inviteDisplayName
                  ? text(`将前往「${inviteDisplayName}」并进入受邀注册`, `Going to "${inviteDisplayName}" to join`)
                  : text(`将前往 ${new URL(draftInvite.origin).host} 并进入受邀注册`, `Going to ${new URL(draftInvite.origin).host} to join`)}
              </strong>
              {inviteDisplayName && <span>{new URL(draftInvite.origin).host}</span>}
            </div>
          )}

          {draftSecurity.kind === "private_http" && !error && (
            <p className="desktop-private-http-hint" data-testid="desktop-private-http-hint">
              {text(
                "内网 HTTP 未加密传输，仅建议在可信局域网环境连接。",
                "Unencrypted private LAN HTTP — use only on a trusted local network.",
              )}
            </p>
          )}
          {error && (
            <p className="node-form-error" role="alert" style={{ margin: "8px 0 0" }}>
              {error}
            </p>
          )}
        </div>
        <DesktopWorkspaceSwitchDialog
          open={dialogOpen}
          onClose={() => setDialogOpen(false)}
        />
      </>
    );
  }

  return (
    <div className="desktop-server-bar" data-testid="desktop-server-bar">
      <div className="desktop-server-bar-info">
        {normalizedTeamName ? (
          <>
            <span style={{ color: "var(--im-text-muted)" }}>
              {text("当前空间：", "Crew: ")}
            </span>
            <strong className="desktop-server-bar-name" title={currentOrigin}>
              {normalizedTeamName}
            </strong>
          </>
        ) : (
          <>
            <span style={{ color: "var(--im-text-muted)" }}>
              {text("当前服务：", "Server: ")}
            </span>
            <code>{currentOrigin}</code>
            {currentSecurity.kind === "private_http" && (
              <span className="desktop-chip warn" data-testid="desktop-private-http-badge">
                {text("内网 HTTP", "Private HTTP")}
              </span>
            )}
          </>
        )}
      </div>
      <div className="desktop-action-row" style={{ gap: 4 }}>
        {showProxyAction && (
          <button
            type="button"
            className="desktop-btn subtle compact"
            data-testid="desktop-server-bar-proxy-btn"
            onClick={() => openDesktopNetworkProxyDialog()}
          >
            {text("网络代理", "Network proxy")}
          </button>
        )}
        <button
          type="button"
          className="desktop-btn subtle compact"
          onClick={() => {
            setDraft(normalizedTeamName ? "" : currentOrigin);
            setError(null);
            setEditing(true);
          }}
        >
          {normalizedTeamName
            ? text("切换空间", "Switch crew")
            : text("切换服务", "Switch server")}
        </button>
      </div>
    </div>
  );
}

/** Low-friction footer shortcut on Desktop auth pages so users can jump straight to their own local crew. */
export function DesktopSoloSwitchFooterLink({ disabled = false }: { disabled?: boolean }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isDesktopClient() || !isDesktopSoloAvailable() || isDesktopSoloMode()) return null;

  async function handleSwitch() {
    if (disabled || switching) return;
    setSwitching(true);
    setError(null);
    try {
      const updated = await switchDesktopToSolo();
      applyDesktopWorkspaceSwitchContext(updated);
      window.location.assign("/");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("无法切换到本机团队", "Could not switch to local crew"),
      );
      setSwitching(false);
    }
  }

  return (
    <div className="desktop-solo-footer-entry" data-testid="desktop-solo-footer-entry">
      <span>{text("不想连公共服务器、只想自己用？", "Prefer not to connect to a shared server?")}</span>{" "}
      <button
        type="button"
        className="im-auth-inline-link"
        disabled={disabled || switching}
        onClick={() => void handleSwitch()}
      >
        {switching
          ? text("正在切换…", "Switching…")
          : text("切换到本机团队", "Switch to local crew")}
      </button>
      {error && (
        <span className="desktop-solo-footer-error" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
