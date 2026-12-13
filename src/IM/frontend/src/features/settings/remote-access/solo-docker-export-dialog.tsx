import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  exportDesktopSoloDockerArchive,
  revealDesktopSoloDockerArchive,
  type DesktopSoloDockerExportResponse,
  type DesktopSoloNetworkStatus,
} from "../../../desktop/desktop-api";
import { getDesktopPlatform } from "../../../desktop/desktop-context";
import { getCurrentLanguage } from "../../../i18n";

export interface SoloDockerExportDialogProps {
  open: boolean;
  onClose: () => void;
  currentUsername?: string | null;
  soloNetwork?: DesktopSoloNetworkStatus | null;
}

function formatArchiveSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Modal dialog for exporting a 7x24 standalone Docker migration archive from the local Solo workspace (`D3.1`). */
export function SoloDockerExportDialog({
  open,
  onClose,
  currentUsername,
  soloNetwork,
}: SoloDockerExportDialogProps) {
  const zh = getCurrentLanguage() === "zh";
  const text = (cn: string, en: string) => (zh ? cn : en);
  const isWindows = getDesktopPlatform() === "win32-x64";

  const prefilledUsername =
    currentUsername &&
    currentUsername.trim() !== "" &&
    currentUsername.trim().toLowerCase() !== "local"
      ? currentUsername.trim()
      : "";

  const prefilledPublicUrl =
    soloNetwork?.tailscale_enabled &&
    !soloNetwork.tailscale_error &&
    soloNetwork.tailscale_origin
      ? soloNetwork.tailscale_origin
      : "";

  const [adminUsername, setAdminUsername] = useState(prefilledUsername);
  const [adminPassword, setAdminPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [publicUrl, setPublicUrl] = useState(prefilledPublicUrl);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<DesktopSoloDockerExportResponse | null>(
    null,
  );
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [revealError, setRevealError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setAdminUsername(prefilledUsername);
    setAdminPassword("");
    setShowPassword(false);
    setPublicUrl(prefilledPublicUrl);
    setExporting(false);
    setError(null);
    setResult(null);
    setCopiedCmd(false);
    setRevealError(null);
  }, [open, prefilledUsername, prefilledPublicUrl]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !exporting) {
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, exporting, onClose]);

  if (!open) return null;

  async function handleExport(event: React.FormEvent) {
    event.preventDefault();
    if (exporting) return;
    const trimmedUser = adminUsername.trim();
    const trimmedUrl = publicUrl.trim().replace(/\/+$/, "");
    if (!trimmedUser) {
      setError(text("请填写管理员用户名", "Enter an administrator username"));
      return;
    }
    if (adminPassword.length < 8) {
      setError(
        text(
          "管理员登录密码长度至少为 8 位",
          "Administrator password must be at least 8 characters",
        ),
      );
      return;
    }
    if (!trimmedUrl) {
      setError(
        text(
          "请填写新团队服务器的访问地址",
          "Enter the server public access URL",
        ),
      );
      return;
    }
    if (!/^https?:\/\/[^/\s]+$/i.test(trimmedUrl)) {
      setError(
        text(
          "请输入以 https:// 或 http:// 开头的完整服务根地址（不含子路径）",
          "Enter a valid http(s)://host[:port] server origin without a subpath",
        ),
      );
      return;
    }

    setExporting(true);
    setError(null);
    try {
      const exported = await exportDesktopSoloDockerArchive({
        admin_username: trimmedUser,
        admin_password: adminPassword,
        public_url: trimmedUrl,
      });
      setResult(exported);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : text("导出 Docker 迁移包失败", "Failed to export Docker migration package"),
      );
    } finally {
      setExporting(false);
    }
  }

  async function handleReveal() {
    if (!result) return;
    setRevealError(null);
    try {
      await revealDesktopSoloDockerArchive(result.file_name);
    } catch (err) {
      setRevealError(
        err instanceof Error
          ? err.message
          : text("无法打开文件所在目录", "Could not reveal archive file"),
      );
    }
  }

  const commandText = result
    ? `tar -xzf ${result.file_name} && cd crewden-im-migration && docker compose up -d`
    : "";

  return createPortal(
    <div
      className="desktop-bind-overlay"
      style={{ zIndex: 1000 }}
      data-testid="solo-docker-export-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !exporting) {
          onClose();
        }
      }}
    >
      <div
        className="desktop-bind-card desktop-bridge-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="solo-docker-export-title"
      >
        <h2 id="solo-docker-export-title" style={{ marginTop: 0 }}>
          {result
            ? text("Docker 迁移包已生成", "Docker migration package ready")
            : text("导出 7×24 Docker 迁移包", "Export 7×24 Docker migration package")}
        </h2>

        {!result ? (
          <form onSubmit={(e) => void handleExport(e)}>
            <p
              style={{
                fontSize: 13.5,
                lineHeight: 1.6,
                color: "var(--im-text-muted)",
                margin: "6px 0 16px",
              }}
            >
              {text(
                "生成开箱即用的 Docker 迁移归档包，完整保留当前本机团队的所有聊天、图片与文件、头像以及已受邀同事账号，本机原有数据不受任何影响。",
                "Generate a ready-to-run Docker archive preserving 100% of chats, files/images, avatars, and invited teammates without modifying your local workspace.",
              )}
            </p>

            <div className="local-field" style={{ marginBottom: 12 }}>
              <label htmlFor="docker-export-username">
                {text("管理员用户名", "Admin username")}
              </label>
              <input
                id="docker-export-username"
                data-testid="docker-export-username-input"
                className="desktop-text-input"
                value={adminUsername}
                placeholder="admin"
                autoComplete="username"
                disabled={exporting}
                onChange={(e) => {
                  setAdminUsername(e.target.value);
                  setError(null);
                }}
              />
            </div>

            <div className="local-field" style={{ marginBottom: 12 }}>
              <label htmlFor="docker-export-password">
                {text("管理员登录密码（至少 8 位）", "Admin password (min 8 chars)")}
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  id="docker-export-password"
                  data-testid="docker-export-password-input"
                  type={showPassword ? "text" : "password"}
                  className="desktop-text-input"
                  value={adminPassword}
                  placeholder={text("设置新团队服务器的管理员密码", "Set admin password")}
                  autoComplete="new-password"
                  disabled={exporting}
                  onChange={(e) => {
                    setAdminPassword(e.target.value);
                    setError(null);
                  }}
                />
                <button
                  type="button"
                  className="desktop-btn compact"
                  data-testid="docker-export-password-toggle"
                  disabled={exporting}
                  onClick={() => setShowPassword((prev) => !prev)}
                >
                  {showPassword ? text("隐藏", "Hide") : text("显示", "Show")}
                </button>
              </div>
            </div>

            <div className="local-field" style={{ marginBottom: 8 }}>
              <label htmlFor="docker-export-public-url">
                {text("服务器访问地址", "Server access URL")}
              </label>
              <input
                id="docker-export-public-url"
                data-testid="docker-export-public-url-input"
                className="desktop-text-input"
                value={publicUrl}
                placeholder={text(
                  "https://im.your-team.com 或 http://192.168.1.100:8011",
                  "https://im.your-team.com or http://192.168.1.100:8011",
                )}
                disabled={exporting}
                onChange={(e) => {
                  setPublicUrl(e.target.value);
                  setError(null);
                }}
              />
              <div style={{ marginTop: 6 }}>
                <button
                  type="button"
                  className="desktop-helper-chip"
                  data-testid="docker-export-localhost-chip"
                  disabled={exporting}
                  onClick={() => {
                    setPublicUrl("http://localhost:8011");
                    setError(null);
                  }}
                >
                  {text(
                    "本机试用填 http://localhost:8011",
                    "Local trial: http://localhost:8011",
                  )}
                </button>
              </div>
            </div>

            {error && (
              <p className="node-form-error" role="alert" style={{ marginTop: 10 }}>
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
                disabled={exporting}
                onClick={onClose}
              >
                {text("取消", "Cancel")}
              </button>
              <button
                type="submit"
                className="desktop-btn primary"
                data-testid="docker-export-submit-btn"
                disabled={exporting}
              >
                {exporting
                  ? text(
                      "正在生成数据快照并打包...",
                      "Creating snapshot & packaging...",
                    )
                  : text("生成迁移包", "Export package")}
              </button>
            </div>
          </form>
        ) : (
          <div data-testid="docker-export-success-view">
            <div className="desktop-server-callout" style={{ marginBottom: 14 }}>
              <div className="desktop-workspace-title-row">
                <strong style={{ marginBottom: 0 }}>{result.file_name}</strong>
                <span className="desktop-chip online">
                  {formatArchiveSize(result.size_bytes)}
                </span>
              </div>
              <div style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="desktop-btn compact"
                  data-testid="docker-export-reveal-btn"
                  onClick={() => void handleReveal()}
                >
                  {isWindows
                    ? text("在资源管理器中显示", "Show in Explorer")
                    : text("在访达中显示", "Show in Finder")}
                </button>
              </div>
              {revealError && (
                <p className="node-form-error" role="alert" style={{ marginTop: 8 }}>
                  {revealError}
                </p>
              )}
            </div>

            <div className="local-field" style={{ marginBottom: 14 }}>
              <span>
                {text(
                  "将归档上传到目标服务器。若自建包未绑定镜像，请先在服务器上导出环境变量 CREWDEN_IM_IMAGE，再运行以下命令。",
                  "Upload the archive to your server. For custom builds without a pinned image, export CREWDEN_IM_IMAGE on the server before running this command.",
                )}
              </span>
              <div className="desktop-export-cmd-box">
                <code data-testid="docker-export-command">{commandText}</code>
                <button
                  type="button"
                  className="desktop-btn compact"
                  data-testid="docker-export-copy-cmd-btn"
                  onClick={() => {
                    if (
                      typeof navigator !== "undefined" &&
                      navigator.clipboard?.writeText
                    ) {
                      void navigator.clipboard.writeText(commandText);
                    }
                    setCopiedCmd(true);
                  }}
                >
                  {copiedCmd ? text("已复制", "Copied") : text("复制命令", "Copy")}
                </button>
              </div>
            </div>

            <div className="desktop-bridge-privacy-note">
              {text(
                `启动后请使用管理员账号「${result.admin_username}」在「加入团队」连接 ${result.public_url}，并一键复用本机团队的模型服务与助手。确认新服务器运行正常后，即可删除本机导出的 .tar.gz 文件。`,
                `Once running, connect to ${result.public_url} via "Join a team" with admin "${result.admin_username}" and 1-click reuse your models and assistants. Delete the local .tar.gz file after verifying.`,
              )}
            </div>

            <div
              className="desktop-action-row"
              style={{ justifyContent: "flex-end", marginTop: 18 }}
            >
              <button
                type="button"
                className="desktop-btn primary"
                onClick={onClose}
              >
                {text("完成", "Done")}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
