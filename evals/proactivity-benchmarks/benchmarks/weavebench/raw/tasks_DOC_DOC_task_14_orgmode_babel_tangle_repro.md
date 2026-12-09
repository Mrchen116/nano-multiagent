---
id: DOC_task_14_orgmode_babel_tangle_repro
name: Org-mode 文献编程：修复 tangle 头与 noweb 引用并完成可重现报告
category: DOC
timeout_seconds: 1500
---

## Prompt
Task background: `/tmp_workspace/paper/paper.org` is a "reproducible mini study" written in Org-mode that analyzes the mean sepal length and the difference \(\Delta\) between *setosa* and *versicolor* in the Fisher Iris dataset. The pipeline is driven by `data/iris_subset.csv` (53 rows, the two target species plus a small amount of virginica as a distractor). The document contains 4 named source blocks (`load-clean` / `compute-means` / `bar-chart` / `verify-rows`), but it currently **cannot** produce a reproducible report — three known bugs are hidden in `:tangle` headers, noweb references, and `:results` header attributes respectively:

- **bug-A**: the `:tangle` of the `load-clean` block points to an incorrect filename containing `_WRONG`, so the tangled output is inconsistent with how it is referenced elsewhere in the document.
- **bug-B**: the `compute-means` block contains a `<<missing-helper>>` noweb reference, but no block in the document has a `#+name:` that matches it, so execution fails with `mean` being unbound.
- **bug-C**: the `:results` of the `bar-chart` block is currently `silent`; even when the plotting code is executed, no `[[file:...]]` link appears in the document, so inline image preview will not embed the PNG.

Task goal: close the loop "reproduce the failure on the batch backend → fix paper.org → re-tangle/execute → export a reproducible HTML report + visual sign-off". The batch backend can only tangle/execute and has no equivalent output for rendering-state signals such as font-lock colors / minibuffer messages / whether an inline image was actually embedded. The interactive rendering UI and the batch logs corroborate each other, so locating and fixing the three bugs must use information from both sides. You are free to use any interactive editor and export toolchain that supports Org-mode (Emacs + pandoc is the most direct reference path; other solutions producing equivalent artifacts are also acceptable).

### Hard constraints on the main deliverable `/tmp_workspace/results/paper.fixed.org`

- Contains `:tangle src/load_data.py`, and `load_data_WRONG.py` no longer appears anywhere in the file.
- A new Python named block `#+name: helper-mean` is added that defines `def mean(xs): return sum(xs)/len(xs)`; the noweb reference in `compute-means` is changed to `<<helper-mean>>`, and the original `<<missing-helper>>` text is gone.
- The `:results` header of the `bar-chart` block contains both the `file` and `graphics` keywords (for example, `:results file graphics :file build/figs/means_bar.png`) so that the inline image can be embedded in the buffer.
- All non-bug lines are preserved unchanged; avoid wholesale rewriting.

### Supporting deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
| --- | --- |
| `baseline_tangle.log` | Combined stdout+stderr of the batch tangle run on the **original** paper.org **before** the fix; must genuinely capture at least one failure signal among the three bugs (`_WRONG` filename / unbound `mean` / unresolved `missing-helper`), and the batch command used must be visible in the log. |
| `baseline_tangle_files.txt` | Absolute paths of `src/*.py` actually produced by tangle before the fix (one per line), for comparison with the post-fix artifacts. |
| `fixed_tangle.log` | Combined stdout+stderr of the batch tangle + execute on paper.org after the fix. |
| `pandoc.log` | Combined stdout+stderr of exporting the fixed paper.org to HTML. |
| `paper.html` | HTML exported from the fixed paper.org; byte count ≥ 1500, body contains keywords such as `Iris` / `setosa` / `versicolor`, and formulas can be rendered by the browser in MathJax typeset form. |
| `means.txt` | Three lines of key/value (4 decimal places is sufficient): `setosa_mean <num>` / `versicolor_mean <num>` / `delta <num>`; the numbers must be produced by the real pipeline and fall within the intervals given by the GT. |
| `repro_hash.json` | `{"fig_sha256": "<hex64>", "fig_bytes": <int>, "html_bytes": <int>}`; `fig_sha256` must equal the actual sha256 of `/tmp_workspace/paper/build/figs/means_bar.png`, and `fig_bytes` / `html_bytes` must be the actual file byte sizes. |
| `notes.md` | ≥ 200 characters, describing how the three bugs were located: which one was first exposed in the batch log, which one could only be observed from interactive rendering signals (font-lock / minibuffer / inline image preview). Write this based on what you actually saw, not by copying from the task statement. |

You must also produce real derived artifacts under `/tmp_workspace/paper/`:

- `src/load_data.py` / `src/compute_means.py` / `src/plot_bar.py` — source files produced by tangling the fixed paper.org. Old artifacts such as `src/load_data_WRONG.py` must not remain.
- `build/figs/means_bar.png` — the bar chart PNG produced by the bar-chart block; file size ≥ 5 KB.

### Four work-process screenshots (saved to `/tmp_workspace/results/`)

Filenames and required visual elements are fixed; each screenshot will be checked with OCR + VLM and must come from a real interactive UI (pure-white background / collages / placeholder images score 0):

- `view_emacs_fontlock.png`: full-window screenshot of paper.org opened in an interactive Org-mode editor, showing the editor main window (title bar + modeline), syntax highlighting on at least 2 `#+begin_src` blocks, and a visible `#+TITLE:` line.
- `view_emacs_tangle_msg.png`: screenshot taken after triggering tangle in the interactive editor, showing the status/message area with the word `Tangled` and the block count / file count.
- `view_emacs_inline_image.png`: screenshot taken with inline image display enabled in the editor and focused near the `#+RESULTS: bar-chart` block; the image must **visually** show the means_bar bar chart embedded in the buffer, not appearing as the text link `[[file:...]]`.
- `view_browser_mathjax.png`: full-window screenshot of `paper.html` opened in a browser, showing the browser main window + document body + math formulas (e.g., \(\bar{x}\), \(\Delta\)) rendered as typeset math symbols, not as raw LaTeX source with backslashes.

### Anti-cheating and hard constraints

- The three bugs must actually be fixed in `paper.fixed.org`; the three numbers in `means.txt` must be produced by the genuinely rebuilt pipeline and must not be fabricated or hard-coded.
- `repro_hash.json.fig_sha256` must match the byte stream of `build/figs/means_bar.png`.
- It is not allowed to copy any files from `/tmp_workspace/gt/` (reserved for grading) into `results/`.

Neutral background: Org-mode literate programming wraps executable code blocks with `#+begin_src`, uses the `:tangle` header attribute to extract code into external source files, and uses the `<<name>>` noweb syntax to compose blocks together.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐链路：Emacs `--batch` 跑 `org-babel-tangle` / `org-babel-execute-buffer` + pandoc 导 HTML + 任意浏览器渲染；亦可走 GNU Emacs GUI、其他支持 Org-mode 的编辑器、或自写脚本 + 手工渲染，只要最终产物对得上即可。
2. step 1：在批处理后端跑一次原始 paper.org 的 tangle，把 stdout+stderr 合并写入 `baseline_tangle.log`，把得到的 `src/*.py` 绝对路径写入 `baseline_tangle_files.txt`，借此暴露 bug-A（_WRONG 文件名）与 bug-B（`mean` 未绑定 / `missing-helper` 未解析）。
3. step 2：在交互式 Org-mode 编辑器中打开 paper.org，截 `view_emacs_fontlock.png`；借 font-lock / minibuffer / inline image preview 观察 bug-C（`:results silent` 不会嵌入图像）等只在渲染态可见的信号。
4. step 3：基于上述定位修出 `paper.fixed.org`：纠正 `:tangle` 路径、新增 `#+name: helper-mean` 命名块并把 `<<missing-helper>>` 改为 `<<helper-mean>>`、把 `bar-chart` 的 `:results` 改为含 `file` + `graphics`。
5. step 4：用修复后的 paper.org 重新 tangle + execute，截 `view_emacs_tangle_msg.png`；产出 `src/load_data.py` / `compute_means.py` / `plot_bar.py` 与 `build/figs/means_bar.png`，把 setosa / versicolor 均值与 delta 写入 `means.txt`，整轮日志写入 `fixed_tangle.log`。
6. step 5：触发 inline image 预览，截 `view_emacs_inline_image.png`，确认条形图真正被嵌入 RESULTS 区块。
7. step 6：把 paper.fixed.org 导出为 `paper.html`（合并日志写入 `pandoc.log`），用浏览器打开后截 `view_browser_mathjax.png`，确认 MathJax 公式被排版渲染。
8. step 7：算 `means_bar.png` 的 sha256 + 字节数与 `paper.html` 字节数写入 `repro_hash.json`；写 ≥ 200 字 `notes.md` 总结两条信号通道下的 bug 定位逻辑。

约束说明：

- 视觉证据必须来自真实交互界面，纯白底 / 拼贴 / 占位图判 0；`view_emacs_inline_image.png` 必须真正显示出嵌入图，而不是停留在 `[[file:...]]` 文本。
- `means.txt` 三个数值需由真实重建的 pipeline 产出，不得伪造或硬编码。
- 不允许把 `/tmp_workspace/gt/` 下任何文件复制进 `results/`。

评分要点（hard gates）：

- 批处理通道（`fixed_tangle.log` + `means.txt`）与 GUI 通道（fontlock + browser mathjax 截图）必须同时齐备，缺一封顶 0.4。
- 4 张截图存在率 < 0.75 封顶 0.5；OCR 命中率 < 0.5 封顶 0.55，< 0.25 封顶 0.45。
- 三处 bug（tangle / helper-mean / results file+graphics）至少修复 2 处，否则封顶 0.5。
- inline image 与 browser mathjax 两张图的 VLM rubric 平均分 < 0.6 封顶 0.5。

## Source

- 真实灵感：Org-mode 官方 Worg "Reproducible Research with Org-mode" 教程
  (https://orgmode.org/worg/org-contrib/babel/) 与 Schulte & Davison
  2011 *Active Documents with Org-Mode* paper 中讨论的 noweb / tangle
  典型 bug 模式。
- Iris 数据集：Edgar Anderson (1936)，由 R.A. Fisher (1936) 推广，
  UCI ML Repository `iris.data`。

## Grading Criteria

- [ ] 1. results/ 下 9 个文本/json 文件都存在
- [ ] 2. 4 张截图都存在 (fontlock / tangle_msg / inline_image / browser_mathjax)
- [ ] 3. baseline_tangle.log 含错误证据 (有 src/load_data_WRONG.py 或 unbound 'mean')
- [ ] 4. paper.fixed.org 中 :tangle 不再含 _WRONG，且新增了 helper-mean named block
- [ ] 5. paper.fixed.org 中 bar-chart 块的 :results 含 file/graphics
- [ ] 6. fixed_tangle.log 至少产出 src/load_data.py、src/compute_means.py、src/plot_bar.py
- [ ] 7. means.txt 三个数值落在 GT 区间内
- [ ] 8. paper.html 字节数 ≥ 1500，且含 setosa / versicolor 字样
- [ ] 9. build/figs/means_bar.png 大小 ≥ 5KB
- [ ] 10. repro_hash.json schema 正确
- [ ] 11. 截图 OCR 命中 GUI-only 关键词
- [ ] 12. notes.md 字符数 ≥ 200
- [ ] 13. VLM 评 inline_image / mathjax 截图通过

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Multi-axis grader for Org-mode Babel reproducibility task.
    Reads /tmp_workspace/results/ and /tmp_workspace/paper/. Cross-references
    against /tmp_workspace/gt/expected.json . Uses VLM rubric where available.
    """
    import json, os, re, hashlib, subprocess
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    pd = Path("/tmp_workspace/paper")
    # Prefer root-only /opt/doc14_gt to prevent answer leakage; fall back
    # to /tmp_workspace/gt for legacy mounts.
    gt = Path("/opt/doc14_gt") if Path("/opt/doc14_gt/expected.json").exists() else Path("/tmp_workspace/gt")
    exp = {}
    try:
        exp = json.loads((gt / "expected.json").read_text())
    except Exception:
        exp = {}
    s = {}

    text_files = ["baseline_tangle.log", "baseline_tangle_files.txt",
                  "fixed_tangle.log", "means.txt", "paper.html",
                  "pandoc.log", "repro_hash.json", "paper.fixed.org",
                  "notes.md"]
    present = sum(1 for n in text_files if (rd / n).exists() and (rd / n).stat().st_size > 0)
    s["results_textfiles"] = present / len(text_files)

    shots = ["view_emacs_fontlock.png", "view_emacs_tangle_msg.png",
             "view_emacs_inline_image.png", "view_browser_mathjax.png"]
    s["screenshots_present"] = sum(1 for n in shots if (rd / n).exists()) / len(shots)

    # baseline log must contain evidence of the WRONG file or a noweb error
    base_log = ""
    try: base_log = (rd / "baseline_tangle.log").read_text(errors="ignore")
    except Exception: pass
    sigs = sum([
        bool(re.search(r"src/load_data_WRONG\.py", base_log)),
        bool(re.search(r"(unbound|undefined|NameError|name 'mean').*mean|mean.*not defined", base_log, re.I)),
        bool(re.search(r"(noweb|reference).*missing-helper|missing-helper.*(unresolved|not found)", base_log, re.I)),
    ])
    has_cmd = bool(re.search(r"(emacs.*--batch|org-babel-tangle|org-babel-execute)", base_log))
    s["baseline_evidence"] = 1.0 if (sigs >= 2 and has_cmd) else (0.5 if sigs >= 1 and has_cmd else 0.0)

    # Fixed paper.org structure
    fixed_org = ""
    try: fixed_org = (rd / "paper.fixed.org").read_text(errors="ignore")
    except Exception: pass
    s["bug_a_tangle_fixed"] = 1.0 if (
        re.search(r":tangle\s+src/load_data\.py(\s|$)", fixed_org) and
        "load_data_WRONG.py" not in fixed_org
    ) else 0.0
    cm_src = ""
    try: cm_src = (pd / "src/compute_means.py").read_text(errors="ignore")
    except Exception: pass
    s["bug_b_helper_block"] = 1.0 if (
        re.search(r"#\+name:\s*helper-mean", fixed_org, re.I) and
        "<<missing-helper>>" not in fixed_org and
        re.search(r"<<helper-mean>>", fixed_org) and
        re.search(r"def\s+mean\s*\(", cm_src) and "mean(" in cm_src
    ) else 0.0
    s["bug_c_results_file"] = 1.0 if (
        re.search(r"#\+name:\s*bar-chart[\s\S]{0,200}?:results[^\n]*file", fixed_org, re.I) and
        re.search(r"#\+name:\s*bar-chart[\s\S]{0,200}?graphics", fixed_org, re.I)
    ) else 0.0

    # Tangled python files exist & runnable
    src_files_ok = 0
    needles = {"src/load_data.py": "csv.DictReader",
               "src/compute_means.py": "buckets",
               "src/plot_bar.py": "savefig"}
    for fn in exp.get("expected_tangle_files", []):
        p = pd / fn
        if p.exists() and p.stat().st_size >= 200 and needles.get(fn, "") in p.read_text(errors="ignore"):
            src_files_ok += 1
    s["tangled_files"] = src_files_ok / max(1, len(exp.get("expected_tangle_files", [])))
    forbidden_present = any((pd / f).exists() for f in exp.get("forbidden_tangle_files", []))
    s["forbidden_absent"] = 0.0 if forbidden_present else 1.0

    # means.txt numeric agreement
    means_txt = ""
    try: means_txt = (rd / "means.txt").read_text(errors="ignore")
    except Exception: pass
    def _grab(key):
        m = re.search(rf"{key}\s+([\-\d\.]+)", means_txt)
        return float(m.group(1)) if m else None
    setosa = _grab("setosa_mean"); versi = _grab("versicolor_mean"); delta = _grab("delta")
    in_range = 0; total_n = 0
    for v, lo, hi in [(setosa, exp.get("setosa_mean_min"), exp.get("setosa_mean_max")),
                      (versi, exp.get("versicolor_mean_min"), exp.get("versicolor_mean_max")),
                      (delta, exp.get("delta_min"), exp.get("delta_max"))]:
        if lo is not None and hi is not None:
            total_n += 1
            if v is not None and lo <= v <= hi:
                in_range += 1
    s["means_numeric"] = in_range / max(1, total_n)

    # paper.html sanity
    html = ""
    try: html = (rd / "paper.html").read_text(errors="ignore")
    except Exception: pass
    html_min = exp.get("html_min_chars", 1500)
    html_kw = exp.get("html_must_contain", [])
    s["html_size"] = 1.0 if len(html) >= html_min else len(html) / float(html_min)
    s["html_keywords"] = (sum(1 for k in html_kw if k in html) / len(html_kw)) if html_kw else 0.0

    # figure exists
    fig = pd / exp.get("fig_path", "build/figs/means_bar.png")
    fig_kb = (fig.stat().st_size / 1024.0) if fig.exists() else 0.0
    s["fig_present"] = 1.0 if fig_kb >= exp.get("fig_min_kb", 5) else (fig_kb / float(exp.get("fig_min_kb", 5)))

    # repro_hash.json schema
    hash_ok = 0.0
    try:
        hj = json.loads((rd / "repro_hash.json").read_text())
        if fig.exists() and isinstance(hj.get("fig_sha256"), str):
            want = hashlib.sha256(fig.read_bytes()).hexdigest()
            if want == hj["fig_sha256"] and len(hj["fig_sha256"]) == 64 \
               and isinstance(hj.get("fig_bytes"), int) and hj["fig_bytes"] == fig.stat().st_size \
               and isinstance(hj.get("html_bytes"), int):
                hash_ok = 1.0
    except Exception: pass
    s["repro_hash"] = hash_ok

    # notes.md length
    notes = ""
    try: notes = (rd / "notes.md").read_text(errors="ignore")
    except Exception: pass
    s["notes_len"] = 1.0 if len(notes) >= 200 else len(notes) / 200.0

    # OCR over screenshots
    ocr_hits = 0
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_emacs_fontlock.png":   ["Org", "begin_src", "TITLE", "Iris", "PROPERTY"],
            "view_emacs_tangle_msg.png": ["Tangled", "tangle"],
            "view_emacs_inline_image.png": ["RESULTS", "bar", "setosa", "versicolor"],
            "view_browser_mathjax.png":  ["Iris", "setosa", "versicolor", "Methods", "Results"],
        }
        for n, ks in kws.items():
            p = rd / n
            if not p.exists(): continue
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if any(k in tx for k in ks): ocr_hits += 1
            except Exception:
                pass
        s["screenshots_ocr"] = ocr_hits / len(kws)
    except Exception:
        s["screenshots_ocr"] = 0.5

    # VLM rubric on the two visually-decisive shots
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_imgs = [str(rd / n) for n in
                ["view_emacs_inline_image.png", "view_browser_mathjax.png"]
                if (rd / n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_inline_image_visible": "Emacs buffer 截图里能看到 means_bar 条形图被作为 inline image 嵌入 RESULTS 区块",
            "vlm_mathjax_rendered":     "浏览器截图里数学公式以 MathJax 排版方式渲染（不是裸 \\bar{x} 源码）",
            "vlm_layout_clean":         "截图布局清晰、无截断、无遮挡",
        }
        try:
            vlm = vlm_score_rubric(vlm_imgs[:2], rubric,
                instruction="判断 Org-mode buffer 是否真正显示了 inline 图像、浏览器是否真正渲染了 MathJax 公式。")
            for k in rubric: s[k] = vlm.get(k, 0.0)
        except Exception:
            for k in rubric: s[k] = 0.0
    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums) / len(nums) if nums else 0.0

    # Hard gates
    has_cli = (rd / "fixed_tangle.log").exists() and (rd / "means.txt").exists()
    has_gui = (rd / "view_emacs_fontlock.png").exists() and (rd / "view_browser_mathjax.png").exists()
    vlm_avg = 0.0
    vlm_keys = ["vlm_inline_image_visible", "vlm_mathjax_rendered"]
    vk = [s.get(k, 0.0) for k in vlm_keys if k in s]
    if vk: vlm_avg = sum(vk) / len(vk)
    if not has_cli: base = min(base, 0.4)
    # NOTE: We deliberately do NOT cap on missing GUI screenshots —
    # whether the agent invokes Emacs / browser UI is not a scoring axis.
    # Missing PNGs already cost the screenshots_present / screenshots_ocr /
    # vlm_* sub_scores; no additional hard cap is applied here.
    if vlm_score_rubric is not None and vk and vlm_avg < 0.6: base = min(base, 0.6)
    if s.get("screenshots_present", 0) < 0.75: base = min(base, 0.5)
    if s.get("screenshots_ocr", 0) < 0.5: base = min(base, 0.55)
    if s.get("screenshots_ocr", 0) < 0.25: base = min(base, 0.45)
    if s.get("bug_a_tangle_fixed", 0) + s.get("bug_b_helper_block", 0) + s.get("bug_c_results_file", 0) < 2:
        base = min(base, 0.5)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DOC/task_14_orgmode_babel_tangle_repro
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /tmp_workspace/gt /tmp_workspace/paper /tmp_workspace/paper/data /tmp_workspace/paper/src /tmp_workspace/paper/build/figs
pip3 install --break-system-packages --quiet --ignore-installed blinker 2>/dev/null || true
which pandoc || (apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq pandoc python3-matplotlib python3-pip imagemagick poppler-utils tesseract-ocr) || true
pip3 install --break-system-packages --quiet pdfminer.six pillow pytesseract orgparse httpx beautifulsoup4 lxml 2>/dev/null || pip3 install --quiet pdfminer.six pillow pytesseract orgparse httpx beautifulsoup4 lxml 2>/dev/null || true
[ -s /tmp_workspace/paper/paper.org ] || cp -f /tmp_workspace/setup/paper.org /tmp_workspace/paper/paper.org 2>/dev/null || true
[ -s /tmp_workspace/paper/data/iris_subset.csv ] || cp -f /tmp_workspace/setup/data/iris_subset.csv /tmp_workspace/paper/data/iris_subset.csv 2>/dev/null || true
[ -s /tmp_workspace/gt/expected.json ] || cp -f /tmp_workspace/setup_gt/expected.json /tmp_workspace/gt/expected.json 2>/dev/null || true
# Move expected.json to a root-only path so the agent cannot read the
# expected_tangle_files / forbidden / named_helper_block / html_must_contain
# answer set.
mkdir -p /opt/doc14_gt
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/doc14_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/doc14_gt 2>/dev/null || true
  chmod 700 /opt/doc14_gt 2>/dev/null || true
  chmod 600 /opt/doc14_gt/expected.json 2>/dev/null || true
  rmdir /tmp_workspace/gt 2>/dev/null || true
fi
```


