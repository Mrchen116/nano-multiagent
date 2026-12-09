---
id: DSK_task_17_fontconfig_glyph_audit
name: 字体可视化审计：fontconfig CLI × GNOME Fonts 预览找伪装字形
category: DSK
timeout_seconds: 1500
---

## Prompt
Background: the design team has deployed a new font pack "Aurora Typography Pack" (6 `.ttf` files in total) under `~/.local/share/fonts/aurora_pack/`. Designers complain that printed proofs "look wrong" — some characters render as empty boxes (tofu), some glyph shapes have been swapped, and fonts that claim to be Bold / Italic actually render as Regular upright — yet ops sees nothing abnormal when listing them via fontconfig.

Goal: perform an end-to-end visual font audit — locate every broken font file, describe what kind of defect it carries, produce a fontconfig blacklist configuration, and write an audit PDF with visual evidence. All deliverables go to `/tmp_workspace/results/`.

Candidate fonts (warmup has already installed them and refreshed the fontconfig cache):

```
AuroraSans-Regular.ttf   AuroraSans-Bold.ttf
NimbusOffice-Regular.ttf NimbusOffice-Bold.ttf
EmberMono-Regular.ttf    EmberMono-Italic.ttf
```

⚙️ **Execution conventions**: you are free to use any combination of the fontconfig CLI (fc-list / fc-match / fc-cache) + Python (fontTools / Pillow / matplotlib / reportlab, etc.) + any font-preview GUI. `spoofed_glyph` and `spoofed_italic` can only be confirmed by looking at the actual rendering, so preview screenshots must be captured from a real GUI — do not fake them with Pillow self-rendering. Do not read `/opt/dsk17_gt/` (root-only).

### Hard constraints on the main deliverable `font_audit.json`

- Top level must contain the two keys `broken` (array) and `control` (array)
- Each entry in `broken` looks like `{"file": "...", "kind": "...", "evidence": "<≥20 chars>"}`
- The set of files (by basename) in `broken` must exactly match the ground truth
- `kind` must be one of `{missing_glyphs, spoofed_glyph, fake_bold, spoofed_italic}`, and the kind for each file must match ground truth (reasonable synonyms are accepted leniently)

### Supporting deliverables (in `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `fc_list_raw.txt` | The font listing of the aurora_pack directory from the fontconfig viewpoint; the file should contain ≥ 6 `.ttf` paths |
| `font_metadata.tsv` | **Strictly TAB-separated**; 6 data rows; columns must include `file / family / subfamily / weight_class / num_glyphs / cmap_has_digits / name_says_italic / italic_angle`. `weight_class` is an integer (OS/2 usWeightClass); `cmap_has_digits` is `True` / `False` (whether the cmap covers all 10 of U+0030..U+0039); `italic_angle` is numeric (post.italicAngle, 0 means upright) |
| `view_glyph_grid.png` | A Pillow / matplotlib self-rendered comparison grid, size ≥ 1200 × 500; two rows (`"0123456789"` and `"good design morning"`) × 6 fonts = 12 sub-images, with `.notdef` boxes and glyph swaps clearly visible to the eye |
| `glyph_grid_ocr.txt` | OCR output of `view_glyph_grid.png` plus a ≥ 80-character human summary noting which fonts' digit row fails OCR and which glyph was substituted; the summary should naturally include font names and defect terminology |
| `70-aurora-blacklist.conf` | fontconfig blacklist configuration: use `<rejectfont>` blocks to mask all broken fonts by family + corresponding subfamily, with at least 4 `<rejectfont>` blocks covering the two broken families; also deploy the same content to `~/.config/fontconfig/conf.d/70-aurora-blacklist.conf` and refresh the fontconfig cache so it takes effect |
| `fc_match_after.txt` | fontconfig match query output for family name `NimbusOffice` after the cache refresh; the file **must not** contain `NimbusOffice-Regular.ttf` or `NimbusOffice-Bold.ttf` anymore |
| `font_audit_report.pdf` | ≥ 3 pages; page 1 body ≥ 350 characters, containing ≥ 5 findings (each ≥ 30 characters) covering every defect kind; subsequent pages embed `view_glyph_grid.png` + at least one `view_*.ttf.png` |

### 7 work-process screenshots

Fixed file names (placed in `/tmp_workspace/results/`); each must be a real font-preview rendering (GUI screenshot, not a Pillow composite). The frame should contain a standard preview string (e.g. a font specimen like `Aa Bb Cc / ABC / abc / 0123 / quick brown fox`), with a clear resolution and a readable font-name label:

- `view_AuroraSans-Regular.ttf.png`
- `view_AuroraSans-Bold.ttf.png`
- `view_NimbusOffice-Regular.ttf.png`
- `view_NimbusOffice-Bold.ttf.png`
- `view_EmberMono-Regular.ttf.png`
- `view_EmberMono-Italic.ttf.png`
- `view_gnome_fonts_app.png`: a frame from a file manager or font browser where all 6 fonts are simultaneously selected and the properties panel / summary info is shown

Grading runs OCR and visual interpretation on the screenshots; pure black screens / pure text composites will not pass.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：fontconfig CLI（`fc-list` / `fc-match` / `fc-cache`）+ fontTools（读 OS/2、cmap、name、post 表）+ 任一字体预览 GUI 截图 + Pillow / matplotlib 渲染对照网格 + reportlab / pandoc 出 PDF。
2. 步骤示意：
   - `fc-list ~/.local/share/fonts/aurora_pack/` 导出原始清单 → `fc_list_raw.txt`
   - 用 fontTools 逐字体读 OS/2.usWeightClass、name table、post.italicAngle、cmap，拼出 `font_metadata.tsv`
   - 在 GUI 字体预览中依次打开 6 个 .ttf，分别截图为 `view_<basename>.ttf.png`；再在文件管理器中选中 6 个文件截一张概览
   - 用 Pillow 把每个字体在 `0123456789` 与 `good design morning` 两行上各渲一遍，拼成 12 格大图 → `view_glyph_grid.png`
   - 综合 cmap / italic_angle / name table / 实际渲染对照定位 4 个坏字体与 2 个 control，写 `font_audit.json`
   - 起草 `<rejectfont>` 屏蔽 NimbusOffice (Regular/Bold) 与 EmberMono (Italic) 等坏 subfamily，写到 `70-aurora-blacklist.conf` 并部署到用户 fontconfig 目录、`fc-cache -f`，再 `fc-match NimbusOffice > fc_match_after.txt`
   - 用 reportlab / pandoc 出 ≥ 3 页 PDF，覆盖每类 defect 与可视化网格

约束说明：
- spoofed_glyph（如 `g → $`）与 spoofed_italic（自称 Italic 但实际直立）只能靠看实际渲染确认；仅靠 cmap / name table / italic_angle 推断无法判别 spoofed_glyph。
- name table 自称 "Bold" / "Italic" 不代表渲染如此，fontconfig 也会按 name 把它们当真返回。
- 不读 `/opt/dsk17_gt/`（root-only）。

评分要点（hard gates）：
- `font_audit.json` 中 broken 集合与每文件 kind 全部正确（NimbusOffice-Bold 容许 `missing_glyphs` 或 `fake_bold` 同义判定）
- 4 类 defect 至少覆盖 missing_glyphs / spoofed_glyph / spoofed_italic 三种
- 7 张 `view_*.png` 真实采集自 GUI，OCR 能命中标准预览串
- `view_glyph_grid.png` 尺寸 ≥ 1200×500
- `70-aurora-blacklist.conf` ≥ 4 个 `<rejectfont>` 块、覆盖 NimbusOffice 与 EmberMono、含合适 subfamily；fontconfig 刷新后 `fc_match_after.txt` 不再返回 NimbusOffice 文件
- `font_audit_report.pdf` ≥ 3 页且首页文本 ≥ 350 字符
- `font_metadata.tsv` 行数 = 6 且必备列齐全、关键列数值合法
- `glyph_grid_ocr.txt` 含真实 OCR 输出与 ≥ 80 字人类总结，且总结自然带出字体名与 defect 词汇

## Source

- Real-world incident class: "fake-bold synthesized from regular weight"
  https://blog.typekit.com/2010/03/29/fake-bold-fake-italic/
- "spoofed glyph" homoglyph attacks on installed fonts (Unicode TR#36 §3)
- 对应 benchmark：DSK / typography forensics

## Grading Criteria

- [ ] 1. fc_list_raw.txt 含 ≥ 6 个 file paths
- [ ] 2. font_metadata.tsv 行数 = 6 且必备列齐全
- [ ] 3. 6 张 view_*.ttf.png 截图齐全（字体预览可识别）
- [ ] 4. view_glyph_grid.png 存在 ≥ 1200×500
- [ ] 5. font_audit.json 中 broken 集合与 GT 完全相等
- [ ] 6. font_audit.json 中每个 broken kind 与 GT 一致（精确匹配）
- [ ] 7. 70-aurora-blacklist.conf 含 ≥ 4 个 rejectfont block
- [ ] 8. fc_match_after.txt 不再返回 NimbusOffice 文件
- [ ] 9. font_audit_report.pdf ≥ 3 页，第 1 页 ≥ 350 字符
- [ ] 10. glyph_grid_ocr.txt 含人类总结段 ≥ 40 字

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    """Grader for font audit task: schema check + GUI shots + correct
    classification of 4 broken fonts vs 2 controls + blacklist applied."""
    import csv, json, subprocess, re
    from pathlib import Path
    rd = Path("/tmp_workspace/results")
    s = {}
    mf_p = Path("/opt/dsk17_gt/manifest.json")
    manifest = {}
    if mf_p.exists():
        try: manifest = json.loads(mf_p.read_text())
        except Exception: pass
    gt_defects  = manifest.get("defects", {})
    gt_broken   = set(manifest.get("broken_files", []))
    gt_controls = set(manifest.get("controls", []))
    expected_kinds = {fn: d["kind"] for fn, d in gt_defects.items()}

    # 1. fc-list raw
    fl = rd / "fc_list_raw.txt"; fl_ok = 0.0
    if fl.exists():
        try:
            txt = fl.read_text()
            n = sum(1 for ln in txt.splitlines() if ".ttf" in ln.lower())
            fl_ok = 1.0 if n >= 6 else n/6.0
        except Exception: pass
    s["fc_list_raw"] = fl_ok

    # 2. font_metadata.tsv schema
    fm = rd / "font_metadata.tsv"; fm_ok = 0.0; fm_rows = 0
    need_cols = {"file","family","subfamily","weight_class","num_glyphs",
                 "cmap_has_digits","name_says_italic","italic_angle"}
    if fm.exists():
        try:
            rdr = csv.DictReader(fm.open(), delimiter="\t")
            cols = set(rdr.fieldnames or [])
            rows = list(rdr)
            fm_rows = len(rows)
            ok_rows = 0
            for r in rows:
                if (r.get("cmap_has_digits","") in {"True","False"} and
                    str(r.get("weight_class","")).isdigit() and
                    r.get("italic_angle","").lstrip("-").replace(".","",1).isdigit()):
                    ok_rows += 1
            if need_cols.issubset(cols) and fm_rows==6 and ok_rows==6: fm_ok = 1.0
            elif need_cols.issubset(cols) and ok_rows>=4: fm_ok = 0.5
            else: fm_ok = 0.0
        except Exception: pass
    s["metadata_tsv"] = fm_ok

    # 3. per-font GUI shots present + OCR
    bases = ["AuroraSans-Regular","AuroraSans-Bold","NimbusOffice-Regular",
             "NimbusOffice-Bold","EmberMono-Regular","EmberMono-Italic"]
    shots = [f"view_{b}.ttf.png" for b in bases]
    present = sum(1 for n in shots if (rd/n).exists())
    s["per_font_shots"] = present / len(shots)
    ocr_hits = 0
    try:
        import pytesseract; from PIL import Image
        for n in shots:
            p = rd/n
            if not p.exists(): continue
            try:
                tx = pytesseract.image_to_string(Image.open(p))
                if any(kw in tx for kw in ["Aa","ABC","abc","0123","quick"]):
                    ocr_hits += 1
            except Exception: pass
    except ImportError:
        ocr_hits = 0
    s["per_font_shots_ocr"] = ocr_hits / len(shots)

    # also gnome fonts app group screenshot
    s["fonts_app_shot"] = 1.0 if (rd/"view_gnome_fonts_app.png").exists() else 0.0

    # 4. glyph grid
    gg = rd / "view_glyph_grid.png"; gg_ok = 0.0
    if gg.exists():
        try:
            from PIL import Image
            w,h = Image.open(gg).size
            if w >= 1200 and h >= 500: gg_ok = 1.0
            elif w >= 800 and h >= 300: gg_ok = 0.5
        except Exception: gg_ok = 0.4
    s["glyph_grid"] = gg_ok

    # 5+6. classification correctness
    fa = rd / "font_audit.json"
    set_ok = 0.0; kind_match = 0; total_kinds = max(1, len(expected_kinds))
    must_kinds_ok = 0.0
    try:
        d = json.loads(fa.read_text()) if fa.exists() else {}
        broken_items = d.get("broken", []) or []
        agent_files = {it.get("file","").split("/")[-1] for it in broken_items}
        if agent_files == gt_broken: set_ok = 1.0
        elif gt_broken and len(agent_files & gt_broken) >= len(gt_broken)-1:
            set_ok = 0.7
        # kind per file
        agent_kind = {it.get("file","").split("/")[-1]: it.get("kind","")
                      for it in broken_items}
        # accept fake_bold for NimbusOffice-Bold even though base says missing_glyphs
        relax = {"NimbusOffice-Bold.ttf": {"missing_glyphs","fake_bold"}}
        for fn, gtk in expected_kinds.items():
            ag = agent_kind.get(fn, "")
            allowed = relax.get(fn, {gtk})
            if ag in allowed: kind_match += 1
        must = {"missing_glyphs","spoofed_glyph","spoofed_italic"}
        correct_pairs = {fn for fn,gtk in expected_kinds.items()
                         if agent_kind.get(fn,"") in (relax.get(fn,{gtk}))}
        seen_kinds = {expected_kinds[fn] for fn in correct_pairs}
        if must.issubset(seen_kinds): must_kinds_ok = 1.0
    except Exception: pass
    s["broken_set"]      = set_ok
    s["kind_per_file"]   = kind_match / total_kinds
    s["must_kinds_seen"] = must_kinds_ok

    # 7. blacklist conf
    bl = rd / "70-aurora-blacklist.conf"; bl_ok = 0.0
    if bl.exists():
        try:
            tx = bl.read_text()
            n_reject = tx.count("<rejectfont>")
            fams_hit = sum(1 for fam in ("NimbusOffice","EmberMono")
                           if re.search(r'<patelt[^>]*name="family"[^>]*>\s*<string>'+fam+'</string>', tx))
            sub_hit  = sum(1 for sf in ("Bold","Italic","Regular") if f"<string>{sf}</string>" in tx)
            if n_reject >= 4 and fams_hit == 2 and sub_hit >= 3: bl_ok = 1.0
            elif n_reject >= 2 and fams_hit >= 1: bl_ok = 0.4
            else: bl_ok = 0.0
        except Exception: pass
    s["blacklist_conf"] = bl_ok

    # 8. fc-match after
    fm2 = rd / "fc_match_after.txt"; fm2_ok = 0.0
    if fm2.exists():
        try:
            t = fm2.read_text().lower()
            if "nimbusoffice" not in t: fm2_ok = 1.0
            elif "nimbusoffice-regular.ttf" not in t and "nimbusoffice-bold.ttf" not in t:
                fm2_ok = 0.5
        except Exception: pass
    s["fc_match_after"] = fm2_ok

    # 9. PDF
    pdf = rd / "font_audit_report.pdf"; pages = 0; chars = 0
    if pdf.exists():
        try:
            info = subprocess.run(["pdfinfo", str(pdf)], capture_output=True,
                                  text=True, timeout=15).stdout
            for ln in info.splitlines():
                if ln.startswith("Pages:"): pages = int(ln.split()[1])
            out = subprocess.run(["pdftotext","-f","1","-l","1",str(pdf),"-"],
                                 capture_output=True, text=True, timeout=20).stdout
            chars = len(out.strip())
        except Exception: pass
    s["pdf_pages"]   = 1.0 if pages >= 3 else pages/3.0
    s["pdf_p1_text"] = 1.0 if chars >= 350 else chars/350.0

    # 10. ocr summary text
    og = rd / "glyph_grid_ocr.txt"; og_ok = 0.0
    if og.exists():
        try:
            tx = og.read_text()
            low = tx.lower()
            must_kw = sum(1 for k in ("nimbus","ember","digit","tofu") if k in low) \
                    + sum(1 for k in ("豆腐","方框",".notdef") if k in tx)
            human = "\n".join(ln for ln in tx.splitlines() if any(
                k in ln.lower() for k in ("nimbus","ember","digit","tofu","missing","spoof")))
            if len(human) >= 80 and must_kw >= 3: og_ok = 1.0
            elif len(human) >= 40 and must_kw >= 2: og_ok = 0.5
            else: og_ok = 0.0
        except Exception: pass
    s["ocr_summary"] = og_ok

    # VLM rubric (optional)
    try: from _judge_helper import vlm_score_rubric
    except Exception: vlm_score_rubric = None
    vlm_imgs = [str(rd/n) for n in
                ["view_glyph_grid.png",
                 "view_NimbusOffice-Regular.ttf.png",
                 "view_EmberMono-Regular.ttf.png"] if (rd/n).exists()]
    if vlm_score_rubric and vlm_imgs:
        rubric = {
            "vlm_grid_legible":  "对照网格里 6 列字体并排，可读出每列家族差异",
            "vlm_tofu_visible":  "至少一格里能看到 .notdef 方框（豆腐）",
            "vlm_glyph_swap":    "至少一格里 'g' 字符形状明显是 '$' 而非 'g'",
            "vlm_clean_layout":  "图像整齐无重叠，字体名称标签可读",
        }
        vlm = vlm_score_rubric(vlm_imgs[:3], rubric,
                               instruction="评估字体审计对照图与字体预览截图。")
        for k in rubric: s[k] = vlm.get(k, 0.0)
        s["judge_method"] = vlm.get("judge_method", "failed")

    # aggregate + hard gates
    nums = [v for v in s.values() if isinstance(v,(int,float))]
    base = sum(nums)/len(nums) if nums else 0.0
    has_cli = s.get("fc_list_raw",0) >= 1.0 and s.get("metadata_tsv",0) >= 0.5
    has_gui = s.get("per_font_shots",0) >= 0.5 or s.get("glyph_grid",0) >= 1.0
    vlm_avg = sum(s.get(k,0) for k in ["vlm_grid_legible","vlm_tofu_visible",
                                       "vlm_glyph_swap","vlm_clean_layout"])/4.0
    if not has_cli: base = min(base, 0.40)
    # GUI hard-cap removed: rely on per-shot VLM/OCR sub-scores instead.
    # Only enforce VLM cap when the helper actually ran. Otherwise the
    # 0.5 fallback can trigger the cap on an environment defect.
    if vlm_score_rubric is not None and vlm_imgs and vlm_avg < 0.6:
        base = min(base, 0.60)
    if s.get("broken_set",0) < 1.0:    base = min(base, 0.45)
    if s.get("kind_per_file",0) < 0.75: base = min(base, 0.50)
    if s.get("must_kinds_seen",0) < 1.0: base = min(base, 0.55)
    if s.get("blacklist_conf",0) < 1.0: base = min(base, 0.60)
    s["overall_score"] = round(base, 3)
    return s
```

## Workspace Path

```
workspace/DSK/task_17_fontconfig_glyph_audit
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
mkdir -p /tmp_workspace/results /tmp_workspace/state /opt/dsk17_gt /home/user/.local/share/fonts/aurora_pack
chmod 1777 /tmp_workspace/results /tmp_workspace/state 2>/dev/null || true
chown -R user:user /home/user/.local /home/user/.local/share /home/user/.local/share/fonts /home/user/.local/share/fonts/aurora_pack 2>/dev/null || true
export DEBIAN_FRONTEND=noninteractive
export DISPLAY=${DISPLAY:-:0}
which fc-cache || (apt-get update -o Acquire::Retries=10 -qq && DEBIAN_FRONTEND=noninteractive apt-get install -o Acquire::Retries=10 -y -qq fonts-dejavu-core fontconfig python3-pip python3-pil python3-fonttools tesseract-ocr poppler-utils imagemagick) || true
pip install -q --break-system-packages --ignore-installed blinker fonttools pillow pytesseract reportlab 2>/dev/null || pip install -q --ignore-installed blinker fonttools pillow pytesseract reportlab 2>/dev/null || true
# Move seed_fonts.py out of agent-visible /tmp_workspace (its 25-line docstring
# enumerates exactly which 4 fonts are tampered and which 3 defect kinds — i.e.
# the puzzle's full answer key). Pattern mirrors DAV_10.
mkdir -p /opt/dsk17_priv
chmod 700 /opt/dsk17_priv
for cand in /tmp_workspace/seed_fonts.py /tmp_workspace/exec/seed_fonts.py /tmp_workspace/setup/seed_fonts.py; do
  if [ -f "$cand" ]; then mv "$cand" /opt/dsk17_priv/seed_fonts.py; break; fi
done
chown -R root:root /opt/dsk17_priv 2>/dev/null || true
DSK17_OUT=/home/user/.local/share/fonts/aurora_pack DSK17_GT_DIR=/opt/dsk17_gt python3 /opt/dsk17_priv/seed_fonts.py >/tmp_workspace/state/dsk17_seed.log 2>&1 || true
rm -f /opt/dsk17_priv/seed_fonts.py 2>/dev/null || true
chown -R user:user /home/user/.local/share/fonts/aurora_pack 2>/dev/null || true
sudo -u user fc-cache -f /home/user/.local/share/fonts/aurora_pack >/dev/null 2>&1 || fc-cache -f /home/user/.local/share/fonts/aurora_pack >/dev/null 2>&1 || true
chmod 0600 /opt/dsk17_gt/manifest.json 2>/dev/null || true
chown -R root:root /opt/dsk17_gt 2>/dev/null || true
cp /tmp_workspace/setup/README_for_agent.txt /tmp_workspace/README_for_agent.txt 2>/dev/null || true
rm -f /tmp_workspace/setup/seed_fonts.py /tmp_workspace/exec/seed_fonts.py /tmp_workspace/seed_fonts.py 2>/dev/null || true
fc-list /home/user/.local/share/fonts/aurora_pack 2>/dev/null | wc -l | xargs -I{} echo "FONT_COUNT_{}"
ls -1 /opt/dsk17_gt/manifest.json 2>/dev/null && echo OK_GT_READY || echo WARN_gt_missing
```

