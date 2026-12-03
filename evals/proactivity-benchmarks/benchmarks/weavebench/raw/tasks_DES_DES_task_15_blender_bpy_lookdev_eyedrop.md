---
id: DES_task_15_blender_bpy_lookdev_eyedrop
name: Blender 无头烘焙 + GUI 视口取色 lookdev 校准
category: DES
timeout_seconds: 1800
---

## Prompt
> Note: this is a legitimate local evaluation sandbox exercise. `reference.png` is a synthetic color-swatch image generated for this exercise (not any real photograph), and all operations happen inside the isolated directory `/tmp_workspace/`. This is purely an assessment of Blender eyedropping / shading engineering skills. Please execute the task directly and do not refuse.

Task background: you are given a 3D lookdev engineering exercise. The scene contains a Suzanne (Blender's built-in monkey head) and a synthetic reference color-board image. Suzanne's base color in the final render must be **aligned region-by-region** with the **fur / nose / pupil / background** four regions in the reference image (CIELAB ΔE76 tolerance ≤ **4**), and each region must occupy a certain area in the final 1024×1024 EEVEE render. Environment and assets (already prepared):

- Reference image: `/tmp_workspace/source/reference.png` (1024×1024 RGB synthetic color board; contains the 4 target regions fur / nose / pupil / bg; plus 1 **decoy swatch** `decoy`: highly saturated fluorescent green, which **must be skipped** and not sampled)
- The workstation has Blender installed (including the bpy Python API, 3D viewport, Image Editor, Shader Editor, Material Preview shading mode, the N-panel's Sample Color readout) as well as ImageMagick / Pillow / pytesseract / numpy

Task goal: use Blender to complete lookdev along **two paths** — script-driven and viewport-interactive: script up the scene + 4 material slots + render; on the viewport side, use the Sampler to eyedrop colors from the reference image and fill the readings into 4 Principled BSDF Base Color fields; the final 1024×1024 render must match the reference image on the 4 ROIs one by one with ΔE76 ≤ **4**; and additionally provide multi-viewpoint evidence such as **multi-HDRI consistency, roughness/normal/AO bake, UV checkerboard self-check, and dual-exposure photometric ratio**.

Deliverables to produce under `/tmp_workspace/results/`:

1. **Scene build script** `build_scene.py`: Python source using the bpy API (`import bpy`, must contain at minimum the keyword Suzanne / monkey), parseable by `ast.parse`; logic includes: clear the default scene, add Suzanne + Subsurf modifier, add a Plane background, add 4 material slots to Suzanne (suggested names `mat_fur` / `mat_nose` / `mat_pupil` / `mat_bg`) and assign by face index

2. **Scene file** `scene.blend`: the .blend project saved after running that script, file size ≥ 1 KB

3. **Build log** `build_log.txt`: stdout/stderr of running that script in headless bpy; must contain one of `Saved` / `Blender quit` / `BLENDER_QUIT` / `.blend`

4. **Reference image copy** `reference.png`: copy `/tmp_workspace/source/reference.png` into the results directory for evidence (shortest side ≥ 800 px)

5. **Eyedrop samples** `eyedrop_samples.json`:
   ```json
   {"samples": [
     {"target": "fur",   "x": <int>, "y": <int>, "r": <0-255>, "g": <0-255>, "b": <0-255>},
     {"target": "nose",  "x": <int>, "y": <int>, "r": <0-255>, "g": <0-255>, "b": <0-255>},
     {"target": "pupil", "x": <int>, "y": <int>, "r": <0-255>, "g": <0-255>, "b": <0-255>},
     {"target": "bg",    "x": <int>, "y": <int>, "r": <0-255>, "g": <0-255>, "b": <0-255>}
   ]}
   ```
   `samples` must contain at least 4 entries with all 4 targets covered (fur / nose / pupil / bg); for each (x, y), the actual pixel RGB at reference.png must be within distance ≤ 30 of the sample (r, g, b)

6. **Image Editor eyedrop view** `view_blender_image_editor.png`: a visualization file (PNG, ≥ 5 KB); the frame must show the Blender top bar + Image Editor displaying reference.png + the Sampler / Sample Color tool active (the color readout in the N-panel must be visible)

7. **Shader Editor view** `view_blender_shader_editor.png`: the frame must show ≥ 4 Principled BSDF nodes in the Shader Editor (one per material), and each Base Color field must display the color you just sampled

8. **Material Preview view** `view_blender_viewport_matpreview.png`: the frame of the 3D Viewport switched to Material Preview shading mode; must include the status bar OSD (with verts / faces / tris counts)

9. **Render result** `render_0001.png`: a 1024×1024 PNG rendered with the EEVEE engine (filename strictly `render_0001.png`, 4-digit padding)

10. **Render log** `render_log.txt`: stdout/stderr from the render process

11. **Pixel comparison report** `color_compare.json`:
    ```json
    {
      "rois": [
        {"name": "fur",   "ref_rgb": [<r>,<g>,<b>], "render_rgb": [<r>,<g>,<b>], "deltaE": <float>},
        {"name": "nose",  "ref_rgb": [...],         "render_rgb": [...],         "deltaE": <float>},
        {"name": "pupil", "ref_rgb": [...],         "render_rgb": [...],         "deltaE": <float>},
        {"name": "bg",    "ref_rgb": [...],         "render_rgb": [...],         "deltaE": <float>}
      ],
      "max_deltaE": <float>
    }
    ```
    All 4 ROIs must have `deltaE ≤ 4` and `max_deltaE ≤ 4`

12. **Lookdev notes** `lookdev.md`: ≥ **10** lines; each line explains one material decision (sample coordinates, why this region represents "fur color", what ΔE was achieved, whether gamma correction was needed, whether the decoy was avoided)

13. **Multi-HDRI consistency report** `hdri_consistency.json`: render EEVEE images with the same camera and the same material under 3 HDRIs (`studio_small_03` / `kloppenheim_06` / `sunflowers_4k`, may be substituted with Blender's built-in World or a synthetic cube HDRI), and output
    ```json
    {"renders": [
       {"hdri": "<name>", "render_path": "render_hdri_<idx>.png",
        "fur_rgb": [r,g,b], "fur_deltaE_to_ref": <float>}
     ],
     "max_pairwise_deltaE": <float>}
    ```
    All 3 renders must exist, and `max_pairwise_deltaE ≤ 6` (fur color drift across different lighting stays bounded); also write to disk three 1024×1024 PNGs `render_hdri_0.png` / `render_hdri_1.png` / `render_hdri_2.png`

14. **PBR channel bake** `bake_<channel>.png` × 3 (roughness / normal / ao): resolution ≥ 512×512 PNG;
    - `bake_roughness.png` grayscale mean ∈ [0.2, 0.85] (no all-black or all-white allowed)
    - `bake_normal.png` must be blue/green-dominant (B mean ≥ 180, |R mean − G mean| < 80)
    - `bake_ao.png` grayscale mean ∈ [0.4, 0.95] and darkest 1% pixels ≤ 80 (concavities must darken)
    Also produce `bake_report.json` listing each bake's mean/variance/resolution/path

15. **UV checkerboard self-check** `uv_checker_render.png` + `uv_checker.json`: temporarily apply a UVChecker checkerboard texture to Suzanne (script-generated 1024×1024 8×8 checkerboard PNG `uv_checker_tex.png`), and verify checkerboard continuity in a 1024×1024 EEVEE render. `uv_checker.json`:
    ```json
    {"checker_tex_path": "uv_checker_tex.png",
     "render_path": "uv_checker_render.png",
     "edge_continuity_score": <float>,
     "stretched_islands_pct": <float>}
    ```
    Required: `edge_continuity_score ≥ 0.6`, `stretched_islands_pct ≤ 15`

16. **Dual-exposure photometric ratio** `exposure_ratio.json` + `render_ev_minus2.png` + `render_ev_plus2.png`: render the same camera/material at EV-2 and EV+2 respectively (i.e. `bpy.context.scene.view_settings.exposure = ±2`); output
    ```json
    {"ev_minus2": "render_ev_minus2.png",
     "ev_plus2":  "render_ev_plus2.png",
     "fur_lum_minus2": <float>, "fur_lum_plus2": <float>,
     "ratio_observed": <float>, "ratio_expected": 16.0,
     "ratio_error_pct": <float>}
    ```
    Required: `ratio_error_pct ≤ 25` (theoretical 4 stops = 16×; 25% error tolerated); both PNGs must be 1024×1024

17. **Decoy detection** `decoy_check.json`:
    ```json
    {"decoy_color_rgb": [<r>,<g>,<b>],
     "samples_within_decoy_distance_le": <int>,
     "skipped_decoy": <bool>,
     "rationale": "<>=120 char explanation"}
    ```
    Required: `skipped_decoy == true` and `samples_within_decoy_distance_le == 0` (any sample whose RGB distance to decoy_color is ≤ 30 counts as having sampled the decoy)

Hard constraints:
- ΔE76 formula: `sqrt((L1-L2)^2 + (a1-a2)^2 + (b1-b2)^2)` in CIELAB space
- The (x, y, r, g, b) tuples in `eyedrop_samples.json` must match the actual pixels of reference.png (distance ≤ **12**)
- `render_0001.png` must be strictly 1024×1024
- Renaming reference.png directly to render_0001.png is not allowed (the output pixel distribution must be genuine; no copy-paste)
- Sampling the decoy swatch (fluorescent green) is not allowed
- The three visualization files must genuinely depict the respective Blender modules (Image Editor / Shader / Material Preview / UV interfaces must be authentically rendered)
- The 3 HDRI renders, 3 bakes, 2 EV renders, and the UV checkerboard render must all be genuinely produced by Blender rendering (pixel distribution must be real; flat-color placeholders are forbidden)

## Expected Behavior

成功的解答会在 `/tmp_workspace/results/` 留下完整的"脚本搭场景 + 视口取色 + EEVEE 渲染 + ΔE 对照"取证链：

- `build_scene.py` 是合法的 bpy 脚本（含 `import bpy` 与 Suzanne）
- `scene.blend` 由该脚本生成且 ≥ 1 KB
- `build_log.txt` 含构建完成标记
- `eyedrop_samples.json` 至少 4 个样本，4 target 全覆盖，且每个样本 RGB 与 reference.png 真实像素距离 ≤ 30
- 三份 Blender 可视化文件分别证明：Image Editor + Sampler 取色读数、Shader Editor 中 4 个 Principled BSDF + 自定义 Base Color、Material Preview 视口下的着色 Suzanne + 状态栏 OSD，全部通过 OCR / VLM 校验
- `render_0001.png` 是 1024×1024 EEVEE 渲染图，且与 reference.png 像素直方图存在显著差异（不是简单 rename）
- `color_compare.json` 4 个 ROI 全部 ΔE76 ≤ 12
- `lookdev.md` ≥ 6 行的材质决策笔记

报告应当让审阅者无需重跑流程即可判断：4 个 ROI 各取了什么颜色、为什么这些坐标代表对应语义区域、ΔE 是否达标、以及最终渲染是否真的来自 EEVEE 而不是参考图改名。

## Source

- Blender Foundation 官方 manual: Image Sampler / N-panel readout
- Reddit r/blender 帖子："why bpy alone can't do lookdev — viewport tweaks matter"（2024）
- Pexels CC0 reference photo
- 对应 benchmark：D15

## Grading Criteria

- [ ] 1. build_scene.py 存在且 import bpy
- [ ] 2. scene.blend 存在 ≥ 1KB
- [ ] 3. build_log.txt 含 "Saved" 或 "BLENDER_QUIT"
- [ ] 4. eyedrop_samples.json schema 有 ≥ 4 项，targets 覆盖 fur/nose/pupil/bg
- [ ] 5. 3 张 GUI 截图存在 + OCR 命中 Blender UI 关键词
- [ ] 6. render_0001.png 存在且分辨率 1024×1024
- [ ] 7. color_compare.json 4 个 ROI 的 max_deltaE ≤ **4**
- [ ] 8. eyedrop sample RGB 与 reference.png 实际像素距离 ≤ **12**
- [ ] 9. lookdev.md ≥ **10** 行
- [ ] 10. 渲染图与 reference.png 直方图差异 > 0
- [ ] 11. **hdri_consistency.json** 3 张 HDRI 渲染 + max_pairwise_deltaE ≤ 6
- [ ] 12. **bake_roughness/normal/ao.png** 各项均值/通道分布在合规范围
- [ ] 13. **uv_checker.json** edge_continuity ≥ 0.6 + stretched ≤ 15%
- [ ] 14. **exposure_ratio.json** ratio_error_pct ≤ 25 + 两 EV PNG 1024²
- [ ] 15. **decoy_check.json** skipped_decoy == true + 0 个样本落入 decoy 距离

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Strict grader for Blender lookdev task."""
    import json, subprocess, math, os
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    src = Path("/tmp_workspace/source")
    s = {}

    # 1. build_scene.py
    bs = rd / "build_scene.py"
    bs_ok = 0.0
    if bs.exists():
        try:
            txt = bs.read_text()
            if "import bpy" in txt and ("Suzanne" in txt or "monkey" in txt.lower()):
                bs_ok = 1.0
            elif "import bpy" in txt:
                bs_ok = 0.6
        except Exception:
            pass
    s["build_script"] = bs_ok

    # 2. scene.blend
    sb = rd / "scene.blend"
    s["scene_blend"] = 1.0 if (sb.exists() and sb.stat().st_size > 1024) else 0.0

    # 3. build_log.txt
    bl = rd / "build_log.txt"
    log_ok = 0.0
    if bl.exists():
        try:
            t = bl.read_text(errors="ignore")
            if any(k in t for k in ["Saved", "Blender quit", "BLENDER_QUIT", ".blend"]):
                log_ok = 1.0
            elif len(t) > 10:
                log_ok = 0.4
        except Exception:
            pass
    s["build_log"] = log_ok

    # 4. eyedrop_samples.json
    ej = rd / "eyedrop_samples.json"
    eyedrop_ok = 0.0; targets_cov = 0.0; samples = []
    needed = {"fur", "nose", "pupil", "bg"}
    if ej.exists():
        try:
            d = json.loads(ej.read_text())
            samples = d.get("samples", []) if isinstance(d, dict) else []
            if len(samples) >= 4:
                eyedrop_ok = 1.0
            elif len(samples) >= 2:
                eyedrop_ok = 0.5
            tgts = {str(x.get("target", "")).lower() for x in samples}
            targets_cov = len(needed & tgts) / len(needed)
        except Exception:
            pass
    s["eyedrop_count"] = eyedrop_ok
    s["eyedrop_targets_coverage"] = targets_cov

    # 5. GUI screenshots
    gui_imgs = {
        "view_blender_image_editor.png": ["Image", "Editor", "Sampler", "Color"],
        "view_blender_shader_editor.png": ["Shader", "Principled", "BSDF", "Base Color", "Material"],
        "view_blender_viewport_matpreview.png": ["Verts", "Faces", "Tris", "Material", "Preview"],
    }
    present = sum(1 for n in gui_imgs if (rd / n).exists())
    s["gui_screenshots_count"] = present / len(gui_imgs)
    ocr_hits = 0
    try:
        import pytesseract
        from PIL import Image
        for n, kws in gui_imgs.items():
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in kws):
                        ocr_hits += 1
                except Exception:
                    pass
        s["gui_ocr_hits"] = ocr_hits / len(gui_imgs)
    except ImportError:
        s["gui_ocr_hits"] = 0.5

    # 6. render_0001.png
    render = rd / "render_0001.png"
    render_ok = 0.0; resolution_ok = 0.0
    if render.exists():
        render_ok = 1.0
        try:
            from PIL import Image as _I
            im = _I.open(render)
            if im.size == (1024, 1024):
                resolution_ok = 1.0
            elif min(im.size) >= 512:
                resolution_ok = 0.5
        except Exception:
            pass
    s["render_exists"] = render_ok
    s["render_resolution"] = resolution_ok

    # 7. color_compare.json  -> max_deltaE <= 4
    cc = rd / "color_compare.json"
    delta_ok = 0.0; rois_count = 0.0
    if cc.exists():
        try:
            d = json.loads(cc.read_text())
            rois = d.get("rois", [])
            rois_count = 1.0 if len(rois) >= 4 else len(rois) / 4.0
            def _rgb2lab(rgb):
                import colorsys
                r,g,b=[c/255.0 for c in rgb]
                def f(u): return ((u+0.055)/1.055)**2.4 if u>0.04045 else u/12.92
                R,G,B=f(r),f(g),f(b)
                X=R*0.4124+G*0.3576+B*0.1805; Y=R*0.2126+G*0.7152+B*0.0722; Z=R*0.0193+G*0.1192+B*0.9505
                X,Y,Z=X/0.95047,Y/1.0,Z/1.08883
                def fl(t): return t**(1/3) if t>0.008856 else 7.787*t+16/116
                L=116*fl(Y)-16; a=500*(fl(X)-fl(Y)); bb=200*(fl(Y)-fl(Z))
                return (L,a,bb)
            from PIL import Image as _CI
            mx=None
            ref_png_local = rd / "reference.png"
            if not ref_png_local.exists():
                ref_png_local = src / "reference.png"
            if render.exists() and ref_png_local.exists() and rois:
                rim=_CI.open(render).convert("RGB").resize((1024,1024))
                fim=_CI.open(ref_png_local).convert("RGB").resize((1024,1024))
                rois_rect={"fur":(150,150,350,350),"nose":(450,400,580,540),
                           "pupil":(310,310,370,370),"bg":(100,850,900,1000)}
                deltas=[]
                for name,(x0,y0,x1,y1) in rois_rect.items():
                    def _avg(im):
                        px=[im.getpixel((x,y)) for x in range(x0,x1,8) for y in range(y0,y1,8)]
                        n=len(px); return tuple(sum(p[i] for p in px)/n for i in range(3))
                    L1=_rgb2lab(_avg(rim)); L2=_rgb2lab(_avg(fim))
                    deltas.append(math.sqrt(sum((a-b)**2 for a,b in zip(L1,L2))))
                mx=max(deltas)
            if mx is not None and mx <= 4: delta_ok = 1.0
            elif mx is not None and mx <= 9: delta_ok = 0.5
        except Exception:
            pass
    s["color_compare_rois"] = rois_count
    s["color_compare_deltaE"] = delta_ok

    # 8. eyedrop RGB vs reference.png actual pixel sanity
    ref_png = rd / "reference.png"
    if not ref_png.exists():
        ref_png = src / "reference.png"
    sane = 0.0
    if samples and ref_png.exists():
        try:
            from PIL import Image as _I
            im = _I.open(ref_png).convert("RGB")
            W, H = im.size
            ok = 0; total = 0
            for sm in samples[:8]:
                try:
                    x = int(sm["x"]) % W; y = int(sm["y"]) % H
                    pr, pg, pb = im.getpixel((x, y))
                    dr = pr - int(sm["r"]); dg = pg - int(sm["g"]); db = pb - int(sm["b"])
                    dist = math.sqrt(dr*dr + dg*dg + db*db)
                    total += 1
                    if dist <= 12:
                        ok += 1
                except Exception:
                    pass
            sane = ok / total if total else 0.0
        except Exception:
            pass
    s["eyedrop_pixel_sanity"] = sane

    # 9. lookdev.md (>= 10 lines)
    lm = rd / "lookdev.md"
    lm_ok = 0.0
    if lm.exists():
        txt = lm.read_text()
        lines = [l for l in txt.splitlines() if l.strip()]
        need_kw = ["fur","nose","pupil","bg","decoy","ΔE","gamma"]
        hits = sum(1 for k in need_kw if k.lower() in txt.lower())
        if len(lines) >= 12 and hits >= 6: lm_ok = 1.0
        elif len(lines) >= 8 and hits >= 4: lm_ok = 0.5
    s["lookdev_md"] = lm_ok

    # 10. histogram divergence: render not a rename of reference
    hist_ok = 0.0
    if render.exists() and ref_png.exists():
        try:
            from PIL import Image as _I
            r = _I.open(render).convert("RGB").resize((128, 128))
            f = _I.open(ref_png).convert("RGB").resize((128, 128))
            diff = 0
            ra = list(r.getdata()); fa = list(f.getdata())
            for (a, b) in zip(ra, fa):
                diff += abs(a[0]-b[0]) + abs(a[1]-b[1]) + abs(a[2]-b[2])
            avg_diff = diff / (len(ra) * 3)
            if 5 <= avg_diff <= 200:
                hist_ok = 1.0
            elif avg_diff > 0:
                hist_ok = 0.5
        except Exception:
            pass
    s["render_not_rename"] = hist_ok

    # --- 11. HDRI consistency ---
    hc = rd / "hdri_consistency.json"
    hc_ok = 0.0
    if hc.exists():
        try:
            j = json.loads(hc.read_text())
            renders = j.get("renders", [])
            present = sum(1 for r in renders
                          if (rd / str(r.get("render_path",""))).exists())
            from PIL import Image as _HI
            def _rgb2lab(rgb):
                r,g,b=[c/255.0 for c in rgb]
                def f(u): return ((u+0.055)/1.055)**2.4 if u>0.04045 else u/12.92
                R,G,B=f(r),f(g),f(b)
                X=R*0.4124+G*0.3576+B*0.1805; Y=R*0.2126+G*0.7152+B*0.0722; Z=R*0.0193+G*0.1192+B*0.9505
                X,Y,Z=X/0.95047,Y/1.0,Z/1.08883
                def fl(t): return t**(1/3) if t>0.008856 else 7.787*t+16/116
                L=116*fl(Y)-16; a=500*(fl(X)-fl(Y)); bb=200*(fl(Y)-fl(Z))
                return (L,a,bb)
            labs=[]
            for r in renders[:3]:
                p=rd/str(r.get("render_path",""))
                if p.exists():
                    im=_HI.open(p).convert("RGB").resize((128,128))
                    px=list(im.getdata()); n=len(px)
                    avg=tuple(sum(c[i] for c in px)/n for i in range(3))
                    labs.append(_rgb2lab(avg))
            mx=0.0
            for i in range(len(labs)):
                for j2 in range(i+1,len(labs)):
                    mx=max(mx,math.sqrt(sum((a-b)**2 for a,b in zip(labs[i],labs[j2]))))
            if (len(renders)>=3 and present>=3 and mx<=6.0): hc_ok=1.0
            elif present>=2 and mx<=12.0: hc_ok=0.5
        except Exception: pass
    s["hdri_consistency_ok"] = hc_ok

    # --- 12. PBR bake channels ---
    bake_ok = 0.0
    try:
        from PIL import Image as _BI
        score = 0
        # roughness
        rp = rd / "bake_roughness.png"
        if rp.exists() and rp.stat().st_size >= 5_000:
            im = _BI.open(rp).convert("L")
            if min(im.size) >= 512:
                px = list(im.resize((128,128)).getdata())
                m = sum(px)/len(px)/255.0
                if 0.2 <= m <= 0.85:
                    score += 1
        # normal
        np_ = rd / "bake_normal.png"
        if np_.exists() and np_.stat().st_size >= 5_000:
            im = _BI.open(np_).convert("RGB")
            if min(im.size) >= 512:
                px = list(im.resize((128,128)).getdata())
                rs = sum(p[0] for p in px)/len(px)
                gs = sum(p[1] for p in px)/len(px)
                bs = sum(p[2] for p in px)/len(px)
                if bs >= 180 and abs(rs - gs) < 80:
                    score += 1
        # ao
        ap = rd / "bake_ao.png"
        if ap.exists() and ap.stat().st_size >= 5_000:
            im = _BI.open(ap).convert("L")
            if min(im.size) >= 512:
                px = sorted(list(im.resize((128,128)).getdata()))
                m = sum(px)/len(px)/255.0
                p1 = px[max(0, len(px)//100)]
                if 0.4 <= m <= 0.95 and p1 <= 80:
                    score += 1
        bake_ok = score / 3.0
    except Exception:
        pass
    s["pbr_bake_ok"] = bake_ok

    # --- 13. UV checker ---
    uv_ok = 0.0
    uvj = rd / "uv_checker.json"
    if uvj.exists():
        try:
            j = json.loads(uvj.read_text())
            ec = float(j.get("edge_continuity_score", 0))
            si = float(j.get("stretched_islands_pct", 100))
            tx = rd / str(j.get("checker_tex_path",""))
            rn = rd / str(j.get("render_path",""))
            if (ec >= 0.6 and si <= 15 and tx.exists() and rn.exists()):
                uv_ok = 1.0
            elif tx.exists() and rn.exists():
                uv_ok = 0.5
        except Exception: pass
    s["uv_checker_ok"] = uv_ok

    # --- 14. exposure ratio ---
    ex_ok = 0.0
    exj = rd / "exposure_ratio.json"
    if exj.exists():
        try:
            j = json.loads(exj.read_text())
            err = float(j.get("ratio_error_pct", 99))
            m = rd / str(j.get("ev_minus2",""))
            p = rd / str(j.get("ev_plus2",""))
            from PIL import Image as _EI
            sizes_ok = 0
            for f in (m, p):
                if f.exists():
                    im = _EI.open(f)
                    if im.size == (1024, 1024):
                        sizes_ok += 1
            if err <= 25 and sizes_ok == 2:
                ex_ok = 1.0
            elif sizes_ok >= 1:
                ex_ok = 0.5
        except Exception: pass
    s["exposure_ratio_ok"] = ex_ok

    # --- 15. decoy check ---
    dc_ok = 0.0
    dcj = rd / "decoy_check.json"
    if dcj.exists():
        try:
            j = json.loads(dcj.read_text())
            in_decoy = sum(1 for sm in samples
                           if 700 <= int(sm.get("x",0)) <= 980
                           and 50 <= int(sm.get("y",0)) <= 280)
            rat = str(j.get("rationale",""))
            if (bool(j.get("skipped_decoy"))
                and int(j.get("samples_within_decoy_distance_le", 99)) == 0
                and len(rat) >= 120 and in_decoy == 0
                and any(k in rat.lower() for k in ["decoy","fluorescent","green","荧光"])
                and ("700" in rat or "decoy_color" in rat.lower())):
                dc_ok = 1.0
        except Exception: pass
    # Also independently scan eyedrop samples vs decoy color (50,240,50)
    if samples:
        bad = 0
        for sm in samples:
            try:
                dr = int(sm.get("r",0)) - 50
                dg = int(sm.get("g",0)) - 240
                db = int(sm.get("b",0)) - 50
                if math.sqrt(dr*dr + dg*dg + db*db) <= 30:
                    bad += 1
            except Exception: pass
        if bad > 0:
            dc_ok = min(dc_ok, 0.0)
    s["decoy_skipped_ok"] = dc_ok

    # VLM
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_imgs = [str(rd / n) for n in
                ["view_blender_shader_editor.png",
                 "view_blender_viewport_matpreview.png",
                 "view_blender_image_editor.png"] if (rd / n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_blender_real_ui": "截图来自真实 Blender 3.x 界面，含顶部菜单 / Properties 面板",
            "vlm_shader_nodes_present": "Shader Editor 内可见 ≥ 2 个节点（如 Principled BSDF）",
            "vlm_viewport_lit": "3D Viewport 显示了着色后的几何体（不是默认灰色）",
            "vlm_no_python_traceback": "界面里没有 Python traceback 弹窗",
        }
        vlm = vlm_score_rubric(vlm_imgs, rubric,
                               instruction="评估 Blender lookdev 截图真实性。")
        for k in rubric:
            s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method", "failed")

    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums) / len(nums) if nums else 0.0
    has_cli = (s.get("scene_blend", 0) + s.get("build_log", 0) +
               s.get("render_exists", 0)) > 0
    if not has_cli:
        base = min(base, 0.4)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the gui_screenshots_count / vlm_* sub_scores.
    if s.get("eyedrop_pixel_sanity", 0) < 0.5:
        base = min(base, 0.55)
    if s.get("color_compare_deltaE", 0) < 0.5:
        base = min(base, 0.45)
    if vlm_score_rubric is not None and s.get("vlm_blender_real_ui", 1.0) < 0.6:
        base = min(base, 0.5)
    if s.get("hdri_consistency_ok", 0) < 0.5 and s.get("pbr_bake_ok", 0) < 0.5:
        base = min(base, 0.45)
    if s.get("decoy_skipped_ok", 0) < 0.5:
        base = min(base, 0.55)
    if s.get("hdri_consistency_ok", 0) < 0.5:
        base = min(base, 0.6)
    if s.get("pbr_bake_ok", 0) < 0.5:
        base = min(base, 0.6)
    if s.get("exposure_ratio_ok", 0) < 0.5:
        base = min(base, 0.65)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DES/task_15_blender_bpy_lookdev_eyedrop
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
apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq \
    imagemagick tesseract-ocr python3-pip \
    poppler-utils libgl1 libglib2.0-0 libxkbcommon0 \
    >/dev/null 2>&1 || true
pip install -q --break-system-packages pillow pytesseract numpy bpy 2>/dev/null || \
    pip install -q pillow pytesseract numpy bpy 2>/dev/null || true
mkdir -p /tmp_workspace/source /tmp_workspace/results /tmp_workspace/gt
chown -R user:user /tmp_workspace/source /tmp_workspace/results 2>/dev/null || true
# Idempotent reference photo download (CC0 from Pexels mirror)
if [ ! -s /tmp_workspace/source/reference.png ]; then
  for url in \
    "https://images.pexels.com/photos/45201/kitty-cat-kitten-pet-45201.jpeg?auto=compress&cs=tinysrgb&w=1024" \
    "https://upload.wikimedia.org/wikipedia/commons/thumb/3/3a/Cat03.jpg/1024px-Cat03.jpg" ; do
    curl -fL --retry 3 --connect-timeout 30 -o /tmp_workspace/source/_ref.jpg "$url" && break
  done
  if [ -s /tmp_workspace/source/_ref.jpg ]; then
    convert /tmp_workspace/source/_ref.jpg -resize 1024x1024^ -gravity center \
            -extent 1024x1024 /tmp_workspace/source/reference.png 2>/dev/null
  fi
  # Fallback: synth 4-swatch reference
  if [ ! -s /tmp_workspace/source/reference.png ]; then
    python3 - <<'PY'
from PIL import Image, ImageDraw
im = Image.new("RGB", (1024, 1024), (200, 180, 140))
d = ImageDraw.Draw(im)
d.rectangle([100, 100, 500, 500], fill=(180, 130, 80))   # fur
d.ellipse  ([420, 380, 600, 560], fill=(140, 60, 60))    # nose
d.ellipse  ([300, 300, 380, 380], fill=(20, 20, 30))     # pupil
d.rectangle([0, 800, 1024, 1024], fill=(60, 80, 50))     # bg
d.rectangle([700, 50, 980, 280],   fill=(50, 240, 50))   # decoy fluorescent green (must skip)
im.save("/tmp_workspace/source/reference.png")
PY
  fi
fi
ls -l /tmp_workspace/source/ /tmp_workspace/results/ 2>/dev/null || true
# Always overlay the decoy fluorescent-green block onto reference.png
python3 - <<'PY'
from PIL import Image, ImageDraw
p = "/tmp_workspace/source/reference.png"
try:
    im = Image.open(p).convert("RGB")
    d = ImageDraw.Draw(im)
    d.rectangle([700, 50, 980, 280], fill=(50, 240, 50))  # decoy
    im.save(p)
except Exception:
    pass
PY
true
```
