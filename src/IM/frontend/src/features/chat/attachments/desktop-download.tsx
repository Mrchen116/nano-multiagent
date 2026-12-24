import { useEffect, useLayoutEffect } from "react";
import { Check, FolderOpen, X } from "lucide-react";
import { create } from "zustand";
import { formatByteSize } from "./attachment-preview";
import { useAuthStore } from "../../auth/auth-store";
import {
  actOnDesktopAttachment,
  desktopAttachmentStatus,
  previewDesktopAttachment,
  cancelDesktopAttachment,
  saveDesktopAttachment,
} from "../../../desktop/desktop-api";
import { getDesktopBootContext, getDesktopPlatform, isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import "./desktop-download.css";

type Saved = Awaited<ReturnType<typeof saveDesktopAttachment>>;
type Result =
  | { phase: "pending"; cancelFailed?: boolean; received?: number; total?: number }
  | { phase: "cancelling" | "cancelled" }
  | { phase: "failed"; error: unknown }
  | { phase: "saved"; file: Saved; error?: unknown; opening?: boolean };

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
        ? "文件已移动、已更改或已被删除，请重新下载。"
        : "The file moved, changed, or was removed. Download it again.";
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

// Tasks outlive message virtualization and the preview, but only mounted controls
// need progress updates or a local file check when the window regains focus.
const useDownloads = create<{ tasks: Task[] }>(() => ({ tasks: [] }));
const visible = new Map<string, number>();
let queued = false;
let generation = 0;

function busy(task?: Task) {
  return task?.result.phase === "pending" || task?.result.phase === "cancelling";
}

function update(id: string, result: Result) {
  useDownloads.setState(({ tasks }) => ({
    tasks: tasks.map(task => task.id === id ? { ...task, result } : task),
  }));
}

function dismiss(id: string) {
  useDownloads.setState(({ tasks }) => ({ tasks: tasks.filter(task => task.id !== id) }));
}

async function refresh(paths: string[]) {
  const epoch = generation;
  const before = useDownloads.getState().tasks;
  for (let offset = 0; offset < paths.length; offset += 128) {
    const { items } = await desktopAttachmentStatus(paths.slice(offset, offset + 128));
    if (epoch !== generation) return;
    const tasks = [...useDownloads.getState().tasks];
    for (const item of items) {
      const index = tasks.findIndex(t => t.path === item.source);
      const task = tasks[index];
      if (task !== before.find(t => t.path === item.source) || !visible.has(item.source)) continue;
      if (task?.result.phase === "pending" && item.received !== undefined) {
        tasks[index] = { ...task, result: { ...task.result, received: item.received, total: item.total } };
      } else if (!task || (task.result.phase === "saved" && !task.result.opening)) {
        if (item.file) {
          const file = item.file;
          const next: Task = { path: item.source, name: file.file_name, id: file.download_id, result: { phase: "saved", file } };
          if (task) tasks[index] = next;
          else tasks.push(next);
        } else if (task) tasks.splice(index, 1);
      }
    }
    useDownloads.setState({ tasks });
  }
}

/** Resolve once per preview. Early clicks can precede the card's batched status response. */
export async function readDownloadedPreview(url: string, kind: "text" | "pdf" | "html" | "excel", signal: AbortSignal) {
  const path = new URL(url).pathname;
  const find = () => useDownloads.getState().tasks.find(t => t.path === path);
  const epoch = generation;
  if (!find()) await refresh([path]);
  const task = find();
  if (signal.aborted || epoch !== generation || task?.result.phase !== "saved") return null;
  const response = await previewDesktopAttachment(path, task.result.file.download_id, kind, signal);
  if (signal.aborted || epoch !== generation) return null;
  if (response.ok || response.status === 413) return response;
  if (response.status === 409) dismiss(task.id);
  return null;
}

const checks = new Set<string>();
function scheduleCheck(path: string) {
  checks.add(path);
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    const paths = [...checks].filter(p => visible.has(p));
    checks.clear();
    // An unavailable host must not disable the ordinary download button.
    void refresh(paths).catch(() => {});
  });
}

async function start(path: string, name: string) {
  const tasks = useDownloads.getState().tasks;
  const previous = tasks.find(task => task.path === path);
  if (busy(previous)) return;
  const id = randomUuid();
  useDownloads.setState({ tasks: [{ id, path, name, result: { phase: "pending" } }, ...tasks.filter(t => t.path !== path)] });
  try {
    const file = await saveDesktopAttachment({ request_id: id, path, file_name: portableDownloadName(name) });
    update(id, { phase: "saved", file });
  } catch (error) {
    const cancelled = (error as { code?: string })?.code === "download_cancelled";
    if (previous?.result.phase === "saved") {
      update(id, { phase: "saved", file: previous.result.file, error: cancelled ? undefined : error });
    } else {
      update(id, cancelled ? { phase: "cancelled" } : { phase: "failed", error });
    }
  }
}

async function cancel(id: string) {
  update(id, { phase: "cancelling" });
  // Only the save response decides whether cancellation beat the final rename.
  try {
    await cancelDesktopAttachment(id);
  } catch {
    if (useDownloads.getState().tasks.some(t => t.id === id && t.result.phase === "cancelling")) {
      update(id, { phase: "pending", cancelFailed: true });
    }
  }
}

function clearDownloads(conversation?: string) {
  generation++;
  for (const task of useDownloads.getState().tasks) {
    if (conversation && !task.path.startsWith(`/im/v1/conversations/${conversation}/`)) continue;
    dismiss(task.id);
    if (busy(task)) void cancelDesktopAttachment(task.id).catch(() => {});
  }
}

/** Scope background transfers to the signed-in team, independently of chat navigation. */
export function DesktopDownloadSession() {
  const session = useAuthStore(s => s.accessToken && s.user
    ? JSON.stringify([s.user.id, s.user.membership_status, getDesktopBootContext()?.contextEpoch]) : null);
  const pending = useDownloads(s => s.tasks.some(busy));
  useLayoutEffect(() => {
    const invalidate = (event: Event) => clearDownloads((event as CustomEvent<string>).detail);
    const check = () => visible.forEach((_, path) => scheduleCheck(path));
    window.addEventListener("im:conversation-invalidated", invalidate);
    window.addEventListener("focus", check);
    return () => {
      window.removeEventListener("im:conversation-invalidated", invalidate);
      window.removeEventListener("focus", check);
      clearDownloads();
    };
  }, [session]);
  useEffect(() => {
    if (!pending) return;
    let running = false;
    const timer = window.setInterval(async () => {
      if (running) return;
      running = true;
      const paths = useDownloads.getState().tasks.filter(t => busy(t) && visible.has(t.path)).map(t => t.path);
      await refresh(paths).catch(() => {});
      running = false;
    }, 600);
    return () => window.clearInterval(timer);
  }, [pending]);
  return null;
}

/** Share the original transfer and its local file across all views of this attachment. */
export function useDesktopDownload(url: string | null, name: string, owner?: string) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const path = url && owner && isDesktopClient() ? new URL(url).pathname : null;
  const task = useDownloads(state => path ? state.tasks.find(t => t.path === path) : undefined);
  useEffect(() => {
    if (!path) return;
    visible.set(path, (visible.get(path) ?? 0) + 1);
    scheduleCheck(path);
    return () => {
      const count = visible.get(path)! - 1;
      if (count) visible.set(path, count);
      else {
        visible.delete(path);
        const saved = useDownloads.getState().tasks.find(t => t.path === path && t.result.phase === "saved");
        if (saved) dismiss(saved.id);
      }
    };
  }, [path, owner]);
  const result = task?.result;
  const cancelling = result?.phase === "cancelling";
  const file = result?.phase === "saved" ? result.file : null;
  const progress = result?.phase === "pending" ? result : null;
  const received = progress?.received ?? 0;
  const percent = progress?.total ? Math.min(99, Math.floor(100 * received / progress.total)) : null;
  const progressText = percent !== null ? `${percent}%` : received ? formatByteSize(received) : "";
  const error = result?.phase === "failed" || result?.phase === "saved" ? result.error : undefined;
  const problem = progress?.cancelFailed ? (zh ? "取消失败，仍在下载。" : "Could not cancel. Still downloading.")
    : error ? explain(error, zh)
    : file?.remembered === false ? (zh ? "已保存，重启后请到下载目录查找。" : "Saved. After restart, find it in Downloads.") : "";
  async function act(action: "open" | "reveal") {
    if (!task || result?.phase !== "saved" || result.opening) return;
    update(task.id, { ...result, opening: true, error: undefined });
    try {
      await actOnDesktopAttachment(result.file.download_id, action);
      update(task.id, { ...result, error: undefined });
    } catch (error) {
      if ((error as { code?: string })?.code === "download_changed") update(task.id, { phase: "failed", error });
      else update(task.id, { ...result, error });
    }
  }
  return {
    start: path ? () => start(path, name) : null,
    cancel: task && busy(task) ? () => cancel(task.id) : null,
    busy: busy(task), cancelling, progress, percent, progressText, file, act, problem,
    opening: result?.phase === "saved" && result.opening,
    failed: result?.phase === "failed",
    cancelled: result?.phase === "cancelled",
    reveal: file && getDesktopPlatform() === "win32-x64"
      ? (zh ? "在文件资源管理器中显示" : "Show in File Explorer")
      : (zh ? "在访达中显示" : "Show in Finder"),
    label: cancelling ? (zh ? "正在取消…" : "Cancelling…") :
      (zh ? `下载中，取消下载 ${name}` : `Downloading… Cancel download of ${name}`),
  };
}

export type DesktopDownload = ReturnType<typeof useDesktopDownload>;

/** Local actions replace the download button in previews and video toolbars. */
export function DownloadActions({ download: d }: { download: DesktopDownload }) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  return <span className="desktop-download-actions">
    {d.file && <>
      <span className="desktop-download-done" role="status" title={d.file.path}><Check size={13} />{zh ? "已下载" : "Downloaded"}</span>
      {d.file.can_open && <button type="button" disabled={d.opening} onClick={() => void d.act("open")}>
        {zh ? "打开文件" : "Open file"}
      </button>}
      <button type="button" disabled={d.opening} aria-label={d.reveal} title={d.file.path} onClick={() => void d.act("reveal")}><FolderOpen size={16} /></button>
    </>}
    {d.problem && <span role="alert">{d.problem}</span>}
    {d.failed && <button type="button" onClick={() => void d.start?.()}>{zh ? "重试" : "Retry"}</button>}
  </span>;
}

export function CancelIcon() {
  return <span className="desktop-download-spinner" aria-hidden><X size={10} /></span>;
}
