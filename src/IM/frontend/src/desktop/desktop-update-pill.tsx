import { useState } from "react";
import { useLocation } from "react-router-dom";
import {
  UpdateProgress, installerActionLabel, installerDescription, localizeUpdaterError,
  switchActionLabel, updateCommands, updateFacts, useUpdateLanguage,
} from "./desktop-update-presentation";
import { isDesktopClient } from "./desktop-context";
import "./desktop.css";
import {
  useDesktopUpdater,
  useDesktopUserMenuOpen,
} from "./use-desktop-updater";

function splitReleaseNotes(raw?: string | null): string[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^[-*•]\s*/, "").trim())
    .filter(Boolean)
    .slice(0, 4);
}

function DismissUpdate({ onDismiss, label }: { onDismiss: () => void; label: string }) {
  return <button type="button" className="desktop-capsule-close" aria-label={label} onClick={onDismiss}>×</button>;
}

/** Bottom-left rail spark badge + non-blocking 248px popover card (`>= 768px` Desktop shell). */
export function DesktopRailUpdatePill() {
  const desktop = isDesktopClient();
  const updater = useDesktopUpdater();
  const menuOpen = useDesktopUserMenuOpen();
  const location = useLocation();
  const { text, zh } = useUpdateLanguage();
  const [notesOpen, setNotesOpen] = useState(false);

  if (!desktop || !updater.snapshot) return null;
  const snap = updater.snapshot;
  const { manualInstall, installing, targetVer, hotReady, waiting, installerNotice, justUpdated, needsGatekeeperHint } = updateFacts(snap);
  const actions = updateCommands(snap, updater);
  const onGeneralPage = location.pathname.startsWith("/settings/general");
  const hasFailedInstaller = snap.phase === "failed" && snap.mode === "installer";
  const hasRolledBack = snap.phase === "failed" && snap.error_code === "switch_rolled_back";

  const showTrigger = hotReady || waiting || installerNotice || hasRolledBack || hasFailedInstaller || justUpdated;
  if (!showTrigger) return null;

  const isDismissed = snap.capsule_dismissed && (hotReady || installerNotice);
  const suppressCard = menuOpen || onGeneralPage || isDismissed;

  const notes = splitReleaseNotes(snap.target?.release_notes);
  return (
    <div className="desktop-rail-update-anchor" data-testid="desktop-rail-update-anchor">
      <button
        type="button"
        className={`desktop-rail-update-pill${justUpdated ? " mint" : ""}`}
        data-testid="desktop-rail-update-trigger"
        disabled={snap.phase === "installer_ready" && !isDismissed && !onGeneralPage}
        onClick={() => {
          if (justUpdated) {
            actions.dismissUpdated.onClick();
            return;
          }
          if (onGeneralPage) {
            document
              .querySelector('[data-testid="desktop-client-update-card"]')
              ?.scrollIntoView?.({ behavior: "smooth", block: "start" });
            return;
          }
          if (isDismissed) {
            void updater.triggerDismiss("reopen_capsule");
            return;
          }
          if (hasFailedInstaller) {
            actions.retry.onClick();
          } else if (hotReady) {
            actions.apply.onClick();
          } else if (installerNotice && snap.phase === "available") {
            actions.install.onClick();
          }
        }}
      >
        {justUpdated ? (
          <>
            <span>✓ {text("已换新", "Updated")}</span>
            <span>v{snap.just_updated_version}</span>
          </>
        ) : (
          <>
            <span className="spark">✨ {text("新版", "New")}</span>
            <span>v{targetVer || snap.current_version}</span>
          </>
        )}
      </button>

      {!suppressCard && justUpdated && (
        <section
          className="desktop-update-capsule-card"
          role="status"
          data-testid="desktop-capsule-just-updated"
        >
          <div className="desktop-capsule-head">
            <span className="desktop-capsule-badge mint">
              ✓ {text(`已换上 v${snap.just_updated_version}`, `Now on v${snap.just_updated_version}`)}
            </span>
            <DismissUpdate onDismiss={actions.dismissUpdated.onClick} label={text("收起", "Dismiss")} />
          </div>
          <p className="desktop-capsule-title">
            {text("换新完成，一切都在原位", "All fresh—right where you left off")}
          </p>
          <p className="desktop-capsule-copy">
            {text(
              "刚才所在的会话、未发送草稿与登录状态均完整保留。",
              "Your active chat, unsent draft, and session were all preserved.",
            )}
          </p>
        </section>
      )}

      {!suppressCard && hotReady && (
        <section
          className="desktop-update-capsule-card"
          role="region"
          aria-label={text("新版本已准备就绪", "Update ready")}
          data-testid="desktop-capsule-ready"
        >
          <div className="desktop-capsule-head">
            <span className="desktop-capsule-badge">
              ✨ {text(`新版 v${targetVer} 已备好`, `v${targetVer} is ready`)}
            </span>
            <DismissUpdate onDismiss={actions.later.onClick} label={text("稍后换新", "Later")} />
          </div>
          <p className="desktop-capsule-title">
            {text("点一下几秒换新", "Switch in seconds")}
          </p>
          <p className="desktop-capsule-copy">
            {text(
              "正在聊的会话与输入框草稿都会原样保留。",
              "Your open chat and composer draft stay intact.",
            )}
          </p>
          {notes.length > 0 && (
            <>
              <button
                type="button"
                className="desktop-capsule-notes-toggle"
                onClick={() => setNotesOpen((v) => !v)}
              >
                {notesOpen
                  ? text("收起更新亮点 ▴", "Hide highlights ▴")
                  : text("看看更新了什么 ▾", "See what’s new ▾")}
              </button>
              {notesOpen && (
                <div className="desktop-capsule-notes-box">
                  <ul>
                    {notes.map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
          <div className="desktop-capsule-actions">
            <button {...actions.apply} className="desktop-btn-spark" data-testid="desktop-capsule-switch-now">
              {switchActionLabel(updater.applyPending, text)}
            </button>
            <button {...actions.later} className="desktop-btn compact">
              {text("稍后", "Later")}
            </button>
          </div>
        </section>
      )}

      {!suppressCard && waiting && (
        <section
          className="desktop-update-capsule-card"
          role="status"
          data-testid="desktop-capsule-waiting"
        >
          <div className="desktop-capsule-head">
            <span className="desktop-capsule-badge amber">
              ⏳ {installing ? text("正在安装", "Installing") : snap.phase === "switching" ? text("正在平滑换新", "Switching now") : text("等待任务收尾", "Waiting for tasks")}
            </span>
          </div>
          <p className="desktop-capsule-title">
            {snap.phase === "switching"
              ? text(`正在切换至 v${targetVer}…`, `Switching to v${targetVer}…`)
              : text("当前任务跑完就自动换新", "Will switch right after active work")}
          </p>
          <p className="desktop-capsule-copy">
            {installing ? text("安装完成后将重启客户端。", "The app will restart after installation.") : text(
              "不会中断正在工作的助手，切换开始前随时可取消。",
              "Active assistant tasks are never interrupted.",
            )}
          </p>
          {snap.phase === "waiting_for_tasks" && (
            <div className="desktop-capsule-actions">
              <button {...actions.cancel} className="desktop-btn compact" style={{ width: "100%" }}>
                {text("取消本次换新", "Cancel update")}
              </button>
            </div>
          )}
        </section>
      )}

      {!suppressCard && installerNotice && (
        <section
          className="desktop-update-capsule-card"
          role="region"
          aria-label={text("桌面客户端升级", "Desktop client upgrade")}
          data-testid="desktop-capsule-installer"
        >
          <div className="desktop-capsule-head">
            <span className="desktop-capsule-badge">
              🚀 {text(`客户端 v${targetVer}`, `App v${targetVer}`)}
            </span>
            {snap.phase !== "downloading_installer" && (
              <DismissUpdate onDismiss={actions.later.onClick} label={text("稍后", "Later")} />
            )}
          </div>
          <p className="desktop-capsule-title">
            {snap.phase === "installer_ready"
              ? text("新版安装包已就绪", "Installer is ready")
              : snap.phase === "downloading_installer"
                ? text("正在准备新版客户端…", "Downloading update…")
                : text("升级新版桌面客户端", "Upgrade Crewden Desktop")}
          </p>
          <p className="desktop-capsule-copy">
            {snap.phase === "installer_ready"
              ? installerDescription(manualInstall, text)
              : text(
                  "从当前服务受信源安全下载，登录会话与工作区完整保留。",
                  "Downloaded securely from your server’s trusted release feed.",
                )}
          </p>
          {snap.phase === "downloading_installer" && (
            <UpdateProgress progress={snap.progress} fallback={text("正在核验…", "Verifying…")} testId="desktop-installer-progress" />
          )}
          {manualInstall && (
            <div className="desktop-mac-dmg-steps" data-testid="desktop-mac-dmg-guide">
              1. {text("将弹出窗口中的 Crewden 拖入「应用程序」替换后重开。", "Drag Crewden into Applications to replace, then reopen.")}
              {needsGatekeeperHint && (
                <>
                  <br />
                  2. {text(
                    "首次打开若提示未验证开发者，在「系统设置 → 隐私与安全性」点「仍要打开」即可。",
                    "If macOS asks to verify, click Open Anyway in System Settings → Privacy & Security.",
                  )}
                </>
              )}
            </div>
          )}
          <div className="desktop-capsule-actions">
            {snap.phase === "downloading_installer" ? (
              <button {...actions.cancel} className="desktop-btn compact" style={{ width: "100%" }}>
                {text("取消下载", "Cancel")}
              </button>
            ) : (
              <>
                <button
                  {...actions.install}
                  className="desktop-btn-spark"
                  disabled={updater.applyPending}
                  data-testid="desktop-capsule-installer-cta"
                >
                  {installerActionLabel(snap, text, updater.applyPending)}
                </button>
                <button {...actions.later} className="desktop-btn compact">
                  {text("稍后", "Later")}
                </button>
              </>
            )}
          </div>
        </section>
      )}

      {!suppressCard && (hasRolledBack || hasFailedInstaller) && (
        <section
          className="desktop-update-capsule-card"
          role="alert"
          data-testid={hasRolledBack ? "desktop-capsule-rolled-back" : "desktop-capsule-installer-failed"}
        >
          <div className="desktop-capsule-head">
            <span className="desktop-capsule-badge amber">
              {hasRolledBack ? text("已恢复原版本", "Restored working version") : text("升级未完成", "Update incomplete")}
            </span>
          </div>
          <p className="desktop-capsule-copy" style={{ marginTop: 6 }}>
            {localizeUpdaterError(snap, zh)}
          </p>
          <div className="desktop-capsule-actions">
            <button {...actions.retry} className="desktop-btn compact" style={{ width: "100%" }}>
              {hasRolledBack ? text("重新检查", "Retry check") : text("重试", "Retry")}
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

/** Slim in-flow top banner for narrow (`< 768px`) Desktop windows so neither messages nor composer are covered. */
export function DesktopNarrowUpdateBanner() {
  const desktop = isDesktopClient();
  const updater = useDesktopUpdater();
  const location = useLocation();
  const { text, zh } = useUpdateLanguage();

  if (!desktop || !updater.snapshot) return null;
  if (location.pathname.startsWith("/settings/general")) return null;

  const snap = updater.snapshot;
  const { manualInstall, installing, targetVer, hotReady, waiting, installerNotice, justUpdated } = updateFacts(snap);
  const actions = updateCommands(snap, updater);

  if (justUpdated) {
    return (
      <div className="desktop-narrow-update-bar" role="status" data-testid="desktop-narrow-updated">
        <span className="desktop-narrow-success">
          ✓ {text(`已换上 v${snap.just_updated_version}，草稿已保留`, `Updated to v${snap.just_updated_version} · draft kept`)}
        </span>
        <DismissUpdate onDismiss={actions.dismissUpdated.onClick} label={text("收起", "Dismiss")} />
      </div>
    );
  }

  if (snap.capsule_dismissed && (snap.phase === "ready_to_switch" || snap.phase === "available")) {
    return null;
  }

  if (hotReady) {
    return (
      <div className="desktop-narrow-update-bar" data-testid="desktop-narrow-ready">
        <div className="desktop-narrow-copy">
          <strong>✨ {text(`新版 v${targetVer} 已备好`, `v${targetVer} is ready`)}</strong>
          <span>{text("点一下几秒换新，不丢草稿", "Switch in seconds · keeps draft")}</span>
        </div>
        <div className="desktop-narrow-actions">
          <button {...actions.apply} className="desktop-btn-spark compact">
            {text("秒换新", "Switch")}
          </button>
          <DismissUpdate onDismiss={actions.later.onClick} label={text("稍后", "Later")} />
        </div>
      </div>
    );
  }

  if (waiting) {
    return (
      <div className="desktop-narrow-update-bar" role="status" data-testid="desktop-narrow-waiting">
        <div className="desktop-narrow-copy">
          <strong style={{ color: "#95601a" }}>
            ⏳ {installing ? text("正在安装", "Installing") : snap.phase === "switching" ? text("正在平滑换新…", "Switching…") : text("等待当前任务收尾", "Waiting for active task")}
          </strong>
          <span>{installing ? `v${targetVer}` : text(`跑完后自动换上 v${targetVer}`, `Auto-switches to v${targetVer} when done`)}</span>
        </div>
        {snap.phase === "waiting_for_tasks" && (
          <button {...actions.cancel} className="desktop-btn compact">
            {text("取消换新", "Cancel")}
          </button>
        )}
      </div>
    );
  }

  if (installerNotice) {
    return (
      <div className="desktop-narrow-update-bar" data-testid="desktop-narrow-installer">
        <div className="desktop-narrow-copy">
          <strong>
            🚀 {text(`客户端 v${targetVer}`, `App v${targetVer}`)}{" "}
            {snap.phase === "installer_ready"
              ? text("安装包已就绪", "ready")
              : snap.phase === "downloading_installer"
                ? text("下载中…", "downloading…")
                : text("可升级", "available")}
          </strong>
          <span>
            {snap.phase === "installer_ready"
              ? !manualInstall
                ? text("更新后 Crewden 会自动重启", "Click to install & reopen")
                : text("拖入「应用程序」替换即可", "Drag into Applications")
              : text("账号与本地工作区完整保留", "Keeps account & workspaces")}
          </span>
        </div>
        <div className="desktop-narrow-actions">
          {snap.phase === "downloading_installer" ? (
            <button
              type="button"
              className="desktop-btn compact"
              onClick={actions.cancel.onClick}
            >
              {text("取消", "Cancel")}
            </button>
          ) : (
            <button {...actions.install} className="desktop-btn-spark compact">
              {snap.phase === "installer_ready"
              ? installerActionLabel(snap, text, updater.applyPending)
              : text("下载升级", "Upgrade")}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (snap.phase === "failed") {
    return (
      <div className="desktop-narrow-update-bar" role="alert" data-testid="desktop-narrow-failed">
        <div className="desktop-narrow-copy">
          <strong style={{ color: "#95601a" }}>{text("更新暂未完成", "Update paused")}</strong>
          <span>{localizeUpdaterError(snap, zh)}</span>
        </div>
        <button {...actions.retry} className="desktop-btn compact">
          {text("重试", "Retry")}
        </button>
      </div>
    );
  }

  return null;
}
