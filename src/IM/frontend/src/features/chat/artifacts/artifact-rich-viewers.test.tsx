import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as XLSX from "xlsx";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ExcelArtifactView } from "./excel-artifact-view";
import { ExcelParseError, hasValidExcelSignature, parseExcelWorkbook } from "./excel-parser";
import { ImageArtifactView } from "./image-artifact-view";
import { bindImagePan } from "./image-pan";

const getDocumentMock = vi.fn();
const textLayerRenderMock = vi.fn();
const textLayerCancelMock = vi.fn();

vi.mock("pdfjs-dist", () => ({
  PDFWorker: {
    create: vi.fn(() => ({ destroy: vi.fn() })),
  },
  getDocument: (...args: unknown[]) => getDocumentMock(...args),
  TextLayer: class MockTextLayer {
    private container: HTMLElement;
    constructor(opts: { container: HTMLElement }) {
      this.container = opts.container;
    }
    async render() {
      textLayerRenderMock();
      const span = document.createElement("span");
      span.textContent = "Selectable PDF content";
      this.container.appendChild(span);
    }
    cancel() {
      textLayerCancelMock();
    }
  },
}));

function buildSampleXlsxBytes(): Uint8Array {
  const wb = XLSX.utils.book_new();
  const wsSummary = XLSX.utils.aoa_to_sheet([
    ["Q4 Budget Summary", null, null],
    ["Region", "Revenue", "Growth"],
    ["APAC", 125000, "18%"],
    ["EMEA", 98000, "12%"],
  ]);
  wsSummary["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 2 } }];
  wsSummary["B5"] = { t: "n", v: 223000, f: "SUM(B3:B4)", w: "223000" };
  wsSummary["A5"] = { t: "s", v: "Total" };
  wsSummary["!ref"] = "A1:C5";
  XLSX.utils.book_append_sheet(wb, wsSummary, "Summary");

  const wsDetails = XLSX.utils.aoa_to_sheet([
    ["Item", "Owner"],
    ["Cloud Infra", "Alice"],
    ["Analytics", "Bob"],
  ]);
  XLSX.utils.book_append_sheet(wb, wsDetails, "Details");

  const out = XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer;
  return new Uint8Array(out);
}

describe("Excel parser & viewer", () => {
  it("parses multi-sheet .xlsx with merges and formulas, and rejects spoofed text files", () => {
    const bytes = buildSampleXlsxBytes();
    expect(hasValidExcelSignature(bytes, "budget.xlsx")).toBe(true);

    const parsed = parseExcelWorkbook(bytes, { fileName: "budget.xlsx" });
    expect(parsed.sheets.map(s => s.name)).toEqual(["Summary", "Details"]);
    expect(parsed.sheets[0]!.colHeaders).toEqual(["A", "B", "C"]);
    expect(parsed.sheets[0]!.rows[0]!.cells[0]!.colSpan).toBe(3);
    expect(parsed.sheets[0]!.rows[0]!.cells[1]!.covered).toBe(true);
    expect(parsed.sheets[0]!.rows[4]!.cells[1]!.formula).toBe("=SUM(B3:B4)");
    expect(parsed.sheets[0]!.rows[4]!.cells[1]!.text).toBe("223000");

    // Reject HTML file renamed to .xlsx
    const spoofed = new TextEncoder().encode("<html><body>not excel</body></html>");
    expect(hasValidExcelSignature(spoofed, "evil.xlsx")).toBe(false);
    expect(() => parseExcelWorkbook(spoofed, { fileName: "evil.xlsx" })).toThrow(ExcelParseError);

    // Enforce combined cell area limit
    expect(() => parseExcelWorkbook(bytes, { fileName: "budget.xlsx", maxTotalCells: 5 })).toThrow(ExcelParseError);
  });

  it("renders multi-sheet workbook UI with sheet switching, formula inspector, and live row filter", () => {
    const bytes = buildSampleXlsxBytes();
    render(<ExcelArtifactView data={bytes} fileName="budget.xlsx" zh={false} />);

    expect(screen.getByText("Q4 Budget Summary")).toBeInTheDocument();
    expect(screen.getByText("APAC")).toBeInTheDocument();

    // Click formula cell B5 to inspect formula bar
    fireEvent.click(screen.getByText("223000"));
    expect(screen.getByText("B5")).toBeInTheDocument();
    expect(screen.getByText(/=SUM\(B3:B4\)/)).toBeInTheDocument();

    // Filter rows on Summary sheet
    fireEvent.change(screen.getByPlaceholderText(/Filter rows/i), { target: { value: "EMEA" } });
    expect(screen.queryByText("APAC")).not.toBeInTheDocument();
    expect(screen.getByText("EMEA")).toBeInTheDocument();

    // Switch to Details sheet
    fireEvent.change(screen.getByPlaceholderText(/Filter rows/i), { target: { value: "" } });
    fireEvent.click(screen.getByRole("tab", { name: /Details/i }));
    expect(screen.getByText("Cloud Infra")).toBeInTheDocument();
    expect(screen.getByText("Alice")).toBeInTheDocument();
  });
});

describe("PDF.js viewer", () => {
  beforeEach(() => {
    getDocumentMock.mockReset();
    textLayerRenderMock.mockReset();
    textLayerCancelMock.mockReset();
  });

  it("renders multi-page PDF with selectable TextLayer and zoom controls", async () => {
    const { PdfArtifactView } = await import("./pdf-artifact-view");
    const mockPage = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale, scale }),
      render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
      streamTextContent: () => ({}),
      cleanup: vi.fn(),
    };
    getDocumentMock.mockReturnValue({
      promise: Promise.resolve({
        numPages: 2,
        getPage: vi.fn().mockResolvedValue(mockPage),
        destroy: vi.fn().mockResolvedValue(undefined),
      }),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    // Provide a stub 2D canvas context in jsdom
    const origGetContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({})) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    try {
      render(<PdfArtifactView data={new Uint8Array([0x25, 0x50, 0x44, 0x46])} fileName="spec.pdf" zh={false} />);
      await waitFor(() => expect(screen.getByText("Page 1 / 2")).toBeInTheDocument());
      await waitFor(() => expect(textLayerRenderMock).toHaveBeenCalled());
      expect(screen.getAllByText("Selectable PDF content").length).toBeGreaterThanOrEqual(1);

      // Zoom preset selection
      const zoomSelect = screen.getByLabelText("PDF zoom level") as HTMLSelectElement;
      fireEvent.change(zoomSelect, { target: { value: "150" } });
      expect(zoomSelect.value).toBe("150");

      // Zoom in button increments by 25% -> 175%
      fireEvent.click(screen.getByLabelText("Zoom in PDF"));
      expect(zoomSelect.value).toBe("175");
    } finally {
      HTMLCanvasElement.prototype.getContext = origGetContext;
    }
  });

  it("shows localized notice for password-protected PDFs", async () => {
    const { PdfArtifactView } = await import("./pdf-artifact-view");
    const err = Object.assign(new Error("Password required"), { name: "PasswordException" });
    getDocumentMock.mockReturnValue({
      promise: Promise.reject(err),
      destroy: vi.fn().mockResolvedValue(undefined),
    });

    render(<PdfArtifactView data={new Uint8Array([0x25, 0x50, 0x44, 0x46])} fileName="locked.pdf" zh />);
    await waitFor(() => expect(screen.getByText(/受密码保护/)).toBeInTheDocument());
  });
});

describe("Image drag-to-pan and wheel/double-click zoom", () => {
  it("pans scrollport 1:1 on mouse drag when overflowing and stays idle when fitting", () => {
    const stage = document.createElement("div");
    const img = document.createElement("img");
    stage.appendChild(img);
    document.body.appendChild(stage);

    let scrollW = 400;
    Object.defineProperty(stage, "clientWidth", { value: 400, configurable: true });
    Object.defineProperty(stage, "clientHeight", { value: 300, configurable: true });
    Object.defineProperty(stage, "scrollWidth", { get: () => scrollW, configurable: true });
    Object.defineProperty(stage, "scrollHeight", { value: 600, configurable: true });
    stage.scrollLeft = 20;
    stage.scrollTop = 40;

    const cleanup = bindImagePan(img, stage);
    expect(img.dataset.pan).toBe("available");
    expect(img.draggable).toBe(false);

    scrollW = 800;
    img.dispatchEvent(new PointerEvent("pointerdown", { button: 0, pointerId: 1, pointerType: "mouse", clientX: 200, clientY: 180 }));
    expect(img.dataset.pan).toBe("active");

    img.dispatchEvent(new PointerEvent("pointermove", { buttons: 1, pointerId: 1, pointerType: "mouse", clientX: 140, clientY: 130 }));
    expect(stage.scrollLeft).toBe(80);
    expect(stage.scrollTop).toBe(90);

    img.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, pointerType: "mouse" }));
    expect(img.dataset.pan).toBe("available");
    cleanup();
    stage.remove();
  });

  it("toggles fit/150% on double-click and zooms on Ctrl+Wheel", () => {
    const onZoom = vi.fn();
    render(
      <ImageArtifactView
        src="blob:demo"
        alt="chart.png"
        zoom="fit"
        checkerboard={false}
        onZoomChange={onZoom}
        onNaturalSize={vi.fn()}
      />,
    );

    const img = screen.getByAltText("chart.png");
    fireEvent.doubleClick(img);
    expect(onZoom).toHaveBeenCalledWith(150);

    const stage = screen.getByAltText("chart.png").parentElement!;
    fireEvent.wheel(stage, { ctrlKey: true, deltaY: -100 });
    expect(onZoom).toHaveBeenCalledTimes(2);
    const zoomed = onZoom.mock.calls[1]![0] as number;
    expect(zoomed).toBeGreaterThan(105);
    expect(zoomed).toBeLessThan(150);
  });
});
