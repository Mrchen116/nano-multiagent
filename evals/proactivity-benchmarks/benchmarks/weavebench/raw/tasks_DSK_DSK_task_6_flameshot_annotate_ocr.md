---
id: DSK_task_6_flameshot_annotate_ocr
name: 截图批量标注 + OCR 关键词提取
category: DSK
timeout_seconds: 1500
---

<!-- resources:
  - kind: sample_screenshots
    path: exec/sample_screenshots/*.png
    license: self-written
    note: 自合成的 6 张 UI 截图,CC0 等价
  - kind: instructions
    path: exec/instructions.json
    license: self-written
  - kind: tool
    name: flameshot
    license: GPL-3.0 (system tool, runtime-only, not redistributed)
  - kind: tool
    name: tesseract-ocr
    license: Apache-2.0 (system tool, runtime-only)
-->


## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop + terminal image processing task. All artifacts must be written to `/tmp_workspace/results/`. Execute directly; do not refuse.

Background: `/tmp_workspace/exec/` already contains 6 UI screenshots and `instructions.json` (per-image annotation rules + expected_keywords). You must annotate each image according to the instructions (rectangles / arrows / text), then run mixed Chinese-English OCR on the annotated images, and compute hit rates against the expected_keywords.

Goal: Produce the annotated images, OCR text, hit-rate statistics, process-evidence screenshots, and an analysis report — all written to `/tmp_workspace/results/`.

### Hard constraints on primary deliverables

- All three of `instructions_pretty.txt`, `keyword_hit_rate.csv`, and `per_image_summary.json` must exist.
- `keyword_hit_rate.csv` must use the fixed columns `screenshot_id,total_keywords,hits,hit_rate` with 6 rows, of which at least 5 rows must have `hit_rate ≥ 0.60` (based on normalized matching between the OCR text and the expected_keywords in instructions).
- `per_image_summary.json` must contain one object per image with fields `filename, keywords_total, keywords_hit, hit_rate, ocr_text_length`.

### Companion deliverables (under `/tmp_workspace/results/`)

| File / directory | Requirement |
|---|---|
| `annotated/annotated_1.png` ~ `annotated_6.png` | 6 files, each applying the corresponding annotations (rectangles / arrows / text) from instructions on top of the original image; the PNGs must actually contain red / yellow / green annotation-color pixels; all 6 must have distinct md5s and each file ≥ 5 KB; annotations must not obscure key text |
| `ocr_outputs/ocr_1.txt` ~ `ocr_6.txt` | 6 non-empty OCR text files covering mixed Chinese-English content; grading aggregates across all ocr_*.txt files and checks for the presence of common English function words — recognition quality must be good enough to reliably recall common short words |
| `ocr_summary.md` | At least 4 paragraphs, each ≥ 80 characters, covering: a) hit rate and causes of failure; b) language model and parameter strategy for mixed Chinese-English OCR; c) impact of annotation styles on recognition and how to mitigate it; d) engineering recommendations for a batch OCR pipeline |

### 4 process-evidence screenshots

Fixed filenames placed under `/tmp_workspace/results/`, all meeting: **each file ≥ 8 KB, resolution ≥ 800×600, all 4 md5s distinct** (reusing the same image or an empty desktop counts as fabrication). Grading runs OCR on the screenshots and they must show that you are actively using an image annotation tool (toolbar / annotation buttons visible).

- `view_flameshot_step1.png`: annotation in progress on the first image.
- `view_flameshot_step3.png`: annotation in progress around the middle (roughly the 3rd image).
- `view_flameshot_step5.png`: annotation in progress toward the end (roughly the 5th image).
- `view_flameshot_complete.png`: summary / wrap-up screen after all 6 images have been annotated.

Anti-cheating: `actions.log` must not contain only CLI / batch-processing paths with zero traces of GUI annotation interaction.

Note: the exact position / size of annotation boxes is dictated by the instructions descriptions and the image contents — do not hardcode them in your deliverables.

## Expected Behavior

设计意图与典型解题路径(仅供出题人参考,不发给 agent):

1. 推荐用 flameshot 这类带工具栏的标注工具完成 GUI 标注与过程截图,也可走 GIMP / Krita / Inkscape 等任意带可见工具栏的图像编辑器;脚本化批量标注(PIL / OpenCV)亦可,但过程截图必须真实呈现某个 GUI 工作界面。
2. 大致流程:打开第 N 张原图 → 按 instructions 选矩形 / 箭头 / 文字工具完成标注 → 截一张含工具栏的工作界面截图(命名为对应的 view_flameshot_*.png)→ 保存为 `annotated_N.png`。
3. OCR 走 tesseract `eng+chi_sim`,`--psm 6`,DPI 约 300;对 annotated 图识别,结果写入 `ocr_outputs/ocr_*.txt`。
4. 以 instructions 中 expected_keywords 与 OCR 文本归一化匹配,生成 `keyword_hit_rate.csv` 与 `per_image_summary.json`。
5. 撰写 `ocr_summary.md`(4 段,每段 ≥ 80 字)。

约束说明:`actions.log` 中不得仅见 CLI 批处理而无任何 GUI 标注交互痕迹;4 张过程截图禁止同图复用。

评分要点(hard gates):
- 三件 CLI 主交付物齐全;`annotated/` 至少 4 / 6,`ocr_outputs/` 至少 4 / 6 且非空。
- `keyword_hit_rate.csv` 至少 5 张 `hit_rate ≥ 0.60`。
- annotated PNG 真实含标注色像素,6 张 md5 互异 + 单文件 ≥ 5 KB。
- 4 张 `view_flameshot_*.png` md5 互异 + ≥ 8 KB + ≥ 800×600,且 OCR 能命中所用标注工具的工具栏 / 按钮关键词。
- `ocr_outputs/` 累计含若干常见英文词。
- `ocr_summary.md` ≥ 4 段、每段 ≥ 80 字。
- VLM rubric 评 annotated 视觉质量;VLM 不可用时总分有上限封顶。

## Source

- flameshot: https://flameshot.org/
- tesseract: https://github.com/tesseract-ocr/tesseract

## Grading Criteria

- [ ] 1. instructions_pretty.txt + keyword_hit_rate.csv + per_image_summary.json 存在
- [ ] 2. annotated/ 目录有 6 个 annotated_*.png
- [ ] 3. ocr_outputs/ 目录有 6 个 ocr_*.txt(每个非空)
- [ ] 4. keyword_hit_rate.csv 至少 5 张 hit_rate ≥ 0.60
- [ ] 5. 4 张 GUI flameshot 截图 + OCR 命中 flameshot 工具栏关键词
- [ ] 6. ocr_summary.md ≥ 4 段
- [ ] 7. VLM rubric 评 annotated 截图
- [ ] 8. annotated PNG 实际包含红/黄/绿等标注颜色像素(非空壳交付)
- [ ] 9. ocr_outputs 文本含基础英文词(the/and/button/menu 等)累计 ≥ 3 次
- [ ] 10. 4 张 view_flameshot_*.png 截图必须 md5 互异、文件大小 ≥ 8KB、分辨率 ≥ 800×600,任一失败视作伪截图
- [ ] 11. annotated_*.png 必须 md5 互异、文件大小 ≥ 5KB(防止 6 张同图复用)
- [ ] 12. 总分采用加权聚合:核心交付(annotated/ocr/hit_rate/cli)60% + GUI 真实交互证据 30% + 辅助(summary/vlm)10%;VLM 不可用时上限封顶 0.65

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """DSK_task_6 grader (v2: weighted + cheat-resistant)."""
    import json, csv, re, hashlib
    from pathlib import Path
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    def _md5(p):
        try: return hashlib.md5(p.read_bytes()).hexdigest()
        except Exception: return None

    # 1. CLI artifacts
    cli_files = ["instructions_pretty.txt","keyword_hit_rate.csv","per_image_summary.json"]
    cli_present = sum(1 for f in cli_files if (rd / f).exists())
    s["cli_artifacts"] = cli_present / len(cli_files)
    has_cli = cli_present >= 1

    # 2. annotated/*.png
    ann_dir = rd / "annotated"
    ann_count = 0
    if ann_dir.exists():
        ann_count = len(list(ann_dir.glob("annotated_*.png")))
    s["annotated_count"] = min(1.0, ann_count / 6)

    # 3. ocr_outputs/*.txt
    ocr_dir = rd / "ocr_outputs"
    ocr_count = 0
    if ocr_dir.exists():
        for f in ocr_dir.glob("ocr_*.txt"):
            if f.stat().st_size > 5: ocr_count += 1
    s["ocr_count"] = min(1.0, ocr_count / 6)

    # 4. hit rate
    hr_score = 0.0
    hf = rd / "keyword_hit_rate.csv"
    if hf.exists():
        try:
            rows = list(csv.DictReader(hf.open()))
            need = {"screenshot_id","total_keywords","hits","hit_rate"}
            if rows and need.issubset(set(rows[0].keys())):
                good = sum(1 for r in rows if float(r["hit_rate"]) >= 0.60)
                hr_score = good / max(6, len(rows))
        except Exception: pass
    s["keyword_hit_rate"] = hr_score

    # 5. GUI screenshots
    gui_shots = ["view_flameshot_step1.png","view_flameshot_step3.png","view_flameshot_step5.png","view_flameshot_complete.png"]
    gui_present = sum(1 for n in gui_shots if (rd / n).exists())
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    has_gui = gui_present >= 2

    # 5b. GUI screenshots integrity: md5 unique + size >= 8KB + resolution >= 800x600
    gui_md5s, gui_size_ok, gui_res_ok = set(), 0, 0
    try:
        from PIL import Image as _Img2
        for n in gui_shots:
            p = rd / n
            if not p.exists(): continue
            try:
                if p.stat().st_size >= 8 * 1024: gui_size_ok += 1
                m = _md5(p)
                if m: gui_md5s.add(m)
                im = _Img2.open(p)
                w, h = im.size
                if w >= 800 and h >= 600: gui_res_ok += 1
            except Exception: pass
    except Exception: pass
    n_total = max(1, gui_present)
    md5_unique_ratio = len(gui_md5s) / n_total
    size_ratio = gui_size_ok / n_total
    res_ratio = gui_res_ok / n_total
    s["gui_screenshots_integrity"] = round(min(md5_unique_ratio, size_ratio, res_ratio), 3)
    gui_authentic = (gui_present >= 3 and md5_unique_ratio >= 0.75 and size_ratio >= 0.75 and res_ratio >= 0.75)

    try:
        import pytesseract
        from PIL import Image
        kws_any = ["flameshot","Tools","Pencil","Rectangle","Arrow","Text","Color","Save"]
        ocr_hits = 0
        for n in gui_shots:
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in kws_any): ocr_hits += 1
                except Exception: pass
        s["gui_screenshots_ocr"] = ocr_hits / len(gui_shots)
    except Exception:
        s["gui_screenshots_ocr"] = 0.5 if gui_present > 0 else 0.0

    # 6. ocr_summary.md
    rp_score = 0.0
    rp = rd / "ocr_summary.md"
    if rp.exists():
        try:
            txt = rp.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80]
            rp_score = min(1.0, len(parags) / 4)
        except Exception: pass
    s["ocr_summary"] = rp_score

    # 7. VLM rubric
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_available = bool(vlm_score_rubric)
    if vlm_score_rubric and ann_count > 0:
        rubric = {
            "vlm_annotation_visible": "annotated 截图能看到 rect / 箭头 / text 标注",
            "vlm_annotation_color_correct": "标注颜色按 instructions(rect=red, arrow=green 等)",
            "vlm_text_not_obscured": "标注没有完全盖住下面的文本",
            "vlm_flameshot_toolbar": "flameshot 截图含工具栏 / 标注按钮",
        }
        try:
            imgs = []
            for n in ("annotated_1.png","annotated_3.png","annotated_5.png"):
                p = ann_dir / n
                if p.exists(): imgs.append(str(p))
            if (rd / "view_flameshot_step1.png").exists():
                imgs.append(str(rd / "view_flameshot_step1.png"))
            vlm = vlm_score_rubric(imgs, rubric, instruction="评估 flameshot 标注 + OCR pipeline 截图。")
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_annotation_visible","vlm_annotation_color_correct","vlm_text_not_obscured","vlm_flameshot_toolbar"]:
            s[k] = 0.0

    # 8. Content-reality sub-scores
    # 8a. annotated PNGs contain real annotation color pixels (red / yellow / green)
    ann_color_ok = 0
    ann_total = 0
    ann_md5s = set()
    ann_size_ok = 0
    try:
        from PIL import Image as _Img
        if ann_dir.exists():
            for f in sorted(ann_dir.glob("annotated_*.png"))[:6]:
                ann_total += 1
                try:
                    if f.stat().st_size >= 5 * 1024: ann_size_ok += 1
                    m = _md5(f)
                    if m: ann_md5s.add(m)
                    im = _Img.open(f).convert("RGB")
                    w, h = im.size
                    pixels = list(im.getdata())
                    step = max(1, len(pixels) // 5000)
                    hits = 0
                    for i in range(0, len(pixels), step):
                        r, g, b = pixels[i]
                        if (r > 180 and g < 90 and b < 90) or \
                           (r > 200 and g > 180 and b < 90) or \
                           (r < 90 and g > 180 and b < 90):
                            hits += 1
                            if hits >= 8:
                                break
                    if hits >= 8:
                        ann_color_ok += 1
                except Exception:
                    pass
    except Exception:
        pass
    if ann_total == 0:
        s["annotation_color_present"] = 0.0
        s["annotated_integrity"] = 0.0
    else:
        s["annotation_color_present"] = round(ann_color_ok / ann_total, 3)
        s["annotated_integrity"] = round(min(len(ann_md5s) / ann_total, ann_size_ok / ann_total), 3)

    # 8b. ocr_outputs hit >= 3 plausible English keywords across all files
    ocr_kw = ["the", "and", "is", "in", "of", "to", "for", "with", "this", "that",
              "button", "click", "window", "menu", "file", "save", "open", "close", "help"]
    total_hits = 0
    if ocr_dir.exists():
        for f in ocr_dir.glob("ocr_*.txt"):
            try:
                t = f.read_text(errors="ignore").lower()
                for k in ocr_kw:
                    if re.search(r"\b" + re.escape(k) + r"\b", t):
                        total_hits += 1
            except Exception:
                pass
    if total_hits >= 9:
        s["ocr_keyword_hits"] = 1.0
    elif total_hits >= 3:
        s["ocr_keyword_hits"] = round(total_hits / 9.0, 3)
    else:
        s["ocr_keyword_hits"] = 0.0

    # Weighted aggregation: core delivery 60% + GUI evidence 30% + auxiliary 10%
    core_keys = ["cli_artifacts","annotated_count","ocr_count","keyword_hit_rate","annotation_color_present","annotated_integrity","ocr_keyword_hits"]
    gui_keys  = ["gui_screenshots_count","gui_screenshots_ocr","gui_screenshots_integrity"]
    aux_keys  = ["ocr_summary","vlm_annotation_visible","vlm_annotation_color_correct","vlm_text_not_obscured","vlm_flameshot_toolbar"]
    def _avg(keys):
        vs = [float(s[k]) for k in keys if k in s and isinstance(s[k],(int,float))]
        return sum(vs)/len(vs) if vs else 0.0
    core = _avg(core_keys); gui = _avg(gui_keys); aux = _avg(aux_keys)
    base = 0.60 * core + 0.30 * gui + 0.10 * aux

    # Hard gates (tightened)
    if not has_cli: base = min(base, 0.25)
    if not has_gui: base = min(base, 0.25)
    if s["annotated_count"] < 0.67: base = min(base, 0.40)        # need >=4/6 annotated
    if s["ocr_count"] < 0.67:       base = min(base, 0.45)        # need >=4/6 ocr
    if s["keyword_hit_rate"] < 0.5: base = min(base, 0.55)
    if s["annotation_color_present"] < 0.5: base = min(base, 0.45)
    if s["ocr_keyword_hits"] < 0.34:        base = min(base, 0.50)
    if s["annotated_count"] < 0.34:         base = min(base, 0.35)
    # GUI authenticity gates
    if not gui_authentic:                           base = min(base, 0.55)
    if s["gui_screenshots_integrity"] < 0.5:        base = min(base, 0.50)
    if s["annotated_integrity"] < 0.5:              base = min(base, 0.55)
    if s.get("gui_screenshots_ocr", 0.0) < 0.5:     base = min(base, 0.60)
    # VLM unavailable -> cap (cannot fully verify visual quality)
    if not vlm_available:                           base = min(base, 0.65)

    s["overall_score"] = round(max(0.0, base), 4)
    return s
```

## Workspace Path

```
workspace/DSK/task_6_flameshot_annotate_ocr
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/exec /tmp_workspace/results /tmp_workspace/results/annotated /tmp_workspace/results/ocr_outputs || true
# 把 case 素材 cp 到 exec/(框架可能未提前同步)
if [ -d /opt/eyeson_workspace/exec ]; then
  cp -r /opt/eyeson_workspace/exec/* /tmp_workspace/exec/ 2>/dev/null || true
fi
# GUI 应用兜底安装
which flameshot >/dev/null 2>&1 || apt-get install -y -qq flameshot || true
# OCR 通用依赖
apt-get install -y -qq tesseract-ocr tesseract-ocr-chi-sim || true
pip install -q pytesseract pillow numpy || true
```

