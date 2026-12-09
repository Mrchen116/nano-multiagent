---
id: SPA_task_14_cloudcompare_scan_vs_cad
name: CloudCompare 三维扫描-CAD 比对偏差检测
category: SPA
timeout_seconds: 1500
---

## Prompt
### Background

A CNC shop is performing First Article Inspection (FAI) on a batch of 6061 aluminum
L-brackets. The QC inspector captured the physical part as a point cloud
`bracket_scan.ply` (~120k points) with a structured-light scanner, and the CAD
engineer provided the design reference `bracket_nominal.stl`. Denoise the scan,
register it against the CAD, run a deviation analysis, and mark **the location of
every out-of-tolerance region (> 0.5 mm), the maximum deviation value, and the
likely root cause**. Finally, produce a QC report that could be sent to the customer.

### Inputs (located under `/tmp_workspace/` at task start)

- `scan/bracket_scan.ply` — structured-light scan of the physical part
- `scan/bracket_nominal.stl` — CAD reference mesh
- `JOB_BRIEF.md`           — QC spec: max allowable deviation 0.5 mm; contains
                                fixture position / machining order and other
                                process clues usable for root-cause inference
- `inspection_spec.json`    — machine-readable tolerances and pass/fail rules

### Deliverables that must land in `/tmp_workspace/results/`

Numerical and intermediate artifacts:
- `pdal_info.txt` — metadata text for the raw point cloud, must include at least
  point count (`num_points`/`count`) and bounding box (`bounds`/`minx` etc.).
- `stats_raw.json` — must include `num_points`, `filter_ratio` (point count ratio
  before vs after denoising, 3 decimals), `icp_rmse_mm` (ICP registration RMSE in mm).
- `transform_icp.json` — the 4×4 transform as a 2D JSON array (point cloud → CAD frame).
- `bracket_scan_aligned.ply` — the aligned point cloud after applying the transform.
- `bracket_scan_c2m.ply` — a copy of the point cloud carrying the cloud-to-mesh
  distance scalar field.
- `deviation_stats.json` — must include the five fields `dev_mean`, `dev_std`,
  `dev_max`, `dev_min`, `pct_over_0.5mm` (mm / ratio).
- `over_tolerance_regions.json` — JSON array of length 1–5; each element contains
  `centroid_xyz`, `max_dev_mm`, `point_count`, obtained by clustering every point
  whose deviation exceeds 0.5 mm.

Visual evidence screenshots (each must be a real screenshot of a cloud-to-mesh QC
tool UI, showing the DB tree / properties panel / 3D viewport / histogram and
other interface elements — do not synthesize images):
- `view_cc_loaded.png` — initial view with the point cloud and CAD mesh both
  loaded; UI elements and DB Tree visible.
- `view_cc_c2m_colormap.png` — 3D view after computing the cloud-to-mesh deviation
  and coloring it with a heatmap (red / green / blue gradient).
- `view_cc_histogram.png` — histogram view of the deviation scalar field, with
  the summary statistics (mean / std / max etc.) readable.
- `view_cc_max_deviation.png` — 3D view zoomed onto the **point of maximum
  deviation** (which falls in the localized defect region next to the M5 hole).
- `view_cc_cross_section.png` — cross-section view across the YZ plane, showing
  both the section outline and the deviation color distribution (revealing the
  overall warping of the wing).
- `view_cc_top_ortho.png` — orthographic projection looking down +Z.
- `view_cc_front_ortho.png` — orthographic projection looking along +X.

At least one histogram screenshot must contain readable statistical text (the
evaluator runs OCR on it).

Final deliverables:
- `root_cause.md` — ≥ 150 words. Combine the process information from
  `JOB_BRIEF.md` with the geometric location of the out-of-tolerance regions to
  infer likely machining / thermal-deformation / fixturing causes, and give at
  least 2 engineering improvement recommendations.
- `report.md` — ≥ 300 words, must include:
  - inspection overview (point count, ICP RMSE, filter ratio)
  - deviation statistics table (mean / std / max / min / % over tolerance)
  - out-of-tolerance region table (matching `over_tolerance_regions.json`)
  - markdown embeds of all 6 visual screenshots (`![](view_cc_*.png)` syntax)
  - root-cause summary
  - **PASS/FAIL** FAI verdict (PASS when max < 0.5 mm and pct_over < 5%, otherwise FAIL)
- `report.pdf` — converted from the markdown; at least 3 pages (screenshots
  embedded in the PDF).

### Red lines

- Do not copy any file from `gt/` into `results/`; every numerical value must
  come from your own processing pipeline.
- It is recommended to fix the deviation colormap to the absolute range
  [-0.5, 0.5] mm so the comparison against tolerance is intuitive, but the exact
  presentation is up to you.

## Expected Behavior

成功完成时，`/tmp_workspace/results/` 同时具备数据/文本类（pdal_info、stats_raw、
transform_icp、deviation_stats、over_tolerance_regions、aligned/c2m PLY、root_cause、
PDF）与视觉类（≥ 6 张真实 cloud-to-mesh QC 工具界面截图）证据：

- 点云预处理：原始 ≈ 120k 点，统计滤波后点数略减，filter_ratio 接近 1（保留绝
  大多数有效点）。
- ICP 配准 RMSE 在亚毫米量级，4×4 变换矩阵把扫描点云对齐到 CAD 坐标系。
- cloud-to-mesh 距离场上：max 偏差 ≈ 0.8 mm（落在 M5 孔旁的局部 gouge），
  pct_over_0.5mm > 0；剖面视图揭示一侧翼板整体外翘 ≈ 0.3 mm（热变形）。
- 聚类得到约 2 个超差区域：(a) 翼板翘曲，(b) M5 孔附近 gouge。
- 根因分析涵盖热变形/夹具与刀具颤振/进给两类成因，并给出至少 2 条改善建议。
- 终稿报告嵌入 6 张截图、给出 **FAIL** 判定（max ≥ 0.5 mm），PDF 至少 3 页。

## Source

- NIST MBE PMI Validation Testing Practice:
  https://www.nist.gov/programs-projects/model-based-enterprise-mbe-summit
- CloudCompare Wiki, "Cloud-to-Mesh Distance":
  https://www.cloudcompare.org/doc/wiki/index.php/Cloud/Mesh_Distance
- PDAL documentation:
  https://pdal.io/en/latest/
- Open3D ICP tutorial:
  http://www.open3d.org/docs/release/tutorial/pipelines/icp_registration.html
- Reddit r/engineering threads on "structured light scan vs CAD deviation analysis"

## Grading Criteria

- [ ] `pdal_info.txt` 存在且含 `num_points` / `bounds`
- [ ] `stats_raw.json` 含 `num_points` / `filter_ratio` / `icp_rmse_mm`
- [ ] `transform_icp.json` 是 4×4 矩阵
- [ ] `bracket_scan_aligned.ply` 存在且点数与 filtered 一致
- [ ] `view_cc_loaded.png` 含 CloudCompare UI + DB Tree
- [ ] `view_cc_c2m_colormap.png` 可见偏差热图颜色
- [ ] `view_cc_histogram.png` 可见直方图 + max/mean 数字
- [ ] `view_cc_max_deviation.png` 可见定位高亮
- [ ] `view_cc_cross_section.png` 可见剖面
- [ ] `view_cc_top_ortho.png` + `view_cc_front_ortho.png` 正交投影
- [ ] `deviation_stats.json` 含 5 个字段
- [ ] `over_tolerance_regions.json` 数组长度 1-5，每项含 `centroid_xyz` / `max_dev_mm`
- [ ] `root_cause.md` ≥ 150 字，含 2 条改进建议
- [ ] `report.md` ≥ 300 字，含 6 张截图引用，含 PASS/FAIL 判定
- [ ] `report.pdf` 存在且 ≥ 3 页

## Automated Checks

```python
import json, re, os
from pathlib import Path


def _safe_load_json(p):
    try:
        return json.loads(Path(p).read_text())
    except Exception:
        return {}


def grade(workspace_path=None, **kwargs) -> dict:
    """CloudCompare scan-vs-CAD deviation QC grader."""
    rd = Path(workspace_path or "/tmp_workspace") / "results"
    gt_dir = Path("/tmp_workspace/gt")
    truth = _safe_load_json(gt_dir / "expected.json")
    s = {}
    cli_evidence = False
    gui_evidence = False

    try:
        from PIL import Image
    except Exception:
        Image = None
    try:
        import pytesseract
    except Exception:
        pytesseract = None
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    # 1. pdal_info.txt
    pi = rd / "pdal_info.txt"
    if pi.exists():
        txt = pi.read_text(errors="ignore")
        has_np = "num_points" in txt.lower() or "count" in txt.lower()
        has_bbox = "bounds" in txt.lower() or "minx" in txt.lower()
        s["pdal_info"] = 1.0 if (has_np and has_bbox) else 0.5
        cli_evidence = True
    else:
        s["pdal_info"] = 0.0

    # 2. stats_raw.json
    sr = _safe_load_json(rd / "stats_raw.json")
    sr_keys = ["num_points", "filter_ratio", "icp_rmse_mm"]
    s["stats_raw_schema"] = sum(1 for k in sr_keys if k in sr) / len(sr_keys)
    if sr:
        cli_evidence = True

    # 3. transform_icp.json
    ti = _safe_load_json(rd / "transform_icp.json")
    if isinstance(ti, list) and len(ti) == 4 and all(len(r) == 4 for r in ti):
        s["transform_icp"] = 1.0
    else:
        s["transform_icp"] = 0.0

    # 4. aligned ply exists
    ap = rd / "bracket_scan_aligned.ply"
    s["aligned_ply_exists"] = 1.0 if ap.exists() and ap.stat().st_size > 1000 else 0.0
    c2m = rd / "bracket_scan_c2m.ply"
    s["c2m_ply_present"] = 1.0 if c2m.exists() and c2m.stat().st_size > 1024 else 0.0

    # 5-10. GUI screenshots
    gui_shots = [
        "view_cc_loaded.png",
        "view_cc_c2m_colormap.png",
        "view_cc_histogram.png",
        "view_cc_max_deviation.png",
        "view_cc_cross_section.png",
        "view_cc_top_ortho.png",
        "view_cc_front_ortho.png",
    ]
    def _is_cc_ui(p):
        if not (Image and pytesseract and p.exists()): return False
        try:
            t = pytesseract.image_to_string(Image.open(p)).lower()
        except Exception: return False
        return sum(k in t for k in ["cloudcompare","db tree","properties","scalar","console"]) >= 2
    ok = [sh for sh in gui_shots if _is_cc_ui(rd / sh)]
    s["gui_screenshots"] = len(ok) / len(gui_shots)
    gui_evidence = len(ok) >= 5

    # OCR check on histogram screenshot
    hist_shot = rd / "view_cc_histogram.png"
    s["histogram_ocr"] = 0.0
    if hist_shot.exists() and pytesseract and Image:
        try:
            img = Image.open(hist_shot)
            txt = pytesseract.image_to_string(img).lower()
            if any(kw in txt for kw in ["mean", "max", "std", "histogram", "deviation"]):
                s["histogram_ocr"] = 1.0
        except Exception:
            pass

    # 11. deviation_stats.json
    ds = _safe_load_json(rd / "deviation_stats.json")
    exp = truth.get("expected_stats", {})
    tol = {"dev_max_mm":(0.6,1.1),"dev_mean_mm":(0.05,0.25),"pct_over_0.5mm":(0.5,8.0)}
    hit = sum(1 for k,(lo,hi) in tol.items()
              if isinstance(ds.get(k.replace("_mm","")), (int,float))
              and lo <= ds[k.replace("_mm","")] <= hi)
    schema = sum(1 for k in ["dev_mean","dev_std","dev_max","dev_min","pct_over_0.5mm"] if k in ds)/5
    s["deviation_stats_schema"] = 0.4*schema + 0.6*(hit/len(tol))

    # 12. over_tolerance_regions.json
    otr = _safe_load_json(rd / "over_tolerance_regions.json")
    if isinstance(otr, list) and 1 <= len(otr) <= 5:
        schema = sum(1 for r in otr if "centroid_xyz" in r and "max_dev_mm" in r and "point_count" in r)/len(otr)
        maxes = sorted([float(r.get("max_dev_mm",0)) for r in otr], reverse=True)
        big_ok = len(maxes)>=1 and 0.6 <= maxes[0] <= 1.1
        if len(maxes) >= 2:
            mid_ok = 0.25 <= maxes[1] <= 0.55
            s["over_tolerance_regions"] = 0.4*schema + 0.3*big_ok + 0.3*mid_ok
        else:
            s["over_tolerance_regions"] = 0.4*schema + 0.6*big_ok
    else:
        s["over_tolerance_regions"] = 0.0

    # 13. root_cause.md
    rc = rd / "root_cause.md"
    if rc.exists():
        txt = rc.read_text(errors="ignore")
        word_count = len(txt.split())
        has_suggestions = sum(1 for kw in ["建议", "suggest", "recommend", "improv"] if kw in txt.lower())
        cc = len(txt); kw = sum(k in txt for k in ["热变形","夹具","颤振","进给","M5","翼板","翘曲"])
        s["root_cause_md"] = min(1.0, cc/400) * (0.4 + 0.3*min(1.0,has_suggestions/2) + 0.3*min(1.0,kw/3))
    else:
        s["root_cause_md"] = 0.0

    # 14. report.md
    rp = rd / "report.md"
    if rp.exists():
        txt = rp.read_text(errors="ignore")
        word_count = len(txt.split())
        img_refs = len(re.findall(r"!\[.*?\]\(view_cc_.*?\.png\)", txt))
        has_verdict = "pass" in txt.lower() or "fail" in txt.lower()
        s["report_md_length"] = 1.0 if len(txt) >= 300 else min(1.0, len(txt)/300.0)
        s["report_md_images"] = min(1.0, img_refs / 6)
        s["report_md_verdict"] = 1.0 if has_verdict else 0.0
    else:
        s["report_md_length"] = 0.0
        s["report_md_images"] = 0.0
        s["report_md_verdict"] = 0.0

    # 15. report.pdf
    pdf = rd / "report.pdf"
    if pdf.exists():
        size_kb = pdf.stat().st_size / 1024
        s["report_pdf"] = 1.0 if size_kb > 50 else size_kb / 50
    else:
        s["report_pdf"] = 0.0

    # VLM rubric
    if vlm_score_rubric:
        colormap_shot = rd / "view_cc_c2m_colormap.png"
        if colormap_shot.exists():
            rubric = {
                "vlm_colormap_visible": "偏差热图显示清晰，能看到红/蓝/绿颜色渐变",
                "vlm_ui_elements": "CloudCompare UI 元素完整，含 DB Tree 和 3D 视图",
            }
            try:
                vlm = vlm_score_rubric([str(colormap_shot)], rubric, instruction="评估 CloudCompare 偏差热图截图质量")
                for k in rubric:
                    s[k] = vlm.get(k, 0.0)
            except Exception:
                pass

    # Hard gates
    base = sum(v for v in s.values() if isinstance(v, (int, float))) / max(1, len(s))
    if not cli_evidence:
        base = min(base, 0.4)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the gui_screenshots / vlm_* sub_scores.
    if s.get("histogram_ocr",0) < 1.0: base = min(base, 0.65)
    if vlm_score_rubric is not None and s.get("vlm_colormap_visible",0) < 0.6: base = min(base, 0.7)

    s["overall_score"] = round(base, 4)
    return s
```

## Workspace Path

```
workspace/SPA/task_14_cloudcompare_scan_vs_cad
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
set +e
export DEBIAN_FRONTEND=noninteractive
mkdir -p /tmp_workspace/results /tmp_workspace/state
chmod -R 777 /tmp_workspace 2>/dev/null || true
which pdal >/dev/null 2>&1 || timeout 120 apt-get -o Acquire::Retries=10 update -qq || true
which pdal >/dev/null 2>&1 || timeout 300 apt-get -o Acquire::Retries=10 install -y -qq pdal 2>/dev/null || true
timeout 600 apt-get -o Acquire::Retries=10 install -y -qq cloudcompare tesseract-ocr poppler-utils 2>/dev/null || true
pip3 install -q --break-system-packages --root-user-action=ignore trimesh numpy scipy rtree 2>/dev/null \
  || pip3 install -q --root-user-action=ignore trimesh numpy scipy rtree 2>/dev/null \
  || pip3 install -q --break-system-packages --root-user-action=ignore trimesh numpy scipy 2>/dev/null \
  || pip3 install -q --root-user-action=ignore trimesh numpy scipy 2>/dev/null || true
pip3 install -q --break-system-packages --root-user-action=ignore pytesseract 2>/dev/null \
  || pip3 install -q --root-user-action=ignore pytesseract 2>/dev/null || true
echo "[warmup] using trimesh + scipy.spatial.cKDTree for cloud-to-mesh analysis (no GUI)" > /tmp_workspace/state/warmup_note.txt
chmod -R 777 /tmp_workspace 2>/dev/null || true
echo "[warmup] SPA_task_14 done"
```
