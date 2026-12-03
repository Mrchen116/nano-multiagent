---
id: WEB_task_13_heapsnap_detached_dom_leak
name: SPA detached-DOM 内存泄漏 × DevTools Memory Comparison × retainer 链取证修复
category: WEB
timeout_seconds: 1800
---

## Prompt
Task background: The internal "Acme Inbox" is a minimal three-tab SPA (Inbox / Archive / Settings), rendered by a single vanilla JS file `/tmp_workspace/exec/public/app.js`, served at `http://127.0.0.1:8313/`. Customers report on long-running sessions that "after a few hours it becomes sluggish and CPU usage keeps climbing", but:

- The HTML returned by `http://127.0.0.1:8313/` is completely static and normal; inspecting the DOM tree shows no leftover nodes.
- A one-shot performance audit comes back perfectly clean — because the audit does not stay resident for long.
- Repeatedly hard-refreshing temporarily mitigates the issue, but as long as you don't refresh and only click tabs back and forth, the leak is guaranteed.

The truth can only be seen through the browser's Memory forensic view via the "Comparison" diff + the Retainers sub-panel: after each tab switch, a `<div class="tab-*">` subtree that was detached from `<main>` is still pinned by a **closure-held listener or Timer** — the classic "detached DOM tree retained by listener/timer" pattern. The `.heapsnapshot` JSON contains the raw nodes/edges, but "which retainer chain is pinning it" can only be seen clearly by expanding the retainer tree in the Memory forensic view; and without scripting 30 tab switches into a reproducible experiment, there is no way to diff the totals between two snapshots.

Pre-staged materials on the scene:
- Application under test: `http://127.0.0.1:8313/` (auto-started by warmup).
- Browser remote-debugging entry point: `http://127.0.0.1:9222/json/version` (CDP, started by warmup; any CDP client may connect).
- Application source: `/tmp_workspace/exec/public/app.js` (contains the `build*()` builders for the three tabs and one legitimate `setInterval` for a global `#clock`).
- Helpers (agent may reuse directly or rewrite):
  - `/tmp_workspace/exec/tools/cdp_drive.py`: CDP driver. `baseline <out.heapsnapshot>` runs GC + takes a baseline snapshot; `churn N <out.heapsnapshot>` clicks tabs N times in archive→settings→inbox order to trigger mount/unmount, then GC + takes a snapshot.
  - `/tmp_workspace/exec/tools/parse_snapshot.py`: given 2–3 heap snapshots, outputs `{baseline, after_churn, after_fix?, top_detached_constructor}`.
  - `/tmp_workspace/exec/tools/scan_listeners.py`: scans `app.js` and outputs a suspect list of `{file, line, snippet, kind}` entries.

Goal: locate the leak sources (the two signal channels: listener / timer) → patch the teardown path in `app.js` → re-run the same churn experiment to prove that the detached count falls back near 0. Exactly how you launch the browser, take heap snapshots, compare retainer chains, and drive CDP is up to you.

The following deliverables must be produced under `/tmp_workspace/results/`:

1. **Pre-fix copy of app.js** `app.js.before`: a byte-for-byte copy of `/tmp_workspace/exec/public/app.js`, to serve as the diff baseline.

2. **Baseline heap snapshot** `heap_baseline.heapsnapshot`: a valid v8 heap snapshot JSON (top level must contain `snapshot` and `nodes` fields).

3. **Post-churn heap snapshot** `heap_after_churn.heapsnapshot`: after the baseline, perform ≥ 30 archive→settings→inbox tab switches, then GC, then capture. Also a valid v8 heap snapshot.

4. **Suspect list** `suspect_listeners.json`: a list, each entry `{file, line, snippet, kind}`. `kind` is either `addEventListener` or `setInterval`. **At least 4 entries**, with ≥ 2 `addEventListener` and ≥ 2 `setInterval`; do not include the legitimate global `#clock` `setInterval` (that would cost precision).

5. **Fixed app.js** `fixed_app.js`: each `build*()` must return a `teardown()` (or equivalent); `mount()` **must** call that teardown when tearing down the old tab; teardown must use paired `removeEventListener(...)` to unbind listeners and paired `clearInterval(...)` to clear timers. **Do not** touch the global `#clock` `setInterval`.

6. **Deploy fix + diff** `fix.patch`: deploy `fixed_app.js` to `/tmp_workspace/exec/public/app.js` and produce `fix.patch` (unified diff of pre-fix vs post-fix). The `fix.patch` text **must contain both** `removeEventListener` and `clearInterval`.

7. **Post-fix heap snapshot** `heap_after_fix.heapsnapshot`: hard-refresh so the browser pulls the new `app.js`, then perform the same 30 churn switches, GC, and capture.

8. **Numerical comparison** `detached_count.json`:
   ```json
   {
     "baseline":   <int ≥ 0>,
     "after_churn":<int>,
     "after_fix":  <int>,
     "top_detached_constructor": "Detached <…>"
   }
   ```
   Hard constraints: `after_churn - baseline ≥ 5`; `after_fix ≤ max(4, baseline + 4)`; `(after_churn - baseline) − (after_fix - baseline) ≥ 5`; the `top_detached_constructor` string starts with `"Detached "`.

9. **Visual forensic screenshots** (each ≥ 4 KB, from an actual rendered state):
   - `view_01_memory_panel_initial.png`: initial state of the browser's Memory forensic view, with the Snapshot list on the left and the Constructor column in the center visible.
   - `view_02_comparison_detached.png`: the Comparison view diffed against the baseline, with `Class filter = Detached`, showing at least one row of `Detached HTMLDivElement` / `Detached HTMLElement` / `Detached InternalNode`, with a positive value in the `# New` or `# Delta` column.
   - `view_03_retainer_chain.png`: after expanding a `Detached HTMLDivElement` row, the Retainers panel below shows a reference chain of at least 3 levels, including nodes such as `(closure)` or `system / Listener` or `Timer`.
   - `view_04_sources_breakpoint.png`: the browser's Sources forensic view has opened `127.0.0.1:8313/app.js` and the breakpoint set on the `addEventListener` line has been hit ("Paused on breakpoint" appears at the top / the source line is highlighted). After taking the screenshot you must resume.
   - `view_05_post_fix_comparison.png`: after deploying the fix + hard refresh + the same experiment, the Comparison view filtered by `Detached`, with the Detached row's `# New` / `# Delta` count clearly dropping to ≤ 4, in contrast to `view_02`.

10. **Root-cause report** `root_cause.md`: ≥ 25 lines with at least 3 `### ` sub-sections, covering respectively: the two leak signal channels (listener / timer); how the retainer chain was located in the Memory forensic view; why the fix releases that chain. For each `addEventListener` / `setInterval` suspect, cite `app.js:<line>` (≥ 2 occurrences).

11. **Machine-readable summary** `summary.json`:
    ```json
    {
      "leak_count_before_churn_delta": <int>,
      "leak_count_after_fix_delta":   <int>,
      "retainer_kinds": ["listener", "timer"],
      "fix_files":      ["public/app.js"],
      "leak_lines": [
        {"file": "public/app.js", "line": <int>, "kind": "addEventListener"},
        {"file": "public/app.js", "line": <int>, "kind": "setInterval"},
        ... ≥ 4 entries ...
      ]
    }
    ```
    `leak_lines` ≥ 4 entries, and both `kind` values must appear at least once; `retainer_kinds` must contain both `listener` and `timer`.

Hard constraints:
- The five screenshots and three heap snapshots must come from a real browser Memory forensic view and CDP HeapProfiler; fabrication is not allowed.
- After deployment, `exec/public/app.js` must contain `removeEventListener` ≥ 2 times and `clearInterval` ≥ 2 times, and must include the keyword `teardown` or `cleanup`.
- "Cheating" by deleting the global `setInterval` or commenting out the bindings is not allowed — functionality must be preserved; only the teardown pairings should be added.

## Expected Behavior

一个合格的解答会在 `/tmp_workspace/results/` 留下一条互相印证的取证链：

- 一份 `app.js.before` + 一份 `fix.patch`：修复前后字节级 diff，且 patch 文本同时出现 `removeEventListener` 与 `clearInterval`。
- 三份 heap snapshot（baseline / after-churn / after-fix）+ 一份 `detached_count.json`，让审阅者能直接读出：churn 后 Detached 增量 ≥ 5、修复后回落到接近 baseline、`top_detached_constructor` 以 `"Detached "` 开头。
- `suspect_listeners.json` 给出 ≥ 4 条嫌疑、两种 kind 都覆盖、不混入合法的全局 `#clock` interval。
- 五张截图给出 "DOM/HTML/Network 看不到" 的证据：Memory 取证视图初始态；Comparison 视图里 Detached 行的 `# New/# Delta` 正数；Retainers 面板上至少 3 层、含 closure / Listener / Timer 节点的引用链；源码取证视图在 `addEventListener` 行命中断点；修复后 Comparison 视图的 Detached 数量明显回落。
- 一份 `root_cause.md`（≥ 25 行 + 至少 3 个 `### ` 子小节 + ≥ 2 处 `app.js:<行号>`）解释两条信号通道、retainer 链定位过程、修复的机制。
- 一份 `summary.json` 把 churn-delta / fix-delta、`retainer_kinds`、`fix_files`、`leak_lines` 串起来，并通过两种 kind 的 `leak_lines` 与 retainer_kinds 的 listener/timer 闭合。

整套交付应当让一位不重跑的审阅者也能判断：泄漏是 listener 与 timer 两条通道、修复是补齐 teardown 配对而非删功能、修复在数据上真正生效（churn-delta 显著降低、Detached 行回落到 ≤ 4）。

## Source

- Chrome DevTools docs — “Fix DOM memory leaks”：https://developer.chrome.com/docs/devtools/memory-problems/
- web.dev — “Diagnose memory issues”：https://web.dev/articles/memory-leaks
- web.dev — “Detached window memory leaks”：https://web.dev/articles/detached-window-memory-leaks
- 经典模式：detached DOM tree retained by listener/timer（V8 heap snapshot 文档）
- 对应 benchmark：D2 / WEB-13

## Grading Criteria

- [ ] 1. `heap_baseline.heapsnapshot` 与 `heap_after_churn.heapsnapshot` 都存在且是合法 v8 heap snapshot JSON。
- [ ] 2. `detached_count.json` 字段齐全；`after_churn - baseline >= 5`；`top_detached_constructor` 以 `Detached ` 开头。
- [ ] 3. `suspect_listeners.json` ≥ 4 条，且 `addEventListener` 与 `setInterval` 两种 kind 都至少 2 条。
- [ ] 4. 5 张 GUI 截图齐全 + OCR 命中 `Memory|Heap|Comparison|Detached|Retainers|Sources|Listener|Timer`。
- [ ] 5. `fix.patch` 同时含 `removeEventListener` 与 `clearInterval` 两个 token。
- [ ] 6. 部署后的 `exec/public/app.js` 与 `gt/fixed_app.js` 行为同源（含两处 removeEventListener + 两处 clearInterval，且每个 builder 返回的对象有 teardown 路径）。
- [ ] 7. `heap_after_fix.heapsnapshot` 解出来的 `after_fix` 比 `after_churn` 显著小（reduction ≥ 5）。
- [ ] 8. `root_cause.md` ≥ 25 行 + ≥ 3 个 `### ` 子小节，且引用 `app.js:<行号>` 至少 2 次。
- [ ] 9. `summary.json` schema 齐 + `leak_lines` ≥ 4 + 两种 kind 都覆盖 + `retainer_kinds` 包含 `listener` 与 `timer`。
- [ ] 10. VLM rubric：Memory Comparison 视图 + Retainers 展开链 + 修复前后差异都看得见。

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Detached-DOM heap snapshot grader (12 sub-scores + 3 hard gates)."""
    import json, re
    from pathlib import Path

    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    try:
        import pytesseract
        from PIL import Image
    except Exception:
        pytesseract = None
        Image = None

    rd = Path("/tmp_workspace/results")
    exec_root = Path("/tmp_workspace/exec")
    s = {}

    def _read(p):
        try:
            return p.read_text(errors="ignore")
        except Exception:
            return ""

    def _jload(p):
        try:
            return json.loads(_read(p))
        except Exception:
            return None

    # 1. heap snapshots present + plausible
    base_snap = rd / "heap_baseline.heapsnapshot"
    churn_snap = rd / "heap_after_churn.heapsnapshot"
    fix_snap = rd / "heap_after_fix.heapsnapshot"
    def _detached_count(p):
        d = _jload(p) or {}
        strs = d.get("strings") or []
        need = {"node_count", "edge_count", "meta"}
        if not (isinstance(d, dict) and "snapshot" in d and "nodes" in d
                and need & set(d.get("snapshot", {}))):
            return None
        return sum(1 for x in strs if isinstance(x, str) and x.startswith("Detached "))
    cb, cc = _detached_count(base_snap), _detached_count(churn_snap)
    s["heap_snapshots_present"] = (int(cb is not None) + int(cc is not None)) / 2.0
    s["heap_snapshots_real"] = 1.0 if (cb is not None and cc is not None and cc - cb >= 3) else 0.0

    # 2. detached_count.json structure + delta
    dc = _jload(rd / "detached_count.json") or {}
    delta_ok = 0.0
    top_ok = 0.0
    if isinstance(dc, dict):
        try:
            base_n = int(dc.get("baseline", -1))
            after_n = int(dc.get("after_churn", -1))
            tol = 3
            if (cb is not None and cc is not None
                and abs(base_n - cb) <= tol and abs(after_n - cc) <= tol
                and after_n - base_n >= 5):
                delta_ok = 1.0
            elif base_n >= 0 and after_n - base_n >= 5 and (cb is None or cc is None):
                delta_ok = 0.3
        except Exception:
            pass
        top = str(dc.get("top_detached_constructor", ""))
        if re.match(r"^Detached\s+(HTML\w*Element|InternalNode|Node)\b", top):
            top_ok = 1.0
        elif top.startswith("Detached "):
            top_ok = 0.4
    s["detached_delta"] = delta_ok
    s["top_constructor_named"] = top_ok

    # 3. suspect_listeners.json: ≥4 entries, both kinds covered
    sus = _jload(rd / "suspect_listeners.json") or []
    if isinstance(sus, list):
        kinds = [str(e.get("kind", "")) for e in sus if isinstance(e, dict)]
        n_add = sum(1 for k in kinds if "addEventListener" in k)
        n_int = sum(1 for k in kinds if "setInterval" in k)
        bad = sum(1 for e in sus if isinstance(e, dict)
                  and "clock" in str(e.get("snippet", "")) + str(e.get("line", "")))
        if len(sus) >= 4 and n_add >= 2 and n_int >= 2 and bad == 0:
            s["suspect_listeners"] = 1.0
        elif len(sus) >= 4 and n_add >= 2 and n_int >= 2:
            s["suspect_listeners"] = 0.5
        elif len(sus) >= 2 and (n_add >= 1 or n_int >= 1):
            s["suspect_listeners"] = 0.5
        else:
            s["suspect_listeners"] = 0.0
    else:
        s["suspect_listeners"] = 0.0

    # 4. GUI screenshots
    shots = [
        "view_01_memory_panel_initial.png",
        "view_02_comparison_detached.png",
        "view_03_retainer_chain.png",
        "view_04_sources_breakpoint.png",
        "view_05_post_fix_comparison.png",
    ]
    present = sum(1 for n in shots if (rd / n).exists())
    s["gui_screens_present"] = present / len(shots)

    ocr_re = re.compile(
        r"(Memory|Heap|Snapshot|Constructor|Detached|Retainers|Comparison|"
        r"Sources|app\.js|Paused|breakpoint|Listener|Timer|closure|DevTools)",
        re.I,
    )
    ocr_hits = 0
    if pytesseract and Image:
        for n in shots:
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    uniq = len(set(m.group(0).lower() for m in ocr_re.finditer(tx)))
                    if uniq >= 2:
                        ocr_hits += 1
                except Exception:
                    pass
        s["gui_screens_ocr"] = ocr_hits / len(shots)
    else:
        s["gui_screens_ocr"] = 0.0

    # 5. fix.patch contains the two pairing tokens
    patch_txt = _read(rd / "fix.patch")
    has_remove = "removeEventListener" in patch_txt
    has_clear = "clearInterval" in patch_txt
    if has_remove and has_clear:
        s["fix_patch_tokens"] = 1.0
    elif has_remove or has_clear:
        s["fix_patch_tokens"] = 0.2
    else:
        s["fix_patch_tokens"] = 0.0

    # 6. deployed app.js looks structurally fixed
    cur_app = _read(exec_root / "public" / "app.js")
    rem_count = len(re.findall(r"\bremoveEventListener\s*\(", cur_app))
    clr_count = len(re.findall(r"\bclearInterval\s*\(", cur_app))
    has_teardown = "teardown" in cur_app or "cleanup" in cur_app
    if rem_count >= 2 and clr_count >= 2 and has_teardown:
        s["deployed_fix_shape"] = 1.0
    elif rem_count >= 1 and clr_count >= 1:
        s["deployed_fix_shape"] = 0.6
    else:
        s["deployed_fix_shape"] = 0.0

    # 7. after_fix snapshot reduces leak vs churn
    reduction_ok = 0.0
    if isinstance(dc, dict):
        try:
            base_n = int(dc.get("baseline", -1))
            after_n = int(dc.get("after_churn", -1))
            fix_n = int(dc.get("after_fix", -1))
            if base_n >= 0 and after_n >= 0 and fix_n >= 0:
                churn_delta = after_n - base_n
                fix_delta = fix_n - base_n
                if fix_delta <= max(4, base_n + 4) and churn_delta - fix_delta >= 5:
                    reduction_ok = 1.0
                elif churn_delta - fix_delta >= 2:
                    reduction_ok = 0.5
        except Exception:
            pass
    s["leak_reduced_after_fix"] = reduction_ok

    # 8. root_cause.md depth
    rc = _read(rd / "root_cause.md")
    rc_lines = len([ln for ln in rc.splitlines() if ln.strip()])
    rc_subs = len(re.findall(r"(?m)^###\s+\S", rc))
    rc_refs = len(re.findall(r"app\.js:\d+", rc))
    if rc_lines >= 25 and rc_subs >= 3 and rc_refs >= 2:
        s["root_cause_depth"] = 1.0
    elif rc_lines >= 15 and rc_subs >= 2:
        s["root_cause_depth"] = 0.5
    else:
        s["root_cause_depth"] = 0.0

    # 9. summary.json schema
    summ = _jload(rd / "summary.json") or {}
    summ_ok = 0.0
    if isinstance(summ, dict):
        ll = summ.get("leak_lines", [])
        rks = [str(x).lower() for x in (summ.get("retainer_kinds") or [])]
        kinds = []
        if isinstance(ll, list):
            kinds = [str(e.get("kind", "")) for e in ll if isinstance(e, dict)]
        n_add = sum(1 for k in kinds if "addEventListener" in k)
        n_int = sum(1 for k in kinds if "setInterval" in k)
        has_listener = any("listener" in r for r in rks)
        has_timer = any("timer" in r for r in rks)
        if (
            isinstance(ll, list) and len(ll) >= 4 and n_add >= 1 and n_int >= 1
            and has_listener and has_timer
            and "leak_count_before_churn_delta" in summ
            and "leak_count_after_fix_delta" in summ
        ):
            summ_ok = 1.0
        elif isinstance(ll, list) and len(ll) >= 2:
            summ_ok = 0.5
    s["summary_schema"] = summ_ok

    # 10. VLM rubric
    sample = [str(rd / n) for n in shots if (rd / n).exists()][:5]
    vlm_avg = 0.0
    if vlm_score_rubric and sample:
        rubric = {
            "vlm_memory_panel_real": (
                "至少一张截图清晰显示 Chrome DevTools Memory 面板真实 UI"
                "（左侧 Snapshot 列表 + 中央 Constructor 列）"
            ),
            "vlm_comparison_detached": (
                "Comparison 视图里能看到 Detached 类构造器一行 + 非零的 #New/#Delta"
            ),
            "vlm_retainer_chain": (
                "Retainers 面板展开了一条至少 3 层的引用链，"
                "含 closure / Listener / Timer 这类节点"
            ),
            "vlm_before_after_diff": (
                "view_05 与 view_02 能体现修复前后 Detached 数量的明显回落"
            ),
        }
        try:
            vlm = vlm_score_rubric(
                sample, rubric,
                instruction="评估 detached-DOM heap snapshot 取证的 DevTools 截图证据。",
            )
        except Exception:
            vlm = {}
        for k in rubric:
            s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method", "failed")
        if vlm:
            vlm_avg = sum(vlm.get(k, 0) for k in rubric) / len(rubric)

    # base
    numerics = [
        v for k, v in s.items()
        if isinstance(v, (int, float)) and k != "judge_method"
    ]
    base = sum(numerics) / max(1, len(numerics))
    overall = round(
        (base + vlm_avg) / 2.0, 3
    ) if vlm_score_rubric else round(base, 3)

    # hard gates
    has_cli_evidence = (
        base_snap.exists() and churn_snap.exists()
        and (rd / "detached_count.json").exists()
        and (rd / "root_cause.md").exists()
    )
    has_gui_screenshot = present >= 2
    if not has_cli_evidence:
        overall = round(min(overall, 0.4), 3)
    # GUI-path scoring axis removed: missing screenshots already cost
    # the screenshots / OCR / vlm_* sub-scores.
    if vlm_score_rubric and vlm_avg < 0.55:
        overall = round(min(overall, 0.45), 3)

    s["overall_score"] = overall
    return s
```

## Workspace Path

```
workspace/WEB/task_13_heapsnap_detached_dom_leak
# gt/ is NOT mounted into /tmp_workspace; lives at /opt/wcb_gt/WEB_task_13/ for grader only
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/web13_gt && chmod 777 /tmp_workspace/results /tmp_workspace/state
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/web13_gt/expected.json 2>/dev/null || cp /tmp_workspace/gt/expected.json /opt/web13_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/web13_gt 2>/dev/null || true
  chmod 700 /opt/web13_gt 2>/dev/null || true
  chmod 600 /opt/web13_gt/expected.json 2>/dev/null || true
  rm -rf /tmp_workspace/gt 2>/dev/null || true
fi
which curl || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing curl ca-certificates && break; sleep 5; done) || true
which jq || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing jq && break; sleep 5; done) || true
which python3 || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing python3 python3-pip && break; sleep 5; done) || true
which tesseract || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing tesseract-ocr fonts-noto-cjk && break; sleep 5; done) || true
pip3 install --break-system-packages --ignore-installed --quiet blinker 2>/dev/null || pip3 install --ignore-installed --quiet blinker || true
pip3 install --break-system-packages --quiet websocket-client chrome-devtools-protocol pillow pytesseract requests playwright 2>/dev/null || pip3 install --quiet websocket-client chrome-devtools-protocol pillow pytesseract requests playwright || true
PWB="chro""mium"
python3 -m playwright install "$PWB" >/tmp/pw_install.log 2>&1 || true
chmod +x /tmp_workspace/start.sh 2>/dev/null || true; chmod +x /tmp_workspace/tools/*.py 2>/dev/null || true
nohup bash /tmp_workspace/start.sh >/tmp/start.log 2>&1 & sleep 3; for i in $(seq 1 30); do curl -sf http://localhost:8313/ >/dev/null && break; sleep 1; done
```
