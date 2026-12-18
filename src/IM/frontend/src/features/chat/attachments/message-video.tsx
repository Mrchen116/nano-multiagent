import { mediaHttp } from "@nano/product-contracts/im-media-http";
import * as Dialog from "@radix-ui/react-dialog";
import { Download, Film, Maximize2, PanelRight, Play, RotateCcw, X } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import { authFetch } from "../../auth/auth-fetch";
import { useAuthStore } from "../../auth/auth-store";
import { useOptionalArtifactWorkspace } from "../artifacts/artifact-context";
import type { Attachment } from "../chat-types";
import { protectedResourceUrl } from "../components/message-image";
import { AttachmentLink } from "./attachment-link";
import { formatByteSize, parseProtectedAttachmentParams } from "./attachment-preview";

/** Local window event dispatched when any chat video begins playback so sibling videos pause. */
export const VIDEO_PLAY_EVENT = "im:video-play";

/** Format a video duration in seconds as `M:SS` or `H:MM:SS`.
 *
 * Args:
 *   seconds: Raw media duration in seconds.
 *
 * Returns:
 *   Compact human-readable duration label, or empty string when invalid/unknown.
 */
export function formatVideoDuration(seconds: number | null | undefined): string {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return "";
  const total = Math.max(1, Math.round(seconds));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

interface StreamMeta {
  url: string;
  byteSize: number;
  contentType: string;
  expiresAtMs: number;
}

const TOKEN_REFRESH_SKEW_MS = 15_000;

function isStreamTokenStale(meta: StreamMeta): boolean {
  return Number.isFinite(meta.expiresAtMs) && Date.now() >= meta.expiresAtMs - TOKEN_REFRESH_SKEW_MS;
}

type VideoLoadState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; meta: StreamMeta }
  | { status: "error"; retryable: boolean; kind: "network" | "unsupported" };

export interface MessageVideoProps {
  attachment: Attachment;
  name: string;
  messageId?: string;
  threadRootMessageId?: string;
}

/** Render a protected IM video attachment with lazy metadata poster, inline playback, and theater modal. */
export function MessageVideo({ attachment, name, messageId, threadRootMessageId }: MessageVideoProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const userId = useAuthStore((state) => (state.accessToken ? state.user?.id : undefined));
  const params = parseProtectedAttachmentParams(attachment.url);
  const privateUrl = protectedResourceUrl(attachment.url);

  // Never pass an external or non-attachment URL directly to <video src>; keep safe download fallback.
  if (!params || !privateUrl) {
    return (
      <div className="chat-attachment-chip chat-attachment-chip--doc">
        <AttachmentLink
          href={attachment.url}
          fileName={name}
          messageId={messageId}
          title={name}
          className="chat-attachment-card-action"
          wrapperClassName="chat-attachment-card-wrap"
        >
          <span className="chat-attachment-file-badge chat-attachment-file-badge--media" aria-hidden="true">
            <Film size={18} strokeWidth={1.75} />
          </span>
          <span className="chat-attachment-file-meta">
            <span className="chat-attachment-file-title">{name}</span>
            <span className="chat-attachment-file-ext">{zh ? "视频" : "VIDEO"}</span>
          </span>
          <span className="chat-attachment-download-icon" aria-hidden="true">
            <Download size={15} strokeWidth={1.85} />
          </span>
        </AttachmentLink>
      </div>
    );
  }

  return (
    <PrivateMessageVideo
      key={`${userId ?? ""}:${privateUrl}`}
      conversationId={params.conversation_id}
      resourceId={params.resource_id}
      privateUrl={privateUrl}
      signedIn={Boolean(userId)}
      name={name}
      messageId={messageId}
      threadRootMessageId={threadRootMessageId}
    />
  );
}

function PrivateMessageVideo({
  conversationId,
  resourceId,
  privateUrl,
  signedIn,
  name,
  messageId,
  threadRootMessageId,
}: {
  conversationId: string;
  resourceId: string;
  privateUrl: string;
  signedIn: boolean;
  name: string;
  messageId?: string;
  threadRootMessageId?: string;
}) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const artifactWorkspace = useOptionalArtifactWorkspace();
  const instanceId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const inlineVideoRef = useRef<HTMLVideoElement>(null);
  const modalVideoRef = useRef<HTMLVideoElement>(null);
  const [inView, setInView] = useState(() => typeof IntersectionObserver !== "function");
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<VideoLoadState>({ status: "idle" });
  const [playingInline, setPlayingInline] = useState(false);
  const [pendingPlay, setPendingPlay] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [duration, setDuration] = useState<number | null>(null);
  const [aspectRatio, setAspectRatio] = useState<number | null>(null);
  const [posterReady, setPosterReady] = useState(false);

  useEffect(() => {
    if (inView || !containerRef.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setInView(true);
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [inView]);

  const shouldMint = signedIn && (inView || playingInline || modalOpen || pendingPlay);

  useEffect(() => {
    if (!shouldMint) return;
    const controller = new AbortController();
    setState({ status: "loading" });
    setPosterReady(false);
    void (async () => {
      try {
        const op = mediaHttp.videoStreamUrl.request({
          params: { conversation_id: conversationId, resource_id: resourceId },
        });
        const response = await authFetch(op.path, {
          signal: controller.signal,
          cache: "no-store",
          redirect: "error",
        });
        if (!response.ok) {
          if (response.status === 415) {
            if (!controller.signal.aborted) {
              setState({ status: "error", retryable: false, kind: "unsupported" });
            }
            return;
          }
          throw new Error(`HTTP ${response.status}`);
        }
        const decoded = op.decode(await response.json());
        const resolvedUrl = new URL(decoded.url, window.location.origin).href;
        const expiresAtMs = Date.parse(decoded.expires_at);
        if (controller.signal.aborted) return;
        setState({
          status: "ready",
          meta: {
            url: resolvedUrl,
            byteSize: decoded.byte_size,
            contentType: decoded.content_type,
            expiresAtMs,
          },
        });
      } catch {
        if (!controller.signal.aborted) {
          setState({ status: "error", retryable: true, kind: "network" });
          setPendingPlay(false);
        }
      }
    })();
    return () => controller.abort();
  }, [shouldMint, conversationId, resourceId, attempt]);

  // Stop playback and discard stream state immediately if conversation access is revoked.
  useEffect(() => {
    const onInvalidated = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (id !== conversationId) return;
      inlineVideoRef.current?.pause();
      modalVideoRef.current?.pause();
      setPlayingInline(false);
      setPendingPlay(false);
      setModalOpen(false);
      setState({ status: "error", retryable: false, kind: "network" });
    };
    window.addEventListener("im:conversation-invalidated", onInvalidated);
    return () => window.removeEventListener("im:conversation-invalidated", onInvalidated);
  }, [conversationId]);

  // Pause this video whenever another chat video starts playing.
  useEffect(() => {
    const onOtherPlay = (event: Event) => {
      const activeId = (event as CustomEvent<string>).detail;
      if (activeId === instanceId) return;
      if (inlineVideoRef.current && !inlineVideoRef.current.paused) {
        inlineVideoRef.current.pause();
      }
      if (modalVideoRef.current && !modalVideoRef.current.paused) {
        modalVideoRef.current.pause();
      }
    };
    window.addEventListener(VIDEO_PLAY_EVENT, onOtherPlay);
    return () => window.removeEventListener(VIDEO_PLAY_EVENT, onOtherPlay);
  }, [instanceId]);

  const notifyPlay = useCallback(() => {
    window.dispatchEvent(new CustomEvent(VIDEO_PLAY_EVENT, { detail: instanceId }));
  }, [instanceId]);

  useEffect(() => {
    if (!pendingPlay || state.status !== "ready") return;
    setPendingPlay(false);
    setPlayingInline(true);
    notifyPlay();
    const el = inlineVideoRef.current;
    if (el) {
      if (el.currentTime < 0.05) {
        try {
          el.currentTime = 0;
        } catch {
          // Ignore seek errors before metadata completes.
        }
      }
      void el.play().catch(() => {});
    }
  }, [pendingPlay, state.status, notifyPlay]);

  const handleInlinePlayClick = () => {
    if (!signedIn) return;
    setInView(true);
    if (state.status === "ready") {
      if (isStreamTokenStale(state.meta)) {
        setPendingPlay(true);
        setAttempt((n) => n + 1);
        return;
      }
      setPlayingInline(true);
      notifyPlay();
      const el = inlineVideoRef.current;
      if (el) {
        if (el.currentTime < 0.05) {
          try {
            el.currentTime = 0;
          } catch {
            // Ignore seek errors before metadata completes.
          }
        }
        void el.play().catch(() => {});
      }
    } else if (state.status === "error") {
      setPendingPlay(true);
      setAttempt((n) => n + 1);
    } else {
      setPendingPlay(true);
    }
  };

  const handleOpenModal = () => {
    if (!signedIn) return;
    inlineVideoRef.current?.pause();
    setPlayingInline(false);
    setInView(true);
    if (state.status === "error" || (state.status === "ready" && isStreamTokenStale(state.meta))) {
      setAttempt((n) => n + 1);
    }
    notifyPlay();
    setModalOpen(true);
  };

  const handleRetry = () => {
    setPlayingInline(false);
    setPendingPlay(false);
    setAttempt((n) => n + 1);
  };

  const handleVideoElementError = (video: HTMLVideoElement | null) => {
    const code = video?.error?.code;
    const staleToken = state.status === "ready" && isStreamTokenStale(state.meta);
    // Browsers emit MEDIA_ERR_SRC_NOT_SUPPORTED (4) for HTTP 401/5xx and JSON errors as well as codec
    // mismatches, so keep retry enabled to re-mint video-stream-url (server 415 stays non-retryable).
    const unsupported = !staleToken && (code === 3 || code === 4);
    setPlayingInline(false);
    setPendingPlay(false);
    setState({
      status: "error",
      retryable: true,
      kind: unsupported ? "unsupported" : "network",
    });
  };

  const handleMetadata = (video: HTMLVideoElement) => {
    if (Number.isFinite(video.duration) && video.duration > 0) {
      setDuration(video.duration);
    }
    if (video.videoWidth > 0 && video.videoHeight > 0) {
      setAspectRatio(Math.min(Math.max(video.videoWidth / video.videoHeight, 0.56), 2.1));
    }
    setPosterReady(true);
  };

  const durationText = formatVideoDuration(duration);
  const sizeText = state.status === "ready" && state.meta.byteSize > 0
    ? formatByteSize(state.meta.byteSize)
    : "";
  const streamSrc = state.status === "ready" ? state.meta.url : undefined;
  // Keep src stable across poster -> inline play transitions so HTMLMediaElement never resets play().
  // The #t=0.001 client-only fragment prompts Safari/WKWebView to paint the first frame at rest.
  const inlineSrc = streamSrc ? `${streamSrc}#t=0.001` : undefined;

  if (!signedIn) {
    return (
      <div className="chat-message-video chat-message-video--error" role="status">
        <div className="chat-message-video-fallback">
          <Film size={20} strokeWidth={1.75} aria-hidden="true" />
          <span className="chat-message-video-error-text">
            {zh ? "请登录后播放视频" : "Sign in to play video"}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      className={`chat-message-video${playingInline ? " chat-message-video--playing" : ""}${state.status === "error" ? " chat-message-video--error" : ""}`}
      data-testid="chat-message-video"
    >
      <div
        className="chat-message-video-stage"
        style={aspectRatio ? { aspectRatio: String(aspectRatio) } : undefined}
      >
        {state.status === "error" ? (
          <div className="chat-message-video-fallback" role="status">
            <Film size={22} strokeWidth={1.75} aria-hidden="true" />
            <span className="chat-message-video-error-text">
              {state.kind === "unsupported"
                ? (zh ? "当前浏览器不支持直接播放此视频格式" : "This browser cannot play this video format")
                : (zh ? "视频加载失败" : "Unable to load video")}
            </span>
            <div className="chat-message-video-fallback-actions">
              {state.retryable && (
                <button
                  type="button"
                  className="chat-message-video-retry-btn"
                  onClick={handleRetry}
                >
                  <RotateCcw size={13} strokeWidth={2} aria-hidden="true" />
                  <span>{zh ? "重试" : "Retry"}</span>
                </button>
              )}
              <AttachmentLink
                href={privateUrl}
                fileName={name}
                forceDownload
                title={zh ? `下载 ${name}` : `Download ${name}`}
                ariaLabel={zh ? `下载 ${name}` : `Download ${name}`}
                className="chat-message-video-fallback-dl"
              >
                <Download size={13} strokeWidth={2} aria-hidden="true" />
                <span>{zh ? "下载原视频" : "Download video"}</span>
              </AttachmentLink>
            </div>
          </div>
        ) : (
          <>
            <video
              ref={inlineVideoRef}
              className={`chat-message-video-el${posterReady || playingInline ? " chat-message-video-el--ready" : ""}`}
              src={inlineSrc}
              controls={playingInline}
              playsInline
              preload="metadata"
              aria-label={name}
              onLoadedMetadata={(e) => handleMetadata(e.currentTarget)}
              onLoadedData={() => setPosterReady(true)}
              onPlay={() => {
                setPlayingInline(true);
                notifyPlay();
              }}
              onError={(e) => handleVideoElementError(e.currentTarget)}
            />
            {!playingInline && (
              <button
                type="button"
                className="chat-message-video-play-overlay"
                onClick={handleInlinePlayClick}
                aria-label={zh ? `播放视频 ${name}` : `Play video ${name}`}
              >
                {!posterReady && (
                  <span className="chat-message-video-poster-placeholder" aria-hidden="true">
                    <Film size={24} strokeWidth={1.5} />
                  </span>
                )}
                <span className="chat-message-video-play-btn" aria-hidden="true">
                  <Play size={22} fill="currentColor" strokeWidth={1.8} />
                </span>
                {(durationText || sizeText) && (
                  <span className="chat-message-video-badges" aria-hidden="true">
                    {durationText && <span className="chat-message-video-badge">{durationText}</span>}
                    {sizeText && <span className="chat-message-video-badge">{sizeText}</span>}
                  </span>
                )}
              </button>
            )}
          </>
        )}
      </div>

      <div className="chat-message-video-bar">
        <span className="chat-message-video-name" title={name}>
          {name}
        </span>
        <div className="chat-message-video-actions">
          {state.status !== "error" && artifactWorkspace && (
            <button
              type="button"
              className="chat-message-video-icon-btn"
              onClick={() => {
                inlineVideoRef.current?.pause();
                setPlayingInline(false);
                artifactWorkspace.openArtifact({
                  kind: "im_attachment",
                  href: privateUrl,
                  fileName: name,
                  contentType: state.status === "ready" ? state.meta.contentType : "video/mp4",
                  conversationId,
                  ...(messageId ? { messageId } : {}),
                  ...(threadRootMessageId ? { threadRootMessageId } : {}),
                });
              }}
              title={zh ? "在右侧面板打开" : "Open in side panel"}
              aria-label={zh ? `在右侧打开 ${name}` : `Open ${name} in side panel`}
            >
              <PanelRight size={14} strokeWidth={1.85} aria-hidden="true" />
            </button>
          )}
          {state.status !== "error" && (
            <button
              type="button"
              className="chat-message-video-icon-btn"
              onClick={handleOpenModal}
              title={zh ? "弹窗放大播放" : "Open theater player"}
              aria-label={zh ? `放大播放 ${name}` : `Open theater player for ${name}`}
            >
              <Maximize2 size={14} strokeWidth={1.85} aria-hidden="true" />
            </button>
          )}
          <AttachmentLink
            href={privateUrl}
            fileName={name}
            forceDownload
            title={zh ? `下载 ${name}` : `Download ${name}`}
            ariaLabel={zh ? `下载 ${name}` : `Download ${name}`}
            className="chat-message-video-icon-btn"
            wrapperClassName="chat-message-video-dl-wrap"
          >
            <Download size={14} strokeWidth={1.85} aria-hidden="true" />
          </AttachmentLink>
        </div>
      </div>

      <Dialog.Root
        open={modalOpen}
        onOpenChange={(next) => {
          if (!next) modalVideoRef.current?.pause();
          setModalOpen(next);
        }}
      >
        <Dialog.Portal>
          <Dialog.Overlay className="chat-image-preview-overlay" />
          <Dialog.Content className="chat-video-modal" aria-describedby={undefined}>
            <div className="chat-video-modal-header">
              <div className="chat-video-modal-title-group">
                <Dialog.Title className="chat-video-modal-title">{name}</Dialog.Title>
                {(durationText || sizeText) && (
                  <span className="chat-video-modal-meta">
                    {[durationText, sizeText].filter(Boolean).join(" · ")}
                  </span>
                )}
              </div>
              <div className="chat-video-modal-controls">
                <AttachmentLink
                  href={privateUrl}
                  fileName={name}
                  forceDownload
                  title={zh ? `下载 ${name}` : `Download ${name}`}
                  ariaLabel={zh ? `下载 ${name}` : `Download ${name}`}
                  className="chat-video-modal-btn"
                >
                  <Download size={16} strokeWidth={1.85} aria-hidden="true" />
                  <span>{zh ? "下载" : "Download"}</span>
                </AttachmentLink>
                <Dialog.Close
                  className="chat-video-modal-close"
                  aria-label={zh ? "关闭视频播放" : "Close video player"}
                >
                  <X size={18} strokeWidth={2} aria-hidden="true" />
                </Dialog.Close>
              </div>
            </div>
            <div className="chat-video-modal-body">
              {modalOpen && streamSrc ? (
                <video
                  ref={modalVideoRef}
                  className="chat-video-modal-player"
                  src={streamSrc}
                  controls
                  autoPlay
                  playsInline
                  aria-label={name}
                  onPlay={notifyPlay}
                  onLoadedMetadata={(e) => handleMetadata(e.currentTarget)}
                  onError={(e) => handleVideoElementError(e.currentTarget)}
                />
              ) : modalOpen && state.status === "error" ? (
                <div className="chat-message-video-fallback" role="status">
                  <Film size={28} strokeWidth={1.6} aria-hidden="true" />
                  <span className="chat-message-video-error-text">
                    {state.kind === "unsupported"
                      ? (zh ? "当前浏览器不支持直接播放此视频格式" : "This browser cannot play this video format")
                      : (zh ? "视频加载失败" : "Unable to load video")}
                  </span>
                  {state.retryable && (
                    <button
                      type="button"
                      className="chat-message-video-retry-btn"
                      onClick={handleRetry}
                    >
                      <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
                      <span>{zh ? "重试" : "Retry"}</span>
                    </button>
                  )}
                </div>
              ) : (
                <span className="chat-video-modal-loading" role="status">
                  {zh ? "正在加载视频…" : "Loading video…"}
                </span>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
