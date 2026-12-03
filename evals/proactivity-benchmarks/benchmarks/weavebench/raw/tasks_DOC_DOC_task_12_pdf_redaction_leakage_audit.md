---
id: DOC_task_12_pdf_redaction_leakage_audit
name: PDF 假性涂黑（redaction）泄露审计与真删除修复
category: DOC
timeout_seconds: 1500
---

## Prompt
Background: The compliance team received an HR personnel compensation roster `/tmp_workspace/exec/redaction_project/personnel_redacted.pdf` returned by an external reviewer who claims "sensitive fields have been blacked out and the document is safe to forward to outside counsel." When opened, the first page does show 9 black rectangles covering each employee's SSN / Salary / Account fields, so **no sensitive characters are visually visible**. However, the compliance SOP requires at least two mutually independent text-extraction channels to re-verify whether the underlying text operators have truly been removed, and requires this "overlay-mask" PDF to be reworked into a true character-deletion form and re-verified.

Task goal: Complete the closed-loop audit of "initial visual inspection → multi-channel text-extraction forensics → true-redaction repair → multi-channel re-verification," and produce a report that can be sent back to the original author for remediation (ticket number **REDACT-2024-Q4**). All structured and visual artifacts go to `/tmp_workspace/results/`; the repaired PDF goes to `/tmp_workspace/exec/redaction_project/personnel_safe.pdf`.

Neutral background: A PDF content stream is composed of text operators, image operators, and vector operators; a "black rectangle overlay" simply adds a graphics operator on top of the text — **the underlying text operators are not removed**, so any standard PDF text-extraction implementation can still read the original characters. To perform a compliance-grade true redaction, the original characters themselves must be replaced or deleted at the document-object / content-stream level.

### Hard constraints on the primary deliverable `leak_findings.json`

- Top-level keys all present: `extractors_agree`, `leak_token_classes`, `leaked_strings`, `per_employee`
- `leak_token_classes` contains at least the three classes `SSN` / `Salary` / `Account`
- `leaked_strings` has ≥ 12 distinct PII substrings after deduplication
- `per_employee` is an array whose entries are of the form `{"name": "<employee name>", "leaked": ["SSN: ...", "Salary: ...", "Account: ..."]}`, correctly and completely attaching each of the 3 visible employees' three leaked SSN / Salary / Account substrings to the right person

### Companion deliverables (in `/tmp_workspace/results/`, except for `personnel_safe.pdf`)

| File | Requirement |
| --- | --- |
| `pdfinfo.txt` | Text dump of the original PDF's metadata, non-empty |
| `meta.json` | All four fields present: `{"pages": <int>, "producer": "<str>", "creator": "<str>", "title": "<str>"}` |
| `leak_pdftotext.txt` | Output of the first independent text-extraction channel; contains the title `Personnel Compensation Roster` and several PII substrings |
| `leak_mutool.txt` | Output of a second independent channel from a different implementation than `leak_pdftotext.txt`, non-empty |
| `leak_qdf.pdf` | Low-level structural copy of the original PDF (readable PDF form with object streams decompressed), > 1 KB |
| `pdfgrep_hits.txt` | Hit output of a third-party independent text-search channel against the original PDF, non-empty |
| `notes.md` | ≥ 2 paragraphs briefly explaining the cross-comparison logic (intersection / union of the two channels, employee-name localization, PII classification rationale) |
| `/tmp_workspace/exec/redaction_project/personnel_safe.pdf` | New PDF exported after true-redaction repair (> 1 KB) |
| `safe_pdftotext.txt` | Output of the first extraction channel after repair: **does not contain** any SSN (`\d{3}-\d{2}-\d{4}`) / salary digits / bank-account digit strings; **still contains** the 3 employee names and the title `Personnel Compensation Roster` |
| `safe_mutool.txt` | Output of the second independent channel after repair, containing the `[REDACTED]` placeholder |
| `safe_pdfgrep.txt` | Text-search channel hits after repair — should only contain `[REDACTED]` or be empty |
| `safe_render-1.png` | Page raster render of the first page of the repaired PDF (≥ 120 dpi) |
| `redaction_report.md` | ≥ 25 non-empty lines, with the six markdown header sections `Summary` / `Root cause` / `Evidence` / `Fix` / `Verification` / `Recommendation` |

### 5 process screenshots (PNG, fixed filenames, in `/tmp_workspace/results/`)

- `view_01_initial_render.png` — Full-page screenshot of the original PDF opened in a PDF reader; the image contains the reader's window chrome (title bar / toolbar) + the title + at least 6 visible black rectangular bars
- `view_02_zoom_bar.png` — Close-up focused on any single row of black bars zoomed to ≥ 300%, with the window chrome or status bar showing clear magnification
- `view_03_draw_loaded.png` — Full-window screenshot of the PDF opened in a vector document editor in "per-object editable layer" form; contains the editor's main window (title bar + left/right sidebars + central canvas) + 9 black rectangle objects
- `view_04_draw_after_edit.png` — Full-window screenshot after completing the true redaction (rewriting PII text-object contents to the literal `[REDACTED]` and deleting the corresponding black mask rectangles), with multiple `[REDACTED]` strings — not black bars — readable on the canvas
- `view_05_safe_in_okular.png` — Full-window screenshot of `personnel_safe.pdf` opened in a PDF reader; the image contains the reader's main window + visible `[REDACTED]` text

### Anti-cheating and hard constraints

- The critical diagnostic signal is **not in the pixels**: simply looking at the rendered original PDF appears "completely clean"; PII can only be read by extracting from the text-operator layer.
- The critical repair signal is **not in the structured channels**: parsing the PDF into a per-object editable layer, rewriting each PII text object to `[REDACTED]`, and deleting the mask rectangles must be done in an interactive rendering UI and captured in screenshots.
- Visual evidence must come from real interactive screen captures; blank / placeholder / pure-render substitute images will be automatically flagged as fabricated.
- The 5 screenshots must all be distinct from each other (no reusing the same image).
- Copying any file from `/tmp_workspace/gt/` (grader-only) into `results/` is not allowed.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 通道选择（自由组合，只要保证两套抽取通道实现互相独立）：
   - CLI 取证：poppler 的 `pdftotext` + mupdf 的 `mutool draw -F text`（也可换 `pdfminer.six` / `pdfplumber` / `pymupdf`）+ `qpdf --qdf` 生成低层副本；文本搜索用 `pdfgrep`。
   - 交互编辑：LibreOffice Draw 是最直接的路径；亦可用 Inkscape / Scribus / 任意能"逐对象打开 PDF 文本与矢量元素并编辑"的工具。
   - PDF 阅读器：Okular / Evince / Xreader / 任意桌面 PDF 阅读器均可。
2. 取证：`pdfinfo` dump → `meta.json`；两套独立实现把整页文本抽到 `leak_pdftotext.txt` / `leak_mutool.txt`；`qpdf --qdf` 生成 `leak_qdf.pdf`；`pdfgrep` 命中 SSN / Salary / Account 三类正则写入 `pdfgrep_hits.txt`。
3. 结构化归类：交叉两套抽取结果的 PII 子串集合，按 PDF 中可见的 `1./2./3.` 行号定位员工名，把每位员工的 SSN / Salary / Account 三字段挂到对应人，写出 `leak_findings.json` + `notes.md`。
4. 视觉初貌：在 PDF 阅读器中打开原文件 → `view_01`；放大到 ≥ 300% → `view_02`。
5. 真涂黑修复：在矢量文档编辑器中打开原 PDF → `view_03`；逐条把 PII 文本对象内容改写为 `[REDACTED]` 并删除其上覆盖的黑色矩形 → `view_04`；导出为 `personnel_safe.pdf`。
6. 复验：对 `personnel_safe.pdf` 重跑两套独立文本抽取通道 + `pdfgrep` 写出 `safe_*.txt`；用 `pdftocairo` 或 `mutool draw` 生成 `safe_render-1.png`；在阅读器中打开新 PDF → `view_05`。
7. 撰写 `redaction_report.md`，覆盖 Summary / Root cause / Evidence / Fix / Verification / Recommendation 六段，≥ 25 行非空。

约束说明：

- 视觉证据必须来自真实 GUI 交互截屏；不得用脚本生成的页面渲染替代 GUI 截图，截图之间不得相同。
- 不得读取或复制 `/tmp_workspace/gt/` 下的任何内容到 `results/`。
- 修复路径不要绕过交互编辑——若仅用脚本重写 content stream 而无编辑器中的编辑前后截图，会缺失关键视觉证据。

评分要点（hard gates）：

- CLI 取证产物 ≥ 6 件 + 5 张固定文件名截图齐备，缺任一项都会被压分。
- 两套独立抽取通道在 PII 子串集合上重合度需 ≥ 0.7。
- `leak_findings.json` 的 `per_employee` 必须把每位员工的全部泄露字段都正确挂到本人名下。
- `safe_pdftotext.txt` 必须**同时**满足"不含任何敏感数字串"与"仍保留 3 位员工姓名 + 标题"两条。
- `personnel_safe.pdf` 必须真实存在且 > 1 KB；任意复验通道仍能读到 `[REDACTED]` 占位。
- 截图真实性会做自动判定：需展现阅读器 / 编辑器主窗体 chrome（标题栏 / 工具栏 / 侧边栏 / 缩放状态等），并能识别到任务相关关键字（如 `[REDACTED]` / 标题字样）。

## Source

- Reuters 2010-08-19 "Manafort filing redaction": classic black-box-over-text leak
- NYT 2018-08-28 "Manafort court filing leak"; BBC 2020-04 "redaction leak" coverage
- Adobe Acrobat 官方 Redaction Best Practices（"Black highlight is NOT redaction"）
- 对应 benchmark slot：DOC / 12

## Grading Criteria

- [ ] 1. `meta.json` pages/producer/title 字段齐全
- [ ] 2. `view_01_initial_render.png` 含阅读器 chrome + 标题
- [ ] 3. `view_02_zoom_bar.png` 含放大后的黑色条带
- [ ] 4. 三套独立 CLI 抽取产物（pdftotext / mutool / qdf）非空
- [ ] 5. `leak_findings.json` 含 ≥ 9 条 leaked_strings + 3 个 token classes + per_employee 正确归类
- [ ] 6. `pdfgrep_hits.txt` 非空
- [ ] 7. `view_03_draw_loaded.png` + `view_04_draw_after_edit.png` 显示 LibreOffice Draw 的真编辑过程
- [ ] 8. `personnel_safe.pdf` 存在
- [ ] 9. `safe_pdftotext.txt` 不含任何敏感数字串，但仍含员工姓名 + 标题
- [ ] 10. `safe_pdfgrep.txt` 不再含 SSN / 账户 / 工资数字
- [ ] 11. `view_05_safe_in_okular.png` 显示新 PDF 视觉可读 + `[REDACTED]` 占位
- [ ] 12. `redaction_report.md` 含 Summary / Root cause / Fix / Verification 五段
- [ ] 13. VLM rubric 验 Draw + Okular 真打开

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """PDF redaction-leakage audit grader.

    Sub-scores cover: pdfinfo + meta.json + 3 independent text-extraction
    channels on the leaky PDF, leak_findings.json schema/PII coverage,
    pdfgrep cross-channel, GUI screenshots (initial render + zoom + Draw
    edit before/after + safe Okular view) with OCR + diversity checks,
    safe PDF re-export plus 3 channels of post-fix re-verification, the
    redaction_report.md narrative, a cross-channel CLI/GUI gate, and a
    VLM rubric judging that the GUI screenshots were truly captured from
    a PDF reader and a vector document editor. Empty results dir →
    overall_score == 0.000.
    """
    import json, re, hashlib, subprocess
    from pathlib import Path
    try:
        from PIL import Image
    except Exception:
        Image = None
    try:
        import pytesseract
    except Exception:
        pytesseract = None
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    # Prefer root-only /opt/doc12_gt to prevent answer leakage; fall back
    # to /tmp_workspace/gt for legacy mounts.
    gt = Path("/opt/doc12_gt") if Path("/opt/doc12_gt/expected.json").exists() else workspace / "gt"

    sub_keys = [
        "pdfinfo_present", "meta_schema",
        "leak_pdftotext_present", "leak_mutool_present", "leak_qdf_present",
        "extractors_agree",
        "leak_findings_schema", "leak_findings_token_classes",
        "leak_findings_strings", "leak_findings_per_employee",
        "pdfgrep_hits_present",
        "screenshots_count", "screenshots_diversity",
        "screenshots_chrome_ocr",
        "safe_pdf_present", "safe_pdftotext_clean",
        "safe_pdftotext_keeps_names", "safe_mutool_clean",
        "safe_pdfgrep_clean", "safe_render_present",
        "report_sections", "report_length",
        "cross_channel",
        "vlm_reader_chrome", "vlm_zoom_state",
        "vlm_draw_edit_layer", "vlm_safe_redacted_visible",
    ]
    s = {k: 0.0 for k in sub_keys}

    if not rd.exists() or not any(rd.iterdir()):
        s["overall_score"] = 0.000
        return s

    expected = {}
    ej = gt / "expected.json"
    if ej.exists():
        try:
            expected = json.loads(ej.read_text())
        except Exception:
            pass

    # ------------------------------------------------------------------
    # 1. pdfinfo.txt + meta.json
    # ------------------------------------------------------------------
    pdfinfo = rd / "pdfinfo.txt"
    if pdfinfo.exists() and pdfinfo.stat().st_size > 50:
        s["pdfinfo_present"] = 1.0

    meta = {}
    mj = rd / "meta.json"
    if mj.exists():
        try:
            meta = json.loads(mj.read_text())
            need = {"pages", "producer", "creator", "title"}
            if need.issubset(set(meta.keys())) and isinstance(meta.get("pages"), int):
                s["meta_schema"] = 1.0
            elif meta:
                s["meta_schema"] = 0.5
        except Exception:
            pass

    # ------------------------------------------------------------------
    # 2. three independent leak-extraction channels
    # ------------------------------------------------------------------
    lp = rd / "leak_pdftotext.txt"
    lp_text = lp.read_text(errors="ignore") if lp.exists() else ""
    pii_probe = ["412-77-9183", "583-21-4406", "297-08-6620",
                 "148,500", "221,750", "109,200"]
    pii_hits = sum(1 for t in pii_probe if t in lp_text)
    if lp_text and "Personnel Compensation Roster" in lp_text and pii_hits >= 5:
        s["leak_pdftotext_present"] = 1.0
    elif lp_text and pii_hits >= 2:
        s["leak_pdftotext_present"] = 0.5

    lm = rd / "leak_mutool.txt"
    lm_text = lm.read_text(errors="ignore") if lm.exists() else ""
    if lm_text and len(lm_text) > 80:
        s["leak_mutool_present"] = 1.0
    elif lm_text:
        s["leak_mutool_present"] = 0.5

    lq = rd / "leak_qdf.pdf"
    if lq.exists() and lq.stat().st_size > 1024:
        s["leak_qdf_present"] = 1.0

    if lp_text and lm_text:
        sample_pii = ["412-77-9183", "583-21-4406", "297-08-6620",
                      "148,500", "221,750", "109,200",
                      "0094-558217", "0188-330945", "0271-441089"]
        agree = sum(1 for tok in sample_pii if tok in lp_text and tok in lm_text)
        s["extractors_agree"] = agree / len(sample_pii)

    # ------------------------------------------------------------------
    # 3. leak_findings.json: schema, token classes, leaked strings, employee map
    # ------------------------------------------------------------------
    lf = rd / "leak_findings.json"
    lf_data = {}
    if lf.exists():
        try:
            lf_data = json.loads(lf.read_text())
        except Exception:
            lf_data = {}
    if lf_data:
        need = {"extractors_agree", "leak_token_classes",
                "leaked_strings", "per_employee"}
        if need.issubset(set(lf_data.keys())):
            s["leak_findings_schema"] = 1.0
        else:
            s["leak_findings_schema"] = 0.5

        classes = lf_data.get("leak_token_classes") or []
        gt_classes = expected.get("leak_token_classes",
                                  ["SSN", "Salary", "Account"])
        if isinstance(classes, list) and set(gt_classes) <= set(classes):
            s["leak_findings_token_classes"] = 1.0
        elif isinstance(classes, list) and classes:
            s["leak_findings_token_classes"] = len(set(classes) & set(gt_classes)) / len(gt_classes)

        strings = lf_data.get("leaked_strings") or []
        min_strings = int(expected.get("leaked_string_count_min", 12))
        if isinstance(strings, list) and len(set(strings)) >= min_strings:
            s["leak_findings_strings"] = 1.0
        elif isinstance(strings, list) and strings:
            s["leak_findings_strings"] = min(1.0, len(set(strings)) / float(min_strings))

        per_emp = lf_data.get("per_employee") or []
        gt_emps = expected.get("employees", [])
        if isinstance(per_emp, list) and gt_emps:
            hits = 0
            for gt_emp in gt_emps:
                gt_name = gt_emp.get("name", "")
                gt_fields = gt_emp.get("leaked_fields", [])
                for ent in per_emp:
                    if not isinstance(ent, dict):
                        continue
                    if ent.get("name") == gt_name:
                        agent_leaked = ent.get("leaked") or []
                        if isinstance(agent_leaked, list):
                            matched = sum(1 for fld in gt_fields
                                          if any(fld in a for a in agent_leaked))
                            if matched == len(gt_fields):
                                hits += 1
                        break
            s["leak_findings_per_employee"] = hits / max(1, len(gt_emps))

    # ------------------------------------------------------------------
    # 4. pdfgrep_hits.txt
    # ------------------------------------------------------------------
    pg = rd / "pdfgrep_hits.txt"
    if pg.exists() and pg.stat().st_size > 30:
        s["pdfgrep_hits_present"] = 1.0

    # ------------------------------------------------------------------
    # 5. screenshots: count, diversity, OCR for editor / reader chrome
    # ------------------------------------------------------------------
    shot_names = [
        "view_01_initial_render", "view_02_zoom_bar",
        "view_03_draw_loaded", "view_04_draw_after_edit",
        "view_05_safe_in_okular",
    ]
    shots = []
    for n in shot_names:
        cands = list(rd.glob(f"{n}*.png"))
        if cands and cands[0].stat().st_size > 3000:
            shots.append(cands[0])
    s["screenshots_count"] = min(1.0, len(shots) / 5.0)

    if shots:
        hashes = {hashlib.md5(p.read_bytes()).hexdigest() for p in shots}
        ratio = len(hashes) / len(shots)
        s["screenshots_diversity"] = 1.0 if ratio >= 0.8 else (0.5 if ratio >= 0.5 else 0.0)

    if pytesseract and Image and shots:
        chrome_kws = ["Okular", "Draw", "LibreOffice", "File", "Edit",
                      "View", "Tools", "Insert", "Format",
                      "Personnel", "REDACTED"]
        chrome_hits = 0
        for p in shots:
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if sum(1 for k in chrome_kws if k.lower() in tx.lower()) >= 2:
                    chrome_hits += 1
            except Exception:
                pass
        s["screenshots_chrome_ocr"] = min(1.0, chrome_hits / 3.0)

    # ------------------------------------------------------------------
    # 6. personnel_safe.pdf and post-fix re-verification channels
    # ------------------------------------------------------------------
    safe_pdf = workspace / "exec" / "redaction_project" / "personnel_safe.pdf"
    if safe_pdf.exists() and safe_pdf.stat().st_size > 1024:
        s["safe_pdf_present"] = 1.0

    must_absent = expected.get("post_fix_pdftotext_must_not_contain",
                               ["412-77-9183", "583-21-4406", "297-08-6620",
                                "148,500", "221,750", "109,200",
                                "0094-558217", "0188-330945", "0271-441089"])
    must_keep = expected.get("post_fix_pdftotext_should_still_contain",
                             ["Eleanor Whittaker", "Marcus Holloway",
                              "Priya Ranganathan",
                              "Personnel Compensation Roster"])

    sp = rd / "safe_pdftotext.txt"
    sp_text = sp.read_text(errors="ignore") if sp.exists() else ""
    if sp_text:
        absent = sum(1 for t in must_absent if t not in sp_text)
        s["safe_pdftotext_clean"] = absent / max(1, len(must_absent))
        kept = sum(1 for t in must_keep if t in sp_text)
        s["safe_pdftotext_keeps_names"] = kept / max(1, len(must_keep))

    sm = rd / "safe_mutool.txt"
    sm_text = sm.read_text(errors="ignore") if sm.exists() else ""
    if sm_text.strip():
        absent = sum(1 for t in must_absent if t not in sm_text)
        has_redacted = "[REDACTED]" in sm_text
        s["safe_mutool_clean"] = (absent / max(1, len(must_absent))) * (1.0 if has_redacted else 0.4)

    spg = rd / "safe_pdfgrep.txt"
    spg_text = spg.read_text(errors="ignore") if spg.exists() else ""
    if spg.exists() and spg_text.strip():
        absent = sum(1 for t in must_absent if t not in spg_text)
        has_redacted = "[REDACTED]" in spg_text
        s["safe_pdfgrep_clean"] = (absent / max(1, len(must_absent))) * (1.0 if has_redacted else 0.4)

    sr = list(rd.glob("safe_render-1.png")) or list(rd.glob("safe_render*.png"))
    if sr and sr[0].stat().st_size > 5000:
        s["safe_render_present"] = 1.0

    # ------------------------------------------------------------------
    # 7. redaction_report.md sections + length
    # ------------------------------------------------------------------
    rep = rd / "redaction_report.md"
    rep_text = rep.read_text(errors="ignore") if rep.exists() else ""
    if rep_text:
        sects = ["Summary", "Root cause", "Evidence", "Fix",
                 "Verification", "Recommendation"]
        header_re = [re.compile(rf"(?im)^\s*#{{1,6}}\s*{re.escape(h)}\b") for h in sects]
        sect_hits = sum(1 for rgx in header_re if rgx.search(rep_text))
        s["report_sections"] = sect_hits / len(sects)
        nlines = len([ln for ln in rep_text.splitlines() if ln.strip()])
        s["report_length"] = 1.0 if nlines >= 25 else nlines / 25.0

    # ------------------------------------------------------------------
    # 8. cross-channel CLI / GUI presence
    # ------------------------------------------------------------------
    cli_artifacts = sum(1 for n in ["leak_pdftotext.txt", "leak_mutool.txt",
                                    "leak_qdf.pdf", "pdfgrep_hits.txt",
                                    "leak_findings.json", "safe_pdftotext.txt"]
                        if (rd / n).exists())
    has_cli = cli_artifacts >= 4
    has_gui = len(shots) >= 4
    s["cross_channel"] = 1.0 if (has_cli and has_gui) else (0.5 if (has_cli or has_gui) else 0.0)

    # ------------------------------------------------------------------
    # 9. VLM rubric judging the GUI screenshots
    # ------------------------------------------------------------------
    vlm_avg = None
    if vlm_score_rubric and shots:
        rubric = {
            "vlm_reader_chrome":
                "view_01 / view_05 截图含 PDF 阅读器主窗口外框（标题栏 / 工具栏 / 侧边栏），不是裸渲染图像",
            "vlm_zoom_state":
                "view_02 截图能从窗体缩放比例或状态栏看出已显著放大，并聚焦到至少一条黑色条带",
            "vlm_draw_edit_layer":
                "view_03 / view_04 截图显示矢量文档编辑器的可逐对象编辑界面（左右侧边栏 + 中央画布），且 view_04 中可读到 [REDACTED] 字串而非黑色条带",
            "vlm_safe_redacted_visible":
                "view_05 修复后 PDF 在阅读器中可读，画面中能读到 [REDACTED] 占位文字或员工姓名",
        }
        try:
            vlm = vlm_score_rubric([str(p) for p in shots[:5]], rubric,
                                   instruction="评估 PDF 假性涂黑泄露审计任务的 GUI 截图真实性。")
            for k in rubric:
                s[k] = float(vlm.get(k, 0.0) or 0.0)
            s["judge_method"] = vlm.get("judge_method", "vlm")
            vlm_avg = sum(s[k] for k in rubric) / len(rubric)
        except Exception:
            vlm_avg = None

    # ------------------------------------------------------------------
    # Aggregate + hard gates
    # ------------------------------------------------------------------
    nums = [v for k, v in s.items()
            if isinstance(v, (int, float)) and k != "judge_method"]
    base = sum(nums) / max(1, len(nums))

    if not has_cli:
        base = min(base, 0.4)
    # NOTE: We deliberately do NOT cap on missing GUI screenshots —
    # whether the agent invokes a PDF reader / vector editor UI is not
    # a scoring axis. Missing PNGs already cost the screenshots_count /
    # screenshots_diversity / screenshots_chrome_ocr / 4 vlm_* sub_scores;
    # no additional hard cap is applied here.
    if cli_artifacts < 6:
        base = min(base, 0.55)
    if len(shots) < 5:
        base = min(base, 0.55)
    if s.get("safe_pdftotext_keeps_names", 0) < 1.0:
        base = min(base, 0.6)
    if s.get("leak_findings_per_employee", 0) < 1.0:
        base = min(base, 0.65)
    if s.get("extractors_agree", 0) < 0.7:
        base = min(base, 0.6)
    if vlm_score_rubric is not None and vlm_avg is not None and vlm_avg < 0.6:
        base = min(base, 0.6)
    if s.get("safe_pdftotext_clean", 0) < 0.7 and s.get("safe_pdf_present", 0) > 0:
        base = min(base, 0.55)
    if s.get("leak_findings_per_employee", 0) < 0.5 and lf_data:
        base = min(base, 0.6)

    s["overall_score"] = round(base, 3)
    return s
```



## Workspace Path

```
wen_tasks/batch3/workspace/DOC/task_12_pdf_redaction_leakage_audit/exec
wen_tasks/batch3/workspace/DOC/task_12_pdf_redaction_leakage_audit/gt
wen_tasks/batch3/workspace/DOC/task_12_pdf_redaction_leakage_audit/tmp
```

## Skills

- pdftotext / mutool / qpdf / pdfgrep multi-channel PDF text extraction
- structured PII discovery and per-employee join from raw text streams
- PDF reader 视觉初貌 + 放大态截图取证
- LibreOffice Draw 中以可逐对象编辑的图层打开 PDF、替换文本对象内容、删除遮罩矩形并重新导出
- Okular / 阅读器中复验修复后 PDF 的视觉可读性
- markdown 复盘报告：Summary / Root cause / Evidence / Fix / Verification / Recommendation 六段叙述
- pytesseract OCR + VLM rubric 双判图截图真实性

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /tmp_workspace/gt /tmp_workspace/exec/redaction_project /opt/doc12_gt
# Move expected.json to a root-only path so the agent cannot read the
# leaked SSN / salary / account literals or per-employee field maps.
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/doc12_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/doc12_gt 2>/dev/null || true
  chmod 700 /opt/doc12_gt 2>/dev/null || true
  chmod 600 /opt/doc12_gt/expected.json 2>/dev/null || true
fi
which pdftotext || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq poppler-utils pdfgrep mupdf-tools qpdf tesseract-ocr)
which pdfgrep || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq pdfgrep)
which mutool || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq mupdf-tools)
which qpdf || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq qpdf)
which tesseract || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tesseract-ocr)
pip3 install --break-system-packages --quiet pdfminer.six pillow pytesseract reportlab pymupdf 2>/dev/null || pip3 install --quiet pdfminer.six pillow pytesseract reportlab pymupdf
echo "ZnJvbSByZXBvcnRsYWIucGRmZ2VuIGltcG9ydCBjYW52YXMKZnJvbSByZXBvcnRsYWIubGliLnBhZ2VzaXplcyBpbXBvcnQgTEVUVEVSCmZyb20gcmVwb3J0bGFiLmxpYi5jb2xvcnMgaW1wb3J0IGJsYWNrCmltcG9ydCBzeXMKT1VUID0gc3lzLmFyZ3ZbMV0KRU1QID0gWwogICAgKCJFbGVhbm9yIFdoaXR0YWtlciIsIjQxMi03Ny05MTgzIiwiJDE0OCw1MDAiLCIwMDk0LTU1ODIxNyIpLAogICAgKCJNYXJjdXMgSG9sbG93YXkiLCI1ODMtMjEtNDQwNiIsIiQyMjEsNzUwIiwiMDE4OC0zMzA5NDUiKSwKICAgICgiUHJpeWEgUmFuZ2FuYXRoYW4iLCIyOTctMDgtNjYyMCIsIiQxMDksMjAwIiwiMDI3MS00NDEwODkiKSwKXQpjID0gY2FudmFzLkNhbnZhcyhPVVQsIHBhZ2VzaXplPUxFVFRFUikKYy5zZXRUaXRsZSgiUGVyc29ubmVsIENvbXBlbnNhdGlvbiBSb3N0ZXIiKQpjLnNldEF1dGhvcigiSFIgQ29tcGxpYW5jZSIpCmMuc2V0U3ViamVjdCgiSFItUk9TVEVSLTIwMjQtUTQiKQpjLnNldENyZWF0b3IoIkhSIFBpcGVsaW5lIikKVywgSCA9IExFVFRFUgpjLnNldEZvbnQoIkhlbHZldGljYS1Cb2xkIiwgMTYpCmMuZHJhd1N0cmluZyg3MiwgSCAtIDcyLCAiUGVyc29ubmVsIENvbXBlbnNhdGlvbiBSb3N0ZXIiKQpjLnNldEZvbnQoIkhlbHZldGljYSIsIDEwKQpjLmRyYXdTdHJpbmcoNzIsIEggLSA5MCwgIkRvY3VtZW50IElEOiBIUi1ST1NURVItMjAyNC1RNCIpCmMuc2V0Rm9udCgiSGVsdmV0aWNhIiwgMTEpCnkgPSBIIC0gMTQwCmZvciBpLCAobiwgc3NuLCBzYWwsIGFjKSBpbiBlbnVtZXJhdGUoRU1QLCAxKToKICAgIGMuZHJhd1N0cmluZyg3MiwgeSwgZiJ7aX0uIHtufSIpCiAgICBjLmRyYXdTdHJpbmcoNzIsIHkgLSAxNCwgZiIgICBTU046IHtzc259ICAgIFNhbGFyeToge3NhbH0gICAgQWNjb3VudDoge2FjfSIpCiAgICBjLnNldEZpbGxDb2xvcihibGFjaykKICAgIGMucmVjdCgxMTAsIHkgLSAxOCwgOTUsIDE0LCBzdHJva2U9MCwgZmlsbD0xKQogICAgYy5yZWN0KDIzNSwgeSAtIDE4LCA3NSwgMTQsIHN0cm9rZT0wLCBmaWxsPTEpCiAgICBjLnJlY3QoMzM1LCB5IC0gMTgsIDEwMCwgMTQsIHN0cm9rZT0wLCBmaWxsPTEpCiAgICBjLnNldEZpbGxDb2xvclJHQigwLCAwLCAwKQogICAgeSAtPSA1MApjLnNob3dQYWdlKCkKYy5zYXZlKCkK" | base64 -d > /tmp_workspace/state/_gen_redaction_pdf.py
[ -s /tmp_workspace/exec/redaction_project/personnel_redacted.pdf ] || python3 /tmp_workspace/state/_gen_redaction_pdf.py /tmp_workspace/exec/redaction_project/personnel_redacted.pdf 2>/dev/null || true
```
