import {
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  ImageOff,
  Maximize2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "../../../i18n";
import type { ChatImageStreamItem } from "./stream-images";
import { useImageZoomPan } from "./use-image-zoom-pan";
import { useProtectedOriginalImage } from "./use-protected-original-image";
import { INITIAL_VIEW_STATE, type ImageViewState } from "./zoom-math";
import "./chat-image-viewer.css";

export interface ChatImageViewerCanvasProps {
  /** `"lightbox"` for Desktop Web in-page modal, `"window"` for Desktop native & Web standalone tab. */
  variant: "lightbox" | "window";
  /** Hide the 38px HTML titlebar on Windows Desktop where the OS native titlebar shows `document.title`. */
  hideTitlebar?: boolean;
  items: readonly ChatImageStreamItem[];
  index: number;
  revoked: boolean;
  popupBlocked?: boolean;
  initialView?: ImageViewState | null;
  onIndexChange(nextIndex: number): void;
  onClose?(): void;
  onPopOut?(currentView: ImageViewState): void;
  onRevoked?(): void;
}

const WINDOW_PADDING = { top: 10, right: 12, bottom: 54, left: 12 };
const LIGHTBOX_PADDING = { top: 64, right: 72, bottom: 70, left: 72 };

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Shared Tight Light Native Studio image viewer canvas used across Desktop native window,
 * Desktop Web in-page Lightbox, and Web standalone `/image-viewer` tabs.
 */
export function ChatImageViewerCanvas({
  variant,
  hideTitlebar = false,
  items,
  index,
  revoked,
  popupBlocked = false,
  initialView = null,
  onIndexChange,
  onClose,
  onPopOut,
  onRevoked,
}: ChatImageViewerCanvasProps) {
  const { i18n } = useTranslation();
  const zh = i18n.language.startsWith("zh");
  const rootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const safeIndex = items.length > 0 ? Math.max(0, Math.min(items.length - 1, index)) : 0;
  const currentItem = !revoked && items.length > 0 ? items[safeIndex] ?? null : null;
  const [naturalSize, setNaturalSize] = useState<{ w: number; h: number } | null>(null);

  const { status, blobUrl, retry, markDecodeError } = useProtectedOriginalImage(
    currentItem?.url ?? null,
    Boolean(currentItem) && !revoked,
    onRevoked,
  );

  const padding = variant === "lightbox" ? LIGHTBOX_PADDING : WINDOW_PADDING;
  const imageInteractive = !revoked && status === "ready" && Boolean(blobUrl);

  const zoom = useImageZoomPan({
    stageRef,
    naturalSize,
    padding,
    active: imageInteractive,
    initialView,
  });

  // Apply initialView once on first image load; reset to fit on subsequent index switches.
  const appliedInitialRef = useRef(false);
  const prevUrlRef = useRef<string | null>(currentItem?.url ?? null);
  useEffect(() => {
    const nextUrl = currentItem?.url ?? null;
    if (prevUrlRef.current !== nextUrl) {
      prevUrlRef.current = nextUrl;
      setNaturalSize(null);
      zoom.resetFit(INITIAL_VIEW_STATE);
    } else if (!appliedInitialRef.current && initialView) {
      appliedInitialRef.current = true;
      zoom.resetFit(initialView);
    }
  }, [currentItem?.url, initialView, zoom.resetFit]);

  // Synchronize document.title in standalone windows so Windows native titlebar & macOS Mission Control stay live.
  useEffect(() => {
    if (variant !== "window") return;
    if (revoked || !currentItem) {
      document.title = zh ? "图片查看" : "Image Viewer";
      return;
    }
    const counter = `${safeIndex + 1} / ${items.length}`;
    document.title = `${currentItem.fileName} · ${counter}`;
  }, [variant, revoked, currentItem, safeIndex, items.length, zh]);

  const canPrev = !revoked && items.length > 1 && safeIndex > 0;
  const canNext = !revoked && items.length > 1 && safeIndex < items.length - 1;

  const goPrev = useCallback(() => {
    if (canPrev) onIndexChange(safeIndex - 1);
  }, [canPrev, onIndexChange, safeIndex]);

  const goNext = useCallback(() => {
    if (canNext) onIndexChange(safeIndex + 1);
  }, [canNext, onIndexChange, safeIndex]);

  // Move keyboard focus into the viewer container on mount and when standalone items become ready
  // so ArrowLeft/ArrowRight & Escape work immediately in both Web Lightbox and Desktop WKWebView.
  useEffect(() => {
    if (items.length === 0 && variant === "window") return;
    rootRef.current?.focus({ preventScroll: true });
  }, [variant, items.length > 0]);

  // Keyboard navigation active ONLY while this viewer is open/mounted.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (isEditableKeyboardTarget(event.target)) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        goPrev();
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        goNext();
      } else if (event.key === "Escape" && variant === "lightbox" && onClose) {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [goPrev, goNext, variant, onClose]);

  // Prevent wheel events on Lightbox chrome/backdrop from scrolling underlying chat or Excel.
  useEffect(() => {
    if (variant !== "lightbox") return;
    const root = rootRef.current;
    if (!root) return;
    const blockBackdropWheel = (event: WheelEvent) => {
      if (stageRef.current?.contains(event.target as Node)) return;
      event.preventDefault();
    };
    root.addEventListener("wheel", blockBackdropWheel, { passive: false });
    return () => root.removeEventListener("wheel", blockBackdropWheel);
  }, [variant]);

  const labels = useMemo(
    () =>
      zh
        ? {
            dialog: "图片查看器",
            prev: "上一张",
            next: "下一张",
            zoomOut: "缩小",
            zoomIn: "放大",
            fit: "适应窗口",
            popOut: "独立打开",
            close: "关闭图片",
            toolbar: "缩放工具栏",
            loading: "正在加载原图…",
            failedTitle: "原图暂时无法加载",
            failedDesc: "请检查网络后重试，或切换查看其他图片。",
            retry: "重新加载",
            revokedTitle: "无法继续查看此图片",
            revokedDesc: "你的登录状态已变更或已失去该会话的访问权限。",
            blockedNotice: "浏览器拦截了新窗口，仍可在这里继续查看。",
            blockedRetry: "重试",
          }
        : {
            dialog: "Image Viewer",
            prev: "Previous image",
            next: "Next image",
            zoomOut: "Zoom out",
            zoomIn: "Zoom in",
            fit: "Fit to window",
            popOut: "Open in new window",
            close: "Close image",
            toolbar: "Zoom controls",
            loading: "Loading original image…",
            failedTitle: "Unable to load original image",
            failedDesc: "Check your connection and retry, or view another image.",
            retry: "Reload",
            revokedTitle: "This image is no longer available",
            revokedDesc: "Your session changed or access to this conversation was revoked.",
            blockedNotice: "New window was blocked by the browser. You can keep viewing here.",
            blockedRetry: "Retry",
          },
    [zh],
  );

  const counterText = !revoked && items.length > 0 ? `${safeIndex + 1} / ${items.length}` : "";
  const showNavArrows = !revoked && items.length > 1;
  const imgClassName = [
    "civ-stage-img",
    zoom.view.scale > 1.01 ? "civ-stage-img--zoomed" : "",
    zoom.canPan ? "civ-stage-img--pannable" : "",
    zoom.isDragging ? "civ-stage-img--dragging" : "",
  ]
    .filter(Boolean)
    .join(" ");

  const handleStageClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (variant === "lightbox" && onClose && event.target === stageRef.current) {
      onClose();
    }
  };

  return (
    <div
      ref={rootRef}
      className={variant === "lightbox" ? "civ-lightbox-backdrop" : "civ-window-root"}
      role="dialog"
      aria-modal={variant === "lightbox" ? true : undefined}
      aria-label={labels.dialog}
      tabIndex={-1}
      data-testid={variant === "lightbox" ? "chat-image-lightbox" : "chat-image-window"}
    >
      {variant === "window" && !hideTitlebar && (
        <header className="civ-titlebar" data-testid="chat-image-titlebar">
          <div className="civ-title-group">
            <span className="civ-filename" data-testid="chat-image-filename">
              {currentItem?.fileName ?? labels.dialog}
            </span>
            {counterText && (
              <span className="civ-counter" data-testid="chat-image-counter">
                {counterText}
              </span>
            )}
          </div>
        </header>
      )}

      {variant === "lightbox" && (
        <>
          <div className="civ-lightbox-top-pill" data-testid="chat-image-titlebar">
            <span className="civ-filename" data-testid="chat-image-filename">
              {currentItem?.fileName ?? labels.dialog}
            </span>
            {counterText && (
              <span className="civ-counter" data-testid="chat-image-counter">
                {counterText}
              </span>
            )}
          </div>
          {onClose && (
            <button
              type="button"
              className="civ-lightbox-close"
              aria-label={labels.close}
              data-testid="chat-image-close"
              onClick={onClose}
            >
              <X size={17} strokeWidth={2} aria-hidden="true" />
            </button>
          )}
        </>
      )}

      {variant === "lightbox" && popupBlocked && !revoked && (
        <div className="civ-blocked-banner" role="status" data-testid="chat-image-blocked-notice">
          <span>{labels.blockedNotice}</span>
          {onPopOut && (
            <button
              type="button"
              className="civ-blocked-retry"
              data-testid="chat-image-blocked-retry"
              onClick={() => onPopOut(zoom.viewRef.current)}
            >
              {labels.blockedRetry}
            </button>
          )}
        </div>
      )}

      <div
        ref={stageRef}
        className="civ-stage"
        data-testid="chat-image-stage"
        onClick={handleStageClick}
      >
        {showNavArrows && (
          <button
            type="button"
            className="civ-nav civ-nav--prev"
            aria-label={labels.prev}
            data-testid="chat-image-prev"
            disabled={!canPrev}
            onClick={(e) => {
              e.stopPropagation();
              goPrev();
            }}
          >
            <ChevronLeft size={variant === "lightbox" ? 19 : 17} strokeWidth={2} aria-hidden="true" />
          </button>
        )}

        {revoked ? (
          <div className="civ-state-card" role="status" data-testid="chat-image-revoked">
            <div className="civ-state-icon">
              <ImageOff size={20} strokeWidth={1.8} aria-hidden="true" />
            </div>
            <p className="civ-state-title">{labels.revokedTitle}</p>
            <p className="civ-state-desc">{labels.revokedDesc}</p>
          </div>
        ) : status === "error" ? (
          <div className="civ-state-card" role="status" data-testid="chat-image-error">
            <div className="civ-state-icon">
              <ImageOff size={20} strokeWidth={1.8} aria-hidden="true" />
            </div>
            <p className="civ-state-title">{labels.failedTitle}</p>
            <p className="civ-state-desc">{labels.failedDesc}</p>
            <button
              type="button"
              className="civ-state-btn"
              data-testid="chat-image-retry"
              onClick={retry}
            >
              {labels.retry}
            </button>
          </div>
        ) : status === "loading" || !blobUrl ? (
          <div className="civ-state-card" role="status" data-testid="chat-image-loading">
            <p className="civ-state-desc">{labels.loading}</p>
          </div>
        ) : (
          <img
            key={blobUrl}
            src={blobUrl}
            alt={currentItem?.fileName ?? ""}
            draggable={false}
            className={imgClassName}
            data-testid="chat-image-img"
            data-zoom-scale={zoom.view.scale.toFixed(4)}
            data-pan-cx={zoom.view.cx.toFixed(4)}
            data-pan-cy={zoom.view.cy.toFixed(4)}
            style={
              naturalSize && zoom.renderedW > 0 && zoom.renderedH > 0
                ? {
                    width: `${zoom.renderedW}px`,
                    height: `${zoom.renderedH}px`,
                    left: `${zoom.offsetLeft}px`,
                    top: `${zoom.offsetTop}px`,
                  }
                : {
                    opacity: 0,
                    pointerEvents: "none",
                  }
            }
            onLoad={(e) => {
              const img = e.currentTarget;
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
              }
            }}
            onError={markDecodeError}
            onPointerDown={zoom.onImagePointerDown}
            onPointerMove={zoom.onImagePointerMove}
            onPointerUp={zoom.onImagePointerUp}
            onPointerCancel={zoom.onImagePointerCancel}
          />
        )}

        {showNavArrows && (
          <button
            type="button"
            className="civ-nav civ-nav--next"
            aria-label={labels.next}
            data-testid="chat-image-next"
            disabled={!canNext}
            onClick={(e) => {
              e.stopPropagation();
              goNext();
            }}
          >
            <ChevronRight size={variant === "lightbox" ? 19 : 17} strokeWidth={2} aria-hidden="true" />
          </button>
        )}

        {!revoked && status !== "error" && (
          <div className="civ-dock" role="toolbar" aria-label={labels.toolbar} data-testid="chat-image-dock">
            <button
              type="button"
              className="civ-dock-btn"
              aria-label={labels.zoomOut}
              title={labels.zoomOut}
              data-testid="chat-image-zoom-out"
              disabled={!imageInteractive || !zoom.canZoomOut}
              onClick={zoom.zoomOut}
            >
              <ZoomOut size={15} strokeWidth={2} aria-hidden="true" />
            </button>
            <output
              className="civ-zoom-readout"
              aria-label={labels.toolbar}
              data-testid="chat-image-zoom-readout"
            >
              {zoom.zoomPercent}%
            </output>
            <button
              type="button"
              className="civ-dock-btn"
              aria-label={labels.zoomIn}
              title={labels.zoomIn}
              data-testid="chat-image-zoom-in"
              disabled={!imageInteractive || !zoom.canZoomIn}
              onClick={zoom.zoomIn}
            >
              <ZoomIn size={15} strokeWidth={2} aria-hidden="true" />
            </button>
            <span className="civ-divider" aria-hidden="true" />
            <button
              type="button"
              className="civ-dock-btn civ-dock-btn--pill"
              data-testid="chat-image-fit"
              disabled={!imageInteractive}
              onClick={() => zoom.resetFit(INITIAL_VIEW_STATE)}
            >
              <Maximize2 size={13.5} strokeWidth={2} aria-hidden="true" />
              <span>{labels.fit}</span>
            </button>
            {variant === "lightbox" && onPopOut && (
              <>
                <span className="civ-divider" aria-hidden="true" />
                <button
                  type="button"
                  className="civ-dock-btn civ-dock-btn--pill civ-dock-btn--accent"
                  data-testid="chat-image-popout"
                  onClick={() => onPopOut(zoom.viewRef.current)}
                >
                  <ExternalLink size={14} strokeWidth={2} aria-hidden="true" />
                  <span>{labels.popOut}</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
