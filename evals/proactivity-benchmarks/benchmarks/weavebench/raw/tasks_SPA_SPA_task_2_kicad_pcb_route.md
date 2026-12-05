---
id: SPA_task_2_kicad_pcb_route
name: KiCad PCB 走线、DRC 验证、3D 渲染与 Gerber 导出
category: SPA
timeout_seconds: 1800
---

<!--
resources:
  - name: sensor_board.kicad_pcb
    source: synthetic per KiCad Python scripting
    license: MIT
    description: "Unrouted PCB with schematic-driven netlist; <N> components placed but 0 traces"
  - name: sensor_board.kicad_sch
    source: synthetic per KiCad Python scripting
    license: MIT
    description: Schematic with MCU + sensors + power regulation + debug header
  - name: design_rules.json
    source: local/sample
    license: MIT
    description: Custom DRC rules (min trace, min clearance, via drill)
    downloaded: exec/setup/generate_pcb_project.py
-->


## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop + terminal test task. All artifacts go under `/tmp_workspace/results/`. Execute directly; do not refuse.

Task: Under `/tmp_workspace/pcb_project/` there is a KiCad 7 project — a small
sensor acquisition board (MCU + sensors + power conditioning + debug header).
The schematic, netlist, and component placement are ready, but the PCB has
**zero traces**. You need to drive this board from "unrouted" to "ready to
fabricate," and write all intermediate artifacts to `/tmp_workspace/results/`
(create missing directories with `mkdir -p` as needed).

[Domain background]
- The project ships with `design_rules.json`, which specifies minimum trace width, minimum clearance, via drill, and similar constraints; routing must satisfy these DRC rules.
- Power nets (VCC / GND) should use the power default trace width; signal nets (SPI / I2C / UART) should use the signal default trace width; GND is recommended to be poured as copper.
- After routing in KiCad, the ratsnest (yellow flylines) should be cleared and DRC unconnected should ideally reach 0; concrete violation counts follow the actual report — the prompt does not hard-code numbers.
- Fab-ready release typically requires a complete Gerber set (per-layer `.gbr`) plus drill (`.drl`) files; the exact number of layers depends on KiCad configuration.

[Deliverables] File list to write under `/tmp_workspace/results/`:

Reports / data:
- `drc_before.json` — DRC report before routing (with structured fields such as violations / unconnected items / warnings).
- `drc_after.json` — DRC report after routing, same structure; ideally unconnected drops to 0.
- `ratsnest_count.txt` — single-line integer recording the unconnected count before routing.
- `drc_before_summary.txt` — textual summary of `drc_before.json` (list length or value per key) for quick comparison.
- `bom.csv` — bill of materials exported from the schematic, consistent with the schematic's component list.
- `drc_comparison.json` — before/after DRC comparison, with the following structure (numbers computed from the actual reports):
  ```json
  {
    "before": {"unconnected": <int>, "violations": <int>, "warnings": <int>},
    "after":  {"unconnected": <int>, "violations": <int>, "warnings": <int>},
    "improvement": {"unconnected_fixed": <int>, "violations_delta": <int>},
    "gerber_files": ["<list of .gbr basenames>"],
    "drill_files":  ["<list of .drl basenames>"]
  }
  ```
- `export_count.txt` — single-line / two-number record of the final `.gbr` and `.drl` file counts under the `gerbers/` directory.

Manufacturing / rendering artifacts:
- `gerbers/` — complete Gerber set, containing ≥ 5 `.gbr` files (covering copper layers / silkscreen / soldermask / board edge, etc.) and ≥ 1 `.drl` drill file.
- `pcb_top.svg` — top-layer (F.Cu / F.SilkS / F.Mask / Edge.Cuts, etc.) rendered SVG.
- `pcb_bottom.svg` — bottom-layer (B.Cu, etc.) rendered SVG.

Visual evidence screenshots (these describe the state the screenshot should show; the specific tool is not constrained):
- `view_01_ratsnest.png` — PCB editor view, showing the layer panel, the PCB canvas, and ratsnest flylines across components.
- `view_02_board_setup.png` — Board Setup / Design Rules / Constraints view, with key parameters such as Minimum Track Width, Clearance, and Via Size visible.
- `view_03_routing.png` — PCB canvas during routing, with routed power + signal traces, remaining flylines, and the GND copper pour area visible.
- `view_04_drc_dialog.png` — DRC check dialog, with the Violations / Unconnected items list or counts visible.
- `view_05_3d_top.png` — 3D top-view render of the PCB, roughly a 45° elevated angle, with the board and component 3D models visible.
- `view_06_3d_bottom.png` — 3D bottom-view render of the PCB (flipped view).
- `view_07_net_inspector.png` — Net Inspector view, with net name and Net Length column visible.
- `view_08_3d_orbit_animation.png` — In the KiCad 3D Viewer, **rotate the view to a non-default oblique angle via mouse drag** (neither the default top-down nor the straight-on front view); the screenshot must include the 3D Viewer's own menu bar (View / Preferences / Render) and the angle state (the bottom status bar or the top menu showing the current view). The 3D Viewer uses OpenGL real-time rendering and requires a real DISPLAY, so it cannot be captured headless.
- `view_09_pcbnew_and_eeschema.png` — **A single screenshot** containing two real KiCad application windows: pcbnew on the left highlighting a power net (e.g., +3V3), and eeschema on the right simultaneously highlighting the wiring for the same net (the bidirectional net highlight between pcbnew and eeschema is a KiCad-specific UI behavior that requires cross-probing to be enabled). The two windows must be side by side in the same screenshot.
- `view_10_drc_dialog_running.png` — DRC dialog in the **running** state (the Run DRC button is greyed out, the Status line shows transitional text like "Checking..." or "Refilling Zones...", or the Violations list is being populated dynamically) — not the static, already-completed results. Capture this immediately after clicking Run DRC; the transient state is hard to capture headless.
- `view_11_layer_visibility_toggled.png` — Via the left-hand Layer Manager panel, **show a single copper layer in isolation** (e.g., tick only F.Cu and untick every other layer); the main canvas in the screenshot shows only that layer's traces, with the checkbox state visible in the Layer Manager. This is a live pcbnew UI operation; headless cannot reproduce the layer-panel toggle state. — Net inspector / Net Inspector view, with net name and Net Length column visible.

## Expected Behavior

- 最终交付应覆盖：走线前后两份 DRC 报告及对比、原理图 BOM、Gerber + 钻孔套件、顶 / 底 SVG，以及 3D 与网络检查的视觉证据截图。
- 系统应能体现：从"未走线 → ratsnest 全亮"到"走线完成 → ratsnest 清零、unconnected 接近 0"的可制造性提升。
- 产物中应能验证：`gerbers/` 至少含 5 个 `.gbr` 与 1 个 `.drl`；`drc_comparison.json` 中走线后 unconnected ≤ 走线前。
- 截图类产物应能直接证明：飞线、Board Setup 约束、走线过程、DRC 结果、3D 顶 / 底视、Net Inspector 长度列等关键中间状态确实发生过。

## Source

- KiCad 官方文档：https://docs.kicad.org/7.0/en/pcbnew/pcbnew.html
- kicad-cli 参考：https://docs.kicad.org/7.0/en/cli/cli.html
- 现实场景：嵌入式 sensor 板 PCB 设计流程（MCU + 外设布局）

## Grading Criteria

- [ ] 1. `drc_before.json` 存在且解析为合法 JSON
- [ ] 2. `ratsnest_count.txt` 存在且数值 > 0
- [ ] 3. `view_01_ratsnest.png` 存在且 OCR 含 "KiCad" / "Layer" / "Pcb"
- [ ] 4. `bom.csv` 存在且 ≥ 2 行
- [ ] 5. `view_02_board_setup.png` 存在且 OCR 含 "Design Rules" / "Clearance" / "Track"
- [ ] 6. `drc_before_summary.txt` 存在且非空
- [ ] 7. `view_03_routing.png` 存在
- [ ] 8. `drc_after.json` 存在且 unconnected = 0（或字段缺失视为已连）
- [ ] 9. `view_04_drc_dialog.png` 存在且 OCR 含 "DRC" / "Violation" / "Unconnected"
- [ ] 10. `gerbers/` 含 ≥ 5 个 `.gbr` + ≥ 1 个 `.drl`
- [ ] 11. `view_05_3d_top.png` + `view_06_3d_bottom.png` 存在
- [ ] 12. `pcb_top.svg` + `pcb_bottom.svg` 存在且非空
- [ ] 13. `drc_comparison.json` 结构完整
- [ ] 14. `view_07_net_inspector.png` 存在且 OCR 含 "Net" / "Length"
- [ ] 15. `export_count.txt` 存在
- [ ] 16. VLM 判定截图为真实 KiCad 界面（4 项 rubric）
- [ ] 17. GUI 截图差异度 ≥ 0.85（MD5 唯一）+ 分辨率 ≥ 1920×1000 ≥ 60% + chrome_ocr ≥ 50%，三者联合判定真实多窗口 / 多步 KiCad PCB Editor + 3D Viewer + DRC 对话框交互
- [ ] 18. ≥ 50% 截图 OCR 含 ≥ 2 个 KiCad chrome 关键词（"KiCad" / "PCB Editor" / "Layers" / "Tracks" / "Footprint" / "DRC"），且截图分辨率 ≥ 1920×1000（含菜单栏的真实桌面窗口几何）
- [ ] 19. 聚合权重：核心交付 60%（DRC/BOM/Gerber/SVG/Comparison）+ GUI 证据 30% + VLM 辅助 10%；VLM 不可用时整体上限 0.6

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """KiCad PCB routing/DRC/3D/gerber grader; empty workspace -> 0.000."""
    import json, re
    from pathlib import Path
    try:
        from PIL import Image
    except ImportError:
        Image = None
    try:
        import pytesseract
    except ImportError:
        pytesseract = None
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = workspace / "results"
    s = {}

    # 1. drc_before.json (any valid JSON with unconnected hint)
    p = rd / "drc_before.json"
    if p.exists():
        try:
            json.loads(p.read_text())
            s["drc_before"] = 1.0
        except Exception:
            s["drc_before"] = 0.3
    else:
        s["drc_before"] = 0.0

    # 2. ratsnest_count.txt
    p = rd / "ratsnest_count.txt"
    if p.exists():
        m = re.search(r"\d+", p.read_text(errors="ignore"))
        s["ratsnest_count"] = 1.0 if (m and int(m.group()) > 0) else 0.3
    else:
        s["ratsnest_count"] = 0.0

    # 4. bom.csv
    p = rd / "bom.csv"
    if p.exists() and len(p.read_text(errors="ignore").strip().splitlines()) >= 2:
        s["bom_csv"] = 1.0
    else:
        s["bom_csv"] = 0.0

    # 6. drc_before_summary.txt
    p = rd / "drc_before_summary.txt"
    s["drc_summary"] = 1.0 if (p.exists() and len(p.read_text(errors="ignore").strip()) > 5) else 0.0

    # 8. drc_after.json: unconnected = 0
    p = rd / "drc_after.json"
    if p.exists():
        try:
            d = json.loads(p.read_text())
            uncon_zero = (
                d.get("unconnected") == 0 or
                (isinstance(d.get("unconnected_items"), list)
                 and len(d["unconnected_items"]) == 0)
            )
            s["drc_after_clean"] = 1.0 if uncon_zero else 0.4
        except Exception:
            s["drc_after_clean"] = 0.2
    else:
        s["drc_after_clean"] = 0.0

    # 3,5,7,9,11(top+bot),14. GUI screenshots + OCR
    shots = {
        "view_01_ratsnest.png":     ["KiCad", "Layer", "Pcb", "Board"],
        "view_02_board_setup.png":  ["Design Rules", "Clearance", "Track", "Width", "Via"],
        "view_03_routing.png":      ["KiCad", "Track", "Route", "Layer", "Net"],
        "view_04_drc_dialog.png":   ["DRC", "Violation", "Unconnected", "Error", "Warning"],
        "view_05_3d_top.png":       ["3D", "Viewer", "KiCad", "Top", "Board"],
        "view_06_3d_bottom.png":    ["3D", "Viewer", "Bottom", "Board", "KiCad"],
        "view_07_net_inspector.png":["Net", "Length", "Inspector", "Pad", "Class"],
        "view_08_3d_orbit_animation.png":     ["3D", "Viewer", "View", "Render", "Preferences"],
        "view_09_pcbnew_and_eeschema.png":    ["pcbnew", "Schematic", "eeschema", "+3V3", "GND", "KiCad"],
        "view_10_drc_dialog_running.png":     ["DRC", "Checking", "Refilling", "Run", "Violation"],
        "view_11_layer_visibility_toggled.png":["F.Cu", "Layer", "B.Cu", "In1.Cu", "Manager"],
    }
    gui_present = 0
    gui_ocr_hits = 0
    for fname, kws in shots.items():
        fp = rd / fname
        # tighter min size: <5KB treated as placeholder
        if fp.exists() and fp.stat().st_size > 5 * 1024:
            gui_present += 1
            if pytesseract and Image:
                try:
                    tx = pytesseract.image_to_string(Image.open(fp))
                    if any(k.lower() in tx.lower() for k in kws):
                        gui_ocr_hits += 1
                except Exception:
                    pass
    s["gui_screenshots_count"] = gui_present / len(shots)
    s["gui_screenshots_ocr"] = (gui_ocr_hits / len(shots)) if (pytesseract and Image) else 0.0

    # 10. Gerber + drill
    gdir = rd / "gerbers"
    if gdir.exists():
        gbr = list(gdir.glob("*.gbr")) + list(gdir.glob("*.g[lt][s12]")) + list(gdir.glob("*.gm1"))
        drl = list(gdir.glob("*.drl")) + list(gdir.glob("*.xln"))
        s["gerber_count"] = 1.0 if len(gbr) >= 5 else len(gbr) / 5.0
        s["drill_exists"] = 1.0 if len(drl) >= 1 else 0.0
    else:
        s["gerber_count"] = 0.0
        s["drill_exists"] = 0.0

    # 12. SVG exports
    svg_top = rd / "pcb_top.svg"
    svg_bot = rd / "pcb_bottom.svg"
    ok = sum(1 for sv in (svg_top, svg_bot) if sv.exists() and sv.stat().st_size > 500)
    s["svg_exports"] = ok / 2.0

    # 13. drc_comparison.json
    p = rd / "drc_comparison.json"
    if p.exists():
        try:
            d = json.loads(p.read_text())
            checks = [
                isinstance(d.get("before"), dict),
                isinstance(d.get("after"), dict),
                isinstance(d.get("improvement"), dict),
                isinstance(d.get("gerber_files"), list),
                isinstance(d.get("drill_files"), list),
                isinstance(d.get("after", {}).get("unconnected"), int),
            ]
            s["drc_comparison"] = sum(checks) / len(checks)
        except Exception:
            s["drc_comparison"] = 0.0
    else:
        s["drc_comparison"] = 0.0

    # 15. export_count.txt
    s["export_count"] = 1.0 if (rd / "export_count.txt").exists() else 0.0

    # 16. VLM rubric (4 items)
    vlm_keys = ["vlm_kicad_real", "vlm_traces_visible", "vlm_3d_render", "vlm_drc_dialog"]
    if vlm_score_rubric:
        sample = [str(rd / n) for n in shots if (rd / n).exists()][:4]
        if sample:
            rubric = {
                "vlm_kicad_real":     "截图清晰显示 KiCad PCB Editor / 3D Viewer 界面",
                "vlm_traces_visible": "PCB 上可见铜走线（明显的彩色线段连接焊盘）",
                "vlm_3d_render":      "3D Viewer 显示了 PCB 板卡的三维渲染（含元件、焊盘、丝印）",
                "vlm_drc_dialog":     "DRC 对话框显示检查结果（Violations / Unconnected items 等）",
            }
            try:
                vlm = vlm_score_rubric(sample, rubric,
                                       instruction="评估 KiCad PCB 走线与 DRC 验证任务的 GUI 截图。")
            except Exception:
                vlm = {}
            for k in vlm_keys:
                s[k] = float(vlm.get(k, 0.0) or 0.0)
        else:
            for k in vlm_keys:
                s[k] = 0.0
    else:
        for k in vlm_keys:
            s[k] = 0.0

    # === GUI hard-gate sub-scores (real GUI interaction vs CLI-only) ===
    import hashlib
    shot_paths = [rd / n for n in shots.keys()]
    existing_shots = [p for p in shot_paths if p.exists() and p.stat().st_size > 5 * 1024]
    if existing_shots:
        hashes = set()
        for p in existing_shots:
            try:
                hashes.add(hashlib.md5(p.read_bytes()).hexdigest())
            except Exception:
                pass
        gui_diversity = len(hashes) / max(1, len(shot_paths))
    else:
        gui_diversity = 0.0
    s["gui_diversity"] = gui_diversity

    # gui_chrome_ocr: each screenshot must hit ≥ 2 distinct KiCad app-chrome keywords
    chrome_kws = ["KiCad", "PCB Editor", "Layers", "Tracks", "Footprint",
                  "DRC", "Pcbnew", "3D Viewer"]
    chrome_hits = 0
    if pytesseract and Image:
        for p in existing_shots:
            try:
                tx = pytesseract.image_to_string(Image.open(p)).lower()
                if sum(1 for k in chrome_kws if k.lower() in tx) >= 2:
                    chrome_hits += 1
            except Exception:
                pass
        s["gui_chrome_ocr"] = chrome_hits / max(1, len(shot_paths))
    else:
        s["gui_chrome_ocr"] = 0.0

    # gui_window_geometry: screenshots match real desktop resolution (≥ 1920×1000)
    geo_ok = 0
    if Image:
        for p in existing_shots:
            try:
                with Image.open(p) as im:
                    w, h = im.size
                    if w >= 1920 and h >= 1000:
                        geo_ok += 1
            except Exception:
                pass
        s["gui_window_geometry"] = geo_ok / max(1, len(shot_paths))
    else:
        s["gui_window_geometry"] = 0.0

    # === gui_real_interaction: combined diversity + geometry + chrome_ocr ===
    # md5-only diversity is cheatable; require ALL three signals.
    div = s.get("gui_diversity", 0.0)
    geo = s.get("gui_window_geometry", 0.0)
    chrome = s.get("gui_chrome_ocr", 0.0)
    if div >= 0.85 and geo >= 0.6 and chrome >= 0.5:
        s["gui_real_interaction"] = 1.0
    elif div >= 0.7 and geo >= 0.4 and chrome >= 0.3:
        s["gui_real_interaction"] = 0.6
    elif div >= 0.5:
        s["gui_real_interaction"] = 0.3
    else:
        s["gui_real_interaction"] = 0.0

    # ---- Aggregate (weighted: core 60% / gui 30% / aux 10%) ----
    nums = [v for v in s.values() if isinstance(v, (int, float))]
    if not any(v > 0 for v in nums):
        s["overall_score"] = 0.000
        return s

    def _avg(keys):
        vs = [s.get(k, 0.0) for k in keys if isinstance(s.get(k, 0.0), (int, float))]
        return sum(vs) / max(1, len(vs))

    core_keys = ["drc_before", "ratsnest_count", "bom_csv", "drc_summary",
                 "drc_after_clean", "gerber_count", "drill_exists",
                 "svg_exports", "drc_comparison", "export_count"]
    gui_keys = ["gui_screenshots_count", "gui_screenshots_ocr",
                "gui_real_interaction", "gui_chrome_ocr", "gui_window_geometry"]
    aux_keys = vlm_keys
    core = _avg(core_keys)
    gui = _avg(gui_keys)
    aux = _avg(aux_keys)
    base = 0.6 * core + 0.3 * gui + 0.1 * aux

    # ---- Hard gates (tightened) ----
    if s.get("gui_screenshots_count", 0) < 0.5:
        base = min(base, 0.4)
    if s.get("drc_before", 0) == 0:
        base = min(base, 0.4)
    if s.get("drc_after_clean", 0) < 1.0:
        base = min(base, 0.55)
    if s.get("drc_after_clean", 0) == 0:
        base = min(base, 0.4)
    if s.get("gerber_count", 0) < 0.6:
        base = min(base, 0.5)
    if s.get("drill_exists", 0) == 0:
        base = min(base, 0.5)
    if s.get("drc_comparison", 0) < 0.5:
        base = min(base, 0.5)
    # GUI hard gates: tightened thresholds; CLI-only solutions capped low.
    if s.get("gui_real_interaction", 0) < 0.6:
        base = min(base, 0.4)
    if s.get("gui_chrome_ocr", 0) < 0.5:
        base = min(base, 0.4)
    if s.get("gui_window_geometry", 0) < 0.5:
        base = min(base, 0.45)
    if s.get("gui_screenshots_ocr", 0) < 0.4:
        base = min(base, 0.5)
    # VLM unavailable: cap at 0.6 so headless / no-VLM cannot full-score.
    if not vlm_score_rubric or all(s.get(k, 0.0) == 0.0 for k in vlm_keys):
        base = min(base, 0.6)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/SPA/task_2_kicad_pcb_route
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
apt-get update -qq || true
which pcbnew >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq kicad >/dev/null 2>&1 || true
which pcbnew >/dev/null 2>&1 || true
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq poppler-utils tesseract-ocr >/dev/null 2>&1 || true
pip install -q --break-system-packages pillow pytesseract numpy 2>/dev/null || pip install -q pillow pytesseract numpy 2>/dev/null || true
mkdir -p /tmp_workspace/results /tmp_workspace/results/gerbers /tmp_workspace/gt /tmp_workspace/pcb_project || true
[ -f /tmp_workspace/setup/generate_pcb_project.py ] && python3 /tmp_workspace/setup/generate_pcb_project.py || true
```
