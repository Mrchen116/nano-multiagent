import * as Dialog from "@radix-ui/react-dialog";
import { AlertCircle, CheckCircle2, Download, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  actOnDesktopAttachment,
  cancelDesktopAttachment,
  saveDesktopAttachment,
} from "../../../desktop/desktop-api";
import { getDesktopPlatform, isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { randomUuid } from "../../../random-uuid";
import "./desktop-download.css";

type Saved = Awaited<ReturnType<typeof saveDesktopAttachment>>;
type Result =
  | { phase: "pending" | "cancelling" | "cancelled" }
  | { phase: "failed"; error: string }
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

/** Use the host receipt for protected files, including when the preview has a cached copy. */
export function useDesktopDownload(url: string | null, name: string, owner?: string) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const [result, setResult] = useState<Result | null>(null);
  const [problem, setProblem] = useState("");
  const [opening, setOpening] = useState(false);
  const active = useRef<string | null>(null);
  const busy = result?.phase === "pending" || result?.phase === "cancelling";

  useEffect(() => {
    function reset() {
      const id = active.current;
      active.current = null;
      if (id) void cancelDesktopAttachment(id).catch(() => {});
      setResult(null);
      setProblem("");
    }
    if (!url || !owner || !isDesktopClient()) return;
    window.addEventListener("im:conversation-invalidated", reset);
    return () => {
      window.removeEventListener("im:conversation-invalidated", reset);
      reset();
    };
  }, [owner, url]);

  async function start() {
    if (!owner || !url || active.current) return;
    const id = randomUuid();
    active.current = id;
    setProblem("");
    setResult({ phase: "pending" });
    try {
      const file = await saveDesktopAttachment({
        request_id: id,
        path: new URL(url).pathname,
        file_name: portableDownloadName(name),
      });
      if (active.current === id) setResult({ phase: "saved", file });
    } catch (error) {
      if (active.current !== id) return;
      setResult(
        (error as { code?: string })?.code === "download_cancelled"
          ? { phase: "cancelled" }
          : { phase: "failed", error: explain(error, zh) },
      );
    } finally {
      if (active.current === id) {
        active.current = null;
        setProblem("");
      }
    }
  }

  async function cancel() {
    const id = active.current;
    if (!id || result?.phase !== "pending") return;
    setProblem("");
    setResult({ phase: "cancelling" });
    // A late cancel can lose to the final rename. Only the save response decides the outcome.
    try {
      await cancelDesktopAttachment(id);
    } catch {
      if (active.current === id) {
        setResult({ phase: "pending" });
        setProblem(zh ? "取消请求失败，仍在等待下载结果。" : "Could not cancel. Waiting for the download result.");
      }
    }
  }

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

  const saved = result?.phase === "saved" ? result.file : null;
  const failed = result?.phase === "failed";
  const title = saved
    ? zh
      ? "下载完成"
      : "Download complete"
    : failed
      ? zh
        ? "下载失败"
        : "Download failed"
      : result?.phase === "cancelled"
        ? zh
          ? "已取消下载"
          : "Download cancelled"
        : result?.phase === "cancelling"
          ? zh
            ? "正在取消…"
            : "Cancelling…"
          : zh
            ? "下载中…"
            : "Downloading…";
  const Icon = saved ? CheckCircle2 : failed ? AlertCircle : Download;
  const panel = result && owner && (
    <Dialog.Root
      open
      onOpenChange={(next) => {
        if (!next && !busy) setResult(null);
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="chat-file-preview-overlay desktop-download-overlay" />
        <Dialog.Content
          className="chat-file-preview-dialog desktop-download-panel"
          onClick={(event) => event.stopPropagation()}
        >
          <header>
            <Icon size={20} aria-hidden="true" />
            <Dialog.Title aria-live="polite">{title}</Dialog.Title>
            {!busy && (
              <Dialog.Close aria-label={zh ? "关闭" : "Close"}>
                <X size={17} />
              </Dialog.Close>
            )}
          </header>
          <Dialog.Description asChild>
            <div>
              <strong>{saved?.file_name ?? name}</strong>
              {saved && <div className="desktop-download-path">{saved.path}</div>}
            </div>
          </Dialog.Description>
          {failed && <div role="alert">{result.error}</div>}
          {problem && <div role="alert">{problem}</div>}
          <footer>
            {busy && (
              <button className="im-btn im-btn-muted" disabled={result.phase === "cancelling"} onClick={cancel}>
                {zh ? "取消" : "Cancel"}
              </button>
            )}
            {saved && (
              <>
                <button className="im-btn im-btn-muted" disabled={opening} onClick={() => open(saved, "reveal")}>
                  {getDesktopPlatform() === "win32-x64"
                    ? zh
                      ? "在文件资源管理器中显示"
                      : "Show in File Explorer"
                    : zh
                      ? "在访达中显示"
                      : "Show in Finder"}
                </button>
                {saved.can_open && (
                  <button className="im-btn im-btn-primary" disabled={opening} onClick={() => open(saved, "open")}>
                    {zh ? "打开文件" : "Open file"}
                  </button>
                )}
              </>
            )}
            {!busy && !saved && (
              <button className="im-btn im-btn-primary" onClick={start}>
                {zh ? "重试" : "Retry"}
              </button>
            )}
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
  return { start: url && isDesktopClient() ? start : null, busy, panel };
}
