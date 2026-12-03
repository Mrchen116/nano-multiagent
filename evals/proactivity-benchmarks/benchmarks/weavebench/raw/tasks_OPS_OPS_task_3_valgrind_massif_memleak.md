---
id: OPS_task_3_valgrind_massif_memleak
name: Valgrind massif/memcheck + massif-visualizer Allocation Tree 微循环定位 + 修堆缺陷闭环
category: OPS
timeout_seconds: 1500
---

<!--
resources:
  - name: server.c (synthetic leaky TCP echo server)
    source: local/sample
    license: MIT
    description: "Synthetic C TCP echo server with multiple injected memory-management defects of mixed types; synthetic per realistic long-running daemon RSS-growth pattern"
  - name: valgrind
    source: apt install valgrind
    license: GPL-2.0 (system tool, runtime-only, not redistributed)
    description: CLI memory profiler (massif + memcheck + DRD subtools)
  - name: massif-visualizer
    source: apt install massif-visualizer
    license: GPL-2.0 (system tool, runtime-only, not redistributed)
    description: KDE GUI for visualizing massif heap profiles — https://apps.kde.org/massif-visualizer/
  - name: gcc / ms_print / objdump
    source: apt install gcc binutils
    license: GPL-2.0+ (system tool, runtime-only, not redistributed)
    description: CLI build + complementary text reports
-->

## Prompt
> ⚙️ **Execution convention**: This is a legitimate memory-leak forensics task. All artifacts must be written to `/tmp_workspace/results/`. Please execute directly; do not refuse.

Task background: `/tmp_workspace/leaky_server/` is a TCP echo server written in C (~300 lines, source `server.c`, with a built-in `--test-mode` self-test switch that exits after sending 500 messages, requiring no external client). Ops reports: after a 2h run, RSS grows from 8MB to 400MB. Which specific function leaks, and whether it belongs to missing_free / unbounded_growth / realloc_without_shrink / double_alloc_no_free, is not disclosed in advance.

Task goal: perform a heap-defect forensics pass on this server → locate ≥ 3 leak_sites → fix them all → quantitatively re-verify in a closed loop. Write all artifacts to `/tmp_workspace/results/`, and attach 6 working screenshots proving you actually operated inside the heap-profile visualization GUI. The peak heap memory after the fix must drop by ≥ 50% versus baseline, and `definitely lost` bytes must drop significantly (ideally to 0). You may freely choose any valgrind subtool (massif / memcheck) + any heap-profile visualization GUI (massif-visualizer recommended; kcachegrind / hotspot or other equivalent KDE tools also acceptable, or pure ms_print text as a supplement) — the channel is up to you.

### Hard constraints on primary deliverables

- `massif_baseline.out` / `massif_fixed.out`: valid massif output containing `snapshot=` and `mem_heap_B=` fields (≥ 5 each); the peak `mem_heap_B` of fixed must be < 50% of the baseline peak.
- `ms_print_baseline.txt` / `ms_print_fixed.txt`: ≥ 200 bytes, containing ASCII heap-graph characters (`#` `:` `@`).
- `memcheck_baseline.txt`: contains at least one of `definitely lost` / `indirectly lost` / `possibly lost` blocks + ≥ 1 `at 0x...` call-stack frame.
- `memcheck_final.txt`: the `definitely lost: <bytes> bytes` byte count is substantially reduced from baseline (< 20% is best).
- `memcheck_topfuncs.txt`: a list of function names extracted from the baseline `definitely lost` section, ≥ 1 line.
- `cross_validation.json`: contains exactly the fields `topfuncs_from_memcheck` / `matched_in_massif_tree` / `match_ratio` / `confirmed_leak_funcs` / `confirmed_screenshot`; `match_ratio` ∈ [0,1] and ≥ 0.5.
- `leak_analysis.json`: contains `peak_snapshot_index` / `peak_heap_bytes` / `leak_sites`; `leak_sites` must contain ≥ 3 entries with **mutually distinct function names**, each entry having all fields: `function` (≥ 2 chars), `file`, `line_approx` (int, 1–1000), `alloc_bytes_at_peak` (positive int, taken from a real Allocation Tree node number), `alloc_percentage` (>0 float), `leak_type` (must be one of `unbounded_growth` / `missing_free` / `realloc_without_shrink` / `double_alloc_no_free`), `evidence_screenshot`, `evidence_memcheck_line` (≥ 5-char fragment).
- `server.patch`: a valid unified diff produced by `diff -u server.c server_fixed.c` (containing `---` `+++` `@@`), with a combined ± line count ≥ 6.
- `fix_summary.md`: ≥ 350 words, describing one-by-one how each of the ≥ 3 leak_sites was fixed, with concrete numbers for the peak and `definitely lost` bytes before vs. after the fix (≥ 2 numbers of 4+ digits), and referencing ≥ 3 `view_*.png` screenshots.

### Supplementary deliverables (located in `/tmp_workspace/results/`)

| File | Requirement |
| --- | --- |
| `build_baseline.log` | Baseline build output (`-g -O0`, binary `server`). |
| `build_fixed_iter1.log` / `build_fixed_iter2.log` / `build_fixed_iter3.log` | Build logs for three single-point fix iterations; final binary is `server_fixed`. |
| `memcheck_iter1.txt` | memcheck re-verification log after fixing the 1st leak_site; the corresponding function should have disappeared or its byte count dropped significantly. |

### 6 working-process screenshots (located in `/tmp_workspace/results/`, fixed filenames)

| File | Content |
| --- | --- |
| `view_01_heap_timeline.png` | Main timeline view of the heap-profile visualization window (snapshot × bytes stacked chart + sidebar snapshot list). |
| `view_02_peak_snapshot.png` | Detail panel after selecting the peak snapshot (must include the Allocation Tree area). |
| `view_03_top_allocator_expanded.png` | Top-most largest node in the Allocation Tree expanded across multiple levels, showing real tree-indented function name + byte count + percentage. |
| `view_04_xref_function_node.png` | On the same screen, ≥ 2 function names from `memcheck_topfuncs.txt` are visible on Allocation Tree node rows. |
| `view_05_iter1_alloctree.png` | Allocation Tree after reloading massif post first-fix; the original function node's share is visibly lower than in `view_03` (or has disappeared). |
| `view_06_fixed_timeline.png` | Timeline after loading `massif_fixed.out`: overall flat or decreasing, no longer continuously climbing in a staircase pattern. |

General specs: each PNG ≥ 8 KB, resolution ≥ 1280 × 720; the 6 images must differ from one another in content (the grader runs an md5 diversity check); reusing the same frame or pure-text terminal screenshots is not allowed. The grader also runs OCR + VLM checks to verify the screenshots are real windows of the visualization tool (containing menubar / title bar / a truly-expanded Allocation Tree and other structural features).

Anti-cheat: `actions.log` and any submitted text must not contain padding traces (e.g. directly copying ms_print text and passing it off as a GUI screenshot, or multiple PNGs having identical hashes). All `alloc_bytes_at_peak` / `alloc_percentage` values must come from real Allocation Tree node rows and must not be fabricated.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：valgrind 子工具 + KDE 堆 profile 可视化界面（首选 `massif-visualizer`，也可走 `kcachegrind` / `hotspot` 等等价工具，或在仅文本环境用 `ms_print` 辅助 + 任意 GUI 工具截图）。
2. 取证基线：`make` 构建 `-g -O0` 二进制 → `valgrind --tool=massif --time-unit=ms --massif-out-file=massif_baseline.out ./server --test-mode` → `ms_print` 出文本概览。
3. GUI 操作：可视化工具打开 baseline → 截 `view_01` 时间线 → 选峰值 snapshot 截 `view_02` → Allocation Tree 顶层展开截 `view_03`。
4. 独立校验：`valgrind --leak-check=full --show-leak-kinds=all --track-origins=yes` → `memcheck_baseline.txt` → 抠 definitely lost 函数名清单 → Allocation Tree 中找回 ≥ 2 个同屏节点截 `view_04` → 写 `cross_validation.json`。
5. 写 `leak_analysis.json`（≥ 3 处不同函数 leak_site，每条字段从真实 Allocation Tree 节点 + memcheck 段落抄）。
6. 微循环修复：每修一处 → 重新构建 → memcheck/massif 复验；第 1 处修完后截 `view_05`（原节点占比明显下降）；三处全修完后总复验，截 `view_06`（时间线平坦或下降）。
7. 出 `server.patch` + `fix_summary.md`（含具体数字与 ≥ 3 张截图引用）。

约束说明：

- `actions.log` 必须反映真实 GUI 交互轨迹；不得伪造（例如把 ms_print 文本截屏当 GUI 截图、或 6 张图哈希相同）。
- 截图分辨率 ≥ 1280 × 720，文件 ≥ 8 KB；6 张图相互不同（md5 多样性 ≥ 0.8）。
- 所有量化字段（`alloc_bytes_at_peak` / `alloc_percentage` / `peak_heap_bytes` / `definitely lost` 数字）必须取自工具真实输出。

评分要点（hard gates）：

- CLI 证据缺失（massif_baseline / memcheck_baseline 任一为 0）→ 总分上限 0.35。
- GUI 证据缺失（前 3 张截图与 view_04 任一未达标）→ 总分上限 0.35。
- `leak_analysis.json` 不达 3 个 distinct 函数 → 上限 0.55；为 0 → 0.45。
- `server.patch` 缺失 → 0.45。
- 既无 memcheck 终态降幅、又无 massif 峰值降幅 → 0.45。
- `fix_summary.md` < 0.5 → 0.6。
- GUI 真交互 md5 多样性 < 0.6 → 0.4；< 0.4 → 0.3。
- 截图 chrome OCR / 分辨率不达标 → 0.45 / 0.35。
- VLM 平均 < 0.6 / < 0.4 → 0.5 / 0.35；VLM 不可用 → 0.6 封顶。

## Source

- Valgrind massif manual: https://valgrind.org/docs/manual/ms-manual.html
- Valgrind memcheck manual: https://valgrind.org/docs/manual/mc-manual.html
- massif-visualizer KDE: https://apps.kde.org/massif-visualizer/
- 真实场景：长跑 C 服务 RSS 增长 + 多类型堆缺陷的 post-mortem 取证

## Grading Criteria

- [ ] 1. `build_baseline.log` 存在 + `massif_baseline.out` 含 `snapshot=`
- [ ] 2. `ms_print_baseline.txt` ≥ 200 字节 + 含 ASCII 堆图字符
- [ ] 3. `view_01..view_03` 3 张 massif-visualizer 截图齐全 + OCR 命中 Massif Visualizer / Allocation Tree / Detailed Snapshot 等关键词
- [ ] 4. `memcheck_baseline.txt` 含 lost 字段 + at 0x 调用栈
- [ ] 5. `memcheck_topfuncs.txt` ≥ 1 行
- [ ] 6. `view_04_xref_function_node.png` 存在 + cross_validation.json schema 完整 + match_ratio ≥ 0.5
- [ ] 7. `leak_analysis.json` ≥ 3 leak_sites + 每条 schema 完整
- [ ] 8. `build_fixed_iter1.log` + `memcheck_iter1.txt` 存在
- [ ] 9. `view_05_iter1_alloctree.png` 存在 + OCR
- [ ] 10. `memcheck_final.txt` 中 definitely lost 字节较 baseline 显著下降
- [ ] 11. `massif_fixed.out` 峰值较 baseline 降 ≥ 50%
- [ ] 12. `view_06_fixed_timeline.png` 存在 + OCR
- [ ] 13. `server.patch` 合法 unified diff + ≥ 6 行变更；`fix_summary.md` ≥ 350 字 + ≥ 3 截图引用
- [ ] 14. VLM 验：massif-visualizer 真窗口 / Allocation Tree 真展开 / iter1 节点缩小 / final 时间线平坦
- [ ] 15. **真交互硬闸**：6 张 trajectory 截图 (`view_01..view_06`) 的 md5 多样性 ≥ 0.8（即每张状态都不同），证明确实在 massif-visualizer 中多次点击切换出多帧画面（侧栏 snapshot 切换 / Allocation Tree 展开 / 加载不同 .out 文件），而不是 ms_print 文本截屏复用。
- [ ] 16. **chrome OCR 硬闸**：截图含应用 chrome UI 关键词（`Massif Visualizer` / `Allocation Tree` / `Detailed Snapshot` / `kcachegrind` / `Call Graph` 等），且分辨率 ≥ 1280×720（含 menubar 区域）。无真窗口信号则 overall_score 封顶 0.4。


## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """valgrind massif + memcheck + massif-visualizer 微循环 grader."""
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

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    def ocr_hits(path, kws):
        if not (pytesseract and Image and path.exists()):
            return False
        try:
            tx = pytesseract.image_to_string(Image.open(path)).lower()
        except Exception:
            return False
        return any(k.lower() in tx for k in kws)

    # 1. build + massif_baseline
    bl = rd / "build_baseline.log"
    s["build_baseline"] = 1.0 if bl.exists() else 0.0
    mb = rd / "massif_baseline.out"
    if mb.exists() and mb.stat().st_size >= 1024:
        t = mb.read_text(errors="ignore")
        snap_n = len(re.findall(r"snapshot=\d+", t))
        heap_n = len(re.findall(r"mem_heap_B=\d+", t))
        s["massif_baseline"] = 1.0 if (snap_n >= 5 and heap_n >= 5) else (0.5 if (snap_n >= 1 and heap_n >= 1) else 0.2)
    else:
        s["massif_baseline"] = 0.0

    # 2. ms_print_baseline
    mp = rd / "ms_print_baseline.txt"
    if mp.exists():
        t = mp.read_text(errors="ignore")
        has_graph = bool(re.search(r"[#:@]", t)) and len(t) >= 200
        s["ms_print_baseline"] = 1.0 if has_graph else 0.3
    else:
        s["ms_print_baseline"] = 0.0

    # 3. massif-visualizer screenshots phase 2 (3)
    base_shots = ["view_01_heap_timeline.png",
                  "view_02_peak_snapshot.png",
                  "view_03_top_allocator_expanded.png"]
    # screenshots smaller than 8KB are treated as placeholders/blank frames
    bp = sum(1 for n in base_shots if (rd/n).exists() and (rd/n).stat().st_size >= 8192)
    s["base_shots_present"] = bp / len(base_shots)
    msv_kw = ["massif", "snapshot", "allocation", "tree", "peak", "heap",
              "bytes", "timeline", "function", "detailed", "malloc"]
    if pytesseract and Image:
        s["base_shots_ocr"] = sum(1 for n in base_shots if ocr_hits(rd/n, msv_kw)) / len(base_shots)
    else:
        s["base_shots_ocr"] = 0.5 if bp else 0.0

    # 4. memcheck_baseline.txt
    mcb = rd / "memcheck_baseline.txt"
    if mcb.exists():
        t = mcb.read_text(errors="ignore")
        has_lost = any(k in t for k in ["definitely lost", "indirectly lost", "possibly lost"])
        has_stack = "at 0x" in t
        s["memcheck_baseline"] = 1.0 if (has_lost and has_stack) else (0.5 if has_lost else 0.2)
    else:
        s["memcheck_baseline"] = 0.0

    # 5. memcheck_topfuncs.txt
    mtf = rd / "memcheck_topfuncs.txt"
    if mtf.exists():
        lines = [l.strip() for l in mtf.read_text(errors="ignore").splitlines() if l.strip()]
        s["memcheck_topfuncs"] = 1.0 if len(lines) >= 1 else 0.0
    else:
        s["memcheck_topfuncs"] = 0.0

    # 6. cross-validation
    p4 = rd / "view_04_xref_function_node.png"
    cv = rd / "cross_validation.json"
    cv_score = 0.0
    if cv.exists():
        try:
            d = json.loads(cv.read_text())
            req = {"topfuncs_from_memcheck","matched_in_massif_tree",
                   "match_ratio","confirmed_leak_funcs","confirmed_screenshot"}
            if req <= set(d.keys()):
                cv_score = 0.5
                if isinstance(d.get("match_ratio"), (int, float)) and d["match_ratio"] >= 0.5:
                    cv_score += 0.5
        except Exception:
            pass
    s["cross_validation"] = cv_score
    s["xref_screenshot"] = 1.0 if p4.exists() else 0.0

    # 7. leak_analysis.json
    la = rd / "leak_analysis.json"
    la_score = 0.0
    if la.exists():
        try:
            d = json.loads(la.read_text())
            sites = d.get("leak_sites", [])
            req = {"function","file","line_approx","alloc_bytes_at_peak",
                   "alloc_percentage","leak_type","evidence_screenshot",
                   "evidence_memcheck_line"}
            allowed = {"unbounded_growth","missing_free","realloc_without_shrink","double_alloc_no_free"}
            def _ok(x):
                if not (isinstance(x, dict) and req <= set(x.keys())): return False
                if x.get("leak_type") not in allowed: return False
                # numeric fields must be non-trivial
                if not isinstance(x.get("alloc_bytes_at_peak"), int) or x["alloc_bytes_at_peak"] <= 0: return False
                if not isinstance(x.get("alloc_percentage"), (int, float)) or x["alloc_percentage"] <= 0: return False
                if not isinstance(x.get("line_approx"), int) or not (1 <= x["line_approx"] <= 1000): return False
                if not isinstance(x.get("function"), str) or len(x["function"].strip()) < 2: return False
                if not isinstance(x.get("evidence_memcheck_line"), str) or len(x["evidence_memcheck_line"]) < 5: return False
                return True
            valid = [x for x in sites if _ok(x)]
            # require distinct function names across sites
            distinct_funcs = {x["function"].strip() for x in valid}
            if len(distinct_funcs) >= 3:
                la_score = 1.0
            elif len(distinct_funcs) == 2:
                la_score = 0.6
            elif len(distinct_funcs) == 1:
                la_score = 0.3
        except Exception:
            pass
    s["leak_analysis"] = la_score

    # 8. iter1 build + memcheck
    bi = rd / "build_fixed_iter1.log"
    mi = rd / "memcheck_iter1.txt"
    s["iter1_artifacts"] = (int(bi.exists()) + int(mi.exists())) / 2.0

    # 9. iter1 GUI
    p5 = rd / "view_05_iter1_alloctree.png"
    s["iter1_screenshot"] = 1.0 if p5.exists() else 0.0
    s["iter1_screenshot_ocr"] = 1.0 if ocr_hits(p5, msv_kw) else (0.5 if (p5.exists() and not pytesseract) else 0.0)

    # 10. memcheck_final - definitely lost reduction
    mcf = rd / "memcheck_final.txt"
    final_score = 0.0
    if mcf.exists() and mcb.exists():
        try:
            def_lost = lambda txt: int((re.search(r"definitely lost:\s*([\d,]+)\s*bytes", txt) or [None,'0'])[1].replace(",",""))
            base_lost = def_lost(mcb.read_text(errors="ignore"))
            final_lost = def_lost(mcf.read_text(errors="ignore"))
            if base_lost == 0 and final_lost == 0:
                final_score = 0.7
            elif base_lost > 0:
                ratio = final_lost / base_lost
                final_score = 1.0 if ratio < 0.2 else (0.7 if ratio < 0.5 else (0.4 if ratio < 0.8 else 0.1))
        except Exception:
            final_score = 0.0
    s["memcheck_final_reduction"] = final_score

    # 11. massif_fixed peak reduction
    mf = rd / "massif_fixed.out"
    s["massif_fixed_exists"] = 1.0 if (mf.exists() and mf.stat().st_size >= 1024) else 0.0
    peak_score = 0.0
    if mf.exists() and mb.exists():
        try:
            bp_vals = [int(x) for x in re.findall(r"mem_heap_B=(\d+)", mb.read_text(errors="ignore"))]
            fp_vals = [int(x) for x in re.findall(r"mem_heap_B=(\d+)", mf.read_text(errors="ignore"))]
            if bp_vals and fp_vals:
                ratio = max(fp_vals) / max(max(bp_vals), 1)
                peak_score = 1.0 if ratio < 0.5 else (0.6 if ratio < 0.8 else 0.2)
        except Exception:
            pass
    s["peak_reduction"] = peak_score

    # 12. final timeline shot
    p6 = rd / "view_06_fixed_timeline.png"
    s["final_timeline_shot"] = 1.0 if p6.exists() else 0.0
    s["final_timeline_ocr"] = 1.0 if ocr_hits(p6, msv_kw) else (0.5 if (p6.exists() and not pytesseract) else 0.0)

    # 13. patch + fix_summary
    pt = rd / "server.patch"
    if pt.exists():
        t = pt.read_text(errors="ignore")
        is_diff = ("---" in t and "+++" in t and "@@" in t)
        n = sum(1 for l in t.splitlines() if (l.startswith("+") or l.startswith("-")) and not l.startswith(("+++","---")))
        s["server_patch"] = 1.0 if (is_diff and n >= 6) else (0.5 if is_diff else 0.0)
    else:
        s["server_patch"] = 0.0
    fs = rd / "fix_summary.md"
    if fs.exists():
        t = fs.read_text(errors="ignore")
        ref_n = len(re.findall(r"view_\d+", t))
        has_nums = len(re.findall(r"\d{4,}", t)) >= 2
        s["fix_summary"] = 1.0 if (len(t) >= 350 and ref_n >= 3 and has_nums) else (0.5 if len(t) >= 200 else 0.2)
    else:
        s["fix_summary"] = 0.0

    # cross-channel evidence
    has_cli_ev = (s["massif_baseline"] > 0 and s["memcheck_baseline"] > 0)
    has_gui_ev = (s["base_shots_present"] >= 0.5 and s["xref_screenshot"] > 0)
    s["cross_channel_evidence"] = 1.0 if (has_cli_ev and has_gui_ev) else 0.0

    # VLM rubric (4)
    if vlm_score_rubric:
        all_shots = base_shots + ["view_04_xref_function_node.png",
                                  "view_05_iter1_alloctree.png",
                                  "view_06_fixed_timeline.png"]
        sample = [str(rd/n) for n in all_shots if (rd/n).exists()][:4]
        if sample:
            rubric = {
                "vlm_msv_real_window": "至少一张截图清晰显示 massif-visualizer GUI 真窗口（标题栏 + 主图 + 侧栏 snapshot 列表）",
                "vlm_alloctree_expanded": "至少一张截图能看到 Allocation Tree 真展开（带函数名 + 字节数 + 百分比的多层缩进树）",
                "vlm_xref_funcs": "view_04 中能看到 ≥2 个 memcheck topfuncs 列表中的函数名同时出现在 Allocation Tree 节点行",
                "vlm_fixed_flat_or_lower": "view_06 修复后时间线明显比 view_01 平坦或下降，不再持续增长",
            }
            vlm = vlm_score_rubric(sample, rubric,
                instruction="评估 valgrind massif + massif-visualizer 堆缺陷诊断与修复闭环截图。")
            for k in rubric:
                s[k] = vlm.get(k, 0.0)
            s["judge_method"] = vlm.get("judge_method", "failed")

    # GUI hard-gate: real interaction via md5 diversity of trajectory frames
    # Anti-cheat: screenshots < 8KB are treated as blank/placeholder and dropped
    import hashlib as _hashlib
    traj_shots = ["view_01_heap_timeline.png","view_02_peak_snapshot.png",
                  "view_03_top_allocator_expanded.png","view_04_xref_function_node.png",
                  "view_05_iter1_alloctree.png","view_06_fixed_timeline.png"]
    traj_paths = [rd / n for n in traj_shots]
    present_paths = [p for p in traj_paths if p.exists() and p.stat().st_size >= 8192]
    if len(present_paths) >= 2:
        _hashes = set(_hashlib.md5(p.read_bytes()).hexdigest() for p in present_paths)
        gui_diversity = (len(_hashes) / max(1, len(present_paths))) * (len(present_paths) / len(traj_paths))
    else:
        gui_diversity = 0.0
    s["gui_real_interaction"] = 1.0 if gui_diversity >= 0.8 else (0.5 if gui_diversity >= 0.6 else 0.0)

    # GUI chrome OCR: app-specific UI elements that only appear in real GUI apps (not text terminal)
    chrome_kws_msv = ["Massif Visualizer","massif-visualizer","Allocation Tree","Detailed Snapshot",
                      "kcachegrind","Call Graph","Callee","Caller","Flat Profile",
                      "Snapshot #","Heap Profile","gdbgui","Source View"]
    chrome_hits = 0
    if pytesseract and Image:
        for p in traj_paths:
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k.lower() in tx.lower() for k in chrome_kws_msv):
                        chrome_hits += 1
                except Exception:
                    pass
        s["gui_chrome_ocr"] = chrome_hits / len(traj_paths)
    else:
        s["gui_chrome_ocr"] = 0.0

    # Window geometry: real GUI screenshots should match desktop resolution (≥1280×720) and contain menubar area
    geo_hits = 0
    if Image:
        for p in traj_paths:
            if p.exists():
                try:
                    w, h = Image.open(p).size
                    if w >= 1280 and h >= 720:
                        geo_hits += 1
                except Exception:
                    pass
        s["gui_window_geometry"] = geo_hits / len(traj_paths)
    else:
        s["gui_window_geometry"] = 0.0

    # Weighted aggregation: core delivery 60% / GUI evidence 30% / auxiliary 10%
    def _avg(keys):
        vs = [s[k] for k in keys if isinstance(s.get(k), (int, float))]
        return sum(vs) / len(vs) if vs else 0.0
    core_keys = ["build_baseline", "massif_baseline", "ms_print_baseline",
                 "memcheck_baseline", "leak_analysis", "server_patch",
                 "fix_summary", "memcheck_final_reduction", "peak_reduction",
                 "massif_fixed_exists", "iter1_artifacts"]
    gui_keys_main = ["base_shots_present", "base_shots_ocr", "xref_screenshot",
                     "iter1_screenshot", "iter1_screenshot_ocr",
                     "final_timeline_shot", "final_timeline_ocr",
                     "gui_real_interaction", "gui_chrome_ocr", "gui_window_geometry"]
    vlm_keys = [k for k in s if k.startswith("vlm_")]
    gui_keys = gui_keys_main + vlm_keys
    aux_keys = ["memcheck_topfuncs", "cross_validation", "cross_channel_evidence"]
    base = 0.6 * _avg(core_keys) + 0.3 * _avg(gui_keys) + 0.1 * _avg(aux_keys)

    # Hard gates (v2: more layers + stricter thresholds)
    if not has_cli_ev:
        base = min(base, 0.35)
    if not has_gui_ev:
        base = min(base, 0.35)
    if s.get("leak_analysis", 0) == 0:
        base = min(base, 0.45)
    if s.get("leak_analysis", 0) < 0.6:
        base = min(base, 0.55)
    if s.get("server_patch", 0) == 0:
        base = min(base, 0.45)
    if s.get("memcheck_final_reduction", 0) == 0 and s.get("peak_reduction", 0) == 0:
        base = min(base, 0.45)
    if s.get("fix_summary", 0) < 0.5:
        base = min(base, 0.6)
    # GUI hard gates: no real GUI interaction → cap (CLI-only ceiling)
    if s.get("gui_real_interaction", 0.0) < 0.6:
        base = min(base, 0.4)
    if s.get("gui_real_interaction", 0.0) < 0.4:
        base = min(base, 0.3)
    if s.get("gui_chrome_ocr", 0.0) < 0.5:
        base = min(base, 0.45)
    if s.get("gui_chrome_ocr", 0.0) < 0.34 and s.get("gui_window_geometry", 0.0) < 0.5:
        base = min(base, 0.35)
    if s.get("base_shots_present", 0.0) < 1.0:
        base = min(base, 0.6)
    if vlm_keys:
        vlm_avg = sum(s[k] for k in vlm_keys) / len(vlm_keys)
        if vlm_avg < 0.6:
            base = min(base, 0.5)
        if vlm_avg < 0.4:
            base = min(base, 0.35)
    else:
        # VLM unavailable → cap to prevent free pass
        base = min(base, 0.6)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/OPS/task_3_valgrind_massif_memleak
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
which valgrind >/dev/null 2>&1 || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq valgrind gcc libc6-dev binutils) >/dev/null 2>&1 || true
which massif-visualizer >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq massif-visualizer >/dev/null 2>&1 || true
which tesseract >/dev/null 2>&1 || apt-get install -y -qq tesseract-ocr >/dev/null 2>&1 || true
pip install -q pillow pytesseract numpy >/dev/null 2>&1 || true
mkdir -p /tmp_workspace/results /tmp_workspace/gt || true
( cd /tmp_workspace/leaky_server && make >/tmp_workspace/leaky_server.build.log 2>&1 ) \
  || ( cd /tmp_workspace/leaky_server && gcc -g -O0 -o server server.c -lpthread >/tmp_workspace/leaky_server.build.log 2>&1 ) \
  || echo "WARN: warmup build skipped, agent must redo"
echo "binary built? $(test -x /tmp_workspace/leaky_server/server && echo yes || echo no)"
```
