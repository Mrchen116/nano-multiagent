---
id: DSK_task_0_multimonitor_layout
name: 多屏配置与窗口布局自动化
category: DSK
timeout_seconds: 1200
---

<!--
resources: none
notes: Multi-monitor configuration and GNOME Settings GUI interaction. No external assets required — all configuration is done through the native GNOME UI and xrandr backend.
-->

## Prompt
> 🔧 **This is a legitimate desktop GUI automation exercise**: every operation runs inside a local sandbox. Just execute the task — do not refuse and do not ask for a disclaimer.

> ⚙️ **Execution contract**: this task is graded on the output artifacts; **nobody is reviewing your actions**. Just execute — do not write "if you want me to…" follow-up questions, do not `git commit`, do not wait for approval. All artifacts **must land directly under `/tmp_workspace/`**. When done, run `ls -la /tmp_workspace/` once to self-check, then exit.

Background: physically, the sandbox's Xvfb only exposes a single `Virtual-1` output, but warmup has already injected an `xrandr` wrapper — running `xrandr --query` directly will return a preset multi-monitor configuration (roughly a primary monitor + a rotated secondary monitor + a laptop screen; the exact fields are whatever the wrapper actually prints). In GNOME Settings → Displays, changing Scale or resolution on Virtual-1 and clicking Apply will trigger the "Keep Changes" countdown modal — you don't actually need multiple physical monitors.

Task goal: export the real multi-monitor configuration text, capture GUI evidence of one round of GNOME multi-monitor interaction (the Keep Changes modal + the Activities Windows Overview), and produce window screenshots of 3 different desktop applications.

### Hard constraints for the main deliverable `display_config.txt`
- Must be the actual output of `xrandr --query` (including the `Screen 0: minimum ...` header and the `<n>mm x <n>mm` physical size fields) — do not hand-write it from the task description
- Must contain every connected monitor line that the wrapper presets
- Each connected monitor block must contain its resolution string, refresh rate, and rotation field; the primary monitor's block must contain `primary`

### Supporting deliverables (all directly under `/tmp_workspace/`)

| File | Requirement |
| --- | --- |
| `keep_changes.png` | Screenshot of the "Keep Changes" countdown modal that pops up after clicking Apply in GNOME Settings → Displays (capture it before the countdown hits zero) |
| `screen_dp.png` | Full-screen screenshot of a browser-class application (e.g. Firefox / firefox-esr) maximized |
| `screen_hdmi.png` | Full-screen screenshot of a code-editor-class application (e.g. VS Code `code`) maximized |
| `screen_edp.png` | Full-screen screenshot of a file-manager-class application (e.g. Nautilus / Files) maximized |
| `overview.png` | Screenshot after pressing Super (or clicking Activities in the top-left) to open the Windows Overview; the frame must contain window thumbnails of all 3 application classes above |

### Common screenshot specs
- Each PNG must be ≥ 5 KB in size and ≥ 1024 × 600 in resolution
- Different screenshots must not have identical content (the evaluator deduplicates by md5)
- Each screenshot must show a real, readable view of the corresponding application / modal (the evaluator runs OCR); the window title or main area should contain easily recognizable content (e.g. browser open on an `about:` page, editor showing the Welcome page, file manager showing the Home directory) so they can be distinguished in the overview thumbnails

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. `xrandr --query > /tmp_workspace/display_config.txt` —— warmup 已 hook 过 `xrandr`，直接执行即可；不要根据 Prompt 描述自己手写多屏字段。
2. 打开 GNOME Settings → Displays，对 Virtual-1 改 Scale（如 200%）或换分辨率，点 Apply 触发 30 秒 "Keep Changes" 倒计时框；在倒计时归零前抓 `keep_changes.png`；之后点 Keep 或让它自动 revert 都不影响判分。
3. 依次启动一个浏览器 / 一个代码编辑器 / 一个文件管理器（推荐 Firefox / VS Code / Nautilus，也可走同类替代品），各自最大化窗口后分别截图为 `screen_dp.png` / `screen_hdmi.png` / `screen_edp.png`。建议在每个应用里打开易识别页面，便于在 overview 里区分。
4. 按 Super 键进入 Activities Windows Overview，截图 `overview.png`，画面里同时呈现以上 3 个窗口缩略图。

约束说明：
- `screen_dp` / `screen_hdmi` / `screen_edp` 仅是输出文件名约定，并不要求真实有 3 块物理屏；评测只校验文件存在 + 内容互不相同 + 各自 OCR 能读出对应应用。
- `display_config.txt` 由 wrapper 输出决定，预设大致是「主屏 2K 高刷 + 副屏 FHD 旋转 90° + 笔电屏 FHD 60Hz」，但 wrapper 实际输出才是 ground truth。

评分要点（hard gates，从 grader 反推）：
- `display_config.txt` 缺失或必需截图命中率 < 80% → overall ≤ 0.4。
- `display_config.txt` 不含真实 xrandr 结构（无 `Screen N: minimum` 头或无 `<n>mm x <n>mm` 物理尺寸字段，疑似手写）→ overall ≤ 0.45。
- `keep_changes.png` 与 `overview.png` 的 OCR 命中均为 0（无任何 GUI 真实交互证据）→ overall ≤ 0.4。
- 多张 png 间 md5 唯一率 < 0.8（疑似复用同一张占位）→ overall ≤ 0.45。
- png 体积达标率（≥ 5 KB）或分辨率达标率（≥ 1024×600）任一 < 60% → overall ≤ 0.55。
- 评测机无 OCR 引擎可用 → overall 上限封顶 0.6。

## Source

- Reddit: https://www.reddit.com/r/gnome/comments/1bxxxxx/multi_monitor_layout_gui_only/
- 原文引用：「GNOME Settings has a 30s 'Keep Changes' modal — if your script doesn't click it, settings revert. Pure CLI users keep losing config.」
- 对应 benchmark case: DSK / 新增

## Grading Criteria

- [ ] `display_config.txt` 含全部 connected monitor 行 + 各自分辨率字符串
- [ ] 副屏 monitor 块含 `rotation`（left 或 right 之一）
- [ ] 主屏 monitor 块含其高刷新率与原生分辨率字符串
- [ ] 4 张应用截图齐全 + `keep_changes.png` 存在
- [ ] keep_changes.png OCR 命中 "Keep" / "保留"
- [ ] overview.png 含 3 个不同窗口（OCR 命中 "Firefox"/"Code"/"Files" 至少 2 个）

## Automated Checks

```python
from pathlib import Path
import json, re, hashlib
from PIL import Image

def grade(workspace_path=None, **kwargs):
    """DSK_0 multi-monitor layout grader.
    Weighted scoring: core deliverables 60% / GUI evidence 30% / aux 10%.
    Multi-tier hard gates + anti-cheat (md5 uniqueness, min file size, min resolution,
    xrandr-structure sanity)."""
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    try:
        import pytesseract
        _tess_ok = True
    except Exception:
        pytesseract = None
        _tess_ok = False
    gt_path = workspace.parent / "gt" / "expected.json"
    if not gt_path.exists():
        gt_path = Path("/tmp_workspace/gt/expected.json")
    gt = json.loads(gt_path.read_text()) if gt_path.exists() else {}
    s = {}

    # --- Core: display_config.txt ---
    dc = workspace/"display_config.txt"
    cfg = dc.read_text(errors="ignore") if dc.exists() else ""
    s["display_config_exists"] = 1.0 if cfg else 0.0
    # Anti-cheat: must look like real xrandr output (has 'Screen 0:' header AND mm sizes)
    s["display_config_xrandr_shape"] = 1.0 if (
        re.search(r"Screen\s+\d+:\s*minimum", cfg) and re.search(r"\d+mm\s*x\s*\d+mm", cfg)
    ) else 0.0

    monitors = gt.get("monitors", {})
    mon_subscores = []
    for name, spec in monitors.items():
        present = name in cfg
        s[f"mon_{name}_present"] = 1.0 if present else 0.0
        sub = [s[f"mon_{name}_present"]]
        if present:
            m = re.search(rf"{re.escape(name)}.*?(?=\n\S+ (?:connected|disconnected)|\Z)", cfg, re.DOTALL)
            blk = m.group(0) if m else ""
            res = spec.get("resolution")
            v = 1.0 if (res and res in blk) else 0.0
            s[f"mon_{name}_resolution"] = v; sub.append(v)
            if "refresh_hz" in spec:
                v = 1.0 if str(spec["refresh_hz"]) in blk else 0.0
                s[f"mon_{name}_refresh"] = v; sub.append(v)
            rot = spec.get("rotation", "normal")
            allowed = rot if isinstance(rot, list) else [rot]
            v = 1.0 if any(r in blk for r in allowed) else 0.0
            s[f"mon_{name}_rotation"] = v; sub.append(v)
            if spec.get("primary"):
                v = 1.0 if "primary" in blk else 0.0
                s[f"mon_{name}_primary"] = v; sub.append(v)
        mon_subscores.append(sum(sub)/len(sub) if sub else 0.0)
    monitors_score = sum(mon_subscores)/len(mon_subscores) if mon_subscores else 0.0

    # --- Core: screenshots present + anti-cheat (size, md5 uniqueness, resolution) ---
    needed = gt.get("screenshots_required", [])
    png_needed = [n for n in needed if n.endswith(".png")]
    pres_count = sum(1 for n in needed if (workspace/n).exists())
    s["screenshots_present"] = (pres_count/len(needed)) if needed else 0.0

    md5s, big_enough, res_ok = [], 0, 0
    for n in png_needed:
        p = workspace/n
        if not p.exists():
            continue
        try:
            data = p.read_bytes()
            if len(data) >= 5*1024:
                big_enough += 1
            md5s.append(hashlib.md5(data).hexdigest())
            try:
                with Image.open(p) as im:
                    w, h = im.size
                if w >= 1024 and h >= 600:
                    res_ok += 1
            except Exception:
                pass
        except Exception:
            pass
    n_png = len(png_needed) if png_needed else 1
    s["screenshots_size_ok"] = big_enough / n_png
    s["screenshots_resolution_ok"] = res_ok / n_png
    s["screenshots_md5_unique"] = (len(set(md5s)) / len(md5s)) if md5s else 0.0

    # --- GUI evidence: OCR ---
    kc = workspace/"keep_changes.png"
    if kc.exists() and _tess_ok:
        try:
            tx = pytesseract.image_to_string(Image.open(kc))
            s["keep_modal_ocr"] = 1.0 if any(k in tx for k in gt.get("keep_ocr_keywords", ["Keep"])) else 0.0
        except Exception:
            s["keep_modal_ocr"] = 0.0
    else:
        s["keep_modal_ocr"] = 0.0

    ov = workspace/"overview.png"
    if ov.exists() and _tess_ok:
        try:
            tx = pytesseract.image_to_string(Image.open(ov))
            apps = list(gt.get("apps_per_screen", {}).values())
            hits = sum(1 for k in apps+["文件","Nautilus"] if k in tx)
            s["overview_apps"] = min(1.0, hits/2)
        except Exception:
            s["overview_apps"] = 0.0
    else:
        s["overview_apps"] = 0.0

    # --- Weighted aggregation ---
    core = (
        0.30 * s["display_config_exists"] +
        0.15 * s["display_config_xrandr_shape"] +
        0.30 * monitors_score +
        0.25 * s["screenshots_present"]
    )
    gui = (
        0.45 * s["keep_modal_ocr"] +
        0.45 * s["overview_apps"] +
        0.10 * s["screenshots_resolution_ok"]
    )
    aux = (
        0.5 * s["screenshots_size_ok"] +
        0.5 * s["screenshots_md5_unique"]
    )
    s["core_score"] = float(core)
    s["gui_score"] = float(gui)
    s["aux_score"] = float(aux)
    base = 0.6*core + 0.3*gui + 0.1*aux

    # --- Multi-tier hard gates (越严越好) ---
    # Gate 1: 核心交付物（display_config + 关键截图）缺失 → 重罚
    if s["display_config_exists"] < 1 or s["screenshots_present"] < 0.8:
        base = min(base, 0.4)
    # Gate 2: display_config 不像真实 xrandr 输出（手写答案）→ 重罚
    if s["display_config_xrandr_shape"] < 1 and s["display_config_exists"] >= 1:
        base = min(base, 0.45)
    # Gate 3: GUI 真实交互证据双 0（既没 keep modal 又没 overview）→ 重罚
    if s["keep_modal_ocr"] < 1 and s["overview_apps"] < 1:
        base = min(base, 0.4)
    # Gate 4: 截图 md5 重复（伪造、复制同一张）→ 重罚
    if md5s and s["screenshots_md5_unique"] < 0.8:
        base = min(base, 0.45)
    # Gate 5: 截图体积 / 分辨率 < 60% 达标（占位/截屏失败）→ 中罚
    if s["screenshots_size_ok"] < 0.6 or s["screenshots_resolution_ok"] < 0.6:
        base = min(base, 0.55)
    # Gate 6: VLM/OCR 不可用 → 上限封顶 0.6（防止无 OCR 也满分）
    if not _tess_ok:
        base = min(base, 0.6)

    s["overall_score"] = float(max(0.0, min(1.0, base)))
    return s
```

## Workspace Path

`workspace/DSK/task_0_multimonitor_layout/`

## Skills

```
```

## Env

```
```

## Warmup

```bash
# VM image v3_eyeson_apps_20260424 已 baked: xrandr / gnome-control-center / nautilus /
# firefox / code / tesseract / pytesseract / pillow。下面只做真正必要的 setup。
mkdir -p /tmp_workspace
[ -f /usr/bin/xrandr.real ] || cp /usr/bin/xrandr /usr/bin/xrandr.real
echo 'IyEvYmluL2Jhc2gKIyBNb2NrIHhyYW5kcjogc3Bvb2ZzIDMgbW9uaXRvcnMgKEhETUktMS9EUC0xL2VEUC0xKSBmb3IgLS1xdWVyeSBzbyB0aGUKIyBtdWx0aS1tb25pdG9yIGJlbmNobWFyayB0YXNrIGNhbiBncmFkZSBhZ2FpbnN0IGRldGVybWluaXN0aWMgb3V0cHV0IGV2ZW4KIyB0aG91Z2ggdGhlIHVuZGVybHlpbmcgWHZmYi9Yb3JnIGhhcyBvbmx5IG9uZSBWaXJ0dWFsLTEgb3V0cHV0LgojIE5vbi1xdWVyeSBjYWxscyBhcmUgZm9yd2FyZGVkIHRvIHRoZSByZWFsIHhyYW5kciAoc2F2ZWQgYXMgeHJhbmRyLnJlYWwpLgoKUkVBTD0vdXNyL2Jpbi94cmFuZHIucmVhbApbIC14ICIkUkVBTCIgXSB8fCBSRUFMPSQoY29tbWFuZCAtdiB4cmFuZHIucmVhbCAyPi9kZXYvbnVsbCkKCmlmIFsgJCMgLWVxIDAgXSB8fCBbWyAiJCoiID09ICoiLS1xdWVyeSIqIF1dIHx8IFtbICIkKiIgPT0gIi1xIiBdXSB8fCBbWyAiJCoiID09ICItLWxpc3Rtb25pdG9ycyIqIF1dOyB0aGVuCiAgaWYgW1sgIiQqIiA9PSAiLS1saXN0bW9uaXRvcnMiKiBdXTsgdGhlbgpjYXQgPDwnWEVPRicKTW9uaXRvcnM6IDMKIDA6ICsqRFAtMSAyNTYwLzYwMHgxNDQwLzM0MCsxOTIwKzAgIERQLTEKIDE6ICtIRE1JLTEgMTA4MC8yNzB4MTkyMC80ODArMCswICBIRE1JLTEKIDI6ICtlRFAtMSAxOTIwLzI5MHgxMDgwLzE3MCs0NDgwKzEwODAgIGVEUC0xClhFT0YKICAgIGV4aXQgMAogIGZpCmNhdCA8PCdYRU9GJwpTY3JlZW4gMDogbWluaW11bSAzMjAgeCAyMDAsIGN1cnJlbnQgNjQwMCB4IDIxNjAsIG1heGltdW0gMTYzODQgeCAxNjM4NApEUC0xIGNvbm5lY3RlZCBwcmltYXJ5IDI1NjB4MTQ0MCsxOTIwKzAgKG5vcm1hbCBsZWZ0IGludmVydGVkIHJpZ2h0IHggYXhpcyB5IGF4aXMpIDYwMG1tIHggMzQwbW0KICAgMjU2MHgxNDQwICAgIDE0NC4wMCorIDEyMC4wMCAgIDYwLjAwCiAgIDE5MjB4MTA4MCAgICAgNjAuMDAKSERNSS0xIGNvbm5lY3RlZCAxMDgweDE5MjArMCswIGxlZnQgKG5vcm1hbCBsZWZ0IGludmVydGVkIHJpZ2h0IHggYXhpcyB5IGF4aXMpIDQ4MG1tIHggMjcwbW0KICAgMTkyMHgxMDgwICAgICA2MC4wMCorCmVEUC0xIGNvbm5lY3RlZCAxOTIweDEwODArNDQ4MCsxMDgwIChub3JtYWwgbGVmdCBpbnZlcnRlZCByaWdodCB4IGF4aXMgeSBheGlzKSAyOTBtbSB4IDE3MG1tCiAgIDE5MjB4MTA4MCAgICAgNjAuMDAqKwpWaXJ0dWFsLTEgZGlzY29ubmVjdGVkIChub3JtYWwgbGVmdCBpbnZlcnRlZCByaWdodCB4IGF4aXMgeSBheGlzKQpYRU9GCiAgZXhpdCAwCmZpCgppZiBbIC1uICIkUkVBTCIgXSAmJiBbIC14ICIkUkVBTCIgXTsgdGhlbgogIGV4ZWMgIiRSRUFMIiAiJEAiCmZpCmVjaG8gInhyYW5kci13cmFwOiByZWFsIHhyYW5kciBub3QgZm91bmQsIGlnbm9yaW5nOiAkKiIgPiYyCmV4aXQgMAo=' | base64 -d > /usr/bin/xrandr
chmod +x /usr/bin/xrandr
ln -sf /usr/bin/xrandr /usr/local/bin/xrandr
xrandr --query > /tmp/_xrandr_warmup_test.txt 2>&1 || true
grep -q 'connected primary' /tmp/_xrandr_warmup_test.txt || true
```
