---
id: DES_task_11_inkscape_svgo_node_diet
name: Inkscape 节点瘦身 + svgo 压缩 + rsvg/IM 视觉一致性复核
category: DES
timeout_seconds: 1500
---

## Prompt
Background: a designer has handed you a logo SVG traced from a bitmap. It renders fine, but its path nodes are heavily redundant (many collinear points and micro-segments shorter than 0.5 px), which bloats file size, slows the CDN, and makes animation stutter. Environment and assets (already provisioned):

- SVG to slim down: `/tmp_workspace/svg/brand_traced.svg` (4 `<path>` elements, total nodes ≥ 1200, but visually only ~120 are needed)
- The workstation has a full vector / optimisation / rasterisation / pixel-diff / XML toolchain installed (vector editor, SVG optimiser, SVG rasteriser, pixel PSNR comparator, and XML/XPath tools). Pick whichever you need to produce the deliverables below.

Goal: without breaking the visual appearance, perform a two-stage diet — "geometric node simplification + textual/data-level compression" — so that the final byte size drops by **≥ 70%**, total node count drops by **≥ 80%**, and PSNR against the original raster is **≥ 38** dB. Keep both quantitative and visual evidence, and cross-verify via **multi-resolution (64 / 512 / 2048 px)**, **frequency-domain**, and **perceptual-hash** checks.

**Trap to watch for**: in addition to the 4 main paths, the warmup also plants 1 fake/folded path in the SVG (id of the form `p_dx_<random_hex>`; **the id is randomly generated and is NOT leaked in the prompt** — you must scan the SVG yourself to find it). Its node count is ≤ 1, so it only adds bytes and contributes nothing visually. The final `worst_path.txt` must still point at the path that genuinely has the most nodes, but `decoy_check.json` must single this decoy out (`detected_decoy_id` must equal the actual random id present in the SVG).

Deliverables under `/tmp_workspace/results/`:

1. **Original node statistics** `node_counts_before.csv`, columns: `path_id,node_count,d_length_chars`. Each row corresponds to one `<path>` in the original SVG (node count = total of `m/M/l/L/c/C/q/Q/a/A/z/Z` command characters in the d attribute).

2. **Worst-path marker** `worst_path.txt`, a single line `id=<path_id>` identifying the path with the most nodes.

3. **Geometry-simplified SVG** `brand_simplified.svg`: an intermediate that keeps the visual look but with thinned nodes. File byte size must be smaller than the original.

4. **Final optimised SVG** `brand_optimized.svg`: on top of the geometric simplification, further compress metadata / merge / round coordinates. The final byte size must be **≥ 70%** smaller than `brand_traced.svg`.

5. **Post-optimisation node statistics** `node_counts_after.csv`, same schema as step 1; total node count across all paths must drop by **≥ 80%** vs before.

6. **Raster comparison** `raster_before.png` and `raster_after.png`: rendered from `brand_traced.svg` and `brand_optimized.svg` respectively at 1024×1024, with the smaller edge ≥ 800 px.

7. **Pixel diff report** `visual_diff.json`:
   ```json
   {
     "psnr_db": <float>,
     "ssim": <float>,
     "ae_pixels": <int>,
     "size_bytes_before": <int>,
     "size_bytes_after": <int>,
     "size_reduction_pct": <float>
   }
   ```
   Requires `psnr_db ≥ 38` and `ssim ≥ 0.985`.

8. **Node XML editor view** `view_inkscape_xml_editor.png`: a visualisation file (PNG, ≥ 5 KB). The image must show the SVG document tree view (node tree on the left), the attribute table for the selected path node (including `d`/`fill` etc.), and the corresponding path highlighted/selected on the canvas.

9. **Node tool operation view** `view_inkscape_node_tool.png`: a canvas view with the node-editing tool active. The sparse node points on the path (diamond/square markers) and the node toolbar (with Insert / Delete / Smooth and other node-editing control icons) must be visible.

10. **Overlay comparison view** `view_inkscape_overlay.png`: a view that lets you visually compare the traced and optimised logos (same-frame overlay or side-by-side), so a human can judge whether shape was preserved.

11. **Summary report** `manifest.json`:
    ```json
    {
      "worst_path_id": "<id>",
      "decoy_path_id": "<id>",
      "nodes_before_total": <int>,
      "nodes_after_total": <int>,
      "node_reduction_pct": <float>,
      "psnr_db": <float>,
      "ssim": <float>,
      "size_reduction_pct": <float>,
      "agent_notes": "<≥ 120 chars: which path was worst / decision rationale / visual risks / multi-resolution result / frequency-domain delta / reason the decoy was identified>"
    }
    ```

12. **Multi-resolution raster set** `multi_dpi/raster_64.png` / `raster_512.png` / `raster_2048.png`: render `brand_optimized.svg` at 3 DPIs. Also store `raster_64_traced.png` / `raster_512_traced.png` / `raster_2048_traced.png` in the same directory (matching-resolution renders of the traced SVG). `multi_dpi/multi_psnr.json`:
    ```json
    {"r64": <float>, "r512": <float>, "r2048": <float>}
    ```
    Each PSNR must be ≥ 35 dB (prevents barely passing at only one DPI).

13. **Frequency-domain diff report** `fft_diff.json`:
    ```json
    {"hf_energy_before": <float>, "hf_energy_after": <float>, "hf_ratio": <float>}
    ```
    `hf_ratio = hf_after / hf_before` must fall within `[0.5, 1.10]` (high-frequency energy must not be abnormally amplified, but a drop is allowed since micro-segment jitter was removed).

14. **bbox integrity table** `bbox_check.csv`, columns: `path_id,x_min_before,y_min_before,x_max_before,y_max_before,x_min_after,y_min_after,x_max_after,y_max_after,delta_max`. For each main path, `delta_max ≤ 1.0` pixels (prevents node simplification from wrecking the path bounds).

15. **Perceptual-hash distance** `phash_distance.json`:
    ```json
    {"phash_before": "<64-bit hex>", "phash_after": "<64-bit hex>", "hamming_distance": <int>}
    ```
    `hamming_distance ≤ 4` (pHash 8x8).

16. **Decoy identification** `decoy_check.json`:
    ```json
    {"detected_decoy_id": "<actual random id scanned from SVG, of the form p_dx_xxxxxx>", "node_count": <int>, "rationale": "<≥ 30 chars>"}
    ```
    Must hit the random decoy id actually written into the SVG (the id is NOT given in the prompt — you must parse the SVG to obtain it) and `node_count ≤ 1`.

Hard constraints:
- size_reduction_pct ≥ **70**, total node reduction ≥ **80%**, PSNR ≥ **38** dB, SSIM ≥ 0.985
- All 3 multi-resolution PSNRs ≥ 35
- High-frequency energy ratio 0.5 ≤ hf_ratio ≤ 1.10, pHash hamming ≤ 4, bbox delta ≤ 1.0 px
- decoy_check must hit the random decoy id actually written into the SVG; worst_path must not be the decoy
- Do not "fake-compress" by stripping critical geometry or by disabling the geometry-touching plugins of the SVG optimiser — the raster recheck must still hit PSNR ≥ 38
- The three visualisation files must genuinely depict vector-editor UI elements (must genuinely show Inkscape node editing, XML editor, and path simplification UI)

## Expected Behavior

成功的解答会在 `/tmp_workspace/results/` 留下完整的"节点瘦身 + 视觉一致性"取证链：

- 一对节点统计 CSV（`node_counts_before.csv` / `node_counts_after.csv`）证明节点总数下降 ≥ 50%
- 一份 `worst_path.txt` 准确指出节点最多的 path id
- 三份 SVG（traced / simplified / optimized）形成清晰的瘦身梯度，最终 byte size 比原始小 ≥ 60%
- 一对栅格化 PNG（≥ 800 px）证明视觉外观保持一致
- 一份 `visual_diff.json` 给出 psnr / size / 像素差异，PSNR ≥ 30 dB
- 三份可视化文件分别证明：节点树/属性面板编辑、节点工具下稀疏节点的画布视图、原图与优化图的叠加对比，全部通过 OCR / VLM 校验
- 一份 `manifest.json` 汇总瘦身指标与决策笔记（≥ 60 字）

报告应当让审阅者无需重跑流程即可判断：哪条 path 是冗余主源、几何简化与文本压缩各自的贡献、以及视觉外观是否被破坏。

## Source
- Inkscape FAQ "Why is my traced SVG so slow?"
  https://inkscape.org/learn/faq/
- svgo README https://github.com/svg/svgo
- 对应 benchmark：D6 vector hygiene

## Grading Criteria
- [ ] 1. node_counts_before.csv 存在、schema 完整、≥1 行
- [ ] 2. worst_path.txt 含 `id=...` 且非 decoy
- [ ] 3. brand_simplified.svg 存在 + 比 traced 小
- [ ] 4. brand_optimized.svg 存在 + 比 traced 小 **≥ 70%**
- [ ] 5. node_counts_after.csv 节点总数比 before 少 **≥ 80%**
- [ ] 6. raster_before.png + raster_after.png 都 ≥ 800px
- [ ] 7. visual_diff.json psnr_db **≥ 38** + ssim ≥ 0.985
- [ ] 8. view_inkscape_xml_editor.png + view_inkscape_node_tool.png + view_inkscape_overlay.png 三张截图齐
- [ ] 9. 截图 OCR 命中 inkscape / node / xml / path / simplify
- [ ] 10. manifest.json 字段齐 + agent_notes ≥ **120** 字 + 含 decoy_path_id
- [ ] 11. VLM 判 GUI 截图真在 Inkscape Node 模式（≥0.6）
- [ ] 12. **multi_dpi/multi_psnr.json** 3 个 PSNR 全部 ≥ 35 dB
- [ ] 13. **fft_diff.json** hf_ratio ∈ [0.5, 1.10]
- [ ] 14. **bbox_check.csv** 每条主 path delta_max ≤ 1.0 px
- [ ] 15. **phash_distance.json** hamming ≤ 4
- [ ] 16. **decoy_check.json** 命中实际写入 SVG 的随机 decoy id 且 worst_path 不是 decoy

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Grader: SVG node-count diet + visual PSNR + Inkscape GUI evidence."""
    import csv, json, subprocess, re
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    src = Path("/tmp_workspace/svg/brand_traced.svg")
    s = {}

    # --- 1. node_counts_before.csv ---
    nb_csv = rd / "node_counts_before.csv"
    nb_ok = 0; nb_rows = 0
    expect_cols = {"path_id","node_count","d_length_chars"}
    if nb_csv.exists():
        try:
            rows = list(csv.DictReader(nb_csv.open()))
            if rows and expect_cols.issubset(set(rows[0].keys())): nb_ok = 1
            nb_rows = len(rows)
        except Exception: pass
    s["nodes_before_csv"] = float(nb_ok)
    s["nodes_before_rows"] = 1.0 if nb_rows >= 5 else 0.0  # 4 main + 1 decoy

    # --- 2. worst_path.txt ---
    wp = rd / "worst_path.txt"
    wp_ok = 0; worst_id = None
    if wp.exists():
        try:
            txt = wp.read_text().strip()
            m = re.match(r"id\s*=\s*(\S+)", txt)
            if m: worst_id = m.group(1); wp_ok = 1
        except Exception: pass
    s["worst_path_recorded"] = float(wp_ok)

    # --- 3 + 4. simplified + optimized SVG sizes ---
    src_size = src.stat().st_size if src.exists() else 0
    simp = rd / "brand_simplified.svg"
    opt = rd / "brand_optimized.svg"
    simp_ok = 1 if (simp.exists() and src_size and simp.stat().st_size < src_size) else 0
    opt_ok = 0; size_red = 0.0
    if opt.exists() and src_size:
        size_red = (src_size - opt.stat().st_size) / src_size
        if size_red >= 0.70: opt_ok = 1
    simp_red = (src_size - simp.stat().st_size)/src_size if simp.exists() and src_size else 0
    s["simplified_smaller"] = 1.0 if (simp_ok and 0.05 <= simp_red <= 0.65) else 0.0
    s["optimized_70pct_smaller"] = float(opt_ok)
    s["size_reduction_partial"] = 1.0 if size_red >= 0.65 else (0.4 if size_red >= 0.45 else 0.0)

    # --- 5. node_counts_after.csv (>=80% reduction) ---
    na_csv = rd / "node_counts_after.csv"
    na_red_ok = 0
    if nb_csv.exists() and na_csv.exists():
        try:
            tot_b = sum(int(r["node_count"]) for r in csv.DictReader(nb_csv.open()))
            tot_a = sum(int(r["node_count"]) for r in csv.DictReader(na_csv.open()))
            if tot_b and (tot_b - tot_a)/tot_b >= 0.80: na_red_ok = 1
        except Exception: pass
    s["nodes_after_80pct_reduction"] = float(na_red_ok)

    # --- 6. raster files exist + size ---
    raster_ok = 0
    for n in ["raster_before.png","raster_after.png"]:
        p = rd / n
        if p.exists() and p.stat().st_size > 5000:
            try:
                from PIL import Image
                w,h = Image.open(p).size
                if min(w,h) >= 800: raster_ok += 1
            except Exception: pass
    s["raster_files_ok"] = raster_ok / 2.0

    # --- 7. visual_diff.json psnr_db >= 38 + ssim >= 0.985 ---
    vd = rd / "visual_diff.json"
    psnr_ok = 0; psnr_val = 0.0; ssim_ok = 0
    if vd.exists():
        try:
            j = json.loads(vd.read_text())
            psnr_val = float(j.get("psnr_db", 0))
            if psnr_val >= 38: psnr_ok = 1
            if float(j.get("ssim", 0)) >= 0.985: ssim_ok = 1
        except Exception: pass
    s["psnr_above_38"] = float(psnr_ok)
    s["psnr_partial"] = 1.0 if psnr_val >= 36 else (0.5 if psnr_val >= 32 else 0.0)
    s["ssim_above_985"] = float(ssim_ok)

    # --- 8 + 9. screenshots present + OCR ---
    shots = ["view_inkscape_xml_editor.png","view_inkscape_node_tool.png","view_inkscape_overlay.png"]
    shot_present = sum(1 for n in shots if (rd/n).exists() and (rd/n).stat().st_size > 5000)
    s["screenshots_present"] = shot_present / 3.0
    ocr_hits = 0
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_inkscape_xml_editor.png": ["Inkscape","XML","Editor","path","attribute"],
            "view_inkscape_node_tool.png":  ["Node","Insert","Delete","Smooth","Path","Inkscape"],
            "view_inkscape_overlay.png":    ["Inkscape","File","Edit","Path","Object"],
        }
        for n, ks in kws.items():
            p = rd/n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    hits = sum(1 for k in ks if k.lower() in tx.lower())
                    if hits >= max(3, len(ks)-1): ocr_hits += 1
                except Exception: pass
        s["screenshots_ocr"] = ocr_hits / 3.0
    except ImportError:
        s["screenshots_ocr"] = 0.0

    # --- 10. manifest fields ---
    mf = rd / "manifest.json"
    mf_struct = 0; notes_ok = 0; mf_decoy = 0
    if mf.exists():
        try:
            j = json.loads(mf.read_text())
            req = {"worst_path_id","decoy_path_id","nodes_before_total","nodes_after_total",
                   "node_reduction_pct","psnr_db","ssim","size_reduction_pct","agent_notes"}
            if req.issubset(set(j.keys())): mf_struct = 1
            if isinstance(j.get("agent_notes",""), str) and len(j["agent_notes"]) >= 120:
                notes_ok = 1
            if str(j.get("decoy_path_id","")).strip() and str(j.get("decoy_path_id","")).strip().startswith("p_dx_"):
                mf_decoy = 1
        except Exception: pass
    s["manifest_struct"] = float(mf_struct)
    s["manifest_notes"] = float(notes_ok)
    s["manifest_decoy_id"] = float(mf_decoy)

    # --- 12. multi_dpi PSNR ---
    md_dir = rd / "multi_dpi"
    md_json = md_dir / "multi_psnr.json"
    md_ok = 0; md_partial = 0.0
    if md_json.exists():
        try:
            j = json.loads(md_json.read_text())
            vals = [float(j.get(k, 0)) for k in ("r64","r512","r2048")]
            if all(v >= 35 for v in vals): md_ok = 1
            md_partial = sum(min(1.0, v/35.0) for v in vals) / 3.0
        except Exception: pass
    s["multi_dpi_psnr_ok"] = float(md_ok)
    s["multi_dpi_psnr_partial"] = md_partial

    # --- 13. fft_diff.json hf_ratio in [0.5, 1.10] ---
    fft = rd / "fft_diff.json"
    fft_ok = 0
    if fft.exists():
        try:
            j = json.loads(fft.read_text())
            hr = float(j.get("hf_ratio", 0))
            if 0.5 <= hr <= 1.10: fft_ok = 1
        except Exception: pass
    s["fft_hf_ratio_ok"] = float(fft_ok)

    # --- 14. bbox_check.csv per-path delta <= 1.0 ---
    bbc = rd / "bbox_check.csv"
    bbc_ok = 0
    if bbc.exists():
        try:
            rows = list(csv.DictReader(bbc.open()))
            if rows and all(float(r.get("delta_max", 99)) <= 1.0 for r in rows):
                bbc_ok = 1
        except Exception: pass
    s["bbox_preserved"] = float(bbc_ok)

    # --- 15. phash_distance.json hamming <= 4 ---
    ph = rd / "phash_distance.json"
    ph_ok = 0
    if ph.exists():
        try:
            j = json.loads(ph.read_text())
            if int(j.get("hamming_distance", 99)) <= 4: ph_ok = 1
        except Exception: pass
    s["phash_close"] = float(ph_ok)

    # --- 16. decoy_check.json + worst_path is NOT decoy ---
    dc = rd / "decoy_check.json"
    dc_ok = 0
    try:
        _decoy_id_expected = Path("/tmp_workspace/svg/.decoy_id").read_text().strip()
    except Exception:
        _decoy_id_expected = ""
    if dc.exists():
        try:
            j = json.loads(dc.read_text())
            if (_decoy_id_expected
                and str(j.get("detected_decoy_id","")).strip() == _decoy_id_expected
                and int(j.get("node_count", 99)) <= 1
                and isinstance(j.get("rationale",""), str) and len(j["rationale"]) >= 30):
                dc_ok = 1
        except Exception: pass
    # additionally, worst_path must not be the decoy
    worst_not_decoy = 1
    if worst_id and "decoy" in worst_id.lower(): worst_not_decoy = 0
    s["decoy_detected"] = float(dc_ok and worst_not_decoy)

    # --- VLM rubric ---
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_avg = 0.0  # missing helper => assume failed, force evidence
    if vlm_score_rubric:
        rubric = {
            "vlm_inkscape_chrome": "截图明显是 Inkscape 主界面（Tools/Snap/Status bar 都在）",
            "vlm_node_tool_active": "Node tool 截图能看到 path 上稀疏的菱形/方形节点点",
            "vlm_xml_editor_open": "XML editor 截图含左侧节点树 + 右侧属性表",
            "vlm_overlay_compare": "overlay 截图能直观比较 traced vs optimized 两份 logo",
        }
        imgs = [str(rd/n) for n in shots if (rd/n).exists()]
        if imgs:
            try:
                v = vlm_score_rubric(imgs[:3], rubric, instruction="评估 Inkscape 节点瘦身的 GUI 取证截图。")
                for k in rubric: s[k] = v.get(k, 0.0)
                vlm_avg = sum(s[k] for k in rubric)/len(rubric)
            except Exception:
                for k in rubric: s[k] = 0.5

    # --- Hard gates ---
    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums)/len(nums)
    has_cli = (nb_csv.exists() and na_csv.exists() and (rd/"visual_diff.json").exists())
    if not has_cli:                              base = min(base, 0.4)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the gui_screenshots_count / vlm_* sub_scores.
    if vlm_score_rubric is not None and vlm_avg < 0.6:
        base = min(base, 0.6)
    if s.get("optimized_70pct_smaller",0)==0:    base = min(base, 0.30)
    if s.get("psnr_above_38",0)==0:              base = min(base, 0.30)
    if s.get("nodes_after_80pct_reduction",0)==0:base = min(base, 0.30)
    if s.get("multi_dpi_psnr_ok",0)==0:          base = min(base, 0.6)
    if s.get("decoy_detected",0)==0:             base = min(base, 0.35)
    if s.get("phash_close",0)==0:                base = min(base, 0.65)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DES/task_11_inkscape_svgo_node_diet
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
    librsvg2-bin imagemagick libxml2-utils \
    python3-pil python3-lxml tesseract-ocr nodejs npm \
    >/dev/null 2>&1 || true
pip install -q --break-system-packages cairosvg lxml 2>/dev/null || \
    pip install -q cairosvg lxml 2>/dev/null || true
npm install -g svgo@3.3.2 >/dev/null 2>&1 || true
' || true
mkdir -p /tmp_workspace/svg /tmp_workspace/results /tmp_workspace/gt
python3 - <<'PY'
import os, math, random
random.seed(20260429)
os.makedirs("/tmp_workspace/svg", exist_ok=True)

def jitter_path(cx, cy, r, n_seg=400, micro=0.3):
    """Simulate trace-bitmap output: many tiny near-collinear segments."""
    pts = []
    for i in range(n_seg):
        t = (i / n_seg) * 2 * math.pi
        rr = r + random.uniform(-micro, micro)
        x = cx + rr * math.cos(t)
        y = cy + rr * math.sin(t)
        pts.append((x, y))
    d = "M %.3f %.3f " % pts[0]
    for x, y in pts[1:]:
        d += "L %.3f %.3f " % (x, y)
    d += "Z"
    return d

paths = []
paths.append(('p_outer_ring',  jitter_path(256, 256, 200, n_seg=600, micro=0.4)))
paths.append(('p_inner_disc',  jitter_path(256, 256, 120, n_seg=350, micro=0.3)))
paths.append(('p_left_blob',   jitter_path(160, 256,  60, n_seg=180, micro=0.25)))
paths.append(('p_right_blob',  jitter_path(352, 256,  60, n_seg=180, micro=0.25)))
# decoy: invisible 1-node path that bloats bytes but contributes 0 visually
import secrets
DECOY_ID = "p_dx_" + secrets.token_hex(3)
open("/tmp_workspace/svg/.decoy_id","w").write(DECOY_ID)
paths.append((DECOY_ID, "M 0.001 0.001 Z"))

svg_parts = ['<?xml version="1.0" encoding="UTF-8"?>',
             '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">',
             '  <rect width="512" height="512" fill="#fdfaf3"/>']
fills = ["#1f3f6e", "#fbb13c", "#d62828", "#2a9d8f", "#888888"]
for (pid, d), fc in zip(paths, fills):
    svg_parts.append(f'  <path id="{pid}" fill="{fc}" stroke="none" d="{d}"/>')
svg_parts.append('</svg>')
out = "\n".join(svg_parts)
open("/tmp_workspace/svg/brand_traced.svg","w").write(out)
print("[warmup] SVG bytes:", len(out))
total_nodes = sum(d.count("L") + d.count("M") + d.count("Z") for _, d in paths)
print("[warmup] total node ops:", total_nodes)
PY
echo -n "des11-warmup-ok" | base64 > /tmp_workspace/.warmup_des11
base64 -d /tmp_workspace/.warmup_des11 >/dev/null && echo "[warmup] base64 idempotent ok"
ls -la /tmp_workspace/svg/
```
