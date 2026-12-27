import { CancelIcon, DownloadActions, useDesktopDownload } from "./desktop-download";
import { isValidElement, useEffect, useRef, useState, type ReactNode } from "react";
import { authFetch } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { useTranslation } from "../../../i18n";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { baseNameFromPath, classifyArtifactKind } from "../artifacts/artifact-types";
import { protectedResourceUrl } from "../components/message-image";
import { parseProtectedAttachmentParams } from "./attachment-preview";

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") {
    return String(node);
  }
  if (Array.isArray(node)) {
    return node.map(extractNodeText).join("");
  }
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

/** Download member-protected bytes through authFetch, or open previewable links in the Artifact Panel. */
export function AttachmentLink({
  href,
  children,
  fileName,
  messageId,
  forceDownload = false,
  className = "chat-attachment-name",
  wrapperClassName = "chat-attachment-link-wrap",
  title,
  ariaLabel,
}: {
  href: string;
  children: ReactNode;
  fileName?: string;
  messageId?: string;
  forceDownload?: boolean;
  className?: string;
  wrapperClassName?: string;
  title?: string;
  ariaLabel?: string;
}) {
  const { t, i18n } = useTranslation();
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const self = useAuthStore(s => s.accessToken ? s.user?.id : undefined);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  const url = protectedResourceUrl(href);
  const explicitFileName = fileName?.trim() || "";
  const childText = extractNodeText(children).trim();
  const inferredName = explicitFileName || childText || baseNameFromPath(href);
  const previewableInWorkspace =
    !forceDownload &&
    Boolean(artifactWorkspace) &&
    Boolean(url) &&
    classifyArtifactKind(inferredName, null) !== "unsupported";
  const desktop = useDesktopDownload(url, inferredName || "attachment", self);
  useEffect(() => {
    const cancel = () => request.current?.abort();
    window.addEventListener("im:conversation-invalidated", cancel);
    return () => { cancel(); window.removeEventListener("im:conversation-invalidated", cancel); };
  }, [self, href]);
  if (!url) {
    return <a className={className} href={href} target="_blank" rel="noreferrer" title={title} aria-label={ariaLabel}>{children}</a>;
  }
  async function download() {
    if (!self || !url || busy) return;
    if (desktop.start) return desktop.start();
    const controller = new AbortController(); request.current = controller;
    setBusy(true); setFailed(false);
    try {
      const response = await authFetch(url, { signal: controller.signal, cache: "no-store", redirect: "error" });
      if (!response.ok) throw new Error("Attachment download failed");
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl; anchor.download = inferredName || "attachment";
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch { if (!controller.signal.aborted) setFailed(true); }
    finally { setBusy(false); }
  }
  if (!previewableInWorkspace && (desktop.file || desktop.failed)) {
    return <span className={wrapperClassName}>
      {!ariaLabel && children}
      <DownloadActions download={desktop} />
    </span>;
  }
  const cancelLabel = desktop.busy ? desktop.label : undefined;
  const card = className === "chat-attachment-card-action";
  return (
    <span className={wrapperClassName} data-busy={busy || desktop.busy ? "true" : undefined}>
      <button
        type="button"
        className={className}
        disabled={!self || busy || (!previewableInWorkspace && desktop.cancelling)}
        title={previewableInWorkspace ? title : (cancelLabel ?? title)}
        aria-label={previewableInWorkspace ? ariaLabel : (cancelLabel ?? ariaLabel)}
        onClick={() => {
          if (previewableInWorkspace && artifactWorkspace) {
            const params = parseProtectedAttachmentParams(href);
            artifactWorkspace.openArtifact({
              kind: "im_attachment",
              href,
              fileName: inferredName,
              contentType: null,
              conversationId: params?.conversation_id ?? artifactWorkspace.conversationId ?? "",
              ...(messageId ? { messageId } : {}),
            });
            return;
          }
          if (desktop.cancel) {
            void desktop.cancel();
            return;
          }
          void download();
        }}
      >
        {(previewableInWorkspace || !desktop.busy || card) && children}
        {!previewableInWorkspace && desktop.busy && <><CancelIcon />{desktop.progressText}</>}
      </button>
      {desktop.cancelled && className !== "chat-message-video-fallback-dl" && <span role="status">{i18n.language.startsWith("zh") ? "已取消" : "Cancelled"}</span>}
      {failed && <span className="chat-attachment-link-error" role="alert">{t("chat.messagePane.attachmentNetwork")}</span>}
    </span>
  );
}
