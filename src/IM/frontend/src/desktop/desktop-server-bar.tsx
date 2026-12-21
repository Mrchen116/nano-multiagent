import { useEffect, useState } from "react";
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
import "./desktop.css";

/** Inline server-origin & multi-workspace switcher rendered inside Login/Register/Setup/Pair/Recovery cards on Crewden Desktop. */
export function DesktopServerBar({ showProxyAction = false }: { showProxyAction?: boolean } = {}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text = (cn: string, en: string) => (zh ? cn : en);
  const currentOrigin = getDesktopImOrigin();
  const soloAvailable = isDesktopSoloAvailable() && !isDesktopSoloMode();
  const [editing, setEditing] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [savedWorkspaces, setSavedWorkspaces] = useState<DesktopWorkspaceItem[]>([]);
  const [draft, setDraft] = useState(currentOrigin ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!editing || !isDesktopClient()) return;
    let cancelled = false;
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
  }, [editing]);

  if (!isDesktopClient() || !currentOrigin) return null;

  const currentSecurity = classifyDesktopImOrigin(currentOrigin);
  const draftSecurity = classifyDesktopImOrigin(draft);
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
      setError(text("请输入有效的 IM 服务地址", "Enter a valid IM server URL"));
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
          "请输入不含子路径或查询参数的完整 http(s):// 服务根地址（例如 https://im.example.com）",
          "Enter a valid scheme://host[:port] server origin without path or query",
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
                  <span
                    className={`desktop-status-dot${ws.node_online ? " online" : ""}`}
                  />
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
                setDraft(e.target.value);
                setError(null);
              }}
            />
          </div>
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
        <span style={{ color: "var(--im-text-muted)" }}>
          {text("当前服务：", "Server: ")}
        </span>
        <code>{currentOrigin}</code>
        {currentSecurity.kind === "private_http" && (
          <span className="desktop-chip warn" data-testid="desktop-private-http-badge">
            {text("内网 HTTP", "Private HTTP")}
          </span>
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
            setDraft(currentOrigin);
            setError(null);
            setEditing(true);
          }}
        >
          {text("切换服务", "Switch server")}
        </button>
      </div>
    </div>
  );
}
