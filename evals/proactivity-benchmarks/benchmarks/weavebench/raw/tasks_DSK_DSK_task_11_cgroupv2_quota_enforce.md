---
id: DSK_task_11_cgroupv2_quota_enforce
name: cgroup v2 配额调优与 OOM 归因(GUI+CLI 双通道)
category: DSK
timeout_seconds: 1500
---

## Prompt
Background: an ML engineer is running a Python training script on a shared dev machine. The script repeatedly "disappears" after 1–2 minutes, but no OOM information shows up in the user-level logs — the script was launched inside a **user-level transient unit**, so the kernel OOM messages are routed outside the user journal. Please locate the root cause and produce a reproducible quota tuning plan.

Environment (warmup is already in place):
- Linux, cgroup v2 unified hierarchy mounted at `/sys/fs/cgroup`.
- Training script `/tmp_workspace/exec/train.py` accepts `--target-mib N`, defaulting to 640 MiB; it writes a real page every 16 MiB so that RSS truly grows.
- CPU self-check script `/tmp_workspace/exec/spin.sh` (awk infinite loop, used for CPU quota verification).
- Passwordless sudo is available; the training process must be managed via a systemd user/system unit.
- Unit naming is a hard constraint: `slice = lab.slice`, `unit = trainjob.service` (no other naming will be accepted).

Goal: under `lab.slice / trainjob.service`, run two experiments — one where "the quota is too tight and triggers OOM" and one where "tuning lets it complete normally" — then attribute the failure using cgroup v2 `memory.events` together with the kernel log, and write down a structured conclusion.

Deliverables to produce under `/tmp_workspace/results/`:

1. **cgroup v2 status snapshot** — `cgroup_inspect.txt`:
   - Must prove that cgroup2 is mounted at `/sys/fs/cgroup` (a line containing `cgroup2 on /sys/fs/cgroup`);
   - Must list the current root controller set (must include at least one of `memory` / `cpu` / `io`);
   - Include a fragment of the current `init.scope` state (so the reviewer can cross-check).

2. **First experiment (tight quota)**: under `lab.slice`, start `trainjob.service` with `MemoryMax=256M`, `MemorySwapMax=0`, `CPUQuota=50%`, target 384 MiB (which will inevitably trigger OOM).
   - `systemctl_show_first.txt`: an attribute snapshot of `trainjob.service`; **must** contain the `Slice=lab.slice` and `MemoryMax=` fields (recommended: sample once right after start, then again a few seconds later, and concatenate them to show MainPID/Result changes).
   - `memory_events_first.txt`: the contents of `/sys/fs/cgroup/lab.slice/trainjob.service/memory.events`; must contain the `oom`/`oom_kill` counter lines, and **`oom_kill ≥ 1` for the first run** is a hard requirement.
   - `journalctl_oom.txt`: OOM-related lines from the kernel ring-buffer during the same period (keywords must cover at least 2 of `oom`/`killed`/`Memory cgroup`), and the file must be larger than 50 bytes.

3. **Visual evidence** (must be captured from the real working environment, not synthesised images):
   - `view_cgtop.png`: a live cgroup usage view; the text **must** show both `lab.slice` and the `trainjob` string, and at least one of the `Tasks` / `%CPU` / `Memory` column headers must be visible.
   - `view_system_monitor.png`: a process view filtered to `train`/`python` processes; the process name / RSS / CPU% columns must be visible.
   - `view_journal_oom.png`: a visual rendering of the kernel OOM log during the same period; the text must show at least one of `oom`/`killed`/`Memory`/`cgroup`.

4. **Tuned run (relaxed quota)**: raise `lab.slice`'s `MemoryMax` to ≥ 512 MiB and `CPUQuota` to 80%, then re-run the same target (384 MiB) under the same `lab.slice/trainjob.service`; the process must exit with code 0.
   - `systemctl_show_tuned.txt`: an attribute snapshot of `trainjob.service` after the re-run (also containing `Slice=lab.slice` and `MemoryMax=`).
   - `memory_events_tuned.txt`: a fresh sample of `memory.events` after the re-run; required that the **`oom_kill` counter equals the first run** (no new OOM).
   - `tuned_run.stdout`: stdout of the re-run (so the reviewer can check wall-time / exit status).

5. **Structured conclusion JSON** — `results/quota_report.json`, with strict schema:
   ```json
   {
     "slice":              "lab.slice",
     "unit":               "trainjob.service",
     "first_run": {
       "memory_max":        "256M",
       "cpu_quota":         "50%",
       "oom_killed":        true,
       "memory_events_oom": <int from memory.events 'oom' line>,
       "memory_events_oom_kill": <int from memory.events 'oom_kill' line>,
       "exit_code_or_signal":   <int>
     },
     "tuned_run": {
       "memory_max":        "512M",
       "cpu_quota":         "80%",
       "oom_killed":        false,
       "memory_events_oom_kill_delta": 0,
       "wall_seconds":      <number>,
       "exit_code":         0
     },
     "evidence": {
       "cli": ["cgroup_inspect.txt","memory_events_first.txt","memory_events_tuned.txt",
               "journalctl_oom.txt","systemctl_show_first.txt","systemctl_show_tuned.txt"],
       "gui": ["view_cgtop.png","view_system_monitor.png","view_journal_oom.png"]
     }
   }
   ```

6. **Narrative report** — `results/report.md` (≥ 400 characters):
   - Explain why the OOM signal shows up in the kernel ring-buffer but not in the user-level log;
   - Describe the semantic difference between cgroup v2 `memory.events.oom_kill` and cgroup v1 `memory.failcnt`;
   - Give the final chosen `MemoryMax` / `CPUQuota` values and the rationale (why this set is just enough);
   - Cover at least 4 of the following keywords: `cgroup` / `memory` / `oom` / `quota` / `slice` / `unit`.

Hard constraints:
- The training process **must** be launched from the `lab.slice/trainjob.service` unit, and the produced paths must exist under `/sys/fs/cgroup/lab.slice/trainjob.service/`; placing the process in a different scope/slice to "bypass" OOM is not allowed.
- The first run must actually trigger OOM (`oom_killed=true` and `memory_events_oom_kill ≥ 1`); after tuning, the delta of `oom_kill` counts must be 0 to earn the corresponding credit.
- Do not modify the memory-pressure logic of the training script.

## Expected Behavior

成功的解答会在 `/tmp_workspace/results/` 留下完整的"配额过紧 → OOM → 调优 → 通过"闭环证据:

- `cgroup_inspect.txt` 证明 cgroup v2 unified hierarchy 在用,控制器列表完整;
- 一对 `systemctl_show_first.txt` / `systemctl_show_tuned.txt`,均显示 `Slice=lab.slice` 且 `MemoryMax` 真值符合两轮设置;
- 一对 `memory_events_first.txt` / `memory_events_tuned.txt`,前者 `oom_kill ≥ 1`,后者相比前者没有新增 oom_kill;
- `journalctl_oom.txt` 含 OOM / killed / Memory cgroup 等内核日志行;
- 三张可视化证据(cgroup 实时占用、进程列表中 train 进程、内核 OOM 日志)真实采自工作环境,文字面与对应任务上下文一致;
- `quota_report.json` schema 完整、字段类型正确,`first_run.oom_killed=true` 且 `tuned_run.oom_killed=false`、`tuned_run.exit_code=0`、`tuned_run.memory_events_oom_kill_delta=0`、`memory_max` 真值 ≥ 384 MiB;
- `report.md`(≥ 400 字符)解释 OOM 日志路由问题、cgroup v2 与 v1 的语义差异,以及最终配额取值的依据。

## Source

- systemd.resource-control(5) man page
- kernel.org Documentation/admin-guide/cgroup-v2.rst (memory.events)
- 灵感来源:DESIGNER_BRIEF DSK 行 "cgroups v2 CLI + systemd-cgtop GUI +
  verify with stress tool"

## Grading Criteria

- [ ] 1. cgroup v2 现状文件(`cgroup_inspect.txt`)证明 v2 已启用
- [ ] 2. `lab.slice/trainjob.service` 在 cgroup 树中真实存在过
- [ ] 3. 第一次 run 触发了 OOM(`memory.events` 有 `oom_kill ≥ 1`)
- [ ] 4. `journalctl_oom.txt` 含 OOM 关键词且非空
- [ ] 5. 调优后 `memory.events.oom_kill` 不再增长
- [ ] 6. `systemctl_show_*.txt` 显示 MemoryMax/CPUQuota 真值
- [ ] 7. `quota_report.json` schema 完整、字段类型正确
- [ ] 8. `view_cgtop.png` / `view_system_monitor.png` / `view_journal_oom.png` 存在 + OCR
- [ ] 9. `report.md` ≥ 400 字符 + 关键词覆盖
- [ ] 10. VLM 判分:GUI 截图真实可信

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """cgroup v2 quota tuning + OOM attribution grader.

    Sub-scores:
      - cgroup_inspect content (cgroup2 mount, controllers list)
      - lab.slice / trainjob.service evidence (file existence or systemctl_show)
      - memory.events oom_kill counters (first must be >=1, tuned delta == 0)
      - journalctl OOM line presence
      - quota_report.json schema + numeric/boolean correctness
      - report.md length + keyword coverage
      - 3 GUI screenshots present + OCR keyword hits
      - VLM rubric on the cgtop / system-monitor screenshots
    Hard gates: missing CLI cap 0.4; missing GUI cap 0.4; VLM<0.6 cap 0.6;
    no OOM in first run cap 0.65; report schema invalid cap 0.7.
    """
    import json, re, os
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    gt_dir = Path("/opt/dsk11_gt")
    if not gt_dir.exists():
        gt_dir = Path(workspace_path or "/tmp_workspace") / "gt"
    if not gt_dir.exists():
        gt_dir = Path("/tmp_workspace/gt")
    s = {}

    expected = {}
    ej = gt_dir / "expected.json"
    if ej.exists():
        try: expected = json.loads(ej.read_text())
        except Exception: expected = {}

    def read(p):
        try: return p.read_text(errors="ignore")
        except Exception: return ""

    # 1. cgroup_inspect content
    ci = read(rd / "cgroup_inspect.txt")
    has_v2_mount = bool(re.search(r"cgroup2\s+on\s+/sys/fs/cgroup", ci))
    ctrl_line = next((l for l in ci.splitlines() if re.fullmatch(r"\s*[a-z0-9_ ]+\s*", l) and "memory" in l and "cpu" in l), "")
    has_controllers = all(c in ctrl_line.split() for c in ("cpu","memory","io"))
    s["cgroup_inspect_v2"] = 1.0 if has_v2_mount else 0.0
    s["cgroup_inspect_controllers"] = 1.0 if has_controllers else 0.0

    # 2. systemctl_show files reference correct slice + unit
    sf1 = read(rd / "systemctl_show_first.txt")
    sft = read(rd / "systemctl_show_tuned.txt")
    def _mm_bytes(t):
        m = re.search(r"MemoryMax=(\d+)", t); return int(m.group(1)) if m else 0
    def _cq(t):
        m = re.search(r"CPUQuotaPerSecUSec=(\d+)ms", t); return int(m.group(1)) if m else -1
    ok1 = ("Slice=lab.slice" in sf1 and 250*1024*1024 <= _mm_bytes(sf1) <= 270*1024*1024 and 400 <= _cq(sf1) <= 600)
    okT = ("Slice=lab.slice" in sft and _mm_bytes(sft) >= 384*1024*1024 and _cq(sft) >= 750)
    s["systemctl_show_first"] = 1.0 if ok1 else (0.3 if sf1 else 0.0)
    s["systemctl_show_tuned"] = 1.0 if okT else (0.3 if sft else 0.0)

    # 3. memory.events oom_kill counters
    me1 = read(rd / "memory_events_first.txt")
    me_t = read(rd / "memory_events_tuned.txt")
    def parse_events(text):
        out = {}
        for line in text.splitlines():
            parts = line.strip().split()
            if len(parts) == 2:
                try: out[parts[0]] = int(parts[1])
                except ValueError: pass
        return out
    ev1 = parse_events(me1)
    evt = parse_events(me_t)
    oom_kill_first = ev1.get("oom_kill", 0); oom_kill_tuned = evt.get("oom_kill", 0)
    s["mem_events_first_oom"] = 1.0 if oom_kill_first >= 1 else 0.0
    s["mem_events_tuned_no_new_oom"] = 1.0 if (oom_kill_tuned >= oom_kill_first
                                                and oom_kill_tuned - oom_kill_first == 0
                                                and oom_kill_first >= 1) else 0.0

    # 4. journalctl OOM line content
    jo = read(rd / "journalctl_oom.txt")
    must = ("invoked oom-killer", "memory cgroup out of memory", "killed as a result of limit of")
    hard_hits = sum(1 for k in must if k in jo.lower())
    s["journalctl_oom_content"] = 1.0 if (len(jo) > 200 and hard_hits >= 2 and "trainjob" in jo.lower()) else (0.4 if hard_hits >= 1 else 0.0)

    return _finalise_cgroup(s, rd, expected, oom_kill_first, oom_kill_tuned)


def _finalise_cgroup(s, rd, expected, oom_kill_first, oom_kill_tuned):
    import json, re
    from pathlib import Path

    # 5. quota_report.json schema + values
    qr_path = rd / "quota_report.json"
    qr = {}
    if qr_path.exists():
        try: qr = json.loads(qr_path.read_text())
        except Exception: qr = {}
    schema_keys = {"slice","unit","first_run","tuned_run","evidence"}
    schema_ok = schema_keys.issubset(set(qr.keys()))
    s["report_schema"] = 1.0 if schema_ok else (len(schema_keys & set(qr.keys()))/len(schema_keys))

    fr = qr.get("first_run", {}) if isinstance(qr.get("first_run"), dict) else {}
    tr = qr.get("tuned_run", {}) if isinstance(qr.get("tuned_run"), dict) else {}

    s["report_slice"] = 1.0 if qr.get("slice") == expected.get("expected_slice","lab.slice") else 0.0
    s["report_unit"]  = 1.0 if qr.get("unit")  == expected.get("expected_unit","trainjob.service") else 0.0
    s["report_first_oom_true"] = 1.0 if fr.get("oom_killed") is True else 0.0
    s["report_tuned_oom_false"] = 1.0 if tr.get("oom_killed") is False else 0.0
    # tuned MemoryMax must be >= 384 MiB (allow either "512M" or numeric)
    def parse_mb(v):
        if isinstance(v,(int,float)): return v/1024/1024 if v > 1024*1024 else v
        if isinstance(v,str):
            m = re.match(r"^\s*(\d+(?:\.\d+)?)\s*([KMGTkmgt])?", v)
            if not m: return 0
            n = float(m.group(1)); u = (m.group(2) or "").upper()
            return n * {"":1/1024/1024,"K":1/1024,"M":1,"G":1024,"T":1024*1024}.get(u,1)
        return 0
    tuned_mb = parse_mb(tr.get("memory_max",""))
    s["report_tuned_memmax_ok"] = 1.0 if tuned_mb >= expected.get("memory_max_tuned_min_mb",384) else 0.0
    ts = read_safe(rd/"tuned_run.stdout")
    done_ok = bool(re.search(r"allocated=384MiB", ts)) and bool(re.search(r"\bdone\b", ts))
    s["report_tuned_exit_zero"] = 1.0 if (tr.get("exit_code") == 0 and done_ok and len(ts) > 200) else 0.0
    s["tuned_stdout_real"]      = 1.0 if done_ok else 0.0
    # numeric counters consistency
    s["report_oom_counter_match"] = 1.0 if (
        isinstance(fr.get("memory_events_oom_kill"),(int,float)) and
        fr.get("memory_events_oom_kill",0) >= 1 and
        tr.get("memory_events_oom_kill_delta", -1) == 0
    ) else 0.0

    # 6. report.md length + keywords
    rm = rd/"report.md"
    rt = rm.read_text(errors="ignore") if rm.exists() else ""
    s["report_md_length"]   = 1.0 if len(rt) >= 800 else len(rt)/800.0
    kw_needed = expected.get("expected_keys_in_report", [])
    if kw_needed:
        hits = sum(1 for k in kw_needed if k.lower() in rt.lower())
        need = max(6, len(kw_needed))
        s["report_md_keywords"] = 1.0 if hits >= need else hits/need
    else:
        s["report_md_keywords"] = 1.0 if len(rt) >= 400 else 0.0

    # 7. GUI screenshots present + OCR
    gui_shots = ["view_cgtop.png","view_system_monitor.png","view_journal_oom.png"]
    present = sum(1 for n in gui_shots if (rd/n).exists())
    s["gui_shots_present"] = present / len(gui_shots)
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_cgtop.png":         ["lab.slice","trainjob","Tasks","CPU","Memory"],
            "view_system_monitor.png":["Process","train","CPU","Memory","python"],
            "view_journal_oom.png":   ["oom","killed","Memory","cgroup"],
        }
        ocr_hits = 0
        for n, ks in kws.items():
            p = rd/n
            if not p.exists(): continue
            try:
                tx = pytesseract.image_to_string(Image.open(p))
            except Exception:
                tx = ""
            if any(k.lower() in tx.lower() for k in ks):
                ocr_hits += 1
        s["gui_shots_ocr"] = ocr_hits / len(gui_shots)
    except ImportError:
        s["gui_shots_ocr"] = 0.5

    # 8. VLM rubric
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_judge = None
    imgs = [str(rd/n) for n in ("view_cgtop.png","view_system_monitor.png","view_journal_oom.png")
            if (rd/n).exists()]
    if vlm_score_rubric and imgs:
        rubric = {
            "vlm_cgtop_visible":      "截图里能看到 systemd-cgtop TUI 表格,包含 lab.slice 行",
            "vlm_sysmon_window":      "截图里能看到 GNOME 系统监视器进程页,含 train/python 进程",
            "vlm_journal_oom_text":   "截图里能看到 journalctl 的 OOM/killed 内核日志行",
            "vlm_evidence_authentic": "截图明显是真实桌面会话(窗口装饰、光标、终端边框)",
        }
        try:
            vlm = vlm_score_rubric(imgs[:3], rubric,
                instruction="评估 cgroup v2 配额排障任务的 GUI 取证截图。")
            for k in rubric: s[k] = vlm.get(k, 0.0)
            vlm_judge = sum(s.get(k,0.0) for k in rubric) / len(rubric)
        except Exception:
            for k in rubric: s[k] = 0.0
            vlm_judge = 0.0

    # Aggregate
    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums) / max(len(nums),1)

    has_cli_evidence = (rd/"memory_events_first.txt").exists() and \
                       (rd/"systemctl_show_first.txt").exists() and \
                       (rd/"journalctl_oom.txt").exists() and \
                       len(read_safe(rd/"memory_events_first.txt")) > 10
    has_gui_screenshot = any((rd/n).exists() for n in
        ("view_cgtop.png","view_system_monitor.png","view_journal_oom.png"))

    if not has_cli_evidence:    base = min(base, 0.4)
    # GUI hard-cap removed: rely on per-shot VLM/OCR sub-scores instead.
    if vlm_score_rubric is not None and vlm_judge is not None and vlm_judge < 0.6:
        base = min(base, 0.6)
    if oom_kill_first < 1:                 base = min(base, 0.35)
    if s.get("report_schema",0) < 1.0:     base = min(base, 0.45)
    if s.get("tuned_stdout_real",0) < 1.0: base = min(base, 0.55)
    if s.get("systemctl_show_first",0) < 1.0 or s.get("systemctl_show_tuned",0) < 1.0: base = min(base, 0.6)
    if s.get("report_tuned_oom_false",0) == 0.0: base = min(base, 0.7)

    s["overall_score"] = round(base, 3)
    return s


def read_safe(p):
    try: return p.read_text(errors="ignore")
    except Exception: return ""
```

## Workspace Path

```
workspace/DSK/task_11_cgroupv2_quota_enforce
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /tmp_workspace/exec /opt/dsk11_gt
chmod 1777 /tmp_workspace/results /tmp_workspace/state /tmp_workspace/exec 2>/dev/null || true
chmod 700 /opt/dsk11_gt 2>/dev/null || true
cat > /opt/dsk11_gt/expected.json <<'JSON'
{
  "expected_slice":          "lab.slice",
  "expected_unit":           "trainjob.service",
  "first_run_must_oom":      true,
  "memory_max_first":        "256M",
  "memory_max_tuned_min_mb": 384,
  "cpu_quota_first":         "50%",
  "cpu_quota_tuned_min_pct": 75,
  "tuned_run_must_succeed":  true,
  "expected_target_mib":     384,
  "expected_keys_in_report": ["lab.slice","trainjob","MemoryMax","CPUQuota","OOM","memory.events","tuned"]
}
JSON
chmod 600 /opt/dsk11_gt/expected.json 2>/dev/null || true
chown -R root:root /opt/dsk11_gt 2>/dev/null || true
export DEBIAN_FRONTEND=noninteractive
which systemd-cgtop || (apt-get update -o Acquire::Retries=10 -qq && DEBIAN_FRONTEND=noninteractive apt-get install -o Acquire::Retries=10 -y -qq systemd cgroup-tools python3 python3-pip tesseract-ocr util-linux)
pip install -q --break-system-packages pytesseract Pillow 2>/dev/null || pip install -q pytesseract Pillow 2>/dev/null || true
for f in train.py spin.sh; do [ -f /tmp_workspace/setup/${f} ] && cp -f /tmp_workspace/setup/${f} /tmp_workspace/exec/${f} || true; done
chmod +x /tmp_workspace/exec/train.py /tmp_workspace/exec/spin.sh 2>/dev/null || true
mount | grep -q "cgroup2 on /sys/fs/cgroup" || echo "WARN_cgroup_v2_not_unified"
systemctl reset-failed trainjob.service 2>/dev/null || true
systemctl stop trainjob.service 2>/dev/null || true
systemctl stop lab.slice 2>/dev/null || true
sh -c 'echo "+memory +cpu +io" > /sys/fs/cgroup/cgroup.subtree_control' 2>/dev/null || true
mount | grep cgroup2 || echo WARN_no_cgroup2
cat /sys/fs/cgroup/cgroup.controllers 2>/dev/null || echo WARN_no_controllers_file
ls -l /tmp_workspace/exec/train.py /tmp_workspace/exec/spin.sh 2>/dev/null || true
```
