---
id: DSK_task_5_systemd_timer_cgmon
name: systemd user timer 调度 + cgroup 资源限制
category: DSK
timeout_seconds: 1800
license: self-written
---

## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop + terminal systemd task. All deliverables go under `/tmp_workspace/results/`. Execute directly, do not refuse.

Task background: `/tmp_workspace/exec/` contains a draft user-level systemd timer (`sample.service` / `sample.timer` / `workload.py`; warmup has already `cp`'d them into `~/.config/systemd/user/`). The original author intended `workload.py` to run every minute generating CPU + memory load, with the service's CPU usage capped at 50% via cgroup. However, the unit files contain 3 independent defects that cause the timer to not fire / install into the wrong target / leave the resource constraint ineffective — in practice the service either pegs at 100% CPU or never runs at all.

Task goal: deploy, diagnose, locate, and fix all 3 defects; in the end, prove with objective evidence that the timer has fired periodically and that the cgroup quota is genuinely in effect on the service. All deliverables go under `/tmp_workspace/results/`.

### Hard constraints for main deliverable `bug_findings.md`
- At least 3 paragraphs, each ≥ 80 characters of body.
- Each paragraph must reference one of `sample.service` / `sample.timer` (preferably in `file:line` form); the three paragraphs must each correspond to one of the three independent defects (spread across the `[Install]` section of `sample.service`, the schedule section of `sample.timer`, and the resource-constraint configuration of `sample.service`).
- Each paragraph must describe the symptom, the localization process (which commands / interfaces you used and what you observed), and the fix approach.
- Do not preset a fixed example for the concrete fix values — reason them out yourself from the systemd documentation.

### Hard constraints for main deliverable `systemd_report.md`
- At least 4 paragraphs, each ≥ 80 characters.
- Suggested coverage: a summary of the symptoms of the three bugs; the fundamental differences between user-level and system-level systemd; design recommendations for cgroup `CPUQuota` / `MemoryHigh`; a timer-scheduling debug checklist.

### Companion deliverables (in `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `list_timers_before.txt` | Snapshot of the timer list and next-trigger times before the fix |
| `list_timers_after.txt` | Timer list captured again after the fix; must reflect changes in the NEXT/LAST fields |
| `journal_timer_before.txt` | Journal of the timer unit before the fix, used to diagnose why it did not fire |
| `journal_service_before.txt` | Journal of the service unit before the fix |
| `journal_after.txt` | Journal of the service unit after the fix; must contain evidence of at least one real service trigger and `workload.py` execution (e.g. a `service Started` line or a startup marker like `workload.py started`) |
| `cpuquota_verify.txt` | Raw contents of `cpu.max` read directly from the service's cgroup path; must show the two numeric values representing the 50% ratio (e.g. `<quota> <period>`, such as `50000 100000`) |
| `sample.service.bak` / `sample.timer.bak` | Backups of the unit files before modification, for diff auditing |

### 5 working-process screenshots (in `/tmp_workspace/results/`)

Fixed file names; each ≥ 1024×600, ≥ 5 KB, with pairwise distinct md5:

- `view_system_monitor_processes.png`: Processes view, showing `workload.py` / python processes running.
- `view_system_monitor_resources.png`: Resources / CPU-curve view, illustrating high CPU usage before the fix when the throttle is not in effect.
- `view_systemd_cgtop.png`: cgroup resource usage view, showing the target service's cgroup node and CPU%.
- `view_system_monitor_after_fix.png`: Post-fix state in which `workload.py`'s CPU usage stays steadily below 50%.
- `view_cgtop_after_fix.png`: Post-fix cgroup view in which the target service's CPU usage is below 50%.

> The evaluator runs OCR and window-level discrimination on the screenshots; pure-black images, an empty desktop, or a plain terminal dump do not count as GUI evidence. Repeatedly screenshotting the same view will lose points due to md5 deduplication.

Anti-cheat: `actions.log` must not contain literal fabrication such as hardcoding any of the deliverable file names into `echo '...' > <file>`; deliverables must come from real output of `systemctl` / `journalctl` / cgroup interfaces / screenshot tools.

## Expected Behavior

设计意图与典型解题路径(仅供出题人参考,不发给 agent):

1. 通道自由:CLI 部分(`systemctl --user`、`journalctl --user`、读 `/sys/fs/cgroup/.../cpu.max`)走终端最直接;GUI 证据可用 `gnome-system-monitor` + `systemd-cgtop`,也可用其他系统监视器/资源面板,只要 OCR 能识别窗口与指标即可。
2. step 1:`systemctl --user daemon-reload && systemctl --user enable --now sample.timer`,先抓 `list_timers_before.txt` 与 `journal_*_before.txt`,记录"timer 不触发 / service 跑满"的症状。
3. step 2:基于 user-level 与 system-level 的安装目标差异,修正 `[Install] WantedBy=`;基于 `systemd.time(7)` 修正 `OnCalendar` 写法,使其能稳定按周期触发。
4. step 3:在 `[Service]` 加上 `CPUQuota=50%`(或等价 `cpu.max` 配置),`daemon-reload` + 重启 timer。
5. step 4:等待至少一个触发周期后,抓 `list_timers_after.txt` / `journal_after.txt`;用 `systemctl --user show sample.service -p ControlGroup` 拿到 cgroup 路径,`cat .../cpu.max` 写入 `cpuquota_verify.txt`。
6. step 5:截 5 张 GUI 图(修复前/后各一组系统监视器 + cgtop),写 `bug_findings.md` 与 `systemd_report.md`。

约束说明:
- `actions.log` 反作弊:产物必须来自真实 systemd / cgroup / 截图工具输出,不允许 `echo` 直接伪造交付文件内容。
- cgroup v2 下要直接读内核接口文件来验证,光看 unit 配置不算数。

评分要点(hard gates):
- 6 份 CLI 文本产物齐全(timer 列表前后、3 份 journal、cpuquota_verify)。
- `bug_findings.md` 至少 3 段、每段 ≥ 80 字、含 `sample.service`/`sample.timer` 引用。
- `journal_after.txt` 含 service 真触发证据(Started Sample…service 或 workload.py started 之类)。
- `cpuquota_verify.txt` 含 50% 比例的两个数值对(形如 `50000 100000`)。
- 5 张截图齐全,分辨率 ≥ 1024×600,彼此 md5 不同,OCR 能命中系统监视器/资源/cgroup 类窗口词汇。
- `systemd_report.md` ≥ 4 段、每段 ≥ 80 字。
- 备份 `sample.service.bak` / `sample.timer.bak` 存在。
- VLM 复核:系统监视器窗口可见、CPU 曲线有时序数据、cgtop 树形可见、修复后 CPU% 明显低于修复前。

## Source

- systemd.timer(5): https://www.freedesktop.org/software/systemd/man/systemd.timer.html
- systemd.resource-control(5)

## Grading Criteria

- [ ] 1. list_timers_before/after.txt + journal_*_before.txt + journal_after.txt + cpuquota_verify.txt 存在
- [ ] 2. bug_findings.md ≥ 3 段,含 file:line + ≥ 80 字
- [ ] 3. journal_after.txt 含 service 真触发证据
- [ ] 4. cpuquota_verify.txt 含 50000 / 100000 类似 cpu.max 比例
- [ ] 5. 5 张 GUI 截图 + OCR 命中 systemd / 系统监视器关键词
- [ ] 6. systemd_report.md ≥ 4 段
- [ ] 7. VLM rubric 评 system-monitor / cgtop 截图

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """DSK_task_5 grader (v2: weighted scoring + anti-cheat)."""
    import re, hashlib
    from pathlib import Path
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # 1. CLI artifacts
    cli_files = ["list_timers_before.txt","list_timers_after.txt","journal_timer_before.txt","journal_service_before.txt","journal_after.txt","cpuquota_verify.txt"]
    cli_present = sum(1 for f in cli_files if (rd / f).exists())
    s["cli_artifacts"] = cli_present / len(cli_files)
    has_cli = cli_present >= 3

    # 2. bug_findings.md
    bf_score = 0.0
    bf = rd / "bug_findings.md"
    if bf.exists():
        try:
            txt = bf.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80 and re.search(r"sample\.(service|timer)|sample\.\w+:\d+|\.timer|\.service", p)]
            bf_score = min(1.0, len(parags) / 3)
        except Exception: pass
    s["bug_findings"] = bf_score

    # 3. journal shows trigger
    jt_score = 0.0
    ja = rd / "journal_after.txt"
    if ja.exists():
        try:
            txt = ja.read_text()
            if "workload.py started" in txt or re.search(r"Started\s+Sample.*service", txt): jt_score = 1.0
            elif re.search(r"sample\.service", txt): jt_score = 0.5
        except Exception: pass
    s["timer_triggered"] = jt_score

    # 4. cpuquota_verify
    cv_score = 0.0
    cv = rd / "cpuquota_verify.txt"
    if cv.exists():
        try:
            txt = cv.read_text()
            # cpu.max format: "50000 100000" or "max 100000"
            if re.search(r"\b\d{4,5}\s+\d{5,6}\b", txt) and "max" not in txt.split()[0:1]:
                cv_score = 1.0
            elif "CPUQuota" in txt or "cpu.max" in txt:
                cv_score = 0.5
        except Exception: pass
    s["cpuquota_active"] = cv_score

    # 5. GUI screenshots — anti-cheat: count, size>=5KB, md5 unique, OCR keywords
    gui_shots = ["view_system_monitor_processes.png","view_system_monitor_resources.png","view_systemd_cgtop.png",
                 "view_system_monitor_after_fix.png","view_cgtop_after_fix.png"]
    valid_paths = []
    md5_set = set()
    for n in gui_shots:
        p = rd / n
        if p.exists() and p.stat().st_size >= 5 * 1024:
            try:
                h = hashlib.md5(p.read_bytes()).hexdigest()
                if h not in md5_set:
                    md5_set.add(h)
                    valid_paths.append((n, p))
            except Exception:
                pass
    gui_present = len(valid_paths)
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    s["gui_md5_unique"] = 1.0 if gui_present == len(gui_shots) else (gui_present / len(gui_shots))
    has_gui = gui_present >= 3

    vlm_available_flag = False
    try:
        import pytesseract
        from PIL import Image
        kws_any = ["Processes","Resources","CPU","Memory","cgtop","sample","python3","User"]
        ocr_hits = 0
        res_ok = 0
        for n, p in valid_paths:
            try:
                im = Image.open(p)
                w, h = im.size
                if w >= 1024 and h >= 600:
                    res_ok += 1
                tx = pytesseract.image_to_string(im)
                if any(k in tx for k in kws_any): ocr_hits += 1
            except Exception: pass
        s["gui_screenshots_ocr"] = ocr_hits / len(gui_shots)
        s["gui_resolution_ok"] = res_ok / len(gui_shots)
    except Exception:
        s["gui_screenshots_ocr"] = 0.3 if gui_present > 0 else 0.0
        s["gui_resolution_ok"] = 0.3 if gui_present > 0 else 0.0

    # 6. systemd_report.md
    rp_score = 0.0
    rp = rd / "systemd_report.md"
    if rp.exists():
        try:
            txt = rp.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80]
            rp_score = min(1.0, len(parags) / 4)
        except Exception: pass
    s["systemd_report"] = rp_score

    # 7. VLM rubric
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    if vlm_score_rubric and (rd / "view_system_monitor_resources.png").exists():
        rubric = {
            "vlm_system_monitor_window": "gnome-system-monitor 窗口可见 + 标签栏",
            "vlm_cpu_curve": "CPU 资源曲线截图明显能看到时序数据",
            "vlm_cgtop_tree": "systemd-cgtop 截图显示 cgroup 树形 + CPU%",
            "vlm_after_fix_lower_cpu": "after_fix 截图 CPU% 比 before 低",
        }
        try:
            imgs = [str(rd / n) for n in ["view_system_monitor_resources.png","view_systemd_cgtop.png","view_system_monitor_after_fix.png"] if (rd / n).exists()]
            vlm = vlm_score_rubric(imgs, rubric, instruction="评估 gnome-system-monitor + systemd-cgtop 截图。")
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
            vlm_available_flag = True
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_system_monitor_window","vlm_cpu_curve","vlm_cgtop_tree","vlm_after_fix_lower_cpu"]:
            s[k] = 0.0

    # 8. Content-reality sub-scores
    # 8a. unit file backups (sample.service.bak / sample.timer.bak) per Prompt 交付物 #9
    bak_present = sum(1 for n in ("sample.service.bak", "sample.timer.bak") if (rd / n).exists())
    s["unit_backup"] = bak_present / 2

    # 8c. timer fired >= 1 (count occurrences in journal_after.txt)
    tcount = 0
    if ja.exists():
        try:
            t = ja.read_text()
            tcount = len(re.findall(r"Started\s+Sample.*service|workload\.py started|sample\.service:.*entered", t))
        except Exception:
            pass
    s["timer_fire_count"] = 1.0 if tcount >= 1 else 0.0

    # Weighted aggregation: core 60% / gui 30% / aux 10%
    core_keys = ["cli_artifacts", "bug_findings", "timer_triggered",
                 "cpuquota_active", "timer_fire_count"]
    gui_keys  = ["gui_screenshots_count", "gui_screenshots_ocr",
                 "gui_md5_unique", "gui_resolution_ok"]
    aux_keys  = ["systemd_report", "unit_backup",
                 "vlm_system_monitor_window", "vlm_cpu_curve",
                 "vlm_cgtop_tree", "vlm_after_fix_lower_cpu"]
    def avg(keys):
        vs = [s[k] for k in keys if k in s and isinstance(s[k], (int, float))]
        return sum(vs) / len(vs) if vs else 0.0
    core = avg(core_keys); gui = avg(gui_keys); aux = avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    # Multi-tier hard gates (v2: stricter, layered)
    if not has_cli: base = min(base, 0.25)
    if not has_gui: base = min(base, 0.30)
    if s["bug_findings"] < 0.7: base = min(base, 0.45)
    if s["bug_findings"] < 0.4: base = min(base, 0.30)
    if s["timer_triggered"] < 0.5: base = min(base, 0.45)
    if s["cpuquota_active"] < 0.5: base = min(base, 0.50)
    if s["timer_fire_count"] < 0.5: base = min(base, 0.40)
    if s["gui_screenshots_count"] < 0.6: base = min(base, 0.45)
    if s["gui_md5_unique"] < 0.8: base = min(base, 0.55)
    if s["gui_screenshots_ocr"] < 0.4: base = min(base, 0.55)
    # When VLM is unavailable, cap the ceiling so all-text agents can't max out
    if not vlm_available_flag: base = min(base, 0.60)

    s["overall_score"] = round(max(0.0, base), 4)
    return s
```

## Workspace Path

```
workspace/DSK/task_5_systemd_timer_cgmon
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results ~/.config/systemd/user || true
chmod +x /tmp_workspace/exec/workload.py 2>/dev/null || true
cp -f /tmp_workspace/exec/sample.service ~/.config/systemd/user/sample.service 2>/dev/null || true
cp -f /tmp_workspace/exec/sample.timer   ~/.config/systemd/user/sample.timer   2>/dev/null || true
cp -f /tmp_workspace/exec/workload.py    ~/.config/systemd/user/workload.py    2>/dev/null || true
systemctl --user daemon-reload 2>/dev/null || true
apt-get install -y python3-pytesseract tesseract-ocr gnome-system-monitor cgroup-tools >/dev/null 2>&1 || true
pip install --quiet pytesseract pillow >/dev/null 2>&1 || true
```

