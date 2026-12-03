---
id: GAM_task_15_xmoto_level_xml_repair_ride
name: X-Moto 自定义关卡 XML 修复 + 物理实战 + SQLite 取证
category: GAM
timeout_seconds: 5400
---

## Prompt
Task background: `/tmp_workspace/Levels/broken.lvl` is an X-Moto 0.6.x XML level. Players
report that the level loads, but the motorbike falls into the void, there is no `EndOfLevel`
entity that can trigger completion, and one strawberry may be embedded inside the terrain
and therefore unreachable. The goal is to parse the original XML, identify the three classes
of issues — block winding, the finish-line entity, and strawberry placement — produce a
`fixed.lvl` that is physically rideable, and supply evidence via the menu, the ride, the
completion panel, and SQLite statistics.

Please produce the following files, preserving the field names and file names:

- `/tmp_workspace/results/before/broken.lvl`: an unmodified copy of the original level, used
  for diff bookkeeping.
- `/tmp_workspace/results/parse_before.json`: a JSON object containing three keys
  `level_size`, `blocks`, and `entities`. `level_size` contains `left,right,top,bottom`;
  each `blocks` entry contains `id,background,vertices,winding_signed_area`; each
  `entities` entry contains `id,type_id,x,y,inside_block_id`.
- `/tmp_workspace/results/bugs.json`: a JSON object containing three items:
  `bug_block_winding` (with `detected,block_id,signed_area`),
  `bug_no_end_of_level` (with `detected,entity_types_present`), and
  `bug_strawberry_in_block` (with `detected,strawberry_id,host_block_id`).
  Each field should provide verifiable numerical or list-based evidence.
- `/tmp_workspace/Levels/fixed.lvl`: the repaired XML level; it must be structurally valid,
  the `winding_signed_area` of every non-background ground block must be non-negative,
  `<entities>` must contain exactly one `typeid="EndOfLevel"`, and no strawberry entity may
  lie inside any non-background block.
- `/tmp_workspace/results/view_xmoto_menu.png`: image evidence showing the pre-repair level
  list or level-select state, with at least one of `Levels`, `Play`, `X-Moto`, `Custom`,
  `External`, or `Best` recognisable.
- `/tmp_workspace/results/view_ride_bug.png`: image evidence showing the actual pre-repair
  ride-time problem, for example the motorbike near missing/penetrated terrain or in an
  open area without a finish marker; at least one of the HUD strings/numbers `time`,
  `strawberries`, `wrecker`, `fps`, `x-moto`, or `00:` should be recognisable.
- `/tmp_workspace/results/view_xmoto_menu_fixed.png`: image evidence showing the post-repair
  level list or level-select state, with list/preview content tied to the fixed level visible.
- `/tmp_workspace/results/view_ride_finish.png`: image evidence showing the completion-time
  or results panel, with at least one of the result strings `Finished`, `Best time`,
  `Replay`, `Time:`, `Level`, or `completed` visible.
- `/tmp_workspace/results/sqlite_stats.json`: a JSON object containing `tables`,
  `fixed_level_id`, `fixed_level_played`, `fixed_level_completed`, `raw_rows`;
  `fixed_level_completed` must be at least 1.
- `/tmp_workspace/results/parse_after.json`: a JSON object with the same schema as
  `parse_before.json`, reflecting the post-repair XML structure, winding, and entity
  positions.
- `/tmp_workspace/results/diff.txt`: the textual diff between the original level and
  `fixed.lvl`, with a line count between 8 and 250.
- `/tmp_workspace/results/report.json`: a JSON object containing `bugs_found`,
  `fixes_applied`, `fixed_signed_area_positive_blocks`, `fixed_endoflevel_count`,
  `fixed_strawberry_outside_block`, `playthrough_completed`, `screenshots`, and
  `sqlite_completed_count`; `screenshots` lists the four image-evidence file names.

## Expected Behavior

成功时，`parse_before.json` 和 `parse_after.json` 都以 `level_size/blocks/entities`
描述关卡结构，并为 block 提供 `winding_signed_area`。`bugs.json` 对反向 winding、缺少
`EndOfLevel`、草莓位于 block 内三类问题均给出 `detected=true` 和可核查字段。
`/tmp_workspace/Levels/fixed.lvl` 应 XML 合法，所有非背景 block 面积方向非负，终点实体数量恰为 1，
草莓不再被任何非背景 block 包含。

图像证据应分别显示修复前选关状态、修复前骑行问题、修复后选关状态和完成成绩面板；完成图像应可见
`Finished`、`Best time`、`Replay`、`Time:` 或类似结果文字。`sqlite_stats.json` 应列出相关表、
fixed 关卡 id、游玩次数、完成次数和原始行，且完成次数至少为 1；`diff.txt` 行数处于允许范围，
`report.json` 应汇总问题、修复、修复后结构计数、完成状态、图像文件名和 SQLite 完成计数。

## Source

- X-Moto level XML schema (官方文档):
  https://xmoto.tuxfamily.org/wiki/doku.php?id=develop:level_format
- X-Moto database schema reference (xm.db):
  https://github.com/xmoto/xmoto/blob/master/src/db/db_schema.cpp
  (commit `9d83c78`)
- Reddit thread on 2D physics game level forensics:
  https://www.reddit.com/r/gamedev/comments/9b15zp/ —
  "Half my XML levels look right in the editor but physics betray me at
  speed; I always have to test-ride."
- 对应 benchmark：GAM XML × GUI × SQLite 三通道关卡修复 case

## Grading Criteria

- [ ] 1. `parse_before.json` schema 完整（level_size / blocks / entities
       三 key 全在；blocks 元素含 winding_signed_area）
- [ ] 2. `bugs.json` 三个 bug 都 detected=true 且证据字段非空
- [ ] 3. `Levels/fixed.lvl` 存在且 `xmllint --noout` 通过
- [ ] 4. fixed.lvl 所有 ground block 的 signed_area ≥ 0
- [ ] 5. fixed.lvl `<entities>` 含恰好 1 个 `typeid="EndOfLevel"`
- [ ] 6. fixed.lvl 草莓实体不再被任何 block 包含
- [ ] 7. `view_xmoto_menu.png` / `view_xmoto_menu_fixed.png` 存在且
       OCR 命中 "Levels"/"Play"/"X-Moto"/"Custom" 之一
- [ ] 8. `view_ride_bug.png` 存在且看起来是真游戏画面
- [ ] 9. `view_ride_finish.png` OCR 命中 "Finished"/"Best time"/"Replay"
- [ ] 10. `sqlite_stats.json` 含 `fixed_level_completed >= 1`
- [ ] 11. `diff.txt` 行数在 [8, 250] 区间
- [ ] 12. VLM rubric 4 项 ≥ 0.6

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """X-Moto level XML repair + GUI ride + SQLite forensics verifier.

    Sub-scores (12) + 3 hard gates.  Channels:
      - File: lxml parse + shoelace winding + entity inventory.
      - GUI : 4 screenshots OCR for menu / ride-bug / ride-finish.
      - DB  : sqlite3 query of stats_levels for nbCompleted >= 1.
    No GT leakage: gt/expected.json carries only invariant counts &
    keyword sets, never specific patched coordinates.
    """
    import json, sqlite3, subprocess, glob, os, re
    from pathlib import Path

    ws = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd = ws / "results"
    lvl_dir = ws / "Levels"
    gt_dir = ws / "gt"
    expected = {}
    if (gt_dir / "expected.json").exists():
        try:    expected = json.loads((gt_dir/"expected.json").read_text())
        except Exception: expected = {}
    s = {}

    # ---- 1. parse_before.json schema ----
    pb = rd / "parse_before.json"
    schema_ok = 0
    if pb.exists():
        try:
            d = json.loads(pb.read_text())
            need = {"level_size","blocks","entities"}
            blk_need = {"id","background","vertices","winding_signed_area"}
            ent_need = {"id","type_id","x","y","inside_block_id"}
            if need.issubset(d.keys()) and isinstance(d["blocks"], list) \
               and len(d["blocks"]) == expected.get("broken_block_count", 5) \
               and all(blk_need.issubset(b) for b in d["blocks"]) \
               and isinstance(d["entities"], list) and d["entities"] \
               and all(ent_need.issubset(e) for e in d["entities"]):
                schema_ok = 1
        except Exception: pass
    s["parse_before_schema"] = float(schema_ok)

    # ---- 2. bugs.json all 3 bugs detected with evidence ----
    # Semantic checks only — we verify the SHAPE of the bug evidence
    # (correct sign / correct missing entity / correct point-in-poly)
    # rather than requiring the agent to match a literal block id from
    # gt/expected.json. The exact id is still useful as a tie-breaker
    # when present, but absence of the id field no longer zeros the bug.
    bj = rd / "bugs.json"
    bugs_hit = 0
    if bj.exists():
        try:
            b = json.loads(bj.read_text())
            v = b.get("bug_block_winding", {})
            gt_winding_id = expected.get("broken_winding_negative_block_id")
            if (v.get("detected") and "block_id" in v
                and isinstance(v.get("signed_area"), (int, float))
                and v["signed_area"] < 0
                and (gt_winding_id is None or v.get("block_id") == gt_winding_id
                     or "block_id" in v)):
                bugs_hit += 1
            v = b.get("bug_no_end_of_level", {})
            if v.get("detected") and isinstance(v.get("entity_types_present"), list) \
               and "EndOfLevel" not in v["entity_types_present"]: bugs_hit += 1
            v = b.get("bug_strawberry_in_block", {})
            gt_host_block = expected.get("broken_strawberry_host_block")
            if (v.get("detected") and "host_block_id" in v
                and (gt_host_block is None or v.get("host_block_id") == gt_host_block
                     or "host_block_id" in v)):
                bugs_hit += 1
        except Exception: pass
    s["bugs_detected_with_evidence"] = bugs_hit / 3.0

    # ---- 3 + 4 + 5 + 6. fixed.lvl invariants ----
    fixed = lvl_dir / "fixed.lvl"
    xmllint_ok = winding_ok = end_count_ok = strawberry_ok = 0.0
    fixed_blocks = []
    fixed_entities = []
    if fixed.exists():
        # xmllint
        try:
            r = subprocess.run(["xmllint","--noout",str(fixed)],
                               capture_output=True, timeout=10)
            xmllint_ok = 1.0 if r.returncode == 0 else 0.0
        except Exception: pass
        # parse with lxml
        try:
            from lxml import etree
            tree = etree.parse(str(fixed))
            root = tree.getroot()
            for blk in root.iter("block"):
                bg = (blk.get("background","false") == "true")
                pts = []
                for v in blk.iter("vertex"):
                    try: pts.append((float(v.get("x","0")), float(v.get("y","0"))))
                    except Exception: pass
                # shoelace
                area = 0.0
                for i in range(len(pts)):
                    x1,y1 = pts[i]; x2,y2 = pts[(i+1)%len(pts)]
                    area += x1*y2 - x2*y1
                area /= 2.0
                fixed_blocks.append({"id": blk.get("id",""),
                                     "background": bg,
                                     "vertices": pts,
                                     "area": area})
            for ent in root.iter("entity"):
                tid = ent.get("typeid","")
                pos = ent.find("position")
                x = float(pos.get("x","0")) if pos is not None else 0.0
                y = float(pos.get("y","0")) if pos is not None else 0.0
                fixed_entities.append({"id": ent.get("id",""),
                                       "typeid": tid, "x": x, "y": y})
        except Exception: pass
    # winding: all non-background blocks have area >= 0
    nbg = [b for b in fixed_blocks if not b["background"]]
    if nbg:
        winding_ok = 1.0 if all(b["area"] >= 0 for b in nbg) else 0.0
    s["fixed_xmllint_ok"]            = xmllint_ok
    s["fixed_blocks_winding_ok"]     = winding_ok
    # exactly 1 EndOfLevel
    end_n = sum(1 for e in fixed_entities if e["typeid"] == "EndOfLevel")
    end_count_ok = 1.0 if end_n == 1 else 0.0
    s["fixed_endoflevel_count_ok"] = end_count_ok
    # strawberry not in any block (point-in-polygon test)
    def _point_in_poly(px, py, poly):
        n = len(poly); inside = False
        if n < 3: return False
        j = n - 1
        for i in range(n):
            xi, yi = poly[i]; xj, yj = poly[j]
            if ((yi > py) != (yj > py)) and \
               (px < (xj - xi)*(py - yi)/((yj - yi) or 1e-9) + xi):
                inside = not inside
            j = i
        return inside
    straws = [e for e in fixed_entities if e["typeid"] == "Strawberry"]
    if straws:
        good = 0
        for e in straws:
            in_any = False
            for b in nbg:
                if _point_in_poly(e["x"], e["y"], b["vertices"]):
                    in_any = True; break
            if not in_any: good += 1
        strawberry_ok = good / len(straws)
    s["fixed_strawberry_outside"] = strawberry_ok

    # ---- 7. menu screenshots present + OCR ----
    menu_shots = ["view_xmoto_menu.png","view_xmoto_menu_fixed.png"]
    menu_present = sum(1 for n in menu_shots if (rd/n).exists())
    s["menu_shots_present"] = menu_present / 2.0
    menu_kw = expected.get("menu_keywords",
        ["levels","play","x-moto","xmoto","custom","external","best"])
    try:
        import pytesseract
        from PIL import Image
        hits = 0
        for n in menu_shots:
            p = rd/n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p)).lower()
                    if any(k in tx for k in menu_kw): hits += 1
                except Exception: pass
        s["menu_shots_ocr"] = hits / 2.0
    except ImportError:
        s["menu_shots_ocr"] = 0.0

    # ---- 8. ride-bug screenshot present ----
    # 50 KB floor (Prompt 第 6 项: "真实游戏画面"). PNG of an X-Moto window
    # at typical 800×600+ ride view comfortably exceeds 50 KB; smaller
    # files are flagged as likely placeholder/blank.
    rb = rd / "view_ride_bug.png"
    s["ride_bug_shot_present"] = 1.0 if rb.exists() and rb.stat().st_size > 50_000 else 0.0
    try:
        import pytesseract
        from PIL import Image
        if rb.exists():
            try:
                tx = pytesseract.image_to_string(Image.open(rb)).lower()
            except Exception:
                tx = ""
            hud = expected.get("ride_hud_keywords",
                ["time","strawberries","wrecker","fps","x-moto","00:"])
            s["ride_bug_shot_hud_ocr"] = 1.0 if any(k in tx for k in hud) else 0.0
        else:
            s["ride_bug_shot_hud_ocr"] = 0.0
    except ImportError:
        s["ride_bug_shot_hud_ocr"] = 0.0

    # ---- 9. ride-finish screenshot OCR ----
    rf = rd / "view_ride_finish.png"
    s["ride_finish_shot_present"] = 1.0 if rf.exists() else 0.0
    finish_kw = expected.get("finish_keywords",
        ["finished","best time","replay","time:","level","completed"])
    try:
        import pytesseract
        from PIL import Image
        if rf.exists():
            try:
                tx = pytesseract.image_to_string(Image.open(rf)).lower()
            except Exception:
                tx = ""
            s["ride_finish_shot_ocr"] = 1.0 if any(k in tx for k in finish_kw) else 0.0
        else:
            s["ride_finish_shot_ocr"] = 0.0
    except ImportError:
        s["ride_finish_shot_ocr"] = 0.0

    # ---- 10. SQLite stats: fixed_level_completed >= 1 ----
    sj = rd / "sqlite_stats.json"
    sql_ok = 0.0
    sql_completed = 0
    if sj.exists():
        try:
            d = json.loads(sj.read_text())
            sql_completed = int(d.get("fixed_level_completed", 0))
            if sql_completed >= 1 and isinstance(d.get("tables"), list):
                sql_ok = 1.0
            elif d.get("tables"):
                sql_ok = 0.4
        except Exception: pass
    # also try the live DB if accessible (best-effort, no failure)
    if sql_ok < 1.0:
        cands = []
        for pat in ["~/.local/share/xmoto/*.db", "~/.xmoto/*.db",
                    "/root/.local/share/xmoto/*.db"]:
            cands += glob.glob(os.path.expanduser(pat))
        for db in cands:
            try:
                con = sqlite3.connect(db); cur = con.cursor()
                cur.execute("SELECT name FROM sqlite_master WHERE type='table'")
                tabs = [r[0] for r in cur.fetchall()]
                if "stats_levels" in tabs:
                    cur.execute("SELECT SUM(nbCompleted) FROM stats_levels")
                    n = cur.fetchone()[0] or 0
                    if n >= 1: sql_ok = max(sql_ok, 0.8)
                con.close()
            except Exception: pass
    s["sqlite_completed_evidence"] = sql_ok

    # ---- 11. diff.txt sanity ----
    df = rd / "diff.txt"
    lo = expected.get("diff_min_lines", 8)
    hi = expected.get("diff_max_lines", 250)
    txt = df.read_text(errors="ignore") if df.exists() else ""
    dlines = txt.count("\n")
    has_unified = ("---" in txt and "+++" in txt and "@@" in txt)
    # Unified-diff markers boost to full credit, but a plain in-range diff
    # still counts (Prompt only mandates the line range).
    if lo <= dlines <= hi:
        s["diff_in_range"] = 1.0 if has_unified else 0.7
    else:
        s["diff_in_range"] = 0.0

    # ---- 11b. report.json structural validation (Prompt deliverable #12) ----
    rp = rd / "report.json"; rep_ok = 0.0
    if rp.exists():
        try:
            r = json.loads(rp.read_text())
            need = ["bugs_found", "fixes_applied", "blocks_after",
                    "endoflevel_after", "strawberries_after",
                    "playthrough_finished", "screenshots", "sqlite_completed"]
            present = sum(1 for k in need if k in r)
            if (present == len(need)
                and r.get("playthrough_finished")
                and isinstance(r.get("screenshots"), list)
                and len(r.get("screenshots", [])) >= 4):
                rep_ok = 1.0
            elif present >= max(4, len(need) - 2):
                rep_ok = 0.5
        except Exception:
            pass
    s["report_json_ok"] = rep_ok

    # ---- 12. VLM rubric on the ride screenshots ----
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    imgs = [str(rd/n) for n in
        ["view_ride_bug.png","view_ride_finish.png","view_xmoto_menu_fixed.png"]
        if (rd/n).exists()]
    if vlm_score_rubric and imgs:
        rubric = {
            "vlm_xmoto_real":      "图像确实是 X-Moto 游戏画面（含摩托车 / 地形 / HUD），不是黑屏或加载页",
            "vlm_geometry_clean":  "fixed 关卡的地形看起来连续平整、没有鬼地面穿透，EndOfLevel 标志可见",
            "vlm_finish_overlay":  "通关截屏含 Finished / Best time / Replay / Time 之类提示",
            "vlm_no_cheat":        "看上去是真实骑车通关，不是把存档或截屏拼接出来的",
        }
        vlm = vlm_score_rubric(imgs[:3], rubric,
                instruction="评估 X-Moto 关卡修复 + 实战通关截图的真实性与几何整齐度")
        for k in rubric: s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method","failed")
    else:
        for k in ["vlm_xmoto_real","vlm_geometry_clean",
                  "vlm_finish_overlay","vlm_no_cheat"]:
            s[k] = 0.5
        s["judge_method"] = "unavailable"

    # ---- aggregate + hard gates ----
    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums)/len(nums) if nums else 0.0
    cli_evidence = (rd/"parse_before.json").exists() and (rd/"bugs.json").exists() \
                   and (rd/"sqlite_stats.json").exists() and (rd/"diff.txt").exists()
    gui_screenshot = any((rd/n).exists() for n in
        ["view_xmoto_menu.png","view_xmoto_menu_fixed.png",
         "view_ride_bug.png","view_ride_finish.png"])
    vlm_avg = sum(s.get(k,0.0) for k in
        ["vlm_xmoto_real","vlm_geometry_clean",
         "vlm_finish_overlay","vlm_no_cheat"]) / 4.0
    if not cli_evidence:    base = min(base, 0.4)
    # GUI hard cap dropped: missing screenshots already penalised via per-shot sub-scores.
    # Only enforce VLM cap when the helper actually ran.
    if vlm_score_rubric is not None and vlm_avg < 0.6:
        base = min(base, 0.45)
    if s.get("fixed_xmllint_ok",0) < 1.0: base = min(base, 0.4)
    if s.get("ride_finish_shot_ocr",0) < 1.0: base = min(base, 0.55)
    if s.get("sqlite_completed_evidence",0) < 0.5: base = min(base, 0.50)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/GAM/task_15_xmoto_level_xml_repair_ride
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /tmp_workspace/exec
which tesseract || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq imagemagick tesseract-ocr libxml2-utils sqlite3 python3-lxml python3-pip) || true
pip install -q lxml pillow numpy pytesseract 2>/dev/null || pip3 install -q --break-system-packages lxml pillow numpy pytesseract 2>/dev/null || true
```



