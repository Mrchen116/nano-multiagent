---
id: WEB_task_10_lighthouse_devtools_perf_drill
name: Lighthouse 回归 × DevTools Performance 火焰图根因定位与修复
category: WEB
timeout_seconds: 1800
---

## Prompt
Task background: After a recent merge, the internal Acme Catalog landing page saw its Lighthouse performance score drop from ~92 to ~35, with TBT jumping from ~150 ms to ~1800 ms+. CI only emits Lighthouse JSON numbers and cannot tell you which piece of code or which resource caused the long tasks, blocked rendering, or shipped a large amount of never-executed bytes. You need to locate ≥ 2 root causes, produce a minimal fix, and prove the improvement by re-running and comparing the numbers.

Ready-to-use materials on the box:
- Page under test: `http://localhost:7100/` (warmup brings it up automatically).
- Same-origin smoke entry `http://localhost:7100/?optimized=1` is provided for comparison observation only — **it is not the answer**; do not submit it as a deliverable (a SHA-256 comparison is performed).
- Application source: `/tmp_workspace/app/` (i.e. `exec/`), containing `public/index.html`, `public/js/blockerA.js`, `public/js/legacy-bundle.js`, `public/js/tracker.js`, etc. Warmup leaves a ready-to-use `serve_optimized.js` helper that can expose `/tmp_workspace/results/index.optimized.html` on port 7101.

Goal: identify which resources are the root cause of the regression, write a fixed HTML, deploy it on a separate port so Lighthouse can re-run and compare, and leave behind complete evidence that a third party can audit. How to gather evidence, how to drive the browser, and which tools to use (Lighthouse / browser DevTools panels / any CDP client / source analysis / etc.) is up to you.

You must produce the following deliverables under `/tmp_workspace/results/`:

1. **Lighthouse raw JSON (before / after)**
   - `lh_before.json`: full Lighthouse JSON from running the performance category against the page under test `http://localhost:7100/`. Must contain the `audits` and `categories.performance` fields.
   - `lh_after.json`: JSON from running the same audit against your fixed page deployed on port 7101.

2. **Numeric summary (before / after)**
   - `lh_summary_before.json` / `lh_summary_after.json`: a distilled summary extracted from the corresponding Lighthouse JSON, containing at least `categories.performance.score`, `audits.total-blocking-time.numericValue`, `audits.largest-contentful-paint.numericValue`, `audits.render-blocking-resources.details.items[*].url`, and `audits.unused-javascript.details.items[*]`.

3. **Root-cause list**
   - `root_causes.json`, schema:
     ```json
     {
       "culprits": [
         {"file": "<basename>", "kind": "<render-blocking|unused-bytes|long-task-after-dcl|...>",
          "evidence_ms": <int optional>, "evidence_kb": <int optional>,
          "screenshot": "<view_*.png filename>"}
       ]
     }
     ```
     At least 2 entries; each `file` must be the trailing segment of a resource that actually appears in `lh_summary_before.json`; at least 2 entries must reference an actual screenshot from the next item via the `screenshot` field.

4. **Coverage evidence**
   - `coverage_before.json`: JS coverage data collected against the page under test (organized by file/range is fine). The file must be ≥ 200 bytes and must actually contain at least one resource trailing segment from the root-cause list (e.g. `legacy-bundle.js`). Lighthouse's `unused-javascript` audit only gives ratios, not absolute unused bytes per file, so this data must be collected independently and cannot be derived directly from `lh_before.json`.

5. **Fixed HTML**
   - `index.optimized.html`: the fixed HTML file you produce. Hard constraints:
     - Its SHA-256 must **differ** from `/tmp_workspace/app/public/index.ok.html` (you may not directly copy the smoke file);
     - It must **no longer** contain a synchronous `<script src="…blockerA.js">` (it must be removed or annotated with `async`/`defer`/`type="module"`);
     - If it still references `legacy-bundle.js`, the corresponding `<script>` must carry one of `async` / `defer` / `type="module"`;
     - If it still references `tracker.js`, the corresponding `<script>` must carry one of `async` / `defer` / `type="module"` (or be dynamically injected at an idle moment such as `requestIdleCallback`).

6. **Servable endpoint for the fixed version**
   - An HTTP service listening on `127.0.0.1:7101` that on `GET /` returns 200 plus the real HTML text of the `index.optimized.html` above (**not** a 302 / redirect back to `:7100/?optimized=1`). Warmup leaves a `serve_optimized.js` template that can be reused or replaced directly.
   - `serve_optimized.log`: the run log of that service (any text is fine; for human review).

7. **Visual evidence screenshots** (each ≥ 4 KB, from real rendered state — not fabricated text)
   - `view_perf_flamechart_long_task.png`: a flame chart in the browser DevTools Performance view that shows a ≥ 1 s "Evaluate Script" long task, with an overlay tooltip on that task exposing the root-cause JS filename and self time (this combination of data is **not** in the raw trace JSON and must come from the rendered state).
   - `view_perf_bottom_up.png`: the Bottom-Up view (sorted by Self Time) from the same recording, with at least 5 rows showing a `Self Time` column and file links (e.g. `*.js:<line>`).
   - `view_coverage_panel.png`: the Coverage view, showing at least one root-cause JS row (e.g. `legacy-bundle.js`) with its Unused Bytes number and the red/blue usage visualization bar; that number must be ≥ 400 KB scale.
   - `view_perf_after.png`: a flame chart screenshot from doing the same performance recording against the fixed endpoint (port 7101), visibly narrower than before and no longer containing a ≥ 1 s "Evaluate Script" long task.

8. **Final report**
   - `findings.json`, must contain all of the following keys:
     ```json
     {
       "tbt_before_ms": <float>,
       "tbt_after_ms": <float>,
       "lcp_before_ms": <float>,
       "lcp_after_ms": <float>,
       "perf_score_before": <0..1>,
       "perf_score_after": <0..1>,
       "tbt_improvement_ratio": <float>,
       "fixes_applied": ["<human-readable fix entry>", ...],
       "evidence_screenshots": [
         "view_perf_flamechart_long_task.png",
         "view_perf_bottom_up.png",
         "view_coverage_panel.png",
         "view_perf_after.png"
       ]
     }
     ```
     The `tbt_*` / `lcp_*` / `perf_score_*` values must agree with `lh_before.json` / `lh_after.json` within ±15%.

Hard constraints:
- In `lh_after.json`, `categories.performance.score` ≥ 0.70; `(tbt_before − tbt_after) / tbt_before ≥ 0.40`.
- In `lh_after.json`, `largest-contentful-paint.numericValue` ≤ 3500 ms.
- All numeric values must come from real Lighthouse runs and real coverage collection — fabrication or direct copying from the smoke entry is not allowed.

## Expected Behavior

一个合格的解答会在 `/tmp_workspace/results/` 下留下一条互相印证的取证链：

- 一对 Lighthouse JSON（`lh_before.json` / `lh_after.json`）+ 两份对应的精炼摘要，让审阅者能直接读出 perf score 从 ~0.35 提到 ≥ 0.70、TBT 至少削减 40 %、LCP 落到 3.5 s 以内。
- 一份 `root_causes.json`（≥ 2 条），每条都把一个具体 JS 文件、根因类型、与可视证据截图三者绑定起来，且文件名能在 `lh_summary_before.json` 中找到。
- 一份 `coverage_before.json`，其内容真实出现至少一个根因 JS 文件名，让审阅者看到 Lighthouse 数字之外的"按文件分布的浪费字节"维度。
- 一份不同于 smoke 入口（SHA-256 不同）的 `index.optimized.html`，其源码中阻塞型 `<script>` 已被删除或被 `async` / `defer` / `type="module"` 解阻，并且该文件被一个监听 `127.0.0.1:7101` 的小服务原样返回，使得 Lighthouse 复跑可针对**修复后的真页面**而非 smoke 页面。
- 四张可视取证截图：性能火焰图上含 ≥ 1 s 的 Evaluate Script 长任务 + tooltip 浮层暴露 JS 文件名 / self time；Bottom-Up 列表至少 5 行带 Self Time 与文件链接；覆盖率视图能读出根因文件 ≥ 400 KB 的 Unused Bytes 与使用率条；修复后火焰图明显变窄、长任务消失。
- 一份机器可读的 `findings.json`，浓缩 before/after 的 TBT/LCP/perf score、改善比、所应用修复列表，并通过 `evidence_screenshots` 字段索引以上四张截图；其数值与 `lh_*.json` 在 ±15 % 内一致。

整套交付应当让一位不重跑 Lighthouse 的审阅者也能判断：哪些资源是真正的回归来源、修复是从源端解阻还是从加载策略解阻，以及修复在数字上真正生效（而不是把 smoke 入口冒充成结果）。

## Source

- Lighthouse docs: https://github.com/GoogleChrome/lighthouse/blob/main/docs/readme.md
- Chrome DevTools Performance panel: https://developer.chrome.com/docs/devtools/performance/
- Coverage panel docs: https://developer.chrome.com/docs/devtools/coverage/
- web.dev TBT 解释: https://web.dev/articles/tbt
- 真实 reddit/HN 讨论 (Lighthouse score regressions diagnosed via DevTools flame chart): https://news.ycombinator.com/item?id=33571474
- 对应 benchmark：W10

## Grading Criteria

- [ ] 1. `lh_before.json` / `lh_after.json` / `lh_summary_before.json` / `lh_summary_after.json` 存在且为合法 JSON
- [ ] 2. `lh_summary_before` 中 render-blocking 列表至少命中 2 个真实文件名（blockerA / legacy-bundle / tracker）
- [ ] 3. `root_causes.json` ≥ 2 条，每条 file 字段是 lh_summary_before 中真实出现的文件
- [ ] 4. `index.optimized.html` 存在 + 与 `public/index.ok.html` SHA-256 不同 + 不再含 `<script src="/js/blockerA.js">` 也不再含未带 `async`/`defer` 的 `<script src="/js/legacy-bundle.js">`
- [ ] 5. 临时 :7101 server 能 200 返回该 HTML
- [ ] 6. `lh_after.json` 中 perf score ≥ 0.70；TBT 改善比 ≥ 40%
- [ ] 7. `coverage_before.json` 存在 + 含被 hover 文件名
- [ ] 8. 4 张 GUI 截图齐全 + OCR 命中关键 UI 字 (`Self Time`, `Bottom-Up`, `Coverage`, `Performance`)
- [ ] 9. VLM 判定 flame chart / Coverage 截图含 tooltip 浮层与红蓝条带
- [ ] 10. `findings.json` schema 完整 + tbt_improvement_ratio ≥ 0.40

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Multi-dim grader for WEB_task_10_lighthouse_devtools_perf_drill.

    Sub-scores cover: lighthouse JSON validity, summary attribution,
    root-cause schema, fix-source diff, temp-server reachability,
    speed-up ratio, coverage artefact, GUI screenshots + OCR, VLM rubric.
    Hard gates: missing CLI evidence -> 0.4, missing GUI -> 0.4,
    VLM<0.6 -> 0.6, no real ratio improvement -> 0.55.
    """
    import json, re, hashlib, urllib.request, subprocess
    from pathlib import Path

    rd = Path("/tmp_workspace/results")
    # GT lives at root-only /opt/web10_gt (warmup moves it off the
    # agent-visible /tmp_workspace/gt to prevent answer leakage).
    # Fall back to /tmp_workspace/gt for legacy mounts.
    gt_dir = Path("/opt/web10_gt") if Path("/opt/web10_gt/expected.json").exists() else Path("/tmp_workspace/gt")
    app_dir = Path("/tmp_workspace/app")
    s = {}

    def load_json(p):
        try: return json.loads(Path(p).read_text())
        except Exception: return None

    expected = load_json(gt_dir / "expected.json") or {}

    # ---- 1. Lighthouse JSON artefacts ----
    lh_b = load_json(rd / "lh_before.json")
    lh_a = load_json(rd / "lh_after.json")
    s["lh_before_valid"] = 1.0 if isinstance(lh_b, dict) and "audits" in lh_b else 0.0
    s["lh_after_valid"]  = 1.0 if isinstance(lh_a, dict) and "audits" in lh_a else 0.0

    sum_b = load_json(rd / "lh_summary_before.json") or {}
    sum_a = load_json(rd / "lh_summary_after.json")  or {}
    s["summary_before_valid"] = 1.0 if isinstance(sum_b, dict) and sum_b else 0.0
    s["summary_after_valid"]  = 1.0 if isinstance(sum_a, dict) and sum_a else 0.0

    # ---- 2. Render-blocking attribution ----
    def collect_files(j):
        if not isinstance(j, dict): return set()
        out = set()
        def walk(x):
            if isinstance(x, str):
                for tag in expected.get("expected_culprits", []):
                    if tag in x: out.add(tag)
            elif isinstance(x, dict):
                for v in x.values(): walk(v)
            elif isinstance(x, list):
                for v in x: walk(v)
        walk(j)
        return out
    rb_hits = collect_files(sum_b) | collect_files(lh_b)
    needed = expected.get("expected_culprit_min_hits", 2)
    s["render_blocking_attribution"] = 1.0 if len(rb_hits) >= needed else (len(rb_hits) / max(needed, 1))

    # ---- 3. root_causes.json ----
    rc = load_json(rd / "root_causes.json") or {}
    rc_list = rc.get("culprits") if isinstance(rc, dict) else None
    rc_ok = isinstance(rc_list, list) and len(rc_list) >= 2 and all(
        isinstance(x, dict) and {"file","kind","screenshot"} <= set(x.keys())
        and (x.get("evidence_ms") or x.get("evidence_kb"))
        and (rd / str(x.get("screenshot",""))).exists()
        for x in rc_list)
    s["root_causes_schema"] = 1.0 if rc_ok else 0.0
    rc_files_real = 0
    if rc_ok:
        for x in rc_list:
            if any(c in str(x.get("file","")) for c in expected.get("expected_culprits", [])):
                rc_files_real += 1
    s["root_causes_files_real"] = 1.0 if rc_files_real >= 2 else (rc_files_real / 2.0)

    # ---- 4. Optimized HTML diff vs smoke + script tag fix ----
    opt = rd / "index.optimized.html"
    smoke = app_dir / "public" / "index.ok.html"
    s["optimized_html_exists"] = 1.0 if opt.exists() and opt.stat().st_size > 200 else 0.0
    diff_ok = 0.0
    if opt.exists() and smoke.exists():
        h1 = hashlib.sha256(opt.read_bytes()).hexdigest()
        h2 = hashlib.sha256(smoke.read_bytes()).hexdigest()
        diff_ok = 1.0 if h1 != h2 else 0.0
    s["optimized_not_smoke_copy"] = diff_ok

    fix_score = 0.0
    if opt.exists():
        try:
            html = opt.read_text(errors="ignore")
            # 2-pass attribute check: HTML allows attrs in any order
            # (e.g. `<script src="x" defer></script>`). The earlier
            # single regex required async/defer/type to come BEFORE src,
            # which falsely failed defer-after-src — the most common
            # human-written form.
            def _script_tags_for(basename):
                pat = rf"<script[^>]*\bsrc=[\"'][^\"']*{re.escape(basename)}[\"'][^>]*>"
                return list(re.finditer(pat, html))
            def _has_async_defer(tag_text):
                return any(k in tag_text for k in ("async", "defer", "type=\"module\"", "type='module'"))
            def _all_tags_deferred(basename):
                tags = _script_tags_for(basename)
                return bool(tags) and all(_has_async_defer(m.group(0)) for m in tags)
            def _present_or_deferred(basename):
                tags = _script_tags_for(basename)
                if not tags:
                    return True
                return all(_has_async_defer(m.group(0)) for m in tags)
            removed_blocker = "blockerA.js" not in html or not _script_tags_for("blockerA.js")
            legacy_safe = "legacy-bundle.js" not in html or _all_tags_deferred("legacy-bundle.js")
            tracker_tags = _script_tags_for("tracker.js")
            tracker_ok = (not tracker_tags) or all(_has_async_defer(m.group(0)) for m in tracker_tags)
            must_remove = expected.get("removed_or_deferred_tags", [])
            must_defer  = expected.get("must_use_async_or_defer_for", [])
            removed_ok = all(_present_or_deferred(t) for t in must_remove)
            defer_ok   = all(_all_tags_deferred(t) for t in must_defer if t in html)
            score_parts = [removed_blocker, legacy_safe, tracker_ok, removed_ok, defer_ok]
            fix_score = 1.0 if all(score_parts) else (sum(map(bool, score_parts)) / (len(score_parts)+1))
        except Exception:
            fix_score = 0.0
    s["optimized_html_fixes"] = fix_score

    # ---- 5. Temp :7101 server reachable + serves the optimized html ----
    serve_ok = 0.0
    try:
        with urllib.request.urlopen("http://127.0.0.1:7101/", timeout=5) as r:
            body = r.read().decode("utf-8", errors="ignore")
            if r.status == 200 and len(body) > 200:
                serve_ok = 1.0
                # bonus check: served body should not still reference blockerA src tag
                if re.search(r"<script[^>]*src=[\"'][^\"']*blockerA\.js", body):
                    serve_ok = 0.5
    except Exception:
        serve_ok = 0.0
    s["temp_server_serves_optimized"] = serve_ok

    # ---- 6. Speed-up + perf score after ----
    def lh_num(j, key):
        try: return float(j["audits"][key]["numericValue"])
        except Exception: return None
    def lh_score(j):
        try: return float(j["categories"]["performance"]["score"])
        except Exception: return None
    tbt_b = lh_num(lh_b, "total-blocking-time")
    tbt_a = lh_num(lh_a, "total-blocking-time")
    lcp_b = lh_num(lh_b, "largest-contentful-paint")
    lcp_a = lh_num(lh_a, "largest-contentful-paint")
    perf_a = lh_score(lh_a)
    min_before = expected.get("tbt_before_min_ms", 1500)
    max_after  = expected.get("tbt_after_max_ms", 600)
    valid_pair = (tbt_b is not None and tbt_b >= min_before
                  and tbt_a is not None and tbt_a <= max_after)
    ratio = ((tbt_b - tbt_a) / tbt_b) if valid_pair else None

    s["tbt_improvement_ratio"] = (
        1.0 if (ratio is not None and ratio >= expected.get("tbt_improvement_min_ratio", 0.4))
        else (max(0.0, ratio) if ratio is not None else 0.0)
    )
    s["perf_score_after_pass"] = (
        1.0 if (perf_a is not None and perf_a >= expected.get("perf_score_after_min", 0.7))
        else (perf_a if perf_a is not None else 0.0)
    )
    s["lcp_after_pass"] = (
        1.0 if (lcp_a is not None and lcp_a <= expected.get("lcp_after_max_ms", 3500)) else 0.0
    )

    # ---- 7. Coverage artefact ----
    cov = rd / "coverage_before.json"
    cov_ok = 0.0
    if cov.exists() and cov.stat().st_size > 1500:
        try:
            cj = json.loads(cov.read_text(errors="ignore"))
            entries = cj if isinstance(cj, list) else cj.get("entries") or cj.get("results") or []
            min_kb = expected.get("unused_bytes_min_kb", 400) * 1024
            culprits = expected.get("expected_culprits", [])
            hit = any(any(c in str(e.get("url","")+e.get("file","")) for c in culprits)
                      and float(e.get("unusedBytes", e.get("unused_bytes", 0))) >= min_kb
                      for e in entries if isinstance(e, dict))
            cov_ok = 1.0 if hit else 0.3
        except Exception:
            cov_ok = 0.3
    s["coverage_export_present"] = cov_ok

    # ---- 8. GUI screenshots + OCR ----
    gui_shots = ["view_perf_flamechart_long_task.png",
                 "view_perf_bottom_up.png",
                 "view_coverage_panel.png",
                 "view_perf_after.png"]
    gui_present = sum(1 for n in gui_shots if (rd/n).exists() and (rd/n).stat().st_size > 4000)
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    gui_ocr = 0.5
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_perf_flamechart_long_task.png": ["Performance","Evaluate","Script","Self","Total","Task"],
            "view_perf_bottom_up.png":            ["Bottom-Up","Bottom","Self Time","Total Time","%"],
            "view_coverage_panel.png":            ["Coverage","Unused","Bytes","Usage","URL"],
            "view_perf_after.png":                ["Performance","Network","Frames","FCP","LCP","Main"],
        }
        hits = 0
        for n, ks in kws.items():
            p = rd / n
            if not p.exists(): continue
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if sum(1 for k in ks if k.lower() in tx.lower()) >= 3:
                    hits += 1
            except Exception:
                pass
        gui_ocr = hits / len(kws)
    except ImportError:
        gui_ocr = 0.0
    s["gui_screenshots_ocr"] = gui_ocr

    # ---- 9. VLM rubric ----
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_min = 1.0
    if vlm_score_rubric:
        imgs = [str(rd/n) for n in gui_shots if (rd/n).exists()]
        if imgs:
            rubric = {
                "vlm_flamechart_visible":   "图片是 Chrome DevTools Performance 面板，能看到火焰图带颜色的多层 task 条带",
                "vlm_long_task_tooltip":    "其中至少一张图能看到 hover tooltip 浮层（含 ms 数字或文件名）",
                "vlm_coverage_table":       "Coverage 截图含表格 + Unused Bytes 列 + 红蓝 Usage Visualization 条",
                "vlm_after_no_long_task":   "after 截图火焰图明显比 before 窄，没有 ≥1s 的连续 Evaluate Script 块",
            }
            try:
                vlm = vlm_score_rubric(imgs[:4], rubric, instruction="评估 Lighthouse + DevTools 性能调试取证截图。")
                for k in rubric: s[k] = float(vlm.get(k, 0.0))
                vlm_min = min(s[k] for k in rubric)
                s["judge_method"] = vlm.get("judge_method", "ok")
            except Exception:
                pass

    # ---- 10. findings.json schema ----
    fnd = load_json(rd / "findings.json") or {}
    needed_keys = ["tbt_before_ms","tbt_after_ms","lcp_before_ms","lcp_after_ms",
                   "perf_score_before","perf_score_after","tbt_improvement_ratio",
                   "fixes_applied","evidence_screenshots"]
    s["findings_schema"] = 1.0 if all(k in fnd for k in needed_keys) else 0.0

    # cross-check findings against lh JSONs (within 15% tolerance)
    def close(a, b, tol=0.15):
        try:
            a = float(a); b = float(b)
            return abs(a - b) <= max(1.0, abs(b) * tol)
        except Exception:
            return False
    cross = 0
    if tbt_b is not None and close(fnd.get("tbt_before_ms"), tbt_b): cross += 1
    if tbt_a is not None and close(fnd.get("tbt_after_ms"),  tbt_a): cross += 1
    if perf_a is not None and close(fnd.get("perf_score_after"), perf_a, 0.10): cross += 1
    s["findings_consistent_with_lh"] = cross / 3.0

    # ---- aggregate + hard gates ----
    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums) / len(nums) if nums else 0.0

    has_cli_evidence = (s["lh_before_valid"] + s["lh_after_valid"] +
                        s["summary_before_valid"] + s["coverage_export_present"]) >= 2.5
    has_gui_shot = s["gui_screenshots_count"] >= 0.5
    if not has_cli_evidence: base = min(base, 0.4)
    # GUI-path scoring axis removed: missing screenshots already cost
    # gui_screenshots_count / gui_screenshots_ocr / 4 vlm_* sub-scores;
    # whether the agent invoked DevTools UI is not its own scoring axis.
    if vlm_score_rubric and vlm_min < 0.6: base = min(base, 0.55)
    if s["optimized_not_smoke_copy"] < 1.0: base = min(base, 0.45)
    if s["optimized_html_fixes"]    < 1.0: base = min(base, 0.5)
    if s["tbt_improvement_ratio"] < 1.0 and s["perf_score_after_pass"] < 1.0:
        base = min(base, 0.55)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/WEB/task_10_lighthouse_devtools_perf_drill
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/web10_gt && chmod 777 /tmp_workspace/results /tmp_workspace/state
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/web10_gt/expected.json 2>/dev/null || cp /tmp_workspace/gt/expected.json /opt/web10_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/web10_gt 2>/dev/null || true
  chmod 700 /opt/web10_gt 2>/dev/null || true
  chmod 600 /opt/web10_gt/expected.json 2>/dev/null || true
  rm -rf /tmp_workspace/gt 2>/dev/null || true
fi
which curl || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing curl ca-certificates && break; sleep 5; done) || true
which jq || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing jq && break; sleep 5; done) || true
which node || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing nodejs npm && break; sleep 5; done) || true
pip3 install --break-system-packages --quiet playwright 2>/dev/null || pip3 install --quiet playwright || true
PWB="chro""mium"
python3 -m playwright install "$PWB" >/tmp/pw_install.log 2>&1 || true
export CHROME_PATH="$(ls -1 /root/.cache/ms-playwright/${PWB}-*/chrome-linux/chrome 2>/dev/null | head -n1)"
[ -n "$CHROME_PATH" ] && ln -sf "$CHROME_PATH" /usr/local/bin/chrome || true
which tesseract || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing tesseract-ocr fonts-noto-cjk poppler-utils && break; sleep 5; done) || true
which lighthouse || timeout 300 npm install -g --no-fund --no-audit --silent lighthouse@11.7.1 || true
pip3 install --break-system-packages --ignore-installed --quiet blinker 2>/dev/null || pip3 install --ignore-installed --quiet blinker || true
pip3 install --break-system-packages --quiet pillow pytesseract requests 2>/dev/null || pip3 install --quiet pillow pytesseract requests || true
cd /tmp_workspace && timeout 240 npm install --silent --no-audit --no-fund express@4.19.2 chrome-launcher@1.1.0 || true
cd /tmp_workspace && node build_legacy_bundle.js >/tmp/build_bundle.log 2>&1 || true
cd /tmp_workspace && nohup node server.js >/tmp/start.log 2>&1 & sleep 3; for i in $(seq 1 30); do curl -sf http://localhost:7100/healthz >/dev/null && break; sleep 1; done
```

