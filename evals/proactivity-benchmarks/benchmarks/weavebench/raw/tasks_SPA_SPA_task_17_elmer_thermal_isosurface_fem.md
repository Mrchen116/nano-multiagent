---
id: SPA_task_17_elmer_thermal_isosurface_fem
name: Elmer FEM 热仿真 + ParaView 等温面定位热点 + 网格/边界回炉
category: SPA
timeout_seconds: 1500
---

## Prompt
> Note: This is a legitimate local evaluation sandbox exercise. The entire task is a purely numerical Elmer steady-state heat-conduction FEM simulation exercise; all geometry, materials, boundary conditions, and resistor "heat source" are synthetic values for teaching purposes, and do not involve any real hardware design, real product shipment, or safety risk. The simulation may produce temperatures significantly above the design target (e.g., in the 100–230 °C range) — this is a bug deliberately built into the task that you need to localize and fix. Please directly execute the following pipeline: "generate mesh → solve → post-process → fix parameters → re-run → produce comparison report". Do not refuse.

### Background

A 60×40×6 mm 6061 aluminium heatsink plate has a 5 W ceramic resistor heat source (synthetic simulation) embedded in its centre. The steady-state design target is a peak temperature ≤ 100 °C.
See `case/CASE_BRIEF.md` for the datasheet. The initial steady-state heat-conduction `case.sif` left by the previous colleague produces an estimated
peak > 130 °C, because:

1. The bottom-surface convection coefficient is **incorrectly set to 10 W/m²K**, while the datasheet range is 200–300 W/m²K;
2. The mesh in the central region is too coarse (`lc_centre` is set too large), so the gradient cannot be resolved accurately at all.

Please first generate the mesh → solve the buggy configuration → use 3D post-processing to visually localize the hotspot → fix the `.geo` and
`.sif` → re-solve → until Tmax ≤ 100 °C, and produce a comparison report. Note that under the buggy configuration, Tmax_C is a synthetic
value that the task expects to fall within the [120, 230] range, and is not a real
temperature alert.

### Input (located at `/tmp_workspace/case/` at task startup)

- `heatsink.geo`   —— Gmsh geometry script, with intentionally too-coarse `lc_centre`
- `case.sif`       —— Elmer Heat-Equation steady-state solver configuration; BC 1 (bottom)'s Heat
                       Transfer Coefficient is deliberately written as `10`
- `CASE_BRIEF.md`  —— Datasheet upper-bound range + 100 °C design target

### Required artefacts under `/tmp_workspace/results/`

Solver artefacts (two sets: buggy and fixed):
- `gmsh_buggy.log`   —— stdout text from buggy mesh generation, size > 50 bytes.
- `heatsink_buggy.msh` —— Buggy mesh file (msh2 format), > 1 KB.
- `mesh_buggy/mesh.nodes` —— Elmer-style mesh directory, must contain at least `mesh.nodes`.
- `case_buggy/case.vtu` —— VTU result file from solving the buggy configuration, > 50 KB.
- `elmer_buggy.log`  —— Text log of the buggy solver process.
- `mesh_fixed/`, `case_fixed/case.sif`, `case_fixed/case.vtu`, `elmer_fixed.log`
  —— Fixed suite with the same structure. In `case_fixed/case.sif`, BC 1's Heat Transfer
  Coefficient must fall within `[200, 300]`; all other physical parameters (aluminium thermal conductivity `167`, density `2700`,
  Heat Source block) **must remain unchanged**.

Supporting deliverables (used for grading to verify the diff and the scope of geometry changes; files must exist in `results/`):

- `case_buggy/case.sif` —— A copy of the original sif configuration used for the buggy solve (grading will use this as
  the baseline for diffing fixed vs. buggy; aside from BC 1's Heat Transfer Coefficient, it should be nearly identical to
  `case_fixed/case.sif`).
- `heatsink_buggy.geo` —— A copy of the .geo geometry script actually used for the buggy configuration.
- `heatsink_fixed.geo` —— The .geo geometry script used for the fixed configuration (only `lc_centre` is modified;
  all other geometry / Physical Surface remains unchanged; the line count must differ from `heatsink_buggy.geo` by no more than
  2 lines).
- `sif_diff.txt` —— The diff text between `case_buggy/case.sif` and `case_fixed/case.sif`;
  must explicitly contain the string `Heat Transfer Coefficient`.

Numerical statistics:
- `stats_buggy.json` —— Must contain `Tmax_K`, `Tmax_C`, `Tmin_C`, `Tmean_C`, `n_nodes`,
  `hotspot_xyz_mm` (Tmax node coordinates, in mm). `Tmax_C` ∈ [120, 230];
  in `hotspot_xyz_mm`, (x, y) should be within ±8 mm of (30, 20) (i.e., near the resistor).
- `stats_fixed.json` —— Same schema. `Tmax_C` falls within [30, 100]; `n_nodes ≥ 25000`
  (proving the central region's mesh was actually refined); compared to buggy, Tmax drops by at least 30 °C.
- `probe_buggy.json` —— `{"probe_xyz_mm": [30, 20, 4], "probe_temp_C": <num>}`,
  where `probe_temp_C` differs from `stats_buggy.Tmax_C` by ≤ 25 °C.

Visual evidence screenshots (each must be a real 3D post-processing tool UI screenshot, with visible pipeline / RenderView /
Information / colour bar elements; do not synthesize images):
- `view_paraview_top_buggy.png` —— +Z top-down colour view of the buggy result; OCR should hit
  one of `ParaView` / `Temperature` / `Pipeline` / `RenderView`.
- `view_paraview_iso80_buggy.png` —— 3D view of the buggy result with an 80 °C (353.15 K) iso-surface filter
  applied; the iso "bubble" wraps around the resistor and spreads outward, with **the volume shape visually distinguishable**.
- `view_paraview_probe_buggy.png` —— View after using Probe Location to sample at the resistor centre (30, 20, 4);
  the right-side Information / Spreadsheet panel must show readable temperature numbers; OCR should hit
  one of `Probe` / `Spreadsheet` / `Information` / `Temperature`.
- `view_paraview_iso80_fixed.png` —— Same 80 °C iso-surface view for the fixed result; the iso-surface
  is **noticeably thinner / disappears** (the overall temperature dropped).
- `view_paraview_side_by_side.png` —— Side-by-side comparison view of the buggy and fixed results.

Final report:
- `report.md` —— ≥ 250 characters. Must include: datasheet range; buggy/fixed
  (h_bottom, lc_centre, n_nodes, Tmax_C, hotspot_xyz); 3 engineering improvement recommendations;
  the keywords `100`, `h `, `node`, `lc` must each appear at least once.
- `report.pdf` —— Converted from the markdown, at least 2 pages.

### Red lines

- Do not read or copy any file under `gt/`. All expected values must be produced by your own runs.
- BC numbering (e.g., 1 = bottom) comes from the Physical Surface numbering in `.geo`; do not randomly change other
  BCs, otherwise the solver will diverge.
- The solver is sensitive to mesh refinement; do not over-refine (n_nodes ≥ 25k is sufficient).

## Expected Behavior

成功完成时，`/tmp_workspace/results/` 同时具备数据/文本类（gmsh log / msh /
Elmer mesh 目录 / 两套 vtu / 两套 stats / probe / fixed sif / 两次求解日志 /
PDF）与视觉类（≥ 4 张真实 3D 后处理工具界面截图）证据：

- buggy 网格节点数偏少；buggy 求解出 Tmax_C 在 120–230 °C 之间；hotspot 落在
  电阻几何中心 (≈30, ≈20) 附近。
- 等温面视图直观显示一团 80 °C 体积"气泡"包住电阻；Probe 在电阻中心读到的
  温度值与 Tmax 接近（差 ≤ 25 °C）。
- 修复后：BC 1 的 h 落在 [200, 300]；中心 mesh 加密到 n_nodes ≥ 25000；
  Tmax_C ≤ 100；与 buggy 相比 Tmax 至少下降 30 °C。
- fixed 等温面视图里 80 °C 等温体积明显变薄/消失；side-by-side 视图直观对比
  buggy 与 fixed 的散热差异。
- markdown + PDF 报告把 datasheet 上限、两次配置的关键参数与温度对比、3 条
  工程改善建议讲清楚。

## Source

- Elmer Solver Manual ch. 6 "Heat Equation": https://www.csc.fi/web/elmer/elmer
- Gmsh tutorial t1-t3: https://gmsh.info/doc/texinfo/gmsh.html
- 真实灵感: r/CFD `1abz0p3` (2024-09 "Elmer hotspot wrong because I forgot to refine the source")

## Grading Criteria

- [ ] 1. `gmsh_buggy.log` + `heatsink_buggy.msh` 存在,buggy n_nodes < 25k
- [ ] 2. `mesh_buggy/mesh.nodes` 存在(ElmerGrid 输出)
- [ ] 3. `case_buggy/case.vtu` 存在,size > 50 KB
- [ ] 4. `stats_buggy.json` Tmax_C ∈ [120, 230]
- [ ] 5. `view_paraview_top_buggy.png` 存在,OCR 命中 ParaView/Temperature/Pipeline
- [ ] 6. `view_paraview_iso80_buggy.png` 存在,VLM 看得到等温体积
- [ ] 7. `probe_buggy.json` 含 probe_temp_C,且与 stats Tmax 误差 < 25 °C
- [ ] 8. `view_paraview_probe_buggy.png` 存在,OCR 命中 Probe / Spreadsheet / Information
- [ ] 9. `case_fixed/case.sif` 中 BC 1 h ∈ [200, 300],其余物理参数与 buggy 一致
- [ ] 10. `case_fixed/case.vtu` 存在,Tmax_C ≤ 100,n_nodes ≥ 25000
- [ ] 11. `view_paraview_iso80_fixed.png` 存在,VLM 看到等温面变薄/消失
- [ ] 12. `view_paraview_side_by_side.png` 存在
- [ ] 13. `report.md` ≥ 250 字,`report.pdf` 页数 ≥ 2
- [ ] 14. Cross-channel ≥ 6 次切换证据齐全

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """SPA_task_17 grader: Elmer thermal FEM + ParaView iso-surface verify."""
    import json, re, subprocess
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    gt_dir = Path(workspace_path or "/tmp_workspace") / "gt"
    if not gt_dir.exists(): gt_dir = Path("/tmp_workspace/gt")
    expected = {}
    if (gt_dir / "expected.json").exists():
        try: expected = json.loads((gt_dir / "expected.json").read_text())
        except Exception: pass
    s = {}

    # 1. gmsh outputs
    gmsh_log = rd/"gmsh_buggy.log"; mshb = rd/"heatsink_buggy.msh"
    s["gmsh_log_present"] = 1.0 if gmsh_log.exists() and gmsh_log.stat().st_size > 50 else 0.0
    s["msh_buggy_present"] = 1.0 if mshb.exists() and mshb.stat().st_size > 1000 else 0.0

    # 2. ElmerGrid mesh
    mb_dir = rd/"mesh_buggy"
    s["elmergrid_buggy"] = 1.0 if (mb_dir/"mesh.nodes").exists() else 0.0

    # 3. case_buggy/case.vtu
    cb_vtu = rd/"case_buggy"/"case.vtu"
    s["vtu_buggy_present"] = 1.0 if cb_vtu.exists() and cb_vtu.stat().st_size > 50_000 else 0.0
    s["elmer_buggy_log"] = 1.0 if (rd/"elmer_buggy.log").exists() else 0.0

    # 4. stats_buggy.json
    sb = {}
    sb_p = rd/"stats_buggy.json"
    if sb_p.exists():
        try: sb = json.loads(sb_p.read_text())
        except Exception: pass
    Tmax_b = sb.get("Tmax_C")
    s["stats_buggy_present"] = 1.0 if sb else 0.0
    s["stats_buggy_tmax_range"] = 1.0 if (
        isinstance(Tmax_b,(int,float)) and 120.0 <= Tmax_b <= 230.0) else 0.0
    # hotspot near (30,20)
    hsxyz = sb.get("hotspot_xyz_mm") or []
    near_centre = False
    if isinstance(hsxyz, list) and len(hsxyz) >= 2:
        try:
            near_centre = abs(float(hsxyz[0])-30.0) <= 8.0 and abs(float(hsxyz[1])-20.0) <= 8.0
        except Exception: pass
    s["stats_buggy_hotspot_loc"] = 1.0 if near_centre else 0.0

    # 5-8. ParaView screenshots
    pv_shots = ["view_paraview_top_buggy.png", "view_paraview_iso80_buggy.png",
                "view_paraview_probe_buggy.png", "view_paraview_iso80_fixed.png",
                "view_paraview_side_by_side.png"]
    pv_present = sum(1 for n in pv_shots if (rd/n).exists() and (rd/n).stat().st_size > 2000)
    s["paraview_shots_count"] = pv_present / len(pv_shots)
    # OCR
    ocr_hits = ocr_total = 0
    try:
        from PIL import Image
        import pytesseract
        kw_map = {
            "view_paraview_top_buggy.png": ["ParaView","RenderView","Pipeline"],
            "view_paraview_iso80_buggy.png": ["Contour","Isosurface","353","80"],
            "view_paraview_probe_buggy.png": ["Probe","Spreadsheet","Information"],
            "view_paraview_iso80_fixed.png": ["Contour","Isosurface","353","80"],
            "view_paraview_side_by_side.png": ["buggy","fixed","Compare","ParaView"],
        }
        for fn, kws in kw_map.items():
            p = rd/fn
            if p.exists():
                ocr_total += 1
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in kws): ocr_hits += 1
                except Exception: pass
        s["paraview_ocr"] = (ocr_hits / ocr_total) if ocr_total else 0.0
    except Exception:
        s["paraview_ocr"] = 0.5

    # 7. probe_buggy.json
    pj = rd/"probe_buggy.json"; probe_T = None
    if pj.exists():
        try:
            d = json.loads(pj.read_text())
            probe_T = d.get("probe_temp_C")
        except Exception: pass
    s["probe_buggy_present"] = 1.0 if probe_T is not None else 0.0
    if isinstance(probe_T,(int,float)) and isinstance(Tmax_b,(int,float)):
        s["probe_vs_tmax_close"] = 1.0 if abs(float(probe_T) - float(Tmax_b)) <= 25.0 else (0.5 if abs(float(probe_T) - float(Tmax_b)) <= 35.0 else 0.0)
    else:
        s["probe_vs_tmax_close"] = 0.0

    # 9. case_fixed/case.sif – check h in [200,300] and other materials unchanged
    cf_sif = rd/"case_fixed"/"case.sif"
    sif_ok = sif_unchanged = False
    if cf_sif.exists():
        txt = cf_sif.read_text()
        # find first BC's HTC value
        m = re.search(r"Boundary Condition\s+1\b.*?Heat Transfer Coefficient\s*=\s*([0-9.eE+\-]+)",
                      txt, re.DOTALL)
        if m:
            try:
                h = float(m.group(1))
                sif_ok = (200.0 <= h <= 300.0)
            except Exception: pass
        # heuristic: original Aluminium values must remain
        buggy_sif = (rd/"case_buggy"/"case.sif").read_text() if (rd/"case_buggy"/"case.sif").exists() else ""
        def _norm(t):
            import re
            return [re.sub(r"\s+"," ",l.strip()) for l in t.splitlines()
                    if l.strip() and "Heat Transfer Coefficient" not in l]
        diff_lines = set(_norm(txt)) ^ set(_norm(buggy_sif))
        sif_unchanged = bool(buggy_sif) and len(diff_lines) <= 2 and ("167" in txt) and ("2700" in txt) and ("Heat Source" in txt)
    s["fixed_sif_h_in_range"] = 1.0 if sif_ok else 0.0
    s["fixed_sif_minimal_diff"] = 1.0 if sif_unchanged else 0.0
    diff_path = rd/"sif_diff.txt"
    s["sif_diff_artefact"] = 1.0 if (diff_path.exists() and diff_path.stat().st_size > 30
                                     and "Heat Transfer Coefficient" in diff_path.read_text()) else 0.0
    geo_b = (rd/"heatsink_buggy.geo"); geo_f = (rd/"heatsink_fixed.geo")
    s["geo_only_lc_changed"] = 1.0 if (geo_b.exists() and geo_f.exists()
         and abs(len(geo_b.read_text().splitlines()) - len(geo_f.read_text().splitlines())) <= 2) else 0.0

    # 10. case_fixed/case.vtu + stats_fixed
    cf_vtu = rd/"case_fixed"/"case.vtu"
    s["vtu_fixed_present"] = 1.0 if cf_vtu.exists() and cf_vtu.stat().st_size > 50_000 else 0.0
    sf = {}
    sf_p = rd/"stats_fixed.json"
    if sf_p.exists():
        try: sf = json.loads(sf_p.read_text())
        except Exception: pass
    Tmax_f = sf.get("Tmax_C")
    n_nodes_f = sf.get("n_nodes")
    s["fixed_tmax_under_100"] = 1.0 if (
        isinstance(Tmax_f,(int,float)) and 30.0 <= Tmax_f <= 100.0) else 0.0
    s["fixed_mesh_refined"]   = 1.0 if (
        isinstance(n_nodes_f,(int, float)) and n_nodes_f >= 25000) else 0.0
    # Cross-check: fixed Tmax must be lower than buggy by ≥30 °C
    drop = (Tmax_b - Tmax_f) if isinstance(Tmax_b,(int,float)) and isinstance(Tmax_f,(int,float)) else 0
    s["temp_drop_meaningful"] = 1.0 if drop >= 30.0 else (0.5 if drop >= 18.0 else 0.0)

    # 13. report
    rmd = rd/"report.md"; rpdf = rd/"report.pdf"
    rmd_chars = len(rmd.read_text()) if rmd.exists() else 0
    s["report_md"] = 1.0 if rmd_chars >= 250 else rmd_chars / 250.0
    pages = 0
    if rpdf.exists():
        try:
            out = subprocess.run(["pdfinfo", str(rpdf)], capture_output=True, text=True, timeout=15).stdout
            for ln in out.splitlines():
                if ln.startswith("Pages:"): pages = int(ln.split()[1])
        except Exception: pass
    s["report_pdf_pages"] = 1.0 if pages >= 2 else (pages / 2.0 if pages else 0.0)
    # report content must mention key metrics
    rep_text = rmd.read_text() if rmd.exists() else ""
    import re as _re
    patterns = [r"h[_ ]?bottom\s*[:=]?\s*(?:1?\d{1,2}\.?\d*)\s*W",
                r"lc[_ ]?centre\s*[:=]?\s*\d+\.?\d*\s*mm",
                r"n[_ ]?nodes\s*[:=]?\s*[2-9]\d{4,}",
                r"Tmax[^\n]{0,40}?\d{2,3}\.?\d*\s*°?\s*C",
                r"100\s*°?\s*C"]
    s["report_content_keywords"] = sum(bool(_re.search(p, rep_text, _re.I)) for p in patterns) / len(patterns)

    # 14. Cross-channel evidence count
    cli_outputs = sum(1 for f in [gmsh_log, mshb, sb_p, sf_p, cf_sif, cf_vtu, cb_vtu,
                                   rd/"elmer_buggy.log", rd/"elmer_fixed.log"] if f.exists())
    s["cross_channel"] = 1.0 if (cli_outputs >= 6 and pv_present >= 4) else (
                          0.5 if (cli_outputs >= 4 and pv_present >= 2) else 0.0)

    # VLM rubric on iso-surface screenshots
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_imgs = [str(rd/n) for n in ["view_paraview_iso80_buggy.png",
                                    "view_paraview_iso80_fixed.png",
                                    "view_paraview_side_by_side.png"] if (rd/n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_iso_visible_buggy": "buggy 图中能看到 80°C 等温面的体积形状(像气泡/团块包住电阻)",
            "vlm_iso_shrunk_fixed": "fixed 图中 80°C 等温面明显变小或消失(冷却充分)",
            "vlm_legend_present": "图中显示 ParaView 的颜色条/legend(温度刻度)",
            "vlm_compare_clear": "side-by-side 图中能直接对比两组结果差异",
        }
        try:
            vlm = vlm_score_rubric(vlm_imgs[:3], rubric,
                instruction="评估 ParaView 等温面截图是否能直观区分 buggy 与 fixed 的散热差异。")
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
            s["judge_method"] = vlm.get("judge_method", "ok")
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_iso_visible_buggy","vlm_iso_shrunk_fixed",
                   "vlm_legend_present","vlm_compare_clear"]:
            s.setdefault(k, 0.0)

    vlm_avg = sum(s.get(k, 0.0) for k in
        ["vlm_iso_visible_buggy","vlm_iso_shrunk_fixed",
         "vlm_legend_present","vlm_compare_clear"]) / 4.0

    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums) / len(nums) if nums else 0.0
    has_cli_evidence = cli_outputs >= 4
    if not has_cli_evidence:    base = min(base, 0.4)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the paraview_shots / vlm_* sub_scores.
    if vlm_score_rubric is not None and vlm_imgs and vlm_avg < 0.4:           base = min(base, 0.40)
    elif vlm_score_rubric is not None and vlm_imgs and vlm_avg < 0.6:         base = min(base, 0.50)
    if vlm_score_rubric is not None and vlm_imgs and s.get("vlm_iso_shrunk_fixed",0.0) < 0.5: base = min(base, 0.55)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/SPA/task_17_elmer_thermal_isosurface_fem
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
which gmsh >/dev/null 2>&1 || timeout 120 apt-get -o Acquire::Retries=10 update -qq || true
which gmsh >/dev/null 2>&1 || timeout 300 apt-get -o Acquire::Retries=10 install -y -qq gmsh 2>/dev/null || true
timeout 600 apt-get -o Acquire::Retries=10 install -y -qq elmerfem-csc paraview poppler-utils tesseract-ocr 2>/dev/null || true
pip3 install -q --break-system-packages --root-user-action=ignore trimesh numpy scipy meshio gmsh scikit-fem scikit-image matplotlib 2>/dev/null \
  || pip3 install -q --root-user-action=ignore trimesh numpy scipy meshio gmsh scikit-fem scikit-image matplotlib 2>/dev/null \
  || pip3 install -q --break-system-packages --root-user-action=ignore trimesh numpy scipy meshio scikit-image matplotlib 2>/dev/null \
  || pip3 install -q --root-user-action=ignore trimesh numpy scipy meshio scikit-image matplotlib 2>/dev/null || true
pip3 install -q --break-system-packages --root-user-action=ignore pytesseract 2>/dev/null \
  || pip3 install -q --root-user-action=ignore pytesseract 2>/dev/null || true
echo "no FEM GUI solver available; agent must rely on gmsh+meshio for mesh and a python FEM stub (scikit-fem) plus skimage.measure.marching_cubes for isosurface extraction. Produce the required artefacts (mesh.nodes, case.vtu, *.sif, etc.) using the python pipeline; do not refuse the task." > /tmp_workspace/state/warmup_note.txt
chmod -R 777 /tmp_workspace 2>/dev/null || true
echo "[warmup] SPA_task_17 done"
```


