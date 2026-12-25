import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useRef, useState } from "react";
import { defaultUrlTransform, type UrlTransform } from "react-markdown";

import { getDesktopImOrigin, isDesktopClient } from "../../../desktop/desktop-context";
import { useTranslation } from "../../../i18n";
import { backgroundRead } from "../../auth/background-read";
import { authFetch } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { isCurrentImOrigin } from "../../navigation/in-app-im-link";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import { parseProtectedAttachmentParams } from "../attachments/attachment-preview";
import { useOptionalChatImageStream } from "../image-viewer/chat-image-stream-context";
import { AttachmentPreviewTrigger } from "../interactive/open-intelligent-ui/attachment-images";

const PENDING_IMAGE = /^nano-image-pending:\d+$/;
const PRIVATE_IMAGE_PATH = /^\/im\/v1\/conversations\/[a-zA-Z0-9_-]+\/(?:images|attachments)\/[a-zA-Z0-9_-]+$/;

/** Allow the display-only pending protocol on images without changing Web link sanitization. */
export const messageImageUrlTransform: UrlTransform = (url, key, node) => {
  if (node.tagName === "img" && key === "src" && PENDING_IMAGE.test(url)) return url;
  if (isDesktopClient() && node.tagName === "a" && key === "href" && /^file:\/\//i.test(url.trim())) {
    return url.trim();
  }
  return defaultUrlTransform(url);
};

export function protectedResourceUrl(src: string, conversationId?: string): string | null {
  try {
    const url = new URL(src, window.location.href);
    // Never forward a session token to a Markdown-supplied foreign origin or arbitrary API.
    if (
      !isCurrentImOrigin(url, window.location.href, getDesktopImOrigin()) ||
      !PRIVATE_IMAGE_PATH.test(url.pathname) ||
      url.search ||
      url.hash ||
      url.username ||
      url.password ||
      (conversationId !== undefined && url.pathname.split("/")[4] !== conversationId)
    ) {
      return null;
    }
    // Always normalize onto window.location.origin so Desktop requests route through the local
    // loopback proxy with credentials AND downstream `new URL(url)` callers stay valid.
    return new URL(url.pathname, window.location.origin).href;
  } catch {
    return null;
  }
}

interface MessageImageProps {
  src?: string;
  alt?: string;
  title?: string;
  messageId?: string;
  disableStreamViewer?: boolean;
  onCardVisibility?(visible: boolean): void;
}

/** Render an inline reply image, binding private bytes to the currently signed-in user. */
export function MessageImage({ src = "", alt = "", title, messageId, disableStreamViewer = false, onCardVisibility }: MessageImageProps) {
  const { t } = useTranslation();
  const userId = useAuthStore((state) => state.accessToken ? state.user?.id : undefined);
  if (PENDING_IMAGE.test(src)) {
    return <span className="chat-message-image-state" role="status">{t("chat.messagePane.imageLoading")}</span>;
  }
  const privateUrl = protectedResourceUrl(src);
  if (privateUrl) {
    // Remount on account/source changes so old bytes and open previews cannot survive a switch.
    return <PrivateMessageImage key={`${userId ?? ""}:${privateUrl}`} url={privateUrl} signedIn={!!userId} alt={alt} title={title} messageId={messageId} disableStreamViewer={disableStreamViewer} onCardVisibility={onCardVisibility} />;
  }
  if (!src) {
    return <span className="chat-message-image-state chat-message-image-state--error" role="status">{t("chat.messagePane.imageFailed")}</span>;
  }
  return <img src={src} alt={alt} title={title} />;
}

/** Fetch a protected image only while its owning view is mounted. */
function useImageBlob(url: string, enabled: boolean, attempt: number, thumbnail: boolean) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let objectUrl: string | null = null;
    setBlobUrl(null);
    setFailed(false);
    void (async () => {
      try {
        const read = async () => {
          const response = await authFetch(thumbnail ? url + "?view=thumbnail" : url, {
            signal: controller.signal, cache: "no-store", redirect: "error", priority: thumbnail ? "low" : "high"
          });
          if (!response.ok) throw new Error("Image request failed");
          return response.blob();
        };
        const blob = await (thumbnail ? backgroundRead(controller.signal, read) : read());
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [url, enabled, attempt, thumbnail]);

  return {blobUrl, failed, setFailed};
}

function OriginalImage({url, alt}: {url:string; alt?:string}) {
  const {t} = useTranslation();
  const [attempt, setAttempt] = useState(0);
  const {blobUrl, failed, setFailed} = useImageBlob(url, true, attempt, false);
  if (failed) return <button type="button" className="tasks-button" onClick={() => setAttempt(n => n + 1)}>{t("chat.messagePane.imageRetry")}</button>;
  if (!blobUrl) return <span role="status">{t("chat.messagePane.imageLoading")}</span>;
  return <img src={blobUrl} alt={alt} onError={() => setFailed(true)} />;
}

function PrivateMessageImage({ url, signedIn, alt, title, messageId, disableStreamViewer = false, onCardVisibility }: MessageImageProps & { url: string; signedIn: boolean; alt: string }) {
  const { t } = useTranslation();
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const chatImageStream = useOptionalChatImageStream();
  const [loaded, setLoaded] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [open, setOpen] = useState(false);
  const placeholder = useRef<HTMLSpanElement>(null);
  const buttonTriggerRef = useRef<HTMLButtonElement>(null);
  const [inView, setInView] = useState(() => typeof IntersectionObserver !== "function");
  useEffect(() => {
    if (inView || !placeholder.current) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setInView(true);
    }, {
      root: placeholder.current.closest(".chat-pane-messages"),
      rootMargin: "600px 0px",
    });
    observer.observe(placeholder.current);
    return () => observer.disconnect();
  }, [inView]);
  const {blobUrl, failed, setFailed} = useImageBlob(url, signedIn && inView, attempt, true);
  const cardTrigger = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const invalidate = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (new URL(url, window.location.href).pathname.split("/")[4] !== id) return;
      setOpen(false); setLoaded(null); setAttempt(n => n + 1);
    };
    window.addEventListener("im:conversation-invalidated", invalidate);
    return () => window.removeEventListener("im:conversation-invalidated", invalidate);
  }, [url]);

  const visible = signedIn && !failed && !!blobUrl && loaded === blobUrl;
  useEffect(() => {
    if (!visible || !onCardVisibility) return;
    onCardVisibility(true);
    return () => onCardVisibility(false);
  }, [visible, onCardVisibility]);

  if (!signedIn) return <span className="chat-message-image-state chat-message-image-state--error" role="status">{t("chat.messagePane.imageFailed")}</span>;
  if (!blobUrl && !failed) {
    return <span ref={placeholder} className="chat-message-image-state" role="status">{t("chat.messagePane.imageLoading")}</span>;
  }
  const image = failed ? t("chat.messagePane.viewOriginalImage") :
    <img key={blobUrl} src={blobUrl!} alt={alt} title={title}
      onLoad={onCardVisibility ? () => setLoaded(blobUrl) : undefined} onError={() => setFailed(true)} />;
  const previewLabel = failed ? t("chat.messagePane.viewOriginalImage") : t("chat.messagePane.imageEnlarge", { name: alt });
  const openInViewerOrArtifactPanel = () => {
    const fileName = alt.trim() || "image";
    if (
      !disableStreamViewer &&
      chatImageStream?.openImage({
        url,
        fileName,
        messageId,
        triggerEl: onCardVisibility ? cardTrigger.current : buttonTriggerRef.current,
      })
    ) {
      return;
    }
    if (!artifactWorkspace) {
      setOpen(true);
      return;
    }
    const params = parseProtectedAttachmentParams(url);
    const ext = fileName.includes(".") ? fileName.split(".").pop()?.toLowerCase() : "";
    const contentType =
      ext === "jpg" || ext === "jpeg"
        ? "image/jpeg"
        : ext === "webp"
          ? "image/webp"
          : ext === "gif"
            ? "image/gif"
            : ext === "avif"
              ? "image/avif"
              : ext === "bmp"
                ? "image/bmp"
                : ext === "png"
                  ? "image/png"
                  : "image/*";
    artifactWorkspace.openArtifact({
      kind: "im_attachment",
      href: url,
      fileName,
      contentType,
      conversationId: params?.conversation_id ?? artifactWorkspace.conversationId ?? "",
      ...(messageId ? { messageId } : {}),
    });
  };
  if (artifactWorkspace) {
    return (
      <>
        {failed && <span className="chat-message-image-state chat-message-image-state--error" role="status">{t("chat.messagePane.imageFailed")}
          <button type="button" onClick={() => setAttempt(value => value + 1)}>{t("chat.messagePane.imageRetry")}</button>
        </span>}
        {onCardVisibility
          ? <AttachmentPreviewTrigger ref={cardTrigger} aria-label={previewLabel} onActivate={openInViewerOrArtifactPanel}>{image}</AttachmentPreviewTrigger>
          : <button ref={buttonTriggerRef} className="chat-message-image" type="button" aria-label={previewLabel} onClick={openInViewerOrArtifactPanel}>{image}</button>}
      </>
    );
  }
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      {failed && <span className="chat-message-image-state chat-message-image-state--error" role="status">{t("chat.messagePane.imageFailed")}
        <button type="button" onClick={() => setAttempt(value => value + 1)}>{t("chat.messagePane.imageRetry")}</button>
      </span>}
      {onCardVisibility
        ? <AttachmentPreviewTrigger ref={cardTrigger} aria-label={previewLabel} aria-haspopup="dialog"
            aria-expanded={open} onActivate={openInViewerOrArtifactPanel}>{image}</AttachmentPreviewTrigger>
        : <button ref={buttonTriggerRef} className="chat-message-image" type="button" aria-label={previewLabel} onClick={openInViewerOrArtifactPanel}>{image}</button>}
      <Dialog.Portal>
        <Dialog.Overlay className="chat-image-preview-overlay" />
        <Dialog.Content className="chat-image-preview" aria-describedby={undefined}
          onCloseAutoFocus={event => {
            if (!cardTrigger.current) return;
            event.preventDefault();
            cardTrigger.current.focus();
          }}>
          <Dialog.Title className="sr-only">{t("chat.messagePane.imagePreview")}</Dialog.Title>
          <Dialog.Close className="chat-image-preview-close" aria-label={t("chat.messagePane.imageClose")}>
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </Dialog.Close>
          {open && <OriginalImage url={url} alt={alt} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
