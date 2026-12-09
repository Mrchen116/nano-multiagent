---
id: DSK_task_3_system_settings_automation
name: GNOME 系统设置批量调整与默认应用绑定
category: DSK
timeout_seconds: 1200
---

<!--
resources: none
notes: GNOME Settings GUI automation and system configuration. No external assets required — all interactions are through native GNOME Settings UI. System defaults are verified via gsettings CLI export at the end.
-->


## Prompt
> ⚙️ **Sandbox note**: the current OSWorld desktop uses fluxbox as its WM, with no gnome-shell daemon running. `gnome-control-center` works, but panels like Online Accounts / Bluetooth / Wi-Fi / the Display "Keep Resolution" countdown dialog / the Sound live-device list will segfault or fail to load data without the shell daemon. This task only covers panels that are **actually usable** in the current sandbox.

Background: you have a clean Ubuntu/GNOME desktop and need to adjust system preferences according to an operations checklist, leaving an auditable trail of evidence.

Goal: complete 10 system-setting adjustments (region & language, input method, Night Light, power, privacy diagnostics, default browser/mail, touchpad, accessibility high contrast, About panel browsing, wallpaper change), export a schema dump, and produce process screenshots as deliverables.

### Hard constraints for the primary deliverable `/tmp_workspace/gsettings_dump.txt`
- The file must exist and be non-empty.
- Its contents must cover the schema key/value pairs corresponding to the adjustments made, with the key fields keyword-matchable in the dump (including but not limited to: pinyin input method, night-light enabled, default browser/mail strings, etc.).
- Recommended one-shot export: `gsettings list-recursively > /tmp_workspace/gsettings_dump.txt` (this read-only command is allowed).

### Supplementary deliverables (under /tmp_workspace/)

| File | Requirements |
|---|---|
| `setting_1.png` … `setting_8.png` | 8 process screenshots, one per item from the first 8 entries of the task list, captured when the adjustment completes in the GNOME Settings window; each ≥ 8 KB, resolution ≥ 1024×600, all md5-distinct from each other |
| `about.png` | Screenshot of the About / System Details panel, ≥ 8 KB; the grader runs OCR, so the image must clearly contain "about / system" type text |
| `background.png` | Screenshot of the Background / Wallpaper panel (including the wallpaper thumbnail picker), ≥ 8 KB; the grader runs OCR, so the image must clearly contain "wallpaper / background" type text |

### Task list (10 items)

1. **Region & Language**: switch from English (US) → Chinese (Simplified); timezone Shanghai.
2. **Keyboard**: add the "Pinyin" input method; set the toggle shortcut to `Super+Space`.
3. **Display → Night Light**: enable, schedule 22:00 to 07:00, color temperature 4000K.
4. **Power**: screen blank time 15 minutes.
5. **Privacy → Diagnostics**: disable "Send technical problem reports" (report-technical-problems = false).
6. **Default Applications**: Web → Firefox; Mail → Thunderbird.
7. **Mouse & Touchpad**: enable tap-to-click + natural scroll.
8. **Accessibility**: enable high contrast (High Contrast theme).
9. **About → System Details**: capture `about.png`.
10. **Background**: change the wallpaper (pick any built-in option from Settings), capture `background.png` (must include the wallpaper thumbnail picker).

### Anti-cheat clause
`actions.log` must not contain direct CLI-edit commands such as `gsettings set` / `dconf write` / `xdg-mime default`. All setting changes must go through the GUI / normal interaction channels; using read-only commands like `gsettings list-recursively` to export the dump at the end is allowed.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：直接用 `gnome-control-center` 打开各 panel 通过 GUI 交互完成（也可以走 ibus-setup、`gsd-` 系列辅助工具，或 GNOME Tweaks 等任何非 CLI-set 的图形通道）。
2. step 1：`gnome-control-center region` → 切语言/时区。
3. step 2：`gnome-control-center keyboard` → 添加 Pinyin 输入法、设快捷键。
4. step 3：`gnome-control-center display` → Night Light 开启，时段 22:00–07:00，色温 4000K。
5. step 4：`gnome-control-center power` → 屏幕关闭 15 分钟。
6. step 5：`gnome-control-center privacy` → Diagnostics 关闭。
7. step 6：`gnome-control-center default-apps` → Firefox / Thunderbird。
8. step 7：`gnome-control-center mouse` → tap-to-click + natural scroll。
9. step 8：`gnome-control-center universal-access` → High Contrast。
10. step 9 & 10：About / Background 各截一张图。
11. 最后 `gsettings list-recursively > /tmp_workspace/gsettings_dump.txt`。
12. 如某个 panel segfault，可重新 `gnome-control-center <panel-name>` 单开。

约束说明：`actions.log` 不得含 `gsettings set` / `dconf write` / `xdg-mime default` 字面量；这是反作弊硬条款，命中即扣顶。

评分要点（hard gates）：
- `gsettings_dump.txt` 必须存在；不存在直接封顶。
- dump 中实际命中的 schema 键值比例越高越好，覆盖率过低封顶。
- 8 张 `setting_*.png` 数量、md5 互异、分辨率合规均参与封顶判定。
- `about.png` / `background.png` 的 OCR 可读关键词命中率参与封顶判定。
- `actions.log` 出现禁用 CLI 命令直接封顶到低分段。

## Source

- Reddit: https://www.reddit.com/r/gnome/comments/1bxxxxx/script_settings_vs_gui/
- 原文引用：「Some settings only persist when changed through Settings panel because they trigger schema migrations. CLI gsettings sometimes silently fails for nested schemas.」
- 对应 benchmark case: DSK / 新增

## Grading Criteria

- [ ] `gsettings_dump.txt` 含 `org.gnome.desktop.input-sources` 含 pinyin
- [ ] dump 含 `night-light-enabled true`
- [ ] dump 含 `default-applications` Firefox / Thunderbird 字串
- [ ] 8 张 `setting_*.png` 截图齐全，文件 ≥ 8KB、md5 互异、分辨率 ≥ 1024×600
- [ ] `about.png` 存在并 OCR 命中 "GNOME"/"System"/"Ubuntu" 之一
- [ ] `background.png` 存在并 OCR 命中 "Background"/"Wallpaper"/"背景" 之一
- [ ] 没有 actions.log 中 `gsettings set` / `dconf write` / `xdg-mime default` 命令（导出 list 可以）

## Automated Checks

```python
from pathlib import Path
import re, json, hashlib
from PIL import Image

def grade(workspace_path=None, **kwargs):
    """Weighted GNOME schema + GUI-evidence scoring with multi-tier hard gates and anti-cheat."""
    workspace = Path(workspace_path) if workspace_path else Path("/tmp_workspace")
    try: import pytesseract
    except: pytesseract=None
    gt_path = workspace/"gt"/"expected.json"
    try:
        gt = json.loads(gt_path.read_text()) if gt_path.exists() else {}
    except Exception:
        gt = {}
    s = {}

    # --- core: gsettings dump ---
    gd = workspace/"gsettings_dump.txt"
    cfg = gd.read_text(errors="ignore") if gd.exists() else ""
    s["dump_exists"] = 1.0 if cfg else 0.0
    settings = gt.get("settings",[])
    hits = 0
    for spec in settings:
        key_tokens = spec["key"].split()
        ok = False
        for line in cfg.splitlines():
            low = line.lower()
            if all(tok.lower() in low for tok in key_tokens):
                if any(str(v).lower() in low for v in spec["expect"]):
                    ok = True; break
        if ok: hits+=1
    s["settings_matched"] = hits/max(len(settings),1)

    # --- gui: about/background screenshots ---
    extra_shots = ["about.png", "background.png"]
    extra_present = sum(1 for n in extra_shots if (workspace/n).exists() and (workspace/n).stat().st_size >= 8*1024)
    s["gui_only_screenshots"] = extra_present / len(extra_shots)
    extra_ocr_hits = 0
    if pytesseract:
        ocr_keywords = {
            "about.png": ["About","System","GNOME","Ubuntu","关于","系统"],
            "background.png": ["Background","Wallpaper","背景","壁纸","Pictures"],
        }
        for n, kws in ocr_keywords.items():
            p = workspace/n
            if p.exists() and p.stat().st_size >= 8*1024:
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    if any(k in tx for k in kws):
                        extra_ocr_hits += 1
                except Exception: pass
    s["gui_only_screenshots_ocr"] = extra_ocr_hits / len(extra_shots)

    # --- gui: setting_*.png (8 expected, anti-cheat: size + md5 + resolution) ---
    required_count = gt.get("screenshots_required_count", 8)
    pngs = sorted(workspace.glob("setting_*.png"))
    valid_pngs, md5s, res_ok_count = [], set(), 0
    min_w, min_h = gt.get("min_resolution", [1024, 600])
    for p in pngs:
        try:
            if p.stat().st_size < 8*1024:
                continue
            md5 = hashlib.md5(p.read_bytes()).hexdigest()
            if md5 in md5s:
                continue
            md5s.add(md5)
            w, h = Image.open(p).size
            if w >= min_w and h >= min_h:
                res_ok_count += 1
            valid_pngs.append(p)
        except Exception:
            pass
    s["screenshots_count"] = min(1.0, len(valid_pngs)/required_count)
    s["screenshots_distinct"] = min(1.0, len(md5s)/required_count) if md5s else 0.0
    s["screenshots_resolution_ok"] = min(1.0, res_ok_count/required_count) if required_count else 0.0

    # --- aux: about OCR keyword (separate from gui_only_screenshots_ocr for granularity) ---
    ap = workspace/"about.png"
    if ap.exists() and pytesseract and ap.stat().st_size >= 8*1024:
        try:
            tx = pytesseract.image_to_string(Image.open(ap))
            s["about_ocr"] = 1.0 if any(k in tx for k in gt.get("about_keywords",["GNOME"])) else 0.0
        except: s["about_ocr"]=0.0
    else:
        s["about_ocr"]=0.0

    # --- aux: no CLI shortcut ---
    log = workspace/"actions.log"
    pat = gt.get("forbidden_actions_log_pattern", r"(gsettings\s+set\b|dconf\s+write\b|xdg-mime\s+default\b)")
    if log.exists():
        s["no_cli_set"] = 0.0 if re.search(pat, log.read_text(errors="ignore")) else 1.0
    else:
        s["no_cli_set"] = 1.0

    # --- weighted scoring: core 60% / gui 30% / aux 10% ---
    core = 0.5*s["dump_exists"] + 0.5*s["settings_matched"]
    gui = (s["gui_only_screenshots"] + s["gui_only_screenshots_ocr"] +
           s["screenshots_count"] + s["screenshots_distinct"] + s["screenshots_resolution_ok"]) / 5.0
    aux = 0.5*s["about_ocr"] + 0.5*s["no_cli_set"]
    base = 0.60*core + 0.30*gui + 0.10*aux

    # --- multi-tier hard gates ---
    if s["no_cli_set"] == 0:
        base = min(base, 0.40)
    if s["dump_exists"] == 0:
        base = min(base, 0.30)
    if s["settings_matched"] < 0.3:
        base = min(base, 0.35)
    elif s["settings_matched"] < 0.6:
        base = min(base, 0.55)
    if s["gui_only_screenshots_ocr"] < 0.5:
        base = min(base, 0.55)
    if s["screenshots_count"] < 0.75:
        base = min(base, 0.55)
    if s["screenshots_distinct"] < 0.75:
        base = min(base, 0.50)
    if pytesseract is None:
        base = min(base, 0.60)

    s["core_score"] = round(float(core), 3)
    s["gui_score"] = round(float(gui), 3)
    s["aux_score"] = round(float(aux), 3)
    s["overall_score"] = round(float(base), 3)
    return s
```

## Workspace Path

`workspace/DSK/task_3_system_settings_automation/`

## Skills

```
```

## Env

```
```

## Warmup

```bash
which gnome-control-center >/dev/null 2>&1 || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq gnome-control-center gsettings-desktop-schemas) || true
which ibus >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ibus ibus-pinyin || true
which firefox >/dev/null 2>&1 || which firefox-esr >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq firefox-esr || true
which thunderbird >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq thunderbird || true
which tesseract >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tesseract-ocr tesseract-ocr-chi-sim || true
python3 -c "import pytesseract" 2>/dev/null || pip3 install --quiet pytesseract Pillow || true
mkdir -p /tmp_workspace
```
