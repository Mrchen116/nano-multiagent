import { AlertCircle, MessageSquare, MessageSquarePlus, RotateCcw, ZoomIn, ZoomOut } from "lucide-react";
import { getDocument, PDFWorker, TextLayer, type PDFDocumentProxy, type PDFPageProxy } from "pdfjs-dist";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AttachmentAnnotationAnchor } from "../chat-types";
import {
  anchorsOverlapSpot,
  applyPersistentTextHighlights,
  flashAnchorElements,
  type PersistentQuoteTarget,
} from "./attachment-annotations";
import { type PinchFocalPoint, usePinchZoom } from "./use-pinch-zoom";
import {
  PDF_RENDER_WINDOW_MARGIN,
  computeRenderedPdfPages,
  resolveMostVisiblePdfPage,
} from "./pdf-windowing";

export { resolveMostVisiblePdfPage };

const PDF_BASE_DPI_SCALE = 96 / 72;
const MAX_CANVAS_PIXELS = 16_777_216;
const MIN_ZOOM_PCT = 25;
const MAX_ZOOM_PCT = 400;
const ZOOM_STEP_PCT = 25;
const ZOOM_PRESETS = [50, 75, 100, 125, 150, 200, 300] as const;

export type PdfZoomPreference = "fit" | number;

export interface PdfPageAnnotationStats {
  posted: number;
  draft: number;
}

export interface PdfArtifactViewProps {
  data: Uint8Array;
  fileName: string;
  zh: boolean;
  canAnnotate?: boolean;
  pageStats?: ReadonlyMap<number, PdfPageAnnotationStats>;
  quoteTargetsByPage?: ReadonlyMap<number, readonly PersistentQuoteTarget[]>;
  jumpTarget?: { anchor: Extract<AttachmentAnnotationAnchor, { kind: "pdf-page" }>; nonce: number } | null;
  onAnnotatePage?(page: number, rect: { left: number; top: number; right: number; bottom: number; width: number; height: number } | null): void;
  onInspectPage?(page: number, rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }): void;
  onInspectQuote?(anchor: AttachmentAnnotationAnchor, rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }): void;
}

type PdfLoadState =
  | { status: "loading" }
  | {
      status: "ready";
      doc: PDFDocumentProxy;
      numPages: number;
      basePageWidth: number;
      basePageHeight: number;
    }
  | { status: "error"; reason: "password" | "invalid" };

function clampZoom(pct: number): number {
  return Math.max(MIN_ZOOM_PCT, Math.min(MAX_ZOOM_PCT, Math.round(pct)));
}

/** Lazy-loaded PDF.js viewer with HiDPI canvas rendering, selectable text layer, and zoom controls. */
export function PdfArtifactView({
  data,
  fileName,
  zh,
  canAnnotate = false,
  pageStats,
  quoteTargetsByPage,
  jumpTarget = null,
  onAnnotatePage,
  onInspectPage,
  onInspectQuote,
}: PdfArtifactViewProps) {
  const scrollportRef = useRef<HTMLDivElement | null>(null);
  const pagesRef = useRef<HTMLDivElement | null>(null);
  const [loadState, setLoadState] = useState<PdfLoadState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [zoomPref, setZoomPref] = useState<PdfZoomPreference>("fit");
  const [previewZoomPct, setPreviewZoomPct] = useState<number | null>(null);
  const [previewOrigin, setPreviewOrigin] = useState<string>("50% 0px");
  const [containerWidth, setContainerWidth] = useState<number>(640);
  const [currentPage, setCurrentPage] = useState(1);
  const [observedPages, setObservedPages] = useState<ReadonlySet<number>>(() => new Set());
  const pendingFocalRef = useRef<{
    contentX: number;
    contentY: number;
    viewX: number;
    viewY: number;
    fromZoom: number;
  } | null>(null);

  // Track available scrollport width for crisp Fit Width rendering.
  useEffect(() => {
    const el = scrollportRef.current;
    if (!el) return;
    const measure = () => {
      const next = Math.max(200, Math.floor(el.clientWidth - 28));
      setContainerWidth(prev => (Math.abs(prev - next) >= 2 ? next : prev));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loadState.status]);

  // Load PDF document inside an isolated same-origin Vite module worker.
  useEffect(() => {
    let cancelled = false;
    setLoadState({ status: "loading" });
    setCurrentPage(1);
    setObservedPages(new Set());

    let nativeWorker: Worker | null = null;
    let pdfWorker: PDFWorker | null = null;
    let loadedDoc: PDFDocumentProxy | null = null;

    try {
      nativeWorker = new Worker(new URL("./pdf-worker.ts", import.meta.url), {
        type: "module",
        name: "crewden-pdf-worker",
      });
      pdfWorker = PDFWorker.create({ port: nativeWorker });
    } catch {
      // Fallback gracefully when Web Worker construction is unavailable (e.g., constrained test runtimes).
      nativeWorker = null;
      pdfWorker = null;
    }

    // Copy the byte array because PDF.js transfers the buffer to its worker.
    const loadingTask = getDocument({
      data: new Uint8Array(data),
      worker: pdfWorker ?? undefined,
      isEvalSupported: false,
      useSystemFonts: true,
    });

    void loadingTask.promise
      .then(async doc => {
        if (cancelled) {
          void doc.destroy();
          return;
        }
        loadedDoc = doc;
        let basePageWidth = 612 * PDF_BASE_DPI_SCALE;
        let basePageHeight = 792 * PDF_BASE_DPI_SCALE;
        try {
          const first = await doc.getPage(1);
          const vp = first.getViewport({ scale: PDF_BASE_DPI_SCALE });
          basePageWidth = vp.width;
          basePageHeight = vp.height;
        } catch {
          // Keep standard US Letter fallback dimensions.
        }
        if (cancelled) return;
        setLoadState({
          status: "ready",
          doc,
          numPages: doc.numPages,
          basePageWidth,
          basePageHeight,
        });
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
        setLoadState({
          status: "error",
          reason: name === "PasswordException" ? "password" : "invalid",
        });
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy().catch(() => {});
      if (loadedDoc) void loadedDoc.destroy().catch(() => {});
      if (pdfWorker) pdfWorker.destroy();
      if (nativeWorker) nativeWorker.terminate();
    };
  }, [data, attempt]);

  const effectiveZoomPct = useMemo(() => {
    if (typeof zoomPref === "number") return zoomPref;
    if (loadState.status !== "ready" || loadState.basePageWidth <= 0) return 100;
    return clampZoom((containerWidth / loadState.basePageWidth) * 100);
  }, [zoomPref, loadState, containerWidth]);

  const effectiveScale = effectiveZoomPct / 100;
  const displayedZoomPct = Math.round(previewZoomPct ?? effectiveZoomPct);
  const previewScaleRatio = previewZoomPct !== null && effectiveZoomPct > 0 ? previewZoomPct / effectiveZoomPct : 1;
  const effectiveZoomRef = useRef(effectiveZoomPct);
  effectiveZoomRef.current = effectiveZoomPct;
  const previewZoomRef = useRef<number | null>(previewZoomPct);
  previewZoomRef.current = previewZoomPct;

  const stepZoom = useCallback(
    (delta: number) => {
      setPreviewZoomPct(null);
      setZoomPref(prev => {
        const current = typeof prev === "number" ? prev : effectiveZoomPct;
        const snapped = Math.round(current / ZOOM_STEP_PCT) * ZOOM_STEP_PCT;
        return clampZoom(snapped + delta);
      });
    },
    [effectiveZoomPct],
  );

  const capturePdfFocal = useCallback((focal: PinchFocalPoint, fromZoom: number) => {
    const sp = scrollportRef.current;
    if (!sp) return;
    const rect = sp.getBoundingClientRect();
    const viewX = Math.max(0, Math.min(sp.clientWidth, focal.clientX - rect.left));
    const viewY = Math.max(0, Math.min(sp.clientHeight, focal.clientY - rect.top));
    const contentX = sp.scrollLeft + viewX;
    const contentY = sp.scrollTop + viewY;
    setPreviewOrigin(`${Math.round(contentX)}px ${Math.round(contentY)}px`);
    pendingFocalRef.current = { contentX, contentY, viewX, viewY, fromZoom };
  }, []);

  // Dual-track Ctrl/Cmd+wheel and WebKit gesturestart/gesturechange/gestureend pinch zoom.
  // Applies focal-anchored CSS preview scaling during active gestures and commits PDF.js redraw once settled.
  usePinchZoom({
    targetRef: scrollportRef,
    min: MIN_ZOOM_PCT,
    max: MAX_ZOOM_PCT,
    enabled: loadState.status === "ready",
    resolveCurrentZoom: () => previewZoomRef.current ?? effectiveZoomRef.current,
    onZoomUpdate: (nextZoom, focal) => {
      if (previewZoomRef.current === null) {
        capturePdfFocal(focal, effectiveZoomRef.current);
      }
      setPreviewZoomPct(nextZoom);
    },
    onZoomCommit: (finalZoom, focal) => {
      if (!pendingFocalRef.current) {
        capturePdfFocal(focal, effectiveZoomRef.current);
      }
      setPreviewZoomPct(null);
      setZoomPref(clampZoom(finalZoom));
    },
    commitDebounceMs: 140,
  });

  // Keep the pinch focal point stable across committed PDF.js zoom redraws.
  useLayoutEffect(() => {
    const focal = pendingFocalRef.current;
    if (!focal || previewZoomPct !== null) return;
    pendingFocalRef.current = null;
    const sp = scrollportRef.current;
    if (!sp || focal.fromZoom <= 0) return;
    const ratio = effectiveZoomPct / focal.fromZoom;
    if (!Number.isFinite(ratio) || Math.abs(ratio - 1) < 0.001) return;
    const maxLeft = Math.max(0, sp.scrollWidth - sp.clientWidth);
    const maxTop = Math.max(0, sp.scrollHeight - sp.clientHeight);
    sp.scrollLeft = Math.max(0, Math.min(maxLeft, focal.contentX * ratio - focal.viewX));
    sp.scrollTop = Math.max(0, Math.min(maxTop, focal.contentY * ratio - focal.viewY));
  }, [effectiveZoomPct, previewZoomPct]);

  const readyNumPages = loadState.status === "ready" ? loadState.numPages : 0;

  const syncActivePage = useCallback(() => {
    const sp = scrollportRef.current;
    if (!sp) return;
    const next = resolveMostVisiblePdfPage(sp);
    if (next !== null) {
      setCurrentPage(prev => (prev === next ? prev : next));
    }
  }, []);

  // Track active page from scrollport geometry so zoomed/narrow viewports never get stuck on page 1.
  useEffect(() => {
    if (loadState.status !== "ready") return;
    const sp = scrollportRef.current;
    if (!sp) return;
    let rafId: number | null = null;
    const schedule = () => {
      if (rafId !== null) return;
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          syncActivePage();
        });
      } else {
        syncActivePage();
      }
    };
    sp.addEventListener("scroll", schedule, { passive: true });
    schedule();
    return () => {
      sp.removeEventListener("scroll", schedule);
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
    };
  }, [loadState.status, syncActivePage]);

  useEffect(() => {
    if (loadState.status !== "ready") return;
    syncActivePage();
  }, [loadState.status, effectiveScale, containerWidth, jumpTarget, syncActivePage]);

  // Maintain a single shared viewport window observer to render nearby pages and evict offscreen ones.
  useEffect(() => {
    if (loadState.status !== "ready") return;
    const sp = scrollportRef.current;
    const container = pagesRef.current;
    if (!sp || !container || typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      entries => {
        setObservedPages(prev => {
          let changed = false;
          const next = new Set(prev);
          for (const entry of entries) {
            const pageAttr = (entry.target as HTMLElement).dataset.pdfPage;
            const pageNum = pageAttr ? Number(pageAttr) : Number.NaN;
            if (!Number.isInteger(pageNum) || pageNum < 1) continue;
            if (entry.isIntersecting) {
              if (!next.has(pageNum)) {
                next.add(pageNum);
                changed = true;
              }
            } else if (next.has(pageNum)) {
              next.delete(pageNum);
              changed = true;
            }
          }
          return changed ? next : prev;
        });
      },
      { root: sp, rootMargin: PDF_RENDER_WINDOW_MARGIN },
    );

    const cards = container.querySelectorAll<HTMLElement>("[data-pdf-page]");
    for (const card of cards) {
      observer.observe(card);
    }
    return () => observer.disconnect();
  }, [loadState.status, readyNumPages]);

  const renderedPages = useMemo(
    () =>
      computeRenderedPdfPages(
        readyNumPages,
        observedPages,
        currentPage,
        jumpTarget?.anchor.page ?? null,
      ),
    [readyNumPages, observedPages, currentPage, jumpTarget],
  );

  if (loadState.status === "loading") {
    return (
      <div className="chat-file-preview-state" role="status">
        <span className="chat-composer-attachment-spinner" aria-hidden="true" />
        <span>{zh ? "正在渲染 PDF 文档…" : "Rendering PDF document…"}</span>
      </div>
    );
  }

  if (loadState.status === "error") {
    return (
      <div className="chat-file-preview-state" role="alert">
        <AlertCircle size={26} strokeWidth={1.7} className="chat-file-preview-state-icon" />
        <p className="chat-file-preview-state-title">
          {loadState.reason === "password"
            ? zh
              ? "该 PDF 文件受密码保护，暂不支持端内预览，请下载后在本地打开。"
              : "This PDF is password-protected. Download it to open locally."
            : zh
              ? "无法渲染该 PDF 文档，文件可能已损坏。"
              : "Unable to render this PDF document. It may be corrupted."}
        </p>
        {loadState.reason !== "password" && (
          <button
            type="button"
            className="chat-file-preview-btn"
            onClick={() => setAttempt(n => n + 1)}
          >
            <RotateCcw size={14} strokeWidth={1.9} />
            <span>{zh ? "重试" : "Retry"}</span>
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="artifact-pdf-root" data-artifact-pdf="true">
      <div className="artifact-pdf-bar" role="toolbar" aria-label={zh ? "PDF 缩放与页码" : "PDF controls"}>
        <div className="artifact-pdf-bar-left">
          <span className="artifact-pdf-page-indicator" data-pdf-page-indicator="true">
            {zh ? `第 ${currentPage} / ${loadState.numPages} 页` : `Page ${currentPage} / ${loadState.numPages}`}
          </span>
          {canAnnotate && onAnnotatePage && (
            <button
              type="button"
              className="artifact-pdf-annotate-btn"
              data-testid="artifact-pdf-annotate-page-btn"
              onClick={e => {
                const r = e.currentTarget.getBoundingClientRect();
                onAnnotatePage(currentPage, {
                  left: r.left,
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  width: r.width,
                  height: r.height,
                });
              }}
              title={zh ? `批注第 ${currentPage} 页` : `Comment on page ${currentPage}`}
            >
              <MessageSquarePlus size={12} strokeWidth={2} aria-hidden="true" />
              <span>{zh ? `批注第 ${currentPage} 页` : `Comment p.${currentPage}`}</span>
            </button>
          )}
        </div>
        <div className="artifact-pdf-zoom-controls">
          <button
            type="button"
            className="artifact-icon-btn"
            onClick={() => stepZoom(-ZOOM_STEP_PCT)}
            disabled={effectiveZoomPct <= MIN_ZOOM_PCT}
            data-tooltip={zh ? "缩小 PDF" : "Zoom out"}
            aria-label={zh ? "缩小 PDF" : "Zoom out PDF"}
          >
            <ZoomOut size={14} strokeWidth={1.9} />
          </button>
          <select
            className="artifact-pdf-zoom-select"
            value={previewZoomPct !== null ? String(displayedZoomPct) : zoomPref === "fit" ? "fit" : String(Math.round(zoomPref))}
            onChange={e => {
              const val = e.target.value;
              setPreviewZoomPct(null);
              setZoomPref(val === "fit" ? "fit" : clampZoom(Number(val)));
            }}
            aria-label={zh ? "PDF 缩放比例" : "PDF zoom level"}
          >
            <option value="fit">
              {zh ? `适应宽度 (${Math.round(effectiveZoomPct)}%)` : `Fit (${Math.round(effectiveZoomPct)}%)`}
            </option>
            {ZOOM_PRESETS.map(pct => (
              <option key={pct} value={String(pct)}>
                {pct}%
              </option>
            ))}
            {(previewZoomPct !== null || typeof zoomPref === "number") &&
              !ZOOM_PRESETS.includes(displayedZoomPct as (typeof ZOOM_PRESETS)[number]) && (
                <option value={String(displayedZoomPct)}>{displayedZoomPct}%</option>
              )}
          </select>
          <button
            type="button"
            className="artifact-icon-btn"
            onClick={() => stepZoom(ZOOM_STEP_PCT)}
            disabled={effectiveZoomPct >= MAX_ZOOM_PCT}
            data-tooltip={zh ? "放大 PDF" : "Zoom in"}
            aria-label={zh ? "放大 PDF" : "Zoom in PDF"}
          >
            <ZoomIn size={14} strokeWidth={1.9} />
          </button>
        </div>
      </div>

      <div
        ref={scrollportRef}
        className="artifact-pdf-scrollport"
        aria-label={fileName}
      >
        <div
          ref={pagesRef}
          className="artifact-pdf-pages"
          style={
            previewScaleRatio !== 1
              ? {
                  transform: `scale(${previewScaleRatio})`,
                  transformOrigin: previewOrigin,
                }
              : undefined
          }
        >
          {Array.from({ length: loadState.numPages }, (_, index) => {
            const pageNum = index + 1;
            return (
              <PdfPageCard
                key={pageNum}
                doc={loadState.doc}
                pageNumber={pageNum}
                scale={effectiveScale}
                shouldRender={renderedPages.has(pageNum)}
                fallbackWidth={loadState.basePageWidth}
                fallbackHeight={loadState.basePageHeight}
                zh={zh}
                stats={pageStats?.get(pageNum)}
                quoteTargets={quoteTargetsByPage?.get(pageNum)}
                jumpNonce={jumpTarget && jumpTarget.anchor.page === pageNum ? jumpTarget.nonce : null}
                jumpAnchor={jumpTarget && jumpTarget.anchor.page === pageNum ? jumpTarget.anchor : undefined}
                onInspectPage={onInspectPage}
                onInspectQuote={onInspectQuote}
              />
            );
          })}
        </div>
      </div>
    </div>
  );
}

interface PdfPageCardProps {
  doc: PDFDocumentProxy;
  pageNumber: number;
  scale: number;
  shouldRender: boolean;
  fallbackWidth: number;
  fallbackHeight: number;
  zh: boolean;
  stats?: PdfPageAnnotationStats;
  quoteTargets?: readonly PersistentQuoteTarget[];
  jumpNonce?: number | null;
  jumpAnchor?: Extract<AttachmentAnnotationAnchor, { kind: "pdf-page" }>;
  onInspectPage?(page: number, rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }): void;
  onInspectQuote?(anchor: AttachmentAnnotationAnchor, rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }): void;
}

function PdfPageCard({
  doc,
  pageNumber,
  scale,
  shouldRender,
  fallbackWidth,
  fallbackHeight,
  zh,
  stats,
  quoteTargets,
  jumpNonce = null,
  jumpAnchor,
  onInspectPage,
  onInspectQuote,
}: PdfPageCardProps) {
  const cardRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const textLayerRef = useRef<HTMLDivElement | null>(null);
  const handledJumpNonceRef = useRef<number | null>(null);
  const [textLayerSeq, setTextLayerSeq] = useState(0);
  const [pageSize, setPageSize] = useState<{ w: number; h: number }>({
    w: fallbackWidth,
    h: fallbackHeight,
  });

  // Render canvas + official PDF.js selectable TextLayer while in the render window,
  // and reclaim canvas backing store / TextLayer DOM cleanly once scrolled offscreen.
  useEffect(() => {
    if (!shouldRender) {
      const canvas = canvasRef.current;
      if (canvas && (canvas.width !== 0 || canvas.height !== 0 || canvas.style.width || canvas.style.height)) {
        canvas.width = 0;
        canvas.height = 0;
        canvas.style.width = "";
        canvas.style.height = "";
      }
      if (textLayerRef.current && textLayerRef.current.childNodes.length > 0) {
        textLayerRef.current.replaceChildren();
      }
      setTextLayerSeq(prev => (prev === 0 ? prev : 0));
      return;
    }
    let cancelled = false;
    let activePage: PDFPageProxy | null = null;
    let renderTask: ReturnType<PDFPageProxy["render"]> | null = null;
    let textLayer: TextLayer | null = null;

    async function renderPage() {
      try {
        const page = await doc.getPage(pageNumber);
        if (cancelled) return;
        activePage = page;

        const baseVp = page.getViewport({ scale: PDF_BASE_DPI_SCALE });
        const cssW = baseVp.width * scale;
        const cssH = baseVp.height * scale;
        setPageSize(prev =>
          Math.abs(prev.w - baseVp.width) > 0.5 || Math.abs(prev.h - baseVp.height) > 0.5
            ? { w: baseVp.width, h: baseVp.height }
            : prev,
        );

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const desiredPixels = cssW * cssH * dpr * dpr;
        const safeRatio =
          desiredPixels > MAX_CANVAS_PIXELS
            ? Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, baseVp.width * baseVp.height))
            : scale * dpr;

        const renderViewport = page.getViewport({ scale: PDF_BASE_DPI_SCALE * safeRatio });
        canvas.width = Math.max(1, Math.floor(renderViewport.width));
        canvas.height = Math.max(1, Math.floor(renderViewport.height));
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;

        renderTask = page.render({ canvasContext: ctx, canvas, viewport: renderViewport });
        await renderTask.promise;
        if (cancelled) return;

        // Build selectable text layer aligned 1:1 to CSS viewport dimensions.
        const textContainer = textLayerRef.current;
        if (textContainer) {
          textContainer.replaceChildren();
          const displayViewport = page.getViewport({ scale: PDF_BASE_DPI_SCALE * scale });
          textContainer.style.setProperty("--scale-factor", String(displayViewport.scale));
          textContainer.style.setProperty("--total-scale-factor", String(displayViewport.scale));
          textContainer.style.setProperty("--scale-round-x", "1px");
          textContainer.style.setProperty("--scale-round-y", "1px");
          textLayer = new TextLayer({
            textContentSource: page.streamTextContent(),
            container: textContainer,
            viewport: displayViewport,
          });
          await textLayer.render();
          if (!cancelled) {
            setTextLayerSeq(n => n + 1);
          }
        }
      } catch (err: unknown) {
        if (cancelled) return;
        const name = err && typeof err === "object" && "name" in err ? String((err as { name: unknown }).name) : "";
        if (name !== "RenderingCancelledException") {
          // Swallow transient cancellation errors; real load errors surface at document level.
        }
      }
    }

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore already-finished tasks.
        }
      }
      if (textLayer) {
        try {
          textLayer.cancel();
        } catch {
          // Ignore already-finished text layers.
        }
      }
      if (activePage) {
        try {
          activePage.cleanup?.();
        } catch {
          // Ignore cleanup errors during teardown.
        }
      }
    };
  }, [doc, pageNumber, scale, shouldRender]);

  useLayoutEffect(() => {
    if (!shouldRender || textLayerSeq === 0 || !quoteTargets || quoteTargets.length === 0 || !textLayerRef.current) {
      return;
    }
    return applyPersistentTextHighlights(textLayerRef.current, quoteTargets, (anchor, r) => {
      onInspectQuote?.(anchor, {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
        width: r.width,
        height: r.height,
      });
    });
  }, [shouldRender, quoteTargets, textLayerSeq, onInspectQuote]);

  // Support jumping to a quote on a lazily-rendered PDF page: scroll the page into view first,
  // then focus and flash the exact matching `<mark>` segments once its TextLayer finishes rendering.
  useEffect(() => {
    if (jumpNonce === null || handledJumpNonceRef.current === jumpNonce) return;
    const quote = jumpAnchor?.quote?.trim();
    if (!quote) {
      handledJumpNonceRef.current = jumpNonce;
      if (cardRef.current) flashAnchorElements([cardRef.current]);
      return;
    }
    if (textLayerSeq === 0) {
      cardRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
      return;
    }
    handledJumpNonceRef.current = jumpNonce;
    const textRoot = textLayerRef.current;
    if (textRoot && jumpAnchor && quoteTargets && quoteTargets.length > 0) {
      const matchedTarget = quoteTargets.find(t => anchorsOverlapSpot(t.anchor, jumpAnchor));
      if (matchedTarget) {
        const exactMarks = Array.from(
          textRoot.querySelectorAll<HTMLElement>("[data-artifact-highlight-id]"),
        ).filter(m => m.dataset.artifactHighlightId === matchedTarget.id);
        if (exactMarks.length > 0) {
          flashAnchorElements(exactMarks);
          return;
        }
      }
    }
    if (cardRef.current) flashAnchorElements([cardRef.current]);
  }, [jumpNonce, jumpAnchor, quoteTargets, textLayerSeq]);

  const displayW = Math.round(pageSize.w * scale);
  const displayH = Math.round(pageSize.h * scale);
  const totalNotes = (stats?.posted ?? 0) + (stats?.draft ?? 0);
  const pinVariant = (stats?.draft ?? 0) > 0 ? "draft" : "posted";

  return (
    <div
      ref={cardRef}
      className="artifact-pdf-page"
      data-pdf-page={pageNumber}
      style={{ width: `${displayW}px`, height: `${displayH}px` }}
    >
      <canvas ref={canvasRef} className="artifact-pdf-canvas" />
      <div ref={textLayerRef} className="textLayer artifact-pdf-text-layer" />
      {totalNotes > 0 && (
        <button
          type="button"
          className={`artifact-pdf-page-pin artifact-pdf-page-pin--${pinVariant}`}
          data-testid={`artifact-pdf-page-pin-${pageNumber}`}
          title={zh ? `查看第 ${pageNumber} 页的 ${totalNotes} 条批注` : `View ${totalNotes} annotation(s) on p.${pageNumber}`}
          onClick={e => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            onInspectPage?.(pageNumber, {
              left: r.left,
              top: r.top,
              right: r.right,
              bottom: r.bottom,
              width: r.width,
              height: r.height,
            });
          }}
        >
          <MessageSquare size={11} strokeWidth={2.2} aria-hidden="true" />
          <span>{totalNotes}</span>
        </button>
      )}
    </div>
  );
}

export default PdfArtifactView;
