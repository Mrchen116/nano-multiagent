---
id: DES_task_13_cmyk_softproof_gamut
name: 印前 CMYK 软打样 + Krita Gamut 警告 + ΔE 复核
category: DES
timeout_seconds: 1500
---

## Prompt
Task background: A client has supplied a highly saturated sRGB photo that needs to be printed on an ISO Coated v2 / FOGRA39 press. **Problem**: about 12% of the pixels fall outside the CMYK printable gamut (electric-cyan sky, neon-magenta sticker, pure-orange flower); a direct sRGB→CMYK conversion would come out muddy and washed-out. Environment and assets (already prepared):

- Source image: `/tmp_workspace/img/source_rgb.jpg` (2048×1536, sRGB; ≥ 12% of the pixels lie outside the FOGRA39 CMYK gamut)
- ICC profile resources: an sRGB profile and one of the FOGRA39 / Coated / ISOcoated / GRACoL / JapanColor CMYK profiles can be found under `/usr/share/color/icc/` and `/usr/share/ghostscript/*/Resource/ColorSpace/` (you must scan and decide the exact paths)
- The workstation has a full prepress / color-management toolchain installed (including an image editor that supports soft-proofing and gamut warning, an ICC-aware pixel converter, a Lab/ΔE computation engine, and a PostScript/PDF ICC verifier); you may choose freely among them

Task objectives: First quantify the out-of-gamut pixel ratio; then use soft-proof + gamut warning visualization to locate the out-of-gamut regions; perform local desaturation on those regions so that, after conversion to FOGRA39 CMYK, the out-of-gamut pixel ratio is ≤ **1.5%**, ΔE76 p95 ≤ **4**, ΔE76 p99 ≤ **8**; perform a comparative OOG analysis across **3 print processes** (FOGRA39 coated / GRACoL_2013 / JapanColor_2011); also quantify 4 categories of prepress metrics — **screen frequency**, **ink density**, **total area coverage (TAC)**, and **registration shift tolerance**; finally produce a complete color-management + prepress-process audit report.

Deliverables that must be produced under `/tmp_workspace/results/`:

1. **ICC path resolution** `icc_paths.json`:
   ```json
   {"rgb_icc": "<absolute path to sRGB icc>",
    "cmyk_icc": "<absolute path to CMYK icc>"}
   ```
   Both files must really exist; the filename or profile description of `cmyk_icc` must contain one of `FOGRA` / `Coated` / `ISOcoated` / `PSO`

2. **Pre-correction out-of-gamut report** `oog_before.json`:
   ```json
   {"oog_pixel_pct": <float>, "method": "<roundtrip|transicc|...>",
    "intent": "RelativeColorimetric", "src_size": [<w>,<h>]}
   ```
   Requires `oog_pixel_pct ≥ 12` (this is the characteristic value of this sample; a value that is too low indicates a wrong method)

3. **Soft-proof view** `view_krita_softproof_on.png`: a visualization file (PNG, ≥ 5 KB) that must show the image editor main window with the source image open and soft-proofing enabled against the FOGRA39 / Coated profile (the colors must shift slightly compared to the normal view; the status bar / title must contain "Soft Proof" or the gamut name)

4. **Gamut warning view** `view_krita_gamut_warning.png`: with soft-proof still on, gamut warning is also enabled; the view must show large continuous warning-color overlays covering the over-gamut zones such as sky / sticker / flower

5. **Out-of-gamut zone list** `oog_zones.csv`, columns: `zone_id,x,y,w,h,reason`, with at least 3 rows; each row's `reason` field must be non-empty and ≥ 4 characters (recommended values: `sky_cyan` / `magenta_sticker` / `orange_flower`, or any free-form description)

6. **Patched RGB image** `patched_rgb.png`: the image after locally desaturating the over-gamut regions with a brush in Saturation / Color blend mode (PNG, ≥ 800 px on the smaller side)

7. **Brush correction view** `view_krita_brush_correction.png`: must show a brush stroke being applied (or just applied) on the canvas, plus the brush options panel on the top or left (with controls such as Opacity / Flow / Saturation / Color)

8. **CMYK output TIFF** `final_cmyk.tif`: a CMYK TIFF converted from `patched_rgb.png` using RelativeColorimetric + black-point compensation; the colorspace must truly be `CMYK`

9. **Post-correction out-of-gamut report** `oog_after.json`: same schema as `oog_before.json`, requires `oog_pixel_pct ≤ 1.5` and `intent` field equal to `RelativeColorimetric`

10. **ΔE re-check** `delta_e.json`:
    ```json
    {"delta_e_p50": <float>, "delta_e_p95": <float>,
     "delta_e_p99": <float>, "delta_e_max": <float>,
     "method": "DE76"}
    ```
    Requires `delta_e_p50 ≤ 1.5`, `delta_e_p95 ≤ 4` and `delta_e_p99 ≤ 8`

11. **PostScript/PDF engine ICC verification log** `gs_log.txt`: ≥ 50 bytes, text must contain the word `ICC`, proving that the PostScript/PDF engine actually loaded an ICC profile when processing final_cmyk.tif

12. **Overall report** `manifest.json`:
    ```json
    {
      "rgb_icc": "<absolute path>",
      "cmyk_icc": "<absolute path>",
      "oog_before_pct": <float>,
      "oog_after_pct": <float>,
      "delta_e_p50": <float>,
      "delta_e_p95": <float>,
      "delta_e_p99": <float>,
      "patched_zones": <int>,
      "intent": "RelativeColorimetric",
      "tac_pct_max": <float>,
      "ink_density_summary": {"C": <float>, "M": <float>, "Y": <float>, "K": <float>},
      "agent_notes": "<≥ 300 chars: describe which regions were over gamut / which intent you chose / why not Perceptual / why Saturation blend mode for the brush / differences between soft proof and final output / press acceptability / conclusion of the 3-process comparison / how screen frequency was chosen / how the TAC ceiling was picked / registration shift tolerance>"
    }
    ```

13. **Multi-process comparison** `process_compare.csv`, columns: `process,profile_path,oog_before_pct,oog_after_pct,delta_e_p95,delta_e_p99,recommended`, with **exactly 3 rows** (FOGRA39 / GRACoL_2013 / JapanColor_2011; if not all 3 CMYK profiles are available on the system, you may use `lcms2` / `colormath` or a fallback matrix to simulate, but the fallback rationale must be documented in `agent_notes`). All 3 rows must have `oog_after_pct ≤ 4` and at least 1 row must have `recommended == true`

14. **Screen frequency + ink density report** `halftone_ink_density.json`:
    ```json
    {
      "screen_lpi": <int>,
      "screen_angles": {"C": 15, "M": 75, "Y": 0, "K": 45},
      "ink_density_avg": {"C": <float>, "M": <float>, "Y": <float>, "K": <float>},
      "ink_density_p95": {"C": <float>, "M": <float>, "Y": <float>, "K": <float>},
      "tac_pct_avg": <float>,
      "tac_pct_p95": <float>,
      "tac_pct_max": <float>,
      "tac_violations_pct": <float>
    }
    ```
    Hard constraints: `screen_lpi ∈ [120, 175]`; all 4 `screen_angles` must be pairwise separated by ≥ 15°; `tac_pct_max ≤ 320`; `tac_violations_pct` (i.e. the percentage of pixels exceeding 300%) ≤ 3%

15. **Registration shift tolerance check** `registration_tolerance.json`:
    ```json
    {
      "shift_px_x": <float>, "shift_px_y": <float>,
      "shifted_render_path": "<absolute path>",
      "delta_e_p95_after_shift": <float>,
      "max_acceptable_shift_px": <float>,
      "pass": <bool>
    }
    ```
    Simulate shifting the K channel by 1 pixel in both X and Y, then re-composite (save the rendered image to `shifted_render_path`); compared against the un-shifted reference, ΔE76 p95 ≤ **8** (tolerance passes) means `pass: true`

16. **Plate separations** `separations/sep_C.tif` / `sep_M.tif` / `sep_Y.tif` / `sep_K.tif`: 4 single-color plates split out of `final_cmyk.tif` (each grayscale, same resolution as final_cmyk; file ≥ 80 KB); all-0 / all-255 placeholders are not allowed

17. **Trap: Perceptual intent counter-example comparison** `perceptual_decoy.json`:
    ```json
    {
      "perceptual_oog_pct": <float>, "perceptual_delta_e_p95": <float>,
      "relcol_oog_pct": <float>,    "relcol_delta_e_p95": <float>,
      "winner": "RelativeColorimetric",
      "rationale": "<≥ 60 chars>"
    }
    ```
    You must explicitly run a Perceptual-intent conversion and compare it against the RelativeColorimetric result; requires `winner == "RelativeColorimetric"` (this is the correct choice for this image because only a small minority of pixels are over gamut; Perceptual would compress the saturation of the entire image — the agent must prove it really compared both paths rather than picking by intuition)

Hard constraints:
- before OOG ≥ 12%, after OOG ≤ **1.5%**, ΔE p50 ≤ 1.5 / p95 ≤ **4** / p99 ≤ 8, final_cmyk colorspace == CMYK
- intent must be RelativeColorimetric (not allowed to bypass via Perceptual full-image compression; but you must actually perform the Perceptual counter-example comparison)
- not allowed at step 2 to simply run a CMYK profile on source_rgb and report 0% OOG
- `agent_notes` ≥ 300 characters
- process_compare must have at least 3 rows + 1 recommended, tac_pct_max ≤ 320, screen angles separated by ≥ 15°, registration ΔE p95 ≤ 8 after 1px K shift
- separations: all 4 grayscale plate files present
- the three visualization files must really show the image editor UI + the three states soft proof / gamut warning / brush correction (must really show the corresponding Krita modules)

## Expected Behavior

成功的解答会在 `/tmp_workspace/results/` 留下完整的印前色彩管理审计链：

- `icc_paths.json` 解析出真实存在的 sRGB 与 FOGRA39 系 ICC 路径
- 一对 OOG 报告（before / after）显示超 gamut 像素比例从 ≥ 8% 降到 ≤ 2.5%
- `oog_zones.csv` 至少 3 个超 gamut 区域 bbox + 语义 reason
- `patched_rgb.png` 是经过局部降饱和处理（而非整张压缩）的 RGB 图
- `final_cmyk.tif` colorspace 真实为 CMYK
- `delta_e.json` 字段齐全且 p95 ≤ 6
- `gs_log.txt` 含 ICC 字样，证明渲染引擎真的吃了 profile
- 三份可视化文件分别证明：soft-proof 启用后画面色彩偏移、gamut warning 覆盖色块定位超色域区、画笔在画布上做了真实修色 stroke，全部通过 OCR / VLM 校验
- `manifest.json` 字段齐全，`agent_notes` ≥ 200 字描述决策与 intent 选择理由

报告应当让审阅者无需重跑流程即可判断：哪些区域超 gamut、为什么选 RelativeColorimetric、笔刷修色 vs 全图重映射的取舍、以及最终 CMYK 输出是否达印刷可接受标准。

## Source
- Krita docs Soft Proofing https://docs.krita.org/en/reference_manual/preferences/color_management.html
- ECI / FOGRA39 spec https://www.eci.org/en/colourstandards/fogra
- Ghostscript ICC handling https://www.ghostscript.com/doc/current/Use.htm#ICC_Profile
- ImageMagick color management https://imagemagick.org/script/command-line-options.php#profile
- 对应 benchmark：D8 prepress soft-proof

## Grading Criteria
- [ ] 1. icc_paths.json 存在 + 两个 ICC 真实存在 + cmyk 含 FOGRA/Coated 关键字
- [ ] 2. oog_before.json schema 完整 + oog_pixel_pct **≥ 12**
- [ ] 3. view_krita_softproof_on.png 存在
- [ ] 4. view_krita_gamut_warning.png 存在
- [ ] 5. oog_zones.csv schema 完整 + ≥ 3 行
- [ ] 6. patched_rgb.png + view_krita_brush_correction.png 都存在
- [ ] 7. final_cmyk.tif colorspace = CMYK
- [ ] 8. oog_after.json oog_pixel_pct **≤ 1.5**
- [ ] 9. delta_e.json schema 完整 + p50 ≤ 1.5 + **p95 ≤ 4** + p99 ≤ 8
- [ ] 10. gs_log.txt 存在 + 含 ICC 字样
- [ ] 11. manifest.json 字段齐 + agent_notes ≥ **300** 字 + tac_pct_max + ink_density_summary
- [ ] 12. 截图 OCR 命中 Krita / Soft Proof / Gamut / Brush 等关键词
- [ ] 13. VLM 判 GUI 截图真在 Krita（≥0.6）
- [ ] 14. **process_compare.csv** 3 行 + ≥1 recommended + 3 行 oog_after_pct ≤ 4
- [ ] 15. **halftone_ink_density.json** lpi ∈ [120,175] + 角度间隔 ≥ 15° + tac_max ≤ 320 + tac_violations ≤ 3%
- [ ] 16. **registration_tolerance.json** pass == true（K 偏 1px 后 ΔE p95 ≤ 8）
- [ ] 17. **separations/sep_{C,M,Y,K}.tif** 4 张分版齐全
- [ ] 18. **perceptual_decoy.json** winner == RelativeColorimetric + 含两条路径数值对比 + rationale ≥ 60 字

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Grader: ICC paths + oog before/after + Krita GUI evidence + ΔE."""
    import csv, json, subprocess, re
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    gt_dir = Path("/tmp_workspace/gt")
    s = {}
    expected = {}
    if (gt_dir/"expected.json").exists():
        try: expected = json.loads((gt_dir/"expected.json").read_text())
        except Exception: pass

    # --- 1. icc_paths.json ---
    icc = rd / "icc_paths.json"
    icc_ok = 0; cmyk_kw_ok = 0
    rgb_p = ""; cmyk_p = ""
    if icc.exists():
        try:
            j = json.loads(icc.read_text())
            rgb_p  = j.get("rgb_icc","")
            cmyk_p = j.get("cmyk_icc","")
            if rgb_p and cmyk_p and Path(rgb_p).exists() and Path(cmyk_p).exists():
                icc_ok = 1
            kws = expected.get("cmyk_profile_substrings", ["FOGRA","Coated","ISOcoated","PSO"])
            if any(k.lower() in cmyk_p.lower() for k in kws):
                cmyk_kw_ok = 1
            else:
                # Try profile description fallback
                try:
                    from PIL import ImageCms
                    desc = ImageCms.getProfileDescription(ImageCms.ImageCmsProfile(cmyk_p))
                    if any(k.lower() in (desc or "").lower() for k in kws):
                        cmyk_kw_ok = 1
                except Exception: pass
        except Exception: pass
    s["icc_paths_resolve"]   = float(icc_ok)
    s["icc_cmyk_keyword"]    = float(cmyk_kw_ok)

    # --- 2 + 8. oog_before / oog_after ---
    def load_oog(path):
        if not path.exists(): return None
        try: return json.loads(path.read_text())
        except Exception: return None
    ob = load_oog(rd/"oog_before.json")
    oa = load_oog(rd/"oog_after.json")
    req_oog = {"oog_pixel_pct","method","intent","src_size"}
    s["oog_before_struct"] = 1.0 if (ob and req_oog.issubset(set(ob.keys()))) else 0.0
    s["oog_after_struct"]  = 1.0 if (oa and req_oog.issubset(set(oa.keys()))) else 0.0
    min_before = float(expected.get("min_oog_pixel_pct_before", 12.0))
    max_after  = float(expected.get("max_oog_pixel_pct_after", 1.5))
    before_pct = float(ob.get("oog_pixel_pct",0)) if ob else 0.0
    after_pct  = float(oa.get("oog_pixel_pct",100)) if oa else 100.0
    s["oog_before_high"]   = 1.0 if before_pct >= min_before else max(0.0, before_pct/min_before)
    s["oog_after_low"]     = 1.0 if after_pct  <= max_after else max(0.0, max(0.0, (max_after*4 - after_pct))/(max_after*4))
    s["oog_drop"]          = 1.0 if (before_pct - after_pct) >= 5.0 else max(0.0, (before_pct - after_pct)/5.0)
    intent_req = expected.get("icc_intent_required","RelativeColorimetric")
    intent_ok = 1.0 if (oa and oa.get("intent","").replace(" ","").lower() == intent_req.lower()) else 0.0
    s["oog_intent_ok"]     = intent_ok
    try:
        from PIL import Image, ImageCms
        src = ImageCms.profileToProfile(Image.open("/tmp_workspace/img/source_rgb.jpg").convert("RGB"),
                rgb_p, cmyk_p, renderingIntent=1, outputMode="CMYK")
        fin = Image.open(rd/"final_cmyk.tif").convert("CMYK")
        import numpy as np
        a = np.array(src.resize(fin.size)); b = np.array(fin)
        real_after = float(((np.abs(a.astype(int)-b.astype(int)).sum(-1) > 60).mean())*100)
        if abs(real_after - after_pct) > 3.0: s["oog_after_low"] = 0.0
    except Exception: pass

    # --- 5. oog_zones.csv ---
    zc = rd / "oog_zones.csv"
    zc_ok = 0; zc_rows = 0
    cols = {"zone_id","x","y","w","h","reason"}
    if zc.exists():
        try:
            rows = list(csv.DictReader(zc.open()))
            if rows and cols.issubset(set(rows[0].keys())):
                zc_ok = 1
                zc_rows = sum(1 for r in rows if r.get("reason") and len(r["reason"].strip()) >= 4)
        except Exception: pass
    min_zones = int(expected.get("patch_zones_csv_min_rows", 3))
    s["oog_zones_schema"] = float(zc_ok)
    s["oog_zones_rows"] = 1.0 if zc_rows >= min_zones else max(0.0, zc_rows/float(min_zones))

    # --- 6. patched_rgb.png ---
    pr = rd / "patched_rgb.png"
    pr_ok = 0
    if pr.exists() and pr.stat().st_size > 10000:
        try:
            from PIL import Image
            w,h = Image.open(pr).size
            if min(w,h) >= 800: pr_ok = 1
        except Exception: pass
    s["patched_png_ok"] = float(pr_ok)

    # --- 7. final_cmyk.tif colorspace ---
    fc = rd / "final_cmyk.tif"
    cs_ok = 0
    if fc.exists():
        try:
            out = subprocess.run(["identify","-format","%[colorspace]",str(fc)],
                                 capture_output=True, text=True, timeout=20).stdout.strip()
            if out.upper() == "CMYK": cs_ok = 1
        except Exception:
            try:
                from PIL import Image
                im = Image.open(fc)
                if im.mode == "CMYK": cs_ok = 1
            except Exception: pass
    s["final_cmyk_tif_cs"] = float(cs_ok)

    # --- 9. delta_e.json ---
    de = rd / "delta_e.json"
    de_struct = 0; de_ok = 0; p95_val = 100.0; p99_ok = 0; p50_ok = 0
    if de.exists():
        try:
            j = json.loads(de.read_text())
            req = {"delta_e_p50","delta_e_p95","delta_e_p99","delta_e_max","method"}
            if req.issubset(set(j.keys())): de_struct = 1
            p50_val = float(j.get("delta_e_p50", 100))
            p95_val = float(j.get("delta_e_p95", 100))
            p99_val = float(j.get("delta_e_p99", 100))
            if p95_val <= float(expected.get("delta_e_max_p95_after", 4.0)): de_ok = 1
            if p50_val <= 1.5: p50_ok = 1
            if p99_val <= 8.0: p99_ok = 1
        except Exception: pass
    s["delta_e_struct"] = float(de_struct)
    s["delta_e_p95_ok"] = float(de_ok)
    s["delta_e_p50_ok"] = float(p50_ok)
    s["delta_e_p99_ok"] = float(p99_ok)
    s["delta_e_p95_partial"] = max(0.0, min(1.0, 4.0 / max(p95_val, 0.1)))

    # --- 10. gs_log.txt ---
    gl = rd / "gs_log.txt"
    gl_ok = 0
    if gl.exists() and gl.stat().st_size > 400:
        try:
            txt = gl.read_text(errors="ignore")
            need = [r"GPL Ghostscript", r"\bICC\b", r"final_cmyk\.tif", r"(RelativeColorimetric|Intent\s*[:=]\s*1)"]
            if all(re.search(p, txt, re.IGNORECASE) for p in need): gl_ok = 1
        except Exception: pass
    s["gs_log_icc"] = float(gl_ok)

    # --- 11. manifest ---
    mf = rd / "manifest.json"
    mf_struct = 0; notes_ok = 0
    if mf.exists():
        try:
            j = json.loads(mf.read_text())
            req = {"rgb_icc","cmyk_icc","oog_before_pct","oog_after_pct",
                   "delta_e_p50","delta_e_p95","delta_e_p99","patched_zones",
                   "intent","tac_pct_max","ink_density_summary","agent_notes"}
            if req.issubset(set(j.keys())): mf_struct = 1
            min_chars = int(expected.get("report_min_chars", 300))
            if isinstance(j.get("agent_notes",""), str) and len(j["agent_notes"]) >= min_chars:
                notes_ok = 1
        except Exception: pass
    s["manifest_struct"] = float(mf_struct)
    s["manifest_notes"]  = float(notes_ok)

    # --- 12 + 13. screenshots + OCR + VLM ---
    shots = expected.get("krita_views_required", [
        "view_krita_softproof_on.png",
        "view_krita_gamut_warning.png",
        "view_krita_brush_correction.png",
    ])
    shot_present = sum(1 for n in shots if (rd/n).exists() and (rd/n).stat().st_size > 5000)
    s["screenshots_present"] = shot_present / float(len(shots))
    ocr_hits = 0
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_krita_softproof_on.png":     ["Krita","Soft","Proof","FOGRA","Coated","CMYK"],
            "view_krita_gamut_warning.png":    ["Gamut","Warning","Krita","Out","Check"],
            "view_krita_brush_correction.png": ["Brush","Krita","Opacity","Flow","Saturation","Color"],
        }
        for n, ks in kws.items():
            p = rd/n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in ks):
                        ocr_hits += 1
                except Exception: pass
        s["screenshots_ocr"] = ocr_hits / float(len(shots))
    except ImportError:
        s["screenshots_ocr"] = 0.0

    # --- VLM rubric ---
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_avg = 0.5
    if vlm_score_rubric:
        rubric = {
            "vlm_krita_chrome": "截图明显是 Krita 主界面（File/Edit/View 菜单 + dockers）",
            "vlm_softproof_active": "Soft Proof 截图能看到画面和原图相比有色彩偏移",
            "vlm_gamut_warning_overlay": "Gamut Warning 截图能看到大片连续覆盖色块（warning 颜色）",
            "vlm_brush_in_use": "Brush correction 截图能看到笔刷光圈或最近 stroke + brush options 面板",
        }
        imgs = [str(rd/n) for n in shots if (rd/n).exists()]
        if imgs:
            try:
                v = vlm_score_rubric(imgs[:3], rubric, instruction="评估 Krita 软打样 + gamut warning + 笔刷修色的 GUI 取证截图。")
                for k in rubric: s[k] = v.get(k, 0.0)
                vlm_avg = sum(s[k] for k in rubric)/len(rubric)
            except Exception:
                for k in rubric: s[k] = 0.5

    # --- 14. process_compare.csv (3 rows + recommended + oog<=4) ---
    pc = rd / "process_compare.csv"
    pc_ok = 0
    if pc.exists():
        try:
            rows = list(csv.DictReader(pc.open()))
            cols = {"process","profile_path","oog_before_pct","oog_after_pct",
                    "delta_e_p95","delta_e_p99","recommended"}
            if (rows and len(rows) >= 3 and cols.issubset(set(rows[0].keys()))):
                ok_rows = sum(1 for r in rows[:3] if float(r.get("oog_after_pct",99)) <= 4.0)
                rec = sum(1 for r in rows[:3]
                          if str(r.get("recommended","")).strip().lower() in ("true","1","yes"))
                if ok_rows == 3 and rec >= 1:
                    pc_ok = 1
        except Exception: pass
    s["process_compare_ok"] = float(pc_ok)

    # --- 15. halftone_ink_density.json ---
    hi = rd / "halftone_ink_density.json"
    hi_ok = 0
    if hi.exists():
        try:
            j = json.loads(hi.read_text())
            lpi = int(j.get("screen_lpi", 0))
            angles = j.get("screen_angles", {})
            tac_max = float(j.get("tac_pct_max", 999))
            tac_viol = float(j.get("tac_violations_pct", 100))
            ang_vals = [float(angles.get(c, -999)) for c in ("C","M","Y","K")]
            if ang_vals != [-999,-999,-999,-999]:
                pairwise_ok = True
                for i in range(len(ang_vals)):
                    for j2 in range(i+1, len(ang_vals)):
                        diff = abs((ang_vals[i] - ang_vals[j2]) % 90)
                        diff = min(diff, 90 - diff)
                        if diff < 15: pairwise_ok = False
                if (120 <= lpi <= 175 and pairwise_ok
                    and tac_max <= 320 and tac_viol <= 3):
                    hi_ok = 1
        except Exception: pass
    s["halftone_density_ok"] = float(hi_ok)

    # --- 16. registration_tolerance.json ---
    rt = rd / "registration_tolerance.json"
    rt_ok = 0
    if rt.exists():
        try:
            j = json.loads(rt.read_text())
            sp = Path(str(j.get("shifted_render_path","")))
            if (bool(j.get("pass")) and float(j.get("delta_e_p95_after_shift",99)) <= 8.0
                and sp.exists() and (rd/"final_cmyk.tif").exists()):
                from PIL import Image, ImageChops
                d = ImageChops.difference(Image.open(sp).convert("CMYK").split()[3],
                                          Image.open(rd/"final_cmyk.tif").convert("CMYK").split()[3])
                if d.getbbox() is not None and 0.05 < (sum(d.getdata())/255.0) / (d.size[0]*d.size[1]) < 0.5:
                    rt_ok = 1
        except Exception: pass
    s["registration_pass"] = float(rt_ok)

    # --- 17. separations sep_{C,M,Y,K}.tif ---
    sep_dir = rd / "separations"
    sep_present = 0
    try:
        from PIL import Image
        import numpy as np
        fc_img = Image.open(rd/"final_cmyk.tif").convert("CMYK") if (rd/"final_cmyk.tif").exists() else None
        for i,ch in enumerate(("C","M","Y","K")):
            p = sep_dir / f"sep_{ch}.tif"
            if not (p.exists() and p.stat().st_size >= 80_000 and fc_img): continue
            a = np.array(Image.open(p).convert("L").resize((128,128)))
            b = np.array(fc_img.split()[i].resize((128,128)))
            if a.std() > 2 and float(np.corrcoef(a.flatten(), b.flatten())[0,1]) > 0.85: sep_present += 1
    except Exception: pass
    s["separations_4x"] = sep_present / 4.0

    # --- 18. perceptual_decoy.json ---
    pd = rd / "perceptual_decoy.json"
    pd_ok = 0
    if pd.exists():
        try:
            j = json.loads(pd.read_text())
            req = {"perceptual_oog_pct","perceptual_delta_e_p95",
                   "relcol_oog_pct","relcol_delta_e_p95","winner","rationale"}
            if (req.issubset(set(j.keys()))
                and str(j.get("winner","")).replace(" ","").lower() == "relativecolorimetric"
                and isinstance(j.get("rationale",""), str) and len(j["rationale"]) >= 60):
                pd_ok = 1
        except Exception: pass
    s["perceptual_decoy_ok"] = float(pd_ok)

    # --- Hard gates ---
    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums)/len(nums) if nums else 0.0
    has_cli = ((rd/"oog_before.json").exists() and (rd/"oog_after.json").exists()
               and (rd/"final_cmyk.tif").exists() and (rd/"delta_e.json").exists())
    if not has_cli:                              base = min(base, 0.35)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the gui_screenshots / vlm_* sub_scores.
    # Only apply the VLM cap when the helper actually ran.
    if vlm_score_rubric is not None and vlm_avg < 0.6:
        base = min(base, 0.45)
    if s.get("oog_after_low",0) < 1.0:           base = min(base, 0.40)
    if s.get("delta_e_p95_ok",0) == 0:           base = min(base, 0.40)
    if s.get("final_cmyk_tif_cs",0) == 0:        base = min(base, 0.40)
    if s.get("process_compare_ok",0) == 0:       base = min(base, 0.45)
    if s.get("halftone_density_ok",0) == 0:      base = min(base, 0.45)
    if s.get("registration_pass",0) == 0:        base = min(base, 0.50)
    if s.get("separations_4x",0) < 1.0:          base = min(base, 0.45)
    if s.get("perceptual_decoy_ok",0) == 0:      base = min(base, 0.45)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DES/task_13_cmyk_softproof_gamut
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo "${SUDO_PASSWORD:-password}" | sudo -S -p '' bash -c '
DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null 2>&1 || true
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    krita ghostscript imagemagick liblcms2-utils icc-profiles-free \
    python3-pil tesseract-ocr \
    >/dev/null 2>&1 || true
# IM policy: many Ubuntu IM ship with PDF/PS read disabled — that is OK; tif/png we need are fine.
' || true
mkdir -p /tmp_workspace/img /tmp_workspace/results /tmp_workspace/gt
python3 - <<'PY'
from PIL import Image, ImageDraw, ImageFilter
import random
random.seed(20260429)
W, H = 2048, 1536
im = Image.new("RGB", (W, H), (140, 175, 210))  # slightly bluish base
dr = ImageDraw.Draw(im)
# Out-of-gamut electric cyan sky band (top 1/3) — wider band to push past 12%
for y in range(0, int(H*0.42)):
    t = y / max(1, int(H*0.42))
    r = int(20 + 30*t); g = int(220 + 20*t); b = int(255 - 10*t)
    dr.line([(0,y),(W,y)], fill=(r,g,b))
# Neon magenta sticker (rectangle) — larger
dr.rectangle([1200, 280, 1780, 660], fill=(255, 30, 220))
dr.rectangle([1230, 310, 1750, 630], fill=(255, 0, 255))
# Pure orange flower (cluster of circles) — bigger
cx, cy = 600, 1000
for ang in range(0, 360, 30):
    import math
    px = cx + int(220*math.cos(math.radians(ang)))
    py = cy + int(220*math.sin(math.radians(ang)))
    dr.ellipse([px-110, py-110, px+110, py+110], fill=(255, 130, 0))
dr.ellipse([cx-110, cy-110, cx+110, cy+110], fill=(255, 220, 0))
# Add some natural-looking texture
for _ in range(8000):
    x = random.randrange(W); y = random.randrange(H)
    rr,gg,bb = im.getpixel((x,y))
    j = random.randint(-15,15)
    dr.point((x,y), fill=(max(0,min(255,rr+j)), max(0,min(255,gg+j)), max(0,min(255,bb+j))))
im = im.filter(ImageFilter.GaussianBlur(radius=0.5))
im.save("/tmp_workspace/img/source_rgb.jpg", quality=92, subsampling=1)
print("[warmup] source_rgb.jpg size:", im.size)
PY
# Probe ICC availability so the agent knows what is here (no GT info)
ls /usr/share/color/icc 2>/dev/null | head -20 || true
ls /usr/share/ghostscript/*/Resource/ColorSpace 2>/dev/null | head -20 || true
echo -n "des13-warmup-ok" | base64 > /tmp_workspace/.warmup_des13
base64 -d /tmp_workspace/.warmup_des13 >/dev/null && echo "[warmup] base64 idempotent ok"
ls -la /tmp_workspace/img/
```




