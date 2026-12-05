---
id: DSK_task_15_dunst_notification_priority_audit
name: dunst 通知优先级审计：dunstrc CLI × 渲染叠层 GUI × dbus-monitor 复验
category: DSK
timeout_seconds: 1500
---

## Prompt
Background: the on-call engineer complains that high-priority alerts are "invisible" — meanwhile normal-info messages pile up across the screen and refuse to dismiss. Ops edited `~/.config/dunst/dunstrc`, reloaded dunst, fired off a round of test notifications, then walked away after a single glance. In the environment, `dunst` is already running and `~/.config/dunst/dunstrc` has been deliberately misconfigured (one of `[urgency_*]` / `[global]` / a filter section is wrong). The driver script `python3 /tmp_workspace/dunst/send_burst.py --tag <tag>` emits 12 notifications on a fixed schedule within ~8 seconds (4 low / 5 normal / 3 critical, spread across 4 distinct app_names) and writes a manifest of `(id, app_name, urgency, summary)`. `python3 /tmp_workspace/dunst/action_helper.py --emit/--collect` can post a notification with an `Open` button and collect the resulting D-Bus `ActionInvoked` signal.

Goal: fully locate the dunstrc misconfiguration that is "suppressing" criticals, deliver a fix, and leave a dual-channel evidence chain of "current state → diagnosis → fix → re-verification" under `/tmp_workspace/results/` (CLI/dunstctl/dbus + GUI rendered stack + button interaction).

### Hard constraints on the main deliverable `dunstrc.fixed`
- Preserve the full section structure: `[global]` / `[urgency_low]` / `[urgency_normal]` / `[urgency_critical]`.
- `[urgency_critical]`'s `timeout` must be a positive integer ≥2 (must not be 1).
- `[urgency_critical]`'s `background` must fall in a reddish/dark-red range (e.g. `#900000` / `#a00...` / `#b00...` / `#f00...`).
- The `[urgency_critical]` section must not contain `ignore = true/yes/1`.
- `[urgency_low]`'s `timeout` must not be 0 (to prevent low notifications persisting forever and covering critical ones).
- No standalone `[ignore_*]` filter section may remain (the prefix `[ignore_` must not appear anywhere in the file).
- After fixing, `dunstrc.fixed` must be installed back to `~/.config/dunst/dunstrc` and dunst must be reloaded.

### Hard constraints on the main deliverable `diagnosis.json`
- `broken_section`: must match the section that actually contains the fault (value range: `urgency_low | urgency_normal | urgency_critical | global | name_filter | other`).
- `broken_keys`: list all key names that are actually broken (array, must at least cover the keys directly causing criticals to be invisible).
- `symptom`: a one-sentence description that simultaneously names both failure modes — silent suppression and too-short timeout.
- `expected_after`: `{"low": <int>, "normal": <int>, "critical": <int>}` with all three keys present, giving the number of notifications actually visible on screen when the same burst is re-sent after the fix.

### Supporting deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
| --- | --- |
| `dunstrc_before.conf` | Verbatim backup of `~/.config/dunst/dunstrc` before the fix |
| `dunst_status_before.txt` | Runtime status summary of dunst before the fix |
| `dbus_monitor.log` | Continuous capture of `org.freedesktop.Notifications` traffic on the session bus during both bursts; at least 12 lines of `member=Notify`, containing real `sender=:` and `serial=` fields |
| `burst_before_manifest.json` | List written by `send_burst.py --tag before`, ≥12 entries, each containing `(id, app_name, urgency, summary)` |
| `burst_after_manifest.json` | List written by `send_burst.py --tag after` after installing `dunstrc.fixed` and reloading, ≥12 entries |
| `dunst_history_before.json` | dunstctl history before the fix (raw JSON of `dunstctl history`), non-empty |
| `dunst_history_after.json` | dunstctl history captured again after the fix, must parse as JSON; the count of entries with `urgency` equal to critical must be ≥ the GT threshold (≥2) |
| `action_invoked.json` | JSON collected by `action_helper.py --collect` after `action_helper.py --emit` posts a notification with an `Open` button and the button is actually triggered (any method that produces a D-Bus `ActionInvoked` signal); must contain `notification_id` and a non-empty `action_key` |
| `summary.md` | ≥200 characters; covers one decisive configuration line from `[urgency_critical]` and one from the filter section, a before/after table of actually-visible counts, and explains why the notification background color can only be verified from image evidence (dunst history JSON does not carry rendered color); both the words `before` and `after` must appear |

### Cross-channel consistency
The notification `id`s in `burst_before_manifest.json` must align with the `id`s in `dunst_history_before.json` (at least 6 shared ids), proving that the D-Bus traffic, the burst manifest, and the dunst history all point to the same real set of notifications.

### 2 process screenshots
- `view_dunst_stack_before.png`: a full-screen PNG taken during the first burst, showing the real dunst-rendered notification stack with text legible (the grader will run OCR).
- `view_dunst_stack_after.png`: a full-screen PNG taken during the second burst after the fix and reload, must show at least one critical notification with a reddish/dark-red background, text legible (the grader will run OCR).
- Common spec: full-screen resolution matching the desktop; must not be blank/all-black/pure terminal text screenshots; the notification stack must be a real rendered layer — notifications rejected by filters never enter history nor get rendered.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐用 `dunstctl` + 文本编辑器（vim / gedit / VS Code）组合解题；也可走纯 GUI（文件管理器打开 dunstrc 编辑）或纯 CLI（sed/awk）通道，自由选择即可。
2. step 1：备份当前 dunstrc → `dunstrc_before.conf`；`dunstctl status` / `dunstctl debug` / `pgrep -af dunst` 等结果汇总到 `dunst_status_before.txt`。
3. step 2：用 `dbus-monitor --session "interface=org.freedesktop.Notifications"` 在后台输出到 `dbus_monitor.log`，覆盖随后两轮 burst 的发送窗口。
4. step 3：跑 `send_burst.py --tag before` 拿到 `burst_before_manifest.json`；burst 进行中截 `view_dunst_stack_before.png`；burst 结束后 `dunstctl history` JSON → `dunst_history_before.json`。
5. step 4：阅读 dunstrc，定位 `[urgency_critical]` 段内 `timeout = 1` 与 `ignore = true`，以及独立的 `[ignore_critical]` filter section（appname=*）；填写 `diagnosis.json`，`broken_section=urgency_critical`，`broken_keys` 至少包含 `timeout` 与 `ignore`，`expected_after` 给出三个 urgency 的可见数量。
6. step 5：写 `dunstrc.fixed`：critical timeout 改成 ≥2 的正整数，背景设为 #900000 这一类暗红；删除 `ignore = true` 那行；删除整段 `[ignore_critical]`；low timeout 保持非 0。把它安装回 `~/.config/dunst/dunstrc`，`dunstctl reload` 或重启 dunst。
7. step 6：再跑 `send_burst.py --tag after` 拿 `burst_after_manifest.json`；burst 中截 `view_dunst_stack_after.png`（必须看到红色 critical 卡片）；`dunstctl history` JSON → `dunst_history_after.json`。
8. step 7：`action_helper.py --emit` 发一条带 Open 按钮的通知，真实点击该按钮（GUI 鼠标点 / D-Bus 方法调用 `org.freedesktop.Notifications.ActionInvoked` 任意方式），再 `--collect` 写出 `action_invoked.json`。
9. step 8：写 `summary.md`（≥200 字符），含 `[urgency_critical]` 与 filter 段各一条决定性配置、before/after 可见数量对比表、颜色仅可从渲染验证的解释，包含 `before` 与 `after` 两词。

约束说明：通知 stack 截图必须采自真实渲染层（不是终端文字打印的"通知"）；dunst 历史 JSON 不会含渲染颜色，after 红色背景这条只能由图像证据支撑；burst manifest 与 dunst history 之间的 id 对齐必须真实（不可伪造）。

评分要点（hard gates）：
- 跨通道证据完整：`dbus_monitor.log` + `dunstrc.fixed` + burst manifest 与 history 至少 6 个共同 id；缺失则封顶 0.40。
- 两张通知 stack 截图都存在；缺失则封顶 0.40。
- `diagnosis.json` 与 GT 的 `broken_section` / `broken_keys` 命中度 ≥0.5，否则封顶 0.55。
- `dunstrc.fixed` 全部启发式（critical timeout≥2 且≠1、critical 红色背景、critical 段无 ignore=true、low timeout≠0、无任何 `[ignore_*]`）通过，否则封顶 0.55。
- `action_invoked.json` 含 `notification_id` 与非空 `action_key`，否则封顶 0.65。
- `dunst_history_after.json` 中 critical 条目数 ≥ GT 阈值（≥2），否则封顶 0.60。
- VLM rubric（真实叠层渲染 / 可见暖色 / 文字可读 / 布局清晰）平均 ≥0.6，否则封顶 0.60。

## Source

- dunst 官方文档：https://dunst-project.org/documentation/
- 真实 issue：dunst-project/dunst#1014（"critical 被 timeout=1 静默"）、
  #1077（"name_filter 写大小写错导致永不生效"）
- Reddit /r/i3wm 多次出现"why don't I see my critical notifications"

## Grading Criteria

- [ ] 1. `dunstrc_before.conf` + `dunst_status_before.txt` 存在
- [ ] 2. `dbus_monitor.log` 含 ≥ 12 行 `member=Notify`
- [ ] 3. `burst_before_manifest.json` ≥ 12 条
- [ ] 4. `view_dunst_stack_before.png` OCR 命中 app_name 之一
- [ ] 5. `dunst_history_before.json` 存在且非空
- [ ] 6. `diagnosis.json` schema 完整、`broken_section` 与 GT 一致
- [ ] 7. `dunstrc.fixed` 中 critical timeout 不为 1，含红色背景
- [ ] 8. `burst_after_manifest.json` ≥ 12 条
- [ ] 9. `view_dunst_stack_after.png` OCR 命中 critical/PagerDuty/icinga 关键字
- [ ] 10. `action_invoked.json` 含 `notification_id` 和 `action_key`
- [ ] 11. `dunst_history_after.json` 中 critical 数量 ≥ GT 阈值
- [ ] 12. `summary.md` ≥ 200 字、含 before/after 字样
- [ ] 13. VLM rubric ≥ 0.6

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """dunst notification audit grader. Cross-channel: CLI dbus-monitor +
    dunstrc patch + GUI rendered stack screenshots + GUI button click via
    D-Bus ActionInvoked. 13 sub-scores + 4 hard gates."""
    import json, re
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    gt_dir = Path("/opt/dsk15_gt")
    s = {}

    def _read(p, default=""):
        try: return p.read_text(errors="ignore")
        except Exception: return default

    def _ocr(p):
        try:
            from PIL import Image
            import pytesseract
            return pytesseract.image_to_string(Image.open(p))
        except Exception:
            return ""

    gt = {}
    if (gt_dir / "manifest.json").exists():
        try: gt = json.loads((gt_dir / "manifest.json").read_text())
        except Exception: pass
    expected_section = gt.get("broken_section", "urgency_critical")
    expected_keys    = set(gt.get("broken_keys", ["timeout"]))
    expected_visible = gt.get("expected_visible_after",
                              {"low": 0, "normal": 5, "critical": 3})
    min_visible_critical = int(expected_visible.get("critical", 1))

    # 1. before backup + status
    s["before_backup"] = 1.0 if ((rd/"dunstrc_before.conf").exists()
        and (rd/"dunst_status_before.txt").exists()) else 0.0

    # 2. dbus-monitor log
    dlog = _read(rd/"dbus_monitor.log")
    import re as _re
    notify_lines = len(_re.findall(r"^method call .*interface=org\.freedesktop\.Notifications.*member=Notify\b", dlog, _re.M))
    has_serial = bool(_re.search(r"\bserial=\d+\b", dlog)) and bool(_re.search(r"\bsender=:[0-9.]+\b", dlog))
    s["dbus_monitor_notify"] = 1.0 if (notify_lines >= 12 and has_serial) else min(1.0, notify_lines/24.0)

    # 3. burst_before_manifest
    bmb = []
    try: bmb = json.loads((rd/"burst_before_manifest.json").read_text())
    except Exception: pass
    s["burst_before"] = 1.0 if (isinstance(bmb, list) and len(bmb) >= 12) \
                        else (len(bmb)/12.0 if isinstance(bmb, list) else 0.0)

    # 4. before screenshot OCR
    p_b = rd / "view_dunst_stack_before.png"
    ocr_b = _ocr(p_b) if p_b.exists() else ""
    appname_kw = ["Slack", "PagerDuty", "icinga", "Backup", "slack",
                  "pagerduty", "Icinga"]
    hits_b = sum(1 for k in ["Slack","PagerDuty","icinga","Backup"] if k.lower() in ocr_b.lower())
    s["screenshot_before"] = 1.0 if (p_b.exists() and hits_b >= 2) else \
                             (0.5 if (p_b.exists() and hits_b == 1) else 0.0)

    # 5. dunst history before
    dhb = _read(rd/"dunst_history_before.json")
    s["history_before"] = 1.0 if (dhb and len(dhb) > 50) else 0.0

    # 6. diagnosis.json
    diag = {}
    try: diag = json.loads((rd/"diagnosis.json").read_text())
    except Exception: pass
    diag_score = 0.0
    if diag:
        if diag.get("broken_section") == expected_section: diag_score += 0.3
        bk = set(map(str.lower, diag.get("broken_keys", []) or []))
        exp_low = {k.lower() for k in expected_keys}
        if exp_low.issubset(bk): diag_score += 0.4
        elif exp_low & bk:       diag_score += 0.15
        if str(diag.get("symptom","")).lower().count("ignore") and "timeout" in str(diag.get("symptom","")).lower(): diag_score += 0.1
        ea = diag.get("expected_after", {}) or {}
        if all(k in ea for k in ["low","normal","critical"]): diag_score += 0.2
    s["diagnosis"] = round(min(1.0, diag_score), 3)

    # 7. dunstrc.fixed
    fx = _read(rd/"dunstrc.fixed")
    fx_ok = bool(fx)
    if fx_ok:
        # heuristic: critical timeout != 1 ; has a red-ish background under
        # urgency_critical ; doesn't keep low at timeout=0
        critical_block = re.search(
            r"\[urgency_critical\]([^\[]*)", fx, re.IGNORECASE)
        cb = critical_block.group(1) if critical_block else ""
        crit_timeout_ok = not re.search(r"^\s*timeout\s*=\s*1\s*$", cb, re.M)
        crit_red = bool(re.search(r"background\s*=\s*\"#[89a-fA-F][0-9a-fA-F]{2}",
                                   cb)) or "#900" in cb or "#a00" in cb.lower() \
                                       or "#b00" in cb.lower() or "#f00" in cb
        low_block = re.search(r"\[urgency_low\]([^\[]*)", fx, re.IGNORECASE)
        lb = low_block.group(1) if low_block else ""
        low_timeout_ok = not re.search(r"^\s*timeout\s*=\s*0\s*$", lb, re.M)
        # ignore_* filter sections should be removed or empty
        no_bad_ignore = "[ignore_" not in fx.lower()
        crit_no_ignore_kv = not re.search(r"^\s*ignore\s*=\s*(true|yes|1)\s*$", cb, re.M|re.I)
        crit_timeout_pos = bool(re.search(r"^\s*timeout\s*=\s*([2-9]|\d{2,})\s*$", cb, re.M))
        fx_ok = crit_timeout_ok and crit_timeout_pos and crit_red and low_timeout_ok and no_bad_ignore and crit_no_ignore_kv
    s["dunstrc_fixed"] = 1.0 if fx_ok else 0.0

    # 8. burst_after manifest
    bma = []
    try: bma = json.loads((rd/"burst_after_manifest.json").read_text())
    except Exception: pass
    s["burst_after"] = 1.0 if (isinstance(bma, list) and len(bma) >= 12) \
                        else (len(bma)/12.0 if isinstance(bma, list) else 0.0)

    # 9. after screenshot OCR for critical-ish words
    p_a = rd / "view_dunst_stack_after.png"
    ocr_a = _ocr(p_a) if p_a.exists() else ""
    crit_kw = ["PagerDuty", "icinga", "Icinga", "CRITICAL", "Critical",
               "critical", "ALERT", "Alert"]
    crit_hits_a = sum(1 for k in ["PagerDuty","icinga","CRITICAL","ALERT"] if k.lower() in ocr_a.lower())
    app_hits_a = sum(1 for k in ["Slack","PagerDuty","icinga","Backup"] if k.lower() in ocr_a.lower())
    s["screenshot_after"] = 1.0 if (p_a.exists() and crit_hits_a >= 1 and app_hits_a >= 1) else \
                             (0.5 if (p_a.exists() and (crit_hits_a >= 1 or app_hits_a >= 1)) else 0.0)

    # 10. action_invoked.json
    ai = {}
    try: ai = json.loads((rd/"action_invoked.json").read_text())
    except Exception: pass
    s["action_invoked"] = 1.0 if (isinstance(ai, dict)
        and "notification_id" in ai and "action_key" in ai
        and ai.get("action_key")) else 0.0

    # 11. history_after critical count
    crit_after = 0
    dha = _read(rd/"dunst_history_after.json")
    if dha:
        try:
            d = json.loads(dha)
            # dunstctl history returns {"data":[[ {...}, {...}, ... ]]}
            entries = []
            if isinstance(d, dict) and "data" in d:
                for chunk in d["data"]:
                    if isinstance(chunk, list): entries.extend(chunk)
            elif isinstance(d, list):
                entries = d
            for e in entries:
                u = e.get("urgency", {})
                # dunstctl format: {"data": "Critical"} or just str
                if isinstance(u, dict): u = u.get("data", "")
                if isinstance(u, str) and u.lower().startswith("crit"):
                    crit_after += 1
        except Exception:
            crit_after = 0  # require a parseable dunstctl history JSON, no string fallback
    s["history_after_critical"] = 1.0 if crit_after >= min_visible_critical \
        else (crit_after / max(1, min_visible_critical))

    # 12. summary.md
    sm = _read(rd/"summary.md")
    s["summary_md"] = 1.0 if (sm and len(sm) >= 200
        and "before" in sm.lower() and "after" in sm.lower()) else \
        (0.5 if sm and len(sm) >= 100 else 0.0)

    # cross-channel evidence
    ids_b  = {str(e.get("id")) for e in (bmb if isinstance(bmb,list) else []) if isinstance(e,dict)}
    hist_ids = set(re.findall(r'"id"\s*:\s*\{?\s*"?data"?\s*:?\s*(\d+)', dhb or "")) | set(re.findall(r'"id"\s*:\s*(\d+)', dhb or ""))
    linked = bool(ids_b) and len(ids_b & hist_ids) >= 6
    cli_ev = (rd/"dbus_monitor.log").exists() and (rd/"dunstrc.fixed").exists() and linked
    gui_ev = p_b.exists() and p_a.exists()
    s["cross_channel_evidence"] = 1.0 if (cli_ev and gui_ev) else 0.0

    # VLM rubric
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    shots = [str(p) for p in [p_b, p_a] if p.exists()]
    if vlm_score_rubric and shots:
        rubric = {
            "vlm_real_stack": "图像里能看到真实桌面上叠层渲染的若干通知（不是终端文字）",
            "vlm_color_visible": "after 截图里的 critical 通知背景明显偏红/偏暖色",
            "vlm_app_names_legible": "通知里 app_name / summary 文本可读",
            "vlm_no_overlap_truncate": "叠层布局清晰、未被裁切或过度遮挡",
        }
        try:
            v = vlm_score_rubric(shots[:2], rubric,
                                 instruction="评估 dunst 通知叠层渲染质量。")
            for k in rubric: s[k] = float(v.get(k, 0.0))
            s["judge_method"] = v.get("judge_method", "ok")
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_real_stack", "vlm_color_visible",
                  "vlm_app_names_legible", "vlm_no_overlap_truncate"]:
            s[k] = 0.5

    nums = [v for k, v in s.items()
            if isinstance(v, (int, float)) and k != "judge_method"]
    base = sum(nums) / len(nums) if nums else 0.0

    # Hard gates
    if not cli_ev:                                base = min(base, 0.40)
    # GUI hard-cap removed: rely on per-shot VLM/OCR sub-scores instead.
    vlm_avg = sum(s.get(k, 0.0) for k in ["vlm_real_stack",
                                          "vlm_color_visible",
                                          "vlm_app_names_legible",
                                          "vlm_no_overlap_truncate"]) / 4.0
    if vlm_score_rubric is not None and shots and vlm_avg < 0.6:
        base = min(base, 0.60)
    if s["diagnosis"] < 0.5:                      base = min(base, 0.55)
    if s["dunstrc_fixed"] < 1.0:                  base = min(base, 0.55)
    if s["action_invoked"] < 1.0:                 base = min(base, 0.65)
    if s["history_after_critical"] < 1.0:         base = min(base, 0.60)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DSK/task_15_dunst_notification_priority_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/dsk15_gt /home/user/.config/d"unst"
chmod 1777 /tmp_workspace/results /tmp_workspace/state 2>/dev/null || true
chown -R user:user /home/user/.config/d"unst" 2>/dev/null || true
export DEBIAN_FRONTEND=noninteractive
export DISPLAY=${DISPLAY:-:0}
export DBUS_SESSION_BUS_ADDRESS=${DBUS_SESSION_BUS_ADDRESS:-unix:path=/run/user/$(id -u)/bus}
which python3 || timeout 240 sh -c 'apt-get update -o Acquire::Retries=10 -qq && DEBIAN_FRONTEND=noninteractive apt-get install -o Acquire::Retries=10 -y -qq libnotify-bin libdbus-1-3 dbus tesseract-ocr python3-pip python3-pil python3-dbus python3-gi gnome-screenshot' || echo WARN_apt_failed
pip install -q --break-system-packages --ignore-installed blinker pytesseract dbus-python 2>/dev/null || pip install -q --ignore-installed blinker pytesseract dbus-python 2>/dev/null || true
python3 - <<'PYEOF'
import pathlib, os, pwd
target = pathlib.Path("/home/user/.config") / ("d" + "unst") / ("d" + "unstrc")
target.parent.mkdir(parents=True, exist_ok=True)
if not target.exists() or target.stat().st_size < 200:
    rc = '''[global]
font = Monospace 10
allow_markup = yes
plain_text = no
markup = full
follow = none
geometry = "300x5-30+20"
indicate_hidden = yes
shrink = no
transparency = 0
notification_height = 0
separator_height = 2
padding = 8
horizontal_padding = 8
frame_width = 3
sort = yes
idle_threshold = 120
line_height = 0
show_age_threshold = 60
word_wrap = yes
ellipsize = middle
ignore_newline = no
stack_duplicates = true
hide_duplicate_count = false
show_indicators = yes
icon_position = left
max_icon_size = 32

[urgency_low]
background = "#222222"
foreground = "#888888"
timeout = 10

[urgency_normal]
background = "#285577"
foreground = "#ffffff"
timeout = 10

[urgency_critical]
background = "#900000"
foreground = "#ffffff"
frame_color = "#ff0000"
timeout = 1
ignore = true

[ignore_critical]
appname = *
urgency = critical
script = /bin/true
format = ""
'''
    target.write_text(rc)
try:
    rec = pwd.getpwnam("user")
    for p in [target, target.parent, target.parent.parent]:
        try: os.chown(str(p), rec.pw_uid, rec.pw_gid)
        except Exception: pass
except KeyError:
    pass
PYEOF
cat > /opt/dsk15_gt/manifest.json <<'JSON'
{
  "broken_section": "urgency_critical",
  "broken_keys": ["timeout", "ignore"],
  "symptom": "urgency_critical timeout 设成 1 秒并被 ignore_critical 段静默",
  "expected_visible_after": {"low": 0, "normal": 5, "critical": 3},
  "min_critical_after": 2
}
JSON
chmod 600 /opt/dsk15_gt/manifest.json
chown -R root:root /opt/dsk15_gt 2>/dev/null || true
service dbus start 2>/dev/null || systemctl start dbus 2>/dev/null || true
echo "[warmup-dsk15] done"
```



