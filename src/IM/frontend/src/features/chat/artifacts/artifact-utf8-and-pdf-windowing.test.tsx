import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLanguage } from "../../../i18n";
import { useAuthStore } from "../../auth/auth-store";
import {
  TEXT_PREVIEW_MAX_BYTES,
  decodeBoundedUtf8Bytes,
  readBoundedTextPreview,
} from "../attachments/attachment-preview";
import { ArtifactContentView } from "./artifact-content-view";
import type { ArtifactTab } from "./artifact-types";
import { PdfArtifactView } from "./pdf-artifact-view";

const {
  getDocumentMock,
  textLayerRenderMock,
  getDesktopWorkspaceFileMetaMock,
  readDesktopWorkspaceFileMock,
  isDesktopClientMock,
  readDownloadedPreviewMock,
} = vi.hoisted(() => ({
  getDocumentMock: vi.fn(),
  textLayerRenderMock: vi.fn(),
  getDesktopWorkspaceFileMetaMock: vi.fn(),
  readDesktopWorkspaceFileMock: vi.fn(),
  isDesktopClientMock: vi.fn(() => false),
  readDownloadedPreviewMock: vi.fn(),
}));

vi.mock("pdfjs-dist", () => ({
  PDFWorker: { create: vi.fn(() => ({ destroy: vi.fn() })) },
  getDocument: (...args: unknown[]) => getDocumentMock(...args),
  TextLayer: class MockTextLayer {
    private container: HTMLElement;
    constructor(opts: { container: HTMLElement }) {
      this.container = opts.container;
    }
    async render() {
      const pageEl = this.container.closest<HTMLElement>("[data-pdf-page]");
      textLayerRenderMock(Number(pageEl?.dataset.pdfPage ?? 0));
      const span = document.createElement("span");
      span.textContent = `Page ${pageEl?.dataset.pdfPage ?? "?"} text`;
      this.container.appendChild(span);
    }
    cancel() {}
  },
}));

vi.mock("../../../desktop/desktop-api", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-api")>();
  return {
    ...actual,
    getDesktopWorkspaceFileMeta: (...args: unknown[]) => getDesktopWorkspaceFileMetaMock(...args),
    readDesktopWorkspaceFile: (...args: unknown[]) => readDesktopWorkspaceFileMock(...args),
  };
});

vi.mock("../../../desktop/desktop-context", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../desktop/desktop-context")>();
  return { ...actual, isDesktopClient: () => isDesktopClientMock() };
});

vi.mock("../attachments/desktop-download", async importOriginal => {
  const actual = await importOriginal<typeof import("../attachments/desktop-download")>();
  return { ...actual, readDownloadedPreview: (...args: unknown[]) => readDownloadedPreviewMock(...args) };
});

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(parts.reduce((s, p) => s + p.byteLength, 0)));
  let offset = 0;
  for (const part of parts) { out.set(part, offset); offset += part.byteLength; }
  return out;
}

function makeExactBoundaryUtf8Slice(char: string, keepTailBytes: number): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(char);
  return concatBytes([new Uint8Array(TEXT_PREVIEW_MAX_BYTES - keepTailBytes).fill(0x61), encoded.subarray(0, keepTailBytes)]);
}

function rect(left: number, top: number, width: number, height: number): DOMRect {
  return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
}

function renderTab(tab: ArtifactTab) {
  return render(
    <ArtifactContentView tab={tab} isDrawer={false} canWrite={false} onQuoteToChat={() => false} onAttachFileToChat={() => false} />,
  );
}

describe("R3-11: bounded UTF-8 truncation decoding", () => {
  beforeEach(() => {
    setLanguage("en");
    isDesktopClientMock.mockReturnValue(false);
    getDesktopWorkspaceFileMetaMock.mockReset();
    readDesktopWorkspaceFileMock.mockReset();
    readDownloadedPreviewMock.mockReset();
    useAuthStore.setState({
      accessToken: "test-token",
      user: { id: "u1", username: "demo", display_name: "Demo", role: "member", owner_id: "u1" } as any,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("decodes exact 512 KiB slices split mid-UTF-8 across 2/3/4-byte boundaries when x-crewden-truncated is true", async () => {
    const cases: Array<[string, number]> = [
      ["é", 1], // 2-byte cut after 1 byte
      ["中", 1], // 3-byte Chinese cut after 1 byte
      ["中", 2], // 3-byte Chinese cut after 2 bytes
      ["😀", 1], // 4-byte emoji cut after 1 byte
      ["😀", 2], // 4-byte emoji cut after 2 bytes
      ["😀", 3], // 4-byte emoji cut after 3 bytes
    ];

    for (const [char, tailLen] of cases) {
      const slice = makeExactBoundaryUtf8Slice(char, tailLen);
      expect(slice.byteLength).toBe(TEXT_PREVIEW_MAX_BYTES);
      const res = new Response(slice, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-length": String(slice.byteLength),
          "x-crewden-truncated": "true",
          "x-crewden-total-bytes": "600000",
        },
      });
      const decoded = await readBoundedTextPreview(res, TEXT_PREVIEW_MAX_BYTES);
      expect(decoded.status).toBe("ok");
      if (decoded.status === "ok") {
        expect(decoded.truncated).toBe(true);
        expect(decoded.totalBytes).toBe(600000);
        expect(decoded.text.length).toBe(TEXT_PREVIEW_MAX_BYTES - tailLen);
      }
    }
  });

  it("rejects corrupt trailing bytes, lone continuations, invalid interior UTF-8, and NUL bytes as binary", () => {
    const ascii = new TextEncoder().encode("hello");
    const badPayloads: Uint8Array[] = [
      concatBytes([ascii, new Uint8Array([0xff])]),
      concatBytes([ascii, new Uint8Array([0x80])]),
      new Uint8Array([0x80, 0x80]),
      concatBytes([ascii, new Uint8Array([0xe0, 0x80])]),
      concatBytes([ascii, new Uint8Array([0xed, 0xa0])]),
      concatBytes([ascii, new Uint8Array([0xf0, 0x80])]),
      concatBytes([ascii, new Uint8Array([0xf4, 0x90])]),
      concatBytes([ascii, new Uint8Array([0xff]), ascii]),
      concatBytes([ascii, new Uint8Array([0x00]), ascii]),
    ];
    for (const bytes of badPayloads) {
      expect(decodeBoundedUtf8Bytes(bytes, { truncated: true }).status).toBe("binary");
    }

    // Without truncation, a trailing incomplete sequence must still be rejected as binary.
    const cutChinese = concatBytes([ascii, new TextEncoder().encode("中").subarray(0, 2)]);
    expect(decodeBoundedUtf8Bytes(cutChinese, { truncated: false }).status).toBe("binary");
  });

  it("renders >512 KiB UTF-8 text cleanly across desktop_workspace, local_file, and html_local paths", async () => {
    // Path A: desktop_workspace with x-crewden-truncated: true
    const headA = new TextEncoder().encode("desktop-utf8-ok\n");
    const bodyA = concatBytes([
      headA,
      new Uint8Array(TEXT_PREVIEW_MAX_BYTES - headA.byteLength - 1).fill(0x61),
      new TextEncoder().encode("中").subarray(0, 1),
    ]);
    getDesktopWorkspaceFileMetaMock.mockResolvedValue({
      file_name: "notes.txt", relative_path: "notes.txt", byte_size: 600000, mtime_ms: 1000, is_directory: false, mime_type: "text/plain",
    });
    readDesktopWorkspaceFileMock.mockResolvedValue(
      new Response(bodyA, {
        status: 200,
        headers: { "content-type": "text/plain", "x-crewden-truncated": "true", "x-crewden-total-bytes": "600000" },
      }),
    );
    const { unmount: unmountA } = renderTab({
      key: "ws-utf8", title: "notes.txt", artifactKind: "code", openedAt: 1,
      source: { kind: "desktop_workspace", agentId: "a1", path: "notes.txt" },
    });
    expect(await screen.findByText(/desktop-utf8-ok/)).toBeInTheDocument();
    expect(screen.queryByText(/binary/i)).not.toBeInTheDocument();
    unmountA();

    // Path B: local_file sliced across a 3-byte Chinese character at exact 512 KiB boundary
    const headB = new TextEncoder().encode("local-file-utf8-ok\n");
    const fullB = concatBytes([
      headB,
      new Uint8Array(TEXT_PREVIEW_MAX_BYTES - headB.byteLength - 1).fill(0x62),
      new TextEncoder().encode("中tail"),
    ]);
    const localFile = new File([fullB], "local.txt", { type: "text/plain" });
    const { unmount: unmountB } = renderTab({
      key: "local-utf8", title: "local.txt", artifactKind: "code", openedAt: 2,
      source: { kind: "local_file", id: "local-1", file: localFile, fileName: "local.txt", contentType: "text/plain" },
    });
    expect(await screen.findByText(/local-file-utf8-ok/)).toBeInTheDocument();
    expect(screen.queryByText(/binary/i)).not.toBeInTheDocument();
    unmountB();

    // Path C: html_local source view sliced across a 4-byte emoji at exact 512 KiB boundary
    isDesktopClientMock.mockReturnValue(true);
    const htmlHead = new TextEncoder().encode("<!doctype html><html><body><p>html-local-utf8-ok</p>");
    const htmlFull = concatBytes([
      htmlHead,
      new Uint8Array(TEXT_PREVIEW_MAX_BYTES - htmlHead.byteLength - 2).fill(0x78),
      new TextEncoder().encode("😀</body></html>"),
    ]);
    readDownloadedPreviewMock.mockResolvedValue(new Response(htmlFull, { status: 200, headers: { "content-type": "text/html" } }));
    renderTab({
      key: "html-local-utf8", title: "report.html", artifactKind: "html", openedAt: 3,
      source: { kind: "im_attachment", conversationId: "c1", href: "/im/v1/conversations/c1/attachments/h1", fileName: "report.html", contentType: "text/html" },
    });
    fireEvent.click(await screen.findByRole("tab", { name: "Source" }));
    expect(await screen.findByText(/html-local-utf8-ok/)).toBeInTheDocument();
    expect(screen.queryByText(/not UTF-8/i)).not.toBeInTheDocument();
  });
});

describe("R3-12 & R3-13: PDF viewport windowing, eviction, and zoomed active page tracking", () => {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  const origIntersectionObserver = globalThis.IntersectionObserver;

  beforeEach(() => {
    getDocumentMock.mockReset();
    textLayerRenderMock.mockReset();
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    HTMLCanvasElement.prototype.getContext = origGetContext;
    globalThis.IntersectionObserver = origIntersectionObserver;
    vi.restoreAllMocks();
  });

  it("R3-12: uses one shared observer, evicts offscreen canvases, and only re-renders the visible window on zoom", async () => {
    type ObserverRecord = { callback: IntersectionObserverCallback; elements: Set<Element> };
    const observers: ObserverRecord[] = [];
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root: Element | Document | null;
      readonly rootMargin: string;
      readonly thresholds: readonly number[] = [0];
      private record: ObserverRecord;
      constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
        this.root = options?.root ?? null;
        this.rootMargin = options?.rootMargin ?? "0px";
        this.record = { callback, elements: new Set() };
        observers.push(this.record);
      }
      observe(el: Element) { this.record.elements.add(el); }
      unobserve(el: Element) { this.record.elements.delete(el); }
      disconnect() { this.record.elements.clear(); }
      takeRecords(): IntersectionObserverEntry[] { return []; }
    }
    globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

    const pageRenderMock = vi.fn();
    const pageCleanupMock = vi.fn();
    const getPageMock = vi.fn(async (pageNum: number) => ({
      getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, scale }),
      render: () => {
        pageRenderMock(pageNum);
        return { promise: Promise.resolve(), cancel: vi.fn() };
      },
      streamTextContent: () => ({}),
      cleanup: () => pageCleanupMock(pageNum),
    }));
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({ numPages: 50, getPage: getPageMock, destroy: vi.fn().mockResolvedValue(undefined) }),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    const { container } = render(
      <PdfArtifactView data={new Uint8Array([0x25, 0x50, 0x44, 0x46])} fileName="book.pdf" zh={false} />,
    );
    await waitFor(() => expect(screen.getByText("Page 1 / 50")).toBeInTheDocument());
    await waitFor(() => expect(pageRenderMock).toHaveBeenCalledWith(1));

    // Only one shared IntersectionObserver across all 50 pages.
    expect(observers).toHaveLength(1);
    const shared = observers[0]!;
    expect(shared.elements.size).toBe(50);

    const cardByPage = (p: number) => container.querySelector<HTMLElement>(`[data-pdf-page="${p}"]`)!;
    const notifyWindow = (visiblePages: number[], hiddenPages: number[]) => {
      const entries = [
        ...visiblePages.map(p => ({ target: cardByPage(p), isIntersecting: true })),
        ...hiddenPages.map(p => ({ target: cardByPage(p), isIntersecting: false })),
      ] as unknown as IntersectionObserverEntry[];
      act(() => { shared.callback(entries, {} as IntersectionObserver); });
    };

    // Visit pages 1..50 progressively, ending at page 50.
    for (let start = 1; start <= 46; start += 5) {
      const entered = [start, start + 1, start + 2, start + 3, start + 4];
      notifyWindow(entered, []);
      await waitFor(() => expect(pageRenderMock).toHaveBeenCalledWith(start + 4));
      notifyWindow([], entered);
    }

    const scrollport = container.querySelector<HTMLElement>(".artifact-pdf-scrollport")!;
    vi.spyOn(scrollport, "getBoundingClientRect").mockReturnValue(rect(0, 0, 700, 800));
    for (let p = 1; p <= 50; p += 1) {
      vi.spyOn(cardByPage(p), "getBoundingClientRect").mockReturnValue(rect(0, p === 50 ? 0 : (p - 50) * 1100, 816, 1056));
    }
    notifyWindow([48, 49, 50], Array.from({ length: 47 }, (_, i) => i + 1));
    fireEvent.scroll(scrollport);

    await waitFor(() => expect(screen.getByText("Page 50 / 50")).toBeInTheDocument());
    await waitFor(() => expect(pageRenderMock).toHaveBeenCalledWith(50));

    // Offscreen pages 1..47 have canvas backing store evicted and TextLayer cleared.
    for (const p of [1, 10, 25, 47]) {
      const card = cardByPage(p);
      const canvas = card.querySelector("canvas")!;
      expect(canvas.width).toBe(0);
      expect(canvas.height).toBe(0);
      expect(card.querySelector(".artifact-pdf-text-layer")?.childNodes.length).toBe(0);
    }
    expect(pageCleanupMock).toHaveBeenCalledWith(1);

    // Zooming to 150% must ONLY re-render the visible window around page 50 (not all 50 pages).
    getPageMock.mockClear();
    pageRenderMock.mockClear();
    textLayerRenderMock.mockClear();
    fireEvent.change(screen.getByLabelText("PDF zoom level"), { target: { value: "150" } });

    await waitFor(() => expect(pageRenderMock).toHaveBeenCalledWith(50));
    const renderedAfterZoom = new Set(pageRenderMock.mock.calls.map(call => call[0] as number));
    expect(renderedAfterZoom.size).toBeLessThanOrEqual(4);
    expect(renderedAfterZoom.has(50)).toBe(true);
    expect(renderedAfterZoom.has(1)).toBe(false);
    expect(renderedAfterZoom.has(25)).toBe(false);
  });

  it("R3-13: tracks page 3 accurately at 150% zoom despite <0.45 intersectionRatio and annotates page 3", async () => {
    const mockPage = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, scale }),
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
      streamTextContent: () => ({}),
      cleanup: vi.fn(),
    };
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({
        numPages: 3,
        getPage: vi.fn().mockResolvedValue(mockPage),
        destroy: vi.fn().mockResolvedValue(undefined),
      }),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    const onAnnotatePage = vi.fn();
    const { container } = render(
      <PdfArtifactView
        data={new Uint8Array([0x25, 0x50, 0x44, 0x46])}
        fileName="zoomed.pdf"
        zh={false}
        canAnnotate
        onAnnotatePage={onAnnotatePage}
      />,
    );
    await waitFor(() => expect(screen.getByText("Page 1 / 3")).toBeInTheDocument());

    fireEvent.change(screen.getByLabelText("PDF zoom level"), { target: { value: "150" } });

    // 650x650 viewport showing 150%-zoomed page 3 (1224x1584 -> visible ratio ~0.218 < 0.45).
    const scrollport = container.querySelector<HTMLElement>(".artifact-pdf-scrollport")!;
    vi.spyOn(scrollport, "getBoundingClientRect").mockReturnValue(rect(0, 0, 650, 650));
    vi.spyOn(container.querySelector<HTMLElement>('[data-pdf-page="1"]')!, "getBoundingClientRect").mockReturnValue(rect(0, -3200, 1224, 1584));
    vi.spyOn(container.querySelector<HTMLElement>('[data-pdf-page="2"]')!, "getBoundingClientRect").mockReturnValue(rect(0, -1600, 1224, 1584));
    vi.spyOn(container.querySelector<HTMLElement>('[data-pdf-page="3"]')!, "getBoundingClientRect").mockReturnValue(rect(0, 0, 1224, 1584));

    fireEvent.scroll(scrollport);
    await waitFor(() => expect(screen.getByText("Page 3 / 3")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("artifact-pdf-annotate-page-btn"));
    expect(onAnnotatePage).toHaveBeenCalledWith(3, expect.any(Object));
  });
});
