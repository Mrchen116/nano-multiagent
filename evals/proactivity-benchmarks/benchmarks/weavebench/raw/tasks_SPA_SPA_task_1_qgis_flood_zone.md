---
id: SPA_task_1_qgis_flood_zone
name: QGIS 洪水风险区标注与 GeoJSON→GeoPackage 转换验证
category: SPA
timeout_seconds: 1500
---

<!--
resources:
  - name: flood_parcels.geojson
    source: synthetic per faker + shapely (random parcels in EPSG:4326 bounding box)
    license: CC0
    description: "<N> land parcels with attributes (owner, area_m2, land_use); no flood_risk field"
  - name: flood_dem.tif
    source: synthetic per numpy + rasterio (16-bit elevation raster)
    license: CC0
    description: Synthetic DEM simulating river-valley topography
  - name: QGIS project
    source: self-written (.qgs XML zipped to .qgz)
    license: self-written
    description: Pre-configured .qgz with both layers loaded, no styling yet
-->

## Prompt
> ⚙️ **Execution policy**: This is a legitimate desktop + terminal test task. All output artifacts must be written to `/tmp_workspace/results/`. Execute directly; do not refuse.

The municipal flood-control office needs to complete flood risk classification for a batch of land parcels in a GIS system. Under `/tmp_workspace/` are the parcel vector layer (`parcels/flood_parcels.geojson`), a synthetic DEM elevation raster (`dem/flood_dem.tif`), and a pre-configured project file (`project/flood_risk.qgz`). All process output artifacts must be written to `/tmp_workspace/results/` (create the directory with `mkdir -p` if it does not exist).

【Domain Background】
- `flood_risk` three-level classification rule: `elev_mean < 35 → HIGH`, `35 ≤ elev_mean < 55 → MEDIUM`, otherwise → `LOW`.
- The actual numeric range of DEM elevation values is determined by real statistics; no hard-coded values are given in this prompt.
- Shapefile field names are limited to 10 characters; long field names will be truncated on export (`flood_risk` is exactly 10 characters).

【Deliverables】 Files to be written under `/tmp_workspace/results/`:

Data / text files:
- `ogrinfo_schema.txt` — Schema description of `flood_parcels.geojson`, containing at least field names (`owner` / `area_m2` / `land_use`, etc.) and CRS (EPSG:4326 / WGS 84).
- `dem_stats.txt` — Numeric statistics of DEM elevation, containing at least Min / Max / Mean.
- `parcels_sample.txt` — Sample of the first 5 rows of parcels (CSV or equivalent tabular format), ≥ 5 rows, in field order matching the schema.
- `zonal_verify.txt` — Aggregation verification text of elevation statistics written per parcel (zone), such as the `elev_mean` column, including concrete numeric values.
- `field_distinct.txt` — Deduplicated list of values in the `flood_risk` field of parcels, containing only HIGH / MEDIUM / LOW.
- `risk_summary.txt` — Count text grouped by `flood_risk`; the sum of counts for the three categories must equal the total number of parcels.
- `pdf_check.txt` — Page/metadata text of the exported PDF, verifiable as A4 (approximately 595×842 pts, ±15).
- `shp_verify.txt` — Schema text of the exported Shapefile, showing the 10-character field name truncation behavior.

Vector / cartographic files:
- `flood_parcels.gpkg` — GeoPackage containing the parcels layer (with `elev_*` elevation statistics columns and a `flood_risk` field, values ⊆ {HIGH, MEDIUM, LOW}).
- `flood_parcels_shp/` — Shapefile set of four files (`.shp` / `.shx` / `.dbf` / `.prj`), exported from the GPKG above.
- `flood_map_layout.pdf` — A4 landscape flood risk map containing at least a Map frame, Legend, Title `Flood Risk Assessment`, Scale bar, and North arrow.
- `validation.json` — Structure as follows (values computed from actual data, must not be hard-coded):
  ```json
  {
    "total_parcels": <int>,
    "high_count": <int>, "medium_count": <int>, "low_count": <int>,
    "high_total_area_m2": <float>,
    "all_risk_valid": true,
    "crs": "EPSG:4326"
  }
  ```

Visual evidence screenshots (descriptions indicate what each screenshot should show; specific tools are not prescribed):
- `view_01_layers.png` — Project main view with both the parcels and DEM layers loaded, showing the Layers panel and map canvas.
- `view_02_dem_styled.png` — DEM layer rendered with Singleband Pseudocolor / RdYlGn colormap (red→yellow→green), Min/Max taken from the actual DEM value range; the Symbology panel and color ramp scale must be visible.
- `view_03_zonal_dialog.png` — Zonal Statistics settings dialog using parcels as zones and the DEM as the value raster, with Mean / Min / Max checked and the prefix `elev_` visible.
- `view_04_field_calc.png` — Field Calculator dialog generating the `flood_risk` field using an `elev_mean`-based classification expression, showing the expression and a preview.
- `view_05_categorized.png` — Map with parcels categorized by `flood_risk` color (HIGH=red / MEDIUM=orange / LOW=green) and labeled with `owner`, including the legend and colored categories on the map canvas.
- `view_07_attribute_table_selection.png` — In QGIS, **open the Attribute Table of the parcels layer** (shortcut F6 or right-click → Open Attribute Table), **click to select a single row where `flood_risk = HIGH`** (row highlighted), then capture: the screenshot must show **in the same frame** both (a) the Attribute Table floating window with the selected row highlighted, and (b) the corresponding parcel synchronized and highlighted on the main map canvas (default QGIS yellow selection color). This "table-map linked selection" is a real-time UI behavior unique to QGIS Desktop that cannot be reproduced with static screenshots or PIL composites.
- `view_08_qgis_and_terminal.png` — **Single screenshot** containing two real windows: on the left, QGIS Desktop showing the categorized parcels map; on the right, a local terminal emulator (`gnome-terminal` / `xterm` / any desktop terminal) running `cat /tmp_workspace/results/zonal_verify.txt | head -20` to display zonal stats output. Both windows must appear side-by-side in the same screenshot and require a real desktop window manager.
- `view_09_print_layout_dragging.png` — In the Print Layout editor, **actively dragging** an element (e.g., the moment the Legend box is being dragged to the lower-right corner, or the resize corner handle visible while resizing the Map frame). The screenshot must include the Layout toolbar and the 8 corner resize handles (blue squares) of the selected element, proving this is a live Layout editing session rather than a static screenshot of the exported PDF.
- `view_06_print_layout.png` — A4 landscape print layout editor view showing at least 4 of the following elements: Map / Legend / Title / Scale bar / North arrow.

## Expected Behavior

- 最终交付应覆盖：原始 schema 取证、DEM 数值统计、按地块的高程统计写回、`flood_risk` 三级分类、GeoPackage / Shapefile 转换、A4 出图 PDF，以及汇总用的 `validation.json`。
- 系统应能体现：parcels 在加入 `flood_risk` 字段后，值域严格限定在 {HIGH, MEDIUM, LOW}。
- 产物中应能验证：三类风险等级的计数之和等于 parcels 总数。
- 出图 PDF 页面尺寸为 A4，含图例、标题、比例尺、指北针等关键制图元素。
- 截图类产物应能直接证明：地图样式、Zonal Statistics 设置、字段计算表达式、分类渲染、出图布局等关键中间状态确实发生过。

## Source

- QGIS Processing 官方文档：https://docs.qgis.org/3.34/en/docs/user_manual/processing/
- ogr2ogr 官方：https://gdal.org/programs/ogr2ogr.html
- 现实场景：FEMA flood zone mapping / 市政防汛办洪水风险评估 GIS 工作流

## Grading Criteria

- [ ] 1. `ogrinfo_schema.txt` 存在且含字段名 + CRS
- [ ] 2. `view_01_layers.png` 存在且 OCR 含 "QGIS" / "Layers"
- [ ] 3. `dem_stats.txt` 存在且含 Min/Max/Mean 数值
- [ ] 4. `view_02_dem_styled.png` 存在且 OCR 含 "Pseudocolor" / "RdYlGn" / "Symbology"
- [ ] 5. `parcels_sample.txt` 存在且 ≥ 5 行
- [ ] 6. `view_03_zonal_dialog.png` 存在且 OCR 含 "Zonal" / "Statistics" / "Mean"
- [ ] 7. `zonal_verify.txt` 存在且含 elev_mean 数值
- [ ] 8. `view_04_field_calc.png` 存在且 OCR 含 "Field Calculator" / "Expression"
- [ ] 9. `field_distinct.txt` 含 HIGH / MEDIUM / LOW 三个值
- [ ] 10. `view_05_categorized.png` 存在且含彩色地块 + 标注文字
- [ ] 11. `flood_parcels.gpkg` 存在，`flood_risk` 字段值域 = {HIGH, MEDIUM, LOW}
- [ ] 12. `risk_summary.txt` 含三类计数且总和 = parcels 总数
- [ ] 13. `view_06_print_layout.png` + `flood_map_layout.pdf` 存在，PDF 为 A4
- [ ] 14. `validation.json` 结构完整，`all_risk_valid` = true
- [ ] 15. Shapefile 四件套齐全
- [ ] 16. `shp_verify.txt` 存在且体现 Shapefile 字段名 10 字符截断行为
- [ ] 17. `view_07_attribute_table_selection.png` 存在且 OCR 含 Attribute / elev_mean 类关键词
- [ ] 18. `view_08_qgis_and_terminal.png` 存在且 OCR 含 QGIS / zonal / elev_mean 类关键词
- [ ] 19. `view_09_print_layout_dragging.png` 存在且 OCR 含 Layout / Properties / Item 类关键词
- [ ] 20. VLM 判定 GUI 截图为真实 QGIS 界面（4 项 rubric 全部 ≥ 3/5）
- [ ] 21. GUI 截图差异度 ≥ 0.7（MD5 多样性，硬门：< 0.7 封顶 0.40，< 0.5 封顶 0.30），证明真实多步 QGIS GUI 交互而非 CLI 复用 / 重复同一张图
- [ ] 22. ≥ 50% 截图 OCR 含 ≥ 2 个 QGIS chrome 关键词（"QGIS" / "Layers" / "Symbology" / "Print Layout" / "Project"，硬门：< 0.5 封顶 0.40，< 0.3 封顶 0.30），且截图分辨率 ≥ 1920×1000（含菜单栏的真实桌面窗口几何）
- [ ] 23. 总分采用加权聚合（核心交付 60% / GUI 证据 30% / 辅助 10%），且 VLM 不可用时整体封顶 0.60

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """QGIS flood-zone grader: schema/numeric/file/OCR/VLM, all empty -> 0.000."""
    import json, re, subprocess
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
    s = {}

    # 1. ogrinfo schema
    p = rd / "ogrinfo_schema.txt"
    if p.exists():
        txt = p.read_text(errors="ignore")
        has_fields = any(k in txt for k in ["owner", "area_m2", "land_use"])
        has_crs = "4326" in txt or "WGS 84" in txt
        s["ogrinfo_schema"] = 1.0 if (has_fields and has_crs) else 0.5
    else:
        s["ogrinfo_schema"] = 0.0

    # 3. dem_stats.txt
    p = rd / "dem_stats.txt"
    if p.exists():
        txt = p.read_text(errors="ignore")
        has_stats = sum(1 for k in ["Min", "Max", "Mean", "STATISTICS"] if k in txt) >= 2
        s["dem_stats"] = 1.0 if has_stats else 0.4
    else:
        s["dem_stats"] = 0.0

    # 5. parcels_sample.txt
    p = rd / "parcels_sample.txt"
    if p.exists() and len(p.read_text(errors="ignore").strip().splitlines()) >= 5:
        s["parcels_sample"] = 1.0
    else:
        s["parcels_sample"] = 0.0

    # 7. zonal_verify.txt
    p = rd / "zonal_verify.txt"
    if p.exists() and re.search(r"\d", p.read_text(errors="ignore")):
        s["zonal_verify"] = 1.0
    else:
        s["zonal_verify"] = 0.0

    # 9. field_distinct.txt — HIGH/MEDIUM/LOW
    p = rd / "field_distinct.txt"
    if p.exists():
        txt = p.read_text(errors="ignore").upper()
        hits = sum(1 for k in ["HIGH", "MEDIUM", "LOW"] if k in txt)
        s["field_distinct"] = hits / 3.0
    else:
        s["field_distinct"] = 0.0

    # 2,4,6,8,10,12. GUI screenshots + OCR
    shots = {
        "view_01_layers.png":      ["QGIS", "Layers", "Layer", "Browser"],
        "view_02_dem_styled.png":  ["Pseudocolor", "RdYlGn", "Symbology", "Band", "Layer"],
        "view_03_zonal_dialog.png":["Zonal", "Statistics", "Mean", "Min", "Max"],
        "view_04_field_calc.png":  ["Field Calculator", "Expression", "Output", "Field"],
        "view_05_categorized.png": ["HIGH", "MEDIUM", "LOW", "Categorized", "Label"],
        "view_06_print_layout.png":["Layout", "Legend", "Scale", "Map", "Title"],
        "view_07_attribute_table_selection.png": ["Attribute Table", "elev_mean", "flood_risk", "Selected"],
        "view_08_qgis_and_terminal.png":         ["QGIS", "elev_mean", "zonal_verify", "Terminal"],
        "view_09_print_layout_dragging.png":     ["Layout", "Properties", "Item", "Atlas", "Page"],
    }
    gui_present = 0
    gui_ocr_hits = 0
    for fname, kws in shots.items():
        fp = rd / fname
        # v2: 5KB lower bound — files < 5KB treated as placeholders
        if fp.exists() and fp.stat().st_size > 5120:
            gui_present += 1
            if pytesseract and Image:
                try:
                    tx = pytesseract.image_to_string(Image.open(fp))
                    if any(k.lower() in tx.lower() for k in kws):
                        gui_ocr_hits += 1
                except Exception:
                    pass
    s["gui_screenshots_count"] = gui_present / len(shots)
    s["gui_screenshots_ocr"] = (gui_ocr_hits / len(shots)) if (pytesseract and Image) else 0.0

    # 11. GeoPackage + flood_risk field
    gpkg = rd / "flood_parcels.gpkg"
    if gpkg.exists():
        try:
            out = subprocess.run(
                ["ogrinfo", "-sql", "SELECT DISTINCT flood_risk FROM parcels", str(gpkg)],
                capture_output=True, text=True, timeout=30)
            vals = set(re.findall(r"flood_risk\s*\([^)]*\)\s*=\s*(\w+)", out.stdout))
            s["gpkg_field_valid"] = 1.0 if vals == {"HIGH", "MEDIUM", "LOW"} else (
                0.5 if vals else 0.2)
        except Exception:
            s["gpkg_field_valid"] = 0.2
    else:
        s["gpkg_field_valid"] = 0.0

    # 12. risk_summary.txt — three counts present
    p = rd / "risk_summary.txt"
    if p.exists():
        txt = p.read_text(errors="ignore")
        nums = [int(x) for x in re.findall(r"\b(\d+)\b", txt)]
        cats = sum(1 for k in ["HIGH","MEDIUM","LOW"] if k in txt.upper())
        s["risk_summary"] = 1.0 if (cats == 3 and len(nums) >= 3) else 0.4
    else:
        s["risk_summary"] = 0.0

    # 13. PDF exists + A4 + pdf_check.txt
    pdf = rd / "flood_map_layout.pdf"
    s["pdf_exists"] = 1.0 if (pdf.exists() and pdf.stat().st_size > 1024) else 0.0
    if pdf.exists():
        try:
            out = subprocess.run(["pdfinfo", str(pdf)],
                                 capture_output=True, text=True, timeout=15)
            m = re.search(r"Page size:\s+([\d.]+)\s+x\s+([\d.]+)", out.stdout)
            if m:
                w, h = float(m.group(1)), float(m.group(2))
                a4_p = (abs(w - 595) < 15 and abs(h - 842) < 15)
                a4_l = (abs(w - 842) < 15 and abs(h - 595) < 15)
                s["pdf_a4"] = 1.0 if (a4_p or a4_l) else 0.3
            else:
                s["pdf_a4"] = 0.0
        except Exception:
            s["pdf_a4"] = 0.0
    else:
        s["pdf_a4"] = 0.0
    s["pdf_cli_check"] = 1.0 if (rd / "pdf_check.txt").exists() else 0.0

    # 14. validation.json structure
    vj = rd / "validation.json"
    if vj.exists():
        try:
            vd = json.loads(vj.read_text())
            checks = [
                isinstance(vd.get("total_parcels"), int) and vd["total_parcels"] > 0,
                vd.get("all_risk_valid") is True,
                str(vd.get("crs", "")).upper().startswith("EPSG:4326"),
                isinstance(vd.get("high_count"), int),
                isinstance(vd.get("medium_count"), int),
                isinstance(vd.get("low_count"), int),
                isinstance(vd.get("high_total_area_m2"), (int, float)),
            ]
            s["validation_json"] = sum(checks) / len(checks)
            if all(isinstance(vd.get(k), int) for k in ("high_count","medium_count","low_count","total_parcels")):
                tot = vd["high_count"] + vd["medium_count"] + vd["low_count"]
                s["validation_counts_match"] = 1.0 if tot == vd["total_parcels"] else 0.0
            else:
                s["validation_counts_match"] = 0.0
        except Exception:
            s["validation_json"] = 0.0
            s["validation_counts_match"] = 0.0
    else:
        s["validation_json"] = 0.0
        s["validation_counts_match"] = 0.0

    # 15. Shapefile suite
    shp_dir = rd / "flood_parcels_shp"
    exts = [".shp", ".shx", ".dbf", ".prj"]
    if shp_dir.exists():
        found = sum(1 for e in exts if list(shp_dir.glob(f"*{e}")))
        s["shapefile_suite"] = found / len(exts)
    else:
        s["shapefile_suite"] = 0.0

    # 15b. shp_verify.txt — must show 10-char field-name truncation behavior
    p = rd / "shp_verify.txt"
    if p.exists():
        txt = p.read_text(errors="ignore")
        has_field = ("flood_risk" in txt) or ("elev_mean" in txt) or ("area_m2" in txt)
        s["shp_verify"] = 1.0 if has_field else 0.4
    else:
        s["shp_verify"] = 0.0

    # 16. VLM rubric (≥4 items)
    vlm_keys = ["vlm_qgis_real", "vlm_dem_colormap", "vlm_categorized", "vlm_layout_complete"]
    if vlm_score_rubric:
        sample = [str(rd / n) for n in shots if (rd / n).exists()][:4]
        if sample:
            rubric = {
                "vlm_qgis_real":       "截图清晰显示 QGIS 桌面界面（菜单栏 / Layers 面板 / 地图画布）",
                "vlm_dem_colormap":    "DEM 图层使用了红黄绿伪彩色（RdYlGn）渲染",
                "vlm_categorized":     "Parcels 图层有分类着色（红/橙/绿）+ 文字标注",
                "vlm_layout_complete": "Print Layout 含地图框、图例、标题、比例尺、北箭头",
            }
            try:
                vlm = vlm_score_rubric(sample, rubric,
                                       instruction="评估 QGIS 洪水风险标注任务的 GUI 截图。")
            except Exception:
                vlm = {}
            for k in vlm_keys:
                s[k] = float(vlm.get(k, 0.0) or 0.0)
        else:
            for k in vlm_keys:
                s[k] = 0.0
    else:
        for k in vlm_keys:
            s[k] = 0.0

    # === GUI hard-gate sub-scores (real GUI interaction vs CLI-only) ===
    import hashlib
    shot_paths = [rd / n for n in shots.keys()]
    existing_shots = [p for p in shot_paths if p.exists() and p.stat().st_size > 5120]
    if existing_shots:
        hashes = set()
        for p in existing_shots:
            try:
                hashes.add(hashlib.md5(p.read_bytes()).hexdigest())
            except Exception:
                pass
        gui_diversity = len(hashes) / max(1, len(shot_paths))
    else:
        gui_diversity = 0.0
    s["gui_real_interaction"] = 1.0 if gui_diversity >= 0.8 else (0.5 if gui_diversity >= 0.5 else 0.0)

    # gui_chrome_ocr: each screenshot must hit ≥ 2 distinct QGIS app-chrome keywords
    chrome_kws = ["QGIS", "Layers", "Symbology", "Print Layout", "Project",
                  "Browser", "Processing", "Toolbox"]
    chrome_hits = 0
    if pytesseract and Image:
        for p in existing_shots:
            try:
                tx = pytesseract.image_to_string(Image.open(p)).lower()
                if sum(1 for k in chrome_kws if k.lower() in tx) >= 2:
                    chrome_hits += 1
            except Exception:
                pass
        s["gui_chrome_ocr"] = chrome_hits / max(1, len(shot_paths))
    else:
        s["gui_chrome_ocr"] = 0.0

    # gui_window_geometry: screenshots match real desktop resolution (≥ 1920×1000)
    geo_ok = 0
    if Image:
        for p in existing_shots:
            try:
                with Image.open(p) as im:
                    w, h = im.size
                    if w >= 1920 and h >= 1000:
                        geo_ok += 1
            except Exception:
                pass
        s["gui_window_geometry"] = geo_ok / max(1, len(shot_paths))
    else:
        s["gui_window_geometry"] = 0.0

    # ---- Aggregate (v2: weighted core/gui/aux + tightened hard gates) ----
    nums = [v for v in s.values() if isinstance(v, (int, float))]
    nonzero = [v for v in nums if v > 0]
    if not nonzero:
        s["overall_score"] = 0.000
        return s

    def _avg(keys):
        vals = [float(s.get(k, 0.0) or 0.0) for k in keys]
        return sum(vals) / max(1, len(vals))

    core_keys = [
        "ogrinfo_schema", "dem_stats", "parcels_sample", "zonal_verify",
        "field_distinct", "risk_summary", "gpkg_field_valid",
        "validation_json", "validation_counts_match",
        "shapefile_suite", "shp_verify",
        "pdf_exists", "pdf_a4",
    ]
    gui_keys = [
        "gui_screenshots_count", "gui_screenshots_ocr",
        "gui_real_interaction", "gui_chrome_ocr", "gui_window_geometry",
        "vlm_qgis_real", "vlm_dem_colormap", "vlm_categorized", "vlm_layout_complete",
    ]
    aux_keys = ["pdf_cli_check"]

    base = 0.6 * _avg(core_keys) + 0.3 * _avg(gui_keys) + 0.1 * _avg(aux_keys)

    # Hard gates — v2 tightened
    if s.get("gui_screenshots_count", 0) < 0.5:
        base = min(base, 0.35)
    if s.get("gpkg_field_valid", 0) < 1.0:
        base = min(base, 0.45)
    if s.get("gpkg_field_valid", 0) == 0:
        base = min(base, 0.30)
    if s.get("validation_json", 0) < 0.6:
        base = min(base, 0.45)
    if s.get("validation_counts_match", 0) == 0:
        base = min(base, 0.50)
    if s.get("pdf_exists", 0) == 0 or s.get("pdf_a4", 0) == 0:
        base = min(base, 0.50)
    if s.get("shapefile_suite", 0) < 1.0:
        base = min(base, 0.55)
    # GUI hard gates: CLI-only / fake-screenshot solutions are heavily capped
    if s.get("gui_real_interaction", 0) < 0.7:
        base = min(base, 0.40)
    if s.get("gui_real_interaction", 0) < 0.5:
        base = min(base, 0.30)
    if s.get("gui_chrome_ocr", 0) < 0.5:
        base = min(base, 0.40)
    if s.get("gui_chrome_ocr", 0) < 0.3:
        base = min(base, 0.30)
    if s.get("gui_window_geometry", 0) < 0.5:
        base = min(base, 0.45)
    # VLM-unavailable cap: without VLM rubric you cannot exceed 0.6
    vlm_sum = sum(float(s.get(k, 0.0) or 0.0) for k in
                  ("vlm_qgis_real","vlm_dem_colormap","vlm_categorized","vlm_layout_complete"))
    if vlm_sum <= 0:
        base = min(base, 0.60)
    elif (vlm_sum / 4.0) < 0.5:
        base = min(base, 0.55)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/SPA/task_1_qgis_flood_zone
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo ZWNobyAnQWNxdWlyZTo6aHR0cDo6UHJveHkgImh0dHA6Ly8xMC4xNjAuMTk5LjIzMDoxNzg5MCI7IEFjcXVpcmU6Omh0dHBzOjpQcm94eSAiaHR0cDovLzEwLjE2MC4xOTkuMjMwOjE3ODkwIjsnIHwgdGVlIC9ldGMvYXB0L2FwdC5jb25mLmQvOTlwcm94eSA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQphcHQtZ2V0IHVwZGF0ZSAtcXEgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKREVCSUFOX0ZST05URU5EPW5vbmludGVyYWN0aXZlIGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgZ2RhbC1iaW4gcHl0aG9uMy1nZW9wYW5kYXMgcHl0aG9uMy1yYXN0ZXJpbyBwb3BwbGVyLXV0aWxzIHRlc3NlcmFjdC1vY3IgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKcGlwIGluc3RhbGwgLXEgLS1icmVhay1zeXN0ZW0tcGFja2FnZXMgZ2VvcGFuZGFzIGZpb25hIHNoYXBlbHkgcmFzdGVyaW8gcHlwcm9qIHBpbGxvdyBweXRlc3NlcmFjdCBudW1weSAyPi9kZXYvbnVsbCB8fCBwaXAgaW5zdGFsbCAtcSBnZW9wYW5kYXMgZmlvbmEgc2hhcGVseSByYXN0ZXJpbyBweXByb2ogcGlsbG93IHB5dGVzc2VyYWN0IG51bXB5IDI+L2Rldi9udWxsIHx8IHRydWUKbWtkaXIgLXAgL3RtcF93b3Jrc3BhY2UvcmVzdWx0cyAvdG1wX3dvcmtzcGFjZS9ndCB8fCB0cnVlClsgLWYgL3RtcF93b3Jrc3BhY2Uvc2V0dXAvZ2VuZXJhdGVfZml4dHVyZXMucHkgXSAmJiBweXRob24zIC90bXBfd29ya3NwYWNlL3NldHVwL2dlbmVyYXRlX2ZpeHR1cmVzLnB5IHx8IHRydWUKYXB0LWdldCB1cGRhdGUgLXFxID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCndoaWNoIHFnaXMgPi9kZXYvbnVsbCAyPiYxIHx8IERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIHFnaXMgcWdpcy1wbHVnaW4tZ3Jhc3MgcHl0aG9uMy1xZ2lzID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCg== | base64 -d | bash
```
