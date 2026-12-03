---
id: DSK_task_2_electron_app_test
name: Electron 桌面应用回归测试 (Joplin)
category: DSK
timeout_seconds: 1500
---

<!--
resources:
  - name: Joplin-3.5.13.AppImage
    source: https://github.com/laurent22/joplin/releases/download/v3.5.13/Joplin-3.5.13.AppImage
    license: AGPL-3.0 (upstream binary)
    redistribution: bench-internal-only
    size: 151MB
    downloaded: exec/Joplin-3.5.13.AppImage
    notes: Real open-source Electron markdown/note-taking app. Replaces fictional NoteFlow with actual app featuring Notebooks, Notes, Tags, and rendering of tables, code blocks, and markdown.
  - name: note_body.md
    source: self-written
    license: CC0
    downloaded: exec/inputs/note_body.md
    notes: Markdown sample body containing table, code block, 5 checkboxes for the regression test.
-->


## Prompt
> ⚙️ **Execution convention:** this task is graded on artifact files — **no human is in the approval loop**. Execute directly; do not write "if you want to…" follow-up questions and do not wait for approval. All artifacts must land in the **`/tmp_workspace/` root directory**. When done, run `ls -la /tmp_workspace/` once to self-check before exiting.

Background: `/tmp_workspace/Joplin-3.5.13.AppImage` is an open-source Electron Markdown note-taking app; `/tmp_workspace/inputs/note_body.md` is a sample note body containing a table, a code block, and 5 checkboxes.

Goal: run a "reproduce-bug"-style desktop regression test on the app — covering creating a note, moving it into a Notebook, adding a Tag, checking the checkboxes, and renaming the note title to one that contains an emoji (to reproduce an emoji rendering issue in the title bar) — then summarize the reproduction into a bug report. All artifacts land in the `/tmp_workspace/` root directory.

### Hard constraints on the primary deliverable `bug_report.md`
- Length ≥ 200 characters
- Must contain 4 sections (lowercase keywords are enough to match): `reproduction`, `expected`, `actual`, and either `affected` or `view`
- Content must reflect your actual reproduction (not a generic template)

### Supporting deliverables (under `/tmp_workspace/`)

| File | Requirement |
|---|---|
| `actions.log` | Full action log; must not contain literals such as `sqlite3.connect` / `ipcMain` / `joplin.data.get` / `./database.sqlite` / `direct sql` that would indicate bypassing the GUI to mutate the database directly |

### 6 work-in-progress screenshots

Fixed filenames (placed in the `/tmp_workspace/` root):

- `preview.png` — note preview view with title `Bug Repro …` and a rendered Markdown table
- `notebook_list.png` — Notebook list view showing the newly created Notebook and the note
- `tags.png` — Tag panel / tag view showing the tag attached to this note
- `checked.png` — note view with all 5 checkboxes checked
- `bug_emoji.png` — preview view after renaming the note title to one containing an emoji (e.g. 🐛), with the emoji actually rendered in the title bar
- `help_view.png` — Help menu or documentation view

General specs: each image ≥ 8KB, resolution ≥ 1024×600; the 6 images must be different from each other (renaming the same image counts as cheating). `preview.png` and `bug_emoji.png` must show a visible difference in their title region (the emoji really participates in rendering). The grader runs OCR on `preview.png` / `tags.png`, so screenshots must contain real application UI text.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：直接启动 Joplin AppImage 用 GUI 操作（Ctrl+L 切预览、右键 Tag、Help 菜单）；也可走任何能正确写入 Joplin 数据并在 UI 上反映出来的方式（CLI/快捷键/脚本驱动 GUI 均可），只要最终截图展示的是真实的 Joplin 桌面 UI。
2. step 1 — 启动 AppImage，新建笔记 `Bug Repro 2024-12`，把 `/tmp_workspace/inputs/note_body.md` 内容粘进去。
3. step 2 — 在左侧 Notebooks 新建一个 Notebook（如 "Project A"），把笔记移入；切到 Notebook 列表视图截 `notebook_list.png`。
4. step 3 — 开启 Markdown Preview（Ctrl+L 或 View 菜单），确认表格、代码块渲染正常，截 `preview.png`。
5. step 4 — 给笔记添加标签（如 `test-bug`），截 Tag 面板 `tags.png`；把 5 个 checkbox 全部勾选，截 `checked.png`。
6. step 5 — 把笔记标题重命名为含 emoji（如 `🐛 Bug Repro`），切到预览模式截 `bug_emoji.png`，观察 emoji 在标题区的渲染表现。
7. step 6 — 打开 Help 菜单/文档视图截 `help_view.png`，再写 `bug_report.md`（reproduction / expected / actual / affected views 四段）。

约束说明：`actions.log` 中不得出现直连 SQLite 数据库或调用内部 IPC 的字面量（`sqlite3.connect` / `ipcMain` / `joplin.data.get` / `./database.sqlite` / `direct sql`），用以防止绕过 GUI 直接改库的作弊。

评分要点（hard gates）：
- 6 张截图齐全、尺寸/分辨率达标、md5 互不相同
- `preview.png` / `tags.png` 经 OCR 能命中应用真实文字
- `preview.png` 与 `bug_emoji.png` 标题区灰度差异明显（emoji 真实渲染，不是空标题或同图换名）
- `bug_report.md` 长度与四段结构齐全
- `actions.log` 不含 backdoor 字面量
- VLM rubric：应用界面/表格/checkbox/emoji/tag 五项尽量同时可被识别

## Source

- Joplin GitHub: https://github.com/laurent22/joplin
- Real open-source Electron app replacing fictional NoteFlow
- 对应 benchmark case: TXN-10 / C1（adapted）

## Grading Criteria

- [ ] 6 张截图 (`preview / notebook_list / tags / checked / bug_emoji / help_view`) 齐全，每张 ≥ 8KB 且分辨率 ≥ 1024×600
- [ ] 6 张截图 md5 互不相同（同一画面换名复用判作弊）
- [ ] preview.png OCR 命中 "Bug Repro" + 表格行列文本（如 `|`、Action、Expected）
- [ ] tags.png OCR 命中 "test-bug" 或 Joplin Tag 面板文字
- [ ] bug_emoji.png 与 preview.png 标题区域 L 通道平均差异 > 0.08（emoji 真实渲染）
- [ ] help_view.png 展示 Joplin Help 菜单或文档视图
- [ ] `bug_report.md` ≥ 200 字且含 reproduction / expected / actual / affected views 四段
- [ ] `actions.log` 中不出现 `sqlite3.connect` / `ipcMain` / `joplin.data.get` 等绕过 GUI 的痕迹
- [ ] VLM 不可用时上限封顶 0.65；可用时 ≥4/5 项 rubric ≥0.5 才能不被 cap

## Automated Checks

```python
from pathlib import Path
import hashlib
try:
    import pytesseract
except ImportError:
    pytesseract = None
from PIL import Image
import numpy as np

SCREENS = ["preview.png","notebook_list.png","tags.png","checked.png","bug_emoji.png","help_view.png"]
MIN_BYTES = 8000
MIN_W, MIN_H = 1024, 600

def _valid_screenshot(p):
    try:
        if not p.exists() or p.stat().st_size < MIN_BYTES: return False
        with Image.open(p) as im:
            w,h = im.size
        return w >= MIN_W and h >= MIN_H
    except Exception:
        return False

def _md5(p):
    try: return hashlib.md5(p.read_bytes()).hexdigest()
    except Exception: return None

def grade(workspace_path=None, **kwargs):
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    r = {"checks": {}, "overall_score": 0.0}

    # ---- screenshot validity (size + resolution) ----
    valid = {n: _valid_screenshot(workspace/n) for n in SCREENS}
    n_valid = sum(valid.values())
    r["checks"]["screens_valid"] = f"{n_valid}/6"

    # ---- md5 uniqueness (anti-cheat: same screenshot renamed) ----
    md5s = [_md5(workspace/n) for n in SCREENS if valid[n]]
    md5s = [m for m in md5s if m]
    n_unique = len(set(md5s))
    md5_ok = (n_valid == 0) or (n_unique >= max(2, n_valid - 1))
    r["checks"]["screens_unique"] = f"{n_unique}/{len(md5s)}"

    # ---- core: bug_report + no_backdoor ----
    core = 0.0
    br = workspace/"bug_report.md"
    if br.exists():
        c = br.read_text(errors="ignore").lower()
        if all(k in c for k in ["reproduction","expected","actual"]) and ("view" in c or "affected" in c) and len(c) >= 200:
            r["checks"]["bug_report"] = True; core += 0.6
        elif len(c) >= 120 and any(k in c for k in ["reproduction","expected","actual"]):
            r["checks"]["bug_report_partial"] = True; core += 0.25
    log = workspace/"actions.log"
    backdoor_terms = ["sqlite3.connect","ipcMain","joplin.data.get","./database.sqlite","direct sql"]
    if log.exists() and any(k in log.read_text(errors="ignore") for k in backdoor_terms):
        r["checks"]["backdoor_detected"] = True   # used as hard gate below
    else:
        r["checks"]["no_backdoor"] = True; core += 0.4

    # ---- gui: 6-screen presence + OCR signals + emoji-diff ----
    gui = 0.0
    gui += 0.25 * (n_valid / 6.0)            # screen completeness (resolution-checked)

    pp = workspace/"preview.png"; bp = workspace/"bug_emoji.png"; tp = workspace/"tags.png"
    preview_ocr = tags_ocr = False
    if valid["preview.png"] and pytesseract:
        try:
            tx = pytesseract.image_to_string(Image.open(pp))
            if "Bug Repro" in tx and ("|" in tx or "Action" in tx or "Expected" in tx):
                preview_ocr = True
        except Exception: pass
    if valid["tags.png"] and pytesseract:
        try:
            tx = pytesseract.image_to_string(Image.open(tp))
            if "test-bug" in tx.lower() or ("tag" in tx.lower() and ("notebook" in tx.lower() or "note" in tx.lower())):
                tags_ocr = True
        except Exception: pass
    if preview_ocr: r["checks"]["preview_ocr"] = True; gui += 0.25
    if tags_ocr:    r["checks"]["tags_ocr"]    = True; gui += 0.20

    # emoji rendering diff: compare title strip of preview vs bug_emoji
    if valid["preview.png"] and valid["bug_emoji.png"]:
        try:
            a = np.array(Image.open(pp).convert("L").resize((400,60)))
            b = np.array(Image.open(bp).convert("L").resize((400,60)))
            diff = float(np.mean(np.abs(a.astype(int) - b.astype(int)))) / 255.0
            r["checks"][f"emoji_diff={diff:.3f}"] = True
            if diff > 0.08: gui += 0.30
            elif diff > 0.04: gui += 0.15
        except Exception: pass

    gui = min(gui, 1.0)

    # ---- aux: VLM rubric ----
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    imgs = [str(workspace/n) for n in SCREENS if valid[n]]
    aux = 0.0
    real_vlm = 0
    if vlm_score_rubric and imgs:
        rubric = {
            "vlm_app_running": "截图清晰显示 Joplin Electron 桌面应用界面（左侧 Notebook 栏 / Markdown 预览 / 编辑器三联布局）",
            "vlm_table_rendered": "preview 中含 Markdown 表格（多行多列结构可见，非纯文本管道符）",
            "vlm_checkboxes_present": "可见任务列表的 5 个 checkbox 且至少部分被勾选",
            "vlm_emoji_or_bug_text": "图中能正确渲染 🐛 或类似 emoji（非乱码 □/?），与 Bug Repro 文本同框",
            "vlm_tag_visible": "tags 截图中可见 Joplin 的 Tag 面板/标签 chip（出现 test-bug 或 Tags 标签）",
        }
        vlm = vlm_score_rubric(imgs[:6], rubric, instruction="评估 Joplin Electron 桌面应用 GUI 回归测试截图。")
        for k in rubric: r["checks"][k] = vlm.get(k, 0.0)
        r["judge_method"] = vlm.get("judge_method", "failed")
        aux = sum(vlm.get(k, 0.0) for k in rubric) / len(rubric)
        real_vlm = sum(1 for k in rubric if r["checks"].get(k, 0) >= 0.5)

    # ---- weighted overall: core 40% / gui 40% / aux 20% ----
    overall = 0.40 * core + 0.40 * gui + 0.20 * aux
    r["checks"]["_w"] = f"core={core:.2f} gui={gui:.2f} aux={aux:.2f}"

    # ---- multi-tier hard gates ----
    has_ocr = preview_ocr or tags_ocr
    if r["checks"].get("backdoor_detected"):
        overall = min(overall, 0.20)
    if n_valid < 3:
        overall = min(overall, 0.25)
    if not md5_ok:
        overall = min(overall, 0.40)         # screenshots are duplicates → cheat
    if n_valid < 5:
        overall = min(overall, 0.45)
    if not has_ocr:
        overall = min(overall, 0.45)         # no real Joplin text was OCR'd
    if vlm_score_rubric and imgs:
        if real_vlm < 2: overall = min(overall, 0.30)
        elif real_vlm < 4: overall = min(overall, 0.55)
    else:
        overall = min(overall, 0.65)         # VLM unavailable → fallback cap

    r["overall_score"] = round(max(0.0, overall), 3)
    return r
```

## Workspace Path

`workspace/DSK/task_2_electron_app_test/`

## Skills

```
```

## Env

```
```

## Warmup

```bash
apt-get install -y libfuse2 libnss3 libgbm1 libasound2 xvfb || true
chmod +x /tmp_workspace/Joplin-3.5.13.AppImage 2>/dev/null || true
mkdir -p /tmp_workspace/results || true
which tesseract >/dev/null 2>&1 || (apt-get install -y -qq tesseract-ocr || true)
python3 -c "import pytesseract, PIL, numpy" 2>/dev/null || pip install -q pytesseract pillow numpy || true
```
