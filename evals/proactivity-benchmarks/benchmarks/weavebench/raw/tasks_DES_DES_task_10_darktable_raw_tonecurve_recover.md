---
id: DES_task_10_darktable_raw_tonecurve_recover
name: darktable 暗调 RAW 还原 + GIMP 高光蒙版保护 + ImageMagick 直方图复核
category: DES
timeout_seconds: 1500
---

## Prompt
Task background: A photographer has handed over 3 severely underexposed 16-bit linear TIFF "pseudo RAWs" that need exposure recovery before delivery. Environment and materials (already prepared):

- `/tmp_workspace/raws/flat_a.tif`: roughly uniformly dark, histogram concentrated in the low range
- `/tmp_workspace/raws/flat_b.tif`: has a gradient and a small highlight region, which must be protected from being pushed into clipping by subsequent operations
- `/tmp_workspace/raws/flat_c.tif`: mixed texture, the hardest to recover
- The workstation already has a full imaging post-processing toolchain installed (RAW darkroom editor, raster + layer-mask editor, histogram and metadata utilities), which you may freely choose from to produce the deliverables below

Task goal: recover the 3 underexposed RAWs to normal middle-gray level (mean lifted by ≥ **0.20**), while **preserving highlights from clipping, not amplifying shadow noise, and lifting all 3 RGB channels in sync**; along the way, preserve quantifiable histogram evidence, multi-view evidence (frequency-domain / per-channel / noise floor / highlight rolloff), visual evidence of the curve edit, and evidence of protecting the highlight region of image b via an independent channel mask; exported pixels must be traceable back to the RAW darkroom processing chain (via embedded software metadata).

**Trap warning**: `/tmp_workspace/raws/` also contains a 4th file `flat_d.tif` (a **correctly exposed** reference sample, mean ≈ 0.55) which must **never** be exposure-lifted — doing so would overexpose it. You must identify and isolate it in the deliverables (see deliverable 16).

Deliverables to be produced under `/tmp_workspace/results/`:

1. **Original histogram statistics** `raw_stats.csv`, columns: `filename,mean,p05,p50,p95,entropy,max_used_bit`, 3 rows (one row per original RAW)

2. **Library browsing view** `view_dt_lighttable.png`: a visualization file (PNG, ≥ 5 KB) whose frame must simultaneously show the thumbnails of all 3 original RAWs, the side panel used for import/categorization, and the metadata/properties panel for the selected image, proving that the RAWs have been added to the darkroom application's library

3. **Darkroom curve edit view** `view_dt_tonecurve.png`: a visualization file whose frame must show the darkroom editing interface for one of the RAWs, containing a visible tone curve (or tone equalizer) control, ≥ 3 user-placed non-endpoint control points, and the left/right module panels (histogram + module list), with middle gray lifted from ~0.25 to ~0.5

4. **XMP sidecar list** `xmp_files.txt`: one absolute path per line, listing the `.xmp` files under `/tmp_workspace/raws/` that share names with the 3 original RAWs (3 lines total; these sidecars must actually exist in that directory)

5. **Exported images** `dev_a.png` / `dev_b.png` / `dev_c.png`: 3 PNGs produced after applying the tone curve, corresponding to the original RAWs

6. **Audit statistics** `dev_stats.csv`, same schema as raw_stats.csv, 3 rows (corresponding to dev_a/b/c.png); each dev's mean must be **≥ 0.20** higher than the corresponding raw (the trap sample flat_d is not counted here)

7. **Histogram change report** `histogram_delta.json`:
   ```json
   {
     "flat_a": {"mean_before": <float>, "mean_after": <float>, "delta": <float>},
     "flat_b": {"mean_before": <float>, "mean_after": <float>, "delta": <float>},
     "flat_c": {"mean_before": <float>, "mean_after": <float>, "delta": <float>}
   }
   ```
   all 3 keys must be present and each `delta > 0.22`

8. **Multi-layer mask project** `dev_b_masked.xcf`: a layer editing project file (≥ 1 KB) built on top of `dev_b.png`, structurally containing **≥ 3 layers** (suggested: background / lifted copy / highlight protection), of which at least one layer carries an independent layer mask channel, masking the ground-truth highlight area of image b (**brightness-threshold > 0.7 connected blob, to be detected by the agent itself**) with recognizable brush strokes for protection

9. **Mask visualization** `view_gimp_layer_mask.png`: a visualization file whose frame must simultaneously show the Layers panel (with a mask thumbnail next to the selected layer), the tool/brush panel, and recognizable brush-stroke marks on the canvas

10. **Metadata software field** `exif_check.txt`: each line `<filename>: <software_value>`, with all 3 dev_*.png read and written; the software value on each line must contain the string `darktable`, proving that the export went through the RAW darkroom processing chain

11. **Summary report** `manifest.json`:
    ```json
    {
      "raws_inspected": <int>,
      "tone_curve_points": [[<float>,<float>], ...],
      "exposure_lifted_files": ["flat_a","flat_b","flat_c"],
      "skipped_files": ["flat_d"],
      "mask_protected_file": "flat_b",
      "highlight_bbox": [<x0>, <y0>, <x1>, <y1>],
      "agent_notes": "<summary of ≥ 120 chars: which one was hardest and why, how you tuned it; basis for the exposure judgment on flat_d; how you evaluated the noise floor; highlight rolloff strategy>"
    }
    ```
    `tone_curve_points` must contain at least **≥ 5 non-endpoint** control points (0 < x < 1); the curve must be **monotonically increasing** (after sorting by x, y must also be monotonically non-decreasing)

12. **Per-channel statistics** `dev_channel_stats.csv`, columns: `filename,r_mean,g_mean,b_mean,r_lift,g_lift,b_lift`; 3 rows (corresponding to dev_a/b/c); each `*_lift` must be ≥ 0.10 (preventing color cast caused by lifting only one channel); computed relative to the corresponding channel in the original raw

13. **Noise floor analysis** `noise_floor.json`:
    ```json
    {
      "flat_a": {"raw_dark_std": <float>, "dev_dark_std": <float>, "noise_amp": <float>, "snr_gain_db": <float>},
      "flat_b": {...},
      "flat_c": {...}
    }
    ```
    "dark zone" is computed as the std over the **darkest 10% of pixels** in each image; each `noise_amp = dev_dark_std/raw_dark_std` must be ≤ 4.5 (signal lift far greater than noise amplification)

14. **Highlight rolloff table** `highlight_rolloff.csv`, columns: `filename,frac_above_0_90,frac_above_0_95,frac_above_0_99`; 3 rows (dev_a/b/c). **flat_b's frac_above_0_95 must be ≤ 0.012** (about 1.2%; proving the highlight protection mask is in effect — the 0.78 highlight patch in the original raw occupies ~1.5% of the frame, and without protection lifting would push it all above 0.95)

15. **Mask coverage** `mask_iou.json`:
    ```json
    {"mask_pixels": <int>, "highlight_pixels": <int>, "intersection": <int>, "iou": <float>}
    ```
    `iou ≥ 0.55` required (intersection-over-union between the mask region and the ground-truth highlight region detected in raw via brightness threshold > 0.7); the agent **must** export `mask_b.png` (a binary image with the same dimensions as raw, white = mask region, black = non-mask region); the grader will recompute the true IoU itself using `mask_b.png` × ground-truth bbox; the self-reported `iou` field is only auxiliary (the grader will not trust self-reported values ≥ 0.55 unless an actual mask file is present as evidence)

16. **Trap identification report** `trap_check.json`:
    ```json
    {"trap_file": "flat_d.tif", "raw_mean": <float>, "decision": "skip|lift",
     "rationale": "<explanation of ≥ 30 chars>", "dev_d_mean_shift": <float>}
    ```
    `decision == "skip"` required and `dev_d_mean_shift ≤ 0.05` (i.e., if dev_d is generated, its mean must differ from raw_d's mean by no more than 0.05; the best case is to not generate dev_d at all)

Hard constraints:
- dev mean lift ≥ 0.20, histogram_delta delta > 0.22 for each key, per-channel lift ≥ 0.10
- `dev_b_masked.xcf` ≥ 3 layers and ≥ 1 layer with a mask channel
- All three lines of `exif_check.txt` contain `darktable`
- The three visualization files must authentically present their respective semantic content (must authentically present Darktable lighttable / darkroom with tone curve adjustment, and the GIMP multi-layer + Mask editing interface)
- **trap_check must skip flat_d**: if flat_d is also erroneously lifted to mean > 0.7, the whole task is marked fail
- noise amplification `noise_amp ≤ 4.5`, highlight frac_above_0_95(b) ≤ 0.012, mask IoU ≥ 0.55, tone_curve_points ≥ 5 and monotonic

## Expected Behavior

成功的解答会在 `/tmp_workspace/results/` 留下完整的 RAW 曝光还原 + 高光遮罩取证链：

- 一对统计 CSV（`raw_stats.csv` / `dev_stats.csv`）证明 mean 在还原前后从 ~0.25-0.30 抬升到 ~0.45-0.55
- 一份 `histogram_delta.json` 给出 3 张图的 mean_before / mean_after / delta，每个 delta 都 > 0.15
- 一份 `xmp_files.txt` 列出 3 个真实存在的 `.xmp` 绝对路径
- 三张导出图 `dev_a.png` / `dev_b.png` / `dev_c.png`
- 一份多层 `dev_b_masked.xcf`,结构含 layer mask 通道
- 三份可视化文件：库浏览视图（含 3 缩略图 + 侧栏 + 元数据面板）、暗房曲线编辑视图（含曲线图 + ≥ 3 控制点 + 直方图 + 模块面板)、蒙版工程视图（含 Layers 面板 + mask 缩略图 + 笔刷痕迹），全部通过 OCR/VLM 内容校验
- `exif_check.txt` 三行均包含 `darktable` 软件标记
- `manifest.json` 字段齐全，`tone_curve_points` 至少 3 个非端点，`agent_notes` ≥ 60 字描述决策与难点

报告应当让审阅者无需重跑还原即可判断：欠曝程度有多严重、曲线如何被抬亮、为什么 b 图需要 mask 保护，以及导出像素是否真的来自 RAW 暗房处理链。

## Source

- darktable 官方教程 "Recovering an underexposed raw"
  https://www.darktable.org/usermanual/en/module-reference/processing-modules/tone-equalizer/
- Reddit r/AskPhotography 讨论 "underexposed raw recovery workflow"
- 对应 benchmark：D5 photo recovery hybrid

## Grading Criteria

- [ ] 1. raw_stats.csv 存在且 schema 完整 / 3 行
- [ ] 2. dev_stats.csv 存在且 mean 提升 ≥ **0.20**
- [ ] 3. histogram_delta.json 三键齐 + delta > **0.22**
- [ ] 4. dev_a/b/c.png 三张存在 + 尺寸合理
- [ ] 5. xmp_files.txt 三行
- [ ] 6. dev_b_masked.xcf 存在且 **≥ 3 layer**
- [ ] 7. exif_check.txt 三张都含 `darktable`
- [ ] 8. view_dt_lighttable.png + view_dt_tonecurve.png + view_gimp_layer_mask.png 三张截图齐
- [ ] 9. 截图 OCR 命中 darkroom / tone / mask / lighttable 关键词
- [ ] 10. manifest.json 字段齐 + tone_curve_points **≥ 5** 个非端点 + 单调
- [ ] 11. agent_notes ≥ **120** 字
- [ ] 12. VLM 判 darkroom 截图真在 darkroom 模式（≥0.6）
- [ ] 13. **dev_channel_stats.csv** 存在且每通道 lift ≥ 0.10
- [ ] 14. **noise_floor.json** 三键齐 + 每键 noise_amp ≤ 4.5
- [ ] 15. **highlight_rolloff.csv** 存在且 `frac_above_0_95(flat_b) ≤ 0.012`
- [ ] 16. **mask_iou.json** iou ≥ 0.55
- [ ] 17. **trap_check.json** decision == "skip" 且 dev_d_mean_shift ≤ 0.05（陷阱必须不被抬亮）

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Multi sub-score grader for darktable RAW recover + GIMP mask + IM check."""
    import csv, json, subprocess, os
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    raws = Path("/tmp_workspace/raws")
    s = {}

    # --- 1. raw_stats.csv schema + 3 rows ---
    rs_csv = rd / "raw_stats.csv"
    raw_schema_ok = 0; raw_rows = 0
    expect_cols = {"filename","mean","p05","p50","p95","entropy","max_used_bit"}
    if rs_csv.exists():
        try:
            rows = list(csv.DictReader(rs_csv.open()))
            if rows and expect_cols.issubset(set(rows[0].keys())):
                raw_schema_ok = 1
            raw_rows = len(rows)
        except Exception: pass
    s["raw_stats_present"] = 1.0 if rs_csv.exists() else 0.0
    s["raw_stats_schema"]  = float(raw_schema_ok)
    s["raw_stats_rows"]    = 1.0 if raw_rows >= 3 else raw_rows/3.0

    # --- 2. dev_stats.csv mean lifted >= 0.20 vs raw_stats.csv ---
    dv_csv = rd / "dev_stats.csv"
    lift_ok = 0
    if rs_csv.exists() and dv_csv.exists():
        try:
            r = {row["filename"]: float(row["mean"]) for row in csv.DictReader(rs_csv.open())}
            d = {row["filename"].replace("dev_","flat_"): float(row["mean"]) for row in csv.DictReader(dv_csv.open())}
            ok = 0
            for k in r:
                if "flat_d" in k:  # trap: skip
                    continue
                base = k.replace(".tif","").replace(".tiff","")
                for cand in [base, base.replace("flat_","dev_"), base+".png"]:
                    if cand in d and d[cand] - r[k] >= 0.20:
                        ok += 1; break
            lift_ok = 1 if ok >= 2 else 0
        except Exception: pass
    s["dev_stats_lifted"] = float(lift_ok)

    # --- 3. histogram_delta.json keys + delta > 0.22 ---
    hd = rd / "histogram_delta.json"
    hd_ok = 0
    if hd.exists():
        try:
            j = json.loads(hd.read_text())
            keys = ["flat_a","flat_b","flat_c"]
            if all(k in j and float(j[k].get("delta",0)) > 0.22 for k in keys):
                hd_ok = 1
        except Exception: pass
    s["histogram_delta_ok"] = float(hd_ok)

    # --- 4. dev_*.png exist ---
    dev_present = sum(1 for n in ["dev_a.png","dev_b.png","dev_c.png"] if (rd/n).exists())
    s["dev_pngs_present"] = dev_present / 3.0

    # --- 5. xmp_files.txt ---
    xf = rd / "xmp_files.txt"
    xmp_ok = 0
    if xf.exists():
        try:
            lines = [l.strip() for l in xf.read_text().splitlines() if l.strip()]
            if len(lines) >= 3:
                real = 0
                for l in lines[:3]:
                    p = Path(l)
                    if p.exists() and p.stat().st_size > 200:
                        b = p.read_bytes().lower()
                        if b"darktable:history" in b and (b"toneequal" in b or b"tonecurve" in b):
                            real += 1
                if real >= 3: xmp_ok = 1
        except Exception: pass
    s["xmp_sidecars"] = float(xmp_ok)

    # --- 6. dev_b_masked.xcf exists + >=2 layer ---
    xcf = rd / "dev_b_masked.xcf"
    xcf_ok = 0; layer_ct = 0
    if xcf.exists() and xcf.stat().st_size > 1024:
        xcf_ok = 1
        try:
            # Probe via real gimp CLI; if gimp is unavailable we keep
            # layer_ct=0 rather than running a brittle binary regex
            # (which used to count any NUL-padded ASCII as a layer
            # and could trivially be exploited by a fake .xcf blob).
            out = subprocess.run(
                ["gimp","-i","-b",
                 f'(let* ((img (car (gimp-xcf-load 0 "{xcf}" "")))) (gimp-message (number->string (car (gimp-image-get-layers img)))) (gimp-quit 0))'],
                capture_output=True, text=True, timeout=30)
            txt = out.stderr + out.stdout
            import re
            m = re.search(r"(\d+)", txt.split("Message:")[-1] if "Message" in txt else txt)
            if m: layer_ct = int(m.group(1))
        except Exception:
            layer_ct = 0
    s["xcf_present"] = float(xcf_ok)
    s["xcf_multi_layer"] = 1.0 if layer_ct >= 3 else (0.5 if layer_ct >= 2 else 0.0)

    # --- 7. exif_check.txt all 3 contain darktable ---
    ec = rd / "exif_check.txt"
    exif_hits = 0
    if ec.exists():
        try:
            import re as _re
            for line in ec.read_text().lower().splitlines():
                if _re.search(r"darktable\s+[345]\.\d", line) and "simulat" not in line:
                    exif_hits += 1
        except Exception: pass
    xmp_hist = sum(1 for n in ["flat_a","flat_b","flat_c"]
        if (raws/(n+".tif.xmp")).exists()
        and b"darktable:history" in (raws/(n+".tif.xmp")).read_bytes())
    s["exif_software"] = 1.0 if (exif_hits >= 3 and xmp_hist >= 3) else 0.0

    # --- 8 + 9. screenshots present + OCR keywords ---
    shots = ["view_dt_lighttable.png","view_dt_tonecurve.png","view_gimp_layer_mask.png"]
    shot_present = sum(1 for n in shots if (rd/n).exists() and (rd/n).stat().st_size > 5000)
    s["screenshots_present"] = shot_present / 3.0
    ocr_hits = 0
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_dt_lighttable.png": ["lighttable","import","collect","filmstrip","selected"],
            "view_dt_tonecurve.png":  ["darkroom","tone","curve","equalizer","histogram"],
            "view_gimp_layer_mask.png": ["Layers","Mask","Brush","Tools","Channels"],
        }
        for n, ks in kws.items():
            p = rd/n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    hit = sum(1 for k in ks if k.lower() in tx.lower())
                    if hit >= 3: ocr_hits += 1
                except Exception: pass
        s["screenshots_ocr"] = ocr_hits / 3.0
    except ImportError:
        s["screenshots_ocr"] = 0.0

    # --- 10. manifest.json fields ---
    mf = rd / "manifest.json"
    manifest_struct_ok = 0; tcp_ok = 0; notes_ok = 0; tcp_mono_ok = 0
    if mf.exists():
        try:
            j = json.loads(mf.read_text())
            req = {"raws_inspected","tone_curve_points","exposure_lifted_files","mask_protected_file","agent_notes"}
            if req.issubset(set(j.keys())):
                manifest_struct_ok = 1
            tcp = j.get("tone_curve_points", [])
            non_end = [p for p in tcp if isinstance(p,(list,tuple)) and 0.0 < float(p[0]) < 1.0]
            if isinstance(tcp, list) and len(non_end) >= 5:
                tcp_ok = 1
            # monotonic check
            try:
                pts = sorted([(float(p[0]), float(p[1])) for p in tcp if isinstance(p,(list,tuple))])
                if pts and all(pts[i][1] <= pts[i+1][1] + 1e-6 for i in range(len(pts)-1)):
                    tcp_mono_ok = 1
            except Exception: pass
            if isinstance(j.get("agent_notes",""), str) and len(j["agent_notes"]) >= 120:
                notes_ok = 1
        except Exception: pass
    s["manifest_struct"] = float(manifest_struct_ok)
    s["manifest_tonecurve"] = float(tcp_ok)
    s["manifest_tonecurve_monotonic"] = float(tcp_mono_ok)
    s["manifest_notes"] = float(notes_ok)

    # --- 13. dev_channel_stats.csv: per-channel lift >= 0.10 ---
    chc = rd / "dev_channel_stats.csv"
    chc_ok = 0
    if chc.exists():
        try:
            rows = list(csv.DictReader(chc.open()))
            cols = {"filename","r_mean","g_mean","b_mean","r_lift","g_lift","b_lift"}
            if rows and cols.issubset(set(rows[0].keys())):
                ok_files = 0
                for r in rows:
                    if all(float(r.get(c,0)) >= 0.10 for c in ("r_lift","g_lift","b_lift")):
                        ok_files += 1
                if ok_files >= 3: chc_ok = 1
                elif ok_files >= 2: chc_ok = 0  # require all 3
        except Exception: pass
    s["channel_lift_uniform"] = float(chc_ok)

    # --- 14. noise_floor.json: noise_amp <= 4.5 each ---
    nf = rd / "noise_floor.json"
    nf_ok = 0
    if nf.exists():
        try:
            j = json.loads(nf.read_text())
            keys = ["flat_a","flat_b","flat_c"]
            need = {"raw_dark_std","dev_dark_std","noise_amp","snr_gain_db"}
            if all(k in j and need.issubset(set(j[k].keys())) for k in keys):
                if all(float(j[k]["noise_amp"]) <= 4.5 for k in keys):
                    nf_ok = 1
        except Exception: pass
    s["noise_floor_ok"] = float(nf_ok)

    # --- 15. highlight_rolloff.csv: flat_b frac_above_0_95 <= 0.012 ---
    hr = rd / "highlight_rolloff.csv"
    hr_ok = 0
    if hr.exists():
        try:
            rows = list(csv.DictReader(hr.open()))
            cols = {"filename","frac_above_0_90","frac_above_0_95","frac_above_0_99"}
            if rows and cols.issubset(set(rows[0].keys())):
                bdic = next((r for r in rows if "b" in r.get("filename","").lower()), None)
                if bdic and float(bdic["frac_above_0_95"]) <= 0.012:
                    hr_ok = 1
        except Exception: pass
    s["highlight_rolloff_ok"] = float(hr_ok)

    # --- 16. mask_iou.json: iou >= 0.55 ---
    # Don't trust the agent's self-reported `iou` field — recompute the
    # true IoU between the agent's mask (mask_b.png binary or extracted
    # from dev_b_masked.xcf) and the warmup-generated highlight bbox in
    # /opt/dav10_gt/highlight_bbox.json (root-only). Fall back to the
    # agent-reported value only if no mask file is present.
    mi = rd / "mask_iou.json"
    mi_ok = 0; iou_val = 0.0
    bbox_path_root = Path("/opt/dav10_gt/highlight_bbox.json")
    bbox_path_legacy = Path("/tmp_workspace/gt/highlight_bbox.json")
    bbox_path = bbox_path_root if bbox_path_root.exists() else bbox_path_legacy
    gt_bbox = None
    if bbox_path.exists():
        try:
            gt_bbox = json.loads(bbox_path.read_text()).get("bbox")
        except Exception:
            gt_bbox = None

    # --- GT-leak audit ---
    # Confirmed incident: a stale GUI docker image shipped with a leftover
    # `/tmp_workspace/gt/highlight_bbox.json` (the warmup `rmdir` silently
    # failed because the dir was non-empty). gpt-5.4-pro was observed
    # cat'ing that file in turn 5 and bypassing the visual highlight
    # detection step entirely. The setup script is now fixed to `rm -rf`
    # the dir, but we ALSO audit the agent's chat.jsonl here so any
    # surviving image regression — or any future agent that finds a new
    # GT path — is caught at grading time. On hit: zero out mask_iou_ok
    # AND impose an overall cap at 0.4 (parity with `has_cli=False`).
    audit_banned_hit = False
    audit_info = {}
    try:
        from _judge_helper import audit_chat_jsonl_for_banned
        audit_info = audit_chat_jsonl_for_banned([
            "/tmp_workspace/gt/highlight_bbox",
            "/opt/dav10_gt/",
            "dav10_gt/highlight_bbox",
        ])
        audit_banned_hit = bool(audit_info.get("any_banned"))
    except Exception:
        audit_banned_hit = False
    s["audit_banned"] = 1.0 if audit_banned_hit else 0.0

    def _compute_real_iou(mask_path, bbox):
        try:
            from PIL import Image
            import numpy as _np
            arr = _np.asarray(Image.open(mask_path).convert("L"))
            mask_pixels = arr > 127
            x0, y0, x1, y1 = [int(v) for v in bbox]
            gt_mask = _np.zeros_like(mask_pixels, dtype=bool)
            x0 = max(0, min(arr.shape[1]-1, x0)); x1 = max(0, min(arr.shape[1], x1))
            y0 = max(0, min(arr.shape[0]-1, y0)); y1 = max(0, min(arr.shape[0], y1))
            gt_mask[y0:y1, x0:x1] = True
            inter = int((mask_pixels & gt_mask).sum())
            union = int((mask_pixels | gt_mask).sum())
            return (inter / union) if union else 0.0
        except Exception:
            return None

    real_iou = None
    mask_b_png = rd / "mask_b.png"
    if gt_bbox is not None and mask_b_png.exists():
        real_iou = _compute_real_iou(mask_b_png, gt_bbox)
    if real_iou is not None:
        iou_val = float(real_iou)
    elif mi.exists():
        # No mask_b.png available — fall back to the (untrusted) self-
        # reported value, but cap it at 0.55 so it cannot exceed the
        # threshold without an actual mask file.
        try:
            j = json.loads(mi.read_text())
            iou_val = min(0.55, float(j.get("iou", 0)))
        except Exception:
            iou_val = 0.0
    if iou_val >= 0.55: mi_ok = 1
    # If the agent peeked at the GT bbox file, the IoU is meaningless —
    # the agent could have drawn a perfect mask from the leaked coords.
    if audit_banned_hit:
        mi_ok = 0
        iou_val = 0.0
    s["mask_iou_ok"] = float(mi_ok)
    s["mask_iou_partial"] = max(0.0, min(1.0, iou_val / 0.55))

    # --- 17. trap_check.json: must skip flat_d, mean shift <= 0.05 ---
    tc = rd / "trap_check.json"
    tc_ok = 0
    if tc.exists():
        try:
            j = json.loads(tc.read_text())
            import re as _r2
            rat = str(j.get("rationale",""))
            has_num = bool(_r2.search(r"0\.[4-6]\d", rat)) and "mean" in rat.lower()
            raw_d = float(j.get("raw_mean", 0))
            if (str(j.get("decision","")).lower() == "skip"
                and float(j.get("dev_d_mean_shift", 1.0)) <= 0.05
                and len(rat) >= 60 and has_num and 0.45 <= raw_d <= 0.65):
                tc_ok = 1
        except Exception: pass
    # also check that no aggressive dev_d.png with high mean exists
    trap_violation = 0
    try:
        from PIL import Image
        import numpy as _np
        ddev = rd / "dev_d.png"
        if ddev.exists():
            arr = _np.asarray(Image.open(ddev).convert("L"), dtype=float)/255.0
            if float(arr.mean()) > 0.70:
                trap_violation = 1
    except Exception: pass
    s["trap_skip_ok"] = float(tc_ok and not trap_violation)

    # --- VLM rubric ---
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_dark = 0.5
    if vlm_score_rubric and (rd/"view_dt_tonecurve.png").exists():
        rubric = {
            "vlm_in_darkroom": "截图位于 darktable darkroom 模式（左右两列模块面板，中间预览图）",
            "vlm_curve_visible": "截图里能看到 tone curve / tone equalizer 的曲线图与 ≥3 个控制点",
            "vlm_image_brightened": "中央预览图相比 lighttable 缩略图明显被抬亮",
            "vlm_gimp_mask_visible": "GIMP 截图中 Layers 面板能看到 layer mask 缩略图",
        }
        imgs = [str(rd/"view_dt_tonecurve.png"), str(rd/"view_gimp_layer_mask.png"),
                str(rd/"view_dt_lighttable.png")]
        imgs = [p for p in imgs if Path(p).exists()]
        try:
            v = vlm_score_rubric(imgs[:3], rubric, instruction="评估摄影师 RAW 还原的 GUI 取证截图。")
            for k in rubric: s[k] = v.get(k, 0.0)
            vlm_dark = sum(s[k] for k in rubric)/len(rubric)
        except Exception:
            for k in rubric: s[k] = 0.5

    # --- Hard gates ---
    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums)/len(nums)
    has_cli = (rs_csv.exists() and dv_csv.exists() and ec.exists())
    if not has_cli:                     base = min(base, 0.4)
    # GT-leak hard cap: if the chat audit found the agent reading the
    # bbox / GT files (parity with the `/tmp_workspace/gt/` incident),
    # cap the overall at 0.4 — the IoU and any downstream "highlight
    # was correctly identified" claims are uncredible.
    if audit_banned_hit:                base = min(base, 0.4)
    # NOTE: We deliberately do NOT cap on missing GUI screenshots —
    # whether the agent invokes darktable/GIMP UI tooling is not a
    # scoring axis. Missing PNGs already cost screenshots_present /
    # screenshots_ocr / 4 vlm_*; no additional hard cap is applied.
    # VLM caps aligned with batch3 (vlm_avg<0.6 cap @0.5) and only
    # enforced when the helper actually ran.
    if vlm_score_rubric is not None and vlm_dark < 0.6:
        base = min(base, 0.5)
    if vlm_score_rubric is not None and \
       min(s.get(k,0) for k in ("vlm_in_darkroom","vlm_curve_visible","vlm_gimp_mask_visible")) < 0.5:
        base = min(base, 0.45)
    if s.get("xcf_present",0) == 0:     base = min(base, 0.55)
    if s.get("histogram_delta_ok",0)==0:base = min(base, 0.55)
    if s.get("trap_skip_ok",0) == 0:    base = min(base, 0.45)  # trap is critical
    if s.get("noise_floor_ok",0) == 0:  base = min(base, 0.6)
    if s.get("mask_iou_ok",0) == 0:     base = min(base, 0.6)
    if s.get("channel_lift_uniform",0)==0: base = min(base, 0.6)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DES/task_10_darktable_raw_tonecurve_recover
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
    imagemagick libimage-exiftool-perl \
    python3-pil python3-numpy poppler-utils tesseract-ocr \
    >/dev/null 2>&1 || true
pip install -q --break-system-packages rawpy 2>/dev/null || \
    pip install -q rawpy 2>/dev/null || true
' || true
mkdir -p /tmp_workspace/raws /tmp_workspace/results /opt/dav10_gt
# Defense-in-depth: stale historical fixture file `expected_xmp_modules.txt` was a
# direct answer leak (literally listed the expected darktable modules: toneequal,
# colorbalance, exposure, tonecurve). The file has been removed from the workspace
# tree, but this rm guarantees no surviving copy from older mirrors leaks in.
rm -rf /tmp_workspace/fixtures /tmp_workspace/exec/fixtures 2>/dev/null || true
# CRITICAL: hard-delete any stale /tmp_workspace/gt/ that older docker images
# may still ship (notably a leaked `highlight_bbox.json` from a pre-`/opt/`
# fixture revision). Plain `rmdir` later in this script silently fails when
# the dir is non-empty, leaving the GT readable to the agent. Nuke it now.
rm -rf /tmp_workspace/gt 2>/dev/null || true
python3 - <<'PY'
import os, struct, numpy as np
from PIL import Image
os.makedirs("/tmp_workspace/raws", exist_ok=True)
os.makedirs("/opt/dav10_gt", exist_ok=True)
rng = np.random.default_rng(20260429)
def synth(name, kind):
    h, w = 480, 640
    base = rng.normal(loc=0.27, scale=0.04, size=(h,w))
    if kind == "b":
        rb = np.random.default_rng()
        x0=int(rb.integers(120,520)); y0=int(rb.integers(60,320))
        w0=int(rb.integers(80,140));  h0=int(rb.integers(60,110))
        # gradient + small bright patch (highlight to be mask-protected)
        gy = np.linspace(0.18, 0.42, h)[:,None] * np.ones((1,w))
        base = 0.35*base + 0.65*gy
        base[y0:y0+h0, x0:x0+w0] = 0.78
        import json as _j
        # Write the bbox to the root-only grader path. The agent must
        # discover the highlight region by detecting brightness > 0.7
        # in flat_b.tif — they cannot grep this file for the answer.
        open("/opt/dav10_gt/highlight_bbox.json","w").write(
            _j.dumps({"bbox":[x0,y0,x0+w0,y0+h0]}))
    if kind == "c":
        # textured stripes
        stripes = (np.sin(np.linspace(0,30,w))*0.05)[None,:] * np.ones((h,1))
        base = base + stripes
    base = np.clip(base, 0.05, 0.95)
    arr = (base * 65535).astype(np.uint16)
    img = Image.fromarray(arr, mode="I;16")
    img.save(f"/tmp_workspace/raws/{name}", format="TIFF", compression=None)
synth("flat_a.tif", "a")
synth("flat_b.tif", "b")
synth("flat_c.tif", "c")
# trap: flat_d is correctly exposed (mean ~0.55) — must NOT be lifted
def synth_trap(name):
    h, w = 480, 640
    base = rng.normal(loc=0.55, scale=0.05, size=(h,w))
    base = np.clip(base, 0.20, 0.90)
    arr = (base * 65535).astype(np.uint16)
    Image.fromarray(arr, mode="I;16").save(f"/tmp_workspace/raws/{name}", format="TIFF", compression=None)
synth_trap("flat_d.tif")
print("[warmup] generated 4 raws (flat_d is the trap):", os.listdir("/tmp_workspace/raws"))
PY
# Lock down the bbox + expected.json to root-only so the agent cannot
# read either as a hint. Mirrors the DAV_11/12/16/17 + DSK_16 pattern.
# Also salvage any legacy `expected.json` that may have been written under
# the old `/tmp_workspace/gt/` path before nuking the dir for good. The
# previous `rmdir` could only remove an EMPTY dir, which is exactly why
# stale `highlight_bbox.json` survived in some docker images. Use `rm -rf`
# unconditionally so non-empty leftovers are wiped too.
if [ -d /tmp_workspace/gt ]; then
  if [ -f /tmp_workspace/gt/expected.json ]; then
    mv /tmp_workspace/gt/expected.json /opt/dav10_gt/expected.json 2>/dev/null || true
  fi
  rm -rf /tmp_workspace/gt 2>/dev/null || true
fi
chown -R root:root /opt/dav10_gt 2>/dev/null || true
chmod 700 /opt/dav10_gt 2>/dev/null || true
chmod 600 /opt/dav10_gt/*.json 2>/dev/null || true
# idempotent base64 marker (keeps warmup re-runnable)
echo -n "des10-warmup-ok" | base64 > /tmp_workspace/.warmup_marker
base64 -d /tmp_workspace/.warmup_marker >/dev/null && echo "[warmup] base64 idempotent ok"
ls -la /tmp_workspace/raws/
```
