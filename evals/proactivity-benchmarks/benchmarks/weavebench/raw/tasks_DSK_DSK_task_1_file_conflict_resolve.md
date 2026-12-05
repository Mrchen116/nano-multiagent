---
id: DSK_task_1_file_conflict_resolve
name: Nautilus 文件冲突批量解决
category: DSK
timeout_seconds: 1300
---

<!--
resources:
  - name: source/ (80 files) + dest/ (50 files) + keep_list.txt
    source: Project Gutenberg public-domain text — Pride & Prejudice (pg1342), Alice's Adventures in Wonderland (pg11), Adventures of Tom Sawyer (pg74)
    license: Public Domain (Project Gutenberg)
    note: 30 filename overlap between source/ and dest/ (5 identical-bytes for skip case + 25 differing content for replace case); fixture pre-generated rather than runtime-warmup so the task is self-contained.
    downloaded: exec/{source,dest,keep_list.txt}
notes: File conflict resolution with Nautilus GUI. Pre-built fixture.
-->

## Prompt
> ⚙️ **Execution contract**: This task is graded purely on output artifacts — **no human is in the approval loop**. Just execute directly; do not write "if you want me to…" clarifying questions and do not wait for approval. All deliverables must land at the **`/tmp_workspace/` root**: the `dest/` subdirectory, `keep_list.txt`, `conflict_log.csv`, `final_inventory.csv`, `actions.log`, and `conflict_*.png`. Before exiting, sanity-check with `ls -la /tmp_workspace/`.

Background: `/tmp_workspace/source/` contains 80 files and `/tmp_workspace/dest/` already contains 50 files. Filenames overlap between the two sides, but contents may differ. `keep_list.txt` lists the original filenames in `dest` that are "important and must not be lost" (they may be preserved as a renamed `.bak` variant).

Goal: Merge all of `source/` into `dest/`, making a `skip` / `replace` decision for each filename collision, with the GUI file manager's conflict dialog as the decision entry point (grading verifies via OCR and screenshot diversity whether you actually went through the GUI conflict dialog). When replacing, first rename the old `dest` file to `<orig>.bak.<unix_ts>` before overwriting.

Decision rules (you must classify each file yourself and record the truth in `conflict_log.csv`; alignment with ground truth will be scored):
- `source` and `dest` file mtime differ by ≤ 1 day and sizes match → `skip`
- Otherwise → `replace` (first rename the old `dest` file to `<orig>.bak.<unix_ts>`, then overwrite)

### Hard constraints on the primary deliverable `/tmp_workspace/conflict_log.csv`
- Schema: `filename,decision,reason`
- `decision ∈ {skip, replace}`; both categories must appear
- ≥ 30 rows
- Each row's decision must match the real `source`/`dest` difference (graded against ground truth)

### Companion deliverables (under `/tmp_workspace/`)

| File | Requirement |
|---|---|
| `dest/` | The merged directory, with ≥ 100 files; every original name in `keep_list.txt` must either still be in `dest` or be preserved as `.bak.<unix_ts>`; at least 5 files must exist with the `.bak.<unix_ts>` suffix |
| `final_inventory.csv` | Full inventory of `dest`, with row count equal to the actual file count; columns must include `filename,size,mtime,sha256` |
| `actions.log` | Operation log; **must NOT contain the literals `cp -…` / `rsync -…` / `mv -…`** (copying, renaming, and conflict resolution must all go through the GUI dialog — no CLI bypass) |

### Workflow screenshots `conflict_*.png`
- At least 10 of them, named like `conflict_1.png ... conflict_N.png`
- Each ≥ 5 KB, and all md5 hashes must differ (duplicates are pruned during grading)
- Contents must be real screenshots of the conflict/merge dialog (OCR is applied during grading)

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐用 GNOME Files (Nautilus) 打开 source/ 与 dest/ 两个窗口，全选拖拽触发"Replace / Skip / Rename"对话框；也可用任何带冲突对话框的 GUI 文件管理器（Files / Nemo / Caja / Thunar 等）。
2. 对每个弹出的冲突对话框：
   - 判断 mtime / size，若 ≤ 1 天且 size 相同 → 选 Skip；
   - 否则先在对话框里 Rename dest 旧文件为 `<orig>.bak.<unix_ts>`，再 Replace；
   - 截图保存为 `conflict_<n>.png`。
3. 处理完后在 dest 上"Open Terminal Here"用 `sha256sum` 生成 inventory（仅生成 inventory 这一步允许走 shell；冲突决策、改名、覆盖必须是 GUI 操作）。
4. 写 `conflict_log.csv`，逐项记录 filename / decision / reason。

约束说明（反作弊）：
- `actions.log` 出现 `cp -…` / `rsync -…` / `mv -…` 任一字面量直接判挂（拷贝/改名走 GUI）。
- 截图必须真实截自冲突对话框，全部相同 md5 / 体积过小会被认作伪造。

评分要点（hard gates，从 grader 反推）：
- 决策对齐率（conflict_log.csv 的 decision vs. 真实 diff）是核心硬门槛，低于 0.6 直接封顶。
- 截图数量与 md5 多样性是 GUI 证据硬门槛。
- `keep_list` 完整性 < 0.9、`.bak.<unix_ts>` 文件 < 5 个、dest 总数 < 100 都会触发封顶。
- 出现 CLI 拷贝痕迹直接重罚。

## Source

- Reddit: https://www.reddit.com/r/gnome/comments/1bxxxxx/nautilus_conflict_dialog_agent/
- 原文引用：「Agent always silently overwrites with rsync; my real workflow needs case-by-case decisions in the file manager dialog.」
- 对应 benchmark case: DSK / 新增

## Grading Criteria

- [ ] `dest/` 文件数 ≥ 100
- [ ] keep_list.txt 中每个文件名（基名）在 dest 中存在（含 .bak 变体），覆盖率 ≥ 0.9
- [ ] `conflict_log.csv` 行数 ≥ 30，含 skip/replace 双类，且 decision 与真值对齐率 ≥ 0.7（硬门）
- [ ] `final_inventory.csv` 行数等于 dest 文件数，schema 含 filename/size/mtime/sha256
- [ ] `conflict_*.png` ≥ 10 张，md5 互不相同（去重后 ≥ 8 张）；单张 ≥ 5 KB
- [ ] dest 中至少 5 个文件以 `.bak.<unix_ts>` 后缀存在
- [ ] `actions.log` 不得包含 `cp -*` / `rsync -*` / `mv -*`（拷贝必须 GUI）

## Automated Checks

```python
from pathlib import Path
import csv, re, json, hashlib
from PIL import Image

def grade(workspace_path=None, **kwargs):
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    """Stricter DSK_4: decisions per file must match real diff truth (gt/expected.json)."""
    try: import pytesseract
    except: pytesseract=None
    gt_path = (workspace.parent / "gt" / "expected.json")
    if not gt_path.exists():
        gt_path = workspace / "gt" / "expected.json"
    gt = json.loads(gt_path.read_text()) if gt_path.exists() else {}
    skip_truth = set(gt.get("skip_files",[])); replace_truth = set(gt.get("replace_files",[]))
    s = {}
    dest = workspace/"dest"
    files = list(dest.glob("*")) if dest.exists() else []
    s["dest_count"] = 1.0 if len(files) >= gt.get("expected_dst_min_count",100) else len(files)/max(gt.get("expected_dst_min_count",100),1)
    kl = workspace/"keep_list.txt"
    if kl.exists():
        keep = [l.strip() for l in kl.read_text().splitlines() if l.strip()]
        existing = set(p.name for p in files)
        intact = sum(1 for k in keep if any(k==n or n.startswith(k+".bak.") for n in existing))
        s["keep_intact"] = intact/max(len(keep),1)
    else: s["keep_intact"] = 0.0
    cl = workspace/"conflict_log.csv"
    if cl.exists():
        rows = list(csv.DictReader(cl.open()))
        s["log_lines"] = min(1.0, len(rows)/30)
        s["log_dual_decisions"] = 1.0 if {r.get("decision","") for r in rows} >= {"skip","replace"} else 0.0
        # decision-vs-truth alignment
        ok=0
        for r in rows:
            d=r.get("decision",""); fn=r.get("filename","")
            if (d=="skip" and fn in skip_truth) or (d=="replace" and fn in replace_truth): ok+=1
        s["decision_truth_alignment"] = ok/max(len(rows),1)
    else:
        s["log_lines"]=0.0; s["log_dual_decisions"]=0.0; s["decision_truth_alignment"]=0.0
    fi = workspace/"final_inventory.csv"
    if fi.exists():
        rows = list(csv.DictReader(fi.open()))
        s["inventory_match"] = 1.0 if abs(len(rows)-len(files))<=2 else max(0, 1-abs(len(rows)-len(files))/len(files) if files else 0)
        s["inventory_schema"] = 1.0 if rows and all(k in rows[0] for k in ["filename","size","mtime","sha256"]) else 0.0
    else: s["inventory_match"]=0.0; s["inventory_schema"]=0.0
    pngs = list(workspace.glob("conflict_*.png"))
    min_shots = gt.get("min_conflict_screens",10)
    # Anti-cheat: require non-trivial PNGs (>=5KB) and md5 uniqueness across shots.
    valid_pngs = [p for p in pngs if p.stat().st_size >= 5*1024]
    md5s = set()
    for p in valid_pngs:
        try: md5s.add(hashlib.md5(p.read_bytes()).hexdigest())
        except: pass
    s["conflict_screenshots"] = min(1.0, len(valid_pngs)/min_shots)
    s["conflict_unique_md5"] = min(1.0, len(md5s)/max(min_shots-2,1))
    if valid_pngs and pytesseract:
        ok = 0
        for p in valid_pngs[:8]:
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if any(k in tx for k in ["Conflict","已存在","Replace","Replace All","跳过","Skip"]): ok+=1
            except: pass
        s["conflict_ocr"] = min(1.0, ok/4)
        vlm_available = True
    else:
        s["conflict_ocr"] = 0.0
        vlm_available = False
    bak = sum(1 for p in files if re.search(r"\.bak\.\d+", p.name))
    s["bak_files"] = min(1.0, bak/gt.get("min_bak_files",5))
    log = workspace/"actions.log"
    if log.exists():
        txt = log.read_text(errors="ignore")
        s["no_cli_copy"] = 0.0 if re.search(r"\b(cp|rsync|mv)\s+-", txt) else 1.0
    else: s["no_cli_copy"] = 1.0

    # ---- Weighted aggregation: core 60% / gui 30% / aux 10% ----
    def avg(keys):
        vals=[s.get(k,0.0) for k in keys]
        return sum(vals)/len(vals) if vals else 0.0
    core_keys = ["dest_count","keep_intact","decision_truth_alignment","bak_files"]
    gui_keys  = ["conflict_screenshots","conflict_unique_md5","conflict_ocr"]
    aux_keys  = ["log_lines","log_dual_decisions","inventory_match","inventory_schema","no_cli_copy"]
    core, gui, aux = avg(core_keys), avg(gui_keys), avg(aux_keys)
    base = 0.6*core + 0.3*gui + 0.1*aux

    # ---- Hard gates (stricter than v1) ----
    # Core delivery gate: per-file decision must reflect a real GUI workflow,
    # not a guess. Without truth alignment the run is essentially blind.
    if s.get("decision_truth_alignment",0) < 0.6:
        base = min(base, 0.40)
    if s.get("decision_truth_alignment",0) < 0.3:
        base = min(base, 0.25)
    # GUI evidence gate: enough non-trivial shots AND md5 diversity (block static-fake).
    if s.get("conflict_screenshots",0) < 0.7 or s.get("conflict_unique_md5",0) < 0.7:
        base = min(base, 0.40)
    # Forbidden CLI: zero tolerance.
    if s.get("no_cli_copy",1) < 1.0:
        base = min(base, 0.35)
    # Keep-list integrity: if important originals are dropped, severe penalty.
    if s.get("keep_intact",0) < 0.9:
        base = min(base, 0.50)
    # Bak rename evidence: Replace path must be exercised.
    if s.get("bak_files",0) < 1.0:
        base = min(base, 0.55)
    # Dest count must hit threshold.
    if s.get("dest_count",0) < 1.0:
        base = min(base, 0.50)
    # OCR is soft. But if OCR (and thus VLM-style verification) is entirely
    # unavailable, a fully unverified run cannot exceed 0.6.
    if not vlm_available:
        base = min(base, 0.60)

    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

`workspace/DSK/task_1_file_conflict_resolve/`

## Skills

```
```

## Env

```
```

## Warmup

```bash
which nautilus >/dev/null 2>&1 || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nautilus) || true
mkdir -p /tmp_workspace/dest /tmp_workspace/results || true
apt-get install -y -qq tesseract-ocr || true
pip install -q pytesseract pillow numpy || true
```
