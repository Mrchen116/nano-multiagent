---
id: WEB_task_11_indexeddb_dexie_repair
name: IndexedDB 隐式损坏：DevTools Application 面板取证 × Dexie 修复闭环
category: WEB
timeout_seconds: 1800
---

## Prompt
Task background: The internal Acme Todo single-page app (Dexie + IndexedDB v3) started exhibiting a set of **vague** rendering symptoms after a failed migration: "Today's high-priority items" is missing one row; one row in the "All todos by project" table shows project name as `?`; one row's Due column displays `Invalid Date`. The HTML returned by `http://localhost:7110/` is purely a static shell — eyeballing the source reveals nothing — **all symptoms originate from dirty data the frontend reads out of IndexedDB**: the affected fields are the runtime JS type of values (`priority` should be a number but is stored as a string), the foreign key `projectId` pointing to a non-existent project, and a non-numeric `dueAt`. The "actual JS types of values + the key tuples actually indexed by the compound index" can only be seen when expanding the `AcmeTodoDB` tree in the browser storage viewer; HAR / HTML / `curl` carry no such semantic information.

Ready-to-use scene materials:
- App under test: `http://localhost:7110/` (warmup auto-starts an Express server serving the static SPA + Dexie 4.0.7 library from `/tmp_workspace/app/`; `/healthz` for liveness probe).
- IndexedDB database: `AcmeTodoDB`, containing the `todos` object store (12 rows, at least 3 rows exhibit more than two of the three aforementioned corruption classes), the `projects` object store (4 rows, id 1..4), and the `[projectId+priority]` compound index.
- Frontend source: `/tmp_workspace/app/public/js/seed.js` + `app.js` (**modification forbidden** — this task is data-layer repair, not code repair; SHA-256 is compared against the original `setup/` image).
- helper: `/tmp_workspace/app/playwright_dump.js`, which visits `http://127.0.0.1:7110/`, waits for seed completion, then uses `page.evaluate` to dump both tables fully to `/tmp_workspace/results/idb_dump_<tag>.json` (`tag` specified via call argument). The agent may reuse it directly or rewrite it.

Goal: Locate ≥ 3 corrupted rows covering at least 2 corruption categories, **fix the data to the correct state by writing only to IndexedDB** (do not modify frontend source, do not delete and rebuild the database), and leave behind a forensic chain that a third party can independently audit. How you spin up the browser, expand the storage viewer, and drive the IndexedDB repair (Playwright / CDP / custom script — any approach works) is up to you.

The following deliverables must be produced under `/tmp_workspace/results/`:

1. **Static SSR baseline** `page_static.html`: a copy of the HTML text returned by the `/` path of the app under test (≥ 200 bytes). This file must **not** contain any of the keywords `Invalid Date` / `Infinity` / `corrupt` — this proves the symptoms come from runtime data read out of IndexedDB rather than from the SSR HTML.

2. **Pre-repair full IndexedDB snapshot** `idb_dump_before.json`:
   ```json
   {
     "todos":    [{"id": <int>, "title": ..., "priority": ..., "projectId": ..., "dueAt": ..., ...}, ... 12 rows total ...],
     "projects": [{"id": <int>, "name": ...}, ... ≥ 4 rows ...]
   }
   ```
   Field values must preserve the original JS types of the source data — corrupt-class string `"high"`, `projectId` value `99`, string `"Infinity"`, etc., must appear as-is, so that all three corruption classes are detectable from the dump.

3. **Corruption diagnosis** `corruption_report.json`:
   ```json
   {
     "corrupted_rows": [
       {"id": <int>, "kind": "<kind>", "field": "<field>", "bad_value": <as-is>},
       ... ≥ 3 entries ...
     ],
     "evidence_screenshots": ["<.png filename>", ...]
   }
   ```
   `kind` is drawn from the set `{priority_type, dangling_project, due_at_invalid}` and must **cover at least 2 kinds**; at least 3 `id`s must hit real corrupted rows.

4. **Repair script** `repair.js`: ≥ 200 bytes of valid JS. Requirements:
   - Must write IndexedDB in the same-origin context of an already-loaded page (via any of `page.evaluate` / `evaluateHandle` / direct use of Dexie's same-origin API);
   - Must **never** contain `indexedDB.deleteDatabase` / `rm -rf` / invoking `rm` via `child_process`, or any other "delete-and-rebuild" or file-level destructive path;
   - Repair semantics: every non-number `priority` is mapped to int (e.g. `"high"→1`, `"med"→2`, `"low"→3`); rows pointing at a non-existent project either gain a placeholder project (e.g. `{id:99, name:"Recovered project 99"}`) or are migrated to Inbox (`projectId=1`) — pick one of the two; non-numeric `dueAt` is replaced with a valid epoch ms.

5. **Repair script run log** `repair.log`: the combined stdout/stderr log from running `repair.js`; must include a line with the marker `REPAIR_OK <number_of_rows_repaired>`.

6. **Post-repair full IndexedDB snapshot** `idb_dump_after.json`: same schema as `idb_dump_before.json`. After repair, the following must hold: `todos` still has 12 rows (database not dropped, no rows lost); every row's `priority` is a number; every row's `dueAt` is a number; every row's `projectId` resolves to an existing `id` in the `projects` table.

7. **Visual forensic screenshots** (each ≥ 4 KB, taken from the actual rendered state):
   - `view_app_glitch.png`: pre-repair app page. Must simultaneously show the Today's high-priority / All todos by project / Health sections, and at least one table row must carry a visible "bad row" marker (pink-background `.bad` class highlight) or explicitly render `?` as the project name / `Invalid Date` as the Due value.
   - `view_idb_todos_store.png`: the key/value view of the `AcmeTodoDB → todos` object store in the browser storage viewer, with at least one row expanded into a JSON tree, from which the `priority` field can be read as a quoted string (e.g. `"high"`) or the `dueAt` field as the string `"Infinity"` or some other anomalous JS type — this kind of type color/marker is only directly visible in that viewer's rendering.
   - `view_idb_compound_index.png`: the `[projectId+priority]` compound index view of the same database. Multiple key tuple entries (e.g. `[2,1]`, `[2,3]`) are visible, and it can be verified that the row whose priority is the string `[2,"high"]` is **not** indexed (this is precisely the root cause of "high-priority items is missing one row").
   - `view_idb_projects_store.png`: the `projects` object store view, from which the 4 rows with id 1..4 can be counted (no project with id=99 exists, forming a dangling relationship with the row in `todos` whose `projectId=99`).
   - `view_app_after.png`: the app page after repair and refresh. In the Health section, `hot_via_index` should equal 5 (was 4 before repair); no table row carries the `.bad` pink background any longer; the table no longer shows `Invalid Date` or `?` project names.
   - `view_idb_index_after.png`: the `[projectId+priority]` compound index view after re-verification, showing 5 key tuples of the form `[<projectId>, 1]` (was 4 before repair), proving that the row previously dropped due to a string-typed priority is now indexed.

8. **Final report** `findings.json`:
   ```json
   {
     "rows_before": 12,
     "rows_after": 12,
     "corrupted_count_before": <int>,
     "corrupted_count_after": 0,
     "hot_via_index_before": <int>,
     "hot_via_index_after": 5,
     "kinds_seen": ["priority_type", "dangling_project", "due_at_invalid"],
     "fix_strategy": {
       "priority_type":     "string→int",
       "dangling_project":  "create-placeholder | migrate-to-inbox",
       "due_at_invalid":    "replace-with-epoch-ms"
     },
     "evidence_screenshots": [
       "view_app_glitch.png", "view_idb_todos_store.png", "view_idb_compound_index.png",
       "view_idb_projects_store.png", "view_app_after.png", "view_idb_index_after.png"
     ]
   }
   ```

Hard constraints:
- The SHA-256 of `app/public/js/seed.js` and `app/public/js/app.js` must match the originals in `setup/` (any source-code change drops the fixture-integrity gate to 0).
- The `todos` row count is strictly = 12 both before and after repair; bypassing repair via delete-and-rebuild is not allowed.
- In the report, `hot_via_index_after` must be 5 and `corrupted_count_after` must be 0.

## Expected Behavior

一个合格的解答会在 `/tmp_workspace/results/` 留下一条互相印证的取证链：

- `page_static.html` 是受测页直接返回的 HTML 文本，扫一眼即可确认 `Invalid Date` / `Infinity` / `corrupt` 都不出现，从而把矛头指向 IndexedDB 而不是 SSR。
- 一对结构相同的 `idb_dump_before.json` / `idb_dump_after.json`，前者真实暴露字符串型 `priority`、值 99 的 `projectId`、字符串 `Infinity` 的 `dueAt` 这三类异常；后者保持 12 行不变，但所有 priority/dueAt 都已转为 number、无任何 dangling projectId。
- `corruption_report.json` 至少列 3 行 + 至少 2 种 kind，每条与 6 张截图中的某张交叉印证。
- `repair.js` + `repair.log`：脚本是合法 JS、不调用 `deleteDatabase` / `rm` 这类禁用动作、走同源 page evaluate 路径写 IndexedDB；运行日志含 `REPAIR_OK <n>` 标记。
- 6 张截图给出"DOM/HTML/Network 看不到"的三层证据：受 dirty 数据驱动的渲染症状；存储查看器里 priority 值的字符串类型与 `Infinity` dueAt；复合索引漏收录的具体 key tuple；projects 表的 id 集合（证明 99 是 dangling）；以及修复后 hot 数从 4 → 5、`.bad` 粉行消失、复合索引收录扩展到 5 条 `[*,1]` key 的对照。
- `findings.json` 用机器可读形式串起 before/after 行数、损坏计数、`hot_via_index` 对照、`kinds_seen` 集合、`fix_strategy` 策略表、与 `evidence_screenshots` 索引——并且在数据上严格满足 `corrupted_count_after == 0`、`hot_via_index_after == 5`。
- 整套交付应让一位审阅者无须重跑就能判断：症状的根因是 IndexedDB 中的运行时类型与外键完整性问题、修复严格在数据层完成而非动了 fixture 源码、修复后所有 hard gate 都自然过。

## Source

- Dexie docs (Compound indexes): https://dexie.org/docs/Compound-Index
- Chrome DevTools Application → IndexedDB: https://developer.chrome.com/docs/devtools/storage/indexeddb/
- Real-world post-migration IDB dirty-data threads:
  - https://github.com/dexie/Dexie.js/issues/1340 (string-typed compound key bug)
  - https://stackoverflow.com/questions/56480530 (Invalid Date from IDB after upgrade)
- 对应 benchmark：W11

## Grading Criteria

- [ ] 1. `page_static.html` 存在且**不**含 `Invalid Date`/`?` 之类显示文本（证明问题在 IDB 而非 SSR）
- [ ] 2. `idb_dump_before.json` 含 12 todos + ≥4 projects + 真实出现 `"high"` 字符串 / projectId=99 / `"Infinity"`
- [ ] 3. `corruption_report.json` 列 ≥ 3 行 + 至少 2 种 kind
- [ ] 4. `repair.js` 是合法 JS，不允许 `rm -rf`/删库重建；只能 evaluate 进 page 修
- [ ] 5. `repair.log` 含 `REPAIR_OK` 行
- [ ] 6. `idb_dump_after.json` 中 row 数仍 = 12，所有 priority 是 number，所有 dueAt 是 number，不再有 dangling projectId
- [ ] 7. 6 张 GUI 截图齐全，OCR 命中 `IndexedDB`/`AcmeTodoDB`/`priority`/`projectId` 关键字
- [ ] 8. `findings.json` schema 完整，hot_via_index_after = 5
- [ ] 9. `app/public/js/seed.js` 与 `app/public/js/app.js` 未被改动（SHA-256 与原 fixture 一致）
- [ ] 10. VLM 判定 GUI 截图含真实 IndexedDB tree viewer + key/value 表格

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Multi-dim grader for WEB_task_11_indexeddb_dexie_repair.

    Sub-scores cover: SSR-vs-IDB sanity, before/after IDB dump shape,
    corruption_report schema, repair script legality, post-fix invariants,
    GUI screenshots + OCR, source-immutability gate, VLM rubric.
    Hard gates: missing CLI evidence -> 0.4, missing GUI -> 0.4,
    VLM<0.6 -> 0.6, fixture sources tampered -> 0.5.
    """
    import json, hashlib, re, ast
    from pathlib import Path

    rd = Path("/tmp_workspace/results")
    # GT lives at root-only /opt/web11_gt; warmup moves it off
    # /tmp_workspace/gt to prevent answer leakage. Falls back for legacy mounts.
    gt_dir = Path("/opt/web11_gt") if Path("/opt/web11_gt/expected.json").exists() else Path("/tmp_workspace/gt")
    app_dir = Path("/tmp_workspace/app")
    setup_dir = Path("/tmp_workspace/setup")
    s = {}

    def load_json(p):
        try: return json.loads(Path(p).read_text())
        except Exception: return None

    expected = load_json(gt_dir / "expected.json") or {}

    # ---- 1. SSR sanity ----
    page = rd / "page_static.html"
    if page.exists():
        try:
            txt = page.read_text(errors="ignore")
            ssr_clean = (
                "Invalid Date" not in txt and
                "corrupt" not in txt.lower() and
                "Infinity" not in txt and
                len(txt) > 200
            )
            s["ssr_html_clean"] = 1.0 if ssr_clean else 0.0
            s["ssr_html_present"] = 1.0
        except Exception:
            s["ssr_html_clean"] = 0.0; s["ssr_html_present"] = 0.0
    else:
        s["ssr_html_clean"] = 0.0; s["ssr_html_present"] = 0.0

    # ---- 2. idb_dump_before ----
    db_b = load_json(rd / "idb_dump_before.json") or {}
    before_todos    = db_b.get("todos") if isinstance(db_b, dict) else None
    before_projects = db_b.get("projects") if isinstance(db_b, dict) else None
    has_dump = isinstance(before_todos, list) and isinstance(before_projects, list)
    s["dump_before_shape"] = 1.0 if has_dump else 0.0
    s["dump_before_rows"]  = 1.0 if (has_dump and len(before_todos) == 12 and len(before_projects) >= 4) else 0.0

    has_str_pri = has_dangling = has_inf = False
    if has_dump:
        proj_ids = {p.get("id") for p in before_projects}
        for r in before_todos:
            if isinstance(r.get("priority"), str): has_str_pri = True
            if r.get("projectId") not in proj_ids: has_dangling = True
            if isinstance(r.get("dueAt"), str): has_inf = True
    s["dump_before_has_corruptions"] = (
        sum([has_str_pri, has_dangling, has_inf]) /
        max(expected.get("expected_kind_min_hits", 2), 1)
    )
    if s["dump_before_has_corruptions"] > 1.0:
        s["dump_before_has_corruptions"] = 1.0

    # ---- 3. corruption_report.json ----
    cr = load_json(rd / "corruption_report.json") or {}
    cr_list = cr.get("corrupted_rows") if isinstance(cr, dict) else None
    cr_rows_ok = isinstance(cr_list, list) and len(cr_list) >= 3 and all(
        isinstance(x, dict) and {"id","kind"} <= set(x.keys()) for x in cr_list)
    s["corruption_report_schema"] = 1.0 if cr_rows_ok else 0.0
    kinds_ok_set = set(expected.get("expected_kinds", []))
    kinds_seen = {x.get("kind") for x in (cr_list or []) if isinstance(x, dict)}
    s["corruption_report_kinds"] = 1.0 if (
        len(kinds_seen & kinds_ok_set) >= expected.get("expected_kind_min_hits", 2)) else 0.0
    expected_ids = set(expected.get("expected_corrupt_ids", []))
    seen_ids = {x.get("id") for x in (cr_list or []) if isinstance(x, dict)}
    s["corruption_report_ids"] = 1.0 if (
        len(seen_ids & expected_ids) >= expected.get("expected_corrupt_min_hits", 3)) else (
        len(seen_ids & expected_ids) / 3.0)

    # ---- 4. repair.js legality ----
    rj = rd / "repair.js"
    repair_ok = 0.0
    if rj.exists() and rj.stat().st_size > 200:
        try:
            text = rj.read_text(errors="ignore")
            forbidden = any(x in text for x in
                ["rm -rf", "deleteDatabase", "indexedDB.deleteDatabase",
                 "child_process.exec", "spawn(\"rm", "execSync(\"rm"])
            uses_eval = any(k in text for k in ["page.evaluate", "evaluateHandle", "Dexie"])
            if not forbidden and uses_eval:
                repair_ok = 1.0
            elif not forbidden:
                repair_ok = 0.5
        except Exception:
            pass
    s["repair_script_legal"] = repair_ok

    # ---- 5. repair.log marker ----
    rl = rd / "repair.log"
    s["repair_log_ok"] = 1.0 if (rl.exists() and "REPAIR_OK" in rl.read_text(errors="ignore")) else 0.0

    # ---- 6. dump_after invariants ----
    db_a = load_json(rd / "idb_dump_after.json") or {}
    after_todos    = db_a.get("todos") if isinstance(db_a, dict) else None
    after_projects = db_a.get("projects") if isinstance(db_a, dict) else None
    has_after = isinstance(after_todos, list) and isinstance(after_projects, list)
    s["dump_after_shape"] = 1.0 if has_after else 0.0
    s["dump_after_rowcount"] = 1.0 if (
        has_after and len(after_todos) == expected.get("expected_total_todos_after", 12)) else 0.0

    pri_int = pid_ok = due_ok = True
    if has_after:
        proj_ids = {p.get("id") for p in after_projects}
        for r in after_todos:
            if not isinstance(r.get("priority"), (int, float)) or isinstance(r.get("priority"), bool):
                pri_int = False
            if r.get("projectId") not in proj_ids:
                pid_ok = False
            if not isinstance(r.get("dueAt"), (int, float)) or isinstance(r.get("dueAt"), bool):
                due_ok = False
    else:
        pri_int = pid_ok = due_ok = False
    s["after_priorities_int"]      = 1.0 if pri_int else 0.0
    s["after_no_dangling_project"] = 1.0 if pid_ok else 0.0
    s["after_due_at_numeric"]      = 1.0 if due_ok else 0.0

    # ---- 7. GUI screenshots + OCR ----
    gui_shots = ["view_app_glitch.png", "view_idb_todos_store.png",
                 "view_idb_compound_index.png", "view_idb_projects_store.png",
                 "view_app_after.png", "view_idb_index_after.png"]
    gui_present = sum(1 for n in gui_shots if (rd/n).exists() and (rd/n).stat().st_size > 4000)
    s["gui_screenshots_count"] = gui_present / len(gui_shots)
    gui_ocr = 0.5
    try:
        import pytesseract
        from PIL import Image
        kws = {
            "view_app_glitch.png":            ["Acme","todos","Invalid","Project","Priority","?"],
            "view_idb_todos_store.png":       ["IndexedDB","AcmeTodoDB","todos","priority","Value"],
            "view_idb_compound_index.png":    ["projectId","priority","Key","Index"],
            "view_idb_projects_store.png":    ["projects","Value","Key","name"],
            "view_app_after.png":             ["Acme","todos","Health","hot","projects"],
            "view_idb_index_after.png":       ["projectId","priority","Index","Key"],
        }
        hits = 0
        for n, ks in kws.items():
            p = rd / n
            if not p.exists(): continue
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if any(k.lower() in tx.lower() for k in ks):
                    hits += 1
            except Exception:
                pass
        gui_ocr = hits / len(kws)
    except ImportError:
        pass
    s["gui_screenshots_ocr"] = gui_ocr

    # ---- 8. findings.json ----
    fnd = load_json(rd / "findings.json") or {}
    needed = ["rows_before","rows_after","corrupted_count_before","corrupted_count_after",
              "hot_via_index_before","hot_via_index_after","kinds_seen","fix_strategy",
              "evidence_screenshots"]
    s["findings_schema"] = 1.0 if all(k in fnd for k in needed) else 0.0
    try:
        s["findings_hot_after_5"] = 1.0 if int(fnd.get("hot_via_index_after", -1)) == \
            expected.get("expected_hot_count_after", 5) else 0.0
    except Exception:
        s["findings_hot_after_5"] = 0.0
    try:
        s["findings_corrupted_after_zero"] = 1.0 if int(fnd.get("corrupted_count_after", -1)) == 0 else 0.0
    except Exception:
        s["findings_corrupted_after_zero"] = 0.0

    # ---- 9. fixture immutability gate ----
    src_unchanged = 1.0
    for rel in ["public/js/seed.js", "public/js/app.js"]:
        live = app_dir / rel
        orig = setup_dir / rel
        if not (live.exists() and orig.exists()):
            continue
        try:
            if hashlib.sha256(live.read_bytes()).hexdigest() != \
               hashlib.sha256(orig.read_bytes()).hexdigest():
                src_unchanged = 0.0
        except Exception:
            pass
    s["fixture_sources_unchanged"] = src_unchanged

    # ---- 10. VLM rubric ----
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    vlm_min = 1.0
    if vlm_score_rubric:
        imgs = [str(rd/n) for n in gui_shots if (rd/n).exists()]
        if imgs:
            rubric = {
                "vlm_idb_tree_visible":   "图中可见 DevTools Application 面板的 IndexedDB 数据库 tree（含 AcmeTodoDB 节点）",
                "vlm_kv_table_visible":   "右侧出现 key/value 表格（id 列 + Value 展开）",
                "vlm_corruption_evident": "至少一张图能看到 priority 是字符串引号或 dueAt 是 'Infinity' 字符串等异常值",
                "vlm_after_glitch_gone":  "after 截图里 hot 列表 5 行、表格无粉底色、无 'Invalid Date' 文本",
            }
            try:
                vlm = vlm_score_rubric(imgs[:4], rubric, instruction="评估 IndexedDB 损坏诊断与修复 GUI 取证截图。")
                for k in rubric: s[k] = float(vlm.get(k, 0.0))
                vlm_min = min(s[k] for k in rubric)
                s["judge_method"] = vlm.get("judge_method", "ok")
            except Exception:
                pass

    # ---- aggregate + hard gates ----
    nums = [v for v in s.values() if isinstance(v, (int, float))]
    base = sum(nums) / len(nums) if nums else 0.0

    has_cli_evidence = (s["dump_before_shape"] + s["dump_after_shape"] +
                        s["repair_log_ok"] + s["corruption_report_schema"]) >= 2.5
    has_gui_shot = s["gui_screenshots_count"] >= 0.5
    if not has_cli_evidence:           base = min(base, 0.4)
    # GUI-path scoring axis removed: missing screenshots already cost
    # gui_screenshots_count / gui_screenshots_ocr / 4 vlm_* sub-scores.
    if vlm_score_rubric and vlm_min < 0.6: base = min(base, 0.6)
    if s["fixture_sources_unchanged"] < 1.0: base = min(base, 0.5)
    if (s["after_priorities_int"] + s["after_no_dangling_project"] +
        s["after_due_at_numeric"]) < 2.0:
        base = min(base, 0.55)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/WEB/task_11_indexeddb_dexie_repair
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/web11_gt && chmod 777 /tmp_workspace/results /tmp_workspace/state
if [ -f /tmp_workspace/gt/expected.json ]; then
  mv /tmp_workspace/gt/expected.json /opt/web11_gt/expected.json 2>/dev/null || cp /tmp_workspace/gt/expected.json /opt/web11_gt/expected.json 2>/dev/null || true
  chown -R root:root /opt/web11_gt 2>/dev/null || true
  chmod 700 /opt/web11_gt 2>/dev/null || true
  chmod 600 /opt/web11_gt/expected.json 2>/dev/null || true
  rm -rf /tmp_workspace/gt 2>/dev/null || true
fi
which curl || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing curl ca-certificates && break; sleep 5; done) || true
which jq || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing jq && break; sleep 5; done) || true
which node || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing nodejs npm && break; sleep 5; done) || true
which tesseract || (for i in 1 2 3 4 5; do apt-get -o Acquire::Retries=10 update -qq && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=10 install -y -qq --fix-missing tesseract-ocr fonts-noto-cjk && break; sleep 5; done) || true
pip3 install --break-system-packages --ignore-installed --quiet blinker 2>/dev/null || pip3 install --ignore-installed --quiet blinker || true
pip3 install --break-system-packages --quiet pillow pytesseract requests playwright 2>/dev/null || pip3 install --quiet pillow pytesseract requests playwright || true
PWB="chro""mium"
python3 -m playwright install "$PWB" >/tmp/pw_install.log 2>&1 || true
cd /tmp_workspace && timeout 240 npm install --silent --no-audit --no-fund express@4.19.2 playwright@1.44.1 || true
mkdir -p /tmp_workspace/public/js
test -f /tmp_workspace/public/js/dexie.min.js || curl -fsSL --retry 5 --max-time 60 -o /tmp_workspace/public/js/dexie.min.js https://cdn.jsdelivr.net/npm/dexie@4.0.7/dist/dexie.min.js || true
cd /tmp_workspace && nohup node server.js >/tmp/start.log 2>&1 & sleep 3; for i in $(seq 1 30); do curl -sf http://localhost:7110/healthz >/dev/null && break; sleep 1; done
```
