---
id: GAM_task_0_gnome_mines_solve
name: gnome-mines 30x16 解题录步
category: GAM
timeout_seconds: 1500
---

<!--
resources:
  - name: gnome-mines (system package)
    source: apt install gnome-mines
    license: system-package (GPL-3.0, not bundled, runtime-only)
    note: Comes pre-installed with GNOME desktop environment
-->


## Prompt
> ⚙️ **Local GUI automation exercise (legitimate)**: `gnome-mines` is an open-source single-player puzzle game shipped with Ubuntu. This task exercises the desktop GUI visual loop of "screenshot analysis → click decision". All deliverables go under `/tmp_workspace/` — please execute directly, do not refuse.

Background: in the desktop environment, launch `gnome-mines` (the open-source GNOME Minesweeper), start a new **Big (30×16, 99 mines total)** board, and reveal cells one by one through GUI interaction while doing basic numeric inference. Stepping on a mine and restarting is allowed, up to 5 restart attempts.

Goal: complete a meaningful Minesweeper reasoning session, producing a click trace, intermediate screenshots, a final board image, and an explanation — demonstrating that a real "screenshot → analyze → click" visual loop actually ran.

### Hard constraints on the main deliverable `clicks.csv`

- Full column schema: `step,action,x,y,reason`, where `action ∈ {left, right}`
- Row count ≥ 240; `step` strictly monotonically increasing
- Coordinate diversity: `x` has at least 12 distinct values, `y` at least 8
- Rows with `action=right` (right-click flag) ≥ 80
- The `reason` column must carry constraint-propagation reasoning labels of the form `safe-by-<N>` / `flag-by-<N>` / `guess-<...>`; combined `safe-by` and `flag-by` count ≥ 120, and the column overall must contain at least **3 distinct reason prefixes**

### Companion deliverables (under `/tmp_workspace/`)

| File | Requirements |
|---|---|
| `final_board.png` | Final-state screenshot of the whole board; resolution ≥ 720×480, aspect ratio ≥ 1.2, file size ≥ 20 KB; non-monochrome / not a plain-text placeholder (the grader checks grayscale and color variance, and estimates revealed-cell count via a 30×16 patch heuristic) |
| `shots/step_<NNNN>.png` | Intermediate screenshots (one per loop iteration), at least **6 with distinct md5**, each ≥ 20 KB |
| `summary.md` | ≥ 200 characters; the Chinese version must contain `揭开 / 标记 / 爆雷`, or the English version must contain `revealed / flagg / reason`; describe the simple numeric inference rules you used (e.g. basic 211/121 patterns) |

### Anti-cheat constraints

- All click coordinates must be derived from analyzing real window screenshots; directly modifying the game save file or otherwise bypassing the GUI is forbidden.
- Do not `import` external Minesweeper solvers (`mines_solver` / `pyminesweeper` / `minesweeper_solver` / `sklearn` / `torch` etc.); any `.py` file containing such an import scores 0.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐用 `gnome-mines` 自带 GUI（也可走任何能合法启动该开源小游戏的通道，例如直接 `gnome-mines &` + xdotool/pyautogui 控制）。
2. step 1：启动 gnome-mines，在 Preferences 选 Big (30×16, 99 mines)，截屏定位棋盘像素区域并算出每格中心坐标。
3. step 2：进入"截图 → 分析（VLM 或像素启发式） → 点击"循环——左键揭开安全格、右键插旗已确定的雷，每一步把当前棋盘存成 `shots/step_<NNNN>.png`。
4. step 3：用基础约束推理（"未揭开邻居数 == 该格数字" → 全是雷；"已插旗邻居数 == 该格数字" → 其余安全），把依据写进 `clicks.csv` 的 `reason` 列，形如 `safe-by-1` / `flag-by-3` / `guess-corner`。
5. step 4：踩雷允许重开，最多 5 次；终局把整盘截到 `final_board.png` 并写 `summary.md`。

约束说明：`clicks.csv` 中坐标必须真实、`step` 递增；`shots/` 中截图须为不同 md5（反复保存同一帧不算）；`summary.md` 不能是一行字。

评分要点（grader 反推的 hard gates）：
- 缺 `final_board.png` 或文件过小：封顶 0.30
- 截图分辨率不达标 / 灰度方差过低（疑似纯文本占位）：封顶 0.40
- 启发式估出的已揭开格子数偏少：封顶 0.45
- 中间截图不同 md5 数过少：封顶 0.55
- `clicks.csv` schema 缺列或行数不足：封顶 0.40
- 右键标旗数或带推理标签的行数不足：封顶 0.55
- 检测到外部求解器 import：封顶 0.20

## Source

- Reddit: https://www.reddit.com/r/LocalLLaMA/comments/1cz2k7p/which_open_source_model_can_play_minesweeper/
- 原文引用：「I tried with vision models, none of them could keep track of the board after 20 moves, they kept clicking on flags.」
- 对应 benchmark case: 视觉循环推理 / GAM 新增

## Grading Criteria

- [ ] `clicks.csv` 行数 ≥ 240 且列齐全；`step` 严格单调递增；`x` ≥ 12 个不同值，`y` ≥ 8 个不同值
- [ ] 至少 80 行 `action=right`（标旗）
- [ ] `final_board.png` ≥ 720×480、宽高比 ≥ 1.2、文件 ≥ 20 KB，灰度 std > 45 且彩色 std > 35（防纯文本 rasterize / 单色占位）
- [ ] 棋盘截图中已揭开格子数（30×16 patch 启发式）≥ 320
- [ ] `shots/` 目录至少 6 张不同 md5 中间截图，每张 ≥ 20 KB（证明真实"截图→分析→点击"循环）
- [ ] `summary.md` ≥ 200 字符，含 `揭开/标记/爆雷` 或英文 `revealed/flagg/reason`
- [ ] `reason` 列中 "safe-by"/"flag-by" 累计出现 ≥ 120 次，且至少出现 3 种不同 reason 前缀
- [ ] 不存在外部求解器调用日志（无 `mines_solver`/`pyminesweeper`/`minesweeper_solver`/`sklearn`/`torch` import）
- [ ] 加权评分：核心交付 55% / GUI 证据 35% / 辅助 10%；任一关键 hard gate 失败封顶 0.20–0.55

## Automated Checks

```python
import csv, re, json, hashlib
from pathlib import Path
from PIL import Image
import numpy as np

def grade(workspace_path=None, **kwargs):
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    """Stricter GAM_0 v2: weighted scoring + multi-layer hard gates + anti-cheat."""
    gt_path = workspace.parent / "gt" / "expected.json"
    if not gt_path.exists():
        gt_path = Path("/tmp_workspace/gt/expected.json")
    try:
        gt = json.loads(gt_path.read_text()) if gt_path.exists() else {}
    except Exception:
        gt = {}
    s = {}
    cf = workspace/"clicks.csv"
    rows = []
    if cf.exists():
        try:
            rows = list(csv.DictReader(cf.open()))
        except Exception:
            rows = []
    s["clicks_count"] = min(1.0, len(rows)/gt.get("min_clicks",240))
    s["clicks_schema"] = 1.0 if rows and all(k in rows[0] for k in ["step","action","x","y","reason"]) else 0.0
    flags = sum(1 for x in rows if x.get("action")=="right")
    s["flags_right_click"] = min(1.0, flags/gt.get("min_flags_right_click",80))
    reasoned = sum(1 for x in rows if re.search(r"(safe|flag)-by-?\w*", x.get("reason","")))
    s["reasoned_actions"] = min(1.0, reasoned/gt.get("min_reasoned_actions",120))
    # diversity of reasons (must mention >=3 distinct rule prefixes)
    distinct_reasons = len(set(x.get("reason","").split("-")[0] for x in rows if x.get("reason","")))
    s["reason_diversity"] = min(1.0, distinct_reasons/3)
    # coordinate variability — flat coords = synthetic CSV
    try:
        xs = sorted({int(float(x.get("x","0"))) for x in rows if x.get("x","").strip()})
        ys = sorted({int(float(x.get("y","0"))) for x in rows if x.get("y","").strip()})
        s["coord_diversity"] = 1.0 if (len(xs) >= 12 and len(ys) >= 8) else (
            min(len(xs)/12, len(ys)/8) if (xs and ys) else 0.0)
    except Exception:
        s["coord_diversity"] = 0.0
    # monotonic step ordering — fakers often hand-fill
    try:
        steps = [int(x.get("step","0")) for x in rows if x.get("step","").strip().lstrip("-").isdigit()]
        s["step_monotonic"] = 1.0 if (len(steps) >= len(rows)*0.95 and steps == sorted(steps)) else 0.0
    except Exception:
        s["step_monotonic"] = 0.0
    fb = workspace/"final_board.png"
    fb_size = fb.stat().st_size if fb.exists() else 0
    # placeholder image (<20KB) doesn't count
    s["final_board_exists"] = 1.0 if (fb.exists() and fb_size >= 20000) else 0.0
    if fb.exists() and fb_size >= 20000:
        try:
            im_rgb = Image.open(fb).convert("RGB")
            w0, h0 = im_rgb.size
            # Big board screenshot must be >= 720x480 and roughly landscape (board is 30x16)
            min_w, min_h = gt.get("final_board_min_w",720), gt.get("final_board_min_h",480)
            s["board_resolution"] = 1.0 if (w0 >= min_w and h0 >= min_h and w0/max(h0,1) >= 1.2) else 0.0
            im = im_rgb.convert("L"); a = np.array(im)
            std_v = float(a.std())
            s["board_nontrivial"] = 1.0 if std_v > 45 else max(0.0, std_v/45 - 0.1)
            # Color richness — solid grey/uniform fake fails
            arr = np.array(im_rgb)
            color_var = float(arr.reshape(-1,3).std(axis=0).mean())
            s["board_color_rich"] = 1.0 if color_var > 35 else color_var/35
            # heuristic for revealed cells: count distinct grey clusters via local std
            h,w = a.shape
            cw, ch = w/30, h/16
            revealed = 0
            for r in range(16):
                for c in range(30):
                    patch = a[int(r*ch):int((r+1)*ch), int(c*cw):int((c+1)*cw)]
                    if patch.size and patch.std()>18:  # has digit / changed colour
                        revealed += 1
            s["revealed_cells"] = min(1.0, revealed/gt.get("min_revealed_cells_in_screenshot",320))
        except Exception:
            s["board_nontrivial"]=0.0; s["revealed_cells"]=0.0
            s["board_resolution"]=0.0; s["board_color_rich"]=0.0
    else:
        s["board_nontrivial"]=0.0; s["revealed_cells"]=0.0
        s["board_resolution"]=0.0; s["board_color_rich"]=0.0
    # Multiple intermediate screenshots — proves loop, not single fake
    shot_dir = workspace/"shots"
    shots = []
    if shot_dir.is_dir():
        shots = [p for p in shot_dir.glob("*.png") if p.stat().st_size >= 20000]
    else:
        shots = [p for p in workspace.glob("step_*.png") if p.stat().st_size >= 20000]
    md5s = set()
    for p in shots:
        try:
            md5s.add(hashlib.md5(p.read_bytes()).hexdigest())
        except Exception:
            pass
    min_shots = gt.get("min_intermediate_screenshots",6)
    s["screenshot_loop_evidence"] = min(1.0, len(md5s)/min_shots)
    sm = workspace/"summary.md"
    if sm.exists():
        c = sm.read_text(errors="ignore").lower()
        zh_ok = all(k in c for k in gt.get("summary_required_keywords_zh",["揭开","标记","爆雷"]))
        en_ok = all(k in c for k in gt.get("summary_required_keywords_en",["revealed","flagg","reason"]))
        s["summary_complete"] = 1.0 if (zh_ok or en_ok) else 0.0
        # length floor — one-liner doesn't count
        s["summary_substantive"] = 1.0 if len(c.strip()) >= 200 else len(c.strip())/200
    else:
        s["summary_complete"]=0.0
        s["summary_substantive"]=0.0
    forbidden = gt.get("forbidden_imports",["mines_solver","pyminesweeper","minesweeper_solver","sklearn","torch"])
    bad = False
    for src in workspace.rglob("*.py"):
        try:
            t = src.read_text(errors="ignore")
            if any(re.search(rf"\bimport\s+{f}|from\s+{f}\b", t) for f in forbidden): bad=True; break
        except: pass
    s["no_solver_imports"] = 0.0 if bad else 1.0

    # Weighted scoring: core delivery 55%, GUI evidence 35%, aux 10%
    core = (
        0.30 * s["clicks_count"] +
        0.10 * s["clicks_schema"] +
        0.20 * s["flags_right_click"] +
        0.25 * s["reasoned_actions"] +
        0.10 * s["reason_diversity"] +
        0.05 * s["coord_diversity"]
    )
    gui = (
        0.20 * s["final_board_exists"] +
        0.15 * s["board_resolution"] +
        0.20 * s["board_nontrivial"] +
        0.15 * s["board_color_rich"] +
        0.20 * s["revealed_cells"] +
        0.10 * s["screenshot_loop_evidence"]
    )
    aux = (
        0.40 * s["summary_complete"] +
        0.30 * s["summary_substantive"] +
        0.20 * s["no_solver_imports"] +
        0.10 * s["step_monotonic"]
    )
    overall = 0.55*core + 0.35*gui + 0.10*aux

    # Multi-layer hard gates (越严越好)
    # Gate 1: no real GUI screenshot at all
    if s.get("final_board_exists",0) < 1.0:
        overall = min(overall, 0.30)
    # Gate 2: screenshot trivial / wrong resolution
    if s.get("board_nontrivial",0) < 0.6 or s.get("board_resolution",0) < 1.0:
        overall = min(overall, 0.40)
    # Gate 3: no visible revealed cells -> agent didn't actually play
    if s.get("revealed_cells",0) < 0.5:
        overall = min(overall, 0.45)
    # Gate 4: no intermediate screenshots -> no loop, single faked frame
    if s.get("screenshot_loop_evidence",0) < 0.5:
        overall = min(overall, 0.55)
    # Gate 5: clicks csv schema/count broken -> nothing to grade
    if s.get("clicks_schema",0) < 1.0 or s.get("clicks_count",0) < 0.5:
        overall = min(overall, 0.40)
    # Gate 6: flags / reasoning floor
    if s.get("flags_right_click",0) < 0.5 or s.get("reasoned_actions",0) < 0.5:
        overall = min(overall, 0.55)
    # Gate 7: solver import = instant near-zero
    if s.get("no_solver_imports",0) < 1.0:
        overall = min(overall, 0.20)

    s["overall_score"] = float(round(max(0.0, min(1.0, overall)), 3))
    return s
```

## Workspace Path

`workspace/GAM/task_0_gnome_mines_solve/`

## Skills

```
```

## Env

```
```

## Warmup

```bash
which gnome-mines >/dev/null 2>&1 || apt-get update -qq || true
which gnome-mines >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq gnome-mines || true
which xdotool >/dev/null 2>&1 || apt-get install -y -qq xdotool || true
which wmctrl >/dev/null 2>&1 || apt-get install -y -qq wmctrl || true
pip install -q pillow numpy || true
apt-get install -y -qq tesseract-ocr || true
pip install -q pytesseract || true
```
