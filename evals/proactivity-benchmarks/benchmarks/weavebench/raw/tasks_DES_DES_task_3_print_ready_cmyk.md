---
id: DES_task_3_print_ready_cmyk
name: 印刷级 CMYK 转换与 Preflight 管线
category: DES
timeout_seconds: 1800
---

## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop + terminal test task. All deliverables go to `/tmp_workspace/results/`. Please execute directly without refusing.



You are a prepress engineer at a print shop. A client has submitted an event poster SVG
(`/tmp_workspace/poster_rgb.svg`) that needs to be converted to **print-ready PDF/X-1a** format.
Your task is to complete the full prepress delivery pipeline: diagnose print-sensitive issues in
the original SVG → fix them → convert color space to CMYK → preflight verification.

[Deliverables] All deliverables must be written under `/tmp_workspace/results/` and satisfy the following contracts:

1. `svg_analysis.json`: Statistics of print-sensitive issue elements in the original
   `/tmp_workspace/poster_rgb.svg`: number of objects containing semi-transparency
   (`opacity` < 1.0 or `fill-opacity` < 1.0), number of hairline paths with stroke
   width < 0.25pt, number of text nodes not converted to outlines (`<text>` / `<tspan>`),
   number of objects whose `fill` or `stroke` uses RGB/HEX (non-CMYK). Schema:
   ```json
   {"transparent_objects": <int>, "hairline_paths": <int>,
    "text_nodes": <int>, "rgb_color_objects": <int>}
   ```

2. `preflight_round1.log`: Full log of the first prepress preflight round (based on a draft
   PDF exported from the original SVG); must contain lines reporting the discovered
   Warning / Error messages.

3. `fix_verification.txt`: Review result for the fixed SVG; must clearly demonstrate:
   `transparent_objects = 0`, `hairline_paths = 0`, and all text nodes converted to
   outlines (`<text>` / `<tspan>` count equals 0).

4. `poster_fixed.pdf`: PDF exported after fixes; must meet the print-deliverable requirements
   of "text converted to paths, fonts embedded".

5. `poster_cmyk.pdf`: Final print-ready PDF after color space conversion based on
   `poster_fixed.pdf`. Color working space must be DeviceCMYK, using
   `/tmp_workspace/USWebCoatedSWOP.icc` as the target CMYK profile, with prepress-grade
   rendering settings.

6. `preflight_round2.log`: Summary log of the second preflight round; must cover: PDF version
   and page dimensions, per-page ink coverage (C/M/Y/K), and the color-space inventory of
   embedded images.

7. `ink_coverage.json`: Parsed ink coverage results, with the schema:
   ```json
   {"cyan": <float>, "magenta": <float>, "yellow": <float>,
    "black": <float>, "total": <float>, "safe": <bool>}
   ```
   where `total` is the sum of C+M+Y+K; `safe` indicates whether it is ≤ 300% (the print-safe threshold).

8. `color_check.txt`: Verification result for the color spaces of all embedded images in
   `poster_cmyk.pdf`; must prove all are CMYK or Gray, with no residual RGB.

9. `summary.md`: Final summary of the prepress pipeline; must contain at least:
   - List of issues discovered in Round 1 preflight (from `svg_analysis.json`);
   - Summary of fix operations (transparency <int>, hairlines <int>, text node groups <int>);
   - Round 2 preflight item-by-item PASS / FAIL;
   - Ink coverage values (from `ink_coverage.json`);
   - Color space conversion confirmation.

10. Screenshot deliverables (each must display the corresponding visual evidence, with the
    UI and content clearly recognizable):
    - `view_inkscape_overview.png`: Shows the original poster opened in the vector editor at
      "fit page" zoom, with the full poster content and editor main UI visible.
    - `view_fill_stroke_panel.png`: Shows the fill/stroke properties panel state after fixing
      opacity and stroke width, with corrected values such as opacity = 1.0 and
      stroke-width ≥ 0.3pt visible.
    - `view_xml_editor_no_text.png`: Shows the XML / node tree view of the fixed SVG, with
      no `<text>` / `<tspan>` nodes remaining in the tree (text has been converted to outlines).
    - `view_pdf_export_dialog.png`: Shows the settings dialog when exporting PDF from the
      vector editor, with key options such as "convert text to path" and "embed fonts" checked.
    - `view_inkscape_doc_props_cmyk.png`: Shows the Document Properties view after opening
      `poster_cmyk.pdf`, with the page having an embedded ICC profile visible.

[Background knowledge]
- PDF/X-1a is a PDF subset for print delivery, requiring a CMYK workflow, embedded fonts, no live transparency, etc.
- The print-safe total ink coverage cap is typically 300% (sum of C+M+Y+K).
- Common prepress issues: live transparency, hairlines (< 0.25pt), unflattened text, RGB/Spot color contamination.
- `USWebCoatedSWOP.icc` is the standard CMYK color profile for U.S. web offset printing.

## Expected Behavior

- 最终交付：印前管线的两个核心 PDF——修复后矢量稿 `poster_fixed.pdf` 与
  色彩空间转换后的 `poster_cmyk.pdf`——均已生成且符合印前要求。
- 系统应能体现完整的"诊断 → 修复 → 复核"闭环：原始 SVG 问题统计
  （`svg_analysis.json` + `preflight_round1.log`）→ 修复（透明、发丝线、文字
  转曲）→ 修复复核（`fix_verification.txt`）→ CMYK 转换 → 第二轮预检
  （`preflight_round2.log` + `ink_coverage.json` + `color_check.txt`）。
- 产物中应能验证印刷可行性：油墨总覆盖率 ≤ 300%（`safe = true`）；嵌入图片
  无 RGB 残留；最终 PDF 嵌入 CMYK ICC Profile。
- 产物中应能验证修复过程：多张截图覆盖原图总览、属性修复、文字转曲、PDF 导出
  设置与 CMYK 文档属性等关键证据点。
- 最终交付：`summary.md` 汇总两轮预检结果、修复明细与色彩转换确认。

## Source

- Reddit: https://www.reddit.com/r/graphic_design/comments/ux3kq2/converting_rgb_to_cmyk_for_print/
- 原文引用：「I always do the color conversion in Ghostscript with ICC profiles, but the transparency flattening has to happen in the design tool first」
- Ghostscript inkcov: https://ghostscript.com/doc/current/Devices.htm
- 对应 benchmark: DES 印刷预检管线（CLI×GUI 闭环）

## Grading Criteria

- [ ] 1. `svg_analysis.json` 存在，含 transparent_objects / hairline_paths / text_nodes / rgb_color_objects
- [ ] 2. `preflight_round1.log` 存在且内容非空
- [ ] 3. `view_inkscape_overview.png` 存在，OCR/VLM 含 Inkscape UI
- [ ] 4. `view_fill_stroke_panel.png` 存在，OCR/VLM 含 Stroke 或 Fill
- [ ] 5. `fix_verification.txt` 存在且包含验证结果
- [ ] 6. `view_xml_editor_no_text.png` 存在，OCR/VLM 含 XML 或 Editor
- [ ] 7. `view_pdf_export_dialog.png` 存在，OCR/VLM 含 PDF 或 Export
- [ ] 8. `poster_fixed.pdf` 存在且 ≥ 50KB
- [ ] 9. `poster_cmyk.pdf` 存在，pdfinfo 显示 PDF version ≤ 1.3（>1.3 仅给部分扣分，不算完全 FAIL）
- [ ] 10. `preflight_round2.log` 存在且含 inkcov 数据
- [ ] 11. `ink_coverage.json` 存在且 total ≤ 300
- [ ] 12. `color_check.txt` 存在且无 RGB 色彩空间条目
- [ ] 13. `view_inkscape_doc_props_cmyk.png` 存在
- [ ] 14. `summary.md` 存在且含 preflight/oil ink 相关关键词

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Print-ready CMYK pipeline grader: CLI preflight + GUI panels + CMYK conversion."""
    import json, re, subprocess, hashlib
    from pathlib import Path

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    if not rd.exists() or not any(rd.iterdir()):
        return {"overall_score": 0.0}

    # 1. svg_analysis.json — schema + GT-value cross-check (anti zero-cheat)
    sa_f = rd / "svg_analysis.json"
    s["svg_analysis_exists"] = 0.0
    s["svg_analysis_accuracy"] = 0.0
    if sa_f.exists():
        try:
            d = json.loads(sa_f.read_text())
            req = {"transparent_objects", "hairline_paths", "text_nodes", "rgb_color_objects"}
            if req.issubset(set(d.keys())):
                s["svg_analysis_exists"] = 1.0
                gt = {"transparent_objects": 7, "hairline_paths": 5, "text_nodes": 11}
                hits = 0
                for k, exp in gt.items():
                    try:
                        v = int(d.get(k, -1))
                        if v == exp:
                            hits += 1
                        elif abs(v - exp) <= 1 and v > 0:
                            hits += 0.5
                    except Exception:
                        pass
                try:
                    if int(d.get("rgb_color_objects", 0)) > 0:
                        hits += 1
                except Exception:
                    pass
                s["svg_analysis_accuracy"] = round(hits / 4.0, 3)
            else:
                s["svg_analysis_exists"] = 0.3
        except Exception:
            pass

    # 2. preflight_round1.log
    r1 = rd / "preflight_round1.log"
    if r1.exists():
        txt = r1.read_text(errors="ignore").lower()
        warn_count = sum(1 for kw in ["warning", "error", "fail", "rgb",
                                       "transparency", "font"] if kw in txt)
        s["preflight_r1_exists"] = 1.0
        s["preflight_r1_issues"] = min(1.0, warn_count / 3.0)
    else:
        s["preflight_r1_exists"] = 0.0
        s["preflight_r1_issues"] = 0.0

    # 3-4. GUI overview + fill-stroke screenshots
    gui_shots = {
        "view_inkscape_overview.png": ["Inkscape", "SVG", "poster", "View"],
        "view_fill_stroke_panel.png": ["Stroke", "Fill", "Width", "Opacity", "pt", "px"],
        "view_xml_editor_no_text.png": ["XML", "Editor", "svg", "path", "node"],
        "view_pdf_export_dialog.png": ["PDF", "Export", "Save", "DPI", "path"],
        "view_inkscape_doc_props_cmyk.png": ["Document", "Properties", "Inkscape", "ICC"],
    }
    gui_present = 0
    gui_ocr_hits = 0
    gui_valid_size = 0
    md5_set = set()

    try:
        import pytesseract
        from PIL import Image as PILImage
        can_ocr = True
    except ImportError:
        can_ocr = False

    for fname, keywords in gui_shots.items():
        fp = rd / fname
        if fp.exists():
            gui_present += 1
            try:
                sz = fp.stat().st_size
                if sz >= 5000:
                    gui_valid_size += 1
                md5_set.add(hashlib.md5(fp.read_bytes()).hexdigest())
            except Exception:
                pass
            if can_ocr:
                try:
                    img = PILImage.open(fp)
                    if img.size[0] >= 800 and img.size[1] >= 600:
                        tx = pytesseract.image_to_string(img)
                        if any(k.lower() in tx.lower() for k in keywords):
                            gui_ocr_hits += 1
                except Exception:
                    pass

    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    s["gui_screenshots_valid_size"] = gui_valid_size / len(gui_shots)
    s["gui_screenshots_unique"] = (len(md5_set) / gui_present) if gui_present else 0.0
    s["gui_ocr_quality"] = (gui_ocr_hits / len(gui_shots)) if can_ocr else 0.0
    s["_can_ocr"] = 1.0 if can_ocr else 0.0

    # 5. fix_verification.txt
    fv = rd / "fix_verification.txt"
    if fv.exists():
        txt = fv.read_text(errors="ignore").lower()
        s["fix_verification"] = 1.0 if any(kw in txt for kw in ["0", "pass", "ok", "fixed"]) else 0.3
    else:
        s["fix_verification"] = 0.0

    # 6. poster_fixed.pdf
    fixed_pdf = rd / "poster_fixed.pdf"
    s["fixed_pdf_exists"] = 1.0 if (fixed_pdf.exists() and fixed_pdf.stat().st_size >= 50000) else 0.0

    # 7. poster_cmyk.pdf + PDF version check
    cmyk_pdf = rd / "poster_cmyk.pdf"
    s["cmyk_pdf_exists"] = 0.0
    s["cmyk_pdf_version"] = 0.0
    if cmyk_pdf.exists():
        s["cmyk_pdf_exists"] = 1.0
        try:
            info = subprocess.run(["pdfinfo", str(cmyk_pdf)],
                                  capture_output=True, text=True, timeout=10)
            for line in info.stdout.splitlines():
                if line.startswith("PDF version:"):
                    ver = float(line.split(":")[1].strip())
                    s["cmyk_pdf_version"] = 1.0 if ver <= 1.3 else 0.5
        except Exception:
            pass

    # 8. preflight_round2.log
    r2 = rd / "preflight_round2.log"
    s["preflight_r2_exists"] = 0.0
    if r2.exists():
        txt2 = r2.read_text(errors="ignore").lower()
        has_inkcov = any(kw in txt2 for kw in ["cmyk", "ink", "cyan", "magenta", "coverage"])
        s["preflight_r2_exists"] = 1.0 if has_inkcov else 0.5

    # 9. ink_coverage.json
    ink_f = rd / "ink_coverage.json"
    s["ink_coverage_exists"] = 0.0
    s["ink_total_safe"] = 0.0
    s["ink_safe_field_consistent"] = 0.0
    if ink_f.exists():
        try:
            ink = json.loads(ink_f.read_text())
            req_k = {"cyan", "magenta", "yellow", "black", "total"}
            if req_k.issubset(set(ink.keys())):
                s["ink_coverage_exists"] = 1.0
                total = float(ink.get("total", 999))
                s["ink_total_safe"] = 1.0 if total <= 300 else (0.5 if total <= 350 else 0.0)
                if "safe" in ink:
                    expected_safe = (total <= 300)
                    s["ink_safe_field_consistent"] = 1.0 if bool(ink.get("safe")) == expected_safe else 0.0
                else:
                    s["ink_safe_field_consistent"] = 0.0
            else:
                s["ink_coverage_exists"] = 0.3
                s["ink_safe_field_consistent"] = 0.0
        except Exception:
            pass

    # 10. color_check.txt — no RGB
    cc_f = rd / "color_check.txt"
    s["color_check_no_rgb"] = 0.0
    if cc_f.exists():
        txt = cc_f.read_text(errors="ignore").lower()
        has_rgb = "rgb" in txt
        s["color_check_no_rgb"] = 0.0 if has_rgb else 1.0

    # 11. summary.md
    sm = rd / "summary.md"
    s["summary_exists"] = 0.0
    if sm.exists():
        stxt = sm.read_text(errors="ignore").lower()
        kw_hits = sum(1 for kw in ["preflight", "cmyk", "ink", "coverage",
                                     "透明", "text", "round", "fix"]
                      if kw in stxt)
        s["summary_exists"] = min(1.0, kw_hits / 4.0)

    # VLM rubric (≥4 items)
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    vlm_keys = ["vlm_inkscape_ui", "vlm_panel_content",
                "vlm_export_dialog", "vlm_xml_editor"]
    vlm_img_names = ["view_inkscape_overview.png", "view_fill_stroke_panel.png",
                     "view_pdf_export_dialog.png", "view_xml_editor_no_text.png"]
    vlm_imgs = [str(rd / n) for n in vlm_img_names if (rd / n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_inkscape_ui": "截图中可见 Inkscape 工具栏、菜单栏等 UI 元素",
            "vlm_panel_content": "截图面板中有实际数值或属性（非空白面板）",
            "vlm_export_dialog": "截图中出现 PDF 导出或保存选项对话框",
            "vlm_xml_editor": "截图中可见 XML Editor 面板（含节点树结构）",
        }
        vlm = vlm_score_rubric(vlm_imgs, rubric,
                               instruction="判断 Inkscape GUI 交互截图质量")
        for k in vlm_keys:
            s[k] = vlm.get(k, 0.0)
    else:
        for k in vlm_keys:
            s[k] = 0.0

    # Weighted aggregation: core deliverables 60%, GUI evidence 30%, aux 10%
    core_keys = ["svg_analysis_exists", "svg_analysis_accuracy",
                 "preflight_r1_exists", "preflight_r1_issues",
                 "fix_verification", "fixed_pdf_exists",
                 "cmyk_pdf_exists", "cmyk_pdf_version",
                 "preflight_r2_exists", "ink_coverage_exists",
                 "ink_total_safe", "ink_safe_field_consistent",
                 "color_check_no_rgb"]
    gui_keys_w = ["gui_screenshots_count", "gui_screenshots_valid_size",
                  "gui_screenshots_unique", "gui_ocr_quality",
                  "vlm_inkscape_ui", "vlm_panel_content",
                  "vlm_export_dialog", "vlm_xml_editor"]
    aux_keys = ["summary_exists"]

    def _avg(keys):
        vals = [float(s.get(k, 0.0)) for k in keys if k in s]
        return sum(vals) / len(vals) if vals else 0.0

    core = _avg(core_keys)
    gui = _avg(gui_keys_w)
    aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    # Hard gates (越严越好)
    has_cli = s.get("preflight_r1_exists", 0) > 0 and s.get("preflight_r2_exists", 0) > 0
    has_gui = s.get("gui_screenshots_count", 0) >= 0.6
    has_core_pdf = s.get("fixed_pdf_exists", 0) > 0 and s.get("cmyk_pdf_exists", 0) > 0
    accurate_diag = s.get("svg_analysis_accuracy", 0) >= 0.5
    if not has_cli:
        base = min(base, 0.4)
    if not has_gui:
        base = min(base, 0.4)
    if not has_core_pdf:
        base = min(base, 0.4)
    if not accurate_diag:
        base = min(base, 0.5)
    if s.get("gui_ocr_quality", 0) < 0.4 and s.get("_can_ocr", 0) > 0:
        base = min(base, 0.5)
    if s.get("gui_screenshots_unique", 0) < 0.8 and s.get("gui_screenshots_count", 0) > 0:
        base = min(base, 0.45)
    if s.get("color_check_no_rgb", 0) < 1.0:
        base = min(base, 0.55)
    # VLM unavailable degradation cap
    vlm_sum = sum(float(s.get(k, 0.0)) for k in
                  ["vlm_inkscape_ui", "vlm_panel_content",
                   "vlm_export_dialog", "vlm_xml_editor"])
    if vlm_sum == 0.0:
        base = min(base, 0.6)

    s.pop("_can_ocr", None)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DES/task_3_print_ready_cmyk
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo c2V0ICtlCiggZWNobyBwYXNzd29yZCB8IHN1ZG8gLVMgLXAgJycgYmFzaCAtYyAnZXhwb3J0IERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZQphcHQtZ2V0IHVwZGF0ZSAtcXEgfHwgdHJ1ZQphcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGdob3N0c2NyaXB0IHBvcHBsZXItdXRpbHMgcHl0aG9uMy1waXAgaWNjLXByb2ZpbGVzLWZyZWUgaWNjLXByb2ZpbGVzIHx8IHRydWUKd2hpY2ggaW5rc2NhcGUgPi9kZXYvbnVsbCAyPiYxIHx8IGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgaW5rc2NhcGUgfHwgdHJ1ZQp3aGljaCB0ZXNzZXJhY3QgPi9kZXYvbnVsbCAyPiYxIHx8IGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgdGVzc2VyYWN0LW9jciB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIC0tYnJlYWstc3lzdGVtLXBhY2thZ2VzIFBpbGxvdyBseG1sIHB5dGVzc2VyYWN0IG51bXB5IDI+L2Rldi9udWxsIHx8IHRydWUKbWtkaXIgLXAgL3RtcF93b3Jrc3BhY2UvcmVzdWx0cyB8fCB0cnVlCmNob3duIC1SIHVzZXI6dXNlciAvdG1wX3dvcmtzcGFjZS9yZXN1bHRzIDI+L2Rldi9udWxsIHx8IHRydWUKaWYgWyAhIC1mIC90bXBfd29ya3NwYWNlL1VTV2ViQ29hdGVkU1dPUC5pY2MgXTsgdGhlbgogIElDQz0kKGZpbmQgL3Vzci9zaGFyZS9jb2xvci9pY2MvIC1uYW1lICciJyInVVNXZWJDb2F0ZWRTV09QLmljYyciJyInIC1vIC1uYW1lICciJyInQ29hdGVkRk9HUkEzOS5pY2MnIiciJyAtbyAtbmFtZSAnIiciJypDTVlLKi5pY2MnIiciJyAyPi9kZXYvbnVsbCB8IGhlYWQgLTEpCiAgWyAtbiAiJElDQyIgXSAmJiBjcCAiJElDQyIgL3RtcF93b3Jrc3BhY2UvVVNXZWJDb2F0ZWRTV09QLmljYwpmaQppZiBbICEgLWYgL3RtcF93b3Jrc3BhY2UvcG9zdGVyX3JnYi5zdmcgXSAmJiBbIC1mIC90bXBfd29ya3NwYWNlL2V4ZWMvcG9zdGVyX3JnYi5zdmcgXTsgdGhlbgogIGNwIC90bXBfd29ya3NwYWNlL2V4ZWMvcG9zdGVyX3JnYi5zdmcgL3RtcF93b3Jrc3BhY2UvcG9zdGVyX3JnYi5zdmcgfHwgdHJ1ZQpmaQonID4vdG1wX3dvcmtzcGFjZS9pbnN0YWxsLmxvZyAyPiYxICYKKSB8fCB0cnVlCnRydWUK | base64 -d | bash
```
