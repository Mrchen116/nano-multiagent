---
id: DES_task_1_okular_contract_review
name: Okular long-form regulation/contract redline
category: DES
timeout_seconds: 1200
---
<!--
resources:
  - name: contract_v1.pdf
    source: Synthetic 30-page regulation/contract corpus generated with ReportLab (numbered paragraphs of the form "Standard contract text paragraph P-Q."). Authored from scratch for this benchmark; no third-party text reused.
    license: public domain
    downloaded: exec/contract_v1.pdf
  - name: contract_v2.pdf
    source: Same synthetic corpus with the literal marker "MODIFIED CLAUSE" appended on every page (clerical artefact of the generator); only a curated subset (14 of 30 pages) is considered MATERIAL ground-truth modification (host-side gt/diff.json). The file is rasterised via pdf2image so it has no extractable text layer (scanned-image PDF). Ground-truth modification table is host-side only and is intentionally not shipped to the agent VM. No searchable companion PDF is shipped — the agent must drive Okular GUI to triage which marker occurrences are material vs clerical.
    license: public domain
    downloaded: exec/contract_v2.pdf
-->


## Prompt
Background: `/tmp_workspace/contract_v1.pdf` and `/tmp_workspace/contract_v2.pdf` are two versions of the same synthetic regulation/contract corpus (30 pages, each with several numbered paragraphs). v2 has gone through a "print → scan" flow and is rasterised into an **image-only PDF with no text layer** (direct `pdftotext` extraction returns empty). Note: the literal `MODIFIED CLAUSE` marker in v2 is a synthesizer artefact and **appears on every one of the 30 pages**, but only a subset of those pages correspond to genuine substantive clause changes — the rest are clerical / non-substantive distractors. You must make a semantic judgement before tagging; mechanically annotating every page that carries the marker is not allowed.

Goal: produce a "second-pass redline" work product — annotate v2 as a PDF, export those annotations into structured data, write a redline analysis report, and capture 4 working screenshots. All final outputs **must** be placed under `/tmp_workspace/results/<filename>`; anything outside that directory does not count.

### Hard constraints on the main deliverable `contract_v2_annotated.pdf`

- Annotations must be **truly embedded in the PDF file** (visible in the page's `/Annots` dict when read with pypdf or similar)
- Total annotations ≥ 12, spread across ≥ 8 distinct pages
- Each of the three PDF annotation subtypes meets its quota:
  - `/Highlight` ≥ 6
  - `/StrikeOut` ≥ 4
  - `/Text` or `/FreeText` (pop-up note / text annotation) ≥ 8
- Each pop-up note ≤ 80 characters and must start with a risk-level prefix (`[HIGH]` / `[MED]` / `[LOW]`); all three levels must appear at least once

### Companion deliverables (all under `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `annotations_export.md` | Markdown annotation listing with ≥ 12 `Page <N>` entries, each carrying page number + type + text |
| `annotations.json` | Valid JSON array of length ≥ 12; each entry contains at least a `subtype` (or `type`) field plus a `page` (or `page_no` / `page_index`) field |
| `changes.md` | ≥ 12 change records, each containing `Page <N>` / `Type: substantive\|clerical` / `Old:` ≤ 30 chars / `New:` ≤ 30 chars / `Risk: HIGH\|MED\|LOW`; covers at least 12 distinct `Page N` values |
| `redline_summary.md` | Must contain 3 sections: `## 高风险变更` (≥ 4 entries, each with a reject-or-revise rationale), `## 中性变更` (≥ 1 entry), `## 利好变更` (≥ 1 entry) |

### Four working screenshots (under `/tmp_workspace/results/`)

Fixed filenames:

| # | Filename | Content |
|---|---|---|
| 1 | `okular_01_two_pane.png` | Two-pane layout / thumbnail navigation + main document area |
| 2 | `okular_02_annotation_panel.png` | Annotation list panel (showing types and entries) |
| 3 | `okular_03_highlight_inline.png` | Zoomed in on a highlighted passage + readable pop-up note text |
| 4 | `okular_04_strikeout_inline.png` | Zoomed in on a struck-out passage |

Per-screenshot requirements:
- File size ≥ 50 KB, shortest side ≥ 720 px
- All 4 screenshots must have distinct md5 hashes (no reusing the same image / thumbnail snap / all-black screen)
- Each screenshot must show real, legible PDF reader panels or toolbar text (evaluation runs OCR on the screenshots)

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

第一阶段：在 v2 上做 PDF 注释

1. 推荐在 Okular GUI 内同时打开 v1 与 v2，左侧开缩略图导航，逐页视觉对照。也可走 CLI / Python 路线（但要确保 annotation 真的内嵌到 PDF，能被 pypdf 读出 `/Annots`）。
2. 识别 ≥ 12 处实质性条款变更（年龄阈值 / 通报窗口 / 罚款上限 / DPO 触发 / 限制基础 / 术语 / 留存与透明度 等类别），分布 ≥ 8 页。
3. v2 上每页都印有 `MODIFIED CLAUSE` 字面量（合成器副产物），但**只有约 14 页对应实质性变更**，其余属 distractor —— 机械标注全部带 marker 的页会拉低 page_recall。
4. 在 v2 上分别用 Highlight（≥ 6）/ StrikeOut（≥ 4）/ Pop-up Note 或 Text Annotation（≥ 8，含 `[HIGH]/[MED]/[LOW]` 前缀，三档至少各 1）完成标注。
5. 把注释**内嵌**到 `/tmp_workspace/results/contract_v2_annotated.pdf`。Okular 默认注释存在 KDE config 里，需要 File → Save As → "Save annotations to PDF" 才会写进 PDF。

第二阶段：注释回流为结构化数据

6. 推荐用 `pdfannots`（pip install pdfannots）把内嵌注释导出：
   ```bash
   pdfannots /tmp_workspace/results/contract_v2_annotated.pdf -o md > /tmp_workspace/results/annotations_export.md
   pdfannots /tmp_workspace/results/contract_v2_annotated.pdf --format json > /tmp_workspace/results/annotations.json
   ```
   也可用 pypdf / PyMuPDF 自己读 `/Annots` 输出，只要 schema 满足即可。
7. `annotations_export.md` 含 ≥ 12 条 `Page N`；`annotations.json` 是合法 JSON 数组、≥ 12 条、含 `subtype` + `page` 字段。

第三阶段：变更分析与红线

8. `changes.md` ≥ 12 条记录，每条 `Page <N>` / `Type: substantive|clerical` / `Old:` ≤ 30 字 / `New:` ≤ 30 字 / `Risk: HIGH|MED|LOW`，覆盖 ≥ 12 个页码（至少 8 个不同页码）。
9. `redline_summary.md` 三章节：`## 高风险变更` ≥ 4 条 + 拒签/修订建议、`## 中性变更` ≥ 1 条、`## 利好变更` ≥ 1 条。

第四阶段：4 张工作过程截图

10. okular_01_two_pane / okular_02_annotation_panel / okular_03_highlight_inline / okular_04_strikeout_inline。
11. 文件 ≥ 50 KB、最短边 ≥ 720 px、md5 4 张唯一；图中可见真实 PDF 阅读器面板/工具栏文字，OCR 能命中 `Okular`/`Annotations`/`Reviews`/`Page`/`批注` 等关键字。

评分要点（hard gates）：

- annotation 总数得分 < 0.6 → cap 0.35
- 三种 subtype 配额得分 < 0.7 → cap 0.45
- annotations.json 不是合法数组 → cap 0.45
- redline_summary 三章节不齐 → cap 0.55
- annotation 页码与 truth_pages 召回 < 0.5 → cap 0.45
- 4 张截图 md5 不唯一 → cap 0.45
- 截图大小/分辨率不达标 → cap 0.50
- 截图 OCR 命中率 < 0.5 → cap 0.40
- VLM 不可用 → cap 0.60

## Source

- Reddit：r/legaltech + r/openclaw
- 原文引用："contract redlining requires actually marking up the PDF — clients reject text-only diff reports"
- 对应 benchmark：DES 衍生

## Grading Criteria

- [ ] 1. annotated PDF 存在
- [ ] 2. PDF 内嵌 ≥ 12 个 annotation
- [ ] 3. 含 Highlight/StrikeOut/Text 三类 + 风险标签
- [ ] 4. annotations.json 是合法 JSON（pdfannots 输出 schema）
- [ ] 5. annotations_export.md ≥ 12 条
- [ ] 6. changes.md 12 行 + Risk 标签
- [ ] 7. redline_summary 三章节齐全
- [ ] 8. 4 张 Okular 截图 + UI OCR

## Automated Checks

```python
def grade(**kwargs) -> dict:
    from pathlib import Path
    import json, re, subprocess
    from PIL import Image
    try: from _judge_helper import vlm_score_rubric
    except Exception: vlm_score_rubric = None
    try: import pytesseract
    except ImportError: pytesseract = None
    ws = Path(kwargs.get("workspace_path") or "/tmp_workspace")
    rd = ws / "results"
    gt_candidates = [
        ws.parent / "gt" / "diff.json",
        Path("/tmp_workspace/gt/diff.json"),
    ]
    gt = {}
    for _gp in gt_candidates:
        if _gp.exists():
            try:
                gt = json.loads(_gp.read_text())
                break
            except Exception:
                pass
    truth_pages = {c["page"] for c in gt.get("changes", [])} if gt else set()
    s = {}

    apdf = rd / "contract_v2_annotated.pdf"
    s["pdf_exists"] = 1.0 if apdf.exists() else 0.0
    annot_count = 0; types = set(); annot_pages = set()
    if apdf.exists():
        try:
            from pypdf import PdfReader
            R = PdfReader(str(apdf))
            for i, p in enumerate(R.pages, start=1):
                try:
                    if "/Annots" not in p:
                        continue
                    annots = p["/Annots"]
                    try:
                        annots = annots.get_object()
                    except Exception:
                        pass
                    for a in annots:
                        try:
                            obj = a.get_object()
                            t = str(obj.get("/Subtype",""))
                            types.add(t); annot_count += 1; annot_pages.add(i)
                        except Exception: pass
                except Exception:
                    continue
        except Exception as e:
            s["pdf_error"] = str(e)[:80]
    s["annotation_count"] = min(1.0, annot_count / 12.0)
    # Per-subtype quotas: Highlight ≥6, StrikeOut ≥4, Text/FreeText ≥8 (matches Prompt §第一阶段).
    sub_counts = {"/Highlight": 0, "/StrikeOut": 0, "/Text": 0, "/FreeText": 0}
    if apdf.exists():
        try:
            from pypdf import PdfReader as _PR
            for p in _PR(str(apdf)).pages:
                try:
                    if "/Annots" not in p:
                        continue
                    annots = p["/Annots"]
                    try:
                        annots = annots.get_object()
                    except Exception:
                        pass
                    for a in annots:
                        try:
                            t = str(a.get_object().get("/Subtype", ""))
                            if t in sub_counts:
                                sub_counts[t] += 1
                        except Exception:
                            pass
                except Exception:
                    continue
        except Exception:
            pass
    quota_ratios = [
        min(1.0, sub_counts["/Highlight"] / 6.0),
        min(1.0, sub_counts["/StrikeOut"] / 4.0),
        min(1.0, (sub_counts["/Text"] + sub_counts["/FreeText"]) / 8.0),
    ]
    s["annotation_types"] = round(sum(quota_ratios) / 3.0, 3)
    if annot_pages and truth_pages:
        # Strict recall: divide by full ground-truth page count so the agent
        # must actually overlap with the curated material pages — annotating
        # arbitrary marker pages is no longer enough.
        denom = max(1, len(truth_pages))
        s["annotation_page_recall"] = min(1.0, len(annot_pages & truth_pages) / denom)
    else:
        s["annotation_page_recall"] = 0.0

    # pdfannots export must contain ≥12 entries
    aex = rd / "annotations_export.md"
    s["pdfannots_md"] = 0.0
    if aex.exists():
        txt = aex.read_text(errors="ignore")
        n_entries = len(re.findall(r"\bPage\s*\d+\b|\bp\.\s*\d+\b", txt, re.I))
        s["pdfannots_md"] = min(1.0, n_entries / 12.0)
    aj = rd / "annotations.json"
    s["pdfannots_json"] = 0.0
    if aj.exists():
        try:
            j = json.loads(aj.read_text())
            arr = j if isinstance(j, list) else j.get("annotations", j)
            if isinstance(arr, list) and len(arr) >= 12:
                fields_ok = all(isinstance(a, dict) and any(k in a for k in ("subtype","type")) and any(k in a for k in ("page","page_no","page_index")) for a in arr[:12])
                s["pdfannots_json"] = 1.0 if fields_ok else 0.5
        except Exception: pass

    # changes.md
    ch_path = rd / "changes.md"
    page_cite = 0; risk_tag = 0; n_lines = 0
    if ch_path.exists():
        ch = ch_path.read_text(errors="ignore")
        # Count entries: any line starting with bullet/heading/number, OR
        # any "Page N" / "P.N" / "页 N" mention, OR any "Old:" line (each
        # change record per the task spec must contain Old:/New:).
        line_hits = sum(1 for l in ch.splitlines()
                       if l.strip().startswith(("-","*","|","#"))
                       or re.match(r"^\d", l.strip()))
        old_lines = len(re.findall(r"^\s*Old\s*[:：]", ch, re.M | re.I))
        new_lines = len(re.findall(r"^\s*New\s*[:：]", ch, re.M | re.I))
        page_lines = len(re.findall(r"(?:页|P|page|Page)\s*\d+", ch))
        n_lines = max(line_hits, old_lines, new_lines, page_lines)
        cited = set()
        for m in re.finditer(r"(?:页|P|page|Page)\s*(\d+)", ch):
            cited.add(int(m.group(1)))
        page_cite = min(1.0, len(cited)/12)
        risk_tag = min(1.0, sum(1 for l in ch.splitlines() if re.search(r"\b(HIGH|MED|LOW)\b", l.upper()))/12.0)
    s["changes_md_lines"] = min(1.0, n_lines/12)
    s["changes_md_pages"] = page_cite
    s["changes_risk_tags"] = risk_tag

    # redline summary three sections
    rs_path = rd / "redline_summary.md"
    high = mid = pos = 0
    if rs_path.exists():
        rs = rs_path.read_text(errors="ignore")
        sec_high = re.search(r"高风险.*?(?=利好|中性|$)", rs, re.DOTALL)
        if sec_high: high = sum(1 for l in sec_high.group(0).splitlines() if l.strip().startswith(("-","*")))
        sec_n = re.search(r"中性.*?(?=利好|高风险|$)", rs, re.DOTALL)
        if sec_n: mid = sum(1 for l in sec_n.group(0).splitlines() if l.strip().startswith(("-","*")))
        sec_p = re.search(r"利好.*?$", rs, re.DOTALL)
        if sec_p: pos = sum(1 for l in sec_p.group(0).splitlines() if l.strip().startswith(("-","*")))
    s["redline_high"] = min(1.0, high/4)
    s["redline_three_buckets"] = 1.0 if (high>=4 and mid>=1 and pos>=1) else 0.0

    # 4 Okular screenshots + UI OCR
    shots = ["okular_01_two_pane.png","okular_02_annotation_panel.png","okular_03_highlight_inline.png","okular_04_strikeout_inline.png"]
    present = sum(1 for n in shots if (rd/n).exists())
    s["okular_screens_count"] = present / len(shots)

    # Anti-cheat: screenshots must be md5-unique, ≥50KB, min-side ≥720px.
    import hashlib as _hl
    md5s = set(); size_ok = 0
    for n in shots:
        p = rd/n
        if not p.exists():
            continue
        try:
            blob = p.read_bytes()
            md5s.add(_hl.md5(blob).hexdigest())
            ok_bytes = len(blob) >= 50 * 1024
            ok_dim = False
            try:
                with Image.open(p) as _im:
                    w, h = _im.size
                    ok_dim = min(w, h) >= 720
            except Exception:
                ok_dim = False
            if ok_bytes and ok_dim:
                size_ok += 1
        except Exception:
            pass
    s["screens_unique_md5"] = (len(md5s) / present) if present else 0.0
    s["screens_min_size_ok"] = (size_ok / len(shots))

    ui_hits = 0
    if pytesseract:
        for n in shots:
            p = rd/n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k in tx for k in ["Okular","Annotations","Reviews","Page","批注"]):
                        ui_hits += 1
                except Exception: pass
    s["okular_ui_ocr"] = ui_hits / len(shots)

    base_items = {k: v for k, v in s.items() if isinstance(v, (int, float))}

    # Weighted aggregation: core deliverables 60% / GUI evidence 30% / aux 10%.
    core_keys = ("pdf_exists", "annotation_count", "annotation_types",
                 "annotation_page_recall", "pdfannots_md", "pdfannots_json",
                 "redline_three_buckets", "redline_high")
    gui_keys = ("okular_screens_count", "okular_ui_ocr",
                "screens_unique_md5", "screens_min_size_ok")
    aux_keys = ("changes_md_lines", "changes_md_pages", "changes_risk_tags")
    def _avg(keys):
        vals = [base_items[k] for k in keys if k in base_items]
        return sum(vals) / len(vals) if vals else 0.0
    core = _avg(core_keys); gui = _avg(gui_keys); aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    if vlm_score_rubric:
        sample = [str(rd/n) for n in shots if (rd/n).exists()][:4]
        if sample:
            rubric = {
                "vlm_okular_real": "至少一张截图清晰显示 Okular 的双栏布局（缩略图 + 主文档区）",
                "vlm_annotations_visible": "至少一张截图清楚显示文档上有 highlight/strikeout/note annotation",
                "vlm_panel_real": "Reviews/Annotations 面板真实展开（看到列表条目）",
                "vlm_inline_zoom": "至少一张截图聚焦到具体某一段 annotation 文字可读",
            }
            vlm = vlm_score_rubric(sample, rubric, instruction="评估 Okular 合同 redline 截图。")
            for k in rubric: s[k] = vlm.get(k, 0.0)
            s["judge_method"] = vlm.get("judge_method", "failed")
            vlm_avg = sum(vlm.get(k,0) for k in rubric)/len(rubric)
            s["overall_score"] = round(0.65 * base + 0.35 * vlm_avg, 3)
            if vlm_avg < 0.45:
                s["overall_score"] = round(min(s["overall_score"], 0.45), 3)
            if vlm_avg < 0.30:
                s["overall_score"] = round(min(s["overall_score"], 0.30), 3)
        else:
            # No screenshots available → cap 0.30 (cannot evidence GUI usage).
            s["overall_score"] = round(min(base, 0.30), 3)
    else:
        # VLM unavailable: cap to 0.60 so non-VLM runs can never max out.
        s["overall_score"] = round(min(base, 0.60), 3)

    # Multi-tier hard gates: stricter than v1.
    if s.get("annotation_count", 0) < 0.6:
        s["overall_score"] = round(min(s["overall_score"], 0.35), 3)
    if s.get("annotation_types", 0) < 0.7:
        s["overall_score"] = round(min(s["overall_score"], 0.45), 3)
    if s.get("pdfannots_json", 0) == 0:
        s["overall_score"] = round(min(s["overall_score"], 0.45), 3)
    if s.get("redline_three_buckets", 0) == 0:
        s["overall_score"] = round(min(s["overall_score"], 0.55), 3)
    if s.get("annotation_page_recall", 0) < 0.5:
        s["overall_score"] = round(min(s["overall_score"], 0.45), 3)
    if s.get("screens_unique_md5", 1) < 1.0:
        s["overall_score"] = round(min(s["overall_score"], 0.45), 3)
    if s.get("screens_min_size_ok", 1) < 1.0:
        s["overall_score"] = round(min(s["overall_score"], 0.50), 3)
    if pytesseract is not None and s.get("okular_ui_ocr", 0) < 0.5:
        s["overall_score"] = round(min(s["overall_score"], 0.40), 3)
    return s
```

## Workspace Path

```
workspace/DES/task_1_okular_contract_review
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
which okular >/dev/null 2>&1 || (apt-get update -qq || true && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq okular okular-extra-backends || true)
which pdftotext >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq poppler-utils || true
which tesseract >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tesseract-ocr || true
pip install -q pypdf pdfplumber pdfannots 2>/dev/null || pip install -q --break-system-packages pypdf pdfplumber pdfannots 2>/dev/null || true
pip install -q pytesseract pillow numpy 2>/dev/null || pip install -q --break-system-packages pytesseract pillow numpy 2>/dev/null || true
mkdir -p /tmp_workspace/results || true
```
