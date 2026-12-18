import * as XLSX from "xlsx";

export const EXCEL_MAX_TOTAL_CELLS = 250_000;
export const EXCEL_MAX_RENDER_ROWS = 2_000;
export const EXCEL_MAX_RENDER_COLS = 100;

export interface ParsedExcelCell {
  /** 0-based column index relative to the sheet range start. */
  colIndex: number;
  /** Spreadsheet cell address such as "B4". */
  address: string;
  /** Formatted display value for rendering. */
  text: string;
  /** Raw formula string (prefixed with "=") when the cell holds a formula. */
  formula?: string;
  /** True when the underlying cell is numeric for right-alignment. */
  isNumeric: boolean;
  /** Merge row span when this cell is the top-left anchor of a merged range. */
  rowSpan?: number;
  /** Merge column span when this cell is the top-left anchor of a merged range. */
  colSpan?: number;
  /** True when this cell is covered by another merged cell anchor. */
  covered?: boolean;
}

export interface ParsedExcelRow {
  /** 1-based Excel row number. */
  rowNumber: number;
  cells: ParsedExcelCell[];
}

export interface ParsedExcelSheet {
  name: string;
  /** Column labels such as ["A", "B", "C"]. */
  colHeaders: string[];
  rows: ParsedExcelRow[];
  totalRows: number;
  totalCols: number;
  rowsTruncated: boolean;
  colsTruncated: boolean;
  missingFormulaResults: number;
}

export interface ParsedExcelWorkbook {
  sheets: ParsedExcelSheet[];
  totalMissingFormulaResults: number;
}

export type ExcelParseErrorCode = "invalid" | "too_many_cells" | "empty";

export class ExcelParseError extends Error {
  readonly code: ExcelParseErrorCode;

  constructor(code: ExcelParseErrorCode, message?: string) {
    super(message ?? code);
    this.name = "ExcelParseError";
    this.code = code;
  }
}

function isZipSignature(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07);
}

function isOleOrBiffSignature(bytes: Uint8Array): boolean {
  const isCompound =
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1;
  if (isCompound) return true;
  const biffVersion = bytes[1];
  return bytes.length >= 4 && bytes[0] === 0x09 && (biffVersion === 0x00 || biffVersion === 0x02 || biffVersion === 0x04 || biffVersion === 0x08);
}

/** Verify workbook magic bytes so renamed text/HTML files are never parsed as spreadsheets. */
export function hasValidExcelSignature(bytes: Uint8Array, fileName?: string): boolean {
  const lower = (fileName ?? "").toLowerCase();
  if (lower.endsWith(".xlsx")) return isZipSignature(bytes);
  if (lower.endsWith(".xls")) return isOleOrBiffSignature(bytes) || isZipSignature(bytes);
  return isZipSignature(bytes) || isOleOrBiffSignature(bytes);
}

function formatCellDisplay(cell: XLSX.CellObject | undefined): {
  text: string;
  formula?: string;
  isNumeric: boolean;
  missingFormulaResult: boolean;
} {
  if (!cell) return { text: "", isNumeric: false, missingFormulaResult: false };
  const formula = typeof cell.f === "string" && cell.f.trim() ? `=${cell.f}` : undefined;
  let text = "";
  if (typeof cell.w === "string") {
    text = cell.w;
  } else if (cell.v !== undefined && cell.v !== null) {
    try {
      text = XLSX.utils.format_cell(cell);
    } catch {
      text = String(cell.v);
    }
  }
  const missingFormulaResult = Boolean(formula) && (cell.v === undefined || cell.v === null) && text === "";
  const isNumeric = cell.t === "n" && !(typeof cell.z === "string" && /[ymdhs]/i.test(cell.z));
  return { text, formula, isNumeric, missingFormulaResult };
}

/** Parse a `.xlsx` or `.xls` byte array into a bounded, multi-sheet workbook model. */
export function parseExcelWorkbook(
  bytes: Uint8Array,
  options?: {
    fileName?: string;
    maxTotalCells?: number;
    maxRenderRows?: number;
    maxRenderCols?: number;
  },
): ParsedExcelWorkbook {
  const maxTotalCells = options?.maxTotalCells ?? EXCEL_MAX_TOTAL_CELLS;
  const maxRenderRows = options?.maxRenderRows ?? EXCEL_MAX_RENDER_ROWS;
  const maxRenderCols = options?.maxRenderCols ?? EXCEL_MAX_RENDER_COLS;

  if (!hasValidExcelSignature(bytes, options?.fileName)) {
    throw new ExcelParseError("invalid", "File signature does not match an Excel workbook.");
  }

  let workbook: XLSX.WorkBook;
  try {
    workbook = XLSX.read(bytes, {
      type: "array",
      cellFormula: true,
      cellNF: true,
      cellDates: false,
      sheetStubs: false,
    });
  } catch {
    throw new ExcelParseError("invalid", "Unable to decode Excel workbook.");
  }

  const visibleSheetNames = workbook.SheetNames.filter((_name, index) => {
    const meta = workbook.Workbook?.Sheets?.[index];
    return !meta || !meta.Hidden;
  });
  const targetNames = visibleSheetNames.length > 0 ? visibleSheetNames : workbook.SheetNames;
  if (targetNames.length === 0) {
    throw new ExcelParseError("empty", "Workbook contains no worksheets.");
  }

  let combinedCellArea = 0;
  let totalMissingFormulaResults = 0;
  const sheets: ParsedExcelSheet[] = [];

  for (const name of targetNames) {
    const ws = workbook.Sheets[name];
    if (!ws) continue;

    const ref = ws["!ref"];
    if (!ref) {
      sheets.push({
        name,
        colHeaders: [],
        rows: [],
        totalRows: 0,
        totalCols: 0,
        rowsTruncated: false,
        colsTruncated: false,
        missingFormulaResults: 0,
      });
      continue;
    }

    const range = XLSX.utils.decode_range(ref);
    const totalRows = Math.max(0, range.e.r - range.s.r + 1);
    const totalCols = Math.max(0, range.e.c - range.s.c + 1);
    combinedCellArea += totalRows * totalCols;
    if (combinedCellArea > maxTotalCells) {
      throw new ExcelParseError(
        "too_many_cells",
        `Workbook exceeds the ${maxTotalCells.toLocaleString()} cell preview limit.`,
      );
    }

    const renderRows = Math.min(totalRows, maxRenderRows);
    const renderCols = Math.min(totalCols, maxRenderCols);
    const rowsTruncated = totalRows > renderRows;
    const colsTruncated = totalCols > renderCols;

    const anchorMap = new Map<string, { rowSpan: number; colSpan: number }>();
    const coveredSet = new Set<string>();
    const merges = ws["!merges"] ?? [];
    for (const merge of merges) {
      const sr = Math.max(merge.s.r, range.s.r);
      const sc = Math.max(merge.s.c, range.s.c);
      const er = Math.min(merge.e.r, range.s.r + renderRows - 1);
      const ec = Math.min(merge.e.c, range.s.c + renderCols - 1);
      if (sr > er || sc > ec) continue;
      const rowSpan = er - sr + 1;
      const colSpan = ec - sc + 1;
      if (rowSpan === 1 && colSpan === 1) continue;
      anchorMap.set(`${sr}:${sc}`, { rowSpan, colSpan });
      for (let r = sr; r <= er; r += 1) {
        for (let c = sc; c <= ec; c += 1) {
          if (r === sr && c === sc) continue;
          coveredSet.add(`${r}:${c}`);
        }
      }
    }

    const colHeaders: string[] = [];
    for (let cOffset = 0; cOffset < renderCols; cOffset += 1) {
      colHeaders.push(XLSX.utils.encode_col(range.s.c + cOffset));
    }

    let missingFormulaResults = 0;
    const rows: ParsedExcelRow[] = [];
    for (let rOffset = 0; rOffset < renderRows; rOffset += 1) {
      const r = range.s.r + rOffset;
      const cells: ParsedExcelCell[] = [];
      for (let cOffset = 0; cOffset < renderCols; cOffset += 1) {
        const c = range.s.c + cOffset;
        const key = `${r}:${c}`;
        const address = XLSX.utils.encode_cell({ r, c });
        if (coveredSet.has(key)) {
          cells.push({ colIndex: cOffset, address, text: "", isNumeric: false, covered: true });
          continue;
        }
        const rawCell = ws[address] as XLSX.CellObject | undefined;
        const formatted = formatCellDisplay(rawCell);
        if (formatted.missingFormulaResult) missingFormulaResults += 1;
        const mergeAnchor = anchorMap.get(key);
        cells.push({
          colIndex: cOffset,
          address,
          text: formatted.text,
          formula: formatted.formula,
          isNumeric: formatted.isNumeric,
          rowSpan: mergeAnchor?.rowSpan,
          colSpan: mergeAnchor?.colSpan,
        });
      }
      rows.push({ rowNumber: r + 1, cells });
    }

    totalMissingFormulaResults += missingFormulaResults;
    sheets.push({
      name,
      colHeaders,
      rows,
      totalRows,
      totalCols,
      rowsTruncated,
      colsTruncated,
      missingFormulaResults,
    });
  }

  return { sheets, totalMissingFormulaResults };
}
