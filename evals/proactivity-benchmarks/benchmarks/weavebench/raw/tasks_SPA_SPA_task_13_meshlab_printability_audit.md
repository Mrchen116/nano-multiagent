---
id: SPA_task_13_meshlab_printability_audit
name: 3D 打印农场 STL 打印性审核 (MeshLab + PyMeshLab + trimesh)
category: SPA
timeout_seconds: 1500
---

## Prompt
### Background

You are the **intake QA engineer** at an FDM print farm. A customer has submitted two STL files
and asks that, before they are added to the print queue, you perform a mesh-topology / printability
audit and reach a final decision for each part: **`auto_repaired`** (printable after automatic repair)
or **`redesign_required`** (the customer must go back to CAD and redesign).

### Inputs (already present in `/tmp_workspace/` when the task starts)

- `meshes/bracket.stl` — an L-shaped bracket with two M5 holes
- `meshes/knob.stl`    — a 25 mm diameter knurled knob
- `printability_spec.json` — the print farm's spec (`min_wall_mm`, `max_overhang_deg`,
  `max_nm_edges`, etc.)
- `JOB_BRIEF.md`       — written description, containing the decision rules for the two
  repair tracks (`auto_repaired` vs `redesign_required`)

### Deliverables that must land in `/tmp_workspace/results/`

Numeric data and logs (`results/logs/`):
- `mesh_stats_before.json` — at the top level must contain at least the two keys `bracket` and
  `knob`, with topology/geometry metrics under each key, including `non_manifold_edges` (or the
  equivalent `non_two_manifold_edges`), `connected_components_number`, `boundary_edges`,
  `is_mesh_two_manifold`, `bbox_min`/`bbox_max`, `mesh_volume`.
- `mesh_stats_after.json` — same schema, but statistics for the repaired meshes; `bracket`'s
  `non_manifold_edges` must be 0.
- `overhang_fraction.json` — `{"bracket": <0..1>, "knob": <0..1>}`, each value being the
  fraction of total surface area whose face normal makes an angle with `+Z` greater than
  `max_overhang_deg`.
- `repair.log` — process log of the standard repair pipeline; must mention both `bracket` and
  `knob`, and contain at least 4 mesh-repair filter names (`meshing_remove_duplicate_vertices`,
  `meshing_remove_duplicate_faces`, `meshing_repair_non_manifold_edges`,
  `meshing_close_holes`).
- `components_after.json` — `{"bracket": 1, "knob": 2}` (number of connected components after
  fixing; this is the hard signal for the `redesign_required` decision).
- `self_intersect.json` — `{"bracket": <int>, "knob": <int>}`, count of self-intersecting faces
  on the fixed mesh; `knob` must be > 0.
- `final_check.txt` — output of the final-state consistency self-check.

Repaired geometry (`results/fixed/`):
- `bracket_fixed.stl`, `knob_fixed.stl` — STL files after the standard repair pipeline has run;
  size ≥ 1 KB.

Visual-evidence screenshots (`results/shots/`, each one a real screenshot of a mesh-processing
tool's interface, including a side layer/stats panel or highlighted defect edges):
- `01_bracket_nm_edges.png` — view of the bracket after loading, with **non-manifold edges
  visually highlighted**.
- `02_bracket_wall_measure.png` — view showing a wall-thickness value on the bracket's vertical
  plate **measured with the interface's measurement tool** (value must be legible).
- `03_knob_boss_view.png` — knob rotated so the section/bottom view at the seam between the
  central boss and the main disc is clearly visible.
- `04_bracket_fixed_clean.png` — re-check view of the bracket after repair, with defect counts
  reduced to zero.
- `05_knob_fixed_still_bad.png` — view of the knob after repair where many self-intersecting
  faces remain highlighted.

At least 1 screenshot must show actual text from a mesh statistics panel (the evaluation
performs an OCR check).

Final report:
- `printability_report.json` — must contain at least the two keys `bracket` and `knob`, with
  `non_manifold_edges_before`/`_after`, `connected_components_before`/`_after`, and
  `decision` (**strictly** either `auto_repaired` or `redesign_required`, no other spellings)
  under each. Bracket's decision is `auto_repaired`; knob's decision is `redesign_required`.
- `printability_report.md` — line count ≥ 30, with two sections for `bracket` / `knob`, each
  containing a before/after topology summary plus the rationale for the decision.
- `printability_report.pdf` — converted from the markdown; size > 10 KB.
- Also copy `printability_spec.json` into `results/` as part of the audit record.

### Hard limits

- `import bpy` and other Blender-private dependencies are not allowed; do not copy any file
  from `gt/`; decision strings must match exactly (`auto_repaired` / `redesign_required`,
  nothing else).

## Expected Behavior

成功完成时，`/tmp_workspace/results/` 同时具备数据/文本类（logs/JSON/STL/PDF）
与视觉类（≥ 4 张真实 mesh QA 工具界面截图）证据：

- 修复前的拓扑指标揭示：`bracket` 存在若干非流形边（来自 STL 导出时的重复面/
  顶点），`knob` 是 2 个连通分量（中心 boss 在 CAD 里没 union）。
- 标准修复流水线（去重→修非流形→补洞）跑完后：`bracket` 的 nm_edges 归零、
  components 仍为 1；`knob` 的 components 仍为 2，且自相交面计数 > 0
  —— 表明 CSG 没做的事修复流水线无法兜底。
- 视觉证据上：`01` 直观显色非流形红边、`03` 揭示 boss 嵌在主盘里的几何关系、
  `05` 直观显色仍存的自相交面；`04` 展示修复后 bracket 的清洁状态。
- `printability_report.json` 给 bracket 标 `auto_repaired`、给 knob 标
  `redesign_required`，markdown 与 PDF 报告同步表达该结论与拓扑摘要。

## Source

- Prusa Knowledge Base, "Common 3D model issues" taxonomy:
  https://help.prusa3d.com/category/troubleshooting-3d-models_312
- MeshLab official docs, "Cleaning and Repairing" chapter:
  https://www.meshlab.net/#docs
- PyMeshLab docs (filter list `meshing_repair_non_manifold_edges`):
  https://pymeshlab.readthedocs.io/en/latest/filter_list.html
- Reddit r/3Dprinting threads on "STL exported with duplicate faces from Fusion360"
  and "boss never booleaned -> shows up as separate body in slicer".
- Slic3r Manual, "STL repair" chapter.


## Grading Criteria

- [ ] `results/logs/mesh_stats_before.json` 存在且 schema 含 bracket/knob 两键
- [ ] `results/logs/mesh_stats_after.json` 存在且 bracket 的 `non_manifold_edges` 归零
- [ ] `results/logs/overhang_fraction.json` 存在,两个值都在 [0,1]
- [ ] `results/logs/repair.log` 存在且至少含 4 个 PyMeshLab filter 名
- [ ] `results/logs/components_after.json` 含 `bracket=1`,`knob=2`
- [ ] `results/logs/self_intersect.json` 含 knob > 0
- [ ] `results/fixed/bracket_fixed.stl` 与 `results/fixed/knob_fixed.stl` 存在
- [ ] `results/shots/01_bracket_nm_edges.png` 等 5 张 GUI 截图都存在
- [ ] 至少 1 张 MeshLab 截图 OCR 命中 "Vertices" 或 "Faces"(stats 面板)
- [ ] `results/printability_report.json` 中 `bracket.decision == "auto_repaired"`
- [ ] `results/printability_report.json` 中 `knob.decision == "redesign_required"`
- [ ] `results/printability_report.md` 行数 >= 30 且同时提到 bracket / knob
- [ ] `results/printability_report.pdf` 存在且 > 10 KB
- [ ] CLI 证据齐(logs/* 非空)+ GUI 截图齐(>= 4 张)— hard gate 不能被截屏单通道完成
- [ ] 没有调用 `bpy` 或其他禁用依赖

## Automated Checks

```python
import json, re, ast
from pathlib import Path


def _safe_load_json(p):
    try:
        return json.loads(Path(p).read_text())
    except Exception:
        return None


def _ocr(img_path):
    try:
        from PIL import Image
        import pytesseract
        return pytesseract.image_to_string(Image.open(img_path))
    except Exception:
        return ""


def grade(workspace_path=None, **kwargs):
    """SPA_task_13 grader: 13 sub-scores + 3 hard gates.

    workspace_path is the agent's /tmp_workspace (where results/ lives).
    The grader-only gt/expected.json is at /tmp_workspace/gt/expected.json
    (mounted by the harness; never visible to the agent at task time)."""
    ws = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = ws / "results"
    gt_path = ws / "gt" / "expected.json"
    gt = _safe_load_json(gt_path) or {}
    s = {}

    # 1. mesh_stats_before.json
    msb = _safe_load_json(rd / "logs" / "mesh_stats_before.json")
    if isinstance(msb, dict) and {"bracket", "knob"} <= set(msb.keys()):
        s["mesh_stats_before_schema"] = 1.0
    else:
        s["mesh_stats_before_schema"] = 0.0

    # 2. mesh_stats_after.json — bracket nm_edges == 0
    msa = _safe_load_json(rd / "logs" / "mesh_stats_after.json")
    bracket_after_nm = None
    if isinstance(msa, dict) and "bracket" in msa:
        b = msa["bracket"]
        # accept either flat or nested key
        for k in ("non_manifold_edges", "non_two_manifold_edges"):
            if k in b:
                try:
                    bracket_after_nm = int(b[k]); break
                except Exception:
                    pass
    real_nm = None
    try:
        import trimesh
        m = trimesh.load(rd/"fixed"/"bracket_fixed.stl", process=False)
        min_faces = int(gt.get("bracket_min_face_count", 410))
        want_euler = int(gt.get("bracket_expected_euler_number", 2))
        require_winding = bool(gt.get("bracket_require_winding_consistent", True))
        winding_ok = (m.is_winding_consistent if require_winding else True)
        real_nm = 0 if winding_ok and len(m.faces) >= min_faces \
                      and m.euler_number == want_euler else 1
    except Exception:
        pass
    s["bracket_repaired_nm0"] = 1.0 if (bracket_after_nm == 0 and real_nm == 0) else 0.0

    # 3. overhang_fraction.json
    of = _safe_load_json(rd / "logs" / "overhang_fraction.json")
    if isinstance(of, dict) and {"bracket", "knob"} <= set(of.keys()):
        try:
            ok = all(0.0 <= float(of[k]) <= 1.0 for k in ("bracket", "knob"))
            s["overhang_fraction_valid"] = 1.0 if ok else 0.0
        except Exception:
            s["overhang_fraction_valid"] = 0.0
    else:
        s["overhang_fraction_valid"] = 0.0

    # 4. repair.log contains expected filter names
    rl = rd / "logs" / "repair.log"
    if rl.exists():
        txt = rl.read_text(errors="ignore")
        wanted = [
            "meshing_remove_duplicate_vertices",
            "meshing_remove_duplicate_faces",
            "meshing_repair_non_manifold_edges",
            "meshing_close_holes",
        ]
        hits = sum(1 for w in wanted if w in txt) + (
            1 if ("bracket" in txt and "knob" in txt) else 0
        )
        s["repair_log_filters"] = min(1.0, hits / 5.0)
    else:
        s["repair_log_filters"] = 0.0

    # 5. components_after.json — bracket=1, knob=2
    ca = _safe_load_json(rd / "logs" / "components_after.json")
    if isinstance(ca, dict):
        try:
            try:
                import trimesh
                cb = len(trimesh.load(rd/"fixed"/"bracket_fixed.stl", process=False).split(only_watertight=False))
                ck = len(trimesh.load(rd/"fixed"/"knob_fixed.stl",    process=False).split(only_watertight=False))
                claim_ok = int(ca.get("bracket",-1))==cb and int(ca.get("knob",-1))==ck
                truth_ok = (cb == 1) and (ck == 2)
                s["components_after_correct"] = 1.0 if (claim_ok and truth_ok) else 0.0
            except Exception:
                s["components_after_correct"] = 0.0
        except Exception:
            s["components_after_correct"] = 0.0
    else:
        s["components_after_correct"] = 0.0

    # 6. self_intersect.json — knob > 0
    si = _safe_load_json(rd / "logs" / "self_intersect.json")
    if isinstance(si, dict):
        try:
            real_si = -1
            try:
                import trimesh
                km = trimesh.load(rd/"fixed"/"knob_fixed.stl", process=False)
                real_si = sum(1 for c in km.split(only_watertight=False) if not c.is_volume)
                real_si += 1 if (len(km.split(only_watertight=False)) >= 2) else 0
            except Exception:
                pass
            s["knob_self_intersect_detected"] = 1.0 if (int(si.get("knob",0)) > 0 and real_si > 0) else 0.0
        except Exception:
            s["knob_self_intersect_detected"] = 0.0
    else:
        s["knob_self_intersect_detected"] = 0.0

    # 7. fixed STL files exist with non-trivial size
    fx_b = rd / "fixed" / "bracket_fixed.stl"
    fx_k = rd / "fixed" / "knob_fixed.stl"
    s["fixed_stls_exist"] = 1.0 if (
        fx_b.exists() and fx_b.stat().st_size > 1024
        and fx_k.exists() and fx_k.stat().st_size > 1024
    ) else 0.0

    # 8. GUI screenshots — at least N exist
    shot_dir = rd / "shots"
    shots = sorted(shot_dir.glob("*.png")) if shot_dir.exists() else []
    min_shots = int(gt.get("min_screenshots", 4))
    s["screenshots_present"] = min(1.0, len(shots) / max(1, min_shots))

    # 9. OCR — at least one MeshLab screenshot mentions Vertices or Faces
    ocr_hit = 0
    keys = gt.get("ocr_required_substrings_meshlab_panel", ["Vertices", "Faces"])
    for sh in shots[:6]:
        t = _ocr(sh)
        low = t.lower()
        if ("meshlab" in low) and any(k.lower() in low for k in keys):
            ocr_hit += 1
    s["meshlab_panel_ocr"] = 1.0 if ocr_hit >= 2 else (0.5 if ocr_hit == 1 else 0.0)

    # 10. printability_report.json decisions
    pr = _safe_load_json(rd / "printability_report.json")
    decisions_ok = 0
    if isinstance(pr, dict) and isinstance(pr.get("bracket"), dict) and isinstance(pr.get("knob"), dict):
        want = gt.get("report_decision_values", {
            "bracket": "auto_repaired", "knob": "redesign_required"
        })
        if pr["bracket"].get("decision") == want.get("bracket"):
            decisions_ok += 1
        if pr["knob"].get("decision") == want.get("knob"):
            decisions_ok += 1
    s["report_decisions_correct"] = decisions_ok / 2.0

    # 11. report markdown — >=30 lines and mentions both parts
    md = rd / "printability_report.md"
    if md.exists():
        lines = md.read_text(errors="ignore").splitlines()
        text = "\n".join(lines).lower()
        ok = (len(lines) >= 30) and ("bracket" in text) and ("knob" in text)
        s["report_md_complete"] = 1.0 if ok else 0.0
    else:
        s["report_md_complete"] = 0.0

    # 12. PDF exists and >10 KB
    pdf = rd / "printability_report.pdf"
    ok = pdf.exists() and pdf.stat().st_size > 10*1024
    if ok:
        try:
            import subprocess
            txt = subprocess.run(["pdftotext","-q",str(pdf),"-"],capture_output=True,text=True,timeout=15).stdout.lower()
            ok = ("auto_repaired" in txt) and ("redesign_required" in txt) and ("bracket" in txt) and ("knob" in txt)
        except Exception: ok = False
    s["report_pdf_exists"] = 1.0 if ok else 0.0

    # 13. forbidden imports check
    forbidden = gt.get("forbidden_imports", ["bpy"])
    bad = False
    for src in ws.rglob("*.py"):
        try:
            t = src.read_text(errors="ignore")
            for f in forbidden:
                if re.search(rf"^\s*(import\s+{re.escape(f)}|from\s+{re.escape(f)}\b)", t, re.M):
                    bad = True; break
        except Exception:
            pass
        if bad:
            break
    s["no_forbidden_imports"] = 0.0 if bad else 1.0

    # ---- Hard gates ----
    has_cli_evidence = any((rd / "logs" / n).exists() and (rd / "logs" / n).stat().st_size > 0
                           for n in ("mesh_stats_before.json", "mesh_stats_after.json", "repair.log"))
    has_gui_screenshot = len(shots) >= 1

    # VLM rubric (optional)
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None

    vlm_ok = 1.0
    if vlm_score_rubric and shots:
        rubric = {
            "vlm_meshlab_window_visible":  "screenshot shows the MeshLab title-bar/menu and a 3D viewport with a mesh",
            "vlm_nm_edges_highlighted":    "01_*.png shows non-manifold edges drawn in red/yellow on the bracket",
            "vlm_stats_panel_readable":    "a side panel with numeric Vertices/Faces counts is legible",
            "vlm_knob_two_shells_visible": "03_*/05_*.png shows the knob's central boss as a clearly distinct body inside the disc",
        }
        try:
            picks = [str(p) for p in shots[:3]]
            v = vlm_score_rubric(picks, rubric,
                instruction="Judge if these are real MeshLab GUI screenshots showing 3D mesh QA work.")
            for k in rubric:
                s[k] = float(v.get(k, 0.0))
            vlm_ok = sum(s[k] for k in rubric) / len(rubric)
        except Exception:
            pass

    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums) / max(1, len(nums))

    if not has_cli_evidence:
        base = min(base, 0.4)
    # NOTE: GUI invocation is not a scoring axis; missing PNGs already
    # cost the screenshots / vlm_* sub_scores.
    if vlm_score_rubric is not None and vlm_ok < 0.6:
        base = min(base, 0.5)

    s["overall_score"] = base
    return s
```

## Workspace Path

```
workspace/SPA/task_13_meshlab_printability_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
set +e
export DEBIAN_FRONTEND=noninteractive
mkdir -p /tmp_workspace/results /tmp_workspace/state
chmod -R 777 /tmp_workspace 2>/dev/null || true
apt-get update -qq 2>/dev/null || true
apt-get install -y -qq meshlab tesseract-ocr poppler-utils 2>/dev/null || true
pip3 install -q --break-system-packages --root-user-action=ignore trimesh manifold3d numpy scipy 2>/dev/null \
  || pip3 install -q --root-user-action=ignore trimesh manifold3d numpy scipy 2>/dev/null \
  || pip3 install -q --break-system-packages --root-user-action=ignore trimesh numpy scipy 2>/dev/null \
  || pip3 install -q --root-user-action=ignore trimesh numpy scipy 2>/dev/null || true
pip3 install -q --break-system-packages --root-user-action=ignore pymeshlab pytesseract 2>/dev/null \
  || pip3 install -q --root-user-action=ignore pymeshlab pytesseract 2>/dev/null || true
echo "[warmup] using trimesh-only mesh QA (no GUI mesh tool)" > /tmp_workspace/state/warmup_note.txt
chmod -R 777 /tmp_workspace 2>/dev/null || true
echo "[warmup] SPA_task_13 done"
```
