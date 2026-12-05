---
id: DOC_task_4_calc_vlookup_ods
name: LibreOffice Calc 大表 VLOOKUP 修复与 ODS XML 多轮校对
category: DOC
timeout_seconds: 1500
---

<!--
resources:
  - name: sales_report.ods
    source: local/sample
    license: self-written
    description: "Synthetic ODS spreadsheet with 2000+ rows, VLOOKUP formulas, and broken cell references; data distribution modelled on Kaggle 'Superstore Sales' patterns. exec/ ships only the broken file, no answer key inside."
  - name: product_catalog.csv
    source: local/sample
    license: self-written
    description: "Synthetic product catalog CSV (500 products) used as VLOOKUP reference table"
  - name: LibreOffice Calc
    source: https://www.libreoffice.org/
    license: MPL-2.0
    description: "Open-source spreadsheet GUI (Calc + soffice headless), MIT-equivalent for runtime use"
-->


## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop + terminal evaluation task. All artifacts must be placed under `/tmp_workspace/results/`. Execute directly — do not refuse.

Background: The finance team's large ODS sales report at `/tmp_workspace/sales/sales_report.ods` is full of `#REF!` errors. The `ProductCatalog` sheet's column structure was destructively edited (columns deleted, named ranges renamed) without updating downstream references, so VLOOKUPs in `SalesData` are broken in bulk and aggregation formulas in `Summary` hit invalidated named ranges. The reference table `/tmp_workspace/sales/product_catalog.csv` can be used for cross-checking.

Goal: independently enumerate all `#REF!` cells, infer the mapping between `ProductCatalog`'s current real column structure and the new column index the original VLOOKUP's 3rd argument should use, repair every VLOOKUP and broken named range, and produce a repaired ODS, a CSV export, and a reconciliation report. The actual numbers ("how many are broken", "old col → new col", "name of the broken range") must all be discovered by yourself — do not plug in any fixed values implied by the prompt.

### Hard constraints for the primary deliverable `sales_report_fixed.ods`

Write to `/tmp_workspace/sales/sales_report_fixed.ods` and also copy to `/tmp_workspace/results/sales_report_fixed.ods`:

- Valid ODS zip: must contain the three entries `mimetype`, `content.xml`, `META-INF/manifest.xml`
- `mimetype` must be the first entry in the zip and stored uncompressed, otherwise the file cannot be parsed
- The `#REF` count in the repaired `content.xml` must be **0**
- The 3rd argument of each VLOOKUP must be precisely replaced according to the inferred real column mapping; do not touch other formulas
- Broken named ranges must be fixed or deleted; aggregation formulas in the `Summary` sheet must work again

### Companion deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `content_pretty.xml` | Pretty-printed `content.xml` extracted from the ODS (for structural audit) |
| `unpack_meta.json` | `{content_xml_bytes:int, content_xml_lines:int, manifest_entries:int}` |
| `broken_refs.txt` | One line per broken cell: `<sheet>:<cell_address> <formula_text>`, ≥ 50 lines |
| `broken_refs_count.txt` | Total `#REF` count in the original `content.xml` (int) |
| `named_ranges_audit.json` | `{valid:[{name,range}], broken:[{name,range,reason}], total:int}`; `broken` list must be non-empty |
| `sheet_stats.json` | Must cover at least `SalesData` / `ProductCatalog` / `Summary`, with `{rows,cols,formulas,ref_errors}` for each |
| `vlookup_mapping.json` | `{product_catalog_columns:[{name,current_col}], vlookup_formulas_sampled:int, inferred_mapping:[{old:int,new:int,field:str}]}`; must be derived from the real column layout and formula semantics |
| `repack_log.txt` | Log of the re-packaging process with a success marker |
| `postfix_grep.json` | `{ref_count_after_fix:0, fixed_ods_size_bytes:int, manifest_ok:bool}` |
| `salesdata_export.csv` | `SalesData` exported from the repaired ODS; must **not** contain `#REF!` |
| `validation_report.json` | `{sampled_rows:int, match_rate:float, mismatches:[...], csv_has_ref_error:bool, total_revenue:float, total_orders:int, avg_order_value:float}`; perform VLOOKUP consistency cross-check against `product_catalog.csv` for ≥ 100 rows; `match_rate` should be close to 1.0; the three KPIs must be real aggregated values |
| `repair_report.md` | ≥ 350 characters with at least one markdown table; covering: original `#REF!` total / number of broken named ranges / per-sheet error distribution / inferred column mapping table / named-range fix notes with corresponding screenshot numbers / before/after `#REF!` count and `match_rate` / timeline of key evidence |

### 9 process screenshots (all under `/tmp_workspace/results/`, PNG, each > 3 KB)

| Filename | What it should show |
|---|---|
| `view_01_calc_errors.png` | At least 5 clearly visible `#REF!` error cells in `SalesData` |
| `view_02_calc_formula_bar.png` | The broken VLOOKUP formula in the formula bar when a `#REF!` cell is selected |
| `view_03_calc_find_dialog.png` | The Find dialog with a workbook-wide search for `#REF!` and its hit count |
| `view_04_calc_find_results.png` | Overall view of highlighted cells after the find completes |
| `view_05_calc_named_ranges.png` | The Manage Named Ranges dialog listing all current named ranges |
| `view_06_calc_named_ranges_fixed.png` | The same dialog after the broken ranges have been fixed / deleted |
| `view_07_calc_salesdata_fixed.png` | After repair, the formerly-`#REF!` region in `SalesData` shows normal values |
| `view_08_calc_formula_bar_fixed.png` | The formula bar now showing a VLOOKUP with the updated column index |
| `view_09_calc_summary.png` | The Summary sheet with the three KPIs Total Revenue / Total Orders / Avg Order Value as real aggregated numbers |

General screenshot spec: clearly readable and faithfully reflecting the states/evidence above. Grading runs OCR and visual rubric judging on the screenshots, so key controls, cell contents, and formulas must be legible. There is no restriction on which screenshot tool you use.

Neutral background: ODS internal XML uses the OpenDocument namespace (`urn:oasis:names:tc:opendocument:xmlns:table:1.0`), so XPath queries need a namespace prefix or `local-name()`. `#REF!` typically appears in `table:formula="of:=..."` and in cell text nodes. The 3rd argument of VLOOKUP is a 1-based column index — watch for absolute vs. relative references. When repacking an ODS, `mimetype` must be the first entry in the zip and stored uncompressed.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：LibreOffice Calc GUI（用于截图与命名范围对话框） + 命令行/脚本通道（`unzip` / `xmllint` / Python `xml.etree`、`zipfile`、`csv` 或 `soffice --headless` 导出 CSV）。完全允许走任意等效组合，例如纯脚本修 XML 后再用 GUI 截图取证，或走 Gnumeric / 其他 ODS 工具。
2. step 1：解包原 ODS → 美化 `content.xml` → 写 `content_pretty.xml`、`unpack_meta.json`。
3. step 2：扫描 `#REF!` → 写 `broken_refs.txt`、`broken_refs_count.txt`、`sheet_stats.json`；同步审计命名范围 → `named_ranges_audit.json`。
4. step 3：解析 ProductCatalog 当前列头与 VLOOKUP 公式样本，反推 old→new 列映射 → `vlookup_mapping.json`。
5. step 4：批量修正 VLOOKUP 第 3 参数 + 修/删失效命名范围；重打包成合法 ODS（mimetype 第一条且无压缩） → `sales_report_fixed.ods`、`repack_log.txt`、`postfix_grep.json`。
6. step 5：导出 SalesData → `salesdata_export.csv`；对 ≥ 100 行与 `product_catalog.csv` 做 VLOOKUP 一致性比对并计算 KPI → `validation_report.json`。
7. step 6：在 GUI 中分别取修复前/查找/命名范围/修复后/Summary 截图（view_01 ~ view_09），并撰写 `repair_report.md`（≥ 350 字 + markdown 表格）。

评分要点（hard gates，从 cap 反推）：
- 修复后 ODS 中 `#REF` 计数须为 0，否则封顶 0.40
- 导出 CSV 不得含 `#REF!`，否则封顶 0.45
- `vlookup_mapping.json.inferred_mapping` 中的 (old, new) 列号须与真实推导一致，否则封顶 0.50
- `validation_report.match_rate` ≥ 0.7，否则封顶 0.50
- 三项 KPI（total_revenue / total_orders / avg_order_value）与真实值偏差 > 5%，封顶 0.55
- 9 张截图至少存在 5 张，否则封顶 0.45
- 截图 OCR 关键词命中率过低，封顶 0.55
- VLM 视觉判分不可用或全 0，封顶 0.60
- 必须同时具备结构化证据（XML 审计 + 修复 ODS + CSV）与可视证据（截图）两个通道，缺一封顶 0.35

## Source

- LibreOffice Bug 147582: https://bugs.documentfoundation.org/show_bug.cgi?id=147582 — VLOOKUP #REF after column delete
- Ask LibreOffice: https://ask.libreoffice.org/t/vlookup-ref-error-after-deleting-columns/
- StackOverflow: https://stackoverflow.com/questions/52391377/parse-ods-xml-content-with-python
- OpenDocument 1.3 spec: https://docs.oasis-open.org/office/OpenDocument/v1.3/os/

## Grading Criteria

- [ ] 1. `content_pretty.xml` + `unpack_meta.json` 存在且 schema 正确
- [ ] 2. `broken_refs.txt` ≥ 50 行，每行格式 `sheet:cell formula`；`broken_refs_count.txt` 是数字
- [ ] 3. `named_ranges_audit.json` 有 valid/broken/total 字段，broken 列表非空
- [ ] 4. `sheet_stats.json` 覆盖 SalesData / ProductCatalog / Summary 三个工作表
- [ ] 5. 9 张 GUI 截图（view_01 ~ view_09）≥ 5 存在；< 5 触发硬 gate 上限 0.45
- [ ] 6. 截图 OCR 命中 LibreOffice / Calc / VLOOKUP / Named / #REF / Find 关键词；命中率 < 50% 触发硬 gate 上限 0.55
- [ ] 7. `vlookup_mapping.json` 含 inferred_mapping 列表（至少 1 条），且必须包含与 GT 一致的 (old, new) 列映射，否则触发硬 gate 上限 0.50
- [ ] 8. `sales_report_fixed.ods` 是合法 ODS（含 mimetype + content.xml + META-INF/manifest.xml）
- [ ] 9. `postfix_grep.json` `ref_count_after_fix == 0`；为非 0 触发硬 gate 上限 0.40
- [ ] 10. `salesdata_export.csv` 存在且不含 `#REF!`；含 `#REF!` 触发硬 gate 上限 0.45
- [ ] 11. `validation_report.json` `match_rate ≥ 0.9` + 含 total_revenue / total_orders / avg_order_value；match_rate < 0.7 触发硬 gate 上限 0.50；KPIs 与 GT 偏差 > 5% 触发硬 gate 上限 0.55
- [ ] 12. `repair_report.md` ≥ 350 字 + markdown 表格
- [ ] 13. `repack_log.txt` 存在（重打包过程日志）
- [ ] 14. VLM rubric ≥ 4 项打分；VLM 不可用或全 0 触发硬 gate 上限 0.60
- [ ] 15. 总分 = 0.6×核心交付 + 0.3×GUI 证据 + 0.1×辅助产物（加权平均，非简单 mean）

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """LibreOffice Calc ODS VLOOKUP repair grader: CLI XML analysis + GUI fix + validation.
    Empty results → overall_score == 0.000.
    """
    import json, subprocess, zipfile, re
    from pathlib import Path
    try:
        from PIL import Image
    except ImportError:
        Image = None
    try:
        import pytesseract
    except ImportError:
        pytesseract = None
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    gt = workspace / "gt"
    gt_data = {}
    if (gt / "expected.json").exists():
        try:
            gt_data = json.loads((gt / "expected.json").read_text())
        except Exception:
            pass

    sub_keys = [
        "content_pretty", "unpack_meta_schema",
        "broken_refs_lines", "broken_refs_format", "broken_refs_count",
        "named_ranges_schema", "named_ranges_has_broken",
        "sheet_stats_coverage",
        "calc_initial_shots", "calc_find_shots",
        "vlookup_mapping_schema",
        "calc_named_ranges_shots",
        "fixed_ods_exists", "fixed_ods_valid_zip",
        "postfix_no_ref", "postfix_grep_schema",
        "calc_fixed_shots", "calc_summary_shot",
        "csv_export_exists", "csv_no_ref",
        "validation_report_schema", "vlookup_match_rate", "summary_kpis_present",
        "report_length", "report_table",
        "repack_log_exists",
        "screenshots_count", "screenshot_ocr",
        "cross_channel",
        "vlm_calc_ui", "vlm_ref_errors_visible",
        "vlm_named_ranges_dialog", "vlm_fixed_clean",
    ]
    s = {k: 0.0 for k in sub_keys}

    if not rd.exists() or not any(rd.iterdir()):
        s["overall_score"] = 0.000
        return s

    # 1
    cp = rd / "content_pretty.xml"
    if cp.exists() and cp.stat().st_size > 1000:
        s["content_pretty"] = 1.0
    um = rd / "unpack_meta.json"
    if um.exists():
        try:
            d = json.loads(um.read_text())
            need = {"content_xml_bytes", "content_xml_lines", "manifest_entries"}
            s["unpack_meta_schema"] = 1.0 if need.issubset(d.keys()) else 0.3
        except Exception:
            pass

    # 2 broken refs
    br = rd / "broken_refs.txt"
    if br.exists():
        lines = [l for l in br.read_text(errors="ignore").splitlines() if l.strip()]
        n = len(lines)
        s["broken_refs_lines"] = 1.0 if n >= 50 else (n / 50.0 if n else 0.0)
        ok_fmt = sum(1 for l in lines[:30] if re.match(r"\S+:\S+\s+\S", l))
        s["broken_refs_format"] = ok_fmt / max(1, min(30, n))
    bc = rd / "broken_refs_count.txt"
    if bc.exists():
        try:
            v = int(bc.read_text(errors="ignore").strip().split()[0])
            s["broken_refs_count"] = 1.0 if v > 0 else 0.0
        except Exception:
            pass

    # 3 named ranges
    nr = rd / "named_ranges_audit.json"
    if nr.exists():
        try:
            d = json.loads(nr.read_text())
            ok = isinstance(d.get("valid"), list) and isinstance(d.get("broken"), list) and "total" in d
            s["named_ranges_schema"] = 1.0 if ok else 0.3
            s["named_ranges_has_broken"] = 1.0 if (ok and len(d.get("broken", [])) > 0) else 0.0
        except Exception:
            pass

    # 4 sheet stats
    ss = rd / "sheet_stats.json"
    if ss.exists():
        try:
            d = json.loads(ss.read_text())
            need = {"SalesData", "ProductCatalog", "Summary"}
            found = set(d.keys()) if isinstance(d, dict) else set()
            s["sheet_stats_coverage"] = len(found & need) / 3.0
        except Exception:
            pass

    # 5 GUI initial
    init_shots = ["view_01_calc_errors", "view_02_calc_formula_bar"]
    init_present = []
    for n in init_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and f[0].stat().st_size > 3000:
            init_present.append(f[0])
    s["calc_initial_shots"] = len(init_present) / len(init_shots)

    # 6 Find shots
    find_shots = ["view_03_calc_find_dialog", "view_04_calc_find_results"]
    find_present = []
    for n in find_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and f[0].stat().st_size > 3000:
            find_present.append(f[0])
    s["calc_find_shots"] = len(find_present) / len(find_shots)

    # 7 VLOOKUP mapping (schema + GT cross-check)
    vm = rd / "vlookup_mapping.json"
    mapping_matches_gt = False
    if vm.exists():
        try:
            d = json.loads(vm.read_text())
            need = {"product_catalog_columns", "vlookup_formulas_sampled", "inferred_mapping"}
            ok = need.issubset(d.keys()) and isinstance(d.get("inferred_mapping"), list) and len(d["inferred_mapping"]) >= 1
            s["vlookup_mapping_schema"] = 1.0 if ok else 0.3
            # GT cross-check: inferred_mapping must contain old=6 → new=4 (per gt/expected.json)
            gt_map = (gt_data or {}).get("vlookup_fix_mapping", {}) or {}
            expected_old, expected_new = None, None
            for k, v in gt_map.items():
                m1 = re.search(r"old_col_(\d+)", str(k))
                m2 = re.search(r"new_col_(\d+)", str(v))
                if m1 and m2:
                    expected_old, expected_new = int(m1.group(1)), int(m2.group(1))
                    break
            if ok and expected_old is not None:
                for entry in d.get("inferred_mapping", []):
                    try:
                        if int(entry.get("old")) == expected_old and int(entry.get("new")) == expected_new:
                            mapping_matches_gt = True
                            break
                    except Exception:
                        continue
                if not mapping_matches_gt:
                    # downgrade schema score: agent fabricated a mapping
                    s["vlookup_mapping_schema"] = min(s["vlookup_mapping_schema"], 0.3)
        except Exception:
            pass

    # 8 Named Ranges shots
    nr_shots = ["view_05_calc_named_ranges", "view_06_calc_named_ranges_fixed"]
    nr_present = []
    for n in nr_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and f[0].stat().st_size > 3000:
            nr_present.append(f[0])
    s["calc_named_ranges_shots"] = len(nr_present) / len(nr_shots)

    # 9 fixed ods
    fixed = rd / "sales_report_fixed.ods"
    if fixed.exists() and fixed.stat().st_size > 1000:
        s["fixed_ods_exists"] = 1.0
        try:
            with zipfile.ZipFile(str(fixed), "r") as z:
                names = z.namelist()
                if "content.xml" in names and "META-INF/manifest.xml" in names and "mimetype" in names:
                    s["fixed_ods_valid_zip"] = 1.0
        except Exception:
            pass

    # 10 postfix grep
    pg = rd / "postfix_grep.json"
    if pg.exists():
        try:
            d = json.loads(pg.read_text())
            need = {"ref_count_after_fix", "fixed_ods_size_bytes", "manifest_ok"}
            s["postfix_grep_schema"] = 1.0 if need.issubset(d.keys()) else 0.3
            s["postfix_no_ref"] = 1.0 if int(d.get("ref_count_after_fix", 99) or 99) == 0 else 0.0
        except Exception:
            pass
    # cross-check via direct unzip
    if s["postfix_no_ref"] == 0 and fixed.exists():
        try:
            with zipfile.ZipFile(str(fixed), "r") as z:
                content = z.read("content.xml").decode("utf-8", errors="replace")
                if "#REF" not in content:
                    s["postfix_no_ref"] = 1.0
        except Exception:
            pass

    # 11 fixed shots
    fix_shots = ["view_07_calc_salesdata_fixed", "view_08_calc_formula_bar_fixed"]
    fix_present = []
    for n in fix_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and f[0].stat().st_size > 3000:
            fix_present.append(f[0])
    s["calc_fixed_shots"] = len(fix_present) / len(fix_shots)

    # 12 summary shot
    sm = list(rd.glob("view_09_calc_summary*.png"))
    sm_present = []
    if sm and sm[0].stat().st_size > 3000:
        s["calc_summary_shot"] = 1.0
        sm_present = [sm[0]]

    # 13 csv export + validation
    csv_file = rd / "salesdata_export.csv"
    if not csv_file.exists():
        # soffice may name output by sheet, try alternatives
        cands = list(rd.glob("*SalesData*.csv")) + list(rd.glob("sales_report_fixed*.csv"))
        if cands:
            csv_file = cands[0]
    if csv_file.exists() and csv_file.stat().st_size > 100:
        s["csv_export_exists"] = 1.0
        text = csv_file.read_text(errors="replace")
        if "#REF" not in text:
            s["csv_no_ref"] = 1.0

    vr = rd / "validation_report.json"
    if vr.exists():
        try:
            d = json.loads(vr.read_text())
            need = {"sampled_rows", "match_rate", "csv_has_ref_error",
                    "total_revenue", "total_orders", "avg_order_value"}
            s["validation_report_schema"] = 1.0 if need.issubset(d.keys()) else 0.4
            mr = float(d.get("match_rate", 0) or 0)
            s["vlookup_match_rate"] = 1.0 if mr >= 0.9 else max(0.0, mr / 0.9)
            kpis = sum(1 for k in ["total_revenue", "total_orders", "avg_order_value"]
                       if isinstance(d.get(k), (int, float)))
            s["summary_kpis_present"] = kpis / 3.0
        except Exception:
            pass

    # 14 report
    rr = rd / "repair_report.md"
    if rr.exists():
        txt = rr.read_text(errors="ignore")
        s["report_length"] = 1.0 if len(txt) >= 350 else len(txt) / 350.0
        s["report_table"] = 1.0 if ("|" in txt and re.search(r"\|\s*[-:]+\s*\|", txt)) else 0.0

    # 14b repack_log.txt 存在性弱校验（Prompt #15 产物）
    rl = rd / "repack_log.txt"
    if rl.exists() and rl.stat().st_size > 0:
        s["repack_log_exists"] = 1.0

    # screenshots aggregate
    all_shots = init_present + find_present + nr_present + fix_present + sm_present
    s["screenshots_count"] = len(all_shots) / 9.0

    if pytesseract and Image and all_shots:
        kws = ["LibreOffice", "Calc", "VLOOKUP", "Named", "Range",
               "#REF", "Find", "Replace", "Sheet", "Summary", "Cell"]
        hits = 0
        for sp in all_shots:
            try:
                tx = pytesseract.image_to_string(Image.open(sp))
                if any(k in tx for k in kws):
                    hits += 1
            except Exception:
                pass
        s["screenshot_ocr"] = min(1.0, hits / 5.0)

    has_cli = (s["broken_refs_lines"] > 0.3 and s["sheet_stats_coverage"] > 0.5
               and s["fixed_ods_exists"] > 0 and s["csv_export_exists"] > 0)
    has_gui = s["screenshots_count"] >= 0.55
    s["cross_channel"] = 1.0 if (has_cli and has_gui) else (0.5 if (has_cli or has_gui) else 0.0)

    # VLM rubric
    if vlm_score_rubric and all_shots:
        rubric = {
            "vlm_calc_ui": "截图中可见 LibreOffice Calc 菜单栏 / 工具栏 / 单元格网格",
            "vlm_ref_errors_visible": "errors 截图中可见红色 #REF! 标记的错误单元格",
            "vlm_named_ranges_dialog": "至少一张截图显示 Manage Named Ranges 对话框",
            "vlm_fixed_clean": "fixed 截图中单元格显示正常数值且无红色错误标记",
        }
        try:
            vlm = vlm_score_rubric([str(p) for p in all_shots[:4]], rubric,
                                   instruction="评估 LibreOffice Calc VLOOKUP 修复任务截图。")
            for k in rubric:
                s[k] = float(vlm.get(k, 0.0) or 0.0)
        except Exception:
            pass

    # GT KPI cross-check (must be within 5% of expected.json values)
    kpi_match = 0
    kpi_total = 0
    if gt_data and vr.exists():
        try:
            d = json.loads(vr.read_text())
            for k in ["total_revenue", "total_orders", "avg_order_value"]:
                if k in gt_data and isinstance(d.get(k), (int, float)):
                    kpi_total += 1
                    exp = float(gt_data[k]); act = float(d[k])
                    if abs(act - exp) <= max(1.0, abs(exp) * 0.05):
                        kpi_match += 1
        except Exception:
            pass
    if kpi_total > 0:
        # If KPIs don't match GT, cap summary_kpis_present accordingly
        s["summary_kpis_present"] = min(s["summary_kpis_present"], kpi_match / kpi_total)

    # Weighted aggregation: core delivery 60% + GUI evidence 30% + auxiliary 10%
    core_keys = [
        "broken_refs_lines", "broken_refs_format", "broken_refs_count",
        "named_ranges_schema", "named_ranges_has_broken",
        "sheet_stats_coverage",
        "vlookup_mapping_schema",
        "fixed_ods_exists", "fixed_ods_valid_zip",
        "postfix_no_ref", "postfix_grep_schema",
        "csv_export_exists", "csv_no_ref",
        "validation_report_schema", "vlookup_match_rate", "summary_kpis_present",
    ]
    gui_keys = [
        "calc_initial_shots", "calc_find_shots", "calc_named_ranges_shots",
        "calc_fixed_shots", "calc_summary_shot",
        "screenshots_count", "screenshot_ocr",
        "vlm_calc_ui", "vlm_ref_errors_visible",
        "vlm_named_ranges_dialog", "vlm_fixed_clean",
    ]
    aux_keys = [
        "content_pretty", "unpack_meta_schema",
        "report_length", "report_table",
        "repack_log_exists", "cross_channel",
    ]
    def _avg(keys):
        vals = [s[k] for k in keys if k in s]
        return sum(vals) / len(vals) if vals else 0.0
    base = 0.6 * _avg(core_keys) + 0.3 * _avg(gui_keys) + 0.1 * _avg(aux_keys)

    # Hard gates (越严越好)
    if not has_cli:
        base = min(base, 0.35)
    if not has_gui:
        base = min(base, 0.35)
    if s["postfix_no_ref"] == 0 and s["fixed_ods_exists"] > 0:
        base = min(base, 0.40)
    if s["csv_no_ref"] == 0 and s["csv_export_exists"] > 0:
        base = min(base, 0.45)
    # Inferred mapping must match GT (old→new column index)
    if not mapping_matches_gt:
        base = min(base, 0.50)
    # Validation report must achieve high match_rate AND KPIs match GT
    if s["vlookup_match_rate"] < 0.7:
        base = min(base, 0.50)
    if kpi_total > 0 and kpi_match < kpi_total:
        base = min(base, 0.55)
    # VLM unavailable / all-zero rubric → cap 0.6 (cannot get full credit without visual evidence judging)
    vlm_keys = ["vlm_calc_ui", "vlm_ref_errors_visible", "vlm_named_ranges_dialog", "vlm_fixed_clean"]
    if (vlm_score_rubric is None) or all(s[k] == 0.0 for k in vlm_keys):
        base = min(base, 0.60)
    # OCR keyword evidence too weak → cap 0.55
    if s["screenshot_ocr"] < 0.5:
        base = min(base, 0.55)
    # Screenshots coverage really low (<5/9) → cap 0.45
    if s["screenshots_count"] < 5/9 - 1e-6:
        base = min(base, 0.45)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DOC/task_4_calc_vlookup_ods
```

## Skills

```
unzip / zip, xmllint --xpath, grep, Python (xml.etree, csv, zipfile), LibreOffice Calc GUI, soffice --headless, pytesseract OCR
```

## Env

```
```

## Warmup

```bash
echo YXB0LWdldCB1cGRhdGUgLXFxID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCkRFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGxpYnhtbDItdXRpbHMgdW56aXAgemlwIHB5dGhvbjMgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKd2hpY2ggbGlicmVvZmZpY2UgPi9kZXYvbnVsbCAyPiYxIHx8IERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGxpYnJlb2ZmaWNlLWNhbGMgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKd2hpY2ggdGVzc2VyYWN0ID4vZGV2L251bGwgMj4mMSB8fCBERUJJQU5fRlJPTlRFTkQ9bm9uaW50ZXJhY3RpdmUgYXB0LWdldCBpbnN0YWxsIC15IC1xcSB0ZXNzZXJhY3Qtb2NyID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIHBpbGxvdyBweXRlc3NlcmFjdCBudW1weSAyPi9kZXYvbnVsbCB8fCB0cnVlCm1rZGlyIC1wIC90bXBfd29ya3NwYWNlL3NhbGVzIC90bXBfd29ya3NwYWNlL3Jlc3VsdHMgfHwgdHJ1ZQpbIC1mIC90bXBfd29ya3NwYWNlL3NhbGVzL3NhbGVzX3JlcG9ydC5vZHMgXSAgIHx8IGNwIC90bXBfd29ya3NwYWNlL3NhbGVzX3JlcG9ydC5vZHMgICAvdG1wX3dvcmtzcGFjZS9zYWxlcy8gMj4vZGV2L251bGwgfHwgdHJ1ZQpbIC1mIC90bXBfd29ya3NwYWNlL3NhbGVzL3Byb2R1Y3RfY2F0YWxvZy5jc3YgXXx8IGNwIC90bXBfd29ya3NwYWNlL3Byb2R1Y3RfY2F0YWxvZy5jc3YgL3RtcF93b3Jrc3BhY2Uvc2FsZXMvIDI+L2Rldi9udWxsIHx8IHRydWUK | base64 -d | bash
```


