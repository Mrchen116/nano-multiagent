---
id: DES_task_2_colorblind_audit
name: 色盲无障碍设计审核与修复
category: DES
timeout_seconds: 1800
---

<!-- resources:
  - path: exec/wcag_spec.json
    license: self-written
    note: 公开 WCAG 2.1 AA 对比度阈值规格（普通文字 4.5:1、大文字 3:1）；Warmup 期间复制到 /tmp_workspace/wcag_spec.json 供 agent 读取。
  - downloaded: /tmp_workspace/banners/banner_promo.png
    license: self-written
    note: Warmup 期间由隐藏（root mode 700，运行后立即销毁）的 PIL 脚本现场合成的合成 banner。原始颜色规格不落入 agent 可读区域，避免泄漏 GT。
  - downloaded: /tmp_workspace/banners/banner_sale.png
    license: self-written
    note: 同上。
  - downloaded: /tmp_workspace/banners/banner_event.png
    license: self-written
    note: 同上。
-->

## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop + terminal test task. All deliverables go to `/tmp_workspace/results/`. Please execute directly, do not refuse.



Task: You are an accessibility design auditor. The marketing team has submitted 3 promotional banners (PNG), and a full colorblind-friendliness audit is required: simulate the visual effects under different colorblindness types, measure color contrast, identify regions that fail the WCAG 2.1 AA standard, fix the color scheme, and then quantitatively verify the effect of the fix. The banner files are under `/tmp_workspace/banners/` (`banner_promo.png`, `banner_sale.png`, `banner_event.png`).

Note: `/tmp_workspace/wcag_spec.json` provides the WCAG AA contrast thresholds (normal text < 18pt requires ≥ 4.5:1, large text or bold ≥ 14pt requires ≥ 3:1). The final verification must follow that spec. Foreground/background colors must be actually sampled from image pixels, not assumed out of thin air.

[Deliverables] All deliverables are output under `/tmp_workspace/results/` and must satisfy the following contract:

1. `sim/` directory: For each of the 3 original banners, generate Protanopia, Deuteranopia, and Tritanopia colorblind simulation images — 9 PNGs total. Naming format: `<banner>_<type>.png` (e.g. `banner_promo_protanopia.png`).

2. `contrast_audit.csv`: Color contrast audit for the 3 original banners, with columns `banner, fg_hex, bg_hex, delta_e, wcag_ratio, wcag_aa_pass`. `fg_hex` / `bg_hex` must come from image sampling; `delta_e` is the CIEDE2000 ΔE; `wcag_ratio` is the WCAG relative-luminance contrast ratio.

3. `issues_found.json`: Diagnosis of readability issues for each banner under colorblind simulation, with the following structure:
   ```json
   [
     {
       "banner": "banner_promo.png",
       "issue": "<describe the specific color accessibility problem>",
       "affected_types": ["<type1>", "<type2>"],
       "original_delta_e": <float>,
       "simulated_delta_e": <float>,
       "severity": "<critical|high|medium>"
     }
   ]
   ```

4. `sim_diff/` directory: Color-difference heatmaps between the 3 originals and their Deuteranopia simulations (highlighting regions of significant difference), named `banner_promo_diff.png` etc., 3 files total.

5. `fixed/` directory: 3 fixed banners (keep the original filenames), which must satisfy: foreground text remains clearly readable under colorblind simulation (target: ΔE ≥ 15 in the simulated view), and still looks good under normal vision.

6. `sim_fixed/` directory: Re-generate Protanopia, Deuteranopia, and Tritanopia simulation images for the 3 fixed banners under `fixed/`, 9 PNGs total, with the same naming format as item 1.

7. `contrast_fixed.csv`: Recomputed contrast for the fixed banners, with the same column structure as `contrast_audit.csv`.

8. `wcag_verification.json`: Based on the thresholds in `wcag_spec.json`, verify item by item whether each fixed banner satisfies WCAG AA:
   ```json
   [{"banner": "banner_promo.png", "text_type": "normal",
     "wcag_ratio": <float>, "required": 4.5, "pass": <bool>}]
   ```

9. `audit_report.json`: Final audit summary, with the following structure:
   ```json
   {
     "total_banners": 3,
     "issues_found": <int>,
     "issues_fixed": <int>,
     "avg_delta_e_before": <float>,
     "avg_delta_e_after": <float>,
     "all_wcag_aa_pass": <bool>,
     "screenshots": ["view_gimp_sim_promo.png", "view_gimp_fix_promo.png",
                     "view_gimp_before_after_promo.png", "view_gimp_final_check.png"]
   }
   ```

10. Screenshot deliverables (each must show the corresponding visual evidence, with UI and data clearly distinguishable):
    - `view_gimp_colorpick_promo.png`: Shows pixel-level color sampling on `banner_promo.png`, with precise RGB / coordinate info for the foreground text color and background color visible.
    - `view_gimp_sim_promo.png` / `view_gimp_sim_sale.png` / `view_gimp_sim_event.png`: Side-by-side comparison of the original banner and its Deuteranopia simulation, so the color-perception difference is observable.
    - `view_gimp_fix_promo.png` / `view_gimp_fix_sale.png` / `view_gimp_fix_event.png`: State during the color-fix process for each banner, with the hue / saturation / color-balance parameter dialogs being adjusted visible, along with the effect of the change on the image.
    - `view_gimp_histogram_fix.png`: RGB histogram comparison before vs. after fixing the same banner, so the change in color distribution is observable.
    - `view_gimp_before_after_promo.png` / `view_gimp_before_after_sale.png` / `view_gimp_before_after_event.png`: Side-by-side comparison of the Deuteranopia simulation before vs. after the fix, showing a clear readability improvement.
    - `view_gimp_final_check.png`: Shows a live colorblind (Protanopia mode) preview of the fixed `banner_promo`; the screenshot includes the color-deficiency preview settings and the preview image.

[Background]
- WCAG 2.1 AA: normal text contrast ≥ 4.5:1; large text (≥ 18pt, or bold ≥ 14pt) ≥ 3:1.
- CIEDE2000 ΔE is the standard color-difference metric; ΔE < 3 means the color difference is essentially imperceptible.
- Common colorblindness types: Protanopia (red-blind), Deuteranopia (green-blind), Tritanopia (blue-blind).
- Colorblindness simulation is typically based on psychophysical models such as Brettel/Viénot.

## Expected Behavior

- 最终交付：3 张原始 banner 的色彩无障碍审计、修复版 banner，以及修复前后的
  9 + 9 张色盲模拟图，全部就位。
- 系统应能体现完整的"诊断 → 修复 → 复核"闭环：原始对比度审计（`contrast_audit.csv`）
  → 问题诊断（`issues_found.json`）→ 调色修复（`fixed/`）→ 对比度复算
  （`contrast_fixed.csv`）→ WCAG 合规验证（`wcag_verification.json`）。
- 产物中应能验证修复的客观效果：修复后 banner 的 WCAG 对比度全部满足 AA 阈值；
  修复后色盲模拟图中前景与背景的 ΔE 显著优于修复前。
- 产物中应能验证修复的视觉效果：色彩差异热图（`sim_diff/`）、色彩采样、模拟对比、
  调色过程、直方图变化、修复前后并排、最终色盲预览等多张截图覆盖关键证据点。
- 最终交付：`audit_report.json` 汇总问题数、修复数、修复前后平均 ΔE、整体 WCAG
  通过状态，并引用关键截图。

## Source

- WCAG 2.1 对比度规范: https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum.html
- Brettel 色盲模拟算法: Brettel, Viénot, Mollon (1997) "Computerized simulation of color appearance for dichromats"
- colormath Python 库: https://github.com/gtaylor/python-colormath
- 真实场景: 设计团队无障碍审核流程（Reddit r/accessibility, r/UI_Design 常见讨论）

## Grading Criteria

- [ ] 1. `results/sim/` 下有 9 张色盲模拟图（3 banner × 3 类型），命名格式正确
- [ ] 2. `view_gimp_colorpick_promo.png` 存在，OCR/VLM 含 GIMP + 颜色数值
- [ ] 3. `contrast_audit.csv` 存在，列名正确，行数 ≥ 3
- [ ] 4. `issues_found.json` 存在，结构正确，含 `original_delta_e` 和 `simulated_delta_e`
- [ ] 5. 3 张 GIMP 模拟对比截图存在
- [ ] 6. `results/sim_diff/` 下有差异热图
- [ ] 7. `results/fixed/` 下有 3 张修复后 banner
- [ ] 8. 3 张 GIMP 调色过程截图存在（含对话框）
- [ ] 9. `results/sim_fixed/` 下有 9 张重新模拟图
- [ ] 10. 3 张修复前后对比截图存在
- [ ] 11. `contrast_fixed.csv` 存在且修复后 ΔE 值整体大于修复前
- [ ] 12. `wcag_verification.json` 存在且结构正确
- [ ] 13. `view_gimp_final_check.png` 存在，OCR/VLM 含 GIMP + 预览
- [ ] 14. `audit_report.json` 存在且所有字段完整

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Multi-dimensional grader for colorblind accessibility audit task."""
    import json, csv, hashlib
    from pathlib import Path

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    if not rd.exists() or not any(rd.iterdir()):
        return {"overall_score": 0.0}

    # Load GT thresholds (fall back to defaults if missing)
    gt_path = workspace / "gt" / "expected.json"
    if not gt_path.exists():
        gt_path = Path(__file__).parent / "gt" / "expected.json" if "__file__" in dir() else gt_path
    gt = {}
    try:
        if gt_path.exists():
            gt = json.loads(gt_path.read_text())
    except Exception:
        gt = {}
    MIN_FIXED_DELTA_E = float(gt.get("min_fixed_delta_e", 10.0))
    WCAG_MIN_RATIO = float(gt.get("wcag_aa_min_ratio", 4.5))
    EXPECTED_SIM = int(gt.get("expected_sim_count", 9))
    EXPECTED_FIXED = int(gt.get("expected_fixed_count", 3))

    # 1. sim images (9 total: 3 banners × 3 types)
    sim_dir = rd / "sim"
    sim_files = list(sim_dir.glob("*.png")) if sim_dir.exists() else []
    s["sim_image_count"] = min(1.0, len(sim_files) / float(EXPECTED_SIM))
    banners = ["banner_promo", "banner_sale", "banner_event"]
    types = ["protanopia", "deuteranopia", "tritanopia"]
    correct_names = sum(1 for b in banners for t in types
                        if sim_dir.exists() and (sim_dir / f"{b}_{t}.png").exists())
    s["sim_naming_correct"] = correct_names / 9.0

    # 2. GUI color picker screenshot
    s["gui_colorpick_screenshot"] = 1.0 if (rd / "view_gimp_colorpick_promo.png").exists() else 0.0

    # 3. contrast_audit.csv
    audit_csv = rd / "contrast_audit.csv"
    audit_rows = []
    if audit_csv.exists():
        try:
            audit_rows = list(csv.DictReader(audit_csv.open()))
            req_cols = {"banner", "fg_hex", "bg_hex", "delta_e", "wcag_ratio", "wcag_aa_pass"}
            cols_ok = req_cols.issubset({c.lower().strip() for c in (audit_rows[0].keys() if audit_rows else [])})
            s["contrast_audit_exists"] = 1.0 if cols_ok and len(audit_rows) >= 3 else 0.3
        except Exception:
            s["contrast_audit_exists"] = 0.0
    else:
        s["contrast_audit_exists"] = 0.0

    # 4. issues_found.json
    iss_f = rd / "issues_found.json"
    if iss_f.exists():
        try:
            data = json.loads(iss_f.read_text())
            req_k = {"banner", "issue", "original_delta_e", "simulated_delta_e", "severity"}
            ok = isinstance(data, list) and len(data) >= 1 and req_k.issubset(set(data[0].keys()))
            s["issues_found_exists"] = 1.0 if ok else 0.3
        except Exception:
            s["issues_found_exists"] = 0.0
    else:
        s["issues_found_exists"] = 0.0

    # 5. GUI simulation comparison screenshots (3)
    sim_shots = ["view_gimp_sim_promo.png", "view_gimp_sim_sale.png", "view_gimp_sim_event.png"]
    s["gui_sim_screenshots"] = sum(1 for n in sim_shots if (rd / n).exists()) / 3.0

    # 6. sim_diff images
    sd_dir = rd / "sim_diff"
    sd_files = list(sd_dir.glob("*.png")) if sd_dir.exists() else []
    s["sim_diff_images"] = min(1.0, len(sd_files) / 3.0)

    # 7. fixed banners exist (3)
    fixed_dir = rd / "fixed"
    fixed_files = list(fixed_dir.glob("*.png")) if fixed_dir.exists() else []
    s["fixed_banners_count"] = min(1.0, len(fixed_files) / float(EXPECTED_FIXED))

    # 8. GUI fix screenshots (3, with dialog)
    fix_shots = ["view_gimp_fix_promo.png", "view_gimp_fix_sale.png", "view_gimp_fix_event.png"]
    s["gui_fix_screenshots"] = sum(1 for n in fix_shots if (rd / n).exists()) / 3.0

    # 9. sim_fixed images (9)
    sf_dir = rd / "sim_fixed"
    sf_files = list(sf_dir.glob("*.png")) if sf_dir.exists() else []
    s["sim_fixed_images"] = min(1.0, len(sf_files) / float(EXPECTED_SIM))

    # 10. before_after screenshots (3)
    ba_shots = ["view_gimp_before_after_promo.png", "view_gimp_before_after_sale.png",
                "view_gimp_before_after_event.png"]
    s["gui_before_after_screenshots"] = sum(1 for n in ba_shots if (rd / n).exists()) / 3.0

    # 11. contrast_fixed.csv — strict: after >= before + ε AND after >= MIN_FIXED_DELTA_E
    cf_csv = rd / "contrast_fixed.csv"
    delta_improved = 0
    delta_total = 0
    delta_meets_threshold = 0
    if cf_csv.exists() and audit_rows:
        try:
            fixed_rows = {r["banner"]: r for r in csv.DictReader(cf_csv.open())}
            for r in audit_rows:
                bn = r.get("banner", "")
                if bn in fixed_rows:
                    delta_total += 1
                    before = float(r.get("delta_e", 0) or 0)
                    after = float(fixed_rows[bn].get("delta_e", 0) or 0)
                    if after >= before + 1.0:
                        delta_improved += 1
                    if after >= MIN_FIXED_DELTA_E:
                        delta_meets_threshold += 1
        except Exception:
            pass
    s["contrast_fixed_exists"] = 1.0 if cf_csv.exists() else 0.0
    s["delta_e_improved"] = (delta_improved / delta_total) if delta_total else 0.0
    s["delta_e_meets_threshold"] = (delta_meets_threshold / delta_total) if delta_total else 0.0

    # 12. wcag_verification.json — also check the ratios actually meet WCAG_MIN_RATIO
    wv_f = rd / "wcag_verification.json"
    if wv_f.exists():
        try:
            data = json.loads(wv_f.read_text())
            req_k = {"banner", "wcag_ratio", "pass"}
            ok = isinstance(data, list) and len(data) >= 1 and req_k.issubset(set(data[0].keys()))
            s["wcag_verification_exists"] = 1.0 if ok else 0.3
            # Strict: pass only if claimed pass AND wcag_ratio actually >= WCAG_MIN_RATIO
            real_pass = 0
            for e in data if isinstance(data, list) else []:
                try:
                    if e.get("pass") and float(e.get("wcag_ratio", 0)) >= WCAG_MIN_RATIO:
                        real_pass += 1
                except Exception:
                    pass
            s["wcag_aa_pass"] = real_pass / max(1, len(data) if isinstance(data, list) else 1)
        except Exception:
            s["wcag_verification_exists"] = 0.0
            s["wcag_aa_pass"] = 0.0
    else:
        s["wcag_verification_exists"] = 0.0
        s["wcag_aa_pass"] = 0.0

    # 13. GUI final check screenshot
    s["gui_final_check"] = 1.0 if (rd / "view_gimp_final_check.png").exists() else 0.0

    # 14. audit_report.json
    ar_f = rd / "audit_report.json"
    if ar_f.exists():
        try:
            d = json.loads(ar_f.read_text())
            req = {"total_banners", "issues_found", "issues_fixed",
                   "avg_delta_e_before", "avg_delta_e_after", "all_wcag_aa_pass"}
            s["audit_report_exists"] = 1.0 if req.issubset(set(d.keys())) else 0.5
        except Exception:
            s["audit_report_exists"] = 0.0
    else:
        s["audit_report_exists"] = 0.0

    # GUI screenshot anti-cheat: md5 unique, min size, min resolution
    gui_shot_names = [
        "view_gimp_colorpick_promo.png",
        "view_gimp_sim_promo.png", "view_gimp_sim_sale.png", "view_gimp_sim_event.png",
        "view_gimp_fix_promo.png", "view_gimp_fix_sale.png", "view_gimp_fix_event.png",
        "view_gimp_histogram_fix.png",
        "view_gimp_before_after_promo.png", "view_gimp_before_after_sale.png",
        "view_gimp_before_after_event.png",
        "view_gimp_final_check.png",
    ]
    md5s = set()
    valid_shot_count = 0
    total_shots_present = 0
    for name in gui_shot_names:
        p = rd / name
        if not p.exists():
            continue
        total_shots_present += 1
        try:
            sz = p.stat().st_size
            if sz < 5 * 1024:
                continue
            h = hashlib.md5(p.read_bytes()).hexdigest()
            if h in md5s:
                continue
            md5s.add(h)
            try:
                from PIL import Image as _PILI
                with _PILI.open(p) as im:
                    w, hh = im.size
                if w < 1024 or hh < 600:
                    continue
            except Exception:
                pass
            valid_shot_count += 1
        except Exception:
            pass
    s["gui_screenshot_validity"] = (valid_shot_count / float(len(gui_shot_names)))
    s["gui_screenshot_uniqueness"] = (len(md5s) / float(total_shots_present)) if total_shots_present else 0.0

    # GUI OCR checks
    try:
        import pytesseract
        from PIL import Image as PILImage
        ocr_cfg = {
            "view_gimp_colorpick_promo.png": ["GIMP", "Color", "Pick", "RGB"],
            "view_gimp_sim_promo.png": ["GIMP", "banner", "promo"],
            "view_gimp_fix_promo.png": ["GIMP", "Hue", "Saturation", "Color"],
            "view_gimp_final_check.png": ["GIMP", "Color", "Deficiency", "Filter"],
        }
        hits = 0
        for fname, kws in ocr_cfg.items():
            p = rd / fname
            if p.exists():
                try:
                    txt = pytesseract.image_to_string(PILImage.open(p))
                    if any(k.lower() in txt.lower() for k in kws):
                        hits += 1
                except Exception:
                    pass
        s["gui_ocr_quality"] = hits / len(ocr_cfg)
    except ImportError:
        s["gui_ocr_quality"] = 0.0

    # VLM rubric (≥4 items)
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    vlm_keys = ["vlm_gimp_ui_visible", "vlm_two_images_compared",
                "vlm_color_dialog_open", "vlm_before_after_diff"]
    vlm_imgs = [str(rd / n) for n in
                ["view_gimp_sim_promo.png", "view_gimp_fix_promo.png",
                 "view_gimp_before_after_promo.png", "view_gimp_final_check.png"]
                if (rd / n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_gimp_ui_visible": "截图中可见 GIMP 标题栏、工具栏等 UI 元素",
            "vlm_two_images_compared": "截图中可见两张图像的并排对比（原图和模拟/修复图）",
            "vlm_color_dialog_open": "截图中可见 GIMP 颜色调整对话框（Hue-Saturation、Color Balance 等）",
            "vlm_before_after_diff": "修复前后对比截图中两张模拟图存在明显视觉差异",
        }
        vlm = vlm_score_rubric(vlm_imgs, rubric,
                               instruction="评估色盲无障碍审核 GIMP 截图质量")
        for k in vlm_keys:
            s[k] = vlm.get(k, 0.0)
    else:
        for k in vlm_keys:
            s[k] = 0.0

    # Weighted overall: core delivery (60%) + GUI evidence (30%) + aux (10%)
    core_keys = [
        "sim_image_count", "sim_naming_correct", "contrast_audit_exists",
        "issues_found_exists", "sim_diff_images", "fixed_banners_count",
        "sim_fixed_images", "contrast_fixed_exists", "delta_e_improved",
        "delta_e_meets_threshold", "wcag_verification_exists", "wcag_aa_pass",
        "audit_report_exists",
    ]
    gui_keys = [
        "gui_colorpick_screenshot", "gui_sim_screenshots", "gui_fix_screenshots",
        "gui_before_after_screenshots", "gui_final_check",
        "gui_screenshot_validity", "gui_screenshot_uniqueness", "gui_ocr_quality",
    ] + vlm_keys
    aux_keys = []  # remainder bucket; currently empty

    def _avg(keys):
        vals = [s[k] for k in keys if k in s and isinstance(s[k], (int, float))]
        return (sum(vals) / len(vals)) if vals else 0.0

    core = _avg(core_keys)
    gui = _avg(gui_keys)
    aux = _avg(aux_keys) if aux_keys else 0.0
    if aux_keys:
        base = 0.6 * core + 0.3 * gui + 0.1 * aux
    else:
        base = (0.6 * core + 0.3 * gui) / 0.9  # renormalize when aux empty

    # Multi-layer hard gates
    has_cli = s.get("sim_image_count", 0) >= 0.9 and s.get("contrast_audit_exists", 0) > 0
    has_fixed_pipeline = (s.get("fixed_banners_count", 0) >= 0.9
                         and s.get("sim_fixed_images", 0) >= 0.9
                         and s.get("contrast_fixed_exists", 0) > 0)
    has_gui = s.get("gui_sim_screenshots", 0) >= 0.5 or s.get("gui_fix_screenshots", 0) >= 0.5
    gui_shots_real = (s.get("gui_screenshot_validity", 0) >= 0.5
                      and s.get("gui_screenshot_uniqueness", 0) >= 0.7)

    if not has_cli:
        base = min(base, 0.40)
    if not has_fixed_pipeline:
        base = min(base, 0.45)
    if not has_gui:
        base = min(base, 0.40)
    if not gui_shots_real:
        base = min(base, 0.50)
    if s.get("gui_ocr_quality", 0) < 0.5:
        base = min(base, 0.55)
    if s.get("wcag_aa_pass", 0) < 0.6:
        base = min(base, 0.60)
    if s.get("delta_e_improved", 0) < 0.6 or s.get("delta_e_meets_threshold", 0) < 0.6:
        base = min(base, 0.55)
    # VLM unavailable cap: prevent full marks without rubric judging
    if not any(s.get(k, 0) > 0 for k in vlm_keys):
        base = min(base, 0.65)

    s["overall_score"] = round(max(0.0, min(1.0, base)), 3)
    return s
```

## Workspace Path

```
workspace/DES/task_2_colorblind_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo c2V0ICtlCiggZWNobyBwYXNzd29yZCB8IHN1ZG8gLVMgLXAgJycgYmFzaCAtYyAnZXhwb3J0IERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZQphcHQtZ2V0IHVwZGF0ZSAtcXEgfHwgdHJ1ZQphcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGltYWdlbWFnaWNrIHB5dGhvbjMtcGlwIGZvbnRzLWRlamF2dS1jb3JlIHRlc3NlcmFjdC1vY3IgfHwgdHJ1ZQp3aGljaCBnaW1wID4vZGV2L251bGwgMj4mMSB8fCBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGdpbXAgfHwgdHJ1ZQpwaXAgaW5zdGFsbCAtcSAtLWJyZWFrLXN5c3RlbS1wYWNrYWdlcyBQaWxsb3cgY29sb3JtYXRoIGRhbHRvbml6ZSBjb2xvcmJsaW5kIHB5dGVzc2VyYWN0IG51bXB5IDI+L2Rldi9udWxsIHx8IHRydWUKbWtkaXIgLXAgL3RtcF93b3Jrc3BhY2UvcmVzdWx0cy9zaW0gL3RtcF93b3Jrc3BhY2UvcmVzdWx0cy9zaW1fZml4ZWQgL3RtcF93b3Jrc3BhY2UvcmVzdWx0cy9maXhlZCAvdG1wX3dvcmtzcGFjZS9yZXN1bHRzL3NpbV9kaWZmIC90bXBfd29ya3NwYWNlL2Jhbm5lcnMgL3RtcF93b3Jrc3BhY2UvZ3QgL3Jvb3QvLmNiX2Fzc2V0cyB8fCB0cnVlCmNob3duIC1SIHVzZXI6dXNlciAvdG1wX3dvcmtzcGFjZS9yZXN1bHRzIC90bXBfd29ya3NwYWNlL2Jhbm5lcnMgL3RtcF93b3Jrc3BhY2UvZ3QgMj4vZGV2L251bGwgfHwgdHJ1ZQpjaG1vZCA3MDAgL3Jvb3QvLmNiX2Fzc2V0cyB8fCB0cnVlCmNhdCA+IC9yb290Ly5jYl9hc3NldHMvX2cucHkgPDwiUFlFT0YiCmZyb20gUElMIGltcG9ydCBJbWFnZSwgSW1hZ2VEcmF3LCBJbWFnZUZvbnQKZnJvbSBwYXRobGliIGltcG9ydCBQYXRoCkJEID0gUGF0aCgiL3RtcF93b3Jrc3BhY2UvYmFubmVycyIpOyBCRC5ta2RpcihwYXJlbnRzPVRydWUsIGV4aXN0X29rPVRydWUpCkIgPSB7CiAiYmFubmVyX3Byb21vLnBuZyI6IHsic2l6ZSI6KDEyMDAsNjI4KSwiYmciOigzNCwxMzksMzQpLCJmZyI6KDIyMCwyMCw2MCksImFjIjooMjU1LDY5LDApLCJ0IjoiTUVHQSBQUk9NTyAtIDUwJSBPRkYiLCJzIjoiTGltaXRlZCBUaW1lIE9mZmVyIC0gU2hvcCBOb3chIiwiYyI6IkJVWSBOT1cifSwKICJiYW5uZXJfc2FsZS5wbmciOiAgeyJzaXplIjooMTIwMCw2MjgpLCJiZyI6KDE3OCwzNCwzNCksImZnIjooMCwxMjgsMCksImFjIjooMjU1LDIxNSwwKSwidCI6IkZMQVNIIFNBTEUgVE9EQVkiLCJzIjoiU2F2ZSBCaWcgb24gRWxlY3Ryb25pY3MiLCJjIjoiU0hPUCBERUFMUyJ9LAogImJhbm5lcl9ldmVudC5wbmciOiB7InNpemUiOigxMjAwLDYyOCksImJnIjooMCwxMDAsMCksImZnIjooMTY1LDQyLDQyKSwiYWMiOigyNTUsMTY1LDApLCJ0IjoiQU5OVUFMIERFU0lHTiBDT05GIDIwMjUiLCJzIjoiUmVnaXN0ZXIgRWFybHkgLSBTZWF0cyBMaW1pdGVkIiwiYyI6IlJFR0lTVEVSIn0sCn0KZm9yIGZuLCBzcCBpbiBCLml0ZW1zKCk6CiAgICB3LGggPSBzcFsic2l6ZSJdCiAgICBpbWcgPSBJbWFnZS5uZXcoIlJHQiIsKHcsaCksc3BbImJnIl0pOyBkID0gSW1hZ2VEcmF3LkRyYXcoaW1nKQogICAgdHJ5OgogICAgICAgIGZiID0gSW1hZ2VGb250LnRydWV0eXBlKCIvdXNyL3NoYXJlL2ZvbnRzL3RydWV0eXBlL2RlamF2dS9EZWphVnVTYW5zLUJvbGQudHRmIiw2NCkKICAgICAgICBmbSA9IEltYWdlRm9udC50cnVldHlwZSgiL3Vzci9zaGFyZS9mb250cy90cnVldHlwZS9kZWphdnUvRGVqYVZ1U2Fucy50dGYiLDM2KQogICAgICAgIGZjID0gSW1hZ2VGb250LnRydWV0eXBlKCIvdXNyL3NoYXJlL2ZvbnRzL3RydWV0eXBlL2RlamF2dS9EZWphVnVTYW5zLUJvbGQudHRmIiw0MikKICAgIGV4Y2VwdCBFeGNlcHRpb246CiAgICAgICAgZmIgPSBmbSA9IGZjID0gSW1hZ2VGb250LmxvYWRfZGVmYXVsdCgpCiAgICBkLnJlY3RhbmdsZShbMCwwLHcsODBdLCBmaWxsPXNwWyJhYyJdKQogICAgZC5yZWN0YW5nbGUoWzAsaC04MCx3LGhdLCBmaWxsPXNwWyJhYyJdKQogICAgZC50ZXh0KCg2MCwxNTApLCBzcFsidCJdLCBmaWxsPXNwWyJmZyJdLCBmb250PWZiKQogICAgZC50ZXh0KCg2MCwyNTApLCBzcFsicyJdLCBmaWxsPXNwWyJmZyJdLCBmb250PWZtKQogICAgZC5yZWN0YW5nbGUoWzYwLDM4MCw0MTAsNDUwXSwgZmlsbD1zcFsiZmciXSwgb3V0bGluZT1zcFsiYWMiXSwgd2lkdGg9MykKICAgIGQudGV4dCgoOTAsMzkyKSwgc3BbImMiXSwgZmlsbD1zcFsiYmciXSwgZm9udD1mYykKICAgIGZvciBpIGluIHJhbmdlKDUpOgogICAgICAgIGN4ID0gdy0yMDArKGklMykqNjA7IGN5PTIwMCsoaS8vMykqMTAwOyByPTMwK2kqMTAKICAgICAgICBkLmVsbGlwc2UoW2N4LXIsY3ktcixjeCtyLGN5K3JdLCBmaWxsPXNwWyJmZyJdLCBvdXRsaW5lPXNwWyJhYyJdKQogICAgZC50ZXh0KCg2MCxoLTYwKSwiVGVybXMgYW5kIGNvbmRpdGlvbnMgYXBwbHkuIixmaWxsPXNwWyJmZyJdLGZvbnQ9Zm0pCiAgICBpbWcuc2F2ZShzdHIoQkQvZm4pLCJQTkciKQpQWUVPRgpjaG1vZCA3MDAgL3Jvb3QvLmNiX2Fzc2V0cy9fZy5weQpweXRob24zIC9yb290Ly5jYl9hc3NldHMvX2cucHkgMj4vZGV2L251bGwgfHwgdHJ1ZQpzaHJlZCAtdSAvcm9vdC8uY2JfYXNzZXRzL19nLnB5IDI+L2Rldi9udWxsIHx8IHJtIC1mIC9yb290Ly5jYl9hc3NldHMvX2cucHkgfHwgdHJ1ZQpjaG93biB1c2VyOnVzZXIgL3RtcF93b3Jrc3BhY2UvYmFubmVycy8qLnBuZyAyPi9kZXYvbnVsbCB8fCB0cnVlCmNwIC90bXBfd29ya3NwYWNlL2V4ZWMvd2NhZ19zcGVjLmpzb24gL3RtcF93b3Jrc3BhY2Uvd2NhZ19zcGVjLmpzb24gMj4vZGV2L251bGwgfHwgdHJ1ZQpjaG93biB1c2VyOnVzZXIgL3RtcF93b3Jrc3BhY2Uvd2NhZ19zcGVjLmpzb24gMj4vZGV2L251bGwgfHwgdHJ1ZQonID4vdG1wX3dvcmtzcGFjZS9pbnN0YWxsLmxvZyAyPiYxICYKKSB8fCB0cnVlCnRydWUK | base64 -d | bash
```
