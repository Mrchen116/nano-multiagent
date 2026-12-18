import { AlertCircle, Check, Copy, Info, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ExcelParseError, parseExcelWorkbook, type ParsedExcelCell, type ParsedExcelWorkbook } from "./excel-parser";

export interface ExcelArtifactViewProps {
  data: Uint8Array;
  fileName: string;
  zh: boolean;
}

/** Lazy-loaded multi-sheet Excel (`.xlsx` / `.xls`) workbook viewer with formula bar and live filter. */
export function ExcelArtifactView({ data, fileName, zh }: ExcelArtifactViewProps) {
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [filterQuery, setFilterQuery] = useState("");
  const [selectedCell, setSelectedCell] = useState<{ address: string; text: string; formula?: string } | null>(null);
  const [copiedCell, setCopiedCell] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const parsedResult = useMemo<
    { ok: true; workbook: ParsedExcelWorkbook } | { ok: false; error: ExcelParseError }
  >(() => {
    try {
      const workbook = parseExcelWorkbook(data, { fileName });
      return { ok: true, workbook };
    } catch (err) {
      if (err instanceof ExcelParseError) return { ok: false, error: err };
      return { ok: false, error: new ExcelParseError("invalid") };
    }
  }, [data, fileName]);

  useEffect(() => {
    setActiveSheetIdx(0);
    setFilterQuery("");
    setSelectedCell(null);
  }, [data, fileName]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  if (!parsedResult.ok) {
    const code = parsedResult.error.code;
    const message =
      code === "too_many_cells"
        ? zh
          ? "该工作簿单元格数量超过预览上限（250,000），请下载或用本地表格应用打开。"
          : "This workbook exceeds the 250,000-cell preview limit. Download or open it in a spreadsheet app."
        : code === "empty"
          ? zh
            ? "该工作簿不包含可预览的工作表。"
            : "This workbook does not contain any readable worksheets."
          : zh
            ? "无法解析该 Excel 文件，可能已损坏或受密码保护。"
            : "Unable to parse this Excel workbook. It may be corrupted or password-protected.";
    return (
      <div className="chat-file-preview-state" role="alert">
        <AlertCircle size={26} strokeWidth={1.7} className="chat-file-preview-state-icon" />
        <p className="chat-file-preview-state-title">{message}</p>
      </div>
    );
  }

  const { workbook } = parsedResult;
  const safeSheetIdx = Math.min(activeSheetIdx, Math.max(0, workbook.sheets.length - 1));
  const sheet = workbook.sheets[safeSheetIdx]!;
  const trimmedFilter = filterQuery.trim().toLowerCase();

  const visibleRows = useMemo(() => {
    if (!trimmedFilter) return sheet.rows;
    return sheet.rows.filter(row =>
      row.cells.some(cell => !cell.covered && (cell.text.toLowerCase().includes(trimmedFilter) || (cell.formula?.toLowerCase().includes(trimmedFilter) ?? false))),
    );
  }, [sheet.rows, trimmedFilter]);

  const handleSelectCell = (cell: ParsedExcelCell) => {
    setSelectedCell({ address: cell.address, text: cell.text, formula: cell.formula });
  };

  const handleCopyCell = async () => {
    if (!selectedCell) return;
    const value = selectedCell.text || selectedCell.formula || "";
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedCell(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedCell(false), 1400);
    } catch {
      // Clipboard may be unavailable in restricted contexts.
    }
  };

  return (
    <div className="artifact-excel-root" data-artifact-excel="true">
      {/* Top bar: read-only formula / cell inspector + live filter */}
      <div className="artifact-excel-topbar">
        <div className="artifact-excel-formula-bar" aria-label={zh ? "当前单元格" : "Active cell"}>
          <span className="artifact-excel-cell-ref">{selectedCell?.address ?? "A1"}</span>
          <span
            className="artifact-excel-formula-value"
            title={selectedCell?.formula ?? selectedCell?.text ?? ""}
          >
            {selectedCell
              ? selectedCell.formula
                ? `${selectedCell.formula}${selectedCell.text ? `  →  ${selectedCell.text}` : ""}`
                : selectedCell.text || (zh ? "（空单元格）" : "(empty)")
              : zh
                ? "点击任意单元格查看公式或完整内容"
                : "Click any cell to inspect its formula or full value"}
          </span>
          {selectedCell && (selectedCell.text || selectedCell.formula) && (
            <button
              type="button"
              className="artifact-excel-copy-btn"
              onClick={() => void handleCopyCell()}
              title={zh ? "复制单元格值" : "Copy cell value"}
              aria-label={zh ? "复制单元格值" : "Copy cell value"}
            >
              {copiedCell ? <Check size={12} strokeWidth={2.2} /> : <Copy size={12} strokeWidth={1.9} />}
            </button>
          )}
        </div>

        <div className="artifact-excel-filter">
          <Search size={13} strokeWidth={1.9} aria-hidden="true" />
          <input
            type="search"
            value={filterQuery}
            onChange={e => setFilterQuery(e.target.value)}
            placeholder={zh ? "筛选当前工作表行…" : "Filter rows in sheet…"}
            aria-label={zh ? "筛选当前工作表行" : "Filter rows in sheet"}
          />
          <span className="artifact-excel-count">
            {trimmedFilter
              ? `${visibleRows.length} / ${sheet.rows.length}`
              : zh
                ? `${sheet.totalRows} 行 × ${sheet.totalCols} 列`
                : `${sheet.totalRows} × ${sheet.totalCols}`}
          </span>
        </div>
      </div>

      {sheet.missingFormulaResults > 0 && (
        <div className="artifact-excel-notice" role="status">
          <Info size={13} strokeWidth={1.9} aria-hidden="true" />
          <span>
            {zh
              ? `包含 ${sheet.missingFormulaResults} 个未缓存计算结果的公式单元格（只读预览不重新计算公式）。`
              : `${sheet.missingFormulaResults} formula cell(s) have no cached value (read-only preview does not recalculate formulas).`}
          </span>
        </div>
      )}

      {/* Spreadsheet grid */}
      <div className="artifact-excel-grid-wrap">
        {sheet.rows.length === 0 ? (
          <div className="artifact-excel-empty">
            {zh ? "当前工作表为空" : "This worksheet is empty."}
          </div>
        ) : visibleRows.length === 0 ? (
          <div className="artifact-excel-empty">
            {zh ? "未找到匹配的行" : "No matching rows in this worksheet."}
          </div>
        ) : (
          <table className="artifact-excel-table" aria-label={`${fileName} — ${sheet.name}`}>
            <thead>
              <tr>
                <th className="artifact-excel-corner" scope="col">#</th>
                {sheet.colHeaders.map(col => (
                  <th key={col} scope="col" className="artifact-excel-col-header">
                    {col}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(row => (
                <tr key={row.rowNumber}>
                  <td className="artifact-excel-row-header">{row.rowNumber}</td>
                  {row.cells.map(cell => {
                    // When filtering rows, skip merge spans so rows stay aligned cleanly.
                    if (!trimmedFilter && cell.covered) return null;
                    const isSelected = selectedCell?.address === cell.address;
                    return (
                      <td
                        key={cell.address}
                        rowSpan={!trimmedFilter ? cell.rowSpan : undefined}
                        colSpan={!trimmedFilter ? cell.colSpan : undefined}
                        className={`artifact-excel-cell${cell.isNumeric ? " artifact-excel-cell--num" : ""}${isSelected ? " is-selected" : ""}${cell.formula ? " artifact-excel-cell--formula" : ""}`}
                        onClick={() => handleSelectCell(cell)}
                        title={cell.formula ? `${cell.formula} = ${cell.text}` : cell.text}
                      >
                        {cell.text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {(sheet.rowsTruncated || sheet.colsTruncated) && (
          <div className="chat-file-preview-table-foot">
            {zh
              ? `已展示前 ${sheet.rows.length} 行 × ${sheet.colHeaders.length} 列（共 ${sheet.totalRows} 行 × ${sheet.totalCols} 列）。`
              : `Showing first ${sheet.rows.length} × ${sheet.colHeaders.length} cells (total ${sheet.totalRows} rows × ${sheet.totalCols} cols).`}
          </div>
        )}
      </div>

      {/* Bottom sheet tab bar */}
      <div className="artifact-excel-sheetbar" role="tablist" aria-label={zh ? "工作表" : "Worksheets"}>
        {workbook.sheets.map((s, idx) => {
          const active = idx === safeSheetIdx;
          return (
            <button
              key={`${s.name}-${idx}`}
              type="button"
              role="tab"
              aria-selected={active}
              className={`artifact-excel-sheet-tab${active ? " is-active" : ""}`}
              onClick={() => {
                setActiveSheetIdx(idx);
                setSelectedCell(null);
              }}
            >
              <span>{s.name}</span>
              <span className="artifact-excel-sheet-meta">{s.totalRows}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export default ExcelArtifactView;
