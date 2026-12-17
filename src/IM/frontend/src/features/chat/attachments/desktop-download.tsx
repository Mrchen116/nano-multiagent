import { AlertCircle, CheckCircle2, FolderOpen, X } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";
import { useAuthStore } from "../../auth/auth-store";
import {
  actOnDesktopAttachment,
  cancelDesktopAttachment,
  saveDesktopAttachment,
} from "../../../desktop/desktop-api";
import { getDesktopBootContext, getDesktopPlatform, isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import "./desktop-download.css";

type Saved = Awaited<ReturnType<typeof saveDesktopAttachment>>;
type Result =
  | { phase: "pending"; cancelFailed?: boolean }
  | { phase: "cancelling" | "cancelled" }
  | { phase: "failed"; error: unknown }
  | { phase: "saved"; file: Saved };

function explain(error: unknown, zh: boolean) {
  const { code, status } = (error ?? {}) as { code?: string; status?: number };
  if (!code && (status === 404 || status === 405)) {
    return zh ? "请先更新桌面客户端，再重新下载。" : "Update the desktop app before retrying.";
  }
  if (status === 401 || status === 403 || code === "download_denied" || code === "desktop_session_changed") {
    return zh ? "当前账号无法读取文件，请检查登录状态和会话权限。" : "Check your sign-in and conversation access.";
  }
  switch (code) {
    case "download_invalid":
      return zh ? "文件名或附件地址无效。" : "Invalid file name or attachment address.";
    case "download_missing":
      return zh ? "原附件已不存在。" : "The original attachment is no longer available.";
    case "download_interrupted":
      return zh
        ? "传输中断，文件未保存。请检查网络后重试。"
        : "Transfer interrupted. No file was saved. Check your connection and retry.";
    case "download_write":
      return zh
        ? "无法写入下载目录，请检查目录权限和磁盘空间。"
        : "Check your Downloads folder permissions and free disk space.";
    case "download_busy":
      return zh ? "当前下载过多，请稍后重试。" : "Too many downloads. Try again shortly.";
    case "download_changed":
      return zh
        ? "文件已移动、已更改或操作已过期，请重新下载。"
        : "The file moved, changed, or expired. Download it again.";
    case "download_open_blocked":
      return zh ? "此类型的文件不能直接打开。" : "This file type cannot be opened directly.";
    case "desktop_launch_failed":
      return zh
        ? "系统未能打开文件或所在位置，请检查默认应用。"
        : "Could not open the file or its location. Check your default apps.";
    default:
      return zh
        ? "无法连接服务，请检查网络后重试。"
        : "Could not reach the service. Check your connection and retry.";
  }
}

// IM keeps the sender's file name, including names reserved on another platform.
// The host still validates the leaf name and chooses the final non-overwriting path.
function portableDownloadName(name: string) {
  const leaf = name.trim().replace(/[:*?"<>|]/g, "_").replace(/[. ]+$/, "");
  const stem = leaf.split(".", 1)[0].trimEnd();
  if (!leaf || leaf.startsWith(".") || /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i.test(stem)) {
    return "_" + leaf;
  }
  return leaf;
}

type Task = { id: string; path: string; name: string; result: Result };

// A card may be virtualized away and a preview may close while the host is still writing.
const useDownloads = create<{ tasks: Task[]; target: HTMLElement | null }>(() => ({ tasks: [], target: null }));

function busy(task: Task) {
  return task.result.phase === "pending" || task.result.phase === "cancelling";
}

function update(id: string, result: Result) {
  useDownloads.setState(({ tasks }) => ({
    tasks: tasks.map(task => task.id === id ? { ...task, result } : task),
  }));
}

function dismiss(id: string) {
  useDownloads.setState(({ tasks }) => ({ tasks: tasks.filter(task => task.id !== id) }));
}

async function start(path: string, name: string) {
  const tasks = useDownloads.getState().tasks;
  if (tasks.some(task => task.path === path && busy(task))) return;
  const id = randomUuid();
  useDownloads.setState({ tasks: [{ id, path, name, result: { phase: "pending" } }, ...tasks.filter(t => t.path !== path)] });
  try {
    const file = await saveDesktopAttachment({ request_id: id, path, file_name: portableDownloadName(name) });
    update(id, { phase: "saved", file });
  } catch (error) {
    update(id, (error as { code?: string })?.code === "download_cancelled"
      ? { phase: "cancelled" } : { phase: "failed", error });
  }
}

async function cancel(id: string) {
  update(id, { phase: "cancelling" });
  // The final rename may win the race. Only the save response decides the outcome.
  try {
    await cancelDesktopAttachment(id);
  } catch {
    if (useDownloads.getState().tasks.some(t => t.id === id && t.result.phase === "cancelling")) {
      update(id, { phase: "pending", cancelFailed: true });
    }
  }
}

/** Share one transfer between the message, preview and original video controls. */
export function useDesktopDownload(url: string | null, name: string, owner?: string) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const path = url && isDesktopClient() ? new URL(url).pathname : null;
  const task = useDownloads(state => path && owner ? state.tasks.find(t => t.path === path && busy(t)) : undefined);
  const cancelling = task?.result.phase === "cancelling";
  return {
    start: path && owner ? () => start(path, name) : null,
    cancel: task ? () => cancel(task.id) : null,
    busy: !!task,
    cancelling,
    label: cancelling ? (zh ? "正在取消…" : "Cancelling…") :
      (zh ? `下载中，取消下载 ${name}` : `Downloading… Cancel download of ${name}`),
  };
}

/** Keep the same receipt inside the active preview's focus and pointer boundary. */
export function setDownloadTarget(target: HTMLElement | null) {
  useDownloads.setState({ target });
}

function clearDownloads(conversation?: string) {
  for (const task of useDownloads.getState().tasks) {
    if (conversation && !task.path.startsWith(`/im/v1/conversations/${conversation}/`)) continue;
    dismiss(task.id);
    if (busy(task)) void cancelDesktopAttachment(task.id).catch(() => {});
  }
}

/** Keep download results alive across routes, never across sign-ins or teams. */
export function DesktopDownloadNotices() {
  const { tasks, target } = useDownloads();
  const session = useAuthStore(s => s.accessToken && s.user
    ? JSON.stringify([s.user.id, s.user.membership_status, getDesktopBootContext()?.contextEpoch]) : null);
  useLayoutEffect(() => {
    const invalidate = (event: Event) => clearDownloads((event as CustomEvent<string>).detail);
    window.addEventListener("im:conversation-invalidated", invalidate);
    return () => {
      window.removeEventListener("im:conversation-invalidated", invalidate);
      clearDownloads();
    };
  }, [session]);
  const notices = tasks.filter(t => !busy(t) || (t.result.phase === "pending" && t.result.cancelFailed));
  if (!session || notices.length === 0) return null;
  return createPortal(
    <div className="desktop-download-notices">
      {notices.map(task => <DownloadNotice key={task.id} task={task} />)}
    </div>,
    target ?? document.body,
  );
}

function DownloadNotice({ task }: { task: Task }) {
  const { id, name, path, result } = task;
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [problem, setProblem] = useState("");
  const [opening, setOpening] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const saved = result.phase === "saved" ? result.file : null;
  const cancelled = result.phase === "cancelled";
  const transient = (saved || cancelled) && !problem && !opening && !hovered && !focused;

  useEffect(() => {
    if (!transient) return;
    const timer = window.setTimeout(() => dismiss(id), cancelled ? 2500 : 5500);
    return () => window.clearTimeout(timer);
  }, [id, transient, cancelled]);

  async function open(file: Saved, action: "open" | "reveal") {
    setOpening(true);
    setProblem("");
    try {
      await actOnDesktopAttachment(file.download_id, action);
    } catch (error) {
      setProblem(explain(error, zh));
    } finally {
      setOpening(false);
    }
  }

  const reveal = getDesktopPlatform() === "win32-x64"
    ? (zh ? "在文件资源管理器中显示" : "Show in File Explorer")
    : (zh ? "在访达中显示" : "Show in Finder");
  const error = result.phase === "failed" ? explain(result.error, zh) : busy(task)
    ? (zh ? "取消请求失败，仍在下载。" : "Could not cancel. Still downloading.") : problem;
  const title = saved ? (zh ? "已下载" : "Downloaded") : cancelled
    ? (zh ? "已取消下载" : "Download cancelled") : result.phase === "failed"
      ? (zh ? "下载失败" : "Download failed") : (zh ? "下载中" : "Downloading");
  return (
    <div className="desktop-download-notice" onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}>
      {saved ? <CheckCircle2 size={16} aria-hidden /> : !cancelled && <AlertCircle size={16} aria-hidden />}
      <div className="desktop-download-details" role="status">
        <div title={saved?.file_name ?? name}>{title} · {saved?.file_name ?? name}</div>
        {saved && <div className="desktop-download-path" title={saved.path}><bdi dir="ltr">{saved.path}</bdi></div>}
        {error && <div role="alert">{error}</div>}
      </div>
      {saved && (
        <>
          {saved.can_open && <button disabled={opening} onClick={() => void open(saved, "open")}>
            {zh ? "打开文件" : "Open file"}
          </button>}
          <button disabled={opening} aria-label={reveal} title={reveal} onClick={() => void open(saved, "reveal")}>
            <FolderOpen size={16} />
          </button>
        </>
      )}
      {result.phase === "failed" && <button onClick={() => void start(path, name)}>{zh ? "重试" : "Retry"}</button>}
      <button aria-label={zh ? "关闭" : "Close"} onClick={() => busy(task) ? update(id, { phase: "pending" }) : dismiss(id)}>
        <X size={15} />
      </button>
    </div>
  );
}
