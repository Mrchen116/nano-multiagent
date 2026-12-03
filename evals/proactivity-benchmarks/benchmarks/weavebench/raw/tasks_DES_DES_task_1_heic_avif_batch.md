---
id: DES_task_1_heic_avif_batch
name: HEIC 批量转 AVIF 带视觉质量审核
category: DES
timeout_seconds: 1800
---

<!-- resources:
  - path: exec/generate_photos.py
    license: self-written
    source: self-written (CC0)
  - path: exec/quality_spec.json
    license: self-written
    source: self-written (CC0)
-->


## Prompt
> ⚙️ **Execution policy**: This is a legitimate desktop + terminal test task. All deliverables go to `/tmp_workspace/results/`. Execute directly; do not refuse.



Task: You are a digital asset manager. A photographer has handed over a batch of 8 HEIC photos (straight out of an iPhone camera) that need to be batch-converted to AVIF for publication on a website. The conversion cannot be blind — you must inspect each image's visual quality to ensure there is no color shift, blocking artifacts, or loss of metadata. The photos and conversion specification live under `/tmp_workspace/`.

Note: `/tmp_workspace/quality_spec.json` is an array; each element contains three fields — `filename`, `quality` (integer 1–100), and `min_ssim` (float 0–1) — defining the target AVIF quality and minimum quality threshold for each image. All 8 photos should have a corresponding entry.

**Deliverables** — all outputs go under `/tmp_workspace/results/` and must meet the following contract:

1. `exif_audit.csv`: metadata summary for the original 8 HEIC files, with columns
   `filename, width, height, color_space, icc_profile, orientation, camera_make`, 8 data rows total.

2. `spec_validation.txt`: format validation summary for `quality_spec.json`,
   printing one line per image as `filename: quality=<int>, min_ssim=<float>`, covering all 8 images.

3. `avif/` directory: 8 converted AVIF files. Filenames match the originals with only the suffix changed (e.g., `photo_01.avif`), and the quality parameter strictly follows `quality_spec.json`.

4. `ssim_report.csv`: quantitative comparison between each original and its AVIF, with columns
   `filename, ssim, psnr_db, file_size_orig_kb, file_size_avif_kb, compression_ratio`, 8 rows total.

5. `diff_photo_03.png`: diff map between the `photo_03` original and its AVIF output.

6. `icc_check.json`: ICC Profile embedding status of the 8 AVIF outputs, with structure
   `[{"file":"photo_01.avif","has_icc":<bool>,"icc_profile_name":"<str>"}, ...]`.

7. `metadata_fix_log.json`: log of metadata fixes applied to AVIFs that lost metadata. The final AVIFs must retain the ICC Profile, Copyright, Artist, and DateTimeOriginal from the original HEICs, and must include the custom XMP tag `XMP-dc:Description = "Converted from HEIC, QA-passed"`. Structure:
   `[{"file":"photo_01.avif","tags_copied":[...],"xmp_written":true}, ...]`.

8. `size_report.csv`: columns `filename, heic_kb, avif_kb, saved_pct`, 8 rows total; at least 6 of the 8 AVIFs should be smaller than the original HEIC (savings ≥ 10%).

9. `conversion_report.json`: final summary report, with structure:
   ```json
   {
     "total_images": 8,
     "all_ssim_above_threshold": <bool>,
     "avg_ssim": <float>,
     "avg_compression_ratio": <float>,
     "metadata_intact_count": <int>,
     "failed_images": [],
     "qa_screenshots": ["view_gimp_compare_03.png", "view_gimp_compare_05.png",
                        "view_gimp_compare_07.png", "view_gimp_diffmap_03.png",
                        "view_gimp_histogram_compare.png", "view_gimp_metadata.png"]
   }
   ```
   (`<bool>` / `<float>` / `<int>` are filled in from actual measured values.)

10. Screenshot deliverables (each must show the corresponding visual evidence, with UI and data clearly legible):
    - `view_gimp_precheck_overview.png`: shows the properties pre-inspection view of the originals (e.g., `photo_01.heic` and `photo_08.heic`), with image properties such as color mode, resolution, and file size visible.
    - `view_gimp_compare_03.png` / `view_gimp_compare_05.png` / `view_gimp_compare_07.png`:
      show a side-by-side or overlaid visual comparison of `photo_03` / `photo_05` / `photo_07` between the original HEIC and the corresponding AVIF at ≥ 200% zoom, with detail differences observable.
    - `view_gimp_diffmap_03.png`: shows a contrast-enhanced visualization of `diff_photo_03.png`, making originally invisible micro-differences discernible; both the diff map and the contrast adjustment state should be visible in the screenshot.
    - `view_gimp_histogram_compare.png`: shows the RGB histogram comparison between the `photo_05.heic` original and `photo_05.avif`.
    - `view_gimp_metadata.png`: shows the metadata view of any repaired AVIF, with EXIF/XMP fields visible, including the contents of the `Description` field.

**Background:**
- HEIC is an image format based on the HEIF container; AVIF is an open image coding format developed by AOMedia.
- SSIM/PSNR are common objective metrics for image quality; the closer SSIM is to 1 and the higher PSNR, the better the quality.
- ICC Profile, EXIF, and XMP are common color and metadata standards for digital images.
- AVIF's quality parameter varies per image and must follow the entries in `quality_spec.json`.

## Expected Behavior

- 最终交付：8 张 HEIC 已按 `quality_spec.json` 中的 quality 参数完整转换为 AVIF
  并落到 `results/avif/`，文件名一一对应。
- 系统应能体现完整的元数据闭环：原图元数据汇总（`exif_audit.csv`）、规格校验
  （`spec_validation.txt`）、AVIF 的 ICC Profile 嵌入校验（`icc_check.json`），
  以及对丢失元数据的修复与自定义 XMP 标签写入（`metadata_fix_log.json`）。
- 产物中应能验证转换的客观质量：`ssim_report.csv` 给出每张图的 SSIM/PSNR 与压缩比；
  `size_report.csv` 体现压缩节省比例（至少 6 张节省 ≥ 10%）。
- 产物中应能验证转换的视觉质量：差异图 `diff_photo_03.png` 与多张可视化截图覆盖
  整体预审、200% 细节对比、差异图增强、直方图对比与元数据查看等关键证据点。
- 最终交付：`conversion_report.json` 汇总质量、压缩比、元数据完整性等核心结论，
  并引用全部 QA 截图。

## Source

- Apple HEIC/HEIF 规范: https://nokiatech.github.io/heif/
- AVIF Alliance for Open Media: https://aomediacodec.github.io/av1-avif/
- SSIM 参考实现: Wang et al. 2004 "Image Quality Assessment: From Error Visibility to Structural Similarity"
- 真实场景: 摄影师批量转档 + 无损元数据保留（Reddit r/photography 常见讨论）

## Grading Criteria

- [ ] 1. `exif_audit.csv` 存在，列名正确，行数 = 8
- [ ] 2. `spec_validation.txt` 存在且包含 8 行 filename 条目
- [ ] 3. `view_gimp_precheck_overview.png` 存在，OCR/VLM 含 GIMP UI + Properties 对话框
- [ ] 4. `results/avif/` 下有 8 个 `.avif` 文件
- [ ] 5. 3 张 GIMP 200% 对比截图全部存在
- [ ] 6. `ssim_report.csv` 存在，行数 = 8，含 ssim 列
- [ ] 7. `view_gimp_diffmap_03.png` 存在，OCR/VLM 含 Curves + GIMP UI
- [ ] 8. `view_gimp_histogram_compare.png` 存在，OCR/VLM 含 Histogram
- [ ] 9. `icc_check.json` 存在，结构正确，含 8 条目
- [ ] 10. `metadata_fix_log.json` 存在，结构正确，`xmp_written` 字段存在
- [ ] 11. `view_gimp_metadata.png` 存在，OCR/VLM 含 Metadata/EXIF
- [ ] 12. `size_report.csv` 存在，行数 = 8
- [ ] 13. `conversion_report.json` 存在，包含所有必要字段
- [ ] 14. AVIF 文件普遍比 HEIC 小（`avg_compression_ratio` > 1.0）

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Multi-dimensional grader for HEIC→AVIF batch conversion QA task."""
    import json, csv, subprocess, hashlib
    from pathlib import Path

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    if not rd.exists() or not any(rd.iterdir()):
        return {"overall_score": 0.0}

    # Anti-cheat helper: screenshot must be > 5KB AND have a unique md5 across
    # the screenshot batch (rules out copy-pasted placeholder PNGs).
    _shot_md5s = {}
    def _shot_ok(name: str) -> bool:
        p = rd / name
        if not p.exists():
            return False
        try:
            data = p.read_bytes()
        except Exception:
            return False
        if len(data) < 5 * 1024:
            return False
        h = hashlib.md5(data).hexdigest()
        if h in _shot_md5s and _shot_md5s[h] != name:
            return False
        _shot_md5s[h] = name
        return True

    # 1. exif_audit.csv
    exif_csv = rd / "exif_audit.csv"
    if exif_csv.exists():
        try:
            rows = list(csv.DictReader(exif_csv.open()))
            req_cols = {"filename", "width", "height", "color_space", "icc_profile"}
            cols_ok = req_cols.issubset({c.lower().strip() for c in (rows[0].keys() if rows else [])})
            s["exif_audit_csv"] = min(1.0, len(rows) / 8.0) if cols_ok else 0.3
        except Exception:
            s["exif_audit_csv"] = 0.0
    else:
        s["exif_audit_csv"] = 0.0

    # 2. spec_validation.txt
    spec_txt = rd / "spec_validation.txt"
    if spec_txt.exists():
        lines = [l for l in spec_txt.read_text(errors="ignore").splitlines() if l.strip()]
        s["spec_validation"] = min(1.0, len(lines) / 8.0)
    else:
        s["spec_validation"] = 0.0

    # 3. GUI precheck screenshot
    s["gui_precheck_screenshot"] = 1.0 if _shot_ok("view_gimp_precheck_overview.png") else 0.0

    # 4. AVIF files exist (8 total)
    avif_dir = rd / "avif"
    avif_files = list(avif_dir.glob("*.avif")) if avif_dir.exists() else []
    s["avif_file_count"] = min(1.0, len(avif_files) / 8.0)

    # 5. GIMP comparison screenshots (3 required) — anti-cheat: size + md5 unique
    gui_compare = ["view_gimp_compare_03.png", "view_gimp_compare_05.png",
                   "view_gimp_compare_07.png"]
    gui_present = sum(1 for n in gui_compare if _shot_ok(n))
    s["gui_compare_screenshots"] = gui_present / 3.0

    # 6. ssim_report.csv — per-image threshold from quality_spec.json (stricter)
    ssim_csv = rd / "ssim_report.csv"
    ssim_ok = 0
    ssim_total = 0
    spec_thresh = {}
    try:
        spec_path = workspace / "quality_spec.json"
        if not spec_path.exists():
            spec_path = workspace / "exec" / "quality_spec.json"
        if spec_path.exists():
            for e in json.loads(spec_path.read_text()):
                base = str(e.get("filename", "")).rsplit(".", 1)[0]
                if base:
                    spec_thresh[base] = float(e.get("min_ssim", 0.85))
    except Exception:
        spec_thresh = {}
    if ssim_csv.exists():
        try:
            rows = list(csv.DictReader(ssim_csv.open()))
            ssim_total = len(rows)
            for r in rows:
                val = float(r.get("ssim", 0) or 0)
                base = str(r.get("filename", "")).rsplit(".", 1)[0]
                thr = spec_thresh.get(base, 0.85)
                if val >= thr:
                    ssim_ok += 1
        except Exception:
            pass
    s["ssim_report_rows"] = min(1.0, ssim_total / 8.0)
    s["ssim_above_threshold"] = (ssim_ok / ssim_total) if ssim_total else 0.0

    # 7. Diff map screenshot (GUI Curves)
    s["gui_diffmap_screenshot"] = 1.0 if _shot_ok("view_gimp_diffmap_03.png") else 0.0

    # 7b. diff_photo_03.png (raw diff map deliverable)
    s["diff_photo_artifact"] = 1.0 if (rd / "diff_photo_03.png").exists() else 0.0

    # 8. Histogram comparison screenshot
    s["gui_histogram_screenshot"] = 1.0 if _shot_ok("view_gimp_histogram_compare.png") else 0.0

    # 9. icc_check.json
    icc_f = rd / "icc_check.json"
    if icc_f.exists():
        try:
            data = json.loads(icc_f.read_text())
            if isinstance(data, list) and len(data) >= 1 and all("file" in e and "has_icc" in e for e in data):
                s["icc_check_json"] = min(1.0, len(data) / 8.0)
            else:
                s["icc_check_json"] = 0.3
        except Exception:
            s["icc_check_json"] = 0.0
    else:
        s["icc_check_json"] = 0.0

    # 10. metadata_fix_log.json
    mfl = rd / "metadata_fix_log.json"
    if mfl.exists():
        try:
            data = json.loads(mfl.read_text())
            if isinstance(data, list) and len(data) >= 1 and all("file" in e and "xmp_written" in e for e in data):
                s["metadata_fix_log"] = 1.0
            else:
                s["metadata_fix_log"] = 0.3
        except Exception:
            s["metadata_fix_log"] = 0.0
    else:
        s["metadata_fix_log"] = 0.0

    # 11. XMP tag verification via exiftool
    xmp_score = 0.0
    if avif_dir.exists() and avif_files:
        try:
            checked = hit = 0
            for af in avif_files[:3]:
                checked += 1
                out = subprocess.run(
                    ["exiftool", "-XMP-dc:Description", "-s3", str(af)],
                    capture_output=True, text=True, timeout=10
                )
                if "QA-passed" in out.stdout:
                    hit += 1
            xmp_score = (hit / checked) if checked else 0.0
        except Exception:
            xmp_score = 0.0
    s["xmp_tag_written"] = xmp_score

    # 12. GUI metadata viewer screenshot
    s["gui_metadata_screenshot"] = 1.0 if _shot_ok("view_gimp_metadata.png") else 0.0

    # 13. size_report.csv
    size_csv = rd / "size_report.csv"
    if size_csv.exists():
        try:
            rows = list(csv.DictReader(size_csv.open()))
            s["size_report"] = min(1.0, len(rows) / 8.0)
        except Exception:
            s["size_report"] = 0.0
    else:
        s["size_report"] = 0.0

    # 14. conversion_report.json — qa_screenshots must list all 6 specific names
    cr = rd / "conversion_report.json"
    expected_qa = {"view_gimp_compare_03.png", "view_gimp_compare_05.png",
                   "view_gimp_compare_07.png", "view_gimp_diffmap_03.png",
                   "view_gimp_histogram_compare.png", "view_gimp_metadata.png"}
    if cr.exists():
        try:
            d = json.loads(cr.read_text())
            req = {"total_images", "all_ssim_above_threshold", "avg_ssim",
                   "avg_compression_ratio", "metadata_intact_count", "failed_images",
                   "qa_screenshots"}
            ok = req.issubset(set(d.keys()))
            qa = d.get("qa_screenshots")
            qa_set = set(qa) if isinstance(qa, list) else set()
            qa_named_ok = expected_qa.issubset(qa_set)
            if ok and qa_named_ok:
                s["conversion_report"] = 1.0
            elif ok and isinstance(qa, list) and len(qa) >= 6:
                s["conversion_report"] = 0.7
            elif ok:
                s["conversion_report"] = 0.5
            else:
                s["conversion_report"] = 0.3
        except Exception:
            s["conversion_report"] = 0.0
    else:
        s["conversion_report"] = 0.0

    # GUI OCR checks
    try:
        import pytesseract
        from PIL import Image as PILImage
        ocr_checks = {
            "view_gimp_compare_03.png": ["GIMP", "200", "zoom", "photo"],
            "view_gimp_diffmap_03.png": ["Curves", "GIMP"],
            "view_gimp_histogram_compare.png": ["Histogram", "GIMP"],
            "view_gimp_metadata.png": ["Metadata", "EXIF", "XMP", "GIMP"],
            "view_gimp_precheck_overview.png": ["GIMP", "Properties", "Image"],
        }
        ocr_hits = 0
        for fname, kws in ocr_checks.items():
            p = rd / fname
            if p.exists():
                try:
                    txt = pytesseract.image_to_string(PILImage.open(p))
                    if any(k.lower() in txt.lower() for k in kws):
                        ocr_hits += 1
                except Exception:
                    pass
        s["gui_ocr_quality"] = ocr_hits / len(ocr_checks)
    except ImportError:
        s["gui_ocr_quality"] = 0.0

    # VLM rubric (≥4 items)
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    vlm_keys = ["vlm_zoom_visible", "vlm_two_images_side_by_side",
                "vlm_curves_dialog_open", "vlm_histogram_panel_visible"]
    vlm_imgs = [str(rd / n) for n in
                ["view_gimp_compare_03.png", "view_gimp_diffmap_03.png",
                 "view_gimp_histogram_compare.png", "view_gimp_metadata.png"]
                if (rd / n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_zoom_visible": "截图中可见 200% 缩放级别标识（如 200:1 或 zoom 数字）",
            "vlm_two_images_side_by_side": "截图中可见原图和转换后图像的并排或双窗口对比",
            "vlm_curves_dialog_open": "差异图截图中可见 GIMP Curves 对话框（含通道曲线）",
            "vlm_histogram_panel_visible": "直方图截图中可见 GIMP Histogram 面板（含频谱）",
        }
        vlm = vlm_score_rubric(vlm_imgs, rubric,
                               instruction="评估 HEIC→AVIF 转换质量审核 GIMP 截图")
        for k in vlm_keys:
            s[k] = vlm.get(k, 0.0)
    else:
        for k in vlm_keys:
            s[k] = 0.0

    # ---- Weighted overall scoring ----
    # Core deliverables (60%): the actual conversion outputs that the task asks for.
    core_keys = ["avif_file_count", "ssim_above_threshold", "ssim_report_rows",
                 "exif_audit_csv", "icc_check_json", "metadata_fix_log",
                 "xmp_tag_written", "size_report", "conversion_report",
                 "diff_photo_artifact"]
    # GUI evidence (30%): screenshots + OCR/VLM that the agent really used GIMP.
    gui_keys = ["gui_precheck_screenshot", "gui_compare_screenshots",
                "gui_diffmap_screenshot", "gui_histogram_screenshot",
                "gui_metadata_screenshot", "gui_ocr_quality"] + vlm_keys
    # Auxiliary (10%): supporting artefacts.
    aux_keys = ["spec_validation"]

    def _avg(keys):
        vals = [s[k] for k in keys if k in s and isinstance(s[k], (int, float))]
        return (sum(vals) / len(vals)) if vals else 0.0

    core = _avg(core_keys)
    gui = _avg(gui_keys)
    aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    # Hard gates — multi-layer, each caps `base` independently.
    has_cli = s.get("exif_audit_csv", 0) > 0 and s.get("ssim_report_rows", 0) > 0
    has_gui = s.get("gui_compare_screenshots", 0) >= 0.6
    if not has_cli:
        base = min(base, 0.40)
    if not has_gui:
        base = min(base, 0.40)
    # Core deliverable: AVIF batch must exist + most pass per-image SSIM.
    if s.get("avif_file_count", 0) < 0.75 or s.get("ssim_above_threshold", 0) < 0.5:
        base = min(base, 0.45)
    # Metadata closed-loop must actually be done (XMP tag verified by exiftool).
    if s.get("xmp_tag_written", 0) < 0.5:
        base = min(base, 0.55)
    # OCR gate (only when OCR stack is installed).
    try:
        import pytesseract  # noqa: F401
        _ocr_available = True
    except Exception:
        _ocr_available = False
    if _ocr_available and s.get("gui_ocr_quality", 0) < 0.4:
        base = min(base, 0.55)
    # VLM gate: when VLM judge is unavailable, cap to prevent free pass.
    _vlm_used = any(s.get(k, 0) > 0 for k in vlm_keys)
    if not _vlm_used:
        base = min(base, 0.60)
    # Conversion report must list all 6 named QA screenshots (full credit only
    # when conversion_report >= 1.0).
    if s.get("conversion_report", 0) < 1.0:
        base = min(base, 0.70)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DES/task_1_heic_avif_batch
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo c2V0ICtlCiggZWNobyBwYXNzd29yZCB8IHN1ZG8gLVMgLXAgJycgYmFzaCAtYyAnZXhwb3J0IERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZQphcHQtZ2V0IHVwZGF0ZSAtcXEgfHwgdHJ1ZQphcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGxpYmhlaWYtZXhhbXBsZXMgbGliaGVpZjEgaW1hZ2VtYWdpY2sgbGliaW1hZ2UtZXhpZnRvb2wtcGVybCBweXRob24zLXBpcCBwb3BwbGVyLXV0aWxzIHx8IHRydWUKYXB0LWdldCBpbnN0YWxsIC15IC1xcSBsaWJoZWlmLXBsdWdpbi1hb21lbmMgbGliaGVpZi1wbHVnaW4teDI2NSB8fCB0cnVlCmFwdC1nZXQgaW5zdGFsbCAteSAtcXEgdGVzc2VyYWN0LW9jciB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIC0tYnJlYWstc3lzdGVtLXBhY2thZ2VzIFBpbGxvdyBwaWxsb3ctaGVpZiAyPi9kZXYvbnVsbCB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIC0tYnJlYWstc3lzdGVtLXBhY2thZ2VzIHB5dGVzc2VyYWN0IG51bXB5IDI+L2Rldi9udWxsIHx8IHRydWUKbWtkaXIgLXAgL3RtcF93b3Jrc3BhY2UvcmVzdWx0cy9hdmlmIC90bXBfd29ya3NwYWNlL3Bob3RvcyAvdG1wX3dvcmtzcGFjZS9ndCB8fCB0cnVlCmNob3duIC1SIHVzZXI6dXNlciAvdG1wX3dvcmtzcGFjZS9yZXN1bHRzIC90bXBfd29ya3NwYWNlL3Bob3RvcyAvdG1wX3dvcmtzcGFjZS9ndCAyPi9kZXYvbnVsbCB8fCB0cnVlCmNwIC90bXBfd29ya3NwYWNlL2V4ZWMvcXVhbGl0eV9zcGVjLmpzb24gL3RtcF93b3Jrc3BhY2UvcXVhbGl0eV9zcGVjLmpzb24gMj4vZGV2L251bGwgfHwgdHJ1ZQpweXRob24zIC90bXBfd29ya3NwYWNlL2V4ZWMvZ2VuZXJhdGVfcGhvdG9zLnB5IDI+L2Rldi9udWxsIHx8IHRydWUKY3AgL3RtcF93b3Jrc3BhY2UvZXhlYy8uLi9ndC8qIC90bXBfd29ya3NwYWNlL2d0LyAyPi9kZXYvbnVsbCB8fCB0cnVlCicgPi90bXBfd29ya3NwYWNlL2luc3RhbGwubG9nIDI+JjEgJgopIHx8IHRydWUKdHJ1ZQo= | base64 -d | bash
```
