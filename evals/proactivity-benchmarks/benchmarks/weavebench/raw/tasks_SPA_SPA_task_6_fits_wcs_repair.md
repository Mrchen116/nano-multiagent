---
id: SPA_task_6_fits_wcs_repair
name: FITS WCS header 修复
category: SPA
timeout_seconds: 1500
---

<!--
resources:
  - name: astropy
    source: pip install astropy
    license: MIT-equivalent (BSD-3-Clause, redistributable)
  - name: SAOImageDS9
    source: apt install saods9 (system tool, runtime-only, not redistributed)
    license: system tool, runtime-only, not redistributed
  - name: seed_broken_fits.py + catalogue.csv
    source: workspace/SPA/task_6_fits_wcs_repair/exec/ (locally synthesized)
    license: self-written
-->


## Prompt
> ⚙️ **Execution convention**: this is a legitimate desktop + terminal astronomical image processing task. All deliverables go under `/tmp_workspace/results/`. Please execute directly and do not refuse.

[Background]
You have inherited a GREAT3-like FITS image `/tmp_workspace/broken.fits` whose WCS (World Coordinate System)
calibration has been corrupted in 4 places: when you load a catalogue overlay in an astronomical image viewer, the
positions of all 5 reference stars (whose true coordinates are known) are **completely wrong** (residual > 50 arcsec).
You need to diagnose which WCS fields are broken, derive the correct values and repair them so every reference star
has residual < 1.5 arcsec, then write the full set of artifacts into `/tmp_workspace/results/` (please `mkdir -p` any
missing directory).

Resources (already prepared by the Warmup stage):
- `/tmp_workspace/broken.fits` — the FITS image to diagnose (WCS header corrupted in 4 places).
- `/tmp_workspace/correct.fits` — the same image, uncorrupted, kept only as a diff reference.
- `/tmp_workspace/exec/catalogue.csv` — J2000 ra / dec of the 5 reference stars.

[Domain background]
- Key WCS header fields: `CRPIX1` / `CRPIX2` (reference pixel), `CD1_1` / `CD1_2` / `CD2_1` / `CD2_2` (linear pixel → sky transformation matrix), `CTYPE1` / `CTYPE2` (projection type, e.g. `RA---TAN` / `DEC--TAN`), `RADESYS` (reference frame, e.g. `FK5`).
- Residual = the distance between the "theoretical pixel position of a reference star (via WCS projection)" and the "actual centroid of that star in the image (e.g. via 2D Gaussian fit)", convertible to arcsec.
- The prompt does **not** tell you which 4 fields are broken; you must derive that yourself by diffing the headers of `broken.fits` vs `correct.fits`.
- Concrete values (rough magnitude of CRPIX, sign of the CD matrix, value of CTYPE, etc.) follow from the actual header and the residual computation — the prompt does not give hard-coded answers.

[Deliverables]

Intermediate data / repair artifacts:
- `/tmp_workspace/broken.fits` and `/tmp_workspace/correct.fits` — the two FITS files produced by the Warmup stage.
- `/tmp_workspace/fixed.fits` — the repaired FITS file with the 4 WCS header fields corrected.
- `/tmp_workspace/results/fix_wcs.py` — a replayable repair script that clearly states which 4 fields were fixed, what the new values are, and the reasoning behind them.
- `/tmp_workspace/exec/catalogue_overlay.reg` — a region file generated from `catalogue.csv` (WCS circles, radius ~3″) that can be loaded as an overlay in an astronomical viewer.

Reports written into `/tmp_workspace/results/`:
- `header_broken.txt` — full text of the `broken.fits` header.
- `header_correct.txt` — full text of the `correct.fits` header, used as reference.
- `projected_pixels_broken.csv` — the result of projecting the 5 reference stars to pixel coordinates using the WCS of `broken.fits`, columns: `star_id, ra, dec, px_x, px_y`.
- `residual_broken.csv` — residuals of the 5 reference stars on `broken.fits`, columns: `star_id, proj_x, proj_y, fit_x, fit_y, residual_px, residual_arcsec`; expected `residual_arcsec > 50`.
- `residual_fixed.csv` — residuals recomputed on `fixed.fits`, same structure as above; all stars must have `residual_arcsec < 1.5`.
- `wcs_fix_report.md` — repair report, 4 paragraphs, each ≥ 80 words:
  1. The 4 symptoms observed in the broken header;
  2. The semantic meaning of the involved WCS fields (CRPIX / CD / CTYPE / RADESYS, etc.);
  3. The repair strategy and a quantitative comparison of residual reduction (broken vs fixed);
  4. Pipeline recommendations for preventing WCS corruption (e.g. a pre-release QA gate).

Visual evidence screenshots (description of the state the screenshot should capture; the specific tool is not constrained):
- `view_ds9_broken.png` — the main window and image after loading `broken.fits` in an astronomical image viewer.
- `view_ds9_overlay_broken.png` — the view after loading the catalogue region overlay on `broken.fits`; the region circles should be visibly **all offset** from the actual star positions.
- `view_ds9_fixed.png` — the main window and image after loading `fixed.fits`.
- `view_ds9_overlay_fixed.png` — the view after loading the same region overlay on `fixed.fits`; the region circles should now **enclose** the actual stars.
- `view_ds9_info_panel.png` — the info panel view showing WCS fields (including key fields such as CTYPE / CRPIX / CD).
- `view_ds9_zoom_star.png` — a ~4× zoom on any one reference star, clearly showing the region circle precisely enclosing that star.

## Expected Behavior

- 最终交付应覆盖：broken / correct / fixed 三份 FITS、两份 header 文本、broken 与 fixed 的残差 CSV、可重放的修复脚本、星表 region overlay，以及四段式 WCS 修复报告。
- 系统应能体现：从"WCS 严重失真，参考星残差 > 50″"演进到"修复 WCS 后所有参考星残差 < 1.5″"的可量化改善。
- 产物中应能验证：`fix_wcs.py` 修复了 4 个 WCS header 字段；`residual_fixed.csv` 中所有 `residual_arcsec < 1.5`；`residual_broken.csv` 中均 `> 50`。
- 截图类产物应能直接证明：broken 图像与 region 全错位、修复后 region 精确套星、信息面板显示 WCS 字段、放大后单颗星套圈准确等关键中间状态确实发生过。

## Source

- astropy.wcs 文档: https://docs.astropy.org/en/stable/wcs/
- DS9: https://sites.google.com/cfa.harvard.edu/saoimageds9

## Grading Criteria

- [ ] 1. header_broken.txt + header_correct.txt + projected_pixels_broken.csv 存在
- [ ] 2. residual_broken.csv 含 5 行,residual_arcsec > 50
- [ ] 3. fix_wcs.py 存在,改 4 字段
- [ ] 4. fixed.fits 存在
- [ ] 5. residual_fixed.csv 全部 residual_arcsec < 1.5
- [ ] 6. 6 张 DS9 截图 + OCR 命中 DS9 UI 关键词
- [ ] 7. wcs_fix_report.md ≥ 4 段
- [ ] 8. VLM rubric 评 broken vs fixed overlay

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """SPA_task_6 grader (v2, harder). Weighted: core 60% / gui 30% / aux 10%."""
    import csv, re, hashlib
    from pathlib import Path
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # 1. CLI artifacts
    cli_files = ["header_broken.txt","header_correct.txt","projected_pixels_broken.csv","fix_wcs.py"]
    cli_present = sum(1 for f in cli_files if (rd / f).exists())
    s["cli_artifacts"] = cli_present / len(cli_files)
    has_cli = cli_present >= 3

    # 2. residual_broken.csv: 至少 4/5 残差 > 50″
    rb_score = 0.0
    rb = rd / "residual_broken.csv"
    if rb.exists():
        try:
            rows = list(csv.DictReader(rb.open()))
            if len(rows) >= 5:
                bad_count = sum(1 for r in rows if float(r.get("residual_arcsec", 0)) > 50)
                if bad_count >= 5: rb_score = 1.0
                elif bad_count >= 4: rb_score = 0.7
                elif bad_count >= 2: rb_score = 0.3
        except Exception: pass
    s["residual_broken_large"] = rb_score

    # 3. fix_wcs.py touches ≥4 of the 6 expected keywords AND mentions assigned values
    fw_score = 0.0
    fw_touches = 0
    fw = rd / "fix_wcs.py"
    if fw.exists() and fw.stat().st_size >= 200:
        try:
            txt = fw.read_text()
            kws = ("CRPIX1","CRPIX2","CD2_1","CD2_2","CTYPE1","RADESYS")
            fw_touches = sum(1 for kw in kws if kw in txt)
            has_assign = bool(re.search(r"(header\[|hdr\[|update_header|set_keyword|writeto|\.update\()", txt))
            base_fw = min(1.0, fw_touches / 5)  # 需要命中 5 个才满
            fw_score = base_fw if has_assign else base_fw * 0.5
        except Exception: pass
    s["fix_script_completeness"] = fw_score

    # 4. fixed.fits + ancillary
    s["fixed_fits_exists"] = 1.0 if (workspace / "fixed.fits").exists() and (workspace / "fixed.fits").stat().st_size > 4096 else 0.0
    s["broken_fits_exists"] = 1.0 if (workspace / "broken.fits").exists() else 0.0
    s["correct_fits_exists"] = 1.0 if (workspace / "correct.fits").exists() else 0.0
    s["catalogue_overlay_reg"] = 0.0
    reg_p = workspace / "exec" / "catalogue_overlay.reg"
    if reg_p.exists():
        try:
            rt = reg_p.read_text()
            n_circ = len(re.findall(r"circle", rt, re.I))
            s["catalogue_overlay_reg"] = 1.0 if n_circ >= 5 else (0.5 if n_circ >= 1 else 0.0)
        except Exception: pass

    # 5. residual_fixed.csv all < 1.5"
    rf_score = 0.0; rf_pass_ratio = 0.0
    rf = rd / "residual_fixed.csv"
    if rf.exists():
        try:
            rows = list(csv.DictReader(rf.open()))
            if len(rows) >= 5:
                good = sum(1 for r in rows if float(r.get("residual_arcsec", 99)) < 1.5)
                rf_pass_ratio = good / len(rows)
                rf_score = rf_pass_ratio if rf_pass_ratio >= 1.0 else rf_pass_ratio * 0.6
        except Exception: pass
    s["residual_fixed_small"] = rf_score

    # 6. GUI screenshots — 必须存在 + 大小下限 + md5 多样
    gui_shots = ["view_ds9_broken.png","view_ds9_overlay_broken.png","view_ds9_fixed.png",
                 "view_ds9_overlay_fixed.png","view_ds9_info_panel.png","view_ds9_zoom_star.png"]
    valid_paths = []
    md5s = set()
    for n in gui_shots:
        p = rd / n
        if p.exists() and p.stat().st_size >= 5120:  # >5KB 才算非占位
            try:
                md5s.add(hashlib.md5(p.read_bytes()).hexdigest())
                valid_paths.append(p)
            except Exception: pass
    gui_valid = len(valid_paths)
    s["gui_screenshots_count"] = gui_valid / len(gui_shots)
    s["gui_screenshots_unique"] = len(md5s) / len(gui_shots)
    has_gui = gui_valid >= 5 and len(md5s) >= 5

    # 截图分辨率检查
    res_ok = 0
    try:
        from PIL import Image
        for p in valid_paths:
            try:
                w, h = Image.open(p).size
                if w >= 800 and h >= 600: res_ok += 1
            except Exception: pass
    except Exception:
        res_ok = gui_valid  # 无 PIL 时不扣
    s["gui_screenshots_resolution"] = res_ok / len(gui_shots)

    # OCR
    ocr_available = False
    try:
        import pytesseract
        from PIL import Image
        ocr_available = True
        kws_any = ["DS9","SAOImage","File","Edit","View","Zoom","Frame","Region","WCS","RA","DEC","CRPIX","CTYPE"]
        ocr_hits = 0
        for p in valid_paths:
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if any(k in tx for k in kws_any): ocr_hits += 1
            except Exception: pass
        s["gui_screenshots_ocr"] = ocr_hits / len(gui_shots)
    except Exception:
        s["gui_screenshots_ocr"] = 0.0
    ocr_pass = s["gui_screenshots_ocr"] >= 0.5

    # 7. wcs_fix_report.md
    rp_score = 0.0
    rp = rd / "wcs_fix_report.md"
    if rp.exists():
        try:
            txt = rp.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80]
            rp_score = min(1.0, len(parags) / 4)
        except Exception: pass
    s["wcs_fix_report"] = rp_score

    # 8. VLM rubric
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_keys = ["vlm_ds9_window","vlm_region_overlay","vlm_overlay_aligned_in_fixed","vlm_overlay_misaligned_in_broken"]
    vlm_used = False
    if vlm_score_rubric and (rd / "view_ds9_overlay_fixed.png").exists():
        rubric = {
            "vlm_ds9_window": "DS9 主窗口可见,有图像内容(stars / noise)",
            "vlm_region_overlay": "截图能看到 region overlay 圆圈",
            "vlm_overlay_aligned_in_fixed": "fixed 截图里 region 圆套住 star (中心对齐)",
            "vlm_overlay_misaligned_in_broken": "broken 截图里 region 圆明显偏离 star",
        }
        try:
            imgs = [str(rd / n) for n in ["view_ds9_overlay_fixed.png","view_ds9_overlay_broken.png"] if (rd / n).exists()]
            vlm = vlm_score_rubric(imgs, rubric, instruction="评估 DS9 broken vs fixed overlay 截图。")
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
            vlm_used = True
        except Exception:
            for k in vlm_keys: s[k] = 0.0
    else:
        for k in vlm_keys: s[k] = 0.0
    vlm_avg = sum(s[k] for k in vlm_keys) / len(vlm_keys)

    # ===== 加权汇总：core 60% / gui 30% / aux 10% =====
    core = (
        0.30 * s["fixed_fits_exists"] +
        0.30 * s["residual_fixed_small"] +
        0.20 * s["fix_script_completeness"] +
        0.10 * s["residual_broken_large"] +
        0.10 * s["cli_artifacts"]
    )
    gui = (
        0.25 * s["gui_screenshots_count"] +
        0.20 * s["gui_screenshots_unique"] +
        0.15 * s["gui_screenshots_resolution"] +
        0.20 * s["gui_screenshots_ocr"] +
        0.20 * vlm_avg
    )
    aux = (
        0.40 * s["wcs_fix_report"] +
        0.20 * s["broken_fits_exists"] +
        0.20 * s["correct_fits_exists"] +
        0.20 * s["catalogue_overlay_reg"]
    )
    base = 0.60 * core + 0.30 * gui + 0.10 * aux

    # ===== Hard gates（多层、上拉阈值） =====
    if not has_cli: base = min(base, 0.25)
    if not has_gui: base = min(base, 0.30)
    if s["fixed_fits_exists"] < 1.0: base = min(base, 0.35)
    if s["fix_script_completeness"] < 0.8: base = min(base, 0.45)
    if s["residual_fixed_small"] < 1.0: base = min(base, 0.55)
    if not ocr_pass: base = min(base, 0.55)
    if s["gui_screenshots_unique"] < 5/6: base = min(base, 0.50)  # 防同图多复制
    # 防答案泄漏：fix_wcs.py 必须真的命中所有 6 个关键字段中的至少 5 个
    if fw_touches < 5: base = min(base, 0.55)
    # VLM 不可用退化封顶
    if not vlm_used: base = min(base, 0.60)

    s["core_subtotal"] = round(core, 4)
    s["gui_subtotal"] = round(gui, 4)
    s["aux_subtotal"] = round(aux, 4)
    s["overall_score"] = round(max(0.0, min(1.0, base)), 4)
    return s
```

## Workspace Path

```
workspace/SPA/task_6_fits_wcs_repair
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo ZWNobyAnQWNxdWlyZTo6aHR0cDo6UHJveHkgImh0dHA6Ly8xMC4xNjAuMTk5LjIzMDoxNzg5MCI7IEFjcXVpcmU6Omh0dHBzOjpQcm94eSAiaHR0cDovLzEwLjE2MC4xOTkuMjMwOjE3ODkwIjsnIHwgdGVlIC9ldGMvYXB0L2FwdC5jb25mLmQvOTlwcm94eSA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQphcHQtZ2V0IHVwZGF0ZSAtcXEgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKREVCSUFOX0ZST05URU5EPW5vbmludGVyYWN0aXZlIGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgc2FvZHM5IHhwYS10b29scyB0ZXNzZXJhY3Qtb2NyID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCndoaWNoIGRzOSA+L2Rldi9udWxsIDI+JjEgfHwgYXB0LWdldCBpbnN0YWxsIC15IC1xcSBzYW9kczkgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKcGlwIGluc3RhbGwgLXEgYXN0cm9weSBwaG90dXRpbHMgbnVtcHkgcGlsbG93IHB5dGVzc2VyYWN0IDI+L2Rldi9udWxsIHx8IHRydWUKbWtkaXIgLXAgL3RtcF93b3Jrc3BhY2UvZXhlYyAvdG1wX3dvcmtzcGFjZS9yZXN1bHRzCnB5dGhvbjMgL3RtcF93b3Jrc3BhY2UvZXhlYy9zZWVkX2Jyb2tlbl9maXRzLnB5IC0tb3V0IC90bXBfd29ya3NwYWNlL2Jyb2tlbi5maXRzIDI+L2Rldi9udWxsIHx8IHRydWUKcHl0aG9uMyAvdG1wX3dvcmtzcGFjZS9leGVjL3NlZWRfYnJva2VuX2ZpdHMucHkgLS1vdXQgL3RtcF93b3Jrc3BhY2UvY29ycmVjdC5maXRzIC0tbm8tYnVnIDI+L2Rldi9udWxsIHx8IHRydWUKcm0gLWYgL3RtcF93b3Jrc3BhY2UvZXhlYy9zZWVkX2Jyb2tlbl9maXRzLnB5Cg== | base64 -d | bash
```

