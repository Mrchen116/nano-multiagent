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
          : text("无法连接该团队地址", "Could not connect to team address"),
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
        <h2 id="desktop-workspace-switch-title" style={{ marginTop: 0 }}>
          {soloMode
            ? text("加入团队", "Join a team")
            : text("切换空间", "Switch workspace")}
        </h2>
        <p
          style={{
            fontSize: 13.5,
            lineHeight: 1.65,
            color: "var(--im-text-muted)",
            margin: "6px 0 16px",
          }}
        >
          {soloMode
            ? text(
                "输入团队地址即可前往登录。你在这台电脑上的个人对话和助手会独立保留，随时可以切回。",
                "Enter your team address to sign in. Your personal conversations and assistants on this computer stay saved separately, and you can switch back anytime.",
              )
            : text(
                "当前团队的登录状态会独立保留，切换空间不会退出已有账号。",
                "Your current team sign-in stays saved separately without signing you out.",
              )}
        </p>

        {!soloMode && soloAvailable && (
          <div
            className="desktop-server-callout"
            style={{ marginBottom: 14 }}
            data-testid="desktop-switch-solo-card"
          >
            <strong>
              {text("个人空间", "Personal space")}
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
                "无需团队账号，直接在这台电脑上和你的个人助手协作。",
                "Work with your personal assistant directly on this computer.",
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
        )}

        <div className="local-field" style={{ marginBottom: 8 }}>
          <label htmlFor="desktop-workspace-remote-url">
            {soloMode
              ? text("团队地址", "Team address")
              : text("切换到其他团队", "Switch to another team")}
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

        <div className="desktop-action-row" style={{ justifyContent: "flex-end", marginTop: 20 }}>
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
              ? text("正在前往…", "Opening…")
              : soloMode
                ? text("前往登录", "Continue to sign in")
                : text("切换团队", "Switch team")}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
