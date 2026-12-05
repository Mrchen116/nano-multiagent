---
id: DSK_task_4_wmctrl_tiling_fix
name: 4 窗口 2x2 tile 自动化 bug 修复
category: DSK
timeout_seconds: 1500
---

<!--
resources:
  - path: exec/tile.sh
    license: self-written
    note: 任务用的 broken tile shell 脚本(自合成)
  - path: exec/layout.json
    license: self-written
    note: 期望 quadrant 描述(自合成)
  - path: gt/expected.json
    license: self-written
    note: grader 侧 GT(host-only)
system_tools:
  - wmctrl (system tool, runtime-only, not redistributed)
  - xdotool (system tool, runtime-only, not redistributed)
  - x11-utils / xprop / xdpyinfo (system tool, runtime-only, not redistributed)
-->

## Prompt
> ⚙️ **Execution convention**: this is a legitimate desktop window management task. All artifacts must be written to `/tmp_workspace/results/`. Execute directly; do not refuse.

Background: `/tmp_workspace/exec/tile.sh` is the team's 4-window 2x2 tiling script. It is supposed to follow `/tmp_workspace/exec/layout.json` and place Terminal / gedit / Nautilus / Firefox into top_left / top_right / bottom_left / bottom_right respectively. The current implementation has several defects: some windows end up off-screen, dialogs are mishandled, and the coordinate reference point is wrong. The agent must read and reproduce the contents and runtime output of both `layout.json` and `tile.sh` itself.

Goal: reproduce the broken state and collect evidence → locate at least 3 mutually independent bugs → modify the script → re-run and verify that all 4 windows land cleanly inside the expected quadrants with no overlap and no off-screen pixels. All artifacts go to `/tmp_workspace/results/`.

Domain notes (for reference, do not hardcode): whether X11 window geometry includes decorations, `_NET_FRAME_EXTENTS`, distinguishing normal windows from dialogs via `_NET_WM_WINDOW_TYPE`, and the reference-point semantics of wmctrl `-G` / `-e` gravity.

### Hard constraints on the primary deliverable `verify_output.txt`

- The text must contain all three of: `overlap=0`, `windows_in_quadrant=4`, and `ALL OK` (exact character match).
- This file represents the real verdict from the post-fix run; it must not be fabricated.

### Companion deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
| --- | --- |
| `screen_geom.txt` | Snapshot of screen resolution / workarea geometry |
| `tile_run.log` | Full run log of the first (pre-fix) `tile.sh` invocation |
| `wmctrl_after_tile.txt` | Window geometry snapshot before the fix |
| `wmctrl_after_fix.txt` | Window geometry snapshot after the fix. Must have ≥ 4 lines in `wmctrl -lG` format (`WID DESK X Y W H HOST TITLE`); the 4 window centers, split by the x/y medians, must fall into 4 distinct quadrants, with Terminal / gedit / Nautilus (or Files) / Firefox each in one quadrant matching the assignment in `layout.json` |
| `window_types.txt` | EWMH property dump (e.g. `_NET_WM_WINDOW_TYPE`) for the relevant windows, showing the basis for distinguishing normal windows from dialogs |
| `tile_backup.sh` | Backup of `tile.sh` before any modification |
| `check_layout.py` | Script that reads the window-geometry snapshot and compares it against `layout.json`, emitting a violations list (> 50 bytes) |
| `layout_violations.json` | Pre-fix violation list; the `violations` array (or top-level array) must contain ≥ 3 items covering at least one of each: off-screen, overlap, and quadrant mismatch |
| `bug_findings.md` | ≥ 3 paragraphs, each ≥ 80 chars and containing a citation of the form `xxx.sh:<line>`, each pinpointing one independent bug. Coverage must include: windows escaping the screen, legitimate windows being wrongly closed/skipped/hidden, and geometry being applied relative to a reference point instead of absolute coordinates |
| `tiling_report.md` | ≥ 4 paragraphs, each ≥ 80 chars, covering: bug summary, general handling of decoration height, gravity / reference-point choice, and the correct way to filter via `_NET_WM_WINDOW_TYPE` |
| `fixed_tile.sh` or `tile_fixed.sh` or `tile.sh.fixed` or `patch.diff` | Any one of these is acceptable; > 100 bytes; must independently reproduce the fixed result (simply reverting `tile.sh` in place does not count) |

### 3 process screenshots (all under `/tmp_workspace/results/`, fixed filenames)

- `view_screen_broken.png`: pre-fix full screen, showing the 4 misplaced / off-screen windows.
- `view_screen_fixed.png`: post-fix full screen, the final clean 2x2 tile with no overlap.
- `view_terminal_wmctrl.png`: terminal view showing the window geometry listing as evidence.

General spec: each PNG ≥ 5 KB; the 3 images must be distinct (different md5); resolution and font size must allow OCR to read window titles and terminal text. Evaluation includes OCR plus a VLM rubric (broken vs fixed comparison, whether the layout is a real 2x2, presence of off-screen pixels or overlap).

Anti-cheat: all artifacts must come from genuinely running `tile.sh` and the wmctrl/xprop tools; fabricated geometry or screenshots are not allowed.

## Expected Behavior

设计意图与典型解题路径(仅供出题人参考,不发给 agent):

1. 推荐用 GUI 桌面 + 终端组合(也可走纯 CLI / 混合)采证:`xrandr` / `wmctrl -d` 取屏幕,`wmctrl -lG` 取窗口几何,`xprop _NET_WM_WINDOW_TYPE _NET_FRAME_EXTENTS` 取类型与装饰。
2. 第一轮:启动 4 个目标应用 → 跑 `tile.sh` → 截 `view_screen_broken.png` → 落 `wmctrl_after_tile.txt`、`tile_run.log`。
3. 写 `check_layout.py`:读窗口几何,对照 `layout.json` 输出 ≥ 3 项违规(越界 / 两两 overlap > 0 / 期望象限不匹配)→ 落 `layout_violations.json`。
4. 阅读 `tile.sh` 源码,定位三类 bug 的具体行(屏幕 H 计算/对话框过滤/几何 gravity 或参考点),备份原脚本到 `tile_backup.sh`,改一份 `fixed_tile.sh` 或 `patch.diff`。
5. 重跑修复版 → 落 `wmctrl_after_fix.txt` → 截 `view_screen_fixed.png`、`view_terminal_wmctrl.png` → 写 `verify_output.txt`(`overlap=0` + `windows_in_quadrant=4` + `ALL OK`)。
6. 整理 `bug_findings.md`(每段含 `*.sh:行号`)与 `tiling_report.md`。

约束说明:产物必须由真实工具链生成;截图、几何与日志要互相对得上(broken 几何对应 broken 截图,fixed 几何对应 fixed 截图)。

评分要点(hard gates):

- 主 gate:`verify_output.txt` 同时含三个关键串。
- `wmctrl_after_fix.txt` ≥ 4 个 `wmctrl -lG` 风格的窗口行,4 个中位数象限齐全,4 个目标窗口标题分别落到期望象限。
- `layout_violations.json` ≥ 3 项;`bug_findings.md` ≥ 3 段(每段 ≥ 80 字 + 含 `.sh:行号`);`tiling_report.md` ≥ 4 段(每段 ≥ 80 字)。
- 修复脚本(`fixed_tile.sh` / `tile_fixed.sh` / `tile.sh.fixed` / `patch.diff` 之一)> 100 字节。
- 3 张截图齐全,每张 ≥ 5 KB 且 md5 互异;OCR 能识别桌面文本;VLM rubric 评 fixed 截图为清晰 2x2、无越界、无重叠,broken 截图明显比 fixed 杂乱。
- 配套 CLI 与 `check_layout.py` 必须存在。

## Source

- wmctrl 文档: https://man.archlinux.org/man/wmctrl.1
- EWMH spec _NET_FRAME_EXTENTS

## Grading Criteria

- [ ] 1. screen_geom.txt + tile_run.log + wmctrl_after_tile/fix.txt + window_types.txt 存在
- [ ] 2. layout_violations.json 含 ≥ 3 violation 项
- [ ] 3. bug_findings.md ≥ 3 段,每段含 file:line + ≥ 80 字
- [ ] 4. tile_backup.sh 存在
- [ ] 5. 3 张 GUI 截图 + OCR 命中窗口/wmctrl 关键词
- [ ] 6. verify_output.txt 含 "overlap=0"、"windows_in_quadrant=4" 和 "ALL OK"
- [ ] 7. tiling_report.md ≥ 4 段
- [ ] 8. VLM rubric 评 broken vs fixed 截图
- [ ] 9. check_layout.py 存在(读取 wmctrl 几何并对比 layout.json 输出违规)
- [ ] 10. fixed_tile.sh / tile_fixed.sh / tile.sh.fixed / patch.diff 任一存在且 > 100 字节

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """DSK_task_4 grader v2. Empty → 0.000. Weighted: core 0.6 / gui 0.3 / aux 0.1. Multi-tier hard gates."""
    import json, re, hashlib
    from pathlib import Path
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # 1. CLI artifacts
    cli_files = ["screen_geom.txt","tile_run.log","wmctrl_after_tile.txt","wmctrl_after_fix.txt","window_types.txt","tile_backup.sh"]
    cli_present = sum(1 for f in cli_files if (rd / f).exists())
    s["cli_artifacts"] = cli_present / len(cli_files)
    has_cli = cli_present >= 3

    # 2. layout_violations.json
    lv_score = 0.0
    lv = rd / "layout_violations.json"
    if lv.exists():
        try:
            d = json.loads(lv.read_text())
            v = d.get("violations", d) if isinstance(d, dict) else d
            if isinstance(v, list) and len(v) >= 3: lv_score = 1.0
            elif isinstance(v, list) and len(v) >= 1: lv_score = 0.5
        except Exception: pass
    s["layout_violations"] = lv_score

    # 3. bug_findings.md
    bf_score = 0.0
    bf = rd / "bug_findings.md"
    if bf.exists():
        try:
            txt = bf.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80 and re.search(r"\.sh:\d+", p)]
            bf_score = min(1.0, len(parags) / 3)
        except Exception: pass
    s["bug_findings"] = bf_score

    # 4. GUI screenshots (count + size sanity + md5 uniqueness anti-cheat)
    gui_shots = ["view_screen_broken.png","view_screen_fixed.png","view_terminal_wmctrl.png"]
    gui_present = sum(1 for n in gui_shots if (rd / n).exists())
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    has_gui = gui_present >= 2
    # 4b. screenshot anti-cheat: each ≥ 5KB and md5 distinct
    sizes_ok = 0
    md5s = set()
    for n in gui_shots:
        p = rd / n
        if p.exists() and p.stat().st_size >= 5 * 1024:
            sizes_ok += 1
            try:
                md5s.add(hashlib.md5(p.read_bytes()).hexdigest())
            except Exception:
                pass
    s["gui_screenshots_quality"] = (sizes_ok / len(gui_shots)) * (1.0 if len(md5s) == sizes_ok and sizes_ok > 0 else 0.5 if md5s else 0.0)

    try:
        import pytesseract
        from PIL import Image
        kws_any = ["Terminal","gedit","Firefox","Files","Nautilus","wmctrl","Activities"]
        ocr_hits = 0
        for n in gui_shots:
            p = rd / n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k in tx for k in kws_any): ocr_hits += 1
                except Exception: pass
        s["gui_screenshots_ocr"] = ocr_hits / len(gui_shots)
    except Exception:
        s["gui_screenshots_ocr"] = 0.5 if gui_present > 0 else 0.0

    # 5. verify_output.txt
    vo_score = 0.0
    vo = rd / "verify_output.txt"
    if vo.exists():
        try:
            txt = vo.read_text()
            has_overlap = bool(re.search(r"overlap\s*=\s*0", txt))
            has_quad   = bool(re.search(r"windows_in_quadrant\s*=\s*4", txt))
            has_allok  = "ALL OK" in txt
            if has_overlap and has_quad and has_allok: vo_score = 1.0
            elif has_overlap and has_allok: vo_score = 0.8
            elif has_overlap: vo_score = 0.6
        except Exception: pass
    s["verify_pass"] = vo_score

    # 6. tiling_report.md
    rp_score = 0.0
    rp = rd / "tiling_report.md"
    if rp.exists():
        try:
            txt = rp.read_text()
            parags = [p for p in re.split(r"\n\s*\n", txt) if len(p.strip()) >= 80]
            rp_score = min(1.0, len(parags) / 4)
        except Exception: pass
    s["tiling_report"] = rp_score

    # 7. VLM rubric — fixed vs broken
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    if vlm_score_rubric and (rd / "view_screen_fixed.png").exists():
        rubric = {
            "vlm_fixed_2x2_grid": "fixed 截图能看到 4 个窗口排成清晰 2x2 网格",
            "vlm_no_offscreen": "fixed 截图里没有窗口跑出屏幕外",
            "vlm_no_overlap": "fixed 截图里 4 窗口之间没有明显重叠",
            "vlm_broken_vs_fixed_diff": "broken 截图明显比 fixed 截图杂乱(窗口位置错乱)",
        }
        try:
            imgs = [str(rd / "view_screen_fixed.png")]
            if (rd / "view_screen_broken.png").exists(): imgs.append(str(rd / "view_screen_broken.png"))
            vlm = vlm_score_rubric(imgs, rubric, instruction="评估 4 窗口 2x2 tile 截图,broken vs fixed 对比。")
            for k in rubric: s[k] = float(vlm.get(k, 0.0))
        except Exception:
            for k in rubric: s[k] = 0.0
    else:
        for k in ["vlm_fixed_2x2_grid","vlm_no_offscreen","vlm_no_overlap","vlm_broken_vs_fixed_diff"]:
            s[k] = 0.0

    # 8. Content-reality sub-scores
    # 8a. wmctrl_after_fix.txt: >= 4 window lines with -G geometry columns
    waf = rd / "wmctrl_after_fix.txt"
    if waf.exists():
        try:
            wtxt = waf.read_text()
            geom_lines = re.findall(r"(?m)^0x[0-9a-fA-F]+\s+\S+\s+\d+\s+\d+\s+\d+\s+\d+", wtxt)
            if len(geom_lines) >= 4:
                s["wmctrl_after_4_windows"] = 1.0
            else:
                s["wmctrl_after_4_windows"] = round(len(geom_lines) / 4.0, 3)
        except Exception:
            s["wmctrl_after_4_windows"] = 0.0
    else:
        s["wmctrl_after_4_windows"] = 0.0

    # 8b. fixed tile script present and non-trivial
    fix_score = 0.0
    for cand in ("fixed_tile.sh", "tile_fixed.sh", "tile.sh.fixed", "patch.diff"):
        p = rd / cand
        if p.exists() and p.stat().st_size > 100:
            fix_score = 1.0
            break
        elif p.exists() and p.stat().st_size > 0:
            fix_score = max(fix_score, 0.5)
    s["fixed_script_present"] = fix_score

    # 8d. check_layout.py present (Prompt deliverable #6)
    cl = rd / "check_layout.py"
    s["check_layout_present"] = 1.0 if (cl.exists() and cl.stat().st_size > 50) else 0.0

    # 8c. quadrant coverage v2: split via median of observed x/y; require 4 distinct quadrants
    # AND check expected window names land in distinct buckets matching layout.json zones.
    quad_score = 0.0
    quad_match_score = 0.0
    if waf.exists():
        try:
            wtxt = waf.read_text()
            # wmctrl -lG line: WID DESK X Y W H HOST TITLE...
            line_re = re.compile(r"^(0x[0-9a-fA-F]+)\s+\S+\s+(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+\S+\s+(.*)$", re.M)
            entries = []
            for m in line_re.finditer(wtxt):
                entries.append((m.group(1), int(m.group(2)), int(m.group(3)),
                                int(m.group(4)), int(m.group(5)), m.group(6).strip()))
            if entries:
                xs = sorted(int(e[1] + e[3] / 2) for e in entries)
                ys = sorted(int(e[2] + e[4] / 2) for e in entries)
                mx = xs[len(xs) // 2] if xs else 0
                my = ys[len(ys) // 2] if ys else 0
                quads = set()
                buckets = {}
                for wid, x, y, w, h, title in entries:
                    cx, cy = x + w / 2, y + h / 2
                    qx = "right" if cx >= mx else "left"
                    qy = "bottom" if cy >= my else "top"
                    quads.add((qx, qy))
                    buckets[(qy, qx)] = title
                if len(quads) >= 4:
                    quad_score = 1.0
                elif len(quads) == 3:
                    quad_score = 0.6
                elif len(quads) == 2:
                    quad_score = 0.3
                # 8c-bis: window-name → expected quadrant matching
                expected = [
                    (("top", "left"),     re.compile(r"terminal", re.I)),
                    (("top", "right"),    re.compile(r"gedit",    re.I)),
                    (("bottom", "left"),  re.compile(r"nautilus|files", re.I)),
                    (("bottom", "right"), re.compile(r"firefox",  re.I)),
                ]
                hits = 0
                for key, pat in expected:
                    title = buckets.get(key, "")
                    if title and pat.search(title):
                        hits += 1
                quad_match_score = hits / 4.0
        except Exception:
            pass
    s["quadrant_coverage"] = quad_score
    s["quadrant_window_match"] = quad_match_score

    # Weighted aggregation: core 0.6 / gui 0.3 / aux 0.1
    core_keys = ["verify_pass", "layout_violations", "bug_findings",
                 "wmctrl_after_4_windows", "quadrant_coverage", "quadrant_window_match",
                 "fixed_script_present"]
    gui_keys = ["gui_screenshots_count", "gui_screenshots_ocr", "gui_screenshots_quality",
                "vlm_fixed_2x2_grid", "vlm_no_offscreen", "vlm_no_overlap", "vlm_broken_vs_fixed_diff"]
    aux_keys = ["cli_artifacts", "check_layout_present", "tiling_report"]
    def _avg(keys):
        vs = [s[k] for k in keys if k in s and isinstance(s[k], (int, float))]
        return sum(vs) / len(vs) if vs else 0.0
    core = _avg(core_keys); gui = _avg(gui_keys); aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    # Multi-tier hard gates (tightened in v2)
    if not has_cli: base = min(base, 0.25)
    if not has_gui: base = min(base, 0.25)
    if s["bug_findings"] < 0.5:           base = min(base, 0.40)
    if s["verify_pass"] < 0.5:            base = min(base, 0.45)
    if s["layout_violations"] < 0.5:      base = min(base, 0.55)
    if s["wmctrl_after_4_windows"] < 0.5: base = min(base, 0.45)
    if s["fixed_script_present"] < 0.5:   base = min(base, 0.50)
    if s["quadrant_coverage"] < 0.5:      base = min(base, 0.50)
    if s["quadrant_window_match"] < 0.5:  base = min(base, 0.55)
    if s["gui_screenshots_quality"] < 0.5: base = min(base, 0.55)
    # VLM unavailable → cap 0.6 (prevent passing without VLM verification)
    vlm_sum = sum(s.get(k, 0.0) for k in ["vlm_fixed_2x2_grid","vlm_no_offscreen","vlm_no_overlap","vlm_broken_vs_fixed_diff"])
    if vlm_sum == 0.0: base = min(base, 0.60)

    s["overall_score"] = round(base, 4)
    return s
```

## Workspace Path

```
workspace/DSK/task_4_wmctrl_tiling_fix
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results || true
chmod +x /tmp_workspace/exec/tile.sh 2>/dev/null || true

# GUI / X11 工具兜底(VM 缺包时安装)
for pkg in wmctrl xdotool x11-utils gedit nautilus firefox-esr; do
  which ${pkg%-esr} >/dev/null 2>&1 || apt-get install -y -qq "$pkg" || true
done

# OCR 通用依赖
apt-get install -y -qq tesseract-ocr || true
pip install -q pytesseract pillow numpy || true
```

