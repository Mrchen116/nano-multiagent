import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "../i18n";
import {
  applyDesktopWorkspaceSwitchContext,
  switchDesktopServer,
  switchDesktopToSolo,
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

/** Modal dialog for bidirectional switching between Desktop Solo workspace and Remote team/self-hosted IM servers. */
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

  const [draft, setDraft] = useState(
    () => (soloMode ? rememberedRemote ?? "" : currentOrigin),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(soloMode ? rememberedRemote ?? "" : currentOrigin);
    setError(null);
    setBusy(false);
  }, [open, soloMode, rememberedRemote, currentOrigin]);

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

  async function handleConnectRemote() {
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
    setBusy(true);
    setError(null);
    try {
      const updated = await switchDesktopServer(check.normalizedOrigin);
      applyDesktopWorkspaceSwitchContext(updated);
      onClose();
      window.location.assign("/");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("无法切换服务地址", "Could not switch server address"),
      );
      setBusy(false);
    }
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
          : text("无法切换到本机工作区", "Could not switch to local workspace"),
      );
      setBusy(false);
    }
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
        className="desktop-bind-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="desktop-workspace-switch-title"
      >
        <span className="desktop-chip">
          {soloMode
            ? text("当前：本机个人工作区", "Current: Local workspace")
            : text("工作区与服务连接", "Workspace & server")}
        </span>
        <h2 id="desktop-workspace-switch-title">
          {soloMode
            ? text("连接团队 / 自建服务器", "Connect team / self-hosted server")
            : text("切换工作区或团队服务器", "Switch workspace or team server")}
        </h2>
        <p
          style={{
            fontSize: 13.5,
            lineHeight: 1.6,
            color: "var(--im-text-muted)",
            margin: "6px 0 14px",
          }}
        >
          {soloMode
            ? text(
                "连接团队或自建 IM 服务器后，本机个人工作区的聊天记录、模型配置与助手仍会独立保存在这台电脑上，随时可一键切回。",
                "Your local personal workspace conversations, models, and assistants stay saved on this computer and you can switch back anytime.",
              )
            : text(
                "当前团队服务器的登录状态与离线缓存会独立保留，切换工作区不会注销已有会话。",
                "Your current team server sign-in and offline caches stay saved separately without signing you out.",
              )}
        </p>

        {!soloMode && soloAvailable && (
          <div
            className="desktop-server-callout"
            style={{ marginBottom: 14 }}
            data-testid="desktop-switch-solo-card"
          >
            <strong>
              {text("本机个人工作区（免登录）", "Local personal workspace (no sign-in)")}
            </strong>
            <p
              style={{
                margin: "0 0 10px",
                fontSize: 12.5,
                lineHeight: 1.55,
                color: "var(--im-text-muted)",
              }}
            >
              {text(
                "无需注册账号或连接外部服务器，直接在这台电脑上与你的个人助手工作。",
                "Work with your personal assistant directly on this computer without external accounts.",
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
                : text("切换到本机工作区（免登录）", "Switch to local workspace")}
            </button>
          </div>
        )}

        <div className="local-field" style={{ marginBottom: 8 }}>
          <label htmlFor="desktop-workspace-remote-url">
            {soloMode
              ? text("团队 / 自建 IM 服务地址", "Team / self-hosted IM server URL")
              : text("连接到其他团队 / 自建服务器", "Connect to another team / self-hosted server")}
          </label>
          <input
            id="desktop-workspace-remote-url"
            className="desktop-text-input"
            value={draft}
            placeholder="https://im.crewden.work"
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
          <p className="desktop-private-http-hint" data-testid="desktop-workspace-private-http-hint">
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

        <div className="desktop-action-row" style={{ justifyContent: "flex-end", marginTop: 18 }}>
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
              ? text("正在切换…", "Switching…")
              : soloMode
                ? text("连接服务器", "Connect server")
                : text("保存并切换服务", "Save & switch")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
