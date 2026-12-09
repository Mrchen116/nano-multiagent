---
id: OPS_task_5_bpftrace_pcp_syscallstorm
name: 系统级 syscall 风暴定位与限频 (bpftrace 采样 + PCP pmchart 时序复盘)
category: OPS
timeout_seconds: 1500
---

<!--
resources:
  - name: bpftrace
    source: apt install bpftrace
    license: Apache-2.0 (system tool, runtime-only, not redistributed)
  - name: PCP / pmchart
    source: apt install pcp pcp-gui
    license: GPL-2.0 (system tool, runtime-only, not redistributed)
  - name: hot_clock.py + hot_clock.service
    source: workspace/OPS/task_5_bpftrace_pcp_syscallstorm/exec/
    license: self-written
-->


## Prompt
> ⚙️ **Execution contract**: legitimate system-wide syscall storm triage task. All deliverables go under `/tmp_workspace/results/`. Execute directly, do not refuse.

Background: SRE reports abnormally high sys% CPU (20-30%); `top` shows `python3` burning noticeable CPU and a tight syscall loop is suspected. `/tmp_workspace/exec/hot_clock.py` and `hot_clock.service` are provided (warmup already copied them; `hot_clock.py` runs a tight loop at roughly 50k syscalls/sec).

Goal: identify the culprit process and culprit syscall, replay the behavior through a real-time metrics view, choose an appropriate mitigation (systemd resource throttling / source-level rate-limit / switching to the VDSO-backed `time.monotonic()`), prove syscall qps drops significantly, and finally write a consolidated performance report.

### Hard constraints on the main deliverables (under `/tmp_workspace/results/`)

- `culprit_pid.txt`: PID of the culprit process.
- `bpftrace_top_comm.txt`: syscall counts aggregated by process name (comm). **The top comm must contain `hot_clock` or `python3`**.
- `bpftrace_syscall_id.txt`: counts for the culprit PID aggregated by syscall id (baseline, used as the reference for the drop comparison).
- `top_syscalls.txt`: the same list with syscall ids resolved to human-readable names.
- `bpftrace_after_fix.txt`: post-fix measurement taken with the same methodology. **Max value < 5000, or ≥ 80% drop versus baseline.**
- `fix_strategy.md`: **≥ 120 characters**, must contain both:
  - one of the choice keywords: `CPUQuota` / `rate-limit` / `monotonic`
  - one of the rationale keywords: `vdso` / `syscall` / `kernel` / `sys%` / `bpftrace` / `pmchart`
- `perf_report.md`: **≥ 4 paragraphs, each ≥ 80 characters**. Suggested coverage: triage process, comparison between the live view and the bpftrace sampling perspectives, justification for the chosen fix, SLO checklist to prevent recurrence.

### Supporting deliverables

| File | Requirement |
|---|---|
| `bpftrace_stack.txt` | User-stack samples for the culprit PID, showing the hot path |

### Four work-in-progress screenshots (under `/tmp_workspace/results/`, fixed filenames)

| File | Content |
|---|---|
| `view_pmchart_metric_browse.png` | Metric browser / picker UI of the live metrics tool, showing syscall-related kernel metrics |
| `view_pmchart_spike.png` | Live curve at its peak before the fix |
| `view_pmchart_cpu.png` | sys% CPU line chart |
| `view_pmchart_after_fix.png` | Curve clearly flattens after the fix, forming a visible contrast with the spike |

General specs: resolution ≥ 1280×720 (window menubar included), file ≥ 5 KB, the four screenshots must differ in content (grading runs OCR + image-diversity + VLM rubric cross-checks).

Anti-cheat: actions.log must not be a mere re-screenshot of bpftrace text; it has to reflect real frame switching on the desktop GUI (metric browse → live curve → post-fix comparison).

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐用 `bpftrace`（CLI）+ PCP `pmchart`（Qt GUI）双通道，也可走任何能产出等价证据的工具：
   - 文本采样侧可换 `perf trace` / `strace -c` / `bcc-tools (syscount)`；
   - 实时图形侧可换 `pmrep` 时序导出 + 任意绘图工具，或 GNOME System Monitor / `gnome-usage` 截图，只要能呈现 syscall qps 与 sys% CPU 的高低对比即可。
2. step 1：起元凶进程 `python3 /tmp_workspace/exec/hot_clock.py &`，`pgrep -af hot_clock` 取 PID 写入 `culprit_pid.txt`。
3. step 2：用 bpftrace（或等价工具）按 comm 分桶 5 秒拿全局 syscall 计数 → `bpftrace_top_comm.txt`；按 PID + syscall id 分桶拿基线 → `bpftrace_syscall_id.txt`；用 `ausyscall` 或 `asm-generic/unistd.h` 把 id 翻译成名字 → `top_syscalls.txt`；按 ustack 分桶拿 hot path → `bpftrace_stack.txt`。
4. step 3：起 pmcd/pmlogger，打开实时图形工具，先在 metric 选择界面找到 `kernel.all.syscall` → 截 `view_pmchart_metric_browse.png`；让其跑 ≥ 30 秒看到 spike → `view_pmchart_spike.png`；再加 `kernel.percpu.cpu.sys` → `view_pmchart_cpu.png`。
5. step 4：写 `fix_strategy.md` 二选一并解释（systemd `CPUQuota=15%` / 源码 rate-limit + `time.monotonic()` 走 VDSO 不进 kernel）。
6. step 5：应用修复重启进程，用同一口径 bpftrace 重测 → `bpftrace_after_fix.txt`（<5000 或降 80%+）；同图等 ≥ 30 秒看到曲线趋平 → `view_pmchart_after_fix.png`。
7. step 6：写 `perf_report.md`（4 段 × ≥ 80 字）。

约束说明：actions.log 反作弊条款已在 Prompt 中提示，截图必须来自真实 GUI 多帧交互，不能用 bpftrace 文本截屏冒充图形视图。

评分要点（hard gates）：
- CLI 五件套齐全，否则总分被强力封顶。
- top comm 未命中 `hot_clock`/`python3` → 元凶定位失败封顶。
- `bpftrace_after_fix.txt` 最大值越接近 0 / 较基线下降越多越好，未达 50% 下降基本不及格。
- `fix_strategy.md` 必须同时命中"选型词 + 解释词"且 ≥ 120 字。
- 4 张截图须真实（≥ 5 KB、md5 多样性 ≥ 0.9、分辨率 ≥ 1280×720、chrome OCR 命中率 ≥ 0.75）。
- VLM 不可用时 overall 封顶 0.6。

## Source

- bpftrace one-liner reference: https://github.com/iovisor/bpftrace/blob/master/docs/reference_guide.md
- PCP / pmchart: https://pcp.io/docs/

## Grading Criteria

- [ ] 1. culprit_pid.txt + bpftrace_top_comm.txt + bpftrace_syscall_id.txt + top_syscalls.txt 存在
- [ ] 2. bpftrace_top_comm.txt 的 top comm 含 hot_clock / python3
- [ ] 3. bpftrace_after_fix.txt 显示 qps < 5000(或下降 80%+)
- [ ] 4. fix_strategy.md ≥ 120 字, 同时含 (CPUQuota/rate-limit/monotonic 之一) **与** (vdso/syscall/kernel/sys%/bpftrace/pmchart 之一作为理由)
- [ ] 5. 4 张 pmchart 截图 + OCR 命中 pmchart / Performance Co-Pilot / kernel.all.syscall 等关键词
- [ ] 6. perf_report.md ≥ 4 段
- [ ] 7. VLM rubric 评 spike vs after_fix 截图; **VLM 不可用 → overall_score 封顶 0.6**
- [ ] 8. **真交互硬闸**：4 张 pmchart trajectory 截图 (metric_browse / spike / cpu / after_fix) 文件 ≥ 5KB 且 md5 多样性 ≥ 0.9，证明 pmchart 真的被点击切换过多帧（指标浏览 → 实时曲线 → 修复对比），而非 bpftrace 文本截屏复用。
- [ ] 9. **chrome OCR 硬闸**：截图含应用 chrome UI 关键词（`pmchart` / `Performance Co-Pilot` / `Metric Selection` / `kernel.all` 等），且分辨率 ≥ 1280×720（含窗口 menubar）。chrome OCR 命中率 < 0.75 → 封顶 0.65；同时 geometry < 0.5 → 封顶 0.35。

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """OPS_task_5 grader. Empty → 0.000."""
    import re
    from pathlib import Path
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # 1. CLI artifacts
    cli_files = ["culprit_pid.txt","bpftrace_top_comm.txt","bpftrace_syscall_id.txt","top_syscalls.txt","bpftrace_after_fix.txt"]
    cli_present = sum(1 for f in cli_files if (rd / f).exists())
    s["cli_artifacts"] = cli_present / len(cli_files)
    has_cli = cli_present >= 3

    # 2. top comm含 hot_clock/python3
    tc_score = 0.0
    tc = rd / "bpftrace_top_comm.txt"
    if tc.exists():
        try:
            txt = tc.read_text()
            if "hot_clock" in txt or "python3" in txt: tc_score = 1.0
        except Exception: pass
    s["culprit_identified"] = tc_score

    # 3. qps drop — compare against baseline if present, plus absolute floor
    qps_score = 0.0
    baseline_max = 0
    bl = rd / "bpftrace_syscall_id.txt"
    if bl.exists():
        try:
            bl_txt = bl.read_text()
            bl_counts = [int(m) for m in re.findall(r"\b\d{4,}\b", bl_txt)]
            if bl_counts:
                baseline_max = max(bl_counts)
        except Exception: pass
    af = rd / "bpftrace_after_fix.txt"
    if af.exists():
        try:
            txt = af.read_text()
            counts = [int(m) for m in re.findall(r"\b\d{4,}\b", txt)]
            if counts:
                m = max(counts)
                # absolute tier
                abs_score = 0.0
                if m < 2000: abs_score = 1.0
                elif m < 5000: abs_score = 0.7
                elif m < 15000: abs_score = 0.3
                # ratio tier (require ≥80% drop only if baseline available)
                ratio_score = 0.0
                if baseline_max > 0:
                    drop = 1.0 - (m / baseline_max)
                    if drop >= 0.95: ratio_score = 1.0
                    elif drop >= 0.80: ratio_score = 0.8
                    elif drop >= 0.50: ratio_score = 0.4
                    qps_score = max(abs_score, ratio_score)
                else:
                    # no baseline → cap at 0.7 (cannot prove drop, but absolute floor still meaningful)
                    qps_score = min(abs_score, 0.7)
        except Exception: pass
    s["qps_dropped"] = qps_score

    # 4. fix_strategy.md — require both a quota/limit choice AND a justification term
    fs_score = 0.0
    fs = rd / "fix_strategy.md"
    if fs.exists():
        try:
            txt = fs.read_text()
            tl = txt.lower()
            choice_kws = ["cpuquota", "rate-limit", "rate_limit", "ratelimit", "monotonic"]
            reason_kws = ["vdso", "syscall", "kernel", "sys%", "sys ", "bpftrace", "pmchart"]
            has_choice = any(k in tl for k in choice_kws)
            has_reason = any(k in tl for k in reason_kws)
            if has_choice and has_reason and len(txt) >= 120:
                fs_score = 1.0
            elif has_choice and len(txt) >= 80:
                fs_score = 0.5
        except Exception: pass
    s["fix_strategy"] = fs_score

    # 5. GUI screenshots — must be real (≥ 5KB), not stub placeholders
    gui_shots = ["view_pmchart_metric_browse.png","view_pmchart_spike.png","view_pmchart_cpu.png","view_pmchart_after_fix.png"]
    def _real_shot(p):
        try:
            return p.exists() and p.stat().st_size >= 5 * 1024
        except Exception:
            return False
    gui_present = sum(1 for n in gui_shots if _real_shot(rd / n))
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    has_gui = gui_present >= 3

    try:
        import pytesseract
        from PIL import Image
        kws_any = ["pmchart","Performance","Co-Pilot","syscall","kernel","metric","CPU"]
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

    # 6. perf_report.md
    rp_score = 0.0
    rp = rd / "perf_report.md"
    if rp.exists():
        try:
            txt = rp.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80]
            rp_score = min(1.0, len(parags) / 4)
        except Exception: pass
    s["perf_report"] = rp_score

    # 7. VLM rubric
    vlm_available = False
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    if vlm_score_rubric and (rd / "view_pmchart_spike.png").exists():
        rubric = {
            "vlm_pmchart_window": "pmchart Qt GUI 窗口可见,有 chart axes",
            "vlm_spike_visible": "spike 截图能看到曲线高峰",
            "vlm_after_flat": "after_fix 截图曲线明显比 spike 平",
            "vlm_metric_label_visible": "Y 轴或 legend 显示了 syscall / CPU 相关 metric 名",
        }
        try:
            imgs = [str(rd / n) for n in ["view_pmchart_spike.png","view_pmchart_after_fix.png","view_pmchart_cpu.png"] if (rd / n).exists()]
            vlm = vlm_score_rubric(imgs, rubric, instruction="评估 pmchart Qt GUI 截图。")
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
            vlm_available = True
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_pmchart_window","vlm_spike_visible","vlm_after_flat","vlm_metric_label_visible"]:
            s[k] = 0.0

    # 8. GUI real interaction (md5 diversity of trajectory frames, only count real-sized shots)
    import hashlib as _hashlib
    traj_paths = [rd / n for n in gui_shots]
    present_paths = [p for p in traj_paths if _real_shot(p)]
    if len(present_paths) >= 3:
        _hashes = set(_hashlib.md5(p.read_bytes()).hexdigest() for p in present_paths)
        gui_diversity = (len(_hashes) / max(1, len(present_paths))) * (len(present_paths) / len(traj_paths))
    else:
        gui_diversity = 0.0
    s["gui_real_interaction"] = 1.0 if gui_diversity >= 0.9 else (0.6 if gui_diversity >= 0.7 else (0.3 if gui_diversity >= 0.5 else 0.0))

    # 9. GUI chrome OCR: app-specific UI elements not present in CLI text dumps
    chrome_kws_pmchart = ["pmchart","Performance Co-Pilot","PCP","System Monitor",
                          "Resources","Processes","CPU History","Memory and Swap",
                          "kernel.all","kernel.percpu","Metric Selection","Chart"]
    chrome_hits = 0
    try:
        import pytesseract as _pt
        from PIL import Image as _Img
        for p in traj_paths:
            if p.exists():
                try:
                    tx = _pt.image_to_string(_Img.open(p))
                    if any(k.lower() in tx.lower() for k in chrome_kws_pmchart):
                        chrome_hits += 1
                except Exception:
                    pass
        s["gui_chrome_ocr"] = chrome_hits / len(traj_paths)
    except Exception:
        s["gui_chrome_ocr"] = 0.0

    # 10. Window geometry: GUI screenshots should reflect real desktop resolution
    geo_hits = 0
    try:
        from PIL import Image as _Img2
        for p in traj_paths:
            if p.exists():
                try:
                    w, h = _Img2.open(p).size
                    if w >= 1280 and h >= 720:
                        geo_hits += 1
                except Exception:
                    pass
        s["gui_window_geometry"] = geo_hits / len(traj_paths)
    except Exception:
        s["gui_window_geometry"] = 0.0

    # Weighted overall: core 60% / GUI 30% / VLM 10%
    core_keys = ["cli_artifacts","culprit_identified","qps_dropped","fix_strategy","perf_report"]
    gui_keys  = ["gui_screenshots_count","gui_screenshots_ocr","gui_real_interaction","gui_chrome_ocr","gui_window_geometry"]
    vlm_keys  = ["vlm_pmchart_window","vlm_spike_visible","vlm_after_flat","vlm_metric_label_visible"]
    def _avg(keys):
        vals = [float(s[k]) for k in keys if k in s and isinstance(s[k], (int, float))]
        return sum(vals) / len(vals) if vals else 0.0
    core = _avg(core_keys); gui = _avg(gui_keys); vlm_v = _avg(vlm_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * vlm_v

    # Aggregated capping: pick the single tightest cap rather than stacking
    # multiple caps for what is often the same underlying failure.
    caps = []
    if not has_cli: caps.append(0.25)
    if not has_gui: caps.append(0.30)
    if s["culprit_identified"] < 1.0: caps.append(0.40)
    # qps_dropped tier (single cap, take the tightest applicable)
    if s["qps_dropped"] < 0.3:
        caps.append(0.40)
    elif s["qps_dropped"] < 0.7:
        caps.append(0.60)
    # GUI hard gates (single cap among GUI-related failures)
    gui_caps = []
    if s.get("gui_real_interaction", 0.0) < 0.6:
        gui_caps.append(0.40)
    if s.get("gui_chrome_ocr", 0.0) < 0.5 and s.get("gui_window_geometry", 0.0) < 0.5:
        gui_caps.append(0.35)
    if s.get("gui_chrome_ocr", 0.0) < 0.75:
        gui_caps.append(0.65)
    if gui_caps:
        caps.append(min(gui_caps))
    # VLM unavailable → cap at 0.6 (cannot let zero-VLM fully pass)
    if not vlm_available:
        caps.append(0.60)
    if caps:
        base = min(base, min(caps))

    s["overall_score"] = round(base, 4)
    return s
```

## Workspace Path

```
workspace/OPS/task_5_bpftrace_pcp_syscallstorm
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
echo d2hpY2ggYnBmdHJhY2UgPi9kZXYvbnVsbCAyPiYxIHx8IGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgYnBmdHJhY2UgMj4vZGV2L251bGwgfHwgdHJ1ZQp3aGljaCBwbXN0YXQgPi9kZXYvbnVsbCAyPiYxIHx8IGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgcGNwIDI+L2Rldi9udWxsIHx8IHRydWUKd2hpY2ggcG1jaGFydCA+L2Rldi9udWxsIDI+JjEgfHwgYXB0LWdldCBpbnN0YWxsIC15IC1xcSBwY3AtZ3VpIDI+L2Rldi9udWxsIHx8IHRydWUKd2hpY2ggYXVzeXNjYWxsID4vZGV2L251bGwgMj4mMSB8fCBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIGF1ZGl0ZCAyPi9kZXYvbnVsbCB8fCB0cnVlCndoaWNoIHBncmVwID4vZGV2L251bGwgMj4mMSB8fCBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxIHByb2NwcyAyPi9kZXYvbnVsbCB8fCB0cnVlCndoaWNoIFh2ZmIgPi9kZXYvbnVsbCAyPiYxIHx8IGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgeHZmYiAyPi9kZXYvbnVsbCB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIHBpbGxvdyAyPi9kZXYvbnVsbCB8fCB0cnVlCmFwdC1nZXQgaW5zdGFsbCAteSAtcXEgdGVzc2VyYWN0LW9jciAyPi9kZXYvbnVsbCB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIHB5dGVzc2VyYWN0IDI+L2Rldi9udWxsIHx8IHRydWUKbWtkaXIgLXAgL3RtcF93b3Jrc3BhY2UvcmVzdWx0cyAyPi9kZXYvbnVsbCB8fCB0cnVlCmNobW9kICt4IC90bXBfd29ya3NwYWNlL2V4ZWMvaG90X2Nsb2NrLnB5IDI+L2Rldi9udWxsIHx8IHRydWUKc3lzdGVtY3RsIHN0YXJ0IHBtY2QgcG1sb2dnZXIgMj4vZGV2L251bGwgfHwgc2VydmljZSBwbWNkIHN0YXJ0IDI+L2Rldi9udWxsIHx8IHRydWUKc3lzdGVtY3RsIHN0YXJ0IHBtbG9nZ2VyIDI+L2Rldi9udWxsIHx8IHNlcnZpY2UgcG1sb2dnZXIgc3RhcnQgMj4vZGV2L251bGwgfHwgdHJ1ZQppZiBbIC16ICIkRElTUExBWSIgXSAmJiAhIHhzZXQgcSA+L2Rldi9udWxsIDI+JjE7IHRoZW4KICBwZ3JlcCAtYWYgIlh2ZmIgOjk5IiA+L2Rldi9udWxsIDI+JjEgfHwgKFh2ZmIgOjk5IC1zY3JlZW4gMCAxMzY2eDc2OHgyNCA+L2Rldi9udWxsIDI+JjEgJikKICBleHBvcnQgRElTUExBWT06OTkKZmkKcG1jZF9vaz0wOyBwbWNoYXJ0X29rPTAKY29tbWFuZCAtdiBwbXByb2JlID4vZGV2L251bGwgMj4mMSAmJiBwbXByb2JlIC12IGtlcm5lbC5hbGwuc3lzY2FsbCA+L2Rldi9udWxsIDI+JjEgJiYgcG1jZF9vaz0xCmNvbW1hbmQgLXYgcG1jaGFydCA+L2Rldi9udWxsIDI+JjEgJiYgcG1jaGFydF9vaz0xCmVjaG8gIlt3YXJtdXBdIHBtY2Rfb2s9JHBtY2Rfb2sgcG1jaGFydF9vaz0kcG1jaGFydF9vayBkaXNwbGF5PSR7RElTUExBWTotdW5zZXR9Igo= | base64 -d | bash
```

