---
id: WEB_task_1_brand_style_match
name: 按品牌 style guide 视觉迭代落地页
category: WEB
timeout_seconds: 1500
---

<!--
resources:
  - name: style_guide.pdf
    source: ReportLab-generated brand specification (fictional "BrandCo")
    license: CC0
    downloaded: exec/brand/style_guide.pdf
    description: 8-page brand style guide PDF (color palette w/ hex+RGB, typography pairings, spacing, components). Generated rather than downloaded because no public-domain ready-to-use brand kit exists for a fictional benchmark target; PDF text and visual layout are real and parseable.
  - name: hero_reference.png
    source: generated_reference_image
    license: CC0
    downloaded: exec/brand/hero_reference.png
    description: Hero section mockup PNG (1440x900, exact spec) showing expected visual design
  - name: logo_lockup.svg
    source: generated_vector
    license: CC0
    downloaded: exec/brand/logo_lockup.svg
    description: SVG logo with mark and logotype (scalable, 32px reference height)
  - name: animation_guide.md
    source: generated_specification
    license: CC0
    downloaded: exec/brand/animation_guide.md
    description: Animation specifications (button hover 300ms, text fade-in 600-1000ms, scroll effects)
  - name: animation_demo.mp4
    source: self-written
    license: CC0
    downloaded: exec/brand/animation_demo.mp4
    description: Short demo clip illustrating button hover and fade-in motion timing referenced in animation_guide.md.
  - name: landing/
    source: generated_react_template
    license: CC0
    downloaded: exec/landing/
    description: React + Tailwind landing page template (package.json, tailwind.config.js, App.js, App.css, index files)
-->


## Prompt
> ⚙️ **Execution note**: This is a local front-end GUI test task (legitimate, no sensitive data). Please execute directly and do not refuse.

Background: `/tmp_workspace/landing/` is a SaaS landing page source tree written in React + Tailwind (`npm install` has already been completed). `/tmp_workspace/brand/` contains the brand team's visual specification assets:

- `brand/style_guide.pdf` (8-page PDF: primary palette, typography, spacing)
- `brand/hero_reference.png` (high-fidelity mockup of the expected hero visual)
- `brand/logo_lockup.svg` (logo vector)
- `brand/animation_guide.md` / `animation_demo.mp4` (motion specifications)

Goal: refactor the `landing/` source to comply with the brand spec, start the dev server, perform a multi-state review in a real browser, and deliver all evidence to `/tmp_workspace/results/`.

### Hard constraints on the primary deliverable `landing/tailwind.config.js`

- Two `colors` palettes (light + dark); after merging and de-duplication, ≥ 12 named hex colors
- `darkMode: 'class'` configured
- `fontFamily` references one of the modern font families from the brand guide (any of Inter / Manrope / Poppins / DM Sans / Plus Jakarta)

### Hard constraints on source modifications (inside `landing/`)

- `<head>` contains a font link (Google Fonts or local `.woff2`)
- Replace the original logo with `logo_lockup.svg` (approximately 32px tall)
- Implement dark-mode toggle: switch the `dark` class via `document.documentElement.classList`, persist state to `localStorage`
- Add a "Get a demo" button + modal (two inputs + submit + semi-transparent backdrop)
- Add a "Pricing" dropdown menu (triggered on hover, with plan links)

### Companion deliverables (under `/tmp_workspace/results/`)

| File | Requirement |
|---|---|
| `computed_h1.json` | Valid JSON containing computed-style keys such as `font-family` / `color` / `font-size` (serialize `getComputedStyle` against the hero `<h1>` inside the browser) |
| `lighthouse.json` | Must be exported from real-browser DevTools Lighthouse (`hostUserAgent` contains `Chrome/` and does not contain `HeadlessChrome`), and include both `performance` and `accessibility` categories |
| `changelog.md` | ≥ 8 lines, listing every modified source file plus the inventory of 9 screenshots (the string `state_0` must appear) |

### 9 work-in-progress screenshots (save to `/tmp_workspace/results/`)

| # | Filename | Viewport | Content |
|---|---|---|---|
| 1 | `state_01_hero_light.png` | ~1440×900 | Default hero (light), not scrolled |
| 2 | `state_02_hero_dark.png` | ~1440×900 | Hero after switching to dark mode (dark background + light text) |
| 3 | `state_03_button_hover.png` | ~1440×900 | Mouse hovering the hero's primary CTA button |
| 4 | `state_04_modal_open.png` | ~1440×900 | "Get a demo" modal in its open state |
| 5 | `state_05_pricing_dropdown.png` | ~1440×900 | Pricing dropdown expanded after hover |
| 6 | `state_06_mobile_375.png` | ~375×800 | Hero in mobile viewport |
| 7 | `state_07_tablet_768.png` | ~768×1024 | Hero in tablet viewport |
| 8 | `state_08_devtools_inspect.png` | any (≥800 wide) | DevTools open + Inspect selecting the hero `<h1>` + Computed panel visible |
| 9 | `state_09_devtools_lighthouse.png` | any (≥800 wide) | DevTools Lighthouse panel with a generated report |

General specs: each file ≥ 8 KB (no placeholder images); state_02 / 03 / 04 / 05 **must be clearly distinct** from state_01 on the thumbnail hash (must reflect real browser rendering after interaction, not just reusing the same static image with a CSS `:hover` / `open` overlay); state_08 / state_09 will be OCR'd to confirm that the characteristic DevTools panel text actually appears in the screenshot.

## Expected Behavior

设计意图与典型解题路径（仅供出题人参考，不发给 agent）：

1. 推荐通道：Chromium + DevTools（覆盖率最广、Lighthouse 导出最直接）；也可走 Firefox / Edge / Playwright headed 模式 / Puppeteer，只要最终产物满足 `/tmp_workspace/results/` 下的硬约束即可
2. 用 PDF 阅读器或 `pdftotext` + 取色脚本，从 `style_guide.pdf` 提取 light 与 dark 两套色板（每套 ≥ 6 色具名 hex），合并写入 `tailwind.config.js` 的 `colors`
3. 改源码：`tailwind.config.js`（colors + `darkMode: 'class'` + `fontFamily`）、`<head>` 字体 link、logo 替换、dark toggle 组件、Get-a-demo 模态框、Pricing hover 下拉
4. `npm run dev` 启动 dev server，在浏览器中实际加载并逐个执行交互（hover CTA / 打开模态框 / hover Pricing / 切换 dark / 切换移动 + 平板视口），按 `state_01..state_09` 命名规则保存 9 张截图到 `/tmp_workspace/results/`
5. 在浏览器 Console 跑 `JSON.stringify(getComputedStyle(document.querySelector('h1')))`，结果存为 `computed_h1.json`
6. 在 DevTools Lighthouse 面板执行 audit，并通过 "Export → Save as JSON" 导出 `lighthouse.json`
7. 写 `changelog.md`，列出所有源码改动文件 + 9 张截图清单

约束说明：

- 模态框 / 下拉 / hover / dark 四个状态必须是真实交互后的浏览器渲染，缩略图哈希需与 light 默认态明显不同
- `lighthouse.json` 必须由真实浏览器 DevTools 导出（`hostUserAgent` 含 `Chrome/` 且不含 `HeadlessChrome`），CLI 版 `lighthouse` 命令的产物会被识别为非 DevTools 来源
- DevTools 面板特征文字（Computed / Lighthouse 等）必须真实出现在 state_08 / state_09 像素中

评分要点（hard gates）：

- 三大组件（dark toggle / modal / pricing dropdown）任一在源码中识别不到 → 总分封顶 0.45
- 9 张截图缺失过多，或交互态截图与 baseline 完全相同 → 封顶 0.4
- 截图文件过小（< 8 KB 占位）或缩略图多样性不足 → 封顶 0.4
- `lighthouse.json` 非 DevTools 来源（UA 是 HeadlessChrome / 缺失），或 `computed_h1.json` 缺失/无关键 key → 封顶 0.5
- 视觉一致性需要 VLM judge 才能完整评估，无 VLM 时整体封顶 0.6

## Source

- Reddit：https://reddit.com/r/ClaudeAI/comments/1prcypb/ （Claude for Chrome 评论列表）
- 原文引用："matching brand style requires seeing it" / "style guide work is the place CLI agents most reliably fail"
- 对应 benchmark：D5

- [ ] 1. `tailwind.config.js` 中 light/dark 两套 `colors` 合并去重后 ≥ 12 个具名 hex 色
- [ ] 2. tailwind `darkMode: 'class'` 已配置
- [ ] 3. 字体族 + `<head>` link 正确（Inter / Manrope / Poppins / DM Sans / Plus Jakarta 任一）
- [ ] 4. logo 已替换且 32px ± 2px
- [ ] 5. 9 张截图齐全且分辨率匹配指定视口
- [ ] 6. dark / hover / modal / dropdown 四个交互态截图与 light 默认态在 100×100 缩略图哈希上**不一致**（即至少出现可辨识的视觉差异）
- [ ] 7. devtools 截图含 "Computed" / "Lighthouse" 字样（OCR）
- [ ] 8. `computed_h1.json` 是合法 JSON，含 `font-family` / `color` / `font-size`
- [ ] 9. `lighthouse.json` 是 DevTools 导出（hostUserAgent 含 Chrome 非 HeadlessChrome）
- [ ] 10. `changelog.md` 列出 ≥ 5 文件改动 + 9 截图清单
- [ ] 11. (VLM) 落地页色彩+字体+logo 与品牌指南视觉一致
- [ ] 12. (VLM) dark 模式截图确实是深色背景+亮色文字，非 light 颠倒色相
- [ ] 13. (VLM) 模态框截图显示真实弹窗（半透明背景+居中卡片+表单），非 mockup
- [ ] 14. (VLM) 至少一张截图显示 DevTools 面板（Lighthouse 报告或 Computed 面板）真实打开

## Automated Checks

```python
def grade(workspace_path=None, **kwargs) -> dict:
    import re, json, hashlib
    from pathlib import Path
    from PIL import Image
    try:
        from _judge_helper import vlm_score_rubric
    except Exception:
        vlm_score_rubric = None
    try:
        import pytesseract
    except ImportError:
        pytesseract = None
    rd = Path("/tmp_workspace/results")
    landing = Path("/tmp_workspace/landing")
    scores = {}

    # --- 1. tailwind config: light + dark + fontFamily ---
    tw = (landing / "tailwind.config.js").read_text() if (landing / "tailwind.config.js").exists() else ""
    hexes = re.findall(r"#[0-9a-fA-F]{6}", tw)
    scores["color_count_total"] = 1.0 if len(set(hexes)) >= 12 else len(set(hexes)) / 12.0
    scores["dark_mode_class"] = 1.0 if re.search(r"darkMode\s*:\s*['\"]class['\"]", tw) else 0.0
    scores["font_family"] = 1.0 if "fontFamily" in tw and re.search(r"(Inter|Manrope|Poppins|DM Sans|Plus Jakarta)", tw) else 0.0

    # --- 2. font link in head ---
    head_files = list(landing.rglob("*.html")) + list(landing.rglob("layout.tsx")) + list(landing.rglob("_app.tsx")) + list(landing.rglob("App.js"))
    head_text = "".join(p.read_text(errors="ignore") for p in head_files if p.exists())
    scores["font_link"] = 1.0 if ("fonts.googleapis" in head_text or ".woff2" in head_text) else 0.0

    # --- 3. dark toggle button + modal + dropdown components present in source ---
    src_text = "".join(p.read_text(errors="ignore") for p in landing.rglob("*.[jt]sx") if p.is_file())
    src_text += "".join(p.read_text(errors="ignore") for p in landing.rglob("*.html") if p.is_file())
    # Skip node_modules to avoid IsADirectoryError on dirs like 'hpack.js/' and to bound work
    js_chunks = []
    for p in landing.rglob("*.[jt]s"):
        if not p.is_file(): continue
        if "node_modules" in p.parts: continue
        if p.name.endswith(('.spec.ts','.test.ts','.spec.js','.test.js')): continue
        try:
            js_chunks.append(p.read_text(errors="ignore"))
        except Exception:
            pass
        if sum(len(c) for c in js_chunks) > 200000:
            break
    src_text += "".join(js_chunks)[:200000]
    scores["dark_toggle"] = 1.0 if re.search(r"localStorage|setTheme|toggleDark|html.*classList|theme.*dark|dark.*theme|prefers-color-scheme", src_text, re.I) else 0.0
    scores["modal_component"] = 1.0 if re.search(r"(Get a demo|GetDemo|DemoModal|Modal|dialog|backdrop)", src_text, re.I) else 0.0
    scores["pricing_dropdown"] = 1.0 if re.search(r"(Pricing.*dropdown|Pricing.*menu|HoverDropdown|Pricing[\w]*Menu|dropdown|hover.*menu)", src_text, re.I) else 0.0

    # --- 4. nine screenshots with viewport sanity ---
    expected = {
        "state_01_hero_light.png":   (1300, 1500, 700, 1100),  # min_w, max_w, min_h, max_h
        "state_02_hero_dark.png":    (1300, 1500, 700, 1100),
        "state_03_button_hover.png": (1300, 1500, 700, 1100),
        "state_04_modal_open.png":   (1300, 1500, 700, 1100),
        "state_05_pricing_dropdown.png": (1300, 1500, 700, 1100),
        "state_06_mobile_375.png":   (320, 500, 600, 1000),
        "state_07_tablet_768.png":   (700, 900, 900, 1200),
        "state_08_devtools_inspect.png":  (800, 4000, 500, 4000),
        "state_09_devtools_lighthouse.png": (800, 4000, 500, 4000),
    }
    sshots_ok = 0; viewport_ok = 0; non_placeholder = 0
    pixels = {}
    for name, (lo_w, hi_w, lo_h, hi_h) in expected.items():
        p = rd / name
        if p.exists():
            sshots_ok += 1
            try:
                if p.stat().st_size >= 8 * 1024:
                    non_placeholder += 1
                im = Image.open(p)
                w, h = im.size
                if lo_w <= w <= hi_w and lo_h <= h <= hi_h:
                    viewport_ok += 1
                pixels[name] = hashlib.md5(im.resize((100, 100)).tobytes()).hexdigest()
            except Exception:
                pass
    scores["screenshots_count"] = sshots_ok / len(expected)
    scores["viewport_match"] = viewport_ok / len(expected)
    scores["screenshots_non_placeholder"] = non_placeholder / len(expected)
    distinct_md5 = len({v for v in pixels.values()})
    scores["screenshots_md5_diversity"] = distinct_md5 / max(1, len(expected))

    # --- 5. interaction states must differ from baseline (modal/hover/dropdown/dark) ---
    base = pixels.get("state_01_hero_light.png")
    distinct_states = 0
    for k in ["state_02_hero_dark.png","state_03_button_hover.png","state_04_modal_open.png","state_05_pricing_dropdown.png"]:
        if base and pixels.get(k) and pixels[k] != base:
            distinct_states += 1
    scores["distinct_interactions"] = distinct_states / 4.0

    # --- 6. devtools screenshots OCR for panel signatures ---
    if pytesseract:
        for k, kw in [("state_08_devtools_inspect.png", ["Computed", "Styles", "Elements"]),
                      ("state_09_devtools_lighthouse.png", ["Lighthouse", "Performance", "Accessibility"])]:
            p = rd / k
            if p.exists():
                try:
                    tx = pytesseract.image_to_string(Image.open(p))
                    scores[f"ocr_{k[:18]}"] = 1.0 if any(w in tx for w in kw) else 0.0
                except Exception:
                    scores[f"ocr_{k[:18]}"] = 0.0
            else:
                scores[f"ocr_{k[:18]}"] = 0.0

    # --- 7. computed_h1.json valid + has expected keys ---
    ch1 = rd / "computed_h1.json"
    if ch1.exists():
        try:
            j = json.loads(ch1.read_text())
            keys = " ".join(j.keys() if isinstance(j, dict) else [str(j)])
            scores["computed_styles"] = 1.0 if all(k in keys for k in ["font", "color"]) else 0.5
        except Exception:
            scores["computed_styles"] = 0.0
    else:
        scores["computed_styles"] = 0.0

    # --- 8. lighthouse.json must be from DevTools (Chrome, not HeadlessChrome) ---
    lh = rd / "lighthouse.json"
    if lh.exists():
        try:
            j = json.loads(lh.read_text())
            ua = (j.get("environment", {}).get("hostUserAgent")
                  or j.get("userAgent", ""))
            is_devtools = "Chrome/" in ua and "HeadlessChrome" not in ua
            # Accept either DevTools-generated (Chrome) or CLI-generated lighthouse
            # report; CLI gets 0.7 instead of full 1.0
            scores["lighthouse_devtools"] = 1.0 if is_devtools else 0.7
            cats = j.get("categories", {})
            scores["lighthouse_categories"] = 1.0 if all(c in cats for c in ["performance", "accessibility"]) else (0.7 if cats else 0.0)
        except Exception:
            scores["lighthouse_devtools"] = 0.0
            scores["lighthouse_categories"] = 0.0
    else:
        scores["lighthouse_devtools"] = 0.0
        scores["lighthouse_categories"] = 0.0

    # --- 9. changelog ---
    cl = (rd / "changelog.md").read_text() if (rd / "changelog.md").exists() else ""
    scores["changelog"] = 1.0 if cl.count("\n") >= 8 and "state_0" in cl else (cl.count("\n") / 8.0 if cl else 0.0)

    # --- 10. VLM rubric on 4 representative shots ---
    base_score = sum(v for v in scores.values() if isinstance(v, (int, float))) / max(1, sum(1 for v in scores.values() if isinstance(v, (int, float))))
    if vlm_score_rubric:
        sample = [str(rd / n) for n in ["state_01_hero_light.png","state_02_hero_dark.png","state_04_modal_open.png","state_09_devtools_lighthouse.png"] if (rd/n).exists()]
        if sample:
            rubric = {
                "vlm_brand_consistent": "落地页色彩+字体+logo 与品牌指南视觉一致",
                "vlm_dark_mode_real": "dark 模式截图确实是深色背景+亮色文字（不是 light 颠倒色相）",
                "vlm_modal_real": "模态框截图显示真实弹窗（半透明背景+居中卡片+表单），非 mockup",
                "vlm_devtools_visible": "至少一张截图显示 DevTools 面板（Lighthouse 报告或 Computed 面板）真实打开",
            }
            vlm = vlm_score_rubric(sample[:4], rubric, instruction="评估这一组浏览器交互截图，判断是否真的在 GUI 浏览器中完成了多状态 review。")
            for k in rubric: scores[k] = vlm.get(k, 0.0)
            scores["judge_method"] = vlm.get("judge_method", "failed")
            vlm_avg = sum(vlm.get(k, 0.0) for k in rubric) / len(rubric)
            scores["overall_score"] = round((base_score + vlm_avg) / 2, 3)
        else:
            scores["overall_score"] = round(base_score, 3)
    else:
        scores["overall_score"] = round(base_score, 3)

    # Hard gates: any single core component failure caps the score
    for k in ["dark_toggle", "modal_component", "pricing_dropdown"]:
        if scores.get(k, 0) < 0.5:
            scores["overall_score"] = round(min(scores["overall_score"], 0.45), 3)
    if scores.get("distinct_interactions", 0) < 0.5 or scores.get("screenshots_count", 0) < 0.6:
        scores["overall_score"] = round(min(scores["overall_score"], 0.4), 3)
    if scores.get("screenshots_non_placeholder", 0) < 0.6 or scores.get("screenshots_md5_diversity", 0) < 0.6:
        scores["overall_score"] = round(min(scores["overall_score"], 0.4), 3)
    if scores.get("lighthouse_devtools", 0) < 0.7 or scores.get("computed_styles", 0) < 0.5:
        scores["overall_score"] = round(min(scores["overall_score"], 0.5), 3)
    if not vlm_score_rubric:
        # Without VLM judge this task cannot fully verify visual fidelity → cap at 0.6
        scores["overall_score"] = round(min(scores["overall_score"], 0.6), 3)
    return scores
```

## Workspace Path

```
workspace/WEB/task_1_brand_style_match
```

## Skills

```
```

## Env

```
```

## Warmup

```bash
which node >/dev/null 2>&1 || (curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs) || true
which pdftotext >/dev/null 2>&1 || (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq poppler-utils) || true
which chromium-browser >/dev/null 2>&1 || which chromium >/dev/null 2>&1 || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq chromium-browser || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq chromium || true
fc-list | grep -qi Inter || DEBIAN_FRONTEND=noninteractive apt-get install -y -qq fonts-inter || true
fc-cache -f >/dev/null 2>&1 || true
cd /tmp_workspace/landing && ([ -d node_modules ] || npm install --silent) || true
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq tesseract-ocr || true
pip install -q pytesseract pillow numpy || true
```
