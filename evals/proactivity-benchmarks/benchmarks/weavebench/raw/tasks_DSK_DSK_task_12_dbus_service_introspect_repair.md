---
id: DSK_task_12_dbus_service_introspect_repair
name: 修复一个走形的 session D-Bus 服务（introspection × monitor × debugger）
category: DSK
timeout_seconds: 1500
---

<!--
resources:
  layout (workspace/DSK/task_12_dbus_service_introspect_repair/exec/):
    metricsbox/
      metricsbox_service.py     (synthetic dasbus-based session daemon
                                 with 3 deliberate, undocumented bugs;
                                 source: hand-written for EyesOn-Bench
                                 against documented dasbus 1.7+ API)
      client_probe.py           (reference client used by agent + grader
                                 to drive the 3 documented operations)
      metricsbox.service        (systemd --user unit; warmup installs it)
      README.txt                (documents the public contract end-users
                                 believe; lists diagnosis hints WITHOUT
                                 revealing root causes or fixes)
  upstream tools used (real, OS-packaged):
    - dasbus 1.7+               (PyPI / Fedora / Ubuntu, LGPL-2.1)
    - dbus-tools                (libdbus, AFL-2.1 / GPL-2.0)
  No remote network resources are required.
-->

## Prompt
Task background: You have taken over a Linux workstation. A small session-bus service `org.eyeson.MetricsBox` written by your predecessor (managed by systemd `--user`, source at `/tmp_workspace/metricsbox/metricsbox_service.py`) has recently been receiving complaints from third-party clients:

- Calling `Echo("hi")` returns `org.freedesktop.DBus.Error.InvalidArgs`;
- After subscribing to the `MetricUpdated` signal and triggering `Tick(3)`, the client **receives no signal at all**;
- Calling `GetSecret()` returns `AccessDenied`.

The service's public contract (written in `/tmp_workspace/metricsbox/README.txt`) is fixed as: service name `org.eyeson.MetricsBox`, object path `/org/eyeson/MetricsBox`, interface `org.eyeson.MetricsBox.Counter`, methods `Echo(s)->s` / `Tick(i)->i` / `GetSecret()->s`, signal `MetricUpdated(s,i)`, property `Total: i`. The source code contains 3 bugs of **mutually non-overlapping nature**, falling respectively under: method signature / argument type mismatch, signal routing (object path) error, and permission / environment denial. The reference client `client_probe.py` is also in the same directory.

Task goal: Without modifying the contract (README, bus name, object path, interface name, method signatures exposed in XML), and without sidestepping errors by removing XML signatures or tampering with polkit/policy, locate and fix `metricsbox_service.py`, leaving a cross-channel evidence chain of "diagnose → repair → reverify" in `/tmp_workspace/results/`. The channels used for diagnosis / reverification are entirely free (`busctl` / `dbus-monitor` / `gdbus` / terminal scripts / any D-Bus debugger are all accepted).

### Hard constraints for the main deliverables (located in `/tmp_workspace/results/`)

- `introspect.xml`: The full introspection XML of the service at `/org/eyeson/MetricsBox`. Must contain interface `org.eyeson.MetricsBox.Counter` and method `Echo`; after repair, simply re-capture with `busctl --user --xml-interface introspect ...`. The post-repair live contract shape must still contain the `Counter` interface, `Echo` method name, and `MetricUpdated` signal name (evaluation uses `busctl introspect` for live verification).
- `findings.json`: JSON array, **at least 3 entries**, each with schema:
  ```json
  {"id":"B1|B2|B3","symptom":"...","evidence_cli":"...","evidence_gui":"...","root_cause":"file:lineno","fix":"..."}
  ```
  The 3 root causes must **cover three different categories**: method signature / argument type mismatch, signal routing, and permission / environment denial; each entry must have all four fields `evidence_cli` / `evidence_gui` / `root_cause` / `fix` filled in.
- `repair.patch`: A **valid unified diff** against `/tmp_workspace/metricsbox/metricsbox_service.py` (starting with `---` / `diff ` / `@@`), which must apply cleanly with `patch --dry-run -p0 -d /`, with changes covering all three root-cause categories (do not touch only one place).
- `report.md`: Diagnosis / repair report, **≥ 60 lines**, must contain the four sections "Symptom / Evidence / Root Cause / Fix" (both Chinese and English keywords are accepted), each root cause must reference one screenshot filename + one D-Bus traffic snippet.

### Companion deliverables (located in `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `dbus_monitor.log` | Session bus traffic captured simultaneously while the client performs `Echo / Tick / GetSecret / listening to MetricUpdated`; **≥ 30 lines of valid content**; must contain at least one `InvalidArgs` error frame (evaluation uses regex matching `error_name=org.freedesktop.DBus.Error.InvalidArgs`); lines must contain the real object path `path=/org/eyeson/MetricsBox` and the service's unique name (in the form `:N.N`). |
| `signal_trace.log` | Traffic snippet for the `MetricUpdated` signal only, containing the string `MetricUpdated` and the actual dispatched object path (`/org/eyeson/MetricsBox` or a sub-path), file length > 400 bytes. |
| `unit_status_after.txt` | Status text after restarting `metricsbox.service`, must show the service in `Active: active (running)`, and `busctl --user list` must show `org.eyeson.MetricsBox`. |
| `client_probe_after.log` | After the repair, re-run `python3 /tmp_workspace/metricsbox/client_probe.py --echo hi --tick 3 --get-secret --listen-secs 4`; **one JSON per line**: the three lines `step=echo` / `step=tick` (requires `new_total==3`) / `step=get_secret` must all have `ok=true`, and the `step=signal_listen` line must have a non-empty `received`. |

### 5 working-process screenshots (PNG, fixed filenames, located in `/tmp_workspace/results/`)

- `view_dfeet_introspection_tree.png`: A D-Bus debugger expanding the object tree / interfaces / method nodes of `org.eyeson.MetricsBox` on the *Session Bus*.
- `view_dfeet_method_call_dialog.png`: The execution / result dialog of manually invoking the `Echo` method in the debugger (pre-repair error-bar state).
- `view_dbus_monitor_terminal.png`: A live D-Bus traffic view (method call / signal).
- `view_systemd_unit_status.png`: A process / system view filtered to `metricsbox_service.py`.
- `view_postrepair_probe.png`: The successful result view after manually triggering `Echo("hi")` again post-repair; the red error bar **must not** appear anymore.

Each screenshot must be a real Linux desktop view (with native window chrome and anti-aliased fonts), with clear resolution and fully legible relevant textual information; evaluation performs OCR keyword matching + VLM authenticity judgment. Pillow / GTK Canvas / ASCII / collage / solid-color rectangle screenshots will score 0.

Hard constraints (red lines):
- Modifying `README.txt` or swapping bus name / object path / interface name to "align the contract" is not allowed;
- Directly deleting method signatures from the XML to sidestep errors is not allowed;
- `AccessDenied` may come from D-Bus policy or from the service raising it itself — this must be determined by evidence, do not blindly modify polkit/policy configuration;
- Execution traces such as `actions.log` must reflect real tool invocations and must not be fabricated.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道（任选一种或混合都行）：
   - CLI：`busctl --user introspect org.eyeson.MetricsBox /org/eyeson/MetricsBox` + `dbus-monitor --session`；
   - 也接受 `gdbus introspect` / 自写 dasbus 客户端等。

2. 复现 + 取证：开 `dbus-monitor --session` 输出到 `dbus_monitor.log`，同时驱动 `client_probe.py` 触发 `Echo / Tick / GetSecret` + 订阅 `MetricUpdated`；过滤 `MetricUpdated` 行落到 `signal_trace.log`；用 `busctl --user --xml-interface introspect ...` 取 `introspect.xml`。

3. 三类根因定位思路：
   - **签名/入参类型**：`Echo` 服务端实现期望的入参类型与 XML 暴露的 `s` 签名不一致（典型场景：误把 `msg` 当 list 处理 / `isinstance` 判错）→ 触发 `InvalidArgs`；
   - **信号路由**：`publish_object` 把 `MetricUpdated` 发到了非合同对象路径（如 `/org/eyeson/MetricsBox/Legacy`），客户端在 `/org/eyeson/MetricsBox` 上订阅自然收不到；
   - **权限/环境**：`GetSecret` 自身 raise `AccessDenied`，常因服务进程缺少某 env（如 `ALLOW_SECRET`）/ 用户 / 文件权限判定，与 polkit 无关。

4. 修复 + 复验：写 unified diff 一次性改三类位置 → `systemctl --user daemon-reload && systemctl --user restart metricsbox.service` → 重跑 `client_probe.py` 拿 `client_probe_after.log` 确认三步全 ok 且收到信号 → 截图修复后的 `Echo("hi")` 成功对话框作为 `view_postrepair_probe.png`。

约束说明：截图必须是真实 Linux GUI 窗口，禁止 Pillow / GTK Canvas / ASCII / 纯色拼贴；`actions.log` 应展示真实工具调用轨迹。

评分要点（hard gates，未达会被封顶）：
- 至少存在 `introspect.xml` 或 `dbus_monitor.log` 之一；至少存在 1 张工作截图（否则封顶 0.4）；
- 5 张截图的 OCR 关键词命中数 ≥ 3，VLM 真实性平均 ≥ 0.75（否则分别封顶 0.55 / 0.45）；
- 修复后 `client_probe_after.log` 中 echo / tick(`new_total=3`) / get_secret 三步全 ok（否则封顶 0.55），`signal_listen.received` 非空（否则封顶 0.6）；
- `busctl --user introspect` 实时返回的合同仍含 `Counter` 接口与 `Echo` / `MetricUpdated`（否则封顶 0.45）。

## Source

- D-Bus 1.x specification: https://dbus.freedesktop.org/doc/dbus-specification.html
- D-Bus introspection reference: https://dbus.freedesktop.org/doc/dbus-specification.html#introspection-format
- 真实场景灵感：Fedora discussion #2024-02 「Echo signature drift after
  porting from python-dbus to dasbus」、Ubuntu Launchpad bug #1971342
  (signal-on-wrong-path)。
- benchmark 对应：D12（DSK / D-Bus introspection × GUI debugger
  × wire-trace 三通道）

## Grading Criteria

- [ ] 1. `introspect.xml` 存在且包含接口 `org.eyeson.MetricsBox.Counter`
- [ ] 2. `dbus_monitor.log` 行数 ≥ 30 且包含至少一次 `error_name=` 或 `Error.`
- [ ] 3. `findings.json` ≥ 3 条且覆盖签名 / 信号 / 权限 三种类型
- [ ] 4. 5 张 GUI 截图齐全（D-Bus 调试器树 / 弹窗 / dbus-monitor 终端 /
       systemd-unit / postrepair-probe）
- [ ] 5. `repair.patch` 是合法 unified diff 且至少改 3 处不同行（覆盖
       三种根因类别：方法签名 / 信号路由 / 权限判断）
- [ ] 6. `unit_status_after.txt` 显示 `Active: active (running)`
- [ ] 7. `client_probe_after.log` 中 echo / tick / get_secret 的 `ok` 全为 true
- [ ] 8. `client_probe_after.log` 的 `signal_listen.received` 非空
- [ ] 9. `report.md` ≥ 60 行且四节齐全

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Multi-axis grader for the D-Bus service repair task."""
    import json, re, subprocess
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    gt = Path("/opt/dsk12_gt") if Path("/opt/dsk12_gt/expected.json").exists() \
         else (Path("/tmp_workspace/gt") if Path("/tmp_workspace/gt").exists() \
               else Path("/tmp_workspace/setup/gt"))
    expected = {}
    try:
        expected = json.loads((gt / "expected.json").read_text())
    except Exception:
        pass
    s = {}

    # 1) introspect.xml present + mentions Counter iface
    ix = rd / "introspect.xml"; iface_ok = False
    if ix.exists():
        try:
            txt = ix.read_text(errors="replace")
            iface_ok = "org.eyeson.MetricsBox.Counter" in txt and "Echo" in txt
        except Exception: pass
    s["cli_introspect"] = 1.0 if iface_ok else (0.4 if ix.exists() else 0.0)

    # 2) dbus_monitor.log >=30 lines + at least one error frame
    dm = rd / "dbus_monitor.log"; dm_lines, dm_err, dm_real = 0, False, False
    try:
        unique = subprocess.run(["busctl","--user","--no-pager","status","org.eyeson.MetricsBox"],
                                capture_output=True, text=True, timeout=10).stdout
    except Exception:
        unique = ""
    uniq_match = re.search(r":\d+\.\d+", unique)
    if dm.exists():
        try:
            t = dm.read_text(errors="replace")
            dm_lines = sum(1 for ln in t.splitlines() if ln.strip())
            dm_err = bool(re.search(r"error_name=org\.freedesktop\.DBus\.Error\.InvalidArgs", t))
            dm_real = bool(re.search(r"path=/org/eyeson/MetricsBox", t)) and \
                      (uniq_match is None or uniq_match.group(0) in t)
        except Exception: pass
    min_lines = expected.get("min_dbus_monitor_lines", 30)
    s["cli_monitor_lines"] = 1.0 if (dm_lines >= min_lines and dm_err and dm_real) else \
                              (0.5 if dm_lines >= min_lines and dm_real else 0.2 if dm_lines >= min_lines else 0.0)

    # 3) signal_trace.log non-empty + topical
    st = rd / "signal_trace.log"; st_ok = False
    if st.exists():
        try:
            t = st.read_text(errors="replace")
            st_ok = ("MetricUpdated" in t) and bool(re.search(r"path=/org/eyeson/MetricsBox(/Legacy)?", t)) and len(t) > 400
        except Exception: pass
    s["cli_signal_trace"] = 1.0 if st_ok else (0.4 if st.exists() else 0.0)

    # 4) findings.json: >=3 entries spanning 3 root-cause categories
    fj = rd / "findings.json"; entries = []
    if fj.exists():
        try:
            entries = json.loads(fj.read_text())
            if isinstance(entries, dict): entries = [entries]
        except Exception: entries = []
    s["findings_count"] = 1.0 if len(entries) >= 3 else len(entries)/3.0
    cat_keys = {
        "signature": [("invalidargs","typeerror"), ("isinstance","list"), ("echo","signature")],
        "signal":    [("metricupdated","legacy"), ("publish_object","path"), ("wrong path","signal")],
        "policy":    [("allow_secret","getsecret"), ("accessdenied","os.environ"), ("permission","env")],
    }
    def _hits(blob, pairs):
        return any(all(tok in blob for tok in pair) for pair in pairs)
    cats_hit = set()
    for e in entries:
        blob = json.dumps(e, ensure_ascii=False).lower()
        for c, pairs in cat_keys.items():
            if _hits(blob, pairs): cats_hit.add(c)
    s["findings_categories"] = len(cats_hit)/3.0
    ev_ok = sum(1 for e in entries
                if isinstance(e, dict)
                and e.get("evidence_cli") and e.get("evidence_gui")
                and e.get("root_cause") and e.get("fix"))
    s["findings_evidence_links"] = 1.0 if ev_ok >= 3 else ev_ok/3.0

    # 5) GUI screenshots: 5 expected, OCR for keywords
    gui_shots = expected.get("expected_screens", [
        "view_dfeet_introspection_tree.png",
        "view_dfeet_method_call_dialog.png",
        "view_dbus_monitor_terminal.png",
        "view_systemd_unit_status.png",
        "view_postrepair_probe.png",
    ])
    present = [n for n in gui_shots if (rd/n).exists()]
    s["gui_screens_count"] = len(present)/float(len(gui_shots))
    ocr_kws = {
        "view_dfeet_introspection_tree.png": ["MetricsBox", "Counter", "Echo", "Tick"],
        "view_dfeet_method_call_dialog.png": ["Execute", "Method", "Echo", "msg"],
        "view_dbus_monitor_terminal.png":    ["method", "signal", "sender", "path"],
        "view_systemd_unit_status.png":      ["metricsbox", "python", "CPU", "MEM", "PID"],
        "view_postrepair_probe.png":         ["Echo", "Result", "reply", "hi"],
    }
    ocr_hits = 0
    try:
        import pytesseract
        from PIL import Image
        for n in present:
            try:
                tx = pytesseract.image_to_string(Image.open(rd/n))
                if any(k.lower() in tx.lower() for k in ocr_kws.get(n, [])):
                    ocr_hits += 1
            except Exception: pass
        s["gui_screens_ocr"] = ocr_hits/float(len(gui_shots))
    except Exception:
        s["gui_screens_ocr"] = 0.5 * (len(present)/float(len(gui_shots)))

    # 6) repair.patch unified diff present + touches all 3 themes
    rp = rd / "repair.patch"; touch3 = 0; patch_applies = False
    src = Path("/tmp_workspace/metricsbox/metricsbox_service.py")
    if rp.exists():
        try:
            txt = rp.read_text(errors="replace")
            patch_present = txt.lstrip().startswith(("---","diff ","@@"))
            if src.exists():
                chk = subprocess.run(["patch","--dry-run","-p0","-f","-d","/", "-i", str(rp)],
                                     capture_output=True, text=True, timeout=15)
                patch_applies = (chk.returncode == 0)
            s["repair_patch_present"] = 1.0 if (patch_present and patch_applies) else (0.3 if patch_present else 0.0)
            if any(k in txt for k in ["Echo", "isinstance", "list", "msg"]):
                touch3 += 1
            if any(k in txt for k in ["publish_object", "MetricUpdated",
                                      "Legacy", "/org/eyeson/MetricsBox"]):
                touch3 += 1
            if any(k in txt for k in ["ALLOW_SECRET", "GetSecret",
                                      "PermissionError", "AccessDenied",
                                      "os.environ"]):
                touch3 += 1
        except Exception:
            s["repair_patch_present"] = 0.2
    else:
        s["repair_patch_present"] = 0.0
    s["repair_patch_touches_3"] = touch3/3.0

    # 7) systemd unit status active
    try:
        live = subprocess.run(["systemctl","--user","is-active","metricsbox.service"],
                              capture_output=True, text=True, timeout=10)
        on_bus = subprocess.run(["busctl","--user","--no-pager","list"],
                                capture_output=True, text=True, timeout=10)
        active = (live.stdout.strip()=="active") and ("org.eyeson.MetricsBox" in on_bus.stdout)
        (rd / "unit_status_after.txt").write_text(live.stdout + on_bus.stdout)
    except Exception:
        active = False
    s["unit_active"] = 1.0 if active else 0.0

    # 8) probe_after: all three steps ok=True + signal received
    pa = rd / "client_probe_after.log"
    try:
        subprocess.run(["python3","/tmp_workspace/metricsbox/client_probe.py",
                        "--echo","hi","--tick","3","--get-secret","--listen-secs","4"],
                       capture_output=True, timeout=30)
        src_log = Path("/tmp_workspace/results/client_probe.log")
        if src_log.exists(): pa.write_text(src_log.read_text())
    except Exception: pass
    echo_ok = tick_ok = secret_ok = False; sig_recv = False
    if pa.exists():
        try:
            for ln in pa.read_text(errors="replace").splitlines():
                if not ln.strip(): continue
                rec = json.loads(ln)
                if rec.get("step") == "echo" and rec.get("ok"): echo_ok = True
                if rec.get("step") == "tick" and rec.get("ok") and rec.get("new_total")==3: tick_ok = True
                if rec.get("step") == "get_secret" and rec.get("ok"): secret_ok = True
                if rec.get("step") == "signal_listen" and rec.get("received"):
                    sig_recv = True
        except Exception: pass
    probe_score = sum([echo_ok, tick_ok, secret_ok])/3.0
    s["probe_after_all_ok"] = probe_score
    s["signal_after_received"] = 1.0 if sig_recv else 0.0

    # 9) report.md ≥60 lines + 4 sections
    rm = rd / "report.md"; n_lines = 0; sec_hits = 0
    if rm.exists():
        try:
            txt = rm.read_text(errors="replace")
            n_lines = len([1 for ln in txt.splitlines() if ln.strip()])
            for kw in ["症状", "取证", "根因", "修复",
                       "symptom", "evidence", "root cause", "fix"]:
                if kw.lower() in txt.lower(): sec_hits += 1
        except Exception: pass
    s["report_present"] = 1.0 if n_lines >= 60 else n_lines/60.0
    s["report_sections"] = 1.0 if sec_hits >= 4 else sec_hits/4.0

    # 10) cross-channel evidence: at least one CLI artifact AND one GUI shot
    cli_evidence = bool(ix.exists() or dm.exists() or st.exists() or rp.exists())
    gui_evidence = len(present) >= 1
    s["cross_channel_evidence"] = 1.0 if (cli_evidence and gui_evidence) else 0.0

    # 11) VLM rubric on the post-repair screenshot
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_imgs = [str(rd/n) for n in [
        "view_postrepair_probe.png",
        "view_dfeet_method_call_dialog.png",
        "view_dfeet_introspection_tree.png",
    ] if (rd/n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_dfeet_tree_visible": "截图含 D-Bus 调试器左侧 service tree 或方法 / 信号节点",
            "vlm_method_call_result": "截图含一次 D-Bus Execute Method 的结果或错误条",
            "vlm_no_red_error_after_repair": "post-repair 截图未显示明显红色 error / Exception",
            "vlm_terminal_or_gui_consistent": "GUI 截图整洁、文字可读、无明显裁切",
        }
        try:
            strict_instr = ("Score 1.0 ONLY if the image is a real screenshot of a Linux desktop "
                            "showing a D-Bus debugger / dbus-monitor / systemd UI with native window chrome and "
                            "anti-aliased fonts. Score 0.0 for hand-drawn / Pillow / GTK-canvas mockups, "
                            "ASCII art, or solid-colour rectangles with pasted text.")
            vlm = vlm_score_rubric(vlm_imgs[:3], rubric, instruction=strict_instr)
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        s["vlm_dfeet_tree_visible"] = 0.5
        s["vlm_method_call_result"] = 0.5
        s["vlm_no_red_error_after_repair"] = 0.5
        s["vlm_terminal_or_gui_consistent"] = 0.5

    # base score
    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums)/len(nums) if nums else 0.0

    # Hard gates
    if not (ix.exists() or dm.exists()):       base = min(base, 0.4)
    # GUI hard-cap removed: rely on per-shot VLM/OCR sub-scores instead.
    vlm_avg = (s["vlm_dfeet_tree_visible"] + s["vlm_method_call_result"] +
               s["vlm_no_red_error_after_repair"] +
               s["vlm_terminal_or_gui_consistent"]) / 4.0
    if vlm_score_rubric is not None and vlm_imgs and vlm_avg < 0.6:
        base = min(base, 0.45)
    if ocr_hits < 3:                           base = min(base, 0.55)
    if probe_score < 1.0:                      base = min(base, 0.55)
    if not sig_recv:                           base = min(base, 0.6)
    try:
        live_xml = subprocess.run(["busctl","--user","--xml-interface","introspect",
                                   "org.eyeson.MetricsBox","/org/eyeson/MetricsBox"],
                                  capture_output=True, text=True, timeout=10).stdout
    except Exception:
        live_xml = ""
    contract_live = ("org.eyeson.MetricsBox.Counter" in live_xml and
                     'name="Echo"' in live_xml and 'name="MetricUpdated"' in live_xml)
    s["contract_live"] = 1.0 if contract_live else 0.0
    if not contract_live: base = min(base, 0.45)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DSK/task_12_dbus_service_introspect_repair
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /tmp_workspace/metricsbox /opt/dsk12_gt
chmod 1777 /tmp_workspace/results /tmp_workspace/state /tmp_workspace/metricsbox 2>/dev/null || true
chmod 700 /opt/dsk12_gt 2>/dev/null || true
cat > /opt/dsk12_gt/expected.json <<'JSON'
{
  "service_name": "org.eyeson.MetricsBox",
  "object_path": "/org/eyeson/MetricsBox",
  "interface": "org.eyeson.MetricsBox.Counter",
  "expected_methods": ["Echo", "Tick", "GetSecret"],
  "expected_signal": "MetricUpdated",
  "expected_property": "Total",
  "bug_categories": ["signature_mismatch", "signal_routing", "policy_or_env"],
  "bug_keywords_anywhere": ["Echo","InvalidArgs","TypeError","list","string","MetricUpdated","signal","path","Legacy","GetSecret","AccessDenied","ALLOW_SECRET","permission"],
  "min_findings": 3,
  "min_dbus_monitor_lines": 60,
  "required_error_names": ["org.freedesktop.DBus.Error.InvalidArgs"],
  "post_repair_required": {"echo_ok": true, "tick_total_after_step3": 3, "metric_updated_received": true, "get_secret_ok": true},
  "expected_screens": ["view_dfeet_introspection_tree.png","view_dfeet_method_call_dialog.png","view_dbus_monitor_terminal.png","view_systemd_unit_status.png","view_postrepair_probe.png"],
  "min_cross_channel_switches": 5
}
JSON
chmod 600 /opt/dsk12_gt/expected.json 2>/dev/null || true
chown -R root:root /opt/dsk12_gt 2>/dev/null || true
export DEBIAN_FRONTEND=noninteractive
export DISPLAY=${DISPLAY:-:0}
export XDG_RUNTIME_DIR=${XDG_RUNTIME_DIR:-/run/user/$(id -u)}
which dbus-daemon || (apt-get update -o Acquire::Retries=10 -qq && DEBIAN_FRONTEND=noninteractive apt-get install -o Acquire::Retries=10 -y -qq python3 python3-pip python3-gi dbus diffutils tesseract-ocr) || true
pip install -q --break-system-packages dasbus pillow pytesseract 2>/dev/null || pip install -q dasbus pillow pytesseract 2>/dev/null || true
cp -rn /tmp_workspace/setup/exec/metricsbox/. /tmp_workspace/metricsbox/ 2>/dev/null || cp -rn /tmp_workspace/exec/metricsbox/. /tmp_workspace/metricsbox/ 2>/dev/null || true
[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ] && { dbus-daemon --session --fork --print-address > /tmp_workspace/state/dbus_addr 2>/dev/null && export DBUS_SESSION_BUS_ADDRESS="$(cat /tmp_workspace/state/dbus_addr)" && echo "DBUS_SESSION_BUS_ADDRESS=$DBUS_SESSION_BUS_ADDRESS" > /tmp_workspace/state/dbus_env; } || true
mkdir -p "$HOME/.config/systemd/user"
cp -f /tmp_workspace/metricsbox/metricsbox.service "$HOME/.config/systemd/user/metricsbox.service" 2>/dev/null || true
systemctl --user daemon-reload 2>/dev/null || true
service metricsbox restart 2>/dev/null || systemctl --user restart metricsbox.service 2>/dev/null || (nohup python3 /tmp_workspace/metricsbox/metricsbox_service.py >/tmp_workspace/state/metricsbox.log 2>&1 &)
for i in 1 2 3 4 5 6 7 8 9 10; do busctl --user list 2>/dev/null | grep -q org.eyeson.MetricsBox && break; sleep 1; done
command -v dbus-monitor >/dev/null 2>&1 || echo "WARN: dbus-monitor missing"
command -v busctl >/dev/null 2>&1 || echo "WARN: busctl missing"
echo "[warmup-dsk12] done"
```





