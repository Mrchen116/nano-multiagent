import type { DesktopUpdaterSnapshot } from "@nano/product-contracts/desktop-local";
import { useTranslation } from "../i18n";
import type { MergedDesktopUpdaterView } from "./use-desktop-updater";

type Text = (cn: string, en: string) => string;

export function useUpdateLanguage() {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const text: Text = (cn, en) => zh ? cn : en;
  return { text, zh };
}

/** Snapshot facts shared by the settings and notification surfaces. */
export function updateFacts(snap: DesktopUpdaterSnapshot) {
  const { phase, mode, target } = snap;
  const isWin = snap.platform === "win32-x64";
  return {
    isWin,
    targetVer: target?.version ?? "",
    hotAvailable: mode === "hot_bundle" && phase === "available",
    hotReady: mode === "hot_bundle" && phase === "ready_to_switch",
    installing: mode === "installer" && phase === "switching",
    waiting: phase === "waiting_for_tasks" || phase === "switching",
    installerNotice: mode === "installer" && (
      phase === "available" || phase === "downloading_installer" || phase === "installer_ready"
    ),
    justUpdated: phase === "up_to_date" && Boolean(snap.just_updated_version),
    manualInstall: !isWin && mode === "installer" && phase === "installer_ready" && snap.error_code === "installer_launch_failed",
    needsGatekeeperHint: !isWin && target?.macos_distribution !== "developer-id-notarized",
  };
}

function command(run: () => Promise<void>, disabled = false) {
  return { type: "button" as const, disabled, onClick: () => void run() };
}

/** Bind UI actions to the host. Installer buttons choose their own pending policy. */
export function updateCommands(snap: DesktopUpdaterSnapshot, updater: MergedDesktopUpdaterView) {
  return {
    check: command(() => updater.triggerCheck(), updater.checkPending || snap.phase === "checking"),
    recover: command(() => updater.triggerRecoverLocalNode(), updater.recoverPending),
    cancel: command(() => updater.triggerCancel(), updater.cancelPending),
    apply: command(() => updater.triggerApply(), updater.applyPending),
    retry: command(() => updater.triggerRetry(), updater.checkPending || updater.applyPending),
    install: command(() => snap.phase === "installer_ready" ? updater.triggerOpenInstaller() : updater.triggerApply(), updater.applyPending),
    later: command(() => updater.triggerDismiss("capsule")),
    dismissUpdated: command(() => updater.triggerDismiss("just_updated")),
  };
}

export function installerActionLabel(snap: DesktopUpdaterSnapshot, text: Text, pending: boolean) {
  if (pending && snap.phase === "installer_ready") return text("正在准备安装…", "Preparing installation…");
  if (snap.phase !== "installer_ready") return text("下载并升级客户端", "Download & upgrade");
  return updateFacts(snap).manualInstall
    ? text("打开安装包", "Open installer")
    : text("立即更新并重启", "Update & restart");
}

export function installerDescription(manual: boolean, text: Text) {
  return manual
    ? text("自动更新未完成，请手动安装。", "Automatic update failed. Install manually.")
    : text("新版本已下载完成。更新后 Crewden 会自动重启，账号和工作区将保留。", "The update is ready. Crewden will restart and keep your account and workspaces.");
}

export function switchActionLabel(pending: boolean, text: Text) {
  return pending ? text("正在换新…", "Switching…") : text("点一下秒换新", "Switch now");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

type Progress = NonNullable<DesktopUpdaterSnapshot["progress"]>;

export function downloadSize(progress: Progress) {
  const downloaded = formatBytes(progress.downloaded_bytes);
  return progress.total_bytes ? `${downloaded} / ${formatBytes(progress.total_bytes)}` : downloaded;
}

export function UpdateProgress({ progress, fallback, maxWidth, testId }: {
  progress: Progress | null;
  fallback?: string;
  maxWidth?: number;
  testId?: string;
}) {
  const percent = progress?.total_bytes && progress.total_bytes > 0
    ? Math.min(100, Math.round(progress.downloaded_bytes * 100 / progress.total_bytes))
    : 35;
  return (
    <div className="desktop-update-progress-wrap" style={maxWidth === undefined ? undefined : { maxWidth }} data-testid={testId}>
      <div className="desktop-update-progress-bar"><div style={{ width: `${percent}%` }} /></div>
      <span className="desktop-update-progress-meta">{progress ? downloadSize(progress) : fallback}</span>
    </div>
  );
}

export function AutoUpdateSwitch({ enabled, updater, label, testId }: {
  enabled: boolean;
  updater: MergedDesktopUpdaterView;
  label: string;
  testId: string;
}) {
  return (
    <button
      type="button"
      className="desktop-switch"
      role="switch"
      aria-label={label}
      aria-checked={enabled}
      disabled={updater.prefsPending}
      data-testid={testId}
      onClick={() => void updater.triggerToggleAutoUpdate(!enabled)}
    >
      <i />
    </button>
  );
}

export function localizeUpdaterError({ error_code: errorCode, platform }: DesktopUpdaterSnapshot, zh: boolean): string {
  switch (errorCode) {
    case "switch_rolled_back":
      return zh
        ? "新版本启动未就绪，已自动恢复到原可用版本，你的会话与工作区完好无损。"
        : "The new build could not finish starting, so Crewden restored your working version automatically.";
    case "release_source_untrusted":
      return zh
        ? "当前更新来源未被本机信任。若内网团队刚变更私有发布地址，请核对安装来源或重新覆盖安装对应私有安装包。"
        : "This update source is not trusted by Desktop. If your private LAN team moved its release host, verify the install source or reinstall using that private installer.";
    case "manifest_verification_failed":
      return zh
        ? "服务端发布的更新清单无效或损坏，请让 IM 管理员核对发布清单。"
        : "The release manifest published by the server is invalid or corrupted. Ask your IM administrator to check the release manifest.";
    case "verification_failed":
      return zh
        ? "下载包完整性核验未通过，当前版本不受影响，点一下重试即可。"
        : "The update package did not pass verification. Your current version is unaffected—tap Retry.";
    case "installer_network_interrupted":
      return zh ? "安装包下载中断。连接恢复后，点重试继续下载。" : "Installer download interrupted. Reconnect and retry to continue.";
    case "installer_http_error":
      return zh ? "下载服务未能提供安装包。请重试，或请管理员检查下载地址。" : "The server could not provide the installer. Retry or ask your administrator to check the download URL.";
    case "installer_unexpected_content":
      return zh ? "下载地址返回了网页。请让管理员检查下载地址，然后重试。" : "The download URL returned a web page. Ask your administrator to check the URL, then retry.";
    case "installer_size_mismatch":
      return zh ? "安装包的大小与发布记录不符。请让管理员核对文件后重试。" : "The installer size differs from the release record. Ask your administrator to check the file before retrying.";
    case "installer_hash_mismatch":
      return zh ? "下载的安装包与发布文件内容不符。请重新下载，若再次失败，请让管理员核对文件。" : "The downloaded installer differs from the published file. Download it again. If it still fails, ask your administrator to check the file.";
    case "installer_write_failed":
      return zh ? "无法保存或读取安装包。请检查磁盘空间和文件夹权限，然后重试。" : "Crewden could not save or read the installer. Check available disk space and folder permissions, then retry.";
    case "installer_launch_failed":
      if (platform === "win32-x64") return zh ? "安装未完成。请重试，或从当前 IM 的下载页重新安装。" : "Installation did not finish. Retry or reinstall from this IM server’s download page.";
      return zh ? "未能启动安装程序。请检查系统安装权限，或从当前 IM 的下载页重新安装。" : "The installer could not start. Check installation permissions or reinstall from this IM server’s download page.";
    case "disk_or_unpack_failed":
      return zh
        ? "准备更新文件时遇到本机存储异常，当前版本可照常使用。"
        : "Could not unpack update files on disk. Your current version keeps working normally.";
    default:
      return zh
        ? "暂时连不上更新源，当前版本可照常使用。"
        : "Could not reach the update source right now. Your current version keeps working normally.";
  }
}
