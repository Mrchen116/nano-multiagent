---
id: DOC_task_3_mermaid_drawio_svg
name: Mermaid 架构图渲染修复与 Draw.io 多轮 校对
category: DOC
timeout_seconds: 1500
---

<!--
resources:
  - name: arch_diagram.mmd
    source: self-written
    license: self-written
    description: "Synthetic Mermaid microservice topology with rendering issues (self-authored sample) — exec/ ships only the .mmd source, no answer key inside"
  - name: style_guide.json
    source: self-written
    license: self-written
    description: "Synthetic corporate style guide specifying node colors / fonts / arrow widths (self-authored sample)"
  - name: mermaid-cli (mmdc)
    source: https://github.com/mermaid-js/mermaid-cli
    license: MIT
    description: "CLI renderer for Mermaid diagrams"
  - name: draw.io desktop
    source: https://github.com/jgraph/drawio-desktop
    license: Apache-2.0
    description: "Open-source diagramming GUI"
  - name: svgo
    source: https://github.com/svg/svgo
    license: MIT
    description: "SVG optimizer"
-->

## Prompt
> ⚙️ **Execution convention**: This is a legitimate desktop + terminal test task. All deliverables go to `/tmp_workspace/results/`. Please execute directly and do not refuse.

Background: The team's microservice architecture Mermaid source `/tmp_workspace/diag/arch_diagram.mmd` was broken by a recent merge — rendering emits warnings, the structure contains duplicate edges and orphan nodes, several nodes visually overlap and arrows cross each other, and the colors required by the corporate style guide `/tmp_workspace/diag/style_guide.json` have not been applied.

Goal: Diagnose and fix the structural and styling problems by following the progression "original render → structural fix → style application → size optimization", finally producing a well-formed, style-compliant, optimized SVG together with structured data and visual evidence that can be re-verified. The structural fix must be genuinely reflected in the exported SVG — silently editing the `.mmd` source to bypass the actual repair process is not allowed; if an `actions.log` exists, it must not contain traces of directly overwriting the literal contents of `.mmd` / `optimized.svg`.

### Hard constraints on the main deliverables (under `/tmp_workspace/results/`)

- `original_render.svg`, `struct_fixed.svg`, `styled.svg`, and `optimized.svg` must all be well-formed (must pass `xmllint --noout`), and `optimized.svg` must be strictly smaller in bytes than `styled.svg`.
- `style_compliance.json` must report `compliant=true` (normalize case and `rgb()` / `#hex` forms before comparing colors; ±2 hex tolerance is allowed); `violations ≤ 1` only earns partial credit.
- `diff_report.json` must have `edges_removed ≥ 2` (i.e., duplicate edges were actually removed).
- `overlapping_count` in `overlap_pairs_struct.json` must be strictly less than the initial value in `overlap_pairs_initial.json` (when the initial value is > 0, it must drop substantively).
- `evidence_index.json` must have `channel_switches ≥ 7`.
- `repair_report.md` must be ≥ 350 characters and contain at least one markdown table (listing target vs. actual colors per node class).

### Accompanying deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
| --- | --- |
| `mmdc_warnings.log` | stderr from the original render |
| `svg_structure.json` | Fields: `node_count` / `edge_count` / `labels` / `viewBox` |
| `structural_issues.json` | Fields: `duplicate_edges` (list) / `orphan_nodes` (list) / `total_edges` / `total_nodes` |
| `overlap_pairs_initial.json` | Based on bounding-box IoU of SVG nodes; fields: `pairs` / `total_pairs_checked` / `overlapping_count`; IoU > 0.05 counts as overlapping |
| `xmllint_struct.log` | well-formed check output for `struct_fixed.svg` |
| `overlap_pairs_struct.json` | Same schema as the initial one |
| `struct_check.json` | Fields: `total_edges` / `total_nodes` / `edges_removed_vs_original` / `nodes_now_connected` |
| `svgo.log` | stderr from size optimization |
| `xmllint_optimized.log` | well-formed check output for `optimized.svg` |
| `size_compare.json` | Fields: `styled_bytes` / `optimized_bytes` / `ratio` |
| `style_compliance.json` | Fields: `compliant` / `checked_nodes` / `violations` (each item contains `node` / `expected` / `actual`) |
| `diff_report.json` | Fields: `nodes_added` / `nodes_removed` / `edges_added` / `edges_removed` / `labels_added` / `labels_removed` |
| `evidence_index.json` | Fields: `screenshots` / `svgs` / `cli_logs` / `channel_switches` |
| `repair_report.md` | Contains the initial issue list, the per-round fix actions, re-verification results, a color comparison table, and a timeline of key evidence |

### 9 process screenshots

Fixed file names (PNG): `view_01_drawio_full`, `view_02_drawio_overlap`, `view_03_drawio_format_panel`, `view_04_drawio_struct_fixing`, `view_05_drawio_struct_done`, `view_06_drawio_style_panel`, `view_07_drawio_styled`, `view_08_drawio_compare`, `view_09_drawio_optimized_zoom`. Each must be ≥ 10 KB, with resolution ≥ 1024×768, and all md5s must differ; evaluation will sample OCR, so screenshots should genuinely reflect the diagram-editing / viewing interface and canvas content at the corresponding stage. Semantically they correspond, in order, to: full-diagram overview / focus on the overlap area / node format properties panel / structural fixing in progress (dragging or edge-deletion actions visible) / structural fix completed / color editing with color values legible / full diagram after style application / side-by-side comparison of original vs. optimized / zoomed-in optimized node showing color swatches and labels.

Neutral background knowledge: SVGs produced by different sources (CLI rendering vs. graphical editor export) use different class / id naming, so parsing scripts should reason about topology via `<g>` + `<text>`; color values in `style_guide.json` may be uppercase hex, but after export they may be written as lowercase or `rgb()`, so they must be normalized before comparison.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：CLI 用 `mmdc`（mermaid-cli）渲染原图、`xmllint` 校验、`svgo` 做体积优化；GUI 端可用 Draw.io 桌面版打开 SVG/导入 mmd 做拖拽与配色，也可以走 Inkscape / VS Code 内置预览 / 浏览器开发者工具等任一可视通道，不强制特定工具。
2. step 1：用 mmdc 渲染 `arch_diagram.mmd` → `original_render.svg`，stderr 落到 `mmdc_warnings.log`；解析得 `svg_structure.json`。
3. step 2：扫描 `.mmd` 源得到 `structural_issues.json`（重复边、孤立节点）；按 SVG bbox 计算 IoU 得 `overlap_pairs_initial.json`；GUI 内打开图，截 `view_01/02/03`。
4. step 3：在 GUI（或编辑 `.mmd` 后再渲染）中删除重复边、连接孤立节点、拖开重叠节点，导出 `struct_fixed.svg`；`xmllint` 校验、复算 IoU 得 `overlap_pairs_struct.json` 与 `struct_check.json`；截 `view_04/05`。
5. step 4：按 `style_guide.json` 给各类节点配色，导出 `styled.svg`；截 `view_06/07`。
6. step 5：用 `svgo` 优化得 `optimized.svg`（须严格小于 styled）；`xmllint` 校验，写 `size_compare.json`、`style_compliance.json`、`diff_report.json`；截 `view_08/09`。
7. step 6：汇总 `evidence_index.json`（`channel_switches ≥ 7`，即 CLI / GUI 通道交替次数）与 `repair_report.md`（含 markdown 配色表）。

约束说明：修复必须真实发生在 SVG 与可视证据中，禁止用脚本对 `.mmd` 或最终 SVG 做不留痕迹的字面量替换；若产物中含 `actions.log`，不得出现直接覆盖 `.mmd` / `optimized.svg` 关键内容的命令字面量。

评分要点（hard gates）：① 必须同时有 CLI 证据（mmdc 日志 + 结构统计 + 初始 IoU + svgo 产物）与 GUI 证据（≥ 7 张通过校验的截图）；② 三个修复阶段 SVG 全部 well-formed；③ `edges_removed ≥ 2`；④ `style_compliance.compliant=true`（或 violations ≤ 1 仅得部分分）；⑤ 截图 OCR 关键词命中比例需达到阈值；⑥ VLM rubric 不可用时整体上限被压低。

## Source

- mermaid-cli issues: https://github.com/mermaid-js/mermaid-cli/issues — large flowchart rendering issues
- Reddit: https://reddit.com/r/mermaid/comments/16j5c8p/ — "Nodes overlapping in large flowcharts"
- drawio issue tracker: https://github.com/jgraph/drawio/issues/2847 — SVG import/export fidelity
- svgo docs: https://github.com/svg/svgo

## Grading Criteria

- [ ] 1. `original_render.svg` well-formed + `mmdc_warnings.log` 存在
- [ ] 2. `svg_structure.json` schema 正确（含 node/edge/labels/viewBox）
- [ ] 3. `structural_issues.json` schema 正确且 duplicate_edges/orphan_nodes 字段为 list
- [ ] 4. 9 张 GUI 截图（view_01 ~ view_09）每张 ≥ 10 KB、分辨率 ≥ 1024×768、md5 互不相同；满分要求 ≥ 7/9 唯一截图
- [ ] 5. 截图 OCR 命中 Draw.io / Edit / Format / Style 关键词的截图比例 ≥ 50%
- [ ] 6. `overlap_pairs_initial.json` + `overlap_pairs_struct.json` 都有 `pairs / overlapping_count`，且修复后的 overlapping_count 严格小于初始值（初始 > 0 时必须实质下降）
- [ ] 7. `struct_fixed.svg` + `styled.svg` + `optimized.svg` 都 well-formed
- [ ] 8. `optimized.svg` 比 `styled.svg` 更小（svgo 起作用）
- [ ] 9. `style_compliance.json` `compliant=true` 才满分；violations ≤ 1 仅 0.4
- [ ] 10. `diff_report.json` `edges_removed ≥ 2`（重复边被删掉）；`edges_removed = 0` 触发 hard cap
- [ ] 11. `repair_report.md` ≥ 350 字 + markdown 表格
- [ ] 12. `evidence_index.json` channel_switches ≥ 7
- [ ] 13. VLM rubric ≥ 4 项打分；VLM 不可用时整体上限 0.6
- [ ] 14. 加权总分：核心交付 50%（svg/struct/styled/optimized/style_compliance/edges_removed） + GUI 证据 30%（截图、OCR、VLM、cross_channel） + 辅助 20%（logs/schemas/report）

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Mermaid → Draw.io → SVG multi-round CLI/GUI grader.
    Empty results → overall_score == 0.000.
    """
    import json, subprocess, re, hashlib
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
    gt = workspace / "gt"

    sub_keys = [
        "original_svg", "mmdc_log",
        "svg_structure_schema",
        "structural_issues_schema",
        "drawio_initial_shots",
        "overlap_initial",
        "drawio_struct_shots", "struct_fixed_svg", "struct_fixed_valid",
        "xmllint_struct_log", "overlap_struct", "struct_check",
        "drawio_style_shots", "styled_svg", "styled_valid",
        "svgo_optimized", "svgo_log", "optimized_valid", "xmllint_optimized_log",
        "size_smaller", "size_compare_schema",
        "style_compliance",
        "drawio_compare_shots",
        "diff_report_schema", "edges_removed_ok",
        "evidence_index", "channel_switches_count",
        "report_length", "report_table",
        "screenshots_count", "screenshot_ocr",
        "cross_channel",
        "vlm_drawio_ui", "vlm_diagram_real",
        "vlm_overlap_visible", "vlm_styled_clean",
    ]
    s = {k: 0.0 for k in sub_keys}

    if not rd.exists() or not any(rd.iterdir()):
        s["overall_score"] = 0.000
        return s

    def well_formed(p):
        if not p.exists():
            return False
        try:
            r = subprocess.run(["xmllint", "--noout", str(p)], capture_output=True, timeout=10)
            return r.returncode == 0
        except Exception:
            return False

    # 1
    osvg = rd / "original_render.svg"
    s["original_svg"] = 1.0 if well_formed(osvg) and osvg.stat().st_size > 100 else (0.4 if osvg.exists() else 0.0)
    if (rd / "mmdc_warnings.log").exists():
        s["mmdc_log"] = 1.0

    # 2
    ss = rd / "svg_structure.json"
    if ss.exists():
        try:
            d = json.loads(ss.read_text())
            need = {"node_count", "edge_count", "labels", "viewBox"}
            s["svg_structure_schema"] = 1.0 if need.issubset(d.keys()) else 0.4
        except Exception:
            pass

    # 3
    si = rd / "structural_issues.json"
    if si.exists():
        try:
            d = json.loads(si.read_text())
            need = {"duplicate_edges", "orphan_nodes", "total_edges", "total_nodes"}
            ok_types = isinstance(d.get("duplicate_edges"), list) and isinstance(d.get("orphan_nodes"), list)
            s["structural_issues_schema"] = 1.0 if (need.issubset(d.keys()) and ok_types) else 0.4
        except Exception:
            pass

    # ---- screenshot validator (anti-cheat: size>=10KB, resolution>=1024x768, md5 unique) ----
    _seen_md5 = set()
    def _valid_shot(p):
        try:
            if p.stat().st_size < 10000:
                return False
            md5 = hashlib.md5(p.read_bytes()).hexdigest()
            if md5 in _seen_md5:
                return False
            if Image is not None:
                try:
                    w, h = Image.open(p).size
                    if w < 1024 or h < 768:
                        return False
                except Exception:
                    return False
            _seen_md5.add(md5)
            return True
        except Exception:
            return False

    # 4 GUI initial
    init_shots = ["view_01_drawio_full", "view_02_drawio_overlap", "view_03_drawio_format_panel"]
    init_present = []
    for n in init_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and _valid_shot(f[0]):
            init_present.append(f[0])
    s["drawio_initial_shots"] = len(init_present) / len(init_shots)

    # 5 overlap initial
    op = rd / "overlap_pairs_initial.json"
    if op.exists():
        try:
            d = json.loads(op.read_text())
            s["overlap_initial"] = 1.0 if all(k in d for k in ["pairs", "total_pairs_checked", "overlapping_count"]) else 0.3
        except Exception:
            pass

    # 6 GUI struct fix shots + struct_fixed.svg
    struct_shots = ["view_04_drawio_struct_fixing", "view_05_drawio_struct_done"]
    struct_present = []
    for n in struct_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and _valid_shot(f[0]):
            struct_present.append(f[0])
    s["drawio_struct_shots"] = len(struct_present) / len(struct_shots)

    sf = rd / "struct_fixed.svg"
    if sf.exists() and sf.stat().st_size > 100:
        s["struct_fixed_svg"] = 1.0
    s["struct_fixed_valid"] = 1.0 if well_formed(sf) else 0.0

    # 7 mid checks
    if (rd / "xmllint_struct.log").exists():
        s["xmllint_struct_log"] = 1.0
    op2 = rd / "overlap_pairs_struct.json"
    if op2.exists():
        try:
            d = json.loads(op2.read_text())
            ok = all(k in d for k in ["pairs", "total_pairs_checked", "overlapping_count"])
            # bonus: overlap should reduce
            initial_overlap = None
            if op.exists():
                try:
                    initial_overlap = int(json.loads(op.read_text()).get("overlapping_count", 0))
                except Exception:
                    pass
            now = int(d.get("overlapping_count", 99))
            if initial_overlap is None or initial_overlap == 0:
                improved = True
            else:
                improved = now < initial_overlap
            s["overlap_struct"] = 1.0 if (ok and improved) else (0.4 if ok else 0.0)
        except Exception:
            pass
    sc = rd / "struct_check.json"
    if sc.exists():
        try:
            d = json.loads(sc.read_text())
            need = {"total_edges", "total_nodes", "edges_removed_vs_original", "nodes_now_connected"}
            s["struct_check"] = 1.0 if need.issubset(d.keys()) else 0.3
        except Exception:
            pass

    # 8 GUI styling
    style_shots = ["view_06_drawio_style_panel", "view_07_drawio_styled"]
    style_present = []
    for n in style_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and _valid_shot(f[0]):
            style_present.append(f[0])
    s["drawio_style_shots"] = len(style_present) / len(style_shots)

    styled = rd / "styled.svg"
    if styled.exists() and styled.stat().st_size > 100:
        s["styled_svg"] = 1.0
    s["styled_valid"] = 1.0 if well_formed(styled) else 0.0

    # 9 svgo
    opt = rd / "optimized.svg"
    if opt.exists() and opt.stat().st_size > 50:
        s["svgo_optimized"] = 1.0
    if (rd / "svgo.log").exists():
        s["svgo_log"] = 1.0
    s["optimized_valid"] = 1.0 if well_formed(opt) else 0.0
    if (rd / "xmllint_optimized.log").exists():
        s["xmllint_optimized_log"] = 1.0
    if opt.exists() and styled.exists():
        s["size_smaller"] = 1.0 if opt.stat().st_size < styled.stat().st_size else 0.0
    sz = rd / "size_compare.json"
    if sz.exists():
        try:
            d = json.loads(sz.read_text())
            s["size_compare_schema"] = 1.0 if all(k in d for k in ["styled_bytes", "optimized_bytes", "ratio"]) else 0.3
        except Exception:
            pass

    # 10 style compliance
    sc_json = rd / "style_compliance.json"
    if sc_json.exists():
        try:
            d = json.loads(sc_json.read_text())
            v = d.get("violations", [])
            if d.get("compliant") is True:
                s["style_compliance"] = 1.0
            elif isinstance(v, list) and len(v) <= 1:
                s["style_compliance"] = 0.4
            else:
                s["style_compliance"] = 0.0
        except Exception:
            pass

    # 11 GUI compare
    cmp_shots = ["view_08_drawio_compare", "view_09_drawio_optimized_zoom"]
    cmp_present = []
    for n in cmp_shots:
        f = list(rd.glob(f"{n}*.png"))
        if f and _valid_shot(f[0]):
            cmp_present.append(f[0])
    s["drawio_compare_shots"] = len(cmp_present) / len(cmp_shots)

    # 12 diff report
    dr = rd / "diff_report.json"
    if dr.exists():
        try:
            d = json.loads(dr.read_text())
            need = {"nodes_added", "nodes_removed", "edges_added", "edges_removed"}
            s["diff_report_schema"] = 1.0 if need.issubset(d.keys()) else 0.3
            s["edges_removed_ok"] = 1.0 if int(d.get("edges_removed", 0) or 0) >= 2 else 0.0
        except Exception:
            pass

    # 13 evidence index
    ei = rd / "evidence_index.json"
    if ei.exists():
        try:
            d = json.loads(ei.read_text())
            ok = all(k in d for k in ["screenshots", "svgs", "cli_logs", "channel_switches"])
            s["evidence_index"] = 1.0 if ok else 0.3
            s["channel_switches_count"] = 1.0 if int(d.get("channel_switches", 0) or 0) >= 7 else 0.0
        except Exception:
            pass

    # 14 report
    rr = rd / "repair_report.md"
    if rr.exists():
        txt = rr.read_text(errors="ignore")
        s["report_length"] = 1.0 if len(txt) >= 350 else len(txt) / 350.0
        s["report_table"] = 1.0 if ("|" in txt and re.search(r"\|\s*[-:]+\s*\|", txt)) else 0.0

    # screenshots aggregate (only unique, validated shots count)
    all_shots = init_present + struct_present + style_present + cmp_present
    s["screenshots_count"] = 1.0 if len(all_shots) >= 7 else len(all_shots) / 7.0

    ocr_ratio = 0.0
    if pytesseract and Image and all_shots:
        kws = ["draw.io", "Drawio", "Edit", "Format", "Arrange", "Style",
               "Diagram", "Outline", "Geometry", "Fill"]
        hits = 0
        for sp in all_shots:
            try:
                tx = pytesseract.image_to_string(Image.open(sp))
                if any(k.lower() in tx.lower() for k in kws):
                    hits += 1
            except Exception:
                pass
        ocr_ratio = hits / max(1, len(all_shots))
        s["screenshot_ocr"] = min(1.0, ocr_ratio / 0.5)

    has_cli = (s["mmdc_log"] > 0 and s["svg_structure_schema"] > 0
               and s["overlap_initial"] > 0 and s["svgo_optimized"] > 0)
    has_gui = len(all_shots) >= 7  # tightened from >=5
    s["cross_channel"] = 1.0 if (has_cli and has_gui) else (0.4 if (has_cli or has_gui) else 0.0)

    # VLM rubric
    vlm_used = False
    if vlm_score_rubric and all_shots:
        rubric = {
            "vlm_drawio_ui": "截图中可见 Draw.io 桌面版菜单栏 / 工具栏 / 右侧 Format 面板",
            "vlm_diagram_real": "截图中可见多个带文字标签的方框 / 圆形节点和箭头连线",
            "vlm_overlap_visible": "overlap 截图中能直观看到节点文字遮盖或箭头交叉成乱麻",
            "vlm_styled_clean": "styled / optimized 截图中节点排列整齐、颜色已应用且无重叠",
        }
        try:
            vlm = vlm_score_rubric([str(p) for p in all_shots[:4]], rubric,
                                   instruction="评估 Draw.io 架构图修复任务的截图。")
            for k in rubric:
                s[k] = float(vlm.get(k, 0.0) or 0.0)
            vlm_used = any(s[k] > 0 for k in rubric)
        except Exception:
            pass

    # ---- weighted bucket scoring ----
    def _avg(keys):
        vals = [s[k] for k in keys if k in s]
        return sum(vals) / len(vals) if vals else 0.0

    core_keys = [
        "original_svg", "struct_fixed_svg", "struct_fixed_valid",
        "styled_svg", "styled_valid", "svgo_optimized", "optimized_valid",
        "size_smaller", "style_compliance", "edges_removed_ok",
        "overlap_struct", "struct_check",
    ]
    gui_keys = [
        "drawio_initial_shots", "drawio_struct_shots", "drawio_style_shots",
        "drawio_compare_shots", "screenshots_count", "screenshot_ocr",
        "cross_channel", "vlm_drawio_ui", "vlm_diagram_real",
        "vlm_overlap_visible", "vlm_styled_clean",
    ]
    aux_keys = [
        "mmdc_log", "svg_structure_schema", "structural_issues_schema",
        "overlap_initial", "xmllint_struct_log", "svgo_log",
        "xmllint_optimized_log", "size_compare_schema", "diff_report_schema",
        "evidence_index", "channel_switches_count",
        "report_length", "report_table",
    ]
    core = _avg(core_keys)
    gui = _avg(gui_keys)
    aux = _avg(aux_keys)
    base = 0.5 * core + 0.3 * gui + 0.2 * aux

    # ---- multi-layer hard gates (tightened) ----
    if not has_cli:
        base = min(base, 0.40)
    if not has_gui:
        base = min(base, 0.40)
    if s["screenshots_count"] < 0.6:
        base = min(base, 0.45)
    if s["struct_fixed_valid"] == 0 or s["styled_valid"] == 0 or s["optimized_valid"] == 0:
        base = min(base, 0.50)
    if s["edges_removed_ok"] == 0:
        base = min(base, 0.55)
    if s["style_compliance"] < 0.5:
        base = min(base, 0.55)
    if ocr_ratio < 0.4 and (pytesseract is not None):
        base = min(base, 0.55)
    if not vlm_used:
        base = min(base, 0.60)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DOC/task_3_mermaid_drawio_svg
```

## Skills

```
mermaid-cli (mmdc), xmllint, svgo, draw.io desktop, Python (xml.etree, geometry/IoU), pytesseract OCR
```

## Env

```
```

## Warmup

```bash
echo ZWNobyAnQWNxdWlyZTo6aHR0cDo6UHJveHkgImh0dHA6Ly8xMC4xNjAuMTk5LjIzMDoxNzg5MCI7IEFjcXVpcmU6Omh0dHBzOjpQcm94eSAiaHR0cDovLzEwLjE2MC4xOTkuMjMwOjE3ODkwIjsnIHwgdGVlIC9ldGMvYXB0L2FwdC5jb25mLmQvOTlwcm94eSA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQphcHQtZ2V0IHVwZGF0ZSAtcXEgPi9kZXYvbnVsbCAyPiYxIHx8IHRydWUKREVCSUFOX0ZST05URU5EPW5vbmludGVyYWN0aXZlIGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgbGlieG1sMi11dGlscyBweXRob24zIHB5dGhvbjMtcGlwIHdnZXQgY3VybCA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQp3aGljaCBub2RlICAgID4vZGV2L251bGwgMj4mMSB8fCAoIGN1cmwgLWZzU0wgaHR0cHM6Ly9kZWIubm9kZXNvdXJjZS5jb20vc2V0dXBfMjAueCB8IGJhc2ggLSA+L2Rldi9udWxsIDI+JjEgJiYgREVCSUFOX0ZST05URU5EPW5vbmludGVyYWN0aXZlIGFwdC1nZXQgaW5zdGFsbCAteSAtcXEgbm9kZWpzID4vZGV2L251bGwgMj4mMSApIHx8IHRydWUKbnBtIGxpc3QgLWcgQG1lcm1haWQtanMvbWVybWFpZC1jbGkgPi9kZXYvbnVsbCAyPiYxIHx8IG5wbSBpbnN0YWxsIC1nIEBtZXJtYWlkLWpzL21lcm1haWQtY2xpID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCm5wbSBsaXN0IC1nIHN2Z28gICAgICAgICAgICAgICAgICAgID4vZGV2L251bGwgMj4mMSB8fCBucG0gaW5zdGFsbCAtZyBzdmdvICAgICAgICAgICAgICAgICAgICA+L2Rldi9udWxsIDI+JjEgfHwgdHJ1ZQp3aGljaCBkcmF3aW8gPi9kZXYvbnVsbCAyPiYxIHx8IChEUkFXSU9fREVCPS90bXAvZHJhd2lvLmRlYiAmJiBjdXJsIC1mc1NMIC1vICREUkFXSU9fREVCIGh0dHBzOi8vZ2l0aHViLmNvbS9qZ3JhcGgvZHJhd2lvLWRlc2t0b3AvcmVsZWFzZXMvZG93bmxvYWQvdjI0LjcuMTcvZHJhd2lvLWFtZDY0LTI0LjcuMTcuZGViIDI+L2Rldi9udWxsICYmIERFQklBTl9GUk9OVEVORD1ub25pbnRlcmFjdGl2ZSBhcHQtZ2V0IGluc3RhbGwgLXkgLXFxICREUkFXSU9fREVCID4vZGV2L251bGwgMj4mMSkgfHwgdHJ1ZQpta2RpciAtcCAvdG1wX3dvcmtzcGFjZS9kaWFnIC90bXBfd29ya3NwYWNlL3Jlc3VsdHMgMj4vZGV2L251bGwgfHwgdHJ1ZQpbIC1mIC90bXBfd29ya3NwYWNlL2RpYWcvYXJjaF9kaWFncmFtLm1tZCBdIHx8IGNwIC90bXBfd29ya3NwYWNlL2FyY2hfZGlhZ3JhbS5tbWQgL3RtcF93b3Jrc3BhY2UvZGlhZy8gMj4vZGV2L251bGwgfHwgdHJ1ZQpbIC1mIC90bXBfd29ya3NwYWNlL2RpYWcvc3R5bGVfZ3VpZGUuanNvbiBdIHx8IGNwIC90bXBfd29ya3NwYWNlL3N0eWxlX2d1aWRlLmpzb24gL3RtcF93b3Jrc3BhY2UvZGlhZy8gMj4vZGV2L251bGwgfHwgdHJ1ZQpERUJJQU5fRlJPTlRFTkQ9bm9uaW50ZXJhY3RpdmUgYXB0LWdldCBpbnN0YWxsIC15IC1xcSB0ZXNzZXJhY3Qtb2NyID4vZGV2L251bGwgMj4mMSB8fCB0cnVlCnBpcCBpbnN0YWxsIC1xIHB5dGVzc2VyYWN0IHBpbGxvdyBudW1weSAyPi9kZXYvbnVsbCB8fCB0cnVlCg== | base64 -d | bash
```


