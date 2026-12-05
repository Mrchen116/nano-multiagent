---
id: GAM_task_14_supertux_level_repair_play
name: SuperTux 自定义关卡几何修复 + 编辑器+实战双视图通关
category: GAM
timeout_seconds: 5400
---

## Prompt
Task background: `/tmp_workspace/levels/broken.stl` is a SuperTux custom level in
the Lisp S-expression text format. Playtesters report that the opening route may
be broken due to inconsistent tilemap row widths, the goal `firefly` may sit
outside the sector, and the `infoblock` may be buried inside solid tiles. The
goal is to parse the original level structure, record evidence for the three
classes of geometry problems, produce a parseable and completable `fixed.stl`,
and supply editor views, bug-state captures, completion-state captures, and a
save-state excerpt as evidence.

Please produce the following files, preserving the field names and file names:

- `/tmp_workspace/results/before/level.stl`: an untouched copy of the original
  level, used for diff records.
- `/tmp_workspace/results/parse_before.json`: a JSON object with four keys
  `sector_size`, `tilemaps`, `objects`, `spawnpoints`. `tilemaps` entries
  contain `name,width,height,tiles_count,z_pos`; `objects` entries must at
  least describe the `kind,x,y` of `firefly` and `infoblock`; `spawnpoints`
  entries contain `name,x,y`.
- `/tmp_workspace/results/bugs.json`: a JSON object containing three items:
  `bug_tilemap_stride` (with `detected,declared_width,actual_row_stride`,
  optionally `tilemap_name`), `bug_firefly_oob` (with
  `detected,firefly_xy,sector_size`), and `bug_infoblock_buried` (with
  `detected,infoblock_xy,tile_id_under`). Each item's fields should document
  the triggering evidence in terms of row width, coordinates, or tile id.
- `/tmp_workspace/levels/fixed.stl`: the repaired level file; it must parse as
  S-expression, the main tilemap must satisfy
  `len(tiles) == width * height`, the unique `firefly` must lie inside the
  sector and close to reachable ground, and the `infoblock` must sit on an
  air cell where `tile_id_under == 0`.
- `/tmp_workspace/results/view_editor_before.png`: image evidence showing the
  editor view and tilemap canvas of the original level, with readable text
  such as `Editor`, `Sector`, `Tilemap`, `SuperTux`, or `Level`.
- `/tmp_workspace/results/view_play_bug.png`: image evidence showing a real
  in-game bug state before the fix, e.g. Tux falling out of the playable area,
  the goal being invisible, or the infoblock being buried; readable HUD text
  or numbers such as `Coins`, `Lives`, `Tux`, `Time`, or `Score`.
- `/tmp_workspace/results/view_editor_after.png`: image evidence showing the
  post-repair editor view, where the firefly goal should be visible and near
  the ground, and the tilemap should show no obvious misalignment.
- `/tmp_workspace/results/view_play_finish.png`: image evidence showing the
  level-completion state, with readable result text such as
  `Level Finished`, `You Win`, `Bonus`, `goal`, or `completed`.
- `/tmp_workspace/results/save_excerpt.sexp`: a non-empty S-expression excerpt
  from the SuperTux progress state, which must parse and relate to progress on
  the repaired level.
- `/tmp_workspace/results/parse_after.json`: a JSON object with the same schema
  as `parse_before.json`; for the `infoblock` object it should include
  `tile_id_under: 0` to demonstrate that it sits on an air cell.
- `/tmp_workspace/results/diff.txt`: textual diff between the original level
  and `fixed.stl`, between 6 and 200 lines.
- `/tmp_workspace/results/report.json`: a JSON object containing
  `bugs_found`, `fixes_applied`, `tilemap_stride_after`, `firefly_xy_after`,
  `infoblock_xy_after`, `playthrough_finished`, `screenshots`,
  `save_state_file`; `screenshots` lists the four image evidence file names.

## Expected Behavior

成功时，`parse_before.json` 和 `parse_after.json` 都以
`sector_size/tilemaps/objects/spawnpoints` 描述关卡结构；`bugs.json` 对 tilemap 行宽不一致、
firefly 越界、infoblock 埋在非空气格三类问题均给出 `detected=true` 和可核查字段。
`/tmp_workspace/levels/fixed.stl` 应可解析，主 tilemap 数量关系正确，firefly 位于 sector 内且贴近地面，
infoblock 的 `tile_id_under` 为 0。

图像证据应分别显示原始编辑视图、修复前问题状态、修复后编辑视图和关卡完成结果；完成图像应可见
`Level Finished`、`You Win`、`Bonus` 或类似结果文字。`save_excerpt.sexp` 应非空且可解析，
`diff.txt` 行数处于允许范围，`report.json` 应汇总问题、修复、修复后的几何数值、完成状态、
图像文件名和存档摘录文件名。

## Source

- SuperTux level format reference (S-expression):
  https://github.com/SuperTux/supertux/blob/v0.6.3/data/levels/world1/01_castle-cooler.stl
- SuperTux Lisp `.stl` schema docs:
  https://github.com/SuperTux/supertux/blob/v0.6.3/docs/level-format.md
- Reddit thread on visual-loop platformer testing:
  https://www.reddit.com/r/gamedev/comments/1at4q9b/ —
  "I cannot tell from the JSON alone whether the platforming is fair;
   you have to actually run a few jumps."
- 对应 benchmark：GAM 视觉×文件双通道关卡修复 case

## Grading Criteria

- [ ] 1. `parse_before.json` schema 完整（sector_size + tilemaps +
       objects + spawnpoints 四 key 都在）
- [ ] 2. `bugs.json` 三个 bug 都 detected=true 且证据字段非空
- [ ] 3. `levels/fixed.stl` 存在且能 `sexpdata.loads()` 不抛异常
- [ ] 4. fixed.stl 主 tilemap 满足 `len(tiles) == width * height`
- [ ] 5. fixed.stl 唯一 firefly 坐标落在 sector 内、贴近地面
- [ ] 6. fixed.stl infoblock 在 tile id == 0 的格子里
- [ ] 7. `view_editor_before.png` / `view_editor_after.png` 都存在且 OCR
       命中 "Editor"/"Sector"/"Tilemap" 之一
- [ ] 8. `view_play_bug.png` 存在且看起来是真游戏画面（OCR 命中 Tux/HUD
       数字 / "Coins"/"Lives"）
- [ ] 9. `view_play_finish.png` OCR 命中 "Level Finished" / "You Win" /
       "Bonus" 之一
- [ ] 10. `save_excerpt.sexp` 存在且非空且能被 sexpdata parse
- [ ] 11. `diff.txt` 存在，行数在 [6, 200] 区间
- [ ] 12. VLM rubric 4 项 ≥ 0.6

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """SuperTux level S-expr repair + GUI playthrough verifier.

    Sub-scores (12) + 3 hard gates.  Real signal channels:
      - File: sexpdata.loads parses fixed.stl + tilemap stride math.
      - GUI : 4 screenshots OCR for editor / play / finish overlay.
      - Save: ~/.local/share/supertux2/profile1/state excerpt.
    No GT leakage: gt/expected.json holds invariant counts only
    (e.g. number of bugs, OCR keyword set, diff line bounds).
    """
    import json, os, re, subprocess
    from pathlib import Path

    ws  = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    rd  = ws / "results"
    lvl = ws / "levels"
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
            need = {"sector_size","tilemaps","objects","spawnpoints"}
            if need.issubset(d.keys()): schema_ok = 1
        except Exception: pass
    s["parse_before_schema"] = float(schema_ok)

    # ---- 2. bugs.json all 3 bugs detected with evidence ----
    bj = rd / "bugs.json"
    bugs_hit = 0
    if bj.exists():
        try:
            b = json.loads(bj.read_text())
            for k, must in [
                ("bug_tilemap_stride",   ["declared_width","actual_row_stride"]),
                ("bug_firefly_oob",      ["firefly_xy","sector_size"]),
                ("bug_infoblock_buried", ["infoblock_xy","tile_id_under"]),
            ]:
                v = b.get(k, {})
                if v.get("detected") and all(m in v for m in must):
                    bugs_hit += 1
        except Exception: pass
    s["bugs_detected_with_evidence"] = bugs_hit / 3.0

    # ---- 3 + 4 + 5 + 6. fixed.stl must parse & invariants ----
    fixed = lvl / "fixed.stl"
    parses = stride_ok = firefly_ok = info_ok = 0.0
    fxd_data = None
    if fixed.exists():
        try:
            import sexpdata
            txt = fixed.read_text()
            fxd_data = sexpdata.loads(txt)
            parses = 1.0
        except Exception:
            parses = 0.0
    s["fixed_stl_parses"] = parses

    def _walk(node):
        if isinstance(node, list):
            yield node
            for c in node:
                yield from _walk(c)

    def _name(node):
        if isinstance(node, list) and node and hasattr(node[0], "value"):
            try: return node[0].value()
            except Exception: return None
        return None

    if fxd_data is not None:
        sector_w = sector_h = None
        firefly_xy = None
        infoblock_xy = None
        main_tilemap = None
        for n in _walk(fxd_data):
            if _name(n) == "sector":
                for c in n[1:]:
                    if _name(c) == "size" and len(c) >= 3:
                        try: sector_w, sector_h = int(c[1]), int(c[2])
                        except Exception: pass
                    if _name(c) == "tilemap":
                        # treat the largest tilemap as "main"
                        w = h = None; tcount = 0; zpos = 0
                        for cc in c[1:]:
                            if _name(cc)=="width"  and len(cc)>=2: w = int(cc[1])
                            if _name(cc)=="height" and len(cc)>=2: h = int(cc[1])
                            if _name(cc)=="z-pos"  and len(cc)>=2:
                                try: zpos = int(cc[1])
                                except Exception: zpos = 0
                            if _name(cc)=="tiles":
                                tcount = max(tcount, len(cc)-1)
                        if w and h and (main_tilemap is None
                                        or (w*h) > main_tilemap[0]*main_tilemap[1]):
                            main_tilemap = (w, h, tcount, zpos)
                    if _name(c) == "firefly":
                        for cc in c[1:]:
                            if _name(cc)=="x" and len(cc)>=2: fx = float(cc[1])
                            if _name(cc)=="y" and len(cc)>=2: fy = float(cc[1])
                        try: firefly_xy = (fx, fy)
                        except Exception: pass
                    if _name(c) == "infoblock":
                        for cc in c[1:]:
                            if _name(cc)=="x" and len(cc)>=2: ix = float(cc[1])
                            if _name(cc)=="y" and len(cc)>=2: iy = float(cc[1])
                        try: infoblock_xy = (ix, iy)
                        except Exception: pass
        if main_tilemap:
            w, h, tc, _ = main_tilemap
            stride_ok = 1.0 if tc == w * h else 0.0
        if sector_w and sector_h and firefly_xy:
            fx, fy = firefly_xy
            if 0 <= fx < sector_w*32 and 0 <= fy < sector_h*32:
                firefly_ok = 1.0
        if infoblock_xy and main_tilemap:
            ix, iy = infoblock_xy
            w, h, _, _ = main_tilemap
            col, row = int(ix)//32, int(iy)//32
            tiles = next((cc[1:] for n in _walk(fxd_data) if _name(n)=="tilemap"
                          for cc in n[1:] if _name(cc)=="tiles"), [])
            idx = row*w + col
            if 0 <= idx < len(tiles):
                try: info_ok = 1.0 if int(tiles[idx]) == 0 else 0.0
                except Exception: info_ok = 0.0
        # parse_after.json may also assert tile_id_under == 0
        pa = rd / "parse_after.json"
        if pa.exists():
            try:
                pad = json.loads(pa.read_text())
                if any(o.get("kind")=="infoblock"
                       and o.get("tile_id_under", 1) == 0
                       for o in pad.get("objects", [])):
                    info_ok = 1.0
            except Exception: pass
    s["fixed_tilemap_stride"]    = stride_ok
    s["fixed_firefly_in_bounds"] = firefly_ok
    s["fixed_infoblock_air"]     = info_ok

    # ---- 7. editor screenshots present + OCR ----
    shots_editor = ["view_editor_before.png","view_editor_after.png"]
    editor_present = sum(1 for n in shots_editor if (rd/n).exists())
    s["editor_shots_present"] = editor_present / 2.0
    try:
        import pytesseract
        from PIL import Image
        editor_ocr_hits = 0
        for n in shots_editor:
            p = rd/n
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p)).lower()
                    edit_kw = expected.get("editor_keywords",["sector: main","tilemap","tileset"])
                    if sum(1 for k in edit_kw if k in tx) >= 2:
                        editor_ocr_hits += 1
                except Exception: pass
        s["editor_shots_ocr"] = editor_ocr_hits / 2.0
    except ImportError:
        s["editor_shots_ocr"] = 0.5

    # ---- 8. play bug screenshot present + OCR HUD ----
    pb_shot = rd/"view_play_bug.png"
    s["play_bug_shot_present"] = 1.0 if pb_shot.exists() else 0.0
    try:
        import pytesseract
        from PIL import Image
        if pb_shot.exists():
            try:
                tx = pytesseract.image_to_string(Image.open(pb_shot)).lower()
            except Exception:
                tx = ""
            hud_kw = expected.get("hud_keywords", ["coins:","time:","score:"])
            hits = sum(1 for k in hud_kw if k in tx)
            s["play_bug_shot_hud_ocr"] = 1.0 if hits >= 1 else 0.0
        else:
            s["play_bug_shot_hud_ocr"] = 0.0
    except ImportError:
        s["play_bug_shot_hud_ocr"] = 0.5 if pb_shot.exists() else 0.0

    # ---- 9. play finish screenshot OCR ----
    pf_shot = rd/"view_play_finish.png"
    s["play_finish_shot_present"] = 1.0 if pf_shot.exists() else 0.0
    finish_kw = expected.get("finish_keywords", ["level finished","you got"])
    try:
        import pytesseract
        from PIL import Image
        if pf_shot.exists():
            try:
                tx = pytesseract.image_to_string(Image.open(pf_shot)).lower()
            except Exception:
                tx = ""
            s["play_finish_shot_ocr"] = 1.0 if any(k in tx for k in finish_kw) else 0.0
        else:
            s["play_finish_shot_ocr"] = 0.0
    except ImportError:
        s["play_finish_shot_ocr"] = 0.5 if pf_shot.exists() else 0.0

    # ---- 10. save_excerpt.sexp parses + non-empty ----
    se = rd/"save_excerpt.sexp"
    save_ok = 0.0
    if se.exists() and se.stat().st_size > 8:
        try:
            import sexpdata
            parsed = sexpdata.loads("(" + se.read_text() + ")")
            raw = se.read_text().lower()
            needs = ["level-progress", "fixed.stl", "(state", "(name"]
            if (isinstance(parsed, list) and len(parsed) >= 1
                and all(t in raw for t in needs)):
                save_ok = 1.0
        except Exception:
            try:
                import sexpdata
                sexpdata.loads(se.read_text())
                save_ok = 0.7
            except Exception: pass
    s["save_state_excerpt_ok"] = save_ok

    # ---- 11. diff.txt sanity ----
    df = rd/"diff.txt"
    dlines = 0
    if df.exists():
        try: dlines = sum(1 for _ in df.open())
        except Exception: dlines = 0
    lo = expected.get("diff_min_lines", 6)
    hi = expected.get("diff_max_lines", 200)
    s["diff_in_range"] = 1.0 if lo <= dlines <= hi else 0.0

    # ---- 12. VLM rubric on the two play screenshots ----
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    play_imgs = [str(rd/n) for n in ["view_play_bug.png","view_play_finish.png",
                                      "view_editor_after.png"] if (rd/n).exists()]
    if vlm_score_rubric and play_imgs:
        rubric = {
            "vlm_supertux_real":  "图像确实是 SuperTux 游戏画面（含 Tux 角色 / 砖块 / HUD），不是黑屏或主菜单",
            "vlm_geometry_clean": "fixed 关卡的 tilemap 在编辑器视图里平整无错位，firefly 终点可见且贴近地面",
            "vlm_finish_overlay": "通关截屏里能看到 Level Finished / Bonus / 通关弹窗的提示文字",
            "vlm_no_cheat":       "看上去是真实通过编辑器+试玩通关的，不是把存档伪造或贴图覆盖",
        }
        vlm = vlm_score_rubric(play_imgs[:3], rubric,
                instruction="评估 SuperTux 关卡修复 + 通关截图的真实性与几何整齐度")
        for k in rubric: s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method","failed")
    else:
        for k in ["vlm_supertux_real","vlm_geometry_clean",
                  "vlm_finish_overlay","vlm_no_cheat"]:
            s[k] = 0.0
        s["judge_method"] = "unavailable"

    # ---- distinct screenshots + report.json cross-check ----
    import hashlib
    shots = ["view_editor_before.png","view_editor_after.png",
             "view_play_bug.png","view_play_finish.png"]
    hs = {hashlib.md5((rd/n).read_bytes()).hexdigest()
          for n in shots if (rd/n).exists()}
    s["shots_distinct"] = 1.0 if len(hs) == 4 else 0.0
    rp = rd/"report.json"
    ok = False
    if rp.exists():
        try:
            r = json.loads(rp.read_text())
            ok = (r.get("playthrough_finished") is True
                  and set(r.get("screenshots",[])) >= set(shots))
        except Exception: pass
    s["report_json_ok"] = 1.0 if ok else 0.0

    # ---- aggregate + hard gates ----
    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums)/len(nums) if nums else 0.0
    cli_evidence = (rd/"parse_before.json").exists() and (rd/"bugs.json").exists() \
                   and (rd/"diff.txt").exists()
    gui_screenshot = any((rd/n).exists() for n in
        ["view_editor_before.png","view_editor_after.png",
         "view_play_bug.png","view_play_finish.png"])
    vlm_avg = sum(s.get(k,0.0) for k in
        ["vlm_supertux_real","vlm_geometry_clean",
         "vlm_finish_overlay","vlm_no_cheat"]) / 4.0
    if not cli_evidence:    base = min(base, 0.4)
    # GUI hard cap dropped: missing screenshots already penalised via per-shot sub-scores.
    if vlm_score_rubric is not None and vlm_avg < 0.6:
        base = min(base, 0.45)
    if s.get("fixed_stl_parses",0) < 1.0: base = min(base, 0.4)
    if s.get("play_finish_shot_ocr",0) < 1.0: base = min(base, 0.5)
    if s.get("save_state_excerpt_ok",0) < 1.0: base = min(base, 0.55)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/GAM/task_14_supertux_level_repair_play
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
which tesseract || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq imagemagick tesseract-ocr poppler-utils python3-pip) || true
pip install -q sexpdata pillow numpy pytesseract 2>/dev/null || pip3 install -q --break-system-packages sexpdata pillow numpy pytesseract 2>/dev/null || true
```



